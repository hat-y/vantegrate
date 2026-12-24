//! A local stand-in for OpenRouter. `run-rust.sh` points the main server at it
//! (`CHAT_OPENROUTER_URL=http://$OPENROUTER_STUB_ADDR`) and this test process serves it. It records
//! every `POST /api/v1/chat/completions` (headers that matter and the JSON body) and the text of
//! the user message picks the answer:
//!
//! - contains `UPSTREAM500`: HTTP 500 with a body that must never reach the API client;
//! - contains `MALFORMED`: HTTP 200 with no choices;
//! - contains `SLOW`: waits 3.5 s (longer than the server's 2 s timeout), then answers normally;
//! - anything else: HTTP 200, content `  RESUMEN-STUB  ` (padded: the client trims it), model
//!   `stub/model-echo`, usage 11 prompt / 7 completion tokens.

use std::net::TcpListener as StdListener;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const PATH: &str = "/api/v1/chat/completions";
pub(crate) const SECRET_UPSTREAM_BODY: &str = "UPSTREAM-SECRET-BODY";

#[derive(Clone, Debug)]
pub(crate) struct Call {
    pub authorization: String,
    pub body: Value,
}

impl Call {
    pub fn system(&self) -> &str {
        self.body["messages"][0]["content"]
            .as_str()
            .unwrap_or_default()
    }

    pub fn user(&self) -> &str {
        self.body["messages"][1]["content"]
            .as_str()
            .unwrap_or_default()
    }
}

fn calls() -> &'static Mutex<Vec<Call>> {
    static CALLS: OnceLock<Mutex<Vec<Call>>> = OnceLock::new();
    CALLS.get_or_init(|| Mutex::new(Vec::new()))
}

/// How many calls the stub has received so far.
pub(crate) fn count() -> usize {
    calls().lock().unwrap().len()
}

/// The calls received after the first `n` (the suite is serial: they are the ones of the test).
pub(crate) fn since(n: usize) -> Vec<Call> {
    calls().lock().unwrap()[n..].to_vec()
}

/// Binds the stub once per test process and serves it on its own thread.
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
    let header = |name: &str| {
        head.lines()
            .find_map(|l| {
                let (k, v) = l.split_once(':')?;
                k.eq_ignore_ascii_case(name).then(|| v.trim().to_string())
            })
            .unwrap_or_default()
    };
    let length = header("content-length").parse::<usize>().unwrap_or(0);
    while buf.len() < head_end + length {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let body: Value = serde_json::from_slice(&buf[head_end..]).unwrap_or(Value::Null);
    let (status, text) = if path == PATH {
        let call = Call {
            authorization: header("authorization"),
            body,
        };
        calls().lock().unwrap().push(call.clone());
        answer(&call).await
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

async fn answer(call: &Call) -> (u16, String) {
    let user = call.user();
    if user.contains("UPSTREAM500") {
        return (500, json!({ "error": SECRET_UPSTREAM_BODY }).to_string());
    }
    if user.contains("MALFORMED") {
        return (200, json!({ "choices": [] }).to_string());
    }
    if user.contains("SLOW") {
        tokio::time::sleep(Duration::from_millis(3500)).await;
    }
    let reply = json!({
        "model": "stub/model-echo",
        "choices": [{ "message": { "role": "assistant", "content": "  RESUMEN-STUB  " } }],
        "usage": { "prompt_tokens": 11, "completion_tokens": 7, "cost": 0.000321 },
    });
    (200, reply.to_string())
}
