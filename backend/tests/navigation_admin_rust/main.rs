//! Navigation admin API (T34 = T11c, S23, S30, ADR-0001 D40): `/api/v1/admin/navigation` behind
//! `setup:manage`. HTTP against the running server (`TENANCY_BASE_URL`, tenant `acme`), superuser
//! SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters the tenant) and
//! `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`. The tests share one tenant's app list, so run them
//! with `--test-threads=1` (run-rust.sh does); every test sweeps the rows it creates (slugs start
//! with `na-`) before and after, and restores the system apps.

#[path = "../common/onboarding.rs"]
mod onboarding;

mod audit;
mod chat_console_tab;
mod crud;
mod edit;
mod products;
mod reorder;

use base64::Engine;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ADMIN: &str = "/api/v1/admin/navigation";
pub(crate) const NAV: &str = "/api/v1/navigation";

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub(crate) struct Res {
    pub status: StatusCode,
    pub content_type: String,
    pub body: Value,
}

impl Res {
    pub fn assert_problem(&self, status: u16, code: &str) -> &Self {
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
        assert_eq!(self.body["code"], code, "{}", self.body);
        assert!(self.content_type.starts_with("application/problem+json"));
        self
    }

    pub fn assert_status(&self, status: u16) -> &Self {
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
        self
    }

    /// The `errors[].pointer` values of a problem.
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

pub(crate) const HOST: &str = "acme.localhost";
pub(crate) const TENANT: &str = "acme";

pub(crate) async fn login(email: &str, password: &str) -> String {
    let body = json!({ "email": email, "password": password });
    let res = call(Method::POST, "/api/v1/auth/login", None, Some(body)).await;
    assert_eq!(res.status, 200, "login {email}: {}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

pub(crate) async fn admin() -> String {
    login(&env("CONTRACT_USERNAME"), &env("CONTRACT_PASSWORD")).await
}

pub(crate) fn sub(token: &str) -> Uuid {
    let payload = token.split('.').nth(1).unwrap();
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .unwrap();
    let claims: Value = serde_json::from_slice(&raw).unwrap();
    claims["sub"].as_str().unwrap().parse().unwrap()
}

/// A unique `na-` slug (the sweep removes everything with this prefix).
pub(crate) fn slug() -> String {
    format!("na-{}", &Uuid::now_v7().simple().to_string()[20..])
}

pub(crate) async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

/// A fresh user without permissions (registered by the admin) and its token.
pub(crate) async fn new_user(admin_token: &str) -> String {
    let email = format!("{}@example.test", slug());
    let pw = env("CONTRACT_PASSWORD");
    let body = json!({ "email": email, "displayName": "Nav user" });
    call(
        Method::POST,
        "/api/v1/auth/register",
        Some(admin_token),
        Some(body),
    )
    .await
    .assert_status(201);
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), HOST, &email, &pw).await;
    login(&email, &pw).await
}

/// Gives the user of `user_token` a new permission set with `grants`.
pub(crate) async fn grant(admin_token: &str, user_token: &str, grants: &[&str]) -> String {
    let key = slug();
    let body = json!({ "key": key, "label": "Nav set", "grants": grants });
    call(
        Method::POST,
        "/api/v1/permission-sets",
        Some(admin_token),
        Some(body),
    )
    .await
    .assert_status(201);
    let path = format!("/api/v1/users/{}/permission-sets/{key}", sub(user_token));
    call(Method::POST, &path, Some(admin_token), Some(json!({})))
        .await
        .assert_status(201);
    key
}

/// Removes what the tests created (superuser SQL, prefix `na-`) and restores the system apps.
pub(crate) async fn sweep() {
    let pool = sql().await;
    for q in [
        "DELETE FROM meta_tabs WHERE slug LIKE 'na-%'",
        "DELETE FROM meta_apps WHERE slug LIKE 'na-%'",
        "DELETE FROM permission_set_grants WHERE resource_key LIKE 'na-%' OR resource_key LIKE '%.na-%'",
        "DELETE FROM object_definitions WHERE api_name LIKE 'NaObj%'",
        "UPDATE meta_apps SET is_active = true, sort_order = CASE slug WHEN 'sellium' THEN 0 ELSE 10 END \
         WHERE is_system",
    ] {
        sqlx::query(q).execute(&pool).await.unwrap();
    }
}

pub(crate) async fn tenant_id(pool: &sqlx::PgPool) -> Uuid {
    sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(TENANT)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// `GET /api/v1/navigation` of the caller as `[(app, [tab])]`.
pub(crate) async fn nav(t: &str) -> Vec<(String, Vec<String>)> {
    let res = call(Method::GET, NAV, Some(t), None).await;
    res.assert_status(200);
    res.body["apps"]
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

/// The admin list: `[(app slug, [tab slug])]` in the order the API returns them.
pub(crate) async fn listing(t: &str) -> Vec<(String, Vec<String>)> {
    let res = call(Method::GET, ADMIN, Some(t), None).await;
    res.assert_status(200);
    res.body["apps"]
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

pub(crate) async fn create_app(t: &str, slug: &str) -> Res {
    let body = json!({ "slug": slug, "label": "Nav app", "icon": "star" });
    call(Method::POST, &format!("{ADMIN}/apps"), Some(t), Some(body)).await
}

pub(crate) async fn create_component_tab(t: &str, app: &str, slug: &str) -> Res {
    let body = json!({ "slug": slug, "label": "Nav tab", "componentKey": "NavPage" });
    call(
        Method::POST,
        &format!("{ADMIN}/apps/{app}/tabs"),
        Some(t),
        Some(body),
    )
    .await
}
