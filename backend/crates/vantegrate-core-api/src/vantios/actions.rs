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
use chrono::Utc;
use serde_json::json;
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::arconte_documents::ArconteDocumentRow;
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::vantios::AiPendingAction;
use vantegrate_core_types::vantios::{VantiosActionDecisionDto, VantiosPendingStatus};

use super::tools::{APPROVE_DOC, require_arconte};
use crate::app::AppState;
use crate::arconte_documents::{Cap, validation_has_error};
use crate::capability::Principal;
use crate::error::{ApiError, code};
use crate::modules::{RequireModule, Vantios};
use crate::permission_sets::{begin, internal};

const NOT_PENDING: &str = "AI_ACTION_NOT_PENDING";
const UNKNOWN_ACTION: &str = "AI_ACTION_UNSUPPORTED";

/// `Ok` when an Arconte document can be approved in its current state (the rules of
/// `POST /arconte/documents/:id/approve`).
pub(super) fn approvable(row: &ArconteDocumentRow) -> Result<(), ApiError> {
    if !matches!(row.status.as_str(), "review" | "validated") {
        return Err(ApiError::conflict(
            code::ARCONTE_INVALID_STATE,
            "Solo se puede aprobar un documento en Revisión o Validado.",
        ));
    }
    if validation_has_error(&row.validation) {
        return Err(ApiError::conflict(
            code::ARCONTE_VALIDATION_ERRORS,
            "El documento tiene errores de validación sin resolver: corregilos antes de aprobar.",
        ));
    }
    Ok(())
}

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

fn not_pending() -> ApiError {
    ApiError::conflict(NOT_PENDING, "Esta acción ya se resolvió o venció.")
}

pub(super) async fn confirm(
    State(state): State<AppState>,
    guard: RequireModule<Vantios>,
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
    let at = Utc::now().format("%H:%M");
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

pub(super) async fn reject(
    State(state): State<AppState>,
    guard: RequireModule<Vantios>,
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

/// The REST approval (`approve_document`): same state and validation rules, same store call; the
/// audit row says the approval was initiated from VantiOS.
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
    let row = tx
        .find_arconte_document(id, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                code::ARCONTE_DOCUMENT_NOT_FOUND,
                "El documento no existe.",
            )
        })?;
    approvable(&row)?;
    if !tx
        .approve_arconte_document(id, principal.user.id)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::conflict(
            code::ARCONTE_INVALID_STATE,
            "Solo se puede aprobar un documento en Revisión o Validado.",
        ));
    }
    let before = json!({"status": row.status});
    let after = json!({
        "status": "approved",
        "initiatedFrom": "vantios",
        "pendingActionId": action.id.to_string(),
        "threadId": action.thread_id.to_string(),
    });
    tx.insert_setup_audit(&SetupAuditEntry {
        actor: principal.user.id,
        action: "approve_document",
        section: "arconte",
        target_type: "arconte_document",
        target_key: &id.to_string(),
        before: Some(&before),
        after: Some(&after),
    })
    .await
    .map_err(|e| internal(&e))?;
    Ok(format!("Documento {} aprobado.", row.code))
}

#[cfg(test)]
mod tests {
    use super::*;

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
