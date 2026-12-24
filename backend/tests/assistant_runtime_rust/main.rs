//! The assistant runtime (T43, S2, S31, ADR-0001 D61) over HTTP against the main server
//! (`TENANCY_BASE_URL`, tenants `acme` and `globex`) at the legacy paths
//! `/api/assistant-runtime-configs*`, with stand-ins for OpenRouter (`OPENROUTER_STUB_ADDR`) and
//! the n8n chat bot (`CHAT_STUB_ADDR`, see `stub.rs`; the server's `CHAT_OPENROUTER_*` and
//! `N8N_WEBHOOK_URL` point at them), superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS:
//! every query filters tenant and bot) to read audit rows and flip licences, the fixture admin
//! (`CONTRACT_USERNAME`/`CONTRACT_PASSWORD`) and the provider gate secrets
//! (`N8N_PROVIDER_TOKEN`/`N8N_PROVIDER_HMAC_KEY`, which the tests also use to sign). Run with
//! `--test-threads=1`: one test flips globex's `assistant-runtime` licence and the stubs' logs are
//! read by position. Every bot key is unique to its test (the tenants are shared).

#[path = "../common/ai_ledger.rs"]
mod ai_ledger;

#[path = "../common/ai_caps.rs"]
mod ai_caps;

#[path = "../common/onboarding.rs"]
mod onboarding;

#[path = "../common/licence_guard.rs"]
mod licence_guard;

#[path = "../common/setup_user.rs"]
mod setup_user;

#[path = "../common/external_credential.rs"]
mod external_credential;

mod access;
mod chat;
mod grants;
mod lifecycle;
mod published;
mod stub;

use hmac::{Hmac, Mac};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ACME: &str = "acme.localhost";
pub(crate) const GLOBEX: &str = "globex.localhost";
pub(crate) const BASE: &str = "/api/assistant-runtime-configs";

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
        self.body["errors"]
            .as_array()
            .expect("errors")
            .iter()
            .map(|e| e["pointer"].as_str().unwrap().to_string())
            .collect()
    }

    pub fn id(&self) -> String {
        self.body["id"].as_str().unwrap().to_string()
    }
}

/// One raw request as tenant `host`; `headers` are sent as given.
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

pub(crate) async fn call(
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    json: Option<Value>,
) -> Res {
    let headers: Vec<_> = token
        .map(|t| ("authorization", format!("Bearer {t}")))
        .into_iter()
        .collect();
    send(
        method,
        host,
        path,
        &headers,
        json.map(|j| j.to_string().into_bytes()),
    )
    .await
}

pub(crate) async fn login(host: &str, email: &str) -> String {
    let body = json!({ "email": email, "password": env("CONTRACT_PASSWORD") });
    let res = call(Method::POST, host, "/api/v1/auth/login", None, Some(body)).await;
    res.assert_status(200);
    res.body["accessToken"].as_str().unwrap().to_string()
}

pub(crate) async fn admin(host: &str) -> String {
    login(host, &env("CONTRACT_USERNAME")).await
}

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
    format!("{prefix}-{}", &Uuid::now_v7().simple().to_string()[12..])
}

/// A fresh user of `host`'s tenant (registered by its admin) with no permission sets.
pub(crate) async fn plain_user(host: &str) -> String {
    let admin_token = admin(host).await;
    let email = format!("{}@example.test", unique("arc-user"));
    let body = json!({ "email": email, "displayName": "Arc Op" });
    call(
        Method::POST,
        host,
        "/api/v1/auth/register",
        Some(&admin_token),
        Some(body),
    )
    .await
    .assert_status(201);
    crate::onboarding::redeem_latest(
        &env("TENANCY_BASE_URL"),
        host,
        &email,
        &env("CONTRACT_PASSWORD"),
    )
    .await;
    login(host, &email).await
}

pub(crate) async fn sql() -> PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

pub(crate) async fn tenant_id(pool: &PgPool, host: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(host.split('.').next().unwrap())
        .fetch_one(pool)
        .await
        .unwrap()
}

/// The audit actions written for one config row, oldest first.
pub(crate) async fn audit_actions(host: &str, config_id: &str) -> Vec<String> {
    let pool = sql().await;
    sqlx::query_scalar(
        "SELECT action FROM setup_audit_trail \
         WHERE tenant_id = $1 AND section = 'assistant_runtime' AND target_key = $2 \
         ORDER BY created_at, id",
    )
    .bind(tenant_id(&pool, host).await)
    .bind(config_id)
    .fetch_all(&pool)
    .await
    .unwrap()
}

/// Every assistant audit row of the tenant (to prove a rejected call wrote none).
pub(crate) async fn audit_count(host: &str) -> i64 {
    let pool = sql().await;
    sqlx::query_scalar(
        "SELECT count(*) FROM setup_audit_trail WHERE tenant_id = $1 AND section = 'assistant_runtime'",
    )
    .bind(tenant_id(&pool, host).await)
    .fetch_one(&pool)
    .await
    .unwrap()
}

/// A valid assistant configuration; `name` makes the rendered prompt recognizable.
pub(crate) fn config(name: &str) -> Value {
    json!({
        "identity": { "name": name, "role": "asesora de ventas" },
        "communication": {
            "language": "es-AR", "formality": "casual", "regionalStyle": "rioplatense",
            "verbosity": "breve", "technicalLevel": "básico", "emojiPolicy": "sin emojis"
        },
        "conversation": { "askNamePolicy": "never" },
        "commercial": { "primaryCta": "Pedí tu cotización" }
    })
}

pub(crate) async fn create(host: &str, token: &str, bot: &str, name: &str, template: &str) -> Res {
    let body =
        json!({ "botId": bot, "templateMarkdown": template, "assistantConfig": config(name) });
    call(Method::POST, host, BASE, Some(token), Some(body)).await
}

/// Creates a draft and publishes it; returns its id.
pub(crate) async fn publish_new(
    host: &str,
    token: &str,
    bot: &str,
    name: &str,
    template: &str,
) -> String {
    let draft = create(host, token, bot, name, template).await;
    draft.assert_status(201);
    let id = draft.id();
    call(
        Method::POST,
        host,
        &format!("{BASE}/{id}/publish"),
        Some(token),
        None,
    )
    .await
    .assert_status(200);
    id
}

// ---- The provider gate, as n8n calls it ----------------------------------------------------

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

/// Bearer + timestamp + signature of the (empty) body, like the n8n HTTP node.
pub(crate) fn gate_headers() -> Vec<(&'static str, String)> {
    let ts = unix_now();
    vec![
        (
            "authorization",
            format!("Bearer {}", env("N8N_PROVIDER_TOKEN")),
        ),
        ("x-webhook-timestamp", ts.to_string()),
        ("x-webhook-signature", format!("t={ts},v1={}", sign(b""))),
    ]
}

pub(crate) async fn read_published(host: &str, bot: &str) -> Res {
    send(
        Method::GET,
        host,
        &format!("{BASE}/{bot}/published"),
        &gate_headers(),
        None,
    )
    .await
}
