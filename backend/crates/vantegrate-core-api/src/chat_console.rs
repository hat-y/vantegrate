//! Chat console API (T61, S2, S35, S37, ADR-0001 D54) at the legacy paths `/api/chat/*` the web
//! client already calls (outside `/api/v1`, like the catalog). Port of braviktools-back
//! `src/modules/chat/console/{routes,mutations.routes,folders.routes}.ts` plus the Sellium v2.29
//! assignment and unread model. Every route needs the `sellium-chat` licence (403
//! `MODULE_NOT_LICENSED`, first) and then one console tool (403 `FORBIDDEN`); everyone with the
//! capability sees every conversation of the tenant (S37).
//!
//! | Route | Tool | Success |
//! |---|---|---|
//! | `GET /conversations` | read | 200 page + `nextCursor` |
//! | `GET /views/counts` | read | 200 counts of the caller |
//! | `GET /conversations/{id}` | read | 200 one conversation (the list DTO) |
//! | `GET /operators` | read | 200 assignable users + `currentUserId` |
//! | `GET /folders` | read | 200 folders + `unfiledCount` |
//! | `GET /conversations/{id}/messages` | read | 200 page, oldest first (`order=desc`: newest page) |
//! | `PUT /conversations/{id}/human-in-the-loop` | take-control (on) / return-control (off) | 200 conversation |
//! | `POST /conversations/{id}/messages` | send | 201 message (stored + outbox row) |
//! | `PATCH /conversations/{id}/display-name` | send | 200 |
//! | `POST /conversations/{id}/rating` | send | 201 |
//! | `PATCH /conversations/{id}/folder` | send | 200 |
//! | `PATCH /conversations/{id}/closed` | send | 200 |
//! | `GET /conversations/{id}/customer` | read | 200 link, or 404 when no Customer matches |
//! | `GET /conversations/{id}/block` | read | 200 `{blocked}` |
//! | `POST /conversations/{id}/block` | send | 200 |
//! | `POST /conversations/{id}/unblock` | send | 200 |
//! | `GET /blocked` | read | 200 |
//! | `POST /blocked/{id}/unblock` | send | 200 |
//! | `POST /conversations/{id}/assign` | transfer | 200 conversation (audited) |
//! | `POST /conversations/{id}/read` | read | 200 |
//!
//! Errors: 404 `CONVERSATION_NOT_FOUND` (unknown, foreign tenant or malformed id), 409 for an
//! invalid transition, 400 `VALIDATION_ERROR` with `errors[].pointer`. Nothing is dispatched here:
//! the outbox row of a sent message is delivered by the channel dispatcher (T66).

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post, put};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::chat::{
    Actor, ChatChannel, ChatConversation, ChatMessage, CloseOutcome, ConversationCursor,
    ConversationFilter, FolderFilter, MessageSource, MoveOutcome, NewMessage,
};
use vantegrate_core_store::chat_assign::{AssignOutcome, ViewCounts};
use vantegrate_core_store::chat_block::{BlockOutcome, UnblockOutcome};
use vantegrate_core_store::chat_console::DeliveryInfo;
use vantegrate_core_store::chat_outbound::RetryOutcome;
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::chat::{
    ChatBlockStateDto, ChatBlockedContactDto, ChatBlockedListDto, ChatClosedDto,
    ChatConversationDto, ChatConversationPageDto, ChatCustomerLinkDto, ChatDisplayNameDto,
    ChatFolderDto, ChatFolderMoveDto, ChatFoldersDto, ChatMessageDto, ChatMessagePageDto,
    ChatOperatorDto, ChatOperatorsDto, ChatRatingDto, ChatReadDto, ChatViewCountsDto,
    INTERVENTION_WINDOW_HOURS, MAX_COMMENT_CHARS, MAX_DISPLAY_NAME_CHARS, MAX_GROUP_CHARS,
    MAX_MESSAGE_CHARS, TOOL_READ, TOOL_RETURN_CONTROL, TOOL_SEND, TOOL_TAKE_CONTROL, TOOL_TRANSFER,
};
use vantegrate_core_types::grants::{Action, ResourceType};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{Principal, RequireCapability, Requirement};
use crate::error::{ApiError, code};
use crate::modules::{RequireModule, SelliumChat};
use crate::permission_sets::{begin, internal};

macro_rules! console_tool {
    ($(#[$doc:meta])* $name:ident = $key:expr) => {
        $(#[$doc])*
        pub struct $name;
        impl Requirement for $name {
            const RESOURCE_TYPE: ResourceType = ResourceType::Tool;
            const KEY: &'static str = $key;
            const ACTION: Action = Action::Execute;
        }
    };
}

console_tool!(
    /// `tool.chat-console-read:execute` (TS `chat:read`).
    ChatRead = TOOL_READ
);
console_tool!(
    /// `tool.chat-console-send:execute`.
    ChatSend = TOOL_SEND
);
console_tool!(
    /// `tool.chat-console-transfer:execute`: assign or reassign a conversation (split from send).
    ChatTransfer = TOOL_TRANSFER
);

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/chat/conversations", get(list_conversations))
        .route("/api/chat/conversations/{id}", get(get_conversation))
        .route("/api/chat/operators", get(list_operators))
        .route("/api/chat/views/counts", get(view_counts))
        .route("/api/chat/folders", get(list_folders))
        .route(
            "/api/chat/conversations/{id}/messages",
            get(list_messages).post(send_message),
        )
        .route(
            "/api/chat/conversations/{id}/messages/{message_id}/retry",
            post(retry_message),
        )
        .route(
            "/api/chat/conversations/{id}/human-in-the-loop",
            put(set_human_in_the_loop),
        )
        .route(
            "/api/chat/conversations/{id}/display-name",
            patch(set_display_name),
        )
        .route("/api/chat/conversations/{id}/rating", post(rate))
        .route("/api/chat/conversations/{id}/folder", patch(move_to_folder))
        .route("/api/chat/conversations/{id}/closed", patch(set_closed))
        .route("/api/chat/conversations/{id}/customer", get(customer_link))
        .route(
            "/api/chat/conversations/{id}/block",
            get(block_state).post(block_contact),
        )
        .route(
            "/api/chat/conversations/{id}/unblock",
            post(unblock_contact),
        )
        .route("/api/chat/blocked", get(list_blocked))
        .route("/api/chat/blocked/{id}/unblock", post(unblock_blocked))
        .route("/api/chat/conversations/{id}/assign", post(assign))
        .route("/api/chat/conversations/{id}/read", post(mark_read))
}

// ---- Parsing ------------------------------------------------------------------------------

fn field(pointer: &str, detail: impl Into<String>) -> FieldError {
    FieldError {
        pointer: pointer.to_string(),
        detail: detail.into(),
    }
}

/// Optional query text: absent is no filter; present is trimmed, at most 200 characters, no NUL.
fn query_text(params: &Params, keys: &[&str], pointer: &str) -> Result<Option<String>, ApiError> {
    let Some(raw) = params.get(keys)? else {
        return Ok(None);
    };
    if raw.contains('\0') || raw.chars().count() > 200 {
        return Err(ApiError::validation(vec![field(
            pointer,
            "must be at most 200 characters without NUL",
        )]));
    }
    Ok(Some(raw.trim().to_string()).filter(|s| !s.is_empty()))
}

fn conversation_not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::CONVERSATION_NOT_FOUND,
        "conversation not found",
    )
}

fn message_not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::MESSAGE_NOT_FOUND,
        "message not found",
    )
}

/// A malformed id cannot name a row of this tenant: 404, like an unknown one.
fn conversation_id(raw: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(raw).map_err(|_| conversation_not_found())
}

fn iso(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Micros, true)
}

/// A JSON object body whose members are all in `allowed` (an unknown member is a 400 naming it).
fn object_body(body: &Bytes, allowed: &[&str]) -> Result<Map<String, Value>, ApiError> {
    let Value::Object(map) = parse_json::<Value>(body)? else {
        return Err(ApiError::validation(vec![field(
            "",
            "request body must be a JSON object",
        )]));
    };
    if let Some(unknown) = map.keys().find(|k| !allowed.contains(&k.as_str())) {
        let pointer = format!("/{}", unknown.replace('~', "~0").replace('/', "~1"));
        return Err(ApiError::validation(vec![field(
            &pointer,
            format!("unknown member {unknown}"),
        )]));
    }
    Ok(map)
}

/// Text of `member`: `Err` entries go to `errors`. Required members must be present.
fn text_member(
    map: &Map<String, Value>,
    member: &str,
    max_chars: usize,
    errors: &mut Vec<FieldError>,
) -> Option<String> {
    let pointer = format!("/{member}");
    match map.get(member) {
        None | Some(Value::Null) => {
            errors.push(field(&pointer, format!("{member} is required")));
            None
        }
        Some(Value::String(s)) if s.trim().is_empty() => {
            errors.push(field(&pointer, format!("{member} must not be empty")));
            None
        }
        Some(Value::String(s)) if s.contains('\0') => {
            errors.push(field(&pointer, "must not contain NUL characters"));
            None
        }
        Some(Value::String(s)) if s.chars().count() > max_chars => {
            errors.push(field(
                &pointer,
                format!("{member} exceeds {max_chars} characters"),
            ));
            None
        }
        Some(Value::String(s)) => Some(s.clone()),
        Some(_) => {
            errors.push(field(&pointer, format!("{member} must be text")));
            None
        }
    }
}

fn timestamp_member(
    map: &Map<String, Value>,
    member: &str,
    required: bool,
    errors: &mut Vec<FieldError>,
) -> Option<DateTime<Utc>> {
    let pointer = format!("/{member}");
    match map.get(member) {
        None | Some(Value::Null) => {
            if required {
                errors.push(field(&pointer, format!("{member} is required")));
            }
            None
        }
        Some(Value::String(s)) => match DateTime::parse_from_rfc3339(s) {
            Ok(at) => Some(at.with_timezone(&Utc)),
            Err(_) => {
                errors.push(field(
                    &pointer,
                    format!("{member} must be an RFC 3339 date"),
                ));
                None
            }
        },
        Some(_) => {
            errors.push(field(&pointer, format!("{member} must be text")));
            None
        }
    }
}

/// `{"text", "sentDate"?}` (`HumanSendSchema`).
#[derive(Debug, PartialEq, Eq)]
struct SendInput {
    text: String,
    sent_date: Option<DateTime<Utc>>,
}

fn parse_send(body: &Bytes) -> Result<SendInput, ApiError> {
    let map = object_body(body, &["text", "sentDate"])?;
    let mut errors = Vec::new();
    let text = text_member(&map, "text", MAX_MESSAGE_CHARS, &mut errors);
    let sent_date = timestamp_member(&map, "sentDate", false, &mut errors);
    match (text, errors.is_empty()) {
        (Some(text), true) => Ok(SendInput { text, sent_date }),
        _ => Err(ApiError::validation(errors)),
    }
}

/// `{"isHumanInTheLoop": bool, "unassign"?: bool}`; `unassign` only with `false`.
fn parse_hitl(body: &Bytes) -> Result<(bool, bool), ApiError> {
    let map = object_body(body, &["isHumanInTheLoop", "unassign"])?;
    let mut errors = Vec::new();
    let on = match map.get("isHumanInTheLoop") {
        Some(Value::Bool(b)) => Some(*b),
        _ => {
            errors.push(field(
                "/isHumanInTheLoop",
                "isHumanInTheLoop must be a boolean",
            ));
            None
        }
    };
    let unassign = match map.get("unassign") {
        None => false,
        Some(Value::Bool(b)) => *b,
        Some(_) => {
            errors.push(field("/unassign", "unassign must be a boolean"));
            false
        }
    };
    if unassign && on == Some(true) {
        errors.push(field(
            "/unassign",
            "unassign only applies when returning control",
        ));
    }
    match (on, errors.is_empty()) {
        (Some(on), true) => Ok((on, unassign)),
        _ => Err(ApiError::validation(errors)),
    }
}

/// `{"displayName"}`: trimmed, 1..=200 characters.
fn parse_display_name(body: &Bytes) -> Result<String, ApiError> {
    let map = object_body(body, &["displayName"])?;
    let mut errors = Vec::new();
    let name = text_member(&map, "displayName", MAX_DISPLAY_NAME_CHARS, &mut errors);
    match (name, errors.is_empty()) {
        (Some(name), true) => Ok(name.trim().to_string()),
        _ => Err(ApiError::validation(errors)),
    }
}

/// `{"rating": 1..5, "comment"?}`.
fn parse_rating(body: &Bytes) -> Result<(i16, Option<String>), ApiError> {
    let map = object_body(body, &["rating", "comment"])?;
    let mut errors = Vec::new();
    let rating = match map.get("rating").and_then(Value::as_i64) {
        Some(r @ 1..=5) => Some(r as i16),
        _ => {
            errors.push(field(
                "/rating",
                "rating must be an integer between 1 and 5",
            ));
            None
        }
    };
    let comment = match map.get("comment") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.contains('\0') => {
            errors.push(field("/comment", "must not contain NUL characters"));
            None
        }
        Some(Value::String(s)) if s.chars().count() > MAX_COMMENT_CHARS => {
            errors.push(field(
                "/comment",
                format!("comment exceeds {MAX_COMMENT_CHARS} characters"),
            ));
            None
        }
        Some(Value::String(s)) => Some(s.clone()),
        Some(_) => {
            errors.push(field("/comment", "comment must be text"));
            None
        }
    };
    match (rating, errors.is_empty()) {
        (Some(rating), true) => Ok((rating, comment)),
        _ => Err(ApiError::validation(errors)),
    }
}

/// A member that is present and either a UUID string or `null` (`None`).
fn optional_uuid(
    map: &Map<String, Value>,
    member: &str,
    errors: &mut Vec<FieldError>,
) -> Option<Option<Uuid>> {
    let pointer = format!("/{member}");
    match map.get(member) {
        None => {
            errors.push(field(&pointer, format!("{member} is required (or null)")));
            None
        }
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => match Uuid::parse_str(s) {
            Ok(id) => Some(Some(id)),
            Err(_) => {
                errors.push(field(&pointer, format!("{member} must be a UUID")));
                None
            }
        },
        Some(_) => {
            errors.push(field(&pointer, format!("{member} must be a UUID or null")));
            None
        }
    }
}

fn parse_folder(body: &Bytes) -> Result<Option<Uuid>, ApiError> {
    let map = object_body(body, &["folderId"])?;
    let mut errors = Vec::new();
    match optional_uuid(&map, "folderId", &mut errors) {
        Some(folder) if errors.is_empty() => Ok(folder),
        _ => Err(ApiError::validation(errors)),
    }
}

/// `{"userId": uuid|null, "group"?: text|null}`; an absent `group` keeps the current one.
#[derive(Debug, PartialEq, Eq)]
struct AssignInput {
    user: Option<Uuid>,
    group: Option<Option<String>>,
}

fn parse_assign(body: &Bytes) -> Result<AssignInput, ApiError> {
    let map = object_body(body, &["userId", "group"])?;
    let mut errors = Vec::new();
    let user = optional_uuid(&map, "userId", &mut errors);
    let group = match map.get("group") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s))
            if s.trim().is_empty() || s.contains('\0') || s.chars().count() > MAX_GROUP_CHARS =>
        {
            errors.push(field(
                "/group",
                format!("group must be 1..{MAX_GROUP_CHARS} characters without NUL"),
            ));
            None
        }
        Some(Value::String(s)) => Some(Some(s.clone())),
        Some(_) => {
            errors.push(field("/group", "group must be text or null"));
            None
        }
    };
    match (user, errors.is_empty()) {
        (Some(user), true) => Ok(AssignInput { user, group }),
        _ => Err(ApiError::validation(errors)),
    }
}

fn parse_read(body: &Bytes) -> Result<DateTime<Utc>, ApiError> {
    let map = object_body(body, &["upTo"])?;
    let mut errors = Vec::new();
    match timestamp_member(&map, "upTo", true, &mut errors) {
        Some(at) if errors.is_empty() => Ok(at),
        _ => Err(ApiError::validation(errors)),
    }
}

// ---- Query string -------------------------------------------------------------------------

/// The query pairs, each key at most once.
pub(crate) struct Params(pub(crate) Vec<(String, String)>);

impl Params {
    pub(crate) fn get(&self, keys: &[&str]) -> Result<Option<&str>, ApiError> {
        let mut found = None;
        for key in keys {
            let mut values = self.0.iter().filter(|(k, _)| k == key).map(|(_, v)| v);
            if let Some(first) = values.next() {
                if values.next().is_some() || found.is_some() {
                    return Err(ApiError::validation(vec![field(
                        &format!("/{key}"),
                        format!("{key} given more than once"),
                    )]));
                }
                found = Some(first.as_str());
            }
        }
        Ok(found)
    }

    fn flag(&self, keys: &[&str]) -> Result<Option<bool>, ApiError> {
        match self.get(keys)? {
            None => Ok(None),
            Some("true") => Ok(Some(true)),
            Some("false") => Ok(Some(false)),
            Some(_) => Err(ApiError::validation(vec![field(
                &format!("/{}", keys[0]),
                format!("{} must be true or false", keys[0]),
            )])),
        }
    }

    pub(crate) fn limit(&self, default: i64, max: i64) -> Result<i64, ApiError> {
        match self.get(&["limit"])? {
            None => Ok(default),
            Some(v) => v
                .parse::<i64>()
                .ok()
                .filter(|n| (1..=max).contains(n))
                .ok_or_else(|| {
                    ApiError::validation(vec![field(
                        "/limit",
                        format!("limit must be an integer between 1 and {max}"),
                    )])
                }),
        }
    }
}

fn bad_cursor() -> ApiError {
    ApiError::validation(vec![field("/cursor", "invalid cursor")])
}

fn micros(at: DateTime<Utc>) -> i64 {
    at.timestamp_micros()
}

fn from_micros(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::from_timestamp_micros(raw.parse().ok()?)
}

fn encode_conversation_cursor(c: &ChatConversation) -> String {
    format!(
        "v1.{}.{}.{}",
        u8::from(c.needs_human_intervention),
        micros(c.last_message_date),
        c.id
    )
}

fn decode_conversation_cursor(raw: &str) -> Result<ConversationCursor, ApiError> {
    let parts: Vec<&str> = raw.split('.').collect();
    let [version, needs_human, at, id] = parts[..] else {
        return Err(bad_cursor());
    };
    let needs_human = match needs_human {
        "0" => false,
        "1" => true,
        _ => return Err(bad_cursor()),
    };
    match (version, from_micros(at), Uuid::parse_str(id)) {
        ("v1", Some(last_message_date), Ok(id)) => Ok(ConversationCursor {
            needs_human,
            last_message_date,
            id,
        }),
        _ => Err(bad_cursor()),
    }
}

pub(crate) fn encode_message_cursor(m: &ChatMessage) -> String {
    format!("v1.{}.{}", micros(m.sent_date), m.id)
}

pub(crate) fn decode_message_cursor(raw: &str) -> Result<(DateTime<Utc>, Uuid), ApiError> {
    let parts: Vec<&str> = raw.split('.').collect();
    let [version, at, id] = parts[..] else {
        return Err(bad_cursor());
    };
    match (version, from_micros(at), Uuid::parse_str(id)) {
        ("v1", Some(at), Ok(id)) => Ok((at, id)),
        _ => Err(bad_cursor()),
    }
}

// ---- DTOs ---------------------------------------------------------------------------------

fn conversation_dto(
    c: ChatConversation,
    rating: Option<i16>,
    assigned_user_name: Option<String>,
    is_unread: bool,
) -> ChatConversationDto {
    ChatConversationDto {
        id: c.id.to_string(),
        phone_number: c.session_key.clone(),
        session_key: c.session_key,
        subscriber_id: c.subscriber_id,
        display_name: c.display_name,
        channel: c.channel,
        is_human_in_the_loop: c.is_human_in_the_loop,
        needs_human_intervention: c.needs_human_intervention,
        had_human_intervention: c.had_human_intervention,
        is_closed: c.is_closed,
        closed_at: c.closed_at.map(iso),
        last_message_date: iso(c.last_message_date),
        last_message_preview: c.last_message_preview,
        folder_id: c.folder_id.map(|f| f.to_string()),
        rating,
        assigned_user_id: c.assigned_user_id.map(|u| u.to_string()),
        assigned_user_name,
        assignment_group_key: c.assignment_group_key,
        assigned_at: c.assigned_at.map(iso),
        is_unread,
        created_at: iso(c.created_at),
    }
}

/// The DTOs of `rows` with the rating, assignee name and unread flag of `viewer`.
async fn conversation_dtos(
    tx: &mut TenantTx,
    rows: Vec<ChatConversation>,
    viewer: Uuid,
) -> Result<Vec<ChatConversationDto>, ApiError> {
    let ids: Vec<Uuid> = rows.iter().map(|c| c.id).collect();
    let assignees: Vec<Uuid> = rows.iter().filter_map(|c| c.assigned_user_id).collect();
    let ratings = tx
        .latest_chat_ratings(&ids)
        .await
        .map_err(|e| internal(&e))?;
    let names = tx
        .chat_user_names(&assignees)
        .await
        .map_err(|e| internal(&e))?;
    let unread = tx
        .unread_chat_conversations(viewer, &ids)
        .await
        .map_err(|e| internal(&e))?;
    Ok(rows
        .into_iter()
        .map(|c| {
            let rating = ratings.get(&c.id).copied();
            let name = c.assigned_user_id.and_then(|u| names.get(&u).cloned());
            let is_unread = unread.contains(&c.id);
            conversation_dto(c, rating, name, is_unread)
        })
        .collect())
}

async fn one_conversation_dto(
    tx: &mut TenantTx,
    id: Uuid,
    viewer: Uuid,
) -> Result<ChatConversationDto, ApiError> {
    let row = tx
        .find_chat_conversation(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(conversation_not_found)?;
    let mut dtos = conversation_dtos(tx, vec![row], viewer).await?;
    Ok(dtos.remove(0))
}

fn message_dto(m: ChatMessage, delivery: Option<DeliveryInfo>) -> ChatMessageDto {
    let (delivery_status, delivered_at, read_at, last_error) = match delivery {
        Some(d) => (
            Some(d.status),
            d.delivered_at.map(iso),
            d.read_at.map(iso),
            d.last_error,
        ),
        None => (None, None, None, None),
    };
    ChatMessageDto {
        id: m.id.to_string(),
        conversation_id: m.conversation_id.to_string(),
        text: m.text,
        is_inbound: m.is_inbound,
        is_agent_message: m.is_agent_message,
        is_human_message: m.is_human_message,
        display_name: m.display_name,
        sent_date: iso(m.sent_date),
        source: m.source,
        delivery_status,
        delivered_at,
        read_at,
        last_error,
    }
}

fn actor_of(principal: &Principal) -> Actor {
    Actor {
        user_id: Some(principal.user.id),
        name: principal.user.display_name.clone(),
    }
}

/// Whether the conversation had activity inside the intervention window (TS `window.ts`).
fn is_live(c: &ChatConversation, now: DateTime<Utc>) -> bool {
    c.last_message_date >= now - Duration::hours(INTERVENTION_WINDOW_HOURS)
}

fn conflict(code: &'static str, detail: &str) -> ApiError {
    ApiError::conflict(code, detail)
}

// ---- Reads --------------------------------------------------------------------------------

async fn list_conversations(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatRead>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Result<Json<ChatConversationPageDto>, ApiError> {
    let me = guard.principal.user.id;
    let params = Params(pairs);
    let limit = params.limit(25, 100)?;
    let mut filter = ConversationFilter::default();
    if let Some(raw) = params.get(&["cursor"])? {
        filter.after = Some(decode_conversation_cursor(raw)?);
    }
    filter.folder = match params.get(&["folder", "folderId"])? {
        None => FolderFilter::Any,
        Some("none") => FolderFilter::Unfiled,
        Some(raw) => FolderFilter::Folder(Uuid::parse_str(raw).map_err(|_| {
            ApiError::validation(vec![field("/folder", "folder must be a UUID or none")])
        })?),
    };
    if let Some(raw) = params.get(&["channel"])? {
        filter.channel = Some(ChatChannel::parse(raw).ok_or_else(|| {
            ApiError::validation(vec![field(
                "/channel",
                "channel must be Whatsapp, Instagram, TikTok or Web",
            )])
        })?);
    }
    // `onlyNeedsHuman=false` is no filter (TS); `needs_human=false` filters.
    filter.needs_human = match params.flag(&["needs_human"])? {
        Some(v) => Some(v),
        None => params.flag(&["onlyNeedsHuman"])?.filter(|v| *v),
    };
    filter.is_hitl = params.flag(&["is_hitl"])?;
    filter.is_closed = params.flag(&["is_closed"])?;
    if let Some(search) = params.get(&["search"])? {
        if search.contains('\0') || search.chars().count() > 200 {
            return Err(ApiError::validation(vec![field(
                "/search",
                "search must be at most 200 characters without NUL",
            )]));
        }
        filter.search = Some(search.to_string()).filter(|s| !s.trim().is_empty());
    }
    filter.name = query_text(&params, &["name"], "/name")?;
    filter.phone = query_text(&params, &["phone"], "/phone")?;
    filter.assigned_to = match params.get(&["assigned_to"])? {
        None => None,
        Some("me") => Some(me),
        Some(raw) => Some(Uuid::parse_str(raw).map_err(|_| {
            ApiError::validation(vec![field(
                "/assigned_to",
                "assigned_to must be me or a user id",
            )])
        })?),
    };
    filter.unassigned = params.flag(&["unassigned"])?.unwrap_or(false);
    filter.assigned = params.flag(&["assigned"])?.unwrap_or(false);
    if filter.assigned && filter.unassigned {
        return Err(ApiError::validation(vec![field(
            "/assigned",
            "assigned=true and unassigned=true exclude each other",
        )]));
    }
    filter.unread_for = params.flag(&["unread"])?.filter(|v| *v).map(|_| me);

    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let page = tx
        .list_chat_conversations(&filter, limit)
        .await
        .map_err(|e| internal(&e))?;
    let next_cursor = page
        .has_more
        .then(|| page.items.last().map(encode_conversation_cursor))
        .flatten();
    let conversations = conversation_dtos(&mut tx, page.items, me).await?;
    Ok(Json(ChatConversationPageDto {
        conversations,
        next_cursor,
    }))
}

/// One conversation in the list DTO (404 for unknown, foreign-tenant or malformed ids).
async fn get_conversation(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatRead>,
    Path(raw_id): Path<String>,
) -> Result<Json<ChatConversationDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    Ok(Json(
        one_conversation_dto(&mut tx, id, guard.principal.user.id).await?,
    ))
}

/// Users a conversation can be assigned to: active users whose effective capabilities hold the
/// `send` or the `take-control` tool (D63). The caller's own id comes along ("assign to me"); `/me`
/// carries no chat data, so it is not added there.
async fn list_operators(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatRead>,
) -> Result<Json<ChatOperatorsDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let users = tx
        .list_active_chat_users()
        .await
        .map_err(|e| internal(&e))?;
    let ids: Vec<Uuid> = users.iter().map(|u| u.id).collect();
    let capabilities = tx
        .effective_capabilities_of(&ids)
        .await
        .map_err(|e| internal(&e))?;
    let mut operators = Vec::new();
    for user in users {
        let assignable = capabilities.get(&user.id).is_some_and(|caps| {
            [TOOL_SEND, TOOL_TAKE_CONTROL]
                .iter()
                .any(|tool| caps.allows(ResourceType::Tool, tool, Action::Execute))
        });
        if assignable {
            operators.push(ChatOperatorDto {
                id: user.id.to_string(),
                name: user.display_name,
                email: user.email,
            });
        }
    }
    Ok(Json(ChatOperatorsDto {
        operators,
        current_user_id: guard.principal.user.id.to_string(),
    }))
}

async fn view_counts(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatRead>,
) -> Result<Json<ChatViewCountsDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let ViewCounts {
        mine,
        unassigned,
        assigned,
        needs_human,
        with_agent,
        unread,
        open,
    } = tx
        .chat_view_counts(guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(ChatViewCountsDto {
        mine,
        unassigned,
        assigned,
        needs_human,
        with_agent,
        unread,
        open,
    }))
}

async fn list_folders(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatRead>,
) -> Result<Json<ChatFoldersDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let folders = tx
        .list_chat_folders(false)
        .await
        .map_err(|e| internal(&e))?;
    let unfiled_count = tx
        .count_unfiled_chat_conversations()
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(ChatFoldersDto {
        unfiled_count,
        folders: folders
            .into_iter()
            .map(|f| ChatFolderDto {
                id: f.id.to_string(),
                key: f.key,
                label: f.label,
                sort_order: f.sort_order,
                archived_at: f.archived_at.map(iso),
                conversation_count: f.conversation_count,
            })
            .collect(),
    }))
}

async fn list_messages(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatRead>,
    Path(raw_id): Path<String>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Result<Json<ChatMessagePageDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    let params = Params(pairs);
    let limit = params.limit(50, 200)?;
    let cursor = params.get(&["cursor"])?;
    let since = params.get(&["since"])?;
    let newest_first = match params.get(&["order"])? {
        None | Some("asc") => false,
        Some("desc") => true,
        Some(_) => {
            return Err(ApiError::validation(vec![field(
                "/order",
                "order must be asc or desc",
            )]));
        }
    };
    if cursor.is_some() && since.is_some() {
        return Err(ApiError::validation(vec![field(
            "/since",
            "use either cursor or since",
        )]));
    }
    if newest_first && since.is_some() {
        return Err(ApiError::validation(vec![field(
            "/since",
            "since cannot be used with order=desc",
        )]));
    }
    let position = match cursor {
        Some(raw) => Some(decode_message_cursor(raw)?),
        None => None,
    };
    // `since` is INCLUSIVE: messages can share an instant, so a poller that resumes from the
    // `sentDate` it holds must see the others of that instant (it drops the ones it has by id).
    // The cursor is the exact (sent_date, id) keyset and has no such ambiguity.
    let since_from = match since {
        Some(raw) => {
            let at = DateTime::parse_from_rfc3339(raw)
                .map_err(|_| {
                    ApiError::validation(vec![field("/since", "since must be an RFC 3339 date")])
                })?
                .with_timezone(&Utc);
            Some((at, Uuid::nil()))
        }
        None => None,
    };
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    tx.find_chat_conversation(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(conversation_not_found)?;
    let page = if newest_first {
        tx.list_chat_messages_before(id, position, limit).await
    } else {
        tx.list_chat_messages(id, position.or(since_from), limit)
            .await
    }
    .map_err(|e| internal(&e))?;
    let latest_cursor = page.items.last().map(encode_message_cursor);
    // Ascending: more NEWER messages follow the last one. Descending: older ones precede the first.
    let next_cursor = if newest_first {
        page.has_more
            .then(|| page.items.first().map(encode_message_cursor))
            .flatten()
    } else {
        page.has_more.then(|| latest_cursor.clone()).flatten()
    };
    let outgoing: Vec<Uuid> = page
        .items
        .iter()
        .filter(|m| !m.is_inbound)
        .map(|m| m.id)
        .collect();
    let statuses = tx
        .chat_delivery_statuses(&outgoing)
        .await
        .map_err(|e| internal(&e))?;
    let messages = page
        .items
        .into_iter()
        .map(|m| {
            let status = statuses.get(&m.id).cloned();
            message_dto(m, status)
        })
        .collect();
    Ok(Json(ChatMessagePageDto {
        messages,
        next_cursor,
        latest_cursor,
    }))
}

// ---- Audit (S4) ----------------------------------------------------------------------------

const AUDIT_SECTION: &str = "chat_console";
const AUDIT_TARGET: &str = "conversation";

/// Assignment state of a conversation for an audit snapshot.
fn assignment_snapshot(user: Option<Uuid>, group: Option<&str>) -> serde_json::Value {
    serde_json::json!({
        "assignedUserId": user.map(|u| u.to_string()),
        "assignmentGroupKey": group,
    })
}

/// Control and assignment state: one snapshot per user action, so take control (which also
/// auto-assigns) is a single row.
fn control_snapshot(
    human_in_the_loop: bool,
    user: Option<Uuid>,
    group: Option<&str>,
) -> serde_json::Value {
    let mut v = assignment_snapshot(user, group);
    v["isHumanInTheLoop"] = serde_json::json!(human_in_the_loop);
    v
}

/// One immutable `setup_audit_trail` row, in the caller's transaction (before its commit).
async fn audit(
    tx: &mut TenantTx,
    actor: Uuid,
    action: &str,
    id: Uuid,
    before: &serde_json::Value,
    after: &serde_json::Value,
) -> Result<(), ApiError> {
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action,
        section: AUDIT_SECTION,
        target_type: AUDIT_TARGET,
        target_key: &id.to_string(),
        before: Some(before),
        after: Some(after),
    })
    .await
    .map_err(|e| internal(&e))
}

// ---- Mutations ----------------------------------------------------------------------------

/// Take (`true`, needs take-control) or return (`false`, needs return-control) the conversation.
/// Taking assigns it to the caller (Sellium); returning keeps the assignee unless `unassign`.
async fn set_human_in_the_loop(
    State(state): State<AppState>,
    guard: RequireModule<SelliumChat>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Json<ChatConversationDto>, ApiError> {
    let principal = guard.principal;
    // The tool depends on the body; with neither, nothing about the body is learned.
    let (take, ret) = (TOOL_TAKE_CONTROL, TOOL_RETURN_CONTROL);
    if principal
        .require(ResourceType::Tool, take, Action::Execute)
        .is_err()
        && principal
            .require(ResourceType::Tool, ret, Action::Execute)
            .is_err()
    {
        principal.require(ResourceType::Tool, take, Action::Execute)?;
    }
    let id = conversation_id(&raw_id)?;
    let (on, unassign) = parse_hitl(&body)?;
    principal.require(
        ResourceType::Tool,
        if on { take } else { ret },
        Action::Execute,
    )?;

    let actor = actor_of(&principal);
    let now = Utc::now();
    let mut tx = begin(&state, &principal.tenant).await?;
    let current = tx
        .lock_chat_conversation(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(conversation_not_found)?;
    if on {
        if current.is_human_in_the_loop {
            return Err(conflict(
                code::HUMAN_CONTROL_ALREADY_TAKEN,
                "a human already controls this conversation",
            ));
        }
        if current.is_closed {
            return Err(conflict(
                code::CONVERSATION_CLOSED,
                "the conversation is closed",
            ));
        }
        if !is_live(&current, now) {
            return Err(conflict(
                code::CONVERSATION_NOT_LIVE,
                "Conversation is not live for intervention (>24h since last activity)",
            ));
        }
    } else if !current.is_human_in_the_loop {
        return Err(conflict(
            code::HUMAN_CONTROL_NOT_TAKEN,
            "the agent already controls this conversation",
        ));
    }
    tx.set_chat_hitl(id, on, &actor, now)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(conversation_not_found)?;
    let group = current.assignment_group_key.as_deref();
    let mut assignee = current.assigned_user_id;
    if on {
        // Sellium: taking control assigns the conversation to the one who takes it.
        tx.assign_chat_conversation(id, Some(principal.user.id), group, &actor, now)
            .await
            .map_err(|e| internal(&e))?;
        assignee = Some(principal.user.id);
    } else if unassign {
        tx.assign_chat_conversation(id, None, group, &actor, now)
            .await
            .map_err(|e| internal(&e))?;
        assignee = None;
    }
    audit(
        &mut tx,
        principal.user.id,
        if on { "take_control" } else { "return_control" },
        id,
        &control_snapshot(
            current.is_human_in_the_loop,
            current.assigned_user_id,
            group,
        ),
        &control_snapshot(on, assignee, group),
    )
    .await?;
    // Non-fatal (as in TS): a rule failure is logged and the take/return still commits.
    if let Err(rule_error) = tx
        .apply_chat_folder_rules_isolated(id)
        .await
        .map_err(|e| internal(&e))?
    {
        tracing::warn!(conversation = %id, error = %rule_error, "chat folder rules failed after a human-in-the-loop change");
    }
    let dto = one_conversation_dto(&mut tx, id, principal.user.id).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(dto))
}

/// Operator reply: stores a `human` message and queues it for the channel in one transaction
/// (the dispatcher delivers it, T66). Needs human control; replying assigns an unassigned
/// conversation to the replier (Sellium) and never takes it from another operator.
async fn send_message(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatSend>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<(StatusCode, Json<ChatMessageDto>), ApiError> {
    let id = conversation_id(&raw_id)?;
    let input = parse_send(&body)?;
    let principal = guard.principal;
    let actor = actor_of(&principal);
    let now = Utc::now();
    let sent_date = input.sent_date.unwrap_or(now);
    if sent_date < now - Duration::hours(INTERVENTION_WINDOW_HOURS) {
        return Err(ApiError::validation(vec![field(
            "/sentDate",
            "sentDate is more than 24h in the past",
        )]));
    }
    if sent_date > now + Duration::minutes(5) {
        return Err(ApiError::validation(vec![field(
            "/sentDate",
            "sentDate is too far in the future",
        )]));
    }

    let mut tx = begin(&state, &principal.tenant).await?;
    let current = tx
        .lock_chat_conversation(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(conversation_not_found)?;
    if current.is_closed {
        return Err(conflict(
            code::CONVERSATION_CLOSED,
            "Conversation is closed",
        ));
    }
    if tx
        .chat_contact_is_blocked(&current.channel, &current.session_key)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(conflict(
            code::CONTACT_BLOCKED,
            "El contacto está bloqueado.",
        ));
    }
    if !current.is_human_in_the_loop {
        return Err(conflict(
            code::HUMAN_CONTROL_REQUIRED,
            "Operator does not own this conversation",
        ));
    }
    if !is_live(&current, now) {
        return Err(conflict(
            code::CONVERSATION_NOT_LIVE,
            "Conversation is not live for intervention (>24h since last activity)",
        ));
    }
    let message = NewMessage {
        text: input.text,
        is_inbound: false,
        is_agent_message: false,
        is_human_message: true,
        display_name: Some(actor.name.chars().take(MAX_DISPLAY_NAME_CHARS).collect()),
        sent_date,
        source: MessageSource::Human,
    };
    let (stored, outbound) = tx
        .append_chat_message_for_delivery(id, &message)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(conversation_not_found)?;
    if current.assigned_user_id.is_none() {
        tx.assign_chat_conversation(
            id,
            Some(principal.user.id),
            current.assignment_group_key.as_deref(),
            &actor,
            now,
        )
        .await
        .map_err(|e| internal(&e))?;
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((
        StatusCode::CREATED,
        Json(message_dto(
            stored,
            Some(DeliveryInfo {
                status: outbound.status,
                delivered_at: None,
                read_at: None,
                last_error: None,
            }),
        )),
    ))
}

/// Puts a failed or dead outgoing message back in the queue (the "Reintentar" button): `send`
/// tool like the operator reply. 404 for an unknown conversation or a message without an outbox
/// row, 409 `MESSAGE_NOT_RETRYABLE` unless it is `failed`/`dead`, 409 `OUTSIDE_MESSAGING_WINDOW`
/// when Meta refused it with 131047 (the 24 h window is closed: it cannot succeed).
async fn retry_message(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatSend>,
    Path((raw_id, raw_message)): Path<(String, String)>,
) -> Result<Json<ChatMessageDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    let message_id = Uuid::parse_str(&raw_message).map_err(|_| message_not_found())?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    tx.lock_chat_conversation(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(conversation_not_found)?;
    match tx
        .retry_chat_outbound(id, message_id, Utc::now())
        .await
        .map_err(|e| internal(&e))?
    {
        RetryOutcome::Requeued => {}
        RetryOutcome::NotFound => return Err(message_not_found()),
        RetryOutcome::NotRetryable(status) => {
            return Err(conflict(
                code::MESSAGE_NOT_RETRYABLE,
                &format!("Message is {status}: only failed or dead messages can be retried"),
            ));
        }
        RetryOutcome::WindowClosed => {
            return Err(conflict(
                code::OUTSIDE_MESSAGING_WINDOW,
                "Outside the 24 h window: the customer must write again before a reply can be sent",
            ));
        }
    }
    let message = tx
        .find_chat_message(id, message_id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(message_not_found)?;
    let delivery = tx
        .chat_delivery_statuses(&[message_id])
        .await
        .map_err(|e| internal(&e))?
        .remove(&message_id);
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(message_dto(message, delivery)))
}

async fn set_display_name(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatSend>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Json<ChatDisplayNameDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    let name = parse_display_name(&body)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    if !tx
        .set_chat_display_name(id, &name)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(conversation_not_found());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(ChatDisplayNameDto {
        id: id.to_string(),
        display_name: name,
    }))
}

async fn rate(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatSend>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<(StatusCode, Json<ChatRatingDto>), ApiError> {
    let id = conversation_id(&raw_id)?;
    let (rating, comment) = parse_rating(&body)?;
    let actor = actor_of(&guard.principal);
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    tx.add_chat_rating(id, rating, comment.as_deref(), &actor)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(conversation_not_found)?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((
        StatusCode::CREATED,
        Json(ChatRatingDto {
            id: id.to_string(),
            conversation_id: id.to_string(),
            rating,
            comment,
        }),
    ))
}

async fn move_to_folder(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatSend>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Json<ChatFolderMoveDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    let folder = parse_folder(&body)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    tx.find_chat_conversation(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(conversation_not_found)?;
    if let Some(folder_id) = folder {
        let target = tx
            .find_chat_folder(folder_id)
            .await
            .map_err(|e| internal(&e))?
            .ok_or_else(|| {
                ApiError::new(
                    StatusCode::NOT_FOUND,
                    code::FOLDER_NOT_FOUND,
                    "folder not found",
                )
            })?;
        if target.archived_at.is_some() {
            return Err(conflict(
                code::FOLDER_ARCHIVED,
                "an archived folder cannot receive conversations",
            ));
        }
    }
    match tx
        .move_chat_conversation(id, folder)
        .await
        .map_err(|e| internal(&e))?
    {
        MoveOutcome::Moved => {}
        MoveOutcome::ConversationNotFound => return Err(conversation_not_found()),
        MoveOutcome::FolderUnavailable => {
            return Err(conflict(
                code::FOLDER_ARCHIVED,
                "an archived folder cannot receive conversations",
            ));
        }
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(ChatFolderMoveDto {
        id: id.to_string(),
        folder_id: folder.map(|f| f.to_string()),
    }))
}

/// `{"isClosed": bool}`. A repeat of the current value is 200 and writes nothing.
fn parse_closed(body: &Bytes) -> Result<bool, ApiError> {
    let map = object_body(body, &["isClosed"])?;
    match map.get("isClosed") {
        Some(Value::Bool(closed)) => Ok(*closed),
        _ => Err(ApiError::validation(vec![field(
            "/isClosed",
            "isClosed must be a boolean",
        )])),
    }
}

async fn set_closed(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatSend>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Json<ChatClosedDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    let closed = parse_closed(&body)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    match tx
        .set_chat_closed(id, closed)
        .await
        .map_err(|e| internal(&e))?
    {
        CloseOutcome::Missing => return Err(conversation_not_found()),
        CloseOutcome::Unchanged | CloseOutcome::Updated => {}
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(ChatClosedDto {
        id: id.to_string(),
        is_closed: closed,
    }))
}

fn customer_not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::CUSTOMER_NOT_FOUND,
        "no customer matches this contact",
    )
}

/// The Customer whose phone matches the WhatsApp session. Other channels have no phone identity.
/// A caller without `customers:read` gets the same 404 as a missing customer.
async fn customer_link(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatRead>,
    Path(raw_id): Path<String>,
) -> Result<Json<ChatCustomerLinkDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let Some(conversation) = tx
        .find_chat_conversation(id)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Err(conversation_not_found());
    };
    if guard
        .principal
        .require(ResourceType::Object, "customers", Action::Read)
        .is_err()
        || conversation.channel != "Whatsapp"
    {
        return Err(customer_not_found());
    }
    let Some((customer_id, name)) = tx
        .find_customer_by_wa_session(&conversation.session_key)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Err(customer_not_found());
    };
    Ok(Json(ChatCustomerLinkDto {
        id: customer_id.to_string(),
        name,
    }))
}

async fn block_state(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatRead>,
    Path(raw_id): Path<String>,
) -> Result<Json<ChatBlockStateDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let Some(conversation) = tx
        .find_chat_conversation(id)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Err(conversation_not_found());
    };
    let blocked = tx
        .chat_contact_is_blocked(&conversation.channel, &conversation.session_key)
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(ChatBlockStateDto { blocked }))
}

/// `{}`. A contact that is already blocked answers 200 and writes nothing.
async fn block_contact(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatSend>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Json<ChatBlockStateDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    object_body(&body, &[])?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    match tx
        .block_chat_contact(id, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
    {
        BlockOutcome::Missing => return Err(conversation_not_found()),
        BlockOutcome::Blocked(_) | BlockOutcome::AlreadyBlocked(_) => {}
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(ChatBlockStateDto { blocked: true }))
}

/// `{}`. A contact that is not blocked answers 200 and writes nothing.
async fn unblock_contact(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatSend>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Json<ChatBlockStateDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    object_body(&body, &[])?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    match tx
        .unblock_chat_contact(id, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
    {
        UnblockOutcome::Missing => return Err(conversation_not_found()),
        UnblockOutcome::Unblocked | UnblockOutcome::NotBlocked => {}
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(ChatBlockStateDto { blocked: false }))
}

async fn unblock_blocked(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatSend>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Json<ChatBlockStateDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    object_body(&body, &[])?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let cleared = tx
        .unblock_blocked_contact(id, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    if !cleared {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "BLOCK_NOT_FOUND",
            "blocked contact not found",
        ));
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(ChatBlockStateDto { blocked: false }))
}

async fn list_blocked(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatRead>,
) -> Result<Json<ChatBlockedListDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let contacts = tx
        .list_blocked_contacts()
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .map(|c| ChatBlockedContactDto {
            id: c.id.to_string(),
            channel: c.channel,
            session_key: c.session_key,
            display_name: c.display_name,
            blocked_at: iso(c.created_at),
        })
        .collect();
    Ok(Json(ChatBlockedListDto { contacts }))
}

/// Assigns to a user (or nobody) and/or a group; a repeat of the current assignment writes
/// nothing. Any operator with the transfer tool may assign (supervision by inbox comes later, S37).
async fn assign(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatTransfer>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Json<ChatConversationDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    let input = parse_assign(&body)?;
    let principal = guard.principal;
    let actor = actor_of(&principal);
    let mut tx = begin(&state, &principal.tenant).await?;
    let current = tx
        .lock_chat_conversation(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(conversation_not_found)?;
    if let Some(user) = input.user {
        let known = tx
            .chat_user_names(&[user])
            .await
            .map_err(|e| internal(&e))?;
        if !known.contains_key(&user) {
            return Err(ApiError::user_not_found());
        }
    }
    let group = match &input.group {
        Some(explicit) => explicit.as_deref(),
        None => current.assignment_group_key.as_deref(),
    };
    match tx
        .assign_chat_conversation(id, input.user, group, &actor, Utc::now())
        .await
        .map_err(|e| internal(&e))?
    {
        AssignOutcome::Assigned(updated) => {
            audit(
                &mut tx,
                principal.user.id,
                "assign",
                id,
                &assignment_snapshot(
                    current.assigned_user_id,
                    current.assignment_group_key.as_deref(),
                ),
                &assignment_snapshot(
                    updated.assigned_user_id,
                    updated.assignment_group_key.as_deref(),
                ),
            )
            .await?;
        }
        // A repeat of the current assignment changes nothing: no audit row.
        AssignOutcome::Unchanged(_) => {}
        AssignOutcome::ConversationNotFound => return Err(conversation_not_found()),
        AssignOutcome::UserUnavailable => {
            return Err(conflict(code::USER_INACTIVE, "the user is not active"));
        }
    }
    let dto = one_conversation_dto(&mut tx, id, principal.user.id).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(dto))
}

async fn mark_read(
    State(state): State<AppState>,
    _licence: RequireModule<SelliumChat>,
    guard: RequireCapability<ChatRead>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Json<ChatReadDto>, ApiError> {
    let id = conversation_id(&raw_id)?;
    let up_to = parse_read(&body)?;
    let me = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    if !tx
        .mark_chat_read(id, me, up_to)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(conversation_not_found());
    }
    let unread = tx
        .unread_chat_conversations(me, &[id])
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(ChatReadDto {
        id: id.to_string(),
        is_unread: !unread.is_empty(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn body(v: Value) -> Bytes {
        Bytes::from(v.to_string())
    }

    fn pointers(err: &ApiError) -> Vec<&str> {
        err.errors.iter().map(|e| e.pointer.as_str()).collect()
    }

    #[test]
    fn send_needs_text_and_rejects_blank_nul_long_and_unknown_members() {
        let ok = parse_send(&body(json!({ "text": "hola" }))).unwrap();
        assert_eq!(ok.text, "hola");
        assert_eq!(ok.sent_date, None);
        let dated = parse_send(&body(
            json!({ "text": "x", "sentDate": "2024-05-01T10:00:00Z" }),
        ));
        assert_eq!(dated.unwrap().sent_date.unwrap().timestamp(), 1_714_557_600);
        let long = "a".repeat(MAX_MESSAGE_CHARS + 1);
        for (bad, pointer) in [
            (json!({}), "/text"),
            (json!({ "text": "   " }), "/text"),
            (json!({ "text": "a\u{0}b" }), "/text"),
            (json!({ "text": long }), "/text"),
            (json!({ "text": 5 }), "/text"),
            (json!({ "text": "x", "sentDate": "yesterday" }), "/sentDate"),
            (json!({ "text": "x", "extra": 1 }), "/extra"),
        ] {
            let err = parse_send(&body(bad.clone())).unwrap_err();
            assert_eq!(err.status, StatusCode::BAD_REQUEST, "{bad}");
            assert_eq!(pointers(&err), [pointer], "{bad}");
        }
        assert_eq!(
            parse_send(&body(json!([]))).unwrap_err().errors[0].pointer,
            ""
        );
        assert_eq!(
            parse_send(&Bytes::from("nope")).unwrap_err().status,
            StatusCode::BAD_REQUEST
        );
    }

    #[test]
    fn hitl_needs_a_boolean_and_unassign_only_when_returning() {
        assert_eq!(
            parse_hitl(&body(json!({ "isHumanInTheLoop": true }))).unwrap(),
            (true, false)
        );
        let back = json!({ "isHumanInTheLoop": false, "unassign": true });
        assert_eq!(parse_hitl(&body(back)).unwrap(), (false, true));
        for (bad, pointer) in [
            (json!({}), "/isHumanInTheLoop"),
            (json!({ "isHumanInTheLoop": "true" }), "/isHumanInTheLoop"),
            (
                json!({ "isHumanInTheLoop": true, "unassign": true }),
                "/unassign",
            ),
            (
                json!({ "isHumanInTheLoop": false, "unassign": 1 }),
                "/unassign",
            ),
            (json!({ "isHumanInTheLoop": false, "x": 1 }), "/x"),
        ] {
            let err = parse_hitl(&body(bad.clone())).unwrap_err();
            assert_eq!(pointers(&err), [pointer], "{bad}");
        }
    }

    #[test]
    fn rating_is_an_integer_from_1_to_5_with_a_bounded_comment() {
        assert_eq!(
            parse_rating(&body(json!({ "rating": 5 }))).unwrap(),
            (5, None)
        );
        let with = parse_rating(&body(json!({ "rating": 1, "comment": "meh" }))).unwrap();
        assert_eq!(with, (1, Some("meh".to_string())));
        let long = "c".repeat(MAX_COMMENT_CHARS + 1);
        for (bad, pointer) in [
            (json!({ "rating": 0 }), "/rating"),
            (json!({ "rating": 6 }), "/rating"),
            (json!({ "rating": 2.5 }), "/rating"),
            (json!({ "rating": "3" }), "/rating"),
            (json!({}), "/rating"),
            (json!({ "rating": 3, "comment": long }), "/comment"),
            (json!({ "rating": 3, "comment": 7 }), "/comment"),
        ] {
            let err = parse_rating(&body(bad.clone())).unwrap_err();
            assert_eq!(pointers(&err), [pointer], "{bad}");
        }
    }

    #[test]
    fn display_name_is_trimmed_and_bounded() {
        assert_eq!(
            parse_display_name(&body(json!({ "displayName": "  Ana  " }))).unwrap(),
            "Ana"
        );
        for bad in [
            json!({ "displayName": " " }),
            json!({}),
            json!({ "displayName": "n".repeat(201) }),
        ] {
            let err = parse_display_name(&body(bad.clone())).unwrap_err();
            assert_eq!(pointers(&err), ["/displayName"], "{bad}");
        }
    }

    #[test]
    fn assign_distinguishes_absent_and_null_members() {
        let user = Uuid::now_v7();
        let kept = parse_assign(&body(json!({ "userId": user.to_string() }))).unwrap();
        assert_eq!(
            kept,
            AssignInput {
                user: Some(user),
                group: None
            }
        );
        let cleared = parse_assign(&body(json!({ "userId": null, "group": null }))).unwrap();
        assert_eq!(
            cleared,
            AssignInput {
                user: None,
                group: Some(None)
            }
        );
        let named = parse_assign(&body(json!({ "userId": null, "group": "ventas" }))).unwrap();
        assert_eq!(named.group, Some(Some("ventas".to_string())));
        for (bad, pointer) in [
            (json!({}), "/userId"),
            (json!({ "userId": "nope" }), "/userId"),
            (json!({ "userId": 4 }), "/userId"),
            (json!({ "userId": null, "group": "" }), "/group"),
            (json!({ "userId": null, "group": 3 }), "/group"),
        ] {
            let err = parse_assign(&body(bad.clone())).unwrap_err();
            assert_eq!(pointers(&err), [pointer], "{bad}");
        }
    }

    #[test]
    fn folder_and_read_bodies() {
        let folder = Uuid::now_v7();
        assert_eq!(
            parse_folder(&body(json!({ "folderId": folder.to_string() }))).unwrap(),
            Some(folder)
        );
        assert_eq!(
            parse_folder(&body(json!({ "folderId": null }))).unwrap(),
            None
        );
        assert!(parse_folder(&body(json!({}))).is_err());
        assert!(parse_folder(&body(json!({ "folderId": "12" }))).is_err());
        assert!(parse_read(&body(json!({ "upTo": "2024-05-01T10:00:00.123456Z" }))).is_ok());
        assert_eq!(
            pointers(&parse_read(&body(json!({}))).unwrap_err()),
            ["/upTo"]
        );
        assert!(parse_read(&body(json!({ "upTo": "x" }))).is_err());
    }

    #[test]
    fn cursors_round_trip_and_garbage_is_a_400() {
        let at = DateTime::from_timestamp_micros(1_714_557_600_123_456).unwrap();
        let id = Uuid::now_v7();
        let raw = format!("v1.1.{}.{id}", at.timestamp_micros());
        let c = decode_conversation_cursor(&raw).unwrap();
        assert_eq!((c.needs_human, c.last_message_date, c.id), (true, at, id));
        let m = format!("v1.{}.{id}", at.timestamp_micros());
        assert_eq!(decode_message_cursor(&m).unwrap(), (at, id));
        for bad in [
            "",
            "v1",
            "v2.1.1.x",
            "v1.2.1.00000000-0000-0000-0000-000000000000",
            "v1.1.zz.x",
        ] {
            assert_eq!(
                decode_conversation_cursor(bad).unwrap_err().status,
                StatusCode::BAD_REQUEST,
                "{bad}"
            );
        }
        assert!(decode_message_cursor("v1.1").is_err());
    }

    #[test]
    fn query_flags_limits_and_duplicates() {
        let p = |q: &[(&str, &str)]| {
            Params(
                q.iter()
                    .map(|(k, v)| (k.to_string(), v.to_string()))
                    .collect(),
            )
        };
        assert_eq!(
            p(&[("is_hitl", "true")]).flag(&["is_hitl"]).unwrap(),
            Some(true)
        );
        assert_eq!(p(&[]).flag(&["is_hitl"]).unwrap(), None);
        assert!(p(&[("is_hitl", "yes")]).flag(&["is_hitl"]).is_err());
        assert!(p(&[("a", "1"), ("a", "2")]).get(&["a"]).is_err());
        assert!(
            p(&[("folder", "x"), ("folderId", "y")])
                .get(&["folder", "folderId"])
                .is_err()
        );
        assert_eq!(p(&[]).limit(25, 100).unwrap(), 25);
        assert_eq!(p(&[("limit", "100")]).limit(25, 100).unwrap(), 100);
        for bad in ["0", "101", "abc", "-1", "1.5"] {
            assert!(p(&[("limit", bad)]).limit(25, 100).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_intervention_window_is_24_hours_of_last_activity() {
        let now = Utc::now();
        let base = ChatConversation {
            id: Uuid::now_v7(),
            channel: "Web".into(),
            session_key: "s".into(),
            subscriber_id: None,
            display_name: None,
            is_human_in_the_loop: false,
            needs_human_intervention: false,
            had_human_intervention: false,
            had_error: false,
            is_closed: false,
            closed_at: None,
            follow_up_sent: false,
            last_message_date: now - Duration::hours(23),
            last_message_preview: None,
            folder_id: None,
            assigned_user_id: None,
            assignment_group_key: None,
            assigned_at: None,
            created_at: now,
        };
        assert!(is_live(&base, now));
        let stale = ChatConversation {
            last_message_date: now - Duration::hours(25),
            ..base
        };
        assert!(!is_live(&stale, now));
    }
}
