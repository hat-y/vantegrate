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
use vantegrate_core_types::grants::ResourceType;
use vantegrate_core_types::vantios::{
    VantiosActionDecisionDto, VantiosPendingActionDto, VantiosPendingStatus,
};

use super::VantiosUser;
use super::actions_catalog;
use super::redact::{HIDDEN, Reader};
use super::tools::{APPROVE_DOC, require_arconte};
use super::write_tools::{
    self, ASSIGN_THREAD, CANCEL_ORDER, CLOSE_THREAD, CONFIRM_ORDER, CREATE_RECORD, CREATE_USER,
    DELETE_RECORD, DELIVER_ORDER, EDIT_FIELDS, EXPORT_DOCS, IMPORT_FILE, REOPEN_THREAD,
    REPROCESS_DOC, RESTORE_RECORD, RETURN_CONTROL, ROLLBACK_ORDER, SHIP_ORDER, TAKE_CONTROL,
    UPDATE_RECORD, WRITE_ORDER,
};
use crate::app::AppState;
use crate::arconte_documents::{Cap, approve_in_tx};
use crate::capability::Principal;
use crate::error::ApiError;
use crate::modules::console_licence;
use crate::permission_sets::{begin, internal};
use crate::sellium_import;

const NOT_PENDING: &str = "AI_ACTION_NOT_PENDING";
pub(super) const UNKNOWN_ACTION: &str = "AI_ACTION_UNSUPPORTED";
/// The person lacks the action's own `tool.vantios-*` grant (S13).
pub(super) const NOT_GRANTED: &str = "AI_ACTION_NOT_GRANTED";

/// What a confirmed write reports: the plain text line the panel shows, plus an optional in-app
/// Markdown link appended to the assistant's follow-up chat message.
pub(super) struct WriteDone {
    pub summary: String,
    pub link: Option<(String, String)>,
}

/// The gate of a write tool, asked both when it is offered/proposed and when it is confirmed: the
/// `vantios` licence, the action's own grant `tool.vantios-<app>-<action>:execute` (assigned in
/// Permission sets, S13) AND the same capability (and licence, and visible app) that the REST
/// route of the screen asks. A tool the catalogue does not implement is refused.
pub(super) fn write_allowed(principal: &Principal, tool: &str) -> Result<(), ApiError> {
    if !principal
        .modules
        .iter()
        .any(|m| m == vantegrate_core_types::modules::VANTIOS)
    {
        return Err(ApiError::forbidden("module 'vantios' is not licensed"));
    }
    let Some(entry) = actions_catalog::find(tool).filter(|_| write_tools::is_write(tool)) else {
        return Err(ApiError::conflict(
            UNKNOWN_ACTION,
            "Esta acción ya no se puede ejecutar.",
        ));
    };
    if !entry.grant_held_by_caps(&principal.capabilities) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            NOT_GRANTED,
            "No tenés permiso para esta acción. Un administrador puede asignarla en Conjuntos de permisos.",
        ));
    }
    match tool {
        // The Arconte routes: licence, the visible app, the action's own capability (no `setup:manage` pass);
        // the document is read to word the card, so reading it is required too.
        APPROVE_DOC | REPROCESS_DOC | EDIT_FIELDS | EXPORT_DOCS => {
            let cap = match tool {
                APPROVE_DOC => Cap::Approve,
                // Releer needs the object `:edit` and the user grant of the feature; editing fields
                // the object `:edit`. The field grants are asked per field by the edit itself.
                REPROCESS_DOC => Cap::Reprocess,
                EDIT_FIELDS => Cap::Edit,
                _ => Cap::Export,
            };
            require_arconte(principal, cap)?;
            require_arconte(principal, Cap::Read)
        }
        ASSIGN_THREAD | CLOSE_THREAD | REOPEN_THREAD | TAKE_CONTROL | RETURN_CONTROL => {
            console_licence(&principal.modules).ok_or_else(|| {
                ApiError::module_not_licensed(vantegrate_core_types::modules::SELLIUM_CHAT)
            })?;
            require_catalogue_capability(principal, entry)
        }
        CREATE_RECORD | UPDATE_RECORD | DELETE_RECORD | RESTORE_RECORD | CREATE_USER => {
            require_catalogue_capability(principal, entry)
        }
        // The order action route: the grant of the step, and `orders:modify_all` too for a
        // rollback (the catalogue says so as data). No licence beyond `vantios`, like the REST
        // route.
        CONFIRM_ORDER | CANCEL_ORDER | ROLLBACK_ORDER | SHIP_ORDER | DELIVER_ORDER
        | WRITE_ORDER => require_catalogue_capability(principal, entry),
        // The import routes: the grant here; the object's create or edit, and every field and
        // row, are asked by the import itself when it plans and when it saves.
        IMPORT_FILE => require_catalogue_capability(principal, entry),
        _ => Err(ApiError::conflict(
            UNKNOWN_ACTION,
            "Esta acción ya no se puede ejecutar.",
        )),
    }
}

/// The capability the catalogue declares for the action: 403 naming it when missing.
fn require_catalogue_capability(
    principal: &Principal,
    entry: &actions_catalog::ActionSpec,
) -> Result<(), ApiError> {
    let cap = &entry.capability;
    if cap.held_by_caps(&principal.capabilities) {
        return Ok(());
    }
    match cap.resource_key {
        Some(name) => {
            principal.require(cap.resource_type, name, cap.action)?;
            cap.also.map_or(Ok(()), |(object, also)| {
                principal.require(ResourceType::Object, object, also)
            })
        }
        None => Err(ApiError::forbidden(format!(
            "missing capability {}",
            cap.label()
        ))),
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
        Some("") => return format!("{sign}{grouped},{frac} (Sin moneda)"),
        None | Some("ARS") => "$".to_string(),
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
    // A load of a file takes its reading turn and its claim before the transaction that decides
    // the action: that transaction is the one that saves it.
    let load = pending_load(&state, &principal, id).await?;
    let (mut tx, turn) = match &load {
        Some(load) => {
            let (tx, turn) = sellium_import::claim(&state, &principal, load).await?;
            (tx, Some(turn))
        }
        None => (begin(&state, &principal.tenant).await?, None),
    };
    // Held until the commit, like the save of the screen.
    let _large = load
        .is_some()
        .then(|| state.store.large_write(&principal.tenant));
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
    let settings = tx.ai_settings().await.map_err(|e| internal(&e))?;
    if !settings.enabled {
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
    // The grant and the capability are asked again NOW: whatever changed since the proposal
    // wins, and a refusal drops the transaction (the action stays pending).
    write_allowed(&principal, &action.tool_name)?;
    let done = execute(&mut tx, &principal, &action, turn.as_ref()).await?;
    let at = approved_at_label(Utc::now());
    let mut message = if action.tool_name == APPROVE_DOC {
        format!("Aprobado por {} · {at}", principal.user.display_name)
    } else {
        format!(
            "{} · confirmado por {} · {at}",
            action.title, principal.user.display_name
        )
    };
    if let Some((label, url)) = &done.link {
        message.push_str(&format!(" · [{label}]({url})"));
    }
    tx.insert_ai_message(action.thread_id, "assistant", &message, &json!([]))
        .await
        .map_err(|e| internal(&e))?;
    if load.is_some() {
        sellium_import::commit_save(tx).await?;
    } else {
        tx.commit().await.map_err(|e| internal(&e))?;
    }
    Ok(Json(VantiosActionDecisionDto {
        status: VantiosPendingStatus::Confirmed,
        result_summary: done.summary,
    }))
}

/// The load a waiting `sellium.import` of the caller would save.
async fn pending_load(
    state: &AppState,
    principal: &Principal,
    id: Uuid,
) -> Result<Option<String>, ApiError> {
    let mut tx = begin(state, &principal.tenant).await?;
    let found = tx
        .find_ai_pending_action(id, principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    Ok(found
        .filter(|a| {
            a.tool_name == IMPORT_FILE && a.status == "pending" && a.expires_at > Utc::now()
        })
        .and_then(|a| Some(a.payload.get("loadId")?.as_str()?.to_string())))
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
    // Judged by what the person may read now, not when it was proposed.
    let reader = Reader::load(&mut tx, &guard.principal).await?;
    Ok(Json(
        actions
            .into_iter()
            .map(|a| {
                let stored = a.payload.to_string();
                let hidden = reader.hides(&a.tool_name, &[&a.summary, &stored]);
                let card = a
                    .payload
                    .get("card")
                    .filter(|_| !hidden)
                    .and_then(|c| serde_json::from_value(c.clone()).ok());
                VantiosPendingActionDto {
                    id: a.id.to_string(),
                    tool: a.tool_name,
                    title: a.title,
                    summary: if hidden { HIDDEN.into() } else { a.summary },
                    status: VantiosPendingStatus::Pending,
                    expires_at: a.expires_at.to_rfc3339(),
                    card,
                }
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
    turn: Option<&sellium_import::Turn>,
) -> Result<WriteDone, ApiError> {
    match action.tool_name.as_str() {
        IMPORT_FILE => import_load(tx, principal, action, turn).await,
        APPROVE_DOC => approve_document(tx, principal, action).await,
        tool if write_tools::is_write(tool) => write_tools::execute(tx, principal, action).await,
        _ => Err(ApiError::conflict(
            UNKNOWN_ACTION,
            "Esta acción ya no se puede ejecutar.",
        )),
    }
}

/// The save of the import screen; the closing message links to the load, where it is undone.
async fn import_load(
    tx: &mut TenantTx,
    principal: &Principal,
    action: &AiPendingAction,
    turn: Option<&sellium_import::Turn>,
) -> Result<WriteDone, ApiError> {
    let turn = turn.ok_or_else(write_tools::invalid_payload)?;
    let (summary, load, earlier) =
        sellium_import::save_proposed(tx, principal, &action.payload, turn).await?;
    let object = action
        .payload
        .get("object")
        .and_then(|v| v.as_str())
        .ok_or_else(write_tools::invalid_payload)?;
    let nav = write_tools::navigation_of(tx, principal).await?;
    let slug = write_tools::import_screen(&nav, object);
    let label = if earlier {
        "Ya estaba guardada: ver la carga"
    } else {
        "Ver la carga"
    };
    Ok(WriteDone {
        summary,
        link: Some((label.into(), format!("/sellium/{slug}/import?load={load}"))),
    })
}

/// The REST approval (`arconte_documents::approve_in_tx`): same locked read, state and validation
/// rules, store call and audit row; the audit row says the approval was initiated from VantiOS.
async fn approve_document(
    tx: &mut TenantTx,
    principal: &Principal,
    action: &AiPendingAction,
) -> Result<WriteDone, ApiError> {
    let id = action
        .payload
        .get("id")
        .and_then(|v| v.as_str())
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| ApiError::conflict(UNKNOWN_ACTION, "La acción guardada no es válida."))?;
    let origin = write_tools::origin_of(action);
    let row = approve_in_tx(tx, principal.user.id, id, Some(origin)).await?;
    Ok(WriteDone {
        summary: format!("Documento {} aprobado.", row.code),
        link: None,
    })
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
