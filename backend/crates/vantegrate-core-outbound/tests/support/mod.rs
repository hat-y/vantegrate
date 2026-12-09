//! A local stub upstream: an axum server on 127.0.0.1:0 that records what it receives.
#![allow(dead_code)] // each test binary uses a different part

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::Response;
use vantegrate_core_outbound::{Outbound, OutboundConfig};

#[derive(Clone, Debug)]
pub struct Seen {
    pub path: String,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

/// What the stub answers.
#[derive(Clone)]
pub enum Reply {
    Json(StatusCode, &'static str),
    Raw(StatusCode, Vec<u8>),
    Redirect,
    /// Waits this long before answering 200 `{}`.
    Slow(Duration),
}

#[derive(Clone)]
struct Stub {
    reply: Reply,
    seen: Arc<Mutex<Vec<Seen>>>,
    hits: Arc<AtomicUsize>,
}

pub struct Server {
    pub url: String,
    seen: Arc<Mutex<Vec<Seen>>>,
    hits: Arc<AtomicUsize>,
}

impl Server {
    pub fn hits(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }

    pub fn last(&self) -> Seen {
        self.seen
            .lock()
            .unwrap()
            .last()
            .cloned()
            .expect("no request seen")
    }
}

async fn handle(State(stub): State<Stub>, req: Request) -> Response {
    let (parts, body) = req.into_parts();
    let body = axum::body::to_bytes(body, usize::MAX)
        .await
        .unwrap_or_default();
    stub.hits.fetch_add(1, Ordering::SeqCst);
    stub.seen.lock().unwrap().push(Seen {
        path: parts.uri.path().to_string(),
        headers: parts.headers,
        body: body.to_vec(),
    });
    match stub.reply {
        Reply::Json(status, text) => Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(text))
            .unwrap(),
        Reply::Raw(status, bytes) => Response::builder()
            .status(status)
            .body(Body::from(bytes))
            .unwrap(),
        Reply::Redirect => Response::builder()
            .status(StatusCode::FOUND)
            .header(header::LOCATION, "/elsewhere")
            .body(Body::empty())
            .unwrap(),
        Reply::Slow(d) => {
            tokio::time::sleep(d).await;
            Response::new(Body::from("{}"))
        }
    }
}

pub async fn serve(reply: Reply) -> Server {
    let stub = Stub {
        reply,
        seen: Arc::default(),
        hits: Arc::default(),
    };
    let server = Server {
        url: String::new(),
        seen: stub.seen.clone(),
        hits: stub.hits.clone(),
    };
    let app = Router::new().fallback(handle).with_state(stub);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    Server { url, ..server }
}

/// A server that answers 200 with a chunked body of `total` bytes and no `Content-Length`.
pub async fn serve_chunked(total: usize) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                return;
            };
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let _ = sock.read(&mut buf).await;
                let _ = sock
                    .write_all(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n")
                    .await;
                for _ in 0..total / 1024 {
                    if sock.write_all(b"400\r\n").await.is_err()
                        || sock.write_all(&[b'x'; 1024]).await.is_err()
                        || sock.write_all(b"\r\n").await.is_err()
                    {
                        return;
                    }
                }
                let _ = sock.write_all(b"0\r\n\r\n").await;
            });
        }
    });
    url
}

/// A URL nobody listens on.
pub async fn closed_port_url() -> String {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    drop(l);
    url
}

pub const API_KEY: &str = "sk-or-test-key-0123456789abcdef";

pub fn outbound(vars: &[(&str, &str)]) -> Outbound {
    let vars: Vec<(String, String)> = vars
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    let config =
        OutboundConfig::from_lookup(|k| vars.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone()))
            .unwrap();
    Outbound::new(&config).unwrap()
}

pub fn openrouter_env<'a>(url: &'a str, extra: &[(&'a str, &'a str)]) -> Vec<(&'a str, &'a str)> {
    let mut v = vec![
        ("CHAT_OPENROUTER_URL", url),
        ("CHAT_OPENROUTER_KEY", API_KEY),
    ];
    v.extend_from_slice(extra);
    v
}
