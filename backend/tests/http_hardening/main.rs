//! What a client observes when a request is rejected before or around the router (T18):
//! malformed HTTP, oversized bodies and headers. Raw TCP against a running Rust server
//! (`TENANCY_BASE_URL`); run through `scripts/contracts/run-rust.sh`.

#[path = "../common/raw_http.rs"]
mod raw_http;

use raw_http::{RawResponse, exchange};

/// ADR-0001 D2 shape, minus `instance`/`traceId` checks the caller makes where relevant.
fn assert_problem(res: &RawResponse, status: u16, code: &str) {
    assert_eq!(res.status, status, "{}", res.text());
    let ct = res.header("content-type").unwrap_or_default();
    assert!(
        ct.starts_with("application/problem+json"),
        "content-type: {ct}"
    );
    let body = res.json();
    assert_eq!(body["status"], status, "{body}");
    assert_eq!(body["code"], code, "{body}");
    for k in ["type", "title", "detail", "instance", "traceId"] {
        assert!(body[k].is_string(), "{k}: {body}");
    }
    assert!(body["errors"].is_array(), "{body}");
    assert_eq!(
        Some(body["traceId"].as_str().unwrap()),
        res.header("x-request-id"),
        "traceId must equal x-request-id"
    );
}

// Malformed HTTP is rejected by hyper's parser BEFORE any tower service (and therefore any of
// our middleware) sees the request: hyper answers with a bare `400`, empty body, and closes.
// That cannot be turned into problem+json without replacing hyper's HTTP/1 parser, so ADR-0001
// D11 documents it and these tests pin the actual behavior (including that nothing leaks).
async fn assert_bare_hyper_400(request: &[u8]) {
    let res = exchange(request).await;
    assert_eq!(res.status, 400, "{}", res.text());
    assert!(
        res.body.is_empty(),
        "bare 400 expected, got {:?}",
        res.text()
    );
    assert_eq!(res.header("content-length"), Some("0"));
    assert_eq!(res.header("connection"), Some("close"));
    assert_eq!(res.header("content-type"), None);
    assert_eq!(
        res.header("x-request-id"),
        None,
        "never reached our middleware"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn garbage_request_line_gets_hypers_bare_400() {
    assert_bare_hyper_400(b"GARBAGE\r\n\r\n").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn non_numeric_content_length_gets_hypers_bare_400() {
    assert_bare_hyper_400(
        b"POST /api/v1/x HTTP/1.1\r\nHost: acme.localhost\r\nContent-Length: abc\r\n\r\n",
    )
    .await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn declared_body_over_the_limit_is_problem_413_without_reading_it() {
    // 2 MiB declared (default limit 1 MiB); no body is sent, so a 413 proves the limit is
    // enforced from the header alone.
    let res = exchange(
        b"POST /api/v1/x HTTP/1.1\r\nHost: acme.localhost\r\nContent-Length: 2097152\r\nConnection: close\r\n\r\n",
    )
    .await;
    assert_problem(&res, 413, "PAYLOAD_TOO_LARGE");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn oversized_headers_are_problem_431() {
    let mut req =
        b"GET /api/v1/x HTTP/1.1\r\nHost: acme.localhost\r\nConnection: close\r\n".to_vec();
    req.extend_from_slice(b"X-Padding: ");
    req.extend(std::iter::repeat_n(b'a', 40 * 1024)); // default limit 16 KiB
    req.extend_from_slice(b"\r\n\r\n");
    let res = exchange(&req).await;
    assert_problem(&res, 431, "REQUEST_HEADER_FIELDS_TOO_LARGE");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn requests_within_the_limits_are_unaffected() {
    let res = exchange(
        b"POST /api/v1/x HTTP/1.1\r\nHost: acme.localhost\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
    )
    .await;
    assert_problem(&res, 404, "NOT_FOUND");
}

// R3-001 (L20): a streamed (chunked, no Content-Length) body is cut off while the handler's
// extractor reads it, so this needs a route that reads a body: the login route.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn streamed_login_body_over_the_limit_gets_problem_413() {
    const CHUNK: usize = 64 * 1024;
    let mut req = b"POST /api/v1/auth/login HTTP/1.1\r\nHost: acme.localhost\r\n\
        Content-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
        .to_vec();
    // 2 MiB of chunks against the default 1 MiB limit; the body is never valid JSON.
    for _ in 0..32 {
        req.extend_from_slice(format!("{CHUNK:x}\r\n").as_bytes());
        req.extend(std::iter::repeat_n(b'a', CHUNK));
        req.extend_from_slice(b"\r\n");
    }
    req.extend_from_slice(b"0\r\n\r\n");
    let res = exchange(&req).await;
    assert_problem(&res, 413, "PAYLOAD_TOO_LARGE");
}
