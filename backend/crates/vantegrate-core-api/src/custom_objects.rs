//! `/api/v1/admin/custom-objects` (T10a, TS routes 1-13): object and field definitions and the
//! system-object seed. Every route needs `setup:manage` (S23): 401 without a session, 403 without
//! the capability (TS: the `admin` role). Validation happens before the database and answers 400
//! `VALIDATION_ERROR` with `errors[].pointer`; the TS codes are kept where they apply
//! (ADR-0001 D28). Ids that are not UUIDs are 404, never 500. The fields routes live in
//! `custom_fields.rs`, discovery (`/objects`) in `objects.rs`.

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
use vantegrate_core_metadata::names::{
    NameError, custom_object_api_name, custom_permission_resource,
};
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::{
    AuditEntry, NewObject, ObjectChanges, ObjectRow, SeedOutcome,
};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::custom_objects::{OWD_VALUES, ObjectList};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{RequireCapability, SetupManage};
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};
use crate::validation::Fields;

/// Longest label / plural label, in characters.
pub(crate) const MAX_LABEL_CHARS: usize = 200;
/// Longest description, in characters.
const MAX_DESCRIPTION_CHARS: usize = 2000;
/// Largest `page` (keeps `offset` far from overflow).
const MAX_PAGE: i64 = 1_000_000_000;
const MAX_PAGE_SIZE: i64 = 100;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/seed-builtin", post(seed_builtin))
        .route("/objects", get(list).post(create))
        .route("/objects/by-api-name/{api_name}", get(read_by_api_name))
        .route("/objects/{id}", get(read).patch(update))
        .route("/objects/{id}/disable", post(disable))
        .route("/objects/{id}/restore", post(restore))
        .merge(crate::custom_fields::routes())
}

// ── Shared helpers (also used by `custom_fields` and `objects`) ────────────────────────────────

pub(crate) fn not_found(code: &'static str, detail: &str) -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, code, detail)
}

pub(crate) fn object_not_found() -> ApiError {
    not_found("OBJECT_NOT_FOUND", "No se encontró el objeto")
}

/// A canonical `8-4-4-4-12` UUID (any case, as the TS check); `None` for anything else.
pub(crate) fn parse_id(raw: &str) -> Option<Uuid> {
    if raw.len() == 36 {
        Uuid::parse_str(raw).ok()
    } else {
        None
    }
}

/// Request body as a JSON object (400 otherwise).
pub(crate) fn object_body(body: &[u8]) -> Result<Map<String, Value>, ApiError> {
    match parse_json::<Value>(body)? {
        Value::Object(map) => Ok(map),
        _ => Err(ApiError::validation(vec![FieldError {
            pointer: String::new(),
            detail: "request body must be a JSON object".into(),
        }])),
    }
}

/// Strict bodies (TS `.strict()`): every member outside `allowed` is an error at `/<member>`.
pub(crate) fn reject_unknown(f: &mut Fields, map: &Map<String, Value>, allowed: &[&str]) {
    let mut unknown: Vec<&String> = map
        .keys()
        .filter(|k| !allowed.contains(&k.as_str()))
        .collect();
    unknown.sort();
    for key in unknown {
        f.check(
            false,
            &format!("/{}", key.replace('~', "~0").replace('/', "~1")),
            "unknown member",
        );
    }
}

/// A string member: `Some` when present and a string (problems are recorded in `f`).
pub(crate) fn text_member(
    f: &mut Fields,
    map: &Map<String, Value>,
    key: &str,
    required: bool,
    max_chars: usize,
) -> Option<String> {
    let pointer = format!("/{key}");
    match map.get(key) {
        None => {
            f.check(!required, &pointer, &format!("{key} is required"));
            None
        }
        Some(Value::String(s)) => {
            f.check(
                !s.trim().is_empty(),
                &pointer,
                &format!("{key} must not be blank"),
            );
            f.check(
                !s.contains('\0'),
                &pointer,
                &format!("{key} must not contain NUL characters"),
            );
            f.check(
                s.chars().count() <= max_chars,
                &pointer,
                &format!("{key} must be at most {max_chars} characters"),
            );
            Some(s.clone())
        }
        Some(_) => {
            f.check(false, &pointer, &format!("{key} must be a string"));
            None
        }
    }
}

/// An optional boolean member (`None` when absent).
pub(crate) fn bool_member(f: &mut Fields, map: &Map<String, Value>, key: &str) -> Option<bool> {
    match map.get(key) {
        None => None,
        Some(Value::Bool(b)) => Some(*b),
        Some(_) => {
            f.check(
                false,
                &format!("/{key}"),
                &format!("{key} must be a boolean"),
            );
            None
        }
    }
}

/// Does any string or key inside the value contain NUL (Postgres text and jsonb cannot hold it)?
pub(crate) fn contains_nul(v: &Value) -> bool {
    match v {
        Value::String(s) => s.contains('\0'),
        Value::Array(a) => a.iter().any(contains_nul),
        Value::Object(m) => m.iter().any(|(k, v)| k.contains('\0') || contains_nul(v)),
        _ => false,
    }
}

/// A failed api-name rule as the 400 it is: the TS code, the message, the pointer.
pub(crate) fn name_error(e: NameError, pointer: &str) -> ApiError {
    let mut err = ApiError::new(StatusCode::BAD_REQUEST, e.code, e.message.clone());
    err.errors = vec![FieldError {
        pointer: pointer.into(),
        detail: e.message,
    }];
    err
}

/// The actor of an audit row.
pub(crate) fn actor(guard: &RequireCapability<SetupManage>) -> Uuid {
    guard.principal.user.id
}

pub(crate) async fn audit(tx: &mut TenantTx, entry: AuditEntry<'_>) -> Result<(), ApiError> {
    tx.insert_audit(&entry).await.map_err(|e| internal(&e))
}

/// The object with that id, 404 `OBJECT_NOT_FOUND` for a malformed or unknown id. `lock` takes
/// the row lock every definition write starts with.
pub(crate) async fn load_object(
    tx: &mut TenantTx,
    raw_id: &str,
    lock: bool,
) -> Result<ObjectRow, ApiError> {
    let id = parse_id(raw_id).ok_or_else(object_not_found)?;
    tx.find_object(id, lock)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(object_not_found)
}

/// `?includeInactive=true|false&page=&pageSize=` (TS `ObjectListQuerySchema`).
pub(crate) struct ListQuery {
    pub include_inactive: bool,
    pub page: i64,
    pub page_size: i64,
}

pub(crate) fn list_query(q: &HashMap<String, String>) -> Result<ListQuery, ApiError> {
    let mut f = Fields::new();
    let include_inactive = match q.get("includeInactive").map(String::as_str) {
        None | Some("false") => false,
        Some("true") => true,
        Some(_) => {
            f.check(
                false,
                "/includeInactive",
                "includeInactive must be true or false",
            );
            false
        }
    };
    let mut number = |key: &str, default: i64, min: i64, max: i64| match q.get(key) {
        None => default,
        Some(v) => match v.parse::<i64>() {
            Ok(n) if (min..=max).contains(&n) && v.bytes().all(|b| b.is_ascii_digit()) => n,
            _ => {
                f.check(
                    false,
                    &format!("/{key}"),
                    &format!("{key} must be an integer from {min} to {max}"),
                );
                default
            }
        },
    };
    let page = number("page", 1, 1, MAX_PAGE);
    let page_size = number("pageSize", 20, 1, MAX_PAGE_SIZE);
    f.finish()?;
    Ok(ListQuery {
        include_inactive,
        page,
        page_size,
    })
}

pub(crate) async fn object_list(
    tx: &mut TenantTx,
    q: &ListQuery,
) -> Result<Json<ObjectList>, ApiError> {
    let (rows, total) = tx
        .list_objects(q.include_inactive, q.page_size, (q.page - 1) * q.page_size)
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(ObjectList {
        items: rows.iter().map(ObjectRow::dto).collect(),
        total,
        page: q.page,
        page_size: q.page_size,
    }))
}

// ── Object routes ──────────────────────────────────────────────────────────────────────────────

async fn list(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<ObjectList>, ApiError> {
    let q = list_query(&query)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    object_list(&mut tx, &q).await
}

async fn read(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
) -> Result<Json<vantegrate_core_types::custom_objects::ObjectDefinition>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    Ok(Json(load_object(&mut tx, &id, false).await?.dto()))
}

/// Looks the object up by its STORED api name (`Customer`, `Project__c`); any key that is not a
/// valid api name cannot exist and is 404 before the database.
pub(crate) async fn load_by_api_name(
    tx: &mut TenantTx,
    api_name: &str,
) -> Result<ObjectRow, ApiError> {
    if !vantegrate_core_metadata::names::is_identifier(api_name) || api_name.len() > 80 {
        return Err(object_not_found());
    }
    tx.find_object_by_api_name(api_name)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(object_not_found)
}

async fn read_by_api_name(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(api_name): Path<String>,
) -> Result<Json<vantegrate_core_types::custom_objects::ObjectDefinition>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    Ok(Json(load_by_api_name(&mut tx, &api_name).await?.dto()))
}

fn owd_member(f: &mut Fields, map: &Map<String, Value>) -> Option<String> {
    match map.get("owd") {
        None => None,
        Some(Value::String(s)) if OWD_VALUES.contains(&s.as_str()) => Some(s.clone()),
        Some(_) => {
            f.check(
                false,
                "/owd",
                "owd must be one of private, public_read, public_read_write",
            );
            None
        }
    }
}

/// `description`: absent = untouched, `null` = clear, string = set.
fn description_member(f: &mut Fields, map: &Map<String, Value>) -> Option<Option<String>> {
    match map.get("description") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => {
            f.check(
                !s.contains('\0'),
                "/description",
                "description must not contain NUL characters",
            );
            f.check(
                s.chars().count() <= MAX_DESCRIPTION_CHARS,
                "/description",
                &format!("description must be at most {MAX_DESCRIPTION_CHARS} characters"),
            );
            Some(Some(s.clone()))
        }
        Some(_) => {
            f.check(
                false,
                "/description",
                "description must be a string or null",
            );
            None
        }
    }
}

/// 201 with the object. Order of failures (TS): body shape 400, `SYSTEM_FLAG_NOT_ALLOWED` 400,
/// api name rules 400 (`CUSTOM_REQUIRED_SUFFIX`, `VALIDATION_ERROR`, `INVALID_API_NAME`), 409
/// `OBJECT_ALREADY_EXISTS` (also when the capability key is already an object's).
async fn create(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let map = object_body(&body)?;
    let mut f = Fields::new();
    reject_unknown(
        &mut f,
        &map,
        &[
            "apiName",
            "label",
            "pluralLabel",
            "description",
            "isSystem",
            "owd",
        ],
    );
    let api_name = text_member(&mut f, &map, "apiName", true, 80);
    let label = text_member(&mut f, &map, "label", true, MAX_LABEL_CHARS);
    let plural = text_member(&mut f, &map, "pluralLabel", true, MAX_LABEL_CHARS);
    let description = description_member(&mut f, &map);
    let owd = owd_member(&mut f, &map);
    f.finish()?;
    if map.contains_key("isSystem") {
        return Err(ApiError::bad_request(
            "SYSTEM_FLAG_NOT_ALLOWED",
            "The isSystem flag is server-owned and must not be supplied",
        ));
    }
    // `finish` rejected every missing or malformed member: the defaults are never used.
    let (label, plural) = (label.unwrap_or_default(), plural.unwrap_or_default());
    let stored = custom_object_api_name(&api_name.unwrap_or_default())
        .map_err(|e| name_error(e, "/apiName"))?;
    let resource = custom_permission_resource(&stored).map_err(|e| name_error(e, "/apiName"))?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let created = tx
        .insert_object(&NewObject {
            api_name: &stored,
            label: &label,
            plural_label: &plural,
            description: description.flatten().as_deref(),
            is_system: false,
            permission_resource: &resource,
            owd: owd.as_deref().unwrap_or("private"),
        })
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| {
            ApiError::conflict(
                "OBJECT_ALREADY_EXISTS",
                "Ya existe un objeto con ese nombre interno",
            )
        })?;
    tx.insert_name_field(created.id, "Name__c")
        .await
        .map_err(|e| internal(&e))?;
    crate::custom_fields::grant_name_access(&mut tx, &created).await?;
    crate::custom_fields::grant_object_access(&mut tx, &created).await?;
    let dto = created.dto();
    audit(
        &mut tx,
        AuditEntry {
            record_id: created.id,
            object_id: created.id,
            target_type: "object",
            operation: "create",
            old_value: None,
            new_value: serde_json::to_value(&dto).ok(),
            actor: Some(actor(&guard)),
            object_version: created.version,
        },
    )
    .await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(dto)).into_response())
}

/// Only `label`, `pluralLabel`, `description` and (additive) `owd` change; at least one is needed.
async fn update(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<vantegrate_core_types::custom_objects::ObjectDefinition>, ApiError> {
    // TS order: the id is checked first, then the body.
    let id = parse_id(&id).ok_or_else(object_not_found)?;
    let map = object_body(&body)?;
    let mut f = Fields::new();
    reject_unknown(
        &mut f,
        &map,
        &["label", "pluralLabel", "description", "owd"],
    );
    f.check(!map.is_empty(), "", "At least one field must be provided");
    let label = text_member(&mut f, &map, "label", false, MAX_LABEL_CHARS);
    let plural = text_member(&mut f, &map, "pluralLabel", false, MAX_LABEL_CHARS);
    let description = description_member(&mut f, &map);
    let owd = owd_member(&mut f, &map);
    f.finish()?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let old = tx
        .find_object(id, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(object_not_found)?;
    let changes = ObjectChanges {
        label: label.as_deref(),
        plural_label: plural.as_deref(),
        description: description.as_ref().map(Option::as_deref),
        owd: owd.as_deref(),
    };
    let updated = tx
        .update_object(id, &changes)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(object_not_found)?;
    audit(
        &mut tx,
        AuditEntry {
            record_id: id,
            object_id: id,
            target_type: "object",
            operation: "update",
            old_value: serde_json::to_value(old.dto()).ok(),
            new_value: serde_json::to_value(updated.dto()).ok(),
            actor: Some(actor(&guard)),
            object_version: updated.version,
        },
    )
    .await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(updated.dto()))
}

/// Answers 204. Built-in (system) objects are 403 `BUILTIN_OBJECT_NOT_DISABLEABLE` (S27). Disabling an
/// inactive object is 409 `OBJECT_ALREADY_DISABLED`, restoring an active one
/// `OBJECT_ALREADY_ACTIVE`.
async fn set_active(
    state: AppState,
    guard: RequireCapability<SetupManage>,
    id: String,
    active: bool,
) -> Result<Response, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let old = load_object(&mut tx, &id, true).await?;
    if !active && old.is_system {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "BUILTIN_OBJECT_NOT_DISABLEABLE",
            "Los objetos estándar no se pueden deshabilitar",
        ));
    }
    let Some(updated) = tx
        .set_object_active(old.id, active)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Err(if active {
            ApiError::conflict("OBJECT_ALREADY_ACTIVE", "El objeto ya está activo")
        } else {
            ApiError::conflict("OBJECT_ALREADY_DISABLED", "El objeto ya está deshabilitado")
        });
    };
    audit(
        &mut tx,
        AuditEntry {
            record_id: old.id,
            object_id: old.id,
            target_type: "object",
            operation: if active { "restore" } else { "disable" },
            old_value: serde_json::to_value(old.dto()).ok(),
            new_value: serde_json::to_value(updated.dto()).ok(),
            actor: Some(actor(&guard)),
            object_version: updated.version,
        },
    )
    .await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn disable(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    set_active(state, guard, id, false).await
}

async fn restore(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    set_active(state, guard, id, true).await
}

/// Creates the system objects and fields this tenant lacks (idempotent, S27); see
/// `TenantTx::seed_builtin_objects`. 409 `OBJECT_ALREADY_EXISTS` when a custom object holds the
/// capability key of a system object that is missing.
async fn seed_builtin(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<vantegrate_core_types::custom_objects::SeedReport>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    match tx
        .seed_builtin_objects(Some(actor(&guard)))
        .await
        .map_err(|e| internal(&e))?
    {
        SeedOutcome::Done(report) => {
            // T11a: the core navigation follows the system objects.
            tx.seed_core_navigation().await.map_err(|e| internal(&e))?;
            tx.commit().await.map_err(|e| internal(&e))?;
            Ok(Json(report))
        }
        SeedOutcome::Conflict(api) => Err(ApiError::conflict(
            "OBJECT_ALREADY_EXISTS",
            format!("A custom object already uses the capability key of the system object {api}"),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn query(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn only_canonical_uuids_are_ids() {
        let id = "0190f3a8-7b1e-7c2d-8a3b-1234567890ab";
        assert!(parse_id(id).is_some());
        assert!(parse_id(&id.to_uppercase()).is_some());
        for bad in [
            "",
            "not-a-uuid",
            "0190f3a87b1e7c2d8a3b1234567890ab",
            "{0190f3a8-7b1e-7c2d-8a3b-1234567890ab}",
            "urn:uuid:0190f3a8-7b1e-7c2d-8a3b-1234567890ab",
            "0190f3a8-7b1e-7c2d-8a3b-1234567890a\0",
        ] {
            assert!(parse_id(bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn list_queries_default_and_reject_what_zod_rejected() {
        let q = list_query(&query(&[])).unwrap();
        assert_eq!((q.include_inactive, q.page, q.page_size), (false, 1, 20));
        let q = list_query(&query(&[
            ("includeInactive", "true"),
            ("page", "3"),
            ("pageSize", "100"),
        ]))
        .unwrap();
        assert_eq!((q.include_inactive, q.page, q.page_size), (true, 3, 100));
        for (k, v) in [
            ("includeInactive", "1"),
            ("includeInactive", "TRUE"),
            ("page", "0"),
            ("page", "-1"),
            ("page", "+2"),
            ("page", "1.5"),
            ("page", "1000000001"),
            ("pageSize", "0"),
            ("pageSize", "101"),
            ("pageSize", "x"),
            ("pageSize", ""),
        ] {
            let err = list_query(&query(&[(k, v)]))
                .err()
                .unwrap_or_else(|| panic!("{k}={v}"));
            assert_eq!(err.errors[0].pointer, format!("/{k}"), "{k}={v}");
        }
    }

    #[test]
    fn nul_is_found_anywhere_inside_a_json_value() {
        assert!(!contains_nul(&json!({ "a": ["b", { "c": 1 }], "d": null })));
        for bad in [
            json!("a\0"),
            json!(["x", "\0"]),
            json!({ "k": { "n": "\0" } }),
            json!({ "k\0": 1 }),
        ] {
            assert!(contains_nul(&bad), "{bad}");
        }
    }

    #[test]
    fn bodies_must_be_objects_and_unknown_members_are_listed_sorted() {
        for bad in ["[]", "null", "\"x\"", "5", "", "{"] {
            assert!(object_body(bad.as_bytes()).is_err(), "{bad:?}");
        }
        let map = object_body(br#"{"label":"x","zeta":1,"alpha":2}"#).unwrap();
        let mut f = Fields::new();
        reject_unknown(&mut f, &map, &["label"]);
        let err = f.finish().unwrap_err();
        let pointers: Vec<_> = err.errors.iter().map(|e| e.pointer.as_str()).collect();
        assert_eq!(pointers, ["/alpha", "/zeta"]);
    }
}
