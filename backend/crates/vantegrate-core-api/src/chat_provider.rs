//! n8n chat tools kept at their legacy paths (T63, S35, ADR-0001 D55): `POST|PATCH
//! /api/chat/display-name` and `/api/chat/needs-human`, port of braviktools-back
//! `chat.routes.ts:296-354`. Behind a turn pass or the provider gate ([`AgentAuth`]; a pass only
//! reaches its own conversation), tenant from the Host like every other route, and the `sellium-chat` licence (403 first). The conversation is found by session key:
//! `manyChatId` (the name TS kept; here the WhatsApp waId, or the widget's session id) + `channel`
//! (default `Web`). WhatsApp ids go through the same normalization as the webhook, so the agent
//! may send the number with or without the 9. The TS `POST /api/chat/messages` provider branch is
//! not ported: the hub stores every message itself (S36).

use axum::extract::{Extension, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use vantegrate_core_store::chat::{ChatChannel, ChatConversation};
use vantegrate_core_store::{TenantContext, TenantTx};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::chat::MAX_DISPLAY_NAME_CHARS;

use crate::agent_auth::{AgentAuth, lock_for_write, other_conversation};
use crate::app::AppState;
use crate::chat_bot::flag_needs_human;
use crate::error::{ApiError, code};
use crate::meta_webhook::normalize_wa_id;
use crate::modules::{ModuleRequirement, SelliumChat, require_module};
use crate::permission_sets::{begin, internal};

const MAX_KEY_CHARS: usize = 200;
const MAX_SUMMARY_CHARS: usize = 2000;
const MAX_DETAIL_CHARS: usize = 4000;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/chat/display-name",
            post(display_name).patch(display_name),
        )
        .route(
            "/api/chat/needs-human",
            post(needs_human).patch(needs_human),
        )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DisplayNameBody {
    many_chat_id: String,
    channel: Option<String>,
    display_name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NeedsHumanBody {
    many_chat_id: String,
    channel: Option<String>,
    error_summary: String,
    technical_details: Option<String>,
    last_client_message: Option<String>,
}

fn invalid(pointer: &str, detail: &str) -> FieldError {
    FieldError {
        pointer: pointer.to_string(),
        detail: detail.to_string(),
    }
}

/// `value` trimmed, `1..=max` characters; else a field error.
fn bounded(value: &str, max: usize, pointer: &str, errors: &mut Vec<FieldError>) -> String {
    let t = value.trim();
    let len = t.chars().count();
    if len == 0 || len > max {
        errors.push(invalid(pointer, &format!("must be 1 to {max} characters")));
    }
    t.to_string()
}

fn optional_text(value: Option<&String>, max: usize, pointer: &str, errors: &mut Vec<FieldError>) {
    if value.is_some_and(|v| v.chars().count() > max) {
        errors.push(invalid(
            pointer,
            &format!("must be at most {max} characters"),
        ));
    }
}

fn channel_of(raw: Option<&str>, errors: &mut Vec<FieldError>) -> ChatChannel {
    match raw {
        None => ChatChannel::Web,
        Some(c) => ChatChannel::parse(c)
            .filter(|channel| !channel.is_receive_only())
            .unwrap_or_else(|| {
                errors.push(invalid(
                    "/channel",
                    "must be Whatsapp, Instagram, TikTok or Web",
                ));
                ChatChannel::Web
            }),
    }
}

/// The key the conversation was stored under: WhatsApp ids are normalized like the webhook does.
fn session_key(channel: ChatChannel, many_chat_id: &str) -> String {
    match channel {
        ChatChannel::Whatsapp => {
            normalize_wa_id(many_chat_id).unwrap_or_else(|| many_chat_id.to_string())
        }
        _ => many_chat_id.to_string(),
    }
}

/// The conversation the body names. With a pass it can only be the pass's own, and naming any
/// other (existing or not) is the same 403.
async fn named_conversation(
    tx: &mut TenantTx,
    auth: &AgentAuth,
    channel: ChatChannel,
    key: &str,
) -> Result<ChatConversation, ApiError> {
    let key = session_key(channel, key);
    if let Some(pass) = &auth.turn {
        let own = lock_for_write(tx, pass).await?;
        if (own.channel.as_str(), own.session_key.as_str()) != (channel.as_str(), key.as_str()) {
            return Err(other_conversation());
        }
    }
    tx.find_chat_conversation_by_session(channel, &key)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(conversation_not_found)
}

fn conversation_not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::CONVERSATION_NOT_FOUND,
        "conversation not found",
    )
}

async fn display_name(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    auth: AgentAuth,
) -> Result<Json<Value>, ApiError> {
    let mut tx = begin(&state, &tenant).await?;
    let modules = tx.tenant_modules().await.map_err(|e| internal(&e))?;
    require_module(&modules, SelliumChat::KEY)?;
    let body: DisplayNameBody = auth.call.json()?;
    let mut errors = Vec::new();
    let name = bounded(
        &body.display_name,
        MAX_DISPLAY_NAME_CHARS,
        "/displayName",
        &mut errors,
    );
    let key = bounded(
        &body.many_chat_id,
        MAX_KEY_CHARS,
        "/manyChatId",
        &mut errors,
    );
    let channel = channel_of(body.channel.as_deref(), &mut errors);
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    let conversation = named_conversation(&mut tx, &auth, channel, &key).await?;
    tx.set_chat_display_name(conversation.id, &name)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(json!({ "id": conversation.id, "displayName": name })))
}

async fn needs_human(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    auth: AgentAuth,
) -> Result<Json<Value>, ApiError> {
    let mut tx = begin(&state, &tenant).await?;
    let modules = tx.tenant_modules().await.map_err(|e| internal(&e))?;
    require_module(&modules, SelliumChat::KEY)?;
    let body: NeedsHumanBody = auth.call.json()?;
    let mut errors = Vec::new();
    let reason = bounded(
        &body.error_summary,
        MAX_SUMMARY_CHARS,
        "/errorSummary",
        &mut errors,
    );
    let key = bounded(
        &body.many_chat_id,
        MAX_KEY_CHARS,
        "/manyChatId",
        &mut errors,
    );
    let channel = channel_of(body.channel.as_deref(), &mut errors);
    optional_text(
        body.technical_details.as_ref(),
        MAX_DETAIL_CHARS,
        "/technicalDetails",
        &mut errors,
    );
    optional_text(
        body.last_client_message.as_ref(),
        MAX_DETAIL_CHARS,
        "/lastClientMessage",
        &mut errors,
    );
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    let conversation = named_conversation(&mut tx, &auth, channel, &key).await?;
    flag_needs_human(&mut tx, conversation.id, &reason).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(
        json!({ "id": conversation.id, "needsHumanIntervention": true }),
    ))
}
