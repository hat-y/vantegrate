//! Channel integrations (T69, S39, ADR-0001 D53): `/api/v1/admin/integrations/channels` behind
//! `setup:manage`: lines (create, list, update, disable), write-only credentials, the audit trail
//! and `resolve_channel_line`. HTTP against the running server (`TENANCY_BASE_URL`, tenants `acme`
//! and `globex`, started with a fake `CHANNEL_SECRETS_KEY`), a second server without the key
//! (`LIMITS_BASE_URL`, the 503 case), and superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses
//! RLS: every query filters the tenant) to read raw rows. The tenants are shared: every line uses a
//! unique fake `phone_number_id`, every credential a unique fake value, and assertions compare
//! before/after instead of absolute state. Lines are never deleted (they are disabled).

#[path = "../common/onboarding.rs"]
mod onboarding;

mod connection;
mod credentials;
mod grants;
mod licences;
mod line_credentials;
mod lines;
mod web;

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const BASE: &str = "/api/v1/admin/integrations/channels";

pub(crate) fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub(crate) struct Res {
    pub status: StatusCode,
    pub content_type: String,
    pub text: String,
    pub body: Value,
}

impl Res {
    pub fn assert_status(&self, status: u16) -> &Self {
        assert_eq!(self.status.as_u16(), status, "{}", self.text);
        self
    }

    pub fn assert_problem(&self, status: u16, code: &str) -> &Self {
        self.assert_status(status);
        assert_eq!(self.body["code"], code, "{}", self.text);
        assert!(self.content_type.starts_with("application/problem+json"));
        self
    }
}

pub(crate) fn host(slug: &str) -> String {
    format!("{slug}.localhost")
}

pub(crate) async fn call_on(
    base: &str,
    extra: Option<(&str, &str)>,
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    json: Option<Value>,
) -> Res {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let url = format!("{}{path}", base.trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
    if let Some((k, v)) = extra {
        b = b.header(k, v);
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
    let text = res.text().await.unwrap();
    let body = serde_json::from_str(&text).unwrap_or(Value::Null);
    Res {
        status,
        content_type,
        text,
        body,
    }
}

pub(crate) async fn call(
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    json: Option<Value>,
) -> Res {
    call_on(
        &env("TENANCY_BASE_URL"),
        None,
        method,
        host,
        path,
        token,
        json,
    )
    .await
}

pub(crate) async fn login_on(base: &str, extra: Option<(&str, &str)>, host: &str) -> String {
    let body = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    let res = call_on(
        base,
        extra,
        Method::POST,
        host,
        "/api/v1/auth/login",
        None,
        Some(body),
    )
    .await;
    res.assert_status(200);
    res.body["accessToken"].as_str().unwrap().to_string()
}

pub(crate) async fn admin(host: &str) -> String {
    login_on(&env("TENANCY_BASE_URL"), None, host).await
}

pub(crate) fn unique(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

/// A fake Meta `phone_number_id`, unique per call.
pub(crate) fn phone_id() -> String {
    format!("9{}", Uuid::now_v7().as_u128() % 10u128.pow(14))
}

/// A fresh user without any capability (registered by the admin) and its token.
pub(crate) async fn plain_user(host: &str, admin_token: &str) -> String {
    let email = format!("{}@example.test", unique("int-"));
    let pw = env("CONTRACT_PASSWORD");
    let body = json!({ "email": email, "displayName": "Integrations user" });
    call(
        Method::POST,
        host,
        "/api/v1/auth/register",
        Some(admin_token),
        Some(body),
    )
    .await
    .assert_status(201);
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), host, &email, &pw).await;
    let body = json!({ "email": email, "password": pw });
    let res = call(Method::POST, host, "/api/v1/auth/login", None, Some(body)).await;
    res.assert_status(200);
    res.body["accessToken"].as_str().unwrap().to_string()
}

pub(crate) async fn create_line(host: &str, token: &str, ext: &str, name: &str) -> Res {
    let body = json!({ "channel": "Whatsapp", "externalLineId": ext, "displayName": name });
    call(
        Method::POST,
        host,
        &format!("{BASE}/lines"),
        Some(token),
        Some(body),
    )
    .await
}

pub(crate) async fn list(host: &str, token: &str) -> Value {
    let res = call(Method::GET, host, BASE, Some(token), None).await;
    res.assert_status(200);
    res.body
}

// ── Superuser SQL ──────────────────────────────────────────────────────────────────────────────

pub(crate) async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

pub(crate) async fn tenant_id(pool: &sqlx::PgPool, slug: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(slug)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// The `before`/`after` JSON text of every channel-integration audit row of a tenant, oldest first.
pub(crate) async fn audit(slug: &str) -> Vec<(String, String, String, String)> {
    let pool = sql().await;
    sqlx::query_as(
        "SELECT action, target_type, coalesce(before::text, ''), coalesce(after::text, '') \
         FROM setup_audit_trail WHERE tenant_id = $1 AND section = 'channel_integrations' \
         ORDER BY created_at, id",
    )
    .bind(tenant_id(&pool, slug).await)
    .fetch_all(&pool)
    .await
    .unwrap()
}
