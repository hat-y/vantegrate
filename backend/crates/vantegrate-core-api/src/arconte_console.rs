//! The documents of a conversation, for the cards of the Arconte console's thread (T11/T13 of
//! arconte-os, L11, L19). The console itself (list, counts, thread, reply, take/return control,
//! assign, folders) is the Sellium chat console at `/api/chat/*`, licensed by `sellium-chat` OR
//! `arconte`, in Arconte mode (`scope=arconte`; see `chat_console`).
//!
//! `GET /conversations/{id}/documents` -> 200 `{ documents }`, oldest first.
//!
//! Gates: the `arconte` licence and `app.arconte:visible` ([`ArconteAccess`], 403 first), then ONE
//! of `arconte_documents:read` (or `setup:manage`), which is what the documents API asks, or the
//! chat console's read tool `tool.chat-console-read:execute` (403 `FORBIDDEN` when neither). 404
//! `CONVERSATION_NOT_FOUND` for an unknown, foreign or malformed id.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use uuid::Uuid;
use vantegrate_core_types::arconte_console::ArconteConversationDocuments;
use vantegrate_core_types::chat::TOOL_READ;
use vantegrate_core_types::grants::{Action, ResourceType};

use crate::app::AppState;
use crate::arconte::ArconteAccess;
use crate::arconte_documents::{Cap, redact, require, to_dto};
use crate::capability::Principal;
use crate::error::{ApiError, code};
use crate::permission_sets::{begin, internal};

/// The documents read grant or the chat console's read tool.
fn gate(principal: &Principal) -> Result<(), ApiError> {
    match require(principal, Cap::Read) {
        Ok(()) => Ok(()),
        Err(denied) => principal
            .require(ResourceType::Tool, TOOL_READ, Action::Execute)
            .map_err(|_| denied),
    }
}

fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::CONVERSATION_NOT_FOUND,
        "conversation not found",
    )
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
    let mut documents: Vec<_> = rows.into_iter().map(|r| to_dto(r, None)).collect();
    documents.iter_mut().for_each(|d| redact(&principal, d));
    Ok(Json(ArconteConversationDocuments { documents }))
}
