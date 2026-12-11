//! Public web chat on the hub (T64, S35, S36, ADR-0001 D59): `POST /api/chat/send` and
//! `GET /api/chat/messages?sessionId=...&since=...` for the braviktools widget. No login: the
//! tenant comes from the Host (like every legacy route), the `sellium-chat` licence is required
//! (403 `MODULE_NOT_LICENSED`) and abuse is bounded by [`crate::web_chat_limit`] (429 +
//! `Retry-After`).
//!
//! **Send** is asynchronous (the contract change of D59, TS blocked up to 180 s on the bot): it
//! stores the visitor's message once (the `Idempotency-Key` header is the message's external id, a
//! server-generated id otherwise), files the conversation by the folder rules, and either leaves
//! it to a person (HITL / needs-human: no bot) or joins the debounced `chat.bot` job of the T63
//! ingestion ([`crate::chat_bot::route_inbound`], the same function the Meta webhook uses). It
//! answers 202 at once; the bot's reply is stored by the job as a `bot` message and the widget
//! reads it from `GET`. The bot request for a Web conversation is the dapsa contract with
//! `channel: "Web"`, `waId` = the session id, `wamids` = the external ids and
//! `businessPhoneNumberId: null` (see `chat_bot::bot_request`).
//!
//! **Read** lists the contact-visible messages (`client`, `bot`, `human`; never `system` notes)
//! of the Web conversation of that session id in THIS tenant, oldest first, with the cursor of the
//! console (`since` = `latestCursor` of the previous answer). The session id is the only
//! credential: it must be unguessable (the widget uses a UUID). An unknown session is an empty
//! page (200), indistinguishable from a session without messages, so ids cannot be probed.

use std::time::Instant;

use axum::body::Bytes;
use axum::extract::{Extension, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::get;
use axum::{Json, Router};
use chrono::{SecondsFormat, Utc};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::chat::{ChatChannel, ChatMessage, MessageSource, NewMessage};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::chat::{
    MAX_DISPLAY_NAME_CHARS, MAX_IDEMPOTENCY_KEY_CHARS, MAX_MESSAGE_CHARS, MAX_WEB_SESSION_CHARS,
    WebChatMessageDto, WebChatMessagesDto, WebChatSendDto,
};

use crate::app::AppState;
use crate::auth::{ClientIp, parse_json};
use crate::chat_bot::{human_has_it, route_inbound};
use crate::chat_console::{Params, decode_message_cursor, encode_message_cursor};
use crate::error::{ApiError, code};
use crate::modules::{ModuleRequirement, SelliumChat, require_module};
use crate::permission_sets::{begin, internal};
use crate::web_chat_limit::Limited;

const IDEMPOTENCY_HEADER: &str = "idempotency-key";
const DEFAULT_PAGE: i64 = 100;
const MAX_PAGE: i64 = 200;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/chat/send", axum::routing::post(send))
        .route("/api/chat/messages", get(messages))
}

fn field(pointer: &str, detail: impl Into<String>) -> FieldError {
    FieldError {
        pointer: pointer.to_string(),
        detail: detail.into(),
    }
}

fn limited(l: Limited) -> ApiError {
    ApiError::rate_limited_with("too many chat requests, retry later", l.retry_after_secs)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendBody {
    session_id: String,
    /// Absent means `Web`; anything else is refused (this route can only write the Web channel).
    channel: Option<String>,
    chat_input: String,
    display_name: Option<String>,
}

/// The validated send request.
#[derive(Debug, PartialEq, Eq)]
struct Send {
    session_id: String,
    text: String,
    display_name: Option<String>,
}

fn clean_session(raw: &str, pointer: &str, errors: &mut Vec<FieldError>) {
    let len = raw.chars().count();
    if raw.trim().is_empty() || len > MAX_WEB_SESSION_CHARS {
        errors.push(field(
            pointer,
            format!("must be 1 to {MAX_WEB_SESSION_CHARS} characters"),
        ));
    } else if raw.chars().any(char::is_control) {
        errors.push(field(pointer, "must not contain control characters"));
    }
}

/// Field rules of the send body. Text is trimmed; empty or over [`MAX_MESSAGE_CHARS`] is a 400
/// (the webhook truncates, a visitor must be told).
fn validate_send(body: SendBody) -> Result<Send, ApiError> {
    let mut errors = Vec::new();
    clean_session(&body.session_id, "/sessionId", &mut errors);
    if body.channel.as_deref().is_some_and(|c| c != "Web") {
        errors.push(field("/channel", "must be Web"));
    }
    let text = body.chat_input.trim().to_string();
    let len = text.chars().count();
    if len == 0 || len > MAX_MESSAGE_CHARS {
        errors.push(field(
            "/chatInput",
            format!("must be 1 to {MAX_MESSAGE_CHARS} characters"),
        ));
    } else if text.contains('\0') {
        errors.push(field("/chatInput", "must not contain NUL characters"));
    }
    let display_name = body.display_name.map(|n| n.trim().to_string());
    if let Some(name) = &display_name {
        let len = name.chars().count();
        if len == 0 || len > MAX_DISPLAY_NAME_CHARS {
            errors.push(field(
                "/displayName",
                format!("must be 1 to {MAX_DISPLAY_NAME_CHARS} characters"),
            ));
        } else if name.chars().any(char::is_control) {
            errors.push(field("/displayName", "must not contain control characters"));
        }
    }
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    Ok(Send {
        session_id: body.session_id,
        text,
        display_name,
    })
}

/// The external id of the visitor's message: the `Idempotency-Key` (a missing or empty header
/// falls through, like TS) or a server-generated one.
fn external_id(headers: &HeaderMap) -> Result<String, ApiError> {
    let bad = |detail: &str| ApiError::validation(vec![field("/Idempotency-Key", detail)]);
    let Some(raw) = headers.get(IDEMPOTENCY_HEADER) else {
        return Ok(format!("web-{}", Uuid::now_v7()));
    };
    let key = raw
        .to_str()
        .map_err(|_| bad("must be visible ASCII"))?
        .trim();
    if key.is_empty() {
        return Ok(format!("web-{}", Uuid::now_v7()));
    }
    if key.len() > MAX_IDEMPOTENCY_KEY_CHARS {
        return Err(bad(&format!(
            "must be at most {MAX_IDEMPOTENCY_KEY_CHARS} characters"
        )));
    }
    if !key.chars().all(|c| c.is_ascii_graphic()) {
        return Err(bad("must be visible ASCII without spaces"));
    }
    Ok(key.to_string())
}

async fn send(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<WebChatSendDto>), ApiError> {
    // Every attempt spends the per-IP budget before any work (D59), valid or not.
    let limiter = &state.web_chat_limiter;
    limiter.check_send_ip(ip, Instant::now()).map_err(limited)?;
    let request = validate_send(parse_json::<SendBody>(&body)?)?;
    let external_id = external_id(&headers)?;
    limiter
        .check_send_session(tenant.slug(), &request.session_id, Instant::now())
        .map_err(limited)?;

    let mut tx = begin(&state, &tenant).await?;
    let modules = tx.tenant_modules().await.map_err(|e| internal(&e))?;
    require_module(&modules, SelliumChat::KEY)?;
    if tx
        .chat_contact_is_blocked(ChatChannel::Web.as_str(), &request.session_id)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::conflict(
            code::CONTACT_BLOCKED,
            "El contacto está bloqueado.",
        ));
    }
    let now = Utc::now();
    let (conversation, _) = tx
        .find_or_create_chat_conversation(ChatChannel::Web, &request.session_id, None, None, now)
        .await
        .map_err(|e| internal(&e))?;
    // The visitor's name only fills a missing one: an operator's rename is kept.
    if let (None, Some(name)) = (&conversation.display_name, &request.display_name) {
        tx.set_chat_display_name(conversation.id, name)
            .await
            .map_err(|e| internal(&e))?;
    }
    let new = NewMessage {
        text: request.text.clone(),
        is_inbound: true,
        is_agent_message: false,
        is_human_message: false,
        display_name: request.display_name.clone(),
        sent_date: now,
        source: MessageSource::Channel,
    };
    let stored = tx
        .append_inbound_idempotent(conversation.id, &external_id, &new)
        .await
        .map_err(|e| internal(&e))?;
    let Some((message, created)) = stored else {
        return Err(ApiError::internal(&std::io::Error::other(
            "web chat conversation vanished during send",
        )));
    };
    let human = if created {
        tx.apply_chat_folder_rules(conversation.id)
            .await
            .map_err(|e| internal(&e))?;
        route_inbound(
            &state,
            &mut tx,
            conversation.id,
            json!({
                "messageId": message.id,
                "wamid": external_id,
                "text": request.text,
                "phoneNumberId": null,
            }),
        )
        .await?
    } else {
        // A replayed key stores and enqueues nothing; it only reports who answers.
        tx.find_chat_conversation(conversation.id)
            .await
            .map_err(|e| internal(&e))?
            .is_none_or(|c| human_has_it(&c))
    };
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((
        StatusCode::ACCEPTED,
        Json(WebChatSendDto {
            conversation_id: conversation.id.to_string(),
            message_id: message.id.to_string(),
            status: "queued".to_string(),
            human_in_the_loop: human,
        }),
    ))
}

fn message_dto(session_id: &str, m: ChatMessage) -> WebChatMessageDto {
    let author = match m.source.as_str() {
        "bot" => "bot",
        "human" => "human",
        _ => "client",
    };
    WebChatMessageDto {
        id: m.id.to_string(),
        session_id: session_id.to_string(),
        channel: "Web".to_string(),
        direction: if m.is_inbound { "inbound" } else { "outbound" }.to_string(),
        author: author.to_string(),
        content: m.text,
        display_name: m.display_name,
        created_at: m.sent_date.to_rfc3339_opts(SecondsFormat::Millis, true),
    }
}

async fn messages(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    ClientIp(ip): ClientIp,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Result<Json<WebChatMessagesDto>, ApiError> {
    let limiter = &state.web_chat_limiter;
    limiter.check_read_ip(ip, Instant::now()).map_err(limited)?;
    let params = Params(pairs);
    let mut errors = Vec::new();
    let session = params.get(&["sessionId"])?.unwrap_or_default().to_string();
    clean_session(&session, "/sessionId", &mut errors);
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    let limit = params.limit(DEFAULT_PAGE, MAX_PAGE)?;
    let after = params
        .get(&["since"])?
        .map(|raw| {
            decode_message_cursor(raw)
                .map_err(|_| ApiError::validation(vec![field("/since", "invalid cursor")]))
        })
        .transpose()?;
    limiter
        .check_read_session(tenant.slug(), &session, Instant::now())
        .map_err(limited)?;

    let mut tx = begin(&state, &tenant).await?;
    let modules = tx.tenant_modules().await.map_err(|e| internal(&e))?;
    require_module(&modules, SelliumChat::KEY)?;
    let conversation = tx
        .find_chat_conversation_by_session(ChatChannel::Web, &session)
        .await
        .map_err(|e| internal(&e))?;
    let Some(conversation) = conversation else {
        return Ok(Json(WebChatMessagesDto {
            messages: Vec::new(),
            next_cursor: None,
            latest_cursor: None,
        }));
    };
    let page = tx
        .list_chat_messages_visible_to_contact(conversation.id, after, limit)
        .await
        .map_err(|e| internal(&e))?;
    let latest_cursor = page.items.last().map(encode_message_cursor);
    let next_cursor = page.has_more.then(|| latest_cursor.clone()).flatten();
    Ok(Json(WebChatMessagesDto {
        messages: page
            .items
            .into_iter()
            .map(|m| message_dto(&session, m))
            .collect(),
        next_cursor,
        latest_cursor,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn body(session: &str, text: &str) -> SendBody {
        SendBody {
            session_id: session.into(),
            channel: Some("Web".into()),
            chat_input: text.into(),
            display_name: None,
        }
    }

    fn pointers(r: Result<Send, ApiError>) -> Vec<String> {
        r.unwrap_err()
            .errors
            .iter()
            .map(|e| e.pointer.clone())
            .collect()
    }

    #[test]
    fn a_valid_send_trims_the_text_and_keeps_the_session_as_is() {
        let mut b = body("sess-1", "  hola \n");
        b.display_name = Some(" Ana ".into());
        assert_eq!(
            validate_send(b).unwrap(),
            Send {
                session_id: "sess-1".into(),
                text: "hola".into(),
                display_name: Some("Ana".into())
            }
        );
        let mut b = body("s", "x");
        b.channel = None;
        assert!(validate_send(b).is_ok(), "channel defaults to Web");
    }

    #[test]
    fn empty_oversized_and_other_channel_bodies_are_refused() {
        assert_eq!(pointers(validate_send(body("s", "   "))), ["/chatInput"]);
        let max = "a".repeat(MAX_MESSAGE_CHARS);
        assert!(validate_send(body("s", &max)).is_ok());
        let over = "a".repeat(MAX_MESSAGE_CHARS + 1);
        assert_eq!(pointers(validate_send(body("s", &over))), ["/chatInput"]);
        assert_eq!(pointers(validate_send(body("s", "a\0b"))), ["/chatInput"]);
        assert_eq!(pointers(validate_send(body("", "hi"))), ["/sessionId"]);
        assert_eq!(pointers(validate_send(body("a\nb", "hi"))), ["/sessionId"]);
        let long = "s".repeat(MAX_WEB_SESSION_CHARS + 1);
        assert_eq!(pointers(validate_send(body(&long, "hi"))), ["/sessionId"]);
        let mut b = body("s", "hi");
        b.channel = Some("Whatsapp".into());
        assert_eq!(pointers(validate_send(b)), ["/channel"]);
        let mut b = body("s", "hi");
        b.display_name = Some("  ".into());
        assert_eq!(pointers(validate_send(b)), ["/displayName"]);
    }

    fn headers(value: Option<&str>) -> HeaderMap {
        let mut h = HeaderMap::new();
        if let Some(v) = value {
            h.insert(IDEMPOTENCY_HEADER, HeaderValue::from_str(v).unwrap());
        }
        h
    }

    #[test]
    fn the_idempotency_key_is_the_external_id_or_a_fresh_one() {
        assert_eq!(external_id(&headers(Some(" k-123 "))).unwrap(), "k-123");
        let (a, b) = (
            external_id(&headers(None)).unwrap(),
            external_id(&headers(Some(""))).unwrap(),
        );
        assert!(a.starts_with("web-") && b.starts_with("web-") && a != b);
        assert!(external_id(&headers(Some("has space"))).is_err());
        assert!(external_id(&headers(Some(&"k".repeat(201)))).is_err());
        assert!(external_id(&headers(Some(&"k".repeat(200)))).is_ok());
    }
}
