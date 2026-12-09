//! A local stand-in for graph.facebook.com. `run-rust.sh` points the dispatching server at it
//! (`META_GRAPH_BASE_URL=http://$META_STUB_ADDR/v25.0`) and this test process serves it. It records
//! every `POST /v25.0/{phone_number_id}/messages` and the text of the message picks the answer:
//!
//! - contains `META_131047`: HTTP 400, Meta error 131047 ("Re-engagement message");
//! - contains `META_190`: HTTP 401, Meta error 190 (invalid token);
//! - contains `META_500_ONCE`: HTTP 500 the first time that exact text arrives, then 200;
//! - anything else: HTTP 200 with a fresh wamid.

use std::collections::HashSet;
use std::net::TcpListener as StdListener;
use std::sync::{Mutex, OnceLock};

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use uuid::Uuid;

#[derive(Clone, Debug)]
pub(crate) struct Call {
    pub line: String,
    pub authorization: String,
    pub body: Value,
    /// The wamid the stub answered with (`None` for an error answer).
    pub wamid: Option<String>,
}

impl Call {
    pub fn to(&self) -> &str {
        self.body["to"].as_str().unwrap_or_default()
    }

    pub fn text(&self) -> &str {
        self.body["text"]["body"].as_str().unwrap_or_default()
    }
}

#[derive(Default)]
struct State {
    calls: Vec<Call>,
    failed_once: HashSet<String>,
}

fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(Mutex::default)
}

/// Every call whose text contains `tag`, oldest first.
pub(crate) fn calls_with(tag: &str) -> Vec<Call> {
    let s = state().lock().unwrap();
    s.calls
        .iter()
        .filter(|c| c.text().contains(tag))
        .cloned()
        .collect()
}

/// Binds the stub once per test process and serves it on its own thread.
pub(crate) fn ensure() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        let addr = std::env::var("META_STUB_ADDR").expect("META_STUB_ADDR is required");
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
        head.lines().find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.eq_ignore_ascii_case(name).then(|| v.trim().to_string())
        })
    };
    let length: usize = header("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    while buf.len() < head_end + length {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let body: Value = serde_json::from_slice(&buf[head_end..]).unwrap_or(Value::Null);
    let line = path
        .strip_prefix("/v25.0/")
        .and_then(|p| p.strip_suffix("/messages"))
        .map(str::to_string);
    let (status, text) = match line {
        Some(line) => answer(line, header("authorization").unwrap_or_default(), body),
        None => (404, "{}".to_string()),
    };
    let reply = format!(
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    stream.write_all(reply.as_bytes()).await?;
    stream.shutdown().await
}

fn answer(line: String, authorization: String, body: Value) -> (u16, String) {
    let text = body["text"]["body"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let mut s = state().lock().unwrap();
    let error = |status, code: i64, message: &str| {
        let e = json!({ "error": { "message": message, "type": "OAuthException", "code": code,
                                   "fbtrace_id": "stub" } });
        (status, e.to_string())
    };
    let (status, reply, wamid) = if text.contains("META_131047") {
        let (st, r) = error(400, 131_047, "Re-engagement message");
        (st, r, None)
    } else if text.contains("META_190") {
        let (st, r) = error(401, 190, "Invalid OAuth access token");
        (st, r, None)
    } else if text.contains("META_500_ONCE") && s.failed_once.insert(text.clone()) {
        (
            500,
            json!({ "error": { "message": "boom", "code": 1 } }).to_string(),
            None,
        )
    } else {
        let wamid = format!("wamid.STUB{}", Uuid::now_v7().simple());
        let ok = json!({ "messaging_product": "whatsapp", "messages": [{ "id": wamid }] });
        (200, ok.to_string(), Some(wamid))
    };
    s.calls.push(Call {
        line,
        authorization,
        body,
        wamid,
    });
    (status, reply)
}
