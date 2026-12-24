//! Rust-only auth behavior (ADR-0001 D5-D7, D10, D13-D17, S10-S13, S17) that has no TS
//! equivalent: tenant isolation of logins and tokens, JWT claims, refresh-token storage and
//! family revocation, register/logout-all tenant scoping, problem+json validation shapes. HTTP against a running
//! server (`TENANCY_BASE_URL`, tenants `acme` and `globex` seeded with the same user) plus
//! owner-role SQL (`TENANCY_ADMIN_DATABASE_URL`) for fixtures and inspection. Also needs
//! `CONTRACT_USERNAME`, `CONTRACT_PASSWORD` and the server's `JWT_SECRET`.
//! Run through `scripts/contracts/run-rust.sh`.

#[path = "../common/onboarding.rs"]
mod onboarding;
mod profile;

use base64::Engine;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Row};
use uuid::Uuid;
use vantegrate_core_auth::REFRESH_TTL_SECS;
use vantegrate_core_auth::jwt::{self, Claims};

/// The stored refresh token must live (almost) the whole TTL; this much slack absorbs the time
/// between the login and the query.
const REFRESH_TTL_SLACK_SECS: u64 = 60;

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

fn base() -> String {
    env("TENANCY_BASE_URL").trim_end_matches('/').to_string()
}

fn email() -> String {
    env("CONTRACT_USERNAME")
}

fn password() -> String {
    env("CONTRACT_PASSWORD")
}

struct Res {
    status: StatusCode,
    content_type: String,
    body: Value,
    set_cookies: Vec<String>,
}

async fn call(
    method: Method,
    host: &str,
    path: &str,
    json: Option<Value>,
    headers: &[(&str, String)],
) -> Res {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let mut b = client
        .request(method, format!("{}{path}", base()))
        .header("host", host);
    for (k, v) in headers {
        b = b.header(*k, v);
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
    let set_cookies = res
        .headers()
        .get_all("set-cookie")
        .iter()
        .map(|v| v.to_str().unwrap().to_string())
        .collect();
    let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    Res {
        status,
        content_type,
        body,
        set_cookies,
    }
}

async fn login_as(host: &str, email: &str, password: &str) -> Res {
    call(
        Method::POST,
        host,
        "/api/v1/auth/login",
        Some(json!({ "email": email, "password": password })),
        &[],
    )
    .await
}

async fn me(host: &str, headers: &[(&str, String)]) -> Res {
    call(Method::GET, host, "/api/v1/auth/me", None, headers).await
}

fn bearer(token: &str) -> (&'static str, String) {
    ("authorization", format!("Bearer {token}"))
}

fn assert_unauthorized(res: &Res) {
    assert_eq!(res.status, 401, "{}", res.body);
    assert_eq!(res.body["code"], "UNAUTHORIZED", "{}", res.body);
}

async fn admin() -> PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .expect("connect as owner")
}

async fn tenant_id(pool: &PgPool, slug: &str) -> Uuid {
    sqlx::query("SELECT id FROM tenants WHERE slug = $1")
        .bind(slug)
        .fetch_one(pool)
        .await
        .unwrap()
        .get("id")
}

/// Owner-role transaction bound to one tenant. The local owner is a superuser, who bypasses
/// RLS even with FORCE, so every query below also filters `tenant_id` explicitly.
async fn tenant_tx(pool: &PgPool, tenant: Uuid) -> sqlx::Transaction<'static, sqlx::Postgres> {
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    tx
}

async fn user_id(pool: &PgPool, tenant: Uuid, email: &str) -> Uuid {
    let mut tx = tenant_tx(pool, tenant).await;
    sqlx::query("SELECT id FROM users WHERE tenant_id = $2 AND lower(email) = lower($1)")
        .bind(email)
        .bind(tenant)
        .fetch_one(&mut *tx)
        .await
        .unwrap()
        .get("id")
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn claims(sub: Uuid, tenant: Uuid, slug: &str, iat: u64, exp: u64) -> Claims {
    Claims {
        sub: sub.to_string(),
        tenant_id: tenant.to_string(),
        profile_id: None,
        org_slug: slug.into(),
        iat,
        exp,
        nbf: None,
        sg: None,
        sid: None,
        act: None,
        las: None,
    }
}

fn jwt_payload(token: &str) -> Value {
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(token.split('.').nth(1).expect("3 segments"))
        .unwrap();
    serde_json::from_slice(&raw).unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn credentials_of_one_tenant_fail_with_401_on_the_other_tenants_host() {
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    // A user that exists ONLY in acme (the fixture user exists in both tenants on purpose).
    let only_acme = format!("only-acme-{}@example.test", Uuid::now_v7());
    let hash = vantegrate_core_auth::hash_password("Only-Acme-Pass-1!").unwrap();
    let mut tx = tenant_tx(&pool, acme).await;
    sqlx::query(
        "INSERT INTO users (id, tenant_id, email, password_hash, display_name) VALUES ($1,$2,$3,$4,'Only Acme')",
    )
    .bind(Uuid::now_v7())
    .bind(acme)
    .bind(&only_acme)
    .bind(&hash)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let ok = login_as("acme.localhost", &only_acme, "Only-Acme-Pass-1!").await;
    let other = login_as("globex.localhost", &only_acme, "Only-Acme-Pass-1!").await;

    let mut tx = tenant_tx(&pool, acme).await;
    sqlx::query(
        "DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE email = $1)",
    )
    .bind(&only_acme)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("DELETE FROM users WHERE email = $1")
        .bind(&only_acme)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    assert_eq!(ok.status, 200, "{}", ok.body);
    assert_unauthorized(&other);
    assert!(other.set_cookies.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn same_email_logs_in_per_tenant_to_different_users_case_insensitively() {
    let pool = admin().await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let upper = email().to_uppercase();
    for (host, tenant, slug) in [
        ("acme.localhost", acme, "acme"),
        ("globex.localhost", globex, "globex"),
    ] {
        let res = login_as(host, &upper, &password()).await;
        assert_eq!(res.status, 200, "{host}: {}", res.body);
        let claims = jwt_payload(res.body["accessToken"].as_str().unwrap());
        assert_eq!(
            claims["sub"],
            user_id(&pool, tenant, &email()).await.to_string()
        );
        assert_eq!(claims["tenant_id"], tenant.to_string());
        assert_eq!(claims["org_slug"], slug);
    }
    let unknown_host = login_as("nobody.localhost", &email(), &password()).await;
    assert_eq!(unknown_host.status, 404);
    assert_eq!(unknown_host.body["code"], "TENANT_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn access_token_carries_tenant_org_and_profile_claims() {
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    let res = login_as("acme.localhost", &email(), &password()).await;
    let token = res.body["accessToken"].as_str().unwrap();

    let header: Value = serde_json::from_slice(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(token.split('.').next().unwrap())
            .unwrap(),
    )
    .unwrap();
    assert_eq!(header["alg"], "HS256");
    let c = jwt_payload(token);
    assert_eq!(c["tenant_id"], acme.to_string(), "{c}");
    assert_eq!(c["org_slug"], "acme", "{c}");
    assert!(
        c.get("profile_id").is_some_and(Value::is_null),
        "profile_id null until profiles: {c}"
    );
    assert_eq!(
        c["sub"],
        user_id(&pool, acme, &email()).await.to_string(),
        "{c}"
    );
    assert_eq!(
        c["exp"].as_u64().unwrap() - c["iat"].as_u64().unwrap(),
        900,
        "{c}"
    );
    assert!(c["exp"].as_u64().unwrap() > now());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn token_of_one_tenant_is_rejected_on_another_tenants_host() {
    let res = login_as("acme.localhost", &email(), &password()).await;
    let token = res.body["accessToken"].as_str().unwrap().to_string();
    let cookie = ("cookie", format!("vantegrate_session={token}"));

    assert_eq!(me("acme.localhost", &[bearer(&token)]).await.status, 200);
    assert_eq!(
        me("acme.localhost", std::slice::from_ref(&cookie))
            .await
            .status,
        200
    );
    assert_unauthorized(&me("globex.localhost", &[bearer(&token)]).await);
    assert_unauthorized(&me("globex.localhost", &[cookie]).await);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn tenant_claim_is_what_rejects_a_token_not_just_the_user_lookup() {
    let pool = admin().await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let globex_user = user_id(&pool, globex, &email()).await;
    let secret = env("JWT_SECRET");
    let t = now();
    let sign = |tenant: Uuid, slug: &str, exp: u64| {
        jwt::sign(&claims(globex_user, tenant, slug, t, exp), &secret)
    };

    // Control: a well-formed token for globex's user and tenant is accepted on globex.
    let good = sign(globex, "globex", t + 600);
    assert_eq!(me("globex.localhost", &[bearer(&good)]).await.status, 200);
    // Same user (it EXISTS in globex), but the tenant claim names acme: rejected.
    let wrong_tenant = sign(acme, "acme", t + 600);
    assert_unauthorized(&me("globex.localhost", &[bearer(&wrong_tenant)]).await);
    // Expired, and signed with another secret: rejected.
    assert_unauthorized(
        &me(
            "globex.localhost",
            &[bearer(&sign(globex, "globex", t - 10))],
        )
        .await,
    );
    let forged = jwt::sign(
        &claims(globex_user, globex, "globex", t, t + 600),
        "another-secret-that-is-at-least-32-chars",
    );
    assert_unauthorized(&me("globex.localhost", &[bearer(&forged)]).await);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn authorization_header_wins_over_the_session_cookie_and_needs_the_bearer_scheme() {
    let res = login_as("acme.localhost", &email(), &password()).await;
    let token = res.body["accessToken"].as_str().unwrap().to_string();
    let cookie = ("cookie", format!("vantegrate_session={token}"));
    // A bad bearer is final even when a valid cookie is present (TS `authenticate`).
    let bad = [bearer("not.a.jwt"), cookie.clone()];
    assert_unauthorized(&me("acme.localhost", &bad).await);
    let basic = [("authorization", format!("Basic {token}")), cookie];
    assert_unauthorized(&me("acme.localhost", &basic).await);
}

/// A form of another site needs no cookie to sign the person into an account of the attacker.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_login_from_another_origin_is_403_and_opens_no_session() {
    let body = json!({ "email": email(), "password": password() });
    for evidence in [
        ("sec-fetch-site", "cross-site".to_string()),
        ("origin", "http://globex.localhost".to_string()),
    ] {
        let refused = call(
            Method::POST,
            "acme.localhost",
            "/api/v1/auth/login",
            Some(body.clone()),
            &[evidence],
        )
        .await;
        assert_eq!(refused.status, 403, "{}", refused.body);
        assert_eq!(refused.body["code"], "FORBIDDEN");
        assert!(refused.set_cookies.is_empty());
    }
}

/// Refresh reads the cookie and rotates the token: a write a sibling subdomain must not trigger.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_cookie_write_from_another_origin_is_403_and_changes_nothing() {
    let res = login_as("acme.localhost", &email(), &password()).await;
    let token = res.body["refreshToken"].as_str().unwrap().to_string();
    for evidence in [
        ("sec-fetch-site", "same-site".to_string()),
        ("origin", "http://globex.localhost".to_string()),
    ] {
        let headers = [refresh_cookie(&token), evidence];
        let refused = call(
            Method::POST,
            "acme.localhost",
            "/api/v1/auth/refresh",
            None,
            &headers,
        )
        .await;
        assert_eq!(refused.status, 403, "{}", refused.body);
        assert_eq!(refused.content_type, "application/problem+json");
        assert_eq!(refused.body["code"], "FORBIDDEN");
        assert!(refused.set_cookies.is_empty());
    }
    // The token was not rotated: the app's own origin can still use it.
    let headers = [
        refresh_cookie(&token),
        ("origin", "http://acme.localhost".to_string()),
    ];
    let own = call(
        Method::POST,
        "acme.localhost",
        "/api/v1/auth/refresh",
        None,
        &headers,
    )
    .await;
    assert_eq!(own.status, 200, "{}", own.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn refresh_token_is_stored_hashed_in_a_new_family_and_logout_revokes_it() {
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    let user = user_id(&pool, acme, &email()).await;
    let first = login_as("acme.localhost", &email(), &password()).await;
    let second = login_as("acme.localhost", &email(), &password()).await;
    let token = first.body["refreshToken"].as_str().unwrap().to_string();
    let other = second.body["refreshToken"].as_str().unwrap().to_string();
    let hash = vantegrate_core_auth::hash_refresh_token(&token);

    let row = |token_hash: String| {
        let pool = pool.clone();
        async move {
            let mut tx = tenant_tx(&pool, acme).await;
            sqlx::query(
                "SELECT tenant_id, user_id, family_id, token_hash, revoked_at IS NOT NULL AS revoked, \
                 replaced_by, expires_at > now() + make_interval(secs => $3) AS long_lived \
                 FROM refresh_tokens WHERE token_hash = $1 AND tenant_id = $2",
            )
            .bind(token_hash)
            .bind(acme)
            .bind((REFRESH_TTL_SECS - REFRESH_TTL_SLACK_SECS) as f64)
            .fetch_optional(&mut *tx)
            .await
            .unwrap()
        }
    };
    let stored = row(hash.clone())
        .await
        .expect("row stored under sha256(token)");
    assert_eq!(stored.get::<Uuid, _>("tenant_id"), acme);
    assert_eq!(stored.get::<Uuid, _>("user_id"), user);
    assert_eq!(stored.get::<String, _>("token_hash").len(), 64);
    assert!(!stored.get::<bool, _>("revoked"));
    assert!(stored.get::<bool, _>("long_lived"));
    assert!(stored.get::<Option<Uuid>, _>("replaced_by").is_none());
    assert!(
        row(token.clone()).await.is_none(),
        "plaintext is never stored"
    );
    let family = stored.get::<Uuid, _>("family_id");
    let other_row = row(vantegrate_core_auth::hash_refresh_token(&other))
        .await
        .unwrap();
    assert_ne!(
        other_row.get::<Uuid, _>("family_id"),
        family,
        "each login starts a family"
    );

    // Another tenant's host cannot revoke it (RLS hides the row): still 200, still live.
    let cross = call(
        Method::POST,
        "globex.localhost",
        "/api/v1/auth/logout",
        Some(json!({ "refreshToken": token })),
        &[],
    )
    .await;
    assert_eq!(cross.status, 200);
    assert!(!row(hash.clone()).await.unwrap().get::<bool, _>("revoked"));

    let out = call(
        Method::POST,
        "acme.localhost",
        "/api/v1/auth/logout",
        Some(json!({ "refreshToken": token })),
        &[],
    )
    .await;
    assert_eq!(out.status, 200, "{}", out.body);
    assert!(
        row(hash).await.unwrap().get::<bool, _>("revoked"),
        "logout revokes the row"
    );
    assert!(
        !row(vantegrate_core_auth::hash_refresh_token(&other))
            .await
            .unwrap()
            .get::<bool, _>("revoked"),
        "other families are untouched"
    );
}

// ---------------------------------------------------------------------------------------------
// T8b: refresh rotation and family revocation (D10, S13), logout-all, register, validation shapes.

const ACME: &str = "acme.localhost";
const GLOBEX: &str = "globex.localhost";
const NEW_USER_PASSWORD: &str = "Registered-Pass-1!";

fn refresh_cookie(token: &str) -> (&'static str, String) {
    ("cookie", format!("vantegrate_refresh={token}"))
}

async fn refresh_via_cookie(host: &str, token: &str) -> Res {
    call(
        Method::POST,
        host,
        "/api/v1/auth/refresh",
        None,
        &[refresh_cookie(token)],
    )
    .await
}

async fn login_token(host: &str) -> String {
    let res = login_as(host, &email(), &password()).await;
    assert_eq!(res.status, 200, "{}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

/// POST with a raw (possibly invalid) JSON body.
async fn post_raw(host: &str, path: &str, raw: &str, headers: &[(&str, String)]) -> Res {
    let mut b = reqwest::Client::new()
        .post(format!("{}{path}", base()))
        .header("host", host)
        .header("content-type", "application/json")
        .body(raw.to_string());
    for (k, v) in headers {
        b = b.header(*k, v);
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
        body,
        set_cookies: Vec::new(),
    }
}

async fn register(host: &str, token: &str, body: Value) -> Res {
    call(
        Method::POST,
        host,
        "/api/v1/auth/register",
        Some(body),
        &[bearer(token)],
    )
    .await
}

/// The invitation body of `register` (S5): no password; the user sets theirs from the email.
fn new_user_body(email: &str) -> Value {
    json!({ "email": email, "displayName": "Registered User" })
}

/// Redeems the invitation mail of `who` (read from the SMTP sink) with `NEW_USER_PASSWORD`.
async fn activate(host: &str, who: &str) {
    let base = std::env::var("TENANCY_BASE_URL").expect("TENANCY_BASE_URL");
    onboarding::redeem_latest(&base, host, who, NEW_USER_PASSWORD).await;
}

fn unique_email(prefix: &str) -> String {
    format!("{prefix}-{}@example.test", Uuid::now_v7().simple())
}

/// 400 `VALIDATION_ERROR` problem+json whose `errors[].pointer` set is exactly `pointers`.
fn assert_validation(res: &Res, pointers: &[&str]) {
    assert_eq!(res.status, 400, "{}", res.body);
    assert!(
        res.content_type.starts_with("application/problem+json"),
        "content-type: {}",
        res.content_type
    );
    assert_eq!(res.body["code"], "VALIDATION_ERROR", "{}", res.body);
    assert_eq!(res.body["status"], 400);
    let mut got: Vec<&str> = res.body["errors"]
        .as_array()
        .expect("errors[]")
        .iter()
        .map(|e| e["pointer"].as_str().expect("pointer"))
        .collect();
    got.sort_unstable();
    let mut want = pointers.to_vec();
    want.sort_unstable();
    assert_eq!(got, want, "{}", res.body);
}

/// Owner-role helper: (family_id, revoked, replaced) of a refresh token by plaintext.
async fn token_row(pool: &PgPool, tenant: Uuid, token: &str) -> (Uuid, bool, bool) {
    let mut tx = tenant_tx(pool, tenant).await;
    let row = sqlx::query(
        "SELECT family_id, revoked_at IS NOT NULL AS revoked, replaced_by IS NOT NULL AS replaced \
         FROM refresh_tokens WHERE token_hash = $1 AND tenant_id = $2",
    )
    .bind(vantegrate_core_auth::hash_refresh_token(token))
    .bind(tenant)
    .fetch_one(&mut *tx)
    .await
    .expect("token row");
    (row.get(0), row.get(1), row.get(2))
}

async fn insert_user(pool: &PgPool, tenant: Uuid, email: &str, password: &str, active: bool) {
    let hash = vantegrate_core_auth::hash_password(password).unwrap();
    let mut tx = tenant_tx(pool, tenant).await;
    sqlx::query(
        "INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) \
         VALUES ($1,$2,$3,$4,'Fixture User',$5)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(email)
    .bind(hash)
    .bind(active)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn refresh_reuse_is_401_and_revokes_the_whole_family_in_a_committed_write() {
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    let login = login_as(ACME, &email(), &password()).await;
    let original = login.body["refreshToken"].as_str().unwrap().to_string();

    let rotated = refresh_via_cookie(ACME, &original).await;
    assert_eq!(rotated.status, 200, "{}", rotated.body);
    let newest = rotated.body["refreshToken"].as_str().unwrap().to_string();
    let (family, revoked, replaced) = token_row(&pool, acme, &original).await;
    assert!(
        revoked && replaced,
        "rotation revokes and chains the old token"
    );
    let (new_family, new_revoked, _) = token_row(&pool, acme, &newest).await;
    assert_eq!(new_family, family, "rotation stays inside the family");
    assert!(!new_revoked);

    // Reuse of the rotated-out token: 401 AND the family dies (S13, D10).
    let reuse = refresh_via_cookie(ACME, &original).await;
    assert_eq!(reuse.status, 401, "{}", reuse.body);
    assert_eq!(reuse.body["code"], "UNAUTHORIZED");
    assert!(reuse.set_cookies.is_empty());
    assert!(
        token_row(&pool, acme, &newest).await.1,
        "the write was committed, not rolled back with the failing request"
    );
    let after = refresh_via_cookie(ACME, &newest).await;
    assert_eq!(
        after.status, 401,
        "the newest token is rejected: {}",
        after.body
    );

    // Another family of the same user is unaffected.
    let other = login_as(ACME, &email(), &password()).await;
    let other_token = other.body["refreshToken"].as_str().unwrap();
    assert!(!token_row(&pool, acme, other_token).await.1);
    assert_eq!(refresh_via_cookie(ACME, other_token).await.status, 200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn refresh_rejects_expired_foreign_tenant_and_inactive_user_tokens() {
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;

    // Expired: 401, and nothing is rotated.
    let login = login_as(ACME, &email(), &password()).await;
    let expired = login.body["refreshToken"].as_str().unwrap().to_string();
    let mut tx = tenant_tx(&pool, acme).await;
    sqlx::query(
        "UPDATE refresh_tokens SET expires_at = now() - make_interval(secs => 1) \
         WHERE token_hash = $1 AND tenant_id = $2",
    )
    .bind(vantegrate_core_auth::hash_refresh_token(&expired))
    .bind(acme)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let res = refresh_via_cookie(ACME, &expired).await;
    assert_eq!(res.status, 401, "{}", res.body);
    assert_eq!(res.body["code"], "UNAUTHORIZED");
    let (_, revoked, replaced) = token_row(&pool, acme, &expired).await;
    assert!(!revoked && !replaced, "an expired token is inert");

    // Another tenant's host cannot use (or burn) the token.
    let live = login_as(ACME, &email(), &password()).await;
    let live_token = live.body["refreshToken"].as_str().unwrap().to_string();
    let foreign = refresh_via_cookie(GLOBEX, &live_token).await;
    assert_eq!(foreign.status, 401, "{}", foreign.body);
    assert!(!token_row(&pool, acme, &live_token).await.1);
    assert_eq!(refresh_via_cookie(ACME, &live_token).await.status, 200);

    // Deactivated user: the token is refused.
    let inactive = unique_email("inactive-refresh");
    insert_user(&pool, acme, &inactive, NEW_USER_PASSWORD, true).await;
    let session = login_as(ACME, &inactive, NEW_USER_PASSWORD).await;
    let token = session.body["refreshToken"].as_str().unwrap().to_string();
    let mut tx = tenant_tx(&pool, acme).await;
    sqlx::query("UPDATE users SET is_active = false WHERE tenant_id = $2 AND email = $1")
        .bind(&inactive)
        .bind(acme)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(refresh_via_cookie(ACME, &token).await.status, 401);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn inactive_user_login_answers_exactly_like_an_unknown_email() {
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    let inactive = unique_email("inactive-login");
    insert_user(&pool, acme, &inactive, NEW_USER_PASSWORD, false).await;

    let as_inactive = login_as(ACME, &inactive, NEW_USER_PASSWORD).await;
    let unknown = login_as(ACME, &unique_email("ghost"), NEW_USER_PASSWORD).await;
    assert_eq!(as_inactive.status, 401);
    assert_eq!(as_inactive.status, unknown.status);
    assert!(as_inactive.set_cookies.is_empty() && unknown.set_cookies.is_empty());
    // Same problem document apart from the per-request members.
    for key in ["type", "title", "status", "detail", "code", "errors"] {
        assert_eq!(as_inactive.body[key], unknown.body[key], "{key}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn bad_bodies_are_400_validation_error_problems_with_pointers() {
    let token = login_token(ACME).await;
    let login = "/api/v1/auth/login";
    let post = |path: &'static str, raw: &'static str, headers: Vec<(&'static str, String)>| async move {
        post_raw(ACME, path, raw, &headers).await
    };

    assert_validation(&post(login, "{}", vec![]).await, &["/email", "/password"]);
    assert_validation(
        &post(login, r#"{"email":"","password":""}"#, vec![]).await,
        &["/email", "/password"],
    );
    assert_validation(&post(login, "not json", vec![]).await, &[""]);
    assert_validation(
        &post("/api/v1/auth/logout", "{}", vec![]).await,
        &["/refreshToken"],
    );
    assert_validation(&post("/api/v1/auth/logout", "[", vec![]).await, &[""]);
    // Refresh with neither cookie nor body token, and with an empty/garbage body.
    assert_validation(
        &call(Method::POST, ACME, "/api/v1/auth/refresh", None, &[]).await,
        &["/refreshToken"],
    );
    assert_validation(
        &post("/api/v1/auth/refresh", "{}", vec![]).await,
        &["/refreshToken"],
    );
    assert_validation(&post("/api/v1/auth/refresh", "nope", vec![]).await, &[""]);
    // Register: everything missing, then individually invalid members.
    let auth = vec![bearer(&token)];
    assert_validation(
        &post("/api/v1/auth/register", "{}", auth.clone()).await,
        &["/email", "/displayName"],
    );
    assert_validation(
        &post(
            "/api/v1/auth/register",
            r#"{"email":"not-an-email","password":"short","displayName":" "}"#,
            auth.clone(),
        )
        .await,
        &["/email", "/password", "/displayName"],
    );
    assert_validation(&post("/api/v1/auth/register", "{", auth).await, &[""]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn nul_in_user_text_is_a_400_validation_error_never_a_500() {
    let token = login_token(ACME).await;
    let nul_email = "a\u{0}b@example.test";
    let res = login_as(ACME, nul_email, &password()).await;
    assert_validation(&res, &["/email"]);
    let res = login_as(ACME, &email(), "pass\u{0}word").await;
    assert_validation(&res, &["/password"]);

    let res = register(ACME, &token, new_user_body(nul_email)).await;
    assert_validation(&res, &["/email"]);
    let mut body = new_user_body(&unique_email("nul"));
    body["displayName"] = json!("Display\u{0}Name");
    assert_validation(&register(ACME, &token, body).await, &["/displayName"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn over_long_email_password_and_display_name_are_400_validation_errors() {
    let token = login_token(ACME).await;
    // Limits (ADR-0001 D18): email 254 bytes, password 1024 bytes, displayName 200 characters.
    let long_email = format!("{}@example.test", "a".repeat(250));
    let long_password = "p".repeat(1025);
    assert_validation(&login_as(ACME, &long_email, &password()).await, &["/email"]);
    assert_validation(
        &login_as(ACME, &email(), &long_password).await,
        &["/password"],
    );
    let mut body = new_user_body(&long_email);
    body["displayName"] = json!("d".repeat(201));
    assert_validation(
        &register(ACME, &token, body).await,
        &["/email", "/displayName"],
    );
    // The limits themselves are accepted: a 254-byte email that can receive mail (64-character
    // local part, 63-character labels) and a 200-char name.
    let edge_email = format!(
        "{}@{}.{}.{}",
        "b".repeat(64),
        "c".repeat(63),
        "c".repeat(63),
        "c".repeat(61)
    );
    assert_eq!(edge_email.len(), 254);
    let mut body = new_user_body(&edge_email);
    body["displayName"] = json!("ñ".repeat(200));
    let created = register(ACME, &token, body).await;
    assert_eq!(created.status, 201, "{}", created.body);
    // A 254-byte email nobody could mail (241-character local part) is a 400 and nothing is stored.
    let undeliverable = unique_email(&"u".repeat(200));
    let refused = register(ACME, &token, new_user_body(&undeliverable)).await;
    assert_validation(&refused, &["/email"]);
    assert_eq!(
        login_as(ACME, &undeliverable, NEW_USER_PASSWORD)
            .await
            .status,
        401
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn empty_bearer_expired_at_now_and_foreign_tenant_subject_are_401() {
    let pool = admin().await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let secret = env("JWT_SECRET");

    // `Authorization: Bearer ` with nothing after the scheme.
    let empty = [("authorization", "Bearer ".to_string())];
    assert_unauthorized(&me(ACME, &empty).await);

    // exp == now: expired (no leeway).
    let acme_user = user_id(&pool, acme, &email()).await;
    let t = now();
    let at_now = jwt::sign(&claims(acme_user, acme, "acme", t - 10, t), &secret);
    assert_unauthorized(&me(ACME, &[bearer(&at_now)]).await);

    // `nbf` in the future: not valid yet (T20, ADR-0001 D19); valid from `nbf` on.
    let mut early = claims(acme_user, acme, "acme", t, t + 600);
    early.nbf = Some(t + 300);
    assert_unauthorized(&me(ACME, &[bearer(&jwt::sign(&early, &secret))]).await);
    early.nbf = Some(t - 5);
    let live = me(ACME, &[bearer(&jwt::sign(&early, &secret))]).await;
    assert_eq!(live.status, 200, "a past nbf is fine: {}", live.body);

    // `sub` is a user of ANOTHER tenant while the tenant claim matches the Host: no such user
    // here, so every authenticated route refuses it.
    let foreign_sub = jwt::sign(&claims(acme_user, globex, "globex", t, t + 600), &secret);
    assert_unauthorized(&me(GLOBEX, &[bearer(&foreign_sub)]).await);
    let logout_all = call(
        Method::POST,
        GLOBEX,
        "/api/v1/auth/logout-all",
        None,
        &[bearer(&foreign_sub)],
    )
    .await;
    assert_unauthorized(&logout_all);
    let reg = register(GLOBEX, &foreign_sub, new_user_body(&unique_email("x"))).await;
    assert_unauthorized(&reg);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn logout_all_is_scoped_to_the_user_and_the_tenant() {
    let pool = admin().await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let (acme_admin, globex_admin) = (login_token(ACME).await, login_token(GLOBEX).await);
    // The SAME email in both tenants, plus a bystander in acme.
    let shared = unique_email("shared");
    let bystander = unique_email("bystander");
    for (host, token, who) in [
        (ACME, &acme_admin, &shared),
        (GLOBEX, &globex_admin, &shared),
        (ACME, &acme_admin, &bystander),
    ] {
        let res = register(host, token, new_user_body(who)).await;
        assert_eq!(res.status, 201, "{host} {who}: {}", res.body);
        activate(host, who).await;
    }
    let session = |host: &'static str, who: String| async move {
        login_as(host, &who, NEW_USER_PASSWORD).await
    };
    let a1 = session(ACME, shared.clone()).await;
    let a2 = session(ACME, shared.clone()).await;
    let g = session(GLOBEX, shared.clone()).await;
    let b = session(ACME, bystander.clone()).await;
    let token_of = |r: &Res| r.body["refreshToken"].as_str().unwrap().to_string();

    let out = call(
        Method::POST,
        ACME,
        "/api/v1/auth/logout-all",
        None,
        &[bearer(a1.body["accessToken"].as_str().unwrap())],
    )
    .await;
    assert_eq!(out.status, 200, "{}", out.body);
    assert_eq!(out.body, json!({ "revoked": 2 }));
    assert_eq!(out.set_cookies.len(), 2, "both cookies are cleared");

    // The DB agrees (checked before the refreshes below rotate, and so revoke, these tokens).
    assert!(token_row(&pool, acme, &token_of(&a1)).await.1);
    assert!(!token_row(&pool, globex, &token_of(&g)).await.1);
    assert!(!token_row(&pool, acme, &token_of(&b)).await.1);
    assert_eq!(refresh_via_cookie(ACME, &token_of(&a1)).await.status, 401);
    assert_eq!(refresh_via_cookie(ACME, &token_of(&a2)).await.status, 401);
    assert_eq!(
        refresh_via_cookie(GLOBEX, &token_of(&g)).await.status,
        200,
        "same email in another tenant is another user"
    );
    assert_eq!(
        refresh_via_cookie(ACME, &token_of(&b)).await.status,
        200,
        "another user of the same tenant is untouched"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn register_is_per_tenant_case_insensitive_and_stores_an_argon2id_hash() {
    let pool = admin().await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let (acme_admin, globex_admin) = (login_token(ACME).await, login_token(GLOBEX).await);
    let who = unique_email("tenant-scope");

    let created = register(ACME, &acme_admin, new_user_body(&who)).await;
    assert_eq!(created.status, 201, "{}", created.body);
    assert_eq!(created.body["email"], who);
    assert_eq!(created.body["displayName"], "Registered User");
    assert!(created.body["roleKey"].is_null());
    assert!(created.body.get("password").is_none() && created.body.get("password_hash").is_none());
    let id: Uuid = created.body["id"].as_str().unwrap().parse().unwrap();
    assert_eq!(id.get_version_num(), 7, "UUIDv7 (AGENTS.md rule 4)");

    // Stored under the Host's tenant with an argon2id PHC hash, never the plaintext.
    let mut tx = tenant_tx(&pool, acme).await;
    let row = sqlx::query(
        "SELECT tenant_id, password_hash, is_active, must_change_password FROM users WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    drop(tx);
    assert_eq!(row.get::<Uuid, _>("tenant_id"), acme);
    let hash: String = row.get("password_hash");
    assert!(hash.starts_with("$argon2id$") && !hash.contains(NEW_USER_PASSWORD));
    assert!(row.get::<bool, _>("is_active"));
    assert!(
        row.get::<bool, _>("must_change_password"),
        "invited: no usable password until the link is used"
    );

    // Same tenant, different case: conflict. The first user is untouched.
    let dup = register(ACME, &acme_admin, new_user_body(&who.to_uppercase())).await;
    assert_eq!(dup.status, 409, "{}", dup.body);
    assert_eq!(dup.body["code"], "CONFLICT");
    assert!(dup.content_type.starts_with("application/problem+json"));
    // Other tenant: the same email is a different user.
    let other = register(GLOBEX, &globex_admin, new_user_body(&who)).await;
    assert_eq!(other.status, 201, "{}", other.body);
    assert_ne!(other.body["id"], created.body["id"]);
    let mut tx = tenant_tx(&pool, globex).await;
    let n: i64 = sqlx::query(
        "SELECT count(*) AS n FROM users WHERE tenant_id = $2 AND lower(email) = lower($1)",
    )
    .bind(&who)
    .bind(globex)
    .fetch_one(&mut *tx)
    .await
    .unwrap()
    .get("n");
    assert_eq!(n, 1);

    // The tenant comes from the Host: an acme token cannot register users on globex's host.
    let cross = register(GLOBEX, &acme_admin, new_user_body(&unique_email("cross"))).await;
    assert_unauthorized(&cross);
    // A role that does not exist in this tenant: 409 UNKNOWN_ROLE, nothing created.
    let mut with_role = new_user_body(&unique_email("role"));
    with_role["roleKey"] = json!("admin");
    let res = register(ACME, &acme_admin, with_role.clone()).await;
    assert_eq!(res.status, 409, "{}", res.body);
    assert_eq!(res.body["code"], "UNKNOWN_ROLE");
    let attempt = login_as(
        ACME,
        with_role["email"].as_str().unwrap(),
        NEW_USER_PASSWORD,
    )
    .await;
    assert_unauthorized(&attempt);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn emails_are_canonical_ascii_lowercase_and_non_ascii_is_rejected() {
    // ADR-0001 D6/D18 (T21): one canonical form, so Postgres and Rust can never disagree.
    let user = email();
    // Mixed case and surrounding spaces log in as the canonical user.
    let mixed: String = user
        .chars()
        .enumerate()
        .map(|(i, c)| {
            if i % 2 == 0 {
                c.to_ascii_uppercase()
            } else {
                c
            }
        })
        .collect();
    let res = login_as(ACME, &format!(" {mixed} "), &password()).await;
    assert_eq!(res.status, 200, "{}", res.body);
    // U+0130 (Postgres lower() folds it to ASCII 'i' in some locales), U+212A KELVIN SIGN.
    for bad in [
        user.replacen('d', "\u{0130}", 1),
        user.replacen('@', "\u{212A}@", 1),
        "admin@exämple.test".to_string(),
    ] {
        let res = login_as(ACME, &bad, &password()).await;
        assert_validation(&res, &["/email"]);
    }
    let admin_token = login_token(ACME).await;
    let non_ascii = unique_email("ünï").replace('-', "\u{0130}");
    let res = register(ACME, &admin_token, new_user_body(&non_ascii)).await;
    assert_validation(&res, &["/email"]);
    // Mixed-case registration stores (and returns) the canonical lowercase email.
    let who = unique_email("canon");
    let created = register(ACME, &admin_token, new_user_body(&who.to_uppercase())).await;
    assert_eq!(created.status, 201, "{}", created.body);
    assert_eq!(created.body["email"], who);
    let dup = register(ACME, &admin_token, new_user_body(&who)).await;
    assert_eq!(dup.status, 409, "{}", dup.body);
    activate(ACME, &who).await; // the invitation went to the canonical address
    let ok = login_as(ACME, &who.to_uppercase(), NEW_USER_PASSWORD).await;
    assert_eq!(ok.status, 200, "{}", ok.body);
}

// --- RBAC (T9a, ADR-0002, ADR-0001 D13/D16) ------------------------------------------------------

const AGENT: &str = "agent@example.test";

/// Capabilities of the `sales_agent` set minus the muted `orders:delete` (tenants/*/tenant.toml),
/// plus the menu grants the seed gives the readers of an object when it creates its tabs (S17).
const AGENT_PERMISSIONS: [&str; 15] = [
    "app.sellium:visible",
    "customers.phone:edit",
    "customers.phone:read",
    "customers:edit",
    "customers:read",
    "orders:create",
    "orders:edit",
    "orders:read",
    "products:read",
    "tab.sellium.customers:visible",
    "tab.sellium.orders:visible",
    "tab.sellium.products:visible",
    // The seed gives a set that edits orders the three step grants (migration 0095).
    "tool.sellium-orders-cancel:execute",
    "tool.sellium-orders-confirm:execute",
    "tool.sellium-orders-dispatch:execute",
];

async fn token_for(host: &str, email: &str) -> String {
    token_for_password(host, email, &password()).await
}

async fn token_for_password(host: &str, email: &str, password: &str) -> String {
    let res = login_as(host, email, password).await;
    assert_eq!(res.status, 200, "{email}: {}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

async fn me_of(host: &str, token: &str) -> Value {
    let res = me(host, &[bearer(token)]).await;
    assert_eq!(res.status, 200, "{}", res.body);
    res.body["user"].clone()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn me_reports_the_role_node_and_the_effective_capabilities_per_user() {
    for host in [ACME, GLOBEX] {
        let admin = me_of(host, &token_for(host, &email()).await).await;
        assert_eq!(admin["role_key"], "ceo", "{host}");
        let perms: Vec<String> = serde_json::from_value(admin["permissions"].clone()).unwrap();
        assert!(
            perms.contains(&"setup:manage".to_string()),
            "{host}: {perms:?}"
        );
        assert_eq!(
            perms
                .iter()
                .filter(|p| {
                    // Fields of custom objects created by other tests also go to this set (S29).
                    let resource = p.split([':', '.']).next().unwrap_or_default();
                    ["setup", "categories", "customers", "orders", "products"].contains(&resource)
                })
                .count(),
            1 + 4 * 6 + 2 * 45,
            "setup:manage + every action on 4 builtin objects (T23: categories included) + \
             field read and edit on the 45 builtin fields (T10d1 fail-closed FLS)"
        );
        let mut sorted = perms.clone();
        sorted.sort();
        assert_eq!(perms, sorted, "sorted");

        let agent = me_of(host, &token_for(host, AGENT).await).await;
        assert_eq!(agent["role_key"], "sales_agent");
        assert_eq!(agent["email"], AGENT);
        assert_eq!(
            agent["permissions"],
            json!(AGENT_PERMISSIONS),
            "group set minus the muting set; never setup:manage; roles add nothing"
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_user_without_a_role_or_sets_has_a_null_role_and_no_permissions() {
    let token = login_token(ACME).await;
    let who = unique_email("bare");
    assert_eq!(
        register(ACME, &token, new_user_body(&who)).await.status,
        201
    );
    activate(ACME, &who).await;
    let session = login_as(ACME, &who, NEW_USER_PASSWORD).await;
    let user = me_of(ACME, session.body["accessToken"].as_str().unwrap()).await;
    assert!(user["role_key"].is_null(), "{user}");
    assert_eq!(user["permissions"], json!([]));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn register_requires_the_setup_manage_capability_not_a_role_or_an_email() {
    let agent = token_for(ACME, AGENT).await;
    let who = unique_email("by-agent");
    let denied = register(ACME, &agent, new_user_body(&who)).await;
    assert_eq!(denied.status, 403, "{}", denied.body);
    assert_eq!(denied.body["code"], "FORBIDDEN");
    assert_eq!(denied.body["detail"], "missing capability setup:manage");
    assert!(denied.content_type.starts_with("application/problem+json"));
    assert_eq!(
        login_as(ACME, &who, NEW_USER_PASSWORD).await.status,
        401,
        "nothing was created"
    );
    // 401 comes before 403: no token at all.
    let anonymous = call(
        Method::POST,
        ACME,
        "/api/v1/auth/register",
        Some(new_user_body(&who)),
        &[],
    )
    .await;
    assert_unauthorized(&anonymous);

    // The admin capability is data: the same endpoint accepts a user the moment `setup:manage`
    // is assigned (the capability is loaded per request, not baked into the token) and refuses
    // again when the assignment expires or is removed.
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    let helper = unique_email("helper");
    insert_user(&pool, acme, &helper, NEW_USER_PASSWORD, true).await;
    let token = token_for_password(ACME, &helper, NEW_USER_PASSWORD).await;
    let attempt = |n: &str| register(ACME, &token, new_user_body(&unique_email(n)));
    assert_eq!(attempt("before").await.status, 403);

    let assign = |expiry: &'static str| {
        let (pool, helper) = (pool.clone(), helper.clone());
        async move {
            let mut tx = tenant_tx(&pool, acme).await;
            sqlx::query("DELETE FROM user_permission_sets WHERE tenant_id = $1 AND user_id = (SELECT id FROM users WHERE tenant_id = $1 AND email = $2)")
                .bind(acme).bind(&helper).execute(&mut *tx).await.unwrap();
            if expiry != "removed" {
                sqlx::query(&format!(
                    "INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id, expiration_date) \
                     SELECT $3, $1, u.id, s.id, {expiry} \
                     FROM users u, permission_sets s \
                     WHERE u.tenant_id = $1 AND u.email = $2 AND s.tenant_id = $1 AND s.key = 'system_administrator'"
                ))
                .bind(acme).bind(&helper).bind(Uuid::now_v7()).execute(&mut *tx).await.unwrap();
            }
            tx.commit().await.unwrap();
        }
    };
    assign("NULL").await;
    let created = attempt("after-grant").await;
    assert_eq!(created.status, 201, "{}", created.body);
    assign("now() - interval '1 minute'").await;
    assert_eq!(
        attempt("expired").await.status,
        403,
        "expired set no longer counts"
    );
    assign("now() + interval '1 day'").await;
    assert_eq!(attempt("future").await.status, 201);
    assign("removed").await;
    assert_eq!(attempt("removed").await.status, 403);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn register_assigns_an_existing_role_of_the_tenant_and_refuses_unknown_ones() {
    let token = login_token(ACME).await;
    let who = unique_email("with-role");
    let mut body = new_user_body(&who);
    body["roleKey"] = json!("sales_manager");
    let created = register(ACME, &token, body).await;
    assert_eq!(created.status, 201, "{}", created.body);
    assert_eq!(created.body["roleKey"], "sales_manager");
    activate(ACME, &who).await;
    let session = login_as(ACME, &who, NEW_USER_PASSWORD).await;
    let user = me_of(ACME, session.body["accessToken"].as_str().unwrap()).await;
    assert_eq!(user["role_key"], "sales_manager");
    assert_eq!(
        user["permissions"],
        json!([]),
        "a role carries no capabilities"
    );

    let mut unknown = new_user_body(&unique_email("bad-role"));
    unknown["roleKey"] = json!("no-such-role");
    let res = register(ACME, &token, unknown).await;
    assert_eq!(res.status, 409, "{}", res.body);
    assert_eq!(res.body["code"], "UNKNOWN_ROLE");
}

// --- change password and the temporary-password gate (S29) ----------------------------------------

const OLD_PASSWORD: &str = "Old-Password-12345!";
const NEW_PASSWORD: &str = "Brand-New-Password-678!";

async fn change_password(
    host: &str,
    token: &str,
    current: &str,
    new: &str,
    headers: &[(&str, String)],
) -> Res {
    let mut h = vec![bearer(token)];
    h.extend(headers.iter().cloned());
    call(
        Method::POST,
        host,
        "/api/v1/auth/password",
        Some(json!({ "currentPassword": current, "newPassword": new })),
        &h,
    )
    .await
}

/// A fresh ACME user with `OLD_PASSWORD`; `must_change` sets the temporary-password flag.
async fn fixture_user(pool: &PgPool, tenant: Uuid, must_change: bool) -> String {
    let who = unique_email("pwd");
    insert_user(pool, tenant, &who, OLD_PASSWORD, true).await;
    if must_change {
        sqlx::query(
            "UPDATE users SET must_change_password = TRUE WHERE tenant_id = $1 AND email = $2",
        )
        .bind(tenant)
        .bind(&who)
        .execute(pool)
        .await
        .unwrap();
    }
    who
}

async fn stored_hash(pool: &PgPool, tenant: Uuid, who: &str) -> String {
    sqlx::query_scalar("SELECT password_hash FROM users WHERE tenant_id = $1 AND email = $2")
        .bind(tenant)
        .bind(who)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn access_of(res: &Res) -> String {
    res.body["accessToken"].as_str().unwrap().to_string()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn changing_the_password_stores_a_new_argon2id_hash_audits_it_and_retires_the_old_one() {
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    let who = fixture_user(&pool, acme, false).await;
    let before = stored_hash(&pool, acme, &who).await;
    let session = login_as(ACME, &who, OLD_PASSWORD).await;
    assert_eq!(session.status, 200, "{}", session.body);

    let res = change_password(ACME, &access_of(&session), OLD_PASSWORD, NEW_PASSWORD, &[]).await;
    assert_eq!(res.status, 200, "{}", res.body);
    // No refresh cookie was sent, so every family of the user is revoked (D68): the login made one.
    assert_eq!(res.body, json!({ "ok": true, "revoked": 1 }));

    let after = stored_hash(&pool, acme, &who).await;
    assert_ne!(before, after);
    assert!(after.starts_with("$argon2id$"), "{after}");
    assert!(!after.contains(NEW_PASSWORD));
    assert_eq!(login_as(ACME, &who, OLD_PASSWORD).await.status, 401);
    assert_eq!(login_as(ACME, &who, NEW_PASSWORD).await.status, 200);

    let uid = user_id(&pool, acme, &who).await;
    let audit: (i64, Option<String>) = sqlx::query_as(
        "SELECT count(*), max(after::text) FROM setup_audit_trail WHERE tenant_id = $1 \
         AND actor_id = $2 AND section = 'account' AND action = 'password_change' \
         AND target_type = 'user' AND target_key = $3",
    )
    .bind(acme)
    .bind(uid)
    .bind(uid.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audit.0, 1);
    let snapshot = audit.1.unwrap_or_default();
    assert!(
        !snapshot.contains(NEW_PASSWORD) && !snapshot.contains("argon2"),
        "{snapshot}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_wrong_current_password_is_401_and_changes_nothing() {
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    let who = fixture_user(&pool, acme, true).await;
    let before = stored_hash(&pool, acme, &who).await;
    let token = access_of(&login_as(ACME, &who, OLD_PASSWORD).await);

    let res = change_password(ACME, &token, "Not-The-Current-1!", NEW_PASSWORD, &[]).await;
    assert_eq!(res.status, 401, "{}", res.body);
    assert_eq!(res.body["code"], "UNAUTHORIZED");
    assert!(res.content_type.starts_with("application/problem+json"));
    assert_eq!(stored_hash(&pool, acme, &who).await, before);
    let flag: bool = sqlx::query_scalar(
        "SELECT must_change_password FROM users WHERE tenant_id = $1 AND email = $2",
    )
    .bind(acme)
    .bind(&who)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(flag, "the flag stays set");
    assert_eq!(login_as(ACME, &who, OLD_PASSWORD).await.status, 200);
    // No token at all is 401 too.
    let anonymous = call(
        Method::POST,
        ACME,
        "/api/v1/auth/password",
        Some(json!({ "currentPassword": OLD_PASSWORD, "newPassword": NEW_PASSWORD })),
        &[],
    )
    .await;
    assert_unauthorized(&anonymous);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn weak_same_or_email_passwords_are_400_with_pointers_and_change_nothing() {
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    let who = fixture_user(&pool, acme, false).await;
    let before = stored_hash(&pool, acme, &who).await;
    let token = access_of(&login_as(ACME, &who, OLD_PASSWORD).await);

    let short = change_password(ACME, &token, OLD_PASSWORD, "Sh0rt!", &[]).await;
    assert_validation(&short, &["/newPassword"]);
    let same = change_password(ACME, &token, OLD_PASSWORD, OLD_PASSWORD, &[]).await;
    assert_validation(&same, &["/newPassword"]);
    let as_email = change_password(ACME, &token, OLD_PASSWORD, &who.to_uppercase(), &[]).await;
    assert_validation(&as_email, &["/newPassword"]);
    let missing = call(
        Method::POST,
        ACME,
        "/api/v1/auth/password",
        Some(json!({})),
        &[bearer(&token)],
    )
    .await;
    assert_validation(&missing, &["/currentPassword", "/newPassword"]);
    let nul = change_password(ACME, &token, OLD_PASSWORD, "Password-with-\0-nul-1", &[]).await;
    assert_validation(&nul, &["/newPassword"]);
    let huge = change_password(ACME, &token, OLD_PASSWORD, &"x".repeat(1025), &[]).await;
    assert_validation(&huge, &["/newPassword"]);

    assert_eq!(stored_hash(&pool, acme, &who).await, before);
    assert_eq!(login_as(ACME, &who, OLD_PASSWORD).await.status, 200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_weak_new_password_is_too_weak_with_level_and_hints_and_a_media_one_of_eight_chars_passes()
 {
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    let who = fixture_user(&pool, acme, false).await;
    let before = stored_hash(&pool, acme, &who).await;
    let token = access_of(&login_as(ACME, &who, OLD_PASSWORD).await);

    for weak in [
        "12345678",
        "password1",
        "qwertyuiop",
        "abcdefgh",
        "acme2024!",
    ] {
        let res = change_password(ACME, &token, OLD_PASSWORD, weak, &[]).await;
        assert_eq!(res.status, 400, "{weak}: {:?}", res.body);
        assert_eq!(
            res.body["code"], "PASSWORD_TOO_WEAK",
            "{weak}: {:?}",
            res.body
        );
        let details: Vec<String> = res.body["errors"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["detail"].as_str().unwrap().to_string())
            .collect();
        assert!(
            details.iter().any(|d| d.starts_with("level:")),
            "{details:?}"
        );
        assert!(
            details.iter().any(|d| d.starts_with("hint:")),
            "{details:?}"
        );
    }
    // Nothing changed and the old password still works.
    assert_eq!(stored_hash(&pool, acme, &who).await, before);
    assert_eq!(login_as(ACME, &who, OLD_PASSWORD).await.status, 200);

    let ok = change_password(ACME, &token, OLD_PASSWORD, "Zq7!mK2p", &[]).await;
    assert_eq!(ok.status, 200, "{:?}", ok.body);
    assert_eq!(login_as(ACME, &who, "Zq7!mK2p").await.status, 200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_must_change_user_is_403_everywhere_except_me_logout_refresh_and_the_change_route() {
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    let who = fixture_user(&pool, acme, true).await;
    let session = login_as(ACME, &who, OLD_PASSWORD).await;
    assert_eq!(session.status, 200, "login itself works: {}", session.body);
    let token = access_of(&session);
    let refresh = session.body["refreshToken"].as_str().unwrap().to_string();

    let gated = |path: &'static str, method: Method| {
        let token = token.clone();
        async move {
            let res = call(method, ACME, path, None, &[bearer(&token)]).await;
            assert_eq!(res.status, 403, "{path}: {}", res.body);
            assert_eq!(res.body["code"], "PASSWORD_CHANGE_REQUIRED", "{path}");
            assert!(res.content_type.starts_with("application/problem+json"));
        }
    };
    gated("/api/v1/objects/Customer/records", Method::GET).await;
    gated("/api/v1/navigation", Method::GET).await;
    gated("/api/v1/auth/logout-all", Method::POST).await;

    let user = me_of(ACME, &token).await;
    assert_eq!(user["mustChangePassword"], true, "{user}");
    // refresh works and the new access token is still gated.
    let refreshed = refresh_via_cookie(ACME, &refresh).await;
    assert_eq!(refreshed.status, 200, "{}", refreshed.body);
    let token = refreshed.body["accessToken"].as_str().unwrap().to_string();
    let res = call(
        Method::GET,
        ACME,
        "/api/v1/navigation",
        None,
        &[bearer(&token)],
    )
    .await;
    assert_eq!(res.status, 403, "{}", res.body);

    let changed = change_password(ACME, &token, OLD_PASSWORD, NEW_PASSWORD, &[]).await;
    assert_eq!(changed.status, 200, "{}", changed.body);
    let user = me_of(ACME, &token).await;
    assert_eq!(user["mustChangePassword"], false, "{user}");
    let ok = call(
        Method::GET,
        ACME,
        "/api/v1/navigation",
        None,
        &[bearer(&token)],
    )
    .await;
    assert_eq!(ok.status, 200, "unlocked without a new login: {}", ok.body);

    // logout stays reachable while gated.
    let gated_again = fixture_user(&pool, acme, true).await;
    let s = login_as(ACME, &gated_again, OLD_PASSWORD).await;
    let out = call(
        Method::POST,
        ACME,
        "/api/v1/auth/logout",
        Some(json!({ "refreshToken": s.body["refreshToken"] })),
        &[],
    )
    .await;
    assert_eq!(out.status, 200, "{}", out.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn changing_the_password_keeps_the_calling_session_and_revokes_the_others() {
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    let who = fixture_user(&pool, acme, false).await;
    let current = login_as(ACME, &who, OLD_PASSWORD).await;
    let other = login_as(ACME, &who, OLD_PASSWORD).await;
    let third = login_as(ACME, &who, OLD_PASSWORD).await;
    let refresh_of = |r: &Res| r.body["refreshToken"].as_str().unwrap().to_string();

    let res = change_password(
        ACME,
        &access_of(&current),
        OLD_PASSWORD,
        NEW_PASSWORD,
        &[refresh_cookie(&refresh_of(&current))],
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body["revoked"], 2, "{}", res.body);

    assert!(token_row(&pool, acme, &refresh_of(&other)).await.1);
    assert!(token_row(&pool, acme, &refresh_of(&third)).await.1);
    assert!(!token_row(&pool, acme, &refresh_of(&current)).await.1);
    assert_eq!(
        refresh_via_cookie(ACME, &refresh_of(&other)).await.status,
        401
    );
    assert_eq!(
        refresh_via_cookie(ACME, &refresh_of(&current)).await.status,
        200
    );

    // Without a live refresh cookie nothing identifies the calling session: all are revoked.
    let again = login_as(ACME, &who, NEW_PASSWORD).await;
    let res = change_password(ACME, &access_of(&again), NEW_PASSWORD, OLD_PASSWORD, &[]).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert!(res.body["revoked"].as_u64().unwrap() >= 2, "{}", res.body);
    assert!(token_row(&pool, acme, &refresh_of(&again)).await.1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn seed_dev_users_do_not_have_to_change_their_password() {
    let pool = admin().await;
    for slug in ["acme", "globex"] {
        let tenant = tenant_id(&pool, slug).await;
        let flags: Vec<bool> =
            // Only the users seed-dev created (tenants/*/tenant.toml); other tests add flagged users.
            sqlx::query_scalar(
                "SELECT must_change_password FROM users WHERE tenant_id = $1 \
                 AND email IN ('admin@example.test', 'agent@example.test')",
            )
            .bind(tenant)
                .fetch_all(&pool)
                .await
                .unwrap();
        assert!(!flags.is_empty());
        assert!(flags.iter().all(|f| !f), "{slug}: {flags:?}");
    }
    let user = me_of(ACME, &login_token(ACME).await).await;
    assert_eq!(user["mustChangePassword"], false, "{user}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn tokens_are_compared_with_the_session_generation_and_one_without_it_counts_as_zero() {
    // Own user: bumping the generation of the shared fixture admin would kill the tokens other
    // tests forge for it.
    let pool = admin().await;
    let acme = tenant_id(&pool, "acme").await;
    let who = unique_email("generation");
    insert_user(&pool, acme, &who, NEW_USER_PASSWORD, true).await;
    let id = user_id(&pool, acme, &who).await;
    let secret = env("JWT_SECRET");
    let t = now();
    let token = |sg: Option<u64>| {
        let mut c = claims(id, acme, "acme", t, t + 600);
        c.sg = sg;
        bearer(&jwt::sign(&c, &secret))
    };
    let status = |sg: Option<u64>| {
        let header = [token(sg)];
        async move { me(ACME, &header).await.status }
    };
    let bump = || async {
        sqlx::query("UPDATE users SET session_generation = session_generation + 1 WHERE id = $1 AND tenant_id = $2")
            .bind(id)
            .bind(acme)
            .execute(&pool)
            .await
            .unwrap();
    };

    // Generation 0: with the claim at 0 or above, and without the claim, all are fine.
    for sg in [None, Some(0), Some(7)] {
        assert_eq!(status(sg).await, 200, "{sg:?} at generation 0");
    }
    // A real login carries the claim at the user's generation.
    let login = login_as(ACME, &who, NEW_USER_PASSWORD).await;
    assert_eq!(
        jwt_payload(login.body["accessToken"].as_str().unwrap())["sg"],
        0
    );
    let refresh = login.body["refreshToken"].as_str().unwrap().to_string();

    // One event: whatever lacks the claim, or carries a lower generation, is refused at once.
    bump().await;
    assert_eq!(status(None).await, 401, "no claim = generation 0");
    assert_eq!(status(Some(0)).await, 401);
    assert_eq!(status(Some(1)).await, 200);
    assert_eq!(status(Some(2)).await, 200);
    // The refresh token issued at generation 0 is refused too, although it was never revoked,
    // and the refusal changes nothing (not rotated, not revoked).
    let res = refresh_via_cookie(ACME, &refresh).await;
    assert_eq!(res.status, 401, "{}", res.body);
    assert_eq!(res.body["code"], "UNAUTHORIZED");
    let (_, revoked, replaced) = token_row(&pool, acme, &refresh).await;
    assert!(!revoked && !replaced);

    // The next login carries the new generation, and so does what it refreshes into.
    let fresh = login_as(ACME, &who, NEW_USER_PASSWORD).await;
    assert_eq!(
        jwt_payload(fresh.body["accessToken"].as_str().unwrap())["sg"],
        1
    );
    let rotated = refresh_via_cookie(ACME, fresh.body["refreshToken"].as_str().unwrap()).await;
    assert_eq!(rotated.status, 200, "{}", rotated.body);
    assert_eq!(
        jwt_payload(rotated.body["accessToken"].as_str().unwrap())["sg"],
        1
    );
    assert_eq!(status(None).await, 401);
    bump().await;
    assert_eq!(status(Some(1)).await, 401);
    assert_eq!(
        refresh_via_cookie(ACME, rotated.body["refreshToken"].as_str().unwrap())
            .await
            .status,
        401
    );
}
