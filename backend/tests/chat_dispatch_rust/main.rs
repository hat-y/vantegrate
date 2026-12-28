//! Outbound chat dispatcher (T66, S2, S36, S39, ADR-0001 D56) over HTTP against a server that
//! RUNS the dispatcher (`TENANCY_BASE_URL`, tenants `acme` and `globex`), a stand-in for Meta
//! (`META_STUB_ADDR`, see `meta_stub.rs`; the server's `META_GRAPH_BASE_URL` points at it), a
//! stand-in for the n8n bot (`CHAT_STUB_ADDR`, the same one `chat_ingest_rust` uses), superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters the tenant) and the fixture
//! admin (`CONTRACT_USERNAME`/`CONTRACT_PASSWORD`).
//!
//! `run-rust.sh` starts a dedicated dispatching server for this suite (the shared servers have the
//! dispatcher off: other suites assert `pending` outbox rows) with a 500 ms retry backoff, and
//! gives it the same N8N and Meta configuration as every instance must have (D56). Run with
//! `--test-threads=1`: the tenant's Meta line is the earliest ACTIVE one, so each test disables the
//! lines of earlier tests and creates its own; every message carries a unique tag and the
//! assertions look at that tag only.

#[path = "../common/onboarding.rs"]
mod onboarding;

mod delivery;
mod figures;
mod key_state;
mod lines;
mod meta_stub;
mod receipts;
mod rules;
#[allow(dead_code)] // only part of the n8n stand-in is used here
#[path = "../chat_ingest_rust/stub.rs"]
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
pub(crate) const CHANNELS: &str = "/api/v1/admin/integrations/channels";

pub(crate) fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub(crate) fn slug(host: &str) -> &str {
    host.split('.').next().unwrap()
}

pub(crate) fn unique(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

/// The fake credentials this suite stores for a tenant (never real ones).
pub(crate) fn access_token(host: &str) -> String {
    format!("fake-access-token-{}-0001", slug(host))
}

pub(crate) fn app_secret(host: &str) -> String {
    format!("fake-app-secret-{}-0001", slug(host))
}

pub(crate) struct Res {
    pub status: StatusCode,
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
        self
    }
}

pub(crate) async fn api(
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> Res {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
    if let Some(t) = token {
        b = b.header("authorization", format!("Bearer {t}"));
    }
    if let Some(body) = body {
        b = b.json(&body);
    }
    let res = b.send().await.expect("request");
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    Res {
        status,
        body: serde_json::from_str(&text).unwrap_or(Value::Null),
    }
}

pub(crate) async fn admin(host: &str) -> String {
    let body = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    let res = api(Method::POST, host, "/api/v1/auth/login", None, Some(body)).await;
    res.assert_status(200);
    res.body["accessToken"].as_str().unwrap().to_string()
}

/// Starts the stand-ins and stores the fake credentials of acme and globex once per process.
pub(crate) async fn ensure_setup() {
    static READY: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();
    READY
        .get_or_init(|| async {
            meta_stub::ensure();
            stub::ensure();
            for host in [ACME, GLOBEX] {
                put_credential(host, "app_secret", &app_secret(host)).await;
                put_credential(host, "verify_token", &format!("fake-verify-{}", slug(host))).await;
                put_credential(host, "access_token", &access_token(host)).await;
            }
        })
        .await;
}

pub(crate) async fn put_credential(host: &str, kind: &str, value: &str) {
    let t = admin(host).await;
    let path = format!("{CHANNELS}/credentials/{kind}");
    let res = api(
        Method::PUT,
        host,
        &path,
        Some(&t),
        Some(json!({ "value": value })),
    )
    .await;
    assert!(res.status.is_success(), "{kind}: {}", res.body);
}

/// Disables every active WhatsApp line of the tenant (the dispatcher uses the earliest active one)
/// and returns the id of a new active line.
pub(crate) async fn fresh_line(host: &str) -> String {
    ensure_setup().await;
    let t = admin(host).await;
    disable_lines(host, &t).await;
    let id = unique("pn");
    let body =
        json!({ "channel": "Whatsapp", "externalLineId": id, "displayName": "Dispatch test" });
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

pub(crate) async fn disable_lines(host: &str, token: &str) {
    let res = api(Method::GET, host, CHANNELS, Some(token), None).await;
    res.assert_status(200);
    for line in res.body["lines"].as_array().unwrap() {
        if line["channel"] == "Whatsapp" && line["isActive"] == true {
            let path = format!("{CHANNELS}/lines/{}", line["id"].as_str().unwrap());
            api(
                Method::PATCH,
                host,
                &path,
                Some(token),
                Some(json!({ "isActive": false })),
            )
            .await
            .assert_status(200);
        }
    }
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

/// A fresh Argentine mobile `wa_id` as Meta writes it (`549` + 10 digits).
pub(crate) fn wa_id() -> String {
    format!("54911{:08}", Uuid::now_v7().as_u128() % 100_000_000)
}

/// A conversation under human control, last active now. Returns its id.
pub(crate) async fn seed_conversation(
    host: &str,
    channel: &str,
    session_key: &str,
    subscriber_id: Option<&str>,
) -> Uuid {
    let pool = sql().await;
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, subscriber_id, \
            is_human_in_the_loop) VALUES ($1, $2, $3, $4, $5, true)",
    )
    .bind(id)
    .bind(tenant_id(&pool, host).await)
    .bind(channel)
    .bind(session_key)
    .bind(subscriber_id)
    .execute(&pool)
    .await
    .unwrap();
    id
}

/// The operator's reply through the console API.
pub(crate) async fn reply(host: &str, conversation: Uuid, text: &str) -> Res {
    let t = admin(host).await;
    let path = format!("/api/chat/conversations/{conversation}/messages");
    api(
        Method::POST,
        host,
        &path,
        Some(&t),
        Some(json!({ "text": text })),
    )
    .await
}

/// The console's view of one message of a conversation.
pub(crate) async fn message_dto(host: &str, conversation: Uuid, message_id: &str) -> Value {
    let t = admin(host).await;
    let path = format!("/api/chat/conversations/{conversation}/messages?limit=200");
    let res = api(Method::GET, host, &path, Some(&t), None).await;
    res.assert_status(200);
    res.body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == message_id)
        .cloned()
        .unwrap_or_else(|| panic!("message {message_id} not listed"))
}

#[derive(Debug)]
pub(crate) struct Outbox {
    pub message_id: Uuid,
    pub status: String,
    pub attempts: i32,
    pub last_error: Option<String>,
    pub provider_message_id: Option<String>,
    pub delivered_at: Option<f64>,
    pub read_at: Option<f64>,
}

type OutboxRow = (
    Uuid,
    Uuid,
    String,
    i32,
    Option<String>,
    Option<String>,
    Option<f64>,
    Option<f64>,
);

/// The outbox row of the message of `conversation` whose text contains `tag`.
pub(crate) async fn outbox(conversation: Uuid, tag: &str) -> Option<Outbox> {
    let row: Option<OutboxRow> = sqlx::query_as(
        "SELECT o.id, o.message_id, o.status, o.attempts, o.last_error, o.provider_message_id, \
                extract(epoch from o.delivered_at)::float8, extract(epoch from o.read_at)::float8 \
         FROM chat_outbound_messages o JOIN console_messages m ON m.id = o.message_id \
         WHERE o.conversation_id = $1 AND m.text LIKE '%' || $2 || '%' ORDER BY o.created_at LIMIT 1",
    )
    .bind(conversation)
    .bind(tag)
    .fetch_optional(&sql().await)
    .await
    .unwrap();
    row.map(|r| Outbox {
        message_id: r.1,
        status: r.2,
        attempts: r.3,
        last_error: r.4,
        provider_message_id: r.5,
        delivered_at: r.6,
        read_at: r.7,
    })
}

/// Waits until the row of `tag` has `status`; returns it.
pub(crate) async fn wait_status(conversation: Uuid, tag: &str, status: &str) -> Outbox {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(40);
    loop {
        let row = outbox(conversation, tag).await;
        if let Some(r) = row.filter(|r| r.status == status) {
            return r;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for outbox status {status} of {tag}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
}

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

/// POSTs a signed Meta event to the tenant's webhook.
pub(crate) async fn post_event(host: &str, payload: &Value) -> Res {
    let body = serde_json::to_vec(payload).unwrap();
    let client = reqwest::Client::new();
    let url = format!(
        "{}/webhooks/meta/{}",
        env("TENANCY_BASE_URL").trim_end_matches('/'),
        slug(host)
    );
    let res = client
        .post(url)
        .header("host", host)
        .header("content-type", "application/json")
        .header("x-hub-signature-256", signature(&app_secret(host), &body))
        .body(body)
        .send()
        .await
        .expect("webhook request");
    let status = res.status();
    Res {
        status,
        body: res.json().await.unwrap_or(Value::Null),
    }
}

/// A Meta envelope with one change on `line`.
pub(crate) fn envelope(line: &str, messages: Value, statuses: Value) -> Value {
    json!({
        "object": "whatsapp_business_account",
        "entry": [{ "id": "WABA", "changes": [{ "field": "messages", "value": {
            "messaging_product": "whatsapp",
            "metadata": { "display_phone_number": "5491100000000", "phone_number_id": line },
            "contacts": [{ "profile": { "name": "Cliente" } }],
            "messages": messages, "statuses": statuses
        } }] }]
    })
}
