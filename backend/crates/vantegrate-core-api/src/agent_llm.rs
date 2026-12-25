//! The model gateway of the assistant's flow: an OpenAI-style chat completions endpoint that only
//! takes a turn pass. Vantegrate puts the key (the company's, else the platform's), stores what each
//! answered call cost and respects Sellium's cap; no key of a company ever leaves the server.
//!
//! The provider call runs in its own task, so a caller that gives up or leaves in the middle of a
//! stream still leaves the call's real cost in the ledger. A success is returned byte for byte; a
//! failure keeps a status the caller can act on, in OpenAI's error shape, without the provider's
//! text.

use std::time::{Duration, Instant};

use axum::body::{Body, Bytes};
use axum::extract::{Extension, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{Map, Value, json};
use tokio::sync::{mpsc, oneshot};
use tokio_stream::wrappers::UnboundedReceiverStream;
use uuid::Uuid;
use vantegrate_core_outbound::{OpenRouterClient, OutboundError, RawAnswer};
use vantegrate_core_store::{Store, TenantContext};

use crate::agent_auth::TurnOnly;
use crate::ai_ledger::{self, CHAT_BOT};
use crate::app::AppState;
use crate::error::ApiError;
use crate::modules::{ModuleRequirement, SelliumChat, require_module};
use crate::permission_sets::{begin, internal};
use crate::request_context::OwnErrorBody;
use crate::validation::Fields;

pub const PATH: &str = "/api/v1/agent/llm/chat/completions";
/// Total time of one provider call, a whole stream included.
const PROVIDER_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_ANSWER_BYTES: usize = 4 * 1024 * 1024;
const MAX_STREAM_BYTES: usize = 16 * 1024 * 1024;
const MAX_MODEL_CHARS: usize = 200;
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
        .agent_llm(pass.tenant_id, pass.conversation_id, Instant::now())?;
    let client = {
        let mut tx = begin(&state, &tenant).await?;
        let modules = tx.tenant_modules().await.map_err(|e| internal(&e))?;
        require_module(&modules, SelliumChat::KEY)?;
        let conversation = tx
            .find_chat_conversation(pass.conversation_id)
            .await
            .map_err(|e| internal(&e))?;
        // A conversation that only asked for a person is still the assistant's: it has to say so.
        // A closed one too: whoever writes there again is answered.
        if conversation.is_none_or(|c| c.is_human_in_the_loop) {
            return Err(ApiError::conflict(
                "CONVERSATION_NOT_WITH_ASSISTANT",
                "La conversación ya no la atiende el asistente.",
            ));
        }
        crate::ai_usage::ensure_open(&mut tx, "sellium").await?;
        crate::external_credentials::openrouter_for(&state, &mut tx)
            .await?
            .client()?
        // The transaction ends here: no connection is held during the provider call.
    };
    let body = provider_body(&raw)?;
    let call = Call {
        store: state.store.clone(),
        tenant,
        turn: pass.turn_id,
        model: body["model"].as_str().unwrap_or_default().to_string(),
        usage: Value::Null,
    };
    let (reply, answered) = oneshot::channel();
    tokio::spawn(call.run(client, body, reply));
    answered.await.map_err(|_| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            crate::error::code::INTERNAL_ERROR,
            "Error interno del servidor",
        )
    })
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
        let entry = CHAT_BOT.gateway(self.turn, &self.model, &self.usage);
        ai_ledger::record(&self.store, &self.tenant, &[entry]).await;
    }

    async fn run(self, client: OpenRouterClient, body: Value, reply: oneshot::Sender<Response>) {
        let streamed = body["stream"] == true;
        match client.forward_chat(&body, PROVIDER_TIMEOUT).await {
            Err(e) => {
                let _ = reply.send(unreached(&e));
            }
            // A refusal costs nothing and its text stays here.
            Ok(answer) if !(200..300).contains(&answer.status) => {
                let _ = reply.send(failure(mapped(Some(answer.status)), answer.retry_after));
            }
            Ok(answer) if streamed && answer.event_stream => self.relay(answer, reply).await,
            Ok(answer) => self.whole(answer, reply).await,
        }
    }

    async fn whole(mut self, mut answer: RawAnswer, reply: oneshot::Sender<Response>) {
        let mut bytes = Vec::new();
        let read = loop {
            match answer.chunk().await {
                Ok(Some(chunk)) if bytes.len() + chunk.len() <= MAX_ANSWER_BYTES => {
                    bytes.extend_from_slice(&chunk);
                }
                Ok(Some(_)) => break Err(failure(StatusCode::BAD_GATEWAY, None)),
                Ok(None) => break Ok(()),
                Err(e) => break Err(unreached(&e)),
            }
        };
        let response = read.map(|()| {
            let root: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
            self.note(&root);
            match provider_error(&root) {
                Some(error) => failure(mapped(code_of(error)), answer.retry_after),
                None if root["choices"].is_array() => {
                    success("application/json", Body::from(bytes))
                }
                None => failure(StatusCode::BAD_GATEWAY, None),
            }
        });
        // Stored before the caller has the answer: the turn's job looks for it.
        self.record().await;
        let _ = reply.send(response.unwrap_or_else(|failed| failed));
    }

    /// Passes the events on line by line, reading the provider to the end even when the caller has
    /// left.
    async fn relay(mut self, mut answer: RawAnswer, reply: oneshot::Sender<Response>) {
        // Unbounded so a slow caller never delays the record; the total is capped below.
        let (tx, rx) = mpsc::unbounded_channel::<Result<Vec<u8>, std::io::Error>>();
        let body = Body::from_stream(UnboundedReceiverStream::new(rx));
        let _ = reply.send(success("text/event-stream", body));
        let (mut pending, mut total, mut recorded) = (Vec::new(), 0usize, false);
        let broken = loop {
            let chunk = match answer.chunk().await {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break false,
                Err(_) => break true,
            };
            total += chunk.len();
            if total > MAX_STREAM_BYTES {
                break true;
            }
            pending.extend_from_slice(&chunk);
            let Some(end) = pending.iter().rposition(|b| *b == b'\n') else {
                continue;
            };
            let rest = pending.split_off(end + 1);
            let lines = std::mem::replace(&mut pending, rest);
            let (lines, done) = relay_lines(&lines, &mut |event| self.note(event));
            if done && !recorded {
                // Before the caller reads the end of the answer.
                self.record().await;
                recorded = true;
            }
            let _ = tx.send(Ok(lines));
        };
        let (tail, _) = relay_lines(&pending, &mut |event| self.note(event));
        if !recorded {
            self.record().await;
        }
        if !tail.is_empty() {
            let _ = tx.send(Ok(tail));
        }
        if broken {
            let _ = tx.send(Err(std::io::Error::other("provider stream interrupted")));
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
}
