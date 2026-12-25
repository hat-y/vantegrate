//! Orders (T57, S2, S27, S33, ADR-0001 D47) over HTTP against the running server
//! (`TENANCY_BASE_URL`, tenants `acme` and `globex`), superuser SQL (`TENANCY_ADMIN_DATABASE_URL`,
//! bypasses RLS: every query filters by the ids the test created) and
//! `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`. Every test makes its own customer and products, so
//! the tests run in parallel on the shared tenants and never assume absolute counts.

#[path = "../common/onboarding.rs"]
mod onboarding;

mod access;
mod computed;
mod create;
mod currency;
mod detail;
mod filter;
mod inventory;
mod lines;
mod pins;
mod read_only;
mod standard_fields;
mod steps;
mod stock;
mod transitions;

use base64::Engine;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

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
        self.assert_status(status);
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

    pub fn id(&self) -> String {
        self.body["id"].as_str().unwrap().to_string()
    }

    pub fn status_field(&self) -> String {
        self.body["data"]["status"].as_str().unwrap().to_string()
    }

    pub fn number(&self) -> String {
        self.body["data"]["orderNumber"]
            .as_str()
            .unwrap()
            .to_string()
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

pub(crate) fn acme() -> String {
    "acme.localhost".into()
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

// ── Users and permissions ──────────────────────────────────────────────────────────────────────

pub(crate) async fn new_user(host: &str, admin_token: &str) -> String {
    let email = format!("{}@example.test", base("ord-user-"));
    let password = env("CONTRACT_PASSWORD");
    let body = json!({ "email": email, "displayName": "Ord user" });
    let path = "/api/v1/auth/register";
    let res = call(Method::POST, host, path, Some(admin_token), Some(body)).await;
    res.assert_status(201);
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), host, &email, &password).await;
    login(host, &email, &password).await
}

/// A new permission set with `grants` (`resource:action`) assigned to the user of `user_token`.
pub(crate) async fn grant(host: &str, admin_token: &str, user_token: &str, grants: &[String]) {
    let key = base("ord-set-");
    let body = json!({ "key": key, "label": "Ord set", "grants": grants });
    let path = "/api/v1/permission-sets";
    let made = call(Method::POST, host, path, Some(admin_token), Some(body)).await;
    made.assert_status(201);
    let path = format!("/api/v1/users/{}/permission-sets/{key}", sub(user_token));
    let json = Some(json!({}));
    let res = call(Method::POST, host, &path, Some(admin_token), json).await;
    res.assert_status(201);
}

async fn field_keys(host: &str, resource: &str) -> Vec<String> {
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

/// Object `actions` on `resource` plus read and edit on every field of it (field security is
/// fail-closed, so these tests, about object capabilities, grant every field).
pub(crate) async fn grant_on(host: &str, admin_token: &str, user: &str, res: &str, acts: &[&str]) {
    let mut grants: Vec<String> = acts.iter().map(|a| format!("{res}:{a}")).collect();
    for key in field_keys(host, res).await {
        grants.push(format!("{res}.{key}:read"));
        grants.push(format!("{res}.{key}:edit"));
    }
    grant(host, admin_token, user, &grants).await;
}

/// The three step grants (sellium-records S19).
pub(crate) async fn grant_steps(host: &str, admin_token: &str, user: &str) {
    let grants = [steps::CONFIRM, steps::DISPATCH, steps::CANCEL].map(String::from);
    grant(host, admin_token, user, &grants).await;
}

// ── Fixtures ───────────────────────────────────────────────────────────────────────────────────

pub(crate) async fn record(host: &str, t: &str, object: &str, data: Value) -> Res {
    let path = format!("/api/v1/objects/{object}/records");
    call(
        Method::POST,
        host,
        &path,
        Some(t),
        Some(json!({ "data": data })),
    )
    .await
}

pub(crate) async fn customer(host: &str, t: &str) -> String {
    let res = record(host, t, "Customer", json!({ "Name": base("Cust ") })).await;
    res.assert_status(201);
    res.id()
}

/// A Product with this stock value (seeded into `product_stock` on first use) and price.
pub(crate) async fn product(host: &str, t: &str, stock: i64, price_cents: i64) -> String {
    let data = json!({ "Name": base("Prod "), "stock": stock, "priceCents": price_cents });
    let res = record(host, t, "Product", data).await;
    res.assert_status(201);
    res.id()
}

pub(crate) async fn make_order(host: &str, t: &str, customer: &str, items: &[(&str, i64)]) -> Res {
    let items: Vec<Value> = items
        .iter()
        .map(|(p, q)| json!({ "productId": p, "qty": q }))
        .collect();
    let body = json!({
        "data": { "Name": base("Ord "), "customerId": customer },
        "items": items,
    });
    let path = "/api/v1/objects/Order/records";
    call(Method::POST, host, path, Some(t), Some(body)).await
}

/// A new draft order (status 201 asserted) for a fresh customer.
pub(crate) async fn draft(host: &str, t: &str, items: &[(&str, i64)]) -> Res {
    let c = customer(host, t).await;
    let res = make_order(host, t, &c, items).await;
    res.assert_status(201);
    res
}

pub(crate) async fn act(host: &str, t: &str, order: &str, what: &str, body: Option<Value>) -> Res {
    let path = format!("/api/v1/objects/Order/records/{order}/actions/{what}");
    call(
        Method::POST,
        host,
        &path,
        Some(t),
        Some(body.unwrap_or(json!({}))),
    )
    .await
}

pub(crate) async fn get_order(host: &str, t: &str, order: &str) -> Res {
    let path = format!("/api/v1/objects/Order/records/{order}");
    call(Method::GET, host, &path, Some(t), None).await
}

// ── Database reads (superuser, by the ids the test made) ───────────────────────────────────────

/// `None` when the product has no stock row yet.
pub(crate) async fn stock_of(product: &str) -> Option<i32> {
    sqlx::query_scalar("SELECT quantity FROM product_stock WHERE product_id = $1")
        .bind(product.parse::<Uuid>().unwrap())
        .fetch_optional(&sql().await)
        .await
        .unwrap()
}

/// `(delta, reason)` of the product's ledger, oldest first.
pub(crate) async fn ledger(product: &str) -> Vec<(i32, String)> {
    sqlx::query_as(
        "SELECT delta, reason FROM stock_movements WHERE product_id = $1 \
         ORDER BY created_at, id",
    )
    .bind(product.parse::<Uuid>().unwrap())
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

pub(crate) async fn order_movements(order: &str) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM stock_movements WHERE order_id = $1")
        .bind(order.parse::<Uuid>().unwrap())
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

pub(crate) async fn audit_rows(order: &str) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM custom_object_record_audit WHERE record_id = $1")
        .bind(order.parse::<Uuid>().unwrap())
        .fetch_one(&sql().await)
        .await
        .unwrap()
}
