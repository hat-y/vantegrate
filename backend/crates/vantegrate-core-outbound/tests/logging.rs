//! Logging of outbound calls. Its own test binary: tracing caches callsite interest globally, so
//! a scoped subscriber is only reliable when no other test runs in the process.

mod support;

use axum::http::StatusCode;
use serde_json::json;
use support::{API_KEY, Reply, openrouter_env, outbound, serve};
use vantegrate_core_outbound::{ChatCompletionRequest, ChatMessage, ChatRole};

const OK_BODY: &str = r#"{"choices":[{"message":{"content":"hola"}}]}"#;

fn request() -> ChatCompletionRequest {
    ChatCompletionRequest {
        messages: vec![ChatMessage {
            role: ChatRole::User,
            content: "PRIVATE-PROMPT".into(),
        }],
        ..Default::default()
    }
}

#[derive(Clone, Default)]
struct Capture(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for Capture {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Capture {
    type Writer = Capture;
    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

#[tokio::test(flavor = "current_thread")]
async fn calls_log_target_host_status_and_latency_and_nothing_secret() {
    let capture = Capture::default();
    let subscriber = tracing_subscriber::fmt()
        .json()
        .with_max_level(tracing::Level::INFO)
        .with_writer(capture.clone())
        .finish();
    let _guard = tracing::subscriber::set_default(subscriber);

    let ok = serve(Reply::Json(StatusCode::OK, OK_BODY)).await;
    let o = outbound(&openrouter_env(&ok.url, &[]));
    o.openrouter().unwrap().complete(&request()).await.unwrap();
    let bad = serve(Reply::Json(
        StatusCode::BAD_GATEWAY,
        r#"{"leak":"BODY-LEAK"}"#,
    ))
    .await;
    let o = outbound(&[(
        "N8N_WEBHOOK_URL",
        &format!("{}/webhook/tok-SECRET", bad.url),
    )]);
    let _ = o
        .n8n()
        .unwrap()
        .post(&json!({"chatInput": "PRIVATE-INPUT"}))
        .await;

    let logs = String::from_utf8(capture.0.lock().unwrap().clone()).unwrap();
    let lines: Vec<serde_json::Value> = logs
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let find = |target: &str, status: u64| {
        lines
            .iter()
            .find(|l| l["fields"]["upstream"] == target && l["fields"]["status"] == status)
    };
    let line = find("OpenRouter", 200).unwrap_or_else(|| panic!("no OpenRouter line in {logs}"));
    assert_eq!(line["fields"]["host"], "127.0.0.1");
    assert!(line["fields"]["latency_ms"].is_u64());
    assert!(find("n8n", 502).is_some(), "{logs}");
    for secret in [
        API_KEY,
        "tok-SECRET",
        "BODY-LEAK",
        "PRIVATE-INPUT",
        "PRIVATE-PROMPT",
        "hola",
        "Bearer",
    ] {
        assert!(!logs.contains(secret), "{secret} leaked into: {logs}");
    }
}
