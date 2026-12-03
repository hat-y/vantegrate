//! Tenant resolution over HTTP (S10, ADR-0001 D1/D5) against a running Rust server.
//!
//! Env: `TENANCY_BASE_URL` (server root), `TENANCY_ADMIN_DATABASE_URL` (owner role, used only to
//! insert an inactive tenant). Run through `scripts/contracts/run-rust.sh`.

use std::time::Duration;

use serde_json::Value;
use sqlx::postgres::PgPoolOptions;

fn base() -> String {
    std::env::var("TENANCY_BASE_URL")
        .expect("TENANCY_BASE_URL is required")
        .trim_end_matches('/')
        .to_string()
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap()
}

async fn status_of(path: &str, host: &str) -> u16 {
    client()
        .get(format!("{}{path}", base()))
        .header("host", host)
        .send()
        .await
        .unwrap()
        .status()
        .as_u16()
}

async fn assert_problem(path: &str, host: &str, status: u16, code: &str) {
    let res = client()
        .get(format!("{}{path}", base()))
        .header("host", host)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), status, "{host}{path}");
    let ct = res.headers()["content-type"].to_str().unwrap().to_string();
    assert!(
        ct.starts_with("application/problem+json"),
        "content-type: {ct}"
    );
    let request_id = res.headers()["x-request-id"].to_str().unwrap().to_string();
    let body: Value = res.json().await.unwrap();
    assert_eq!(body["code"], code, "{body}");
    assert_eq!(body["status"], status, "{body}");
    assert_eq!(body["instance"], path, "{body}");
    assert_eq!(
        body["traceId"], request_id,
        "traceId must equal x-request-id"
    );
    for k in ["type", "title", "detail"] {
        assert!(body[k].is_string(), "{k}: {body}");
    }
    assert!(body["errors"].is_array(), "{body}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn known_tenant_subdomain_resolves_then_unknown_route_is_problem_404() {
    // The tenant resolved (no TENANT_NOT_FOUND); the route itself does not exist yet.
    assert_problem("/api/v1/nope", "acme.localhost:3000", 404, "NOT_FOUND").await;
    assert_problem("/api/v1/nope", "globex.localhost", 404, "NOT_FOUND").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn unknown_tenant_and_missing_subdomain_are_problem_404() {
    assert_problem(
        "/api/v1/nope",
        "ghost.localhost:3000",
        404,
        "TENANT_NOT_FOUND",
    )
    .await;
    assert_problem("/api/v1/nope", "localhost:3000", 404, "TENANT_NOT_FOUND").await;
    assert_problem("/api/v1/nope", "acme.other.test", 404, "TENANT_NOT_FOUND").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn inactive_tenant_is_problem_404() {
    let admin = PgPoolOptions::new()
        .max_connections(1)
        .connect(&std::env::var("TENANCY_ADMIN_DATABASE_URL").expect("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO tenants (id, slug, name, is_active) VALUES ($1, 'dormant', 'Dormant', false) \
         ON CONFLICT (slug) DO UPDATE SET is_active = false",
    )
    .bind(uuid::Uuid::now_v7())
    .execute(&admin)
    .await
    .unwrap();
    assert_problem(
        "/api/v1/nope",
        "dormant.localhost:3000",
        404,
        "TENANT_NOT_FOUND",
    )
    .await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn health_endpoints_need_no_tenant_and_unknown_root_route_is_problem_404() {
    for path in ["/health", "/livez", "/readyz"] {
        assert_eq!(status_of(path, "ghost.localhost:3000").await, 200, "{path}");
    }
    assert_problem("/nope", "ghost.localhost:3000", 404, "NOT_FOUND").await;
}
