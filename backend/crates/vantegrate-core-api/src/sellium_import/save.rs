//! Saving a reviewed load and taking it back (sellium-excel S3-S5). Both are one transaction that
//! writes through the record create, update and delete of the form, so SKU, e-mail, permissions,
//! the stock ledger, the audit trail and the field index behave as there. Saving again answers
//! what the first time did.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use chrono::{SecondsFormat, Utc};
use serde_json::{Map, Value, json};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::records::{
    AccessMode, RecordRow, Visibility, record_visibility_predicate,
};
use vantegrate_core_store::sellium_imports::ImportRecord;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::sellium_import::{
    ImportConfirmRequest, ImportDto, ImportLeftAloneDto, ImportResultDto, ImportUndoDto,
};

use super::columns;
use super::plan::{self, Act, CATEGORY, Planned};
use super::problems::report;
use super::{Loaded, Turn, chosen, claim, dto, gate, load, refused, require_draft, stored};
use crate::app::AppState;
use crate::bulk_records::{Failed, Written, check_written, create_many, delete_many, update_many};
use crate::capability::Principal;
use crate::custom_objects::load_by_api_name;
use crate::error::ApiError;
use crate::permission_sets::internal;
use crate::records::{create_in_tx, soft_delete_or_restore_in_tx};

const BUSY: &str = "Hay otra carga guardándose en este momento. Esperá unos segundos y probá de \
                    nuevo.";

/// Adds what is certain to a busy answer of the request that holds the load: it did nothing.
pub(super) fn certain(mut e: ApiError, nothing: &str) -> ApiError {
    if e.code == crate::error::code::BUSY || e.code == "IMPORT_BUSY" {
        e.detail = format!("{} {nothing}", e.detail);
    }
    e
}

pub(super) const NOT_SAVED: &str = "No se guardó nada.";
const NOT_UNDONE: &str = "No se deshizo nada.";

/// `text` as a sentence, to be followed by another.
fn sentence(text: &str) -> String {
    let text = text.trim_end();
    if text.ends_with(['.', '!', '?']) {
        text.to_string()
    } else {
        format!("{text}.")
    }
}

/// Why a record could not be written, in Spanish: the record rules answer in English.
fn in_spanish(e: &ApiError) -> String {
    let said = e.detail.trim_end_matches(NOT_SAVED).trim_end();
    let text = match e.code {
        "DUPLICATE_SKU"
        | "INVALID_EMAIL"
        | "STOCK_ADJUST_REQUIRED"
        | "RECORD_NOT_FOUND"
        | "OBJECT_NOT_FOUND" => said.to_string(),
        "DUPLICATE_VALUE" if said.starts_with("Otro") => said.to_string(),
        "DUPLICATE_VALUE" => "Otro registro ya tiene ese mismo valor.".into(),
        "LOOKUP_TARGET_MISSING" => "El registro que nombra ya no existe o no lo podés ver.".into(),
        "FORBIDDEN" | "FIELD_PERMISSION" => "No tenés permiso para escribir ese registro.".into(),
        "VALIDATION_ERROR" => match e.errors.first() {
            Some(issue) => format!(
                "{}: {}",
                issue.pointer.trim_start_matches("/data/"),
                columns::spanish(&issue.detail)
            ),
            None => "Un valor no es válido.".into(),
        },
        _ => "No se pudo escribir ese registro.".into(),
    };
    sentence(&text)
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// A failure while saving: nothing is kept and it says so, with the row it happened in.
fn not_saved(e: ApiError, row: u32) -> ApiError {
    if e.code == crate::error::code::BUSY {
        return e;
    }
    if e.status.is_server_error() {
        return refused(
            e.status,
            "IMPORT_NOT_SAVED",
            "No se pudo guardar por un error nuestro. No se guardó nada: tu archivo y tus \
             correcciones siguen acá. Probá de nuevo.",
        );
    }
    let why = in_spanish(&e);
    let mut out = refused(
        e.status,
        "IMPORT_ROW_FAILED",
        format!(
            "Fila {row}: {why} No se guardó nada: corregila o dejala afuera y volvé a guardar."
        ),
    );
    out.errors = vec![FieldError {
        pointer: format!("/rows/{row}"),
        detail: why,
    }];
    out
}

/// How long the save itself waits for a row somebody else is writing.
const OWN_LOCK_WAIT: Duration = Duration::from_secs(5);

async fn take_turn(tx: &mut TenantTx) -> Result<(), ApiError> {
    if tx.try_lock_imports().await.map_err(|e| internal(&e))? {
        tx.set_lock_wait(OWN_LOCK_WAIT)
            .await
            .map_err(|e| internal(&e))
    } else {
        Err(ApiError::conflict("IMPORT_BUSY", BUSY))
    }
}

pub(super) async fn commit(tx: TenantTx) -> Result<(), ApiError> {
    tx.commit().await.map_err(|e| {
        tracing::error!(error = %e, "committing a load");
        refused(
            StatusCode::INTERNAL_SERVER_ERROR,
            "IMPORT_UNCONFIRMED",
            "No pudimos confirmar si se guardó. Volvé a abrir la carga antes de reintentar: si \
             ya figura guardada, no se carga dos veces.",
        )
    })
}

fn object(map: Map<String, Value>) -> String {
    Value::Object(map).to_string()
}

fn journal_of(action: &str, written: Written) -> ImportRecord {
    ImportRecord {
        record_id: written.id,
        action: action.into(),
        row_number: written.at as i32,
        before: written.before.map(object),
        after: object(written.after),
    }
}

fn row_failed(e: Failed) -> ApiError {
    not_saved(e.error, e.at)
}

/// Creates the categories the rows name, once each.
async fn create_categories(
    tx: &mut TenantTx,
    principal: &Principal,
    rows: &[Planned],
    journal: &mut Vec<ImportRecord>,
) -> Result<HashMap<String, Uuid>, ApiError> {
    let mut made = HashMap::new();
    for row in rows {
        let Some((_, name)) = &row.new_category else {
            continue;
        };
        let known = columns::normalize(name);
        if !matches!(row.act, Act::New | Act::Update) || made.contains_key(&known) {
            continue;
        }
        let input = Map::from_iter([("Name".to_string(), Value::String(name.clone()))]);
        let (_, record) = create_in_tx(tx, principal, CATEGORY, &input, None)
            .await
            .map_err(|e| not_saved(e, row.n))?;
        journal.push(ImportRecord {
            record_id: record.id,
            action: "category".into(),
            row_number: row.n as i32,
            before: None,
            after: object(record.data()),
        });
        made.insert(known, record.id);
    }
    Ok(made)
}

/// The inputs of the rows to create and to update, with their categories put in.
type Writes = (
    Vec<(u32, Map<String, Value>)>,
    Vec<(u32, Uuid, Map<String, Value>)>,
);

fn writes_of(rows: Vec<Planned>, categories: &HashMap<String, Uuid>) -> Writes {
    let (mut creates, mut updates) = Writes::default();
    for row in rows {
        if !matches!(row.act, Act::New | Act::Update) {
            continue;
        }
        let mut input = row.input;
        if let Some((field, name)) = &row.new_category
            && let Some(id) = categories.get(&columns::normalize(name))
        {
            input.insert(field.clone(), Value::String(id.to_string()));
        }
        match row.record.filter(|_| row.act == Act::Update) {
            Some(id) => updates.push((row.n, id, input)),
            None => creates.push((row.n, input)),
        }
    }
    (creates, updates)
}

/// Saves a reviewed load, all or nothing. Again, or at the same time, it answers the first.
pub(super) async fn confirm(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<ImportDto>, ApiError> {
    gate(&principal)?;
    let request: ImportConfirmRequest = crate::auth::parse_json(&body)?;
    // A second click waits here and then finds it saved.
    let (tx, turn) = claim(&state, &principal, &id).await?;
    // Declared after the transaction starts, which itself waits as usual.
    let _large = state.store.large_write(&principal.tenant);
    save_load(tx, &principal, &id, &request, &turn)
        .await
        .map(Json)
        .map_err(|e| certain(e, NOT_SAVED))
}

/// The save of a claimed load, in its transaction.
async fn save_load(
    mut tx: TenantTx,
    principal: &Principal,
    id: &str,
    request: &ImportConfirmRequest,
    turn: &Turn,
) -> Result<ImportDto, ApiError> {
    let saved = save_in_tx(&mut tx, principal, id, request, None, turn).await?;
    if !saved.earlier {
        commit(tx).await?;
    }
    Ok(saved.load)
}

/// What a card showed of a draft beyond the figures the screen also sends.
pub(super) struct Shown<'a> {
    pub categories: u32,
    pub draft: &'a Value,
}

/// A saved load; `earlier` when it already was and nothing was written now.
pub(super) struct Saved {
    pub load: ImportDto,
    pub earlier: bool,
}

/// Saves a claimed load in the caller's transaction, which the caller commits.
/// `shown` is for a caller that showed a card: what the card said must still hold. The screen
/// sends no such thing.
pub(super) async fn save_in_tx(
    tx: &mut TenantTx,
    principal: &Principal,
    id: &str,
    request: &ImportConfirmRequest,
    shown: Option<&Shown<'_>>,
    turn: &Turn,
) -> Result<Saved, ApiError> {
    let mut loaded = load(tx, principal, id, true, turn).await?;
    if loaded.row.status == "saved" {
        return Ok(Saved {
            load: dto(&loaded, None)?,
            earlier: true,
        });
    }
    require_draft(&loaded)?;
    take_turn(tx).await?;
    // Checked again, with what there is now.
    let sheet = chosen(&loaded)?;
    let context = plan::context(tx, principal, &loaded.row.object).await?;
    if let Some(shown) = shown {
        super::assistant::as_shown(&context, &loaded.setup, shown.draft)?;
    }
    let plan = plan::build(tx, principal, &context, sheet, &loaded.setup).await?;
    let summary = plan.summary();
    let new_categories = plan.new_categories().len() as u32;
    if summary.new != request.expected_new
        || summary.update != request.expected_update
        || shown.is_some_and(|s| s.categories != new_categories)
    {
        if let Some(shown) = shown {
            super::assistant::lost_behind_figures(&context, principal, shown)?;
        }
        return Err(ApiError::conflict(
            "IMPORT_REVIEW_CHANGED",
            "Los datos cambiaron desde que los revisaste. Mirá de nuevo la revisión y volvé a \
             guardar. No se guardó nada.",
        ));
    }
    if summary.problems > 0 && !request.leave_out_problems {
        return Err(refused(
            StatusCode::UNPROCESSABLE_ENTITY,
            "IMPORT_HAS_PROBLEMS",
            format!(
                "Hay {} filas con problemas. Corregilas, o guardá dejándolas afuera. No se \
                 guardó nada.",
                summary.problems
            ),
        ));
    }
    if new_categories > 0 && !request.create_categories {
        return Err(refused(
            StatusCode::UNPROCESSABLE_ENTITY,
            "IMPORT_NEW_CATEGORIES",
            "Hay categorías que no existen. Confirmá que querés crearlas o corregí esas filas. \
             No se guardó nada.",
        ));
    }
    if summary.new + summary.update == 0 {
        return Err(refused(
            StatusCode::UNPROCESSABLE_ENTITY,
            "IMPORT_NOTHING_TO_SAVE",
            "No hay nada para guardar: ninguna fila es nueva ni cambia algo. No se guardó nada.",
        ));
    }
    let left_out = report(sheet, &loaded.setup, &context, &plan);
    let api_name = context.object.api_name.clone();
    let mut journal = Vec::new();
    let categories = create_categories(tx, principal, &plan.rows, &mut journal).await?;
    let (creates, updates) = writes_of(plan.rows, &categories);
    let to_update = updates.len() as u32;
    // Everything above only read. From here on rows are locked, in sets and for seconds.
    let mut written = create_many(tx, principal, &api_name, creates)
        .await
        .map_err(row_failed)?;
    let created = written.len() as u32;
    let updated = update_many(tx, principal, &api_name, updates, false)
        .await
        .map_err(row_failed)?
        .written;
    let updated_count = updated.len() as u32;
    let result = ImportResultDto {
        created,
        updated: updated_count,
        unchanged: summary.unchanged + to_update - updated_count,
        skipped: summary.skipped,
        left_out: summary.problems + summary.left_out,
        categories_created: categories.len() as u32,
        saved_at: now(),
    };
    let mut kept = json!(result);
    kept["report"] = json!(left_out);
    tx.set_import_saved(loaded.row.id, &stored(&kept)?)
        .await
        .map_err(|e| internal(&e))?;
    written.extend(updated);
    journal.extend(written.iter().map(|w| {
        let action = if w.before.is_some() {
            "updated"
        } else {
            "created"
        };
        journal_of(action, w.clone())
    }));
    tx.insert_import_records(loaded.row.id, 1, &journal)
        .await
        .map_err(|e| internal(&e))?;
    // Last: the codes of the products stay locked until the commit.
    check_written(tx, &api_name, &written)
        .await
        .map_err(row_failed)?;
    loaded.row.status = "saved".into();
    loaded.row.result = Some(stored(&result)?);
    loaded.sheets = Vec::new();
    Ok(Saved {
        load: dto(&loaded, Some(&context))?,
        earlier: false,
    })
}

fn parse_map(raw: &str) -> Map<String, Value> {
    serde_json::from_str(raw).unwrap_or_default()
}

/// The patch that takes `after` back to `before`.
fn back(before: &Map<String, Value>, after: &Map<String, Value>) -> Map<String, Value> {
    let keys: HashSet<&String> = before.keys().chain(after.keys()).collect();
    keys.into_iter()
        .filter(|k| before.get(*k) != after.get(*k))
        .map(|k| (k.clone(), before.get(k).cloned().unwrap_or(Value::Null)))
        .collect()
}

const CHANGED: &str = "Se cambió después de la carga.";

fn forbidden_undo(e: ApiError) -> ApiError {
    if e.status == StatusCode::FORBIDDEN {
        ApiError::forbidden(
            "Para deshacer la carga necesitás además el permiso de eliminar lo que creó y de \
             cambiar lo que actualizó. No se deshizo nada.",
        )
    } else {
        e
    }
}

fn left_alone(record: &ImportRecord, reason: impl Into<String>) -> ImportLeftAloneDto {
    let name = parse_map(&record.after)
        .get("Name")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    ImportLeftAloneDto {
        row: record.row_number as u32,
        name,
        reason: reason.into(),
    }
}

/// What the undo of the rows of a load does, decided with their records locked.
#[derive(Default)]
struct UndoPlan<'a> {
    /// What it created: to the bin, with what it holds.
    delete: Vec<(Uuid, Map<String, Value>)>,
    /// What it updated: `(row, id, patch back)`.
    restore: Vec<(u32, Uuid, Map<String, Value>)>,
    journal: HashMap<Uuid, &'a ImportRecord>,
}

/// Sorts the records of a load into what goes to the bin, what goes back and what is left.
async fn decide<'a>(
    tx: &mut TenantTx,
    object_id: Uuid,
    visibility: Visibility,
    records: &'a [ImportRecord],
    out: &mut ImportUndoDto,
) -> Result<UndoPlan<'a>, ApiError> {
    let rows: Vec<&ImportRecord> = records.iter().filter(|r| r.action != "category").collect();
    let ids: Vec<Uuid> = rows.iter().map(|r| r.record_id).collect();
    let mut current: HashMap<Uuid, RecordRow> = tx
        .find_records(object_id, &ids, visibility, true)
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .map(|r| (r.id, r))
        .collect();
    let mut plan = UndoPlan::default();
    for record in rows {
        let Some(row) = current.remove(&record.record_id) else {
            out.left_alone
                .push(left_alone(record, "Ya no lo podés cambiar."));
            continue;
        };
        let created = record.action == "created";
        if row.deleted_at.is_some() {
            if !created {
                out.left_alone
                    .push(left_alone(record, "Se borró después de la carga."));
            }
            continue;
        }
        let after = parse_map(&record.after);
        if row.data() != after {
            out.left_alone.push(left_alone(record, CHANGED));
        } else if created {
            plan.delete.push((row.id, after));
        } else {
            let before = parse_map(record.before.as_deref().unwrap_or("{}"));
            plan.restore
                .push((record.row_number as u32, row.id, back(&before, &after)));
            plan.journal.insert(row.id, record);
        }
    }
    Ok(plan)
}

const HAS_PRODUCTS: &str = "Todavía tiene productos.";

/// Takes out of what a load of categories would delete those a product uses, and says so.
async fn keep_used(
    tx: &mut TenantTx,
    records: &[ImportRecord],
    delete: &mut Vec<(Uuid, Map<String, Value>)>,
    out: &mut ImportUndoDto,
) -> Result<(), ApiError> {
    let products = load_by_api_name(tx, plan::PRODUCT).await?;
    let ids: Vec<Uuid> = delete.iter().map(|(id, _)| *id).collect();
    let used: HashSet<Uuid> = tx
        .pointed_among(products.id, "familyId", &ids)
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .collect();
    out.left_alone.extend(
        records
            .iter()
            .filter(|r| r.action == "created" && used.contains(&r.record_id))
            .map(|r| left_alone(r, HAS_PRODUCTS)),
    );
    delete.retain(|(id, _)| !used.contains(id));
    Ok(())
}

/// The categories a load created, when nothing holds them any more.
async fn undo_categories(
    tx: &mut TenantTx,
    principal: &Principal,
    records: &[ImportRecord],
    out: &mut ImportUndoDto,
) -> Result<(), ApiError> {
    let mine: Vec<&ImportRecord> = records.iter().filter(|r| r.action == "category").collect();
    if mine.is_empty() {
        return Ok(());
    }
    let category = load_by_api_name(tx, CATEGORY).await?;
    let products = load_by_api_name(tx, plan::PRODUCT).await?;
    let visibility = record_visibility_predicate(
        principal.user.id,
        &principal.capabilities,
        &category,
        AccessMode::Write,
    );
    for record in mine {
        let Some(row) = tx
            .find_record(category.id, record.record_id, visibility, true, true)
            .await
            .map_err(|e| internal(&e))?
        else {
            out.left_alone
                .push(left_alone(record, "Ya no lo podés cambiar."));
            continue;
        };
        if row.deleted_at.is_some() {
            continue;
        }
        if row.data() != parse_map(&record.after) {
            out.left_alone.push(left_alone(record, CHANGED));
        } else if tx
            .is_pointed_at(products.id, "familyId", row.id)
            .await
            .map_err(|e| internal(&e))?
        {
            out.left_alone.push(left_alone(record, HAS_PRODUCTS));
        } else {
            soft_delete_or_restore_in_tx(tx, principal, CATEGORY, row.id, true, None)
                .await
                .map_err(forbidden_undo)?;
            out.deleted += 1;
        }
    }
    Ok(())
}

/// Takes a saved load back: what it created goes to the bin, what it changed returns to what it
/// was; a record changed since is left alone and said.
pub(super) async fn undo(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<ImportDto>, ApiError> {
    gate(&principal)?;
    let (tx, turn) = claim(&state, &principal, &id).await?;
    let _large = state.store.large_write(&principal.tenant);
    undo_load(tx, &principal, &id, &turn)
        .await
        .map(Json)
        .map_err(|e| certain(e, NOT_UNDONE))
}

/// The undo of a claimed load, in its transaction.
async fn undo_load(
    mut tx: TenantTx,
    principal: &Principal,
    id: &str,
    turn: &Turn,
) -> Result<ImportDto, ApiError> {
    let mut loaded: Loaded = load(&mut tx, principal, id, true, turn).await?;
    match loaded.row.status.as_str() {
        "undone" => return dto(&loaded, None),
        "saved" => {}
        _ => {
            return Err(ApiError::conflict(
                "IMPORT_NOT_SAVED",
                "Esta carga todavía no se guardó: no hay nada que deshacer.",
            ));
        }
    }
    take_turn(&mut tx).await?;
    let records = tx
        .import_records(loaded.row.id)
        .await
        .map_err(|e| internal(&e))?;
    let api_name = loaded.row.object.clone();
    let target = load_by_api_name(&mut tx, &api_name).await?;
    let visibility = record_visibility_predicate(
        principal.user.id,
        &principal.capabilities,
        &target,
        AccessMode::Write,
    );
    let mut out = ImportUndoDto {
        deleted: 0,
        restored: 0,
        left_alone: Vec::new(),
    };
    let mut planned = decide(&mut tx, target.id, visibility, &records, &mut out).await?;
    if api_name == CATEGORY {
        keep_used(&mut tx, &records, &mut planned.delete, &mut out).await?;
    }
    out.deleted += delete_many(&mut tx, principal, &api_name, planned.delete)
        .await
        .map_err(forbidden_undo)?;
    let restored = update_many(&mut tx, principal, &api_name, planned.restore, true)
        .await
        .map_err(|e| forbidden_undo(e.error))?;
    out.restored = restored.written.len() as u32;
    for skipped in restored.skipped {
        let record = planned
            .journal
            .values()
            .find(|r| r.row_number as u32 == skipped.at);
        if let Some(record) = record {
            out.left_alone
                .push(left_alone(record, in_spanish(&skipped.error)));
        }
    }
    undo_categories(&mut tx, principal, &records, &mut out).await?;
    out.left_alone.sort_by_key(|l| l.row);
    tx.set_import_undone(loaded.row.id, &stored(&out)?)
        .await
        .map_err(|e| internal(&e))?;
    check_written(&mut tx, &api_name, &restored.written)
        .await
        .map_err(|failed| {
            if failed.error.status != StatusCode::CONFLICT {
                return failed.error;
            }
            ApiError::conflict(
                "IMPORT_REVIEW_CHANGED",
                "Alguien usó uno de los códigos mientras se deshacía. No se deshizo nada: probá \
                 de nuevo.",
            )
        })?;
    loaded.row.status = "undone".into();
    loaded.row.undo_result = Some(stored(&out)?);
    let body = dto(&loaded, None)?;
    commit(tx).await?;
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_row_is_said_in_spanish_sentences() {
        let said = |code, detail: &str| {
            not_saved(ApiError::new(StatusCode::CONFLICT, code, detail), 3).detail
        };
        let tail = " No se guardó nada: corregila o dejala afuera y volvé a guardar.";
        assert_eq!(
            said("RECORD_NOT_FOUND", "No se encontró el registro"),
            format!("Fila 3: No se encontró el registro.{tail}")
        );
        assert_eq!(
            said(
                "DUPLICATE_VALUE",
                "Another record already has this value for ref"
            ),
            format!("Fila 3: Otro registro ya tiene ese mismo valor.{tail}")
        );
        assert_eq!(
            said(
                "STOCK_ADJUST_REQUIRED",
                "Hace falta el permiso. No se guardó nada."
            ),
            format!("Fila 3: Hace falta el permiso.{tail}")
        );
    }

    #[test]
    fn only_the_request_that_holds_the_load_says_it_did_nothing() {
        let busy = ApiError::busy();
        assert!(!busy.detail.contains("No se"), "{}", busy.detail);
        assert!(certain(busy, NOT_UNDONE).detail.ends_with(NOT_UNDONE));
    }
}
