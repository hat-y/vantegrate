//! A local stand-in for the media side of graph.facebook.com. `run-rust.sh` points the server under
//! test at it (`META_GRAPH_BASE_URL=http://$META_STUB_ADDR/v25.0`) and this test process serves it:
//!
//! - `GET /v25.0/{media_id}` answers `{ url, mime_type, file_size }` for a registered media (the URL
//!   points back at this stub) and Meta's error 100 (HTTP 400) for any other id;
//! - `GET /files/{media_id}` answers the registered bytes.
//!
//! Every request is counted per media id and its `Authorization` header is kept.

use std::collections::HashMap;
use std::net::TcpListener as StdListener;
use std::sync::{Mutex, OnceLock};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

#[derive(Default)]
struct State {
    files: HashMap<String, (String, Vec<u8>)>,
    requests: HashMap<String, Vec<String>>,
}

fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(Mutex::default)
}

/// Makes `media_id` downloadable with the given declared type and bytes.
pub(crate) fn register(media_id: &str, mime: &str, bytes: Vec<u8>) {
    state()
        .lock()
        .unwrap()
        .files
        .insert(media_id.to_string(), (mime.to_string(), bytes));
}

/// The `Authorization` headers of the requests for `media_id` (both the lookup and the file).
pub(crate) fn requests_for(media_id: &str) -> Vec<String> {
    state()
        .lock()
        .unwrap()
        .requests
        .get(media_id)
        .cloned()
        .unwrap_or_default()
}

fn addr() -> String {
    std::env::var("META_STUB_ADDR").expect("META_STUB_ADDR is required")
}

pub(crate) fn ensure() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        let addr = addr();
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
    let mut chunk = [0u8; 8192];
    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let head = String::from_utf8_lossy(&buf).to_string();
    let path = head
        .split_whitespace()
        .nth(1)
        .unwrap_or_default()
        .to_string();
    let authorization = head
        .lines()
        .find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.eq_ignore_ascii_case("authorization")
                .then(|| v.trim().to_string())
        })
        .unwrap_or_default();
    let (status, content_type, body) = answer(&path, authorization);
    let mut reply = format!(
        "HTTP/1.1 {status} X\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    reply.extend_from_slice(&body);
    stream.write_all(&reply).await?;
    stream.shutdown().await
}

fn answer(path: &str, authorization: String) -> (u16, &'static str, Vec<u8>) {
    let mut s = state().lock().unwrap();
    if let Some(id) = path.strip_prefix("/files/") {
        s.requests
            .entry(id.to_string())
            .or_default()
            .push(authorization);
        return match s.files.get(id) {
            Some((_, bytes)) => (200, "application/octet-stream", bytes.clone()),
            None => (404, "application/json", b"{}".to_vec()),
        };
    }
    let id = path.rsplit('/').next().unwrap_or_default().to_string();
    s.requests
        .entry(id.clone())
        .or_default()
        .push(authorization);
    match s.files.get(&id) {
        Some((mime, bytes)) => {
            let body = serde_json::json!({
                "url": format!("http://{}/files/{id}", addr()),
                "mime_type": mime,
                "file_size": bytes.len(),
            });
            (200, "application/json", body.to_string().into_bytes())
        }
        None => {
            let body =
                serde_json::json!({"error": {"message": "Unsupported get request", "code": 100}});
            (400, "application/json", body.to_string().into_bytes())
        }
    }
}
