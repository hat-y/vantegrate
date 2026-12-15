//! `/api/v1/admin/custom-objects/objects/:id/fields` (T10a, TS routes 9-13). `setup:manage`-gated
//! (S23). Config and default values go through the field-type strategies of `core-metadata`
//! (TS `validateConfigShape` / `compileZod`); every rule is answered as 400 before the database
//! (ADR-0001 D28). Every field write locks the object row first, bumps its version and audits.

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::{Map, Value, json};
use uuid::Uuid;
use vantegrate_core_metadata::field_types::{FieldKind, validate_config, validate_value};
use vantegrate_core_metadata::names::{field_api_name, is_builtin_field, is_identifier};
use vantegrate_core_metadata::records::payload_key;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::{
    AuditEntry, FieldChanges, FieldRow, NewField, ObjectRow,
};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::custom_objects::{FieldDefinition, FieldList};
use vantegrate_core_types::grants::{Action, ActionMask};

use crate::app::AppState;
use crate::capability::{RequireCapability, SetupManage};
use crate::custom_objects::{
    MAX_LABEL_CHARS, actor, audit, bool_member, contains_nul, load_object, name_error, not_found,
    object_body, object_not_found, parse_id, reject_unknown, text_member,
};
use crate::error::{ApiError, code};
use crate::permission_sets::{begin, internal};
use crate::validation::Fields;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/objects/{id}/fields", get(list).post(create))
        .route(
            "/objects/{id}/fields/{field_id}",
            axum::routing::patch(update),
        )
        .route("/objects/{id}/fields/{field_id}/disable", post(disable))
        .route("/objects/{id}/fields/{field_id}/restore", post(restore))
}

pub(crate) fn field_not_found() -> ApiError {
    not_found("FIELD_NOT_FOUND", "No se encontró el campo")
}

fn invalid(pointer: &str, detail: impl Into<String>) -> ApiError {
    ApiError::validation(vec![FieldError {
        pointer: pointer.into(),
        detail: detail.into(),
    }])
}

/// The field list of an object, in TS order (display order, then api name).
pub(crate) async fn field_list(
    tx: &mut TenantTx,
    object: &ObjectRow,
    only_active: bool,
) -> Result<FieldList, ApiError> {
    let rows = tx.list_fields(object.id).await.map_err(|e| internal(&e))?;
    let items: Vec<FieldDefinition> = rows
        .iter()
        .filter(|f| f.is_active || !only_active)
        .map(FieldRow::dto)
        .collect();
    Ok(FieldList {
        total: items.len() as i64,
        items,
    })
}

/// Listing is allowed for a disabled object too (ADR-0001 D28; TS answered 404 for it).
async fn list(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
) -> Result<Json<FieldList>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let object = load_object(&mut tx, &id, false).await?;
    Ok(Json(field_list(&mut tx, &object, false).await?))
}

/// The two ids of a field route: 404 `OBJECT_NOT_FOUND` / `FIELD_NOT_FOUND` for malformed ones.
fn ids(object: &str, field: &str) -> Result<(Uuid, Uuid), ApiError> {
    let object = parse_id(object).ok_or_else(object_not_found)?;
    let field = parse_id(field).ok_or_else(field_not_found)?;
    Ok((object, field))
}

/// Members of `POST .../fields` after shape validation.
struct NewFieldInput {
    api_name: String,
    label: String,
    kind: FieldKind,
    required: bool,
    is_unique: bool,
    is_indexed: bool,
    display_order: i32,
    default_value: Value,
    config: Value,
    /// `fieldAccess`: `(permissionSetKey, read, edit)`, shape-checked.
    field_access: Vec<(String, bool, bool)>,
}

/// Most extra sets one field create may name.
const MAX_FIELD_ACCESS: usize = 100;

/// `fieldAccess: [{permissionSetKey, read, edit}]` (S29): strict members, `read`/`edit` booleans
/// (default false), a key once; `edit` implies `read` when stored.
fn field_access(f: &mut Fields, map: &Map<String, Value>) -> Vec<(String, bool, bool)> {
    let mut out: Vec<(String, bool, bool)> = Vec::new();
    let Some(v) = map.get("fieldAccess") else {
        return out;
    };
    let Some(items) = v.as_array() else {
        f.check(false, "/fieldAccess", "fieldAccess must be an array");
        return out;
    };
    f.check(
        items.len() <= MAX_FIELD_ACCESS,
        "/fieldAccess",
        "fieldAccess has too many entries",
    );
    for (i, item) in items.iter().take(MAX_FIELD_ACCESS).enumerate() {
        let at = format!("/fieldAccess/{i}");
        let Some(entry) = item.as_object() else {
            f.check(false, &at, "each entry must be an object");
            continue;
        };
        for k in entry.keys() {
            f.check(
                ["permissionSetKey", "read", "edit"].contains(&k.as_str()),
                &format!("{at}/{}", k.replace('~', "~0").replace('/', "~1")),
                "unknown member",
            );
        }
        let key = entry.get("permissionSetKey").and_then(Value::as_str);
        let pointer = format!("{at}/permissionSetKey");
        f.check(
            key.is_some_and(|k| !k.is_empty() && k.len() <= 63 && !k.contains('\0')),
            &pointer,
            "permissionSetKey must be a permission set key",
        );
        let flag = |name: &str, f: &mut Fields| match entry.get(name) {
            None => false,
            Some(Value::Bool(b)) => *b,
            Some(_) => {
                f.check(
                    false,
                    &format!("{at}/{name}"),
                    &format!("{name} must be a boolean"),
                );
                false
            }
        };
        let (read, edit) = (flag("read", f), flag("edit", f));
        if let Some(key) = key {
            f.check(
                !out.iter().any(|(k, _, _)| k == key),
                &pointer,
                "permissionSetKey is repeated",
            );
            out.push((key.to_string(), read, edit));
        }
    }
    out
}

fn display_order(f: &mut Fields, map: &Map<String, Value>) -> Option<i32> {
    let v = map.get("displayOrder")?;
    let n = v.as_i64().or_else(|| {
        v.as_f64()
            .filter(|n| n.fract() == 0.0 && n.abs() < 1e15)
            .map(|n| n as i64)
    });
    match n.and_then(|n| i32::try_from(n).ok()) {
        Some(n) => Some(n),
        None => {
            f.check(
                false,
                "/displayOrder",
                "displayOrder must be a 32-bit integer",
            );
            None
        }
    }
}

fn parse_new_field(body: &[u8]) -> Result<NewFieldInput, ApiError> {
    let map = object_body(body)?;
    let mut f = Fields::new();
    let members = [
        "apiName",
        "label",
        "kind",
        "required",
        "isUnique",
        "defaultValue",
        "config",
        "isIndexed",
        "displayOrder",
        "fieldAccess",
    ];
    reject_unknown(&mut f, &map, &members);
    let api_name = text_member(&mut f, &map, "apiName", true, 80);
    let label = text_member(&mut f, &map, "label", true, MAX_LABEL_CHARS);
    let kind = match map.get("kind") {
        Some(Value::String(s)) => FieldKind::parse(s),
        _ => None,
    };
    f.check(
        kind.is_some(),
        "/kind",
        "kind must be one of text, number, date, boolean, picklist, lookup, image, link",
    );
    let required = bool_member(&mut f, &map, "required").unwrap_or(false);
    let is_unique = bool_member(&mut f, &map, "isUnique").unwrap_or(false);
    let is_indexed = bool_member(&mut f, &map, "isIndexed").unwrap_or(false);
    let display_order = display_order(&mut f, &map).unwrap_or(0);
    let default_value = map.get("defaultValue").cloned().unwrap_or(Value::Null);
    let config = map.get("config").cloned().unwrap_or_else(|| json!({}));
    f.check(
        !contains_nul(&default_value),
        "/defaultValue",
        "defaultValue must not contain NUL characters",
    );
    f.check(
        !contains_nul(&config),
        "/config",
        "config must not contain NUL characters",
    );
    let field_access = field_access(&mut f, &map);
    f.finish()?;
    Ok(NewFieldInput {
        api_name: api_name.unwrap_or_default(),
        label: label.unwrap_or_default(),
        kind: kind.unwrap_or(FieldKind::Text),
        required,
        is_unique,
        is_indexed,
        display_order,
        default_value,
        config,
        field_access,
    })
}

/// Bumps the object version and appends the audit row of one field change.
async fn record(
    tx: &mut TenantTx,
    object: &ObjectRow,
    actor: Uuid,
    operation: &str,
    old: Option<&FieldRow>,
    new: &FieldRow,
) -> Result<(), ApiError> {
    record_with(tx, object, actor, operation, old, new, None).await
}

/// [`record`] with the field access granted by the same write (`fieldAccess` in the new value).
async fn record_with(
    tx: &mut TenantTx,
    object: &ObjectRow,
    actor: Uuid,
    operation: &str,
    old: Option<&FieldRow>,
    new: &FieldRow,
    access: Option<Value>,
) -> Result<(), ApiError> {
    let version = tx
        .bump_object_version(object.id)
        .await
        .map_err(|e| internal(&e))?;
    audit(
        tx,
        AuditEntry {
            record_id: new.id,
            object_id: object.id,
            target_type: "field",
            operation,
            old_value: old.and_then(|o| serde_json::to_value(o.dto()).ok()),
            new_value: serde_json::to_value(new.dto()).ok().map(|mut v| {
                if let (Some(a), Some(m)) = (access, v.as_object_mut()) {
                    m.insert("fieldAccess".into(), a);
                }
                v
            }),
            actor: Some(actor),
            object_version: version,
        },
    )
    .await
}

/// 201 with the field. Order (TS): the object must exist and be active (404), api name rules (400),
/// 409 `FIELD_ALREADY_EXISTS`, config (400), unique needs indexed unless lookup (400), default
/// value (400), lookup target (422 `LOOKUP_TARGET_NOT_FOUND`).
async fn create(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    parse_id(&id).ok_or_else(object_not_found)?;
    let input = parse_new_field(&body)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let object = load_object(&mut tx, &id, true).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    let stored =
        field_api_name(&input.api_name, object.is_system).map_err(|e| name_error(e, "/apiName"))?;
    if tx
        .find_field_by_api_name(object.id, &stored)
        .await
        .map_err(|e| internal(&e))?
        .is_some()
    {
        return Err(already_exists());
    }
    let config = validate_config(input.kind, &input.config).map_err(|m| invalid("/config", m))?;
    if input.is_unique && !input.is_indexed && input.kind != FieldKind::Lookup {
        return Err(invalid(
            "/isUnique",
            "isUnique requires isIndexed unless the field is a lookup",
        ));
    }
    validate_value(input.kind, &config, false, &input.default_value)
        .map_err(|m| invalid("/defaultValue", format!("defaultValue {m}")))?;
    if input.kind == FieldKind::Lookup {
        check_lookup_target(&mut tx, &config).await?;
    }
    let grants = access_grants(&mut tx, guard.principal.tenant.slug(), &input.field_access).await?;
    let created = tx
        .insert_field(&NewField {
            object_id: object.id,
            api_name: &stored,
            label: &input.label,
            kind: input.kind.as_str(),
            required: input.required,
            is_unique: input.is_unique,
            default_value: &input.default_value,
            config: &config,
            is_indexed: input.is_indexed,
            display_order: input.display_order,
        })
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(already_exists)?;
    // S29 (Salesforce): the creator's administrator sets and the named sets get access at once.
    let key = format!(
        "{}.{}",
        object.permission_resource,
        payload_key(&created.api_name)
    );
    let masks: Vec<(Uuid, ActionMask)> = grants.iter().map(|g| (g.0, g.2)).collect();
    tx.replace_field_grants(&key, &masks)
        .await
        .map_err(|e| internal(&e))?;
    // An indexed field starts with one index row per record the object already has (T10e1).
    if input.is_indexed {
        tx.index_existing_records(created.id)
            .await
            .map_err(|e| internal(&e))?;
    }
    let access = json!(
        grants
            .iter()
            .map(|(_, set, m)| json!({
                "permissionSetKey": set,
                "read": m.contains(Action::Read),
                "edit": m.contains(Action::Edit),
            }))
            .collect::<Vec<_>>()
    );
    let by = actor(&guard);
    record_with(&mut tx, &object, by, "create", None, &created, Some(access)).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(created.dto())).into_response())
}

/// `(set id, set key, mask)` granted on a new field: every set holding `setup:manage` gets read +
/// edit, `fieldAccess` entries set (override) their own set; `edit` implies `read`. 404
/// `SET_NOT_FOUND` for an unknown key. A set with an empty mask gets no row.
async fn access_grants(
    tx: &mut TenantTx,
    slug: &str,
    named: &[(String, bool, bool)],
) -> Result<Vec<(Uuid, String, ActionMask)>, ApiError> {
    let full = ActionMask::of(&[Action::Read, Action::Edit]);
    let mut out: Vec<(Uuid, String, ActionMask)> = tx
        .setup_manager_sets()
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .map(|(id, key)| (id, key, full))
        .collect();
    let keys: Vec<String> = named.iter().map(|n| n.0.clone()).collect();
    let found = tx
        .find_permission_sets_by_keys(&keys)
        .await
        .map_err(|e| internal(&e))?;
    for (key, read, edit) in named {
        let Some((id, _)) = found.iter().find(|(_, k)| k == key) else {
            return Err(not_found(
                "SET_NOT_FOUND",
                "No se encontró el conjunto de permisos",
            ));
        };
        // A set managed from the repository keeps exactly the grants of its file.
        if tx
            .permission_set_is_managed(key)
            .await
            .map_err(|e| internal(&e))?
            == Some(true)
        {
            return Err(ApiError::conflict(
                code::PERMISSION_SET_MANAGED,
                format!(
                    "Este conjunto se gestiona desde el repositorio (deploy/tenants/{slug}.toml)."
                ),
            ));
        }
        let mut actions = Vec::new();
        if *read || *edit {
            actions.push(Action::Read);
        }
        if *edit {
            actions.push(Action::Edit);
        }
        let mask = ActionMask::of(&actions);
        match out.iter_mut().find(|g| g.0 == *id) {
            Some(g) => g.2 = mask,
            None => out.push((*id, key.clone(), mask)),
        }
    }
    Ok(out.into_iter().filter(|g| !g.2.is_empty()).collect())
}

/// The auto-injected `Name` field of a new object: same default as any new field (S29).
pub(crate) async fn grant_name_access(
    tx: &mut TenantTx,
    object: &ObjectRow,
) -> Result<(), ApiError> {
    let grants = access_grants(tx, "", &[]).await?;
    let masks: Vec<(Uuid, ActionMask)> = grants.iter().map(|g| (g.0, g.2)).collect();
    let key = format!("{}.Name", object.permission_resource);
    tx.replace_field_grants(&key, &masks)
        .await
        .map_err(|e| internal(&e))
}

/// A new object: every set holding `setup:manage` gets every object action on it (T29, S29:
/// Salesforce's administrator profile reaches each new custom object), like the field default.
pub(crate) async fn grant_object_access(
    tx: &mut TenantTx,
    object: &ObjectRow,
) -> Result<(), ApiError> {
    let full = ActionMask::of(&[
        Action::Read,
        Action::Create,
        Action::Edit,
        Action::Delete,
        Action::ViewAll,
        Action::ModifyAll,
    ]);
    let masks: Vec<(Uuid, ActionMask)> = tx
        .setup_manager_sets()
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .map(|(id, _)| (id, full))
        .collect();
    tx.replace_object_grants(&object.permission_resource, &masks)
        .await
        .map_err(|e| internal(&e))
}

fn already_exists() -> ApiError {
    ApiError::conflict(
        "FIELD_ALREADY_EXISTS",
        "A field with this apiName already exists on this object",
    )
}

/// `config.objectApiName` must name an ACTIVE object of the tenant (422 otherwise).
async fn check_lookup_target(tx: &mut TenantTx, config: &Value) -> Result<(), ApiError> {
    let target = config["objectApiName"].as_str().unwrap_or_default();
    let found = if is_identifier(target) && target.len() <= 80 {
        tx.find_object_by_api_name(target)
            .await
            .map_err(|e| internal(&e))?
    } else {
        None
    };
    if found.is_some_and(|o| o.is_active) {
        Ok(())
    } else {
        Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "LOOKUP_TARGET_NOT_FOUND",
            "The lookup target object was not found or is disabled",
        ))
    }
}

/// Loads the object (any state) and the field of a field route, locking both; the Name fields are
/// protected with `protected_code` (403).
async fn load_field(
    tx: &mut TenantTx,
    object: &str,
    field: &str,
    protected: Option<(&'static str, &'static str)>,
) -> Result<(ObjectRow, FieldRow), ApiError> {
    let (_, field_id) = ids(object, field)?;
    let object = load_object(tx, object, true).await?;
    let row = tx
        .find_field(object.id, field_id, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(field_not_found)?;
    if let Some((code, message)) = protected
        && is_builtin_field(&row.api_name)
    {
        return Err(ApiError::new(StatusCode::FORBIDDEN, code, message));
    }
    Ok((object, row))
}

/// Only `label`, `displayOrder` and `config` change (kind, name and flags are immutable).
async fn update(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((id, field_id)): Path<(String, String)>,
    body: Bytes,
) -> Result<Json<FieldDefinition>, ApiError> {
    ids(&id, &field_id)?;
    let map = object_body(&body)?;
    let mut f = Fields::new();
    reject_unknown(&mut f, &map, &["label", "displayOrder", "config"]);
    f.check(!map.is_empty(), "", "At least one field must be provided");
    let label = text_member(&mut f, &map, "label", false, MAX_LABEL_CHARS);
    let order = display_order(&mut f, &map);
    let config = map.get("config");
    f.check(
        !config.is_some_and(contains_nul),
        "/config",
        "config must not contain NUL characters",
    );
    f.finish()?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let protected = (
        "BUILTIN_FIELD_NOT_MODIFIABLE",
        "Built-in fields cannot be modified",
    );
    let (object, old) = load_field(&mut tx, &id, &field_id, Some(protected)).await?;
    let config = match config {
        Some(c) => {
            let kind = FieldKind::parse(&old.kind).unwrap_or(FieldKind::Text);
            Some(validate_config(kind, c).map_err(|m| invalid("/config", m))?)
        }
        None => None,
    };
    let changes = FieldChanges {
        label: label.as_deref(),
        display_order: order,
        config: config.as_ref(),
    };
    let updated = tx
        .update_field(object.id, old.id, &changes)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(field_not_found)?;
    record(
        &mut tx,
        &object,
        actor(&guard),
        "update",
        Some(&old),
        &updated,
    )
    .await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(updated.dto()))
}

/// Answers 204; the Name fields are 403 `BUILTIN_FIELD_NOT_DELETABLE`; a field already in the target
/// state is 409 `FIELD_ALREADY_DISABLED` / `FIELD_ALREADY_ACTIVE`.
async fn set_active(
    state: AppState,
    guard: RequireCapability<SetupManage>,
    id: String,
    field_id: String,
    active: bool,
) -> Result<Response, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let protected = (
        "BUILTIN_FIELD_NOT_DELETABLE",
        if active {
            "Built-in fields cannot be restored"
        } else {
            "Built-in fields cannot be disabled"
        },
    );
    let (object, old) = load_field(&mut tx, &id, &field_id, Some(protected)).await?;
    let Some(updated) = tx
        .set_field_active(object.id, old.id, active)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Err(if active {
            ApiError::conflict("FIELD_ALREADY_ACTIVE", "El campo ya está activo")
        } else {
            ApiError::conflict("FIELD_ALREADY_DISABLED", "El campo ya está deshabilitado")
        });
    };
    let operation = if active { "restore" } else { "disable" };
    record(
        &mut tx,
        &object,
        actor(&guard),
        operation,
        Some(&old),
        &updated,
    )
    .await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn disable(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((id, field_id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    set_active(state, guard, id, field_id, false).await
}

async fn restore(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((id, field_id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    set_active(state, guard, id, field_id, true).await
}
