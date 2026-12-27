//! Arconte intake and reading (T7 of arconte-os): `POST /api/v1/arconte/documents/upload`, the
//! `arconte.read` job and reprocess, over HTTP against the running server (`TENANCY_BASE_URL`,
//! tenants `acme` and `globex`; real MinIO behind it) with a stand-in OpenRouter served by this test
//! process (`OPENROUTER_STUB_ADDR` and `OLD_WEBHOOK_ADDR`, see `stub.rs`), superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`) and the main server's log (`SERVER_LOG`).
//! Needs `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` (the fixture admin holds `setup:manage`). Run with
//! `--test-threads=1`: every test sets acme's reading models and resets them at its end.

#[path = "../common/ai_ledger.rs"]
mod ai_ledger;

#[path = "../common/ai_caps.rs"]
mod ai_caps;

#[path = "../common/onboarding.rs"]
mod onboarding;

mod assessment;
mod credentials;
mod fiscal_code;
mod lab;
mod lab_cases;
mod reading;
mod readings;
mod stub;
mod upload;

use base64::Engine;
use reqwest::{Method, StatusCode, header::HeaderMap};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ACME: &str = "acme.localhost";
pub(crate) const GLOBEX: &str = "globex.localhost";
pub(crate) const API: &str = "/api/v1/arconte";
/// The platform's OpenRouter key `run-rust.sh` gives the server (`OPENROUTER_KEY_FAKE`).
pub(crate) const PLATFORM_KEY: &str = "openrouter-key-for-rust-tests-0123";

pub(crate) fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub(crate) struct Raw {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub bytes: Vec<u8>,
}

impl Raw {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.bytes).unwrap_or(Value::Null)
    }

    pub fn header(&self, name: &str) -> String {
        self.headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_string()
    }

    /// Asserts the status and returns the JSON body.
    pub fn ok(&self, status: u16) -> Value {
        assert_eq!(
            self.status.as_u16(),
            status,
            "{}",
            String::from_utf8_lossy(&self.bytes)
        );
        self.json()
    }

    /// Asserts a problem+json answer with the code.
    pub fn problem(&self, status: u16, code: &str) -> Value {
        let body = self.ok(status);
        assert_eq!(body["code"], code, "{body}");
        assert!(
            self.header("content-type")
                .starts_with("application/problem+json")
        );
        body
    }
}

pub(crate) async fn send(
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    content_type: Option<&str>,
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
    if let Some(body) = body {
        b = b
            .header("content-type", content_type.unwrap_or("application/json"))
            .body(body);
    }
    let res = b.send().await.expect("request");
    Raw {
        status: res.status(),
        headers: res.headers().clone(),
        bytes: res.bytes().await.unwrap().to_vec(),
    }
}

pub(crate) async fn raw(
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
        token,
        None,
        body.map(|b| serde_json::to_vec(&b).unwrap()),
    )
    .await
}

pub(crate) async fn get(host: &str, path: &str, token: &str) -> Raw {
    raw(Method::GET, host, path, Some(token), None).await
}

pub(crate) async fn admin(host: &str) -> String {
    let body = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    let res = raw(Method::POST, host, "/api/v1/auth/login", None, Some(body)).await;
    res.ok(200)["accessToken"].as_str().unwrap().to_string()
}

pub(crate) fn sub(token: &str) -> Uuid {
    let payload = token.split('.').nth(1).unwrap();
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .unwrap();
    let claims: Value = serde_json::from_slice(&bytes).unwrap();
    claims["sub"].as_str().unwrap().parse().unwrap()
}

pub(crate) fn token(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

/// A fresh user of `host`'s tenant holding exactly `grants` (and no `setup:manage`).
pub(crate) async fn user_with(host: &str, grants: &[&str]) -> String {
    let admin_token = admin(host).await;
    let email = format!("{}@example.test", token("arcin-user-"));
    let body = json!({ "email": email, "displayName": "Arc" });
    raw(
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
    let login = raw(Method::POST, host, "/api/v1/auth/login", None, Some(body))
        .await
        .ok(200);
    let user = login["accessToken"].as_str().unwrap().to_string();
    let key = token("arcin-set-");
    let body = json!({ "key": key, "label": "Arc intake", "grants": grants });
    raw(
        Method::POST,
        host,
        "/api/v1/permission-sets",
        Some(&admin_token),
        Some(body),
    )
    .await
    .ok(201);
    let path = format!("/api/v1/users/{}/permission-sets/{key}", sub(&user));
    raw(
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

pub(crate) async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

/// Sets acme's reading models and the other reading settings (`extra` is merged into the body).
pub(crate) async fn configure(models: &[&str], control: &str, extra: Value) {
    let t = admin(ACME).await;
    let mut body = json!({ "readingModels": models, "controlModel": control });
    for (k, v) in extra.as_object().cloned().unwrap_or_default() {
        body[k] = v;
    }
    raw(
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
    sqlx::query(
        "DELETE FROM arconte_settings WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme')",
    )
    .execute(&sql().await)
    .await
    .unwrap();
}

/// A multipart body of `(file name, bytes)` parts named `files`; returns `(content-type, body)`.
pub(crate) fn form(files: &[(&str, &[u8])]) -> (String, Vec<u8>) {
    let mut body = Vec::new();
    for (name, data) in files {
        body.extend_from_slice(b"--ArcBoundary\r\n");
        body.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"files\"; filename=\"{name}\"\r\n\r\n")
                .as_bytes(),
        );
        body.extend_from_slice(data);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(b"--ArcBoundary--\r\n");
    (
        "multipart/form-data; boundary=ArcBoundary".to_string(),
        body,
    )
}

pub(crate) async fn upload(host: &str, token: &str, files: &[(&str, &[u8])]) -> Raw {
    let (content_type, body) = form(files);
    send(
        Method::POST,
        host,
        &format!("{API}/documents/upload"),
        Some(token),
        Some(&content_type),
        Some(body),
    )
    .await
}

/// A PDF-looking file whose bytes are unique (`marker`), so the stand-in log can tell which
/// request belongs to which document.
pub(crate) fn pdf(marker: &str) -> Vec<u8> {
    vantegrate_core_qr::test_util::pdf(marker, &[])
}

pub(crate) fn doc_path(id: &str) -> String {
    format!("{API}/documents/{id}")
}

/// Uploads one PDF as acme's admin and returns `(token, document id, file bytes)`.
pub(crate) async fn upload_one(marker: &str) -> (String, String, Vec<u8>) {
    let t = admin(ACME).await;
    let bytes = pdf(marker);
    let res = upload(ACME, &t, &[("factura.pdf", &bytes)]).await.ok(200);
    assert_eq!(res["files"][0]["accepted"], true, "{res}");
    let id = res["files"][0]["documentId"].as_str().unwrap().to_string();
    (t, id, bytes)
}

/// A fresh 8-digit document number (the stub reads it from the file, see `stub.rs`).
pub(crate) fn fresh_number() -> String {
    format!("{:08}", Uuid::now_v7().as_u128() % 100_000_000)
}

/// A fresh supplier CUIT (11 digits) with a valid check digit (modulo 11).
pub(crate) fn valid_cuit() -> String {
    const WEIGHTS: [u32; 10] = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
    let mut n = Uuid::now_v7().as_u128() % 100_000_000;
    loop {
        let base = format!("30{n:08}");
        let sum: u32 = base
            .chars()
            .zip(WEIGHTS)
            .map(|(c, w)| c.to_digit(10).unwrap() * w)
            .sum();
        match 11 - sum % 11 {
            10 => n = (n + 1) % 100_000_000,
            v => return format!("{base}{}", v % 11),
        }
    }
}

/// `30712345671` as stored: `30-71234567-1`.
pub(crate) fn dashed(cuit: &str) -> String {
    format!("{}-{}-{}", &cuit[..2], &cuit[2..10], &cuit[10..])
}

/// Polls the document until it leaves `processing` (the job runner polls every second).
pub(crate) async fn wait_read(host: &str, token: &str, id: &str) -> Value {
    for _ in 0..60 {
        let doc = get(host, &doc_path(id), token).await.ok(200);
        if doc["status"] != "processing" {
            return doc;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    panic!("document {id} is still processing after 30 s");
}
