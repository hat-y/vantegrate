//! Chat ingestion (T63, S2, S35, S36, S39, S40, ADR-0001 D55) over HTTP against the running server
//! (`TENANCY_BASE_URL`, tenants `acme` and `globex`): Meta's webhook `/webhooks/meta/{tenant}`
//! (verification, `X-Hub-Signature-256`, messages, statuses), the debounced bot job against a local
//! stand-in for the n8n workflow (`CHAT_STUB_ADDR`, see `stub.rs`; the server's `N8N_WEBHOOK_URL`
//! and a 2 s `CHAT_BATCH_WINDOW_MS` are set by `run-rust.sh`), a second server WITHOUT a master key
//! (`LIMITS_BASE_URL`), superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query
//! filters the tenant) and the n8n provider gate values (`N8N_PROVIDER_*`).
//!
//! The suite configures its own lines and FAKE credentials through the setup:manage API
//! (`CONTRACT_USERNAME`/`CONTRACT_PASSWORD`). Run with `--test-threads=1`: the credentials are
//! per tenant and the bot runner is shared.
//! `agent.rs` covers the assistant's turn pass and model gateway, with a stand-in OpenRouter
//! (`OPENROUTER_STUB_ADDR`, `openrouter.rs`), the bot's webhook key (`N8N_WEBHOOK_TOKEN`),
//! `JWT_SECRET` to build passes and `SERVER_LOG` to prove no secret is logged. `turns.rs` covers what
//! the pass may do, and `restart.rs` starts a server of its own (`SERVER_BIN`, `APP_DATABASE_URL`,
//! `RESTART_ADDR`) to stop it in the middle of a model call. Every test uses a fresh line id and fresh waIds and
//! looks only at those.

#[path = "../common/ai_ledger.rs"]
mod ai_ledger;

mod agent;
#[path = "../common/ai_caps.rs"]
mod ai_caps;
mod bot;
mod connection;
#[path = "../common/external_credential.rs"]
mod external_credential;
mod lines;
mod openrouter;
#[path = "../common/raw_http.rs"]
mod raw_http;
mod responder;
mod restart;
mod statuses;
mod stub;
mod turns;
mod webhook;

use hmac::{Hmac, Mac};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ACME: &str = "acme.localhost";
pub(crate) const GLOBEX: &str = "globex.localhost";
pub(crate) const CHANNELS: &str = "/api/v1/admin/integrations/channels";

pub(crate) fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub(crate) fn slug(host: &str) -> &str {
    host.split('.').next().unwrap()
}

/// The fake credentials this suite stores for a tenant.
pub(crate) fn app_secret(host: &str) -> String {
    format!("fake-app-secret-{}-0001", slug(host))
}

pub(crate) fn verify_token(host: &str) -> String {
    format!("fake-verify-token-{}-0001", slug(host))
}

pub(crate) struct Res {
    pub status: StatusCode,
    pub content_type: String,
    pub text: String,
}

impl Res {
    pub fn json(&self) -> Value {
        serde_json::from_str(&self.text).unwrap_or(Value::Null)
    }

    pub fn assert_status(&self, status: u16) -> &Self {
        assert_eq!(self.status.as_u16(), status, "{}", self.text);
        self
    }
}

/// One request to `base` with the given Host and headers.
pub(crate) async fn request(
    base: &str,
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
    let mut b = client
        .request(method, format!("{}{path}", base.trim_end_matches('/')))
        .header("host", host);
    for (k, v) in headers {
        b = b.header(*k, v);
    }
    if let Some(body) = body {
        b = b.header("content-type", "application/json").body(body);
    }
    let res = b.send().await.expect("request");
    Res {
        status: res.status(),
        content_type: res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_string(),
        text: res.text().await.unwrap_or_default(),
    }
}

pub(crate) async fn api(
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> Res {
    let headers: Vec<(&str, String)> = token
        .map(|t| vec![("authorization", format!("Bearer {t}"))])
        .unwrap_or_default();
    let body = body.map(|b| serde_json::to_vec(&b).unwrap());
    request(&env("TENANCY_BASE_URL"), method, host, path, &headers, body).await
}

pub(crate) async fn admin(host: &str) -> String {
    let body = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    let res = api(Method::POST, host, "/api/v1/auth/login", None, Some(body)).await;
    res.assert_status(200);
    res.json()["accessToken"].as_str().unwrap().to_string()
}

pub(crate) fn unique(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

/// A fresh Argentine mobile `wa_id` as Meta writes it (`549` + 10 digits). The 10 digits are area
/// code 11 + 8 random digits: an area code never starts with 9, so dropping the 9 (`without_nine`)
/// always gives `54` + 10 digits that does not begin with `549` (which `normalize_wa_id` would
/// rightly leave alone, making the "without the 9" lookup miss in about 1 run of 10).
pub(crate) fn wa_id() -> String {
    format!("54911{:08}", Uuid::now_v7().as_u128() % 100_000_000)
}

/// The same number as people type it, without the 9.
pub(crate) fn without_nine(wa: &str) -> String {
    format!("54{}", &wa[3..])
}

pub(crate) fn wamid() -> String {
    unique("wamid.")
}

// ---- Setup: credentials and lines through the setup:manage API ---------------------------------

/// Stores the fake credentials of acme and globex once per process.
pub(crate) async fn ensure_credentials() {
    static READY: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();
    READY
        .get_or_init(|| async {
            stub::ensure();
            for host in [ACME, GLOBEX] {
                let t = admin(host).await;
                let values = [
                    ("app_secret", app_secret(host)),
                    ("verify_token", verify_token(host)),
                    (
                        "access_token",
                        format!("fake-access-token-{}-0001", slug(host)),
                    ),
                ];
                for (kind, value) in values {
                    let path = format!("{CHANNELS}/credentials/{kind}");
                    let res = api(
                        Method::PUT,
                        host,
                        &path,
                        Some(&t),
                        Some(json!({ "value": value })),
                    )
                    .await;
                    assert!(res.status.is_success(), "{kind}: {}", res.text);
                }
            }
        })
        .await;
}

/// A new active WhatsApp line of `host`'s tenant; returns its `phone_number_id`.
pub(crate) async fn new_line(host: &str) -> String {
    ensure_credentials().await;
    let id = unique("pn");
    let t = admin(host).await;
    let body = json!({ "channel": "Whatsapp", "externalLineId": id, "displayName": "Test line" });
    let res = api(
        Method::POST,
        host,
        &format!("{CHANNELS}/lines"),
        Some(&t),
        Some(body),
    )
    .await;
    res.assert_status(201);
    id
}

// ---- Payloads and signing ----------------------------------------------------------------------

pub(crate) fn signature(secret: &str, body: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(body);
    let hex: String = mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("sha256={hex}")
}

pub(crate) fn text_message(from: &str, id: &str, body: &str) -> Value {
    json!({ "from": from, "id": id, "timestamp": now_secs().to_string(),
            "type": "text", "text": { "body": body } })
}

pub(crate) fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}

/// A Meta envelope with one `messages` change on `line`.
pub(crate) fn envelope(line: &str, contacts: Value, messages: Value, statuses: Value) -> Value {
    json!({
        "object": "whatsapp_business_account",
        "entry": [{ "id": "WABA", "changes": [{ "field": "messages", "value": {
            "messaging_product": "whatsapp",
            "metadata": { "display_phone_number": "5491100000000", "phone_number_id": line },
            "contacts": contacts, "messages": messages, "statuses": statuses
        } }] }]
    })
}

/// One inbound text with the sender's profile name.
pub(crate) fn inbound(line: &str, from: &str, id: &str, body: &str, name: &str) -> Value {
    envelope(
        line,
        json!([{ "profile": { "name": name }, "wa_id": from }]),
        json!([text_message(from, id, body)]),
        json!([]),
    )
}

/// POSTs `payload` to `/webhooks/meta/{host's slug}` signed with `secret`.
pub(crate) async fn post_event(host: &str, payload: &Value, secret: &str) -> Res {
    let body = serde_json::to_vec(payload).unwrap();
    post_raw(host, body.clone(), Some(signature(secret, &body))).await
}

pub(crate) async fn post_raw(host: &str, body: Vec<u8>, signature: Option<String>) -> Res {
    let headers: Vec<(&str, String)> = signature
        .map(|s| vec![("x-hub-signature-256", s)])
        .unwrap_or_default();
    let path = format!("/webhooks/meta/{}", slug(host));
    request(
        &env("TENANCY_BASE_URL"),
        Method::POST,
        host,
        &path,
        &headers,
        Some(body),
    )
    .await
}

/// The correctly signed POST of a tenant.
pub(crate) async fn deliver(host: &str, payload: &Value) -> Res {
    post_event(host, payload, &app_secret(host)).await
}

// ---- Superuser SQL -----------------------------------------------------------------------------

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

type ConvRow = (
    Uuid,
    String,
    Option<String>,
    bool,
    bool,
    Option<Uuid>,
    Option<String>,
);

pub(crate) struct Conv {
    pub id: Uuid,
    pub channel: String,
    pub display_name: Option<String>,
    pub hitl: bool,
    pub needs_human: bool,
    pub folder_id: Option<Uuid>,
    pub preview: Option<String>,
}

/// The conversation of `session_key` in `host`'s tenant.
pub(crate) async fn conversation(host: &str, session_key: &str) -> Option<Conv> {
    let pool = sql().await;
    let row: Option<ConvRow> = sqlx::query_as(
        "SELECT id, channel, display_name, is_human_in_the_loop, needs_human_intervention, folder_id, \
                last_message_preview \
         FROM console_conversations WHERE tenant_id = $1 AND session_key = $2",
    )
    .bind(tenant_id(&pool, host).await)
    .bind(session_key)
    .fetch_optional(&pool)
    .await
    .unwrap();
    row.map(|r| Conv {
        id: r.0,
        channel: r.1,
        display_name: r.2,
        hitl: r.3,
        needs_human: r.4,
        folder_id: r.5,
        preview: r.6,
    })
}

/// Conversations of `host`'s tenant of this session key (0 or 1 by the unique constraint).
pub(crate) async fn conversation_count(host: &str, session_key: &str) -> i64 {
    let pool = sql().await;
    sqlx::query_scalar(
        "SELECT count(*) FROM console_conversations WHERE tenant_id = $1 AND session_key = $2",
    )
    .bind(tenant_id(&pool, host).await)
    .bind(session_key)
    .fetch_one(&pool)
    .await
    .unwrap()
}

/// `(text, is_inbound, source, external_id)` of a conversation, oldest first.
pub(crate) async fn messages(conversation: Uuid) -> Vec<(String, bool, String, Option<String>)> {
    sqlx::query_as(
        "SELECT text, is_inbound, source, external_id FROM console_messages \
         WHERE conversation_id = $1 ORDER BY sent_date, id",
    )
    .bind(conversation)
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

pub(crate) async fn count(table: &str, conversation: Uuid) -> i64 {
    sqlx::query_scalar(&format!(
        "SELECT count(*) FROM {table} WHERE conversation_id = $1"
    ))
    .bind(conversation)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

/// Jobs of the bot queue of one conversation: `(state, attempts, last_error, payload items)`.
pub(crate) async fn bot_jobs(conversation: Uuid) -> Vec<(String, i32, Option<String>, i64)> {
    sqlx::query_as(
        "SELECT state, attempts, last_error, jsonb_array_length(payload)::bigint FROM jobs \
         WHERE queue = 'chat.bot' AND dedupe_key = $1 ORDER BY created_at",
    )
    .bind(conversation.to_string())
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

/// Polls `check` every 250 ms for up to `secs` seconds.
pub(crate) async fn wait_until<F, Fut>(what: &str, secs: u64, mut check: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(secs);
    loop {
        if check().await {
            return;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for {what}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
}

/// Delivers one inbound text and returns the conversation (created by it).
pub(crate) async fn first_message(host: &str, line: &str, wa: &str, text: &str) -> Conv {
    deliver(host, &inbound(line, wa, &wamid(), text, "Cliente"))
        .await
        .assert_status(200);
    conversation(host, wa).await.expect("conversation created")
}

/// Waits until the bot has stored a reply (or dropped the job) for the conversation.
pub(crate) async fn wait_for_bot_message(conversation: Uuid) {
    wait_until("a bot message", 30, || async move {
        messages(conversation).await.iter().any(|m| m.2 == "bot")
    })
    .await;
}
