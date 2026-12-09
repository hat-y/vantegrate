//! The n8n provider gate as an extractor (T36, S2, S31, ADR-0001 D42), through a tiny router
//! (no database: the gate reads no tenant data; the tenant comes from the `resolve_tenant` layer
//! every `/api/v1` route sits under). Signatures follow `braviktools-back`
//! `src/lib/webhookHmac.ts:111` (HMAC-SHA256 over the body, hex key) and the header format of
//! `tests/unit/modules/chat/chat.routes.hmac.test.ts:36-48` (`t=<unix>,v1=<hex>` +
//! `X-Webhook-Timestamp`).

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::{FromRef, State};
use axum::http::{Request, StatusCode, header};
use axum::response::Response;
use axum::routing::post;
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use tower::ServiceExt;
use vantegrate_core_api::config::Limits;
use vantegrate_core_api::hardening::harden;
use vantegrate_core_api::provider_auth::{ProviderAuth, ProviderGateState};
use vantegrate_core_auth::webhook::ProviderGateConfig;

const TOKEN: &str = "provider-token-0123456789abcdef";
const KEY: &str = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2";
const AGENT: &str = "0192f3c0-7a5e-7b1c-8d2e-0123456789ab";

#[derive(Clone)]
struct TestState {
    gate: ProviderGateState,
    handled: Arc<AtomicUsize>,
}

impl FromRef<TestState> for ProviderGateState {
    fn from_ref(s: &TestState) -> Self {
        s.gate.clone()
    }
}

async fn echo(State(s): State<TestState>, auth: ProviderAuth) -> axum::Json<Value> {
    s.handled.fetch_add(1, Ordering::SeqCst);
    axum::Json(json!({
        "agentUser": auth.agent_user,
        "body": String::from_utf8_lossy(&auth.body),
    }))
}

async fn needs_agent(auth: ProviderAuth) -> Result<String, vantegrate_core_api::error::ApiError> {
    Ok(auth.require_agent_user()?.to_string())
}

struct App {
    router: Router,
    handled: Arc<AtomicUsize>,
}

fn app(token: Option<&str>, hmac_key: Option<&str>) -> App {
    let handled = Arc::new(AtomicUsize::new(0));
    let state = TestState {
        gate: ProviderGateState {
            gate: Arc::new(ProviderGateConfig::new(token, hmac_key, 300).unwrap()),
            max_body_bytes: 1024,
        },
        handled: handled.clone(),
    };
    let router = Router::new()
        .route("/provider/echo", post(echo))
        .route("/provider/needs-agent", post(needs_agent))
        .with_state(state);
    let limits = Limits {
        max_body_bytes: 1024,
        ..Limits::default()
    };
    App {
        router: harden(router, &limits),
        handled,
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn sign(key: &str, body: &[u8]) -> String {
    let key: Vec<u8> = (0..key.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&key[i..i + 2], 16).unwrap())
        .collect();
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).unwrap();
    mac.update(body);
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Request builder: a valid bearer and valid signature unless a part is changed.
struct Call {
    path: &'static str,
    bearer: Option<String>,
    body: Vec<u8>,
    signed_body: Option<Vec<u8>>,
    ts: u64,
    sig_ts: Option<u64>,
    sign: bool,
    agent: Option<String>,
}

fn call(body: &str) -> Call {
    Call {
        path: "/provider/echo",
        bearer: Some(format!("Bearer {TOKEN}")),
        body: body.as_bytes().to_vec(),
        signed_body: None,
        ts: now(),
        sig_ts: None,
        sign: true,
        agent: None,
    }
}

impl Call {
    fn request(&self) -> Request<Body> {
        let mut r = Request::post(self.path).header(header::CONTENT_TYPE, "application/json");
        if let Some(b) = &self.bearer {
            r = r.header(header::AUTHORIZATION, b);
        }
        if self.sign {
            let sig = sign(KEY, self.signed_body.as_ref().unwrap_or(&self.body));
            r = r
                .header(
                    "x-webhook-signature",
                    format!("t={},v1={sig}", self.sig_ts.unwrap_or(self.ts)),
                )
                .header("x-webhook-timestamp", self.ts.to_string());
        }
        if let Some(a) = &self.agent {
            r = r.header("x-agent-session-user", a);
        }
        r.body(Body::from(self.body.clone())).unwrap()
    }
}

async fn send(app: &App, c: &Call) -> (StatusCode, String, Value) {
    let res: Response = app.router.clone().oneshot(c.request()).await.unwrap();
    let status = res.status();
    let ct = res
        .headers()
        .get(header::CONTENT_TYPE)
        .map(|v| v.to_str().unwrap().to_string())
        .unwrap_or_default();
    let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    (
        status,
        ct,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

fn assert_unauthorized(r: &(StatusCode, String, Value)) {
    assert_eq!(r.0, StatusCode::UNAUTHORIZED, "{}", r.2);
    assert!(r.1.starts_with("application/problem+json"), "{}", r.1);
    assert_eq!(r.2["code"], "PROVIDER_UNAUTHORIZED");
    assert_eq!(r.2["status"], 401);
    let shown = r.2.to_string();
    assert!(!shown.contains(TOKEN) && !shown.contains(KEY), "{shown}");
}

// ───────────────────────────── bearer only ─────────────────────────────

#[tokio::test]
async fn a_valid_bearer_passes_and_the_handler_gets_the_raw_body() {
    let app = app(Some(TOKEN), None);
    let mut c = call(r#"{"a": 1,  "b":2}"#);
    c.sign = false;
    let (status, _, body) = send(&app, &c).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["body"], r#"{"a": 1,  "b":2}"#, "bytes are untouched");
    assert_eq!(body["agentUser"], Value::Null);
    assert_eq!(app.handled.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_missing_wrong_or_malformed_bearer_is_401_and_never_reaches_the_handler() {
    let app = app(Some(TOKEN), None);
    for bearer in [
        None,
        Some("Bearer wrong-token-0123456789abcdef".to_string()),
        Some(TOKEN.to_string()),
        Some("Basic abc".to_string()),
        Some("Bearer ".to_string()),
        Some(format!("bearer {TOKEN}")),
    ] {
        let mut c = call("{}");
        c.sign = false;
        c.bearer = bearer.clone();
        assert_unauthorized(&send(&app, &c).await);
    }
    assert_eq!(app.handled.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn an_unconfigured_gate_refuses_every_call() {
    let app = app(None, None);
    let mut c = call("{}");
    c.sign = false;
    assert_unauthorized(&send(&app, &c).await);
    assert_eq!(app.handled.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_bad_bearer_wins_over_every_other_problem() {
    // Not even the agent header or the body size are looked at before the credentials pass.
    let app = app(Some(TOKEN), None);
    let mut c = call(&"x".repeat(5000));
    c.sign = false;
    c.bearer = None;
    c.agent = Some("not-a-uuid".into());
    assert_unauthorized(&send(&app, &c).await);
}

// ───────────────────────────── bearer + HMAC ─────────────────────────────

#[tokio::test]
async fn a_valid_bearer_and_signature_pass() {
    let app = app(Some(TOKEN), Some(KEY));
    let (status, _, body) = send(&app, &call(r#"{"sessionId":"abc","text":"hola"}"#)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(app.handled.load(Ordering::SeqCst), 1);
}

#[test]
fn the_signer_matches_the_ts_known_answer_vector() {
    // node: createHmac('sha256', Buffer.from(KEY,'hex')).update(JSON.stringify({sessionId:'abc',text:'hola'}))
    assert_eq!(
        sign(KEY, br#"{"sessionId":"abc","text":"hola"}"#),
        "083bcf74e6a05a90168e369f9ab33beef4807cec21745d43a5f033cc399dd2df"
    );
}

#[tokio::test]
async fn every_hmac_failure_is_401() {
    let app = app(Some(TOKEN), Some(KEY));
    let mut cases: Vec<(&str, Call)> = Vec::new();

    let mut c = call(r#"{"x":1}"#);
    c.sign = false;
    cases.push(("no signature headers", c));

    let mut c = call(r#"{"x":1}"#);
    c.signed_body = Some(br#"{"x":2}"#.to_vec());
    cases.push(("tampered body", c));

    let mut c = call(r#"{"x":1}"#);
    c.ts = now() - 1000;
    cases.push(("stale timestamp", c));

    let mut c = call(r#"{"x":1}"#);
    c.ts = now() + 1000;
    cases.push(("future timestamp", c));

    let mut c = call(r#"{"x":1}"#);
    c.sig_ts = Some(c.ts + 1);
    cases.push(("timestamp spliced between headers", c));

    // A body signed with a different key.
    let mut c = call(r#"{"x":1}"#);
    c.signed_body = None;
    let mut req = c.request();
    req.headers_mut().insert(
        "x-webhook-signature",
        format!("t={},v1={}", c.ts, sign(&"b".repeat(64), &c.body))
            .parse()
            .unwrap(),
    );
    assert_unauthorized(&{
        let res = app.router.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let ct = res.headers()[header::CONTENT_TYPE]
            .to_str()
            .unwrap()
            .to_string();
        let b = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, ct, serde_json::from_slice(&b).unwrap())
    });

    for (_name, c) in cases {
        let r = send(&app, &c).await;
        assert_unauthorized(&r);
    }
    assert_eq!(app.handled.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_valid_signature_without_the_bearer_is_still_401() {
    let app = app(Some(TOKEN), Some(KEY));
    let mut c = call("{}");
    c.bearer = None;
    assert_unauthorized(&send(&app, &c).await);
}

#[tokio::test]
async fn a_stale_timestamp_is_accepted_only_inside_the_window() {
    let app = app(Some(TOKEN), Some(KEY));
    let mut c = call("{}");
    c.ts = now() - 200;
    assert_eq!(send(&app, &c).await.0, StatusCode::OK);
    c.ts = now() - 400;
    assert_eq!(send(&app, &c).await.0, StatusCode::UNAUTHORIZED);
}

// ───────────────────────────── X-Agent-Session-User ─────────────────────────────

#[tokio::test]
async fn a_valid_agent_user_is_parsed_into_the_extractor() {
    let app = app(Some(TOKEN), None);
    let mut c = call("{}");
    c.sign = false;
    c.agent = Some(AGENT.into());
    let (status, _, body) = send(&app, &c).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["agentUser"], AGENT);
}

#[tokio::test]
async fn a_malformed_agent_user_is_400_with_a_pointer() {
    let app = app(Some(TOKEN), None);
    for bad in [
        "not-a-uuid",
        "",
        "0192f3c07a5e7b1c8d2e0123456789ab",
        "{0192f3c0-7a5e-7b1c-8d2e-0123456789ab}",
        "urn:uuid:0192f3c0-7a5e-7b1c-8d2e-0123456789ab",
        "0192f3c0-7a5e-7b1c-8d2e-0123456789abX",
    ] {
        let mut c = call("{}");
        c.sign = false;
        c.agent = Some(bad.into());
        let (status, ct, body) = send(&app, &c).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad:?}: {body}");
        assert!(ct.starts_with("application/problem+json"));
        assert_eq!(body["code"], "VALIDATION_ERROR");
        assert_eq!(
            body["errors"][0]["pointer"],
            "/headers/x-agent-session-user"
        );
    }
    assert_eq!(app.handled.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_repeated_agent_header_is_400() {
    let app = app(Some(TOKEN), None);
    let mut c = call("{}");
    c.sign = false;
    let mut req = c.request();
    for _ in 0..2 {
        req.headers_mut()
            .append("x-agent-session-user", AGENT.parse().unwrap());
    }
    let res = app.router.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_route_that_requires_the_agent_gets_400_when_it_is_absent() {
    let app = app(Some(TOKEN), None);
    let mut c = call("{}");
    c.sign = false;
    c.path = "/provider/needs-agent";
    let (status, _, body) = send(&app, &c).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["code"], "VALIDATION_ERROR");
    assert_eq!(
        body["detail"],
        "Missing or invalid X-Agent-Session-User header"
    );
    c.agent = Some(AGENT.into());
    let res = app.router.clone().oneshot(c.request()).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn an_oversized_authenticated_body_is_413() {
    let app = app(Some(TOKEN), None);
    let mut c = call(&"x".repeat(2000));
    c.sign = false;
    let (status, _, body) = send(&app, &c).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{body}");
    assert_eq!(body["code"], "PAYLOAD_TOO_LARGE");
}
