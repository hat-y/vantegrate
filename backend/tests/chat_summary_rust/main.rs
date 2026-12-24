//! AI summary of a chat conversation (T65, S2, S35, ADR-0001 D60): `POST
//! /api/chat/conversations/{id}/summarize` over HTTP against the main server (`TENANCY_BASE_URL`,
//! tenants `acme` and `globex`; its `CHAT_OPENROUTER_*` point at the stand-in in `stub.rs`,
//! `OPENROUTER_STUB_ADDR`) and the limits server, which has no OpenRouter configuration
//! (`LIMITS_BASE_URL`), with superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every
//! query filters the tenant) to seed and inspect rows and the fixture admin
//! (`CONTRACT_USERNAME`/`CONTRACT_PASSWORD`). Run with `--test-threads=1`: one test flips globex's
//! `sellium-chat` licence and the stub's call log is read by position. Every conversation is
//! unique to its test.

#[path = "../common/ai_ledger.rs"]
mod ai_ledger;

#[path = "../common/ai_caps.rs"]
mod ai_caps;

#[path = "../common/onboarding.rs"]
mod onboarding;

#[path = "../common/licence_guard.rs"]
mod licence_guard;

#[path = "../common/external_credential.rs"]
mod external_credential;

mod stub;
mod summary;

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ACME: &str = "acme.localhost";
pub(crate) const GLOBEX: &str = "globex.localhost";
pub(crate) const READ: &str = "tool.chat-console-read:execute";
pub(crate) const SEND: &str = "tool.chat-console-send:execute";
pub(crate) const SUMMARIZE: &str = "tool.chat-console-summarize:execute";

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
}

/// One request to `base` (a server's URL) as tenant `host`; `xff` picks the client address the
/// limits server (trusted proxy) rate-limits on.
pub(crate) async fn call_at(
    base: &str,
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    json: Option<Value>,
    xff: Option<&str>,
) -> Res {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let url = format!("{}{path}", base.trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
    if let Some(t) = token {
        b = b.bearer_auth(t);
    }
    if let Some(x) = xff {
        b = b.header("x-forwarded-for", x);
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

pub(crate) async fn call(
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    json: Option<Value>,
) -> Res {
    call_at(
        &env("TENANCY_BASE_URL"),
        method,
        host,
        path,
        token,
        json,
        None,
    )
    .await
}

pub(crate) async fn summarize(host: &str, id: &str, token: &str) -> Res {
    let path = format!("/api/chat/conversations/{id}/summarize");
    call(Method::POST, host, &path, Some(token), None).await
}

pub(crate) async fn login_at(base: &str, host: &str, email: &str, xff: Option<&str>) -> String {
    let body = json!({ "email": email, "password": env("CONTRACT_PASSWORD") });
    let res = call_at(
        base,
        Method::POST,
        host,
        "/api/v1/auth/login",
        None,
        Some(body),
        xff,
    )
    .await;
    assert_eq!(res.status, 200, "login: {}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

pub(crate) async fn admin(host: &str) -> String {
    login_at(
        &env("TENANCY_BASE_URL"),
        host,
        &env("CONTRACT_USERNAME"),
        None,
    )
    .await
}

/// The `sub` (user id) of an access token.
fn sub(token: &str) -> Uuid {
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
    let email = format!("{}@example.test", base("sum-user-"));
    let body = json!({ "email": email, "displayName": "Sum Op" });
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
    let token = login_at(&env("TENANCY_BASE_URL"), host, &email, None).await;
    if !grants.is_empty() {
        let key = base("sum-set-");
        let body = json!({ "key": key, "label": "Summary set", "grants": grants });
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

/// Inserts a conversation of `host`'s tenant with no messages.
pub(crate) async fn seed_conversation(host: &str) -> Uuid {
    let pool = sql().await;
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, display_name, \
            last_message_date) VALUES ($1, $2, 'Web', $3, $4, now())",
    )
    .bind(id)
    .bind(tenant_id(&pool, host).await)
    .bind(format!("sum-{}", id.simple()))
    .bind(format!("Sum {}", &id.simple().to_string()[20..]))
    .execute(&pool)
    .await
    .unwrap();
    id
}

/// What to seed as one message: `source` is `channel`, `bot`, `human` or `system`.
pub(crate) struct Msg<'a> {
    pub text: &'a str,
    pub source: &'a str,
    pub name: Option<&'a str>,
    pub deleted: bool,
}

pub(crate) fn msg<'a>(text: &'a str, source: &'a str, name: Option<&'a str>) -> Msg<'a> {
    Msg {
        text,
        source,
        name,
        deleted: false,
    }
}

/// Inserts the messages oldest first, one second apart ending a minute ago.
pub(crate) async fn seed_messages(host: &str, conversation: Uuid, messages: &[Msg<'_>]) {
    let pool = sql().await;
    let tenant = tenant_id(&pool, host).await;
    let n = messages.len() as i64;
    for (i, m) in messages.iter().enumerate() {
        let inbound = m.source == "channel";
        sqlx::query(
            "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, \
                is_agent_message, is_human_message, display_name, source, sent_date, deleted_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, \
                     now() - make_interval(secs => $10::float8), CASE WHEN $11 THEN now() END)",
        )
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(conversation)
        .bind(m.text)
        .bind(inbound)
        .bind(m.source == "bot")
        .bind(m.source == "human")
        .bind(m.name)
        .bind(m.source)
        .bind((60 + n - i as i64) as f64)
        .bind(m.deleted)
        .execute(&pool)
        .await
        .unwrap();
    }
}

pub(crate) async fn stored_rows(conversation: Uuid) -> (i64, i64) {
    let pool = sql().await;
    let messages =
        sqlx::query_scalar("SELECT count(*) FROM console_messages WHERE conversation_id = $1")
            .bind(conversation)
            .fetch_one(&pool)
            .await
            .unwrap();
    let events =
        sqlx::query_scalar("SELECT count(*) FROM console_events WHERE conversation_id = $1")
            .bind(conversation)
            .fetch_one(&pool)
            .await
            .unwrap();
    (messages, events)
}
