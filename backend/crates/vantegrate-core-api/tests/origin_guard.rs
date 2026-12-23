//! The cross-origin guard of writes, over a tiny router (no database).

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use axum::middleware::from_fn;
use axum::routing::any;
use tower::ServiceExt;
use vantegrate_core_api::origin_guard;

const HOST: &str = "acme.my.example.com";
const SESSION: (&str, &str) = ("cookie", "theme=dark; vantegrate_session=tok");

fn app() -> Router {
    Router::new()
        .route("/api/v1/x", any(|| async { "ok" }))
        .route("/api/chat/send", any(|| async { "ok" }))
        .route("/api/v1/auth/login", any(|| async { "ok" }))
        .route("/webhooks/meta/{tenant}", any(|| async { "ok" }))
        .route("/api/v1/webhooks/inbound-email", any(|| async { "ok" }))
        .layer(from_fn(origin_guard::guard))
}

async fn status(method: Method, path: &str, headers: &[(&str, &str)]) -> StatusCode {
    let mut b = Request::builder()
        .method(method)
        .uri(path)
        .header("host", HOST);
    for (name, value) in headers {
        b = b.header(*name, *value);
    }
    app()
        .oneshot(b.body(Body::empty()).unwrap())
        .await
        .unwrap()
        .status()
}

async fn post(extra: &[(&str, &str)]) -> StatusCode {
    let mut headers = vec![SESSION];
    headers.extend_from_slice(extra);
    status(Method::POST, "/api/v1/x", &headers).await
}

#[tokio::test]
async fn sec_fetch_site_decides_when_the_browser_sends_it() {
    for ok in ["same-origin", "none", "Same-Origin"] {
        // A foreign Origin does not override the browser's own verdict.
        let got = post(&[("sec-fetch-site", ok), ("origin", "https://evil.test")]).await;
        assert_eq!(got, StatusCode::OK, "{ok}");
    }
    for foreign in ["same-site", "cross-site", "something-new"] {
        let own = format!("https://{HOST}");
        let got = post(&[("sec-fetch-site", foreign), ("origin", &own)]).await;
        assert_eq!(got, StatusCode::FORBIDDEN, "{foreign}");
    }
}

#[tokio::test]
async fn without_it_origin_then_referer_are_compared_with_the_host() {
    let cases: &[(&str, &str, StatusCode)] = &[
        ("origin", "https://acme.my.example.com", StatusCode::OK),
        ("origin", "https://ACME.my.example.com:443", StatusCode::OK),
        ("origin", "http://acme.my.example.com:80", StatusCode::OK),
        (
            "origin",
            "https://globex.my.example.com",
            StatusCode::FORBIDDEN,
        ),
        (
            "origin",
            "https://acme.my.example.com:8443",
            StatusCode::FORBIDDEN,
        ),
        (
            "origin",
            "https://acme.my.example.com.evil.test",
            StatusCode::FORBIDDEN,
        ),
        (
            "origin",
            "https://acme.my.example.com@evil.test",
            StatusCode::FORBIDDEN,
        ),
        ("origin", "null", StatusCode::FORBIDDEN),
        (
            "referer",
            "https://acme.my.example.com/setup?x=1",
            StatusCode::OK,
        ),
        (
            "referer",
            "https://evil.test/https://acme.my.example.com",
            StatusCode::FORBIDDEN,
        ),
    ];
    for (name, value, expected) in cases {
        assert_eq!(post(&[(name, value)]).await, *expected, "{name}: {value}");
    }
    // Origin wins over Referer.
    let got = post(&[
        ("origin", "https://evil.test"),
        ("referer", "https://acme.my.example.com/"),
    ])
    .await;
    assert_eq!(got, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn every_write_method_is_guarded_and_reads_are_not() {
    let headers = [SESSION, ("sec-fetch-site", "cross-site")];
    for method in [Method::POST, Method::PUT, Method::PATCH, Method::DELETE] {
        let got = status(method.clone(), "/api/v1/x", &headers).await;
        assert_eq!(got, StatusCode::FORBIDDEN, "{method}");
    }
    for method in [Method::GET, Method::HEAD, Method::OPTIONS] {
        let got = status(method.clone(), "/api/v1/x", &headers).await;
        assert_eq!(got, StatusCode::OK, "{method}");
    }
}

#[tokio::test]
async fn a_foreign_write_is_refused_with_or_without_a_session() {
    let cross = ("sec-fetch-site", "cross-site");
    // A cross-site form carries no Lax cookie: without this, it could sign the person into an
    // account of the attacker.
    let evil = ("origin", "https://evil.test");
    let login = "/api/v1/auth/login";
    for headers in [vec![cross, evil], vec![evil], vec![cross]] {
        let got = status(Method::POST, login, &headers).await;
        assert_eq!(got, StatusCode::FORBIDDEN, "{headers:?}");
    }
    let own = [("sec-fetch-site", "same-origin")];
    assert_eq!(status(Method::POST, login, &own).await, StatusCode::OK);
    for cookie in ["theme=dark", "vantegrate_session=", "vantegrate_refresh=r"] {
        let got = status(Method::POST, "/api/v1/x", &[("cookie", cookie), cross]).await;
        assert_eq!(got, StatusCode::FORBIDDEN, "{cookie}");
    }
}

#[tokio::test]
async fn servers_and_bearer_clients_are_not_browsers_to_guard() {
    let cross = ("sec-fetch-site", "cross-site");
    // No browser evidence: servers and the web BFF, which forward only the cookie.
    assert_eq!(post(&[]).await, StatusCode::OK);
    let login = status(Method::POST, "/api/v1/auth/login", &[]).await;
    assert_eq!(login, StatusCode::OK);
    // A bearer (n8n, API clients): another site cannot send one without a CORS preflight.
    let got = post(&[cross, ("authorization", "Bearer t")]).await;
    assert_eq!(got, StatusCode::OK);
    // Webhooks carry their own signature and never read the session.
    for hook in ["/webhooks/meta/acme", "/api/v1/webhooks/inbound-email"] {
        let got = status(Method::POST, hook, &[cross]).await;
        assert_eq!(got, StatusCode::OK, "{hook}");
    }
}

#[tokio::test]
async fn the_public_web_chat_stays_cross_site() {
    let got = status(
        Method::POST,
        "/api/chat/send",
        &[
            SESSION,
            ("sec-fetch-site", "cross-site"),
            ("origin", "https://landing.test"),
        ],
    )
    .await;
    assert_eq!(got, StatusCode::OK);
}
