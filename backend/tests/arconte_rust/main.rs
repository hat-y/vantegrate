//! Arconte (T39, S2, S29, S31, ADR-0001 D45): `/api/v1/arconte` over HTTP against the running server
//! (`TENANCY_BASE_URL`, tenants `acme` and `globex`) with a local stand-in for the n8n workflow
//! (`ARCONTE_STUB_ADDR`, see `stub.rs`; the server's `N8N_ARCONTE_WEBHOOK_URL` and a 1.5 s
//! `N8N_ARCONTE_TIMEOUT_MS` are set by `run-rust.sh`), a second server WITHOUT the webhook
//! (`ARCONTE_UNCONFIGURED_BASE_URL`, the rate-limit server: logins there pick their client IP
//! through `X-Forwarded-For`), superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every
//! query filters the tenant) and `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`.
//! Run with `--test-threads=1`: one test flips globex's `arconte` licence.

#[path = "../common/ai_ledger.rs"]
mod ai_ledger;

#[path = "../common/ai_caps.rs"]
mod ai_caps;

#[path = "../common/onboarding.rs"]
mod onboarding;

#[path = "../common/licence_guard.rs"]
mod licence_guard;

#[path = "../common/raw_http.rs"]
mod raw_http;

mod access;
mod history;
mod process;
mod stub;

use base64::Engine;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ACME: &str = "acme.localhost";
pub(crate) const GLOBEX: &str = "globex.localhost";
pub(crate) const API: &str = "/api/v1/arconte";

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

/// One request. `base` is the server, `forwarded` the client IP for the trusted-proxy server.
pub(crate) async fn send(
    base: &str,
    method: Method,
    host: &str,
    path: &str,
    t: Option<&str>,
    body: Option<Vec<u8>>,
    forwarded: Option<&str>,
) -> Res {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .unwrap();
    let url = format!("{}{path}", base.trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
    if let Some(t) = t {
        b = b.bearer_auth(t);
    }
    if let Some(ip) = forwarded {
        b = b.header("x-forwarded-for", ip);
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

pub(crate) async fn call(
    method: Method,
    host: &str,
    path: &str,
    t: Option<&str>,
    json: Option<Value>,
) -> Res {
    let body = json.map(|j| serde_json::to_vec(&j).unwrap());
    send(&env("TENANCY_BASE_URL"), method, host, path, t, body, None).await
}

pub(crate) async fn login_on(base: &str, host: &str, forwarded: Option<&str>) -> String {
    let body = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    let body = Some(serde_json::to_vec(&body).unwrap());
    let path = "/api/v1/auth/login";
    let res = send(base, Method::POST, host, path, None, body, forwarded).await;
    assert_eq!(res.status, 200, "login: {}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

pub(crate) async fn admin(host: &str) -> String {
    login_on(&env("TENANCY_BASE_URL"), host, None).await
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

/// A fresh user of `host`'s tenant (registered by its admin) holding exactly `grants`.
pub(crate) async fn user_with(host: &str, grants: &[&str]) -> String {
    let admin_token = admin(host).await;
    let email = format!("{}@example.test", base("arc-user-"));
    let body = json!({ "email": email, "displayName": "Arc" });
    let path = "/api/v1/auth/register";
    call(Method::POST, host, path, Some(&admin_token), Some(body))
        .await
        .assert_status(201);
    crate::onboarding::redeem_latest(
        &env("TENANCY_BASE_URL"),
        host,
        &email,
        &env("CONTRACT_PASSWORD"),
    )
    .await;
    let body = json!({ "email": email, "password": env("CONTRACT_PASSWORD") });
    let res = call(Method::POST, host, "/api/v1/auth/login", None, Some(body)).await;
    let token = res.body["accessToken"].as_str().unwrap().to_string();
    if !grants.is_empty() {
        let key = base("arc-set-");
        let body = json!({ "key": key, "label": "Arc set", "grants": grants });
        let sets = "/api/v1/permission-sets";
        call(Method::POST, host, sets, Some(&admin_token), Some(body))
            .await
            .assert_status(201);
        let path = format!("/api/v1/users/{}/permission-sets/{key}", sub(&token));
        let assigned = call(
            Method::POST,
            host,
            &path,
            Some(&admin_token),
            Some(json!({})),
        )
        .await;
        assert_eq!(assigned.status, 201, "{}", assigned.body);
    }
    token
}

/// A user who may use Arconte in acme and start readings.
pub(crate) async fn arconte_user() -> String {
    user_with(ACME, &["app.arconte:visible", "arconte_documents:edit"]).await
}

pub(crate) fn process_body(models: &[&str]) -> Value {
    json!({ "base64": "QUJDRA==", "mime": "application/pdf", "models": models })
}

pub(crate) async fn post_process(t: &str, body: Value) -> Res {
    call(
        Method::POST,
        ACME,
        &format!("{API}/process"),
        Some(t),
        Some(body),
    )
    .await
}

pub(crate) async fn runs(t: &str, query: &str) -> Res {
    call(
        Method::GET,
        ACME,
        &format!("{API}/runs{query}"),
        Some(t),
        None,
    )
    .await
}

pub(crate) async fn run(host: &str, t: &str, id: &str) -> Res {
    call(
        Method::GET,
        host,
        &format!("{API}/runs/{id}"),
        Some(t),
        None,
    )
    .await
}
