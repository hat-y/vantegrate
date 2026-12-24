//! `vantegrate-core-api provision --file <tenant.toml>` (T15, L187), black box: the real binary
//! (`PROVISION_BIN`) runs as the migrator role (`PROVISION_MIGRATION_DATABASE_URL`) against the
//! database the running server (`TENANCY_BASE_URL`, host `<slug>.localhost`) uses; superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`) only counts rows. Every test provisions its own tenant slug, so
//! they run in parallel on the shared database. Users are invited by e-mail (tenant-onboarding-
//! automation S2): the binary sends through the SMTP sink of the runner (`PROVISION_SMTP_HOST` /
//! `PROVISION_SMTP_PORT`), and the tests read the invitations from `SMTP_SINK_DIR`.

use std::path::{Path, PathBuf};
use std::process::Command;

use reqwest::StatusCode;
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

#[path = "../common/onboarding.rs"]
mod onboarding;
use onboarding::mailbox;

const CHOSEN_PASSWORD: &str = "Chosen-By-Me-Pass-1!";

fn var(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

/// Tables whose per-tenant row counts must not move on a re-run.
const TABLES: [&str; 12] = [
    "users",
    "profiles",
    "roles",
    "role_ancestors",
    "permission_sets",
    "permission_set_grants",
    "permission_set_groups",
    "user_permission_sets",
    "tenant_modules",
    "meta_apps",
    "meta_tabs",
    "object_definitions",
];

struct Scratch {
    dir: PathBuf,
}

impl Scratch {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("provision_rust_{}", Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        Self { dir }
    }

    fn file(&self, name: &str, text: &str) -> PathBuf {
        let path = self.dir.join(format!("{name}.toml"));
        std::fs::write(&path, text).unwrap();
        path
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn new_slug() -> String {
    format!("pv-{}", &Uuid::now_v7().simple().to_string()[20..])
}

fn tenant_toml(slug: &str, dev: bool, users: &[(&str, &str)]) -> String {
    let mut t = String::new();
    if dev {
        t.push_str("dev_fixture = true\n");
    }
    t.push_str(&format!(
        r#"slug = "{slug}"
name = "Provisioned {slug}"
modules = ["sellium-orders", "media"]

[[profiles]]
slug = "default"
label = "Default"

[[roles]]
key = "boss"
label = "Boss"

[[roles]]
key = "staff"
label = "Staff"
parent = "boss"

[[permission_sets]]
key = "system_administrator"
label = "Administrador del sistema"
grants = ["setup:manage", "orders:read", "orders:create"]

[[permission_sets]]
key = "operator"
label = "Operator"
grants = ["orders:read"]
"#
    ));
    for (email, set) in users {
        let role = if *set == "system_administrator" {
            "boss"
        } else {
            "staff"
        };
        t.push_str(&format!(
            "\n[[users]]\nemail = \"{email}\"\ndisplay_name = \"User {email}\"\nprofile = \"default\"\nrole = \"{role}\"\npermission_sets = [\"{set}\"]\n"
        ));
    }
    t
}

struct Run {
    ok: bool,
    stdout: String,
    stderr: String,
}

/// Environment changes of a run: `Some` sets, `None` removes.
type Overrides<'a> = &'a [(&'a str, Option<&'a str>)];

fn provision(file: &Path) -> Run {
    provision_with(file, &[])
}

/// Runs the binary with the sink as its SMTP server; `overrides` replace (`Some`) or remove
/// (`None`) variables of that environment.
fn provision_with(file: &Path, overrides: Overrides) -> Run {
    provision_full(file, &[], overrides)
}

fn dry_run(file: &Path) -> Run {
    provision_full(file, &["--dry-run"], &[])
}

fn provision_full(file: &Path, extra: &[&str], overrides: Overrides) -> Run {
    let mut cmd = Command::new(var("PROVISION_BIN"));
    cmd.args(["provision", "--file"])
        .arg(file)
        .args(extra)
        .env(
            "MIGRATION_DATABASE_URL",
            var("PROVISION_MIGRATION_DATABASE_URL"),
        )
        .env_remove("SEED_PASSWORD")
        .env("BASE_DOMAIN", "vantegrate.example")
        .env_remove("PUBLIC_WEB_URL_TEMPLATE")
        .env("SMTP_HOST", var("PROVISION_SMTP_HOST"))
        .env("SMTP_PORT", var("PROVISION_SMTP_PORT"))
        .env("SMTP_SECURITY", "none")
        .env("SMTP_USERNAME", "sink-user")
        .env("SMTP_PASSWORD", "sink-password-for-tests-only")
        .env("SMTP_FROM", "Vantegrate <noreply@vantegrate.test>");
    for (name, value) in overrides {
        match value {
            Some(v) => cmd.env(name, v),
            None => cmd.env_remove(name),
        };
    }
    let out = cmd.output().expect("run provision");
    Run {
        ok: out.status.success(),
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    }
}

/// Redeems the invitation in the sink for `email` (the web page does the same call).
async fn redeem(slug: &str, email: &str) {
    onboarding::redeem_latest(
        &var("TENANCY_BASE_URL"),
        &format!("{slug}.localhost"),
        email,
        CHOSEN_PASSWORD,
    )
    .await;
}

async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&var("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

async fn tenant_id(pool: &sqlx::PgPool, slug: &str) -> Option<Uuid> {
    sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(slug)
        .fetch_optional(pool)
        .await
        .unwrap()
}

type Snapshot = (Vec<i64>, Vec<(String, String)>);

/// Row counts of every [`TABLES`] entry for the tenant plus the users' password hashes.
async fn snapshot(pool: &sqlx::PgPool, tenant: Uuid) -> Snapshot {
    let mut counts = Vec::new();
    for table in TABLES {
        let n: i64 = sqlx::query_scalar(&format!(
            "SELECT count(*) FROM {table} WHERE tenant_id = $1"
        ))
        .bind(tenant)
        .fetch_one(pool)
        .await
        .unwrap();
        counts.push(n);
    }
    let hashes = sqlx::query_as(
        "SELECT email, password_hash FROM users WHERE tenant_id = $1 ORDER BY email",
    )
    .bind(tenant)
    .fetch_all(pool)
    .await
    .unwrap();
    (counts, hashes)
}

async fn http(
    slug: &str,
    method: reqwest::Method,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let url = format!("{}{path}", var("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = reqwest::Client::new()
        .request(method, url)
        .header("host", format!("{slug}.localhost"));
    if let Some(t) = token {
        b = b.bearer_auth(t);
    }
    if let Some(j) = body {
        b = b.json(&j);
    }
    let res = b.send().await.expect("request");
    let status = res.status();
    let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    (status, body)
}

async fn login(slug: &str, email: &str, password: &str) -> (StatusCode, Value) {
    http(
        slug,
        reqwest::Method::POST,
        "/api/v1/auth/login",
        None,
        Some(json!({ "email": email, "password": password })),
    )
    .await
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn the_first_run_creates_everything_and_invites_each_new_user_by_email() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let (admin, op) = (format!("admin@{slug}.test"), format!("op@{slug}.test"));
    let file = scratch.file(
        &slug,
        &tenant_toml(
            &slug,
            false,
            &[(&admin, "system_administrator"), (&op, "operator")],
        ),
    );
    let run = provision(&file);
    assert!(run.ok, "{}", run.stderr);
    assert_eq!(run.stdout, format!("invited\t{admin}\ninvited\t{op}\n"));

    // Exactly one invitation per new user, with a link on the tenant's host and no password.
    let mut tokens = Vec::new();
    for email in [&admin, &op] {
        let mails = mailbox::mails_to(email);
        assert_eq!(mails.len(), 1, "{email}");
        assert!(
            mails[0].subject.contains("Te invitaron"),
            "{}",
            mails[0].subject
        );
        assert!(mails[0].text.contains("48 horas"), "{}", mails[0].text);
        let link = mailbox::link_of(&mails[0]);
        assert_eq!(
            link,
            format!(
                "https://{slug}.vantegrate.example/restablecer-contrasena?token={}",
                mailbox::token_of(&mails[0])
            )
        );
        tokens.push(mailbox::token_of(&mails[0]));
        assert!(
            !run.stderr.contains(&tokens[tokens.len() - 1]),
            "no token on stderr"
        );
    }
    assert_ne!(tokens[0], tokens[1]);

    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.expect("tenant created");
    let (counts, hashes) = snapshot(&pool, tenant).await;
    let by_table = |t: &str| counts[TABLES.iter().position(|x| *x == t).unwrap()];
    assert_eq!(by_table("users"), 2);
    assert_eq!(by_table("roles"), 2);
    // The two of the file plus the ready «Consulta de Sellium» (sellium-records S20), held by
    // nobody; this tenant has no arconte licence.
    assert_eq!(by_table("permission_sets"), 3);
    assert_eq!(by_table("tenant_modules"), 2);
    assert_eq!(by_table("user_permission_sets"), 2);
    assert!(by_table("meta_apps") > 0, "core navigation seeded");
    assert!(by_table("object_definitions") > 0, "builtin objects seeded");
    for (_, hash) in &hashes {
        assert!(hash.starts_with("$argon2id$"), "{hash}");
    }
    let (flagged, links): (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM users WHERE tenant_id = $1 AND must_change_password), \
                (SELECT count(*) FROM password_tokens WHERE tenant_id = $1 AND purpose = 'invite' \
                   AND used_at IS NULL AND expires_at > now() + interval '47 hours' \
                   AND expires_at <= now() + interval '48 hours')",
    )
    .bind(tenant)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((flagged, links), (2, 2), "flagged users, live 48 h links");
    // Nobody can log in before redeeming: the stored hash is unusable.
    assert_eq!(login(&slug, &admin, "not-the-password").await.0, 401);

    // Redeeming the link sets the password and clears the flag: no PASSWORD_CHANGE_REQUIRED.
    for email in [&admin, &op] {
        redeem(&slug, email).await;
        let (status, body) = login(&slug, email, CHOSEN_PASSWORD).await;
        assert_eq!(status, 200, "{email}: {body}");
        let token = body["accessToken"].as_str().unwrap();
        let (status, me) = http(
            &slug,
            reqwest::Method::GET,
            "/api/v1/auth/me",
            Some(token),
            None,
        )
        .await;
        assert_eq!(status, 200, "{me}");
        assert_eq!(me["user"]["mustChangePassword"], false, "{email}: {me}");
        let has_manage = me["user"]["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p == "setup:manage");
        assert_eq!(has_manage, *email == admin, "{email}: {me}");
        let (status, nav) = http(
            &slug,
            reqwest::Method::GET,
            "/api/v1/navigation",
            Some(token),
            None,
        )
        .await;
        assert_eq!(status, 200, "{email}: {nav}");
    }
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn the_link_follows_the_configured_url_template() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let file = scratch.file(
        &slug,
        &tenant_toml(&slug, false, &[(&admin, "system_administrator")]),
    );
    let run = provision_with(
        &file,
        &[(
            "PUBLIC_WEB_URL_TEMPLATE",
            Some("https://app.example.org/t/{slug}/"),
        )],
    );
    assert!(run.ok, "{}", run.stderr);
    let mails = mailbox::mails_to(&admin);
    assert_eq!(mails.len(), 1);
    assert!(
        mailbox::link_of(&mails[0]).starts_with(&format!(
            "https://app.example.org/t/{slug}/restablecer-contrasena?token="
        )),
        "{}",
        mails[0].text
    );
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn the_second_run_changes_nothing_sends_nothing_and_prints_nothing() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let file = scratch.file(
        &slug,
        &tenant_toml(&slug, false, &[(&admin, "system_administrator")]),
    );
    let first = provision(&file);
    assert!(first.ok, "{}", first.stderr);
    assert_eq!(mailbox::mails_to(&admin).len(), 1);

    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    let before = snapshot(&pool, tenant).await;
    let links = |p: sqlx::PgPool| async move {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM password_tokens WHERE tenant_id = $1")
            .bind(tenant)
            .fetch_one(&p)
            .await
            .unwrap()
    };
    let links_before = links(pool.clone()).await;

    // Still pending (never redeemed) but its invitation went out: nothing to redo.
    let second = provision(&file);
    assert!(second.ok, "{}", second.stderr);
    assert_eq!(second.stdout, "", "nothing printed on a re-run");
    assert_eq!(
        mailbox::mails_to(&admin).len(),
        1,
        "nothing sent on a re-run"
    );
    assert_eq!(snapshot(&pool, tenant).await, before);
    assert_eq!(links(pool.clone()).await, links_before);

    // The original invitation still works after the re-run.
    redeem(&slug, &admin).await;
    assert_eq!(login(&slug, &admin, CHOSEN_PASSWORD).await.0, 200);
    let third = provision(&file);
    assert!(third.ok && third.stdout.is_empty(), "{}", third.stderr);
    assert_eq!(
        mailbox::mails_to(&admin).len(),
        1,
        "a redeemed user is never re-invited"
    );
    assert_eq!(login(&slug, &admin, CHOSEN_PASSWORD).await.0, 200);
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn an_existing_user_is_left_untouched_and_only_the_new_user_is_invited() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let (admin, op) = (format!("admin@{slug}.test"), format!("op@{slug}.test"));
    let first_file = scratch.file(
        &slug,
        &tenant_toml(&slug, false, &[(&admin, "system_administrator")]),
    );
    let first = provision(&first_file);
    assert!(first.ok, "{}", first.stderr);
    redeem(&slug, &admin).await;

    // An operator renames the admin and moves it to another role: the next run must not undo it.
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    sqlx::query(
        "UPDATE users SET display_name = 'Renamed by hand', \
         role_id = (SELECT id FROM roles WHERE tenant_id = $1 AND key = 'staff') \
         WHERE tenant_id = $1 AND email = $2",
    )
    .bind(tenant)
    .bind(&admin)
    .execute(&pool)
    .await
    .unwrap();
    let hash_before: String =
        sqlx::query_scalar("SELECT password_hash FROM users WHERE tenant_id = $1 AND email = $2")
            .bind(tenant)
            .bind(&admin)
            .fetch_one(&pool)
            .await
            .unwrap();

    let both = scratch.file(
        &slug,
        &tenant_toml(
            &slug,
            false,
            &[(&admin, "system_administrator"), (&op, "operator")],
        ),
    );
    let run = provision(&both);
    assert!(run.ok, "{}", run.stderr);
    assert_eq!(run.stdout, format!("invited\t{op}\n"));
    assert_eq!(
        mailbox::mails_to(&admin).len(),
        1,
        "the existing user gets no mail"
    );
    assert_eq!(mailbox::mails_to(&op).len(), 1);

    let (name, role_key, hash_after): (String, String, String) = sqlx::query_as(
        "SELECT u.display_name, r.key, u.password_hash FROM users u \
         JOIN roles r ON r.id = u.role_id WHERE u.tenant_id = $1 AND u.email = $2",
    )
    .bind(tenant)
    .bind(&admin)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        (name.as_str(), role_key.as_str()),
        ("Renamed by hand", "staff")
    );
    assert_eq!(hash_after, hash_before, "password hash unchanged");
    assert_eq!(login(&slug, &admin, CHOSEN_PASSWORD).await.0, 200);
    redeem(&slug, &op).await;
    assert_eq!(login(&slug, &op, CHOSEN_PASSWORD).await.0, 200);
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn a_user_provisioned_before_invitations_is_not_invited_by_a_re_run() {
    // The old command handed out a one-time password: must_change_password and no link at all.
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let file = scratch.file(
        &slug,
        &tenant_toml(&slug, false, &[(&admin, "system_administrator")]),
    );
    assert!(provision(&file).ok);
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    sqlx::query("DELETE FROM password_tokens WHERE tenant_id = $1")
        .bind(tenant)
        .execute(&pool)
        .await
        .unwrap();
    let run = provision(&file);
    assert!(run.ok, "{}", run.stderr);
    assert_eq!(run.stdout, "");
    assert_eq!(mailbox::mails_to(&admin).len(), 1);
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn a_failed_send_is_reported_and_the_next_run_re_invites_only_who_did_not_get_it() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let (admin, op) = (format!("admin@{slug}.test"), format!("op@{slug}.test"));
    let file = scratch.file(
        &slug,
        &tenant_toml(
            &slug,
            false,
            &[(&admin, "system_administrator"), (&op, "operator")],
        ),
    );
    // A port nobody listens on: the data is committed but no mail leaves.
    let dead_port = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port().to_string()
    };
    let broken = provision_with(
        &file,
        &[
            ("SMTP_HOST", Some("127.0.0.1")),
            ("SMTP_PORT", Some(&dead_port)),
        ],
    );
    assert!(!broken.ok, "a failed send must exit non-zero");
    assert_eq!(broken.stdout, "", "nobody was invited");
    for email in [&admin, &op] {
        assert!(
            broken
                .stderr
                .contains(&format!("invitation not sent to {email}")),
            "{}",
            broken.stderr
        );
        assert!(mailbox::mails_to(email).is_empty());
    }
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.expect("data stays committed");
    let live: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM password_tokens WHERE tenant_id = $1 \
         AND used_at IS NULL AND expires_at > now()",
    )
    .bind(tenant)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(live, 0, "an undelivered link is not left usable");

    // The re-run (mailer fixed) sends to both, once, and then goes quiet.
    let fixed = provision(&file);
    assert!(fixed.ok, "{}", fixed.stderr);
    assert_eq!(fixed.stdout, format!("invited\t{admin}\ninvited\t{op}\n"));
    assert_eq!(mailbox::mails_to(&admin).len(), 1);
    assert_eq!(mailbox::mails_to(&op).len(), 1);
    let again = provision(&file);
    assert!(again.ok && again.stdout.is_empty(), "{}", again.stderr);
    assert_eq!(mailbox::mails_to(&admin).len(), 1);
    redeem(&slug, &admin).await;
    assert_eq!(login(&slug, &admin, CHOSEN_PASSWORD).await.0, 200);
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn a_missing_mailer_or_link_setting_fails_before_anything_is_written() {
    let scratch = Scratch::new();
    let cases: [(&str, Overrides, &str); 4] = [
        (
            "no SMTP credentials",
            &[("SMTP_USERNAME", None), ("SMTP_PASSWORD", None)],
            "SMTP_USERNAME",
        ),
        (
            "half credentials",
            &[("SMTP_PASSWORD", None)],
            "SMTP_PASSWORD",
        ),
        ("no BASE_DOMAIN", &[("BASE_DOMAIN", None)], "BASE_DOMAIN"),
        (
            "bad template",
            &[("PUBLIC_WEB_URL_TEMPLATE", Some("ftp://x"))],
            "PUBLIC_WEB_URL_TEMPLATE",
        ),
    ];
    for (name, overrides, expected) in cases {
        let slug = new_slug();
        let admin = format!("admin@{slug}.test");
        let file = scratch.file(
            &slug,
            &tenant_toml(&slug, false, &[(&admin, "system_administrator")]),
        );
        let run = provision_with(&file, overrides);
        assert!(!run.ok, "{name}");
        assert_eq!(run.stdout, "", "{name}");
        assert!(run.stderr.contains(expected), "{name}: {}", run.stderr);
        assert!(
            tenant_id(&sql().await, &slug).await.is_none(),
            "{name}: nothing written"
        );
        assert!(mailbox::mails_to(&admin).is_empty(), "{name}");
    }
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn a_dev_fixture_file_is_refused_and_nothing_is_written() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let file = scratch.file(
        &slug,
        &tenant_toml(
            &slug,
            true,
            &[(&format!("admin@{slug}.test"), "system_administrator")],
        ),
    );
    let run = provision(&file);
    assert!(!run.ok);
    assert_eq!(run.stdout, "");
    assert!(
        run.stderr
            .contains("dev_fixture = true: a dev fixture is never provisioned"),
        "{}",
        run.stderr
    );
    assert!(
        tenant_id(&sql().await, &slug).await.is_none(),
        "no tenant written"
    );
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn an_email_ending_in_change_me_is_refused_and_nothing_is_written() {
    let scratch = Scratch::new();
    for placeholder in ["admin@CHANGE-ME", "admin@change-me"] {
        let slug = new_slug();
        let file = scratch.file(
            &slug,
            &tenant_toml(&slug, false, &[(placeholder, "system_administrator")]),
        );
        let run = provision(&file);
        assert!(!run.ok, "{placeholder}");
        assert_eq!(run.stdout, "");
        assert!(
            run.stderr.contains("CHANGE-ME placeholder"),
            "{}",
            run.stderr
        );
        assert!(
            tenant_id(&sql().await, &slug).await.is_none(),
            "no tenant written"
        );
    }
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn an_invalid_file_is_refused_before_anything_is_written() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let valid = tenant_toml(
        &slug,
        false,
        &[(&format!("admin@{slug}.test"), "system_administrator")],
    );
    let cases = [
        (
            "unknown permission set",
            valid.replace(
                "permission_sets = [\"system_administrator\"]",
                "permission_sets = [\"ghost\"]",
            ),
            "unknown permission set 'ghost'",
        ),
        (
            "no modules list",
            valid.replace("modules = [\"sellium-orders\", \"media\"]\n", ""),
            "`modules` must be listed",
        ),
        (
            "password in the file",
            valid.replace("role = \"boss\"", "role = \"boss\"\npassword = \"x\""),
            "password",
        ),
        (
            "no users",
            valid[..valid.find("\n[[users]]").unwrap()].to_string(),
            "at least one user",
        ),
    ];
    for (name, text, expected) in cases {
        let run = provision(&scratch.file(&slug, &text));
        assert!(!run.ok, "{name}");
        assert_eq!(run.stdout, "", "{name}");
        assert!(run.stderr.contains(expected), "{name}: {}", run.stderr);
        assert!(
            tenant_id(&sql().await, &slug).await.is_none(),
            "{name}: nothing written"
        );
    }
    // The file name must be the slug.
    let wrong = scratch.file("other-name", &valid);
    let run = provision(&wrong);
    assert!(
        !run.ok && run.stderr.contains("must equal its file name"),
        "{}",
        run.stderr
    );
    assert!(tenant_id(&sql().await, &slug).await.is_none());
}

// --- permission sets managed from the repository (tenant-permissions-sync T1: S2, S6) ----------

const OPERATOR_BLOCK: &str = "key = \"operator\"\nlabel = \"Operator\"\ngrants = [\"orders:read\"]";
const ADMIN_BLOCK: &str = "key = \"system_administrator\"\nlabel = \"Administrador del sistema\"\ngrants = [\"setup:manage\", \"orders:read\", \"orders:create\"]";

/// The standard file with the `operator` set replaced by `operator` (a `key..grants` block).
fn with_operator(base: &str, operator: &str) -> String {
    assert!(base.contains(OPERATOR_BLOCK));
    base.replace(OPERATOR_BLOCK, operator)
}

fn managed_operator(grants: &str) -> String {
    format!("key = \"operator\"\nlabel = \"Operator\"\nmanaged = true\ngrants = {grants}")
}

async fn set_state(
    pool: &sqlx::PgPool,
    tenant: Uuid,
    key: &str,
) -> (bool, Vec<(String, String, i32)>) {
    let managed: bool = sqlx::query_scalar(
        "SELECT managed_by_repo FROM permission_sets WHERE tenant_id = $1 AND key = $2",
    )
    .bind(tenant)
    .bind(key)
    .fetch_one(pool)
    .await
    .unwrap();
    let grants = sqlx::query_as(
        "SELECT g.resource_type, g.resource_key, g.actions_mask FROM permission_set_grants g \
         JOIN permission_sets s ON s.id = g.permission_set_id \
         WHERE s.tenant_id = $1 AND s.key = $2 ORDER BY 1, 2",
    )
    .bind(tenant)
    .bind(key)
    .fetch_all(pool)
    .await
    .unwrap();
    (managed, grants)
}

struct AuditRow {
    actor: Option<Uuid>,
    action: String,
    section: String,
    target_type: String,
    target_key: String,
    before: Option<Value>,
    after: Option<Value>,
}

async fn audit(pool: &sqlx::PgPool, tenant: Uuid) -> Vec<AuditRow> {
    type Record = (
        Option<Uuid>,
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
    );
    let rows: Vec<Record> = sqlx::query_as(
        "SELECT actor_id, action, section, target_type, target_key, before::text, after::text \
             FROM setup_audit_trail WHERE tenant_id = $1 AND section = 'permission_sets' \
             ORDER BY created_at, id",
    )
    .bind(tenant)
    .fetch_all(pool)
    .await
    .unwrap();
    rows.into_iter()
        .map(
            |(actor, action, section, target_type, target_key, b, a)| AuditRow {
                actor,
                action,
                section,
                target_type,
                target_key,
                before: b.map(|t| serde_json::from_str(&t).unwrap()),
                after: a.map(|t| serde_json::from_str(&t).unwrap()),
            },
        )
        .collect()
}

fn grants_in(v: &Option<Value>) -> Vec<String> {
    v.as_ref().expect("snapshot")["grants"]
        .as_array()
        .expect("grants")
        .iter()
        .map(|g| g.as_str().unwrap().to_string())
        .collect()
}

/// The `+ grant` / `- grant` lines of a plan.
fn plan_lines(stderr: &str) -> Vec<String> {
    stderr
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with("+ ") || l.starts_with("- "))
        .map(str::to_string)
        .collect()
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn a_managed_set_is_synced_exactly_and_each_changed_set_leaves_one_audit_row() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let base = tenant_toml(&slug, false, &[(&admin, "system_administrator")]);
    let first = provision(&scratch.file(&slug, &base));
    assert!(first.ok, "{}", first.stderr);
    assert_eq!(first.stdout, format!("invited\t{admin}\n"));
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    assert!(!set_state(&pool, tenant, "operator").await.0);

    // Both sets were created: one row each, written by `provision` (no actor).
    let rows = audit(&pool, tenant).await;
    let mut keys: Vec<_> = rows.iter().map(|r| r.target_key.as_str()).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["operator", "system_administrator"]);
    for r in &rows {
        assert_eq!(r.actor, None);
        assert_eq!(
            (
                r.action.as_str(),
                r.section.as_str(),
                r.target_type.as_str()
            ),
            ("update", "permission_sets", "permission_set")
        );
        assert!(r.before.is_none(), "created: nothing before");
        assert_eq!(r.after.as_ref().unwrap()["note"], "provision");
    }

    // Somebody added a grant by hand; the file now manages the set and lists two grants.
    sqlx::query(
        "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
         SELECT gen_random_uuid(), tenant_id, id, 'object', 'customers', 1 FROM permission_sets \
         WHERE tenant_id = $1 AND key = 'operator'",
    )
    .bind(tenant)
    .execute(&pool)
    .await
    .unwrap();
    let managed = with_operator(
        &base,
        &managed_operator("[\"orders:read\", \"orders:create\"]"),
    );
    let file = scratch.file(&slug, &managed);
    let run = provision(&file);
    assert!(run.ok, "{}", run.stderr);
    assert_eq!(run.stdout, "", "stdout stays for the invitations");
    assert_eq!(
        plan_lines(&run.stderr),
        // The seed had put the Pedidos screen in the menu of this reader of orders (S17); a
        // managed set only keeps what its file lists.
        [
            "+ orders:create",
            "- customers:read",
            "- tab.sellium.orders:visible"
        ],
        "{}",
        run.stderr
    );
    assert!(run.stderr.contains("operator"), "{}", run.stderr);
    assert!(
        !run.stderr.contains("system_administrator"),
        "unchanged sets are not listed"
    );
    let (flag, grants) = set_state(&pool, tenant, "operator").await;
    assert!(flag);
    assert_eq!(grants, [("object".to_string(), "orders".to_string(), 3)]);
    // The unchanged administrator set got no row; the operator one has before and after.
    let rows = audit(&pool, tenant).await;
    assert_eq!(rows.len(), 3);
    let last = rows.last().unwrap();
    assert_eq!(last.target_key, "operator");
    assert_eq!(last.actor, None);
    assert_eq!(last.action, "update");
    assert_eq!(
        grants_in(&last.before),
        [
            "customers:read",
            "orders:read",
            "tab.sellium.orders:visible"
        ]
    );
    assert_eq!(grants_in(&last.after), ["orders:create", "orders:read"]);
    assert_eq!(last.after.as_ref().unwrap()["note"], "provision");

    // Idempotent: the same file again changes nothing and plans nothing.
    let again = provision(&file);
    assert!(again.ok, "{}", again.stderr);
    assert!(plan_lines(&again.stderr).is_empty(), "{}", again.stderr);
    assert_eq!(audit(&pool, tenant).await.len(), 3);
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn a_managed_set_with_send_but_without_transfer_is_stable_across_runs() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let base = tenant_toml(&slug, false, &[(&admin, "system_administrator")]);
    let file = scratch.file(
        &slug,
        &with_operator(
            &base,
            &managed_operator("[\"tool.chat-console-send:execute\"]"),
        ),
    );
    let first = provision(&file);
    assert!(first.ok, "{}", first.stderr);
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    let (flag, grants) = set_state(&pool, tenant, "operator").await;
    assert!(flag);
    assert_eq!(
        grants,
        [("tool".to_string(), "chat-console-send".to_string(), 1024)],
        "the console re-grant leaves a managed set alone"
    );
    let rows = audit(&pool, tenant).await.len();

    let again = provision(&file);
    assert!(again.ok, "{}", again.stderr);
    assert!(plan_lines(&again.stderr).is_empty(), "{}", again.stderr);
    assert_eq!(audit(&pool, tenant).await.len(), rows, "no audit row");
    assert_eq!(set_state(&pool, tenant, "operator").await.1, grants);
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn an_unmanaged_set_keeps_its_extra_grants_and_only_gains_the_missing_ones() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let base = tenant_toml(&slug, false, &[(&admin, "system_administrator")]);
    assert!(provision(&scratch.file(&slug, &base)).ok);
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    sqlx::query(
        "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
         SELECT gen_random_uuid(), tenant_id, id, 'object', 'customers', 1 FROM permission_sets \
         WHERE tenant_id = $1 AND key = 'operator'",
    )
    .bind(tenant)
    .execute(&pool)
    .await
    .unwrap();
    let edited = with_operator(
        &base,
        "key = \"operator\"\nlabel = \"Operator\"\ngrants = [\"orders:read\", \"orders:create\"]",
    );
    let run = provision(&scratch.file(&slug, &edited));
    assert!(run.ok, "{}", run.stderr);
    assert_eq!(
        plan_lines(&run.stderr),
        ["+ orders:create"],
        "{}",
        run.stderr
    );
    let (flag, grants) = set_state(&pool, tenant, "operator").await;
    assert!(!flag, "not managed");
    assert_eq!(
        grants,
        [
            ("object".to_string(), "customers".to_string(), 1),
            ("object".to_string(), "orders".to_string(), 3),
            // What the seed gave this reader of orders when it created the screen (S17).
            ("tab".to_string(), "sellium.orders".to_string(), 128)
        ],
        "the hand-made grant stays"
    );
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn a_managed_administrator_set_that_loses_setup_manage_aborts_the_tenant_before_writing() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let base = tenant_toml(&slug, false, &[(&admin, "system_administrator")]);
    assert!(provision(&scratch.file(&slug, &base)).ok);
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    let before = snapshot(&pool, tenant).await;
    let audit_before = audit(&pool, tenant).await.len();

    let locked_out = with_operator(&base, &managed_operator("[\"orders:read\", \"orders:create\"]"))
        .replace(
            ADMIN_BLOCK,
            "key = \"system_administrator\"\nlabel = \"Administrador del sistema\"\nmanaged = true\ngrants = [\"orders:read\"]",
        );
    let run = provision(&scratch.file(&slug, &locked_out));
    assert!(!run.ok);
    assert_eq!(run.stdout, "");
    assert!(
        run.stderr.contains("setup:manage") && run.stderr.contains(&slug),
        "{}",
        run.stderr
    );
    // Nothing of the file was applied, not even the operator set listed before the administrator.
    assert_eq!(snapshot(&pool, tenant).await, before);
    assert_eq!(
        set_state(&pool, tenant, "operator").await,
        (
            false,
            vec![
                ("object".into(), "orders".into(), 1),
                ("tab".into(), "sellium.orders".into(), 128)
            ]
        )
    );
    assert!(
        set_state(&pool, tenant, "system_administrator")
            .await
            .1
            .iter()
            .any(|g| g.1 == "setup")
    );
    assert_eq!(audit(&pool, tenant).await.len(), audit_before);

    // Managing the administrator set while keeping setup:manage is fine.
    let ok = base.replace(
        ADMIN_BLOCK,
        "key = \"system_administrator\"\nlabel = \"Administrador del sistema\"\nmanaged = true\ngrants = [\"setup:manage\", \"orders:read\"]",
    );
    let run = provision(&scratch.file(&slug, &ok));
    assert!(run.ok, "{}", run.stderr);
    // Managing the set removes whatever the seeds had added and the file does not list.
    let lines = plan_lines(&run.stderr);
    assert!(
        lines.contains(&"- orders:create".to_string()),
        "{}",
        run.stderr
    );
    assert!(lines.iter().all(|l| l.starts_with("- ")), "{}", run.stderr);
    let (managed, grants) = set_state(&pool, tenant, "system_administrator").await;
    assert!(managed);
    let kept: Vec<_> = grants.iter().map(|g| g.1.as_str()).collect();
    // Exactly the file, plus the three Setup write grants the seed derives for `setup:manage`.
    assert_eq!(
        kept,
        [
            "orders",
            "setup",
            "assistant-runtime",
            "bot-environment",
            "chat-folders"
        ],
        "exactly the file and what its setup:manage implies"
    );
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn dry_run_prints_the_plan_and_writes_nothing_and_the_real_run_applies_that_plan() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let base = tenant_toml(&slug, false, &[(&admin, "system_administrator")]);

    // A tenant that does not exist yet: the plan lists its sets, no tenant row appears.
    let pool = sql().await;
    let run = dry_run(&scratch.file(&slug, &base));
    assert!(run.ok, "{}", run.stderr);
    assert_eq!(run.stdout, "");
    assert!(run.stderr.contains("dry-run"), "{}", run.stderr);
    assert!(
        run.stderr.contains("operator") && run.stderr.contains("new"),
        "{}",
        run.stderr
    );
    assert_eq!(
        plan_lines(&run.stderr)
            .iter()
            .filter(|l| l.starts_with("+ "))
            .count(),
        7,
        "the file's grants plus the three Setup write grants of its setup:manage set"
    );
    assert!(tenant_id(&pool, &slug).await.is_none(), "no tenant written");
    assert!(
        mailbox::mails_to(&admin).is_empty(),
        "a dry run sends nothing"
    );

    // An existing tenant: changes are planned, none applied (counts, audit, flags, invitations).
    assert!(provision(&scratch.file(&slug, &base)).ok);
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    let before = snapshot(&pool, tenant).await;
    let audit_before = audit(&pool, tenant).await.len();
    let edited = with_operator(
        &base,
        &managed_operator("[\"orders:read\", \"orders:create\"]"),
    );
    let file = scratch.file(&slug, &edited);
    let dry = dry_run(&file);
    assert!(dry.ok, "{}", dry.stderr);
    assert_eq!(dry.stdout, "");
    assert_eq!(
        plan_lines(&dry.stderr),
        ["+ orders:create", "- tab.sellium.orders:visible"],
        "{}",
        dry.stderr
    );
    assert_eq!(snapshot(&pool, tenant).await, before);
    assert_eq!(audit(&pool, tenant).await.len(), audit_before);
    assert_eq!(
        set_state(&pool, tenant, "operator").await,
        (
            false,
            vec![
                ("object".into(), "orders".into(), 1),
                ("tab".into(), "sellium.orders".into(), 128)
            ]
        )
    );

    // The dry run needs no mailer; the real run then applies exactly the printed plan.
    let no_mailer = provision_full(
        &file,
        &["--dry-run"],
        &[("SMTP_USERNAME", None), ("SMTP_PASSWORD", None)],
    );
    assert!(no_mailer.ok, "{}", no_mailer.stderr);
    let real = provision(&file);
    assert!(real.ok, "{}", real.stderr);
    assert_eq!(plan_lines(&real.stderr), plan_lines(&dry.stderr));
    assert!(real.stderr.contains("operator"), "{}", real.stderr);
    assert!(set_state(&pool, tenant, "operator").await.0);
    assert_eq!(audit(&pool, tenant).await.len(), audit_before + 1);

    // A bad flag is a usage error and writes nothing.
    let bad = provision_full(&file, &["--dry"], &[]);
    assert!(!bad.ok && bad.stderr.contains("usage"), "{}", bad.stderr);
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn a_non_boolean_managed_flag_is_refused_with_a_clear_error_and_nothing_is_written() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let base = tenant_toml(&slug, false, &[(&admin, "system_administrator")]);
    let bad = with_operator(
        &base,
        "key = \"operator\"\nlabel = \"Operator\"\nmanaged = \"yes\"\ngrants = [\"orders:read\"]",
    );
    let run = provision(&scratch.file(&slug, &bad));
    assert!(!run.ok);
    assert_eq!(run.stdout, "");
    assert!(run.stderr.contains("managed"), "{}", run.stderr);
    assert!(tenant_id(&sql().await, &slug).await.is_none());
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn a_set_with_arconte_object_grants_gets_the_field_grants_and_a_second_run_changes_nothing() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let base = tenant_toml(&slug, false, &[(&admin, "system_administrator")]);
    let editor = "key = \"operator\"\nlabel = \"Operator\"\nmanaged = true\ngrants = [\"arconte_documents:read\", \"arconte_documents:edit\"]";
    let file = with_operator(&base, editor);
    let first = provision(&scratch.file(&slug, &file));
    assert!(first.ok, "{}", first.stderr);
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.expect("tenant");
    let (_, grants) = set_state(&pool, tenant, "operator").await;
    let fields: Vec<_> = grants.iter().filter(|(t, _, _)| t == "field").collect();
    assert_eq!(fields.len(), 21, "{grants:?}");
    assert!(
        fields
            .iter()
            .all(|(_, k, mask)| k.starts_with("arconte_documents.") && *mask == 5),
        "{fields:?}"
    );
    assert!(grants.contains(&("object".into(), "arconte_documents".into(), 5)));

    // The expansion is part of the declared state: a managed re-run neither removes nor re-adds.
    let second = provision(&scratch.file(&slug, &file));
    assert!(second.ok, "{}", second.stderr);
    assert!(plan_lines(&second.stderr).is_empty(), "{}", second.stderr);
    assert_eq!(set_state(&pool, tenant, "operator").await.1, grants);

    // A file that lists its own field grants is taken as written (no expansion).
    let own = "key = \"operator\"\nlabel = \"Operator\"\nmanaged = true\ngrants = [\"arconte_documents:edit\", \"arconte_documents.cae:read\"]";
    let third = provision(&scratch.file(&slug, &with_operator(&base, own)));
    assert!(third.ok, "{}", third.stderr);
    let (_, grants) = set_state(&pool, tenant, "operator").await;
    let fields: Vec<_> = grants.iter().filter(|(t, _, _)| t == "field").collect();
    assert_eq!(fields.len(), 1, "{grants:?}");
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn arconte_editors_get_releer_and_arconte_administrators_get_the_settings_grant() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let base = tenant_toml(&slug, false, &[(&admin, "system_administrator")]);
    // An administrator that manages Arconte documents: Releer (it edits) and the settings surface.
    let boss = managed_operator(
        "[\"setup:manage\", \"arconte_documents:read\", \"arconte_documents:edit\"]",
    );
    let file = with_operator(&base, &boss);
    let first = provision(&scratch.file(&slug, &file));
    assert!(first.ok, "{}", first.stderr);
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.expect("tenant");
    let (_, grants) = set_state(&pool, tenant, "operator").await;
    assert!(
        grants.contains(&("tool".into(), "arconte_reprocess".into(), 1024)),
        "{grants:?}"
    );
    assert!(
        grants.contains(&("tool".into(), "arconte-settings".into(), 1024)),
        "{grants:?}"
    );
    // Declared state: a managed re-run neither removes nor re-adds anything.
    let second = provision(&scratch.file(&slug, &file));
    assert!(second.ok, "{}", second.stderr);
    assert!(plan_lines(&second.stderr).is_empty(), "{}", second.stderr);

    // A reader (no edit, no setup:manage) gets neither.
    let reader = managed_operator("[\"arconte_documents:read\"]");
    let third = provision(&scratch.file(&slug, &with_operator(&base, &reader)));
    assert!(third.ok, "{}", third.stderr);
    let (_, grants) = set_state(&pool, tenant, "operator").await;
    assert!(
        !grants.iter().any(|(t, _, _)| t == "tool"),
        "a reader gets no Arconte tool: {grants:?}"
    );
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn setup_managers_get_the_three_setup_write_grants_and_a_managed_set_keeps_them() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let base = tenant_toml(&slug, false, &[(&admin, "system_administrator")]);
    let boss = managed_operator("[\"setup:manage\"]");
    let file = with_operator(&base, &boss);
    let first = provision(&scratch.file(&slug, &file));
    assert!(first.ok, "{}", first.stderr);
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.expect("tenant");
    let (_, grants) = set_state(&pool, tenant, "operator").await;
    for tool in ["chat-folders", "bot-environment", "assistant-runtime"] {
        assert!(
            grants.contains(&("tool".into(), tool.into(), 1024)),
            "{tool}: {grants:?}"
        );
    }
    // Declared state: an exact (managed) re-run neither removes nor re-adds them, and the dry-run
    // plan says so.
    let second = provision(&scratch.file(&slug, &file));
    assert!(second.ok, "{}", second.stderr);
    assert!(plan_lines(&second.stderr).is_empty(), "{}", second.stderr);
    assert_eq!(set_state(&pool, tenant, "operator").await.1, grants);

    // Without `setup:manage` a set gets none of them.
    let reader = managed_operator("[\"arconte_documents:read\"]");
    let third = provision(&scratch.file(&slug, &with_operator(&base, &reader)));
    assert!(third.ok, "{}", third.stderr);
    let (_, grants) = set_state(&pool, tenant, "operator").await;
    assert!(
        !grants.iter().any(|(t, _, _)| t == "tool"),
        "a reader gets no Setup write grant: {grants:?}"
    );
}

// --- «Administrador del sistema» holds everything (setup-vantegrate-look S19c) -----------------

/// What the administrator set of `tenant` lacks: tools, apps, tabs, objects and fields.
async fn lacks(pool: &sqlx::PgPool, tenant: Uuid) -> Vec<String> {
    let (_, held) = set_state(pool, tenant, "system_administrator").await;
    let has = |kind: &str, resource: &str, mask: i32| {
        held.iter()
            .any(|g| g.0 == kind && g.1 == resource && g.2 & mask == mask)
    };
    let mut missing: Vec<String> = vantegrate_core_types::grants::all_tools()
        .into_iter()
        .filter(|t| !has("tool", t, 1024))
        .map(|t| format!("tool {t}"))
        .collect();
    let rows: Vec<(String, String, i32)> = sqlx::query_as(
        "SELECT 'setup', 'setup', 512 \
         UNION ALL SELECT 'app', slug, 128 FROM meta_apps WHERE tenant_id = $1 \
         UNION ALL SELECT 'tab', a.slug || '.' || t.slug, 192 FROM meta_tabs t \
           JOIN meta_apps a ON a.id = t.app_id WHERE t.tenant_id = $1 \
         UNION ALL SELECT 'object', permission_resource, 63 FROM object_definitions \
           WHERE tenant_id = $1 \
         UNION ALL SELECT 'field', o.permission_resource || '.' || f.api_name, 5 \
           FROM field_definitions f JOIN object_definitions o ON o.id = f.object_id \
           WHERE f.tenant_id = $1",
    )
    .bind(tenant)
    .fetch_all(pool)
    .await
    .unwrap();
    assert!(rows.len() > 20, "objects and navigation are seeded");
    missing.extend(
        rows.into_iter()
            .filter(|(kind, resource, mask)| !has(kind, resource, *mask))
            .map(|(kind, resource, _)| format!("{kind} {resource}")),
    );
    missing
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn a_new_tenant_gives_every_grant_to_the_administrator_set_and_a_second_run_nothing() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let (admin, op) = (format!("admin@{slug}.test"), format!("op@{slug}.test"));
    let file = scratch.file(
        &slug,
        &tenant_toml(
            &slug,
            false,
            &[(&admin, "system_administrator"), (&op, "operator")],
        ),
    );
    assert!(provision(&file).ok);
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    assert_eq!(lacks(&pool, tenant).await, Vec::<String>::new());
    let operator = set_state(&pool, tenant, "operator").await.1;
    assert!(operator.iter().all(|g| g.0 != "tool"), "{operator:?}");

    let before = set_state(&pool, tenant, "system_administrator").await;
    let rows = audit(&pool, tenant).await.len();
    let again = provision(&file);
    assert!(again.ok, "{}", again.stderr);
    assert!(plan_lines(&again.stderr).is_empty(), "{}", again.stderr);
    assert_eq!(
        set_state(&pool, tenant, "system_administrator").await,
        before
    );
    assert_eq!(audit(&pool, tenant).await.len(), rows);
}

/// The grants of one set as `resource:action` strings read from the editor's API.
async fn editor_grants(slug: &str, token: &str, set: &str) -> Vec<String> {
    let path = format!("/api/v1/permission-sets/{set}");
    let (status, body) = http(slug, reqwest::Method::GET, &path, Some(token), None).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_value(body["grants"].clone()).unwrap()
}

/// Grants an administrator may take away for good (sellium-records S19).
const TAKEN_AWAY: [&str; 5] = [
    "tool.sellium-orders-confirm:execute",
    "tool.sellium-orders-dispatch:execute",
    "tool.sellium-orders-cancel:execute",
    "tool.sellium-stock-adjust:execute",
    "tool.chat-console-summarize:execute",
];

/// Creating an order through VantiOS (S28): only a file that names it gives it.
const ORDERS_WRITE: &str = "tool.vantios-orders-write:execute";

/// The sets of the tenant that hold `tool`.
async fn holders(pool: &sqlx::PgPool, tenant: Uuid, tool: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT s.key FROM permission_sets s JOIN permission_set_grants g \
         ON g.permission_set_id = s.id WHERE s.tenant_id = $1 AND g.resource_type = 'tool' \
         AND g.resource_key = $2 ORDER BY s.key",
    )
    .bind(tenant)
    .bind(tool)
    .fetch_all(pool)
    .await
    .unwrap()
}

/// `(set, grant)` of the «not added» lines of a printed plan.
fn not_added(stderr: &str) -> Vec<(String, String)> {
    let mut set = String::new();
    let mut out = Vec::new();
    for line in stderr.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix("permission set ") {
            set = rest.split(' ').next().unwrap_or_default().to_string();
        } else if let Some(rest) = line.strip_prefix("! ") {
            let grant = rest.split(' ').next().unwrap_or_default();
            out.push((set.clone(), grant.to_string()));
        }
    }
    out
}

/// Each set of the tenant but the ready ones holds `tool` exactly when it holds `object` with
/// `bit`: what migrations 0089 and 0095 give the sets of an existing tenant.
async fn follows(pool: &sqlx::PgPool, tenant: Uuid, tool: &str, kind: &str, on: &str, bit: i32) {
    let wrong: Vec<(String,)> = sqlx::query_as(
        "SELECT s.key FROM permission_sets s WHERE s.tenant_id = $1 \
           AND s.key NOT IN ('sellium_read_only', 'arconte_read_only') \
           AND EXISTS (SELECT 1 FROM permission_set_grants g WHERE g.permission_set_id = s.id \
                 AND g.resource_type = $2 AND g.resource_key = $3 AND (g.actions_mask & $4) = $4) \
           <> EXISTS (SELECT 1 FROM permission_set_grants t WHERE t.permission_set_id = s.id \
                 AND t.resource_type = 'tool' AND t.resource_key = $5)",
    )
    .bind(tenant)
    .bind(kind)
    .bind(on)
    .bind(bit)
    .bind(tool)
    .fetch_all(pool)
    .await
    .unwrap();
    assert!(wrong.is_empty(), "{tool} against {on}: {wrong:?}");
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn a_re_run_never_gives_back_what_an_administrator_took_from_a_set() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let base = tenant_toml(&slug, false, &[(&admin, "system_administrator")]).replace(
        "grants = [\"orders:read\"]\n",
        "grants = [\"orders:read\", \"orders:edit\", \"products:read\", \"products:edit\", \"tool.chat-console-read:execute\"]\n",
    ) + "
[[permission_sets]]
key = \"sales_agent\"
label = \"Sales\"
grants = [\"orders:read\", \"orders:edit\", \"tool.sellium-orders-cancel:execute\", \"tool.sellium-stock-adjust:execute\", \"tool.chat-console-read:execute\", \"tool.chat-console-summarize:execute\", \"tool.vantios-orders-write:execute\"]

[[permission_sets]]
key = \"managers\"
label = \"Managers\"
grants = [\"setup:manage\"]

[[permission_sets]]
key = \"editor_only\"
label = \"Editor\"
grants = [\"orders:edit\", \"tool.chat-console-read:execute\"]
";
    let file = scratch.file(&slug, &base);
    let first = provision(&file);
    assert!(first.ok, "{}", first.stderr);
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    // A new tenant holds what a migrated one does.
    for step in ["confirm", "dispatch", "cancel"] {
        let tool = format!("sellium-orders-{step}");
        follows(&pool, tenant, &tool, "object", "orders", 4).await;
    }
    // Nobody holds it by editing or creating orders: the administrator set, and the file's set.
    assert_eq!(
        holders(&pool, tenant, "vantios-orders-write").await,
        ["sales_agent", "system_administrator"]
    );
    let (read, tool) = ("chat-console-read", "chat-console-summarize");
    follows(&pool, tenant, tool, "tool", read, 1024).await;
    // `sales_agent` lists the adjustment without editing products: a file may.
    redeem(&slug, &admin).await;
    let (_, session) = login(&slug, &admin, CHOSEN_PASSWORD).await;
    let token = session["accessToken"].as_str().unwrap().to_string();
    let sets = ["operator", "sales_agent", "editor_only"];
    for set in sets {
        let held = editor_grants(&slug, &token, set).await;
        assert!(held.contains(&TAKEN_AWAY[2].to_string()), "{set}: {held:?}");
        let kept: Vec<String> = held
            .into_iter()
            .filter(|g| !TAKEN_AWAY.contains(&g.as_str()) && g != ORDERS_WRITE)
            .collect();
        let path = format!("/api/v1/permission-sets/{set}");
        let body = json!({ "grants": kept });
        let (status, body) =
            http(&slug, reqwest::Method::PUT, &path, Some(&token), Some(body)).await;
        assert_eq!(status, 200, "{body}");
    }

    // The same file again, with a set it did not have before.
    let grown = base
        + "
[[permission_sets]]
key = \"new_hands\"
label = \"New hands\"
grants = [\"orders:edit\", \"products:edit\", \"tool.chat-console-read:execute\"]
";
    let again = provision(&scratch.file(&slug, &grown));
    assert!(again.ok, "{}", again.stderr);
    // The log says what each existing set did not get back, and nothing of the sets that hold it.
    let skipped = not_added(&again.stderr);
    for set in sets {
        assert!(
            skipped.contains(&(set.to_string(), TAKEN_AWAY[2].to_string())),
            "{set}: {}",
            again.stderr
        );
    }
    assert!(
        skipped.iter().all(|(set, _)| sets.contains(&set.as_str())),
        "{}",
        again.stderr
    );
    for set in sets {
        let held = editor_grants(&slug, &token, set).await;
        assert!(
            !held.iter().any(|g| TAKEN_AWAY.contains(&g.as_str())),
            "{set}: {held:?}"
        );
    }
    assert!(skipped.contains(&("sales_agent".to_string(), ORDERS_WRITE.to_string())));
    assert_eq!(
        holders(&pool, tenant, "vantios-orders-write").await,
        ["system_administrator"]
    );
    let fresh = editor_grants(&slug, &token, "new_hands").await;
    let admins = editor_grants(&slug, &token, "system_administrator").await;
    for tool in TAKEN_AWAY {
        assert!(fresh.contains(&tool.to_string()), "{tool}: {fresh:?}");
        assert!(admins.contains(&tool.to_string()), "{tool}: {admins:?}");
    }
    let before = snapshot(&pool, tenant).await;
    assert!(provision(&scratch.file(&slug, &grown)).ok);
    assert_eq!(snapshot(&pool, tenant).await, before, "a third run");
}
