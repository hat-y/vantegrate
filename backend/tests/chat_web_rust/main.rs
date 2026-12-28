//! Public web chat on the hub (T64, S2, S35, S36, ADR-0001 D59) over HTTP against the running
//! servers: the main one (`TENANCY_BASE_URL`: web-chat limits effectively off, a 2 s
//! `CHAT_BATCH_WINDOW_MS`, the stand-in n8n of `chat_ingest_rust`, the T66 dispatcher OFF) and the
//! limits one (`LIMITS_BASE_URL`: tiny web-chat budgets, this machine a trusted proxy so a test
//! picks its client IP with `X-Forwarded-For`). The bot is the stand-in n8n served by this test
//! process (`CHAT_STUB_ADDR`, the same stub as `chat_ingest_rust`); superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`) bypasses RLS, so every query filters the tenant.
//!
//! Run with `--test-threads=1`: one test flips globex's `sellium-chat` licence and the bot runner
//! is shared. Every test uses a fresh session id and looks only at it ("compare before/after" on
//! the shared tenants). Because the dispatcher is off on the main server, a bot reply is visible
//! in `GET /api/chat/messages` only because replies are stored as messages regardless of the
//! outbox delivery: that is what these tests prove.

#[path = "../common/licence_guard.rs"]
mod licence_guard;

mod contract;
mod keyed;
mod limits;
mod read;
mod send;
#[path = "../chat_ingest_rust/stub.rs"]
mod stub;

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ACME: &str = "acme.localhost";
pub(crate) const GLOBEX: &str = "globex.localhost";

pub(crate) fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub(crate) struct Res {
    pub status: StatusCode,
    pub content_type: String,
    pub retry_after: Option<String>,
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

    pub fn assert_problem(&self, status: u16, code: &str) -> &Self {
        self.assert_status(status);
        assert_eq!(self.json()["code"], code, "{}", self.text);
        assert!(self.content_type.starts_with("application/problem+json"));
        self
    }

    pub fn pointers(&self) -> Vec<String> {
        self.json()["errors"]
            .as_array()
            .expect("errors")
            .iter()
            .map(|e| e["pointer"].as_str().unwrap().to_string())
            .collect()
    }

    /// The messages of a `GET /api/chat/messages` answer.
    pub fn messages(&self) -> Vec<Value> {
        self.json()["messages"]
            .as_array()
            .expect("messages")
            .clone()
    }

    pub fn authors(&self) -> Vec<String> {
        self.messages()
            .iter()
            .map(|m| m["author"].as_str().unwrap().to_string())
            .collect()
    }

    pub fn contents(&self) -> Vec<String> {
        self.messages()
            .iter()
            .map(|m| m["content"].as_str().unwrap().to_string())
            .collect()
    }
}

/// One request to `base` with the given Host and headers (a body is sent as JSON).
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
    let header = |name: &str| {
        res.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let (content_type, retry_after) = (
        header("content-type").unwrap_or_default(),
        header("retry-after"),
    );
    Res {
        status: res.status(),
        content_type,
        retry_after,
        text: res.text().await.unwrap_or_default(),
    }
}

/// The widget's body (`channel: "Web"`).
pub(crate) fn body(session: &str, text: &str) -> Value {
    json!({ "sessionId": session, "channel": "Web", "chatInput": text })
}

/// `POST /api/chat/send` on `base`.
pub(crate) async fn send_to(
    base: &str,
    host: &str,
    body: &Value,
    headers: &[(&str, String)],
) -> Res {
    let bytes = serde_json::to_vec(body).unwrap();
    request(
        base,
        Method::POST,
        host,
        "/api/chat/send",
        headers,
        Some(bytes),
    )
    .await
}

/// `POST /api/chat/send` on the main server, optionally with an `Idempotency-Key`.
pub(crate) async fn send(host: &str, session: &str, text: &str, key: Option<&str>) -> Res {
    let headers: Vec<(&str, String)> = key
        .map(|k| vec![("idempotency-key", k.to_string())])
        .unwrap_or_default();
    send_to(
        &env("TENANCY_BASE_URL"),
        host,
        &body(session, text),
        &headers,
    )
    .await
}

/// `GET /api/chat/messages` on `base`; `query` is everything after `sessionId=<session>`.
pub(crate) async fn read_from(
    base: &str,
    host: &str,
    session: &str,
    query: &str,
    headers: &[(&str, String)],
) -> Res {
    let path = format!("/api/chat/messages?sessionId={session}{query}");
    request(base, Method::GET, host, &path, headers, None).await
}

pub(crate) async fn read(host: &str, session: &str, query: &str) -> Res {
    read_from(&env("TENANCY_BASE_URL"), host, session, query, &[]).await
}

/// An API call with the tenant admin's token (the console routes).
pub(crate) async fn api(
    method: Method,
    host: &str,
    path: &str,
    token: &str,
    body: Option<Value>,
) -> Res {
    let headers = vec![("authorization", format!("Bearer {token}"))];
    let body = body.map(|b| serde_json::to_vec(&b).unwrap());
    request(&env("TENANCY_BASE_URL"), method, host, path, &headers, body).await
}

pub(crate) async fn admin(host: &str) -> String {
    let body = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    let bytes = serde_json::to_vec(&body).unwrap();
    let res = request(
        &env("TENANCY_BASE_URL"),
        Method::POST,
        host,
        "/api/v1/auth/login",
        &[],
        Some(bytes),
    )
    .await;
    res.assert_status(200);
    res.json()["accessToken"].as_str().unwrap().to_string()
}

/// A fresh, unguessable session id (what the widget generates).
pub(crate) fn session() -> String {
    Uuid::now_v7().to_string()
}

// ---- Superuser SQL -----------------------------------------------------------------------------

pub(crate) async fn sql() -> PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

pub(crate) fn slug(host: &str) -> &str {
    host.split('.').next().unwrap()
}

pub(crate) async fn tenant_id(pool: &PgPool, host: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(slug(host))
        .fetch_one(pool)
        .await
        .unwrap()
}

/// `(id, channel)` of the conversation of `session` in `host`'s tenant, whatever its channel.
pub(crate) async fn conversations(host: &str, session: &str) -> Vec<(Uuid, String)> {
    let pool = sql().await;
    sqlx::query_as(
        "SELECT id, channel FROM console_conversations \
         WHERE tenant_id = $1 AND session_key = $2 ORDER BY channel",
    )
    .bind(tenant_id(&pool, host).await)
    .bind(session)
    .fetch_all(&pool)
    .await
    .unwrap()
}

/// The Web conversation of `session`.
pub(crate) async fn web_conversation(host: &str, session: &str) -> Option<Uuid> {
    conversations(host, session)
        .await
        .into_iter()
        .find(|c| c.1 == "Web")
        .map(|c| c.0)
}

/// `(id, text, is_inbound, source, external_id)` of a conversation, oldest first.
pub(crate) async fn stored(
    conversation: Uuid,
) -> Vec<(Uuid, String, bool, String, Option<String>)> {
    sqlx::query_as(
        "SELECT id, text, is_inbound, source, external_id FROM console_messages \
         WHERE conversation_id = $1 ORDER BY sent_date, id",
    )
    .bind(conversation)
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

/// Channels of the outbox rows of a conversation.
pub(crate) async fn outbox_channels(conversation: Uuid) -> Vec<String> {
    sqlx::query_scalar("SELECT channel FROM chat_outbound_messages WHERE conversation_id = $1")
        .bind(conversation)
        .fetch_all(&sql().await)
        .await
        .unwrap()
}

/// Jobs of the bot queue of one conversation: `(state, payload items)`.
pub(crate) async fn bot_jobs(conversation: Uuid) -> Vec<(String, i64)> {
    sqlx::query_as(
        "SELECT state, jsonb_array_length(payload)::bigint FROM jobs \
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

/// Waits until the bot job of the conversation has finished (the stand-in answered).
pub(crate) async fn wait_for_bot_job_done(conversation: Uuid) {
    wait_until("the bot job to finish", 30, || async move {
        let jobs = bot_jobs(conversation).await;
        !jobs.is_empty() && jobs.iter().all(|j| j.0 == "done")
    })
    .await;
}
