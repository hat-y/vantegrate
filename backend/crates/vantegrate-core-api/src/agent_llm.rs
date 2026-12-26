//! The model gateway of the assistant's flow: an OpenAI-style chat completions endpoint that only
//! takes a turn pass. Vantegrate puts the key (the company's, else the platform's), stores what each
//! answered call cost and respects Sellium's cap; no key of a company ever leaves the server.
//!
//! The provider call runs in its own task, so a caller that gives up or leaves in the middle of a
//! stream still leaves the call's real cost in the ledger. A success is returned byte for byte; a
//! failure keeps a status the caller can act on, in OpenAI's error shape, without the provider's
//! text.

use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use axum::body::{Body, Bytes};
use axum::extract::{Extension, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{Map, Value, json};
use tokio::sync::{mpsc, oneshot};
use tokio_stream::Stream;
use uuid::Uuid;
use vantegrate_core_auth::turn_pass::TurnPass;
use vantegrate_core_outbound::{OpenRouterClient, OutboundError, RawAnswer};
use vantegrate_core_store::{Store, TenantContext};

use crate::agent_auth::{TurnOnly, not_with_assistant};
use crate::ai_ledger::{self, CHAT_BOT, Spend};
use crate::app::AppState;
use crate::error::ApiError;
use crate::modules::{AssistantRuntime, ModuleRequirement, SelliumChat, require_module};
use crate::permission_sets::{begin, internal};
use crate::relays::Cut;
use crate::request_context::OwnErrorBody;
use crate::validation::Fields;

pub const PATH: &str = "/api/v1/agent/llm/chat/completions";
/// Total time of one provider call, a whole stream included.
const PROVIDER_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_ANSWER_BYTES: usize = 4 * 1024 * 1024;
const MAX_STREAM_BYTES: usize = 16 * 1024 * 1024;
const MAX_MODEL_CHARS: usize = 200;
/// Longest answer of one call, reasoning included: far above a chat message, and a bound on what
/// one call can cost. It is what reading a document allows too.
const MAX_ANSWER_TOKENS: u64 = 4096;
/// Chunks of a stream waiting for the caller, and how long a caller that reads nothing is waited
/// for before it is left (the provider is still read to the end).
const STREAM_BUFFER: usize = 64;
const SLOW_CALLER: Duration = Duration::from_secs(10);
/// The members of the caller's body that reach the provider; anything else (destination, routing,
/// plugins, number of answers, billing) is dropped.
const FORWARDED: &[&str] = &[
    "model",
    "messages",
    "tools",
    "tool_choice",
    "parallel_tool_calls",
    "temperature",
    "top_p",
    "max_tokens",
    "max_completion_tokens",
    "frequency_penalty",
    "presence_penalty",
    "stop",
    "seed",
    "response_format",
    "reasoning",
    "reasoning_effort",
    "stream",
];

pub fn routes() -> Router<AppState> {
    Router::new().route("/chat/completions", post(complete))
}

/// Whether the provider would search the web for this model: the `:online` variant, Perplexity's
/// models, and those named for searching (`*-search-preview`, `*-deep-research`).
fn searches_the_web(model: &str) -> bool {
    let model = model.trim().to_ascii_lowercase();
    let mut parts = model.split(':');
    let id = parts.next().unwrap_or_default();
    let (vendor, name) = id.split_once('/').unwrap_or(("", id));
    parts.any(|variant| variant.trim() == "online")
        || vendor.trim_start_matches('~') == "perplexity"
        || name.split('-').any(|word| word == "search")
        || name.contains("deep-research")
}

/// The body sent to the provider.
fn provider_body(raw: &[u8]) -> Result<Value, ApiError> {
    let Ok(Value::Object(mut given)) = serde_json::from_slice::<Value>(raw) else {
        return Err(ApiError::bad_request(
            crate::error::code::VALIDATION_ERROR,
            "request body must be a JSON object",
        ));
    };
    let mut f = Fields::new();
    f.check(
        given
            .get("model")
            .and_then(Value::as_str)
            .is_some_and(|m| !m.trim().is_empty() && m.chars().count() <= MAX_MODEL_CHARS),
        "/model",
        "model is required, at most 200 characters",
    );
    f.check(
        given
            .get("messages")
            .and_then(Value::as_array)
            .is_some_and(|m| !m.is_empty()),
        "/messages",
        "messages must be a non-empty array",
    );
    // A web search, asked with `:online` or built into the model, and a file, read by a parser,
    // are billed apart.
    f.check(
        !given
            .get("model")
            .and_then(Value::as_str)
            .is_some_and(searches_the_web),
        "/model",
        "models that search the web are not accepted",
    );
    f.check(
        !given
            .get("messages")
            .and_then(Value::as_array)
            .is_some_and(|messages| {
                messages
                    .iter()
                    .filter_map(|m| m["content"].as_array())
                    .flatten()
                    .any(|part| part["type"] == "file")
            }),
        "/messages",
        "files are not accepted",
    );
    // Any other kind of tool runs on the provider's side and is billed apart.
    f.check(
        match given.get("tools") {
            None | Some(Value::Null) => true,
            Some(Value::Array(tools)) => tools.iter().all(|t| t["type"] == "function"),
            Some(_) => false,
        },
        "/tools",
        "only function tools are accepted",
    );
    f.finish()?;
    let mut body = Map::new();
    for key in FORWARDED {
        if let Some(value) = given.remove(*key) {
            body.insert((*key).to_string(), value);
        }
    }
    let mut bounded = false;
    for key in ["max_tokens", "max_completion_tokens"] {
        if let Some(value) = body.get_mut(key) {
            let asked = value.as_u64().unwrap_or(MAX_ANSWER_TOKENS);
            *value = json!(asked.min(MAX_ANSWER_TOKENS));
            bounded = true;
        }
    }
    if !bounded {
        body.insert("max_tokens".into(), json!(MAX_ANSWER_TOKENS));
    }
    body.insert("usage".into(), json!({"include": true}));
    if body.get("stream") == Some(&Value::Bool(true)) {
        body.insert("stream_options".into(), json!({"include_usage": true}));
    }
    Ok(Value::Object(body))
}

async fn complete(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    TurnOnly(pass): TurnOnly,
    raw: Bytes,
) -> Result<Response, ApiError> {
    state
        .abuse_limiter
        .agent_llm(pass.tenant_id, pass.conversation_id, Instant::now())
        .inspect_err(|_| refused(pass.turn_id, "CONVERSATION_LIMIT"))?;
    state
        .abuse_limiter
        .agent_turn(pass.tenant_id, pass.turn_id, Instant::now())
        .inspect_err(|_| refused(pass.turn_id, "TURN_CALL_LIMIT"))?;
    let client = provider_of(&state, &tenant, &pass)
        .await
        .inspect_err(|e| refused(pass.turn_id, e.code))?;
    let body = provider_body(&raw).inspect_err(|e| refused(pass.turn_id, e.code))?;
    let spend = match pass.tester {
        Some(tester) => Spend::assistant_test(tester),
        None => CHAT_BOT,
    };
    let call = Call {
        store: state.store.clone(),
        tenant,
        spend,
        turn: pass.turn_id,
        model: body["model"].as_str().unwrap_or_default().to_string(),
        usage: Value::Null,
    };
    let (reply, answered) = oneshot::channel();
    state.relays.spawn(|cut| call.run(client, body, reply, cut));
    answered.await.map_err(|_| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            crate::error::code::INTERNAL_ERROR,
            "Error interno del servidor",
        )
    })
}

/// The provider client the pass may use: its conversation still with the assistant (a test has
/// none), the licence and Sellium's cap. The transaction ends here: no connection is held during
/// the provider call.
async fn provider_of(
    state: &AppState,
    tenant: &TenantContext,
    pass: &TurnPass,
) -> Result<OpenRouterClient, ApiError> {
    let mut tx = begin(state, tenant).await?;
    let modules = tx.tenant_modules().await.map_err(|e| internal(&e))?;
    if pass.tester.is_some() {
        require_module(&modules, AssistantRuntime::KEY)?;
    } else {
        require_module(&modules, SelliumChat::KEY)?;
        let conversation = tx
            .find_chat_conversation(pass.conversation_id)
            .await
            .map_err(|e| internal(&e))?;
        // A conversation that only asked for a person is still the assistant's: it has to say so.
        // A closed one too: whoever writes there again is answered.
        if conversation.is_none_or(|c| c.is_human_in_the_loop) {
            return Err(not_with_assistant());
        }
    }
    crate::ai_usage::ensure_open(&mut tx, "sellium").await?;
    Ok(crate::external_credentials::openrouter_for(state, &mut tx)
        .await?
        .client()?)
}

/// Why a call of the flow got no model, as a code: never its content or the provider's text.
fn refused(turn: Uuid, reason: &str) {
    tracing::warn!(event = "agent.llm.refused", %turn, reason);
}

/// A provider failure as OpenAI writes errors.
fn error_value(status: StatusCode) -> Value {
    let (kind, message) = match status.as_u16() {
        402 => (
            "insufficient_quota",
            "La cuenta del proveedor del modelo no tiene crédito.",
        ),
        429 => (
            "rate_limit_error",
            "El proveedor del modelo está limitando los pedidos.",
        ),
        504 => (
            "timeout_error",
            "El proveedor del modelo no contestó a tiempo.",
        ),
        400..=499 => (
            "invalid_request_error",
            "El proveedor del modelo rechazó el pedido.",
        ),
        _ => ("api_error", "El proveedor del modelo no pudo contestar."),
    };
    json!({"error": {"message": message, "type": kind, "code": status.as_u16()}})
}

/// The status the caller gets for the provider's `status`: what it can act on is kept. A refusal
/// of the key is not the caller's 401, which would read as a bad pass.
fn mapped(status: Option<u16>) -> StatusCode {
    match status {
        Some(s @ (400 | 402 | 404 | 408 | 413 | 422 | 429)) => {
            StatusCode::from_u16(s).unwrap_or(StatusCode::BAD_GATEWAY)
        }
        _ => StatusCode::BAD_GATEWAY,
    }
}

fn failure(status: StatusCode, retry_after: Option<u64>) -> Response {
    let mut res = (status, Json(error_value(status))).into_response();
    if let Some(secs) = retry_after {
        res.headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from(secs));
    }
    res.extensions_mut().insert(OwnErrorBody);
    res
}

fn unreached(e: &OutboundError) -> Response {
    let status = match e {
        OutboundError::Timeout(_) => StatusCode::GATEWAY_TIMEOUT,
        _ => StatusCode::BAD_GATEWAY,
    };
    failure(status, None)
}

fn success(content_type: &'static str, body: Body) -> Response {
    ([(header::CONTENT_TYPE, content_type)], body).into_response()
}

/// The provider's error member, if the object has one.
fn provider_error(root: &Value) -> Option<&Value> {
    [&root["error"], &root["choices"][0]["error"]]
        .into_iter()
        .find(|e| !e.is_null())
}

fn code_of(error: &Value) -> Option<u16> {
    error["code"].as_u64().and_then(|c| u16::try_from(c).ok())
}

/// One provider call and what it leaves in the ledger.
struct Call {
    store: Store,
    tenant: TenantContext,
    spend: Spend,
    turn: Uuid,
    /// The model asked for, replaced by the one that answers.
    model: String,
    usage: Value,
}

impl Call {
    fn note(&mut self, root: &Value) {
        if let Some(model) = root["model"].as_str().filter(|m| !m.is_empty()) {
            self.model = model.to_string();
        }
        if root["usage"].is_object() {
            self.usage = root["usage"].clone();
        }
    }

    async fn record(&self) {
        let entry = self.spend.gateway(self.turn, &self.model, &self.usage);
        ai_ledger::record(&self.store, &self.tenant, &[entry]).await;
    }

    fn failed(&self, reason: &'static str, status: Option<u16>) {
        tracing::warn!(event = "agent.llm.failed", turn = %self.turn, reason, status);
    }

    async fn run(
        self,
        client: OpenRouterClient,
        body: Value,
        reply: oneshot::Sender<Response>,
        mut cut: Cut,
    ) {
        let streamed = body["stream"] == true;
        let sent = tokio::select! {
            sent = client.forward_chat(&body, PROVIDER_TIMEOUT) => sent,
            // The provider may have taken it: a use of unknown cost.
            () = cut.ordered() => {
                self.failed("SHUTDOWN", None);
                self.record().await;
                let _ = reply.send(failure(StatusCode::BAD_GATEWAY, None));
                return;
            }
        };
        match sent {
            Err(e) => {
                self.failed(reason_of(&e), None);
                let _ = reply.send(unreached(&e));
            }
            // A refusal costs nothing and its text stays here.
            Ok(answer) if !(200..300).contains(&answer.status) => {
                self.failed("PROVIDER_REFUSED", Some(answer.status));
                let _ = reply.send(failure(mapped(Some(answer.status)), answer.retry_after));
            }
            Ok(answer) if streamed && answer.event_stream => self.relay(answer, reply, cut).await,
            Ok(answer) => self.whole(answer, reply, cut).await,
        }
    }

    async fn whole(
        mut self,
        mut answer: RawAnswer,
        reply: oneshot::Sender<Response>,
        mut cut: Cut,
    ) {
        let mut bytes = Vec::new();
        let read = loop {
            let chunk = tokio::select! {
                chunk = answer.chunk() => chunk,
                () = cut.ordered() => {
                    break Err(("SHUTDOWN", failure(StatusCode::BAD_GATEWAY, None)));
                }
            };
            match chunk {
                Ok(Some(chunk)) if bytes.len() + chunk.len() <= MAX_ANSWER_BYTES => {
                    bytes.extend_from_slice(&chunk);
                }
                Ok(Some(_)) => {
                    break Err(("ANSWER_TOO_LARGE", failure(StatusCode::BAD_GATEWAY, None)));
                }
                Ok(None) => break Ok(()),
                Err(e) => break Err((reason_of(&e), unreached(&e))),
            }
        };
        let response = match read {
            Err((reason, failed)) => {
                self.failed(reason, None);
                failed
            }
            Ok(()) => {
                let root: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
                self.note(&root);
                match provider_error(&root) {
                    Some(error) => {
                        self.failed("PROVIDER_ERROR", code_of(error));
                        failure(mapped(code_of(error)), answer.retry_after)
                    }
                    None if root["choices"].is_array() => {
                        success("application/json", Body::from(bytes))
                    }
                    None => {
                        self.failed("UNUSABLE_ANSWER", None);
                        failure(StatusCode::BAD_GATEWAY, None)
                    }
                }
            }
        };
        // Stored before the caller has the answer: the turn's job looks for it.
        self.record().await;
        let _ = reply.send(response);
    }

    /// Passes the events on line by line, reading the provider to the end even when the caller has
    /// left or stopped reading.
    async fn relay(
        mut self,
        mut answer: RawAnswer,
        reply: oneshot::Sender<Response>,
        mut cut: Cut,
    ) {
        let (mut caller, events) = Events::channel(STREAM_BUFFER, SLOW_CALLER);
        let _ = reply.send(success("text/event-stream", Body::from_stream(events)));
        let (mut pending, mut total, mut recorded) = (Vec::new(), 0usize, false);
        let broken = loop {
            let chunk = tokio::select! {
                chunk = answer.chunk() => chunk,
                () = cut.ordered() => break Some("SHUTDOWN"),
            };
            let chunk = match chunk {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break None,
                Err(e) => break Some(reason_of(&e)),
            };
            total += chunk.len();
            if total > MAX_STREAM_BYTES {
                break Some("ANSWER_TOO_LARGE");
            }
            pending.extend_from_slice(&chunk);
            let Some(end) = pending.iter().rposition(|b| *b == b'\n') else {
                continue;
            };
            let rest = pending.split_off(end + 1);
            let lines = std::mem::replace(&mut pending, rest);
            let (lines, done) = relay_lines(&lines, &mut |event| self.see(event));
            if done && !recorded {
                // Before the caller reads the end of the answer.
                self.record().await;
                recorded = true;
            }
            tokio::select! {
                () = caller.send(lines) => {}
                () = cut.ordered() => break Some("SHUTDOWN"),
            }
        };
        let (tail, _) = relay_lines(&pending, &mut |event| self.see(event));
        if !recorded {
            self.record().await;
        }
        if let Some(reason) = broken {
            self.failed(reason, None);
        }
        if !tail.is_empty() {
            tokio::select! {
                () = caller.send(tail) => {}
                () = cut.ordered() => return,
            }
        }
        if broken.is_none() {
            caller.finish();
        }
    }

    /// An event of a stream: what it says of the model and its cost, and whether it is a failure.
    fn see(&mut self, event: &Value) {
        if let Some(error) = provider_error(event) {
            self.failed("PROVIDER_ERROR", code_of(error));
        }
        self.note(event);
    }
}

fn reason_of(e: &OutboundError) -> &'static str {
    match e {
        OutboundError::Timeout(_) => "PROVIDER_TIMEOUT",
        _ => "PROVIDER_UNREACHABLE",
    }
}

/// The stream the caller reads. It ends well only when the relay says the answer was whole.
struct Events {
    rx: mpsc::Receiver<Vec<u8>>,
    whole: Arc<AtomicBool>,
    ended: bool,
}

/// The relay's end of [`Events`].
struct Caller {
    tx: Option<mpsc::Sender<Vec<u8>>>,
    whole: Arc<AtomicBool>,
    patience: Duration,
}

impl Events {
    fn channel(buffer: usize, patience: Duration) -> (Caller, Events) {
        let (tx, rx) = mpsc::channel(buffer);
        let whole = Arc::new(AtomicBool::new(false));
        let caller = Caller {
            tx: Some(tx),
            whole: whole.clone(),
            patience,
        };
        let events = Events {
            rx,
            whole,
            ended: false,
        };
        (caller, events)
    }
}

impl Caller {
    /// Waits for room for its patience ([`SLOW_CALLER`]) at most; a caller that left, or reads nothing, gets no
    /// more.
    async fn send(&mut self, bytes: Vec<u8>) {
        if let Some(tx) = &self.tx
            && tx.send_timeout(bytes, self.patience).await.is_err()
        {
            self.tx = None;
        }
    }

    /// The answer was whole: the stream ends well, unless the caller was left before.
    fn finish(self) {
        if self.tx.is_some() {
            self.whole.store(true, Ordering::Release);
        }
    }
}

impl Stream for Events {
    type Item = Result<Vec<u8>, std::io::Error>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        match self.rx.poll_recv(cx) {
            Poll::Ready(Some(bytes)) => Poll::Ready(Some(Ok(bytes))),
            Poll::Ready(None) if !self.ended => {
                self.ended = true;
                if self.whole.load(Ordering::Acquire) {
                    Poll::Ready(None)
                } else {
                    let broken = std::io::Error::other("provider stream interrupted");
                    Poll::Ready(Some(Err(broken)))
                }
            }
            Poll::Ready(None) => Poll::Ready(None),
            Poll::Pending => Poll::Pending,
        }
    }
}

/// The bytes to pass on for these lines, and whether the end marker is among them; `note` sees
/// every event. Only a line with the provider's error is replaced.
fn relay_lines(bytes: &[u8], note: &mut impl FnMut(&Value)) -> (Vec<u8>, bool) {
    let mut out = Vec::with_capacity(bytes.len());
    let mut done = false;
    for line in bytes.split_inclusive(|b| *b == b'\n') {
        let data = line
            .strip_prefix(b"data:")
            .map(<[u8]>::trim_ascii)
            .unwrap_or_default();
        done |= data == b"[DONE]";
        let event: Value = serde_json::from_slice(data).unwrap_or(Value::Null);
        note(&event);
        match provider_error(&event) {
            Some(error) => {
                let safe = error_value(mapped(code_of(error)));
                out.extend_from_slice(format!("data: {safe}\n").as_bytes());
            }
            None => out.extend_from_slice(line),
        }
    }
    (out, done)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_without_an_error_passes_byte_for_byte() {
        for bytes in [
            &b": OPENROUTER PROCESSING\r\n\r\n"[..],
            b"data:  {\"choices\":[]}  \n\n",
            b"data: not json\n",
        ] {
            assert_eq!(relay_lines(bytes, &mut |_| {}), (bytes.to_vec(), false));
        }
        assert!(relay_lines(b"data: [DONE]\n\n", &mut |_| {}).1);
    }

    #[test]
    fn a_provider_error_line_loses_the_providers_text() {
        let (out, done) = relay_lines(
            b"data: {\"error\":{\"code\":402,\"message\":\"private\"}}\n\n",
            &mut |_| {},
        );
        let text = String::from_utf8(out).unwrap();
        assert!(!text.contains("private") && !done, "{text}");
        assert!(text.starts_with("data: {") && text.ends_with("\n\n"));
        assert!(text.contains("\"code\":402"));
    }

    #[test]
    fn a_model_that_searches_the_web_is_told_apart() {
        for model in [
            "openai/gpt-6:online",
            "openai/gpt-6:free:ONLINE",
            "perplexity/sonar",
            "~Perplexity/sonar-latest",
            "openai/gpt-4o-mini-search-preview",
            "openai/gpt-5-search-api",
            "openai/o3-deep-research",
        ] {
            assert!(searches_the_web(model), "{model}");
        }
        for model in [
            "openai/gpt-6-luna",
            "openai/gpt-6:free",
            "allenai/olmo-research",
            "x/searchlight-1",
        ] {
            assert!(!searches_the_web(model), "{model}");
        }
    }

    async fn read(events: &mut Events) -> Option<Result<Vec<u8>, std::io::Error>> {
        std::future::poll_fn(|cx| Pin::new(&mut *events).poll_next(cx)).await
    }

    #[tokio::test]
    async fn a_caller_that_reads_nothing_is_left_and_told_the_answer_is_not_whole() {
        let (mut caller, mut events) = Events::channel(2, Duration::from_millis(1));
        for chunk in [b"a", b"b", b"c", b"d"] {
            caller.send(chunk.to_vec()).await;
        }
        caller.finish();
        assert_eq!(read(&mut events).await.unwrap().unwrap(), b"a");
        assert_eq!(read(&mut events).await.unwrap().unwrap(), b"b");
        assert!(read(&mut events).await.unwrap().is_err());
        assert!(read(&mut events).await.is_none());
    }

    #[tokio::test]
    async fn a_whole_answer_ends_well() {
        let (mut caller, mut events) = Events::channel(2, SLOW_CALLER);
        caller.send(b"a".to_vec()).await;
        caller.finish();
        assert_eq!(read(&mut events).await.unwrap().unwrap(), b"a");
        assert!(read(&mut events).await.is_none());
    }
}
