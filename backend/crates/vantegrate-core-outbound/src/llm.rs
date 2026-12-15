//! Provider-neutral streaming chat (VantiOS, S8/S9): the turn loop talks to [`LlmProvider`], never
//! to OpenRouter. Gemini (or anything else) is a second implementation of the same trait.
//!
//! Cancellation: [`LlmStream`] owns the task that reads the HTTP response; dropping the stream
//! aborts that task, which drops the response and closes the connection.

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

/// A function the model may call. `parameters` is a JSON Schema object.
#[derive(Debug, Clone, PartialEq)]
pub struct LlmToolDef {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

/// A tool call the assistant made in an earlier step, replayed in the history.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LlmToolCall {
    pub id: String,
    pub name: String,
    pub arguments_json: String,
}

/// A binary part of a user message (VantiOS attachments, S8). `data_url` is a complete
/// `data:<type>;base64,<bytes>` URL built by the caller: this crate never decodes or logs it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LlmPart {
    /// An image the model looks at (multimodal `image_url` part).
    Image { data_url: String },
    /// A document the provider reads itself (OpenRouter `file` part, e.g. a PDF).
    File { filename: String, data_url: String },
}

impl LlmPart {
    /// What the part weighs in the input estimate, in characters of text.
    pub fn approx_chars(&self) -> usize {
        match self {
            // A picture costs roughly a thousand tokens, whatever its bytes.
            Self::Image { .. } => 4_000,
            // Base64 of the document; text of a PDF is about a tenth of that.
            Self::File { data_url, .. } => data_url.len() / 10,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum LlmMessage {
    System {
        content: String,
    },
    User {
        content: String,
    },
    /// A user message with binary parts after its text.
    UserParts {
        content: String,
        parts: Vec<LlmPart>,
    },
    Assistant {
        content: String,
        tool_calls: Vec<LlmToolCall>,
    },
    Tool {
        tool_call_id: String,
        content: String,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct LlmRequest {
    pub model: String,
    pub messages: Vec<LlmMessage>,
    pub tools: Vec<LlmToolDef>,
    pub max_output_tokens: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LlmChunk {
    TextDelta(String),
    /// Fully assembled (the streamed fragments are joined by the provider).
    ToolCall {
        id: String,
        name: String,
        arguments_json: String,
    },
    Usage {
        input_tokens: u64,
        cached_tokens: u64,
        output_tokens: u64,
    },
    /// Last chunk of a healthy stream; `finish_reason` is the provider's (`stop`, `tool_calls`,
    /// `length`, ...).
    Done {
        finish_reason: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum LlmError {
    #[error("the provider is rate limiting")]
    RateLimited { retry_after: Option<Duration> },
    #[error("the provider answered HTTP {status}")]
    Upstream { status: u16 },
    #[error("the provider did not answer in time")]
    Timeout,
    #[error("the provider sent an invalid stream: {reason}")]
    Malformed { reason: &'static str },
    #[error("the provider is unreachable")]
    Unreachable,
    #[error("the provider is not configured")]
    NotConfigured,
}

/// Stream of chunks. Dropping it cancels the upstream request.
pub struct LlmStream {
    rx: mpsc::Receiver<Result<LlmChunk, LlmError>>,
    task: Option<JoinHandle<()>>,
}

impl LlmStream {
    pub(crate) fn new(
        rx: mpsc::Receiver<Result<LlmChunk, LlmError>>,
        task: JoinHandle<()>,
    ) -> Self {
        Self {
            rx,
            task: Some(task),
        }
    }

    /// Next chunk; `None` when the stream is over (after `Done` or after an `Err`).
    pub async fn next(&mut self) -> Option<Result<LlmChunk, LlmError>> {
        self.rx.recv().await
    }

    /// A stream that replays `items` (no task behind it).
    #[cfg(any(test, feature = "test-util"))]
    fn from_items(items: Vec<Result<LlmChunk, LlmError>>) -> Self {
        let (tx, rx) = mpsc::channel(items.len().max(1));
        for item in items {
            // Capacity equals the item count: never fails.
            let _ = tx.try_send(item);
        }
        Self { rx, task: None }
    }

    /// Replays `items`, then stays open without ending (an upstream that stalls mid-answer). The
    /// task behind it ends when the stream is dropped, like the real provider's.
    #[cfg(any(test, feature = "test-util"))]
    fn hanging(items: Vec<Result<LlmChunk, LlmError>>) -> Self {
        let (tx, rx) = mpsc::channel(items.len() + 1);
        for item in items {
            // Capacity exceeds the item count: never fails.
            let _ = tx.try_send(item);
        }
        let task = tokio::spawn(async move { tx.closed().await });
        Self {
            rx,
            task: Some(task),
        }
    }
}

impl Drop for LlmStream {
    fn drop(&mut self) {
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }
}

pub type LlmFuture<'a> = Pin<Box<dyn Future<Output = Result<LlmStream, LlmError>> + Send + 'a>>;

/// Object-safe (`Arc<dyn LlmProvider>`). Errors before the first byte (HTTP 429, 5xx, timeout)
/// come as the `Err` of the future; errors mid-stream as an `Err` item, after which the stream ends.
pub trait LlmProvider: Send + Sync {
    fn stream_chat(&self, request: LlmRequest) -> LlmFuture<'_>;
}

/// Scripted provider for tests of other crates (`test-util` feature): each `stream_chat` call
/// plays the next script. A behavioral fake: it produces streams, it asserts nothing.
/// One scripted `stream_chat` outcome: the chunks of the stream, or the error before it opens.
#[cfg(any(test, feature = "test-util"))]
pub type FakeScript = Result<Vec<Result<LlmChunk, LlmError>>, LlmError>;

#[cfg(any(test, feature = "test-util"))]
pub struct FakeProvider {
    scripts: std::sync::Mutex<std::collections::VecDeque<FakeScript>>,
    requests: std::sync::Mutex<Vec<LlmRequest>>,
    hang: bool,
}

#[cfg(any(test, feature = "test-util"))]
impl FakeProvider {
    /// One entry per expected call: `Ok(chunks)` streams them, `Err(e)` fails the call itself.
    pub fn new(scripts: Vec<Result<Vec<Result<LlmChunk, LlmError>>, LlmError>>) -> Self {
        Self {
            scripts: std::sync::Mutex::new(scripts.into()),
            requests: std::sync::Mutex::new(Vec::new()),
            hang: false,
        }
    }

    /// One script whose stream sends `chunks` and then stalls (never `Done`, never ends) until the
    /// caller drops it: the cancellation case.
    pub fn hanging(chunks: Vec<LlmChunk>) -> Self {
        let mut fake = Self::with_chunks(chunks);
        fake.hang = true;
        fake
    }

    /// Convenience: a single successful script.
    pub fn with_chunks(chunks: Vec<LlmChunk>) -> Self {
        Self::new(vec![Ok(chunks.into_iter().map(Ok).collect())])
    }

    /// Requests received so far (to inspect what the caller sent).
    pub fn requests(&self) -> Vec<LlmRequest> {
        self.requests.lock().map(|r| r.clone()).unwrap_or_default()
    }
}

#[cfg(any(test, feature = "test-util"))]
impl LlmProvider for FakeProvider {
    fn stream_chat(&self, request: LlmRequest) -> LlmFuture<'_> {
        if let Ok(mut r) = self.requests.lock() {
            r.push(request);
        }
        let next = self.scripts.lock().ok().and_then(|mut s| s.pop_front());
        let hang = self.hang;
        Box::pin(async move {
            match next {
                Some(Ok(items)) if hang => Ok(LlmStream::hanging(items)),
                Some(Ok(items)) => Ok(LlmStream::from_items(items)),
                Some(Err(e)) => Err(e),
                None => Err(LlmError::Malformed {
                    reason: "fake provider has no script left",
                }),
            }
        })
    }
}
