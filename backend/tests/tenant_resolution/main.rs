//! Tenant resolution over HTTP (S10, ADR-0001 D1/D5) against a running Rust server.
//!
//! Env: `TENANCY_BASE_URL` (server root), `TENANCY_ADMIN_DATABASE_URL` (owner role, used only to
//! insert an inactive tenant). Run through `scripts/contracts/run-rust.sh`.

#[path = "../common/raw_http.rs"]
mod raw_http;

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

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn host_with_trailing_dot_and_port_resolves() {
    // FQDN form `acme.localhost.:3000` is the same host as `acme.localhost:3000`.
    assert_problem("/api/v1/nope", "acme.localhost.:3000", 404, "NOT_FOUND").await;
    assert_problem("/api/v1/nope", "ACME.Localhost.", 404, "NOT_FOUND").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn malformed_ports_and_ipv6_hosts_never_resolve() {
    for host in [
        "acme.localhost:",       // empty port
        "acme.localhost:abc",    // non-numeric port
        "acme.localhost:80:80",  // two ports
        "acme.localhost:999999", // not a port
        "[::1]:3000",            // bracketed IPv6
        "[acme.localhost]:3000", // bracketed name
        "[::1]",
    ] {
        assert_problem("/api/v1/nope", host, 404, "TENANT_NOT_FOUND").await;
    }
}

async fn absolute_form(target_host: &str, host_header: Option<&str>) -> raw_http::RawResponse {
    let host = host_header.map_or(String::new(), |h| format!("Host: {h}\r\n"));
    raw_http::exchange(
        format!("GET http://{target_host}/api/v1/nope HTTP/1.1\r\n{host}Connection: close\r\n\r\n")
            .as_bytes(),
    )
    .await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn absolute_form_target_that_disagrees_with_host_fails_closed() {
    // RFC 9112 §3.2.2: the request-target host wins over Host. We refuse the ambiguity instead
    // of picking a side, so an intermediary and this server can never resolve different tenants.
    for (target, host) in [
        ("acme.localhost", "globex.localhost"),
        ("ghost.localhost", "acme.localhost"),
        ("acme.localhost", "localhost"),
    ] {
        let res = absolute_form(target, Some(host)).await;
        assert_eq!(res.status, 404, "{target} vs {host}: {}", res.text());
        assert_eq!(res.json()["code"], "TENANT_NOT_FOUND", "{target} vs {host}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn absolute_form_target_that_agrees_with_host_resolves() {
    // Same tenant; ports and case may differ.
    for (target, host) in [
        ("acme.localhost", Some("acme.localhost")),
        ("ACME.localhost:3000", Some("acme.localhost")),
        ("acme.localhost", None), // HTTP/1.0-style: authority only
    ] {
        let res = absolute_form(target, host).await;
        assert_eq!(res.status, 404, "{target} vs {host:?}: {}", res.text());
        assert_eq!(res.json()["code"], "NOT_FOUND", "{target} vs {host:?}");
    }
}

fn cache_ttl() -> Duration {
    Duration::from_millis(
        std::env::var("TENANCY_CACHE_TTL_MS")
            .expect("TENANCY_CACHE_TTL_MS (the server's TENANT_CACHE_TTL_MS) is required")
            .parse()
            .expect("TENANCY_CACHE_TTL_MS must be an integer"),
    )
}

async fn admin() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(1)
        .connect(&std::env::var("TENANCY_ADMIN_DATABASE_URL").expect("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

/// Polls until `host` answers with `code`, returning how long that took; panics after `within`.
async fn time_until_code(host: &str, code: &str, within: Duration) -> Duration {
    let started = std::time::Instant::now();
    loop {
        let res = client()
            .get(format!("{}/api/v1/nope", base()))
            .header("host", host)
            .send()
            .await
            .unwrap();
        let body: Value = res.json().await.unwrap();
        if body["code"] == code {
            return started.elapsed();
        }
        assert!(
            started.elapsed() < within,
            "{host} never became {code}: {body}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, TENANCY_CACHE_TTL_MS"]
async fn deactivated_tenant_stops_resolving_within_the_cache_ttl() {
    let admin = admin().await;
    sqlx::query(
        "INSERT INTO tenants (id, slug, name, is_active) VALUES ($1, 'flipper', 'Flipper', true) \
         ON CONFLICT (slug) DO UPDATE SET is_active = true",
    )
    .bind(uuid::Uuid::now_v7())
    .execute(&admin)
    .await
    .unwrap();
    // Resolves (and is cached as active).
    assert_problem("/api/v1/nope", "flipper.localhost", 404, "NOT_FOUND").await;

    sqlx::query("UPDATE tenants SET is_active = false WHERE slug = 'flipper'")
        .execute(&admin)
        .await
        .unwrap();
    let ttl = cache_ttl();
    let took = time_until_code(
        "flipper.localhost",
        "TENANT_NOT_FOUND",
        ttl * 3 + Duration::from_secs(2),
    )
    .await;
    assert!(
        took <= ttl + Duration::from_millis(500),
        "stale for {took:?}, ttl {ttl:?}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, TENANCY_CACHE_TTL_MS"]
async fn tenant_created_after_a_negative_lookup_resolves_within_the_cache_ttl() {
    let slug = format!("late{}", &uuid::Uuid::now_v7().simple().to_string()[20..]);
    let host = format!("{slug}.localhost");
    // Unknown: negative-cached.
    assert_problem("/api/v1/nope", &host, 404, "TENANT_NOT_FOUND").await;
    sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'Late')")
        .bind(uuid::Uuid::now_v7())
        .bind(&slug)
        .execute(&admin().await)
        .await
        .unwrap();
    let ttl = cache_ttl();
    let took = time_until_code(&host, "NOT_FOUND", ttl * 3 + Duration::from_secs(2)).await;
    assert!(
        took <= ttl + Duration::from_millis(500),
        "negative entry stale for {took:?}, ttl {ttl:?}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_ADMIN_DATABASE_URL"]
async fn store_cache_serves_a_lookup_within_its_ttl_and_is_bypassed_when_disabled() {
    use vantegrate_core_store::Store;
    let url = std::env::var("TENANCY_ADMIN_DATABASE_URL").expect("TENANCY_ADMIN_DATABASE_URL");
    let admin = admin().await;
    let slug = format!("cached{}", &uuid::Uuid::now_v7().simple().to_string()[20..]);
    sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'Cached')")
        .bind(uuid::Uuid::now_v7())
        .bind(&slug)
        .execute(&admin)
        .await
        .unwrap();

    let cached = Store::connect(&url, 1)
        .await
        .unwrap()
        .with_tenant_cache(Duration::from_secs(60), 8);
    let uncached = Store::connect(&url, 1).await.unwrap();
    let before = cached
        .find_active_tenant(&slug)
        .await
        .unwrap()
        .expect("active");
    assert_eq!(before.slug(), slug);

    sqlx::query("UPDATE tenants SET is_active = false WHERE slug = $1")
        .bind(&slug)
        .execute(&admin)
        .await
        .unwrap();
    assert_eq!(
        cached.find_active_tenant(&slug).await.unwrap(),
        Some(before),
        "within the ttl the cached answer is served"
    );
    assert_eq!(
        uncached.find_active_tenant(&slug).await.unwrap(),
        None,
        "a store without a cache sees the deactivation immediately"
    );
}

// ── Caddy on-demand TLS `ask` (S1a): GET /internal/tenant-status?domain=<host> ─────────────────
// The domain comes ONLY from the query; the server runs with BASE_DOMAIN=localhost.

async fn ask(query: &str, host: &str) -> reqwest::Response {
    client()
        .get(format!("{}/internal/tenant-status{query}", base()))
        .header("host", host)
        .send()
        .await
        .unwrap()
}

async fn assert_ask_problem(query: &str, status: u16, code: &str) {
    let res = ask(query, "acme.localhost:3000").await;
    assert_eq!(res.status().as_u16(), status, "{query}");
    let ct = res.headers()["content-type"].to_str().unwrap().to_string();
    assert!(ct.starts_with("application/problem+json"), "{query}: {ct}");
    let body: Value = res.json().await.unwrap();
    assert_eq!(body["code"], code, "{query}: {body}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn ask_answers_200_for_an_active_tenant_host_only() {
    for q in ["?domain=acme.localhost", "?domain=GLOBEX.Localhost"] {
        let res = ask(q, "ghost.localhost").await; // Host is ignored
        assert_eq!(res.status().as_u16(), 200, "{q}");
        assert!(res.text().await.unwrap().len() <= 2, "{q}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn ask_answers_404_for_unknown_apex_nested_and_foreign_domains() {
    for q in [
        "?domain=ghost.localhost",
        "?domain=localhost",
        "?domain=a.acme.localhost",
        "?domain=acme.other.test",
        "?domain=acme.localhost.evil.test",
    ] {
        assert_ask_problem(q, 404, "TENANT_NOT_FOUND").await;
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn ask_answers_404_for_an_inactive_tenant() {
    let admin = PgPoolOptions::new()
        .max_connections(1)
        .connect(&std::env::var("TENANCY_ADMIN_DATABASE_URL").expect("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO tenants (id, slug, name, is_active) VALUES ($1, 'asleep', 'Asleep', false) \
         ON CONFLICT (slug) DO UPDATE SET is_active = false",
    )
    .bind(uuid::Uuid::now_v7())
    .execute(&admin)
    .await
    .unwrap();
    assert_ask_problem("?domain=asleep.localhost", 404, "TENANT_NOT_FOUND").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn ask_answers_400_validation_error_for_a_missing_empty_or_oversized_domain() {
    let long = format!("?domain={}.localhost", "a".repeat(260));
    for q in ["", "?domain=", "?other=acme.localhost", long.as_str()] {
        assert_ask_problem(q, 400, "VALIDATION_ERROR").await;
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn ask_ignores_the_host_header() {
    // A valid tenant Host does not make an invalid query domain pass.
    let res = ask("?domain=ghost.localhost", "acme.localhost").await;
    assert_eq!(res.status().as_u16(), 404);
}
