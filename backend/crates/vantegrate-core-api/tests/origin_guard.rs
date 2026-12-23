//! The cross-origin guard of cookie-authenticated writes, over a tiny router (no database).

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
        .route("/webhooks/meta/{tenant}", any(|| async { "ok" }))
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
async fn only_a_session_cookie_used_as_the_credential_is_guarded() {
    let cross = ("sec-fetch-site", "cross-site");
    // No browser evidence: servers and the web BFF, which forward only the cookie.
    assert_eq!(post(&[]).await, StatusCode::OK);
    // A bearer (n8n, API clients) is the credential even if a cookie rides along.
    let got = post(&[cross, ("authorization", "Bearer t")]).await;
    assert_eq!(got, StatusCode::OK);
    // No session at all, or an empty one, or an unrelated cookie.
    for cookie in ["theme=dark", "vantegrate_session=", "xvantegrate_session=1"] {
        let got = status(Method::POST, "/api/v1/x", &[("cookie", cookie), cross]).await;
        assert_eq!(got, StatusCode::OK, "{cookie}");
    }
    // The refresh cookie is a session credential too (refresh, logout).
    let got = status(
        Method::POST,
        "/api/v1/x",
        &[("cookie", "vantegrate_refresh=r"), cross],
    )
    .await;
    assert_eq!(got, StatusCode::FORBIDDEN);
    let meta = status(Method::POST, "/webhooks/meta/acme", &[cross]).await;
    assert_eq!(meta, StatusCode::OK);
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
