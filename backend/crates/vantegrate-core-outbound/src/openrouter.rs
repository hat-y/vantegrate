//! OpenRouter chat completions, as used by the TS chat console (`chat/console/openrouter.ts`).

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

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

#[derive(Clone)]
pub struct OpenRouterClient {
    transport: Transport,
    config: OpenRouterConfig,
}

impl OpenRouterClient {
    pub(crate) fn new(transport: Transport, config: OpenRouterConfig) -> Self {
        Self { transport, config }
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
        let mut body = serde_json::json!({
            "model": request.model.as_deref().unwrap_or(&self.config.model),
            "messages": request.messages,
        });
        if let Some(t) = request.temperature {
            body["temperature"] = t.into();
        }
        if let Some(m) = request.max_tokens {
            body["max_tokens"] = m.into();
        }
        // The path is fixed (the TS client's URL allowlist, `openrouter.ts:17,90-106`, exists
        // because its caller could pass a URL; here nobody can).
        let mut url = self.config.base_url.clone();
        let path = format!(
            "{}/api/v1/chat/completions",
            url.path().trim_end_matches('/')
        );
        url.set_path(&path);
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
        parse_completion(&raw)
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
