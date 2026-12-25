//! Email intake into Arconte (odd/tasks/email-intake.md, T3, S1-S9, acceptance A1-A12) over HTTP
//! against the running server (`TENANCY_BASE_URL`, tenants `acme` and `globex`; real MinIO behind
//! it): `GET|PUT /api/v1/admin/email-mailbox` (grant `tool.email-mailbox:execute`) and
//! `POST /api/v1/webhooks/inbound-email` (n8n provider gate: bearer + HMAC, JSON with the envelope
//! recipients and the raw RFC 822 message in base64). Only the public interface is used; superuser
//! SQL (`TENANCY_ADMIN_DATABASE_URL`) only counts the `arconte.read` jobs and flips a licence.
//! The reading runs against the stand-in OpenRouter of `arconte_intake_rust` (`OPENROUTER_STUB_ADDR`).
//! Needs `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`, `N8N_PROVIDER_TOKEN`, `N8N_PROVIDER_HMAC_KEY` and
//! `EMAIL_INBOUND_ADDRESS` (the platform's global inbox, the same fake values `run-rust.sh` gives
//! the server). Run with `--test-threads=1`: tests set acme's and globex's Arconte settings and
//! mailbox, and reset them.

#[path = "../common/licence_guard.rs"]
mod licence_guard;
#[path = "../common/onboarding.rs"]
mod onboarding;

#[path = "../arconte_intake_rust/stub.rs"]
mod stub;

mod acceptance;
mod config;
mod console;
mod followups;
mod mailboxes;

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
/// The platform's own host: the webhook is not a tenant's, n8n posts it once for everybody.
pub(crate) const PLATFORM: &str = "localhost";
pub(crate) const ARCONTE: &str = "/api/v1/arconte";
pub(crate) const MAILBOXES: &str = "/api/v1/admin/email-mailboxes";
/// The key of the mailbox most tests register (alias `<local>+<slug>.facturas@<domain>`).
pub(crate) const KEY: &str = "facturas";
pub(crate) const INBOUND: &str = "/api/v1/webhooks/inbound-email";
pub(crate) const GRANT: &str = "tool.email-mailbox:execute";
/// Platform ceilings (L5/A12): 10 attachments per mail and Arconte's 4 MiB upload limit.
pub(crate) const CEILING_ATTACHMENTS: i64 = 10;
pub(crate) const CEILING_BYTES: i64 = 4 * 1024 * 1024;

pub(crate) fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub(crate) fn slug(host: &str) -> &str {
    host.split('.').next().unwrap()
}

pub(crate) fn unique(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

/// `<local>+<tenant slug>.<key>@<domain>`: the alias of one mailbox in the global inbox
/// (`EMAIL_INBOUND_ADDRESS`).
pub(crate) fn alias_of(host: &str, key: &str) -> String {
    let global = env("EMAIL_INBOUND_ADDRESS");
    let (local, domain) = global.split_once('@').expect("EMAIL_INBOUND_ADDRESS");
    format!("{local}+{}.{key}@{domain}", slug(host))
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

    /// Asserts an RFC 9457 answer with the code.
    pub fn problem(&self, status: u16, code: &str) -> Value {
        let body = self.ok(status);
        assert_eq!(body["code"], code, "{body}");
        assert!(
            self.content_type.starts_with("application/problem+json"),
            "{}",
            self.content_type
        );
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
    let body = body.map(|b| serde_json::to_vec(&b).unwrap());
    send(method, host, path, &[], token, body).await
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
    let email = format!("{}@example.test", unique("emailin-user-"));
    let body = json!({ "email": email, "displayName": "Mail" });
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
    let key = unique("emailin-set-");
    let body = json!({ "key": key, "label": "Email intake", "grants": grants });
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

/// `arconte.read` jobs (any state) that name the document.
pub(crate) async fn reading_jobs(document: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM jobs WHERE queue = 'arconte.read' AND payload::text LIKE $1",
    )
    .bind(format!("%{document}%"))
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

/// Every `arconte.read` job of every tenant (any state): a rejected mail must not move it.
pub(crate) async fn all_reading_jobs() -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM jobs WHERE queue = 'arconte.read'")
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// Sets `host`'s Arconte settings: the reading models and the `EmailIntake` switch.
pub(crate) async fn configure(host: &str, model: &str, email_intake: bool) {
    let t = admin(host).await;
    let body = json!({ "readingModels": [model], "controlModel": "ctrl/agree",
                       "features": { "EmailIntake": email_intake } });
    api(
        Method::PUT,
        host,
        &format!("{ARCONTE}/settings"),
        Some(&t),
        Some(body),
    )
    .await
    .ok(200);
}

/// Back to the defaults (no stored row), for the tests that follow.
pub(crate) async fn reset_settings() {
    sqlx::query(
        "DELETE FROM arconte_settings WHERE tenant_id IN \
         (SELECT id FROM tenants WHERE slug IN ('acme', 'globex'))",
    )
    .execute(&sql().await)
    .await
    .unwrap();
}

/// Every mailbox of the tenant deleted through the API: back to "no mailboxes".
pub(crate) async fn reset_mailbox(host: &str) {
    let t = admin(host).await;
    let list = get(host, MAILBOXES, &t).await.ok(200);
    for m in list["mailboxes"].as_array().expect("mailboxes") {
        let path = format!("{MAILBOXES}/{}", m["id"].as_str().unwrap());
        let res = api(Method::DELETE, host, &path, Some(&t), None).await;
        assert_eq!(
            res.status.as_u16(),
            204,
            "{}",
            String::from_utf8_lossy(&res.bytes)
        );
    }
}

/// The body of `POST /admin/email-mailboxes` (`purpose` is `arconte`, today's only destination).
pub(crate) fn mailbox_body(
    key: &str,
    own: Option<&str>,
    max_attachments: i64,
    max_bytes: i64,
) -> Value {
    let mut body = json!({
        "key": key, "name": format!("Casilla {key}"), "purpose": "arconte",
        "maxAttachments": max_attachments, "maxAttachmentBytes": max_bytes,
    });
    if let Some(own) = own {
        body["ownAddress"] = json!(own);
    }
    body
}

/// `POST /admin/email-mailboxes`.
pub(crate) async fn create_mailbox(
    host: &str,
    token: &str,
    key: &str,
    own: Option<&str>,
    max_attachments: i64,
    max_bytes: i64,
) -> Raw {
    let body = mailbox_body(key, own, max_attachments, max_bytes);
    api(Method::POST, host, MAILBOXES, Some(token), Some(body)).await
}

/// `PUT /admin/email-mailboxes/{id}`: a full replacement of name, purpose, own address (absent
/// clears it) and limits. The `key` is the mailbox's identity (it is in the alias): the body has
/// none and it never changes.
pub(crate) async fn put_mailbox(
    host: &str,
    token: &str,
    id: &str,
    own: Option<&str>,
    max_attachments: i64,
    max_bytes: i64,
) -> Raw {
    let mut body = mailbox_body("ignored", own, max_attachments, max_bytes);
    body.as_object_mut().unwrap().remove("key");
    body["name"] = json!("Casilla de prueba");
    api(
        Method::PUT,
        host,
        &format!("{MAILBOXES}/{id}"),
        Some(token),
        Some(body),
    )
    .await
}

pub(crate) struct Mb {
    pub id: String,
    pub own: String,
    pub alias: String,
}

/// A mailbox with `key` and a new own address, created through the API with the ceilings.
pub(crate) async fn register_mailbox(host: &str, key: &str) -> Mb {
    let t = admin(host).await;
    let own = format!("{}@clientes.example.test", unique("facturas-"));
    let made = create_mailbox(
        host,
        &t,
        key,
        Some(&own),
        CEILING_ATTACHMENTS,
        CEILING_BYTES,
    )
    .await
    .ok(201);
    Mb {
        id: made["id"].as_str().unwrap().to_string(),
        own,
        alias: made["aliasAddress"].as_str().unwrap().to_string(),
    }
}

/// The tenant's only mailbox (`KEY`): every other one is deleted first.
pub(crate) async fn register_own_address(host: &str) -> Mb {
    reset_mailbox(host).await;
    register_mailbox(host, KEY).await
}

/// `GET /admin/email-mailboxes/{id}/messages`: the mailbox's recent mail, newest first.
pub(crate) async fn messages(host: &str, token: &str, id: &str) -> Vec<Value> {
    get(host, &format!("{MAILBOXES}/{id}/messages"), token)
        .await
        .ok(200)["messages"]
        .as_array()
        .expect("messages")
        .clone()
}

// ---- documents ----------------------------------------------------------------------------------

/// `GET /api/v1/arconte/documents?<query>` of the tenant.
pub(crate) async fn documents(host: &str, query: &str) -> Value {
    let t = admin(host).await;
    get(host, &format!("{ARCONTE}/documents?days=365&{query}"), &t)
        .await
        .ok(200)
}

/// Every document of the tenant (any source) with its id, source and reference, as a sorted list:
/// the "nothing changed" footprint of a rejected call.
pub(crate) async fn footprint(host: &str) -> (i64, Vec<String>) {
    let list = documents(host, "pageSize=100").await;
    let mut ids: Vec<String> = list["documents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["id"].as_str().unwrap().to_string())
        .collect();
    ids.sort();
    (list["total"].as_i64().unwrap(), ids)
}

pub(crate) async fn wait_read(host: &str, token: &str, id: &str) -> Value {
    for _ in 0..60 {
        let doc = get(host, &format!("{ARCONTE}/documents/{id}"), token)
            .await
            .ok(200);
        if doc["status"] != "processing" {
            return doc;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    panic!("document {id} is still processing after 30 s");
}

// ---- the inbound webhook, as n8n calls it -------------------------------------------------------

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

/// `HMAC-SHA256(hex key, body)` as lowercase hex.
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

/// Bearer + timestamp + signature of exactly these bytes.
pub(crate) fn gate_headers(body: &[u8]) -> Vec<(&'static str, String)> {
    let ts = unix_now();
    vec![
        (
            "authorization",
            format!("Bearer {}", env("N8N_PROVIDER_TOKEN")),
        ),
        ("x-webhook-timestamp", ts.to_string()),
        ("x-webhook-signature", format!("t={ts},v1={}", sign(body))),
    ]
}

/// The webhook body: the envelope recipients and the raw message in base64.
pub(crate) fn envelope(recipients: &[&str], raw_mail: &[u8]) -> Vec<u8> {
    let body = json!({
        "recipients": recipients,
        "rawMessage": base64::engine::general_purpose::STANDARD.encode(raw_mail),
    });
    serde_json::to_vec(&body).unwrap()
}

/// A fully authenticated delivery of `raw_mail` to `recipients`.
pub(crate) async fn deliver(recipients: &[&str], raw_mail: &[u8]) -> Raw {
    let body = envelope(recipients, raw_mail);
    let headers = gate_headers(&body);
    send(Method::POST, PLATFORM, INBOUND, &headers, None, Some(body)).await
}

pub(crate) struct Attachment {
    pub name: String,
    pub content_type: &'static str,
    pub bytes: Vec<u8>,
}

impl Attachment {
    pub fn pdf(name: &str, bytes: Vec<u8>) -> Self {
        Self {
            name: name.to_string(),
            content_type: "application/pdf",
            bytes,
        }
    }
}

/// A multipart/mixed RFC 822 message with a text body and the attachments, in order.
pub(crate) fn mail(from: &str, to: &str, message_id: &str, atts: &[Attachment]) -> Vec<u8> {
    let mut m = format!(
        "From: Proveedor <{from}>\r\nTo: <{to}>\r\nSubject: Factura\r\nMessage-ID: <{message_id}>\r\n\
         Date: Tue, 16 Jun 2026 10:00:00 +0000\r\nMIME-Version: 1.0\r\n\
         Content-Type: multipart/mixed; boundary=\"EmailBoundary\"\r\n\r\n\
         --EmailBoundary\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nAdjunto la factura.\r\n"
    );
    for a in atts {
        let b64 = base64::engine::general_purpose::STANDARD.encode(&a.bytes);
        let wrapped: Vec<&str> = b64
            .as_bytes()
            .chunks(76)
            .map(|c| std::str::from_utf8(c).unwrap())
            .collect();
        m.push_str(&format!(
            "--EmailBoundary\r\nContent-Type: {}; name=\"{}\"\r\n\
             Content-Disposition: attachment; filename=\"{}\"\r\n\
             Content-Transfer-Encoding: base64\r\n\r\n{}\r\n",
            a.content_type,
            a.name,
            a.name,
            wrapped.join("\r\n")
        ));
    }
    m.push_str("--EmailBoundary--\r\n");
    m.into_bytes()
}

pub(crate) fn message_id() -> String {
    format!("{}@mail.example.test", unique("msg-"))
}

/// A PDF-looking file whose bytes are unique.
pub(crate) fn pdf(marker: &str) -> Vec<u8> {
    format!("%PDF-1.4\n% {marker}\n%%EOF\n").into_bytes()
}

/// The `documentId`s of a 202 answer.
pub(crate) fn created(body: &Value) -> Vec<String> {
    body["documents"]
        .as_array()
        .unwrap_or_else(|| panic!("no documents in {body}"))
        .iter()
        .map(|d| d["documentId"].as_str().unwrap().to_string())
        .collect()
}
