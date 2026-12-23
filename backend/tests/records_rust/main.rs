//! Rust-only record behavior (T10b, T9d, ADR-0001 D29/D30, S21, S24, S27) that has no TS equivalent or goes
//! beyond the shared `api_contracts::records` tests: the `object/<resource>` capability of every
//! action, the owner-only visibility stub with its `view_all`/`modify_all` bypass, tenant
//! isolation, every value rule per field kind, unique/lookup checks under concurrency, soft delete
//! and restore, the audit rows, Order records and malformed input. HTTP against the running server
//! (`TENANCY_BASE_URL`, tenants `acme` and `globex`), superuser SQL (`TENANCY_ADMIN_DATABASE_URL`,
//! bypasses RLS: every query filters the tenant) and `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`.

#[path = "../common/onboarding.rs"]
mod onboarding;

mod access;
mod duplicates;
mod fls;
mod hierarchy;
mod indexing;
mod lifecycle;
mod list_filters;
mod list_order;
mod list_paging;
mod list_visibility;
mod navigation;
mod pins;
mod product_cost;
mod recycle_bin;
mod rules;
mod sharing;
mod sharing_rules;
mod views;
mod visibility;

use base64::Engine;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

const ADMIN_PATH: &str = "/api/v1/admin/custom-objects";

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

    /// The `errors[].pointer` values of a 400/409 problem.
    pub fn pointers(&self) -> Vec<String> {
        let errors = self.body["errors"].as_array().expect("errors");
        errors
            .iter()
            .map(|e| e["pointer"].as_str().unwrap().to_string())
            .collect()
    }
}

pub(crate) async fn call(
    method: Method,
    host: &str,
    path: &str,
    t: Option<&str>,
    json: Option<Value>,
) -> Res {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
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

pub(crate) fn host(slug: &str) -> String {
    format!("{slug}.localhost")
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

pub(crate) fn password() -> String {
    env("CONTRACT_PASSWORD")
}

/// The `sub` (user id) of an access token.
pub(crate) fn sub(token: &str) -> Uuid {
    let payload = token.split('.').nth(1).unwrap();
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .unwrap();
    let claims: Value = serde_json::from_slice(&raw).unwrap();
    claims["sub"].as_str().unwrap().parse().unwrap()
}

pub(crate) fn base(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

pub(crate) async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

/// A fresh user of the tenant without any permission (registered by the admin) and its token.
pub(crate) async fn new_user(host: &str, admin_token: &str) -> String {
    let email = format!("{}@example.test", base("rec-user-"));
    let body = json!({ "email": email, "displayName": "Rec user" });
    let res = call(
        Method::POST,
        host,
        "/api/v1/auth/register",
        Some(admin_token),
        Some(body),
    )
    .await;
    res.assert_status(201);
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), host, &email, &password()).await;
    login(host, &email, &password()).await
}

/// Gives the user of `user_token` a new permission set with `grants` (`resource:action`).
pub(crate) async fn grant(host: &str, admin_token: &str, user_token: &str, grants: &[String]) {
    let key = base("rec-set-");
    let body = json!({ "key": key, "label": "Rec set", "grants": grants });
    call(
        Method::POST,
        host,
        "/api/v1/permission-sets",
        Some(admin_token),
        Some(body),
    )
    .await
    .assert_status(201);
    let path = format!("/api/v1/users/{}/permission-sets/{key}", sub(user_token));
    let assigned = call(
        Method::POST,
        host,
        &path,
        Some(admin_token),
        Some(json!({})),
    )
    .await;
    assert_eq!(assigned.status, 201, "{}", assigned.body);
}

/// The payload keys of every field (active or not) of the object with this permission resource
/// in the tenant of `host`, read straight from SQL (the HTTP discovery route is FLS-filtered).
pub(crate) async fn field_keys(host: &str, resource: &str) -> Vec<String> {
    let slug = host.split('.').next().unwrap().to_string();
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT f.api_name FROM field_definitions f \
         JOIN object_definitions o ON o.id = f.object_id AND o.tenant_id = f.tenant_id \
         JOIN tenants t ON t.id = o.tenant_id \
         WHERE t.slug = $1 AND o.permission_resource = $2",
    )
    .bind(slug)
    .bind(resource)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    rows.into_iter()
        .map(|(n,)| n.strip_suffix("__c").unwrap_or(&n).to_string())
        .collect()
}

/// Object `grants` on the resource: `grant_on(.., "project", &["read", "edit"])`. Since T10d1
/// (S28, fail-closed) a user needs field grants too, so these tests, which are about the object
/// capability and visibility, also get `read` + `edit` on EVERY field of the object; the
/// per-field cases live in `fls.rs` and use `grant` directly.
pub(crate) async fn grant_on(
    host: &str,
    admin_token: &str,
    user_token: &str,
    resource: &str,
    actions: &[&str],
) {
    let mut grants: Vec<String> = actions.iter().map(|a| format!("{resource}:{a}")).collect();
    for key in field_keys(host, resource).await {
        grants.push(format!("{resource}.{key}:read"));
        grants.push(format!("{resource}.{key}:edit"));
    }
    grant(host, admin_token, user_token, &grants).await;
}

/// A custom object with the given extra fields (`{apiName, label, kind, ...}`); returns its JSON.
pub(crate) async fn object(host: &str, t: &str, fields: &[Value]) -> Value {
    let body = json!({ "apiName": base("Rec"), "label": "Rec", "pluralLabel": "Recs" });
    let path = format!("{ADMIN_PATH}/objects");
    let made = call(Method::POST, host, &path, Some(t), Some(body)).await;
    made.assert_status(201);
    let id = made.body["id"].as_str().unwrap().to_string();
    for field in fields {
        let path = format!("{ADMIN_PATH}/objects/{id}/fields");
        let res = call(Method::POST, host, &path, Some(t), Some(field.clone())).await;
        res.assert_status(201);
    }
    made.body
}

pub(crate) fn stored(object: &Value) -> String {
    object["apiName"].as_str().unwrap().to_string()
}

pub(crate) fn resource(object: &Value) -> String {
    object["permissionResource"].as_str().unwrap().to_string()
}

pub(crate) fn records(object: &Value) -> String {
    format!("/api/v1/objects/{}/records", stored(object))
}

pub(crate) async fn create(host: &str, t: &str, object: &Value, data: Value) -> Res {
    let body = json!({ "data": data });
    call(Method::POST, host, &records(object), Some(t), Some(body)).await
}

pub(crate) async fn patch(host: &str, t: &str, object: &Value, id: &str, data: Value) -> Res {
    let path = format!("{}/{id}", records(object));
    let body = json!({ "data": data });
    call(Method::PATCH, host, &path, Some(t), Some(body)).await
}

pub(crate) async fn get(host: &str, t: &str, object: &Value, id: &str) -> Res {
    let path = format!("{}/{id}", records(object));
    call(Method::GET, host, &path, Some(t), None).await
}

pub(crate) async fn action(host: &str, t: &str, object: &Value, id: &str, what: &str) -> Res {
    let path = format!("{}/{id}/{what}", records(object));
    call(Method::POST, host, &path, Some(t), None).await
}

pub(crate) fn id_of(res: &Res) -> String {
    res.assert_status(201);
    res.body["id"].as_str().unwrap().to_string()
}
