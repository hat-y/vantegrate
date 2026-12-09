//! Handlers turn an `OutboundError` into problem+json with `?` (ADR-0001 D42): 503
//! `UPSTREAM_NOT_CONFIGURED`, 502 `UPSTREAM_ERROR` / `UPSTREAM_MALFORMED`, 504 `UPSTREAM_TIMEOUT`.

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use axum::routing::get;
use serde_json::Value;
use tower::ServiceExt;
use vantegrate_core_api::config::Limits;
use vantegrate_core_api::error::ApiError;
use vantegrate_core_api::hardening::harden;
use vantegrate_core_outbound::{OutboundError, Target};

fn failure(which: &str) -> OutboundError {
    match which {
        "not-configured" => OutboundError::NotConfigured(Target::OpenRouter),
        "timeout" => OutboundError::Timeout(Target::N8n),
        "unreachable" => OutboundError::Unreachable(Target::N8n),
        "status" => OutboundError::Status {
            target: Target::OpenRouter,
            status: 500,
        },
        "too-large" => OutboundError::ResponseTooLarge {
            target: Target::N8n,
            limit: 10,
        },
        _ => OutboundError::Malformed {
            target: Target::OpenRouter,
            reason: "no choices",
        },
    }
}

async fn fail(axum::extract::Path(which): axum::extract::Path<String>) -> Result<(), ApiError> {
    Err(failure(&which))?
}

#[tokio::test]
async fn every_outbound_failure_renders_its_status_and_code() {
    let app = harden(
        Router::new().route("/fail/{which}", get(fail)),
        &Limits::default(),
    );
    for (which, status, code) in [
        ("not-configured", 503, "UPSTREAM_NOT_CONFIGURED"),
        ("timeout", 504, "UPSTREAM_TIMEOUT"),
        ("unreachable", 502, "UPSTREAM_ERROR"),
        ("status", 502, "UPSTREAM_ERROR"),
        ("too-large", 502, "UPSTREAM_ERROR"),
        ("malformed", 502, "UPSTREAM_MALFORMED"),
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::get(format!("/fail/{which}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status().as_u16(), status, "{which}");
        assert!(
            res.headers()[header::CONTENT_TYPE]
                .to_str()
                .unwrap()
                .starts_with("application/problem+json")
        );
        let body: Value =
            serde_json::from_slice(&to_bytes(res.into_body(), usize::MAX).await.unwrap()).unwrap();
        assert_eq!(body["code"], code, "{which}");
        assert_eq!(body["status"], status, "{which}");
        assert!(body["detail"].as_str().is_some_and(|d| !d.is_empty()));
    }
}
