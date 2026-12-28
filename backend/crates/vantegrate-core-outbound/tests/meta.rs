//! `MetaCloudClient` against an in-process stub of graph.facebook.com (T66, S39, ADR-0001 D56).
//! Nothing reaches the network: every URL is 127.0.0.1.

mod support;

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::Response;
use support::{closed_port_url, outbound};
use vantegrate_core_outbound::{
    MAX_BUBBLE_CHARS, MetaError, Secret, WINDOW_CLOSED_CODE, split_bubbles,
};

const TOKEN: &str = "EAAG-test-token-not-a-real-secret-0123456789";
const SECRET_BODY: &str = "texto privado del cliente 4242";
const OK: &str = r#"{"messaging_product":"whatsapp","contacts":[{"input":"5493510000001","wa_id":"5493510000001"}],"messages":[{"id":"wamid.HBgM-SENT"}]}"#;

#[derive(Clone, Debug)]
struct Seen {
    path: String,
    query: String,
    headers: HeaderMap,
    body: serde_json::Value,
}

#[derive(Clone)]
struct Stub {
    script: Arc<Mutex<VecDeque<(StatusCode, String, Duration)>>>,
    seen: Arc<Mutex<Vec<Seen>>>,
}

async fn handle(State(stub): State<Stub>, req: Request) -> Response {
    let (parts, body) = req.into_parts();
    let bytes = axum::body::to_bytes(body, usize::MAX).await.unwrap();
    stub.seen.lock().unwrap().push(Seen {
        path: parts.uri.path().to_string(),
        query: parts.uri.query().unwrap_or_default().to_string(),
        headers: parts.headers,
        body: serde_json::from_slice(&bytes).unwrap_or_default(),
    });
    let (status, text, delay) = stub
        .script
        .lock()
        .unwrap()
        .pop_front()
        .expect("the stub ran out of scripted answers");
    tokio::time::sleep(delay).await;
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(text))
        .unwrap()
}

/// Serves the scripted answers in order; returns the base URL (with a version prefix like Meta's)
/// and the log of what the stub received.
async fn stub(script: Vec<(StatusCode, &str)>) -> (String, Arc<Mutex<Vec<Seen>>>) {
    let stub = Stub {
        script: Arc::new(Mutex::new(
            script
                .into_iter()
                .map(|(s, t)| (s, t.to_string(), Duration::ZERO))
                .collect(),
        )),
        seen: Arc::default(),
    };
    let seen = stub.seen.clone();
    let app = Router::new().fallback(handle).with_state(stub);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v25.0", listener.local_addr().unwrap());
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    (url, seen)
}

fn meta(url: &str, extra: &[(&str, &str)]) -> vantegrate_core_outbound::MetaCloudClient {
    let mut vars = vec![("META_GRAPH_BASE_URL", url)];
    vars.extend_from_slice(extra);
    outbound(&vars).meta().clone()
}

async fn send(client: &vantegrate_core_outbound::MetaCloudClient) -> Result<String, MetaError> {
    client
        .send_text(
            "1100000000001",
            "5493510000001",
            SECRET_BODY,
            &Secret::new(TOKEN),
        )
        .await
}

#[tokio::test]
async fn success_returns_the_wamid_and_sends_the_documented_request() {
    let (url, seen) = stub(vec![(StatusCode::OK, OK)]).await;

    let wamid = send(&meta(&url, &[])).await.unwrap();

    assert_eq!(wamid, "wamid.HBgM-SENT");
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].path, "/v25.0/1100000000001/messages");
    assert_eq!(
        seen[0].headers.get("authorization").unwrap(),
        &format!("Bearer {TOKEN}")
    );
    assert_eq!(
        seen[0].body,
        serde_json::json!({
            "messaging_product": "whatsapp",
            "recipient_type": "individual",
            "to": "5493510000001",
            "type": "text",
            "text": { "preview_url": false, "body": SECRET_BODY }
        })
    );
}

#[tokio::test]
async fn the_default_base_url_is_metas_graph_api_v25() {
    let c = outbound(&[]).meta().clone();
    assert_eq!(c.base_url().as_str(), "https://graph.facebook.com/v25.0");
}

#[tokio::test]
async fn outside_the_24h_window_is_permanent_with_its_code_and_title() {
    let body = r#"{"error":{"message":"Re-engagement message","type":"OAuthException","code":131047,"fbtrace_id":"x"}}"#;
    let (url, seen) = stub(vec![(StatusCode::BAD_REQUEST, body)]).await;

    let err = send(&meta(&url, &[])).await.unwrap_err();

    assert_eq!(
        err,
        MetaError::Permanent {
            status: 400,
            code: Some(WINDOW_CLOSED_CODE),
            title: "Re-engagement message".into()
        }
    );
    assert!(err.is_window_closed() && !err.is_retryable());
    assert_eq!(seen.lock().unwrap().len(), 1, "no template resend");
}

#[tokio::test]
async fn an_invalid_token_is_permanent_and_never_echoed() {
    let body = r#"{"error":{"message":"Invalid OAuth access token - Cannot parse access token","type":"OAuthException","code":190}}"#;
    let (url, _) = stub(vec![(StatusCode::UNAUTHORIZED, body)]).await;

    let err = send(&meta(&url, &[])).await.unwrap_err();

    assert!(matches!(
        err,
        MetaError::Permanent {
            code: Some(190),
            status: 401,
            ..
        }
    ));
    assert!(!err.is_retryable());
    let shown = format!("{err} {err:?}");
    assert!(!shown.contains(TOKEN) && !shown.contains(SECRET_BODY));
    assert!(shown.contains("190"));
}

#[tokio::test]
async fn a_4xx_without_a_meta_body_is_permanent_with_the_status_only() {
    let (url, _) = stub(vec![(StatusCode::BAD_REQUEST, "<html>nope</html>")]).await;
    let err = send(&meta(&url, &[])).await.unwrap_err();
    assert_eq!(
        err,
        MetaError::Permanent {
            status: 400,
            code: None,
            title: "HTTP 400".into()
        }
    );
}

#[tokio::test]
async fn server_errors_rate_limits_and_transient_codes_are_retryable() {
    let cases = [
        (StatusCode::INTERNAL_SERVER_ERROR, "{}"),
        (StatusCode::BAD_GATEWAY, ""),
        (StatusCode::TOO_MANY_REQUESTS, "{}"),
        (
            StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"rate","code":130429}}"#,
        ),
        (
            StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"temporarily unavailable","code":2}}"#,
        ),
    ];
    for (status, body) in cases {
        let (url, _) = stub(vec![(status, body)]).await;
        let err = send(&meta(&url, &[])).await.unwrap_err();
        assert!(err.is_retryable(), "{status} {body} -> {err:?}");
    }
}

#[tokio::test]
async fn a_500_then_a_success_is_one_retry_by_the_caller() {
    let (url, seen) = stub(vec![
        (StatusCode::INTERNAL_SERVER_ERROR, "{}"),
        (StatusCode::OK, OK),
    ])
    .await;
    let client = meta(&url, &[]);

    assert!(send(&client).await.unwrap_err().is_retryable());
    assert_eq!(send(&client).await.unwrap(), "wamid.HBgM-SENT");
    assert_eq!(seen.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn a_timeout_and_an_unreachable_host_are_retryable() {
    let slow = Stub {
        script: Arc::new(Mutex::new(VecDeque::from([(
            StatusCode::OK,
            OK.to_string(),
            Duration::from_secs(5),
        )]))),
        seen: Arc::default(),
    };
    let app = Router::new().fallback(handle).with_state(slow);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v25.0", listener.local_addr().unwrap());
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let err = send(&meta(&url, &[("META_TIMEOUT_MS", "1000")]))
        .await
        .unwrap_err();
    assert!(err.is_retryable(), "{err:?}");

    let closed = format!("{}/v25.0", closed_port_url().await);
    assert!(send(&meta(&closed, &[])).await.unwrap_err().is_retryable());
}

#[tokio::test]
async fn a_2xx_without_a_message_id_is_not_retried() {
    let (url, _) = stub(vec![(StatusCode::OK, r#"{"messages":[]}"#)]).await;
    let err = send(&meta(&url, &[])).await.unwrap_err();
    assert!(!err.is_retryable(), "{err:?}");
}

#[test]
fn a_blank_or_invalid_base_url_is_a_config_error() {
    let get = |k: &str| (k == "META_GRAPH_BASE_URL").then(|| "not a url".to_string());
    let err = vantegrate_core_outbound::OutboundConfig::from_lookup(get).unwrap_err();
    assert_eq!(err.name, "META_GRAPH_BASE_URL");
}

// ───────────────────────────── bubble splitter ─────────────────────────────

#[test]
fn short_text_is_one_bubble_unchanged() {
    assert_eq!(split_bubbles("hola"), vec!["hola".to_string()]);
    let exact = "a".repeat(MAX_BUBBLE_CHARS);
    assert_eq!(split_bubbles(&exact), vec![exact]);
}

#[test]
fn long_text_splits_at_paragraph_then_line_then_space_within_the_limit() {
    let para = |c: char, n: usize| c.to_string().repeat(n);
    let text = format!("{}\n\n{}", para('a', 3000), para('b', 3000));
    assert_eq!(split_bubbles(&text), vec![para('a', 3000), para('b', 3000)]);

    let text = format!("{}\n{}", para('a', 3000), para('b', 3000));
    assert_eq!(split_bubbles(&text), vec![para('a', 3000), para('b', 3000)]);

    let text = format!("{} {}", para('a', 3000), para('b', 3000));
    assert_eq!(split_bubbles(&text), vec![para('a', 3000), para('b', 3000)]);
}

#[test]
fn text_without_a_break_is_cut_at_the_limit_on_char_boundaries() {
    let text = "ñ".repeat(MAX_BUBBLE_CHARS * 2 + 10);
    let bubbles = split_bubbles(&text);
    assert_eq!(bubbles.len(), 3);
    assert!(
        bubbles
            .iter()
            .all(|b| b.chars().count() <= MAX_BUBBLE_CHARS)
    );
    assert_eq!(bubbles.concat(), text, "nothing lost or duplicated");
}

#[test]
fn every_bubble_fits_and_no_content_is_lost() {
    let text = (0..2000)
        .map(|i| format!("línea {i}\n"))
        .collect::<String>();
    let bubbles = split_bubbles(&text);
    assert!(bubbles.len() > 1);
    assert!(
        bubbles
            .iter()
            .all(|b| b.chars().count() <= MAX_BUBBLE_CHARS && !b.trim().is_empty())
    );
    let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    assert_eq!(squash(&bubbles.join(" ")), squash(&text));
}

#[test]
fn blank_text_has_no_bubbles() {
    assert!(split_bubbles("  \n ").is_empty());
}

#[tokio::test]
async fn a_number_is_found_on_a_later_page_of_its_account() {
    let first =
        r#"{"data":[{"id":"1"}],"paging":{"cursors":{"after":"CUR"},"next":"https://x.test"}}"#;
    let last = r#"{"data":[{"id":"2"}],"paging":{"cursors":{"after":"END"}}}"#;
    for (number, found) in [("2", true), ("3", false)] {
        let (url, seen) = stub(vec![(StatusCode::OK, first), (StatusCode::OK, last)]).await;
        let answer = meta(&url, &[])
            .account_has_number("77", number, &Secret::new(TOKEN))
            .await;
        assert_eq!(answer.unwrap(), found);
        let seen = seen.lock().unwrap();
        let asked: Vec<_> = seen.iter().map(|s| s.query.contains("after=CUR")).collect();
        assert_eq!(asked, [false, true]);
        assert!(seen.iter().all(|s| s.path == "/v25.0/77/phone_numbers"));
    }
}
