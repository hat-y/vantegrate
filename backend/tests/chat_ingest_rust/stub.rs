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
//! - contains `BUY`: asks Vantegrate for the conversation's customer with the turn's pass and says
//!   the status and problem code it got; with `HOLD` too, it answers only once released;
//! - contains `TRYALL`: tries every route of the flow with the pass and says the statuses;
//! - contains `GATEWAY`: asks Vantegrate's model gateway twice with the turn's pass (model
//!   `plain#<userMsg>`), then answers with a `procesamiento` of its own;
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

/// `(conversation id, Authorization header)` of every call.
type Bearers = Mutex<Vec<(Value, Option<String>)>>;

fn bearers() -> &'static Bearers {
    static BEARERS: OnceLock<Bearers> = OnceLock::new();
    BEARERS.get_or_init(|| Mutex::new(Vec::new()))
}

/// The `Authorization` headers of the calls for one conversation.
#[allow(dead_code)] // only the ingestion suite reads it
pub(crate) fn bearers_for(conversation_id: &str) -> Vec<Option<String>> {
    bearers()
        .lock()
        .unwrap()
        .iter()
        .filter(|c| c.0 == conversation_id)
        .map(|c| c.1.clone())
        .collect()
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

fn held() -> &'static tokio::sync::Semaphore {
    static HELD: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(0);
    &HELD
}

/// Lets one held turn answer.
#[allow(dead_code)] // only the ingestion suite holds turns
pub(crate) fn release() {
    held().add_permits(1);
}

/// The body of the call that carried `message`.
#[allow(dead_code)] // only the ingestion suite reads it
pub(crate) fn call_with_message(message: &str) -> Value {
    calls()
        .lock()
        .unwrap()
        .iter()
        .find(|c| c["userMsg"] == message)
        .cloned()
        .expect("the flow was called")
}

/// One request of the flow with its turn's pass; `(status, problem code)`.
async fn with_pass(
    body: &Value,
    method: reqwest::Method,
    path: &str,
    sent: Value,
) -> (u16, String) {
    let host = format!("{}.localhost", body["tenant"].as_str().unwrap_or_default());
    let url = format!(
        "{}{path}",
        std::env::var("TENANCY_BASE_URL").expect("TENANCY_BASE_URL is required")
    );
    let mut request = reqwest::Client::new()
        .request(method.clone(), url)
        .header("host", host)
        .bearer_auth(body["turnPass"].as_str().unwrap_or_default());
    if method == reqwest::Method::POST {
        request = request.json(&sent);
    }
    let Ok(res) = request.send().await else {
        return (0, String::new());
    };
    let status = res.status().as_u16();
    let answer: Value = res.json().await.unwrap_or(Value::Null);
    (
        status,
        answer["code"].as_str().unwrap_or_default().to_string(),
    )
}

/// Everything a flow may try, in one order; the statuses it got.
async fn try_all(body: &Value, msg: &str) -> Vec<u16> {
    use reqwest::Method;
    let product = uuid::Uuid::now_v7();
    let (bot, wa) = (body["botId"].as_str().unwrap_or_default(), &body["waId"]);
    let items = json!([{"productId": product, "qty": 1}]);
    let requests = [
        (
            Method::GET,
            format!("/api/assistant-runtime-configs/{bot}/published"),
            Value::Null,
        ),
        (
            Method::POST,
            "/api/v1/n8n/orders/preview".into(),
            json!({"items": items}),
        ),
        (
            Method::POST,
            "/api/v1/agent/llm/chat/completions".into(),
            json!({"model": format!("plain#{msg}"), "messages": [{"role": "user", "content": msg}]}),
        ),
        (
            Method::POST,
            "/api/customers/from-agent".into(),
            json!({"displayName": "Prueba", "channel": "Web", "phone": "5491100001111", "sessionId": wa}),
        ),
        (
            Method::POST,
            "/api/v1/n8n/orders/from-agent".into(),
            json!({"customerId": product, "items": items}),
        ),
        (
            Method::POST,
            "/api/chat/display-name".into(),
            json!({"manyChatId": wa, "displayName": "Prueba"}),
        ),
        (
            Method::POST,
            "/api/chat/needs-human".into(),
            json!({"manyChatId": wa, "errorSummary": "prueba"}),
        ),
    ];
    let mut statuses = Vec::new();
    for (method, path, sent) in requests {
        statuses.push(with_pass(body, method, &path, sent).await.0);
    }
    statuses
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
        let bearer = head.lines().find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.eq_ignore_ascii_case("authorization")
                .then(|| v.trim().to_string())
        });
        bearers()
            .lock()
            .unwrap()
            .push((body["conversationId"].clone(), bearer));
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
    if msg.contains("TRYALL") {
        let reply = json!({
            "output": format!("tried {:?}: {msg}", try_all(body, msg).await),
            "procesamiento": {"modelo": format!("flow#{msg}"), "costo_usd": 0.5},
        });
        return (200, reply.to_string());
    }
    if msg.contains("BUY") {
        let sent = json!({"displayName": "Ana", "channel": body["channel"],
                          "phone": body["waId"], "sessionId": body["waId"]});
        let (status, code) = with_pass(
            body,
            reqwest::Method::POST,
            "/api/customers/from-agent",
            sent,
        )
        .await;
        if msg.contains("HOLD")
            && let Ok(permit) = held().acquire().await
        {
            permit.forget();
        }
        let reply = json!({ "output": format!("buy {status} {code}: {msg}") });
        return (200, reply.to_string());
    }
    if msg.contains("GATEWAY") {
        let pass = body["turnPass"].as_str().unwrap_or_default();
        let host = format!("{}.localhost", body["tenant"].as_str().unwrap_or_default());
        let request = json!({"model": format!("plain#{msg}"),
                             "messages": [{"role": "user", "content": msg}]});
        let mut statuses = Vec::new();
        for _ in 0..2 {
            let url = format!(
                "{}/api/v1/agent/llm/chat/completions",
                std::env::var("TENANCY_BASE_URL").expect("TENANCY_BASE_URL is required")
            );
            let res = reqwest::Client::new()
                .post(url)
                .header("host", &host)
                .bearer_auth(pass)
                .json(&request)
                .send()
                .await;
            statuses.push(res.map_or(0, |r| r.status().as_u16()));
        }
        let reply = json!({
            "output": format!("gateway {statuses:?}: {msg}"),
            "procesamiento": {"modelo": format!("flow#{msg}"), "costo_usd": 0.5},
        });
        return (200, reply.to_string());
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
