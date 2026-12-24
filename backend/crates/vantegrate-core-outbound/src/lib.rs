//! Outbound HTTP for the client modules (T36, ADR-0001 D42): one hardened transport and typed
//! wrappers, [`OpenRouterClient`], [`N8nClient`] and [`MetaCloudClient`] (T66).
//!
//! Own crate (not a core-api module): no axum/sqlx dependency, so the TLS/HTTP stack stays out of
//! the crates that only need types, and handlers depend on a typed [`OutboundError`] instead of
//! reqwest. Policy, identical for every call:
//! - rustls only (no native-tls/OpenSSL), redirects NOT followed, no proxies of our own;
//! - connect timeout from config and a total timeout per call (config default, per-call override);
//! - response read in chunks and refused beyond `max_response_bytes`;
//! - one attempt: no automatic retry (every call here is a non-idempotent POST);
//! - tracing of target, host, status and latency only: never URLs, bodies or credentials.

mod catalog;
mod config;
mod embeddings;
mod error;
mod http;
mod llm;
mod llm_openrouter;
mod meta;
mod n8n;
mod openrouter;
mod transcription;

pub use catalog::{CATALOG_TTL, CatalogModel, CatalogSnapshot, ModelCatalog, RETRY_AFTER_FAILURE};
pub use config::{
    DEFAULT_ARCONTE_TIMEOUT, DEFAULT_CALL_TIMEOUT, DEFAULT_CONNECT_TIMEOUT,
    DEFAULT_EMBEDDING_MODEL, DEFAULT_MAX_RESPONSE_BYTES, DEFAULT_MODEL, MIN_API_KEY_LEN, N8nConfig,
    OpenRouterConfig, OutboundConfig, OutboundConfigError, Secret,
};
pub use embeddings::{
    EMBEDDING_BATCH, EMBEDDING_TIMEOUT, EmbedFuture, EmbeddingProvider, EmbeddingRequest,
    Embeddings, OpenRouterEmbedder,
};
pub use error::{
    OutboundError, Target, UPSTREAM_ERROR, UPSTREAM_MALFORMED, UPSTREAM_NOT_CONFIGURED,
    UPSTREAM_TIMEOUT,
};
#[cfg(any(test, feature = "test-util"))]
pub use llm::FakeProvider;
pub use llm::{
    LlmChunk, LlmError, LlmFuture, LlmMessage, LlmPart, LlmProvider, LlmRequest, LlmStream,
    LlmToolCall, LlmToolDef,
};
pub use llm_openrouter::OpenRouterProvider;
pub use meta::{
    DEFAULT_META_BASE_URL, DEFAULT_META_TIMEOUT, MAX_BUBBLE_CHARS, MediaFile, MetaCloudClient,
    MetaError, WINDOW_CLOSED_CODE, split_bubbles,
};
pub use n8n::{N8nClient, N8nResponse, reply_text};
pub use openrouter::{
    ChatCompletion, ChatCompletionRequest, ChatMessage, ChatRole, DocumentAnswer, DocumentRequest,
    OpenRouterClient, ProviderFailure, document_mime,
};
pub use transcription::{
    OpenRouterTranscriber, TRANSCRIPTION_TIMEOUT, TranscribeFuture, Transcription,
    TranscriptionProvider, TranscriptionRequest, usd_to_micro,
};

/// Both clients, built once from the configuration. A missing section is "not configured": the
/// accessor answers [`OutboundError::NotConfigured`] and nothing panics or fails at startup.
#[derive(Clone)]
pub struct Outbound {
    openrouter: Option<OpenRouterClient>,
    llm: Option<OpenRouterProvider>,
    transcriber: Option<OpenRouterTranscriber>,
    embedder: Option<OpenRouterEmbedder>,
    catalog: ModelCatalog,
    n8n: Option<N8nClient>,
    arconte: Option<N8nClient>,
    meta: MetaCloudClient,
    /// What a tenant's own key is combined with (URL, models, timeout): the platform's OpenRouter
    /// configuration. Kept so a client can be rebuilt around another key (S12).
    transport: http::Transport,
    base: Option<OpenRouterConfig>,
}

/// What OpenRouter said about a key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyCheck {
    Valid,
    /// 401 or 403: OpenRouter does not accept this key.
    Rejected,
}

impl Outbound {
    /// Fails only when the TLS backend cannot be initialised.
    pub fn new(config: &OutboundConfig) -> Result<Self, reqwest::Error> {
        let transport = http::Transport::new(config.connect_timeout, config.max_response_bytes)?;
        Ok(Self {
            openrouter: config
                .openrouter
                .clone()
                .map(|c| OpenRouterClient::new(transport.clone(), c)),
            llm: config
                .openrouter
                .clone()
                .map(|c| OpenRouterProvider::new(transport.clone(), c)),
            transcriber: config
                .openrouter
                .clone()
                .map(|c| OpenRouterTranscriber::new(transport.clone(), c)),
            embedder: config
                .openrouter
                .clone()
                .map(|c| OpenRouterEmbedder::new(transport.clone(), c)),
            catalog: ModelCatalog::new(transport.clone(), config.openrouter.clone()),
            n8n: config
                .n8n
                .clone()
                .map(|c| N8nClient::new(transport.clone(), c)),
            arconte: config
                .arconte
                .clone()
                .map(|c| N8nClient::new(transport.clone(), c)),
            meta: MetaCloudClient::new(
                transport.clone(),
                config.meta.base_url.clone(),
                config.meta.timeout,
            ),
            transport,
            base: config.openrouter.clone(),
        })
    }

    /// The platform's OpenRouter configuration with `key` instead of the platform's key.
    fn base_with_key(&self, key: &Secret) -> Result<OpenRouterConfig, OutboundError> {
        let mut config = self
            .base
            .clone()
            .ok_or(OutboundError::NotConfigured(Target::OpenRouter))?;
        config.api_key = key.clone();
        Ok(config)
    }

    /// [`Self::llm_provider`] running on `key` (a tenant's own OpenRouter key, S12). Cheap: no
    /// connection is shared per key, the transport is.
    pub fn llm_provider_with_key(&self, key: &Secret) -> Result<OpenRouterProvider, OutboundError> {
        Ok(OpenRouterProvider::new(
            self.transport.clone(),
            self.base_with_key(key)?,
        ))
    }

    /// [`Self::openrouter`] (the one-shot chat completion client) running on `key`.
    pub fn openrouter_with_key(&self, key: &Secret) -> Result<OpenRouterClient, OutboundError> {
        Ok(OpenRouterClient::new(
            self.transport.clone(),
            self.base_with_key(key)?,
        ))
    }

    /// [`Self::transcriber`] running on `key`.
    pub fn transcriber_with_key(
        &self,
        key: &Secret,
    ) -> Result<OpenRouterTranscriber, OutboundError> {
        Ok(OpenRouterTranscriber::new(
            self.transport.clone(),
            self.base_with_key(key)?,
        ))
    }

    /// [`Self::embedder`] running on `key`.
    pub fn embedder_with_key(&self, key: &Secret) -> Result<OpenRouterEmbedder, OutboundError> {
        Ok(OpenRouterEmbedder::new(
            self.transport.clone(),
            self.base_with_key(key)?,
        ))
    }

    /// Asks OpenRouter whether it accepts `key`: one authenticated `GET /api/v1/key` (free, it only
    /// describes the key). 401/403 is [`KeyCheck::Rejected`]; any other failure (down, timeout, 5xx)
    /// says nothing about the key and is an error. Never retried; the key is never logged.
    pub async fn check_openrouter_key(&self, key: &Secret) -> Result<KeyCheck, OutboundError> {
        let config = self.base_with_key(key)?;
        let mut url = config.base_url.clone();
        let path = format!("{}/api/v1/key", url.path().trim_end_matches('/'));
        url.set_path(&path);
        let (status, _) = self
            .transport
            .get_any_status(Target::OpenRouter, &url, key, config.timeout, 64 * 1024)
            .await?;
        match status {
            200..=299 => Ok(KeyCheck::Valid),
            401 | 403 => Ok(KeyCheck::Rejected),
            status => Err(OutboundError::Status {
                target: Target::OpenRouter,
                status,
            }),
        }
    }

    pub fn openrouter(&self) -> Result<&OpenRouterClient, OutboundError> {
        self.openrouter
            .as_ref()
            .ok_or(OutboundError::NotConfigured(Target::OpenRouter))
    }

    /// The streaming LLM provider behind the [`LlmProvider`] trait (OpenRouter today).
    pub fn llm_provider(&self) -> Result<&OpenRouterProvider, OutboundError> {
        self.llm
            .as_ref()
            .ok_or(OutboundError::NotConfigured(Target::OpenRouter))
    }

    /// Speech-to-text behind the [`TranscriptionProvider`] trait (OpenRouter today).
    pub fn transcriber(&self) -> Result<&OpenRouterTranscriber, OutboundError> {
        self.transcriber
            .as_ref()
            .ok_or(OutboundError::NotConfigured(Target::OpenRouter))
    }

    /// Text embeddings behind the [`EmbeddingProvider`] trait (OpenRouter today).
    pub fn embedder(&self) -> Result<&OpenRouterEmbedder, OutboundError> {
        self.embedder
            .as_ref()
            .ok_or(OutboundError::NotConfigured(Target::OpenRouter))
    }

    /// The OpenRouter model catalogue (always present; empty answers when OpenRouter is not
    /// configured).
    pub fn model_catalog(&self) -> &ModelCatalog {
        &self.catalog
    }

    /// The Arconte extraction webhook (`N8N_ARCONTE_WEBHOOK_URL`), distinct from the chat one.
    pub fn arconte(&self) -> Result<&N8nClient, OutboundError> {
        self.arconte
            .as_ref()
            .ok_or(OutboundError::NotConfigured(Target::N8n))
    }

    /// The WhatsApp Cloud API client (always present: the credentials are per tenant, T69).
    pub fn meta(&self) -> &MetaCloudClient {
        &self.meta
    }

    pub fn n8n(&self) -> Result<&N8nClient, OutboundError> {
        self.n8n
            .as_ref()
            .ok_or(OutboundError::NotConfigured(Target::N8n))
    }
}
