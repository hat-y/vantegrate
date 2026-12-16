//! User onboarding (user-onboarding S1-S5): invitation by email, password links sent by the admin
//! or requested by the person, redeeming a link, and `/auth/register` replaced by the invitation
//! path. HTTP against the main server (`TENANCY_BASE_URL`, tenants `acme` and `globex`, its SMTP
//! settings point at the sink of the runner: `SMTP_SINK_DIR`), superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters the tenant) to inspect storage
//! and to age or deactivate fixtures, and `LIMITS_BASE_URL` (a server WITHOUT SMTP and with the
//! default budgets) for the "mailer not configured" and rate-limit cases.
//! Tests use their own users and emails, so they run in parallel on the shared tenants.

#[path = "../common/onboarding.rs"]
mod onboarding;

mod deferred_invitation;

use std::time::Duration;

use onboarding::mailbox::{self, Mail};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

const PASSWORD: &str = "Chosen-By-Me-Pass-1!";
const PLAIN_USER_PASSWORD: &str = "Plain-User-Pass-1!";

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

struct Res {
    status: StatusCode,
    content_type: String,
    retry_after: Option<String>,
    body: Value,
}

impl Res {
    fn assert_problem(&self, status: u16, code: &str) {
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
        assert_eq!(self.body["code"], code, "{}", self.body);
        assert!(
            self.content_type.starts_with("application/problem+json"),
            "{}",
            self.content_type
        );
    }
}

fn fresh_ip() -> String {
    let n = Uuid::now_v7().as_u128();
    format!(
        "10.{}.{}.{}",
        (n >> 16) as u8,
        (n >> 8) as u8,
        (n as u8).max(1)
    )
}

async fn call_at(
    base: &str,
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    json: Option<Value>,
) -> Res {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap();
    let url = format!("{}{path}", base.trim_end_matches('/'));
    // The limits server trusts this machine as a proxy; the main one ignores the header.
    let mut b = client
        .request(method, url)
        .header("host", host)
        .header("x-forwarded-for", fresh_ip());
    if let Some(t) = token {
        b = b.bearer_auth(t);
    }
    if let Some(j) = json {
        b = b.json(&j);
    }
    let res = b.send().await.expect("request");
    let status = res.status();
    let h = |n: &str| {
        res.headers()
            .get(n)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let content_type = h("content-type").unwrap_or_default();
    let retry_after = h("retry-after");
    let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    Res {
        status,
        content_type,
        retry_after,
        body,
    }
}

async fn call(
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    json: Option<Value>,
) -> Res {
    call_at(&env("TENANCY_BASE_URL"), method, host, path, token, json).await
}

async fn call_limits(
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    json: Option<Value>,
) -> Res {
    call_at(&env("LIMITS_BASE_URL"), method, host, path, token, json).await
}

fn acme() -> String {
    "acme.localhost".into()
}

fn globex() -> String {
    "globex.localhost".into()
}

async fn login_res(host: &str, email: &str, password: &str) -> Res {
    let body = json!({ "email": email, "password": password });
    call(Method::POST, host, "/api/v1/auth/login", None, Some(body)).await
}

async fn login(host: &str, email: &str, password: &str) -> String {
    let res = login_res(host, email, password).await;
    assert_eq!(res.status, 200, "login {email}: {}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

async fn admin() -> String {
    login(
        &acme(),
        &env("CONTRACT_USERNAME"),
        &env("CONTRACT_PASSWORD"),
    )
    .await
}

fn key(prefix: &str) -> String {
    format!("{prefix}-{}", &Uuid::now_v7().simple().to_string()[20..])
}

fn email(prefix: &str) -> String {
    format!("{}@example.test", key(prefix))
}

async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .expect("connect as the owner role")
}

async fn count(pool: &sqlx::PgPool, query: &str, bind: &str) -> i64 {
    sqlx::query_scalar(query)
        .bind(bind)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn users_with_email(pool: &sqlx::PgPool, email: &str) -> i64 {
    count(pool, "SELECT count(*) FROM users WHERE email = $1", email).await
}

async fn tokens_of(pool: &sqlx::PgPool, email: &str) -> i64 {
    count(
        pool,
        "SELECT count(*) FROM password_tokens t JOIN users u ON u.id = t.user_id WHERE u.email = $1",
        email,
    )
    .await
}

/// Invites a user as the fixture admin; asserts 201.
async fn invite(admin: &str, email: &str, sets: &[&str]) -> Value {
    let body = json!({ "name": "Ana Onboarding", "email": email, "permissionSetKeys": sets });
    let res = call(
        Method::POST,
        &acme(),
        "/api/v1/admin/users",
        Some(admin),
        Some(body),
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
    res.body
}

/// A user with a password and no capability, created the production way.
async fn plain_user(admin: &str) -> (String, String, String) {
    let email = email("plain");
    let body = onboarding::register_user(
        &env("TENANCY_BASE_URL"),
        &acme(),
        admin,
        &email,
        "Plain User",
        PLAIN_USER_PASSWORD,
    )
    .await;
    let token = login(&acme(), &email, PLAIN_USER_PASSWORD).await;
    (body["id"].as_str().unwrap().to_string(), email, token)
}

async fn redeem(host: &str, token: &str, password: &str) -> Res {
    let body = json!({ "token": token, "newPassword": password });
    call(
        Method::POST,
        host,
        "/api/v1/auth/password/reset",
        None,
        Some(body),
    )
    .await
}

async fn token_info(host: &str, token: &str) -> Res {
    let path = format!("/api/v1/auth/password/token/{token}");
    call(Method::GET, host, &path, None, None).await
}

fn token_in(mail: &Mail) -> String {
    mailbox::token_of(mail)
}

/// Waits a moment and asserts nothing (else) arrived for `email`.
async fn assert_mails(email: &str, expected: usize) {
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert_eq!(
        mailbox::mails_to(email).len(),
        expected,
        "mails sent to {email}"
    );
}

async fn new_set(admin: &str, set_key: &str) {
    let body = json!({ "key": set_key, "label": format!("Set {set_key}"), "grants": ["tool.onboarding-probe:execute"] });
    let res = call(
        Method::POST,
        &acme(),
        "/api/v1/permission-sets",
        Some(admin),
        Some(body),
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
}

// --- S1, S3, S4: the invitation -------------------------------------------------------------

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn inviting_a_user_sends_exactly_one_email_with_a_working_link_and_stores_only_a_hash() {
    let admin = admin().await;
    let set_key = key("onb-set");
    new_set(&admin, &set_key).await;
    let who = email("invite");
    let created = invite(&admin, &who, &[&set_key, &set_key]).await;
    assert_eq!(created["email"], who);
    assert_eq!(created["displayName"], "Ana Onboarding");
    assert_eq!(
        created["permissionSetKeys"],
        json!([set_key]),
        "duplicates collapse"
    );
    let expires =
        chrono::DateTime::parse_from_rfc3339(created["expiresAt"].as_str().unwrap()).unwrap();
    let left = expires.signed_duration_since(chrono::Utc::now());
    assert!(
        left > chrono::Duration::minutes(47 * 60 + 59) && left <= chrono::Duration::hours(48),
        "invitation lives 48 h, got {left}"
    );
    assert!(
        created.get("token").is_none() && !created.to_string().contains("token"),
        "{created}"
    );

    let mails = mailbox::wait_for_mails(&who, 1).await;
    assert_mails(&who, 1).await;
    let mail = &mails[0];
    let pool = sql().await;
    let tenant_name: String = sqlx::query_scalar("SELECT name FROM tenants WHERE slug = 'acme'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        mail.subject,
        format!("Te invitaron a Vantegrate · {tenant_name}")
    );
    assert!(mail.text.contains("Crear mi contraseña"), "{}", mail.text);
    assert!(mail.text.contains("48 horas"), "{}", mail.text);
    assert!(mail.html.contains("Crear mi contraseña"), "{}", mail.html);
    assert!(
        mail.html.contains("src=\"cid:vantegrate-logo\""),
        "{}",
        mail.html
    );
    assert!(!mail.html.contains("<script"), "{}", mail.html);
    for segment in mail.html.split("src=\"").skip(1) {
        let src = segment.split('"').next().unwrap_or("");
        assert!(
            src.starts_with("cid:"),
            "email images must be inline cid: only, got {src:?}"
        );
    }
    let link = mailbox::link_of(mail);
    assert!(
        link.starts_with("http://acme.localhost:3000/restablecer-contrasena?token="),
        "{link}"
    );
    let token = token_in(mail);
    assert_eq!(token.len(), 43, "32 bytes in base64url: {token}");

    // The link is valid and tells its holder what it is for, without more than they need.
    let info = token_info(&acme(), &token).await;
    assert_eq!(info.status, 200, "{}", info.body);
    assert_eq!(info.body["purpose"], "invite");
    assert_eq!(info.body["displayName"], "Ana Onboarding");
    assert_eq!(
        info.body["emailMasked"],
        format!("{}***@example.test", &who[..1])
    );
    assert!(info.body.get("email").is_none());

    // Stored: user without a usable password, flagged, sets assigned, link as SHA-256 only.
    let (must_change, sets): (bool, i64) = sqlx::query_as(
        "SELECT u.must_change_password, (SELECT count(*) FROM user_permission_sets p \
         WHERE p.user_id = u.id) FROM users u WHERE u.email = $1",
    )
    .bind(&who)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(
        must_change && sets == 1,
        "must_change={must_change} sets={sets}"
    );
    let stored: (String, bool, String) = sqlx::query_as(
        "SELECT t.purpose, t.token_hash = encode(sha256(convert_to($2, 'UTF8')), 'hex'), t.token_hash \
         FROM password_tokens t JOIN users u ON u.id = t.user_id WHERE u.email = $1",
    )
    .bind(&who)
    .bind(&token)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored.0, "invite");
    assert!(stored.1, "token_hash is the SHA-256 hex of the token");
    assert_ne!(stored.2, token);
    let audit: Value = sqlx::query_scalar(
        "SELECT after FROM setup_audit_trail WHERE action = 'user_invite' AND after->>'email' = $1",
    )
    .bind(&who)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(!audit.to_string().contains(&token), "{audit}");

    // Until the link is used nobody can log in as the new user, whatever they try.
    for attempt in ["", PASSWORD, "password", &token] {
        let res = login_res(&acme(), &who, attempt).await;
        assert!(
            res.status == 401 || res.status == 400,
            "{}: {}",
            res.status,
            res.body
        );
    }

    // Using it sets the password, lifts the flag and gives the user the assigned set.
    let res = redeem(&acme(), &token, PASSWORD).await;
    assert_eq!(res.status, 204, "{}", res.body);
    let session = login(&acme(), &who, PASSWORD).await;
    let me = call(
        Method::GET,
        &acme(),
        "/api/v1/auth/me",
        Some(&session),
        None,
    )
    .await;
    assert_eq!(me.body["user"]["mustChangePassword"], false, "{}", me.body);
    assert!(
        me.body["user"]["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p == "tool.onboarding-probe:execute"),
        "{}",
        me.body
    );
    let audit_rows = count(
        &pool,
        "SELECT count(*) FROM setup_audit_trail WHERE action = 'password_reset' AND target_key = $1",
        created["id"].as_str().unwrap(),
    )
    .await;
    assert_eq!(audit_rows, 1);
}

// --- S4: single use, expiry, tenant, policy --------------------------------------------------

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn a_link_works_once_and_the_second_use_changes_nothing() {
    let admin = admin().await;
    let who = email("once");
    invite(&admin, &who, &[]).await;
    let token = token_in(&mailbox::wait_for_mails(&who, 1).await[0]);

    let first = redeem(&acme(), &token, PASSWORD).await;
    assert_eq!(first.status, 204, "{}", first.body);
    let again = redeem(&acme(), &token, "Another-Pass-9999!").await;
    again.assert_problem(410, "LINK_INVALID");
    assert_eq!(token_info(&acme(), &token).await.status, 410);
    login(&acme(), &who, PASSWORD).await;
    assert_eq!(
        login_res(&acme(), &who, "Another-Pass-9999!").await.status,
        401
    );
    let used: bool = sqlx::query_scalar(
        "SELECT t.used_at IS NOT NULL FROM password_tokens t JOIN users u ON u.id = t.user_id WHERE u.email = $1",
    )
    .bind(&who)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert!(used);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn two_simultaneous_uses_of_one_link_get_one_success_and_one_410() {
    let admin = admin().await;
    let who = email("race");
    invite(&admin, &who, &[]).await;
    let token = token_in(&mailbox::wait_for_mails(&who, 1).await[0]);
    let host = acme();
    let (a, b) = tokio::join!(
        redeem(&host, &token, "Race-Pass-Alpha-1!"),
        redeem(&host, &token, "Race-Pass-Beta-22!")
    );
    let mut statuses = [a.status.as_u16(), b.status.as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [204, 410], "{} / {}", a.body, b.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn an_expired_link_is_410_and_leaves_the_user_and_the_link_as_they_were() {
    let admin = admin().await;
    let who = email("expired");
    invite(&admin, &who, &[]).await;
    let token = token_in(&mailbox::wait_for_mails(&who, 1).await[0]);
    let pool = sql().await;
    sqlx::query(
        "UPDATE password_tokens SET expires_at = now() - interval '1 minute' \
         WHERE user_id = (SELECT id FROM users WHERE email = $1)",
    )
    .bind(&who)
    .execute(&pool)
    .await
    .unwrap();

    redeem(&acme(), &token, PASSWORD)
        .await
        .assert_problem(410, "LINK_EXPIRED");
    token_info(&acme(), &token)
        .await
        .assert_problem(410, "LINK_EXPIRED");
    assert_eq!(login_res(&acme(), &who, PASSWORD).await.status, 401);
    let (must_change, used): (bool, bool) = sqlx::query_as(
        "SELECT u.must_change_password, t.used_at IS NOT NULL FROM users u \
         JOIN password_tokens t ON t.user_id = u.id WHERE u.email = $1",
    )
    .bind(&who)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(must_change && !used);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn a_link_of_another_tenant_is_refused_like_an_unknown_one_and_stays_usable_at_home() {
    let admin = admin().await;
    let who = email("tenant");
    invite(&admin, &who, &[]).await;
    let token = token_in(&mailbox::wait_for_mails(&who, 1).await[0]);

    let foreign = redeem(&globex(), &token, PASSWORD).await;
    foreign.assert_problem(410, "LINK_INVALID");
    let unknown = redeem(&globex(), &"x".repeat(43), PASSWORD).await;
    assert_eq!(
        foreign.body["detail"], unknown.body["detail"],
        "same answer as an unknown link"
    );
    token_info(&globex(), &token)
        .await
        .assert_problem(410, "LINK_INVALID");
    assert_eq!(login_res(&globex(), &who, PASSWORD).await.status, 401);
    // Nothing was spent: the link still works in its own tenant.
    assert_eq!(token_info(&acme(), &token).await.status, 200);
    assert_eq!(redeem(&acme(), &token, PASSWORD).await.status, 204);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn a_new_password_must_meet_the_policy_and_a_refusal_does_not_spend_the_link() {
    let admin = admin().await;
    let who = email("policy");
    invite(&admin, &who, &[]).await;
    let token = token_in(&mailbox::wait_for_mails(&who, 1).await[0]);

    for (body, pointer) in [
        (
            json!({ "token": token, "newPassword": "Sh0rt!" }),
            "/newPassword",
        ),
        (json!({ "token": token, "newPassword": "" }), "/newPassword"),
        (
            json!({ "token": token, "newPassword": who }),
            "/newPassword",
        ),
        (json!({ "token": "", "newPassword": PASSWORD }), "/token"),
        (
            json!({ "token": token, "newPassword": "a".repeat(1025) }),
            "/newPassword",
        ),
    ] {
        let res = call(
            Method::POST,
            &acme(),
            "/api/v1/auth/password/reset",
            None,
            Some(body),
        )
        .await;
        res.assert_problem(400, "VALIDATION_ERROR");
        let pointers: Vec<&str> = res.body["errors"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["pointer"].as_str().unwrap())
            .collect();
        assert!(pointers.contains(&pointer), "{pointer}: {}", res.body);
    }
    let not_json = call_raw(&acme(), "/api/v1/auth/password/reset", "{").await;
    assert_eq!(not_json, 400);
    assert_eq!(
        token_info(&acme(), &token).await.status,
        200,
        "the link is still alive"
    );
    assert_eq!(login_res(&acme(), &who, PASSWORD).await.status, 401);
    // Eight characters are enough when the strength reaches «Media» (S6).
    assert_eq!(redeem(&acme(), &token, "Zq7!mK2p").await.status, 204);
}

/// The `errors` entries of a PASSWORD_TOO_WEAK problem as `(level, hints)`.
fn weakness(res: &Res) -> (i64, Vec<String>) {
    let details: Vec<&str> = res.body["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            assert_eq!(e["pointer"], "/newPassword", "{}", res.body);
            e["detail"].as_str().unwrap()
        })
        .collect();
    let level = details
        .iter()
        .find_map(|d| d.strip_prefix("level:"))
        .expect("a level entry")
        .parse()
        .unwrap();
    let hints = details
        .iter()
        .filter_map(|d| d.strip_prefix("hint:"))
        .map(str::to_string)
        .collect();
    (level, hints)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn a_weak_new_password_is_refused_with_level_and_hints_and_leaves_link_and_hash_alone() {
    let admin = admin().await;
    let who = email("weak");
    invite(&admin, &who, &[]).await;
    let token = token_in(&mailbox::wait_for_mails(&who, 1).await[0]);
    let pool = sql().await;
    let hash_of = |pool: sqlx::PgPool, who: String| async move {
        sqlx::query_scalar::<_, String>("SELECT password_hash FROM users WHERE email = $1")
            .bind(who)
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    let before = hash_of(pool.clone(), who.clone()).await;

    // Common, sequential, a year of the client's name, and derived from the email: all level 0.
    for weak in [
        "12345678",
        "password123",
        "acme2024!",
        &format!("{}Xx", who.split('@').next().unwrap()),
    ] {
        let res = redeem(&acme(), &token, weak).await;
        res.assert_problem(400, "PASSWORD_TOO_WEAK");
        let (level, hints) = weakness(&res);
        assert!(level < 2, "{weak}: level {level}");
        assert!(!hints.is_empty(), "{weak}: {}", res.body);
        assert_eq!(hash_of(pool.clone(), who.clone()).await, before, "{weak}");
        assert_eq!(
            token_info(&acme(), &token).await.status,
            200,
            "the link survives {weak}"
        );
    }
    let res = redeem(&acme(), &token, "12345678").await;
    let (level, hints) = weakness(&res);
    assert_eq!(level, 0);
    assert!(hints.contains(&"avoid_common".to_string()), "{hints:?}");
    assert!(hints.contains(&"avoid_sequence".to_string()), "{hints:?}");
    assert_eq!(login_res(&acme(), &who, "12345678").await.status, 401);

    // Any character is allowed (S7): spaces, accents and emoji in a passphrase.
    assert_eq!(
        redeem(&acme(), &token, "ñandú árbol 😀 secreto")
            .await
            .status,
        204
    );
    assert_eq!(
        login_res(&acme(), &who, "ñandú árbol 😀 secreto")
            .await
            .status,
        200
    );
}

async fn call_raw(host: &str, path: &str, raw_body: &str) -> u16 {
    reqwest::Client::new()
        .post(format!("{}{path}", env("TENANCY_BASE_URL")))
        .header("host", host)
        .header("content-type", "application/json")
        .body(raw_body.to_string())
        .send()
        .await
        .unwrap()
        .status()
        .as_u16()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn an_unknown_token_is_a_410_with_nothing_to_enumerate() {
    for token in ["x".repeat(43), "a".repeat(300), "not-a-token".to_string()] {
        token_info(&acme(), &token)
            .await
            .assert_problem(410, "LINK_INVALID");
        redeem(&acme(), &token, PASSWORD)
            .await
            .assert_problem(410, "LINK_INVALID");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn redeeming_a_link_revokes_every_session_and_replaces_the_old_password() {
    let admin = admin().await;
    let (user_id, who, _) = plain_user(&admin).await;
    // Two live sessions (two logins = two refresh families).
    let mut refresh = Vec::new();
    for _ in 0..2 {
        let res = login_res(&acme(), &who, PLAIN_USER_PASSWORD).await;
        refresh.push(res.body["refreshToken"].as_str().unwrap().to_string());
    }
    let path = format!("/api/v1/admin/users/{user_id}/password-link");
    let sent = call(Method::POST, &acme(), &path, Some(&admin), None).await;
    assert_eq!(sent.status, 202, "{}", sent.body);
    let mails = mailbox::wait_for_mails(&who, 2).await; // the invitation of plain_user + this one
    let token = token_in(mails.last().unwrap());

    let pool = sql().await;
    let live = || {
        count(
            &pool,
            "SELECT count(*) FROM refresh_tokens r JOIN users u ON u.id = r.user_id \
         WHERE u.email = $1 AND r.revoked_at IS NULL",
            &who,
        )
    };
    assert_eq!(live().await, 3, "the fixture login plus the two above");
    assert_eq!(redeem(&acme(), &token, PASSWORD).await.status, 204);
    assert_eq!(live().await, 0, "every session is revoked");
    for r in &refresh {
        // Through the limits server (its own per-IP budget; same database).
        let body = json!({ "refreshToken": r });
        let res = call_limits(
            Method::POST,
            &acme(),
            "/api/v1/auth/refresh",
            None,
            Some(body),
        )
        .await;
        assert_eq!(
            res.status, 401,
            "session survived the password reset: {}",
            res.body
        );
    }
    assert_eq!(
        login_res(&acme(), &who, PLAIN_USER_PASSWORD).await.status,
        401,
        "old password"
    );
    login(&acme(), &who, PASSWORD).await;
}

// --- S2: forgot ------------------------------------------------------------------------------

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn forgot_answers_the_same_for_a_known_and_an_unknown_email_and_mails_only_the_known() {
    let admin = admin().await;
    let (_, known, _) = plain_user(&admin).await;
    let unknown = email("nobody");
    let pool = sql().await;

    let forgot = |who: String| async move {
        let body = json!({ "email": who });
        call(
            Method::POST,
            &acme(),
            "/api/v1/auth/password/forgot",
            None,
            Some(body),
        )
        .await
    };
    let a = forgot(known.clone()).await;
    let b = forgot(unknown.clone()).await;
    assert_eq!(
        (a.status.as_u16(), b.status.as_u16()),
        (202, 202),
        "{} / {}",
        a.body,
        b.body
    );
    assert_eq!(a.body, b.body);
    assert_eq!(a.body, json!({ "ok": true }));
    assert_eq!(a.content_type, b.content_type);

    // The known user gets one recovery mail (plus the invitation they started with).
    let mails = mailbox::wait_for_mails(&known, 2).await;
    assert_mails(&known, 2).await;
    let recovery = mails.last().unwrap();
    assert_eq!(recovery.subject, "Restablecer tu contraseña");
    assert!(recovery.text.contains("1 hora") && recovery.text.contains("ignorá este correo"));
    assert!(
        mailbox::link_of(recovery)
            .starts_with("http://acme.localhost:3000/restablecer-contrasena?token=")
    );
    assert_mails(&unknown, 0).await;
    assert_eq!(users_with_email(&pool, &unknown).await, 0);
    assert_eq!(
        tokens_of(&pool, &unknown).await,
        0,
        "nothing stored for an unknown email"
    );

    let token = token_in(recovery);
    let info = token_info(&acme(), &token).await;
    assert_eq!(info.body["purpose"], "reset", "{}", info.body);
    assert_eq!(redeem(&acme(), &token, PASSWORD).await.status, 204);
    login(&acme(), &known, PASSWORD).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn forgot_for_an_inactive_user_or_another_tenants_user_sends_nothing_and_looks_the_same() {
    let admin = admin().await;
    let (_, inactive, _) = plain_user(&admin).await;
    let pool = sql().await;
    sqlx::query("UPDATE users SET is_active = false WHERE email = $1")
        .bind(&inactive)
        .execute(&pool)
        .await
        .unwrap();
    let (_, elsewhere, _) = plain_user(&admin).await; // a user of acme, asked for in globex
    let before = (
        mailbox::mails_to(&inactive).len(),
        mailbox::mails_to(&elsewhere).len(),
    );
    for (host, who) in [(acme(), &inactive), (globex(), &elsewhere)] {
        let body = json!({ "email": who });
        let res = call(
            Method::POST,
            &host,
            "/api/v1/auth/password/forgot",
            None,
            Some(body),
        )
        .await;
        assert_eq!(res.status, 202, "{}", res.body);
        assert_eq!(res.body, json!({ "ok": true }));
    }
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert_eq!(
        (
            mailbox::mails_to(&inactive).len(),
            mailbox::mails_to(&elsewhere).len()
        ),
        before
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn forgot_validates_the_body_and_a_newer_link_replaces_the_older_one() {
    let admin = admin().await;
    let (_, who, _) = plain_user(&admin).await;
    for body in [
        json!({}),
        json!({ "email": "not-an-email" }),
        json!({ "email": "" }),
    ] {
        let res = call(
            Method::POST,
            &acme(),
            "/api/v1/auth/password/forgot",
            None,
            Some(body),
        )
        .await;
        res.assert_problem(400, "VALIDATION_ERROR");
    }
    let ask = || async {
        let body = json!({ "email": who });
        call(
            Method::POST,
            &acme(),
            "/api/v1/auth/password/forgot",
            None,
            Some(body),
        )
        .await
    };
    assert_eq!(ask().await.status, 202);
    let first = token_in(mailbox::wait_for_mails(&who, 2).await.last().unwrap());
    assert_eq!(ask().await.status, 202);
    let second = token_in(mailbox::wait_for_mails(&who, 3).await.last().unwrap());
    assert_ne!(first, second);
    redeem(&acme(), &first, PASSWORD)
        .await
        .assert_problem(410, "LINK_INVALID");
    assert_eq!(redeem(&acme(), &second, PASSWORD).await.status, 204);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn forgot_is_budgeted_per_email_and_per_ip_without_regard_to_the_email_existing() {
    // Per email+tenant: 3 per hour, then 429 with Retry-After; another email is unaffected.
    let target = email("limit");
    let ask = |who: String| async move {
        let body = json!({ "email": who });
        call_limits(
            Method::POST,
            &acme(),
            "/api/v1/auth/password/forgot",
            None,
            Some(body),
        )
        .await
    };
    for i in 0..3 {
        assert_eq!(ask(target.clone()).await.status, 202, "{i}");
    }
    let limited = ask(target.clone()).await;
    limited.assert_problem(429, "RATE_LIMITED");
    assert!(limited.retry_after.is_some());
    assert_eq!(ask(email("limit-other")).await.status, 202);
    assert_eq!(
        ask(target.to_uppercase()).await.status,
        429,
        "case does not buy a new budget"
    );

    // Per IP: 10 per 15 minutes, whichever emails. One fixed address for this part.
    let ip = fresh_ip();
    let from_ip = |who: String| {
        let ip = ip.clone();
        async move {
            let client = reqwest::Client::new();
            let res = client
                .post(format!(
                    "{}/api/v1/auth/password/forgot",
                    env("LIMITS_BASE_URL")
                ))
                .header("host", acme())
                .header("x-forwarded-for", ip)
                .json(&json!({ "email": who }))
                .send()
                .await
                .unwrap();
            res.status().as_u16()
        }
    };
    for i in 0..10 {
        assert_eq!(from_ip(email("ip")).await, 202, "{i}");
    }
    assert_eq!(from_ip(email("ip")).await, 429);
}

// --- S3: the mailer is not configured --------------------------------------------------------

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn without_a_mailer_admin_actions_say_so_with_a_503_and_keep_what_was_saved() {
    let admin = admin().await;
    let who = email("nomail");
    let body = json!({ "name": "No Mail", "email": who, "permissionSetKeys": [] });
    let res = call_limits(
        Method::POST,
        &acme(),
        "/api/v1/admin/users",
        Some(&admin),
        Some(body.clone()),
    )
    .await;
    res.assert_problem(503, "EMAIL_NOT_SENT");
    assert!(!res.body.to_string().contains("token"), "{}", res.body);
    // The user was saved (the admin resends the link), so a second invitation is a conflict.
    let pool = sql().await;
    assert_eq!(users_with_email(&pool, &who).await, 1);
    assert_eq!(tokens_of(&pool, &who).await, 1);
    let again = call_limits(
        Method::POST,
        &acme(),
        "/api/v1/admin/users",
        Some(&admin),
        Some(body),
    )
    .await;
    again.assert_problem(409, "CONFLICT");
    let id: Uuid = sqlx::query_scalar("SELECT id FROM users WHERE email = $1")
        .bind(&who)
        .fetch_one(&pool)
        .await
        .unwrap();
    let path = format!("/api/v1/admin/users/{id}/password-link");
    let link = call_limits(Method::POST, &acme(), &path, Some(&admin), None).await;
    link.assert_problem(503, "EMAIL_NOT_SENT");
    // A public request stays uniform and creates nothing it cannot deliver.
    let forgot = call_limits(
        Method::POST,
        &acme(),
        "/api/v1/auth/password/forgot",
        None,
        Some(json!({ "email": who })),
    )
    .await;
    assert_eq!(
        (forgot.status.as_u16(), forgot.body),
        (202, json!({ "ok": true }))
    );
}

// --- S1/S2: the admin actions ----------------------------------------------------------------

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn the_admin_actions_need_setup_manage_and_a_session() {
    let admin = admin().await;
    let (user_id, _, plain) = plain_user(&admin).await;
    let pool = sql().await;
    let victim = email("denied");
    let body = json!({ "name": "Denied", "email": victim, "permissionSetKeys": [] });
    let path = format!("/api/v1/admin/users/{user_id}/password-link");
    let mails_before = mailbox::mails_to(&victim).len();

    let denied = call(
        Method::POST,
        &acme(),
        "/api/v1/admin/users",
        Some(&plain),
        Some(body.clone()),
    )
    .await;
    denied.assert_problem(403, "FORBIDDEN");
    call(
        Method::POST,
        &acme(),
        "/api/v1/admin/users",
        None,
        Some(body),
    )
    .await
    .assert_problem(401, "UNAUTHORIZED");
    call(Method::POST, &acme(), &path, Some(&plain), None)
        .await
        .assert_problem(403, "FORBIDDEN");
    call(Method::POST, &acme(), &path, None, None)
        .await
        .assert_problem(401, "UNAUTHORIZED");
    assert_eq!(
        users_with_email(&pool, &victim).await,
        0,
        "nothing was created"
    );
    assert_eq!(mailbox::mails_to(&victim).len(), mails_before);
    let own_links: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM password_tokens WHERE user_id = $1 AND purpose = 'reset'",
    )
    .bind(Uuid::parse_str(&user_id).unwrap())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(own_links, 0, "a refused password-link stores nothing");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn a_duplicate_email_is_a_409_and_a_rejected_invitation_stores_and_sends_nothing() {
    let admin = admin().await;
    let pool = sql().await;
    let who = email("dup");
    invite(&admin, &who, &[]).await;
    mailbox::wait_for_mails(&who, 1).await;

    let post = |body: Value| {
        let admin = admin.clone();
        async move {
            call(
                Method::POST,
                &acme(),
                "/api/v1/admin/users",
                Some(&admin),
                Some(body),
            )
            .await
        }
    };
    let dup = post(json!({ "name": "Again", "email": who, "permissionSetKeys": [] })).await;
    dup.assert_problem(409, "CONFLICT");
    let shouting =
        post(json!({ "name": "Again", "email": who.to_uppercase(), "permissionSetKeys": [] }))
            .await;
    shouting.assert_problem(409, "CONFLICT");
    assert_eq!(users_with_email(&pool, &who).await, 1);
    assert_eq!(tokens_of(&pool, &who).await, 1);
    assert_mails(&who, 1).await;

    // An unknown permission set is a 404 and nothing is created.
    let fresh = email("badset");
    post(json!({ "name": "Bad Set", "email": fresh, "permissionSetKeys": ["no-such-set"] }))
        .await
        .assert_problem(404, "PERMISSION_SET_NOT_FOUND");
    // Invalid bodies are 400s with a pointer each.
    for (body, pointer) in [
        (json!({ "email": fresh }), "/name"),
        (json!({ "name": "  ", "email": fresh }), "/name"),
        (json!({ "name": "X", "email": "nope" }), "/email"),
        (json!({ "name": "X", "email": "" }), "/email"),
        (
            json!({ "name": "X", "email": fresh, "permissionSetKeys": [""] }),
            "/permissionSetKeys/0",
        ),
    ] {
        let res = post(body).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(
            res.body["errors"].to_string().contains(pointer),
            "{pointer}: {}",
            res.body
        );
    }
    assert_eq!(users_with_email(&pool, &fresh).await, 0);
    assert_mails(&fresh, 0).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn the_admin_can_resend_the_invitation_and_the_newest_link_is_the_only_one_alive() {
    let admin = admin().await;
    let who = email("resend");
    let created = invite(&admin, &who, &[]).await;
    let first = token_in(&mailbox::wait_for_mails(&who, 1).await[0]);
    let path = format!(
        "/api/v1/admin/users/{}/password-link",
        created["id"].as_str().unwrap()
    );

    let res = call(Method::POST, &acme(), &path, Some(&admin), None).await;
    assert_eq!(res.status, 202, "{}", res.body);
    assert_eq!(
        res.body["purpose"], "invite",
        "never set a password: it is the invitation again"
    );
    assert!(
        res.body.get("token").is_none() && res.body.get("link").is_none(),
        "{}",
        res.body
    );
    let expires =
        chrono::DateTime::parse_from_rfc3339(res.body["expiresAt"].as_str().unwrap()).unwrap();
    assert!(expires.signed_duration_since(chrono::Utc::now()) > chrono::Duration::hours(47));
    let mails = mailbox::wait_for_mails(&who, 2).await;
    assert!(mails[1].subject.starts_with("Te invitaron a Vantegrate · "));
    let second = token_in(&mails[1]);
    assert_ne!(first, second);
    token_info(&acme(), &first)
        .await
        .assert_problem(410, "LINK_INVALID");
    assert_eq!(redeem(&acme(), &second, PASSWORD).await.status, 204);

    // Having a password now, the same action sends a one-hour recovery link.
    let after = call(Method::POST, &acme(), &path, Some(&admin), None).await;
    assert_eq!(
        (after.status.as_u16(), after.body["purpose"].clone()),
        (202, json!("reset"))
    );
    let recovery = mailbox::wait_for_mails(&who, 3).await;
    assert_eq!(recovery[2].subject, "Restablecer tu contraseña");
    let expires =
        chrono::DateTime::parse_from_rfc3339(after.body["expiresAt"].as_str().unwrap()).unwrap();
    assert!(expires.signed_duration_since(chrono::Utc::now()) <= chrono::Duration::hours(1));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn password_link_refuses_unknown_foreign_and_inactive_users() {
    let admin = admin().await;
    let (user_id, who, _) = plain_user(&admin).await;
    let pool = sql().await;
    for id in [Uuid::now_v7().to_string(), "not-a-uuid".to_string()] {
        let path = format!("/api/v1/admin/users/{id}/password-link");
        call(Method::POST, &acme(), &path, Some(&admin), None)
            .await
            .assert_problem(404, "USER_NOT_FOUND");
    }
    // A user of acme through globex's admin context is just as unknown.
    let globex_admin = login(
        &globex(),
        &env("CONTRACT_USERNAME"),
        &env("CONTRACT_PASSWORD"),
    )
    .await;
    let path = format!("/api/v1/admin/users/{user_id}/password-link");
    call(Method::POST, &globex(), &path, Some(&globex_admin), None)
        .await
        .assert_problem(404, "USER_NOT_FOUND");
    sqlx::query("UPDATE users SET is_active = false WHERE email = $1")
        .bind(&who)
        .execute(&pool)
        .await
        .unwrap();
    call(Method::POST, &acme(), &path, Some(&admin), None)
        .await
        .assert_problem(409, "USER_INACTIVE");
    assert_mails(&who, 1).await; // only the invitation it started with
}

// --- S5: register is the invitation path -----------------------------------------------------

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn register_invites_instead_of_storing_a_password_somebody_else_typed() {
    let admin = admin().await;
    let pool = sql().await;

    // A typed password is refused outright and nothing is created.
    let typed = email("typed");
    let body = json!({ "email": typed, "password": "Typed-By-Admin-1!", "displayName": "Typed" });
    let res = call(
        Method::POST,
        &acme(),
        "/api/v1/auth/register",
        Some(&admin),
        Some(body),
    )
    .await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert!(
        res.body["errors"].to_string().contains("/password"),
        "{}",
        res.body
    );
    assert_eq!(users_with_email(&pool, &typed).await, 0);
    assert_eq!(
        login_res(&acme(), &typed, "Typed-By-Admin-1!").await.status,
        401
    );
    assert_mails(&typed, 0).await;

    // Without it: 201 in the old shape, one invitation, no way in until the link is used.
    let who = email("registered");
    let body = json!({ "email": who, "displayName": "Registered" });
    let res = call(
        Method::POST,
        &acme(),
        "/api/v1/auth/register",
        Some(&admin),
        Some(body.clone()),
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
    assert_eq!(res.body["email"], who);
    assert_eq!(res.body["displayName"], "Registered");
    assert_eq!(res.body["roleKey"], Value::Null);
    assert!(res.body["id"].as_str().is_some());
    let mails = mailbox::wait_for_mails(&who, 1).await;
    assert_mails(&who, 1).await;
    assert!(mails[0].subject.starts_with("Te invitaron a Vantegrate"));
    assert_eq!(login_res(&acme(), &who, PASSWORD).await.status, 401);
    assert_eq!(
        redeem(&acme(), &token_in(&mails[0]), PASSWORD).await.status,
        204
    );
    login(&acme(), &who, PASSWORD).await;

    // Existing email: 409 and nothing new.
    let again = call(
        Method::POST,
        &acme(),
        "/api/v1/auth/register",
        Some(&admin),
        Some(body),
    )
    .await;
    again.assert_problem(409, "CONFLICT");
    assert_eq!(tokens_of(&pool, &who).await, 1);
    assert_mails(&who, 1).await;
}

// --- Hardening: Host-header injection, deactivated user, superseded links --------------------

/// The configured template of the contract server (`http://{slug}.localhost:3000`).
const ACME_LINK_PREFIX: &str = "http://acme.localhost:3000/restablecer-contrasena?token=";

/// A request with an extra header (the helpers above only set `Host`).
async fn call_with_headers(
    method: Method,
    host: &str,
    extra: &[(&str, &str)],
    path: &str,
    token: Option<&str>,
    json: Option<Value>,
) -> Res {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap();
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client
        .request(method, url)
        .header("host", host)
        .header("x-forwarded-for", fresh_ip());
    for (k, v) in extra {
        b = b.header(*k, *v);
    }
    if let Some(t) = token {
        b = b.bearer_auth(t);
    }
    if let Some(j) = json {
        b = b.json(&j);
    }
    let res = b.send().await.expect("request");
    let status = res.status();
    let content_type = res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    Res {
        status,
        content_type,
        retry_after: None,
        body,
    }
}

fn assert_link_is_the_configured_one(mail: &Mail) {
    let link = mailbox::link_of(mail);
    assert!(
        link.starts_with(ACME_LINK_PREFIX),
        "link must come from the configured template: {link}"
    );
    for part in [&mail.text, &mail.html] {
        assert!(!part.contains("evil.test"), "attacker host leaked: {part}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn a_hostile_host_or_forwarded_host_never_reaches_the_link_in_the_mail() {
    let admin = admin().await;
    let variants: [(&str, &[(&str, &str)]); 4] = [
        ("acme.localhost:3000", &[("x-forwarded-host", "evil.test")]),
        (
            "acme.localhost:3000",
            &[
                ("x-forwarded-host", "evil.test"),
                ("forwarded", "host=evil.test;proto=https"),
            ],
        ),
        // Any port still resolves the tenant: the link must not echo it.
        ("acme.localhost:9", &[("x-forwarded-host", "evil.test")]),
        (
            "ACME.localhost",
            &[
                ("x-forwarded-host", "evil.test"),
                ("x-forwarded-proto", "https"),
            ],
        ),
    ];
    for (host, extra) in variants {
        // Public forgot.
        let (user_id, who, _) = plain_user(&admin).await;
        let res = call_with_headers(
            Method::POST,
            host,
            extra,
            "/api/v1/auth/password/forgot",
            None,
            Some(json!({ "email": who })),
        )
        .await;
        assert_eq!(res.status, 202, "{host}: {}", res.body);
        let mails = mailbox::wait_for_mails(&who, 2).await; // invitation + this one
        assert_link_is_the_configured_one(&mails[1]);

        // Admin password-link.
        let path = format!("/api/v1/admin/users/{user_id}/password-link");
        let res = call_with_headers(Method::POST, host, extra, &path, Some(&admin), None).await;
        assert_eq!(res.status, 202, "{host}: {}", res.body);
        let mails = mailbox::wait_for_mails(&who, 3).await;
        assert_link_is_the_configured_one(&mails[2]);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn deactivating_the_user_after_the_link_was_issued_makes_redeeming_410_and_changes_nothing() {
    let admin = admin().await;
    let who = email("deactivated");
    invite(&admin, &who, &[]).await;
    let token = token_in(&mailbox::wait_for_mails(&who, 1).await[0]);
    let pool = sql().await;
    let hash_before: String =
        sqlx::query_scalar("SELECT password_hash FROM users WHERE email = $1")
            .bind(&who)
            .fetch_one(&pool)
            .await
            .unwrap();
    sqlx::query("UPDATE users SET is_active = false WHERE email = $1")
        .bind(&who)
        .execute(&pool)
        .await
        .unwrap();

    redeem(&acme(), &token, PASSWORD)
        .await
        .assert_problem(410, "LINK_INVALID");

    let (hash_after, must_change): (String, bool) =
        sqlx::query_as("SELECT password_hash, must_change_password FROM users WHERE email = $1")
            .bind(&who)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(hash_after, hash_before, "password must not change");
    assert!(must_change, "must_change_password must not be cleared");
    let used: bool = sqlx::query_scalar(
        "SELECT t.used_at IS NOT NULL FROM password_tokens t \
         JOIN users u ON u.id = t.user_id WHERE u.email = $1",
    )
    .bind(&who)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(!used, "the link must not be consumed");
    assert_eq!(login_res(&acme(), &who, PASSWORD).await.status, 401);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn consuming_a_link_of_a_user_deactivated_since_is_refused_by_the_store_itself() {
    // The HTTP path pre-checks the user; this closes the window between that check and the
    // consume by going to the store directly (no pre-check in between).
    let admin = admin().await;
    let who = email("store-deactivated");
    invite(&admin, &who, &[]).await;
    let token = token_in(&mailbox::wait_for_mails(&who, 1).await[0]);
    let pool = sql().await;
    sqlx::query("UPDATE users SET is_active = false WHERE email = $1")
        .bind(&who)
        .execute(&pool)
        .await
        .unwrap();

    let store = vantegrate_core_store::Store::connect(&env("TENANCY_ADMIN_DATABASE_URL"), 1)
        .await
        .unwrap();
    let tenant = store.find_active_tenant("acme").await.unwrap().unwrap();
    let mut tx = store.begin_tenant(&tenant).await.unwrap();
    let outcome = tx
        .consume_password_token(&vantegrate_core_auth::hash_refresh_token(&token))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        outcome,
        vantegrate_core_store::password_tokens::ConsumeOutcome::Invalid
    );
    let used: bool = sqlx::query_scalar(
        "SELECT t.used_at IS NOT NULL FROM password_tokens t \
         JOIN users u ON u.id = t.user_id WHERE u.email = $1",
    )
    .bind(&who)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(!used, "the link must not be consumed");
}
