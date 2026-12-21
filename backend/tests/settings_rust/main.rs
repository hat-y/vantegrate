//! Tenant default currency (T59, S34, ADR-0001 D51): `GET`/`PUT /api/v1/admin/settings/currency`
//! behind `setup:manage`, the audit row, and the default applied to Products created without
//! `currency`. HTTP against the running server (`TENANCY_BASE_URL`, tenants `acme` and `globex`),
//! superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters the tenant) and
//! `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` (the fixture admin of both tenants). The tenants are
//! shared and the default is one value per tenant: run with `--test-threads=1` (run-rust.sh does).
//! Each test puts the tenants it touches in a known state first and restores what it found at
//! the end (`Saved::restore`); products it creates have unique names and stay (records are never
//! hard-deleted).

#[path = "../common/onboarding.rs"]
mod onboarding;

#[path = "../common/setup_user.rs"]
mod setup_user;

mod audit;
mod bot_environment;
mod currency;
mod products;

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const PATH: &str = "/api/v1/admin/settings/currency";

pub(crate) fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub(crate) struct Res {
    pub status: StatusCode,
    pub content_type: String,
    pub body: Value,
}

impl Res {
    pub fn assert_status(&self, status: u16) -> &Self {
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
        self
    }

    pub fn assert_problem(&self, status: u16, code: &str) -> &Self {
        self.assert_status(status);
        assert_eq!(self.body["code"], code, "{}", self.body);
        assert!(self.content_type.starts_with("application/problem+json"));
        self
    }
}

pub(crate) fn host(slug: &str) -> String {
    format!("{slug}.localhost")
}

pub(crate) async fn call(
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
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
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
        body,
    }
}

pub(crate) async fn login(host: &str, email: &str, password: &str) -> String {
    let body = json!({ "email": email, "password": password });
    let res = call(Method::POST, host, "/api/v1/auth/login", None, Some(body)).await;
    assert_eq!(res.status, 200, "login {email}: {}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

pub(crate) async fn admin(host: &str) -> String {
    login(host, &env("CONTRACT_USERNAME"), &env("CONTRACT_PASSWORD")).await
}

/// The user id (`sub`) of an access token.
pub(crate) fn sub(token: &str) -> Uuid {
    use base64::Engine;
    let payload = token.split('.').nth(1).unwrap();
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .unwrap();
    let claims: Value = serde_json::from_slice(&raw).unwrap();
    claims["sub"].as_str().unwrap().parse().unwrap()
}

pub(crate) fn unique(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

/// A fresh user without any capability (registered by the admin) and its token.
pub(crate) async fn plain_user(host: &str, admin_token: &str) -> String {
    let email = format!("{}@example.test", unique("cur-"));
    let pw = env("CONTRACT_PASSWORD");
    let body = json!({ "email": email, "displayName": "Currency user" });
    let res = call(
        Method::POST,
        host,
        "/api/v1/auth/register",
        Some(admin_token),
        Some(body),
    )
    .await;
    res.assert_status(201);
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), host, &email, &pw).await;
    login(host, &email, &pw).await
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

/// The stored default of a tenant (`None` = no row: the default applies).
pub(crate) async fn stored(slug: &str) -> Option<String> {
    let pool = sql().await;
    sqlx::query_scalar("SELECT default_currency FROM tenant_settings WHERE tenant_id = $1")
        .bind(tenant_id(&pool, slug).await)
        .fetch_optional(&pool)
        .await
        .unwrap()
}

/// Puts the tenant in a known state: `None` removes the row, `Some` writes it.
pub(crate) async fn force(slug: &str, currency: Option<&str>) {
    let pool = sql().await;
    let id = tenant_id(&pool, slug).await;
    sqlx::query("DELETE FROM tenant_settings WHERE tenant_id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    if let Some(c) = currency {
        sqlx::query("INSERT INTO tenant_settings (tenant_id, default_currency) VALUES ($1, $2)")
            .bind(id)
            .bind(c)
            .execute(&pool)
            .await
            .unwrap();
    }
}

/// What a tenant had before a test; `restore` puts it back (row or no row).
pub(crate) struct Saved {
    slug: &'static str,
    before: Option<String>,
}

impl Saved {
    pub async fn of(slug: &'static str) -> Self {
        Saved {
            slug,
            before: stored(slug).await,
        }
    }

    pub async fn restore(self) {
        force(self.slug, self.before.as_deref()).await;
        assert_eq!(
            stored(self.slug).await,
            self.before,
            "{} restored",
            self.slug
        );
    }
}

/// One `setup_audit_trail` row of the default currency.
#[derive(Clone, Debug)]
pub(crate) struct AuditRow {
    pub action: String,
    pub before: Option<Value>,
    pub after: Option<Value>,
    pub actor: Option<Uuid>,
}

#[derive(sqlx::FromRow)]
struct AuditRecord {
    action: String,
    before: Option<String>,
    after: Option<String>,
    actor_id: Option<Uuid>,
}

pub(crate) async fn audit_rows(slug: &str) -> Vec<AuditRow> {
    audit_rows_for(slug, "default_currency").await
}

/// The `setup_audit_trail` rows of one setting (`target_key`).
pub(crate) async fn audit_rows_for(slug: &str, target_key: &str) -> Vec<AuditRow> {
    let pool = sql().await;
    let rows: Vec<AuditRecord> = sqlx::query_as(
        "SELECT action, before::text AS before, after::text AS after, actor_id \
         FROM setup_audit_trail \
         WHERE tenant_id = $1 AND section = 'settings' AND target_key = $2 \
         ORDER BY created_at, id",
    )
    .bind(tenant_id(&pool, slug).await)
    .bind(target_key)
    .fetch_all(&pool)
    .await
    .unwrap();
    let parse = |s: Option<String>| s.map(|s| serde_json::from_str(&s).unwrap());
    rows.into_iter()
        .map(|r| AuditRow {
            action: r.action,
            before: parse(r.before),
            after: parse(r.after),
            actor: r.actor_id,
        })
        .collect()
}

pub(crate) async fn get_currency(host: &str, token: &str) -> String {
    let res = call(Method::GET, host, PATH, Some(token), None).await;
    res.assert_status(200);
    res.body["currency"].as_str().unwrap().to_string()
}

pub(crate) async fn put_currency(host: &str, token: &str, currency: &str) -> Res {
    call(
        Method::PUT,
        host,
        PATH,
        Some(token),
        Some(json!({ "currency": currency })),
    )
    .await
}
