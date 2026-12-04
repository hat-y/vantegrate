//! Login rate limiting (S18, ADR-0001 D15) and the register default-deny (D16) against a
//! SECOND Rust server started by `scripts/contracts/run-rust.sh` with the default limits
//! (10 attempts/min per IP, 5 failures/15 min per email+tenant), `TRUSTED_PROXIES=127.0.0.1` and
//! no `REGISTER_ADMIN_EMAILS`. The main server runs with the limits effectively off, so the
//! other suites (which log in dozens of times from one address) are not throttled.
//!
//! Every test picks its own client IP through `X-Forwarded-For` (the test client is a trusted
//! proxy for this server), so tests never share a per-IP window and can run in parallel.
//! Needs `LIMITS_BASE_URL`, `CONTRACT_USERNAME` and `CONTRACT_PASSWORD`.

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

const ACME: &str = "acme.localhost";
const GLOBEX: &str = "globex.localhost";
const IP_MAX_ATTEMPTS: usize = 10;
const IP_WINDOW_SECS: u64 = 60;
const EMAIL_MAX_FAILURES: usize = 5;
const EMAIL_WINDOW_SECS: u64 = 15 * 60;
const WRONG_PASSWORD: &str = "definitely-not-the-password";

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

struct Res {
    status: StatusCode,
    content_type: String,
    retry_after: Option<String>,
    body: Value,
}

async fn post(host: &str, path: &str, body: Value, headers: &[(&str, String)]) -> Res {
    let mut b = reqwest::Client::new()
        .request(
            Method::POST,
            format!("{}{path}", env("LIMITS_BASE_URL").trim_end_matches('/')),
        )
        .header("host", host)
        .json(&body);
    for (k, v) in headers {
        b = b.header(*k, v);
    }
    let res = b.send().await.expect("request");
    let header = |name: &str| {
        res.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let (status, content_type, retry_after) = (
        res.status(),
        header("content-type").unwrap_or_default(),
        header("retry-after"),
    );
    let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    Res {
        status,
        content_type,
        retry_after,
        body,
    }
}

/// An address nobody else in this run uses (a test-local rate-limit bucket).
fn fresh_ip() -> String {
    let b = Uuid::now_v7().into_bytes();
    format!("10.{}.{}.{}", b[13], b[14], b[15])
}

fn from_ip(ip: &str) -> Vec<(&'static str, String)> {
    vec![("x-forwarded-for", ip.to_string())]
}

async fn login(host: &str, email: &str, password: &str, ip: &str) -> Res {
    post(
        host,
        "/api/v1/auth/login",
        json!({ "email": email, "password": password }),
        &from_ip(ip),
    )
    .await
}

fn contract_email() -> String {
    env("CONTRACT_USERNAME")
}

fn contract_password() -> String {
    env("CONTRACT_PASSWORD")
}

fn unique_email(prefix: &str) -> String {
    format!("{prefix}-{}@example.test", Uuid::now_v7().simple())
}

fn assert_limited(res: &Res, max_retry_secs: u64) {
    assert_eq!(res.status, 429, "{}", res.body);
    assert!(
        res.content_type.starts_with("application/problem+json"),
        "content-type: {}",
        res.content_type
    );
    assert_eq!(res.body["code"], "RATE_LIMITED", "{}", res.body);
    assert_eq!(res.body["status"], 429);
    let secs: u64 = res
        .retry_after
        .as_deref()
        .expect("Retry-After header")
        .parse()
        .expect("Retry-After is whole seconds");
    assert!(
        (1..=max_retry_secs).contains(&secs),
        "Retry-After {secs} not in 1..={max_retry_secs}"
    );
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn the_eleventh_login_attempt_from_one_ip_in_a_minute_is_429_with_retry_after() {
    let ip = fresh_ip();
    for i in 0..IP_MAX_ATTEMPTS {
        // A different unknown email each time: only the per-IP budget is being spent.
        let res = login(ACME, &unique_email("ip-limit"), WRONG_PASSWORD, &ip).await;
        assert_eq!(res.status, 401, "attempt {i}: {}", res.body);
    }
    let blocked = login(ACME, &unique_email("ip-limit"), WRONG_PASSWORD, &ip).await;
    assert_limited(&blocked, IP_WINDOW_SECS);
    // Even the right password is refused while the IP is over budget, on any tenant...
    let right = login(ACME, &contract_email(), &contract_password(), &ip).await;
    assert_limited(&right, IP_WINDOW_SECS);
    // ...and another client is not affected.
    let other = login(ACME, &unique_email("ip-other"), WRONG_PASSWORD, &fresh_ip()).await;
    assert_eq!(other.status, 401, "{}", other.body);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn successful_logins_count_against_the_ip_and_do_not_reset_its_window() {
    let ip = fresh_ip();
    for i in 0..IP_MAX_ATTEMPTS {
        let res = login(ACME, &contract_email(), &contract_password(), &ip).await;
        assert_eq!(res.status, 200, "attempt {i}: {}", res.body);
    }
    let blocked = login(ACME, &contract_email(), &contract_password(), &ip).await;
    assert_limited(&blocked, IP_WINDOW_SECS);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn the_sixth_attempt_after_five_failures_is_429_per_email_and_tenant() {
    // Unknown emails are limited exactly like real ones (no enumeration through the limiter).
    let email = unique_email("acct-limit");
    for i in 0..EMAIL_MAX_FAILURES {
        let res = login(ACME, &email, WRONG_PASSWORD, &fresh_ip()).await;
        assert_eq!(res.status, 401, "failure {i}: {}", res.body);
    }
    let blocked = login(ACME, &email, WRONG_PASSWORD, &fresh_ip()).await;
    assert_limited(&blocked, EMAIL_WINDOW_SECS);
    // Case-insensitive, like the email itself (D6).
    let upper = login(ACME, &email.to_uppercase(), WRONG_PASSWORD, &fresh_ip()).await;
    assert_limited(&upper, EMAIL_WINDOW_SECS);
    // Another tenant and another email have their own budget.
    assert_eq!(
        login(GLOBEX, &email, WRONG_PASSWORD, &fresh_ip())
            .await
            .status,
        401
    );
    let other = unique_email("acct-limit-other");
    assert_eq!(
        login(ACME, &other, WRONG_PASSWORD, &fresh_ip())
            .await
            .status,
        401
    );
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn a_locked_account_refuses_even_the_correct_password() {
    // GLOBEX is used only by this test for the contract user's failures.
    for _ in 0..EMAIL_MAX_FAILURES {
        let res = login(GLOBEX, &contract_email(), WRONG_PASSWORD, &fresh_ip()).await;
        assert_eq!(res.status, 401, "{}", res.body);
    }
    let right = login(GLOBEX, &contract_email(), &contract_password(), &fresh_ip()).await;
    assert_limited(&right, EMAIL_WINDOW_SECS);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn a_successful_login_clears_the_email_failure_counter() {
    // Four failures, a success, four more failures: without the reset the 6th attempt overall
    // would already be refused.
    let (email, password) = (contract_email(), contract_password());
    for _ in 0..EMAIL_MAX_FAILURES - 1 {
        assert_eq!(
            login(ACME, &email, WRONG_PASSWORD, &fresh_ip())
                .await
                .status,
            401
        );
    }
    assert_eq!(
        login(ACME, &email, &password, &fresh_ip()).await.status,
        200
    );
    for i in 0..EMAIL_MAX_FAILURES - 1 {
        let res = login(ACME, &email, WRONG_PASSWORD, &fresh_ip()).await;
        assert_eq!(
            res.status, 401,
            "failure {i} after the success: {}",
            res.body
        );
    }
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn behind_a_trusted_proxy_the_rightmost_untrusted_forwarded_address_is_the_client() {
    // The proxy (this client, 127.0.0.1) appends the real client as the last entry; whatever a
    // caller put in front of it is attacker-controlled and must not change the bucket.
    let real = fresh_ip();
    for i in 0..IP_MAX_ATTEMPTS {
        let spoofed = format!("{}, {real}", fresh_ip());
        let res = post(
            ACME,
            "/api/v1/auth/login",
            json!({ "email": unique_email("xff"), "password": WRONG_PASSWORD }),
            &[("x-forwarded-for", spoofed)],
        )
        .await;
        assert_eq!(res.status, 401, "attempt {i}: {}", res.body);
    }
    let rotated_left = format!("{}, {real}", fresh_ip());
    let blocked = post(
        ACME,
        "/api/v1/auth/login",
        json!({ "email": unique_email("xff"), "password": WRONG_PASSWORD }),
        &[("x-forwarded-for", rotated_left)],
    )
    .await;
    assert_limited(&blocked, IP_WINDOW_SECS);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn register_is_denied_by_default_when_no_admin_is_configured() {
    let ip = fresh_ip();
    let session = login(ACME, &contract_email(), &contract_password(), &ip).await;
    assert_eq!(session.status, 200, "{}", session.body);
    let token = session.body["accessToken"].as_str().unwrap();
    let mut headers = from_ip(&ip);
    headers.push(("authorization", format!("Bearer {token}")));
    let email = unique_email("denied-by-default");
    let res = post(
        ACME,
        "/api/v1/auth/register",
        json!({ "email": email, "password": "Whatever-Pass-1!", "displayName": "Nope" }),
        &headers,
    )
    .await;
    assert_eq!(res.status, 403, "{}", res.body);
    assert_eq!(res.body["code"], "FORBIDDEN");
    let attempt = login(ACME, &email, "Whatever-Pass-1!", &fresh_ip()).await;
    assert_eq!(attempt.status, 401, "the user was not created");
}
