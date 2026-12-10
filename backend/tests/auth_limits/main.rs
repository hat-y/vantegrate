//! Login and refresh rate limiting (S18, ADR-0001 D15) and register without `setup:manage` (D16) against a
//! SECOND Rust server started by `scripts/contracts/run-rust.sh` with the default limits
//! (10 attempts/min per IP, 5 failures/15 min per email+tenant) and `TRUSTED_PROXIES=127.0.0.1`.
//! The main server runs with the limits effectively off, so the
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
const REFRESH_IP_MAX_ATTEMPTS: usize = 30;
const REFRESH_IP_WINDOW_SECS: u64 = 60;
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

/// Non-admin fixture user of `tenants/*/tenant.toml` (no `setup:manage`).
const AGENT_EMAIL: &str = "agent@example.test";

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
async fn register_is_denied_without_setup_manage_even_with_a_valid_login() {
    // The fixture agent has no `setup:manage` (the fixture admin does): default deny (D16).
    let ip = fresh_ip();
    let session = login(ACME, AGENT_EMAIL, &contract_password(), &ip).await;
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

/// Fires `n` logins at once (one task each), the i-th with `ip(i)` as its client address.
async fn parallel_logins(
    n: usize,
    host: &'static str,
    email: String,
    password: &'static str,
    ip: impl Fn(usize) -> String,
) -> Vec<Res> {
    let tasks: Vec<_> = (0..n)
        .map(|i| {
            let (email, ip) = (email.clone(), ip(i));
            tokio::spawn(async move { login(host, &email, password, &ip).await })
        })
        .collect();
    let mut out = Vec::new();
    for t in tasks {
        out.push(t.await.expect("task"));
    }
    out
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn parallel_wrong_password_logins_for_one_email_cannot_exceed_the_failure_budget() {
    // 30 simultaneous attempts, each from its own client IP, so only the email+tenant limit can
    // stop them: the check must reserve the slot before the (slow) password verification.
    let email = unique_email("acct-parallel");
    let results = parallel_logins(30, ACME, email.clone(), WRONG_PASSWORD, |_| fresh_ip()).await;
    let unauthorized = results.iter().filter(|r| r.status == 401).count();
    assert!(
        unauthorized <= EMAIL_MAX_FAILURES,
        "{unauthorized} wrong-password attempts got through, budget is {EMAIL_MAX_FAILURES}"
    );
    for r in results.iter().filter(|r| r.status != 401) {
        assert_limited(r, EMAIL_WINDOW_SECS);
    }
    assert_eq!(
        unauthorized, EMAIL_MAX_FAILURES,
        "exactly the budget is spent"
    );
    let after = login(ACME, &email, WRONG_PASSWORD, &fresh_ip()).await;
    assert_limited(&after, EMAIL_WINDOW_SECS);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn parallel_logins_from_one_ip_cannot_exceed_the_ip_budget() {
    let ip = fresh_ip();
    let tasks: Vec<_> = (0..30)
        .map(|_| {
            let (email, ip) = (unique_email("ip-parallel"), ip.clone());
            tokio::spawn(async move { login(ACME, &email, WRONG_PASSWORD, &ip).await })
        })
        .collect();
    let mut unauthorized = 0;
    for t in tasks {
        let r = t.await.expect("task");
        if r.status == 401 {
            unauthorized += 1;
        } else {
            assert_limited(&r, IP_WINDOW_SECS);
        }
    }
    assert_eq!(unauthorized, IP_MAX_ATTEMPTS);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn oversized_login_fields_are_400_before_they_reach_the_account_limiter() {
    // A 300-byte email is refused by validation and never becomes a limiter key: more than the
    // failure budget of such attempts still answers 400, never 429.
    let long_email = format!("{}@example.test", "a".repeat(300));
    for i in 0..=EMAIL_MAX_FAILURES + 1 {
        let res = login(ACME, &long_email, WRONG_PASSWORD, &fresh_ip()).await;
        assert_eq!(res.status, 400, "attempt {i}: {}", res.body);
        assert_eq!(res.body["code"], "VALIDATION_ERROR");
        assert_eq!(res.body["errors"][0]["pointer"], "/email");
    }
    let long_password = "p".repeat(1025);
    let res = login(
        ACME,
        &unique_email("long-pass"),
        &long_password,
        &fresh_ip(),
    )
    .await;
    assert_eq!(res.status, 400, "{}", res.body);
    assert_eq!(res.body["errors"][0]["pointer"], "/password");
}

async fn refresh(ip: &str, token: &str) -> Res {
    post(
        ACME,
        "/api/v1/auth/refresh",
        json!({ "refreshToken": token }),
        &from_ip(ip),
    )
    .await
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn the_31st_refresh_from_one_ip_in_a_minute_is_429_with_retry_after() {
    let ip = fresh_ip();
    for i in 0..REFRESH_IP_MAX_ATTEMPTS {
        // An unknown token: 401 each time, it still spends the per-IP refresh budget.
        let res = refresh(&ip, "not-a-real-refresh-token").await;
        assert_eq!(res.status, 401, "attempt {i}: {}", res.body);
    }
    let blocked = refresh(&ip, "not-a-real-refresh-token").await;
    assert_limited(&blocked, REFRESH_IP_WINDOW_SECS);
    // Another client is not affected...
    let other = refresh(&fresh_ip(), "not-a-real-refresh-token").await;
    assert_eq!(other.status, 401, "{}", other.body);
    // ...and the refresh budget is separate from the login budget of the same IP.
    let login_same_ip = login(ACME, &unique_email("refresh-vs-login"), WRONG_PASSWORD, &ip).await;
    assert_eq!(login_same_ip.status, 401, "{}", login_same_ip.body);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn a_valid_refresh_token_is_refused_too_while_the_ip_is_over_its_refresh_budget() {
    let ip = fresh_ip();
    let session = login(ACME, &contract_email(), &contract_password(), &fresh_ip()).await;
    assert_eq!(session.status, 200, "{}", session.body);
    let token = session.body["refreshToken"].as_str().unwrap().to_string();
    for _ in 0..REFRESH_IP_MAX_ATTEMPTS {
        assert_eq!(refresh(&ip, "garbage").await.status, 401);
    }
    let blocked = refresh(&ip, &token).await;
    assert_limited(&blocked, REFRESH_IP_WINDOW_SECS);
    // The token was not consumed by the refused call: another client can still rotate it.
    let ok = refresh(&fresh_ip(), &token).await;
    assert_eq!(ok.status, 200, "{}", ok.body);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn non_ascii_emails_are_400_and_never_share_or_spend_the_ascii_budget() {
    // T21: `admİn@` (U+0130) used to get its own limiter bucket while Postgres matched it to
    // `admin@`. It is now refused by validation, so it can never multiply the 5-failure budget.
    let base = unique_email("canon-limit");
    let lookalike = base.replacen('a', "\u{0130}", 1);
    for i in 0..=EMAIL_MAX_FAILURES + 1 {
        let res = login(ACME, &lookalike, WRONG_PASSWORD, &fresh_ip()).await;
        assert_eq!(res.status, 400, "attempt {i}: {}", res.body);
        assert_eq!(res.body["errors"][0]["pointer"], "/email");
    }
    // The ASCII form still has its whole budget; mixed case shares it with lowercase.
    let mixed = base.to_uppercase();
    for i in 0..EMAIL_MAX_FAILURES {
        let e = if i % 2 == 0 { &base } else { &mixed };
        assert_eq!(
            login(ACME, e, WRONG_PASSWORD, &fresh_ip()).await.status,
            401,
            "failure {i}"
        );
    }
    assert_limited(
        &login(ACME, &base, WRONG_PASSWORD, &fresh_ip()).await,
        EMAIL_WINDOW_SECS,
    );
    assert_limited(
        &login(ACME, &mixed, WRONG_PASSWORD, &fresh_ip()).await,
        EMAIL_WINDOW_SECS,
    );
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn change_password_shares_the_login_budgets_and_answers_429_with_retry_after() {
    // A user of its own (registered by the fixture admin), so no other test loses its budget.
    let ip = fresh_ip();
    let admin = login(ACME, &contract_email(), &contract_password(), &ip).await;
    assert_eq!(admin.status, 200, "{}", admin.body);
    let who = unique_email("pwd-limit");
    let created = post(
        ACME,
        "/api/v1/auth/register",
        json!({ "email": who, "password": "Registered-Pass-1!", "displayName": "Limit" }),
        &[
            (
                "authorization",
                format!("Bearer {}", admin.body["accessToken"].as_str().unwrap()),
            ),
            ("x-forwarded-for", fresh_ip()),
        ],
    )
    .await;
    assert_eq!(created.status, 201, "{}", created.body);
    let session = login(ACME, &who, "Registered-Pass-1!", &fresh_ip()).await;
    assert_eq!(session.status, 200, "{}", session.body);
    let token = session.body["accessToken"].as_str().unwrap().to_string();
    let change = |current: &'static str| {
        let token = token.clone();
        let ip = fresh_ip();
        async move {
            post(
                ACME,
                "/api/v1/auth/password",
                json!({ "currentPassword": current, "newPassword": "Another-Strong-Pass-9!" }),
                &[
                    ("authorization", format!("Bearer {token}")),
                    ("x-forwarded-for", ip),
                ],
            )
            .await
        }
    };
    for i in 0..EMAIL_MAX_FAILURES {
        let res = change(WRONG_PASSWORD).await;
        assert_eq!(res.status, 401, "failure {i}: {}", res.body);
    }
    // The email+tenant budget is the login one: now even the right current password is refused.
    let blocked = change("Registered-Pass-1!").await;
    assert_limited(&blocked, EMAIL_WINDOW_SECS);
    let login_blocked = login(ACME, &who, "Registered-Pass-1!", &fresh_ip()).await;
    assert_limited(&login_blocked, EMAIL_WINDOW_SECS);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn change_password_spends_the_per_ip_login_budget() {
    let session = login(ACME, AGENT_EMAIL, &contract_password(), &fresh_ip()).await;
    assert_eq!(session.status, 200, "{}", session.body);
    let token = session.body["accessToken"].as_str().unwrap().to_string();
    let ip = fresh_ip();
    for i in 0..IP_MAX_ATTEMPTS {
        // Short new password: a 400 that never touches the email budget, only the IP's.
        let res = post(
            ACME,
            "/api/v1/auth/password",
            json!({ "currentPassword": "x", "newPassword": "short" }),
            &[
                ("authorization", format!("Bearer {token}")),
                ("x-forwarded-for", ip.clone()),
            ],
        )
        .await;
        assert_eq!(res.status, 400, "attempt {i}: {}", res.body);
    }
    let blocked = post(
        ACME,
        "/api/v1/auth/password",
        json!({ "currentPassword": "x", "newPassword": "short" }),
        &[
            ("authorization", format!("Bearer {token}")),
            ("x-forwarded-for", ip.clone()),
        ],
    )
    .await;
    assert_limited(&blocked, IP_WINDOW_SECS);
    // Login shares the same bucket.
    assert_limited(
        &login(ACME, AGENT_EMAIL, &contract_password(), &ip).await,
        IP_WINDOW_SECS,
    );
}
