//! `/api/v1/objects/:apiName/records` (T10b, TS routes 17-21): create, read, patch, soft delete and
//! restore of the records of an object; the list (route 16) is in `record_list`. Capabilities (S21): `object/<permission_resource>` `read`
//! (GET), `create` (POST), `edit` (PATCH), `delete` (delete AND restore, ADR-0001 D29); 401 without
//! a session, 403 problem+json without the capability. Which records a user reaches is decided by
//! ONE function, `record_visibility_predicate` (S24, T9d: OWD, owner, role hierarchy, shares,
//! rules): an invisible record is the same 404 as a missing one. Field-level security (T10d1,
//! S28, fail-closed) is decided in [`field_allowed`] only. Values are validated by `vantegrate_core_metadata::records` before any
//! write; every write appends one audit row inside its transaction. Records of the builtin
//! `Order` object use the same routes with the extra rules of `crate::orders` (lines on create,
//! read-only `orderNumber` / `status`, `items` and `totalCents` in the response).

use std::collections::HashMap;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_metadata::records::{self, RecordError, RecordField};
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::{AuditEntry, ObjectRow};
use vantegrate_core_store::records::{AccessMode, RecordRow, record_visibility_predicate};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::custom_objects::RecordDto;
use vantegrate_core_types::grants::{Action, ResourceType};

use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_objects::{contains_nul, load_by_api_name, not_found, object_body, parse_id};
use crate::custom_objects::{object_not_found, reject_unknown};
use crate::duplicates;
use crate::error::ApiError;
use crate::orders::{self, ORDER};
use crate::permission_sets::{begin, internal};
use crate::validation::Fields;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/{api_name}/records",
            post(create).get(crate::record_list::list),
        )
        .route(
            "/{api_name}/records/export",
            get(crate::sellium_export::export),
        )
        .route("/{api_name}/records/{record_id}", get(read).patch(update))
        .route("/{api_name}/records/{record_id}/delete", post(delete))
        .route("/{api_name}/records/{record_id}/restore", post(restore))
        .route(
            "/{api_name}/records/{record_id}/actions/{action}",
            post(crate::orders::action),
        )
}

// ── Shared helpers ─────────────────────────────────────────────────────────────────────────────

/// The payload key every caller with object access may read (T26, S29: Salesforce record name).
pub(crate) const ALWAYS_READABLE: &str = "Name";

pub(crate) fn record_not_found() -> ApiError {
    not_found("RECORD_NOT_FOUND", "No se encontró el registro")
}

/// A record id from the path: anything that is not a UUID cannot exist (404, never a 500).
pub(crate) fn record_id(raw: &str) -> Result<Uuid, ApiError> {
    parse_id(raw).ok_or_else(record_not_found)
}

/// Field-level security, fail-closed like Salesforce (T10d1, S28, ADR-0001 D32): THE only place
/// field access is decided. The principal may read the field `key` of the object only with the
/// field grant `<object resource>.<key>:read` (or `:edit`, which implies read) and write it only
/// with `:edit`; object-level `view_all` / `modify_all` never count (they are not field actions).
/// No grant at all means no access, whatever the object capability. The one exception is
/// [`ALWAYS_READABLE`]: like Salesforce's record name, every caller who reaches a record may read
/// its `Name` (writing it still needs the grant).
pub(crate) fn field_allowed(
    capabilities: &vantegrate_core_types::grants::CapabilitySet,
    object: &ObjectRow,
    key: &str,
    action: Action,
) -> bool {
    let resource = object.permission_resource.as_str();
    match action {
        Action::Edit => field_granted(capabilities, resource, key, Action::Edit),
        _ => {
            key == ALWAYS_READABLE
                || (key == crate::orders::ORDER_NUMBER && crate::orders::is_order(object))
                || field_granted(capabilities, resource, key, Action::Read)
        }
    }
}

/// The grant half of [`field_allowed`], shared with the modules whose objects are not records
/// (Arconte documents): `<resource>.<key>:edit` allows both actions, `:read` only reading. TS
/// accepts the grant on the payload key or on the stored name (`Tx` / `Tx__c`).
pub(crate) fn field_granted(
    capabilities: &vantegrate_core_types::grants::CapabilitySet,
    resource: &str,
    key: &str,
    action: Action,
) -> bool {
    let allows = |a| {
        [key.to_string(), format!("{key}__c")]
            .iter()
            .any(|name| capabilities.allows(ResourceType::Field, &format!("{resource}.{name}"), a))
    };
    match action {
        Action::Edit => allows(Action::Edit),
        _ => allows(Action::Read) || allows(Action::Edit),
    }
}

/// The fields the principal may read: everything else is "unknown" to every read path (projection,
/// filters, sort, search), so an unreadable field answers exactly like a missing one.
pub(crate) fn readable_fields(
    principal: &Principal,
    object: &ObjectRow,
    mut fields: Vec<RecordField>,
) -> Vec<RecordField> {
    fields.retain(|f| field_allowed(&principal.capabilities, object, f.key(), Action::Read));
    fields
}

/// The wire form of a record for this principal: only the readable fields, narrowed to
/// `projection` when given.
pub(crate) fn shape(
    principal: &Principal,
    object: &ObjectRow,
    row: &RecordRow,
    projection: Option<&[String]>,
) -> RecordDto {
    let mut data = row.data();
    data.retain(|key, _| {
        field_allowed(&principal.capabilities, object, key, Action::Read)
            && projection.is_none_or(|keys| keys.contains(key))
    });
    row.dto(data)
}

/// 403 `FORBIDDEN` with a `/data/<field>` pointer per field the principal may not edit: the keys
/// the caller wrote and, on create (`required`), every required field that has no default and is
/// not editable (the create could never succeed; Salesforce refuses it too, S29).
pub(crate) fn check_writable(
    principal: &Principal,
    object: &ObjectRow,
    keys: impl Iterator<Item = String>,
) -> Result<(), ApiError> {
    let denied: Vec<FieldError> = keys
        .filter(|k| !field_allowed(&principal.capabilities, object, k, Action::Edit))
        .map(|k| FieldError {
            pointer: format!("/data/{}", k.replace('~', "~0").replace('/', "~1")),
            detail: format!("missing capability to edit {k}"),
        })
        .collect();
    if denied.is_empty() {
        Ok(())
    } else {
        // The TS code for it is `FIELD_PERMISSION` (403).
        let mut err = ApiError::new(
            StatusCode::FORBIDDEN,
            "FIELD_PERMISSION",
            "missing field capability",
        );
        err.errors = denied;
        Err(err)
    }
}

/// The payload keys a create must be checked on: the ones written plus the required fields that
/// no default fills.
fn create_keys(fields: &[RecordField], given: Vec<String>) -> Vec<String> {
    let mut keys = given;
    for f in fields {
        let key = f.key().to_string();
        if f.required && f.default_value.is_null() && !keys.contains(&key) {
            keys.push(key);
        }
    }
    keys.sort();
    keys
}

/// What the server writes when a create leaves a standard field empty (S26): the number of an
/// order as its name, the slug of a category from its name. The field stops being required, so
/// nobody is asked for it, neither as a value nor as a grant. Returns its name.
pub(crate) fn server_written(
    object: &ObjectRow,
    fields: &mut [RecordField],
) -> Option<&'static str> {
    let written = match object.api_name.as_str() {
        "Order" if object.is_system => ALWAYS_READABLE,
        "Category" if object.is_system => SLUG,
        _ => return None,
    };
    let at = fields
        .iter()
        .position(|f| f.is_standard && f.api_name == written)?;
    fields[at].required = false;
    Some(written)
}

/// The create gate of a record written on behalf of a user outside a session (the n8n agent
/// routes, S8): the same `create` capability on the object and the same field-level `edit` check
/// a record create runs, over `written` (the payload keys the route writes; names that are not
/// fields of the object are the route's own data and are not field-governed) plus the required
/// fields no default fills. Nothing is written.
pub(crate) async fn require_create(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    written: &[&str],
) -> Result<(), ApiError> {
    principal.require(
        ResourceType::Object,
        &object.permission_resource,
        Action::Create,
    )?;
    let mut fields = tx
        .record_fields(object.id)
        .await
        .map_err(|e| internal(&e))?;
    apply_tenant_currency(tx, object, &mut fields).await?;
    server_written(object, &mut fields);
    let given: Vec<String> = written
        .iter()
        .filter(|name| field_by_key(&fields, name).is_some())
        .map(|name| (*name).to_string())
        .collect();
    check_writable(principal, object, create_keys(&fields, given).into_iter())
}

/// The payload key of the builtin Product currency field.
const PRODUCT: &str = "Product";
const SLUG: &str = "slug";
const SLUG_CHARS: usize = 80;
pub(crate) const CURRENCY_KEY: &str = "currency";

/// T59 (S34): the builtin Product's `currency` default is the tenant default currency, so a create
/// without `currency` stores it in the record data. Only the default of the field definition
/// used by this create changes: an explicit `currency` in the body wins and goes through the
/// field's own validation (the picklist), and no stored record is touched. A default filled by
/// the system is not a caller write, so field-level security is unaffected (see `given_keys`).
pub(crate) async fn apply_tenant_currency(
    tx: &mut TenantTx,
    object: &ObjectRow,
    fields: &mut [RecordField],
) -> Result<(), ApiError> {
    let Some(currency) = tenant_currency(tx, object).await? else {
        return Ok(());
    };
    if let Some(field) = fields
        .iter_mut()
        .find(|f| f.is_standard && f.key() == CURRENCY_KEY)
    {
        field.default_value = Value::String(currency);
    }
    Ok(())
}

/// The currency a new record of the object starts in: only the builtin Product has one.
pub(crate) async fn tenant_currency(
    tx: &mut TenantTx,
    object: &ObjectRow,
) -> Result<Option<String>, ApiError> {
    if !object.is_system || object.api_name != PRODUCT {
        return Ok(None);
    }
    let currency = tx.default_currency().await.map_err(|e| internal(&e))?;
    Ok(Some(currency))
}

fn record_error(e: RecordError) -> ApiError {
    let detail = e
        .issues
        .first()
        .map(|i| i.message.clone())
        .unwrap_or_default();
    let mut err = ApiError::new(StatusCode::BAD_REQUEST, e.code, detail);
    err.errors = e
        .issues
        .into_iter()
        .map(|i| FieldError {
            pointer: i.pointer,
            detail: i.message,
        })
        .collect();
    err
}

/// `{ "data": { ... } }` and nothing else (TS `.strict()`); NUL anywhere is a 400 (jsonb cannot
/// hold it).
fn data_body(body: &[u8]) -> Result<Map<String, Value>, ApiError> {
    data_body_with(body, &[]).map(|(data, _)| data)
}

/// The `data` object of a body and the whole body.
type BodyParts = (Map<String, Value>, Map<String, Value>);

/// [`data_body`] that also accepts the members of `extra` next to `data` and returns the whole
/// body (Order create takes `items`).
fn data_body_with(body: &[u8], extra: &[&str]) -> Result<BodyParts, ApiError> {
    let map = object_body(body)?;
    let mut f = Fields::new();
    let mut allowed = vec!["data"];
    allowed.extend_from_slice(extra);
    reject_unknown(&mut f, &map, &allowed);
    match map.get("data") {
        Some(Value::Object(data)) => {
            let nul = contains_nul(&Value::Object(data.clone()));
            f.check(!nul, "/data", "data must not contain NUL characters");
        }
        Some(_) => {
            f.check(false, "/data", "data must be an object");
        }
        None => {
            f.check(false, "/data", "data is required");
        }
    }
    f.finish()?;
    let data = match map.get("data") {
        Some(Value::Object(data)) => data.clone(),
        _ => Map::new(),
    };
    Ok((data, map))
}

/// The transaction, the ACTIVE object and the proof that the principal holds `action` on it.
/// Order: unknown or disabled object 404, capability 403.
pub(crate) async fn open(
    state: &AppState,
    principal: &Principal,
    api_name: &str,
    action: Action,
) -> Result<(TenantTx, ObjectRow), ApiError> {
    let mut tx = begin(state, &principal.tenant).await?;
    let object = load_by_api_name(&mut tx, api_name).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    principal.require(ResourceType::Object, &object.permission_resource, action)?;
    Ok((tx, object))
}

fn audit(
    object: &ObjectRow,
    record: &RecordRow,
    operation: &'static str,
    old: Option<Map<String, Value>>,
    new: Option<Map<String, Value>>,
    actor: Uuid,
) -> AuditEntry<'static> {
    AuditEntry {
        record_id: record.id,
        object_id: object.id,
        target_type: "record",
        operation,
        old_value: old.map(Value::Object),
        new_value: new.map(Value::Object),
        actor: Some(actor),
        object_version: object.version,
    }
}

async fn commit(tx: TenantTx) -> Result<(), ApiError> {
    tx.commit().await.map_err(|e| internal(&e))
}

// ── Checks that need the database ──────────────────────────────────────────────────────────────

fn field_by_key<'a>(fields: &'a [RecordField], key: &str) -> Option<&'a RecordField> {
    fields.iter().find(|f| f.key() == key)
}

fn pointed(status: StatusCode, code: &'static str, key: &str, detail: String) -> ApiError {
    let mut err = ApiError::new(status, code, detail.clone());
    err.errors = vec![FieldError {
        pointer: format!("/data/{}", key.replace('~', "~0").replace('/', "~1")),
        detail,
    }];
    err
}

/// `read` on the object, or `view_all` / `modify_all`, which imply it.
pub(crate) fn may_read(principal: &Principal, object: &ObjectRow) -> bool {
    [Action::Read, Action::ViewAll, Action::ModifyAll]
        .into_iter()
        .any(|a| {
            principal
                .capabilities
                .allows(ResourceType::Object, &object.permission_resource, a)
        })
}

/// Every lookup among `keys` must name a LIVE record of its target object of this tenant (422
/// `LOOKUP_TARGET_MISSING`, TS code) that the caller can READ (the same visibility predicate as
/// a read: an invisible record answers like a missing one, no existence leak); the target row is
/// share-locked until commit.
pub(crate) async fn check_lookups(
    tx: &mut TenantTx,
    principal: &Principal,
    fields: &[RecordField],
    data: &Map<String, Value>,
    keys: &[String],
) -> Result<(), ApiError> {
    for key in keys {
        let Some(field) = field_by_key(fields, key) else {
            continue;
        };
        let (Some(Value::String(raw)), Some(target)) = (
            data.get(key),
            field.config.get("objectApiName").and_then(Value::as_str),
        ) else {
            continue;
        };
        let target_object = tx
            .find_object_by_api_name(target)
            .await
            .map_err(|e| internal(&e))?;
        let live = match (parse_id(raw), target_object) {
            // Salesforce: a lookup needs `read` (or `view_all` / `modify_all`, which imply it) on the target object as well as a visible target
            // record (T24); without it the answer is the same 422 as a missing target.
            (Some(id), Some(target_object)) if may_read(principal, &target_object) => {
                let visibility = record_visibility_predicate(
                    principal.user.id,
                    &principal.capabilities,
                    &target_object,
                    AccessMode::Read,
                );
                tx.lookup_target_is_readable(&target_object, id, visibility)
                    .await
                    .map_err(|e| internal(&e))?
            }
            _ => false,
        };
        if !live {
            return Err(pointed(
                StatusCode::UNPROCESSABLE_ENTITY,
                "LOOKUP_TARGET_MISSING",
                key,
                format!("Lookup target for field \"{key}\" not found or inactive"),
            ));
        }
    }
    Ok(())
}

/// Unique fields among `keys` must not collide with another LIVE record (409 `DUPLICATE_VALUE`).
/// Each value is locked first (fixed key order), so concurrent writers of the same value are
/// serialized and the loser sees the winner's committed row.
async fn check_unique(
    tx: &mut TenantTx,
    object: &ObjectRow,
    fields: &[RecordField],
    data: &Map<String, Value>,
    keys: &[String],
    except: Option<Uuid>,
) -> Result<(), ApiError> {
    let mut keys: Vec<&String> = keys.iter().collect();
    keys.sort();
    for key in keys {
        let unique = field_by_key(fields, key).is_some_and(|f| f.is_unique);
        let Some(value) = data.get(key).filter(|_| unique) else {
            continue;
        };
        tx.lock_unique_value(object.id, key, value)
            .await
            .map_err(|e| internal(&e))?;
        let taken = tx
            .unique_value_taken(object.id, key, value, except)
            .await
            .map_err(|e| internal(&e))?;
        if taken {
            return Err(pointed(
                StatusCode::CONFLICT,
                "DUPLICATE_VALUE",
                key,
                format!("Another record already has this value for {key}"),
            ));
        }
    }
    Ok(())
}

// ── Routes ─────────────────────────────────────────────────────────────────────────────────────

/// The data a create stores for `input`: the person's field permissions, the value rules and what
/// the server writes. `written` is [`server_written`]'s answer for these `fields`.
pub(crate) fn create_data(
    principal: &Principal,
    object: &ObjectRow,
    fields: &[RecordField],
    written: Option<&str>,
    input: &Map<String, Value>,
) -> Result<Map<String, Value>, ApiError> {
    let given = records::given_keys(fields, input).map_err(record_error)?;
    check_writable(principal, object, create_keys(fields, given).into_iter())?;
    let mut data = records::prepare_create(fields, input).map_err(record_error)?;
    let empty = |v: &Value| v.as_str().is_some_and(|s| s.trim().is_empty());
    if written == Some(SLUG) && data.get(SLUG).is_none_or(empty) {
        let name = data.get(ALWAYS_READABLE).and_then(Value::as_str);
        let mut slug = crate::catalog::slugify(name.unwrap_or_default());
        slug.truncate(SLUG_CHARS);
        data.insert(SLUG.into(), Value::String(slug));
    }
    Ok(data)
}

/// The patch an update applies for `input`: field permissions, then value rules.
pub(crate) fn checked_patch(
    principal: &Principal,
    object: &ObjectRow,
    fields: &[RecordField],
    input: &Map<String, Value>,
) -> Result<Map<String, Value>, ApiError> {
    let given = records::given_keys(fields, input).map_err(record_error)?;
    check_writable(principal, object, given.into_iter())?;
    records::prepare_patch(fields, input).map_err(record_error)
}

/// Validated create payload ready to write inside an open tenant transaction.
pub(crate) async fn preview_create_in_tx(
    tx: &mut TenantTx,
    principal: &Principal,
    api_name: &str,
    input: &Map<String, Value>,
) -> Result<(ObjectRow, Map<String, Value>), ApiError> {
    let object = load_by_api_name(tx, api_name).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    principal.require(
        ResourceType::Object,
        &object.permission_resource,
        Action::Create,
    )?;
    if orders::is_order(&object) {
        return Err(ApiError::bad_request(
            "ORDER_CREATE_UNSUPPORTED",
            "Los pedidos se crean desde Sellium con sus ítems y stock.",
        ));
    }
    let mut fields = tx
        .record_fields(object.id)
        .await
        .map_err(|e| internal(&e))?;
    apply_tenant_currency(tx, &object, &mut fields).await?;
    let written = server_written(&object, &mut fields);
    let data = create_data(principal, &object, &fields, written, input)?;
    let keys: Vec<String> = data.keys().cloned().collect();
    check_lookups(tx, principal, &fields, &data, &keys).await?;
    check_unique(tx, &object, &fields, &data, &keys, None).await?;
    duplicates::check_record(tx, principal, &object, None, &data, None).await?;
    Ok((object, data))
}

/// Inserts a non-Order record inside `tx` with capability, FLS, lookup, unique and audit checks.
pub(crate) async fn create_in_tx(
    tx: &mut TenantTx,
    principal: &Principal,
    api_name: &str,
    input: &Map<String, Value>,
    origin: Option<&Value>,
) -> Result<(ObjectRow, RecordRow), ApiError> {
    let (object, data) = preview_create_in_tx(tx, principal, api_name, input).await?;
    let user = principal.user.id;
    let row = match tx.insert_record(object.id, &data, user).await {
        Ok(row) => row,
        Err(e) if e.is_foreign_key_violation() => return Err(object_not_found()),
        Err(e) => return Err(internal(&e)),
    };
    let entry = audit(&object, &row, "create", None, Some(row.data()), user);
    tx.insert_audit(&entry).await.map_err(|e| internal(&e))?;
    if let Some(origin) = origin {
        audit_origin_create(tx, user, &object, &row, origin).await?;
    }
    Ok((object, row))
}

/// The `setup_audit_trail` row of a record VantiOS created.
async fn audit_origin_create(
    tx: &mut TenantTx,
    user: Uuid,
    object: &ObjectRow,
    row: &RecordRow,
    origin: &Value,
) -> Result<(), ApiError> {
    let mut after = serde_json::json!({ "object": object.api_name });
    if let (Value::Object(extra), Some(members)) = (origin, after.as_object_mut()) {
        members.extend(extra.clone());
    }
    tx.insert_setup_audit(&vantegrate_core_store::setup_audit::SetupAuditEntry {
        actor: user,
        action: "create_record",
        section: "records",
        target_type: "record",
        target_key: &row.id.to_string(),
        before: None,
        after: Some(&after),
    })
    .await
    .map_err(|e| internal(&e))
}

/// A new Order with its lines inside `tx`: what the REST create and VantiOS both run. The caller
/// has already proved `create` on the object.
pub(crate) async fn create_order_in_tx(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    input: &Map<String, Value>,
    items: Option<&Value>,
    origin: Option<&Value>,
) -> Result<RecordRow, ApiError> {
    let mut fields = tx
        .record_fields(object.id)
        .await
        .map_err(|e| internal(&e))?;
    orders::reject_read_only(&fields, input)?;
    apply_tenant_currency(tx, object, &mut fields).await?;
    server_written(object, &mut fields);
    let given = records::given_keys(&fields, input).map_err(record_error)?;
    check_writable(principal, object, create_keys(&fields, given).into_iter())?;
    let data = records::prepare_create(&fields, input).map_err(record_error)?;
    let keys: Vec<String> = data.keys().cloned().collect();
    check_lookups(tx, principal, &fields, &data, &keys).await?;
    check_unique(tx, object, &fields, &data, &keys, None).await?;
    let user = principal.user.id;
    let items = orders::parse_items(items)?;
    let row = orders::create_order(tx, principal, object, data, &items, None).await?;
    let entry = audit(object, &row, "create", None, Some(row.data()), user);
    tx.insert_audit(&entry).await.map_err(|e| internal(&e))?;
    if let Some(origin) = origin {
        audit_origin_create(tx, user, object, &row, origin).await?;
    }
    Ok(row)
}

/// Validated update payload ready to apply inside an open tenant transaction.
pub(crate) async fn preview_update_in_tx(
    tx: &mut TenantTx,
    principal: &Principal,
    api_name: &str,
    id: Uuid,
    input: &Map<String, Value>,
) -> Result<(ObjectRow, RecordRow, Map<String, Value>, Vec<String>), ApiError> {
    let object = load_by_api_name(tx, api_name).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    principal.require(
        ResourceType::Object,
        &object.permission_resource,
        Action::Edit,
    )?;
    let fields = tx
        .record_fields(object.id)
        .await
        .map_err(|e| internal(&e))?;
    if orders::is_order(&object) {
        orders::reject_read_only(&fields, input)?;
    }
    let patch = checked_patch(principal, &object, &fields, input)?;
    let user = principal.user.id;
    let visibility =
        record_visibility_predicate(user, &principal.capabilities, &object, AccessMode::Write);
    let row = tx
        .find_record(object.id, id, visibility, false, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(record_not_found)?;
    let before = row.data();
    let (mut after, mut changed) = records::apply_patch(&before, &patch);
    if orders::is_order(&object) && !changed.is_empty() {
        let filled =
            crate::order_rules::on_update(tx, principal, &fields, &before, &mut after).await?;
        changed.extend(filled.filter(|key| !changed.contains(key)));
    }
    if !changed.is_empty() {
        crate::sellium_stock::require_for_write(principal, &object, &before, &after)?;
        check_lookups(tx, principal, &fields, &after, &changed).await?;
        check_unique(tx, &object, &fields, &after, &changed, Some(row.id)).await?;
        duplicates::check_record(tx, principal, &object, Some(&before), &after, Some(row.id))
            .await?;
    }
    Ok((object, row, after, changed))
}

/// Updates a record inside `tx` with capability, write visibility, FLS, lookup, unique and audit checks.
pub(crate) async fn update_in_tx(
    tx: &mut TenantTx,
    principal: &Principal,
    api_name: &str,
    id: Uuid,
    input: &Map<String, Value>,
    origin: Option<&Value>,
) -> Result<(ObjectRow, RecordRow, Vec<String>), ApiError> {
    let (object, row, after, changed) =
        preview_update_in_tx(tx, principal, api_name, id, input).await?;
    if changed.is_empty() {
        return Ok((object, row, changed));
    }
    let before = row.data();
    let user = principal.user.id;
    let updated = tx
        .update_record_data(row.id, &after, user)
        .await
        .map_err(|e| internal(&e))?;
    let stored = updated.data();
    let entry = audit(
        &object,
        &updated,
        "update",
        Some(before),
        Some(stored),
        user,
    );
    tx.insert_audit(&entry).await.map_err(|e| internal(&e))?;
    if let Some(origin) = origin {
        let mut audit_after = serde_json::json!({
            "object": object.api_name,
            "changed": changed,
        });
        if let (Value::Object(extra), Some(members)) = (origin, audit_after.as_object_mut()) {
            members.extend(extra.clone());
        }
        tx.insert_setup_audit(&vantegrate_core_store::setup_audit::SetupAuditEntry {
            actor: user,
            action: "update_record",
            section: "records",
            target_type: "record",
            target_key: &updated.id.to_string(),
            before: None,
            after: Some(&audit_after),
        })
        .await
        .map_err(|e| internal(&e))?;
    }
    Ok((object, updated, changed))
}

/// 201 with the record (an Order: with its lines, `items` in the body). Order: body 400, object
/// 404, capability 403, Order read-only members 400, value rules 400, lookups 422, unique 409,
/// Order products 404.
async fn create(
    State(state): State<AppState>,
    principal: Principal,
    Path(api_name): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let extra: &[&str] = if api_name == ORDER { &["items"] } else { &[] };
    let (input, whole) = data_body_with(&body, extra)?;
    let (mut tx, object) = open(&state, &principal, &api_name, Action::Create).await?;
    let row = if orders::is_order(&object) {
        let items = whole.get("items");
        create_order_in_tx(&mut tx, &principal, &object, &input, items, None).await?
    } else {
        create_in_tx(&mut tx, &principal, &api_name, &input, None)
            .await?
            .1
    };
    let res = respond(
        &mut tx,
        &principal,
        &object,
        &row,
        None,
        StatusCode::CREATED,
    )
    .await?;
    commit(tx).await?;
    Ok(res)
}

/// 200 with the record (`?fields=a,b` narrows `data`, `Name` is always kept: 422 `INVALID_FIELD` /
/// `INVALID_FIELDS_LIMIT`); 404 for a missing, deleted or invisible record.
async fn read(
    State(state): State<AppState>,
    principal: Principal,
    Path((api_name, raw_id)): Path<(String, String)>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let id = record_id(&raw_id)?;
    let (mut tx, object) = open(&state, &principal, &api_name, Action::Read).await?;
    let fields = tx
        .record_fields(object.id)
        .await
        .map_err(|e| internal(&e))?;
    let readable = readable_fields(&principal, &object, fields);
    let projection = records::projection(&readable, query.get("fields").map(String::as_str))
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, e.code, e.message))?;
    let visibility = record_visibility_predicate(
        principal.user.id,
        &principal.capabilities,
        &object,
        AccessMode::Read,
    );
    let row = tx
        .find_record(object.id, id, visibility, false, false)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(record_not_found)?;
    respond(
        &mut tx,
        &principal,
        &object,
        &row,
        projection.as_deref(),
        StatusCode::OK,
    )
    .await
}

/// The record as the body of a 200/201: a plain record, or for an Order the record plus `items`
/// and `totalCents`.
async fn respond(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    row: &RecordRow,
    projection: Option<&[String]>,
    status: StatusCode,
) -> Result<Response, ApiError> {
    if orders::is_order(object) {
        return orders::respond(tx, principal, object, row, projection, status).await;
    }
    let mut record = [shape(principal, object, row, projection)];
    crate::media::attach_pictures(tx, principal, object, &mut record).await?;
    let [record] = record;
    Ok((status, Json(record)).into_response())
}

/// 200 with the record after merging the named fields; equal values change nothing (no write, no
/// audit row, no timestamp).
async fn update(
    State(state): State<AppState>,
    principal: Principal,
    Path((api_name, raw_id)): Path<(String, String)>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let id = record_id(&raw_id)?;
    let input = data_body(&body)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let (object, updated, changed) =
        update_in_tx(&mut tx, &principal, &api_name, id, &input, None).await?;
    let res = respond(&mut tx, &principal, &object, &updated, None, StatusCode::OK).await?;
    if !changed.is_empty() {
        commit(tx).await?;
    }
    Ok(res)
}

/// 204; 409 `RECORD_ALREADY_DELETED`. The row is kept (`deleted_at`), its audit row holds the
/// full snapshot.
async fn delete(
    State(state): State<AppState>,
    principal: Principal,
    Path((api_name, raw_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    soft_delete_or_restore(&state, &principal, &api_name, &raw_id, true).await
}

/// 204; 409 `RECORD_NOT_ACTIVE_DELETED`, 409 `DUPLICATE_VALUE` when a unique value was taken
/// meanwhile. Needs `delete` like the delete route (an undo of it, D29).
async fn restore(
    State(state): State<AppState>,
    principal: Principal,
    Path((api_name, raw_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    soft_delete_or_restore(&state, &principal, &api_name, &raw_id, false).await
}

async fn soft_delete_or_restore(
    state: &AppState,
    principal: &Principal,
    api_name: &str,
    raw_id: &str,
    deleting: bool,
) -> Result<StatusCode, ApiError> {
    let id = record_id(raw_id)?;
    let mut tx = begin(state, &principal.tenant).await?;
    soft_delete_or_restore_in_tx(&mut tx, principal, api_name, id, deleting, None).await?;
    commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The record a soft delete or restore acted on, as VantiOS words it.
pub(crate) struct DeletedRecord {
    /// The record's `Name`, which every caller who reaches a record may read.
    pub name: Option<String>,
}

/// The soft delete (`deleting`) or the restore inside the caller's transaction (the caller
/// commits): the REST routes and VantiOS' confirmation both run exactly this. It checks the active
/// object, the `delete` capability on it, the write visibility, the record's state and (restoring)
/// the unique values, writes the record audit row and, with an `origin` (VantiOS), a
/// `setup_audit_trail` row tagged with it.
pub(crate) async fn soft_delete_or_restore_in_tx(
    tx: &mut TenantTx,
    principal: &Principal,
    api_name: &str,
    id: Uuid,
    deleting: bool,
    origin: Option<&Value>,
) -> Result<DeletedRecord, ApiError> {
    let object = load_by_api_name(tx, api_name).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    principal.require(
        ResourceType::Object,
        &object.permission_resource,
        Action::Delete,
    )?;
    let user = principal.user.id;
    let visibility =
        record_visibility_predicate(user, &principal.capabilities, &object, AccessMode::Write);
    let row = tx
        .find_record(object.id, id, visibility, true, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(record_not_found)?;
    let data = row.data();
    let is_deleted = row.deleted_at.is_some();
    if deleting && is_deleted {
        return Err(ApiError::conflict(
            "RECORD_ALREADY_DELETED",
            "Record is already deleted",
        ));
    }
    if !deleting && !is_deleted {
        return Err(ApiError::conflict(
            "RECORD_NOT_ACTIVE_DELETED",
            "Record is not deleted",
        ));
    }
    if !deleting {
        let fields = tx
            .record_fields(object.id)
            .await
            .map_err(|e| internal(&e))?;
        let keys: Vec<String> = data.keys().cloned().collect();
        check_unique(tx, &object, &fields, &data, &keys, Some(row.id)).await?;
        duplicates::check_restore(tx, principal, &object, &data, row.id).await?;
    }
    let name = data
        .get(ALWAYS_READABLE)
        .and_then(Value::as_str)
        .map(str::to_string);
    let updated = tx
        .set_record_deleted(row.id, deleting, user)
        .await
        .map_err(|e| internal(&e))?;
    let entry = if deleting {
        audit(&object, &updated, "delete", Some(data), None, user)
    } else {
        audit(&object, &updated, "restore", None, Some(data), user)
    };
    tx.insert_audit(&entry).await.map_err(|e| internal(&e))?;
    if let Some(origin) = origin {
        let mut after = serde_json::json!({
            "object": object.api_name,
            "deleted": deleting,
        });
        if let (Value::Object(extra), Some(members)) = (origin, after.as_object_mut()) {
            members.extend(extra.clone());
        }
        tx.insert_setup_audit(&vantegrate_core_store::setup_audit::SetupAuditEntry {
            actor: user,
            action: if deleting {
                "delete_record"
            } else {
                "restore_record"
            },
            section: "records",
            target_type: "record",
            target_key: &id.to_string(),
            before: None,
            after: Some(&after),
        })
        .await
        .map_err(|e| internal(&e))?;
    }
    Ok(DeletedRecord { name })
}
