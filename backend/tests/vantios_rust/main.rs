//! VantiOS chat turn (T5, S4, S7): `POST /api/v1/ai/threads/:id/runs` streams a real model turn
//! (a stand-in OpenRouter in `stub.rs`, `OPENROUTER_STUB_ADDR`) over the main server
//! (`TENANCY_BASE_URL`, tenant `acme`) and the limits server, which has no OpenRouter
//! configuration (`LIMITS_BASE_URL`). Superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS:
//! every query filters the tenant) seeds settings and ledger rows and inspects what was stored.
//! Run with `--test-threads=1`: the tests change acme's VantiOS settings and read the stub's call
//! log by position. Every thread, run and user is unique to its test.

#[path = "../common/onboarding.rs"]
mod onboarding;

#[path = "../common/licence_guard.rs"]
mod licence_guard;

#[path = "../common/arconte_fields.rs"]
mod arconte_fields;

#[path = "../common/ai_caps.rs"]
mod ai_caps;

mod actions;
mod attachments;
mod conversations;
mod diagnosis;
mod knowledge;
mod limits;
mod orders;
mod permissions;
mod setup;
mod stats;
mod stub;
mod threads;
mod turns;
mod voice;
mod writes;

use std::time::Instant;

use reqwest::{Method, Response, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ACME: &str = "acme.localhost";

pub(crate) fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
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
}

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
    let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    Res { status, body }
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

pub(crate) async fn admin() -> String {
    login_at(
        &env("TENANCY_BASE_URL"),
        ACME,
        &env("CONTRACT_USERNAME"),
        None,
    )
    .await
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

pub(crate) async fn tenant_id(pool: &PgPool) -> Uuid {
    sqlx::query_scalar("SELECT id FROM tenants WHERE slug = 'acme'")
        .fetch_one(pool)
        .await
        .unwrap()
}

/// The grant every route of `/api/v1/ai/*` now asks for (T7).
pub(crate) const USE: &str = "tool.vantios:execute";

/// The four read grants per app (S6 of vantios-knowledge), spelled out here on purpose. Every read
/// tool needs its group's grant on top of the capability of the screen, so the helpers that make
/// "a user who may use VantiOS" hold them too; a test about the missing grant uses
/// `user_with_exact`.
pub(crate) const READ_GRANTS: [&str; 4] = [
    "tool.vantios-arconte-read:execute",
    "tool.vantios-sellium-read:execute",
    "tool.vantios-console-read:execute",
    "tool.vantios-records-read:execute",
];

/// A fresh acme user who may use VantiOS (`tool.vantios:execute` and the four read grants) plus
/// `grants` (acme has the `vantios` licence).
pub(crate) async fn user_with(grants: &[String]) -> String {
    let mut all = vec![USE.to_string()];
    all.extend(READ_GRANTS.iter().map(|g| (*g).to_string()));
    // The Arconte field grants that go with the object grants (migration 0078 gives them to sets).
    all.extend(crate::arconte_fields::with_field_grants(grants));
    user_with_exact(&all).await
}

/// A fresh acme user holding exactly `grants`, `tool.vantios:execute` only if listed.
pub(crate) async fn user_with_exact(grants: &[String]) -> String {
    let admin_token = admin().await;
    let email = format!("{}@example.test", base("vos-user-"));
    let body = json!({ "email": email, "displayName": "Ana Vos" });
    call(
        Method::POST,
        ACME,
        "/api/v1/auth/register",
        Some(&admin_token),
        Some(body),
    )
    .await
    .assert_status(201);
    crate::onboarding::redeem_latest(
        &env("TENANCY_BASE_URL"),
        ACME,
        &email,
        &env("CONTRACT_PASSWORD"),
    )
    .await;
    let token = login_at(&env("TENANCY_BASE_URL"), ACME, &email, None).await;
    if !grants.is_empty() {
        let key = base("vos-set-");
        let body = json!({ "key": key, "label": "Vos set", "grants": grants });
        call(
            Method::POST,
            ACME,
            "/api/v1/permission-sets",
            Some(&admin_token),
            Some(body),
        )
        .await
        .assert_status(201);
        let path = format!("/api/v1/users/{}/permission-sets/{key}", sub(&token));
        let assigned = call(
            Method::POST,
            ACME,
            &path,
            Some(&admin_token),
            Some(json!({})),
        )
        .await;
        assert_eq!(assigned.status, 201, "{}", assigned.body);
    }
    token
}

/// A fresh acme user holding the grant `tool.vantios-models:execute` and nothing else (so no
/// `setup:manage`), logged in on `base`. Written with the superuser connection so it also works
/// against the limits server of `turns.rs`, which has its own login.
pub(crate) async fn models_admin_at(base: &str, xff: Option<&str>) -> String {
    let admin_token = admin().await;
    let email = format!("{}@example.test", base_name("vos-models-"));
    let body = json!({ "email": email, "displayName": "Equipo" });
    call(
        Method::POST,
        ACME,
        "/api/v1/auth/register",
        Some(&admin_token),
        Some(body),
    )
    .await
    .assert_status(201);
    crate::onboarding::redeem_latest(
        &env("TENANCY_BASE_URL"),
        ACME,
        &email,
        &env("CONTRACT_PASSWORD"),
    )
    .await;
    let token = login_at(base, ACME, &email, xff).await;
    let pool = sql().await;
    let tenant = tenant_id(&pool).await;
    let set = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Equipo')",
    )
    .bind(set)
    .bind(tenant)
    .bind(base_name("vos-team-"))
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
         VALUES ($1, $2, $3, 'tool', 'vantios-models', 1024)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(set)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id) VALUES ($1, $2, $3, $4)")
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(sub(&token))
        .bind(set)
        .execute(&pool)
        .await
        .unwrap();
    token
}

pub(crate) async fn models_admin() -> String {
    models_admin_at(&env("TENANCY_BASE_URL"), None).await
}

fn base_name(prefix: &str) -> String {
    base(prefix)
}

/// Puts acme's VantiOS settings back to the defaults (no row) before a test.
pub(crate) async fn reset_settings() {
    let pool = sql().await;
    sqlx::query("DELETE FROM ai_tenant_settings WHERE tenant_id = $1")
        .bind(tenant_id(&pool).await)
        .execute(&pool)
        .await
        .unwrap();
}

/// Every write action of the catalogue of groups A and C.
pub(crate) const ALL_ACTIONS: [&str; 10] = [
    "arconte.approve_doc",
    "arconte.reprocess_doc",
    "arconte.export_docs",
    "console.assign_thread",
    "console.close_thread",
    "console.reopen_thread",
    "console.take_control",
    "console.return_control",
    "records.delete",
    "records.restore",
];

/// The grant that lets a person use the write action `tool` (S13), spelled out here on purpose:
/// the test does not read the names from the code under test.
pub(crate) fn grant_of(tool: &str) -> String {
    let key = match tool {
        "arconte.approve_doc" => "arconte-approve",
        "arconte.reprocess_doc" => "arconte-reprocess",
        "arconte.export_docs" => "arconte-export",
        "console.assign_thread" => "console-assign",
        "console.close_thread" => "console-close",
        "console.reopen_thread" => "console-reopen",
        "console.take_control" => "console-take-control",
        "console.return_control" => "console-return-control",
        "records.delete" => "records-delete",
        "records.restore" => "records-restore",
        "orders.confirm" => "orders-confirm",
        "orders.cancel" => "orders-cancel",
        "orders.rollback" => "orders-rollback",
        "orders.ship" => "orders-ship",
        "orders.deliver" => "orders-deliver",
        other => panic!("not a VantiOS action: {other}"),
    };
    format!("tool.vantios-{key}:execute")
}

/// Replaces every permission set of the user with one holding `tool.vantios:execute`, the four
/// read grants and `grants`.
pub(crate) async fn set_grants(token: &str, grants: &[String]) {
    let mut all = vec![USE.to_string()];
    all.extend(READ_GRANTS.iter().map(|g| (*g).to_string()));
    all.extend(crate::arconte_fields::with_field_grants(grants));
    set_grants_exact(token, &all).await;
}

/// Replaces every permission set of the user with one holding exactly `all`.
pub(crate) async fn set_grants_exact(token: &str, all: &[String]) {
    let admin_token = admin().await;
    let user = sub(token);
    let sets = sqlx::query_scalar::<_, String>(
        "SELECT ps.key FROM user_permission_sets ups \
         JOIN permission_sets ps ON ps.id = ups.permission_set_id WHERE ups.user_id = $1",
    )
    .bind(user)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    for key in sets {
        let path = format!("/api/v1/users/{user}/permission-sets/{key}");
        let res = call(Method::DELETE, ACME, &path, Some(&admin_token), None).await;
        assert_eq!(res.status, 204, "{}", res.body);
    }
    let key = base("vos-set-");
    let body = json!({ "key": key, "label": "Vos set", "grants": all });
    call(
        Method::POST,
        ACME,
        "/api/v1/permission-sets",
        Some(&admin_token),
        Some(body),
    )
    .await
    .assert_status(201);
    let path = format!("/api/v1/users/{user}/permission-sets/{key}");
    let assigned = call(
        Method::POST,
        ACME,
        &path,
        Some(&admin_token),
        Some(json!({})),
    )
    .await;
    assert_eq!(assigned.status, 201, "{}", assigned.body);
}

pub(crate) async fn set_settings(enabled: bool, budget_cents: i64, cap_policy: &str) {
    let pool = sql().await;
    sqlx::query(
        "INSERT INTO ai_tenant_settings (tenant_id, enabled, monthly_budget_cents, cap_policy) \
         VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id) DO UPDATE SET enabled = $2, \
         monthly_budget_cents = $3, cap_policy = $4",
    )
    .bind(tenant_id(&pool).await)
    .bind(enabled)
    .bind(budget_cents)
    .bind(cap_policy)
    .execute(&pool)
    .await
    .unwrap();
}

/// Spends `micro` micro-USD of acme's month, the way a past run would have.
pub(crate) async fn spend(micro: i64) {
    let pool = sql().await;
    sqlx::query(
        "INSERT INTO ai_usage_ledger (id, tenant_id, source, model, cost_micro_usd) \
         VALUES ($1, $2, 'chat_web', 'test/spent', $3)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant_id(&pool).await)
    .bind(micro)
    .execute(&pool)
    .await
    .unwrap();
}

/// The optional monthly cap per person of acme's settings, in cents (`None`: no cap). The settings
/// row must exist (`set_settings`).
pub(crate) async fn set_user_cap(cap_cents: Option<i64>) {
    let pool = sql().await;
    sqlx::query("UPDATE ai_tenant_settings SET user_monthly_cap_cents = $2 WHERE tenant_id = $1")
        .bind(tenant_id(&pool).await)
        .bind(cap_cents)
        .execute(&pool)
        .await
        .unwrap();
}

/// Spends `micro` micro-USD of acme's month as that one person.
pub(crate) async fn spend_as(user: Uuid, micro: i64) {
    let pool = sql().await;
    sqlx::query(
        "INSERT INTO ai_usage_ledger (id, tenant_id, user_id, source, model, cost_micro_usd) \
         VALUES ($1, $2, $3, 'chat_web', 'test/spent', $4)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant_id(&pool).await)
    .bind(user)
    .bind(micro)
    .execute(&pool)
    .await
    .unwrap();
}

pub(crate) async fn forget_spent() {
    let pool = sql().await;
    sqlx::query("DELETE FROM ai_usage_ledger WHERE tenant_id = $1 AND model = 'test/spent'")
        .bind(tenant_id(&pool).await)
        .execute(&pool)
        .await
        .unwrap();
}

pub(crate) async fn new_thread(
    base_url: &str,
    host: &str,
    token: &str,
    xff: Option<&str>,
) -> String {
    let res = call_at(
        base_url,
        Method::POST,
        host,
        "/api/v1/ai/threads",
        Some(token),
        None,
        xff,
    )
    .await;
    res.assert_status(201);
    res.body["id"].as_str().unwrap().to_string()
}

#[derive(Debug)]
pub(crate) struct Ev {
    pub id: i32,
    pub event: String,
    pub data: Value,
    pub at: Instant,
}

/// Reads `res` as SSE until the stream ends or `stop` returns true for an event (that event is
/// included).
pub(crate) async fn read_events(res: &mut Response, stop: impl Fn(&Ev) -> bool) -> Vec<Ev> {
    let mut events = Vec::new();
    let mut buf = String::new();
    while let Some(chunk) = res.chunk().await.expect("stream chunk") {
        buf.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(i) = buf.find("\n\n") {
            let block: String = buf.drain(..i + 2).collect();
            let mut id = 0;
            let (mut event, mut data) = (String::new(), String::new());
            for line in block.lines() {
                if let Some(v) = line.strip_prefix("id: ") {
                    id = v.parse().unwrap();
                } else if let Some(v) = line.strip_prefix("event: ") {
                    event = v.to_string();
                } else if let Some(v) = line.strip_prefix("data: ") {
                    data = v.to_string();
                }
            }
            let ev = Ev {
                id,
                event,
                data: serde_json::from_str(&data).unwrap_or(Value::Null),
                at: Instant::now(),
            };
            let stopping = stop(&ev);
            events.push(ev);
            if stopping {
                return events;
            }
        }
    }
    events
}

pub(crate) async fn post_run_with_context(
    base_url: &str,
    host: &str,
    token: &str,
    thread: &str,
    text: &str,
    context: Option<Value>,
    xff: Option<&str>,
) -> Response {
    let client = reqwest::Client::new();
    let mut payload = json!({ "text": text });
    if let Some(ctx) = context {
        payload["context"] = ctx;
    }
    let mut b = client
        .post(format!(
            "{}/api/v1/ai/threads/{thread}/runs",
            base_url.trim_end_matches('/')
        ))
        .header("host", host)
        .bearer_auth(token)
        .json(&payload);
    if let Some(x) = xff {
        b = b.header("x-forwarded-for", x);
    }
    b.send().await.expect("run request")
}

pub(crate) async fn post_run(
    base_url: &str,
    host: &str,
    token: &str,
    thread: &str,
    text: &str,
    xff: Option<&str>,
) -> Response {
    post_run_with_context(base_url, host, token, thread, text, None, xff).await
}

pub(crate) async fn replay(
    thread: &str,
    run: &str,
    token: &str,
    last_event_id: Option<i32>,
) -> Vec<Ev> {
    let client = reqwest::Client::new();
    let mut b = client
        .get(format!(
            "{}/api/v1/ai/threads/{thread}/runs/{run}",
            env("TENANCY_BASE_URL").trim_end_matches('/')
        ))
        .header("host", ACME)
        .bearer_auth(token);
    if let Some(id) = last_event_id {
        b = b.header("last-event-id", id.to_string());
    }
    let mut res = b.send().await.expect("replay request");
    assert_eq!(res.status(), 200);
    read_events(&mut res, |_| false).await
}

pub(crate) fn run_id(res: &Response) -> String {
    res.headers()
        .get("x-run-id")
        .expect("x-run-id header")
        .to_str()
        .unwrap()
        .to_string()
}
