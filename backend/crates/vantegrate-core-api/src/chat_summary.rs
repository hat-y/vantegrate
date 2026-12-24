//! AI summary of a chat conversation (T65, S35, ADR-0001 D60). Port of braviktools-back
//! `src/modules/chat/console/summarize.ts`: `POST /api/chat/conversations/{id}/summarize` behind
//! the `sellium-chat` licence (403 `MODULE_NOT_LICENSED`, first) and the console read tool (TS
//! `chat:read`), the conversation's first 100 visible messages (client, bot, human; never
//! `system` lines) turned into the Spanish prompt of the TS file and sent to OpenRouter through
//! the outbound client with the configured model. The summary is NOT stored.
//!
//! Errors: 404 `CONVERSATION_NOT_FOUND` (unknown, foreign tenant or malformed id; checked before
//! the provider configuration), 503 `UPSTREAM_NOT_CONFIGURED`, 502 `UPSTREAM_ERROR` /
//! `UPSTREAM_MALFORMED`, 504 `UPSTREAM_TIMEOUT` (D42). The TS endpoint had no rate limit, so none
//! is added here (the capability and the licence gate it; one call costs one provider request).

use axum::Json;
use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use uuid::Uuid;
use vantegrate_core_outbound::{ChatCompletionRequest, ChatMessage, ChatRole};
use vantegrate_core_store::chat_summary::SummaryMessage;
use vantegrate_core_types::chat::{ChatSummaryDto, ChatSummaryUsageDto};

use crate::ai_ledger::{self, Spend};
use crate::app::AppState;
use crate::capability::RequireCapability;
use crate::chat_console::ensure_in_scope;
use crate::chat_console::{ChatRead, ChatSummarize};
use crate::error::{ApiError, code};
use crate::modules::ConsoleLicence;
use crate::permission_sets::{begin, internal};

/// TS `listMessagesService({ limit: 100 })`.
pub const MAX_SUMMARY_MESSAGES: i64 = 100;
/// TS `temperature: 0.2` and `maxTokens: 400`.
const TEMPERATURE: f64 = 0.2;
const MAX_TOKENS: u32 = 400;

/// `SYSTEM_PROMPT` of `summarize.ts:40-49`, verbatim.
pub const SYSTEM_PROMPT: &str = "Sos un asistente que resume conversaciones de chat entre un visitante y un agente de ventas.
El resumen debe:
- Empezar con un título corto (1 línea) sobre el tema de la conversación.
- Listar los pedidos o solicitudes concretas que el visitante mencionó.
- Mencionar el estado actual (pendiente / confirmado / escalado a humano).
- Si el visitante se identificó, incluir su nombre y teléfono.
- Si NO hay mensajes, devolver \"Sin mensajes en la conversación.\".

Respondé en español rioplatense, en texto plano (sin markdown, sin JSON, sin listas con guiones como bullets — solo párrafos cortos).
Máximo 600 caracteres.";

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/chat/conversations/{id}/summarize", post(summarize))
}

/// TS `listMessagesService` collapses adjacent messages with the same text and direction.
fn dedupe_adjacent(messages: Vec<SummaryMessage>) -> Vec<SummaryMessage> {
    let mut out: Vec<SummaryMessage> = Vec::with_capacity(messages.len());
    for m in messages {
        if out
            .last()
            .is_some_and(|p| p.text == m.text && p.is_inbound == m.is_inbound)
        {
            continue;
        }
        out.push(m);
    }
    out
}

/// `buildPrompt` (`summarize.ts:51-61`): `(sin mensajes)` when empty, else one `who: text` line
/// per message, `who` being the contact's display name (`Visitante` when none) for inbound
/// messages and `Agente` for every outgoing one (bot or operator).
pub fn build_prompt(messages: &[SummaryMessage]) -> String {
    if messages.is_empty() {
        return "(sin mensajes)".to_string();
    }
    messages
        .iter()
        .map(|m| {
            let who = if m.is_inbound {
                m.display_name.as_deref().unwrap_or("Visitante")
            } else {
                "Agente"
            };
            format!("{who}: {}", m.text)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// A token count as the integer the DTO carries; anything else (fractions, negatives) is unknown.
fn token_count(v: Option<f64>) -> Option<u32> {
    v.filter(|f| f.fract() == 0.0 && *f >= 0.0 && *f <= f64::from(u32::MAX))
        .map(|f| f as u32)
}

async fn summarize(
    State(state): State<AppState>,
    licence: ConsoleLicence,
    guard: RequireCapability<ChatRead>,
    _summarize: RequireCapability<ChatSummarize>,
    Path(raw_id): Path<String>,
) -> Result<Json<ChatSummaryDto>, ApiError> {
    let not_found = || {
        ApiError::new(
            StatusCode::NOT_FOUND,
            code::CONVERSATION_NOT_FOUND,
            "conversation not found",
        )
    };
    let id = Uuid::parse_str(&raw_id).map_err(|_| not_found())?;
    let (messages, openrouter) = {
        let mut tx = begin(&state, &guard.principal.tenant).await?;
        ensure_in_scope(&mut tx, &licence, id).await?;
        tx.find_chat_conversation(id)
            .await
            .map_err(|e| internal(&e))?
            .ok_or_else(not_found)?;
        crate::ai_usage::ensure_open(&mut tx, "sellium").await?;
        let messages = tx
            .list_chat_summary_messages(id, MAX_SUMMARY_MESSAGES)
            .await
            .map_err(|e| internal(&e))?;
        // The tenant's own OpenRouter credential when it has one, else the platform's (S12).
        let openrouter = crate::external_credentials::openrouter_for(&state, &mut tx).await?;
        (messages, openrouter)
        // The transaction ends here: the connection is not held during the provider call.
    };
    let prompt = build_prompt(&dedupe_adjacent(messages));
    let request = ChatCompletionRequest {
        model: None,
        messages: vec![
            ChatMessage {
                role: ChatRole::System,
                content: SYSTEM_PROMPT.to_string(),
            },
            ChatMessage {
                role: ChatRole::User,
                content: prompt,
            },
        ],
        temperature: Some(TEMPERATURE),
        max_tokens: Some(MAX_TOKENS),
    };
    let done = openrouter.client()?.complete(&request).await?;
    let spend = Spend::chat_summary(guard.principal.user.id).completion(&done);
    ai_ledger::record(&state.store, &guard.principal.tenant, &[spend]).await;
    Ok(Json(ChatSummaryDto {
        summary: done.content,
        model: done.model,
        usage: ChatSummaryUsageDto {
            prompt_tokens: token_count(done.prompt_tokens),
            completion_tokens: token_count(done.completion_tokens),
        },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(text: &str, inbound: bool, name: Option<&str>) -> SummaryMessage {
        SummaryMessage {
            text: text.to_string(),
            is_inbound: inbound,
            display_name: name.map(str::to_string),
        }
    }

    #[test]
    fn prompt_labels_the_visitor_by_name_and_every_reply_as_agent() {
        let prompt = build_prompt(&[
            m("hola", true, Some("Ana")),
            m("¿qué necesitás?", false, Some("Bot")),
            m("dos cajas", true, None),
        ]);
        assert_eq!(
            prompt,
            "Ana: hola\nAgente: ¿qué necesitás?\nVisitante: dos cajas"
        );
    }

    #[test]
    fn an_empty_conversation_has_the_ts_placeholder_prompt() {
        assert_eq!(build_prompt(&[]), "(sin mensajes)");
    }

    #[test]
    fn adjacent_repeats_collapse_only_with_the_same_direction() {
        let out = dedupe_adjacent(vec![
            m("hola", true, None),
            m("hola", true, None),
            m("hola", false, None),
            m("hola", true, None),
        ]);
        assert_eq!(out.len(), 3);
    }

    #[test]
    fn token_counts_are_whole_non_negative_numbers() {
        assert_eq!(token_count(Some(11.0)), Some(11));
        assert_eq!(token_count(Some(1.5)), None);
        assert_eq!(token_count(Some(-1.0)), None);
        assert_eq!(token_count(None), None);
    }
}
