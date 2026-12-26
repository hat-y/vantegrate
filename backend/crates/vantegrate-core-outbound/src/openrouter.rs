//! OpenRouter chat completions: text messages, as used by the TS chat console
//! (`chat/console/openrouter.ts`), and documents to be read.

use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};

use crate::config::OpenRouterConfig;
use crate::error::{OutboundError, Target};
use crate::http::Transport;
use crate::transcription::usd_to_micro;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChatRole {
    System,
    User,
    Assistant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatMessage {
    pub role: ChatRole,
    pub content: String,
}

/// `PostChatCompletionInput` of the TS client; `model` falls back to the configured one.
#[derive(Debug, Clone, Default)]
pub struct ChatCompletionRequest {
    pub model: Option<String>,
    pub messages: Vec<ChatMessage>,
    pub temperature: Option<f64>,
    pub max_tokens: Option<u32>,
}

/// `ParsedChatCompletion` of the TS client.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatCompletion {
    pub content: String,
    pub prompt_tokens: Option<f64>,
    pub completion_tokens: Option<f64>,
    pub model: Option<String>,
    /// `None` when the provider reports no cost.
    pub cost_micro_usd: Option<i64>,
}

/// A document to be read by `model` following `prompt`. No `Debug`: it holds the document.
pub struct DocumentRequest<'a> {
    pub model: &'a str,
    pub prompt: &'a str,
    pub base64: &'a str,
    /// Used only when the first bytes are not a PDF, JPEG, PNG or WebP.
    pub declared_mime: &'a str,
}

/// The type of a document, from the first bytes of its base64.
pub fn document_mime<'a>(base64: &str, declared: &'a str) -> &'a str {
    const SIGNATURES: [(&str, &str); 4] = [
        ("JVBERi", "application/pdf"),
        ("/9j/", "image/jpeg"),
        ("iVBOR", "image/png"),
        ("UklGR", "image/webp"),
    ];
    let base64 = base64.trim();
    let found = SIGNATURES.iter().find(|(s, _)| base64.starts_with(s));
    match found {
        Some((_, mime)) => mime,
        None if declared.is_empty() => "image/jpeg",
        None => declared,
    }
}

/// What a 200 answer to a document request says. `content` is what the model wrote.
#[derive(Debug, Clone, PartialEq)]
pub struct DocumentAnswer {
    pub content: Option<String>,
    pub model: Option<String>,
    /// Who served the model behind OpenRouter («Google», «Azure»), when it says.
    pub provider: Option<String>,
    /// The `usage` object as received (`Null` when absent).
    pub usage: Value,
    pub error: Option<ProviderFailure>,
    /// The answer reached the token limit: what came is incomplete.
    pub cut_short: bool,
}

/// An `error` member in the body. Its text is never kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProviderFailure {
    /// The HTTP status the provider gives as the error's code, when it gives one.
    pub status: Option<u16>,
}

fn document_body(request: &DocumentRequest<'_>) -> Value {
    let base64 = request.base64.trim();
    let mime = document_mime(base64, request.declared_mime);
    let url = format!("data:{mime};base64,{base64}");
    let pdf = mime == "application/pdf";
    let part = if pdf {
        json!({"type": "file", "file": {"filename": "documento.pdf", "file_data": url}})
    } else {
        json!({"type": "image_url", "image_url": {"url": url}})
    };
    let mut body = json!({
        "model": request.model,
        "temperature": 0,
        "max_tokens": 4000,
        "reasoning": {"effort": "low"},
        "response_format": {"type": "json_object"},
        "usage": {"include": true},
        "messages": [{"role": "user", "content": [{"type": "text", "text": request.prompt}, part]}],
    });
    if pdf {
        body["plugins"] = json!([{"id": "file-parser", "pdf": {"engine": "native"}}]);
    }
    body
}

fn parse_document(raw: &[u8]) -> Result<DocumentAnswer, OutboundError> {
    let root: Value = serde_json::from_slice(raw).map_err(|_| malformed("body is not JSON"))?;
    if !root.is_object() {
        return Err(malformed("body is not an object"));
    }
    let choice = &root["choices"][0];
    let error = [&root["error"], &choice["error"]]
        .into_iter()
        .find(|e| !e.is_null())
        .map(|e| ProviderFailure {
            status: e["code"].as_u64().and_then(|c| u16::try_from(c).ok()),
        });
    Ok(DocumentAnswer {
        content: choice["message"]["content"].as_str().map(str::to_string),
        model: root["model"].as_str().map(str::to_string),
        provider: root["provider"].as_str().map(str::to_string),
        usage: root["usage"].clone(),
        error,
        cut_short: choice["finish_reason"] == "length",
    })
}

/// An answer of the completions endpoint as the provider sends it, read a piece at a time.
pub struct RawAnswer {
    pub status: u16,
    /// `Retry-After` in seconds.
    pub retry_after: Option<u64>,
    /// The answer is server-sent events.
    pub event_stream: bool,
    response: reqwest::Response,
}

impl RawAnswer {
    /// The next piece of the body; `None` at its end.
    pub async fn chunk(&mut self) -> Result<Option<Vec<u8>>, OutboundError> {
        match self.response.chunk().await {
            Ok(chunk) => Ok(chunk.map(|c| c.to_vec())),
            Err(e) if e.is_timeout() => Err(OutboundError::Timeout(Target::OpenRouter)),
            Err(_) => Err(OutboundError::Unreachable(Target::OpenRouter)),
        }
    }
}

#[derive(Clone)]
pub struct OpenRouterClient {
    transport: Transport,
    config: OpenRouterConfig,
}

impl OpenRouterClient {
    pub(crate) fn new(transport: Transport, config: OpenRouterConfig) -> Self {
        Self { transport, config }
    }

    /// The model of a request that names none.
    pub fn default_model(&self) -> &str {
        &self.config.model
    }

    pub async fn complete(
        &self,
        request: &ChatCompletionRequest,
    ) -> Result<ChatCompletion, OutboundError> {
        self.complete_within(request, self.config.timeout).await
    }

    /// Same as [`complete`](Self::complete) with a total timeout for this call only.
    pub async fn complete_within(
        &self,
        request: &ChatCompletionRequest,
        timeout: Duration,
    ) -> Result<ChatCompletion, OutboundError> {
        let mut body = json!({
            "model": request.model.as_deref().unwrap_or(&self.config.model),
            "messages": request.messages,
        });
        if let Some(t) = request.temperature {
            body["temperature"] = t.into();
        }
        if let Some(m) = request.max_tokens {
            body["max_tokens"] = m.into();
        }
        let raw = self.post_completions(&body, timeout).await?;
        parse_completion(&raw)
    }

    /// One document read, with a total timeout for this call.
    pub async fn read_document(
        &self,
        request: &DocumentRequest<'_>,
        timeout: Duration,
    ) -> Result<DocumentAnswer, OutboundError> {
        let raw = self
            .post_completions(&document_body(request), timeout)
            .await?;
        parse_document(&raw)
    }

    /// The completions endpoint with a body the caller built, `timeout` covering the whole answer.
    /// Any status is returned; the path and the key are never the caller's.
    pub async fn forward_chat(
        &self,
        body: &Value,
        timeout: Duration,
    ) -> Result<RawAnswer, OutboundError> {
        let response = self
            .transport
            .post_open(
                Target::OpenRouter,
                &self.completions_url(),
                &self.config.api_key,
                body.to_string().into_bytes(),
                timeout,
            )
            .await?;
        let header = |name: reqwest::header::HeaderName| {
            response
                .headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
        };
        Ok(RawAnswer {
            status: response.status().as_u16(),
            retry_after: header(reqwest::header::RETRY_AFTER).and_then(|v| v.parse().ok()),
            event_stream: header(reqwest::header::CONTENT_TYPE)
                .is_some_and(|v| v.starts_with("text/event-stream")),
            response,
        })
    }

    fn completions_url(&self) -> reqwest::Url {
        let mut url = self.config.base_url.clone();
        let path = format!(
            "{}/api/v1/chat/completions",
            url.path().trim_end_matches('/')
        );
        url.set_path(&path);
        url
    }

    async fn post_completions(
        &self,
        body: &Value,
        timeout: Duration,
    ) -> Result<Vec<u8>, OutboundError> {
        // The path is fixed (the TS client's URL allowlist, `openrouter.ts:17,90-106`, exists
        // because its caller could pass a URL; here nobody can).
        let url = self.completions_url();
        let (_, raw) = self
            .transport
            .post_json(
                Target::OpenRouter,
                &url,
                Some(&self.config.api_key),
                body.to_string().into_bytes(),
                timeout,
            )
            .await?;
        Ok(raw)
    }
}

fn malformed(reason: &'static str) -> OutboundError {
    OutboundError::Malformed {
        target: Target::OpenRouter,
        reason,
    }
}

/// `parseChatCompletionBody` (`openrouter.ts:130-185`): first choice's message content, trimmed
/// and non-empty; usage and model are optional.
fn parse_completion(raw: &[u8]) -> Result<ChatCompletion, OutboundError> {
    if raw.iter().all(u8::is_ascii_whitespace) {
        return Err(malformed("empty body"));
    }
    let root: Value = serde_json::from_slice(raw).map_err(|_| malformed("body is not JSON"))?;
    let root = root
        .as_object()
        .ok_or_else(|| malformed("body is not an object"))?;
    let first = root
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|c| c.first())
        .ok_or_else(|| malformed("no choices"))?;
    let message = first
        .as_object()
        .ok_or_else(|| malformed("invalid choice"))?
        .get("message")
        .and_then(Value::as_object)
        .ok_or_else(|| malformed("message is not an object"))?;
    let content = message
        .get("content")
        .and_then(Value::as_str)
        .ok_or_else(|| malformed("message content is not a string"))?
        .trim();
    if content.is_empty() {
        return Err(malformed("empty content"));
    }
    let usage = root.get("usage").and_then(Value::as_object);
    let number = |key: &str| usage.and_then(|u| u.get(key)).and_then(read_number);
    Ok(ChatCompletion {
        content: content.to_string(),
        prompt_tokens: number("prompt_tokens"),
        completion_tokens: number("completion_tokens"),
        model: root
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_string),
        cost_micro_usd: number("cost").filter(|c| *c >= 0.0).map(usd_to_micro),
    })
}

/// TS `readNumber`: a finite number, or a string that parses to one.
fn read_number(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|f| f.is_finite()),
        _ => None,
    }
}
