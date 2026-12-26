//! The record create and update of `crate::records`, for thousands at once (sellium-excel). The
//! permissions and value rules are the same functions; what is written (record, stock ledger,
//! field index, audit row) is the same rows, in sets, so the transaction that holds its locks is
//! short. Uniqueness is asked once, at the end: [`check_written`] must run before the commit.
//!
//! Orders are not written this way: their rules live in `crate::orders`.

use std::collections::{HashMap, HashSet};

use axum::http::StatusCode;
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_metadata::records::{self, RecordField};
use vantegrate_core_store::custom_objects::{AuditEntry, ObjectRow};
use vantegrate_core_store::records::{AccessMode, Visibility, record_visibility_predicate};
use vantegrate_core_store::sellium_imports::MatchKey;
use vantegrate_core_store::{TenantTx, new_id};
use vantegrate_core_types::grants::{Action, ResourceType};

use crate::capability::Principal;
use crate::custom_objects::{load_by_api_name, object_not_found};
use crate::error::ApiError;
use crate::permission_sets::internal;
use crate::records::{self as api, record_not_found};

const PRODUCT: &str = "Product";
const CUSTOMER: &str = "Customer";
const STOCK: &str = "stock";
/// Rows in one statement.
const CHUNK: usize = 1_000;
/// Rows checked before letting other requests run.
const BREATHE: usize = 500;
/// New records after which the planner's statistics are refreshed (migration 0104).
const REFRESH_FROM: usize = 100;

/// A row of a load that could not be written; `at` is the caller's number for it.
pub(crate) struct Failed {
    pub at: u32,
    pub error: ApiError,
}

fn failed(at: u32) -> impl Fn(ApiError) -> Failed {
    move |error| Failed { at, error }
}

/// One record written.
#[derive(Clone)]
pub(crate) struct Written {
    pub at: u32,
    pub id: Uuid,
    /// The data before an update.
    pub before: Option<Map<String, Value>>,
    pub after: Map<String, Value>,
}

/// The active object and its fields, with the capability `action` proved.
async fn open(
    tx: &mut TenantTx,
    principal: &Principal,
    api_name: &str,
    action: Action,
) -> Result<(ObjectRow, Vec<RecordField>), ApiError> {
    let object = load_by_api_name(tx, api_name).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    principal.require(ResourceType::Object, &object.permission_resource, action)?;
    let fields = tx
        .record_fields(object.id)
        .await
        .map_err(|e| internal(&e))?;
    Ok((object, fields))
}

/// The lookups already proved readable, so each value is asked once.
#[derive(Default)]
struct Lookups(HashSet<(String, String)>);

impl Lookups {
    async fn check(
        &mut self,
        tx: &mut TenantTx,
        principal: &Principal,
        fields: &[RecordField],
        data: &Map<String, Value>,
        keys: &[String],
    ) -> Result<(), ApiError> {
        for key in keys {
            let Some(value) = data.get(key).and_then(Value::as_str) else {
                continue;
            };
            let seen = (key.clone(), value.to_string());
            if !self.0.contains(&seen) {
                api::check_lookups(tx, principal, fields, data, std::slice::from_ref(key)).await?;
                self.0.insert(seen);
            }
        }
        Ok(())
    }
}

fn entry(
    object: &ObjectRow,
    record: Uuid,
    operation: &'static str,
    old: Option<Map<String, Value>>,
    new: Option<Map<String, Value>>,
    actor: Uuid,
) -> AuditEntry<'static> {
    AuditEntry {
        record_id: record,
        object_id: object.id,
        target_type: "record",
        operation,
        old_value: old.map(Value::Object),
        new_value: new.map(Value::Object),
        actor: Some(actor),
        object_version: object.version,
    }
}

async fn stored(
    tx: &mut TenantTx,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, Map<String, Value>>, ApiError> {
    Ok(tx
        .stored_records(ids)
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .map(|r| (r.id, r.data()))
        .collect())
}

/// Creates one record per row, as `records::create_in_tx` would.
pub(crate) async fn create_many(
    tx: &mut TenantTx,
    principal: &Principal,
    api_name: &str,
    rows: Vec<(u32, Map<String, Value>)>,
) -> Result<Vec<Written>, Failed> {
    let Some(first) = rows.first().map(|r| r.0) else {
        return Ok(Vec::new());
    };
    let (object, mut fields) = open(tx, principal, api_name, Action::Create)
        .await
        .map_err(failed(first))?;
    api::apply_tenant_currency(tx, &object, &mut fields)
        .await
        .map_err(failed(first))?;
    let written = api::server_written(&object, &mut fields);
    let mut lookups = Lookups::default();
    let mut ats = Vec::with_capacity(rows.len());
    let mut ids = Vec::with_capacity(rows.len());
    let mut data = Vec::with_capacity(rows.len());
    for (done, (at, input)) in rows.into_iter().enumerate() {
        let new =
            api::create_data(principal, &object, &fields, written, &input).map_err(failed(at))?;
        let keys: Vec<String> = new.keys().cloned().collect();
        lookups
            .check(tx, principal, &fields, &new, &keys)
            .await
            .map_err(failed(at))?;
        // A product's code is asked for all at once, at the end.
        if object.api_name == CUSTOMER {
            crate::duplicates::check_record(tx, principal, &object, None, &new, None)
                .await
                .map_err(failed(at))?;
        }
        ats.push(at);
        ids.push(new_id());
        data.push(Value::Object(new).to_string());
        if done % BREATHE == BREATHE - 1 {
            tokio::task::yield_now().await;
        }
    }
    let user = principal.user.id;
    let db = |e| Failed {
        at: first,
        error: internal(&e),
    };
    tx.defer_sku_checks(true).await.map_err(db)?;
    for (ids, data) in ids.chunks(CHUNK).zip(data.chunks(CHUNK)) {
        tx.insert_records(object.id, ids, data, user)
            .await
            .map_err(db)?;
    }
    if ids.len() >= REFRESH_FROM {
        tx.refresh_record_statistics().await.map_err(db)?;
    }
    tx.sync_field_indexes(&ids).await.map_err(db)?;
    if object.is_system && object.api_name == PRODUCT {
        tx.start_product_stocks(&ids, Some(user), true)
            .await
            .map_err(db)?;
    }
    tx.defer_sku_checks(false).await.map_err(db)?;
    let mut after = stored(tx, &ids).await.map_err(failed(first))?;
    let out: Vec<Written> = ats
        .into_iter()
        .zip(ids)
        .map(|(at, id)| Written {
            at,
            id,
            before: None,
            after: after.remove(&id).unwrap_or_default(),
        })
        .collect();
    let audits: Vec<AuditEntry<'_>> = out
        .iter()
        .map(|w| entry(&object, w.id, "create", None, Some(w.after.clone()), user))
        .collect();
    tx.insert_audits(&audits).await.map_err(db)?;
    Ok(out)
}

/// What an update of many did.
pub(crate) struct Updated {
    /// Only the records something changed in.
    pub written: Vec<Written>,
    /// The rows left alone, when the caller asked for that instead of failing.
    pub skipped: Vec<Failed>,
}

/// A row that is wrong in itself, not the person's permissions nor our fault.
fn skippable(error: &ApiError) -> bool {
    error.status != StatusCode::FORBIDDEN && !error.status.is_server_error()
}

/// One change accepted: `(row, id, before, after)`.
type Change = (u32, Uuid, Map<String, Value>, Map<String, Value>);

/// Patches one record per row, as `records::update_in_tx` would. `skip`: a row that cannot be
/// written is left and said, instead of failing all.
pub(crate) async fn update_many(
    tx: &mut TenantTx,
    principal: &Principal,
    api_name: &str,
    rows: Vec<(u32, Uuid, Map<String, Value>)>,
    skip: bool,
) -> Result<Updated, Failed> {
    let mut skipped = Vec::new();
    let Some(first) = rows.first().map(|r| r.0) else {
        return Ok(Updated {
            written: Vec::new(),
            skipped,
        });
    };
    let (object, fields) = open(tx, principal, api_name, Action::Edit)
        .await
        .map_err(failed(first))?;
    let user = principal.user.id;
    let db = |e| Failed {
        at: first,
        error: internal(&e),
    };
    let visibility =
        record_visibility_predicate(user, &principal.capabilities, &object, AccessMode::Write);
    // Locked in id order, then read: nothing changes under the patch.
    let wanted: Vec<Uuid> = rows.iter().map(|r| r.1).collect();
    let mut found: HashMap<Uuid, Map<String, Value>> = tx
        .find_records(object.id, &wanted, visibility, true)
        .await
        .map_err(db)?
        .into_iter()
        .filter(|r| r.deleted_at.is_none())
        .map(|r| (r.id, r.data()))
        .collect();
    let mut lookups = Lookups::default();
    let mut changes: Vec<Change> = Vec::new();
    for (done, (at, id, input)) in rows.into_iter().enumerate() {
        let checked = async {
            let patch = api::checked_patch(principal, &object, &fields, &input)?;
            let before = found.remove(&id).ok_or_else(record_not_found)?;
            let (after, changed) = records::apply_patch(&before, &patch);
            if changed.is_empty() {
                return Ok(None);
            }
            crate::sellium_stock::require_for_write(principal, &object, &before, &after)?;
            lookups
                .check(tx, principal, &fields, &after, &changed)
                .await?;
            if object.api_name == CUSTOMER {
                crate::duplicates::check_record(
                    tx,
                    principal,
                    &object,
                    Some(&before),
                    &after,
                    Some(id),
                )
                .await?;
            }
            Ok::<_, ApiError>(Some((before, after)))
        }
        .await;
        match checked {
            Ok(Some((before, after))) => changes.push((at, id, before, after)),
            Ok(None) => {}
            Err(error) if skip && skippable(&error) => skipped.push(Failed { at, error }),
            Err(error) => return Err(Failed { at, error }),
        }
        if done % BREATHE == BREATHE - 1 {
            tokio::task::yield_now().await;
        }
    }
    let product = object.is_system && object.api_name == PRODUCT;
    // A row left out keeps its value, which may be the one another row was to take.
    let mut settled = !skip;
    while !settled {
        let before = skipped.len();
        if product {
            leave_taken_codes(tx, &object, &mut changes, &mut skipped)
                .await
                .map_err(failed(first))?;
        }
        leave_taken_values(tx, &object, &fields, &mut changes, &mut skipped)
            .await
            .map_err(failed(first))?;
        settled = skipped.len() == before;
    }
    if changes.is_empty() {
        return Ok(Updated {
            written: Vec::new(),
            skipped,
        });
    }
    let ids: Vec<Uuid> = changes.iter().map(|c| c.1).collect();
    let data: Vec<String> = changes
        .iter()
        .map(|c| Value::Object(c.3.clone()).to_string())
        .collect();
    // As `update_record_data`: the ledger knows the old number before the record forgets it,
    // the new number is a count, and the record ends up saying what the ledger says.
    let moved: Vec<&Change> = changes
        .iter()
        .filter(|c| product && c.2.get(STOCK) != c.3.get(STOCK))
        .collect();
    let stock_ids: Vec<Uuid> = moved.iter().map(|c| c.1).collect();
    let (counted, counts): (Vec<Uuid>, Vec<i32>) = moved
        .iter()
        .filter_map(|c| Some((c.1, crate::sellium_stock::units(c.3.get(STOCK))?)))
        .unzip();
    tx.defer_sku_checks(true).await.map_err(db)?;
    if !stock_ids.is_empty() {
        tx.start_product_stocks(&stock_ids, None, false)
            .await
            .map_err(db)?;
    }
    for (ids, data) in ids.chunks(CHUNK).zip(data.chunks(CHUNK)) {
        tx.set_records_data(ids, data, user).await.map_err(db)?;
    }
    if !counted.is_empty() {
        tx.count_product_stocks(&counted, &counts, user)
            .await
            .map_err(db)?;
    }
    if !stock_ids.is_empty() {
        tx.mirror_stocks(&stock_ids, Some(user)).await.map_err(db)?;
    }
    tx.sync_field_indexes(&ids).await.map_err(db)?;
    tx.defer_sku_checks(false).await.map_err(db)?;
    let mut now = stored(tx, &ids).await.map_err(failed(first))?;
    let written: Vec<Written> = changes
        .into_iter()
        .map(|(at, id, before, _)| Written {
            at,
            id,
            before: Some(before),
            after: now.remove(&id).unwrap_or_default(),
        })
        .collect();
    let audits: Vec<AuditEntry<'_>> = written
        .iter()
        .map(|w| {
            let after = Some(w.after.clone());
            entry(&object, w.id, "update", w.before.clone(), after, user)
        })
        .collect();
    tx.insert_audits(&audits).await.map_err(db)?;
    Ok(Updated { written, skipped })
}

fn code_taken(sku: &str) -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        "DUPLICATE_SKU",
        format!("El SKU «{sku}» ya lo tiene otro producto."),
    )
}

/// Leaves out the changes that would take back a code another product holds now.
async fn leave_taken_codes(
    tx: &mut TenantTx,
    object: &ObjectRow,
    changes: &mut Vec<Change>,
    skipped: &mut Vec<Failed>,
) -> Result<(), ApiError> {
    let taking: Vec<(Uuid, String)> = changes
        .iter()
        .filter(|c| c.2.get("sku") != c.3.get("sku"))
        .filter_map(|c| Some((c.1, c.3.get("sku")?.as_str()?.to_string())))
        .collect();
    if taking.is_empty() {
        return Ok(());
    }
    let codes: Vec<String> = taking.iter().map(|t| t.1.clone()).collect();
    let changing: HashSet<Uuid> = taking.iter().map(|t| t.0).collect();
    let held: HashMap<Uuid, String> = tx
        .match_records(
            object.id,
            MatchKey::Sku,
            &codes,
            Visibility::All,
            Visibility::All,
        )
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .filter(|m| !changing.contains(&m.id))
        .map(|m| {
            let (id, code) = &taking[m.at as usize];
            (*id, code.clone())
        })
        .collect();
    changes.retain(|c| match held.get(&c.1) {
        Some(code) => {
            skipped.push(Failed {
                at: c.0,
                error: code_taken(code),
            });
            false
        }
        None => true,
    });
    Ok(())
}

/// Leaves out the changes that would take back a unique value another record holds now.
async fn leave_taken_values(
    tx: &mut TenantTx,
    object: &ObjectRow,
    fields: &[RecordField],
    changes: &mut Vec<Change>,
    skipped: &mut Vec<Failed>,
) -> Result<(), ApiError> {
    for field in fields.iter().filter(|f| f.is_unique) {
        let key = field.key();
        let taking: Vec<(Uuid, String)> = changes
            .iter()
            .filter(|c| c.2.get(key) != c.3.get(key))
            .filter_map(|c| Some((c.1, c.3.get(key).filter(|v| !v.is_null())?.to_string())))
            .collect();
        if taking.is_empty() {
            continue;
        }
        let values: Vec<String> = taking.iter().map(|t| t.1.clone()).collect();
        let changing: HashSet<Uuid> = changes
            .iter()
            .filter(|c| c.2.get(key) != c.3.get(key))
            .map(|c| c.1)
            .collect();
        let held: HashSet<Uuid> = tx
            .value_holders(object.id, key, &values)
            .await
            .map_err(|e| internal(&e))?
            .into_iter()
            .filter(|(_, holder)| !changing.contains(holder))
            .map(|(at, _)| taking[at as usize].0)
            .collect();
        changes.retain(|c| {
            let left = held.contains(&c.1);
            if left {
                skipped.push(Failed {
                    at: c.0,
                    error: ApiError::new(
                        StatusCode::CONFLICT,
                        "DUPLICATE_VALUE",
                        "Otro registro ya tiene el valor que este tenía antes.",
                    ),
                });
            }
            !left
        });
    }
    Ok(())
}

/// Sends records to the bin, as `records::soft_delete_or_restore_in_tx` would; the caller holds
/// their row locks and knows they are live. Returns how many.
pub(crate) async fn delete_many(
    tx: &mut TenantTx,
    principal: &Principal,
    api_name: &str,
    rows: Vec<(Uuid, Map<String, Value>)>,
) -> Result<u32, ApiError> {
    if rows.is_empty() {
        return Ok(0);
    }
    let (object, _) = open(tx, principal, api_name, Action::Delete).await?;
    let ids: Vec<Uuid> = rows.iter().map(|r| r.0).collect();
    tx.bin_records(&ids).await.map_err(|e| internal(&e))?;
    let count = ids.len() as u32;
    let audits: Vec<AuditEntry<'_>> = rows
        .into_iter()
        .map(|(id, data)| entry(&object, id, "delete", Some(data), None, principal.user.id))
        .collect();
    tx.insert_audits(&audits).await.map_err(|e| internal(&e))?;
    Ok(count)
}

/// The unique values and product codes of what was written, asked once. The locks it takes last
/// until the commit, so it goes right before it. `Err` names the row that collides.
pub(crate) async fn check_written(
    tx: &mut TenantTx,
    api_name: &str,
    written: &[Written],
) -> Result<(), Failed> {
    if written.is_empty() {
        return Ok(());
    }
    let first = written[0].at;
    let object = load_by_api_name(tx, api_name)
        .await
        .map_err(failed(first))?;
    let fields = tx.record_fields(object.id).await.map_err(|e| Failed {
        at: first,
        error: internal(&e),
    })?;
    let ids: Vec<Uuid> = written.iter().map(|w| w.id).collect();
    let row = |id: Uuid| written.iter().find(|w| w.id == id);
    let db = |e| Failed {
        at: first,
        error: internal(&e),
    };
    let mut unique: Vec<&str> = fields
        .iter()
        .filter(|f| f.is_unique)
        .map(|f| f.key())
        .collect();
    unique.sort_unstable();
    for key in unique {
        let taken = tx
            .check_unique_values(object.id, key, &ids)
            .await
            .map_err(db)?;
        if let Some(w) = taken.first().and_then(|id| row(*id)) {
            let label = tx
                .list_fields(object.id)
                .await
                .map_err(db)?
                .into_iter()
                .find(|f| vantegrate_core_metadata::records::payload_key(&f.api_name) == key)
                .map_or_else(|| key.to_string(), |f| f.label);
            return Err(Failed {
                at: w.at,
                error: ApiError::new(
                    StatusCode::CONFLICT,
                    "DUPLICATE_VALUE",
                    format!("Otro registro ya tiene ese valor en «{label}»."),
                ),
            });
        }
    }
    if object.is_system && object.api_name == PRODUCT {
        // Only the codes taken now: an old repeated one is left as it is, as a normal edit does.
        let taking: Vec<Uuid> = written
            .iter()
            .filter(|w| {
                let code = |d: &Map<String, Value>| {
                    d.get("sku")
                        .and_then(Value::as_str)
                        .map(|s| s.trim().to_lowercase())
                };
                w.before.as_ref().is_none_or(|b| code(b) != code(&w.after))
            })
            .map(|w| w.id)
            .collect();
        let taken = tx
            .check_product_skus(object.id, &taking)
            .await
            .map_err(db)?;
        if let Some(w) = taken.iter().filter_map(|id| row(*id)).min_by_key(|w| w.at) {
            let sku = w.after.get("sku").and_then(Value::as_str);
            return Err(Failed {
                at: w.at,
                error: code_taken(sku.unwrap_or_default()),
            });
        }
    }
    Ok(())
}
