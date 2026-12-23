//! Product media on object storage (T45, S2, S31, ADR-0001 D62) over HTTP against the running
//! server (`TENANCY_BASE_URL`, tenants `acme` and `globex`) and the compose MinIO it stores in
//! (`STORAGE_S3_*`, the server's values: the tests list the bucket to prove that nothing is left
//! behind), superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters by ids
//! the test created) and `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`. `LIMITS_BASE_URL` is the second
//! server, started without storage. Serial (`--test-threads=1`): the tests count the objects of a
//! tenant's bucket prefix and one of them flips globex's `media` licence. Products are unique per
//! test, so nothing assumes absolute counts of anything else.

#[path = "../common/onboarding.rs"]
mod onboarding;

mod access;
mod catalog;
mod pictures;
mod storage;
mod upload;

use base64::Engine;
use hmac::{Hmac, Mac};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

pub(crate) struct Res {
    pub status: StatusCode,
    pub content_type: String,
    pub headers: reqwest::header::HeaderMap,
    pub bytes: Vec<u8>,
    pub body: Value,
}

impl Res {
    pub fn assert_status(&self, status: u16) -> &Self {
        assert_eq!(self.status.as_u16(), status, "{}", self.text());
        self
    }

    pub fn assert_problem(&self, status: u16, code: &str) -> &Self {
        self.assert_status(status);
        assert_eq!(self.body["code"], code, "{}", self.text());
        assert!(
            self.content_type.starts_with("application/problem+json"),
            "{}",
            self.content_type
        );
        self
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes[..self.bytes.len().min(400)]).into_owned()
    }

    pub fn id(&self) -> String {
        self.body["id"].as_str().unwrap().to_string()
    }

    pub fn pointers(&self) -> Vec<String> {
        self.body["errors"]
            .as_array()
            .map(|e| {
                e.iter()
                    .map(|x| x["pointer"].as_str().unwrap().to_string())
                    .collect()
            })
            .unwrap_or_default()
    }
}

/// One raw request against `base` (a server's base URL); the Host header selects the tenant.
pub(crate) async fn request(
    base: &str,
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    content_type: Option<&str>,
    body: Option<Vec<u8>>,
) -> Res {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .unwrap();
    let url = format!("{}{path}", base.trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
    if let Some(t) = token {
        b = b.bearer_auth(t);
    }
    if let Some(ct) = content_type {
        b = b.header("content-type", ct);
    }
    if let Some(body) = body {
        b = b.body(body);
    }
    let res = b.send().await.expect("request");
    let status = res.status();
    let headers = res.headers().clone();
    let content_type = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let bytes = res.bytes().await.unwrap().to_vec();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    Res {
        status,
        content_type,
        headers,
        bytes,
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
    let body = json.map(|j| serde_json::to_vec(&j).unwrap());
    let ct = body.as_ref().map(|_| "application/json");
    request(
        &env("TENANCY_BASE_URL"),
        method,
        host,
        path,
        token,
        ct,
        body,
    )
    .await
}

pub(crate) fn acme() -> String {
    "acme.localhost".into()
}

pub(crate) fn globex() -> String {
    "globex.localhost".into()
}

pub(crate) fn base(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

pub(crate) async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

pub(crate) async fn tenant_id(host: &str) -> Uuid {
    let slug = host.split('.').next().unwrap().to_string();
    sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(slug)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

// ── Users and permissions ──────────────────────────────────────────────────────────────────────

pub(crate) async fn login(host: &str, email: &str, password: &str) -> String {
    login_at(&env("TENANCY_BASE_URL"), host, email, password).await
}

pub(crate) async fn login_at(base: &str, host: &str, email: &str, password: &str) -> String {
    let body = serde_json::to_vec(&json!({ "email": email, "password": password })).unwrap();
    let ct = Some("application/json");
    let res = request(
        base,
        Method::POST,
        host,
        "/api/v1/auth/login",
        None,
        ct,
        Some(body),
    )
    .await;
    assert_eq!(res.status, 200, "login {email}: {}", res.text());
    res.body["accessToken"].as_str().unwrap().to_string()
}

pub(crate) async fn admin(host: &str) -> String {
    login(host, &env("CONTRACT_USERNAME"), &env("CONTRACT_PASSWORD")).await
}

fn sub(token: &str) -> Uuid {
    let payload = token.split('.').nth(1).unwrap();
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .unwrap();
    let claims: Value = serde_json::from_slice(&raw).unwrap();
    claims["sub"].as_str().unwrap().parse().unwrap()
}

/// A new user of the tenant without any grant; returns its token.
pub(crate) async fn new_user(host: &str, admin_token: &str) -> String {
    let email = format!("{}@example.test", base("media-user-"));
    let password = env("CONTRACT_PASSWORD");
    let body = json!({ "email": email, "displayName": "Media user" });
    let path = "/api/v1/auth/register";
    call(Method::POST, host, path, Some(admin_token), Some(body))
        .await
        .assert_status(201);
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), host, &email, &password).await;
    login(host, &email, &password).await
}

/// A new permission set with `grants` (`resource:action`) assigned to the user of `user_token`.
pub(crate) async fn grant(host: &str, admin_token: &str, user_token: &str, grants: &[String]) {
    let key = base("media-set-");
    let body = json!({ "key": key, "label": "Media set", "grants": grants });
    call(
        Method::POST,
        host,
        "/api/v1/permission-sets",
        Some(admin_token),
        Some(body),
    )
    .await
    .assert_status(201);
    let path = format!("/api/v1/users/{}/permission-sets/{key}", sub(user_token));
    call(
        Method::POST,
        host,
        &path,
        Some(admin_token),
        Some(json!({})),
    )
    .await
    .assert_status(201);
}

/// Object `actions` on `resource` plus read and edit on every field of it (field security is
/// fail-closed; these tests are about object capabilities).
pub(crate) async fn grant_on(host: &str, admin_token: &str, user: &str, res: &str, acts: &[&str]) {
    let slug = host.split('.').next().unwrap().to_string();
    let fields: Vec<(String,)> = sqlx::query_as(
        "SELECT f.api_name FROM field_definitions f \
         JOIN object_definitions o ON o.id = f.object_id AND o.tenant_id = f.tenant_id \
         JOIN tenants t ON t.id = o.tenant_id WHERE t.slug = $1 AND o.permission_resource = $2",
    )
    .bind(slug)
    .bind(res)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    let mut grants: Vec<String> = acts.iter().map(|a| format!("{res}:{a}")).collect();
    for (name,) in fields {
        let key = name.strip_suffix("__c").unwrap_or(&name).to_string();
        grants.push(format!("{res}.{key}:read"));
        grants.push(format!("{res}.{key}:edit"));
    }
    grant(host, admin_token, user, &grants).await;
}

// ── Fixtures ───────────────────────────────────────────────────────────────────────────────────

pub(crate) async fn record(host: &str, t: &str, object: &str, data: Value) -> Res {
    let path = format!("/api/v1/objects/{object}/records");
    call(
        Method::POST,
        host,
        &path,
        Some(t),
        Some(json!({ "data": data })),
    )
    .await
}

/// A unique Product owned by the caller (not public: no category).
pub(crate) async fn product(host: &str, t: &str) -> String {
    let data = json!({ "Name": base("Prod "), "slug": base("prod-") });
    let res = record(host, t, "Product", data).await;
    res.assert_status(201);
    res.id()
}

// ── Images ─────────────────────────────────────────────────────────────────────────────────────

/// A PNG header (signature + IHDR of `w` x `h`) followed by `pad` bytes of a repeating pattern, so
/// the bytes differ per test and a served copy can be compared byte for byte.
pub(crate) fn png(w: u32, h: u32, pad: usize, seed: u8) -> Vec<u8> {
    let mut b = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13];
    b.extend_from_slice(b"IHDR");
    b.extend_from_slice(&w.to_be_bytes());
    b.extend_from_slice(&h.to_be_bytes());
    b.extend_from_slice(&[8, 6, 0, 0, 0]);
    b.extend((0..pad).map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed)));
    b
}

/// A JPEG up to its SOF0 frame header (`w` x `h`) followed by `pad` bytes.
pub(crate) fn jpeg(w: u16, h: u16, pad: usize, seed: u8) -> Vec<u8> {
    let mut b = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10];
    b.extend_from_slice(b"JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00");
    b.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08]);
    b.extend_from_slice(&h.to_be_bytes());
    b.extend_from_slice(&w.to_be_bytes());
    b.extend_from_slice(&[3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
    b.extend((0..pad).map(|i| (i as u8).wrapping_mul(17).wrapping_add(seed)));
    b
}

/// A multipart/form-data body: `(field name, file name if a file, declared type, bytes)`.
pub(crate) type FormPart<'a> = (&'a str, Option<&'a str>, Option<&'a str>, &'a [u8]);

pub(crate) fn form(parts: &[FormPart<'_>]) -> (String, Vec<u8>) {
    let boundary = format!("----t45-{}", Uuid::now_v7().simple());
    let mut b = Vec::new();
    for (name, file, ctype, data) in parts {
        b.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        let f = file.map_or(String::new(), |f| format!("; filename=\"{f}\""));
        b.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"{name}\"{f}\r\n").as_bytes(),
        );
        if let Some(c) = ctype {
            b.extend_from_slice(format!("Content-Type: {c}\r\n").as_bytes());
        }
        b.extend_from_slice(b"\r\n");
        b.extend_from_slice(data);
        b.extend_from_slice(b"\r\n");
    }
    b.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={boundary}"), b)
}

pub(crate) async fn upload_at(
    base_url: &str,
    host: &str,
    t: &str,
    product: &str,
    content_type: &str,
    body: Vec<u8>,
) -> Res {
    let path = format!("/api/admin/products/{product}/media");
    let ct = Some(content_type);
    request(base_url, Method::POST, host, &path, Some(t), ct, Some(body)).await
}

pub(crate) async fn upload_raw(host: &str, t: &str, product: &str, ct: &str, body: Vec<u8>) -> Res {
    upload_at(&env("TENANCY_BASE_URL"), host, t, product, ct, body).await
}

/// Uploads `bytes` as the form field `file` (declared as `declared`).
pub(crate) async fn upload(
    host: &str,
    t: &str,
    product: &str,
    declared: &str,
    bytes: &[u8],
) -> Res {
    let (ct, body) = form(&[("file", Some("image.bin"), Some(declared), bytes)]);
    upload_raw(host, t, product, &ct, body).await
}

pub(crate) async fn list(host: &str, t: &str, product: &str) -> Res {
    let path = format!("/api/admin/products/{product}/media");
    call(Method::GET, host, &path, Some(t), None).await
}

pub(crate) async fn serve(host: &str, t: &str, media: &str) -> Res {
    call(
        Method::GET,
        host,
        &format!("/api/core/media/{media}"),
        Some(t),
        None,
    )
    .await
}

pub(crate) async fn make_main(host: &str, t: &str, media: &str) -> Res {
    let path = format!("/api/core/media/{media}/main");
    call(Method::POST, host, &path, Some(t), None).await
}

pub(crate) async fn remove(host: &str, t: &str, media: &str) -> Res {
    call(
        Method::DELETE,
        host,
        &format!("/api/core/media/{media}"),
        Some(t),
        None,
    )
    .await
}

// ── What is stored ─────────────────────────────────────────────────────────────────────────────

/// Rows in `product_media` of the product, live and deleted.
pub(crate) async fn media_rows(product: &str) -> i64 {
    let id: Uuid = product.parse().unwrap();
    sqlx::query_scalar("SELECT count(*) FROM product_media WHERE product_id = $1")
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// Rows in `stored_objects` of the tenant's `media` module, live and deleted.
pub(crate) async fn object_rows(tenant: Uuid) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM stored_objects WHERE tenant_id = $1 AND module_key = 'media'",
    )
    .bind(tenant)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

/// Objects under `<tenant>/media/` in the bucket, listed with a hand-signed SigV4 request
/// (ListObjectsV2 on MinIO, path style): proves what is really stored, not just what the database
/// says.
pub(crate) async fn bucket_objects(tenant: Uuid) -> usize {
    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }
    fn mac(key: &[u8], data: &str) -> Vec<u8> {
        let mut m = Hmac::<Sha256>::new_from_slice(key).unwrap();
        m.update(data.as_bytes());
        m.finalize().into_bytes().to_vec()
    }
    let endpoint = env("STORAGE_S3_ENDPOINT");
    let bucket = env("STORAGE_S3_BUCKET");
    let region = std::env::var("STORAGE_S3_REGION").unwrap_or_else(|_| "us-east-1".into());
    let host = endpoint
        .trim_end_matches('/')
        .split("://")
        .nth(1)
        .unwrap()
        .to_string();
    let now = chrono::Utc::now();
    let (amz_date, date) = (
        now.format("%Y%m%dT%H%M%SZ").to_string(),
        now.format("%Y%m%d").to_string(),
    );
    let empty = hex(&Sha256::digest(b""));
    let query = format!("list-type=2&prefix={tenant}%2Fmedia%2F");
    let headers = format!("host:{host}\nx-amz-content-sha256:{empty}\nx-amz-date:{amz_date}\n");
    let signed = "host;x-amz-content-sha256;x-amz-date";
    let canonical = format!("GET\n/{bucket}\n{query}\n{headers}\n{signed}\n{empty}");
    let scope = format!("{date}/{region}/s3/aws4_request");
    let to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
        hex(&Sha256::digest(canonical.as_bytes()))
    );
    let secret = env("STORAGE_S3_SECRET_ACCESS_KEY");
    let k = mac(format!("AWS4{secret}").as_bytes(), &date);
    let k = mac(&k, &region);
    let k = mac(&k, "s3");
    let k = mac(&k, "aws4_request");
    let signature = hex(&mac(&k, &to_sign));
    let auth = format!(
        "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed}, Signature={signature}",
        env("STORAGE_S3_ACCESS_KEY_ID")
    );
    let res = reqwest::Client::new()
        .get(format!(
            "{}/{bucket}?{query}",
            endpoint.trim_end_matches('/')
        ))
        .header("x-amz-date", amz_date)
        .header("x-amz-content-sha256", empty)
        .header("authorization", auth)
        .send()
        .await
        .expect("list the bucket");
    let status = res.status();
    let text = res.text().await.unwrap();
    assert!(
        status.is_success(),
        "listing the bucket answered {status}: {text}"
    );
    text.matches("<Key>").count()
}

/// The bytes of a presigned URL (no credentials of ours: the URL is the credential).
pub(crate) async fn fetch_url(url: &str) -> (StatusCode, Vec<u8>) {
    let res = reqwest::Client::new()
        .get(url)
        .send()
        .await
        .expect("presigned GET");
    (res.status(), res.bytes().await.unwrap().to_vec())
}
