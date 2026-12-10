//! The Arconte console API (T11 of arconte-os, L11): `/api/v1/arconte/conversations`. It is the chat
//! console filtered to the conversations where a document arrived, so a company with only Arconte
//! (no Sellium licence) sees its WhatsApp conversations inside Arconte; Sellium keeps seeing every
//! conversation through `/api/chat/*` (the conversation is the same row in both).
//!
//! | Route | Success |
//! |---|---|
//! | `GET /conversations` | 200 `{ conversations, nextCursor, counts }`, newest message first |
//! | `GET /conversations/{id}/documents` | 200 `{ documents }`, oldest first |
//! | `GET /conversations/{id}/messages` | 200 the chat console's page of messages (same query) |
//!
//! Gates: the `arconte` licence and `app.arconte:visible` ([`ArconteAccess`], 403 first), then ONE
//! of `arconte_documents:read` (or `setup:manage`), which is what the documents API asks, or the
//! chat console's read tool `tool.chat-console-read:execute` (403 `FORBIDDEN` when neither): whoever
//! may read the documents may read the conversations they came in, and a chat operator who was given
//! the Arconte app may read its console. As in the chat console, everyone with the capability sees
//! every conversation of the tenant (S37); no Sellium licence is needed here.
//!
//! `GET /conversations` query: `view` (`all` default, `review`, `error`, `approved`, `mine`,
//! `exported`), `canal` (`Whatsapp`, `Instagram`, `TikTok`, `Web`; `channel` is accepted too),
//! `estado` (a document status; `status` too), `proveedor` (substring of a supplier name; `supplier`
//! too), `search`, `limit` (1..=100, default 25), `cursor`. A view and `estado` are both filters
//! (AND). `counts` are the conversations of each view over the whole tenant: they do not follow the
//! filters. 400 `VALIDATION_ERROR` with `errors[].pointer` for a bad value; 404
//! `CONVERSATION_NOT_FOUND` for an unknown, foreign or malformed id.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use chrono::DateTime;
use uuid::Uuid;
use vantegrate_core_store::arconte_console::{ArconteConversationFilter, ArconteConversationRow};
use vantegrate_core_store::chat::ChatChannel;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::arconte_console::{
    ArconteConsoleCounts, ArconteConversation, ArconteConversationDocuments,
    ArconteConversationList, ArconteLatestDocument, VIEWS,
};
use vantegrate_core_types::arconte_documents::STATUSES;
use vantegrate_core_types::chat::{ChatMessagePageDto, TOOL_READ};
use vantegrate_core_types::grants::{Action, ResourceType};

use crate::app::AppState;
use crate::arconte::ArconteAccess;
use crate::arconte_documents::{Cap, require, to_dto};
use crate::capability::Principal;
use crate::chat_console::{conversation_dtos, read_messages};
use crate::error::{ApiError, code};
use crate::permission_sets::{begin, internal};

const DEFAULT_LIMIT: i64 = 25;
const MAX_LIMIT: i64 = 100;

/// The documents read grant or the chat console's read tool.
fn gate(principal: &Principal) -> Result<(), ApiError> {
    match require(principal, Cap::Read) {
        Ok(()) => Ok(()),
        Err(denied) => principal
            .require(ResourceType::Tool, TOOL_READ, Action::Execute)
            .map_err(|_| denied),
    }
}

fn invalid(pointer: &str, detail: impl Into<String>) -> ApiError {
    ApiError::validation(vec![FieldError {
        pointer: pointer.to_string(),
        detail: detail.into(),
    }])
}

fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::CONVERSATION_NOT_FOUND,
        "conversation not found",
    )
}

fn encode_cursor(row: &ArconteConversationRow) -> String {
    format!(
        "v1.{}.{}",
        row.conversation.last_message_date.timestamp_micros(),
        row.conversation.id
    )
}

fn decode_cursor(raw: &str) -> Result<(chrono::DateTime<chrono::Utc>, Uuid), ApiError> {
    let parts: Vec<&str> = raw.split('.').collect();
    let [version, at, id] = parts[..] else {
        return Err(invalid("/cursor", "invalid cursor"));
    };
    let at = at
        .parse::<i64>()
        .ok()
        .and_then(DateTime::from_timestamp_micros);
    match (version, at, Uuid::parse_str(id)) {
        ("v1", Some(at), Ok(id)) => Ok((at, id)),
        _ => Err(invalid("/cursor", "invalid cursor")),
    }
}

/// The first of `keys` present in the query (the Spanish name and its English alias).
fn pick<'a>(query: &'a HashMap<String, String>, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|k| query.get(*k)).map(String::as_str)
}

fn text(raw: Option<&str>, pointer: &str) -> Result<Option<String>, ApiError> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(s) if s.contains('\0') || s.chars().count() > 200 => Err(invalid(
            pointer,
            "must be at most 200 characters without NUL",
        )),
        Some(s) => Ok(Some(s.to_string())),
    }
}

/// `GET /conversations`.
pub(crate) async fn list_conversations(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<ArconteConversationList>, ApiError> {
    gate(&principal)?;
    let me = principal.user.id;
    let limit = match query.get("limit") {
        None => DEFAULT_LIMIT,
        Some(v) => v
            .parse::<i64>()
            .ok()
            .filter(|n| (1..=MAX_LIMIT).contains(n))
            .ok_or_else(|| {
                invalid(
                    "/limit",
                    format!("limit must be an integer between 1 and {MAX_LIMIT}"),
                )
            })?,
    };
    let mut filter = ArconteConversationFilter::default();
    if let Some(raw) = query.get("cursor") {
        filter.after = Some(decode_cursor(raw)?);
    }
    match query.get("view").map(String::as_str).unwrap_or("all") {
        "all" => {}
        "review" => filter.document_status = Some("review".into()),
        "error" => filter.document_status = Some("error".into()),
        "approved" => filter.document_status = Some("approved".into()),
        "exported" => filter.document_status = Some("exported".into()),
        "mine" => filter.assigned_to = Some(me),
        _ => {
            return Err(invalid(
                "/view",
                format!("view must be one of: {}", VIEWS.join(", ")),
            ));
        }
    }
    if let Some(raw) = pick(&query, &["canal", "channel"]) {
        filter.channel = Some(ChatChannel::parse(raw).ok_or_else(|| {
            invalid("/canal", "canal must be Whatsapp, Instagram, TikTok or Web")
        })?);
    }
    if let Some(raw) = pick(&query, &["estado", "status"]) {
        if !STATUSES.contains(&raw) {
            return Err(invalid(
                "/estado",
                format!("estado must be one of: {}", STATUSES.join(", ")),
            ));
        }
        // `estado` narrows a view that is itself a status: both must hold, so they cannot differ.
        if filter.document_status.as_deref().is_some_and(|v| v != raw) {
            return Ok(Json(
                empty(&mut begin(&state, &principal.tenant).await?, me).await?,
            ));
        }
        filter.document_status = Some(raw.to_string());
    }
    filter.supplier = text(pick(&query, &["proveedor", "supplier"]), "/proveedor")?;
    filter.search = text(query.get("search").map(String::as_str), "/search")?;

    let mut tx = begin(&state, &principal.tenant).await?;
    let page = tx
        .list_arconte_conversations(&filter, limit)
        .await
        .map_err(|e| internal(&e))?;
    let next_cursor = page
        .has_more
        .then(|| page.items.last().map(encode_cursor))
        .flatten();
    let counts = counts(&mut tx, me).await?;
    let mut summaries = Vec::with_capacity(page.items.len());
    let mut rows = Vec::with_capacity(page.items.len());
    for item in page.items {
        summaries.push((
            item.latest_code,
            item.latest_status,
            item.latest_supplier,
            item.document_count,
        ));
        rows.push(item.conversation);
    }
    let dtos = conversation_dtos(&mut tx, rows, me).await?;
    let conversations = dtos
        .into_iter()
        .zip(summaries)
        .map(
            |(conversation, (code, status, supplier_name, document_count))| ArconteConversation {
                conversation,
                latest_document: ArconteLatestDocument {
                    code,
                    status,
                    supplier_name,
                },
                document_count,
            },
        )
        .collect();
    Ok(Json(ArconteConversationList {
        conversations,
        next_cursor,
        counts,
    }))
}

async fn counts(
    tx: &mut vantegrate_core_store::TenantTx,
    me: Uuid,
) -> Result<ArconteConsoleCounts, ApiError> {
    let c = tx.arconte_view_counts(me).await.map_err(|e| internal(&e))?;
    Ok(ArconteConsoleCounts {
        all: c.all,
        review: c.to_review,
        error: c.with_error,
        approved: c.ready_to_export,
        mine: c.mine,
        exported: c.exported,
    })
}

async fn empty(
    tx: &mut vantegrate_core_store::TenantTx,
    me: Uuid,
) -> Result<ArconteConversationList, ApiError> {
    Ok(ArconteConversationList {
        conversations: Vec::new(),
        next_cursor: None,
        counts: counts(tx, me).await?,
    })
}

/// `GET /conversations/{id}/documents`.
pub(crate) async fn conversation_documents(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Path(raw_id): Path<String>,
) -> Result<Json<ArconteConversationDocuments>, ApiError> {
    gate(&principal)?;
    let id = Uuid::parse_str(&raw_id).map_err(|_| not_found())?;
    let mut tx = begin(&state, &principal.tenant).await?;
    tx.find_chat_conversation(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    let rows = tx
        .list_arconte_documents_of_conversation(id)
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(ArconteConversationDocuments {
        documents: rows.into_iter().map(|r| to_dto(r, None)).collect(),
    }))
}

/// `GET /conversations/{id}/messages`: the thread, as the chat console serves it.
pub(crate) async fn conversation_messages(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Path(raw_id): Path<String>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Result<Json<ChatMessagePageDto>, ApiError> {
    gate(&principal)?;
    read_messages(&state, &principal, &raw_id, pairs).await
}
