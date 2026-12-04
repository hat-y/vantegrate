//! Rust-only auth behavior (ADR-0001 D5-D7, S10-S12, S17) that has no TS equivalent: tenant
//! isolation of logins and tokens, JWT claims, refresh-token storage. HTTP against a running
//! server (`TENANCY_BASE_URL`, tenants `acme` and `globex` seeded with the same user) plus
//! owner-role SQL (`TENANCY_ADMIN_DATABASE_URL`) for fixtures and inspection. Also needs
//! `CONTRACT_USERNAME`, `CONTRACT_PASSWORD` and the server's `JWT_SECRET`.
//! Run through `scripts/contracts/run-rust.sh`.

use base64::Engine;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Row};
use uuid::Uuid;
use vantegrate_core_auth::jwt::{self, Claims};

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
    let set_cookies = res
        .headers()
        .get_all("set-cookie")
        .iter()
        .map(|v| v.to_str().unwrap().to_string())
        .collect();
    let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    Res {
        status,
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
                 replaced_by, expires_at > now() + interval '29 days' AS long_lived \
                 FROM refresh_tokens WHERE token_hash = $1 AND tenant_id = $2",
            )
            .bind(token_hash)
            .bind(acme)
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
