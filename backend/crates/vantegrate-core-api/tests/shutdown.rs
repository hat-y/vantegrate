//! Graceful shutdown with a bounded drain (in process, no database).

use std::time::{Duration, Instant};

use axum::Router;
use axum::routing::get;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use vantegrate_core_api::shutdown::{Outcome, serve};

fn app() -> Router {
    Router::new()
        .route(
            "/slow",
            get(|| async {
                tokio::time::sleep(Duration::from_millis(400)).await;
                "finished"
            }),
        )
        .route(
            "/hang",
            get(|| async {
                tokio::time::sleep(Duration::from_secs(60)).await;
                "never"
            }),
        )
}

/// Sends one request in the background; resolves to the raw response (or "" if cut off).
async fn request(addr: std::net::SocketAddr, path: &str) -> tokio::task::JoinHandle<String> {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream
        .write_all(
            format!("GET {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").as_bytes(),
        )
        .await
        .unwrap();
    tokio::spawn(async move {
        let mut raw = Vec::new();
        let _ = stream.read_to_end(&mut raw).await;
        String::from_utf8_lossy(&raw).into_owned()
    })
}

#[tokio::test]
async fn in_flight_requests_finish_then_the_server_stops_accepting() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(serve(
        listener,
        app(),
        async move {
            let _ = stopped.await;
        },
        Duration::from_secs(10),
    ));

    let in_flight = request(addr, "/slow").await;
    tokio::time::sleep(Duration::from_millis(100)).await; // the request is being handled
    stop.send(()).unwrap();

    let response = in_flight.await.unwrap();
    assert!(
        response.starts_with("HTTP/1.1 200") && response.ends_with("finished"),
        "{response:?}"
    );
    assert_eq!(server.await.unwrap().unwrap(), Outcome::Drained);
    assert!(
        TcpStream::connect(addr).await.is_err(),
        "no new connections after shutdown"
    );
}

#[tokio::test]
async fn a_request_that_never_finishes_is_abandoned_after_the_drain_timeout() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(serve(
        listener,
        app(),
        async move {
            let _ = stopped.await;
        },
        Duration::from_millis(300),
    ));

    let _hung = request(addr, "/hang").await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    let signalled = Instant::now();
    stop.send(()).unwrap();

    let outcome = tokio::time::timeout(Duration::from_secs(5), server)
        .await
        .expect("serve must return within the drain bound, not wait 60 s")
        .unwrap()
        .unwrap();
    assert_eq!(outcome, Outcome::DrainTimedOut);
    let waited = signalled.elapsed();
    assert!(
        waited >= Duration::from_millis(250),
        "drained for only {waited:?}"
    );
}
