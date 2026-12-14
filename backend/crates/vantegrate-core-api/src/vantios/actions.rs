//! Human confirmation of a write the assistant proposed (S4, risk: writes run only after the owner
//! confirms). `POST /api/v1/ai/actions/:id/confirm|reject` take NO body: what runs is the payload
//! stored when the model proposed it, read again inside the transaction that decides it.
//!
//! Confirm is one transaction: decide (`pending` → `confirmed`, exactly one row) → re-read the
//! stored action → check again that the caller holds the capability NOW → run the action through
//! the same checks and store call as the REST route → audit → the assistant's follow-up message →
//! commit. Any error drops the transaction, so a refused or failed action leaves the record, the
//! audit trail and the history as they were.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use chrono::{FixedOffset, Utc};
use serde_json::json;
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::vantios::AiPendingAction;
use vantegrate_core_types::vantios::{
    VantiosActionDecisionDto, VantiosPendingActionDto, VantiosPendingStatus,
};

use super::VantiosUser;
use super::tools::{APPROVE_DOC, require_arconte};
use crate::app::AppState;
use crate::arconte_documents::{Cap, approve_in_tx};
use crate::capability::Principal;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

const NOT_PENDING: &str = "AI_ACTION_NOT_PENDING";
const UNKNOWN_ACTION: &str = "AI_ACTION_UNSUPPORTED";

/// The capabilities a tool needs, asked at the moment of running it.
pub(super) fn write_allowed(principal: &Principal, tool: &str) -> Result<(), ApiError> {
    if !principal
        .modules
        .iter()
        .any(|m| m == vantegrate_core_types::modules::VANTIOS)
    {
        return Err(ApiError::forbidden("module 'vantios' is not licensed"));
    }
    match tool {
        APPROVE_DOC => {
            require_arconte(principal, Cap::Approve)?;
            require_arconte(principal, Cap::Read)
        }
        _ => Err(ApiError::conflict(
            UNKNOWN_ACTION,
            "Esta acción ya no se puede ejecutar.",
        )),
    }
}

/// `412500.00` + `ARS` → `$ 412.500,00` (es-AR). Money stays text: no float is ever built.
pub(super) fn format_money(currency: Option<&str>, amount: &str) -> String {
    let t = amount.trim();
    let (sign, digits) = t.strip_prefix('-').map_or(("", t), |d| ("-", d));
    let (int, frac) = digits.split_once('.').unwrap_or((digits, ""));
    let mut grouped = String::new();
    for (i, c) in int.chars().enumerate() {
        if i > 0 && (int.len() - i).is_multiple_of(3) {
            grouped.push('.');
        }
        grouped.push(c);
    }
    let frac = format!("{frac:0<2}");
    let prefix = match currency.map(str::trim) {
        None | Some("" | "ARS") => "$".to_string(),
        Some("USD") => "US$".to_string(),
        Some(other) => other.to_string(),
    };
    format!("{prefix} {sign}{grouped},{frac}")
}

/// The time shown in the follow-up message.
fn approved_at_label(at: chrono::DateTime<Utc>) -> String {
    // Argentina has no DST: a fixed UTC-3 is exact for America/Argentina/Buenos_Aires (as in
    // `vantios_prompt`).
    let offset = FixedOffset::west_opt(3 * 3600)
        .unwrap_or_else(|| FixedOffset::east_opt(0).expect("UTC offset"));
    at.with_timezone(&offset).format("%H:%M").to_string()
}

fn not_pending() -> ApiError {
    ApiError::conflict(NOT_PENDING, "Esta acción ya se resolvió o venció.")
}

pub(super) async fn confirm(
    State(state): State<AppState>,
    guard: VantiosUser,
    Path(id): Path<Uuid>,
) -> Result<Json<VantiosActionDecisionDto>, ApiError> {
    let principal = guard.principal;
    let user = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    // Not found and somebody else's are the same answer.
    let found = tx
        .find_ai_pending_action(id, user)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    if found.status == "pending" && found.expires_at <= Utc::now() {
        tx.expire_ai_pending_actions()
            .await
            .map_err(|e| internal(&e))?;
        tx.commit().await.map_err(|e| internal(&e))?;
        return Err(not_pending());
    }
    if !tx.ai_settings().await.map_err(|e| internal(&e))?.enabled {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "VANTIOS_DISABLED",
            "VantiOS está desactivado para esta organización.",
        ));
    }
    if tx
        .decide_ai_pending_action(id, user, true)
        .await
        .map_err(|e| internal(&e))?
        != 1
    {
        return Err(not_pending());
    }
    // What runs is what is stored, read again after the decision.
    let action = tx
        .find_ai_pending_action(id, user)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    write_allowed(&principal, &action.tool_name)?;
    let result_summary = execute(&mut tx, &principal, &action).await?;
    let at = approved_at_label(Utc::now());
    tx.insert_ai_message(
        action.thread_id,
        "assistant",
        &format!("Aprobado por {} · {at}", principal.user.display_name),
        &json!([]),
    )
    .await
    .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(VantiosActionDecisionDto {
        status: VantiosPendingStatus::Confirmed,
        result_summary,
    }))
}

/// The caller's own actions still waiting (not decided, not expired), newest first: how the panel
/// recovers a proposal whose `ACTION_CONFIRM_REQUIRED` it never saw.
pub(super) async fn list_pending(
    State(state): State<AppState>,
    guard: VantiosUser,
) -> Result<Json<Vec<VantiosPendingActionDto>>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let actions = tx
        .list_open_ai_pending_actions(guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(
        actions
            .into_iter()
            .map(|a| VantiosPendingActionDto {
                id: a.id.to_string(),
                tool: a.tool_name,
                title: a.title,
                summary: a.summary,
                status: VantiosPendingStatus::Pending,
                expires_at: a.expires_at.to_rfc3339(),
            })
            .collect(),
    ))
}

pub(super) async fn reject(
    State(state): State<AppState>,
    guard: VantiosUser,
    Path(id): Path<Uuid>,
) -> Result<Json<VantiosActionDecisionDto>, ApiError> {
    let principal = guard.principal;
    let user = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    let found = tx
        .find_ai_pending_action(id, user)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    if found.status == "pending" && found.expires_at <= Utc::now() {
        tx.expire_ai_pending_actions()
            .await
            .map_err(|e| internal(&e))?;
        tx.commit().await.map_err(|e| internal(&e))?;
        return Err(not_pending());
    }
    if tx
        .decide_ai_pending_action(id, user, false)
        .await
        .map_err(|e| internal(&e))?
        != 1
    {
        return Err(not_pending());
    }
    tx.insert_ai_message(found.thread_id, "assistant", "Cancelado", &json!([]))
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(VantiosActionDecisionDto {
        status: VantiosPendingStatus::Rejected,
        result_summary: "Acción cancelada. No se cambió nada.".into(),
    }))
}

/// Runs a confirmed action as the caller, inside the confirming transaction.
async fn execute(
    tx: &mut TenantTx,
    principal: &Principal,
    action: &AiPendingAction,
) -> Result<String, ApiError> {
    match action.tool_name.as_str() {
        APPROVE_DOC => approve_document(tx, principal, action).await,
        _ => Err(ApiError::conflict(
            UNKNOWN_ACTION,
            "Esta acción ya no se puede ejecutar.",
        )),
    }
}

/// The REST approval (`arconte_documents::approve_in_tx`): same locked read, state and validation
/// rules, store call and audit row; the audit row says the approval was initiated from VantiOS.
async fn approve_document(
    tx: &mut TenantTx,
    principal: &Principal,
    action: &AiPendingAction,
) -> Result<String, ApiError> {
    let id = action
        .payload
        .get("id")
        .and_then(|v| v.as_str())
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| ApiError::conflict(UNKNOWN_ACTION, "La acción guardada no es válida."))?;
    let origin = json!({
        "initiatedFrom": "vantios",
        "pendingActionId": action.id.to_string(),
        "threadId": action.thread_id.to_string(),
    });
    let row = approve_in_tx(tx, principal.user.id, id, Some(origin)).await?;
    Ok(format!("Documento {} aprobado.", row.code))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_approval_time_is_shown_in_buenos_aires() {
        use chrono::TimeZone;
        // 12:05 UTC is 09:05 in Buenos Aires (UTC-3, no DST); a fixed instant, never local time.
        let noon = Utc.with_ymd_and_hms(2026, 12, 11, 12, 5, 0).unwrap();
        assert_eq!(approved_at_label(noon), "09:05");
        // The date rolls back too: 01:30 UTC is still the evening before there.
        let night = Utc.with_ymd_and_hms(2026, 12, 12, 1, 30, 0).unwrap();
        assert_eq!(approved_at_label(night), "22:30");
    }

    #[test]
    fn money_is_formatted_es_ar_without_floats() {
        assert_eq!(format_money(Some("ARS"), "412500.00"), "$ 412.500,00");
        assert_eq!(format_money(None, "1210.5"), "$ 1.210,50");
        assert_eq!(format_money(Some("USD"), "999"), "US$ 999,00");
        assert_eq!(
            format_money(Some("EUR"), "-1234567.89"),
            "EUR -1.234.567,89"
        );
    }
}
