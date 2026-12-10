//! The hardening layers around a router, exercised in process (no database): panic -> 500,
//! timeout -> 408, body -> 413, headers -> 431, all as RFC 9457 problem+json. The routes are
//! test-only; the production router has no debug routes.

use std::time::Duration;

use axum::Router;
use axum::body::{Body, Bytes, to_bytes};
use axum::http::{Request, StatusCode, header};
use axum::response::Response;
use axum::routing::{get, post};
use serde_json::Value;
use tower::ServiceExt;
use vantegrate_core_api::config::Limits;
use vantegrate_core_api::hardening::harden;

const LIMITS: Limits = Limits {
    request_timeout: Duration::from_millis(100),
    max_body_bytes: 16,
    max_header_bytes: 256,
};

async fn boom() -> &'static str {
    panic!("secret internal detail: db password is hunter2")
}

async fn slow() -> &'static str {
    tokio::time::sleep(Duration::from_secs(10)).await;
    "too late"
}

fn app() -> Router {
    harden(
        Router::new()
            .route("/ok", get(|| async { "fine" }))
            .route("/boom", get(boom))
            .route("/slow", get(slow))
            .route(
                "/echo",
                post(|body: Bytes| async move { body.len().to_string() }),
            ),
        &LIMITS,
    )
}

async fn send(req: Request<Body>) -> (Response, Vec<u8>) {
    let res = app().oneshot(req).await.unwrap();
    let (parts, body) = res.into_parts();
    let bytes = to_bytes(body, usize::MAX).await.unwrap().to_vec();
    (Response::from_parts(parts, Body::empty()), bytes)
}

/// ADR-0001 D2 shape with `traceId == x-request-id`; returns the parsed body.
fn assert_problem(
    res: &Response,
    body: &[u8],
    status: StatusCode,
    code: &str,
    path: &str,
) -> Value {
    assert_eq!(res.status(), status);
    let ct = res.headers()[header::CONTENT_TYPE].to_str().unwrap();
    assert!(
        ct.starts_with("application/problem+json"),
        "content-type: {ct}"
    );
    let json: Value = serde_json::from_slice(body).expect("problem body is JSON");
    assert_eq!(json["status"], status.as_u16(), "{json}");
    assert_eq!(json["code"], code, "{json}");
    assert_eq!(json["instance"], path, "{json}");
    assert_eq!(
        json["traceId"],
        res.headers()["x-request-id"].to_str().unwrap(),
        "{json}"
    );
    for k in ["type", "title", "detail"] {
        assert!(json[k].is_string(), "{k}: {json}");
    }
    assert!(json["errors"].is_array(), "{json}");
    json
}

#[tokio::test]
async fn a_panicking_handler_is_a_generic_problem_500_and_leaks_nothing() {
    let (res, body) = send(Request::get("/boom").body(Body::empty()).unwrap()).await;
    let json = assert_problem(
        &res,
        &body,
        StatusCode::INTERNAL_SERVER_ERROR,
        "INTERNAL_ERROR",
        "/boom",
    );
    let text = String::from_utf8_lossy(&body);
    assert!(
        !text.contains("hunter2") && !text.contains("secret"),
        "panic payload leaked: {text}"
    );
    assert_eq!(json["detail"], "Error interno del servidor");
}

#[tokio::test]
async fn the_service_keeps_working_after_a_handler_panicked() {
    let app = app();
    let first = app
        .clone()
        .oneshot(Request::get("/boom").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(first.status(), StatusCode::INTERNAL_SERVER_ERROR);
    let second = app
        .oneshot(Request::get("/ok").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(second.status(), StatusCode::OK);
}

#[tokio::test]
async fn a_handler_over_the_deadline_is_problem_408() {
    let started = std::time::Instant::now();
    let (res, body) = send(Request::get("/slow").body(Body::empty()).unwrap()).await;
    assert_problem(
        &res,
        &body,
        StatusCode::REQUEST_TIMEOUT,
        "REQUEST_TIMEOUT",
        "/slow",
    );
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "must not wait for the handler"
    );
}

#[tokio::test]
async fn a_declared_content_length_over_the_limit_is_problem_413() {
    let req = Request::post("/echo")
        .header(header::CONTENT_LENGTH, "17")
        .body(Body::from(vec![b'x'; 17]))
        .unwrap();
    let (res, body) = send(req).await;
    assert_problem(
        &res,
        &body,
        StatusCode::PAYLOAD_TOO_LARGE,
        "PAYLOAD_TOO_LARGE",
        "/echo",
    );
}

#[tokio::test]
async fn a_streamed_body_over_the_limit_without_content_length_is_problem_413() {
    let req = Request::post("/echo")
        .body(Body::from(vec![b'x'; 1000]))
        .unwrap();
    assert!(req.headers().get(header::CONTENT_LENGTH).is_none());
    let (res, body) = send(req).await;
    assert_problem(
        &res,
        &body,
        StatusCode::PAYLOAD_TOO_LARGE,
        "PAYLOAD_TOO_LARGE",
        "/echo",
    );
}

#[tokio::test]
async fn headers_over_the_limit_are_problem_431() {
    let req = Request::get("/ok")
        .header("x-padding", "a".repeat(300))
        .body(Body::empty())
        .unwrap();
    let (res, body) = send(req).await;
    assert_problem(
        &res,
        &body,
        StatusCode::REQUEST_HEADER_FIELDS_TOO_LARGE,
        "REQUEST_HEADER_FIELDS_TOO_LARGE",
        "/ok",
    );
}

#[tokio::test]
async fn requests_within_every_limit_pass_through_untouched() {
    let (res, body) = send(
        Request::get("/ok")
            .header("x-small", "1")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(
        (res.status(), body.as_slice()),
        (StatusCode::OK, b"fine".as_slice())
    );
    assert!(res.headers().contains_key("x-request-id"));

    let req = Request::post("/echo")
        .header(header::CONTENT_LENGTH, "16")
        .body(Body::from(vec![b'x'; 16]))
        .unwrap();
    let (res, body) = send(req).await;
    assert_eq!(
        (res.status(), body.as_slice()),
        (StatusCode::OK, b"16".as_slice())
    );
}

// ---- Arconte process: the one route with a larger body (T39, ADR-0001 D45) ----

fn arconte_app() -> Router {
    use axum::extract::DefaultBodyLimit;
    harden(
        Router::new()
            .route(
                "/api/v1/arconte/process",
                post(|body: Bytes| async move { body.len().to_string() })
                    .layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
            )
            .route(
                "/api/v1/arconte/runs",
                post(|body: Bytes| async move { body.len().to_string() }),
            ),
        &LIMITS,
    )
}

#[tokio::test]
async fn the_arconte_process_route_accepts_a_body_far_above_the_global_limit() {
    // 5000 bytes against a global limit of 16: declared and streamed.
    let body = vec![b'x'; 5000];
    let req = Request::post("/api/v1/arconte/process")
        .header(header::CONTENT_LENGTH, body.len())
        .body(Body::from(body.clone()))
        .unwrap();
    let res = arconte_app().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(to_bytes(res.into_body(), usize::MAX).await.unwrap(), "5000");
}

#[tokio::test]
async fn the_arconte_process_limit_is_16_mib_and_does_not_leak_to_other_routes() {
    // A declared length over 16 MiB is refused before the handler.
    let req = Request::post("/api/v1/arconte/process")
        .header(header::CONTENT_LENGTH, 16 * 1024 * 1024 + 1)
        .body(Body::from("x"))
        .unwrap();
    let res = arconte_app().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);

    // The same size on a sibling Arconte route, and a GET to the process path, keep the global limit.
    for req in [
        Request::post("/api/v1/arconte/runs")
            .header(header::CONTENT_LENGTH, 5000)
            .body(Body::from(vec![b'x'; 5000]))
            .unwrap(),
        Request::post("/api/v1/arconte/process-other")
            .header(header::CONTENT_LENGTH, 5000)
            .body(Body::from(vec![b'x'; 5000]))
            .unwrap(),
        Request::get("/api/v1/arconte/process")
            .header(header::CONTENT_LENGTH, 5000)
            .body(Body::from(vec![b'x'; 5000]))
            .unwrap(),
    ] {
        let res = arconte_app().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }
}
