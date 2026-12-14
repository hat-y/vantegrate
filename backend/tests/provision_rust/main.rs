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
    let mut cmd = Command::new(var("PROVISION_BIN"));
    cmd.args(["provision", "--file"])
        .arg(file)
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
    assert_eq!(by_table("permission_sets"), 2);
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
