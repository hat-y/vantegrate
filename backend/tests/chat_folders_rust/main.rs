//! Chat folder administration (T62, S2, S35, ADR-0001 D58): `/api/chat/folders/admin`,
//! `/api/chat/folders/{id}` and `/api/chat/folder-rules[/{id}]` over HTTP against the running
//! server (`TENANCY_BASE_URL`, tenants `acme` and `globex`) with superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters the tenant) to seed and to
//! inspect rows, and `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` (the fixture admin, who holds
//! `setup:manage`). Run with `--test-threads=1`: one test flips globex's `sellium-chat` licence
//! and the tenants are shared, so every folder key and rule name is unique per run, counts are
//! compared before/after, and a test removes the enabled rules it created (an enabled rule would
//! file conversations of the other suites).

#[path = "../common/onboarding.rs"]
mod onboarding;

#[path = "../common/licence_guard.rs"]
mod licence_guard;

#[path = "../common/setup_user.rs"]
mod setup_user;

mod access;
mod counts;
mod folders;
mod grants;
mod isolation;
mod rules;

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ACME: &str = "acme.localhost";
pub(crate) const GLOBEX: &str = "globex.localhost";
pub(crate) const FOLDERS: &str = "/api/chat/folders/admin";
pub(crate) const RULES: &str = "/api/chat/folder-rules";
pub(crate) const READ: &str = "tool.chat-console-read:execute";
pub(crate) const SEND: &str = "tool.chat-console-send:execute";
pub(crate) const TAKE: &str = "tool.chat-console-take-control:execute";
pub(crate) const RETURN: &str = "tool.chat-console-return-control:execute";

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

    pub fn id(&self) -> Uuid {
        self.body["id"].as_str().expect("id").parse().unwrap()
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

pub(crate) async fn post(host: &str, path: &str, t: &str, body: Value) -> Res {
    call(Method::POST, host, path, Some(t), Some(body)).await
}

pub(crate) async fn patch(host: &str, path: &str, t: &str, body: Value) -> Res {
    call(Method::PATCH, host, path, Some(t), Some(body)).await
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

/// A short unique name (folder keys must start with a lowercase letter: prefixes do).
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

pub(crate) async fn set_licence(host: &str, licensed: bool) {
    let pool = sql().await;
    let id = tenant_id(&pool, host).await;
    let sql = if licensed {
        "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'sellium-chat') ON CONFLICT DO NOTHING"
    } else {
        // The console (folders included) accepts sellium-chat OR arconte: closing it drops both.
        "DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key IN ('sellium-chat', 'arconte')"
    };
    sqlx::query(sql).bind(id).execute(&pool).await.unwrap();
}

/// A fresh user of `host`'s tenant (registered by its admin) holding exactly `grants`.
pub(crate) async fn user_with(host: &str, grants: &[&str]) -> String {
    let admin_token = admin(host).await;
    let email = format!("{}@example.test", base("folder-user-"));
    let body = json!({ "email": email, "displayName": "Folder Op" });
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
        let key = base("folder-set-");
        let body = json!({ "key": key, "label": "Folder set", "grants": grants });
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

// ---- Rows ---------------------------------------------------------------------------------

/// Counts of everything a folder admin call can change, for before/after comparisons.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Counts {
    pub folders: i64,
    pub rules: i64,
    pub audit: i64,
}

pub(crate) async fn counts(host: &str) -> Counts {
    let pool = sql().await;
    let tenant = tenant_id(&pool, host).await;
    let n = |table: &'static str, extra: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, i64>(&format!(
                "SELECT count(*) FROM {table} WHERE tenant_id = $1 {extra}"
            ))
            .bind(tenant)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    Counts {
        folders: n("chat_folders", "").await,
        rules: n("chat_folder_rules", "").await,
        audit: n("setup_audit_trail", "AND section = 'chat'").await,
    }
}

/// One `setup_audit_trail` row of section `chat`.
#[derive(Debug, Clone)]
pub(crate) struct Audit {
    pub action: String,
    pub target_type: String,
    pub before: Option<Value>,
    pub after: Option<Value>,
    pub actor: Option<Uuid>,
}

#[derive(sqlx::FromRow)]
struct AuditRecord {
    action: String,
    target_type: String,
    before: Option<String>,
    after: Option<String>,
    actor_id: Option<Uuid>,
}

/// The audit rows of one folder or rule (`target_key` = its id), oldest first.
pub(crate) async fn audit(host: &str, id: Uuid) -> Vec<Audit> {
    let pool = sql().await;
    let rows: Vec<AuditRecord> = sqlx::query_as(
        "SELECT action, target_type, before::text AS before, after::text AS after, actor_id \
         FROM setup_audit_trail WHERE tenant_id = $1 AND section = 'chat' AND target_key = $2 \
         ORDER BY created_at, id",
    )
    .bind(tenant_id(&pool, host).await)
    .bind(id.to_string())
    .fetch_all(&pool)
    .await
    .unwrap();
    let parse = |s: Option<String>| s.map(|s| serde_json::from_str(&s).unwrap());
    rows.into_iter()
        .map(|r| Audit {
            action: r.action,
            target_type: r.target_type,
            before: parse(r.before),
            after: parse(r.after),
            actor: r.actor_id,
        })
        .collect()
}

/// `(key, label, sort_order, archived, updated_at as text)` of a stored folder.
pub(crate) async fn folder_row(id: Uuid) -> (String, String, i32, bool, String) {
    sqlx::query_as(
        "SELECT key, label, sort_order, archived_at IS NOT NULL, updated_at::text \
         FROM chat_folders WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

/// Every column of a stored rule as one JSON value (`None` once it is gone).
pub(crate) async fn rule_row(id: Uuid) -> Option<Value> {
    let row: Option<String> =
        sqlx::query_scalar("SELECT to_jsonb(r)::text FROM chat_folder_rules r WHERE id = $1")
            .bind(id)
            .fetch_optional(&sql().await)
            .await
            .unwrap();
    row.map(|s| serde_json::from_str(&s).unwrap())
}

/// Creates a folder through the API; returns its id.
pub(crate) async fn create_folder(host: &str, t: &str, label: &str) -> (Uuid, String) {
    let key = base("tf-");
    let res = post(host, FOLDERS, t, json!({ "key": key, "label": label })).await;
    res.assert_status(201);
    (res.id(), key)
}

/// Archives a folder through the API.
pub(crate) async fn archive(host: &str, t: &str, id: Uuid) {
    patch(
        host,
        &format!("/api/chat/folders/{id}"),
        t,
        json!({ "archived": true }),
    )
    .await
    .assert_status(200);
}

/// A rule that matches nothing the other suites create (`enabled` false): safe to leave behind.
pub(crate) fn dormant(folder: Uuid, name: &str) -> Value {
    json!({
        "folderId": folder.to_string(),
        "name": name,
        "matchChannel": "TikTok",
        "enabled": false
    })
}

/// Removes rules by id (a test's own cleanup; superuser SQL, no audit).
pub(crate) async fn purge_rules(ids: &[Uuid]) {
    sqlx::query("DELETE FROM chat_folder_rules WHERE id = ANY($1)")
        .bind(ids)
        .execute(&sql().await)
        .await
        .unwrap();
}

/// Inserts a conversation of `host`'s tenant filed in `folder`; returns its id.
pub(crate) async fn seed_conversation(host: &str, folder: Option<Uuid>, channel: &str) -> Uuid {
    let pool = sql().await;
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, display_name, \
            last_message_date, folder_id) VALUES ($1, $2, $3, $4, $5, now() - interval '1 minute', $6)",
    )
    .bind(id)
    .bind(tenant_id(&pool, host).await)
    .bind(channel)
    .bind(format!("cf-{}", id.simple()))
    .bind(base("folder-test "))
    .bind(folder)
    .execute(&pool)
    .await
    .unwrap();
    id
}

pub(crate) async fn conversation_folder(id: Uuid) -> Option<Uuid> {
    sqlx::query_scalar("SELECT folder_id FROM console_conversations WHERE id = $1")
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}
