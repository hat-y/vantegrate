//! Saving a reviewed load and taking it back (sellium-excel S3-S5). Both are one transaction that
//! writes through the record create, update and delete of the form, so SKU, e-mail, permissions,
//! the stock ledger, the audit trail and the field index behave as there. Saving again answers
//! what the first time did.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use chrono::{SecondsFormat, Utc};
use serde_json::{Map, Value, json};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_store::sellium_imports::ImportRecord;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::sellium_import::{
    ImportConfirmRequest, ImportDto, ImportLeftAloneDto, ImportResultDto, ImportUndoDto,
};

use super::columns;
use super::plan::{self, Act, CATEGORY, Context, Planned};
use super::problems::report;
use super::{Loaded, chosen, dto, gate, load, refused, require_draft, stored};
use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_objects::load_by_api_name;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};
use crate::records::{create_in_tx, soft_delete_or_restore_in_tx, update_in_tx};

const BUSY: &str = "Hay otra carga guardándose en este momento. Esperá unos segundos y probá de \
                    nuevo. No se guardó nada.";

/// Written rows after which the planner's statistics are refreshed.
const REFRESH_AFTER: [u32; 3] = [100, 1_000, 4_000];

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// A failure while saving: nothing is kept and it says so, with the row it happened in.
fn not_saved(e: ApiError, row: u32) -> ApiError {
    if e.status.is_server_error() {
        return refused(
            e.status,
            "IMPORT_NOT_SAVED",
            "No se pudo guardar por un error nuestro. No se guardó nada: tu archivo y tus \
             correcciones siguen acá. Probá de nuevo.",
        );
    }
    let mut out = refused(
        e.status,
        "IMPORT_ROW_FAILED",
        format!(
            "Fila {row}: {} No se guardó nada: corregila o dejala afuera y volvé a guardar.",
            e.detail
        ),
    );
    out.errors = vec![FieldError {
        pointer: format!("/rows/{row}"),
        detail: e.detail,
    }];
    out
}

async fn take_turn(tx: &mut TenantTx) -> Result<(), ApiError> {
    if tx.try_lock_imports().await.map_err(|e| internal(&e))? {
        Ok(())
    } else {
        Err(ApiError::conflict("IMPORT_BUSY", BUSY))
    }
}

async fn commit(tx: TenantTx) -> Result<(), ApiError> {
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

/// The journal of a load, numbered in the order it was written.
struct Journal {
    import: Uuid,
    seq: i32,
}

impl Journal {
    async fn add(&mut self, tx: &mut TenantTx, record: ImportRecord) -> Result<(), ApiError> {
        self.seq += 1;
        tx.insert_import_record(self.import, self.seq, &record)
            .await
            .map_err(|e| internal(&e))
    }
}

fn object(map: Map<String, Value>) -> String {
    Value::Object(map).to_string()
}

/// Creates the categories the rows name, once each.
async fn create_categories(
    tx: &mut TenantTx,
    principal: &Principal,
    rows: &[Planned],
    journal: &mut Journal,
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
        journal
            .add(
                tx,
                ImportRecord {
                    record_id: record.id,
                    action: "category".into(),
                    row_number: row.n as i32,
                    before: None,
                    after: object(record.data()),
                },
            )
            .await?;
        made.insert(known, record.id);
    }
    Ok(made)
}

/// Writes the rows; the counts of what was really written.
async fn write_rows(
    tx: &mut TenantTx,
    principal: &Principal,
    context: &Context,
    rows: Vec<Planned>,
    categories: &HashMap<String, Uuid>,
    journal: &mut Journal,
) -> Result<(u32, u32, u32), ApiError> {
    let api_name = context.object.api_name.as_str();
    let (mut created, mut updated, mut unchanged) = (0, 0, 0);
    for row in rows {
        if !matches!(row.act, Act::New | Act::Update) {
            unchanged += u32::from(row.act == Act::Unchanged);
            continue;
        }
        let mut input = row.input;
        if let Some((field, name)) = &row.new_category
            && let Some(id) = categories.get(&columns::normalize(name))
        {
            input.insert(field.clone(), Value::String(id.to_string()));
        }
        let record = match row.record.filter(|_| row.act == Act::Update) {
            None => {
                let (_, record) = create_in_tx(tx, principal, api_name, &input, None)
                    .await
                    .map_err(|e| not_saved(e, row.n))?;
                created += 1;
                ImportRecord {
                    record_id: record.id,
                    action: "created".into(),
                    row_number: row.n as i32,
                    before: None,
                    after: object(record.data()),
                }
            }
            Some(id) => {
                let visibility = record_visibility_predicate(
                    principal.user.id,
                    &principal.capabilities,
                    &context.object,
                    AccessMode::Write,
                );
                let before = tx
                    .find_record(context.object.id, id, visibility, false, true)
                    .await
                    .map_err(|e| internal(&e))?;
                let (_, record, changed) = update_in_tx(tx, principal, api_name, id, &input, None)
                    .await
                    .map_err(|e| not_saved(e, row.n))?;
                if changed.is_empty() {
                    unchanged += 1;
                    continue;
                }
                updated += 1;
                ImportRecord {
                    record_id: record.id,
                    action: "updated".into(),
                    row_number: row.n as i32,
                    before: before.map(|r| object(r.data())),
                    after: object(record.data()),
                }
            }
        };
        journal.add(tx, record).await?;
        if REFRESH_AFTER.contains(&(created + updated)) {
            tx.refresh_record_statistics()
                .await
                .map_err(|e| internal(&e))?;
        }
    }
    Ok((created, updated, unchanged))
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
    let mut tx = begin(&state, &principal.tenant).await?;
    // A second click waits here and then finds it saved.
    let mut loaded = load(&mut tx, &principal, &id, true).await?;
    if loaded.row.status == "saved" {
        return Ok(Json(dto(&loaded, None)?));
    }
    require_draft(&loaded)?;
    take_turn(&mut tx).await?;
    // Checked again, with what there is now.
    let sheet = chosen(&loaded)?;
    let context = plan::context(&mut tx, &principal, &loaded.row.object).await?;
    let plan = plan::build(&mut tx, &principal, &context, sheet, &loaded.setup).await?;
    let summary = plan.summary();
    if summary.new != request.expected_new || summary.update != request.expected_update {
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
    let new_categories = plan.new_categories().len() as u32;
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
    let mut journal = Journal {
        import: loaded.row.id,
        seq: 0,
    };
    let categories = create_categories(&mut tx, &principal, &plan.rows, &mut journal).await?;
    let (created, updated, unchanged) = write_rows(
        &mut tx,
        &principal,
        &context,
        plan.rows,
        &categories,
        &mut journal,
    )
    .await?;
    let result = ImportResultDto {
        created,
        updated,
        unchanged,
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
    loaded.row.status = "saved".into();
    loaded.row.result = Some(stored(&result)?);
    loaded.sheets = Vec::new();
    let out = dto(&loaded, Some(&context))?;
    commit(tx).await?;
    Ok(Json(out))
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

enum Undone {
    Deleted,
    Restored,
    /// Already gone: nothing to do.
    Gone,
    Left(String),
}

/// Takes one record back, unless somebody changed it after the load.
async fn undo_one(
    tx: &mut TenantTx,
    principal: &Principal,
    api_name: &str,
    record: &ImportRecord,
) -> Result<Undone, ApiError> {
    let object = load_by_api_name(tx, api_name).await?;
    let visibility = record_visibility_predicate(
        principal.user.id,
        &principal.capabilities,
        &object,
        AccessMode::Write,
    );
    let Some(row) = tx
        .find_record(object.id, record.record_id, visibility, true, true)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Ok(Undone::Left("Ya no lo podés cambiar.".into()));
    };
    let created = record.action != "updated";
    if row.deleted_at.is_some() {
        return Ok(if created {
            Undone::Gone
        } else {
            Undone::Left("Se borró después de la carga.".into())
        });
    }
    let after = parse_map(&record.after);
    if row.data() != after {
        return Ok(Undone::Left("Se cambió después de la carga.".into()));
    }
    if record.action == "category" {
        let products = load_by_api_name(tx, plan::PRODUCT).await?;
        if tx
            .is_pointed_at(products.id, "familyId", row.id)
            .await
            .map_err(|e| internal(&e))?
        {
            return Ok(Undone::Left("Todavía tiene productos.".into()));
        }
    }
    if created {
        soft_delete_or_restore_in_tx(tx, principal, api_name, row.id, true, None).await?;
        Ok(Undone::Deleted)
    } else {
        let before = parse_map(record.before.as_deref().unwrap_or("{}"));
        update_in_tx(
            tx,
            principal,
            api_name,
            row.id,
            &back(&before, &after),
            None,
        )
        .await?;
        Ok(Undone::Restored)
    }
}

/// Takes a saved load back: what it created goes to the bin, what it changed returns to what it
/// was; a record changed since is left alone and said.
pub(super) async fn undo(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<ImportDto>, ApiError> {
    gate(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let mut loaded: Loaded = load(&mut tx, &principal, &id, true).await?;
    match loaded.row.status.as_str() {
        "undone" => return Ok(Json(dto(&loaded, None)?)),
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
    let mut out = ImportUndoDto {
        deleted: 0,
        restored: 0,
        left_alone: Vec::new(),
    };
    // Last first: products go before the categories they were put in.
    for record in records {
        let api_name = if record.action == "category" {
            CATEGORY.to_string()
        } else {
            loaded.row.object.clone()
        };
        tx.savepoint().await.map_err(|e| internal(&e))?;
        let undone = match undo_one(&mut tx, &principal, &api_name, &record).await {
            Ok(undone) => undone,
            Err(e) if e.status == StatusCode::FORBIDDEN => {
                return Err(ApiError::forbidden(
                    "Para deshacer la carga necesitás además el permiso de eliminar lo que creó \
                     y de cambiar lo que actualizó. No se deshizo nada.",
                ));
            }
            Err(e) if e.status.is_server_error() => return Err(e),
            Err(e) => {
                tx.rollback_to_savepoint().await.map_err(|e| internal(&e))?;
                Undone::Left(e.detail)
            }
        };
        match undone {
            Undone::Deleted => out.deleted += 1,
            Undone::Restored => out.restored += 1,
            Undone::Gone => {}
            Undone::Left(reason) => {
                let name = parse_map(&record.after)
                    .get("Name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                out.left_alone.push(ImportLeftAloneDto {
                    row: record.row_number as u32,
                    name,
                    reason,
                });
            }
        }
    }
    out.left_alone.sort_by_key(|l| l.row);
    tx.set_import_undone(loaded.row.id, &stored(&out)?)
        .await
        .map_err(|e| internal(&e))?;
    loaded.row.status = "undone".into();
    loaded.row.undo_result = Some(stored(&out)?);
    let body = dto(&loaded, None)?;
    commit(tx).await?;
    Ok(Json(body))
}
