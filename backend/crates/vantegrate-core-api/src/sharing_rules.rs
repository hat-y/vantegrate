//! Sharing rules (T9d, TS routes 22-26) under `/api/v1/objects/:apiName/sharing-rules`, all gated
//! by `setup:manage`. A rule shares every record of its object whose data equals ALL its criteria
//! (`[{field, op: "eq", value}]`, validated against the object's active fields by
//! `vantegrate_core_metadata::sharing`) with a target: a user, a role (that role only) or a role
//! and everything below it, at `read` or `edit`. The criteria are only ever STORED here and
//! compared as bound JSONB by the visibility predicate: nothing is evaluated or concatenated in
//! this module. A rule id belongs to its object and tenant (TS answered for any object).

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::get;
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_metadata::sharing::parse_criteria;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::{AuditEntry, ObjectRow};
use vantegrate_core_store::sharing::{NewRule, RuleRow};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::roles::is_valid_role_key;
use vantegrate_core_types::sharing::{RuleList, RuleResponse};

use crate::app::AppState;
use crate::capability::{RequireCapability, SetupManage};
use crate::custom_objects::{contains_nul, load_by_api_name, not_found, object_body, parse_id};
use crate::custom_objects::{object_not_found, reject_unknown};
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};
use crate::sharing::LEVELS;
use crate::validation::Fields;

/// Rules per object (Salesforce: 300 criteria-based sharing rules per object). Bounds what the
/// visibility predicate evaluates for each candidate record.
pub const MAX_RULES_PER_OBJECT: i64 = 300;
const TARGET_TYPES: [&str; 3] = ["user", "role", "role_and_subordinates"];
const MAX_NAME_CHARS: usize = 200;
const MAX_TARGET_CHARS: usize = 100;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/{api_name}/sharing-rules", get(list).post(create))
        .route(
            "/{api_name}/sharing-rules/{rule_id}",
            get(read).put(update).delete(remove),
        )
}

fn rule_not_found() -> ApiError {
    not_found("RULE_NOT_FOUND", "No se encontró la regla de compartición")
}

/// The members of a create or update body that are present (shape checked, nothing resolved).
#[derive(Default)]
struct RuleInput {
    name: Option<String>,
    criteria: Option<Value>,
    target_type: Option<String>,
    target_id: Option<String>,
    access_level: Option<String>,
    active: Option<bool>,
}

fn text<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    map.get(key).and_then(Value::as_str)
}

/// Strict body. `creating`: every member but `active` is required and `active` is refused (a new
/// rule is active); updating: only the members present change and at least one is needed.
fn rule_body(body: &[u8], creating: bool) -> Result<RuleInput, ApiError> {
    let map = object_body(body)?;
    let mut f = Fields::new();
    let allowed: &[&str] = if creating {
        &[
            "name",
            "criteria",
            "sharedWithType",
            "sharedWithId",
            "accessLevel",
        ]
    } else {
        &[
            "name",
            "criteria",
            "sharedWithType",
            "sharedWithId",
            "accessLevel",
            "active",
        ]
    };
    reject_unknown(&mut f, &map, allowed);
    let present = |key: &str| map.contains_key(key);
    let wanted = |key: &str| creating || present(key);
    if !creating {
        f.check(
            allowed.iter().any(|k| present(k)),
            "",
            "at least one member to update is required",
        );
    }
    let mut input = RuleInput::default();
    if wanted("name") {
        match text(&map, "name") {
            Some(name) => {
                f.required_text(name, "/name", "name").max_chars(
                    name,
                    MAX_NAME_CHARS,
                    "/name",
                    "name",
                );
                input.name = Some(name.trim().to_string());
            }
            None => {
                f.check(false, "/name", "name must be a string");
            }
        }
    }
    if wanted("criteria") {
        let raw = map.get("criteria").cloned().unwrap_or(Value::Null);
        f.check(
            !contains_nul(&raw),
            "/criteria",
            "criteria must not contain NUL characters",
        );
        input.criteria = Some(raw);
    }
    if wanted("sharedWithType") {
        let kind = text(&map, "sharedWithType").filter(|k| TARGET_TYPES.contains(k));
        f.check(
            kind.is_some(),
            "/sharedWithType",
            "sharedWithType must be user, role or role_and_subordinates",
        );
        input.target_type = kind.map(str::to_string);
    }
    if wanted("sharedWithId") {
        match text(&map, "sharedWithId") {
            Some(id) => {
                f.max_chars(id, MAX_TARGET_CHARS, "/sharedWithId", "sharedWithId");
                input.target_id = Some(id.to_string());
            }
            None => {
                f.check(false, "/sharedWithId", "sharedWithId must be a string");
            }
        }
    }
    if wanted("accessLevel") {
        let level = text(&map, "accessLevel").filter(|l| LEVELS.contains(l));
        f.check(
            level.is_some(),
            "/accessLevel",
            "accessLevel must be read or edit",
        );
        input.access_level = level.map(str::to_string);
    }
    if present("active") {
        let active = map.get("active").and_then(Value::as_bool);
        f.check(active.is_some(), "/active", "active must be a boolean");
        input.active = active;
    }
    f.finish()?;
    Ok(input)
}

fn unknown_target(detail: String) -> ApiError {
    let mut err = ApiError::bad_request("UNKNOWN_TARGET", detail.clone());
    err.errors = vec![FieldError {
        pointer: "/sharedWithId".into(),
        detail,
    }];
    err
}

/// A rule write whose target disappeared after it was resolved (a concurrent user or role delete:
/// the composite FK refuses it) is the same 400 as a target that never existed (T30), not a 500.
fn target_gone(e: &vantegrate_core_store::StoreError) -> ApiError {
    if e.is_foreign_key_violation() {
        unknown_target("sharedWithId does not name an existing target".into())
    } else {
        internal(e)
    }
}

/// Criteria are a conjunction: the same conditions in another order are the same rule (T30).
fn same_criteria(a: &Value, b: &Value) -> bool {
    let sorted = |v: &Value| {
        let mut items: Vec<String> = v
            .as_array()
            .map(|a| a.iter().map(Value::to_string).collect())
            .unwrap_or_default();
        items.sort();
        items
    };
    sorted(a) == sorted(b)
}

/// The (user id, role id) a target names in this tenant (`UNKNOWN_TARGET` 400 when it does not
/// exist or cannot be an id/key).
async fn resolve_target(
    tx: &mut TenantTx,
    kind: &str,
    id: &str,
) -> Result<(Option<Uuid>, Option<Uuid>), ApiError> {
    if kind == "user" {
        let user = parse_id(id).ok_or_else(|| unknown_target(format!("User {id:?} not found")))?;
        if !tx.user_exists(user).await.map_err(|e| internal(&e))? {
            return Err(unknown_target(format!("User {user} not found")));
        }
        return Ok((Some(user), None));
    }
    let role = if is_valid_role_key(id) {
        tx.find_role_id_by_key(id).await.map_err(|e| internal(&e))?
    } else {
        None
    };
    let role = role.ok_or_else(|| unknown_target(format!("Role {id:?} not found")))?;
    Ok((None, Some(role)))
}

fn criteria_error(issues: Vec<vantegrate_core_metadata::records::Issue>) -> ApiError {
    ApiError::validation(
        issues
            .into_iter()
            .map(|i| FieldError {
                pointer: i.pointer,
                detail: i.message,
            })
            .collect(),
    )
}

/// One audit row of a rule change (`target_type` `sharing_rule`, `record_id` = the rule id): the
/// actor and the full wire snapshots before and after (`None` on the missing side).
async fn audit(
    tx: &mut TenantTx,
    object: &ObjectRow,
    rule_id: Uuid,
    operation: &'static str,
    old: Option<&RuleRow>,
    new: Option<&RuleRow>,
    actor: Uuid,
) -> Result<(), ApiError> {
    let snapshot = |row: &RuleRow| serde_json::to_value(row.dto(&object.api_name)).ok();
    tx.insert_audit(&AuditEntry {
        record_id: rule_id,
        object_id: object.id,
        target_type: "sharing_rule",
        operation,
        old_value: old.and_then(snapshot),
        new_value: new.and_then(snapshot),
        actor: Some(actor),
        object_version: object.version,
    })
    .await
    .map_err(|e| internal(&e))
}

/// The transaction and the ACTIVE object of the path.
async fn open(
    state: &AppState,
    guard: &RequireCapability<SetupManage>,
    api_name: &str,
) -> Result<(TenantTx, ObjectRow), ApiError> {
    let mut tx = begin(state, &guard.principal.tenant).await?;
    let object = load_by_api_name(&mut tx, api_name).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    Ok((tx, object))
}

async fn find(
    tx: &mut TenantTx,
    object: &ObjectRow,
    raw: &str,
    lock: bool,
) -> Result<RuleRow, ApiError> {
    let id = parse_id(raw).ok_or_else(rule_not_found)?;
    tx.find_rule(object.id, id, lock)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(rule_not_found)
}

/// 200 `{rules}`, oldest first, active or not.
async fn list(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(api_name): Path<String>,
) -> Result<Json<RuleList>, ApiError> {
    let (mut tx, object) = open(&state, &guard, &api_name).await?;
    let rows = tx.list_rules(object.id).await.map_err(|e| internal(&e))?;
    let rules = rows.iter().map(|r| r.dto(&object.api_name)).collect();
    Ok(Json(RuleList { rules }))
}

/// 200 `{rule}`; 404 `RULE_NOT_FOUND` (TS answered 200 with an error body).
async fn read(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((api_name, raw_id)): Path<(String, String)>,
) -> Result<Json<RuleResponse>, ApiError> {
    let (mut tx, object) = open(&state, &guard, &api_name).await?;
    let rule = find(&mut tx, &object, &raw_id, false).await?;
    Ok(Json(RuleResponse {
        rule: rule.dto(&object.api_name),
    }))
}

/// 201 `{rule}`. Order: body 400, object 404, criteria 400, limit 409 `RULE_LIMIT_REACHED`,
/// target 400 `UNKNOWN_TARGET`.
async fn create(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(api_name): Path<String>,
    body: Bytes,
) -> Result<(StatusCode, Json<RuleResponse>), ApiError> {
    let input = rule_body(&body, true)?;
    let (mut tx, object) = open(&state, &guard, &api_name).await?;
    let fields = tx
        .record_fields(object.id)
        .await
        .map_err(|e| internal(&e))?;
    let raw = input.criteria.unwrap_or_default();
    let criteria = parse_criteria(&fields, &raw).map_err(criteria_error)?;
    tx.lock_rules(object.id).await.map_err(|e| internal(&e))?;
    if tx.count_rules(object.id).await.map_err(|e| internal(&e))? >= MAX_RULES_PER_OBJECT {
        return Err(ApiError::conflict(
            "RULE_LIMIT_REACHED",
            format!("An object can have at most {MAX_RULES_PER_OBJECT} sharing rules"),
        ));
    }
    let kind = input.target_type.unwrap_or_default();
    let (user, role) = resolve_target(&mut tx, &kind, &input.target_id.unwrap_or_default()).await?;
    let stored = tx
        .insert_rule(&NewRule {
            object_id: object.id,
            name: input.name.as_deref().unwrap_or_default(),
            criteria: &criteria,
            target_type: &kind,
            target_user_id: user,
            target_role_id: role,
            access_level: input.access_level.as_deref().unwrap_or_default(),
            created_by: guard.principal.user.id,
        })
        .await
        .map_err(|e| target_gone(&e))?;
    let actor = guard.principal.user.id;
    audit(
        &mut tx,
        &object,
        stored.id,
        "create",
        None,
        Some(&stored),
        actor,
    )
    .await?;
    let dto = stored.dto(&object.api_name);
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(RuleResponse { rule: dto })))
}

/// 200 `{rule}` with the members present changed; a PUT that changes nothing writes no audit row. Changing only the type or only the id resolves
/// the pair as it would be stored (a user id is no role key: 400 `UNKNOWN_TARGET`).
async fn update(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((api_name, raw_id)): Path<(String, String)>,
    body: Bytes,
) -> Result<Json<RuleResponse>, ApiError> {
    let input = rule_body(&body, false)?;
    let (mut tx, object) = open(&state, &guard, &api_name).await?;
    let rule = find(&mut tx, &object, &raw_id, true).await?;
    let criteria = match &input.criteria {
        Some(raw) => {
            let fields = tx
                .record_fields(object.id)
                .await
                .map_err(|e| internal(&e))?;
            parse_criteria(&fields, raw).map_err(criteria_error)?
        }
        None => rule.criteria(),
    };
    let (kind, user, role) = if input.target_type.is_some() || input.target_id.is_some() {
        let kind = input
            .target_type
            .clone()
            .unwrap_or_else(|| rule.target_type.clone());
        let id = input
            .target_id
            .clone()
            .unwrap_or_else(|| rule.shared_with());
        let (user, role) = resolve_target(&mut tx, &kind, &id).await?;
        (kind, user, role)
    } else {
        (
            rule.target_type.clone(),
            rule.target_user_id,
            rule.target_role_id,
        )
    };
    let name = input.name.as_deref().unwrap_or(&rule.name);
    let level = input.access_level.as_deref().unwrap_or(&rule.access_level);
    let merged = NewRule {
        object_id: object.id,
        name,
        criteria: &criteria,
        target_type: &kind,
        target_user_id: user,
        target_role_id: role,
        access_level: level,
        created_by: guard.principal.user.id,
    };
    let active = input.active.unwrap_or(rule.active);
    // A PUT that changes nothing writes nothing: no update (`updatedAt` stays) and no audit row.
    let unchanged = name == rule.name
        && same_criteria(&criteria, &rule.criteria())
        && kind == rule.target_type
        && user == rule.target_user_id
        && role == rule.target_role_id
        && level == rule.access_level
        && active == rule.active;
    if unchanged {
        let dto = rule.dto(&object.api_name);
        tx.commit().await.map_err(|e| internal(&e))?;
        return Ok(Json(RuleResponse { rule: dto }));
    }
    tx.update_rule(rule.id, &merged, active)
        .await
        .map_err(|e| target_gone(&e))?;
    let fresh = find(&mut tx, &object, &raw_id, false).await?;
    let actor = guard.principal.user.id;
    audit(
        &mut tx,
        &object,
        rule.id,
        "update",
        Some(&rule),
        Some(&fresh),
        actor,
    )
    .await?;
    let dto = fresh.dto(&object.api_name);
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(RuleResponse { rule: dto }))
}

/// 204; 404 `RULE_NOT_FOUND`.
async fn remove(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((api_name, raw_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let (mut tx, object) = open(&state, &guard, &api_name).await?;
    let rule = find(&mut tx, &object, &raw_id, true).await?;
    tx.delete_rule(rule.id).await.map_err(|e| internal(&e))?;
    let actor = guard.principal.user.id;
    audit(
        &mut tx,
        &object,
        rule.id,
        "delete",
        Some(&rule),
        None,
        actor,
    )
    .await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}
