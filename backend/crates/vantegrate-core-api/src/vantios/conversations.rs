//! Conversations for diagnosis (T29, S27, S28, S30).
//!
//! Admin side (`/api/v1/admin/vantios/conversations`, the licence AND the grant
//! `tool.vantios-conversations:execute`, read again inside the transaction that writes the audit
//! row): the list with filters, one conversation built turn by turn (question, context, tool calls
//! with arguments and a clipped result, answer, model, tokens, times, cost, error, pending action
//! and the author's thumb) and the plain-text export for an analysis agent. Opening one
//! conversation and exporting it each write a row to `setup_audit_trail` (who, which thread). The
//! list reads the grant again inside its transaction too, and a text search (`q`, which reads
//! other people's messages) writes one `search` row in that transaction (the query, the filters
//! used and how many conversations matched; never any message content). Plain browsing without
//! `q` is not audited: only what opens content (opening, export, text search) is.
//!
//! Author side (`PUT`/`DELETE /api/v1/ai/messages/:id/feedback`, behind [`VantiosUser`]): the
//! thumb up or down on an answer. Only the author of the conversation can write it; anyone else
//! gets 404, exactly like a message that does not exist.

use std::collections::HashMap;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{FromRequestParts, Path, Query, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::http::request::Parts;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Datelike, Duration, FixedOffset, NaiveDate, Timelike, Utc};
use serde_json::Value;
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::vantios::{buenos_aires_month_calendar, month_start, next_month_start};
use vantegrate_core_store::vantios_conversations::{
    ConversationBundle, ConversationQuery, ConversationSort, FeedbackRow,
};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::grants::{Action, ResourceType};
use vantegrate_core_types::vantios::{
    TOOL_CONVERSATIONS, VantiosConversationDayDto, VantiosConversationDetailDto,
    VantiosConversationListDto, VantiosConversationMonthAnswerDto, VantiosConversationMonthDto,
    VantiosConversationSummaryDto, VantiosConversationTotalsDetailDto,
    VantiosConversationTotalsDto, VantiosConversationTurnDto, VantiosFeedbackDto,
    VantiosFeedbackReason, VantiosFeedbackRequest, VantiosPendingStatus, VantiosRating,
    VantiosToolStatus, VantiosToolTraceDto, VantiosTurnActionDto, VantiosTurnContextDto,
    VantiosTurnToolCallDto,
};

use super::VantiosUser;
use super::redact::{HIDDEN, Reader};
use super::turn::{CANCELLED_MARKER, INTERRUPTED_MARKER};
use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::modules::{RequireModule, Vantios};
use crate::permission_sets::{begin, internal};

/// What the diagnosis shows for a question sent with files and no text (S9).
const FILES_ONLY_QUESTION: &str = "(Mensaje solo con archivos adjuntos)";

const SECTION: &str = "vantios";
const DEFAULT_PAGE_SIZE: i64 = 25;
const MAX_PAGE_SIZE: i64 = 100;
const MAX_COMMENT_CHARS: usize = 500;
const MAX_FILTER_CHARS: usize = 200;
/// The search text is clipped to this many characters in the audit row.
const AUDIT_QUERY_CHARS: usize = 200;
/// The first 400 characters of an answer go in the export (the full text is in the detail).
const EXPORT_ANSWER_CHARS: usize = 400;
/// Buenos Aires has no daylight saving time: a fixed UTC-3 offset is exact.
const BUENOS_AIRES_OFFSET_SECS: i32 = 3 * 3600;

/// Route guard: the `vantios` licence (403 `MODULE_NOT_LICENSED`), then the grant
/// `tool.vantios-conversations:execute` (403 `FORBIDDEN`), before any query or body.
pub struct VantiosConversationsAdmin {
    pub principal: Principal,
}

impl FromRequestParts<AppState> for VantiosConversationsAdmin {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let licensed = RequireModule::<Vantios>::from_request_parts(parts, state).await?;
        licensed
            .principal
            .require(ResourceType::Tool, TOOL_CONVERSATIONS, Action::Execute)?;
        Ok(Self {
            principal: licensed.principal,
        })
    }
}

/// The grant again, inside the transaction about to write the audit row: the extractor's answer
/// is from before the transaction began, and a revocation in between must not open anything.
async fn recheck_grant(tx: &mut TenantTx, actor: Uuid) -> Result<(), ApiError> {
    let caps = tx
        .effective_capabilities(actor)
        .await
        .map_err(|e| internal(&e))?;
    if caps.allows(ResourceType::Tool, TOOL_CONVERSATIONS, Action::Execute) {
        Ok(())
    } else {
        Err(ApiError::forbidden(format!(
            "missing capability tool.{TOOL_CONVERSATIONS}:execute"
        )))
    }
}

fn field(pointer: &str, detail: &str) -> FieldError {
    FieldError {
        pointer: pointer.into(),
        detail: detail.into(),
    }
}

fn flag(query: &HashMap<String, String>, key: &str, errors: &mut Vec<FieldError>) -> bool {
    match query.get(key).map(String::as_str) {
        None | Some("" | "false" | "0") => false,
        Some("true" | "1") => true,
        Some(_) => {
            errors.push(field(&format!("/{key}"), "Tiene que ser true o false."));
            false
        }
    }
}

fn date(
    query: &HashMap<String, String>,
    key: &str,
    errors: &mut Vec<FieldError>,
) -> Option<NaiveDate> {
    let raw = query.get(key).map(|s| s.trim()).filter(|s| !s.is_empty())?;
    match NaiveDate::parse_from_str(raw, "%Y-%m-%d") {
        Ok(d) => Some(d),
        Err(_) => {
            errors.push(field(&format!("/{key}"), "Usá el formato AAAA-MM-DD."));
            None
        }
    }
}

fn number(
    query: &HashMap<String, String>,
    key: &str,
    default: i64,
    range: std::ops::RangeInclusive<i64>,
    errors: &mut Vec<FieldError>,
) -> i64 {
    match query.get(key) {
        None => default,
        Some(raw) => match raw.parse::<i64>() {
            Ok(n) if range.contains(&n) => n,
            _ => {
                errors.push(field(
                    &format!("/{key}"),
                    &format!(
                        "Tiene que ser un número entre {} y {}.",
                        range.start(),
                        range.end()
                    ),
                ));
                default
            }
        },
    }
}

fn list_query(query: &HashMap<String, String>) -> Result<(ConversationQuery, u32, u32), ApiError> {
    let mut errors = Vec::new();
    let person = match query
        .get("persona")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        None => None,
        Some(raw) => match Uuid::parse_str(raw) {
            Ok(id) => Some(id),
            Err(_) => {
                errors.push(field("/persona", "Tiene que ser el id de una persona."));
                None
            }
        },
    };
    let from = date(query, "desde", &mut errors);
    let to = date(query, "hasta", &mut errors);
    if let (Some(a), Some(b)) = (from, to)
        && a > b
    {
        errors.push(field(
            "/hasta",
            "La fecha final no puede ser anterior a la inicial.",
        ));
    }
    let only_errors = flag(query, "con_error", &mut errors);
    let only_down = flag(query, "marcadas_negativo", &mut errors);
    let text = |key: &str, errors: &mut Vec<FieldError>| {
        let value = query.get(key).map(|s| s.trim()).filter(|s| !s.is_empty())?;
        if value.chars().count() > MAX_FILTER_CHARS {
            errors.push(field(
                &format!("/{key}"),
                &format!("Tiene como máximo {MAX_FILTER_CHARS} caracteres."),
            ));
            return None;
        }
        Some(value.to_string())
    };
    let app = text("app", &mut errors).map(|a| a.to_lowercase());
    let search = text("q", &mut errors);
    let sort = match query.get("orden").map(String::as_str) {
        None | Some("") => ConversationSort::Date,
        Some(raw) => ConversationSort::parse(raw).unwrap_or_else(|| {
            errors.push(field(
                "/orden",
                "Elegí fecha, persona, titulo, turnos, herramientas, costo, latencia o estado.",
            ));
            ConversationSort::Date
        }),
    };
    let descending = match query.get("dir").map(String::as_str) {
        None | Some("" | "desc") => true,
        Some("asc") => false,
        Some(_) => {
            errors.push(field("/dir", "Tiene que ser asc o desc."));
            true
        }
    };
    let page = number(query, "pagina", 1, 1..=100_000, &mut errors);
    let page_size = number(
        query,
        "por_pagina",
        DEFAULT_PAGE_SIZE,
        1..=MAX_PAGE_SIZE,
        &mut errors,
    );
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    Ok((
        ConversationQuery {
            person,
            from,
            to,
            app,
            only_errors,
            only_down,
            search,
            sort,
            descending,
            limit: page_size,
            offset: (page - 1) * page_size,
        },
        u32::try_from(page).unwrap_or(1),
        u32::try_from(page_size).unwrap_or(25),
    ))
}

fn non_negative_u32(n: i64) -> u32 {
    u32::try_from(n.max(0)).unwrap_or(u32::MAX)
}

/// `GET /conversations`.
pub(super) async fn list(
    State(state): State<AppState>,
    guard: VantiosConversationsAdmin,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<VantiosConversationListDto>, ApiError> {
    let (q, page, page_size) = list_query(&query)?;
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck_grant(&mut tx, actor).await?;
    let rows = tx
        .list_ai_conversations(&q)
        .await
        .map_err(|e| internal(&e))?;
    let totals = rows.first().map_or(
        VantiosConversationTotalsDto {
            conversations: 0,
            with_errors: 0,
            marked_down: 0,
            cost_micro_usd: 0,
            avg_latency_ms: None,
        },
        |r| VantiosConversationTotalsDto {
            conversations: non_negative_u32(r.t_rows),
            with_errors: non_negative_u32(r.t_errors),
            marked_down: non_negative_u32(r.t_down),
            cost_micro_usd: r.t_cost,
            avg_latency_ms: r.t_latency_ms.map(non_negative_u32),
        },
    );
    // A page past the end has no rows to carry the totals: ask again for the first row of it.
    let totals = if rows.is_empty() && q.offset > 0 {
        let first = ConversationQuery {
            limit: 1,
            offset: 0,
            ..q.clone()
        };
        let again = tx
            .list_ai_conversations(&first)
            .await
            .map_err(|e| internal(&e))?;
        again
            .first()
            .map_or(totals, |r| VantiosConversationTotalsDto {
                conversations: non_negative_u32(r.t_rows),
                with_errors: non_negative_u32(r.t_errors),
                marked_down: non_negative_u32(r.t_down),
                cost_micro_usd: r.t_cost,
                avg_latency_ms: r.t_latency_ms.map(non_negative_u32),
            })
    } else {
        totals
    };
    if let Some(text) = &q.search {
        let after = search_audit_after(&q, text, totals.conversations);
        tx.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "search",
            section: SECTION,
            target_type: "conversations",
            target_key: "list",
            before: None,
            after: Some(&after),
        })
        .await
        .map_err(|e| internal(&e))?;
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    let items = rows
        .into_iter()
        .map(|r| VantiosConversationSummaryDto {
            id: r.id.to_string(),
            person_id: r.user_id.to_string(),
            person_name: r.person,
            title: r.title,
            app_slug: r.app_slug,
            created_at: r.created_at.to_rfc3339(),
            updated_at: r.updated_at.to_rfc3339(),
            turns: non_negative_u32(r.turns),
            tool_calls: non_negative_u32(r.tools),
            tokens_in: r.tokens_in,
            tokens_out: r.tokens_out,
            cost_micro_usd: r.cost,
            avg_latency_ms: r.latency_ms.map(non_negative_u32),
            errors: non_negative_u32(r.errors),
            feedback_up: non_negative_u32(r.up),
            feedback_down: non_negative_u32(r.down),
        })
        .collect();
    Ok(Json(VantiosConversationListDto {
        items,
        totals,
        page,
        page_size,
    }))
}

/// `GET /conversations/month`: the figures of this month, without reading the list.
pub(super) async fn month(
    State(state): State<AppState>,
    guard: VantiosConversationsAdmin,
) -> Result<Json<VantiosConversationMonthAnswerDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck_grant(&mut tx, guard.principal.user.id).await?;
    let month = month_activity(&mut tx, Utc::now()).await?;
    Ok(Json(VantiosConversationMonthAnswerDto { month }))
}

/// Who wrote on each day of the Buenos Aires month of `now`; `None` when nobody did.
async fn month_activity(
    tx: &mut TenantTx,
    now: DateTime<Utc>,
) -> Result<Option<VantiosConversationMonthDto>, ApiError> {
    let rows = tx
        .ai_conversation_activity(month_start(now), next_month_start(now))
        .await
        .map_err(|e| internal(&e))?;
    let (mut conversations, mut marked_down, mut with_errors) = (0, 0, 0);
    let mut by_day = Vec::new();
    for row in rows {
        match row.day {
            Some(day) => by_day.push(VantiosConversationDayDto {
                day,
                conversations: non_negative_u32(row.conversations),
            }),
            None => {
                conversations = non_negative_u32(row.conversations);
                marked_down = non_negative_u32(row.marked_down);
                with_errors = non_negative_u32(row.with_errors);
            }
        }
    }
    let (first, today, days_in_month) = buenos_aires_month_calendar(now);
    Ok((conversations > 0).then_some(VantiosConversationMonthDto {
        month_start: first,
        today,
        days_in_month,
        conversations,
        marked_down,
        with_errors,
        by_day,
    }))
}

/// The `after` of a search audit row: the query (clipped), the filters that were set and the
/// number of conversations that matched. Never message content.
fn search_audit_after(q: &ConversationQuery, text: &str, matched: u32) -> Value {
    let mut filters = serde_json::Map::new();
    if let Some(p) = q.person {
        filters.insert("persona".into(), Value::String(p.to_string()));
    }
    if let Some(d) = q.from {
        filters.insert("desde".into(), Value::String(d.to_string()));
    }
    if let Some(d) = q.to {
        filters.insert("hasta".into(), Value::String(d.to_string()));
    }
    if let Some(a) = &q.app {
        filters.insert("app".into(), Value::String(a.clone()));
    }
    if q.only_errors {
        filters.insert("conError".into(), Value::Bool(true));
    }
    if q.only_down {
        filters.insert("marcadasNegativo".into(), Value::Bool(true));
    }
    serde_json::json!({
        "q": text.chars().take(AUDIT_QUERY_CHARS).collect::<String>(),
        "filters": filters,
        "resultCount": matched,
    })
}

/// What opening and exporting need besides the conversation.
struct Opened {
    detail: VantiosConversationDetailDto,
    tenant_name: String,
    profile_published_at: Option<DateTime<Utc>>,
}

/// Reads the conversation and writes the audit row (`action` is `read` or `export`) in the same
/// transaction, after the grant is read again. `None` when there is no such live conversation:
/// nothing is audited for an id that opens nothing.
async fn open_audited(
    state: &AppState,
    guard: &VantiosConversationsAdmin,
    id: Uuid,
    action: &str,
) -> Result<Opened, ApiError> {
    let actor = guard.principal.user.id;
    let mut tx = begin(state, &guard.principal.tenant).await?;
    recheck_grant(&mut tx, actor).await?;
    let bundle = tx
        .ai_conversation_bundle(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    let settings = tx.ai_settings().await.map_err(|e| internal(&e))?;
    let mut detail = assemble(&bundle, settings.retention_days);
    // The reviewer's own grants decide what of each proposal and result they see.
    let reader = Reader::load(&mut tx, &guard.principal).await?;
    for turn in &mut detail.turns {
        hide(&reader, turn);
    }
    let tenant_name = tx.tenant_name().await.map_err(|e| internal(&e))?;
    let latest_profile = detail
        .turns
        .iter()
        .rev()
        .find_map(|t| t.profile_version)
        .and_then(|v| i32::try_from(v).ok());
    let profile_published_at = match latest_profile {
        Some(v) => tx
            .ai_profile_version(v)
            .await
            .map_err(|e| internal(&e))?
            .and_then(|p| p.published_at),
        None => None,
    };
    let after = serde_json::json!({
        "threadId": detail.id,
        "ownerId": detail.person_id,
        "turns": detail.turns.len(),
    });
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action,
        section: SECTION,
        target_type: "conversation",
        target_key: &detail.id,
        before: None,
        after: Some(&after),
    })
    .await
    .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Opened {
        detail,
        tenant_name,
        profile_published_at,
    })
}

/// Replaces what the reader may not see of a turn: the calls that name it, their proposal and the
/// answer that may repeat it.
fn hide(reader: &Reader, turn: &mut VantiosConversationTurnDto) {
    let mut hidden = false;
    for call in &mut turn.tool_calls {
        let action = turn
            .pending_action
            .as_mut()
            .filter(|a| call.pending_action_id.as_ref() == Some(&a.id));
        let mut pieces = vec![call.summary.clone()];
        pieces.extend(call.arguments.as_ref().map(Value::to_string));
        pieces.extend(call.result.clone());
        if let Some(a) = &action {
            pieces.extend([a.summary.clone(), a.payload.to_string()]);
        }
        let pieces: Vec<&str> = pieces.iter().map(String::as_str).collect();
        if !reader.hides(&call.tool, &pieces) {
            continue;
        }
        hidden = true;
        call.summary = HIDDEN.into();
        call.arguments = call
            .arguments
            .as_ref()
            .map(|_| Value::String(HIDDEN.into()));
        call.result = call.result.as_ref().map(|_| HIDDEN.into());
        if let Some(a) = action {
            a.summary = HIDDEN.into();
            a.payload = serde_json::json!({"hidden": true});
        }
    }
    if hidden {
        turn.answer = turn.answer.as_ref().map(|_| HIDDEN.into());
    }
}

/// `GET /conversations/:id`. Audited as `read`.
pub(super) async fn detail(
    State(state): State<AppState>,
    guard: VantiosConversationsAdmin,
    Path(id): Path<Uuid>,
) -> Result<Json<VantiosConversationDetailDto>, ApiError> {
    Ok(Json(open_audited(&state, &guard, id, "read").await?.detail))
}

/// `GET /conversations/:id/export`: `text/plain` for an analysis agent. Audited as `export`.
pub(super) async fn export(
    State(state): State<AppState>,
    guard: VantiosConversationsAdmin,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let opened = open_audited(&state, &guard, id, "export").await?;
    let text = render_export(
        &opened.detail,
        &ExportContext {
            tenant_name: opened.tenant_name,
            profile_published_at: opened.profile_published_at,
        },
    );
    let mut response = text.into_response();
    let headers = response.headers_mut();
    headers.insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

// ---- Assembling the turns --------------------------------------------------------------------

fn str_of<'a>(payload: &'a Value, key: &str) -> Option<&'a str> {
    payload.get(key).and_then(Value::as_str)
}

fn u32_of(payload: &Value, key: &str) -> Option<u32> {
    payload
        .get(key)
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
}

fn millis_between(from: DateTime<Utc>, to: DateTime<Utc>) -> u32 {
    u32::try_from((to - from).num_milliseconds().max(0)).unwrap_or(u32::MAX)
}

pub(super) fn feedback_dto(row: &FeedbackRow) -> Option<VantiosFeedbackDto> {
    let rating = match row.rating.as_str() {
        "up" => VantiosRating::Up,
        "down" => VantiosRating::Down,
        _ => return None,
    };
    Some(VantiosFeedbackDto {
        message_id: row.message_id.to_string(),
        rating,
        reason: row.reason.as_deref().and_then(VantiosFeedbackReason::parse),
        comment: row.comment.clone(),
        updated_at: row.updated_at.to_rfc3339(),
    })
}

fn pending_status(raw: &str) -> VantiosPendingStatus {
    match raw {
        "confirmed" => VantiosPendingStatus::Confirmed,
        "rejected" => VantiosPendingStatus::Rejected,
        "expired" => VantiosPendingStatus::Expired,
        _ => VantiosPendingStatus::Pending,
    }
}

fn is_partial(content: &str) -> bool {
    let c = content.trim_end();
    c.ends_with(CANCELLED_MARKER) || c.ends_with(INTERRUPTED_MARKER)
}

/// Builds the turns of a conversation from what is stored. A turn starts at a user message; the
/// run that answered it is the latest run whose first event falls between that message and the
/// next user message. Turns stored before migration 0055 have no context, arguments or results
/// (those fields are `null`); everything else is rebuilt from their events and the ledger.
pub(super) fn assemble(
    b: &ConversationBundle,
    retention_days: i32,
) -> VantiosConversationDetailDto {
    let users: Vec<usize> = b
        .messages
        .iter()
        .enumerate()
        .filter(|(_, m)| m.role == "user")
        .map(|(i, _)| i)
        .collect();
    let mut turns = Vec::with_capacity(users.len());
    for (n, &ui) in users.iter().enumerate() {
        let question = &b.messages[ui];
        let end_idx = users.get(n + 1).copied().unwrap_or(b.messages.len());
        let window_end = users.get(n + 1).map(|&i| b.messages[i].created_at);
        let answer = b.messages[ui + 1..end_idx]
            .iter()
            .find(|m| m.role == "assistant");
        let run = b
            .run_starts
            .iter()
            .filter(|(_, at)| *at >= question.created_at && window_end.is_none_or(|end| *at < end))
            .map(|(id, at)| (*id, *at))
            .next_back();
        turns.push(build_turn(b, n, question, answer, run));
    }
    let mut totals = VantiosConversationTotalsDetailDto {
        tokens_in: 0,
        tokens_out: 0,
        cost_micro_usd: 0,
        total_ms: 0,
        errors: 0,
        feedback_up: 0,
        feedback_down: 0,
    };
    for t in &turns {
        totals.tokens_in += t.tokens_in;
        totals.tokens_out += t.tokens_out;
        totals.cost_micro_usd += t.cost_micro_usd;
        totals.total_ms += i64::from(t.total_ms.unwrap_or(0));
        if t.error_code.as_deref().is_some_and(|c| c != "cancelled") {
            totals.errors += 1;
        }
        match t.feedback.as_ref().map(|f| f.rating) {
            Some(VantiosRating::Up) => totals.feedback_up += 1,
            Some(VantiosRating::Down) => totals.feedback_down += 1,
            None => {}
        }
    }
    VantiosConversationDetailDto {
        id: b.head.id.to_string(),
        person_id: b.head.user_id.to_string(),
        person_name: b.head.person.clone(),
        person_role: b.head.role_label.clone(),
        title: b.head.title.clone(),
        app_slug: b.head.app_slug.clone(),
        created_at: b.head.created_at.to_rfc3339(),
        updated_at: b.head.updated_at.to_rfc3339(),
        deletes_at: (b.head.updated_at + Duration::days(i64::from(retention_days))).to_rfc3339(),
        totals,
        turns,
    }
}

fn build_turn(
    b: &ConversationBundle,
    index: usize,
    question: &vantegrate_core_store::vantios::AiMessage,
    answer: Option<&vantegrate_core_store::vantios::AiMessage>,
    run: Option<(Uuid, DateTime<Utc>)>,
) -> VantiosConversationTurnDto {
    let run_id = run.map(|(id, _)| id);
    let events: Vec<_> = b
        .events
        .iter()
        .filter(|e| Some(e.run_id) == run_id)
        .collect();
    let context = run_id.and_then(|id| b.contexts.iter().find(|c| c.run_id == id));

    let mut calls: Vec<VantiosTurnToolCallDto> = Vec::new();
    let mut finished: Option<&Value> = None;
    let mut errored: Option<&Value> = None;
    let mut pending_id: Option<Uuid> = None;
    for e in &events {
        match e.event.as_str() {
            "TOOL_CALL_START" => {
                let call_id = str_of(&e.payload, "call_id")
                    .unwrap_or_default()
                    .to_string();
                let details = run_id.and_then(|id| {
                    b.tool_calls
                        .iter()
                        .find(|c| c.run_id == id && c.call_id == call_id)
                });
                calls.push(VantiosTurnToolCallDto {
                    call_id,
                    tool: str_of(&e.payload, "tool").unwrap_or_default().to_string(),
                    label: str_of(&e.payload, "label").unwrap_or_default().to_string(),
                    status: VantiosToolStatus::Ok,
                    duration_ms: 0,
                    summary: String::new(),
                    arguments: details.map(|d| d.arguments.clone()),
                    result: details.map(|d| d.result.clone()),
                    result_truncated: details.is_some_and(|d| d.result_truncated),
                    pending_action_id: None,
                });
            }
            "TOOL_CALL_RESULT" => {
                let call_id = str_of(&e.payload, "call_id").unwrap_or_default();
                if let Some(c) = calls.iter_mut().rev().find(|c| c.call_id == call_id) {
                    c.status = if str_of(&e.payload, "status") == Some("error") {
                        VantiosToolStatus::Error
                    } else {
                        VantiosToolStatus::Ok
                    };
                    c.duration_ms = u32_of(&e.payload, "duration_ms").unwrap_or(0);
                    c.summary = str_of(&e.payload, "summary")
                        .unwrap_or_default()
                        .to_string();
                }
            }
            "ACTION_CONFIRM_REQUIRED" => {
                let id =
                    str_of(&e.payload, "pending_action_id").and_then(|s| Uuid::parse_str(s).ok());
                if let (Some(id), Some(call)) = (id, calls.last_mut()) {
                    call.pending_action_id = Some(id.to_string());
                    pending_id = Some(id);
                }
            }
            "RUN_FINISHED" => finished = Some(&e.payload),
            "RUN_ERROR" => errored = Some(&e.payload),
            _ => {}
        }
    }
    // A turn without events keeps what the answer's trace says (turns older than the event log).
    if calls.is_empty()
        && let Some(a) = answer
    {
        let trace: Vec<VantiosToolTraceDto> =
            serde_json::from_value(a.tool_trace.clone()).unwrap_or_default();
        calls = trace
            .into_iter()
            .map(|t| VantiosTurnToolCallDto {
                call_id: t.call_id,
                tool: t.tool,
                label: t.label,
                status: t.status,
                duration_ms: t.duration_ms,
                summary: t.summary,
                arguments: None,
                result: None,
                result_truncated: false,
                pending_action_id: None,
            })
            .collect();
    }

    let ledger: Vec<_> = b
        .ledger
        .iter()
        .filter(|l| Some(l.run_id) == run_id)
        .collect();
    let model = finished
        .and_then(|p| str_of(p, "model"))
        .map(str::to_string)
        .or_else(|| ledger.last().map(|l| l.model.clone()));
    let total_ms = finished.and_then(|p| u32_of(p, "latency_ms")).or_else(|| {
        let first = run?.1;
        events.last().map(|e| millis_between(first, e.created_at))
    });
    let pending_action = pending_id
        .and_then(|id| b.pending.iter().find(|p| p.id == id))
        .map(|p| {
            let decided = matches!(p.status.as_str(), "confirmed" | "rejected");
            VantiosTurnActionDto {
                id: p.id.to_string(),
                tool: p.tool_name.clone(),
                title: p.title.clone(),
                summary: p.summary.clone(),
                status: pending_status(&p.status),
                proposed_at: p.created_at.to_rfc3339(),
                decided_at: p.decided_at.map(|d| d.to_rfc3339()),
                wait_ms: p.decided_at.map(|d| millis_between(p.created_at, d)),
                decided_by: decided.then(|| b.owner_name.clone()),
                payload: p.payload.clone(),
            }
        });
    let feedback = answer
        .and_then(|a| b.feedback.iter().find(|f| f.message_id == a.id))
        .and_then(feedback_dto);
    let app_label = context
        .and_then(|c| c.app_label.clone())
        .or_else(|| b.head.app_slug.clone());
    VantiosConversationTurnDto {
        n: u32::try_from(index + 1).unwrap_or(u32::MAX),
        asked_at: question.created_at.to_rfc3339(),
        question_message_id: question.id.to_string(),
        // A files-only message (S9) stores empty text: say so instead of an empty question.
        question: if question.content.trim().is_empty() {
            FILES_ONLY_QUESTION.to_string()
        } else {
            question.content.clone()
        },
        context: VantiosTurnContextDto {
            app: app_label,
            tab: context.and_then(|c| c.tab_label.clone()),
            record: context.and_then(|c| c.record_id.clone()),
        },
        tool_calls: calls,
        answer_message_id: answer.map(|a| a.id.to_string()),
        answer: answer.map(|a| a.content.clone()),
        partial: answer.is_some_and(|a| is_partial(&a.content)),
        model,
        tokens_in: ledger.iter().map(|l| l.tokens_in).sum(),
        tokens_out: ledger.iter().map(|l| l.tokens_out).sum(),
        ttft_ms: finished.and_then(|p| u32_of(p, "ttft_ms")),
        total_ms,
        cost_micro_usd: ledger.iter().map(|l| l.cost_micro_usd).sum(),
        error_code: errored.and_then(|p| str_of(p, "code")).map(str::to_string),
        error_message: errored
            .and_then(|p| str_of(p, "message"))
            .map(str::to_string),
        core_version: context.map(|c| c.core_version.clone()),
        profile_version: context
            .and_then(|c| c.profile_version)
            .and_then(|v| u32::try_from(v).ok()),
        pending_action,
        feedback,
    }
}

// ---- Export ------------------------------------------------------------------------------------

/// What the export needs besides the conversation itself.
pub(super) struct ExportContext {
    pub tenant_name: String,
    pub profile_published_at: Option<DateTime<Utc>>,
}

fn buenos_aires(at: DateTime<Utc>) -> DateTime<FixedOffset> {
    at.with_timezone(&FixedOffset::west_opt(BUENOS_AIRES_OFFSET_SECS).expect("valid offset"))
}

fn parse_time(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|d| d.with_timezone(&Utc))
}

const DAYS: [&str; 7] = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const MONTHS: [&str; 12] = [
    "ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic",
];

/// `jue 10 dic 2026`.
fn day_label(at: &DateTime<FixedOffset>) -> String {
    format!(
        "{} {} {} {}",
        DAYS[at.weekday().num_days_from_sunday() as usize],
        at.day(),
        MONTHS[at.month0() as usize],
        at.year()
    )
}

fn clock(at: &DateTime<FixedOffset>) -> String {
    format!("{:02}:{:02}", at.hour(), at.minute())
}

/// `1234567` -> `1.234.567` (es-AR).
fn thousands(n: i64) -> String {
    let digits = n.unsigned_abs().to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push('.');
        }
        out.push(c);
    }
    if n < 0 { format!("-{out}") } else { out }
}

/// `US$ 0,0214` from micro-USD, rounded to four decimals with integer arithmetic.
fn usd(micro: i64) -> String {
    let ten_thousandths = (micro.max(0) + 50) / 100;
    format!(
        "US$ {},{:04}",
        thousands(ten_thousandths / 10_000),
        ten_thousandths % 10_000
    )
}

/// `1,1 s` from milliseconds.
fn seconds(ms: u32) -> String {
    let tenths = (u64::from(ms) + 50) / 100;
    format!("{},{} s", tenths / 10, tenths % 10)
}

/// The answer as one plain line: no markdown marks, list items as `·`, whitespace collapsed.
fn plain(markdown: &str) -> String {
    let marked = markdown
        .replace("**", "")
        .replace(['`', '\u{258C}'], "")
        .replace("\n- ", "\n· ");
    marked.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let head: String = text.chars().take(max - 1).collect();
    format!("{}…", head.trim_end())
}

/// The conversation as structured text for an analysis agent (artboard 05, S30): a header with
/// the identity, dates, prompt layers and totals, then one section per turn.
pub(super) fn render_export(d: &VantiosConversationDetailDto, ctx: &ExportContext) -> String {
    let mut out: Vec<String> = Vec::new();
    let created = parse_time(&d.created_at).map(buenos_aires);
    let updated = parse_time(&d.updated_at).map(buenos_aires);
    let deletes = parse_time(&d.deletes_at).map(buenos_aires);
    out.push("CONVERSACIÓN DE VANTIOS PARA ANALIZAR".into());
    out.push(format!("Conversación: {}", d.id));
    out.push(format!("Cliente (tenant): {}", ctx.tenant_name));
    out.push(match &d.person_role {
        Some(role) => format!("Persona: {} · {role}", d.person_name),
        None => format!("Persona: {}", d.person_name),
    });
    if let (Some(c), Some(u), Some(x)) = (created, updated, deletes) {
        let same_day = c.date_naive() == u.date_naive();
        let end = if same_day {
            clock(&u)
        } else {
            format!("{}, {}", day_label(&u), clock(&u))
        };
        out.push(format!(
            "Fechas: {}, {} a {end} · se borra el {} {} {}",
            day_label(&c),
            clock(&c),
            x.day(),
            MONTHS[x.month0() as usize],
            x.year()
        ));
    }
    let core = d.turns.iter().rev().find_map(|t| t.core_version.clone());
    let profile = d.turns.iter().rev().find_map(|t| t.profile_version);
    let mut apps: Vec<&str> = Vec::new();
    for app in d.turns.iter().filter_map(|t| t.context.app.as_deref()) {
        if !apps.contains(&app) {
            apps.push(app);
        }
    }
    let core_part = core.map_or_else(
        || "Núcleo: sin dato".to_string(),
        |v| format!("Núcleo: v{v}"),
    );
    let profile_part = match profile {
        Some(v) => match ctx.profile_published_at {
            Some(at) => {
                let at = buenos_aires(at);
                format!(
                    "Perfil del cliente: v{v} (publicado el {} {})",
                    at.day(),
                    MONTHS[at.month0() as usize]
                )
            }
            None => format!("Perfil del cliente: v{v}"),
        },
        None => "Perfil del cliente: sin perfil publicado".to_string(),
    };
    let bases = if apps.is_empty() {
        "sin dato".to_string()
    } else {
        apps.join(", ")
    };
    out.push(format!("{core_part} · {profile_part} · Bases: {bases}"));
    out.push(format!(
        "Totales: {} turnos · {}/{} tokens · costo {}",
        d.turns.len(),
        thousands(d.totals.tokens_in),
        thousands(d.totals.tokens_out),
        usd(d.totals.cost_micro_usd)
    ));
    for t in &d.turns {
        out.push(String::new());
        let at = parse_time(&t.asked_at).map(|x| clock(&buenos_aires(x)));
        let mut head = format!("Turno {} · {}", t.n, d.person_name);
        if let Some(app) = &t.context.app {
            head.push_str(&format!(" · {app}"));
            if let Some(tab) = &t.context.tab {
                head.push_str(&format!(" › {tab}"));
                if let Some(record) = &t.context.record {
                    head.push_str(&format!(" › {record}"));
                }
            }
        }
        if let Some(at) = at {
            head.push_str(&format!(" · {at}"));
        }
        out.push(head);
        out.push(format!("Pregunta: \"{}\"", t.question));
        for call in &t.tool_calls {
            out.push(tool_line(call, t.pending_action.as_ref()));
        }
        if let Some(answer) = &t.answer {
            let text = cut(&plain(answer), EXPORT_ANSWER_CHARS);
            let partial = if t.partial {
                " (parcial, se cortó)"
            } else {
                ""
            };
            out.push(format!("Respuesta: \"{text}\"{partial}"));
        }
        out.push(model_line(t));
        if let Some(code) = &t.error_code {
            out.push(format!("Error: {code}"));
        }
        if let Some(f) = &t.feedback {
            let thumb = if f.rating == VantiosRating::Up {
                "👍"
            } else {
                "👎"
            };
            let comment = f
                .comment
                .as_deref()
                .map_or_else(|| " (sin comentario)".to_string(), |c| format!(" \"{c}\""));
            let reason = f
                .reason
                .map_or_else(String::new, |r| format!(" [{}]", r.label()));
            out.push(format!("Valoración: {thumb}{comment}{reason}"));
        }
    }
    out.join("\n")
}

fn tool_line(call: &VantiosTurnToolCallDto, action: Option<&VantiosTurnActionDto>) -> String {
    let args = call
        .arguments
        .as_ref()
        .map_or_else(String::new, |a| format!(" {a}"));
    let outcome = match (&call.pending_action_id, action) {
        (Some(id), Some(a)) if *id == a.id => {
            let when = a
                .decided_at
                .as_deref()
                .and_then(parse_time)
                .map(|t| {
                    let t = buenos_aires(t);
                    format!("{:02}:{:02}:{:02}", t.hour(), t.minute(), t.second())
                })
                .unwrap_or_default();
            let wait = a.wait_ms.map(|ms| format!(" ({} después)", seconds(ms)));
            let who = a.decided_by.clone().unwrap_or_default();
            let decision = match a.status {
                VantiosPendingStatus::Confirmed => format!(
                    "; la confirmó {who} a las {when}{}; ejecutada: confirmed",
                    wait.unwrap_or_default()
                ),
                VantiosPendingStatus::Rejected => format!(
                    "; la rechazó {who} a las {when}{}",
                    wait.unwrap_or_default()
                ),
                VantiosPendingStatus::Expired => "; venció sin confirmar".to_string(),
                VantiosPendingStatus::Pending => "; sin confirmar".to_string(),
            };
            format!("propuesta de acción{decision}")
        }
        _ if call.status == VantiosToolStatus::Error => format!("error: {}", call.summary),
        _ => call.summary.clone(),
    };
    format!("Herramientas: {}{args} → {outcome}", call.tool)
}

fn model_line(t: &VantiosConversationTurnDto) -> String {
    let Some(model) = &t.model else {
        return "Modelo: sin respuesta del modelo".to_string();
    };
    let mut line = format!("Modelo: {model} · {}/{} tokens", t.tokens_in, t.tokens_out);
    if let Some(ms) = t.ttft_ms {
        line.push_str(&format!(" · primer token {}", seconds(ms)));
    }
    if let Some(ms) = t.total_ms {
        line.push_str(&format!(" · total {}", seconds(ms)));
    }
    line.push_str(&format!(" · costo {}", usd(t.cost_micro_usd)));
    line
}

// ---- Feedback of the author (S28) ---------------------------------------------------------------

fn feedback_errors(req: &VantiosFeedbackRequest) -> (Vec<FieldError>, Option<String>) {
    let mut errors = Vec::new();
    let comment = req
        .comment
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty())
        .map(str::to_string);
    if req.rating == VantiosRating::Up && (req.reason.is_some() || comment.is_some()) {
        errors.push(field(
            "/reason",
            "El motivo y el comentario van solo con 👎.",
        ));
    }
    if comment
        .as_deref()
        .is_some_and(|c| c.chars().count() > MAX_COMMENT_CHARS)
    {
        errors.push(field(
            "/comment",
            &format!("El comentario tiene como máximo {MAX_COMMENT_CHARS} caracteres."),
        ));
    }
    (errors, comment)
}

/// `PUT /api/v1/ai/messages/:id/feedback`: marks the author's own answer (replaces an earlier mark).
pub(super) async fn put_feedback(
    State(state): State<AppState>,
    guard: VantiosUser,
    Path(message_id): Path<Uuid>,
    body: Bytes,
) -> Result<Json<VantiosFeedbackDto>, ApiError> {
    let req: VantiosFeedbackRequest = parse_json(&body)?;
    let (errors, comment) = feedback_errors(&req);
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    let user = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let target = tx
        .find_ai_feedback_target(message_id, user)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    let rating = match req.rating {
        VantiosRating::Up => "up",
        VantiosRating::Down => "down",
    };
    let row = tx
        .upsert_ai_feedback(
            target.thread_id,
            message_id,
            user,
            rating,
            req.reason.map(VantiosFeedbackReason::as_str),
            comment.as_deref(),
        )
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    feedback_dto(&row).map(Json).ok_or_else(|| {
        ApiError::internal(&std::io::Error::other(
            "stored feedback has an unknown rating",
        ))
    })
}

/// `DELETE /api/v1/ai/messages/:id/feedback`: withdraws the author's mark (204 also when there was none).
pub(super) async fn delete_feedback(
    State(state): State<AppState>,
    guard: VantiosUser,
    Path(message_id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    let user = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    tx.find_ai_feedback_target(message_id, user)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    tx.delete_ai_feedback(message_id, user)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use vantegrate_core_store::vantios::AiMessage;
    use vantegrate_core_store::vantios_conversations::{
        ConversationHead, LedgerRow, PendingRow, RunContextRow, RunEventRow, ToolCallRow,
    };

    fn at(h: u32, m: u32, s: u32) -> DateTime<Utc> {
        // 2026-12-10 in UTC; Buenos Aires is three hours behind.
        chrono::TimeZone::with_ymd_and_hms(&Utc, 2026, 12, 10, h, m, s).unwrap()
    }

    fn msg(id: u128, role: &str, content: &str, when: DateTime<Utc>) -> AiMessage {
        AiMessage {
            id: Uuid::from_u128(id),
            role: role.into(),
            content: content.into(),
            tool_trace: json!([]),
            created_at: when,
            voice_seconds: None,
            visual_reports: json!([]),
        }
    }

    fn event(run: u128, seq: i32, name: &str, payload: Value, when: DateTime<Utc>) -> RunEventRow {
        RunEventRow {
            run_id: Uuid::from_u128(run),
            seq,
            event: name.into(),
            payload,
            created_at: when,
        }
    }

    fn bundle() -> ConversationBundle {
        let owner = Uuid::from_u128(7);
        let run1 = Uuid::from_u128(101);
        let run2 = Uuid::from_u128(102);
        let action = Uuid::from_u128(900);
        ConversationBundle {
            head: ConversationHead {
                id: Uuid::from_u128(1),
                user_id: owner,
                person: "Marcela Ibáñez".into(),
                role_label: Some("Administración y compras".into()),
                title: Some("Facturas".into()),
                app_slug: Some("arconte".into()),
                created_at: at(19, 42, 0),
                updated_at: at(19, 58, 0),
            },
            owner_name: "Marcela Ibáñez".into(),
            messages: vec![
                msg(10, "user", "¿Cómo cerró noviembre?", at(19, 42, 0)),
                msg(
                    11,
                    "assistant",
                    "Noviembre cerró con **53 facturas**:\n- **38 aprobadas**",
                    at(19, 42, 3),
                ),
                msg(12, "user", "Confirmame el pedido PED-2041", at(19, 48, 0)),
                msg(13, "assistant", "Parcial\n\n[interrumpido]", at(19, 48, 30)),
            ],
            run_starts: vec![(run1, at(19, 42, 1)), (run2, at(19, 48, 1))],
            events: vec![
                event(
                    101,
                    1,
                    "TOOL_CALL_START",
                    json!({"call_id":"tc_1","tool":"arconte.insights","label":"Calculando resumen"}),
                    at(19, 42, 1),
                ),
                event(
                    101,
                    2,
                    "TOOL_CALL_RESULT",
                    json!({"call_id":"tc_1","status":"ok","duration_ms":520,"summary":"53 facturas"}),
                    at(19, 42, 2),
                ),
                event(
                    101,
                    3,
                    "RUN_FINISHED",
                    json!({"message_id":"m","model":"openai/gpt-6-luna","latency_ms":3000,"ttft_ms":1100}),
                    at(19, 42, 3),
                ),
                event(
                    102,
                    1,
                    "TOOL_CALL_START",
                    json!({"call_id":"tc_1","tool":"orders.confirm","label":"Confirmar pedido"}),
                    at(19, 48, 1),
                ),
                event(
                    102,
                    2,
                    "TOOL_CALL_RESULT",
                    json!({"call_id":"tc_1","status":"ok","duration_ms":200,"summary":"Pedido PED-2041"}),
                    at(19, 48, 2),
                ),
                event(
                    102,
                    3,
                    "ACTION_CONFIRM_REQUIRED",
                    json!({"pending_action_id": action.to_string(),"tool":"orders.confirm","title":"t","summary":"s"}),
                    at(19, 48, 2),
                ),
                event(
                    102,
                    4,
                    "RUN_ERROR",
                    json!({"code":"timeout","message":"VantiOS tardó demasiado en responder. Probá de nuevo.","retryable":true}),
                    at(19, 48, 31),
                ),
            ],
            contexts: vec![
                RunContextRow {
                    run_id: run1,
                    app_label: Some("Arconte".into()),
                    tab_label: Some("Facturas".into()),
                    record_id: None,
                    core_version: "1.4".into(),
                    profile_version: Some(7),
                },
                RunContextRow {
                    run_id: run2,
                    app_label: Some("Sellium".into()),
                    tab_label: Some("Pedidos".into()),
                    record_id: Some("PED-2041".into()),
                    core_version: "1.4".into(),
                    profile_version: Some(7),
                },
            ],
            tool_calls: vec![ToolCallRow {
                run_id: run1,
                call_id: "tc_1".into(),
                tool: "arconte.insights".into(),
                arguments: json!({"period":"2026-11"}),
                result: "{\"total\":53}".into(),
                result_truncated: false,
            }],
            ledger: vec![
                LedgerRow {
                    run_id: run1,
                    model: "openai/gpt-6-luna".into(),
                    tokens_in: 3000,
                    tokens_out: 100,
                    cost_micro_usd: 350,
                },
                LedgerRow {
                    run_id: run1,
                    model: "openai/gpt-6-luna".into(),
                    tokens_in: 120,
                    tokens_out: 114,
                    cost_micro_usd: 69,
                },
            ],
            pending: vec![PendingRow {
                id: action,
                tool_name: "orders.confirm".into(),
                title: "¿Confirmo el pedido PED-2041?".into(),
                summary: "s".into(),
                status: "confirmed".into(),
                payload: json!({"id":"x"}),
                created_at: at(19, 48, 11),
                decided_at: Some(at(19, 48, 25)),
            }],
            feedback: vec![vantegrate_core_store::vantios_conversations::FeedbackRow {
                message_id: Uuid::from_u128(11),
                rating: "down".into(),
                reason: Some("wrong_data".into()),
                comment: Some("Tenía 38 aprobadas".into()),
                updated_at: at(19, 45, 0),
            }],
        }
    }

    #[test]
    fn turns_are_built_from_the_stored_events_ledger_context_and_feedback() {
        let d = assemble(&bundle(), 180);
        assert_eq!(d.turns.len(), 2);
        let t1 = &d.turns[0];
        assert_eq!(t1.question, "¿Cómo cerró noviembre?");
        assert_eq!(t1.context.app.as_deref(), Some("Arconte"));
        assert_eq!(t1.context.tab.as_deref(), Some("Facturas"));
        assert_eq!(t1.tool_calls.len(), 1);
        let call = &t1.tool_calls[0];
        assert_eq!(call.tool, "arconte.insights");
        assert_eq!(call.duration_ms, 520);
        assert_eq!(call.arguments, Some(json!({"period":"2026-11"})));
        assert_eq!(call.result.as_deref(), Some("{\"total\":53}"));
        assert_eq!(t1.model.as_deref(), Some("openai/gpt-6-luna"));
        assert_eq!(
            (t1.tokens_in, t1.tokens_out, t1.cost_micro_usd),
            (3120, 214, 419)
        );
        assert_eq!((t1.ttft_ms, t1.total_ms), (Some(1100), Some(3000)));
        assert_eq!(t1.core_version.as_deref(), Some("1.4"));
        assert_eq!(t1.profile_version, Some(7));
        assert!(!t1.partial && t1.error_code.is_none());
        let f = t1.feedback.as_ref().expect("the thumb is on the answer");
        assert_eq!(f.rating, VantiosRating::Down);
        assert_eq!(f.reason, Some(VantiosFeedbackReason::WrongData));

        let t2 = &d.turns[1];
        assert!(t2.partial, "an answer ending in the marker is partial");
        assert_eq!(t2.error_code.as_deref(), Some("timeout"));
        assert_eq!(
            t2.total_ms,
            Some(30_000),
            "no RUN_FINISHED: first to last event"
        );
        let action = t2.pending_action.as_ref().expect("the proposal");
        assert_eq!(action.status, VantiosPendingStatus::Confirmed);
        assert_eq!(action.wait_ms, Some(14_000));
        assert_eq!(action.decided_by.as_deref(), Some("Marcela Ibáñez"));
        assert_eq!(
            t2.tool_calls[0].pending_action_id.as_deref(),
            Some(action.id.as_str())
        );

        assert_eq!(d.totals.errors, 1);
        assert_eq!(d.totals.feedback_down, 1);
        assert_eq!(d.totals.tokens_in, 3120);
        assert_eq!(
            d.deletes_at,
            (at(19, 58, 0) + Duration::days(180)).to_rfc3339()
        );
    }

    #[test]
    fn a_turn_stored_before_the_event_log_keeps_the_trace_of_its_answer() {
        let mut b = bundle();
        b.events.clear();
        b.run_starts.clear();
        b.contexts.clear();
        b.tool_calls.clear();
        b.ledger.clear();
        b.messages[1].tool_trace = json!([{"callId":"tc_9","tool":"arconte.list_docs","label":"Buscando","status":"ok","durationMs":300,"summary":"0 documentos"}]);
        let d = assemble(&b, 90);
        let call = &d.turns[0].tool_calls[0];
        assert_eq!(
            (call.tool.as_str(), call.duration_ms),
            ("arconte.list_docs", 300)
        );
        assert!(
            call.arguments.is_none() && call.result.is_none(),
            "not recorded back then"
        );
        assert_eq!(
            d.turns[0].context.app.as_deref(),
            Some("arconte"),
            "falls back to the thread's app"
        );
        assert!(d.turns[0].model.is_none());
    }

    #[test]
    fn the_export_follows_the_artboard_format_in_buenos_aires_time() {
        let d = assemble(&bundle(), 180);
        let text = render_export(
            &d,
            &ExportContext {
                tenant_name: "Bravik".into(),
                profile_published_at: Some(at(15, 0, 0)),
            },
        );
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines[0], "CONVERSACIÓN DE VANTIOS PARA ANALIZAR");
        assert_eq!(lines[1], format!("Conversación: {}", Uuid::from_u128(1)));
        assert_eq!(lines[2], "Cliente (tenant): Bravik");
        assert_eq!(
            lines[3],
            "Persona: Marcela Ibáñez · Administración y compras"
        );
        assert_eq!(
            lines[4],
            "Fechas: jue 10 dic 2026, 16:42 a 16:58 · se borra el 8 jun 2027"
        );
        assert_eq!(
            lines[5],
            "Núcleo: v1.4 · Perfil del cliente: v7 (publicado el 10 dic) · Bases: Arconte, Sellium"
        );
        assert_eq!(
            lines[6],
            "Totales: 2 turnos · 3.120/214 tokens · costo US$ 0,0004"
        );
        assert_eq!(lines[7], "");
        assert_eq!(
            lines[8],
            "Turno 1 · Marcela Ibáñez · Arconte › Facturas · 16:42"
        );
        assert_eq!(lines[9], "Pregunta: \"¿Cómo cerró noviembre?\"");
        assert_eq!(
            lines[10],
            "Herramientas: arconte.insights {\"period\":\"2026-11\"} → 53 facturas"
        );
        assert_eq!(
            lines[11],
            "Respuesta: \"Noviembre cerró con 53 facturas: · 38 aprobadas\""
        );
        assert_eq!(
            lines[12],
            "Modelo: openai/gpt-6-luna · 3120/214 tokens · primer token 1,1 s · total 3,0 s · costo US$ 0,0004"
        );
        assert_eq!(
            lines[13],
            "Valoración: 👎 \"Tenía 38 aprobadas\" [Datos incorrectos]"
        );
        assert_eq!(
            lines[15],
            "Turno 2 · Marcela Ibáñez · Sellium › Pedidos › PED-2041 · 16:48"
        );
        assert_eq!(
            lines[17],
            "Herramientas: orders.confirm → propuesta de acción; la confirmó Marcela Ibáñez a las 16:48:25 (14,0 s después); ejecutada: confirmed"
        );
        assert_eq!(
            lines[18],
            "Respuesta: \"Parcial [interrumpido]\" (parcial, se cortó)"
        );
        assert!(lines.contains(&"Error: timeout"));
    }

    #[test]
    fn number_and_time_formatting_is_es_ar_without_floats() {
        assert_eq!(thousands(0), "0");
        assert_eq!(thousands(999), "999");
        assert_eq!(thousands(1_234_567), "1.234.567");
        assert_eq!(usd(0), "US$ 0,0000");
        assert_eq!(usd(214_000), "US$ 0,2140");
        assert_eq!(usd(1_234_567_800), "US$ 1.234,5678");
        assert_eq!(usd(49), "US$ 0,0000");
        assert_eq!(usd(50), "US$ 0,0001");
        assert_eq!(seconds(1_100), "1,1 s");
        assert_eq!(seconds(30_000), "30,0 s");
        assert_eq!(seconds(949), "0,9 s");
        assert_eq!(cut("abcdef", 6), "abcdef");
        assert_eq!(cut("abcdefg", 6), "abcde…");
        assert_eq!(plain("**a** y `b`\n- uno\n- dos"), "a y b · uno · dos");
    }

    #[test]
    fn list_filters_are_validated_with_spanish_field_errors() {
        let q = |pairs: &[(&str, &str)]| {
            list_query(
                &pairs
                    .iter()
                    .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
                    .collect(),
            )
        };
        let (ok, page, size) = q(&[
            ("desde", "2026-12-01"),
            ("hasta", "2026-12-31"),
            ("con_error", "true"),
            ("orden", "costo"),
            ("dir", "asc"),
            ("pagina", "2"),
            ("por_pagina", "10"),
        ])
        .unwrap();
        assert_eq!((page, size, ok.offset, ok.limit), (2, 10, 10, 10));
        assert!(ok.only_errors && !ok.descending && ok.sort == ConversationSort::Cost);
        for bad in [
            &[("persona", "no-es-un-uuid")][..],
            &[("desde", "10/12/2026")],
            &[("desde", "2026-12-31"), ("hasta", "2026-12-01")],
            &[("con_error", "quizas")],
            &[("orden", "color")],
            &[("dir", "arriba")],
            &[("pagina", "0")],
            &[("por_pagina", "101")],
        ] {
            let err = q(bad)
                .err()
                .unwrap_or_else(|| panic!("{bad:?} must be refused"));
            assert_eq!(err.status, StatusCode::BAD_REQUEST, "{bad:?}");
            assert!(!err.errors.is_empty(), "{bad:?}");
        }
    }

    #[test]
    fn a_thumb_up_takes_no_reason_or_comment_and_a_comment_is_capped() {
        let req = |rating, reason, comment: Option<&str>| VantiosFeedbackRequest {
            rating,
            reason,
            comment: comment.map(str::to_string),
        };
        assert!(
            feedback_errors(&req(VantiosRating::Up, None, None))
                .0
                .is_empty()
        );
        assert!(
            !feedback_errors(&req(
                VantiosRating::Up,
                Some(VantiosFeedbackReason::Other),
                None
            ))
            .0
            .is_empty()
        );
        assert!(
            !feedback_errors(&req(VantiosRating::Up, None, Some("bien")))
                .0
                .is_empty()
        );
        let long = "a".repeat(501);
        assert!(
            !feedback_errors(&req(VantiosRating::Down, None, Some(&long)))
                .0
                .is_empty()
        );
        let max = "a".repeat(500);
        assert!(
            feedback_errors(&req(VantiosRating::Down, None, Some(&max)))
                .0
                .is_empty()
        );
        let (errors, comment) = feedback_errors(&req(VantiosRating::Down, None, Some("   ")));
        assert!(
            errors.is_empty() && comment.is_none(),
            "blank is no comment"
        );
    }
}
