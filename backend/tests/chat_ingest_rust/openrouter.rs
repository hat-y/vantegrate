//! A local stand-in for OpenRouter (`OPENROUTER_STUB_ADDR`, the main server's `CHAT_OPENROUTER_URL`)
//! for the model gateway. The part of the model name before `#` picks the behaviour; the rest only
//! tells the tests' calls apart. Every request is recorded with its bearer key.

use std::net::TcpListener as StdListener;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;

/// What the provider said that must never reach the flow.
pub(crate) const PROVIDER_TEXT: &str = "PROVIDER-PRIVATE-TEXT";

/// A non-streamed answer with a tool call, in a spacing no serializer would reproduce.
pub(crate) fn plain_answer(model: &str) -> String {
    format!(
        "{{\"id\": \"gen-1\",  \"model\":\"{model}\",\"choices\":[{{\"index\":0,\"finish_reason\":\"tool_calls\",\"message\":{{\"role\":\"assistant\",\"content\":null,\"tool_calls\":[{{\"id\":\"call_1\",\"type\":\"function\",\"function\":{{\"name\":\"ver_pedido\",\"arguments\":\"{{\\\"n\\\": 1}}\"}}}}]}}}}],\n \"usage\":{{\"prompt_tokens\":900,\"completion_tokens\":40,\"cost\":0.00123}}}}\n"
    )
}

/// The events of a streamed answer: a keep-alive comment, a tool call in two deltas, the usage.
pub(crate) fn stream_events(model: &str) -> Vec<String> {
    vec![
        ": OPENROUTER PROCESSING\n\n".to_string(),
        format!(
            "data: {{\"model\":\"{model}\",\"choices\":[{{\"delta\":{{\"role\":\"assistant\",\"tool_calls\":[{{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{{\"name\":\"ver_pedido\",\"arguments\":\"{{\"}}}}]}}}}]}}\n\n"
        ),
        "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"}\"}}]},\"finish_reason\":\"tool_calls\"}]}\n\n".to_string(),
        "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":700,\"completion_tokens\":30,\"cost\":0.0005}}\n\n".to_string(),
        "data: [DONE]\n\n".to_string(),
    ]
}

/// Lets one held stream finish.
pub(crate) fn release() {
    held().add_permits(1);
}

fn held() -> &'static Semaphore {
    static HELD: Semaphore = Semaphore::const_new(0);
    &HELD
}

/// `(bearer key, request body)`.
fn calls() -> &'static Mutex<Vec<(String, Value)>> {
    static CALLS: OnceLock<Mutex<Vec<(String, Value)>>> = OnceLock::new();
    CALLS.get_or_init(|| Mutex::new(Vec::new()))
}

pub(crate) fn calls_for(model: &str) -> Vec<(String, Value)> {
    calls()
        .lock()
        .unwrap()
        .iter()
        .filter(|c| c.1["model"] == model)
        .cloned()
        .collect()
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
    let key = header("authorization")
        .and_then(|v| v.strip_prefix("Bearer ").map(str::to_string))
        .unwrap_or_default();
    let model = body["model"].as_str().unwrap_or_default().to_string();
    calls().lock().unwrap().push((key, body));
    let kind = model.split('#').next().unwrap_or_default();
    match kind {
        "stream" | "slow-stream" | "error-stream" | "held-stream" => {
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n")
                .await?;
            let mut events = stream_events(&model);
            if kind == "error-stream" {
                events.truncate(2);
                events.push(format!(
                    "data: {{\"error\":{{\"code\":429,\"message\":\"{PROVIDER_TEXT}\"}},\"choices\":[{{\"delta\":{{}},\"finish_reason\":\"error\"}}]}}\n\n"
                ));
            }
            for (i, event) in events.iter().enumerate() {
                // The client of a slow stream may be gone: the provider keeps sending.
                if stream.write_all(event.as_bytes()).await.is_err() {
                    break;
                }
                stream.flush().await?;
                if kind == "slow-stream" && i == 1 {
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                }
                if kind == "held-stream"
                    && i == 1
                    && let Ok(permit) = held().acquire().await
                {
                    permit.forget();
                }
            }
            stream.shutdown().await
        }
        _ => {
            let failure = format!("{{\"error\":{{\"message\":\"{PROVIDER_TEXT}\"}}}}");
            let (status, extra, text) = match kind {
                "fail-429" => (429, "Retry-After: 7\r\n", failure),
                "fail-402" => (402, "", failure),
                "fail-401" => (401, "", failure),
                "fail-500" => (500, "", failure),
                "error-200" => (
                    200,
                    "",
                    format!("{{\"error\":{{\"code\":429,\"message\":\"{PROVIDER_TEXT}\"}}}}"),
                ),
                "junk" => (200, "", "<html>nothing useful</html>".to_string()),
                "slow" => {
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                    (200, "", plain_answer(&model))
                }
                _ => (200, "", plain_answer(&model)),
            };
            let reply = format!(
                "HTTP/1.1 {status} X\r\n{extra}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
                text.len()
            );
            stream.write_all(reply.as_bytes()).await?;
            stream.shutdown().await
        }
    }
}
