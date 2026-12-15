//! Speech-to-text (VantiOS voice notes, S8 of vantios-knowledge): the API talks to
//! [`TranscriptionProvider`], never to OpenRouter. [`OpenRouterTranscriber`] is today's
//! implementation, `POST {base}/api/v1/audio/transcriptions` with the audio inline (base64) in a
//! JSON body.
//!
//! One attempt, no retry (a transcription is billed). Errors are the same [`LlmError`] the chat
//! provider uses, so the API maps both with one table. Logging is what `Transport` logs for every
//! call (target, host, status, latency): never the audio, the transcript or the key.

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use serde_json::{Value, json};

use crate::config::OpenRouterConfig;
use crate::error::{OutboundError, Target};
use crate::http::Transport;
use crate::llm::LlmError;

/// Total time one transcription may take. Longer than the one-shot chat timeout of the config:
/// a ten-minute note is a few MiB of audio.
pub const TRANSCRIPTION_TIMEOUT: Duration = Duration::from_secs(60);

/// One audio to transcribe.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TranscriptionRequest {
    /// Provider model id; `None` uses the configured one (`VANTIOS_TRANSCRIPTION_MODEL`).
    pub model: Option<String>,
    /// The audio, base64 encoded by the caller (this crate never decodes or logs it).
    pub audio_base64: String,
    /// Container name the provider expects: `webm`, `ogg`, `m4a`, `wav` or `mp3`.
    pub format: &'static str,
    /// ISO 639-1 hint (`es`); `None` lets the provider detect it.
    pub language: Option<String>,
}

/// What came back. `cost_micro_usd` is `None` when the provider reports no cost: the caller decides
/// what to record then.
#[derive(Debug, Clone, PartialEq)]
pub struct Transcription {
    pub text: String,
    /// The model that did it (the requested one).
    pub model: String,
    /// Length of the audio as the provider measured it.
    pub seconds: Option<f64>,
    pub cost_micro_usd: Option<i64>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
}

pub type TranscribeFuture<'a> =
    Pin<Box<dyn Future<Output = Result<Transcription, LlmError>> + Send + 'a>>;

/// Object-safe (`Arc<dyn TranscriptionProvider>`), like [`crate::LlmProvider`].
pub trait TranscriptionProvider: Send + Sync {
    fn transcribe(&self, request: TranscriptionRequest) -> TranscribeFuture<'_>;
}

#[derive(Clone)]
pub struct OpenRouterTranscriber {
    transport: Transport,
    config: OpenRouterConfig,
}

impl OpenRouterTranscriber {
    pub(crate) fn new(transport: Transport, config: OpenRouterConfig) -> Self {
        Self { transport, config }
    }

    /// The model used when a request names none.
    pub fn default_model(&self) -> &str {
        &self.config.transcription_model
    }
}

fn request_body(request: &TranscriptionRequest, model: &str) -> Value {
    let mut body = json!({
        "model": model,
        "input_audio": {"data": request.audio_base64, "format": request.format},
    });
    if let Some(language) = &request.language {
        body["language"] = json!(language);
    }
    body
}

pub(crate) fn malformed(reason: &'static str) -> LlmError {
    LlmError::Malformed { reason }
}

/// `{"text": "...", "usage": {"seconds": 12.3, "cost": 0.0004, "input_tokens": .., ..}}`. The text
/// is trimmed and may be empty (nothing intelligible); every usage field is optional.
fn parse(raw: &[u8], model: &str) -> Result<Transcription, LlmError> {
    let root: Value = serde_json::from_slice(raw).map_err(|_| malformed("body is not JSON"))?;
    let text = root
        .get("text")
        .and_then(Value::as_str)
        .ok_or_else(|| malformed("no text"))?
        .trim()
        .to_string();
    let usage = root.get("usage").and_then(Value::as_object);
    let number = |key: &str| {
        usage
            .and_then(|u| u.get(key))
            .and_then(Value::as_f64)
            .filter(|n| n.is_finite() && *n >= 0.0)
    };
    Ok(Transcription {
        text,
        model: model.to_string(),
        seconds: number("seconds"),
        cost_micro_usd: number("cost").map(usd_to_micro),
        input_tokens: number("input_tokens").map(|n| n as u64),
        output_tokens: number("output_tokens").map(|n| n as u64),
    })
}

/// USD as a decimal number to micro-USD, rounded UP to a whole one like every cost of the ledger.
/// `0.000123` is 123, not 124: the float noise of the multiplication is not a fraction of a cent.
pub(crate) fn usd_to_micro(usd: f64) -> i64 {
    let micro = usd * 1_000_000.0;
    let nearest = micro.round();
    if (micro - nearest).abs() < 1e-6 {
        nearest as i64
    } else {
        micro.ceil() as i64
    }
}

pub(crate) fn map_error(e: OutboundError) -> LlmError {
    match e {
        OutboundError::NotConfigured(_) => LlmError::NotConfigured,
        OutboundError::Timeout(_) => LlmError::Timeout,
        OutboundError::Unreachable(_) => LlmError::Unreachable,
        OutboundError::Status { status: 429, .. } => LlmError::RateLimited { retry_after: None },
        OutboundError::Status { status, .. } => LlmError::Upstream { status },
        OutboundError::ResponseTooLarge { .. } => malformed("response too large"),
        OutboundError::Malformed { reason, .. } => LlmError::Malformed { reason },
    }
}

impl TranscriptionProvider for OpenRouterTranscriber {
    fn transcribe(&self, request: TranscriptionRequest) -> TranscribeFuture<'_> {
        Box::pin(async move {
            let model = request
                .model
                .clone()
                .unwrap_or_else(|| self.config.transcription_model.clone());
            let mut url = self.config.base_url.clone();
            let path = format!(
                "{}/api/v1/audio/transcriptions",
                url.path().trim_end_matches('/')
            );
            url.set_path(&path);
            let body = request_body(&request, &model).to_string().into_bytes();
            let (_, raw) = self
                .transport
                .post_json(
                    Target::OpenRouter,
                    &url,
                    Some(&self.config.api_key),
                    body,
                    TRANSCRIPTION_TIMEOUT,
                )
                .await
                .map_err(map_error)?;
            parse(&raw, &model)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_body_carries_the_audio_inline_and_the_language_only_when_known() {
        let mut request = TranscriptionRequest {
            model: None,
            audio_base64: "QUJD".into(),
            format: "webm",
            language: Some("es".into()),
        };
        assert_eq!(
            request_body(&request, "openai/whisper-large-v3"),
            json!({
                "model": "openai/whisper-large-v3",
                "input_audio": {"data": "QUJD", "format": "webm"},
                "language": "es",
            })
        );
        request.language = None;
        assert!(request_body(&request, "m").get("language").is_none());
    }

    #[test]
    fn the_answer_is_trimmed_and_every_usage_field_is_optional() {
        let full = parse(
            br#"{"text":"  hola mundo \n","usage":{"seconds":12.5,"cost":0.0001234,"input_tokens":10,"output_tokens":3}}"#,
            "m",
        )
        .unwrap();
        assert_eq!(full.text, "hola mundo");
        assert_eq!(full.seconds, Some(12.5));
        assert_eq!(full.cost_micro_usd, Some(124), "rounded up to a micro-USD");
        assert_eq!((full.input_tokens, full.output_tokens), (Some(10), Some(3)));
        assert_eq!(usd_to_micro(0.000_123), 123);
        assert_eq!(
            usd_to_micro(0.000_000_4),
            1,
            "a fraction of a micro-USD counts as one"
        );
        assert_eq!(usd_to_micro(0.0), 0);
        let bare = parse(br#"{"text":"hola"}"#, "m").unwrap();
        assert_eq!(
            (bare.seconds, bare.cost_micro_usd, bare.input_tokens),
            (None, None, None)
        );
        let empty = parse(br#"{"text":"   "}"#, "m").unwrap();
        assert_eq!(empty.text, "");
        assert!(parse(b"not json", "m").is_err());
        assert!(parse(br#"{"usage":{}}"#, "m").is_err());
        let negative = parse(br#"{"text":"x","usage":{"cost":-1}}"#, "m").unwrap();
        assert_eq!(
            negative.cost_micro_usd, None,
            "a negative cost is not a cost"
        );
    }

    #[test]
    fn outbound_errors_map_to_the_chat_provider_errors() {
        let t = Target::OpenRouter;
        assert_eq!(map_error(OutboundError::Timeout(t)), LlmError::Timeout);
        assert_eq!(
            map_error(OutboundError::Status {
                target: t,
                status: 429
            }),
            LlmError::RateLimited { retry_after: None }
        );
        assert_eq!(
            map_error(OutboundError::Status {
                target: t,
                status: 500
            }),
            LlmError::Upstream { status: 500 }
        );
        assert_eq!(
            map_error(OutboundError::Unreachable(t)),
            LlmError::Unreachable
        );
        assert_eq!(
            map_error(OutboundError::NotConfigured(t)),
            LlmError::NotConfigured
        );
    }
}
