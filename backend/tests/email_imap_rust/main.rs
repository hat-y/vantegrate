//! Direct IMAP reading of a client's own mailbox (odd/tasks/email-imap-reader.md, T1, S1, S3-S6)
//! over HTTP against the running server (`TENANCY_BASE_URL`, tenants `acme` and `globex`; real
//! MinIO behind it) with a stand-in IMAP server over TLS served by this test process
//! (`fake_imap.rs`, certificate from `IMAP_TEST_TLS_DIR`, trusted by the server through its
//! `EMAIL_IMAP_CA_FILE`). Only the public interface is used; superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`) reads the cursor and the audit rows, counts documents, queues the
//! `email-imap` job to poll NOW (the scheduler only ticks every 30 s and polls a mailbox about every
//! 2 minutes: AGENTS.md lesson 11, the tests never race it: they wait for a session that started on
//! the state they set and for the queue to be idle) and installs one trigger that makes a delivery
//! fail. Needs `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`, `EMAIL_INBOUND_ADDRESS` and
//! `OPENROUTER_STUB_ADDR` (the stand-in OpenRouter that reads the documents). Run with `--test-threads=1`.

#[path = "../common/onboarding.rs"]
mod onboarding;

#[path = "../arconte_intake_rust/stub.rs"]
#[allow(dead_code)] // this suite only needs `ensure`
mod stub;

mod config;
mod fake_imap;
mod reading;

use base64::Engine;
use fake_imap::FakeImap;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ACME: &str = "acme.localhost";
pub(crate) const GLOBEX: &str = "globex.localhost";
pub(crate) const MAILBOXES: &str = "/api/v1/admin/email-mailboxes";
pub(crate) const CREDENTIALS: &str = "/api/v1/admin/external-credentials";
pub(crate) const ARCONTE: &str = "/api/v1/arconte";
pub(crate) const GRANT: &str = "tool.email-mailbox:execute";
pub(crate) const IMAP_USER: &str = "cliente@clientes.example.test";
/// The mailbox password: it must never appear in any answer, error, row or log.
pub(crate) const IMAP_PASS: &str = "Pw-Imap-Contract-9f3a1c7e";

pub(crate) fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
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
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes).to_string()
    }

    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.bytes).unwrap_or(Value::Null)
    }

    pub fn ok(&self, status: u16) -> Value {
        assert_eq!(self.status.as_u16(), status, "{}", self.text());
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

pub(crate) async fn api(
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> Raw {
    api_on("TENANCY_BASE_URL", method, host, path, token, body).await
}

/// Like [`api`] against the server named by the environment variable `base_var`
/// (`LIMITS_BASE_URL`: the server without `EMAIL_IMAP_ALLOW_PRIVATE_HOSTS`).
pub(crate) async fn api_on(
    base_var: &str,
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> Raw {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .unwrap();
    let url = format!("{}{path}", env(base_var).trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
    if let Some(t) = token {
        b = b.bearer_auth(t);
    }
    if let Some(body) = body {
        b = b.json(&body);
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

fn sub(token: &str) -> Uuid {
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
    let email = format!("{}@example.test", unique("imap-user-"));
    let body = json!({ "email": email, "displayName": "Imap" });
    api(
        Method::POST,
        host,
        "/api/v1/auth/register",
        Some(&admin_token),
        Some(body),
    )
    .await
    .ok(201);
    onboarding::redeem_latest(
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
    let key = unique("imap-set-");
    let body = json!({ "key": key, "label": "Email imap", "grants": grants });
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

// ---- setup ----------------------------------------------------------------------------------

/// Arconte reading on the stand-in OpenRouter with `EmailIntake` on, and no mailbox left in `host`.
pub(crate) async fn setup(host: &str) -> String {
    stub::ensure();
    let t = admin(host).await;
    let body = json!({ "readingModels": ["read/good"], "controlModel": "ctrl/agree",
                       "features": { "EmailIntake": true } });
    api(
        Method::PUT,
        host,
        &format!("{ARCONTE}/settings"),
        Some(&t),
        Some(body),
    )
    .await
    .ok(200);
    reset_mailboxes(host).await;
    t
}

pub(crate) async fn reset_mailboxes(host: &str) {
    let t = admin(host).await;
    let list = get(host, MAILBOXES, &t).await.ok(200);
    for m in list["mailboxes"].as_array().expect("mailboxes") {
        let path = format!("{MAILBOXES}/{}", m["id"].as_str().unwrap());
        let res = api(Method::DELETE, host, &path, Some(&t), None).await;
        assert_eq!(res.status.as_u16(), 204, "{}", res.text());
    }
}

/// `PUT /admin/external-credentials/{provider}`: a `basic` credential (username + password).
pub(crate) async fn credential(host: &str, token: &str, provider: &str, user: &str, pass: &str) {
    let body = json!({ "secret": pass, "label": "Casilla de prueba", "authType": "basic",
                       "username": user });
    api(
        Method::PUT,
        host,
        &format!("{CREDENTIALS}/{provider}"),
        Some(token),
        Some(body),
    )
    .await
    .ok(200);
}

pub(crate) struct Mb {
    pub id: String,
    pub own: String,
    pub credential: String,
}

/// A mailbox with a new own address, created through the API.
pub(crate) async fn mailbox(host: &str, token: &str, key: &str) -> Mb {
    let own = format!("{}@clientes.example.test", unique("imap-"));
    let body = json!({ "key": key, "name": format!("Casilla {key}"), "purpose": "arconte",
                       "ownAddress": own });
    let made = api(Method::POST, host, MAILBOXES, Some(token), Some(body))
        .await
        .ok(201);
    Mb {
        id: made["id"].as_str().unwrap().to_string(),
        own,
        credential: unique("imap-cred-"),
    }
}

/// The body of `PUT .../{id}/imap` pointing at the stand-in.
pub(crate) fn imap_body(fake: &FakeImap, credential: &str, enabled: bool) -> Value {
    json!({ "enabled": enabled, "host": "127.0.0.1", "port": fake.port, "folder": "INBOX",
            "credential": credential })
}

pub(crate) async fn put_imap(host: &str, token: &str, id: &str, body: Value) -> Raw {
    api(
        Method::PUT,
        host,
        &format!("{MAILBOXES}/{id}/imap"),
        Some(token),
        Some(body),
    )
    .await
}

/// A mailbox read by the stand-in: credential stored, IMAP reading enabled. The mailbox has not
/// been polled yet.
pub(crate) async fn enabled_mailbox(host: &str, token: &str, fake: &FakeImap, key: &str) -> Mb {
    let mb = mailbox(host, token, key).await;
    credential(host, token, &mb.credential, IMAP_USER, IMAP_PASS).await;
    put_imap(host, token, &mb.id, imap_body(fake, &mb.credential, true))
        .await
        .ok(200);
    mb
}

// ---- polling --------------------------------------------------------------------------------

/// Queues the `email-imap` job of the tenant (the runner claims it within a second).
async fn queue_poll(tenant: &str) {
    sqlx::query(
        "INSERT INTO jobs (id, tenant_id, queue, payload, max_attempts) \
         SELECT gen_uuid_v7(), id, 'email-imap', '{}'::jsonb, 1 FROM tenants WHERE slug = $1",
    )
    .bind(tenant)
    .execute(&sql().await)
    .await
    .unwrap();
}

/// The queue holds no pending or running `email-imap` job.
async fn queue_idle() -> bool {
    let busy: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM jobs WHERE queue = 'email-imap' AND state IN ('pending', 'running')",
    )
    .fetch_one(&sql().await)
    .await
    .unwrap();
    busy == 0
}

/// Polls the tenant's mailboxes now: waits for a session that saw the current state of the stand-in
/// and for the queue to go idle, so nothing runs behind the assertions that follow.
pub(crate) async fn poll(fake: &FakeImap, tenant: &str) {
    let before = fake.finished_sessions();
    queue_poll(tenant).await;
    fake.wait_sessions(before).await;
    for _ in 0..120 {
        if queue_idle().await {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    panic!("the email-imap queue did not go idle");
}

/// Queues the job and waits for the queue to go idle: for the polls that must find nothing to read.
pub(crate) async fn poll_without_session(tenant: &str) {
    queue_poll(tenant).await;
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    for _ in 0..120 {
        if queue_idle().await {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    panic!("the email-imap queue did not go idle");
}

pub(crate) struct Cursor {
    pub uid_validity: Option<i64>,
    pub last_uid: Option<i64>,
    pub polled: bool,
    pub error: Option<String>,
    pub enabled: bool,
}

pub(crate) async fn cursor(id: &str) -> Cursor {
    let row: (Option<i64>, Option<i64>, bool, Option<String>, bool) = sqlx::query_as(
        "SELECT imap_uid_validity, imap_last_uid, imap_last_polled_at IS NOT NULL, \
                imap_last_error, imap_enabled FROM email_mailboxes WHERE id = $1",
    )
    .bind(id.parse::<Uuid>().unwrap())
    .fetch_one(&sql().await)
    .await
    .unwrap();
    Cursor {
        uid_validity: row.0,
        last_uid: row.1,
        polled: row.2,
        error: row.3,
        enabled: row.4,
    }
}

/// Email documents of the mailbox (the source reference starts with the mailbox id).
pub(crate) async fn documents_of(id: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM arconte_documents WHERE source = 'email' AND source_reference LIKE $1",
    )
    .bind(format!("{id}:%"))
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

/// The mail list of the mailbox (`email_messages`), oldest first, as message ids.
pub(crate) async fn listed_mail(host: &str, token: &str, id: &str) -> Vec<String> {
    let list = get(host, &format!("{MAILBOXES}/{id}/messages"), token)
        .await
        .ok(200);
    let mut ids: Vec<String> = list["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["messageId"].as_str().unwrap().to_string())
        .collect();
    ids.reverse();
    ids
}

// ---- mail -----------------------------------------------------------------------------------

pub(crate) fn message_id() -> String {
    format!("{}@mail.example.test", unique("msg-"))
}

/// A text mail without attachments (ignored `NO_VALID_ATTACHMENTS`: cheap, and listed).
pub(crate) fn plain_mail(to: &str, message_id: &str, subject: &str) -> Vec<u8> {
    format!(
        "From: Proveedor <proveedor@example.test>\r\nTo: <{to}>\r\nSubject: {subject}\r\n\
         Message-ID: <{message_id}>\r\nDate: Tue, 16 Jun 2026 10:00:00 +0000\r\n\
         MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHola.\r\n"
    )
    .into_bytes()
}

/// A mail with one PDF attachment whose bytes are unique (creates an Arconte document).
pub(crate) fn pdf_mail(to: &str, message_id: &str, subject: &str) -> Vec<u8> {
    let pdf = format!("%PDF-1.4\n% {}\n%%EOF\n", unique("imap"));
    let b64 = base64::engine::general_purpose::STANDARD.encode(pdf);
    let wrapped: Vec<&str> = b64
        .as_bytes()
        .chunks(76)
        .map(|c| std::str::from_utf8(c).unwrap())
        .collect();
    format!(
        "From: Proveedor <proveedor@example.test>\r\nTo: <{to}>\r\nSubject: {subject}\r\n\
         Message-ID: <{message_id}>\r\nDate: Tue, 16 Jun 2026 10:00:00 +0000\r\nMIME-Version: 1.0\r\n\
         Content-Type: multipart/mixed; boundary=\"B\"\r\n\r\n\
         --B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nAdjunto la factura.\r\n\
         --B\r\nContent-Type: application/pdf; name=\"factura.pdf\"\r\n\
         Content-Disposition: attachment; filename=\"factura.pdf\"\r\n\
         Content-Transfer-Encoding: base64\r\n\r\n{}\r\n--B--\r\n",
        wrapped.join("\r\n")
    )
    .into_bytes()
}

/// Panics when `text` shows the mailbox password.
pub(crate) fn assert_no_password(what: &str, text: &str) {
    assert!(
        !text.contains(IMAP_PASS),
        "the password leaked into {what}: {text}"
    );
}
