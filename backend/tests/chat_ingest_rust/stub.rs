//! A local stand-in for the n8n chat bot workflow. `run-rust.sh` points the server under test at it
//! (`N8N_WEBHOOK_URL=http://$CHAT_STUB_ADDR/webhook/chat`) and this test process serves it. It
//! records every request (so a test can count the calls and read their bodies) and the `userMsg`
//! picks the behavior:
//!
//! - contains `NEEDS_HUMAN`: replies and asks for a person (`needsHuman`, `needsHumanReason`);
//! - contains `SLOW`: waits 2.5 s, then the echo reply;
//! - contains `FAIL500`: answers HTTP 500;
//! - contains `SILENT`: answers `{}` (nothing to say);
//! - contains `USAGE`: the echo reply with the `procesamiento` of a flow that reports its cost;
//! - anything else: `{"output": "echo: <userMsg>"}`.

use std::net::TcpListener as StdListener;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const PATH: &str = "/webhook/chat";

fn calls() -> &'static Mutex<Vec<Value>> {
    static CALLS: OnceLock<Mutex<Vec<Value>>> = OnceLock::new();
    CALLS.get_or_init(|| Mutex::new(Vec::new()))
}

/// The bodies the bot received for one conversation, oldest first.
pub(crate) fn calls_for(conversation_id: &str) -> Vec<Value> {
    calls()
        .lock()
        .unwrap()
        .iter()
        .filter(|c| c["conversationId"] == conversation_id)
        .cloned()
        .collect()
}

/// Binds the stub once per test process and serves it on its own thread.
pub(crate) fn ensure() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        let addr = std::env::var("CHAT_STUB_ADDR").expect("CHAT_STUB_ADDR is required");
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
    let (status, text) = if path == PATH {
        calls().lock().unwrap().push(body.clone());
        answer(&body).await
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

async fn answer(body: &Value) -> (u16, String) {
    let msg = body["userMsg"].as_str().unwrap_or_default();
    if msg.contains("FAIL500") {
        return (500, json!({ "error": "boom" }).to_string());
    }
    if msg.contains("SILENT") {
        return (200, "{}".to_string());
    }
    if msg.contains("SLOW") {
        tokio::time::sleep(Duration::from_millis(2500)).await;
    }
    if msg.contains("NEEDS_HUMAN") {
        let reply = json!({
            "output": "Te paso con una persona",
            "needsHuman": true,
            "needsHumanReason": "el cliente pidió un asesor",
        });
        return (200, reply.to_string());
    }
    if msg.contains("USAGE") {
        let reply = json!({
            "output": format!("echo: {msg}"),
            "procesamiento": {"modelo": msg, "tokens_entrada": 900, "tokens_salida": 40,
                              "costo_usd": 0.00123},
        });
        return (200, reply.to_string());
    }
    (200, json!({ "output": format!("echo: {msg}") }).to_string())
}
