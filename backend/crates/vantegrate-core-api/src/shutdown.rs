//! Graceful shutdown: stop accepting on SIGINT/SIGTERM, let in-flight requests finish, but never
//! wait longer than the configured drain timeout.

use std::future::{Future, IntoFuture};
use std::io;
use std::time::Duration;

use axum::Router;
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Every in-flight request finished before the drain timeout.
    Drained,
    /// The drain timeout elapsed first; remaining requests were abandoned.
    DrainTimedOut,
}

/// Installs the SIGINT and SIGTERM handlers immediately (so a signal sent right after this
/// returns is not missed) and returns a future that resolves with the signal name.
pub fn signal_listener() -> io::Result<impl Future<Output = &'static str> + Send + 'static> {
    let mut int = signal(SignalKind::interrupt())?;
    let mut term = signal(SignalKind::terminate())?;
    Ok(async move {
        tokio::select! {
            _ = int.recv() => "SIGINT",
            _ = term.recv() => "SIGTERM",
        }
    })
}

/// Serves `app` until `shutdown` resolves, then drains for at most `drain`.
pub async fn serve(
    listener: TcpListener,
    app: Router,
    shutdown: impl Future<Output = ()> + Send + 'static,
    drain: Duration,
) -> io::Result<Outcome> {
    let (signalled_tx, signalled_rx) = tokio::sync::oneshot::channel::<()>();
    // `ConnectInfo` gives handlers the socket peer (rate limiting keys on the client address).
    let server = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown.await;
        let _ = signalled_tx.send(());
    })
    .into_future();
    tokio::select! {
        result = server => result.map(|()| Outcome::Drained),
        () = async {
            // Only starts counting once shutdown was requested.
            if signalled_rx.await.is_ok() {
                tokio::time::sleep(drain).await;
            } else {
                std::future::pending::<()>().await;
            }
        } => Ok(Outcome::DrainTimedOut),
    }
}
