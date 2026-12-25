//! A local stand-in for OpenRouter. `run-rust.sh` points the server under test at it
//! (`CHAT_OPENROUTER_URL=http://$OPENROUTER_STUB_ADDR`) and this test process serves
//! `/api/v1/chat/completions`; the model id of each request picks the behavior. It also listens on
//! `OLD_WEBHOOK_ADDR`, the retired Arconte webhook the server is still configured with.
//!
//! - `ok/*` an extraction with its usage; `rename/*` the same, reporting another model name;
//! - `echo/*` the received prompt, mime and file length echoed back;
//! - `delay/<ms>` waits, then `ok`; `slow/*` waits 12 s (longer than a 10 s `timeoutSec`);
//! - `fence/json`, `fence/plain`: the answer inside a ``` fence;
//! - `fail/<status>` answers that HTTP status, `fail/okfalse` (200 with an `error`),
//!   `fail/garbage` (200 that is not JSON), `fail/prose` (an answer that is not JSON),
//!   `fail/nodoc` (JSON that is not an object).

use std::net::TcpListener as StdListener;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const COMPLETIONS_PATH: &str = "/api/v1/chat/completions";

static LOG: Mutex<Vec<Value>> = Mutex::new(Vec::new());
static OLD_WEBHOOK: AtomicUsize = AtomicUsize::new(0);

/// The bodies received for `model`, oldest first.
pub(crate) fn bodies_for(model: &str) -> Vec<Value> {
    LOG.lock()
        .unwrap()
        .iter()
        .filter(|b| b["model"] == model)
        .cloned()
        .collect()
}

/// Calls received on the retired webhook's address.
pub(crate) fn old_webhook_hits() -> usize {
    OLD_WEBHOOK.load(Ordering::SeqCst)
}

fn bind(name: &str) -> StdListener {
    let addr = std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"));
    let listener = StdListener::bind(&addr).unwrap_or_else(|e| panic!("bind {addr}: {e}"));
    listener.set_nonblocking(true).unwrap();
    listener
}

/// Binds the stub once per test process (idempotent) and serves it on its own thread, so it
/// outlives the per-test runtimes.
pub(crate) fn ensure() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        let listener = bind("OPENROUTER_STUB_ADDR");
        let old = bind("OLD_WEBHOOK_ADDR");
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .unwrap();
            rt.block_on(async move {
                let old = TcpListener::from_std(old).unwrap();
                tokio::spawn(async move {
                    loop {
                        if old.accept().await.is_ok() {
                            OLD_WEBHOOK.fetch_add(1, Ordering::SeqCst);
                        }
                    }
                });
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
    let (status, text) = if path == COMPLETIONS_PATH {
        LOG.lock().unwrap().push(body.clone());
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

fn completion(content: &str, reported: &str) -> (u16, String) {
    let body = json!({
        "model": reported,
        "choices": [{"message": {"role": "assistant", "content": content}}],
        "usage": {"prompt_tokens": 120, "completion_tokens": 30, "cost": 0.0012}
    });
    (200, body.to_string())
}

fn ok(documento: Value, reported: &str) -> (u16, String) {
    completion(&documento.to_string(), reported)
}

async fn answer(body: &Value) -> (u16, String) {
    let model = body["model"].as_str().unwrap_or_default();
    let content = &body["messages"][0]["content"];
    let url = content[1]["file"]["file_data"]
        .as_str()
        .or_else(|| content[1]["image_url"]["url"].as_str())
        .unwrap_or_default();
    let (mime, data) = url
        .strip_prefix("data:")
        .and_then(|u| u.split_once(";base64,"))
        .unwrap_or_default();
    match model.split_once('/') {
        Some(("ok", _)) => ok(
            json!({"model": model, "total": 100, "base64Len": data.len()}),
            model,
        ),
        Some(("rename", _)) => ok(json!({"model": model}), "reported/model"),
        Some(("echo", _)) => ok(
            json!({"prompt": content[0]["text"], "mime": mime, "base64Len": data.len()}),
            model,
        ),
        Some(("delay", ms)) => {
            tokio::time::sleep(Duration::from_millis(ms.parse().unwrap_or(0))).await;
            ok(json!({"model": model}), model)
        }
        Some(("slow", _)) => {
            tokio::time::sleep(Duration::from_secs(12)).await;
            ok(json!({"model": model}), model)
        }
        Some(("fence", word)) => {
            let word = if word == "json" { "json" } else { "" };
            completion(&format!("```{word}\n{{\"total\": 100}}\n```"), model)
        }
        Some(("fail", "okfalse")) => (
            200,
            json!({"error": {"message": "rate limited"}, "usage": {"prompt_tokens": 5}})
                .to_string(),
        ),
        Some(("fail", "garbage")) => (200, "this is not json".to_string()),
        Some(("fail", "prose")) => completion("No pude leer el documento.", model),
        Some(("fail", "nodoc")) => completion("[1]", model),
        Some(("fail", status)) => (
            status.parse().unwrap_or(400),
            json!({"error": {"message": "SECRET-PROVIDER-TEXT"}}).to_string(),
        ),
        _ => (400, json!({"error": "unknown stub model"}).to_string()),
    }
}
