//! Local stand-ins for the two upstreams of the assistant runtime. `run-rust.sh` points the main
//! server at them (`CHAT_OPENROUTER_URL=http://$OPENROUTER_STUB_ADDR`, `N8N_WEBHOOK_URL=
//! http://$CHAT_STUB_ADDR/webhook/chat`) and this test process serves both (the suites run one
//! after the other, so the addresses are free). Each records the request bodies of this suite: the
//! chat suites before it leave bot jobs that are retried later against the same n8n address, and
//! those are answered but not recorded.
//!
//! OpenRouter (`POST /api/v1/chat/completions`), by the user message: `UPSTREAM500` answers 500
//! with a body that must never reach the client; anything else is 200 `  RESPUESTA-STUB  ` from
//! model `stub/echo`. n8n (`POST /webhook/chat`), by `userMsg`: `FAIL500` answers 500, `SILENT`
//! answers `{}`, anything else `{"output": "echo: <userMsg>"}`.

use std::net::TcpListener as StdListener;
use std::sync::{Mutex, OnceLock};

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

pub(crate) const SECRET_UPSTREAM_BODY: &str = "UPSTREAM-SECRET-BODY";

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Which {
    OpenRouter,
    N8n,
}

fn log(which: Which) -> &'static Mutex<Vec<Value>> {
    static OPENROUTER: OnceLock<Mutex<Vec<Value>>> = OnceLock::new();
    static N8N: OnceLock<Mutex<Vec<Value>>> = OnceLock::new();
    match which {
        Which::OpenRouter => OPENROUTER.get_or_init(Default::default),
        Which::N8n => N8N.get_or_init(Default::default),
    }
}

/// The `Authorization` header of every OpenRouter call, in the order of the bodies (S12).
fn bearers() -> &'static Mutex<Vec<String>> {
    static BEARERS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();
    BEARERS.get_or_init(Default::default)
}

/// The keys (without `Bearer `) of the OpenRouter calls received after the first `n`.
pub(crate) fn openrouter_keys_since(n: usize) -> Vec<String> {
    bearers().lock().unwrap()[n..].to_vec()
}

/// How many bodies `which` has received so far.
pub(crate) fn count(which: Which) -> usize {
    log(which).lock().unwrap().len()
}

/// The bodies received after the first `n` (the suite is serial: they are the test's own).
pub(crate) fn since(which: Which, n: usize) -> Vec<Value> {
    log(which).lock().unwrap()[n..].to_vec()
}

/// Binds both stubs once per test process, each on its own thread.
pub(crate) fn ensure() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        for (which, var) in [
            (Which::OpenRouter, "OPENROUTER_STUB_ADDR"),
            (Which::N8n, "CHAT_STUB_ADDR"),
        ] {
            let addr = std::env::var(var).unwrap_or_else(|_| panic!("{var} is required"));
            let listener = StdListener::bind(&addr).unwrap_or_else(|e| panic!("bind {addr}: {e}"));
            listener.set_nonblocking(true).unwrap();
            std::thread::spawn(move || {
                let rt = tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(1)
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
                            let _ = serve(which, stream).await;
                        });
                    }
                });
            });
        }
    });
}

async fn serve(which: Which, mut stream: TcpStream) -> std::io::Result<()> {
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
    let expected = match which {
        Which::OpenRouter => "/api/v1/chat/completions",
        Which::N8n => "/webhook/chat",
    };
    let (status, text) = if path == expected {
        if is_ours(which, &body) {
            log(which).lock().unwrap().push(body.clone());
        }
        if which == Which::OpenRouter {
            let bearer = head
                .lines()
                .find_map(|l| {
                    let (k, v) = l.split_once(':')?;
                    k.eq_ignore_ascii_case("authorization").then(|| v.trim())
                })
                .and_then(|v| v.strip_prefix("Bearer "))
                .unwrap_or_default()
                .to_string();
            bearers().lock().unwrap().push(bearer);
        }
        answer(which, &body)
    } else {
        (404, "{}".to_string())
    };
    let reply = format!(
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    stream.write_all(reply.as_bytes()).await?;
    stream.shutdown().await
}

/// Every `chat-test-real` session is `arc-test-…`; a conversation of the chat suites never is.
fn is_ours(which: Which, body: &Value) -> bool {
    which != Which::N8n
        || body["sessionId"]
            .as_str()
            .is_some_and(|s| s.starts_with("arc-test-"))
}

fn answer(which: Which, body: &Value) -> (u16, String) {
    match which {
        Which::OpenRouter => {
            let user = body["messages"][1]["content"].as_str().unwrap_or_default();
            if user.contains("UPSTREAM500") {
                return (500, json!({ "error": SECRET_UPSTREAM_BODY }).to_string());
            }
            let reply = json!({
                "model": "stub/echo",
                "choices": [{ "message": { "role": "assistant", "content": "  RESPUESTA-STUB  " } }],
            });
            (200, reply.to_string())
        }
        Which::N8n => {
            let msg = body["userMsg"].as_str().unwrap_or_default();
            if msg.contains("FAIL500") {
                return (500, json!({ "error": SECRET_UPSTREAM_BODY }).to_string());
            }
            if msg.contains("SILENT") {
                return (200, "{}".to_string());
            }
            (200, json!({ "output": format!("echo: {msg}") }).to_string())
        }
    }
}
