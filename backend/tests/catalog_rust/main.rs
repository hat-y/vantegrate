//! The legacy catalog and customer routes (T44, S2, S31, ADR-0001 D49) over HTTP against the
//! running server (`TENANCY_BASE_URL`, tenants `acme` and `globex`): the public
//! `GET /api/products`, `/api/products/{slug}`, `/api/categories` exactly as braviktools-front reads
//! them, and `POST /api/customers/from-agent` behind the n8n provider gate (`N8N_PROVIDER_TOKEN`,
//! `N8N_PROVIDER_HMAC_KEY`, the server's values). Fixtures go through the public records API
//! (`CONTRACT_USERNAME`/`CONTRACT_PASSWORD`); superuser SQL (`TENANCY_ADMIN_DATABASE_URL`) only
//! reads or seeds `product_stock`. The tenants are shared: every test creates uniquely named
//! rows and compares before/after or filters by them, never absolute counts.

mod customers;
mod products;

use hmac::{Hmac, Mac};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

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

pub(crate) fn acme() -> String {
    "acme.localhost".into()
}

pub(crate) fn globex() -> String {
    "globex.localhost".into()
}

/// One raw request; the Host header selects the tenant.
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

/// A public GET: no credentials at all, like the front's server-side fetch.
pub(crate) async fn public_get(host: &str, path: &str) -> Res {
    send(Method::GET, host, path, &[], None).await
}

pub(crate) fn base(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

// ── The provider gate, as n8n calls it ─────────────────────────────────────────────────────────

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn sign(body: &[u8]) -> String {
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

pub(crate) const FROM_AGENT: &str = "/api/customers/from-agent";

/// A fully authenticated n8n call with a JSON body.
pub(crate) async fn from_agent(host: &str, body: &Value, agent: Option<&str>) -> Res {
    from_agent_raw(host, serde_json::to_vec(body).unwrap(), agent).await
}

pub(crate) async fn from_agent_raw(host: &str, bytes: Vec<u8>, agent: Option<&str>) -> Res {
    let headers = gate_headers(&bytes, agent);
    send(Method::POST, host, FROM_AGENT, &headers, Some(bytes)).await
}

// ── Fixtures through the public records API (admin token) ──────────────────────────────────────

fn bearer(t: &str) -> Vec<(&'static str, String)> {
    vec![("authorization", format!("Bearer {t}"))]
}

pub(crate) async fn admin(host: &str) -> String {
    let body = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    let bytes = serde_json::to_vec(&body).unwrap();
    let res = send(Method::POST, host, "/api/v1/auth/login", &[], Some(bytes)).await;
    res.assert_status(200);
    res.body["accessToken"].as_str().unwrap().to_string()
}

async fn post_json(host: &str, path: &str, t: &str, body: Value) -> Res {
    let bytes = serde_json::to_vec(&body).unwrap();
    send(Method::POST, host, path, &bearer(t), Some(bytes)).await
}

/// What the n8n agent user needs to find or create a customer: `customers:create` and edit on
/// the fields the route writes.
pub(crate) const AGENT_GRANTS: &[&str] = &[
    "customers:create",
    "customers.Name:edit",
    "customers.phone:edit",
];

/// A new user of the tenant (registered by the admin) that holds exactly `grants` through its
/// own permission set; returns its id.
pub(crate) async fn user_with(host: &str, t: &str, grants: &[&str]) -> String {
    let email = format!("{}@example.test", base("cat44-user-"));
    let body = json!({ "email": email, "displayName": "n8n" });
    let res = post_json(host, "/api/v1/auth/register", t, body).await;
    res.assert_status(201);
    let id = res.body["id"]
        .as_str()
        .or_else(|| res.body["user"]["id"].as_str())
        .unwrap_or_else(|| panic!("register answer without an id: {}", res.body))
        .to_string();
    let key = base("cat44-set-").to_lowercase();
    let set = json!({ "key": key, "label": "n8n agent", "grants": grants });
    post_json(host, "/api/v1/permission-sets", t, set)
        .await
        .assert_status(201);
    let path = format!("/api/v1/users/{id}/permission-sets/{key}");
    post_json(host, &path, t, json!({}))
        .await
        .assert_status(201);
    id
}

/// A new n8n agent user with the grants a customer upsert needs.
pub(crate) async fn new_user(host: &str, t: &str) -> String {
    user_with(host, t, AGENT_GRANTS).await
}

pub(crate) async fn create(host: &str, t: &str, object: &str, data: Value) -> String {
    let path = format!("/api/v1/objects/{object}/records");
    let res = post_json(host, &path, t, json!({ "data": data })).await;
    res.assert_status(201);
    res.body["id"].as_str().unwrap().to_string()
}

pub(crate) async fn soft_delete(host: &str, t: &str, object: &str, id: &str) {
    let path = format!("/api/v1/objects/{object}/records/{id}/delete");
    post_json(host, &path, t, json!({}))
        .await
        .assert_status(204);
}

pub(crate) async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}
