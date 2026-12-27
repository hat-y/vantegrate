//! A server stopped in the middle of a model call still leaves what the call cost: the test starts
//! one of its own, holds the provider's stream and sends it SIGTERM.

use std::process::{Child, Command, Stdio};

use super::agent::{model, spent, turn};
use super::*;

/// A server of the test's own; killed if the test fails before stopping it.
pub(crate) struct Server(Child);

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

impl Server {
    async fn start(drain_secs: u32) -> Self {
        let mut command = Self::command();
        command
            .env("SHUTDOWN_DRAIN_SECS", drain_secs.to_string())
            .stdout(Stdio::null());
        Self::spawn(command).await
    }

    /// One that holds channel secrets and counts up to `failures` bad webhook signatures.
    pub(crate) async fn limited(failures: u32) -> Self {
        let mut command = Self::webhook(failures);
        command.stdout(Stdio::null());
        Self::spawn(command).await
    }

    /// [`Self::limited`], writing its log to `log`.
    pub(crate) async fn logging(failures: u32, log: &std::path::Path) -> Self {
        let mut command = Self::webhook(failures);
        command.stdout(std::fs::File::create(log).unwrap());
        Self::spawn(command).await
    }

    pub(crate) fn webhook(failures: u32) -> Command {
        let mut command = Self::command();
        command
            // The fake master key `run-rust.sh` gives the servers.
            .env(
                "CHANNEL_SECRETS_KEY",
                "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
            )
            .env("WEBHOOK_AUTH_FAIL_IP_MAX", failures.to_string())
            .env("LOG_FILTER", "info");
        command
    }

    fn command() -> Command {
        let addr = env("RESTART_ADDR");
        let mut command = Command::new(env("SERVER_BIN"));
        command
            .arg("serve")
            .env_clear()
            .env("DATABASE_URL", env("APP_DATABASE_URL"))
            .env("BIND_ADDR", &addr)
            .env("BASE_DOMAIN", "localhost")
            .env("JWT_SECRET", env("JWT_SECRET"))
            .env("DATABASE_POOL_MAX", "4")
            .env(
                "CHAT_OPENROUTER_URL",
                format!("http://{}", env("OPENROUTER_STUB_ADDR")),
            )
            .env("CHAT_OPENROUTER_KEY", env("OPENROUTER_KEY"))
            // It shares the queue of the other servers: a job it claims must reach the same flow.
            .env("N8N_WEBHOOK_URL", env("CHAT_STUB_URL"))
            .env("N8N_WEBHOOK_TOKEN", env("N8N_WEBHOOK_TOKEN"))
            .env("CHAT_DISPATCH_ENABLED", "false")
            .env("EMAIL_IMAP_ENABLED", "false")
            .stderr(Stdio::null());
        command
    }

    pub(crate) async fn spawn(mut command: Command) -> Self {
        let server = Self(command.spawn().expect("start the server"));
        wait_until("the server", 30, || async {
            reqwest::get(format!("http://{}/readyz", env("RESTART_ADDR")))
                .await
                .is_ok_and(|r| r.status().is_success())
        })
        .await;
        server
    }

    /// Asks it to stop and waits until it takes no more requests.
    async fn terminate(&mut self) {
        let status = Command::new("kill")
            .args(["-TERM", &self.0.id().to_string()])
            .status()
            .unwrap();
        assert!(status.success());
        wait_until("the server to stop accepting", 30, || async {
            tokio::net::TcpStream::connect(env("RESTART_ADDR"))
                .await
                .is_err()
        })
        .await;
    }

    async fn exited(&mut self) {
        let child = &mut self.0;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        while child.try_wait().unwrap().is_none() {
            assert!(
                std::time::Instant::now() < deadline,
                "the server never left"
            );
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }
}

/// A streamed call to the test's server, read up to its first bytes.
async fn held_call(pass: &str, model: &str) -> reqwest::Response {
    let body = json!({"model": model, "stream": true,
                      "messages": [{"role": "user", "content": "hola"}]});
    let mut res = reqwest::Client::new()
        .post(format!(
            "http://{}/api/v1/agent/llm/chat/completions",
            env("RESTART_ADDR")
        ))
        .header("host", ACME)
        .bearer_auth(pass)
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 200);
    assert!(res.chunk().await.unwrap().is_some());
    res
}

#[tokio::test]
#[ignore = "requires the contract harness (SERVER_BIN, APP_DATABASE_URL, RESTART_ADDR)"]
async fn a_server_that_stops_in_the_middle_of_a_call_still_stores_its_cost() {
    let t = turn(ACME).await;
    let pool = sql().await;

    // The caller leaves and the server is told to stop: it waits for the provider.
    let mark = ai_ledger::mark(&pool).await;
    let finished = model("held-stream");
    let mut server = Server::start(20).await;
    drop(held_call(&t.pass, &finished).await);
    server.terminate().await;
    openrouter::release();
    server.exited().await;
    assert_eq!(
        spent(&pool, "acme", mark, &finished).await,
        [(
            Some("sellium".to_string()),
            None,
            finished.clone(),
            700,
            30,
            500,
            true
        )]
    );

    // A provider that never ends: at the limit the call is cut and stored with an unknown cost.
    let mark = ai_ledger::mark(&pool).await;
    let endless = model("held-stream");
    let mut server = Server::start(1).await;
    drop(held_call(&t.pass, &endless).await);
    server.terminate().await;
    server.exited().await;
    assert_eq!(
        spent(&pool, "acme", mark, &endless).await,
        [(
            Some("sellium".to_string()),
            None,
            endless.clone(),
            0,
            0,
            0,
            false
        )]
    );
    openrouter::release();
}
