//! Abuse limits (D59) on the limits server (`LIMITS_BASE_URL`): per-IP and per-session budgets for
//! sending and reading, 429 with `Retry-After`, nothing stored when refused. `run-rust.sh` starts
//! that server with `WEB_CHAT_SEND_IP_MAX=6 WEB_CHAT_SEND_SESSION_MAX=3 WEB_CHAT_READ_IP_MAX=5
//! WEB_CHAT_READ_SESSION_MAX=3` (60 s window) and this machine as a trusted proxy: each test picks
//! its own client IP through `X-Forwarded-For`, so budgets never overlap.

use super::*;

const SEND_IP_MAX: usize = 6;
const SEND_SESSION_MAX: usize = 3;
const READ_IP_MAX: usize = 5;
const READ_SESSION_MAX: usize = 3;
const WINDOW_SECS: u64 = 60;

fn limits() -> String {
    env("LIMITS_BASE_URL")
}

/// An address nobody else in this run uses.
fn fresh_ip() -> String {
    let b = Uuid::now_v7().into_bytes();
    format!("10.{}.{}.{}", b[13], b[14], b[15])
}

fn from(ip: &str) -> Vec<(&'static str, String)> {
    vec![("x-forwarded-for", ip.to_string())]
}

async fn send_from(ip: &str, session: &str, text: &str) -> Res {
    send_to(&limits(), ACME, &body(session, text), &from(ip)).await
}

async fn read_as(ip: &str, session: &str) -> Res {
    read_from(&limits(), ACME, session, "", &from(ip)).await
}

fn assert_limited(res: &Res) {
    res.assert_problem(429, "RATE_LIMITED");
    let secs: u64 = res
        .retry_after
        .as_deref()
        .expect("Retry-After header")
        .parse()
        .expect("Retry-After is whole seconds");
    assert!(
        (1..=WINDOW_SECS).contains(&secs),
        "Retry-After {secs} not in 1..={WINDOW_SECS}"
    );
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn a_session_over_its_send_budget_gets_429_with_retry_after_and_nothing_is_stored() {
    stub::ensure(); // the bot jobs of the accepted sends need the stand-in n8n
    let s = session();
    // a different client IP each time: only the per-session budget can refuse
    for i in 0..SEND_SESSION_MAX {
        send_from(&fresh_ip(), &s, &format!("SILENT m{i}"))
            .await
            .assert_status(202);
    }
    let conv = web_conversation(ACME, &s).await.unwrap();
    let before = stored(conv).await;
    assert_eq!(before.len(), SEND_SESSION_MAX);

    let res = send_from(&fresh_ip(), &s, "SILENT excedido").await;
    assert_limited(&res);
    assert_eq!(
        stored(conv).await,
        before,
        "the refused message was not stored"
    );
    assert!(!stored(conv).await.iter().any(|m| m.1.contains("excedido")));

    // Another session of the same tenant is unaffected, and so is reading this one.
    send_from(&fresh_ip(), &session(), "SILENT otra sesion")
        .await
        .assert_status(202);
    read_as(&fresh_ip(), &s).await.assert_status(200);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn an_ip_over_its_send_budget_gets_429_whatever_the_session_and_nothing_is_stored() {
    stub::ensure();
    let ip = fresh_ip();
    for _ in 0..SEND_IP_MAX {
        send_from(&ip, &session(), "SILENT uno")
            .await
            .assert_status(202);
    }
    let refused = session();
    let res = send_from(&ip, &refused, "SILENT excedido").await;
    assert_limited(&res);
    assert!(
        conversations(ACME, &refused).await.is_empty(),
        "no conversation was created by the refused send"
    );
    // another address is unaffected
    send_from(&fresh_ip(), &refused, "SILENT ahora si")
        .await
        .assert_status(202);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn invalid_requests_spend_the_ip_budget_too() {
    stub::ensure();
    let ip = fresh_ip();
    for _ in 0..SEND_IP_MAX {
        send_from(&ip, &session(), "")
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    let s = session();
    assert_limited(&send_from(&ip, &s, "SILENT valido").await);
    assert!(conversations(ACME, &s).await.is_empty());
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn reads_are_limited_per_ip_and_per_session_and_never_create_anything() {
    let ip = fresh_ip();
    for _ in 0..READ_IP_MAX {
        read_as(&ip, &session()).await.assert_status(200);
    }
    assert_limited(&read_as(&ip, &session()).await);

    let s = session();
    for _ in 0..READ_SESSION_MAX {
        read_as(&fresh_ip(), &s).await.assert_status(200);
    }
    assert_limited(&read_as(&fresh_ip(), &s).await);
    // polling never creates a conversation, limited or not
    assert!(conversations(ACME, &s).await.is_empty());
    // another session from a fresh address still reads
    read_as(&fresh_ip(), &session()).await.assert_status(200);
}
