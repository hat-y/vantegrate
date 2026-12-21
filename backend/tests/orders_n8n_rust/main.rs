//! The n8n order routes (T58, S2, S33, ADR-0001 D48) over HTTP against the running server
//! (`TENANCY_BASE_URL`, tenants `acme` and `globex`): `POST /api/v1/n8n/orders/from-agent` and
//! `/preview` behind the provider gate. The server runs with `N8N_PROVIDER_TOKEN` and
//! `N8N_PROVIDER_HMAC_KEY` (hex), which the tests also read to sign (`run-rust.sh` sets both).
//! Superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters by tenant or by
//! the ids the test made) and `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` for the fixtures (users,
//! customers, products go through the public records API). Run with `--test-threads=1`: one test
//! flips globex's `sellium-orders` licence. Counts are compared before/after, never absolute.

#[path = "../common/licence_guard.rs"]
mod licence_guard;

mod auth;
mod from_agent;
mod preview;

use hmac::{Hmac, Mac};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const FROM_AGENT: &str = "/api/v1/n8n/orders/from-agent";
pub(crate) const PREVIEW: &str = "/api/v1/n8n/orders/preview";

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

    pub fn pointers(&self) -> Vec<String> {
        let errors = self.body["errors"].as_array().expect("errors");
        errors
            .iter()
            .map(|e| e["pointer"].as_str().unwrap().to_string())
            .collect()
    }
}

pub(crate) fn acme() -> String {
    "acme.localhost".into()
}

pub(crate) fn globex() -> String {
    "globex.localhost".into()
}

/// One raw request; `headers` are sent as given (the Host header selects the tenant).
pub(crate) async fn send(
    method: Method,
    host: &str,
    path: &str,
    headers: &[(&str, String)],
    body: Option<Vec<u8>>,
) -> Res {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
    for (k, v) in headers {
        b = b.header(*k, v);
    }
    if let Some(body) = body {
        b = b.header("content-type", "application/json").body(body);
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

// ── The provider gate, as n8n calls it ─────────────────────────────────────────────────────────

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

/// `HMAC-SHA256(hex key, body)` as lowercase hex.
pub(crate) fn sign(body: &[u8]) -> String {
    let key = env("N8N_PROVIDER_HMAC_KEY");
    let key: Vec<u8> = (0..key.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&key[i..i + 2], 16).unwrap())
        .collect();
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).unwrap();
    mac.update(body);
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Bearer + timestamp + signature of exactly these bytes (+ the agent header when given).
pub(crate) fn gate_headers(body: &[u8], agent: Option<&str>) -> Vec<(&'static str, String)> {
    let ts = unix_now();
    let mut h = vec![
        (
            "authorization",
            format!("Bearer {}", env("N8N_PROVIDER_TOKEN")),
        ),
        ("x-webhook-timestamp", ts.to_string()),
        ("x-webhook-signature", format!("t={ts},v1={}", sign(body))),
    ];
    if let Some(agent) = agent {
        h.push(("x-agent-session-user", agent.to_string()));
    }
    h
}

/// A fully authenticated n8n call.
pub(crate) async fn n8n(host: &str, path: &str, body: &Value, agent: Option<&str>) -> Res {
    let bytes = serde_json::to_vec(body).unwrap();
    let headers = gate_headers(&bytes, agent);
    send(Method::POST, host, path, &headers, Some(bytes)).await
}

// ── Fixtures through the public API (admin token) ──────────────────────────────────────────────

pub(crate) fn base(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

fn bearer(t: &str) -> Vec<(&'static str, String)> {
    vec![("authorization", format!("Bearer {t}"))]
}

async fn api(host: &str, path: &str, t: &str, body: Value) -> Res {
    let bytes = serde_json::to_vec(&body).unwrap();
    send(Method::POST, host, path, &bearer(t), Some(bytes)).await
}

pub(crate) async fn admin(host: &str) -> String {
    let body = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    let bytes = serde_json::to_vec(&body).unwrap();
    let res = send(Method::POST, host, "/api/v1/auth/login", &[], Some(bytes)).await;
    res.assert_status(200);
    res.body["accessToken"].as_str().unwrap().to_string()
}

/// What the n8n agent user needs to draft an order: create on Order and edit on the fields the
/// route writes (`orders:create` + field permissions, like any user of the screen).
pub(crate) const AGENT_GRANTS: &[&str] = &[
    "orders:create",
    "orders.Name:edit",
    "orders.customerId:edit",
    "orders.notes:edit",
];

/// A new user of the tenant (registered by the admin) that holds exactly `grants` through its
/// own permission set; returns its id.
pub(crate) async fn user_with(host: &str, admin_token: &str, grants: &[&str]) -> String {
    let email = format!("{}@example.test", base("n8n-user-"));
    let body = json!({ "email": email, "displayName": "n8n" });
    let res = api(host, "/api/v1/auth/register", admin_token, body).await;
    res.assert_status(201);
    let id = res.body["id"]
        .as_str()
        .or_else(|| res.body["user"]["id"].as_str())
        .unwrap_or_else(|| panic!("register answer without an id: {}", res.body))
        .to_string();
    let key = base("n8n-set-").to_lowercase();
    let set = json!({ "key": key, "label": "n8n agent", "grants": grants });
    api(host, "/api/v1/permission-sets", admin_token, set)
        .await
        .assert_status(201);
    let path = format!("/api/v1/users/{id}/permission-sets/{key}");
    api(host, &path, admin_token, json!({}))
        .await
        .assert_status(201);
    id
}

/// A new n8n agent user with the grants an order draft needs.
pub(crate) async fn new_user(host: &str, admin_token: &str) -> String {
    user_with(host, admin_token, AGENT_GRANTS).await
}

pub(crate) async fn record(host: &str, t: &str, object: &str, data: Value) -> Res {
    let path = format!("/api/v1/objects/{object}/records");
    api(host, &path, t, json!({ "data": data })).await
}

pub(crate) async fn customer(host: &str, t: &str) -> String {
    let res = record(host, t, "Customer", json!({ "Name": base("Cust ") })).await;
    res.assert_status(201);
    res.body["id"].as_str().unwrap().to_string()
}

/// A Product with this stock value (NOT yet in `product_stock`: it is seeded on first use) and price.
pub(crate) async fn product(host: &str, t: &str, stock: i64, price_cents: i64) -> String {
    let data = json!({ "Name": base("Prod "), "stock": stock, "priceCents": price_cents });
    let res = record(host, t, "Product", data).await;
    res.assert_status(201);
    res.body["id"].as_str().unwrap().to_string()
}

pub(crate) async fn get(host: &str, t: &str, path: &str) -> Res {
    send(Method::GET, host, path, &bearer(t), None).await
}

pub(crate) async fn act(host: &str, t: &str, order: &str, what: &str) -> Res {
    let path = format!("/api/v1/objects/Order/records/{order}/actions/{what}");
    api(host, &path, t, json!({})).await
}

// ── Database reads (superuser) ─────────────────────────────────────────────────────────────────

pub(crate) async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

/// Row counts of everything an order or a stock change writes, for one tenant.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Footprint {
    orders: i64,
    lines: i64,
    stock_rows: i64,
    movements: i64,
    audits: i64,
    counters: i64,
}

async fn count(pool: &sqlx::PgPool, q: &str, slug: &str) -> i64 {
    let q = q.replace("$T", "(SELECT id FROM tenants WHERE slug = $1)");
    sqlx::query_scalar(&q)
        .bind(slug)
        .fetch_one(pool)
        .await
        .unwrap()
}

pub(crate) async fn footprint(slug: &str) -> Footprint {
    let pool = sql().await;
    let orders = "SELECT count(*) FROM custom_object_records r \
        JOIN object_definitions o ON o.id = r.object_id \
        WHERE r.tenant_id = $T AND o.api_name = 'Order'";
    let counters = "SELECT coalesce(sum(last_value), 0)::bigint FROM order_number_counters \
        WHERE tenant_id = $T";
    Footprint {
        orders: count(&pool, orders, slug).await,
        lines: count(
            &pool,
            "SELECT count(*) FROM order_items WHERE tenant_id = $T",
            slug,
        )
        .await,
        stock_rows: count(
            &pool,
            "SELECT count(*) FROM product_stock WHERE tenant_id = $T",
            slug,
        )
        .await,
        movements: count(
            &pool,
            "SELECT count(*) FROM stock_movements WHERE tenant_id = $T",
            slug,
        )
        .await,
        audits: count(
            &pool,
            "SELECT count(*) FROM custom_object_record_audit WHERE tenant_id = $T",
            slug,
        )
        .await,
        counters: count(&pool, counters, slug).await,
    }
}

/// `None` when the product has no stock row yet.
pub(crate) async fn stock_of(product: &str) -> Option<i32> {
    sqlx::query_scalar("SELECT quantity FROM product_stock WHERE product_id = $1")
        .bind(product.parse::<Uuid>().unwrap())
        .fetch_optional(&sql().await)
        .await
        .unwrap()
}

/// Licence of the `sellium-orders` module of one tenant.
pub(crate) async fn set_orders_licence(slug: &str, licensed: bool) {
    let pool = sql().await;
    let id: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(slug)
        .fetch_one(&pool)
        .await
        .unwrap();
    let q = if licensed {
        "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'sellium-orders') ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'sellium-orders'"
    };
    sqlx::query(q).bind(id).execute(&pool).await.unwrap();
}
