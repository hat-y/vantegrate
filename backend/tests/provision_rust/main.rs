//! `vantegrate-core-api provision --file <tenant.toml>` (T15, L187), black box: the real binary
//! (`PROVISION_BIN`) runs as the migrator role (`PROVISION_MIGRATION_DATABASE_URL`) against the
//! database the running server (`TENANCY_BASE_URL`, host `<slug>.localhost`) uses; superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`) only counts rows. Every test provisions its own tenant slug, so
//! they run in parallel on the shared database.

use std::path::{Path, PathBuf};
use std::process::Command;

use reqwest::StatusCode;
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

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

impl Run {
    /// `(email, password)` pairs of the stdout lines.
    fn passwords(&self) -> Vec<(String, String)> {
        self.stdout
            .lines()
            .map(|l| {
                let (e, p) = l.split_once('\t').unwrap_or_else(|| panic!("line {l:?}"));
                (e.to_string(), p.to_string())
            })
            .collect()
    }
}

fn provision(file: &Path) -> Run {
    let out = Command::new(var("PROVISION_BIN"))
        .args(["provision", "--file"])
        .arg(file)
        .env(
            "MIGRATION_DATABASE_URL",
            var("PROVISION_MIGRATION_DATABASE_URL"),
        )
        .env_remove("SEED_PASSWORD")
        .output()
        .expect("run provision");
    Run {
        ok: out.status.success(),
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    }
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
async fn the_first_run_creates_everything_and_prints_one_password_per_new_user() {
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

    let passwords = run.passwords();
    assert_eq!(passwords.len(), 2, "{}", run.stdout);
    assert_eq!(passwords[0].0, admin);
    assert_eq!(passwords[1].0, op);
    assert_ne!(passwords[0].1, passwords[1].1);
    for (_, p) in &passwords {
        assert!(p.len() >= 24, "strong password: {p}");
        assert!(
            !run.stderr.contains(p.as_str()),
            "stderr must not carry a password"
        );
    }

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
        assert!(passwords.iter().all(|(_, p)| !hash.contains(p.as_str())));
    }

    // The printed password logs in; the admin holds setup:manage, the operator does not.
    for (email, password) in &passwords {
        let (status, body) = login(&slug, email, password).await;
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
        let has_manage = me["user"]["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p == "setup:manage");
        assert_eq!(has_manage, *email == admin, "{email}: {me}");
        // S29: a one-time password must be replaced at the first login.
        assert_eq!(me["user"]["mustChangePassword"], true, "{email}: {me}");
        let (status, gated) = http(
            &slug,
            reqwest::Method::GET,
            "/api/v1/navigation",
            Some(token),
            None,
        )
        .await;
        assert_eq!(status, 403, "{email}: {gated}");
        assert_eq!(gated["code"], "PASSWORD_CHANGE_REQUIRED");
    }
    let flagged: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM users WHERE tenant_id = $1 AND must_change_password",
    )
    .bind(tenant)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(flagged, 2, "every provisioned user is flagged");
    let (status, _) = login(&slug, &admin, "not-the-password").await;
    assert_eq!(status, 401);
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn the_second_run_changes_nothing_and_prints_no_password() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let admin = format!("admin@{slug}.test");
    let file = scratch.file(
        &slug,
        &tenant_toml(&slug, false, &[(&admin, "system_administrator")]),
    );
    let first = provision(&file);
    assert!(first.ok, "{}", first.stderr);
    let password = first.passwords().remove(0).1;

    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    let before = snapshot(&pool, tenant).await;
    let tenants_before: i64 = sqlx::query_scalar("SELECT count(*) FROM tenants")
        .fetch_one(&pool)
        .await
        .unwrap();

    let second = provision(&file);
    assert!(second.ok, "{}", second.stderr);
    assert_eq!(second.stdout, "", "no password on a re-run");
    assert_eq!(snapshot(&pool, tenant).await, before);
    let tenants_after: i64 = sqlx::query_scalar("SELECT count(*) FROM tenants")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(tenants_after >= tenants_before, "no tenant removed");
    // The first password still works: nothing was reset.
    assert_eq!(login(&slug, &admin, &password).await.0, 200);
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn an_existing_user_is_left_untouched_and_only_the_new_user_gets_a_password() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let (admin, op) = (format!("admin@{slug}.test"), format!("op@{slug}.test"));
    let first_file = scratch.file(
        &slug,
        &tenant_toml(&slug, false, &[(&admin, "system_administrator")]),
    );
    let first = provision(&first_file);
    assert!(first.ok, "{}", first.stderr);
    let admin_password = first.passwords().remove(0).1;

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
    let printed = run.passwords();
    assert_eq!(printed.len(), 1, "{}", run.stdout);
    assert_eq!(printed[0].0, op);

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
    assert_eq!(login(&slug, &admin, &admin_password).await.0, 200);
    assert_eq!(login(&slug, &op, &printed[0].1).await.0, 200);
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

// ---- `[vantegrate_team]` (S26): the platform-only grant `tool.vantios-models:execute` ---------

const MODELS_GRANT: &str = "tool.vantios-models:execute";

/// The file of a tenant with an admin, the Vantegrate account `soporte` and an ordinary operator,
/// listing `team` under `[vantegrate_team]` (a section is written even for an empty list).
fn team_toml(slug: &str, team: &[&str]) -> String {
    let quoted: Vec<String> = team.iter().map(|e| format!("\"{e}\"")).collect();
    let mut t = tenant_toml(
        slug,
        false,
        &[
            (&format!("admin@{slug}.test"), "system_administrator"),
            (&format!("soporte@{slug}.test"), "operator"),
            (&format!("op@{slug}.test"), "operator"),
        ],
    );
    t.push_str(&format!(
        "\n[vantegrate_team]\nusers = [{}]\n",
        quoted.join(", ")
    ));
    t
}

/// `(email, sorted /me permissions)` of the user after logging in with the printed password.
async fn permissions_of(slug: &str, email: &str, password: &str) -> Vec<String> {
    let (status, body) = login(slug, email, password).await;
    assert_eq!(status, 200, "{email}: {body}");
    let token = body["accessToken"].as_str().unwrap();
    let (status, me) = http(
        slug,
        reqwest::Method::GET,
        "/api/v1/auth/me",
        Some(token),
        None,
    )
    .await;
    assert_eq!(status, 200, "{me}");
    let mut perms: Vec<String> = me["user"]["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap().to_string())
        .collect();
    perms.sort();
    perms
}

/// Emails holding the team set, sorted.
async fn team_holders(pool: &sqlx::PgPool, tenant: Uuid) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT u.email FROM user_permission_sets a \
         JOIN permission_sets s ON s.id = a.permission_set_id AND s.tenant_id = a.tenant_id \
         JOIN users u ON u.id = a.user_id AND u.tenant_id = a.tenant_id \
         WHERE a.tenant_id = $1 AND s.key = 'vantegrate_team' ORDER BY u.email",
    )
    .bind(tenant)
    .fetch_all(pool)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn the_vantegrate_team_gets_the_platform_grant_and_nobody_else_does() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let soporte = format!("soporte@{slug}.test");
    let file = scratch.file(&slug, &team_toml(&slug, &[&soporte]));
    let run = provision(&file);
    assert!(run.ok, "{}", run.stderr);

    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    let label: String = sqlx::query_scalar(
        "SELECT label FROM permission_sets WHERE tenant_id = $1 AND key = 'vantegrate_team'",
    )
    .bind(tenant)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(label, "Equipo Vantegrate");
    assert_eq!(
        team_holders(&pool, tenant).await,
        std::slice::from_ref(&soporte)
    );

    for (email, password) in run.passwords() {
        let perms = permissions_of(&slug, &email, &password).await;
        let holds = perms.iter().any(|p| p == MODELS_GRANT);
        assert_eq!(holds, email == soporte, "{email}: {perms:?}");
        // The team account reaches Setup (setup:manage), the plain operator does not.
        if email == soporte {
            assert!(perms.iter().any(|p| p == "setup:manage"), "{perms:?}");
        }
    }
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn re_running_with_the_same_team_changes_nothing() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let soporte = format!("soporte@{slug}.test");
    let file = scratch.file(&slug, &team_toml(&slug, &[&soporte]));
    assert!(provision(&file).ok);
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    let grants = |pool: sqlx::PgPool| async move {
        sqlx::query_as::<_, (String, String, i32)>(
            "SELECT resource_type, resource_key, actions_mask FROM permission_set_grants \
             WHERE tenant_id = $1 AND permission_set_id = \
               (SELECT id FROM permission_sets WHERE tenant_id = $1 AND key = 'vantegrate_team') \
             ORDER BY 1, 2",
        )
        .bind(tenant)
        .fetch_all(&pool)
        .await
        .unwrap()
    };
    let (before, before_grants) = (snapshot(&pool, tenant).await, grants(pool.clone()).await);
    assert!(before_grants.contains(&("tool".into(), "vantios-models".into(), 1024)));

    let again = provision(&file);
    assert!(again.ok, "{}", again.stderr);
    assert_eq!(again.stdout, "", "no new user, no password");
    assert_eq!(snapshot(&pool, tenant).await, before);
    assert_eq!(grants(pool.clone()).await, before_grants);
    assert_eq!(team_holders(&pool, tenant).await, [soporte]);
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn taking_a_user_out_of_the_list_revokes_the_grant_and_adding_one_gives_it() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let (soporte, op) = (format!("soporte@{slug}.test"), format!("op@{slug}.test"));
    let file = scratch.file(&slug, &team_toml(&slug, &[&soporte, &op]));
    let first = provision(&file);
    assert!(first.ok, "{}", first.stderr);
    let password_of = |email: &str| {
        first
            .passwords()
            .into_iter()
            .find(|(e, _)| e == email)
            .unwrap()
            .1
    };
    let pool = sql().await;
    let tenant = tenant_id(&pool, &slug).await.unwrap();
    assert_eq!(
        team_holders(&pool, tenant).await,
        [op.clone(), soporte.clone()]
    );

    // `op` leaves the list: revoked; `soporte` keeps it.
    let file = scratch.file(&slug, &team_toml(&slug, &[&soporte]));
    assert!(provision(&file).ok);
    assert_eq!(
        team_holders(&pool, tenant).await,
        std::slice::from_ref(&soporte)
    );
    assert!(
        !permissions_of(&slug, &op, &password_of(&op))
            .await
            .iter()
            .any(|p| p == MODELS_GRANT)
    );
    assert!(
        permissions_of(&slug, &soporte, &password_of(&soporte))
            .await
            .iter()
            .any(|p| p == MODELS_GRANT)
    );

    // An empty list revokes everyone; the set stays (nobody holds it).
    let file = scratch.file(&slug, &team_toml(&slug, &[]));
    assert!(provision(&file).ok);
    assert!(team_holders(&pool, tenant).await.is_empty());
    assert!(
        !permissions_of(&slug, &soporte, &password_of(&soporte))
            .await
            .iter()
            .any(|p| p == MODELS_GRANT)
    );

    // Listing `op` again gives it back.
    let file = scratch.file(&slug, &team_toml(&slug, &[&op]));
    assert!(provision(&file).ok);
    assert_eq!(team_holders(&pool, tenant).await, std::slice::from_ref(&op));
    assert!(
        permissions_of(&slug, &op, &password_of(&op))
            .await
            .iter()
            .any(|p| p == MODELS_GRANT)
    );
}

#[tokio::test]
#[ignore = "requires PROVISION_BIN and friends (run-rust.sh)"]
async fn a_team_file_that_could_hand_out_the_grant_otherwise_is_refused_and_nothing_is_written() {
    let scratch = Scratch::new();
    let slug = new_slug();
    let valid = team_toml(&slug, &[&format!("soporte@{slug}.test")]);
    let cases = [
        (
            "team user not declared in [[users]]",
            valid.replace(&format!("\"soporte@{slug}.test\"]"), "\"ghost@x.test\"]"),
            "must also be declared in [[users]]",
        ),
        (
            "the grant listed in an ordinary set",
            valid.replace(
                "grants = [\"orders:read\"]",
                &format!("grants = [\"orders:read\", \"{MODELS_GRANT}\"]"),
            ),
            "platform-only grant",
        ),
        (
            "the reserved set key declared by hand",
            valid.replace("key = \"operator\"", "key = \"vantegrate_team\""),
            "reserved for [vantegrate_team]",
        ),
        (
            "unknown field in the section",
            valid.replace("users = [", "sets = [\"x\"]\nusers = ["),
            "sets",
        ),
    ];
    for (name, text, expected) in cases {
        let file = scratch.file(&slug, &text);
        let run = provision(&file);
        assert!(!run.ok, "{name}");
        assert_eq!(run.stdout, "", "{name}");
        assert!(run.stderr.contains(expected), "{name}: {}", run.stderr);
        assert!(
            tenant_id(&sql().await, &slug).await.is_none(),
            "{name}: nothing written"
        );
    }
}
