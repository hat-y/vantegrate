//! CORS on the public routes (ADR-0001 D69) over HTTP against the running server
//! (`TENANCY_BASE_URL`, started by run-rust.sh with `CORS_ALLOWED_ORIGINS=$CORS_TEST_ORIGIN`):
//! the catalog reads and the web chat answer an allowed origin; every authenticated route and any
//! other origin gets no CORS headers. The tenant is the Host's (`acme.localhost`).

use reqwest::{Method, header::HeaderMap};

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

const OTHER: &str = "https://evil.example";

async fn call(method: Method, path: &str, origin: &str, preflight: bool) -> (u16, HeaderMap) {
    let client = reqwest::Client::new();
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client
        .request(method, url)
        .header("host", "acme.localhost")
        .header("origin", origin);
    if preflight {
        b = b.header("access-control-request-method", "POST").header(
            "access-control-request-headers",
            "content-type,idempotency-key",
        );
    }
    let res = b.send().await.expect("request");
    (res.status().as_u16(), res.headers().clone())
}

fn acao(h: &HeaderMap) -> Option<String> {
    h.get("access-control-allow-origin")
        .map(|v| v.to_str().unwrap().to_string())
}

fn assert_no_cors(h: &HeaderMap) {
    for (name, _) in h {
        assert!(
            !name.as_str().starts_with("access-control-"),
            "unexpected CORS header {name}"
        );
    }
}

#[tokio::test]
#[ignore = "needs a running server (run-rust.sh)"]
async fn allowed_origin_gets_acao_on_public_reads() {
    let allowed = env("CORS_TEST_ORIGIN");
    for path in [
        "/api/products",
        "/api/categories",
        "/api/chat/messages?sessionId=cors-probe",
    ] {
        let (status, h) = call(Method::GET, path, &allowed, false).await;
        assert_eq!(status, 200, "{path}");
        assert_eq!(acao(&h), Some(allowed.clone()), "{path}");
        assert!(
            h.get("access-control-allow-credentials").is_none(),
            "{path}"
        );
        assert!(
            h.get("vary")
                .unwrap()
                .to_str()
                .unwrap()
                .to_ascii_lowercase()
                .contains("origin"),
            "{path}"
        );
    }
}

#[tokio::test]
#[ignore = "needs a running server (run-rust.sh)"]
async fn allowed_origin_preflight_of_chat_send_is_204() {
    let allowed = env("CORS_TEST_ORIGIN");
    for path in ["/api/chat/send", "/api/products", "/api/chat/messages"] {
        let (status, h) = call(Method::OPTIONS, path, &allowed, true).await;
        assert_eq!(status, 204, "{path}");
        assert_eq!(acao(&h), Some(allowed.clone()), "{path}");
        assert_eq!(h["access-control-allow-methods"], "GET,POST,OPTIONS");
        assert_eq!(
            h["access-control-allow-headers"],
            "content-type,idempotency-key"
        );
        assert!(h.get("access-control-allow-credentials").is_none());
        assert!(
            h["vary"]
                .to_str()
                .unwrap()
                .to_ascii_lowercase()
                .contains("origin")
        );
    }
}

#[tokio::test]
#[ignore = "needs a running server (run-rust.sh)"]
async fn a_disallowed_origin_gets_no_cors_headers_and_no_preflight() {
    let (status, h) = call(Method::GET, "/api/products", OTHER, false).await;
    assert_eq!(status, 200);
    assert_eq!(acao(&h), None);
    let (status, h) = call(Method::OPTIONS, "/api/chat/send", OTHER, true).await;
    assert_eq!(status, 403);
    assert_no_cors(&h);
}

#[tokio::test]
#[ignore = "needs a running server (run-rust.sh)"]
async fn authenticated_routes_never_get_cors_headers_even_from_an_allowed_origin() {
    let allowed = env("CORS_TEST_ORIGIN");
    let (status, h) = call(Method::GET, "/api/v1/auth/me", &allowed, false).await;
    assert_eq!(status, 401);
    assert_no_cors(&h);
    let (status, h) = call(Method::OPTIONS, "/api/v1/auth/login", &allowed, true).await;
    assert_ne!(status, 204);
    assert_no_cors(&h);
    for path in [
        "/api/chat/console/conversations",
        "/api/customers/from-agent",
    ] {
        let (_, h) = call(Method::OPTIONS, path, &allowed, true).await;
        assert_no_cors(&h);
    }
}
