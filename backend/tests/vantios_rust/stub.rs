//! A local stand-in for OpenRouter's streaming chat completions. `run-rust.sh` points the main
//! server at it (`CHAT_OPENROUTER_URL=http://$OPENROUTER_STUB_ADDR`) and this test process serves
//! it. It records every `POST /api/v1/chat/completions` body and answers with an SSE stream picked
//! by a marker `[[S:name]]` (or `[[S:name|arg|arg]]`) in the LAST user message, and by whether the
//! conversation already holds a tool result after that message (second round of a tool turn):
//!
//! - `plain`: text `Hola` + `!`;
//! - `nav`: asks for `nav.get_menu`, then answers `Tenés ` + `Arconte.`;
//! - `slow`: `A`, 700 ms of silence, `B`;
//! - `invent`: asks for `records.delete` (a tool nobody offered), then answers `No puedo.`;
//! - `rget|<object>|<id>`: asks for `records.get` of that record, then answers `Listo.`;
//! - `approve|<doc id>`: asks for `arconte.approve_doc` of that document, then answers
//!   `Esperando tu confirmación.`;
//! - `rlist|<object>`: asks for `records.list` of that object, then answers `Listo.`;
//! - `hang`: `Parcial`, then silence for 30 s (the client cancels meanwhile);
//! - `rl`: HTTP 429.
//!
//! It also serves the public model list, `GET /api/v1/models` (not recorded as a chat call), with
//! prices as decimal strings in USD per token like OpenRouter does: `openai/gpt-6-luna`
//! (input 0.0000001, output 0.0000005, cache read 0.00000001), the three Gemini models, a free
//! one (`vendor/free-model`, price "0") and one without tool support (`vendor/no-tools`, which
//! the catalogue must drop).
//!
//! It also answers `POST /api/v1/audio/transcriptions` (voice notes, S8 of vantios-knowledge) and
//! records those calls apart (`transcriptions_since`). What it answers depends on the audio bytes the
//! request carries (`input_audio.data`, base64), so a test chooses the outcome with the audio:
//! `SAY:<text>;` is the transcript (default `hola`), `FAIL:<status>;` answers that HTTP status,
//! `NOCOST;` leaves the cost out of `usage`, `EMPTY;` answers an empty transcript. A normal answer
//! is `{"text": ..., "usage": {"seconds": 12, "cost": 0.000123}}` (123 micro-USD).
//!
//! It also answers `POST /api/v1/embeddings` (knowledge search vectors, T6 of vantios-knowledge) and
//! records those calls apart (`embeddings_since`). The vector of a text is [`embed_text`]: the
//! texts that mention a word of the same CONCEPT group (`CONCEPTS`) share an axis, so "devuelvan" and
//! "reintegro" are neighbours although they share no word, and every other text gets a
//! pseudo-random direction of its own (cosine ~0 with everything else). A request with a text that
//! contains `EMBFAIL` answers HTTP 500. Usage: the characters of the inputs / 4 as prompt tokens and
//! a cost of 0.000002 USD (2 micro-USD) per call.
//!
//! Every call records the `Authorization` header it came with (`Call::bearer`): the tests of the
//! tenant's own OpenRouter key (S12) tell the platform's key from a tenant's by it. It also answers
//! `GET /api/v1/key` (how a key is validated when a tenant sets it) and records those calls apart
//! (`key_checks_since`): a bearer that contains `REJECT` answers 401, one that contains `DOWN` answers
//! 502, anything else 200.
//!
//! A test can freeze requests on purpose (`hold_key_checks`, `hold_next_chat`): the stand-in records
//! the call, then waits until `release_holds` lets it answer. This is how a test changes the database
//! while the server is in the middle of a request (a grant revoked between the pre-check and the
//! write, a credential corrupted between the start of a turn and its tool call).
//!
//! Every answered call reports usage 1000 prompt tokens (400 cached) and 20 completion tokens.

use std::net::TcpListener as StdListener;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const PATH: &str = "/api/v1/chat/completions";
const MODELS_PATH: &str = "/api/v1/models";
const TRANSCRIPTION_PATH: &str = "/api/v1/audio/transcriptions";
const EMBEDDINGS_PATH: &str = "/api/v1/embeddings";
const KEY_PATH: &str = "/api/v1/key";

/// The size of every vector (the `embedding vector(1536)` column).
pub(crate) const EMBEDDING_DIMENSIONS: usize = 1536;
/// The model the servers use when `VANTIOS_EMBEDDING_MODEL` is not set.
pub(crate) const EMBEDDING_MODEL: &str = "openai/text-embedding-3-small";
/// Words that mean the same thing for the stand-in: one axis per group.
const CONCEPTS: [&[&str]; 2] = [
    &["reintegro", "devuelvan", "reembolsar"],
    &["encomienda", "despacharon", "paquetería"],
];

/// The vector the stand-in gives to a text (see the module docs).
pub(crate) fn embed_text(text: &str) -> Vec<f32> {
    let lower = text.to_lowercase();
    let mut vector = vec![0.0f32; EMBEDDING_DIMENSIONS];
    let mut matched = false;
    for (axis, words) in CONCEPTS.iter().enumerate() {
        if words.iter().any(|w| lower.contains(w)) {
            vector[axis] = 1.0;
            matched = true;
        }
    }
    if !matched {
        // FNV-1a of the text seeds an xorshift: the same text always gets the same direction.
        let mut state = lower.bytes().fold(0xcbf29ce484222325u64, |h, b| {
            (h ^ u64::from(b)).wrapping_mul(0x100000001b3)
        }) | 1;
        for v in vector.iter_mut().skip(CONCEPTS.len()) {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            *v = (state % 2001) as f32 / 1000.0 - 1.0;
        }
    }
    let norm = vector.iter().map(|v| v * v).sum::<f32>().sqrt();
    vector.iter().map(|v| v / norm).collect()
}

#[derive(Default)]
struct Holds {
    key_checks: bool,
    next_chat: bool,
    gate: Option<std::sync::Arc<tokio::sync::Notify>>,
}

fn holds() -> &'static Mutex<Holds> {
    static HOLDS: OnceLock<Mutex<Holds>> = OnceLock::new();
    HOLDS.get_or_init(|| Mutex::new(Holds::default()))
}

/// Freezes every `GET /api/v1/key` (after recording it) until [`release_holds`].
pub(crate) fn hold_key_checks() {
    let mut h = holds().lock().unwrap();
    h.key_checks = true;
    h.gate = Some(Default::default());
}

/// Freezes the NEXT chat completion call (after recording it) until [`release_holds`].
pub(crate) fn hold_next_chat() {
    let mut h = holds().lock().unwrap();
    h.next_chat = true;
    h.gate = Some(Default::default());
}

/// Lets every frozen call answer and stops freezing.
pub(crate) fn release_holds() {
    let mut h = holds().lock().unwrap();
    h.key_checks = false;
    h.next_chat = false;
    if let Some(gate) = h.gate.take() {
        gate.notify_waiters();
        gate.notify_one();
    }
}

/// The gate to wait on when this call kind is frozen (a chat hold is consumed by the first call).
fn frozen(key_check: bool) -> Option<std::sync::Arc<tokio::sync::Notify>> {
    let mut h = holds().lock().unwrap();
    let hit = if key_check {
        h.key_checks
    } else {
        std::mem::take(&mut h.next_chat)
    };
    hit.then(|| h.gate.clone()).flatten()
}

fn key_checks() -> &'static Mutex<Vec<Call>> {
    static CALLS: OnceLock<Mutex<Vec<Call>>> = OnceLock::new();
    CALLS.get_or_init(|| Mutex::new(Vec::new()))
}

pub(crate) fn key_checks_count() -> usize {
    key_checks().lock().unwrap().len()
}

/// The key validation calls received after the first `n`.
pub(crate) fn key_checks_since(n: usize) -> Vec<Call> {
    key_checks().lock().unwrap()[n..].to_vec()
}

fn embeddings() -> &'static Mutex<Vec<Call>> {
    static CALLS: OnceLock<Mutex<Vec<Call>>> = OnceLock::new();
    CALLS.get_or_init(|| Mutex::new(Vec::new()))
}

pub(crate) fn embeddings_count() -> usize {
    embeddings().lock().unwrap().len()
}

/// The embedding calls received after the first `n`.
pub(crate) fn embeddings_since(n: usize) -> Vec<Call> {
    embeddings().lock().unwrap()[n..].to_vec()
}

/// The reply of the embeddings stand-in for one request body: status and JSON.
fn embeddings_reply(body: &Value) -> (u16, Value) {
    let inputs: Vec<String> = body["input"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|t| t.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    if inputs.iter().any(|t| t.contains("EMBFAIL")) {
        return (
            500,
            json!({"error": {"code": 500, "message": "stub failure"}}),
        );
    }
    let data: Vec<Value> = inputs
        .iter()
        .enumerate()
        .map(
            |(index, t)| json!({"object": "embedding", "index": index, "embedding": embed_text(t)}),
        )
        .collect();
    let tokens: usize = inputs.iter().map(|t| t.chars().count()).sum::<usize>() / 4 + 1;
    (
        200,
        json!({"data": data, "model": body["model"], "usage": {
            "prompt_tokens": tokens, "total_tokens": tokens, "cost": 0.000002,
        }}),
    )
}

/// The `/models` body. Prices are decimal strings in USD per token.
pub(crate) fn models_body() -> Value {
    let model = |id: &str, name: &str, ctx: u64, params: Value, prompt: &str, completion: &str| {
        json!({
            "id": id, "name": name, "context_length": ctx, "supported_parameters": params,
            "pricing": {"prompt": prompt, "completion": completion, "input_cache_read": null},
        })
    };
    let mut luna = model(
        "openai/gpt-6-luna",
        "OpenAI: GPT-6 Luna",
        400_000,
        json!(["tools", "temperature"]),
        "0.0000001",
        "0.0000005",
    );
    luna["pricing"]["input_cache_read"] = json!("0.00000001");
    let mut lite = model(
        "google/gemini-2.5-flash-lite",
        "Google: Gemini 2.5 Flash Lite",
        1_048_576,
        json!(["tools"]),
        "0.0000001",
        "0.0000004",
    );
    lite["pricing"]["input_cache_read"] = json!("0.00000001");
    // The one model that publishes `input_modalities` takes no images (attachments.rs relies on it).
    let mut free = model(
        "vendor/free-model",
        "Vendor: Free",
        32_000,
        json!(["tools"]),
        "0",
        "0",
    );
    free["architecture"] = json!({"input_modalities": ["text"]});
    json!({"data": [
        luna,
        lite,
        model("google/gemini-2.5-flash", "Google: Gemini 2.5 Flash", 1_048_576, json!(["tools"]), "0.0000003", "0.0000025"),
        model("google/gemini-2.5-pro", "Google: Gemini 2.5 Pro", 1_048_576, json!(["tools"]), "0.00000125", "0.00001"),
        free,
        model("vendor/no-tools", "Vendor: No tools", 32_000, json!(["temperature"]), "0.000001", "0.000002"),
    ]})
}

#[derive(Clone, Debug)]
pub(crate) struct Call {
    pub body: Value,
    /// The `Authorization` header as received (`Bearer <key>`).
    pub authorization: Option<String>,
}

impl Call {
    /// The key the call was made with.
    pub fn bearer(&self) -> &str {
        self.authorization
            .as_deref()
            .and_then(|a| a.strip_prefix("Bearer "))
            .unwrap_or_default()
    }

    pub fn model(&self) -> &str {
        self.body["model"].as_str().unwrap_or_default()
    }

    /// Names of the tools the request offered.
    pub fn tools(&self) -> Vec<String> {
        self.body["tools"]
            .as_array()
            .map(|t| {
                t.iter()
                    .filter_map(|t| t["function"]["name"].as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    }

    /// The last system message of the request: the context layer (layer 4), which comes after the
    /// cached prefix.
    pub fn context_text(&self) -> String {
        self.body["messages"]
            .as_array()
            .and_then(|m| m.iter().rev().find(|m| m["role"] == "system"))
            .and_then(|m| m["content"].as_str())
            .unwrap_or_default()
            .to_string()
    }

    /// The `content` of the last user message: a string, or an array of blocks when the message
    /// carries images or files (`text`, `image_url`, `file`).
    pub fn last_user_content(&self) -> Value {
        self.body["messages"]
            .as_array()
            .and_then(|m| m.iter().rev().find(|m| m["role"] == "user"))
            .map(|m| m["content"].clone())
            .unwrap_or(Value::Null)
    }

    /// The text of the last user message (the text blocks joined, when it is an array).
    pub fn last_user_text(&self) -> String {
        match self.last_user_content() {
            Value::String(s) => s,
            Value::Array(blocks) => blocks
                .iter()
                .filter_map(|b| b["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n"),
            _ => String::new(),
        }
    }

    /// The content of the tool messages of the request.
    pub fn tool_results(&self) -> Vec<String> {
        self.body["messages"]
            .as_array()
            .map(|m| {
                m.iter()
                    .filter(|m| m["role"] == "tool")
                    .filter_map(|m| m["content"].as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    }
}

fn calls() -> &'static Mutex<Vec<Call>> {
    static CALLS: OnceLock<Mutex<Vec<Call>>> = OnceLock::new();
    CALLS.get_or_init(|| Mutex::new(Vec::new()))
}

fn transcriptions() -> &'static Mutex<Vec<Call>> {
    static CALLS: OnceLock<Mutex<Vec<Call>>> = OnceLock::new();
    CALLS.get_or_init(|| Mutex::new(Vec::new()))
}

pub(crate) fn transcription_count() -> usize {
    transcriptions().lock().unwrap().len()
}

/// The transcription calls received after the first `n`.
pub(crate) fn transcriptions_since(n: usize) -> Vec<Call> {
    transcriptions().lock().unwrap()[n..].to_vec()
}

/// The reply of the transcription stand-in for one request body: status and JSON.
fn transcription_reply(body: &Value) -> (u16, Value) {
    use base64::Engine;
    let audio = body["input_audio"]["data"]
        .as_str()
        .and_then(|d| base64::engine::general_purpose::STANDARD.decode(d).ok())
        .map(|b| String::from_utf8_lossy(&b).to_string())
        .unwrap_or_default();
    let marker = |name: &str| {
        audio
            .split(&format!("{name}:"))
            .nth(1)
            .and_then(|r| r.split(';').next())
            .map(str::to_string)
    };
    if let Some(status) = marker("FAIL").and_then(|s| s.parse::<u16>().ok()) {
        return (
            status,
            json!({"error": {"code": status, "message": "stub failure"}}),
        );
    }
    let text = if audio.contains("EMPTY;") {
        String::new()
    } else {
        marker("SAY").unwrap_or_else(|| "hola".into())
    };
    let mut usage = json!({"seconds": 12.0});
    if !audio.contains("NOCOST;") {
        usage["cost"] = json!(0.000123);
    }
    (200, json!({"text": text, "usage": usage}))
}

pub(crate) fn count() -> usize {
    calls().lock().unwrap().len()
}

/// The calls received after the first `n` (the suite is serial).
pub(crate) fn since(n: usize) -> Vec<Call> {
    calls().lock().unwrap()[n..].to_vec()
}

pub(crate) fn ensure() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        let addr = std::env::var("OPENROUTER_STUB_ADDR").expect("OPENROUTER_STUB_ADDR is required");
        let listener = StdListener::bind(&addr).unwrap_or_else(|e| panic!("bind {addr}: {e}"));
        listener.set_nonblocking(true).unwrap();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .unwrap();
            rt.block_on(async move {
                let listener = TcpListener::from_std(listener).unwrap();
                loop {
                    let Ok((stream, _)) = listener.accept().await else {
                        continue;
                    };
                    tokio::spawn(async move {
                        let _ = serve(stream).await;
                    });
                }
            });
        });
    });
}

enum Step {
    Data(Value),
    Sleep(u64),
}

fn text(t: &str) -> Step {
    Step::Data(json!({"choices": [{"delta": {"content": t}}]}))
}

fn tool_call(name: &str, arguments: &Value) -> Vec<Step> {
    vec![
        Step::Data(json!({"choices": [{"delta": {"tool_calls": [{
            "index": 0, "id": "call_1", "type": "function",
            "function": {"name": name, "arguments": arguments.to_string()},
        }]}}]})),
        Step::Data(json!({"choices": [{"delta": {}, "finish_reason": "tool_calls"}]})),
        usage(),
    ]
}

fn usage() -> Step {
    Step::Data(json!({"choices": [], "usage": {
        "prompt_tokens": 1000, "completion_tokens": 20,
        "prompt_tokens_details": {"cached_tokens": 400},
    }}))
}

fn finish(mut steps: Vec<Step>) -> Vec<Step> {
    steps.push(Step::Data(
        json!({"choices": [{"delta": {}, "finish_reason": "stop"}]}),
    ));
    steps.push(usage());
    steps
}

/// The marker of the last user message and how many tool results came after it.
fn scenario(body: &Value) -> (String, Vec<String>, usize) {
    let messages = body["messages"].as_array().cloned().unwrap_or_default();
    let last_user = messages.iter().rposition(|m| m["role"] == "user");
    let (text, after) = match last_user {
        Some(i) => (
            match &messages[i]["content"] {
                Value::String(s) => s.clone(),
                // Text blocks of a message that carries images or files.
                Value::Array(blocks) => blocks
                    .iter()
                    .filter_map(|b| b["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n"),
                _ => String::new(),
            },
            &messages[i + 1..],
        ),
        None => (String::new(), &messages[..0]),
    };
    let marker = text
        .split("[[S:")
        .nth(1)
        .and_then(|r| r.split("]]").next())
        .unwrap_or("plain");
    let mut parts = marker.split('|').map(str::to_string);
    let name = parts.next().unwrap_or_default();
    (
        name,
        parts.collect(),
        after.iter().filter(|m| m["role"] == "tool").count(),
    )
}

fn script(body: &Value) -> Option<Vec<Step>> {
    let (name, args, tool_results) = scenario(body);
    Some(match (name.as_str(), tool_results) {
        ("rl", _) => return None,
        ("plain", _) => finish(vec![text("Hola"), text("!")]),
        ("nav", 0) => tool_call("nav.get_menu", &json!({})),
        ("nav", _) => finish(vec![text("Tenés "), text("Arconte.")]),
        ("slow", _) => finish(vec![text("A"), Step::Sleep(700), text("B")]),
        ("invent", 0) => tool_call("records.delete", &json!({"id": "x"})),
        ("invent", _) => finish(vec![text("No puedo.")]),
        ("rget", 0) => tool_call(
            "records.get",
            &json!({"object": args.first(), "id": args.get(1)}),
        ),
        ("rget", _) => finish(vec![text("Listo.")]),
        ("approve", 0) => tool_call("arconte.approve_doc", &json!({"id": args.first()})),
        ("approve", _) => finish(vec![text("Esperando tu confirmación.")]),
        ("rlist", 0) => tool_call("records.list", &json!({"object": args.first()})),
        ("rlist", _) => finish(vec![text("Listo.")]),
        // `[[S:tool|<name>|<json arguments>]]`: the model calls that tool once, then answers.
        ("tool", 0) => tool_call(
            args.first().map_or("", String::as_str),
            &serde_json::from_str(&args[1..].join("|")).unwrap_or_else(|_| json!({})),
        ),
        ("tool", _) => finish(vec![text("Listo.")]),
        // `[[S:enable_then|<toolset>|<next tool>|<json arguments>]]`: enables a deferred toolset,
        // calls the newly enabled tool in Round 1, then answers in Round 2.
        ("enable_then", 0) => tool_call("apps.enable_tools", &json!({"toolset": args.first()})),
        ("enable_then", 1) => tool_call(
            args.get(1).map_or("", String::as_str),
            &serde_json::from_str(&args[2..].join("|")).unwrap_or_else(|_| json!({})),
        ),
        ("enable_then", _) => finish(vec![text("Listo.")]),
        ("hang", _) => vec![text("Parcial"), Step::Sleep(30_000)],
        _ => finish(vec![text("?")]),
    })
}

async fn serve(mut stream: TcpStream) -> std::io::Result<()> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
    let head_end = loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i + 4;
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let path = head
        .split_whitespace()
        .nth(1)
        .unwrap_or_default()
        .to_string();
    let length = head
        .lines()
        .find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.eq_ignore_ascii_case("content-length")
                .then(|| v.trim().parse::<usize>().ok())?
        })
        .unwrap_or(0);
    while buf.len() < head_end + length {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let body: Value = serde_json::from_slice(&buf[head_end..]).unwrap_or(Value::Null);
    let authorization = head.lines().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        k.eq_ignore_ascii_case("authorization")
            .then(|| v.trim().to_string())
    });
    let call = Call {
        body: body.clone(),
        authorization,
    };
    if path == KEY_PATH {
        key_checks().lock().unwrap().push(call.clone());
        if let Some(gate) = frozen(true) {
            gate.notified().await;
        }
        let (status, reply) = if call.bearer().contains("REJECT") {
            (
                401,
                json!({"error": {"code": 401, "message": "No auth credentials found"}}),
            )
        } else if call.bearer().contains("DOWN") {
            (502, json!({"error": {"code": 502, "message": "stub down"}}))
        } else {
            (200, json!({"data": {"label": "stub-key", "usage": 0}}))
        };
        let reply = reply.to_string();
        let head = format!(
            "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
            reply.len()
        );
        return write_all(&mut stream, &head).await;
    }
    if path == MODELS_PATH {
        let reply = models_body().to_string();
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
            reply.len()
        );
        return write_all(&mut stream, &head).await;
    }
    if path == TRANSCRIPTION_PATH {
        transcriptions().lock().unwrap().push(call.clone());
        let (status, reply) = transcription_reply(&body);
        let reply = reply.to_string();
        let head = format!(
            "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
            reply.len()
        );
        return write_all(&mut stream, &head).await;
    }
    if path == EMBEDDINGS_PATH {
        embeddings().lock().unwrap().push(call.clone());
        let (status, reply) = embeddings_reply(&body);
        let reply = reply.to_string();
        let head = format!(
            "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
            reply.len()
        );
        return write_all(&mut stream, &head).await;
    }
    if path != PATH {
        return write_all(
            &mut stream,
            "HTTP/1.1 404 X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        )
        .await;
    }
    calls().lock().unwrap().push(call.clone());
    if let Some(gate) = frozen(false) {
        gate.notified().await;
    }
    let Some(steps) = script(&body) else {
        let reply = json!({"error": {"code": 429, "message": "slow down"}}).to_string();
        let head = format!(
            "HTTP/1.1 429 X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
            reply.len()
        );
        return write_all(&mut stream, &head).await;
    };
    write_all(
        &mut stream,
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
    )
    .await?;
    for step in steps {
        match step {
            Step::Sleep(ms) => tokio::time::sleep(Duration::from_millis(ms)).await,
            Step::Data(v) => write_all(&mut stream, &format!("data: {v}\n\n")).await?,
        }
    }
    write_all(&mut stream, "data: [DONE]\n\n").await?;
    stream.shutdown().await
}

async fn write_all(stream: &mut TcpStream, text: &str) -> std::io::Result<()> {
    stream.write_all(text.as_bytes()).await?;
    stream.flush().await
}
