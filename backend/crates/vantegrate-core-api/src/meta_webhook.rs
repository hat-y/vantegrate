//! Meta Cloud API webhook (T63, S36, S39, S40, ADR-0001 D55): WhatsApp events go straight to the
//! backend, one URL per tenant: `/webhooks/meta/{tenant}` (the slug, because Meta's call carries no
//! Host we can resolve a tenant from and the URL is configured once per client in its Meta app).
//!
//! * `GET`: Meta's subscription check. `hub.verify_token` is compared in constant time with the
//!   tenant's decrypted `verify_token` (T69) and `hub.challenge` is echoed as `text/plain`; every
//!   other outcome (unknown tenant, no token stored, wrong token, wrong mode) is the same 403.
//! * `POST`: `X-Hub-Signature-256` (`sha256=` + HMAC-SHA256 of the RAW body) is verified BEFORE
//!   the JSON is parsed, against the app secrets of the tenant and of its lines; matching none is
//!   401 and nothing is stored. Then the messages and statuses of a line are applied only when the
//!   signature matches THAT line's secret (its own credential, else the tenant's); the rest are
//!   dropped. A status also needs its reply to have been queued for that line. A line whose named credential cannot be opened makes the answer 500 (Meta retries)
//!   after the other lines are applied. Once the signature is valid the answer is 200 even for items that are ignored or a
//!   body that is not Meta's JSON (Meta retries every non-2xx). A database failure is the one
//!   exception: 500, so Meta retries, which is safe because inbound messages are idempotent by
//!   `wamid`.
//!
//! The pure parts (waId normalization, signature, payload parsing) are unit-tested here; the
//! behavior over HTTP is in `backend/tests/chat_ingest_rust`.

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, Query, Request, State};
use axum::http::header::CONTENT_TYPE;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::net::IpAddr;
use std::time::{Duration, Instant};
use subtle::ConstantTimeEq;
use uuid::Uuid;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::channel_integrations::{CredentialsError, PROVIDER_META_CLOUD};
use vantegrate_core_store::chat::{ChatChannel, MessageSource, NewMessage};
use vantegrate_core_store::chat_ingest::{DeliveryOutcome, DeliveryReport};
use vantegrate_core_store::secrets::SecretsError;
use vantegrate_core_types::chat::{MAX_DISPLAY_NAME_CHARS, MAX_MESSAGE_CHARS};

use crate::abuse_limit::Webhook;
use crate::app::AppState;
use crate::arconte_whatsapp::{MediaRef, enqueue_media};
use crate::auth::ClientIp;
use crate::chat_bot::route_inbound;
use crate::error::{ApiError, code};
use crate::modules::{ModuleRequirement, SelliumChat};
use crate::permission_sets::{begin, internal};

/// Largest webhook body read (Meta's payloads are a few KB; the server-wide limit also applies).
const MAX_BODY_BYTES: usize = 1024 * 1024;
/// `hub.challenge` is a short integer in practice; a longer value is not Meta.
const MAX_CHALLENGE_CHARS: usize = 256;
/// A message stamped further than this in the future is taken as "now" (clock skew guard).
const MAX_FUTURE_SKEW: Duration = Duration::from_secs(300);

pub fn routes() -> Router<AppState> {
    Router::new().route("/webhooks/meta/{tenant}", get(verify).post(receive))
}

// ---- Pure: waId, signature, payload ---------------------------------------------------------

/// Session key of a WhatsApp contact: digits only (`+`, spaces and dashes dropped), and an
/// Argentine mobile always spelled with the 9. Meta delivers the `wa_id` of Argentine mobiles as
/// `549` + 10 digits, but the same number is often typed or stored as `54` + 10 digits (campaign
/// lists, Salesforce). Both must be ONE conversation, so `54` + 10 digits (12 digits) becomes
/// `549` + 10 digits; `549...` and every non-Argentine number stay as they are. (The dispatcher, T66, sends to the number as Meta first
/// reported it, kept in `subscriber_id`, like the dapsa flow; this key is only the conversation's
/// identity.) `None` when nothing usable is left.
pub fn normalize_wa_id(raw: &str) -> Option<String> {
    let digits: String = raw.chars().filter(char::is_ascii_digit).collect();
    if digits.is_empty() || digits.len() > 20 {
        return None;
    }
    if digits.len() == 12 && digits.starts_with("54") && !digits.starts_with("549") {
        return Some(format!("549{}", &digits[2..]));
    }
    Some(digits)
}

fn sha256(text: &str) -> [u8; 32] {
    Sha256::digest(text.as_bytes()).into()
}

/// Constant-time equality of two secrets of any length (both are hashed first, so neither the
/// content nor the length decides the timing).
pub fn secrets_equal(a: &str, b: &str) -> bool {
    sha256(a).ct_eq(&sha256(b)).into()
}

fn hex_decode(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.is_ascii() {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

/// Whether the header could be a signature at all (`sha256=` + 32 bytes of hex).
fn signature_is_well_formed(header: Option<&str>) -> bool {
    header
        .and_then(|h| h.strip_prefix("sha256="))
        .and_then(hex_decode)
        .is_some_and(|sig| sig.len() == 32)
}

/// `X-Hub-Signature-256: sha256=<hex>` over the raw body (`verify_slice` compares in constant
/// time). Missing, malformed or wrong headers are all `false`.
pub fn signature_is_valid(app_secret: &str, body: &[u8], header: Option<&str>) -> bool {
    let Some(sig) = header
        .and_then(|h| h.strip_prefix("sha256="))
        .and_then(hex_decode)
    else {
        return false;
    };
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(app_secret.as_bytes()) else {
        return false;
    };
    mac.update(body);
    mac.verify_slice(&sig).is_ok()
}

/// One inbound message of a Meta `messages` change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Inbound {
    /// `wamid.*`, the idempotency key.
    pub wamid: String,
    /// The sender's `wa_id` as Meta wrote it (not normalized).
    pub from: String,
    /// `contacts[].profile.name` of that sender.
    pub name: Option<String>,
    /// Meta's `type` (`text`, `image`, ...).
    pub kind: String,
    /// The text, or the placeholder of a non-text type (`[image]`, `caption\n[image]`).
    pub text: String,
    /// `timestamp` (seconds since the epoch).
    pub timestamp: Option<i64>,
    /// The file of an `image` or `document` message (Arconte's WhatsApp intake reads it).
    pub media: Option<MediaRef>,
}

/// One delivery receipt of a Meta `statuses` change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Receipt {
    pub wamid: String,
    /// `sent`, `delivered`, `read` or `failed`.
    pub status: String,
    pub error_code: Option<String>,
    pub error_title: Option<String>,
}

/// One `entry[].changes[].value` with what the hub uses.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Batch {
    /// `metadata.phone_number_id`: the line that received the events.
    pub phone_number_id: Option<String>,
    pub messages: Vec<Inbound>,
    pub receipts: Vec<Receipt>,
}

fn text_of(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Meta's type names are lowercase words; anything else is shown as `unknown` (the placeholder is
/// stored and shown to operators).
fn clean_kind(kind: &str) -> String {
    if !kind.is_empty()
        && kind.len() <= 32
        && kind
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b == b'_' || b.is_ascii_digit())
    {
        kind.to_string()
    } else {
        "unknown".to_string()
    }
}

/// The text of a message (the dapsa receiver's rule): `text.body`; a media block is
/// `caption\n[type]` or `[type]` (the caption lives INSIDE the block; the newline matters to the
/// bot's loop detector); a template button or interactive reply is the text the person chose;
/// anything else is `[type]`. Media is not downloaded here.
fn message_text(m: &Value, kind: &str) -> String {
    let block = m.get(kind).unwrap_or(&Value::Null);
    let placeholder = format!("[{kind}]");
    match kind {
        "text" => text_of(block, "body").unwrap_or(placeholder),
        "image" | "video" | "audio" | "document" | "sticker" => match text_of(block, "caption") {
            Some(caption) => format!("{caption}\n{placeholder}"),
            None => placeholder,
        },
        "button" => text_of(block, "text").unwrap_or(placeholder),
        "interactive" => ["button_reply", "list_reply"]
            .iter()
            .find_map(|r| block.get(r).and_then(|b| text_of(b, "title")))
            .unwrap_or(placeholder),
        _ => placeholder,
    }
}

/// The media block of an `image` or `document` message: its id (what Meta downloads by), the
/// type it declares and the file name of a document.
fn media_of(m: &Value, kind: &str) -> Option<MediaRef> {
    if kind != "image" && kind != "document" {
        return None;
    }
    let block = m.get(kind)?;
    Some(MediaRef {
        id: text_of(block, "id")?,
        mime: text_of(block, "mime_type"),
        file_name: text_of(block, "filename"),
    })
}

fn error_text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn parse_value(value: &Value) -> Batch {
    let mut names: HashMap<&str, String> = HashMap::new();
    for c in value
        .get("contacts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let wa = c.get("wa_id").and_then(Value::as_str);
        let name = c.get("profile").and_then(|p| text_of(p, "name"));
        if let (Some(wa), Some(name)) = (wa, name) {
            names.insert(wa, name);
        }
    }
    let mut batch = Batch {
        phone_number_id: value
            .get("metadata")
            .and_then(|m| text_of(m, "phone_number_id")),
        ..Batch::default()
    };
    for m in value
        .get("messages")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let (Some(wamid), Some(from)) = (text_of(m, "id"), text_of(m, "from")) else {
            continue;
        };
        let kind = clean_kind(m.get("type").and_then(Value::as_str).unwrap_or_default());
        if kind == "reaction" {
            continue; // an emoji on an earlier message is not a message
        }
        batch.messages.push(Inbound {
            name: names.get(from.as_str()).cloned(),
            media: media_of(m, &kind),
            text: message_text(m, &kind),
            timestamp: m
                .get("timestamp")
                .and_then(|t| t.as_str().and_then(|s| s.parse().ok()).or(t.as_i64())),
            wamid,
            from,
            kind,
        });
    }
    for s in value
        .get("statuses")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let (Some(wamid), Some(status)) = (text_of(s, "id"), text_of(s, "status")) else {
            continue;
        };
        // A call status is not a message receipt (dapsa discards them the same way).
        if s.get("type").and_then(Value::as_str) == Some("call") || wamid.starts_with("wacid.") {
            continue;
        }
        let error = s.get("errors").and_then(|e| e.get(0));
        batch.receipts.push(Receipt {
            wamid,
            status,
            error_code: error.and_then(|e| e.get("code")).and_then(error_text),
            error_title: error.and_then(|e| {
                text_of(e, "title")
                    .or_else(|| text_of(e, "message"))
                    .or_else(|| e.get("error_data").and_then(|d| text_of(d, "details")))
            }),
        });
    }
    batch
}

/// `entry[].changes[]` with `field = messages` of a `whatsapp_business_account` payload, one
/// [`Batch`] per change, in order. `None` when the body is not a JSON object.
pub fn parse_payload(body: &[u8]) -> Option<Vec<Batch>> {
    let payload: Value = serde_json::from_slice(body).ok()?;
    let object = payload.as_object()?;
    if object
        .get("object")
        .and_then(Value::as_str)
        .is_some_and(|o| o != "whatsapp_business_account")
    {
        return Some(Vec::new());
    }
    let mut batches = Vec::new();
    for entry in object
        .get("entry")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        for change in entry
            .get("changes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if change.get("field").and_then(Value::as_str) != Some("messages") {
                continue;
            }
            if let Some(value) = change.get("value") {
                batches.push(parse_value(value));
            }
        }
    }
    Some(batches)
}

// ---- HTTP -----------------------------------------------------------------------------------

fn refused() -> ApiError {
    ApiError::forbidden("webhook verification failed")
}

fn not_configured() -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        code::INTEGRATIONS_NOT_CONFIGURED,
        "channel integrations are not configured on this server",
    )
}

/// The tenant's Meta credentials. `Ok(None)` for an unknown tenant. 503 without a master key.
async fn tenant_credentials(
    state: &AppState,
    slug: &str,
) -> Result<
    Option<(
        TenantContext,
        vantegrate_core_store::channel_integrations::ChannelCredentials,
        Option<vantegrate_core_store::secrets::ChannelSecret>,
    )>,
    ApiError,
> {
    let Some(keys) = state.config.channel_keys.clone() else {
        return Err(not_configured());
    };
    let Some(tenant) = state
        .store
        .find_active_tenant(slug)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Ok(None);
    };
    let mut tx = begin(state, &tenant).await?;
    let credentials = tx
        .load_channel_credentials(&keys, PROVIDER_META_CLOUD)
        .await
        .map_err(|e| ApiError::internal(&e))?;
    let previous = tx
        .load_previous_secret(&keys, "meta_cloud_verify_token")
        .await
        .map_err(|e| ApiError::internal(&e))?;
    Ok(Some((tenant, credentials, previous)))
}

async fn verify(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    ClientIp(ip): ClientIp,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let challenge = query
        .get("hub.challenge")
        .filter(|c| !c.is_empty() && c.chars().count() <= MAX_CHALLENGE_CHARS);
    let check = async {
        let found = tenant_credentials(&state, &slug).await?;
        let (stored, previous) =
            found.map_or((None, None), |(_, c, previous)| (c.verify_token, previous));
        let given = query.get("hub.verify_token");
        // Always compare, even with nothing stored, so the timing does not tell the cases apart.
        let matches = [&stored, &previous].map(|word| {
            let expected = word.as_ref().map_or("\u{0}", |s| s.expose());
            secrets_equal(given.map_or("", String::as_str), expected) && word.is_some()
        });
        let subscribes = query.get("hub.mode").map(String::as_str) == Some("subscribe");
        let ok = matches.contains(&true) && given.is_some() && subscribes;
        Ok(challenge.filter(|_| ok))
    };
    let challenge = state
        .abuse_limiter
        .authenticate(Webhook::Meta, ip, Instant::now(), true, refused(), check)
        .await
        .inspect_err(|_| tracing::warn!(event = "meta.webhook.verify_refused", tenant = %slug))?;
    Ok((
        StatusCode::OK,
        [(CONTENT_TYPE, "text/plain; charset=utf-8")],
        challenge.clone(),
    )
        .into_response())
}

async fn read_body(body: Body, limit: usize) -> Result<axum::body::Bytes, ApiError> {
    axum::body::to_bytes(body, limit).await.map_err(|_| {
        ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            code::PAYLOAD_TOO_LARGE,
            format!("request body exceeds {limit} bytes"),
        )
    })
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}

/// Per line of the tenant, whether the body's signature matches that line's app secret; `None`
/// when the secret could not be opened.
type SignedLines = HashMap<Uuid, Option<bool>>;

/// The tenant and what the signature covers. `Ok(None)` when it matches no readable secret of the
/// tenant (or there is no tenant or secret): one 401, whatever the body says. When an ACTIVE line's
/// secret cannot be opened the delivery may be genuine, so it is a counted 500 that Meta retries.
async fn signed_by(
    state: &AppState,
    slug: &str,
    body: &[u8],
    signature: Option<&str>,
    ip: IpAddr,
) -> Result<Option<(TenantContext, SignedLines)>, ApiError> {
    let Some(keys) = state.config.channel_keys.clone() else {
        return Err(not_configured());
    };
    let Some(tenant) = state
        .store
        .find_active_tenant(slug)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Ok(None);
    };
    let mut tx = begin(state, &tenant).await?;
    let lines = tx.list_channel_lines().await.map_err(|e| internal(&e))?;
    let mut named: Vec<Option<&str>> = vec![None];
    named.extend(lines.iter().map(|l| l.app_secret_credential.as_deref()));
    let mut checked: HashMap<Option<&str>, Option<bool>> = HashMap::new();
    let mut configured = false;
    for name in named {
        if checked.contains_key(&name) {
            continue;
        }
        let matches = match tx.load_line_secret(&keys, name, "app_secret").await {
            Ok(secret) => {
                configured |= secret.is_some();
                Some(secret.is_some_and(|s| signature_is_valid(s.expose(), body, signature)))
            }
            Err(CredentialsError::Store(e)) => return Err(internal(&e)),
            Err(e) => {
                let failed: Vec<Uuid> = lines
                    .iter()
                    .filter(|l| l.app_secret_credential.as_deref() == name)
                    .map(|l| l.id)
                    .collect();
                tracing::error!(event = "meta.webhook.bad_app_secret", tenant = %slug,
                    credential = name.unwrap_or("meta_cloud_app_secret"), lines = ?failed,
                    error = %e);
                None
            }
        };
        checked.insert(name, matches);
    }
    if !checked.values().any(|m| *m == Some(true)) {
        let unverifiable = lines
            .iter()
            .any(|l| l.is_active && checked[&l.app_secret_credential.as_deref()].is_none());
        if configured || unverifiable {
            tracing::warn!(event = "meta.webhook.bad_signature", tenant = %slug, unverifiable);
        } else {
            tracing::warn!(event = "meta.webhook.no_app_secret", tenant = %slug);
        }
        if unverifiable {
            state
                .abuse_limiter
                .failure(Webhook::Meta, ip, Instant::now())?;
            return Err(ApiError::internal(&SecretsError::Open));
        }
        return Ok(None);
    }
    let signed = lines
        .iter()
        .map(|l| (l.id, checked[&l.app_secret_credential.as_deref()]))
        .collect();
    Ok(Some((tenant, signed)))
}

async fn receive(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    ClientIp(ip): ClientIp,
    req: Request,
) -> Result<Response, ApiError> {
    let limit = MAX_BODY_BYTES.min(state.config.limits.max_body_bytes);
    let (parts, body) = req.into_parts();
    let body = read_body(body, limit).await?;
    // Unknown tenant, no app secret and a bad signature are one answer.
    let invalid = || ApiError::unauthorized("invalid webhook signature");
    if state.config.channel_keys.is_none() {
        return Err(not_configured());
    }
    let signature = header(&parts.headers, "x-hub-signature-256");
    let check = signed_by(&state, &slug, &body, signature, ip);
    let (tenant, signed) = state
        .abuse_limiter
        .authenticate(
            Webhook::Meta,
            ip,
            Instant::now(),
            signature_is_well_formed(signature),
            invalid(),
            check,
        )
        .await?;
    state
        .abuse_limiter
        .accept_meta(tenant.slug(), Instant::now())?;
    let Some(batches) = parse_payload(&body) else {
        tracing::warn!(event = "meta.webhook.malformed_json", tenant = %slug, bytes = body.len());
        return Ok(ok());
    };
    process(&state, &tenant, &signed, &batches).await?;
    Ok(ok())
}

fn ok() -> Response {
    axum::Json(json!({ "ok": true })).into_response()
}

/// Applies every batch. Ignored items are logged, never an error; a store failure is a 500.
async fn process(
    state: &AppState,
    tenant: &TenantContext,
    signed: &SignedLines,
    batches: &[Batch],
) -> Result<(), ApiError> {
    if batches
        .iter()
        .all(|b| b.messages.is_empty() && b.receipts.is_empty())
    {
        return Ok(());
    }
    let mut tx = begin(state, tenant).await?;
    let modules = tx.tenant_modules().await.map_err(|e| internal(&e))?;
    drop(tx);
    let chat = modules.iter().any(|m| m == SelliumChat::KEY);
    // A company with only Arconte takes the same conversations (its console shows the ones with
    // documents); the Sellium bot answers only for a company that has Sellium.
    let arconte = modules
        .iter()
        .any(|m| m == vantegrate_core_types::modules::ARCONTE);
    if !chat && !arconte {
        tracing::warn!(event = "meta.webhook.unlicensed", tenant = %tenant.slug());
        return Ok(());
    }
    let mut unreadable = false;
    for batch in batches {
        let Some(line) = batch.phone_number_id.as_deref() else {
            tracing::warn!(event = "meta.webhook.no_line", tenant = %tenant.slug());
            continue;
        };
        let owner = state
            .store
            .resolve_channel_line(PROVIDER_META_CLOUD, line)
            .await
            .map_err(|e| internal(&e))?;
        let owner_line_id = owner.as_ref().map(|l| l.line_id);
        if owner.is_none_or(|l| l.tenant_id != tenant.id()) {
            // Not this tenant's (or no) active line: never touch the tenant's data for it.
            tracing::warn!(event = "meta.webhook.foreign_line", tenant = %tenant.slug(), line);
            continue;
        }
        match owner_line_id.and_then(|id| signed.get(&id)) {
            Some(Some(true)) => {}
            Some(None) => {
                unreadable = true;
                continue;
            }
            _ => {
                tracing::warn!(event = "meta.webhook.unsigned_line", tenant = %tenant.slug(), line);
                continue;
            }
        }
        for message in &batch.messages {
            store_inbound(state, tenant, line, owner_line_id, message, chat).await?;
        }
        if !batch.receipts.is_empty() {
            // A line that resolved above is present.
            let Some(line_id) = owner_line_id else {
                continue;
            };
            apply_receipts(state, tenant, line_id, &batch.receipts).await?;
        }
    }
    if unreadable {
        return Err(ApiError::internal(&SecretsError::Open));
    }
    Ok(())
}

fn message_time(ts: Option<i64>, now: DateTime<Utc>) -> DateTime<Utc> {
    let skew = chrono::Duration::from_std(MAX_FUTURE_SKEW).unwrap_or_default();
    ts.and_then(|t| DateTime::from_timestamp(t, 0))
        .filter(|t| *t <= now + skew)
        .map_or(now, |t| t.min(now))
}

/// One inbound message in one transaction: conversation (find or create by the normalized waId),
/// the message once by `wamid`, folder rules and, unless a human has the conversation, the
/// debounced bot job. A duplicate `wamid` stores nothing and enqueues nothing.
async fn store_inbound(
    state: &AppState,
    tenant: &TenantContext,
    line: &str,
    line_id: Option<uuid::Uuid>,
    m: &Inbound,
    chat: bool,
) -> Result<(), ApiError> {
    let Some(session_key) = normalize_wa_id(&m.from) else {
        tracing::warn!(event = "meta.webhook.bad_wa_id", tenant = %tenant.slug());
        return Ok(());
    };
    let now = Utc::now();
    let sent = message_time(m.timestamp, now);
    let name: Option<String> = m
        .name
        .as_ref()
        .map(|n| n.chars().take(MAX_DISPLAY_NAME_CHARS).collect());
    let text: String = m.text.chars().take(MAX_MESSAGE_CHARS).collect();
    let mut tx = begin(state, tenant).await?;
    if tx
        .chat_contact_is_blocked(ChatChannel::Whatsapp.as_str(), &session_key)
        .await
        .map_err(|e| internal(&e))?
    {
        tracing::info!(event = "meta.webhook.blocked", tenant = %tenant.slug());
        return Ok(());
    }
    let (conversation, _) = tx
        .find_or_create_chat_conversation(
            ChatChannel::Whatsapp,
            &session_key,
            Some(&m.from),
            None,
            sent,
        )
        .await
        .map_err(|e| internal(&e))?;
    // The contact's profile name only fills a missing name: an operator's rename is kept.
    if let (None, Some(name)) = (&conversation.display_name, &name) {
        tx.set_chat_display_name(conversation.id, name)
            .await
            .map_err(|e| internal(&e))?;
    }
    let new = NewMessage {
        text: text.clone(),
        is_inbound: true,
        is_agent_message: false,
        is_human_message: false,
        display_name: name,
        sent_date: sent,
        source: MessageSource::Channel,
    };
    let stored = tx
        .append_inbound_idempotent(conversation.id, &m.wamid, &new)
        .await
        .map_err(|e| internal(&e))?;
    let Some((message, created)) = stored else {
        return Ok(());
    };
    if !created {
        return Ok(()); // a Meta retry
    }
    // The header shows the line the customer last wrote to, and replies leave from it.
    if let Some(line_id) = line_id {
        tx.set_chat_conversation_line(conversation.id, line_id, sent)
            .await
            .map_err(|e| internal(&e))?;
        tx.record_channel_line_message(line_id, message.id)
            .await
            .map_err(|e| internal(&e))?;
    }
    tx.apply_chat_folder_rules(conversation.id)
        .await
        .map_err(|e| internal(&e))?;
    if let Some(media) = &m.media {
        enqueue_media(&mut tx, conversation.id, message.id, line_id, media).await?;
    }
    if !chat {
        return tx.commit().await.map_err(|e| internal(&e));
    }
    // The row is locked by the append: the flags `route_inbound` reads are the ones this commit
    // decides on.
    route_inbound(
        state,
        &mut tx,
        conversation.id,
        json!({
            "messageId": message.id,
            "wamid": m.wamid,
            "text": text,
            "phoneNumberId": line,
        }),
    )
    .await?;
    tx.commit().await.map_err(|e| internal(&e))
}

async fn apply_receipts(
    state: &AppState,
    tenant: &TenantContext,
    line: Uuid,
    receipts: &[Receipt],
) -> Result<(), ApiError> {
    let mut tx = begin(state, tenant).await?;
    let now = Utc::now();
    for r in receipts {
        let report = match r.status.as_str() {
            "failed" => DeliveryReport::Failed {
                code: r.error_code.as_deref(),
                title: r.error_title.as_deref(),
            },
            "delivered" => DeliveryReport::Delivered,
            "read" => DeliveryReport::Read,
            _ => DeliveryReport::Progress,
        };
        let outcome = if tx
            .chat_reply_is_of_line(&r.wamid, line)
            .await
            .map_err(|e| internal(&e))?
        {
            tx.apply_chat_delivery_report(&r.wamid, &report, now)
                .await
                .map_err(|e| internal(&e))?
        } else {
            DeliveryOutcome::NotFound
        };
        if outcome == DeliveryOutcome::NotFound {
            tracing::info!(event = "meta.webhook.unmatched_status", status = %r.status);
        }
    }
    tx.commit().await.map_err(|e| internal(&e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn mac(secret: &str, body: &[u8]) -> String {
        let mut m = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
        m.update(body);
        let hex: String = m
            .finalize()
            .into_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        format!("sha256={hex}")
    }

    #[test]
    fn wa_ids_of_argentine_mobiles_are_one_key_with_or_without_the_nine() {
        assert_eq!(
            normalize_wa_id("5491155551234").as_deref(),
            Some("5491155551234")
        );
        assert_eq!(
            normalize_wa_id("541155551234").as_deref(),
            Some("5491155551234")
        );
        assert_eq!(
            normalize_wa_id("+54 9 11 5555-1234").as_deref(),
            Some("5491155551234")
        );
        assert_eq!(
            normalize_wa_id("+54 11 5555-1234").as_deref(),
            Some("5491155551234")
        );
    }

    #[test]
    fn other_numbers_are_only_cleaned() {
        assert_eq!(
            normalize_wa_id("14155550123").as_deref(),
            Some("14155550123")
        );
        // 54 + 9 digits or 54 + 11 digits are not a 54 + 10 pattern: left alone
        assert_eq!(
            normalize_wa_id("54115555123").as_deref(),
            Some("54115555123")
        );
        assert_eq!(
            normalize_wa_id("5411555512345").as_deref(),
            Some("5411555512345")
        );
        assert_eq!(normalize_wa_id(""), None);
        assert_eq!(normalize_wa_id("abc"), None);
        assert_eq!(normalize_wa_id(&"1".repeat(21)), None);
    }

    #[test]
    fn signature_accepts_only_the_hmac_of_the_exact_body() {
        let body = br#"{"object":"whatsapp_business_account"}"#;
        let good = mac("app-secret", body);
        assert!(signature_is_valid("app-secret", body, Some(&good)));
        assert!(!signature_is_valid("other-secret", body, Some(&good)));
        assert!(!signature_is_valid("app-secret", b"{}", Some(&good)));
        // not "sha256=", wrong length, not hex, uppercase prefix, missing
        assert!(!signature_is_valid("app-secret", body, Some(&good[7..])));
        assert!(!signature_is_valid("app-secret", body, Some("sha256=abcd")));
        assert!(!signature_is_valid("app-secret", body, Some("sha256=zz")));
        assert!(!signature_is_valid("app-secret", body, Some("")));
        assert!(!signature_is_valid("app-secret", body, None));
    }

    #[test]
    fn secrets_equal_compares_content() {
        assert!(secrets_equal("verify-me", "verify-me"));
        assert!(!secrets_equal("verify-me", "verify-mf"));
        assert!(!secrets_equal("verify-me", "verify-me "));
        assert!(!secrets_equal("", "x"));
    }

    fn payload(value: Value) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "object": "whatsapp_business_account",
            "entry": [{ "id": "WABA", "changes": [{ "field": "messages", "value": value }] }]
        }))
        .unwrap()
    }

    #[test]
    fn a_text_message_carries_wamid_sender_name_and_time() {
        let body = payload(json!({
            "messaging_product": "whatsapp",
            "metadata": { "display_phone_number": "5491100000000", "phone_number_id": "PN1" },
            "contacts": [{ "profile": { "name": "Ana Pérez" }, "wa_id": "5491155551234" }],
            "messages": [{ "from": "5491155551234", "id": "wamid.A", "timestamp": "1700000000",
                           "type": "text", "text": { "body": "hola" } }]
        }));
        let batches = parse_payload(&body).unwrap();
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0].phone_number_id.as_deref(), Some("PN1"));
        assert_eq!(
            batches[0].messages,
            vec![Inbound {
                wamid: "wamid.A".into(),
                from: "5491155551234".into(),
                name: Some("Ana Pérez".into()),
                kind: "text".into(),
                text: "hola".into(),
                timestamp: Some(1_700_000_000),
                media: None,
            }]
        );
        assert!(batches[0].receipts.is_empty());
    }

    #[test]
    fn non_text_types_become_typed_placeholders() {
        let body = payload(json!({
            "metadata": { "phone_number_id": "PN1" },
            "messages": [
                { "from": "1", "id": "w1", "type": "image", "image": { "id": "m", "caption": "mirá" } },
                { "from": "1", "id": "w2", "type": "audio", "audio": { "id": "m" } },
                { "from": "1", "id": "w3", "type": "button", "button": { "text": "Sí" } },
                { "from": "1", "id": "w4", "type": "interactive",
                  "interactive": { "type": "list_reply", "list_reply": { "title": "Opción 2" } } },
                { "from": "1", "id": "w5", "type": "location", "location": { "latitude": 1 } },
                { "from": "1", "id": "w6", "type": "text", "text": { "body": "  " } },
                { "from": "1", "id": "w7", "type": "Weird Type!" },
                { "from": "1", "id": "w8", "type": "reaction", "reaction": { "emoji": "👍" } }
            ]
        }));
        let texts: Vec<(String, String)> = parse_payload(&body).unwrap()[0]
            .messages
            .iter()
            .map(|m| (m.kind.clone(), m.text.clone()))
            .collect();
        let want = [
            ("image", "mirá\n[image]"),
            ("audio", "[audio]"),
            ("button", "Sí"),
            ("interactive", "Opción 2"),
            ("location", "[location]"),
            ("text", "[text]"),
            ("unknown", "[unknown]"),
        ];
        let want: Vec<(String, String)> = want
            .iter()
            .map(|(k, t)| ((*k).to_string(), (*t).to_string()))
            .collect();
        assert_eq!(texts, want, "the reaction is not a message");
    }

    #[test]
    fn statuses_carry_the_error_code_and_title() {
        let body = payload(json!({
            "metadata": { "phone_number_id": "PN1" },
            "statuses": [
                { "id": "wamid.O1", "status": "delivered", "timestamp": "1700000001" },
                { "id": "wamid.O2", "status": "failed", "timestamp": "1700000002",
                  "errors": [{ "code": 131047, "title": "Re-engagement message",
                               "message": "ignored when a title exists" }] },
                { "id": "wamid.O3", "status": "failed",
                  "errors": [{ "code": "130472", "message": "no title here" }] },
                { "id": "wacid.CALL", "status": "failed" },
                { "id": "wamid.O4", "status": "read", "type": "call" },
                { "status": "sent" }
            ]
        }));
        let receipts = &parse_payload(&body).unwrap()[0].receipts;
        let got: Vec<_> = receipts
            .iter()
            .map(|r| {
                (
                    r.wamid.as_str(),
                    r.status.as_str(),
                    r.error_code.as_deref(),
                    r.error_title.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            got,
            vec![
                ("wamid.O1", "delivered", None, None),
                (
                    "wamid.O2",
                    "failed",
                    Some("131047"),
                    Some("Re-engagement message")
                ),
                ("wamid.O3", "failed", Some("130472"), Some("no title here")),
            ]
        );
    }

    #[test]
    fn several_entries_and_changes_keep_their_own_line_and_order() {
        let body = serde_json::to_vec(&json!({
            "object": "whatsapp_business_account",
            "entry": [
                { "changes": [
                    { "field": "messages", "value": { "metadata": { "phone_number_id": "PN1" },
                        "messages": [{ "from": "1", "id": "a", "type": "text", "text": { "body": "uno" } }] } },
                    { "field": "message_template_status_update", "value": { "event": "APPROVED" } },
                    { "field": "messages", "value": { "metadata": { "phone_number_id": "PN2" },
                        "statuses": [{ "id": "b", "status": "sent" }] } }
                ] },
                { "changes": [
                    { "field": "messages", "value": { "metadata": { "phone_number_id": "PN3" },
                        "messages": [{ "from": "2", "id": "c", "type": "text", "text": { "body": "tres" } }] } }
                ] }
            ]
        }))
        .unwrap();
        let batches = parse_payload(&body).unwrap();
        let lines: Vec<_> = batches
            .iter()
            .map(|b| b.phone_number_id.as_deref().unwrap())
            .collect();
        assert_eq!(
            lines,
            ["PN1", "PN2", "PN3"],
            "the template change is skipped"
        );
        assert_eq!(batches[0].messages[0].wamid, "a");
        assert_eq!(batches[1].receipts[0].wamid, "b");
        assert_eq!(batches[2].messages[0].text, "tres");
    }

    #[test]
    fn other_objects_and_non_json_bodies_are_not_events() {
        let instagram =
            br#"{"object":"instagram","entry":[{"changes":[{"field":"messages","value":{}}]}]}"#;
        assert_eq!(parse_payload(instagram), Some(Vec::new()));
        assert_eq!(parse_payload(b"not json"), None);
        assert_eq!(parse_payload(b"[1,2]"), None);
        assert_eq!(parse_payload(b"{}"), Some(Vec::new()));
    }

    #[test]
    fn message_times_are_clamped_to_now() {
        let now = DateTime::from_timestamp(1_700_000_000, 0).unwrap();
        assert_eq!(
            message_time(Some(1_699_999_000), now).timestamp(),
            1_699_999_000
        );
        assert_eq!(
            message_time(Some(1_700_000_100), now),
            now,
            "small skew is now"
        );
        assert_eq!(
            message_time(Some(1_800_000_000), now),
            now,
            "far future is now"
        );
        assert_eq!(message_time(None, now), now);
    }
}
