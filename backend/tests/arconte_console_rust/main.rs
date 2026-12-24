//! The Arconte console (T11 of arconte-os, S4, L11) over HTTP against the running server
//! (`TENANCY_BASE_URL`, tenants `acme` and `globex`): the WhatsApp intake (a signed Meta webhook
//! carrying a document, the media download from a stand-in graph.facebook.com served by this
//! process at `META_STUB_ADDR`, the document and its link to the conversation, the reading by the
//! stand-in OpenRouter of `arconte_intake_rust` at `OPENROUTER_STUB_ADDR`, the automatic reply queued in the
//! outbox) and the Arconte mode of the chat console (`/api/chat/*` with `scope=arconte`, or a
//! tenant licensed for Arconte without Sellium chat: filters, counts, pagination, gates, reply, take
//! and return control, assign, folders, tenant isolation). Superuser SQL (`TENANCY_ADMIN_DATABASE_URL`) builds fixtures and reads the
//! outbox; the main server runs without the dispatcher, so the reply stays `pending`.
//! Needs `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`. Run with `--test-threads=1`: every test sets
//! acme's Arconte settings and resets them at its end.

#[path = "../common/ai_caps.rs"]
mod ai_caps;

#[path = "../common/onboarding.rs"]
mod onboarding;

mod console;
mod media_stub;
#[path = "../arconte_intake_rust/stub.rs"]
mod stub;
mod whatsapp;

use base64::Engine;
use hmac::{Hmac, Mac};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ACME: &str = "acme.localhost";
pub(crate) const GLOBEX: &str = "globex.localhost";
pub(crate) const API: &str = "/api/v1/arconte";
const CHANNELS: &str = "/api/v1/admin/integrations/channels";

pub(crate) fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub(crate) fn slug(host: &str) -> &str {
    host.split('.').next().unwrap()
}

pub(crate) fn unique(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

pub(crate) struct Raw {
    pub status: StatusCode,
    pub content_type: String,
    pub bytes: Vec<u8>,
}

impl Raw {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.bytes).unwrap_or(Value::Null)
    }

    pub fn ok(&self, status: u16) -> Value {
        assert_eq!(
            self.status.as_u16(),
            status,
            "{}",
            String::from_utf8_lossy(&self.bytes)
        );
        self.json()
    }

    pub fn problem(&self, status: u16, code: &str) -> Value {
        let body = self.ok(status);
        assert_eq!(body["code"], code, "{body}");
        assert!(self.content_type.starts_with("application/problem+json"));
        body
    }
}

pub(crate) async fn send(
    method: Method,
    host: &str,
    path: &str,
    headers: &[(&str, String)],
    token: Option<&str>,
    body: Option<Vec<u8>>,
) -> Raw {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .unwrap();
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
    if let Some(t) = token {
        b = b.bearer_auth(t);
    }
    for (k, v) in headers {
        b = b.header(*k, v);
    }
    if let Some(body) = body {
        b = b.header("content-type", "application/json").body(body);
    }
    let res = b.send().await.expect("request");
    Raw {
        status: res.status(),
        content_type: res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_string(),
        bytes: res.bytes().await.unwrap().to_vec(),
    }
}

pub(crate) async fn api(
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> Raw {
    send(
        method,
        host,
        path,
        &[],
        token,
        body.map(|b| serde_json::to_vec(&b).unwrap()),
    )
    .await
}

pub(crate) async fn get(host: &str, path: &str, token: &str) -> Raw {
    api(Method::GET, host, path, Some(token), None).await
}

pub(crate) async fn admin(host: &str) -> String {
    let body = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    api(Method::POST, host, "/api/v1/auth/login", None, Some(body))
        .await
        .ok(200)["accessToken"]
        .as_str()
        .unwrap()
        .to_string()
}

pub(crate) fn sub(token: &str) -> Uuid {
    let payload = token.split('.').nth(1).unwrap();
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .unwrap();
    let claims: Value = serde_json::from_slice(&bytes).unwrap();
    claims["sub"].as_str().unwrap().parse().unwrap()
}

/// A fresh user of `host`'s tenant holding exactly `grants` (and no `setup:manage`).
pub(crate) async fn user_with(host: &str, grants: &[&str]) -> String {
    let admin_token = admin(host).await;
    let email = format!("{}@example.test", unique("arccon-user-"));
    let body = json!({ "email": email, "displayName": "Arc" });
    api(
        Method::POST,
        host,
        "/api/v1/auth/register",
        Some(&admin_token),
        Some(body),
    )
    .await
    .ok(201);
    crate::onboarding::redeem_latest(
        &env("TENANCY_BASE_URL"),
        host,
        &email,
        &env("CONTRACT_PASSWORD"),
    )
    .await;
    let body = json!({ "email": email, "password": env("CONTRACT_PASSWORD") });
    let login = api(Method::POST, host, "/api/v1/auth/login", None, Some(body))
        .await
        .ok(200);
    let user = login["accessToken"].as_str().unwrap().to_string();
    let key = unique("arccon-set-");
    let body = json!({ "key": key, "label": "Arc console", "grants": grants });
    api(
        Method::POST,
        host,
        "/api/v1/permission-sets",
        Some(&admin_token),
        Some(body),
    )
    .await
    .ok(201);
    let path = format!("/api/v1/users/{}/permission-sets/{key}", sub(&user));
    api(
        Method::POST,
        host,
        &path,
        Some(&admin_token),
        Some(json!({})),
    )
    .await
    .ok(201);
    user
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
        .bind(slug(host))
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Sets acme's reading models and features (the intake and reply switches are in `features`).
pub(crate) async fn configure(features: Value) {
    let t = admin(ACME).await;
    let body = json!({ "readingModels": ["read/good"], "controlModel": "ctrl/agree", "features": features });
    api(
        Method::PUT,
        ACME,
        &format!("{API}/settings"),
        Some(&t),
        Some(body),
    )
    .await
    .ok(200);
}

/// Back to the defaults (no stored row), for the tests that follow.
pub(crate) async fn reset_settings() {
    sqlx::query("DELETE FROM arconte_settings WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme')")
        .execute(&sql().await)
        .await
        .unwrap();
}

// ---- Meta: credentials, lines, signed events ---------------------------------------------------

pub(crate) fn app_secret(host: &str) -> String {
    format!("fake-app-secret-{}-0001", slug(host))
}

pub(crate) fn access_token(host: &str) -> String {
    format!("fake-access-token-{}-0001", slug(host))
}

/// Stores acme's fake Meta credentials (the same values `chat_ingest_rust` uses) and returns a new
/// active WhatsApp line (its `phone_number_id`).
pub(crate) async fn new_line() -> String {
    media_stub::ensure();
    stub::ensure();
    let t = admin(ACME).await;
    for (kind, value) in [
        ("app_secret", app_secret(ACME)),
        (
            "verify_token",
            format!("fake-verify-token-{}-0001", slug(ACME)),
        ),
        ("access_token", access_token(ACME)),
    ] {
        let path = format!("{CHANNELS}/credentials/{kind}");
        let res = api(
            Method::PUT,
            ACME,
            &path,
            Some(&t),
            Some(json!({ "value": value })),
        )
        .await;
        assert!(res.status.is_success(), "{kind}");
    }
    let id = unique("pn");
    let body =
        json!({ "channel": "Whatsapp", "externalLineId": id, "displayName": "Arconte test line" });
    api(
        Method::POST,
        ACME,
        &format!("{CHANNELS}/lines"),
        Some(&t),
        Some(body),
    )
    .await
    .ok(201);
    id
}

pub(crate) fn wa_id() -> String {
    format!("54911{:08}", Uuid::now_v7().as_u128() % 100_000_000)
}

/// POSTs one inbound `message` of `from` on `line`, signed with acme's app secret.
pub(crate) async fn deliver(line: &str, from: &str, message: Value) -> Raw {
    let payload = json!({
        "object": "whatsapp_business_account",
        "entry": [{ "id": "WABA", "changes": [{ "field": "messages", "value": {
            "messaging_product": "whatsapp",
            "metadata": { "display_phone_number": "5491100000000", "phone_number_id": line },
            "contacts": [{ "profile": { "name": "Marcela Giménez" }, "wa_id": from }],
            "messages": [message]
        } }] }]
    });
    let body = serde_json::to_vec(&payload).unwrap();
    let mut mac = Hmac::<Sha256>::new_from_slice(app_secret(ACME).as_bytes()).unwrap();
    mac.update(&body);
    let hex: String = mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    send(
        Method::POST,
        ACME,
        &format!("/webhooks/meta/{}", slug(ACME)),
        &[("x-hub-signature-256", format!("sha256={hex}"))],
        None,
        Some(body),
    )
    .await
}

pub(crate) fn now_secs() -> String {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
        .to_string()
}

pub(crate) fn document_message(
    from: &str,
    wamid: &str,
    media_id: &str,
    mime: &str,
    file_name: &str,
) -> Value {
    json!({ "from": from, "id": wamid, "timestamp": now_secs(), "type": "document",
            "document": { "id": media_id, "mime_type": mime, "filename": file_name } })
}

pub(crate) async fn conversation_id(from: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM console_conversations WHERE session_key = $1")
        .bind(from)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// A PDF-looking file whose bytes are unique.
pub(crate) fn pdf(marker: &str) -> Vec<u8> {
    format!("%PDF-1.4\n% {marker}\n%%EOF\n").into_bytes()
}
