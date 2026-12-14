//! Chat console API (T61, S2, S35, S37, ADR-0001 D54): `/api/chat/*` over HTTP against the running
//! server (`TENANCY_BASE_URL`, tenants `acme` and `globex`) with superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters the tenant) to seed and to
//! inspect rows, and `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` (the fixture admin, who holds the four
//! console tools from the seed). Run with `--test-threads=1`: one test flips globex's
//! `sellium-chat` licence and the view counts are tenant-wide. Every conversation carries a unique
//! tag (display name and session key) and the assertions look at that tag only; counts are
//! compared before/after.

#[path = "../common/onboarding.rs"]
mod onboarding;

#[path = "../common/licence_guard.rs"]
mod licence_guard;

mod access;
mod audit;
mod concurrency;
mod console_api;
mod header;
mod isolation;
mod mutations;
mod pins;
mod reads;

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ACME: &str = "acme.localhost";
pub(crate) const GLOBEX: &str = "globex.localhost";
pub(crate) const API: &str = "/api/chat";
pub(crate) const READ: &str = "tool.chat-console-read:execute";
pub(crate) const SEND: &str = "tool.chat-console-send:execute";
pub(crate) const TAKE: &str = "tool.chat-console-take-control:execute";
pub(crate) const RETURN: &str = "tool.chat-console-return-control:execute";
pub(crate) const TRANSFER: &str = "tool.chat-console-transfer:execute";
pub(crate) const CLOSE: &str = "tool.chat-console-close:execute";
pub(crate) const DISMISS: &str = "tool.chat-console-dismiss:execute";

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

    /// Ids of `conversations` of a list response, in order.
    pub fn ids(&self) -> Vec<String> {
        let rows = self.body["conversations"]
            .as_array()
            .expect("conversations");
        rows.iter()
            .map(|c| c["id"].as_str().unwrap().to_string())
            .collect()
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

pub(crate) async fn get(host: &str, path: &str, t: &str) -> Res {
    call(Method::GET, host, path, Some(t), None).await
}

pub(crate) async fn login(host: &str, email: &str) -> String {
    let body = json!({ "email": email, "password": env("CONTRACT_PASSWORD") });
    let res = call(Method::POST, host, "/api/v1/auth/login", None, Some(body)).await;
    assert_eq!(res.status, 200, "login: {}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

pub(crate) async fn admin(host: &str) -> String {
    login(host, &env("CONTRACT_USERNAME")).await
}

/// The `sub` (user id) of an access token.
pub(crate) fn sub(token: &str) -> Uuid {
    use base64::Engine;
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

/// A fresh user of `host`'s tenant (registered by its admin) holding exactly `grants`.
pub(crate) async fn user_with(host: &str, grants: &[&str]) -> String {
    let admin_token = admin(host).await;
    let email = format!("{}@example.test", base("chat-user-"));
    let body = json!({ "email": email, "displayName": "Chat Op" });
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
    let token = login(host, &email).await;
    if !grants.is_empty() {
        let key = base("chat-set-");
        let body = json!({ "key": key, "label": "Chat set", "grants": grants });
        call(
            Method::POST,
            host,
            "/api/v1/permission-sets",
            Some(&admin_token),
            Some(body),
        )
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

/// Shape of a conversation row to seed.
pub(crate) struct Spec<'a> {
    pub tag: &'a str,
    pub channel: &'a str,
    pub hitl: bool,
    pub needs_human: bool,
    pub closed: bool,
    pub assigned: Option<Uuid>,
    /// Seconds since the last activity.
    pub age_secs: i64,
}

impl<'a> Spec<'a> {
    pub fn new(tag: &'a str) -> Self {
        Spec {
            tag,
            channel: "Web",
            hitl: false,
            needs_human: false,
            closed: false,
            assigned: None,
            age_secs: 60,
        }
    }
}

/// Inserts a conversation of `host`'s tenant; the display name starts with the tag.
pub(crate) async fn seed_conversation(host: &str, spec: &Spec<'_>) -> Uuid {
    let pool = sql().await;
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, display_name, \
            is_human_in_the_loop, needs_human_intervention, is_closed, closed_at, last_message_date, \
            assigned_user_id, assigned_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $8 THEN now() END, \
                 now() - make_interval(secs => $9::float8), $10, CASE WHEN $10::uuid IS NULL THEN NULL ELSE now() END)",
    )
    .bind(id)
    .bind(tenant_id(&pool, host).await)
    .bind(spec.channel)
    .bind(format!("ct-{}", id.simple()))
    .bind(format!("{} {}", spec.tag, &id.simple().to_string()[20..]))
    .bind(spec.hitl)
    .bind(spec.needs_human)
    .bind(spec.closed)
    .bind(spec.age_secs as f64)
    .bind(spec.assigned)
    .execute(&pool)
    .await
    .unwrap();
    id
}

/// Inserts a message `age_secs` ago; returns its id.
pub(crate) async fn seed_message(
    host: &str,
    conversation: Uuid,
    text: &str,
    inbound: bool,
    age_secs: i64,
) -> Uuid {
    let pool = sql().await;
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, is_agent_message, \
            source, sent_date) VALUES ($1, $2, $3, $4, $5, $6, $7, now() - make_interval(secs => $8::float8))",
    )
    .bind(id)
    .bind(tenant_id(&pool, host).await)
    .bind(conversation)
    .bind(text)
    .bind(inbound)
    .bind(!inbound)
    .bind(if inbound { "channel" } else { "bot" })
    .bind(age_secs as f64)
    .execute(&pool)
    .await
    .unwrap();
    id
}

/// Inserts a message sent at exactly `sent_date` (an RFC 3339 instant); returns its id. Ids are
/// UUIDv7 taken at call time, so two calls with the same instant sort by call order.
pub(crate) async fn seed_message_at(
    host: &str,
    conversation: Uuid,
    text: &str,
    sent_date: &str,
) -> Uuid {
    let pool = sql().await;
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, is_agent_message, \
            source, sent_date) VALUES ($1, $2, $3, $4, true, false, 'channel', $5::timestamptz)",
    )
    .bind(id)
    .bind(tenant_id(&pool, host).await)
    .bind(conversation)
    .bind(text)
    .bind(sent_date)
    .execute(&pool)
    .await
    .unwrap();
    id
}

pub(crate) async fn message_date(id: Uuid) -> String {
    sqlx::query_scalar("SELECT to_char(sent_date AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') FROM console_messages WHERE id = $1")
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// `(event_type, previous_value, new_value, event_detail)` of a conversation, oldest first.
pub(crate) async fn events(
    conversation: Uuid,
) -> Vec<(String, Option<String>, Option<String>, Option<String>)> {
    sqlx::query_as(
        "SELECT event_type, previous_value, new_value, event_detail FROM console_events \
         WHERE conversation_id = $1 ORDER BY created_at, id",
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

/// The console's view of one conversation (found through its unique session key).
pub(crate) async fn conversation(host: &str, id: Uuid, t: &str) -> Value {
    let res = get(
        host,
        &format!("{API}/conversations?search=ct-{}", id.simple()),
        t,
    )
    .await;
    res.assert_status(200);
    let rows = res.body["conversations"].as_array().unwrap();
    rows.iter()
        .find(|c| c["id"] == id.to_string())
        .cloned()
        .expect("conversation in the list")
}

pub(crate) fn path(id: Uuid, tail: &str) -> String {
    format!("{API}/conversations/{id}/{tail}")
}

pub(crate) fn tag(prefix: &str) -> String {
    base(prefix)
}

/// Pages through a list until `nextCursor` is null; returns every conversation.
pub(crate) async fn list_all(host: &str, t: &str, query: &str) -> Vec<Value> {
    let mut rows = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let mut q = format!("{API}/conversations?limit=100{query}");
        if let Some(c) = &cursor {
            q.push_str(&format!("&cursor={c}"));
        }
        let res = get(host, &q, t).await;
        res.assert_status(200);
        rows.extend(
            res.body["conversations"]
                .as_array()
                .unwrap()
                .iter()
                .cloned(),
        );
        match res.body["nextCursor"].as_str() {
            Some(c) => cursor = Some(c.to_string()),
            None => return rows,
        }
    }
}
