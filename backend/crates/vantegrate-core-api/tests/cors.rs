//! CORS for the public routes (ADR-0001 D69) through a tiny router (no database): exact headers of
//! an allowed origin, a refused origin, preflights, and the layer being absent without origins.

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use axum::response::Response;
use axum::routing::{get, post};
use tower::ServiceExt;
use vantegrate_core_api::cors;

const ALLOWED: &str = "https://braviktools.vantegrateos.com";

fn public() -> Router {
    Router::new()
        .route("/api/products", get(|| async { "ok" }))
        .route("/api/chat/send", post(|| async { "sent" }))
}

fn app(origins: &[&str]) -> Router {
    let origins: Vec<String> = origins.iter().map(|o| o.to_string()).collect();
    cors::apply(public(), &origins).route("/api/v1/auth/me", get(|| async { "private" }))
}

async fn call(
    app: Router,
    method: Method,
    path: &str,
    origin: Option<&str>,
    preflight: bool,
) -> Response {
    let mut b = Request::builder().method(method).uri(path);
    if let Some(o) = origin {
        b = b.header(header::ORIGIN, o);
    }
    if preflight {
        b = b
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
            .header(
                header::ACCESS_CONTROL_REQUEST_HEADERS,
                "content-type,idempotency-key",
            );
    }
    app.oneshot(b.body(Body::empty()).unwrap()).await.unwrap()
}

fn h(r: &Response, name: impl header::AsHeaderName) -> Option<&str> {
    r.headers().get(name).and_then(|v| v.to_str().ok())
}

#[tokio::test]
async fn an_allowed_origin_is_reflected_without_credentials() {
    let r = call(
        app(&[ALLOWED]),
        Method::GET,
        "/api/products",
        Some(ALLOWED),
        false,
    )
    .await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(h(&r, header::ACCESS_CONTROL_ALLOW_ORIGIN), Some(ALLOWED));
    assert!(h(&r, header::ACCESS_CONTROL_ALLOW_CREDENTIALS).is_none());
    assert!(
        h(&r, header::VARY)
            .unwrap()
            .to_ascii_lowercase()
            .contains("origin")
    );
    assert_eq!(
        h(&r, header::ACCESS_CONTROL_EXPOSE_HEADERS),
        Some("retry-after")
    );
}

#[tokio::test]
async fn an_allowed_preflight_is_204_with_only_the_needed_methods_and_headers() {
    let r = call(
        app(&[ALLOWED]),
        Method::OPTIONS,
        "/api/chat/send",
        Some(ALLOWED),
        true,
    )
    .await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    assert_eq!(h(&r, header::ACCESS_CONTROL_ALLOW_ORIGIN), Some(ALLOWED));
    assert_eq!(
        h(&r, header::ACCESS_CONTROL_ALLOW_METHODS),
        Some("GET,POST,OPTIONS")
    );
    assert_eq!(
        h(&r, header::ACCESS_CONTROL_ALLOW_HEADERS),
        Some("content-type,idempotency-key")
    );
    assert_eq!(h(&r, header::ACCESS_CONTROL_MAX_AGE), Some("600"));
    assert!(h(&r, header::ACCESS_CONTROL_ALLOW_CREDENTIALS).is_none());
    assert!(
        h(&r, header::VARY)
            .unwrap()
            .to_ascii_lowercase()
            .contains("origin")
    );
}

#[tokio::test]
async fn another_origin_gets_no_cors_headers_and_a_refused_preflight() {
    let other = "https://evil.example";
    let r = call(
        app(&[ALLOWED]),
        Method::GET,
        "/api/products",
        Some(other),
        false,
    )
    .await;
    assert_eq!(r.status(), StatusCode::OK);
    assert!(h(&r, header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());
    let r = call(
        app(&[ALLOWED]),
        Method::OPTIONS,
        "/api/chat/send",
        Some(other),
        true,
    )
    .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    assert!(h(&r, header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());
    assert!(h(&r, header::ACCESS_CONTROL_ALLOW_METHODS).is_none());
    // A preflight without an Origin is not allowed either.
    let r = call(
        app(&[ALLOWED]),
        Method::OPTIONS,
        "/api/chat/send",
        None,
        true,
    )
    .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn routes_outside_the_public_router_never_get_cors_headers() {
    let r = call(
        app(&[ALLOWED]),
        Method::GET,
        "/api/v1/auth/me",
        Some(ALLOWED),
        false,
    )
    .await;
    assert_eq!(r.status(), StatusCode::OK);
    assert!(h(&r, header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());
    let r = call(
        app(&[ALLOWED]),
        Method::OPTIONS,
        "/api/v1/auth/me",
        Some(ALLOWED),
        true,
    )
    .await;
    assert!(h(&r, header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());
    assert_ne!(r.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn without_origins_nothing_changes() {
    let r = call(app(&[]), Method::GET, "/api/products", Some(ALLOWED), false).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert!(h(&r, header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());
    assert!(h(&r, header::VARY).is_none());
    let r = call(
        app(&[]),
        Method::OPTIONS,
        "/api/chat/send",
        Some(ALLOWED),
        true,
    )
    .await;
    assert_eq!(r.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert!(h(&r, header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());
}
