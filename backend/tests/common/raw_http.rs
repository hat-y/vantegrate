//! Minimal raw-TCP HTTP/1.1 client for requests a well-behaved client library refuses to send
//! (garbage request lines, absolute-form targets, oversized headers). One request per
//! connection: the caller sends `Connection: close` or the server closes after an error.

// Shared by several test targets; each uses a subset of the helpers.
#![allow(dead_code)]

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

pub struct RawResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl RawResponse {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    pub fn json(&self) -> serde_json::Value {
        serde_json::from_slice(&self.body)
            .unwrap_or_else(|e| panic!("body is not JSON ({e}): {:?}", self.text()))
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

/// `host:port` of the server under test, from `TENANCY_BASE_URL` (e.g. `http://127.0.0.1:3918`).
pub fn server_addr() -> String {
    std::env::var("TENANCY_BASE_URL")
        .expect("TENANCY_BASE_URL is required")
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_string()
}

/// Writes `request` verbatim and reads the response until the server closes the connection
/// (or 10 s pass). Write errors are ignored: a server may answer and close before reading all
/// of an oversized request.
pub async fn exchange(request: &[u8]) -> RawResponse {
    let mut stream = TcpStream::connect(server_addr()).await.expect("connect");
    let _ = stream.write_all(request).await;
    let mut raw = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(10), async {
        let mut buf = [0u8; 4096];
        loop {
            match stream.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => raw.extend_from_slice(&buf[..n]),
            }
        }
    })
    .await;
    parse(&raw)
}

fn parse(raw: &[u8]) -> RawResponse {
    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .unwrap_or_else(|| panic!("no complete response: {:?}", String::from_utf8_lossy(raw)));
    let head = String::from_utf8_lossy(&raw[..split]).into_owned();
    let mut lines = head.split("\r\n");
    let status = lines
        .next()
        .and_then(|l| l.split(' ').nth(1))
        .and_then(|s| s.parse().ok())
        .unwrap_or_else(|| panic!("bad status line in {head:?}"));
    let headers = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
        .collect();
    RawResponse {
        status,
        headers,
        body: raw[split + 4..].to_vec(),
    }
}
