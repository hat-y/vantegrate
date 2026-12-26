//! Who may call the routes of the assistant's flow: the turn pass Vantegrate sent it (one company,
//! one conversation, a few minutes) or, for the flows of before, the general provider token
//! ([`ProviderAuth`]).

use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{FromRequest, FromRequestParts, Request};
use axum::http::header;
use axum::http::request::Parts;
use chrono::Utc;
use uuid::Uuid;
use vantegrate_core_auth::turn_pass::{self, TurnPass};
use vantegrate_core_store::chat::ChatConversation;
use vantegrate_core_store::{TenantContext, TenantTx};

use crate::app::AppState;
use crate::error::{ApiError, code};
use crate::permission_sets::internal;
use crate::provider_auth::{ProviderAuth, read_body};

/// A new pass for a turn of `conversation`.
pub(crate) fn new_turn(tenant: &TenantContext, conversation: Uuid) -> TurnPass {
    TurnPass {
        tenant_id: tenant.id(),
        conversation_id: conversation,
        turn_id: vantegrate_core_store::new_id(),
        expires_at: u64::try_from(Utc::now().timestamp()).unwrap_or(0) + turn_pass::TTL_SECS,
        tester: None,
    }
}

/// The pass of a test of the real flow, run by `tester`: it has no conversation, so it only reads
/// the published configuration, previews and asks the model.
pub(crate) fn new_test_turn(tenant: &TenantContext, tester: Uuid) -> TurnPass {
    TurnPass {
        tester: Some(tester),
        ..new_turn(tenant, vantegrate_core_store::new_id())
    }
}

fn bearer(parts: &Parts) -> Option<&str> {
    parts
        .headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
        .map(str::trim)
}

fn refuse(reason: &'static str) -> ApiError {
    // Reason code only: never the pass.
    tracing::warn!(event = "agent.turn_pass.refused", reason);
    ApiError::provider_unauthorized()
}

/// The live pass of the request, for the company the request's address names.
fn pass_of(parts: &Parts, state: &AppState) -> Result<TurnPass, ApiError> {
    let token = bearer(parts).ok_or_else(|| refuse("MISSING_PASS"))?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(u64::MAX, |d| d.as_secs());
    let pass = turn_pass::verify(token, state.config.jwt_secret.expose(), now)
        .ok_or_else(|| refuse("INVALID_PASS"))?;
    match parts.extensions.get::<TenantContext>() {
        Some(tenant) if tenant.id() == pass.tenant_id => Ok(pass),
        _ => Err(refuse("OTHER_COMPANY")),
    }
}

/// A route that takes the turn pass and nothing else.
pub struct TurnOnly(pub TurnPass);

impl FromRequestParts<AppState> for TurnOnly {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        pass_of(parts, state).map(Self)
    }
}

/// A call of the flow: with a turn pass, or through the provider gate.
pub struct AgentAuth {
    pub call: ProviderAuth,
    /// The turn the caller is limited to; `None` for the general token.
    pub turn: Option<TurnPass>,
}

impl FromRequest<AppState> for AgentAuth {
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &AppState) -> Result<Self, Self::Rejection> {
        let max_body = state.config.limits.max_body_bytes;
        let (parts, body) = req.into_parts();
        if !bearer(&parts).is_some_and(|t| t.starts_with(turn_pass::PREFIX)) {
            let req = Request::from_parts(parts, body);
            let call = ProviderAuth::verify(req, &state.config.provider_gate, max_body).await?;
            return Ok(Self { call, turn: None });
        }
        let pass = pass_of(&parts, state)?;
        let body = read_body(body, max_body).await?;
        // With a pass the company says who acts: `X-Agent-Session-User` is not even read.
        Ok(Self {
            call: ProviderAuth {
                agent_user: None,
                body,
            },
            turn: Some(pass),
        })
    }
}

/// The 403 of a pass used on anything but its conversation.
pub(crate) fn other_conversation() -> ApiError {
    refused_write("OTHER_CONVERSATION");
    ApiError::forbidden("El permiso es de otra conversación.")
}

/// Reason code only: never the pass or what it carried.
pub(crate) fn refused_write(reason: &'static str) {
    tracing::warn!(event = "agent.write.refused", reason);
}

/// The conversation a pass may write for, its row locked until the caller commits: a test has
/// none (403), and one a person took over is written by nobody else (409).
pub(crate) async fn lock_for_write(
    tx: &mut TenantTx,
    pass: &TurnPass,
) -> Result<ChatConversation, ApiError> {
    if pass.tester.is_some() {
        refused_write("TEST_PASS");
        return Err(ApiError::forbidden(
            "El permiso de una prueba no puede crear ni cambiar nada.",
        ));
    }
    let conversation = tx
        .lock_chat_conversation(pass.conversation_id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(other_conversation)?;
    if conversation.is_human_in_the_loop {
        refused_write("CONVERSATION_NOT_WITH_ASSISTANT");
        return Err(not_with_assistant());
    }
    Ok(conversation)
}

/// [`lock_for_write`] for what creates a customer or an order, which asks two things more: the
/// contact is not blocked (Vantegrate calls nobody for a blocked one) and nobody closed the
/// conversation since the pass was issued. Whoever writes again in a closed one gets a new pass.
pub(crate) async fn lock_for_load(
    tx: &mut TenantTx,
    pass: &TurnPass,
) -> Result<ChatConversation, ApiError> {
    let conversation = lock_for_write(tx, pass).await?;
    if tx
        .chat_contact_is_blocked(&conversation.channel, &conversation.session_key)
        .await
        .map_err(|e| internal(&e))?
    {
        refused_write("CONTACT_BLOCKED");
        return Err(ApiError::conflict(
            code::CONTACT_BLOCKED,
            "El contacto está bloqueado.",
        ));
    }
    let issued = i64::try_from(pass.expires_at.saturating_sub(turn_pass::TTL_SECS)).unwrap_or(0);
    if conversation.is_closed
        && conversation
            .closed_at
            .is_none_or(|at| at.timestamp() >= issued)
    {
        refused_write("CLOSED_SINCE_THE_PASS");
        return Err(not_with_assistant());
    }
    Ok(conversation)
}

pub(crate) fn not_with_assistant() -> ApiError {
    ApiError::conflict(
        "CONVERSATION_NOT_WITH_ASSISTANT",
        "La conversación ya no la atiende el asistente.",
    )
}
