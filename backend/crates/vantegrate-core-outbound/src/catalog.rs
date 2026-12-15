//! The OpenRouter model catalogue (`GET {base}/api/v1/models`, S14): which models can call tools
//! and what each one costs, so Setup can offer them and the usage ledger can price a call with the
//! real rate.
//!
//! - Only models whose `supported_parameters` include `tools` are kept (VantiOS is a tool loop).
//! - Prices arrive as decimal strings in USD per token (`"0.0000001"`). They become **integer
//!   micro-USD per one million tokens** with exact decimal arithmetic: no float is ever parsed. A
//!   model with a missing, negative or unparsable price is dropped, never guessed.
//! - The copy lives in memory for [`CATALOG_TTL`] (24 h). Refreshes are single-flight: any number
//!   of callers share one request. A failed refresh keeps the last good copy and is not retried for
//!   [`RETRY_AFTER_FAILURE`]. With no good copy at all the caller falls back to its built-in table
//!   (`None` here).
//! - The base URL and the key are the ones of the chat client, so tests can point it at a stub.
//!   Logging is the transport's (host, status, latency) plus a count; never a key or a body.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde_json::Value;

use crate::config::OpenRouterConfig;
use crate::error::{OutboundError, Target};
use crate::http::Transport;

/// How long a fetched catalogue is served without asking again.
pub const CATALOG_TTL: Duration = Duration::from_secs(24 * 60 * 60);
/// After a failed refresh nobody asks again for this long (the last good copy keeps being served).
pub const RETRY_AFTER_FAILURE: Duration = Duration::from_secs(60);
/// The public list is about 1 MB; this is a bound, not an expectation.
const MAX_CATALOG_BYTES: usize = 8 * 1024 * 1024;
const MAX_ID_CHARS: usize = 200;
/// USD per token to micro-USD per million tokens is a factor of 10^12.
const SCALE_DIGITS: usize = 12;

/// One tool-capable model with its price in integer micro-USD per one million tokens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogModel {
    pub id: String,
    pub name: String,
    pub context_length: Option<u32>,
    pub input_micro_per_mtok: u64,
    /// OpenRouter's `input_cache_read`; the input price when the model does not publish one.
    pub cached_input_micro_per_mtok: u64,
    pub output_micro_per_mtok: u64,
    /// OpenRouter's `architecture.input_modalities` (`text`, `image`, `file`, `audio`...), as
    /// published; empty when the entry does not say.
    pub input_modalities: Vec<String>,
}

impl CatalogModel {
    /// `false` only when the catalogue says the model takes no images; a model that does not
    /// publish its modalities is given the benefit of the doubt.
    pub fn accepts_images(&self) -> bool {
        self.input_modalities.is_empty() || self.input_modalities.iter().any(|m| m == "image")
    }
}

/// A good copy of the catalogue, sorted by id.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogSnapshot {
    pub models: Vec<CatalogModel>,
    pub fetched_at: SystemTime,
}

impl CatalogSnapshot {
    pub fn find(&self, id: &str) -> Option<&CatalogModel> {
        self.models
            .binary_search_by(|m| m.id.as_str().cmp(id))
            .ok()
            .map(|i| &self.models[i])
    }
}

#[derive(Default)]
struct Data {
    snapshot: Option<Arc<CatalogSnapshot>>,
    fresh_until: Option<Instant>,
    retry_at: Option<Instant>,
}

impl Data {
    fn is_fresh(&self, now: Instant) -> bool {
        self.snapshot.is_some() && self.fresh_until.is_some_and(|t| now < t)
    }

    fn backing_off(&self, now: Instant) -> bool {
        self.retry_at.is_some_and(|t| now < t)
    }
}

struct Shared {
    data: Mutex<Data>,
    /// Held while one request is in flight: every other caller waits here and then finds the
    /// result in `data`.
    flight: tokio::sync::Mutex<()>,
}

#[derive(Clone)]
pub struct ModelCatalog {
    source: Option<(Transport, OpenRouterConfig)>,
    ttl: Duration,
    shared: Arc<Shared>,
}

impl ModelCatalog {
    pub(crate) fn new(transport: Transport, config: Option<OpenRouterConfig>) -> Self {
        Self::with_ttl(transport, config, CATALOG_TTL)
    }

    pub(crate) fn with_ttl(
        transport: Transport,
        config: Option<OpenRouterConfig>,
        ttl: Duration,
    ) -> Self {
        Self {
            source: config.map(|c| (transport, c)),
            ttl,
            shared: Arc::new(Shared {
                data: Mutex::new(Data::default()),
                flight: tokio::sync::Mutex::new(()),
            }),
        }
    }

    fn data(&self) -> std::sync::MutexGuard<'_, Data> {
        self.shared
            .data
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The catalogue, refreshed first when it is older than the TTL. `None`: OpenRouter is not
    /// configured, or it never answered with a usable list (use the built-in table).
    pub async fn fresh(&self) -> Option<Arc<CatalogSnapshot>> {
        let (transport, config) = self.source.as_ref()?;
        {
            let data = self.data();
            let now = Instant::now();
            if data.is_fresh(now) || data.backing_off(now) {
                return data.snapshot.clone();
            }
        }
        let _flight = self.shared.flight.lock().await;
        {
            // Somebody else may have refreshed while this caller waited for the flight.
            let data = self.data();
            let now = Instant::now();
            if data.is_fresh(now) || data.backing_off(now) {
                return data.snapshot.clone();
            }
        }
        let result = fetch(transport, config).await;
        let mut data = self.data();
        match result {
            Ok(models) => {
                tracing::info!(target: "outbound", models = models.len(), "model catalogue refreshed");
                data.snapshot = Some(Arc::new(CatalogSnapshot {
                    models,
                    fetched_at: SystemTime::now(),
                }));
                data.fresh_until = Some(Instant::now() + self.ttl);
                data.retry_at = None;
            }
            Err(e) => {
                tracing::warn!(target: "outbound", outcome = e.code(), kept_last_good = data.snapshot.is_some(),
                    "model catalogue refresh failed");
                data.retry_at = Some(Instant::now() + RETRY_AFTER_FAILURE);
            }
        }
        data.snapshot.clone()
    }

    /// Like [`fresh`](Self::fresh) but never makes the caller wait for a refresh when a copy
    /// exists: a stale copy is returned at once and refreshed in the background. Only the very
    /// first call (nothing in memory) waits. This is what the chat path uses to price a call.
    pub async fn current(&self) -> Option<Arc<CatalogSnapshot>> {
        self.source.as_ref()?;
        let (snapshot, stale) = {
            let data = self.data();
            let now = Instant::now();
            (
                data.snapshot.clone(),
                !data.is_fresh(now) && !data.backing_off(now),
            )
        };
        match snapshot {
            None => self.fresh().await,
            Some(snapshot) => {
                if stale {
                    let this = self.clone();
                    tokio::spawn(async move {
                        let _ = this.fresh().await;
                    });
                }
                Some(snapshot)
            }
        }
    }
}

fn malformed(reason: &'static str) -> OutboundError {
    OutboundError::Malformed {
        target: Target::OpenRouter,
        reason,
    }
}

async fn fetch(
    transport: &Transport,
    config: &OpenRouterConfig,
) -> Result<Vec<CatalogModel>, OutboundError> {
    let mut url = config.base_url.clone();
    let path = format!("{}/api/v1/models", url.path().trim_end_matches('/'));
    url.set_path(&path);
    let (status, raw) = transport
        .get_any_status(
            Target::OpenRouter,
            &url,
            &config.api_key,
            config.timeout,
            MAX_CATALOG_BYTES,
        )
        .await?;
    if !(200..300).contains(&status) {
        return Err(OutboundError::Status {
            target: Target::OpenRouter,
            status,
        });
    }
    parse_catalog(&raw)
}

/// The tool-capable models of an OpenRouter `/models` body, sorted by id. An entry that is not an
/// object, has no id, lacks `tools`, or has no exact price is skipped. A body that is not the
/// expected shape, or that leaves no model at all, is an error (it must not replace a good copy).
pub(crate) fn parse_catalog(raw: &[u8]) -> Result<Vec<CatalogModel>, OutboundError> {
    let root: Value = serde_json::from_slice(raw).map_err(|_| malformed("body is not JSON"))?;
    let data = root
        .as_object()
        .and_then(|o| o.get("data"))
        .and_then(Value::as_array)
        .ok_or_else(|| malformed("no model list"))?;
    let mut models: Vec<CatalogModel> = data.iter().filter_map(parse_model).collect();
    models.sort_by(|a, b| a.id.cmp(&b.id));
    models.dedup_by(|a, b| a.id == b.id);
    if models.is_empty() {
        return Err(malformed("no usable models"));
    }
    Ok(models)
}

fn parse_model(entry: &Value) -> Option<CatalogModel> {
    let entry = entry.as_object()?;
    let id = entry.get("id")?.as_str()?;
    if id.is_empty() || id.chars().count() > MAX_ID_CHARS || id.chars().any(char::is_whitespace) {
        return None;
    }
    let has_tools = entry
        .get("supported_parameters")?
        .as_array()?
        .iter()
        .any(|p| p.as_str() == Some("tools"));
    if !has_tools {
        return None;
    }
    let pricing = entry.get("pricing")?.as_object()?;
    let input = parse_price_per_mtok(pricing.get("prompt")?.as_str()?)?;
    let output = parse_price_per_mtok(pricing.get("completion")?.as_str()?)?;
    let cached = pricing
        .get("input_cache_read")
        .and_then(Value::as_str)
        .and_then(parse_price_per_mtok)
        .map_or(input, |c| c.min(input));
    let name = entry
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .unwrap_or(id);
    let context_length = entry
        .get("context_length")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .filter(|n| *n > 0);
    Some(CatalogModel {
        id: id.to_string(),
        name: name.chars().take(MAX_ID_CHARS).collect(),
        context_length,
        input_micro_per_mtok: input,
        cached_input_micro_per_mtok: cached,
        output_micro_per_mtok: output,
        input_modalities: entry
            .get("architecture")
            .and_then(|a| a.get("input_modalities"))
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_ascii_lowercase)
                    .collect()
            })
            .unwrap_or_default(),
    })
}

/// `"0.0000001"` (USD per token) to micro-USD per million tokens (`100_000`), exact. Plain
/// non-negative decimals only: no sign, no exponent, no spaces. Digits beyond the twelfth decimal
/// round **up** (a budget errs on the safe side). `None` for anything else or on overflow.
pub(crate) fn parse_price_per_mtok(text: &str) -> Option<u64> {
    let (int, frac) = text.split_once('.').unwrap_or((text, ""));
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if int.is_empty() || int.len() > SCALE_DIGITS || !digits(int) || !digits(frac) {
        return None;
    }
    if text.contains('.') && frac.is_empty() {
        return None;
    }
    let (kept, rest) = if frac.len() > SCALE_DIGITS {
        frac.split_at(SCALE_DIGITS)
    } else {
        (frac, "")
    };
    let mut value = int.parse::<u128>().ok()? * 10u128.pow(SCALE_DIGITS as u32);
    if !kept.is_empty() {
        let scale = SCALE_DIGITS - kept.len();
        value += kept.parse::<u128>().ok()? * 10u128.pow(scale as u32);
    }
    if rest.bytes().any(|b| b != b'0') {
        value += 1;
    }
    u64::try_from(value).ok()
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use serde_json::json;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::config::Secret;

    fn body(models: Value) -> Vec<u8> {
        json!({ "data": models }).to_string().into_bytes()
    }

    fn model(id: &str, params: &[&str], prompt: &str, completion: &str) -> Value {
        json!({
            "id": id, "name": format!("Name of {id}"), "context_length": 128_000,
            "supported_parameters": params,
            "pricing": {"prompt": prompt, "completion": completion},
        })
    }

    #[test]
    fn the_input_modalities_of_a_model_tell_whether_it_takes_images() {
        let mut text_only = model("vendor/text", &["tools"], "0.000001", "0.000002");
        text_only["architecture"] = json!({"input_modalities": ["text"]});
        let mut vision = model("vendor/vision", &["tools"], "0.000001", "0.000002");
        vision["architecture"] = json!({"input_modalities": ["Text", "IMAGE", "file"]});
        let unknown = model("vendor/unknown", &["tools"], "0.000001", "0.000002");
        let parsed = parse_catalog(&body(json!([text_only, vision, unknown]))).unwrap();
        let find = |id: &str| parsed.iter().find(|m| m.id == id).unwrap();
        assert_eq!(find("vendor/text").input_modalities, vec!["text"]);
        assert!(!find("vendor/text").accepts_images());
        assert_eq!(
            find("vendor/vision").input_modalities,
            vec!["text", "image", "file"]
        );
        assert!(find("vendor/vision").accepts_images());
        // Not published: the benefit of the doubt.
        assert!(find("vendor/unknown").input_modalities.is_empty());
        assert!(find("vendor/unknown").accepts_images());
    }

    #[test]
    fn prices_are_exact_integer_micro_usd_per_million_tokens() {
        assert_eq!(parse_price_per_mtok("0.0000001"), Some(100_000));
        assert_eq!(parse_price_per_mtok("0.0000005"), Some(500_000));
        assert_eq!(parse_price_per_mtok("0"), Some(0));
        assert_eq!(parse_price_per_mtok("0.0"), Some(0));
        assert_eq!(parse_price_per_mtok("0.00000125"), Some(1_250_000));
        assert_eq!(parse_price_per_mtok("1"), Some(1_000_000_000_000));
        assert_eq!(parse_price_per_mtok("0.000000000001"), Some(1));
        // A digit beyond the twelfth decimal rounds up, a zero one does not.
        assert_eq!(parse_price_per_mtok("0.0000000000011"), Some(2));
        assert_eq!(parse_price_per_mtok("0.0000000000010"), Some(1));
    }

    #[test]
    fn garbage_prices_are_rejected() {
        for bad in [
            "",
            " ",
            "-1",
            "-0.5",
            "+1",
            "1e-7",
            "1E3",
            "abc",
            "1.",
            ".5",
            "0.1.2",
            "0,5",
            "NaN",
            "inf",
            " 0.1",
            "0.1 ",
            "9999999999999",
            "0x10",
        ] {
            assert_eq!(parse_price_per_mtok(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn only_tool_capable_models_with_exact_prices_are_kept_sorted_by_id() {
        let raw = body(json!([
            model(
                "openai/gpt-6-luna",
                &["tools", "temperature"],
                "0.0000001",
                "0.0000005"
            ),
            model("vendor/no-tools", &["temperature"], "0.1", "0.1"),
            model("vendor/free", &["tools"], "0", "0"),
            model("vendor/auto-router", &["tools"], "-1", "-1"),
            model("vendor/garbage", &["tools"], "cheap", "0.1"),
            json!({"id": "vendor/numeric", "supported_parameters": ["tools"],
                   "pricing": {"prompt": 0.1, "completion": 0.2}}),
            json!({"id": "vendor/no-pricing", "supported_parameters": ["tools"]}),
            json!("not an object"),
            json!({"supported_parameters": ["tools"], "pricing": {"prompt": "0", "completion": "0"}}),
            model("a/first", &["tools"], "0.000001", "0.000002"),
        ]));
        let models = parse_catalog(&raw).unwrap();
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["a/first", "openai/gpt-6-luna", "vendor/free"]);
        let luna = &models[1];
        assert_eq!(luna.name, "Name of openai/gpt-6-luna");
        assert_eq!(luna.context_length, Some(128_000));
        assert_eq!(luna.input_micro_per_mtok, 100_000);
        assert_eq!(luna.output_micro_per_mtok, 500_000);
        assert_eq!(
            luna.cached_input_micro_per_mtok, 100_000,
            "no cache price: the input price"
        );
        assert_eq!(models[2].input_micro_per_mtok, 0);
    }

    #[test]
    fn a_cache_read_price_is_used_and_never_above_the_input_price() {
        let mut cheap = model("a/cheap", &["tools"], "0.000001", "0.000002");
        cheap["pricing"]["input_cache_read"] = json!("0.0000001");
        let mut odd = model("a/odd", &["tools"], "0.000001", "0.000002");
        odd["pricing"]["input_cache_read"] = json!("0.000009");
        let mut junk = model("a/junk", &["tools"], "0.000001", "0.000002");
        junk["pricing"]["input_cache_read"] = json!("lots");
        let models = parse_catalog(&body(json!([cheap, odd, junk]))).unwrap();
        // Sorted by id: cheap, junk, odd.
        assert_eq!(models[0].cached_input_micro_per_mtok, 100_000);
        assert_eq!(
            models[1].cached_input_micro_per_mtok, 1_000_000,
            "unparsable: the input price"
        );
        assert_eq!(
            models[2].cached_input_micro_per_mtok, 1_000_000,
            "clamped to the input price"
        );
    }

    #[test]
    fn a_body_that_is_not_a_model_list_or_leaves_no_model_is_an_error() {
        for raw in [
            &b"not json"[..],
            b"[]",
            b"{}",
            br#"{"data": "x"}"#,
            br#"{"data": []}"#,
            br#"{"data": [{"id": "a/b", "supported_parameters": ["temperature"]}]}"#,
        ] {
            assert!(
                parse_catalog(raw).is_err(),
                "{}",
                String::from_utf8_lossy(raw)
            );
        }
    }

    #[test]
    fn the_module_parses_no_float() {
        let source = include_str!("catalog.rs");
        let code = source.split("#[cfg(test)]").next().unwrap();
        for needle in ["f64", "f32", "as_f64", "parse::<f"] {
            assert!(!code.contains(needle), "{needle} in catalogue code");
        }
    }

    /// Serves the current body (HTTP 500 when `None`) and counts the requests of `/api/v1/models`.
    struct Upstream {
        port: u16,
        hits: Arc<AtomicUsize>,
        reply: Arc<Mutex<Option<Vec<u8>>>>,
    }

    async fn upstream(initial: Option<Vec<u8>>) -> Upstream {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let hits = Arc::new(AtomicUsize::new(0));
        let reply = Arc::new(Mutex::new(initial));
        let (h, r) = (hits.clone(), reply.clone());
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    return;
                };
                let (h, r) = (h.clone(), r.clone());
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let head = String::from_utf8_lossy(&buf[..n]).to_string();
                    assert!(head.starts_with("GET /api/v1/models "), "{head}");
                    h.fetch_add(1, Ordering::SeqCst);
                    // A slow answer, so concurrent callers really overlap.
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    let reply = r.lock().unwrap().clone();
                    let raw = match reply {
                        Some(b) => format!(
                            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                            b.len(),
                            String::from_utf8_lossy(&b)
                        ),
                        None => "HTTP/1.1 500 X\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                            .into(),
                    };
                    let _ = sock.write_all(raw.as_bytes()).await;
                    let _ = sock.shutdown().await;
                });
            }
        });
        Upstream { port, hits, reply }
    }

    fn catalog(port: u16, ttl: Duration) -> ModelCatalog {
        let config = OpenRouterConfig {
            base_url: format!("http://127.0.0.1:{port}").parse().unwrap(),
            api_key: Secret::new("sk-test-key-0123456789"),
            model: "m".into(),
            transcription_model: "t".into(),
            embedding_model: "e".into(),
            timeout: Duration::from_secs(5),
        };
        let transport = Transport::new(Duration::from_secs(2), 1024 * 1024).unwrap();
        ModelCatalog::with_ttl(transport, Some(config), ttl)
    }

    fn good() -> Vec<u8> {
        body(json!([model("a/one", &["tools"], "0.000001", "0.000002")]))
    }

    #[tokio::test]
    async fn the_catalogue_is_cached_and_concurrent_callers_share_one_request() {
        let up = upstream(Some(good())).await;
        let catalog = catalog(up.port, CATALOG_TTL);
        let (a, b, c) = tokio::join!(catalog.fresh(), catalog.fresh(), catalog.current());
        assert_eq!(a.unwrap().models.len(), 1);
        assert!(b.is_some() && c.is_some());
        assert_eq!(up.hits.load(Ordering::SeqCst), 1, "single flight");
        let again = catalog.fresh().await.unwrap();
        assert_eq!(again.find("a/one").unwrap().input_micro_per_mtok, 1_000_000);
        assert_eq!(
            up.hits.load(Ordering::SeqCst),
            1,
            "served from memory within the TTL"
        );
        assert_eq!(CATALOG_TTL, Duration::from_secs(86_400));
    }

    #[tokio::test]
    async fn a_stale_copy_is_refreshed_and_a_failed_refresh_keeps_the_last_good_one() {
        let up = upstream(Some(good())).await;
        let catalog = catalog(up.port, Duration::ZERO);
        assert!(catalog.fresh().await.is_some());
        assert_eq!(up.hits.load(Ordering::SeqCst), 1);
        *up.reply.lock().unwrap() = None;
        let kept = catalog
            .fresh()
            .await
            .expect("the last good copy survives a failure");
        assert_eq!(kept.models[0].id, "a/one");
        assert_eq!(
            up.hits.load(Ordering::SeqCst),
            2,
            "a stale copy was refreshed"
        );
        // A body with no usable model does not replace it either.
        *up.reply.lock().unwrap() = Some(body(json!([])));
        let again = catalog.fresh().await.unwrap();
        assert_eq!(again, kept);
        // After a failure nobody asks again right away.
        let hits = up.hits.load(Ordering::SeqCst);
        assert!(catalog.fresh().await.is_some());
        assert_eq!(up.hits.load(Ordering::SeqCst), hits);
    }

    #[tokio::test]
    async fn without_any_good_copy_the_answer_is_none_so_the_caller_uses_its_table() {
        let up = upstream(None).await;
        assert!(catalog(up.port, CATALOG_TTL).fresh().await.is_none());
        let unconfigured =
            ModelCatalog::new(Transport::new(Duration::from_secs(1), 1024).unwrap(), None);
        assert!(unconfigured.fresh().await.is_none());
        assert!(unconfigured.current().await.is_none());
    }
}
