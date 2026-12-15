//! Text embeddings (VantiOS knowledge search, T6 of vantios-knowledge): the API talks to
//! [`EmbeddingProvider`], never to OpenRouter. [`OpenRouterEmbedder`] is today's implementation,
//! `POST {base}/api/v1/embeddings` with `{model, input: [...], dimensions?}`; the answer is
//! `data[].embedding` plus `usage`.
//!
//! One attempt per request, no retry (an embedding is billed). Errors are the same [`LlmError`] the
//! chat provider uses. A long input list is split into batches of [`EMBEDDING_BATCH`] texts, sent
//! one after the other (the transport refuses a response over `OUTBOUND_MAX_RESPONSE_BYTES`, 1 MiB
//! by default: a 1536-number vector is ~32 kB of JSON). Logging is what `Transport` logs for every
//! call (target, host, status, latency): never the texts, the vectors or the key.

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use serde_json::{Value, json};

use crate::config::OpenRouterConfig;
use crate::error::Target;
use crate::http::Transport;
use crate::llm::LlmError;
use crate::transcription::{malformed, map_error, usd_to_micro};

/// Total time one batch may take unless the request names another.
pub const EMBEDDING_TIMEOUT: Duration = Duration::from_secs(30);
/// Texts per call: 8 vectors of 1536 numbers (~270 kB of JSON) stay well under the 1 MiB response
/// limit, with room for providers that print longer numbers.
pub const EMBEDDING_BATCH: usize = 8;

/// Texts to embed.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct EmbeddingRequest {
    /// Provider model id; `None` uses the configured one (`VANTIOS_EMBEDDING_MODEL`).
    pub model: Option<String>,
    pub input: Vec<String>,
    /// Size of each vector; sent to the provider and checked on the answer. `None` leaves it to
    /// the model.
    pub dimensions: Option<u32>,
    /// Time allowed to each call; `None` is [`EMBEDDING_TIMEOUT`].
    pub timeout: Option<Duration>,
}

/// What came back: one vector per input, in the order of the input. `cost_micro_usd` is `None`
/// when the provider reports no cost (the caller decides what to record then).
#[derive(Debug, Clone, PartialEq)]
pub struct Embeddings {
    pub vectors: Vec<Vec<f32>>,
    /// The model that did it (the requested one).
    pub model: String,
    pub input_tokens: Option<u64>,
    pub cost_micro_usd: Option<i64>,
}

pub type EmbedFuture<'a> = Pin<Box<dyn Future<Output = Result<Embeddings, LlmError>> + Send + 'a>>;

/// Object-safe (`Arc<dyn EmbeddingProvider>`), like [`crate::LlmProvider`].
pub trait EmbeddingProvider: Send + Sync {
    fn embed(&self, request: EmbeddingRequest) -> EmbedFuture<'_>;
}

#[derive(Clone)]
pub struct OpenRouterEmbedder {
    transport: Transport,
    config: OpenRouterConfig,
}

impl OpenRouterEmbedder {
    pub(crate) fn new(transport: Transport, config: OpenRouterConfig) -> Self {
        Self { transport, config }
    }

    /// The model used when a request names none.
    pub fn default_model(&self) -> &str {
        &self.config.embedding_model
    }
}

fn request_body(texts: &[String], model: &str, dimensions: Option<u32>) -> Value {
    let mut body = json!({"model": model, "input": texts});
    if let Some(dimensions) = dimensions {
        body["dimensions"] = json!(dimensions);
    }
    body
}

/// One batch of an answer.
#[derive(Debug, PartialEq)]
struct Batch {
    vectors: Vec<Vec<f32>>,
    input_tokens: Option<u64>,
    cost_micro_usd: Option<i64>,
}

/// `{"data": [{"index": 0, "embedding": [..]}, ..], "usage": {"prompt_tokens": 8, "cost": 0.0001}}`.
/// Exactly `expected` vectors (put back in `index` order), every number finite, all of the same
/// length and of `dimensions` when it was asked. Every usage field is optional.
fn parse(raw: &[u8], expected: usize, dimensions: Option<u32>) -> Result<Batch, LlmError> {
    let root: Value = serde_json::from_slice(raw).map_err(|_| malformed("body is not JSON"))?;
    let data = root
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| malformed("no data"))?;
    if data.len() != expected {
        return Err(malformed("wrong number of embeddings"));
    }
    let mut indexed: Vec<(usize, Vec<f32>)> = Vec::with_capacity(expected);
    for (position, item) in data.iter().enumerate() {
        let index = match item.get("index") {
            None => position,
            Some(i) => i
                .as_u64()
                .and_then(|i| usize::try_from(i).ok())
                .ok_or_else(|| malformed("bad index"))?,
        };
        let numbers = item
            .get("embedding")
            .and_then(Value::as_array)
            .ok_or_else(|| malformed("no embedding"))?;
        let mut vector = Vec::with_capacity(numbers.len());
        for n in numbers {
            let n = n
                .as_f64()
                .filter(|n| n.is_finite())
                .ok_or_else(|| malformed("embedding has a non-number"))?;
            vector.push(n as f32);
        }
        if vector.is_empty() || dimensions.is_some_and(|d| vector.len() != d as usize) {
            return Err(malformed("embedding has the wrong size"));
        }
        indexed.push((index, vector));
    }
    indexed.sort_by_key(|(i, _)| *i);
    if indexed.iter().enumerate().any(|(n, (i, _))| n != *i)
        || indexed.windows(2).any(|w| w[0].1.len() != w[1].1.len())
    {
        return Err(malformed("embeddings are not one per input"));
    }
    let usage = root.get("usage").and_then(Value::as_object);
    let number = |key: &str| {
        usage
            .and_then(|u| u.get(key))
            .and_then(Value::as_f64)
            .filter(|n| n.is_finite() && *n >= 0.0)
    };
    Ok(Batch {
        vectors: indexed.into_iter().map(|(_, v)| v).collect(),
        input_tokens: number("prompt_tokens")
            .or_else(|| number("total_tokens"))
            .map(|n| n as u64),
        cost_micro_usd: number("cost").map(usd_to_micro),
    })
}

fn add<T: std::ops::Add<Output = T>>(a: Option<T>, b: Option<T>) -> Option<T> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a + b),
        (a, b) => a.or(b),
    }
}

impl OpenRouterEmbedder {
    async fn batch(
        &self,
        texts: &[String],
        model: &str,
        dimensions: Option<u32>,
        timeout: Duration,
    ) -> Result<Batch, LlmError> {
        let mut url = self.config.base_url.clone();
        let path = format!("{}/api/v1/embeddings", url.path().trim_end_matches('/'));
        url.set_path(&path);
        let body = request_body(texts, model, dimensions)
            .to_string()
            .into_bytes();
        let (_, raw) = self
            .transport
            .post_json(
                Target::OpenRouter,
                &url,
                Some(&self.config.api_key),
                body,
                timeout,
            )
            .await
            .map_err(map_error)?;
        parse(&raw, texts.len(), dimensions)
    }
}

impl EmbeddingProvider for OpenRouterEmbedder {
    fn embed(&self, request: EmbeddingRequest) -> EmbedFuture<'_> {
        Box::pin(async move {
            let model = request
                .model
                .clone()
                .unwrap_or_else(|| self.config.embedding_model.clone());
            let timeout = request.timeout.unwrap_or(EMBEDDING_TIMEOUT);
            let mut out = Embeddings {
                vectors: Vec::with_capacity(request.input.len()),
                model: model.clone(),
                input_tokens: None,
                cost_micro_usd: None,
            };
            for texts in request.input.chunks(EMBEDDING_BATCH) {
                let batch = self
                    .batch(texts, &model, request.dimensions, timeout)
                    .await?;
                out.vectors.extend(batch.vectors);
                out.input_tokens = add(out.input_tokens, batch.input_tokens);
                out.cost_micro_usd = add(out.cost_micro_usd, batch.cost_micro_usd);
            }
            Ok(out)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::OutboundError;

    #[test]
    fn the_body_carries_the_texts_and_the_dimensions_only_when_asked() {
        let texts = vec!["uno".to_string(), "dos".to_string()];
        assert_eq!(
            request_body(&texts, "openai/text-embedding-3-small", Some(1536)),
            json!({
                "model": "openai/text-embedding-3-small",
                "input": ["uno", "dos"],
                "dimensions": 1536,
            })
        );
        assert!(request_body(&texts, "m", None).get("dimensions").is_none());
    }

    #[test]
    fn the_answer_comes_back_in_input_order_with_every_usage_field_optional() {
        let full = parse(
            br#"{"data":[{"index":1,"embedding":[0.5,0.25]},{"index":0,"embedding":[1,-1]}],
                 "usage":{"prompt_tokens":12,"total_tokens":12,"cost":0.0000124}}"#,
            2,
            Some(2),
        )
        .unwrap();
        assert_eq!(full.vectors, vec![vec![1.0, -1.0], vec![0.5, 0.25]]);
        assert_eq!(full.input_tokens, Some(12));
        assert_eq!(full.cost_micro_usd, Some(13), "rounded up to a micro-USD");
        let bare = parse(br#"{"data":[{"embedding":[0.1]}]}"#, 1, None).unwrap();
        assert_eq!(
            (bare.input_tokens, bare.cost_micro_usd, bare.vectors.len()),
            (None, None, 1)
        );
        let total_only = parse(
            br#"{"data":[{"embedding":[0.1]}],"usage":{"total_tokens":7}}"#,
            1,
            None,
        )
        .unwrap();
        assert_eq!(total_only.input_tokens, Some(7));
        let negative = parse(
            br#"{"data":[{"embedding":[0.1]}],"usage":{"cost":-1}}"#,
            1,
            None,
        )
        .unwrap();
        assert_eq!(negative.cost_micro_usd, None);
    }

    #[test]
    fn a_malformed_answer_is_refused_instead_of_stored() {
        let one = br#"{"data":[{"embedding":[0.1,0.2]}]}"#;
        assert!(parse(b"not json", 1, None).is_err());
        assert!(parse(br#"{"usage":{}}"#, 1, None).is_err(), "no data");
        assert!(parse(one, 2, None).is_err(), "fewer vectors than inputs");
        assert!(parse(one, 1, Some(3)).is_err(), "not the size asked");
        assert!(parse(br#"{"data":[{"embedding":[]}]}"#, 1, None).is_err());
        assert!(parse(br#"{"data":[{"embedding":["a"]}]}"#, 1, None).is_err());
        assert!(
            parse(
                br#"{"data":[{"embedding":[0.1]},{"embedding":[0.1,0.2]}]}"#,
                2,
                None
            )
            .is_err()
        );
        assert!(
            parse(
                br#"{"data":[{"index":0,"embedding":[1]},{"index":0,"embedding":[2]}]}"#,
                2,
                None
            )
            .is_err(),
            "repeated index"
        );
        assert!(parse(br#"{"data":[{"index":-1,"embedding":[1]}]}"#, 1, None).is_err());
    }

    #[test]
    fn outbound_errors_map_to_the_chat_provider_errors() {
        let t = Target::OpenRouter;
        assert_eq!(map_error(OutboundError::Timeout(t)), LlmError::Timeout);
        assert_eq!(
            map_error(OutboundError::Status {
                target: t,
                status: 402
            }),
            LlmError::Upstream { status: 402 }
        );
        assert_eq!(
            map_error(OutboundError::NotConfigured(t)),
            LlmError::NotConfigured
        );
    }

    #[test]
    fn usage_of_the_batches_adds_up() {
        assert_eq!(add(Some(3u64), Some(4)), Some(7));
        assert_eq!(add(None, Some(4u64)), Some(4));
        assert_eq!(add::<u64>(None, None), None);
    }
}
