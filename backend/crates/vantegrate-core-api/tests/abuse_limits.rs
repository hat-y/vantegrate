//! Webhook and VantiOS burst limits through the public limiter, with an injected clock.

use std::cell::Cell;
use std::net::IpAddr;
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use uuid::Uuid;
use vantegrate_core_api::abuse_limit::{AbuseLimiter, AbuseLimits, VantiosAction, Webhook};
use vantegrate_core_api::error::ApiError;

const WINDOW: Duration = Duration::from_secs(60);

fn limiter() -> AbuseLimiter {
    AbuseLimiter::new(AbuseLimits {
        webhook_auth_fail_ip_max: 3,
        webhook_meta_max: 4,
        webhook_email_max: 2,
        vantios_runs_max: 3,
        vantios_uploads_max: 2,
        vantios_voice_max: 1,
        agent_window: Duration::from_secs(60),
        agent_llm_max: 1,
        ..AbuseLimits::default()
    })
}

fn ip(last: u8) -> IpAddr {
    IpAddr::from([192, 0, 2, last])
}

fn refusal() -> ApiError {
    ApiError::unauthorized("invalid webhook signature")
}

/// One Meta delivery: `signature` is `None` for a malformed header, else whether it verifies.
async fn meta(
    l: &AbuseLimiter,
    from: IpAddr,
    signature: Option<bool>,
    now: Instant,
    lookups: &Cell<u32>,
) -> Result<(), ApiError> {
    l.authenticate(
        Webhook::Meta,
        from,
        now,
        signature.is_some(),
        refusal(),
        async {
            lookups.set(lookups.get() + 1);
            Ok((signature == Some(true)).then_some(()))
        },
    )
    .await
}

fn refused(r: Result<(), ApiError>) -> (StatusCode, Option<u64>) {
    let e = r.unwrap_err();
    (e.status, e.retry_after)
}

#[tokio::test]
async fn failures_past_the_budget_answer_429_until_the_window_ends() {
    let (l, t0, n) = (limiter(), Instant::now(), Cell::new(0));
    for i in 0..3 {
        let got = refused(meta(&l, ip(1), Some(false), t0, &n).await);
        assert_eq!(got, (StatusCode::UNAUTHORIZED, None), "{i}");
    }
    let later = t0 + Duration::from_secs(20);
    let got = refused(meta(&l, ip(1), Some(false), later, &n).await);
    assert_eq!(got, (StatusCode::TOO_MANY_REQUESTS, Some(40)));
    let other = refused(meta(&l, ip(2), Some(false), later, &n).await);
    assert_eq!(other.0, StatusCode::UNAUTHORIZED, "another address");
    let fresh = refused(meta(&l, ip(1), Some(false), t0 + WINDOW, &n).await);
    assert_eq!(fresh.0, StatusCode::UNAUTHORIZED, "a new window");
}

#[tokio::test]
async fn a_valid_signature_is_accepted_after_a_flood_from_the_same_address() {
    let (l, t0, n) = (limiter(), Instant::now(), Cell::new(0));
    for _ in 0..50 {
        assert!(meta(&l, ip(1), Some(false), t0, &n).await.is_err());
    }
    assert!(meta(&l, ip(1), Some(true), t0, &n).await.is_ok());
}

#[tokio::test]
async fn a_valid_signature_never_waits_for_the_verifications_of_a_flood() {
    let (l, t0, n) = (std::sync::Arc::new(limiter()), Instant::now(), Cell::new(0));
    for _ in 0..3 {
        assert!(meta(&l, ip(1), Some(false), t0, &n).await.is_err());
    }
    let started = std::sync::Arc::new(tokio::sync::Semaphore::new(0));
    for _ in 0..20 {
        let (l, started) = (l.clone(), started.clone());
        tokio::spawn(async move {
            l.authenticate::<()>(Webhook::Meta, ip(1), t0, true, refusal(), async {
                started.add_permits(1);
                std::future::pending().await
            })
            .await
        });
    }
    let stuck = tokio::time::timeout(Duration::from_secs(2), started.acquire_many(20)).await;
    assert!(stuck.is_ok(), "every verification starts at once");
    let valid =
        tokio::time::timeout(Duration::from_secs(2), meta(&l, ip(1), Some(true), t0, &n)).await;
    assert!(valid.expect("it waited behind the flood").is_ok());
}

#[tokio::test]
async fn a_malformed_signature_is_counted_without_any_lookup() {
    let (l, t0, n) = (limiter(), Instant::now(), Cell::new(0));
    for _ in 0..3 {
        let got = refused(meta(&l, ip(1), None, t0, &n).await);
        assert_eq!(got.0, StatusCode::UNAUTHORIZED);
    }
    let got = refused(meta(&l, ip(1), None, t0, &n).await);
    assert_eq!(got, (StatusCode::TOO_MANY_REQUESTS, Some(60)));
    assert_eq!(n.get(), 0);
}

#[tokio::test]
async fn a_server_error_while_verifying_is_not_a_failed_authentication() {
    let (l, t0, n) = (limiter(), Instant::now(), Cell::new(0));
    for _ in 0..10 {
        let got: Result<(), ApiError> = l
            .authenticate(Webhook::Meta, ip(1), t0, true, refusal(), async {
                Err(ApiError::from_status(StatusCode::INTERNAL_SERVER_ERROR))
            })
            .await;
        assert_eq!(got.unwrap_err().status, StatusCode::INTERNAL_SERVER_ERROR);
    }
    let got = refused(meta(&l, ip(1), Some(false), t0, &n).await);
    assert_eq!(got.0, StatusCode::UNAUTHORIZED);
}

#[test]
fn the_two_webhooks_have_their_own_failure_budgets() {
    let (l, t0) = (limiter(), Instant::now());
    for _ in 0..3 {
        l.failure(Webhook::Meta, ip(1), t0).unwrap();
    }
    assert!(l.failure(Webhook::Meta, ip(1), t0).is_err());
    assert!(l.failure(Webhook::Email, ip(1), t0).is_ok());
}

#[test]
fn authenticated_traffic_has_its_own_ceiling_that_failures_do_not_spend() {
    let (l, t0) = (limiter(), Instant::now());
    for _ in 0..20 {
        l.failure(Webhook::Meta, ip(1), t0).ok();
        l.failure(Webhook::Email, ip(1), t0).ok();
    }
    for i in 0..4 {
        assert!(l.accept_meta("acme", t0).is_ok(), "{i}");
    }
    let got = refused(l.accept_meta("acme", t0 + Duration::from_secs(10)));
    assert_eq!(got, (StatusCode::TOO_MANY_REQUESTS, Some(50)));
    assert!(l.accept_meta("globex", t0).is_ok(), "per tenant");
    assert!(l.accept_meta("acme", t0 + WINDOW).is_ok());
    for i in 0..2 {
        assert!(l.accept_email(ip(1), t0).is_ok(), "{i}");
    }
    assert!(l.accept_email(ip(1), t0).is_err());
    assert!(l.accept_email(ip(2), t0).is_ok());
}

#[test]
fn vantios_bursts_are_per_action_person_and_tenant() {
    let (l, t0) = (limiter(), Instant::now());
    let (tenant, other_tenant) = (Uuid::now_v7(), Uuid::now_v7());
    let (ana, beto) = (Uuid::now_v7(), Uuid::now_v7());
    for (action, max) in [
        (VantiosAction::Run, 3),
        (VantiosAction::Upload, 2),
        (VantiosAction::Voice, 1),
    ] {
        for i in 0..max {
            assert!(l.vantios(action, tenant, ana, t0).is_ok(), "{action:?} {i}");
        }
        let e = l
            .vantios(action, tenant, ana, t0 + Duration::from_secs(45))
            .unwrap_err();
        assert_eq!(
            (e.status, e.code, e.retry_after),
            (StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED", Some(15))
        );
        assert_eq!(
            e.detail,
            "Hiciste muchos pedidos seguidos a VantiOS. Probá de nuevo en 15 segundos."
        );
        assert!(l.vantios(action, tenant, beto, t0).is_ok(), "other person");
        assert!(
            l.vantios(action, other_tenant, ana, t0).is_ok(),
            "other tenant"
        );
        assert!(l.vantios(action, tenant, ana, t0 + WINDOW).is_ok(), "reset");
    }
}
