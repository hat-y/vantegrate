//! Arconte documents (T6 of arconte-os, migration 0037): `/api/v1/arconte/documents` and
//! `/settings` over HTTP against the running server (`TENANCY_BASE_URL`, tenants `acme` and
//! `globex`) and superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters
//! the tenant) to create documents, as the intake (T7) does not exist yet. Needs
//! `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` (the fixture admin holds `setup:manage`).
//! Run with `--test-threads=1`: one test flips globex's `arconte` licence and one resets the
//! settings of acme.

#[path = "../common/onboarding.rs"]
mod onboarding;

#[path = "../common/licence_guard.rs"]
mod licence_guard;

#[path = "../common/arconte_fields.rs"]
mod arconte_fields;

mod access;
mod admins;
mod amounts;
mod export;
mod fls;
mod insights;
mod list;
mod order;
mod pins;
mod settings;
mod states;
mod stuck;
mod transitions;
mod void;

use base64::Engine;
use reqwest::{Method, StatusCode, header::HeaderMap};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

pub(crate) const ACME: &str = "acme.localhost";
pub(crate) const GLOBEX: &str = "globex.localhost";
pub(crate) const API: &str = "/api/v1/arconte";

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

    pub fn text(&self) -> String {
        String::from_utf8(self.bytes.clone()).expect("utf-8 body")
    }

    pub fn header(&self, name: &str) -> String {
        self.headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_string()
    }

    /// Asserts the status of an answer whose body is a file.
    pub fn ok_status(&self, status: u16) {
        assert_eq!(
            self.status.as_u16(),
            status,
            "{}",
            String::from_utf8_lossy(&self.bytes)
        );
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

    /// Asserts a problem+json answer with the code (and the Spanish detail when given).
    pub fn problem(&self, status: u16, code: &str, detail: Option<&str>) -> Value {
        let body = self.ok(status);
        assert_eq!(body["code"], code, "{body}");
        assert!(
            self.header("content-type")
                .starts_with("application/problem+json")
        );
        if let Some(detail) = detail {
            assert_eq!(body["detail"], detail, "{body}");
        }
        body
    }
}

pub(crate) async fn raw(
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
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
    if let Some(t) = token {
        b = b.bearer_auth(t);
    }
    if let Some(body) = body {
        b = b
            .header("content-type", "application/json")
            .body(serde_json::to_vec(&body).unwrap());
    }
    let res = b.send().await.expect("request");
    Raw {
        status: res.status(),
        headers: res.headers().clone(),
        bytes: res.bytes().await.unwrap().to_vec(),
    }
}

pub(crate) async fn get(host: &str, path: &str, token: &str) -> Raw {
    raw(Method::GET, host, path, Some(token), None).await
}

pub(crate) async fn post(host: &str, path: &str, token: &str, body: Option<Value>) -> Raw {
    raw(Method::POST, host, path, Some(token), body).await
}

pub(crate) async fn patch(host: &str, path: &str, token: &str, body: Value) -> Raw {
    raw(Method::PATCH, host, path, Some(token), Some(body)).await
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

/// A fresh user of `host`'s tenant holding `grants` (and no `setup:manage`), plus the field grants
/// that go with its `arconte_documents:read` / `:edit` (migration 0078 gives them to existing sets).
pub(crate) async fn user_with(host: &str, grants: &[&str]) -> String {
    let all = crate::arconte_fields::with_field_grants(grants);
    user_with_exact(host, &all).await
}

/// A fresh user of `host`'s tenant holding exactly `grants` (and no `setup:manage`): no field
/// grant unless listed.
pub(crate) async fn user_with_exact<S: AsRef<str>>(host: &str, grants: &[S]) -> String {
    let grants: Vec<&str> = grants.iter().map(AsRef::as_ref).collect();
    let admin_token = admin(host).await;
    let email = format!("{}@example.test", token("arcdoc-user-"));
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
    if !grants.is_empty() {
        let key = token("arcdoc-set-");
        let body = json!({ "key": key, "label": "Arc docs", "grants": grants });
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
    }
    user
}

/// Grants of a full Arconte user without `setup:manage`.
pub(crate) const ALL_GRANTS: [&str; 7] = [
    "app.arconte:visible",
    "arconte_documents:read",
    "arconte_documents:edit",
    "arconte_documents:delete",
    "tool.arconte_approve:execute",
    "tool.arconte_export:execute",
    "tool.arconte_reprocess:execute",
];

pub(crate) async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

/// A document to insert straight into the table (superuser SQL), with the fixed fiscal data the
/// export tests expect.
pub(crate) struct Seed {
    pub status: &'static str,
    pub source: &'static str,
    pub supplier: String,
    pub number: String,
    pub validation: Value,
    pub alert_count: i32,
    pub age_days: i32,
    pub touched: bool,
}

impl Seed {
    pub fn new(status: &'static str) -> Self {
        Seed {
            status,
            source: "upload",
            supplier: token("Proveedor "),
            number: Uuid::now_v7().simple().to_string()[20..].to_string(),
            validation: json!([]),
            alert_count: 0,
            age_days: 0,
            touched: false,
        }
    }

    pub fn supplier(mut self, name: &str) -> Self {
        self.supplier = name.to_string();
        self
    }
}

/// Inserts the document in the tenant and returns `(id, code)`.
pub(crate) async fn insert_doc(tenant: &str, s: &Seed) -> (Uuid, String) {
    let id = Uuid::now_v7();
    let code: String = sqlx::query_scalar(
        "INSERT INTO arconte_documents (id, tenant_id, status, source, supplier_name, \
           document_number, validation, alert_count, human_touched, created_at, document_type, \
           letter, point_of_sale, supplier_tax_id, issue_date, due_date, currency, payment_terms, \
           net_amount, non_taxed_amount, vat_amount, perceptions_amount, total_amount, cae, \
           cae_due_date) \
         SELECT $1, t.id, $3, $4, $5, $6, $7::text::jsonb, $8, $9, now() - make_interval(days => $10), \
           'Factura', 'A', '0004', '30-71234567-8', DATE '2026-06-18', DATE '2026-07-18', 'ARS', \
           'Contado', 1000, 0, 210, 0.5, 1210.5, '70123456789012', DATE '2026-06-28' \
         FROM tenants t WHERE t.slug = $2 RETURNING code",
    )
    .bind(id)
    .bind(tenant.trim_end_matches(".localhost"))
    .bind(s.status)
    .bind(s.source)
    .bind(&s.supplier)
    .bind(&s.number)
    .bind(s.validation.to_string())
    .bind(s.alert_count)
    .bind(s.touched)
    .bind(s.age_days)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    (id, code)
}

/// A line of a document, as seeded rows (`quantity`, `unit_price`, `amount` decimal text).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn insert_line(
    id: Uuid,
    n: i32,
    code: Option<&str>,
    description: &str,
    quantity: &str,
    unit: Option<&str>,
    unit_price: &str,
    amount: &str,
) {
    sqlx::query(
        "INSERT INTO arconte_document_lines (id, tenant_id, document_id, line_number, code, \
           description, quantity, unit, unit_price, vat_rate, amount) \
         SELECT $1, tenant_id, id, $3, $4, $5, $6::text::numeric, $7, $8::text::numeric, 21, \
           $9::text::numeric FROM arconte_documents WHERE id = $2",
    )
    .bind(Uuid::now_v7())
    .bind(id)
    .bind(n)
    .bind(code)
    .bind(description)
    .bind(quantity)
    .bind(unit)
    .bind(unit_price)
    .bind(amount)
    .execute(&sql().await)
    .await
    .unwrap();
}

pub(crate) async fn status_of(id: Uuid) -> String {
    sqlx::query_scalar("SELECT status FROM arconte_documents WHERE id = $1")
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

pub(crate) fn doc_path(id: Uuid) -> String {
    format!("{API}/documents/{id}")
}

/// The numeric part of `ARC-000147`.
pub(crate) fn code_number(code: &str) -> i64 {
    assert!(code.starts_with("ARC-") && code.len() == 10, "{code}");
    code[4..].parse().unwrap()
}
