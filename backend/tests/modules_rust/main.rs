//! Module licences (T35, S2, S29, S31, ADR-0001 D41): `tenant_modules` decides which client modules
//! a tenant has. HTTP against the running server (`TENANCY_BASE_URL`, tenant `acme`), superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`) to licence and revoke modules (tenants cannot licence
//! themselves: the app role only reads the table) and `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`.
//! The tests flip acme's licences, so run them with `--test-threads=1` (run-rust.sh does); every
//! test licenses every module again before and after, and sweeps the `mo-` rows it creates.

#[path = "../common/onboarding.rs"]
mod onboarding;

#[path = "../common/licence_guard.rs"]
mod licence_guard;

mod effects;
mod seeded;

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ADMIN: &str = "/api/v1/admin/navigation";
pub(crate) const NAV: &str = "/api/v1/navigation";
pub(crate) const ME: &str = "/api/v1/auth/me";
pub(crate) const HOST: &str = "acme.localhost";
pub(crate) const MODULES: [&str; 6] = [
    "arconte",
    "assistant-runtime",
    "media",
    "sellium-chat",
    "sellium-orders",
    "vantios",
];

fn env(name: &str) -> String {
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
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
        assert_eq!(self.body["code"], code, "{}", self.body);
        assert!(self.content_type.starts_with("application/problem+json"));
        self
    }

    pub fn pointers(&self) -> Vec<String> {
        let errors = self.body["errors"].as_array().expect("errors");
        errors
            .iter()
            .map(|e| e["pointer"].as_str().unwrap().to_string())
            .collect()
    }
}

pub(crate) async fn call(method: Method, path: &str, t: Option<&str>, json: Option<Value>) -> Res {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", HOST);
    if let Some(t) = t {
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

pub(crate) async fn admin() -> String {
    let body = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    let res = call(Method::POST, "/api/v1/auth/login", None, Some(body)).await;
    assert_eq!(res.status, 200, "login: {}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

pub(crate) fn slug() -> String {
    format!("mo-{}", &Uuid::now_v7().simple().to_string()[20..])
}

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

/// Licenses every module to acme again and removes what the tests created (superuser SQL).
pub(crate) async fn reset() {
    let pool = sql().await;
    let tenant = tenant_id(&pool, "acme").await;
    for key in MODULES {
        license(&pool, tenant, key).await;
    }
    for q in [
        "DELETE FROM meta_tabs WHERE slug LIKE 'mo-%'",
        "DELETE FROM meta_apps WHERE slug LIKE 'mo-%'",
        "DELETE FROM setup_audit_trail WHERE target_key LIKE 'mo-%' OR target_key LIKE '%.mo-%'",
        "UPDATE meta_apps SET is_active = true WHERE is_system",
    ] {
        sqlx::query(q).execute(&pool).await.unwrap();
    }
}

pub(crate) async fn license(pool: &sqlx::PgPool, tenant: Uuid, key: &str) {
    sqlx::query(
        "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, $2) \
         ON CONFLICT DO NOTHING",
    )
    .bind(tenant)
    .bind(key)
    .execute(pool)
    .await
    .unwrap();
}

pub(crate) async fn revoke(key: &str) {
    let pool = sql().await;
    let tenant = tenant_id(&pool, "acme").await;
    sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = $2")
        .bind(tenant)
        .bind(key)
        .execute(&pool)
        .await
        .unwrap();
}

/// `GET /api/v1/navigation` as `[(app, [tab])]`.
pub(crate) async fn nav(t: &str) -> Vec<(String, Vec<String>)> {
    let res = call(Method::GET, NAV, Some(t), None).await;
    res.assert_status(200);
    apps_of(&res.body)
}

/// The admin list as `[(app, [tab])]`.
pub(crate) async fn listing(t: &str) -> Value {
    let res = call(Method::GET, ADMIN, Some(t), None).await;
    res.assert_status(200);
    res.body
}

pub(crate) fn apps_of(body: &Value) -> Vec<(String, Vec<String>)> {
    body["apps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            let tabs = a["tabs"].as_array().unwrap();
            (
                a["slug"].as_str().unwrap().to_string(),
                tabs.iter()
                    .map(|t| t["slug"].as_str().unwrap().to_string())
                    .collect(),
            )
        })
        .collect()
}
