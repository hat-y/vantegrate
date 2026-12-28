//! WhatsApp Cloud API client (T66, S39, ADR-0001 D56): `POST {base}/{phone_number_id}/messages`
//! with a text body, the call the dapsa n8n flow made ("Enviar a Meta"). The base URL comes from
//! the configuration (`META_GRAPH_BASE_URL`, default `https://graph.facebook.com/v25.0`) so tests
//! point at a stub. The access token is a per-tenant credential passed on every call; neither it
//! nor the message text is ever logged (the transport logs host, status and latency only).
//!
//! Errors are split by what the caller must do ([`MetaError::is_retryable`]): retry later
//! (5xx, 408, 429, timeouts, connection failures and the transient Meta codes) or give up
//! (any other refusal, which carries Meta's error code and title).

use std::time::Duration;

use reqwest::Url;
use serde_json::{Value, json};

use crate::config::Secret;
use crate::error::{OutboundError, Target};
use crate::http::Transport;

pub const DEFAULT_META_BASE_URL: &str = "https://graph.facebook.com/v25.0";
pub const DEFAULT_META_TIMEOUT: Duration = Duration::from_millis(15_000);
/// WhatsApp's limit for a text body, in characters.
pub const MAX_BUBBLE_CHARS: usize = 4096;
/// "Re-engagement message": the customer last wrote more than 24 h ago and only a template may be
/// sent. Not retryable, and never worked around by resending a template.
pub const WINDOW_CLOSED_CODE: i64 = 131_047;
const MAX_TITLE_CHARS: usize = 200;
/// Meta codes that are temporary even when answered with a 4xx: unknown/temporarily down (1, 2),
/// application and user rate limits (4, 17, 32, 613, 80007), throughput (130429), generic
/// "something went wrong" (131000), service unavailable (131016) and pair rate limit (131056).
const TRANSIENT_CODES: [i64; 11] = [
    1, 2, 4, 17, 32, 613, 80_007, 130_429, 131_000, 131_016, 131_056,
];

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum MetaError {
    /// Worth another attempt later; the reason has no body, token or URL in it.
    #[error("{0}")]
    Retryable(String),
    /// Meta refused the message for good (or accepted it without an id): `code` is Meta's error
    /// code (131047 outside the window, 131026 undeliverable, 190 invalid token, ...), `title` its
    /// message, or `HTTP <status>` when the body carried none.
    #[error("{}", permanent_text(*.code, .title, *.status))]
    Permanent {
        status: u16,
        code: Option<i64>,
        title: String,
    },
}

fn permanent_text(code: Option<i64>, title: &str, status: u16) -> String {
    match code {
        Some(c) => format!("{c}: {title}"),
        None => format!("HTTP {status}: {title}"),
    }
}

impl MetaError {
    pub fn is_retryable(&self) -> bool {
        matches!(self, Self::Retryable(_))
    }

    /// Meta does not accept the access token.
    pub fn is_key_rejected(&self) -> bool {
        matches!(
            self,
            Self::Permanent {
                code: Some(190),
                ..
            } | Self::Permanent { status: 401, .. }
        )
    }

    /// 131047: the 24 h customer-service window is closed.
    pub fn is_window_closed(&self) -> bool {
        matches!(
            self,
            Self::Permanent {
                code: Some(WINDOW_CLOSED_CODE),
                ..
            }
        )
    }
}

#[derive(Clone)]
pub struct MetaCloudClient {
    transport: Transport,
    base_url: Url,
    timeout: Duration,
}

impl MetaCloudClient {
    pub(crate) fn new(transport: Transport, base_url: Url, timeout: Duration) -> Self {
        Self {
            transport,
            base_url,
            timeout,
        }
    }

    pub fn base_url(&self) -> &Url {
        &self.base_url
    }

    /// Sends one text bubble (at most [`MAX_BUBBLE_CHARS`]; see [`split_bubbles`]) from the line
    /// `phone_number_id` to `to_wa_id`; returns the wamid. One attempt, never retried here.
    pub async fn send_text(
        &self,
        phone_number_id: &str,
        to_wa_id: &str,
        text: &str,
        access_token: &Secret,
    ) -> Result<String, MetaError> {
        let mut url = self.base_url.clone();
        // push() percent-encodes the id: a stored value can never change the path.
        url.path_segments_mut()
            .map_err(|()| MetaError::Retryable("Meta base URL cannot hold a path".into()))?
            .pop_if_empty()
            .push(phone_number_id)
            .push("messages");
        let body = serde_json::to_vec(&json!({
            "messaging_product": "whatsapp",
            "recipient_type": "individual",
            "to": to_wa_id,
            "type": "text",
            "text": { "preview_url": false, "body": text },
        }))
        .map_err(|_| MetaError::Retryable("request is not serializable".into()))?;
        let (status, raw) = self
            .transport
            .post_json_any_status(Target::Meta, &url, Some(access_token), body, self.timeout)
            .await
            .map_err(|e| match e {
                OutboundError::Timeout(_) => MetaError::Retryable("Meta timed out".into()),
                _ => MetaError::Retryable("Meta is unreachable".into()),
            })?;
        let parsed: Option<Value> = serde_json::from_slice(&raw).ok();
        if (200..300).contains(&status) {
            return parsed
                .as_ref()
                .and_then(|v| v.pointer("/messages/0/id"))
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .map(str::to_string)
                .ok_or(MetaError::Permanent {
                    status,
                    code: None,
                    title: "Meta accepted the message without an id".into(),
                });
        }
        let error = parsed.as_ref().and_then(|v| v.get("error"));
        let code = error.and_then(|e| e.get("code")).and_then(Value::as_i64);
        let title = error
            .and_then(|e| e.get("message"))
            .and_then(Value::as_str)
            .map(|m| m.chars().take(MAX_TITLE_CHARS).collect::<String>())
            .filter(|m| !m.is_empty());
        let transient = status >= 500
            || status == 408
            || status == 429
            || code.is_some_and(|c| TRANSIENT_CODES.contains(&c));
        if transient {
            return Err(MetaError::Retryable(match code {
                Some(c) => format!("Meta answered HTTP {status} (code {c})"),
                None => format!("Meta answered HTTP {status}"),
            }));
        }
        Err(MetaError::Permanent {
            status,
            code,
            title: title.unwrap_or_else(|| format!("HTTP {status}")),
        })
    }
}

/// What Meta says about one business phone number.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PhoneNumber {
    pub display_phone_number: Option<String>,
    pub verified_name: Option<String>,
    /// The webhook address set for this number alone.
    pub own_callback: Option<String>,
    /// Where its events go: its own address, else the account's, else the app's.
    pub callback: Option<String>,
}

/// Pages of an account's numbers read before giving up.
const MAX_NUMBER_PAGES: usize = 5;

impl MetaCloudClient {
    /// `GET {base}/{phone_number_id}`.
    pub async fn phone_number(
        &self,
        phone_number_id: &str,
        access_token: &Secret,
    ) -> Result<PhoneNumber, MetaError> {
        const FIELDS: &str = "display_phone_number,verified_name,webhook_configuration";
        let url = self.url(&[phone_number_id], &[("fields", FIELDS)])?;
        let body = self.read(&url, access_token).await?;
        let text = |pointer: &str| {
            body.pointer(pointer)
                .and_then(Value::as_str)
                .filter(|v| !v.is_empty())
                .map(|v| v.chars().take(MAX_TITLE_CHARS).collect::<String>())
        };
        let own_callback = text("/webhook_configuration/phone_number");
        let callback = own_callback
            .clone()
            .or_else(|| text("/webhook_configuration/whatsapp_business_account"))
            .or_else(|| text("/webhook_configuration/application"));
        Ok(PhoneNumber {
            display_phone_number: text("/display_phone_number"),
            verified_name: text("/verified_name"),
            own_callback,
            callback,
        })
    }

    /// Whether the number is one of the account's (`GET {base}/{waba_id}/phone_numbers`).
    pub async fn account_has_number(
        &self,
        account_id: &str,
        phone_number_id: &str,
        access_token: &Secret,
    ) -> Result<bool, MetaError> {
        let mut after = String::new();
        for _ in 0..MAX_NUMBER_PAGES {
            let mut query = vec![("fields", "id"), ("limit", "100")];
            if !after.is_empty() {
                query.push(("after", &after));
            }
            let url = self.url(&[account_id, "phone_numbers"], &query)?;
            let body = self.read(&url, access_token).await?;
            let data = body.get("data").and_then(Value::as_array);
            if data.is_some_and(|d| d.iter().any(|n| n["id"] == phone_number_id)) {
                return Ok(true);
            }
            // Only the cursor is taken: the `next` link is an address Meta chose.
            match body
                .pointer("/paging/cursors/after")
                .and_then(Value::as_str)
            {
                Some(next) if body.pointer("/paging/next").is_some() => after = next.into(),
                _ => break,
            }
        }
        Ok(false)
    }

    /// The id of the app the token belongs to (`GET {base}/app`).
    pub async fn app_id(&self, access_token: &Secret) -> Result<String, MetaError> {
        let url = self.url(&["app"], &[])?;
        let body = self.read(&url, access_token).await?;
        body.get("id")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or(MetaError::Permanent {
                status: 200,
                code: None,
                title: "Meta answered without an app id".into(),
            })
    }

    /// Whether the app `app_id` is subscribed to the account's events.
    pub async fn is_app_subscribed(
        &self,
        account_id: &str,
        app_id: &str,
        access_token: &Secret,
    ) -> Result<bool, MetaError> {
        let url = self.url(&[account_id, "subscribed_apps"], &[])?;
        let body = self.read(&url, access_token).await?;
        Ok(body.get("data").and_then(Value::as_array).is_some_and(|d| {
            d.iter()
                .any(|a| a["whatsapp_business_api_data"]["id"] == app_id)
        }))
    }

    /// Subscribes the token's app to the account's events.
    pub async fn subscribe_app(
        &self,
        account_id: &str,
        access_token: &Secret,
    ) -> Result<(), MetaError> {
        let url = self.url(&[account_id, "subscribed_apps"], &[])?;
        self.write(&url, access_token, Vec::new()).await
    }

    /// Sets the webhook address of this number alone as `(address, verify token)`; `None` removes
    /// it. Meta calls the address before accepting it.
    pub async fn set_number_callback(
        &self,
        phone_number_id: &str,
        callback: Option<(&str, &Secret)>,
        access_token: &Secret,
    ) -> Result<(), MetaError> {
        let url = self.url(&[phone_number_id], &[])?;
        let configuration = match callback {
            Some((address, verify)) => {
                json!({ "override_callback_uri": address, "verify_token": verify.expose() })
            }
            None => json!({ "override_callback_uri": "" }),
        };
        let body = serde_json::to_vec(&json!({ "webhook_configuration": configuration }))
            .map_err(|_| MetaError::Retryable("request is not serializable".into()))?;
        self.write(&url, access_token, body).await
    }

    fn url(&self, segments: &[&str], query: &[(&str, &str)]) -> Result<Url, MetaError> {
        let mut url = self.base_url.clone();
        url.path_segments_mut()
            .map_err(|()| MetaError::Retryable("Meta base URL cannot hold a path".into()))?
            .pop_if_empty()
            .extend(segments);
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        Ok(url)
    }

    async fn read(&self, url: &Url, token: &Secret) -> Result<Value, MetaError> {
        let (status, raw) = self.get(url, token, 1024 * 1024).await?;
        Self::answer(status, &raw)
    }

    async fn write(&self, url: &Url, token: &Secret, body: Vec<u8>) -> Result<(), MetaError> {
        let (status, raw) = self
            .transport
            .post_json_any_status(Target::Meta, url, Some(token), body, self.timeout)
            .await
            .map_err(|e| match e {
                OutboundError::Timeout(_) => MetaError::Retryable("Meta timed out".into()),
                _ => MetaError::Retryable("Meta is unreachable".into()),
            })?;
        Self::answer(status, &raw).map(drop)
    }

    fn answer(status: u16, raw: &[u8]) -> Result<Value, MetaError> {
        let body: Value = serde_json::from_slice(raw).unwrap_or(Value::Null);
        if (200..300).contains(&status) {
            Ok(body)
        } else {
            Err(Self::refusal(status, &body))
        }
    }
}

/// A media file downloaded from Meta.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaFile {
    pub bytes: Vec<u8>,
    /// `mime_type` Meta reported for the media (informational: callers decide from the bytes).
    pub mime_type: Option<String>,
}

impl MetaCloudClient {
    /// Downloads an inbound media: `GET {base}/{media_id}` answers `{ url, mime_type, file_size }`
    /// and the file is `GET url` with the same bearer token. A file over `max_bytes` is refused
    /// (permanent) without being read to the end. One attempt each, never retried here: 5xx, 408,
    /// 429, timeouts and unreachable are [`MetaError::Retryable`]; any other refusal (an expired
    /// or unknown media id, a revoked token) is [`MetaError::Permanent`].
    pub async fn download_media(
        &self,
        media_id: &str,
        access_token: &Secret,
        max_bytes: usize,
    ) -> Result<MediaFile, MetaError> {
        let mut url = self.base_url.clone();
        url.path_segments_mut()
            .map_err(|()| MetaError::Retryable("Meta base URL cannot hold a path".into()))?
            .pop_if_empty()
            .push(media_id);
        let (status, raw) = self.get(&url, access_token, 64 * 1024).await?;
        let info: Value = serde_json::from_slice(&raw).unwrap_or(Value::Null);
        if !(200..300).contains(&status) {
            return Err(Self::refusal(status, &info));
        }
        let file_url = info
            .get("url")
            .and_then(Value::as_str)
            .and_then(|u| Url::parse(u).ok())
            .ok_or(MetaError::Permanent {
                status,
                code: None,
                title: "Meta answered without a media URL".into(),
            })?;
        if info
            .get("file_size")
            .and_then(Value::as_u64)
            .is_some_and(|n| n > max_bytes as u64)
        {
            return Err(MetaError::Permanent {
                status: 413,
                code: None,
                title: "the media is larger than the limit".into(),
            });
        }
        let mime_type = info
            .get("mime_type")
            .and_then(Value::as_str)
            .map(str::to_string);
        let (status, bytes) = self.get(&file_url, access_token, max_bytes).await?;
        if !(200..300).contains(&status) {
            return Err(Self::refusal(status, &Value::Null));
        }
        Ok(MediaFile { bytes, mime_type })
    }

    async fn get(
        &self,
        url: &Url,
        token: &Secret,
        limit: usize,
    ) -> Result<(u16, Vec<u8>), MetaError> {
        self.transport
            .get_any_status(Target::Meta, url, token, self.timeout, limit)
            .await
            .map_err(|e| match e {
                OutboundError::Timeout(_) => MetaError::Retryable("Meta timed out".into()),
                OutboundError::ResponseTooLarge { .. } => MetaError::Permanent {
                    status: 413,
                    code: None,
                    title: "the media is larger than the limit".into(),
                },
                _ => MetaError::Retryable("Meta is unreachable".into()),
            })
    }

    fn refusal(status: u16, body: &Value) -> MetaError {
        let error = body.get("error");
        let code = error.and_then(|e| e.get("code")).and_then(Value::as_i64);
        if status >= 500 || status == 408 || status == 429 {
            return MetaError::Retryable(format!("Meta answered HTTP {status}"));
        }
        MetaError::Permanent {
            status,
            code,
            title: error
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
                .map(|m| m.chars().take(MAX_TITLE_CHARS).collect::<String>())
                .filter(|m| !m.is_empty())
                .unwrap_or_else(|| format!("HTTP {status}")),
        }
    }
}

/// Splits `text` into bubbles of at most [`MAX_BUBBLE_CHARS`] characters, breaking at the last
/// blank line, else line break, else space inside the window, else exactly at the limit (on a
/// character boundary). Separators at a break are dropped, nothing else is changed; blank text
/// has no bubbles.
pub fn split_bubbles(text: &str) -> Vec<String> {
    let mut bubbles = Vec::new();
    let mut rest = text.trim();
    while rest.chars().count() > MAX_BUBBLE_CHARS {
        let limit = rest
            .char_indices()
            .nth(MAX_BUBBLE_CHARS)
            .map_or(rest.len(), |(i, _)| i);
        let window = &rest[..limit];
        let cut = ["\n\n", "\n", " "]
            .iter()
            .find_map(|sep| window.rfind(sep).filter(|i| *i > 0));
        match cut {
            Some(i) => {
                bubbles.push(window[..i].trim_end().to_string());
                rest = rest[i..].trim_start();
            }
            None => {
                bubbles.push(window.to_string());
                rest = &rest[limit..];
            }
        }
    }
    if !rest.is_empty() {
        bubbles.push(rest.to_string());
    }
    bubbles
}
