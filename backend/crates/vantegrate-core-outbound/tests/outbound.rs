//! Behaviour of the outbound clients against a local stub upstream (T36, S2, S31). Nothing here
//! reaches the network: every URL is 127.0.0.1.

mod support;

use std::time::Duration;

use axum::http::StatusCode;
use serde_json::json;
use support::{API_KEY, Reply, closed_port_url, openrouter_env, outbound, serve, serve_chunked};
use vantegrate_core_outbound::{
    ChatCompletionRequest, ChatMessage, ChatRole, DocumentRequest, OutboundConfig, OutboundError,
    ProviderFailure, Target, reply_text,
};

const OK_BODY: &str = r#"{"model":"openai/gpt-4o-mini-2024","choices":[{"message":{"role":"assistant","content":"  Resumen listo.  "}}],"usage":{"prompt_tokens":12,"completion_tokens":"5"}}"#;

fn request() -> ChatCompletionRequest {
    ChatCompletionRequest {
        model: None,
        messages: vec![
            ChatMessage {
                role: ChatRole::System,
                content: "sé breve".into(),
            },
            ChatMessage {
                role: ChatRole::User,
                content: "hola".into(),
            },
        ],
        temperature: Some(0.2),
        max_tokens: Some(400),
    }
}

// ───────────────────────────── OpenRouter ─────────────────────────────

#[tokio::test]
async fn openrouter_success_maps_the_completion_and_sends_the_ts_request() {
    let stub = serve(Reply::Json(StatusCode::OK, OK_BODY)).await;
    let o = outbound(&openrouter_env(
        &stub.url,
        &[("CHAT_OPENROUTER_MODEL", "acme/model")],
    ));

    let got = o.openrouter().unwrap().complete(&request()).await.unwrap();

    assert_eq!(got.content, "Resumen listo.");
    assert_eq!(got.prompt_tokens, Some(12.0));
    assert_eq!(got.completion_tokens, Some(5.0));
    assert_eq!(got.model.as_deref(), Some("openai/gpt-4o-mini-2024"));
    let seen = stub.last();
    assert_eq!(seen.path, "/api/v1/chat/completions");
    assert_eq!(seen.headers["authorization"], format!("Bearer {API_KEY}"));
    assert_eq!(seen.headers["content-type"], "application/json");
    let sent: serde_json::Value = serde_json::from_slice(&seen.body).unwrap();
    assert_eq!(
        sent,
        json!({
            "model": "acme/model",
            "messages": [
                {"role": "system", "content": "sé breve"},
                {"role": "user", "content": "hola"}
            ],
            "temperature": 0.2,
            "max_tokens": 400
        })
    );
}

#[tokio::test]
async fn openrouter_omits_unset_options_and_honours_a_per_request_model() {
    let stub = serve(Reply::Json(StatusCode::OK, OK_BODY)).await;
    let o = outbound(&openrouter_env(&stub.url, &[]));
    let mut req = request();
    req.temperature = None;
    req.max_tokens = None;
    req.model = Some("other/model".into());
    o.openrouter().unwrap().complete(&req).await.unwrap();
    let sent: serde_json::Value = serde_json::from_slice(&stub.last().body).unwrap();
    assert_eq!(sent["model"], "other/model");
    assert!(sent.get("temperature").is_none() && sent.get("max_tokens").is_none());

    // The default model is the TS one.
    req.model = None;
    o.openrouter().unwrap().complete(&req).await.unwrap();
    let sent: serde_json::Value = serde_json::from_slice(&stub.last().body).unwrap();
    assert_eq!(sent["model"], "openai/gpt-4o-mini");
}

#[tokio::test]
async fn a_base_url_that_already_ends_in_api_v1_does_not_double_the_path() {
    let stub = serve(Reply::Json(StatusCode::OK, OK_BODY)).await;
    let url = format!("{}/api/v1/", stub.url);
    let o = outbound(&openrouter_env(&url, &[]));
    o.openrouter().unwrap().complete(&request()).await.unwrap();
    assert_eq!(stub.last().path, "/api/v1/chat/completions");
}

#[tokio::test]
async fn openrouter_5xx_is_upstream_error_without_leaking_the_upstream_body() {
    let stub = serve(Reply::Json(
        StatusCode::INTERNAL_SERVER_ERROR,
        r#"{"secret":"hunter2-from-upstream"}"#,
    ))
    .await;
    let o = outbound(&openrouter_env(&stub.url, &[]));
    let err = o
        .openrouter()
        .unwrap()
        .complete(&request())
        .await
        .unwrap_err();
    assert_eq!(
        err,
        OutboundError::Status {
            target: Target::OpenRouter,
            status: 500
        }
    );
    assert_eq!((err.code(), err.http_status()), ("UPSTREAM_ERROR", 502));
    let shown = format!("{err} {err:?}");
    assert!(
        !shown.contains("hunter2") && !shown.contains(API_KEY),
        "{shown}"
    );
}

#[tokio::test]
async fn a_failed_call_is_attempted_exactly_once() {
    let stub = serve(Reply::Json(StatusCode::BAD_GATEWAY, "{}")).await;
    let o = outbound(&openrouter_env(&stub.url, &[]));
    let _ = o
        .openrouter()
        .unwrap()
        .complete(&request())
        .await
        .unwrap_err();
    assert_eq!(stub.hits(), 1, "no automatic retry on a POST");
}

#[tokio::test]
async fn redirects_are_not_followed_and_count_as_upstream_errors() {
    let stub = serve(Reply::Redirect).await;
    let o = outbound(&openrouter_env(&stub.url, &[]));
    let err = o
        .openrouter()
        .unwrap()
        .complete(&request())
        .await
        .unwrap_err();
    assert_eq!(
        err,
        OutboundError::Status {
            target: Target::OpenRouter,
            status: 302
        }
    );
    assert_eq!(stub.hits(), 1);
}

#[tokio::test]
async fn openrouter_timeout_is_upstream_timeout() {
    let stub = serve(Reply::Slow(Duration::from_secs(3))).await;
    let o = outbound(&openrouter_env(&stub.url, &[]));
    let started = std::time::Instant::now();
    let err = o
        .openrouter()
        .unwrap()
        .complete_within(&request(), Duration::from_millis(200))
        .await
        .unwrap_err();
    assert_eq!(err, OutboundError::Timeout(Target::OpenRouter));
    assert_eq!((err.code(), err.http_status()), ("UPSTREAM_TIMEOUT", 504));
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "the per-call timeout applies"
    );
}

#[tokio::test]
async fn the_configured_timeout_applies_when_the_call_gives_none() {
    let stub = serve(Reply::Slow(Duration::from_secs(5))).await;
    let o = outbound(&openrouter_env(
        &stub.url,
        &[("CHAT_OPENROUTER_TIMEOUT_MS", "1000")],
    ));
    let started = std::time::Instant::now();
    let err = o
        .openrouter()
        .unwrap()
        .complete(&request())
        .await
        .unwrap_err();
    assert_eq!(err, OutboundError::Timeout(Target::OpenRouter));
    assert!(started.elapsed() < Duration::from_secs(3));
}

#[tokio::test]
async fn a_refused_connection_is_upstream_error() {
    let url = closed_port_url().await;
    let o = outbound(&openrouter_env(&url, &[]));
    let err = o
        .openrouter()
        .unwrap()
        .complete(&request())
        .await
        .unwrap_err();
    assert_eq!(err, OutboundError::Unreachable(Target::OpenRouter));
    assert_eq!(err.code(), "UPSTREAM_ERROR");
}

#[tokio::test]
async fn an_oversized_response_is_refused_with_and_without_content_length() {
    let big = vec![b'x'; 10 * 1024];
    let stub = serve(Reply::Raw(StatusCode::OK, big)).await;
    let o = outbound(&openrouter_env(
        &stub.url,
        &[("OUTBOUND_MAX_RESPONSE_BYTES", "4096")],
    ));
    let err = o
        .openrouter()
        .unwrap()
        .complete(&request())
        .await
        .unwrap_err();
    assert_eq!(
        err,
        OutboundError::ResponseTooLarge {
            target: Target::OpenRouter,
            limit: 4096
        }
    );
    assert_eq!(err.code(), "UPSTREAM_ERROR");

    let chunked = serve_chunked(64 * 1024).await;
    let o = outbound(&openrouter_env(
        &chunked,
        &[("OUTBOUND_MAX_RESPONSE_BYTES", "4096")],
    ));
    let err = o
        .openrouter()
        .unwrap()
        .complete(&request())
        .await
        .unwrap_err();
    assert_eq!(
        err,
        OutboundError::ResponseTooLarge {
            target: Target::OpenRouter,
            limit: 4096
        }
    );
}

#[tokio::test]
async fn a_response_within_the_cap_is_accepted() {
    let stub = serve(Reply::Json(StatusCode::OK, OK_BODY)).await;
    let o = outbound(&openrouter_env(
        &stub.url,
        &[("OUTBOUND_MAX_RESPONSE_BYTES", "1024")],
    ));
    assert!(o.openrouter().unwrap().complete(&request()).await.is_ok());
}

#[tokio::test]
async fn malformed_completions_are_upstream_malformed() {
    for body in [
        "",
        "not json",
        "[]",
        r#"{"choices":[]}"#,
        r#"{"choices":[1]}"#,
        r#"{"choices":[{"message":"x"}]}"#,
        r#"{"choices":[{"message":{"content":5}}]}"#,
        r#"{"choices":[{"message":{"content":"   "}}]}"#,
    ] {
        let stub = serve(Reply::Raw(StatusCode::OK, body.as_bytes().to_vec())).await;
        let o = outbound(&openrouter_env(&stub.url, &[]));
        let err = o
            .openrouter()
            .unwrap()
            .complete(&request())
            .await
            .unwrap_err();
        assert!(
            matches!(err, OutboundError::Malformed { .. }),
            "{body:?}: {err:?}"
        );
        assert_eq!(
            (err.code(), err.http_status()),
            ("UPSTREAM_MALFORMED", 502),
            "{body:?}"
        );
    }
}

#[tokio::test]
async fn missing_usage_is_none_not_an_error() {
    let body = r#"{"choices":[{"message":{"content":"ok"}}]}"#;
    let stub = serve(Reply::Json(StatusCode::OK, body)).await;
    let o = outbound(&openrouter_env(&stub.url, &[]));
    let got = o.openrouter().unwrap().complete(&request()).await.unwrap();
    assert_eq!(
        (got.prompt_tokens, got.completion_tokens, got.model),
        (None, None, None)
    );
}

// ───────────────────────────── n8n ─────────────────────────────

#[tokio::test]
async fn n8n_posts_json_and_returns_the_parsed_body() {
    let stub = serve(Reply::Json(StatusCode::OK, r#"[{"output":" hola "}]"#)).await;
    let webhook = format!("{}/webhook/secret-path-123", stub.url);
    let o = outbound(&[("N8N_WEBHOOK_URL", &webhook)]);

    let got = o
        .n8n()
        .unwrap()
        .post(&json!({"chatInput": "hi", "sessionId": "s1"}))
        .await
        .unwrap();

    assert_eq!(got.status, 200);
    assert_eq!(reply_text(got.body.as_ref().unwrap()), "hola");
    let seen = stub.last();
    assert_eq!(seen.path, "/webhook/secret-path-123");
    assert_eq!(seen.headers["content-type"], "application/json");
    assert!(
        seen.headers.get("authorization").is_none(),
        "no credentials are sent to n8n"
    );
    let sent: serde_json::Value = serde_json::from_slice(&seen.body).unwrap();
    assert_eq!(sent, json!({"chatInput": "hi", "sessionId": "s1"}));
}

#[tokio::test]
async fn an_empty_or_non_json_2xx_from_n8n_has_no_body() {
    for raw in ["", "plain text"] {
        let stub = serve(Reply::Raw(StatusCode::OK, raw.as_bytes().to_vec())).await;
        let o = outbound(&[("N8N_WEBHOOK_URL", &stub.url)]);
        let got = o.n8n().unwrap().post(&json!({})).await.unwrap();
        assert_eq!((got.status, got.body), (200, None), "{raw:?}");
    }
}

#[test]
fn reply_text_follows_the_ts_unwrapping() {
    assert_eq!(reply_text(&json!({"output": "a"})), "a");
    assert_eq!(reply_text(&json!({"text": " b "})), "b");
    assert_eq!(reply_text(&json!({"message": "c"})), "c");
    assert_eq!(reply_text(&json!({"output": "", "text": "d"})), "d");
    assert_eq!(
        reply_text(&json!([1, "x", {"output": "e"}, {"output": "f"}])),
        "e"
    );
    for none in [
        json!([]),
        json!("x"),
        json!(null),
        json!({"output": 5}),
        json!([[]]),
    ] {
        assert_eq!(reply_text(&none), "", "{none}");
    }
}

#[tokio::test]
async fn n8n_5xx_timeout_and_oversize_use_the_same_mapping() {
    let stub = serve(Reply::Json(StatusCode::SERVICE_UNAVAILABLE, "{}")).await;
    let o = outbound(&[("N8N_WEBHOOK_URL", &stub.url)]);
    let err = o.n8n().unwrap().post(&json!({})).await.unwrap_err();
    assert_eq!(
        err,
        OutboundError::Status {
            target: Target::N8n,
            status: 503
        }
    );
    assert_eq!((err.code(), err.http_status()), ("UPSTREAM_ERROR", 502));
    assert_eq!(stub.hits(), 1);

    let slow = serve(Reply::Slow(Duration::from_secs(3))).await;
    let o = outbound(&[("N8N_WEBHOOK_URL", &slow.url)]);
    let err = o
        .n8n()
        .unwrap()
        .post_within(&json!({}), Duration::from_millis(200))
        .await
        .unwrap_err();
    assert_eq!(err, OutboundError::Timeout(Target::N8n));
    assert_eq!((err.code(), err.http_status()), ("UPSTREAM_TIMEOUT", 504));

    let big = serve(Reply::Raw(StatusCode::OK, vec![b'y'; 8192])).await;
    let o = outbound(&[
        ("N8N_WEBHOOK_URL", &big.url),
        ("OUTBOUND_MAX_RESPONSE_BYTES", "1024"),
    ]);
    let err = o.n8n().unwrap().post(&json!({})).await.unwrap_err();
    assert_eq!(
        err,
        OutboundError::ResponseTooLarge {
            target: Target::N8n,
            limit: 1024
        }
    );
}

#[tokio::test]
async fn n8n_errors_never_show_the_secret_webhook_path() {
    let stub = serve(Reply::Json(StatusCode::INTERNAL_SERVER_ERROR, "{}")).await;
    let o = outbound(&[(
        "N8N_WEBHOOK_URL",
        &format!("{}/webhook/tok-SECRET", stub.url),
    )]);
    let err = o.n8n().unwrap().post(&json!({})).await.unwrap_err();
    assert!(!format!("{err} {err:?}").contains("SECRET"));
    let down = closed_port_url().await;
    let o = outbound(&[("N8N_WEBHOOK_URL", &format!("{down}/webhook/tok-SECRET"))]);
    let err = o.n8n().unwrap().post(&json!({})).await.unwrap_err();
    assert_eq!(err, OutboundError::Unreachable(Target::N8n));
    assert!(!format!("{err} {err:?}").contains("SECRET"));
}

// ───────────────────────────── configuration ─────────────────────────────

fn cfg(
    vars: &[(&str, &str)],
) -> Result<OutboundConfig, vantegrate_core_outbound::OutboundConfigError> {
    OutboundConfig::from_lookup(|k| {
        vars.iter()
            .find(|(n, _)| *n == k)
            .map(|(_, v)| v.to_string())
    })
}

#[test]
fn missing_configuration_means_not_configured_never_a_startup_error() {
    for vars in [
        vec![],
        vec![("CHAT_OPENROUTER_URL", "http://x.test")],
        vec![
            ("CHAT_OPENROUTER_URL", "http://x.test"),
            ("CHAT_OPENROUTER_KEY", "too-short"),
        ],
        vec![("CHAT_OPENROUTER_URL", "  "), ("N8N_WEBHOOK_URL", "")],
    ] {
        let o = vantegrate_core_outbound::Outbound::new(&cfg(&vars).unwrap()).unwrap();
        let e = o.openrouter().err().expect("openrouter not configured");
        assert_eq!(e, OutboundError::NotConfigured(Target::OpenRouter));
        assert_eq!(
            (e.code(), e.http_status()),
            ("UPSTREAM_NOT_CONFIGURED", 503)
        );
        let e = o.n8n().err().expect("n8n not configured");
        assert_eq!(e, OutboundError::NotConfigured(Target::N8n));
        assert_eq!(
            (e.code(), e.http_status()),
            ("UPSTREAM_NOT_CONFIGURED", 503)
        );
    }
}

#[test]
fn a_key_alone_configures_the_public_openrouter_endpoint() {
    // The demo run of S24: only CHAT_OPENROUTER_KEY was set, so neither the chat nor the live
    // catalogue was configured and Modelos silently showed the built-in copy.
    for name in ["CHAT_OPENROUTER_KEY", "COMPARATOR_OPENROUTER_KEY"] {
        let or = cfg(&[(name, API_KEY)])
            .unwrap()
            .openrouter
            .expect("configured");
        assert_eq!(or.base_url.as_str(), "https://openrouter.ai/");
        assert_eq!(or.model, "openai/gpt-4o-mini");
    }
    // An explicit URL still wins over the default.
    let or = cfg(&[
        ("CHAT_OPENROUTER_URL", "http://stub.test"),
        ("CHAT_OPENROUTER_KEY", API_KEY),
    ])
    .unwrap()
    .openrouter
    .unwrap();
    assert_eq!(or.base_url.host_str(), Some("stub.test"));
    // A too-short key is still "not configured", with or without a URL.
    assert!(
        cfg(&[("CHAT_OPENROUTER_KEY", "short")])
            .unwrap()
            .openrouter
            .is_none()
    );
}

#[test]
fn the_comparator_variable_names_are_the_fallbacks_and_the_chat_ones_win() {
    let c = cfg(&[
        ("COMPARATOR_OPENROUTER_URL", "http://legacy.test/api/v1"),
        ("COMPARATOR_OPENROUTER_KEY", "legacy-key-0123456789abcdef"),
        ("COMPARATOR_OPENROUTER_MODEL", "legacy/model"),
        ("COMPARATOR_TIMEOUT_MS", "9000"),
    ])
    .unwrap();
    let or = c.openrouter.unwrap();
    assert_eq!(or.base_url.as_str(), "http://legacy.test/");
    assert_eq!(
        (or.model.as_str(), or.timeout),
        ("legacy/model", Duration::from_secs(9))
    );

    let c = cfg(&[
        ("CHAT_OPENROUTER_URL", "http://chat.test"),
        ("COMPARATOR_OPENROUTER_URL", "http://legacy.test"),
        ("CHAT_OPENROUTER_KEY", API_KEY),
        ("CHAT_OPENROUTER_TIMEOUT_MS", "2000"),
        ("COMPARATOR_TIMEOUT_MS", "9000"),
    ])
    .unwrap();
    let or = c.openrouter.unwrap();
    assert_eq!(or.base_url.host_str(), Some("chat.test"));
    assert_eq!(or.timeout, Duration::from_secs(2));
}

#[test]
fn defaults_and_invalid_values() {
    let c = cfg(&[("N8N_WEBHOOK_URL", "https://n8n.test/webhook/x")]).unwrap();
    assert_eq!(c.connect_timeout, Duration::from_secs(5));
    assert_eq!(c.max_response_bytes, 1024 * 1024);
    assert_eq!(c.n8n.unwrap().timeout, Duration::from_millis(25_000));
    for (name, value) in [
        ("N8N_WEBHOOK_URL", "not a url"),
        ("N8N_WEBHOOK_URL", "ftp://n8n.test/x"),
        ("N8N_TIMEOUT_MS", "999"),
        ("N8N_TIMEOUT_MS", "120001"),
        ("N8N_TIMEOUT_MS", "soon"),
        ("OUTBOUND_CONNECT_TIMEOUT_MS", "0"),
        ("OUTBOUND_MAX_RESPONSE_BYTES", "0"),
    ] {
        let mut vars = vec![("N8N_WEBHOOK_URL", "https://n8n.test/webhook/x")];
        vars.retain(|(n, _)| *n != name);
        vars.push((name, value));
        let e = cfg(&vars).unwrap_err();
        assert_eq!(e.name, name, "{value}");
    }
}

#[test]
fn debug_output_hides_keys_and_webhook_paths() {
    let c = cfg(&[
        ("CHAT_OPENROUTER_URL", "http://or.test"),
        ("CHAT_OPENROUTER_KEY", API_KEY),
        ("N8N_WEBHOOK_URL", "https://n8n.test/webhook/tok-SECRET?k=v"),
    ])
    .unwrap();
    let shown = format!("{c:?}");
    assert!(
        !shown.contains(API_KEY) && !shown.contains("SECRET"),
        "{shown}"
    );
    assert!(shown.contains("n8n.test"));
}

// ───────────────────────────── Arconte webhook (T39, D45) ─────────────────────────────

#[tokio::test]
async fn the_arconte_webhook_is_its_own_url_and_not_the_chat_one() {
    let arconte = serve(Reply::Json(StatusCode::OK, r#"{"ok":true}"#)).await;
    let chat = serve(Reply::Json(StatusCode::OK, "{}")).await;
    let o = outbound(&[
        ("N8N_WEBHOOK_URL", &format!("{}/chat", chat.url)),
        (
            "N8N_ARCONTE_WEBHOOK_URL",
            &format!("{}/webhook/arconte-secret", arconte.url),
        ),
    ]);

    let got = o
        .arconte()
        .unwrap()
        .post(&json!({"base64": "AAAA", "mime": "image/png", "model": "m/x"}))
        .await
        .unwrap();

    assert_eq!(got.body, Some(json!({"ok": true})));
    assert_eq!(arconte.last().path, "/webhook/arconte-secret");
    assert_eq!(chat.hits(), 0, "the chat webhook is never used for Arconte");
}

#[test]
fn the_arconte_webhook_defaults_and_validation() {
    let c = cfg(&[("N8N_ARCONTE_WEBHOOK_URL", "https://n8n.test/webhook/a")]).unwrap();
    let a = c.arconte.expect("configured");
    assert_eq!(a.timeout, Duration::from_millis(120_000));
    assert!(c.n8n.is_none(), "independent of N8N_WEBHOOK_URL");

    let c = cfg(&[
        ("N8N_ARCONTE_WEBHOOK_URL", "https://n8n.test/webhook/a"),
        ("N8N_ARCONTE_TIMEOUT_MS", "5000"),
    ])
    .unwrap();
    assert_eq!(c.arconte.unwrap().timeout, Duration::from_secs(5));

    for (name, value) in [
        ("N8N_ARCONTE_WEBHOOK_URL", "ftp://n8n.test/x"),
        ("N8N_ARCONTE_TIMEOUT_MS", "999"),
        ("N8N_ARCONTE_TIMEOUT_MS", "300001"),
        ("N8N_ARCONTE_TIMEOUT_MS", "soon"),
    ] {
        let mut vars = vec![("N8N_ARCONTE_WEBHOOK_URL", "https://n8n.test/webhook/a")];
        vars.retain(|(n, _)| *n != name);
        vars.push((name, value));
        assert_eq!(cfg(&vars).unwrap_err().name, name, "{value}");
    }

    // Absent or blank = not configured: 503 UPSTREAM_NOT_CONFIGURED, never a startup failure.
    for vars in [vec![], vec![("N8N_ARCONTE_WEBHOOK_URL", "  ")]] {
        let o = vantegrate_core_outbound::Outbound::new(&cfg(&vars).unwrap()).unwrap();
        let e = o.arconte().err().expect("not configured");
        assert_eq!(e, OutboundError::NotConfigured(Target::N8n));
        assert_eq!(
            (e.code(), e.http_status()),
            ("UPSTREAM_NOT_CONFIGURED", 503)
        );
    }
}

#[test]
fn the_arconte_webhook_path_never_shows_in_debug_output() {
    let c = cfg(&[(
        "N8N_ARCONTE_WEBHOOK_URL",
        "https://n8n.test/webhook/arconte-secret",
    )])
    .unwrap();
    let shown = format!("{c:?}");
    assert!(!shown.contains("arconte-secret"), "{shown}");
}

// ───────────────────────────── Documents (T28a) ─────────────────────────────

const DOCUMENT_BODY: &str = r#"{"model":"google/real","choices":[{"message":{"content":"```json\n{}\n```"}}],"usage":{"prompt_tokens":100,"completion_tokens":50,"cost":0.001}}"#;

fn document(base64: &'static str, declared_mime: &'static str) -> DocumentRequest<'static> {
    DocumentRequest {
        model: "google/asked",
        prompt: "leé esto",
        base64,
        declared_mime,
    }
}

async fn sent_for(base64: &'static str, declared_mime: &'static str) -> serde_json::Value {
    let stub = serve(Reply::Json(StatusCode::OK, DOCUMENT_BODY)).await;
    let o = outbound(&openrouter_env(&stub.url, &[]));
    o.openrouter()
        .unwrap()
        .read_document(&document(base64, declared_mime), Duration::from_secs(5))
        .await
        .unwrap();
    let seen = stub.last();
    assert_eq!(seen.path, "/api/v1/chat/completions");
    assert_eq!(seen.headers["authorization"], format!("Bearer {API_KEY}"));
    serde_json::from_slice(&seen.body).unwrap()
}

fn expected(part: serde_json::Value) -> serde_json::Value {
    json!({
        "model": "google/asked",
        "temperature": 0,
        "max_tokens": 4000,
        "reasoning": {"effort": "low"},
        "response_format": {"type": "json_object"},
        "usage": {"include": true},
        "messages": [{"role": "user", "content": [{"type": "text", "text": "leé esto"}, part]}]
    })
}

#[tokio::test]
async fn a_pdf_is_sent_as_a_file_with_the_native_parser_whatever_its_declared_type() {
    let mut want = expected(json!({"type": "file", "file": {
        "filename": "documento.pdf", "file_data": "data:application/pdf;base64,JVBERi0x"}}));
    want["plugins"] = json!([{"id": "file-parser", "pdf": {"engine": "native"}}]);
    assert_eq!(sent_for("  JVBERi0x\n", "image/png").await, want);
}

#[tokio::test]
async fn an_image_is_sent_as_an_image_of_the_type_its_first_bytes_say() {
    for (base64, declared, mime) in [
        ("/9j/4AAQ", "application/pdf", "image/jpeg"),
        ("iVBORw0K", "application/pdf", "image/png"),
        ("UklGRiQA", "text/plain", "image/webp"),
        ("R0lGODlh", "image/gif", "image/gif"),
        ("R0lGODlh", "", "image/jpeg"),
    ] {
        let url = format!("data:{mime};base64,{base64}");
        let want = expected(json!({"type": "image_url", "image_url": {"url": url}}));
        assert_eq!(sent_for(base64, declared).await, want, "{declared}");
    }
}

#[tokio::test]
async fn a_document_answer_carries_the_content_the_model_and_the_usage() {
    let stub = serve(Reply::Json(StatusCode::OK, DOCUMENT_BODY)).await;
    let o = outbound(&openrouter_env(&stub.url, &[]));
    let got = o
        .openrouter()
        .unwrap()
        .read_document(&document("JVBERi0x", ""), Duration::from_secs(5))
        .await
        .unwrap();
    assert_eq!(got.content.as_deref(), Some("```json\n{}\n```"));
    assert_eq!(got.model.as_deref(), Some("google/real"));
    assert_eq!(got.usage["prompt_tokens"], 100);
    assert_eq!(got.usage["cost"], 0.001);
    assert_eq!(got.error, None);
}

#[tokio::test]
async fn an_error_in_the_body_of_a_document_answer_is_reported_with_its_code_only() {
    for (body, code) in [
        (r#"{"error":{"code":402,"message":"SECRET"}}"#, Some(402)),
        (
            r#"{"error":{"message":"SECRET"},"usage":{"prompt_tokens":5}}"#,
            None,
        ),
        (
            r#"{"choices":[{"error":{"code":429},"message":{"content":""}}]}"#,
            Some(429),
        ),
    ] {
        let stub = serve(Reply::Json(StatusCode::OK, body)).await;
        let o = outbound(&openrouter_env(&stub.url, &[]));
        let got = o
            .openrouter()
            .unwrap()
            .read_document(&document("JVBERi0x", ""), Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(got.error, Some(ProviderFailure { status: code }), "{body}");
    }
}

#[tokio::test]
async fn a_document_call_fails_with_the_status_and_a_body_that_is_not_json() {
    let o = |url: &str| outbound(&openrouter_env(url, &[]));
    let stub = serve(Reply::Json(StatusCode::PAYMENT_REQUIRED, "{}")).await;
    let ask = document("JVBERi0x", "");
    let e = o(&stub.url)
        .openrouter()
        .unwrap()
        .read_document(&ask, Duration::from_secs(5))
        .await
        .err();
    assert_eq!(
        e,
        Some(OutboundError::Status {
            target: Target::OpenRouter,
            status: 402
        })
    );
    let stub = serve(Reply::Json(StatusCode::OK, "not json")).await;
    let e = o(&stub.url)
        .openrouter()
        .unwrap()
        .read_document(&ask, Duration::from_secs(5))
        .await
        .err();
    assert!(matches!(e, Some(OutboundError::Malformed { .. })), "{e:?}");
}

const EMBEDDING_BODY: &str = r#"{"data":[{"index":0,"embedding":[0.5,-0.25,1]}],"usage":{"prompt_tokens":6,"cost":0.0000012}}"#;

#[tokio::test]
async fn an_embedding_call_posts_to_the_embeddings_path_with_the_bearer_key() {
    use vantegrate_core_outbound::{EmbeddingProvider, EmbeddingRequest};
    let stub = serve(Reply::Json(StatusCode::OK, EMBEDDING_BODY)).await;
    let o = outbound(&openrouter_env(
        &stub.url,
        &[("VANTIOS_EMBEDDING_MODEL", "vendor/embed-1")],
    ));
    let embedder = o.embedder().unwrap();
    assert_eq!(embedder.default_model(), "vendor/embed-1");
    let done = embedder
        .embed(EmbeddingRequest {
            input: vec!["¿Qué es Sellium?".into()],
            dimensions: Some(3),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(done.vectors, vec![vec![0.5, -0.25, 1.0]]);
    assert_eq!(done.model, "vendor/embed-1");
    assert_eq!((done.input_tokens, done.cost_micro_usd), (Some(6), Some(2)));
    let seen = stub.last();
    assert_eq!(seen.path, "/api/v1/embeddings");
    assert_eq!(
        seen.headers["authorization"].to_str().unwrap(),
        format!("Bearer {API_KEY}")
    );
    let body: serde_json::Value = serde_json::from_slice(&seen.body).unwrap();
    assert_eq!(
        body,
        json!({"model": "vendor/embed-1", "input": ["¿Qué es Sellium?"], "dimensions": 3})
    );
    // Nothing to embed is no call at all.
    let none = embedder.embed(EmbeddingRequest::default()).await.unwrap();
    assert!(none.vectors.is_empty());
    assert_eq!(stub.hits(), 1);
}

#[tokio::test]
async fn embedding_failures_are_chat_provider_errors_that_never_show_the_key_or_the_texts() {
    use vantegrate_core_outbound::{EmbeddingProvider, EmbeddingRequest, LlmError};
    let ask = |url: String| async move {
        let o = outbound(&openrouter_env(&url, &[]));
        o.embedder()
            .unwrap()
            .embed(EmbeddingRequest {
                input: vec!["TEXTO-PRIVADO".into()],
                ..Default::default()
            })
            .await
    };
    let failing = serve(Reply::Json(
        StatusCode::INTERNAL_SERVER_ERROR,
        r#"{"secret":"hunter2-from-upstream"}"#,
    ))
    .await;
    let err = ask(failing.url.clone()).await.unwrap_err();
    assert_eq!(err, LlmError::Upstream { status: 500 });
    let shown = format!("{err} {err:?}");
    assert!(
        !shown.contains("hunter2") && !shown.contains(API_KEY) && !shown.contains("PRIVADO"),
        "{shown}"
    );
    let limited = serve(Reply::Json(StatusCode::TOO_MANY_REQUESTS, "{}")).await;
    assert_eq!(
        ask(limited.url.clone()).await.unwrap_err(),
        LlmError::RateLimited { retry_after: None }
    );
    let wrong = serve(Reply::Json(StatusCode::OK, r#"{"data":[]}"#)).await;
    assert!(matches!(
        ask(wrong.url.clone()).await.unwrap_err(),
        LlmError::Malformed { .. }
    ));
    assert_eq!(limited.hits(), 1, "one attempt, no retry");
    // Without the OpenRouter configuration there is no embedder.
    assert!(outbound(&[]).embedder().is_err());
}

// ───────────────────── a key of the tenant instead of the platform's (S12) ─────────────────────

const TENANT_KEY: &str = "sk-or-tenant-key-0123456789abcdef";
const STREAM_DONE: &str = "data: [DONE]\n\n";

#[tokio::test]
async fn the_chat_the_embedder_and_the_transcriber_can_run_on_another_key_than_the_platforms() {
    use vantegrate_core_outbound::{
        EmbeddingProvider, EmbeddingRequest, LlmProvider, LlmRequest, Secret,
        TranscriptionProvider, TranscriptionRequest,
    };
    let stub = serve(Reply::Json(StatusCode::OK, EMBEDDING_BODY_FOR_KEYS)).await;
    let o = outbound(&openrouter_env(&stub.url, &[]));
    let tenant = Secret::new(TENANT_KEY);
    let bearer = |s: &support::Seen| s.headers["authorization"].to_str().unwrap().to_string();

    o.embedder_with_key(&tenant)
        .unwrap()
        .embed(EmbeddingRequest {
            input: vec!["hola".into()],
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(bearer(&stub.last()), format!("Bearer {TENANT_KEY}"));
    o.embedder()
        .unwrap()
        .embed(EmbeddingRequest {
            input: vec!["hola".into()],
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(bearer(&stub.last()), format!("Bearer {API_KEY}"));

    // The transcriber: the answer is not a transcript, only the header matters here.
    let _ = o
        .transcriber_with_key(&tenant)
        .unwrap()
        .transcribe(TranscriptionRequest {
            model: None,
            audio_base64: "AAAA".into(),
            format: "webm",
            language: None,
        })
        .await;
    assert_eq!(bearer(&stub.last()), format!("Bearer {TENANT_KEY}"));
    assert_eq!(stub.last().path, "/api/v1/audio/transcriptions");

    let _ = o
        .llm_provider_with_key(&tenant)
        .unwrap()
        .stream_chat(LlmRequest {
            model: "m".into(),
            messages: vec![],
            tools: vec![],
            max_output_tokens: 10,
        })
        .await;
    assert_eq!(bearer(&stub.last()), format!("Bearer {TENANT_KEY}"));
    assert_eq!(stub.last().path, "/api/v1/chat/completions");
    let _ = STREAM_DONE;

    // Without the platform configuration there is nothing to base a tenant key on.
    let none = outbound(&[]);
    assert!(none.llm_provider_with_key(&tenant).is_err());
    assert!(none.embedder_with_key(&tenant).is_err());
    assert!(none.transcriber_with_key(&tenant).is_err());
}

const EMBEDDING_BODY_FOR_KEYS: &str = r#"{"data":[{"index":0,"embedding":[0.5]}]}"#;

#[tokio::test]
async fn a_key_is_checked_with_one_authenticated_get_and_its_rejection_is_not_an_error() {
    use vantegrate_core_outbound::{KeyCheck, Secret};
    let ok = serve(Reply::Json(StatusCode::OK, r#"{"data":{"label":"x"}}"#)).await;
    let o = outbound(&openrouter_env(&ok.url, &[]));
    let tenant = Secret::new(TENANT_KEY);
    assert_eq!(
        o.check_openrouter_key(&tenant).await.unwrap(),
        KeyCheck::Valid
    );
    let seen = ok.last();
    assert_eq!(seen.path, "/api/v1/key");
    assert_eq!(
        seen.headers["authorization"].to_str().unwrap(),
        format!("Bearer {TENANT_KEY}")
    );
    assert_eq!(ok.hits(), 1);

    for status in [StatusCode::UNAUTHORIZED, StatusCode::FORBIDDEN] {
        let no = serve(Reply::Json(status, r#"{"error":{"message":"hunter2"}}"#)).await;
        let o = outbound(&openrouter_env(&no.url, &[]));
        assert_eq!(
            o.check_openrouter_key(&tenant).await.unwrap(),
            KeyCheck::Rejected,
            "{status}"
        );
    }
    // Any other failure says nothing about the key: it is an upstream error, never "invalid".
    let down = serve(Reply::Json(StatusCode::BAD_GATEWAY, "{}")).await;
    let o = outbound(&openrouter_env(&down.url, &[]));
    let err = o.check_openrouter_key(&tenant).await.unwrap_err();
    assert!(matches!(err, OutboundError::Status { status: 502, .. }));
    assert!(!format!("{err} {err:?}").contains(TENANT_KEY));
    assert!(outbound(&[]).check_openrouter_key(&tenant).await.is_err());
}
