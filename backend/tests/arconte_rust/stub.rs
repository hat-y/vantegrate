//! A local stand-in for the n8n Arconte workflow. `run-rust.sh` points the server under test at it
//! (`N8N_ARCONTE_WEBHOOK_URL=http://$ARCONTE_STUB_ADDR/webhook/arconte`) and this test process serves
//! it; the model id of each request picks the behavior (the real workflow gets arbitrary ids):
//!
//! - `ok/*` an extraction with metrics; `rename/*` the same, reporting another model name;
//! - `echo/*` the received members echoed back (prompt, mime, base64 length, body keys);
//! - `delay/<ms>` waits, then `ok`; `slow/*` waits 4 s (longer than the server's 1.5 s timeout);
//! - `fail/http500`, `fail/okfalse` (n8n `ok: false`), `fail/garbage` (200 that is not JSON),
//!   `fail/nodoc` (`ok: true` without a documento).

use std::net::TcpListener as StdListener;
use std::sync::OnceLock;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

pub(crate) const WEBHOOK_PATH: &str = "/webhook/arconte";

/// Binds the stub once per test process (idempotent) and serves it on its own thread, so it
/// outlives the per-test runtimes.
pub(crate) fn ensure() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        let addr = std::env::var("ARCONTE_STUB_ADDR").expect("ARCONTE_STUB_ADDR is required");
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
    let (status, text) = if path == WEBHOOK_PATH {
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

fn ok(documento: Value, reported: &str) -> (u16, String) {
    let body = json!({
        "ok": true,
        "documento": documento,
        "procesamiento": {
            "modelo": reported, "tipo_archivo": "pdf", "tokens_entrada": 120,
            "tokens_salida": 30, "costo_usd": 0.0012, "costo_por_1000_docs_usd": 1.2,
            "latencia_ms": 850
        }
    });
    (200, body.to_string())
}

async fn answer(body: &Value) -> (u16, String) {
    let model = body["model"].as_str().unwrap_or_default();
    let base64_len = body["base64"].as_str().map_or(0, str::len);
    match model.split_once('/') {
        Some(("ok", _)) => ok(
            json!({"model": model, "total": 100, "base64Len": base64_len}),
            model,
        ),
        Some(("rename", _)) => ok(json!({"model": model}), "reported/model"),
        Some(("echo", _)) => {
            let mut keys: Vec<&String> = body.as_object().unwrap().keys().collect();
            keys.sort();
            let doc = json!({
                "prompt": body.get("prompt").cloned().unwrap_or(Value::Null),
                "hasPrompt": body.get("prompt").is_some(),
                "mime": body["mime"], "base64Len": base64_len, "keys": keys,
            });
            ok(doc, model)
        }
        Some(("delay", ms)) => {
            tokio::time::sleep(Duration::from_millis(ms.parse().unwrap_or(0))).await;
            ok(json!({"model": model}), model)
        }
        Some(("slow", _)) => {
            tokio::time::sleep(Duration::from_secs(4)).await;
            ok(json!({"model": model}), model)
        }
        Some(("fail", "http500")) => (500, json!({"error": "boom"}).to_string()),
        Some(("fail", "okfalse")) => (
            200,
            json!({"ok": false, "error": "rate limited",
                   "procesamiento": {"latencia_ms": 7, "tokens_entrada": 5}})
            .to_string(),
        ),
        Some(("fail", "garbage")) => (200, "this is not json".to_string()),
        Some(("fail", "nodoc")) => (200, json!({"ok": true}).to_string()),
        _ => (400, json!({"error": "unknown stub model"}).to_string()),
    }
}
