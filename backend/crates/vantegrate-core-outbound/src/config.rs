//! Outbound configuration, read through the caller's lookup (core-api's `Config` is the only
//! reader of the environment). Variable names are the TS backend's where they exist:
//!
//! | Variable | TS origin | Default |
//! |---|---|---|
//! | `CHAT_OPENROUTER_URL`, falls back to `COMPARATOR_OPENROUTER_URL` | `chat/console/openrouter.ts:20` | `https://openrouter.ai` when only the key is set |
//! | `CHAT_OPENROUTER_KEY`, falls back to `COMPARATOR_OPENROUTER_KEY` (>= 20 chars) | `openrouter.ts:21,34` | not configured |
//! | `CHAT_OPENROUTER_MODEL`, falls back to `COMPARATOR_OPENROUTER_MODEL` | `summarize.ts:84-87` | `openai/gpt-4o-mini` |
//! | `VANTIOS_TRANSCRIPTION_MODEL` (voice notes, S8 of vantios-knowledge) | new | `openai/whisper-large-v3` |
//! | `VANTIOS_EMBEDDING_MODEL` (knowledge search vectors, T6 of vantios-knowledge) | new | `openai/text-embedding-3-small` (1536 dimensions) |
//! | `CHAT_OPENROUTER_TIMEOUT_MS`, falls back to `COMPARATOR_TIMEOUT_MS` | `openrouter.ts:22-25` | 25000 (1000..=120000) |
//! | `N8N_WEBHOOK_URL` | `env.ts` (required there) | not configured |
//! | `N8N_WEBHOOK_TOKEN` (bearer of every call to the webhook; >= 20 visible ASCII characters) | new | none sent |
//! | `N8N_TIMEOUT_MS` | new (TS: constant `CHAT_GATEWAY_TIMEOUT_MS`) | 25000 (1000..=120000) |
//! | `META_GRAPH_BASE_URL` | new (dapsa n8n: `graph.facebook.com/v25.0`) | `https://graph.facebook.com/v25.0` |
//! | `META_TIMEOUT_MS` | new | 15000 (1000..=120000) |
//! | `OUTBOUND_CONNECT_TIMEOUT_MS` | new | 5000 |
//! | `OUTBOUND_MAX_RESPONSE_BYTES` | new | 1048576 |
//!
//! Absent or empty = not configured (a call answers `NotConfigured`, never a startup failure). A
//! value that is present but invalid is a [`OutboundConfigError`] (fail fast, doc 05).

use std::fmt;
use std::time::Duration;

use reqwest::Url;

/// A value that must never reach logs.
#[derive(Clone)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
#[error("invalid {name}: {reason}")]
pub struct OutboundConfigError {
    pub name: &'static str,
    pub reason: String,
}

/// The public OpenRouter endpoint, used when a key is set without a URL (S24).
pub const DEFAULT_OPENROUTER_URL: &str = "https://openrouter.ai";
pub const DEFAULT_MODEL: &str = "openai/gpt-4o-mini";
/// Speech-to-text model of VantiOS voice notes, an OpenRouter `/api/v1/audio/transcriptions` model.
pub const DEFAULT_TRANSCRIPTION_MODEL: &str = "openai/whisper-large-v3";
/// Embedding model of the VantiOS knowledge search, an OpenRouter `/api/v1/embeddings` model; the
/// `embedding vector(1536)` column of `vantios_knowledge_chunks` fixes the size.
pub const DEFAULT_EMBEDDING_MODEL: &str = "openai/text-embedding-3-small";
pub const DEFAULT_CALL_TIMEOUT: Duration = Duration::from_millis(25_000);
pub const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_millis(5_000);
pub const DEFAULT_MAX_RESPONSE_BYTES: usize = 1024 * 1024;
/// `openrouter.ts:34`: a key shorter than this counts as not configured.
pub const MIN_API_KEY_LEN: usize = 20;
/// Shortest `N8N_WEBHOOK_TOKEN` accepted.
pub const MIN_WEBHOOK_TOKEN_LEN: usize = 20;
const MIN_CALL_TIMEOUT_MS: u64 = 1_000;
const MAX_CALL_TIMEOUT_MS: u64 = 120_000;

#[derive(Clone)]
pub struct OpenRouterConfig {
    /// Base without the trailing `/api/v1` (`openrouter.ts:40-46`); the client appends
    /// `/api/v1/chat/completions` and nothing else, so a caller can never choose the path.
    pub base_url: Url,
    pub api_key: Secret,
    pub model: String,
    /// Model of the voice-note transcriptions (`VANTIOS_TRANSCRIPTION_MODEL`).
    pub transcription_model: String,
    /// Model of the knowledge-search embeddings (`VANTIOS_EMBEDDING_MODEL`).
    pub embedding_model: String,
    pub timeout: Duration,
}

impl fmt::Debug for OpenRouterConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OpenRouterConfig")
            .field("host", &self.base_url.host_str())
            .field("api_key", &self.api_key)
            .field("model", &self.model)
            .field("transcription_model", &self.transcription_model)
            .field("embedding_model", &self.embedding_model)
            .field("timeout", &self.timeout)
            .finish()
    }
}

#[derive(Clone)]
pub struct N8nConfig {
    pub webhook_url: Url,
    /// Sent as `Authorization: Bearer` when the webhook asks for a key.
    pub token: Option<Secret>,
    pub timeout: Duration,
}

impl fmt::Debug for N8nConfig {
    /// The webhook URL is a credential in practice (secret path): only the host is shown.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("N8nConfig")
            .field("host", &self.webhook_url.host_str())
            .field("token", &self.token)
            .field("timeout", &self.timeout)
            .finish()
    }
}

/// WhatsApp Cloud API endpoint (T66). Unlike the other upstreams it always exists: only the access
/// token is per tenant, and it comes from the credential store.
#[derive(Debug, Clone)]
pub struct MetaConfig {
    /// Includes the API version; the client appends `/{phone_number_id}/messages`.
    pub base_url: Url,
    pub timeout: Duration,
}

impl Default for MetaConfig {
    fn default() -> Self {
        Self {
            base_url: Url::parse(crate::meta::DEFAULT_META_BASE_URL)
                .expect("the default Meta URL is valid"),
            timeout: crate::meta::DEFAULT_META_TIMEOUT,
        }
    }
}

#[derive(Debug, Clone)]
pub struct OutboundConfig {
    pub connect_timeout: Duration,
    pub max_response_bytes: usize,
    pub openrouter: Option<OpenRouterConfig>,
    pub n8n: Option<N8nConfig>,
    pub meta: MetaConfig,
}

impl Default for OutboundConfig {
    fn default() -> Self {
        Self {
            connect_timeout: DEFAULT_CONNECT_TIMEOUT,
            max_response_bytes: DEFAULT_MAX_RESPONSE_BYTES,
            openrouter: None,
            n8n: None,
            meta: MetaConfig::default(),
        }
    }
}

fn err(name: &'static str, reason: impl Into<String>) -> OutboundConfigError {
    OutboundConfigError {
        name,
        reason: reason.into(),
    }
}

/// First of `names` that is set and non-blank, with the name that supplied it.
fn first(
    get: &impl Fn(&str) -> Option<String>,
    names: &[&'static str],
) -> Option<(&'static str, String)> {
    names.iter().find_map(|n| {
        get(n)
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .map(|v| (*n, v))
    })
}

fn number(
    get: &impl Fn(&str) -> Option<String>,
    names: &[&'static str],
    default: u64,
    min: u64,
    max: u64,
) -> Result<u64, OutboundConfigError> {
    let Some((name, raw)) = first(get, names) else {
        return Ok(default);
    };
    let n: u64 = raw
        .parse()
        .map_err(|_| err(name, "must be a non-negative integer"))?;
    if !(min..=max).contains(&n) {
        return Err(err(name, format!("must be between {min} and {max}")));
    }
    Ok(n)
}

fn http_url(name: &'static str, raw: &str) -> Result<Url, OutboundConfigError> {
    let url = Url::parse(raw).map_err(|_| err(name, "must be an absolute URL"))?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(err(name, "must be an http or https URL with a host"));
    }
    Ok(url)
}

impl OutboundConfig {
    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self, OutboundConfigError> {
        let connect_timeout = Duration::from_millis(number(
            &get,
            &["OUTBOUND_CONNECT_TIMEOUT_MS"],
            DEFAULT_CONNECT_TIMEOUT.as_millis() as u64,
            1,
            MAX_CALL_TIMEOUT_MS,
        )?);
        let max_response_bytes = number(
            &get,
            &["OUTBOUND_MAX_RESPONSE_BYTES"],
            DEFAULT_MAX_RESPONSE_BYTES as u64,
            1,
            u32::MAX as u64,
        )? as usize;

        let url = first(&get, &["CHAT_OPENROUTER_URL", "COMPARATOR_OPENROUTER_URL"]);
        let key = first(&get, &["CHAT_OPENROUTER_KEY", "COMPARATOR_OPENROUTER_KEY"])
            .map(|(_, k)| k)
            .filter(|k| k.len() >= MIN_API_KEY_LEN);
        let url = url.or_else(|| {
            key.is_some()
                .then(|| ("CHAT_OPENROUTER_URL", DEFAULT_OPENROUTER_URL.to_string()))
        });
        let openrouter = match (url, key) {
            (Some((name, raw)), Some(key)) => {
                let mut base = http_url(name, &raw)?;
                let path = base.path().trim_end_matches('/');
                let path = path.strip_suffix("/api/v1").unwrap_or(path).to_string();
                base.set_path(&path);
                base.set_query(None);
                let model = first(
                    &get,
                    &["CHAT_OPENROUTER_MODEL", "COMPARATOR_OPENROUTER_MODEL"],
                )
                .map(|(_, m)| m)
                .unwrap_or_else(|| DEFAULT_MODEL.to_string());
                let timeout = number(
                    &get,
                    &["CHAT_OPENROUTER_TIMEOUT_MS", "COMPARATOR_TIMEOUT_MS"],
                    DEFAULT_CALL_TIMEOUT.as_millis() as u64,
                    MIN_CALL_TIMEOUT_MS,
                    MAX_CALL_TIMEOUT_MS,
                )?;
                Some(OpenRouterConfig {
                    base_url: base,
                    api_key: Secret::new(key),
                    model,
                    transcription_model: first(&get, &["VANTIOS_TRANSCRIPTION_MODEL"])
                        .map(|(_, m)| m)
                        .unwrap_or_else(|| DEFAULT_TRANSCRIPTION_MODEL.to_string()),
                    embedding_model: first(&get, &["VANTIOS_EMBEDDING_MODEL"])
                        .map(|(_, m)| m)
                        .unwrap_or_else(|| DEFAULT_EMBEDDING_MODEL.to_string()),
                    timeout: Duration::from_millis(timeout),
                })
            }
            _ => None,
        };

        // The reason never repeats the value.
        let token = match first(&get, &["N8N_WEBHOOK_TOKEN"]) {
            Some((name, raw)) => {
                if raw.len() < MIN_WEBHOOK_TOKEN_LEN || !raw.bytes().all(|b| b.is_ascii_graphic()) {
                    return Err(err(
                        name,
                        format!(
                            "must be at least {MIN_WEBHOOK_TOKEN_LEN} visible ASCII characters"
                        ),
                    ));
                }
                Some(Secret::new(raw))
            }
            None => None,
        };
        let n8n = match first(&get, &["N8N_WEBHOOK_URL"]) {
            Some((name, raw)) => Some(N8nConfig {
                webhook_url: http_url(name, &raw)?,
                token,
                timeout: Duration::from_millis(number(
                    &get,
                    &["N8N_TIMEOUT_MS"],
                    DEFAULT_CALL_TIMEOUT.as_millis() as u64,
                    MIN_CALL_TIMEOUT_MS,
                    MAX_CALL_TIMEOUT_MS,
                )?),
            }),
            None => None,
        };
        let meta = MetaConfig {
            base_url: match first(&get, &["META_GRAPH_BASE_URL"]) {
                Some((name, raw)) => http_url(name, raw.trim_end_matches('/'))?,
                None => MetaConfig::default().base_url,
            },
            timeout: Duration::from_millis(number(
                &get,
                &["META_TIMEOUT_MS"],
                crate::meta::DEFAULT_META_TIMEOUT.as_millis() as u64,
                MIN_CALL_TIMEOUT_MS,
                MAX_CALL_TIMEOUT_MS,
            )?),
        };
        Ok(Self {
            connect_timeout,
            max_response_bytes,
            openrouter,
            n8n,
            meta,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lookup(vars: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |name| {
            vars.iter()
                .find(|(k, _)| *k == name)
                .map(|(_, v)| (*v).to_string())
        }
    }

    const KEY: (&str, &str) = ("CHAT_OPENROUTER_KEY", "openrouter-key-for-rust-tests-0123");

    #[test]
    fn the_transcription_model_defaults_and_can_be_chosen_by_the_environment() {
        let default = OutboundConfig::from_lookup(lookup(&[KEY])).unwrap();
        assert_eq!(
            default.openrouter.unwrap().transcription_model,
            DEFAULT_TRANSCRIPTION_MODEL
        );
        let chosen = OutboundConfig::from_lookup(lookup(&[
            KEY,
            ("VANTIOS_TRANSCRIPTION_MODEL", " openai/gpt-4o-transcribe "),
        ]))
        .unwrap();
        let openrouter = chosen.openrouter.unwrap();
        assert_eq!(openrouter.transcription_model, "openai/gpt-4o-transcribe");
        // The chat model is not affected.
        assert_eq!(openrouter.model, DEFAULT_MODEL);
    }

    #[test]
    fn the_embedding_model_defaults_and_can_be_chosen_by_the_environment() {
        let default = OutboundConfig::from_lookup(lookup(&[KEY])).unwrap();
        assert_eq!(
            default.openrouter.unwrap().embedding_model,
            DEFAULT_EMBEDDING_MODEL
        );
        let chosen = OutboundConfig::from_lookup(lookup(&[
            KEY,
            ("VANTIOS_EMBEDDING_MODEL", " openai/text-embedding-3-large "),
        ]))
        .unwrap();
        let openrouter = chosen.openrouter.unwrap();
        assert_eq!(openrouter.embedding_model, "openai/text-embedding-3-large");
        assert_eq!(openrouter.model, DEFAULT_MODEL);
        // The key never shows in the debug output.
        assert!(!format!("{openrouter:?}").contains("rust-tests"));
    }

    #[test]
    fn the_webhook_token_is_optional_checked_at_start_and_never_shown() {
        const URL: (&str, &str) = ("N8N_WEBHOOK_URL", "https://n8n.example.test/webhook/x");
        const TOKEN: (&str, &str) = ("N8N_WEBHOOK_TOKEN", "webhook-token-for-tests-0123");
        let without = OutboundConfig::from_lookup(lookup(&[URL])).unwrap();
        assert!(without.n8n.unwrap().token.is_none());
        let n8n = OutboundConfig::from_lookup(lookup(&[URL, TOKEN]))
            .unwrap()
            .n8n
            .unwrap();
        assert_eq!(n8n.token.as_ref().map(Secret::expose), Some(TOKEN.1));
        assert!(!format!("{n8n:?}").contains(TOKEN.1));
        for bad in [
            &[URL, ("N8N_WEBHOOK_TOKEN", "short-secret")][..],
            &[("N8N_WEBHOOK_TOKEN", "has spaces inside this long token")][..],
        ] {
            let bad: &'static [(&str, &str)] = Box::leak(bad.to_vec().into_boxed_slice());
            let error = OutboundConfig::from_lookup(lookup(bad)).unwrap_err();
            assert_eq!(error.name, "N8N_WEBHOOK_TOKEN");
            assert!(!error.to_string().contains(bad[bad.len() - 1].1));
        }
    }
}
