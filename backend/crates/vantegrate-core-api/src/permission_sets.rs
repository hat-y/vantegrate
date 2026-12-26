//! `/api/v1/permission-sets` (T9b2, TS routes 5-10): CRUD of permission sets and their
//! assignments listing. Every route needs `setup:manage` (S23): 401 without a session, 403
//! without the capability. Grants travel as `resource:action` strings (TS wire format) and are
//! stored as `(resource_type, resource_key, actions_mask)` (S21) through `core-types::grants`;
//! a set renders its grants sorted, one string per action (`orders:write` comes back as
//! `orders:create` + `orders:edit`).
//!
//! Differences from TS (ADR-0001 D24): a grant is validated against the grant grammar, not
//! against a seeded `permissions` catalog; a path key that cannot be a set key is 404, not 400.

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use chrono::SecondsFormat;
use uuid::Uuid;
use vantegrate_core_store::permission_sets::{
    NewPermissionSet, PermissionSetChanges, PermissionSetRow, SetPeople,
};
use vantegrate_core_store::platform_reach::PlatformReach;
use vantegrate_core_store::{StoreError, TenantContext, TenantTx};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::grants::{
    Action, CapabilitySet, Grant, GrantError, PLATFORM_TOOLS, ResourceType, parse_permission,
};
use vantegrate_core_types::permission_sets::{
    Assignment, AssignmentsResponse, CreatePermissionSetRequest, PermissionSet,
    UpdatePermissionSetRequest, is_valid_set_key,
};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{Principal, RequireCapability, SetupManage};
use crate::error::{ApiError, code};
use crate::validation::{Fields, MAX_DISPLAY_NAME_CHARS};

/// Most grant strings one request may carry (bounds the work of one write).
pub const MAX_GRANTS: usize = 500;
const MAX_DESCRIPTION_CHARS: usize = 2000;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", post(create).get(list))
        .route("/{key}", get(read).put(update).delete(remove))
        .route("/{key}/assignments", get(assignments))
}

pub(crate) async fn begin(state: &AppState, tenant: &TenantContext) -> Result<TenantTx, ApiError> {
    state
        .store
        .begin_tenant(tenant)
        .await
        .map_err(|e| internal(&e))
}

pub(crate) fn internal(e: &StoreError) -> ApiError {
    ApiError::internal(e)
}

/// What a guarded write is compared with, read under the per-tenant setup-manager lock.
pub(crate) struct Guarded {
    actor: Uuid,
    /// How many people hold `setup:manage` for good (S26).
    pub managers: i64,
    reach: PlatformReach,
}

/// A transaction that holds the per-tenant setup-manager lock (S26): start with this every write
/// that can change what a set, a group or a person is allowed, apply it, then call
/// [`check_guarded`] before committing.
pub(crate) async fn begin_guarded(
    state: &AppState,
    principal: &Principal,
) -> Result<(TenantTx, Guarded), ApiError> {
    let mut tx = begin(state, &principal.tenant).await?;
    let before = guard_permissions(&mut tx, principal.user.id).await?;
    Ok((tx, before))
}

/// [`begin_guarded`] for a transaction that is already open.
pub(crate) async fn guard_permissions(tx: &mut TenantTx, actor: Uuid) -> Result<Guarded, ApiError> {
    let managers = tx.lock_setup_managers().await.map_err(|e| internal(&e))?;
    let reach = tx.platform_reach().await.map_err(|e| internal(&e))?;
    Ok(Guarded {
        actor,
        managers,
        reach,
    })
}

/// Both guards of a write of permissions; a refusal drops the caller's transaction.
pub(crate) async fn check_guarded(tx: &mut TenantTx, before: &Guarded) -> Result<(), ApiError> {
    keep_platform_tools(tx, before).await?;
    keep_a_setup_manager(tx, before.managers).await
}

/// 403 `PLATFORM_PERMISSION` when the write hands out a tool of `PLATFORM_TOOLS` that the caller
/// does not hold: put in a set, delivered by a group, given to a person or for longer.
pub(crate) async fn keep_platform_tools(
    tx: &mut TenantTx,
    before: &Guarded,
) -> Result<(), ApiError> {
    let after = tx.platform_reach().await.map_err(|e| internal(&e))?;
    if before.reach.grew_beyond(&after, before.actor) {
        return Err(ApiError::platform_permission());
    }
    Ok(())
}

/// Whether acting as a person with `theirs` opens a tool of `PLATFORM_TOOLS` that `mine` does not.
pub(crate) fn opens_platform_tools(theirs: &CapabilitySet, mine: &CapabilitySet) -> bool {
    let holds = |c: &CapabilitySet, tool| c.allows(ResourceType::Tool, tool, Action::Execute);
    PLATFORM_TOOLS
        .iter()
        .any(|tool| holds(theirs, tool) && !holds(mine, tool))
}

/// Last-administrator guard (S26): 409 `LAST_SETUP_MANAGER` when the write took the tenant from
/// having a permanent `setup:manage` holder to none (the caller's transaction is then dropped =
/// rolled back). A write that leaves at least as many holders as it found, or that finds none, passes.
async fn keep_a_setup_manager(tx: &mut TenantTx, before: i64) -> Result<(), ApiError> {
    if tx
        .ensure_setup_manager_remains(before)
        .await
        .map_err(|e| internal(&e))?
    {
        return Ok(());
    }
    Err(ApiError::conflict(
        code::LAST_SETUP_MANAGER,
        "Con este cambio la empresa quedaría sin ninguna persona activa que pueda administrar",
    ))
}

/// 409 `PERMISSION_SET_MANAGED` when the set is declared `managed = true` in the tenant file: its
/// grants (and its existence) belong to `provision`. A missing set is 404.
async fn refuse_if_managed(
    tx: &mut TenantTx,
    _tenant: &TenantContext,
    key: &str,
) -> Result<(), ApiError> {
    match tx
        .permission_set_is_managed(key)
        .await
        .map_err(|e| internal(&e))?
    {
        None => Err(ApiError::permission_set_not_found(key)),
        Some(false) => Ok(()),
        Some(true) => Err(ApiError::conflict(
            code::PERMISSION_SET_MANAGED,
            "Este conjunto de permisos es de solo lectura y no se puede modificar.",
        )),
    }
}

/// A key that is not a valid set key (NUL and other control bytes included) can never name a
/// stored set: it is answered as not found before it reaches the database.
pub(crate) fn existing_key(key: &str) -> Result<(), ApiError> {
    if is_valid_set_key(key) {
        Ok(())
    } else {
        Err(ApiError::permission_set_not_found(key))
    }
}

pub(crate) fn iso(at: chrono::DateTime<chrono::Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn render(row: PermissionSetRow) -> PermissionSet {
    let grants = CapabilitySet::from_grants(row.grants).permissions();
    PermissionSet {
        id: row.id.to_string(),
        key: row.key,
        label: row.label,
        description: Some(row.description).filter(|d| !d.is_empty()),
        grants,
        created_at: iso(row.created_at),
        updated_at: iso(row.updated_at),
        created_by: row.created_by,
        last_modified_by: row.last_modified_by,
        people_direct: None,
        people_via_groups: None,
        people_total: None,
        managed_by_repo: row.managed_by_repo,
    }
}

/// Parses every grant string. A string that is not `resource:action` is a `VALIDATION_ERROR`
/// (the TS Zod regex); a well-formed one that names no valid resource or action is
/// `UNKNOWN_PERMISSION` (the TS catalog miss). Both name the offending index.
pub(crate) fn parse_grants(grants: &[String], field: &str) -> Result<Vec<Grant>, ApiError> {
    if grants.len() > MAX_GRANTS {
        return Err(ApiError::validation(vec![FieldError {
            pointer: format!("/{field}"),
            detail: format!("at most {MAX_GRANTS} {field} per request"),
        }]));
    }
    let mut parsed = Vec::with_capacity(grants.len());
    for (i, raw) in grants.iter().enumerate() {
        match parse_permission(raw) {
            Ok(grant) => parsed.push(grant),
            Err(e) => {
                let field = FieldError {
                    pointer: format!("/{field}/{i}"),
                    detail: e.to_string(),
                };
                return Err(match e {
                    GrantError::Malformed(_) => ApiError::validation(vec![field]),
                    _ => {
                        let mut err = ApiError::bad_request(
                            code::UNKNOWN_PERMISSION,
                            format!("Unknown permission: {}", field.detail),
                        );
                        err.errors = vec![field];
                        err
                    }
                });
            }
        }
    }
    Ok(parsed)
}

pub(crate) fn check_label(fields: &mut Fields, label: &str) {
    fields.required_text(label, "/label", "label").max_chars(
        label,
        MAX_DISPLAY_NAME_CHARS,
        "/label",
        "label",
    );
}

pub(crate) fn check_description(fields: &mut Fields, description: &str) {
    fields
        .check(
            !description.contains('\0'),
            "/description",
            "description must not contain NUL characters",
        )
        .max_chars(
            description,
            MAX_DESCRIPTION_CHARS,
            "/description",
            "description",
        );
}

async fn list(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<Vec<PermissionSet>>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let rows = tx.list_permission_sets().await.map_err(|e| internal(&e))?;
    let people = tx.permission_set_people().await.map_err(|e| internal(&e))?;
    Ok(Json(
        rows.into_iter()
            .map(|row| {
                let counts = people.get(&row.id).copied();
                let mut set = render(row);
                // A set nobody holds has no row in the aggregate: it is a real zero.
                let c = counts.unwrap_or(SetPeople {
                    direct: 0,
                    via_groups: 0,
                    total: 0,
                });
                set.people_direct = Some(c.direct);
                set.people_via_groups = Some(c.via_groups);
                set.people_total = Some(c.total);
                set
            })
            .collect(),
    ))
}

async fn read(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
) -> Result<Json<PermissionSet>, ApiError> {
    existing_key(&key)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let row = tx
        .find_permission_set(&key)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::permission_set_not_found(&key))?;
    Ok(Json(render(row)))
}

/// 201 with the set; 409 `DUPLICATE_PERMISSION_SET` for an existing key; 400 for a bad key,
/// label or grant (nothing is written).
async fn create(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let req: CreatePermissionSetRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields.check(
        is_valid_set_key(&req.key),
        "/key",
        "key must be 1-63 characters: a lowercase letter, then lowercase letters, digits, '_' or '-'",
    );
    check_label(&mut fields, &req.label);
    check_description(&mut fields, req.description.as_deref().unwrap_or_default());
    fields.finish()?;
    let grants = parse_grants(&req.grants, "grants")?;
    let (mut tx, before) = begin_guarded(&state, &guard.principal).await?;
    let created = tx
        .create_permission_set(&NewPermissionSet {
            key: &req.key,
            label: &req.label,
            description: req.description.as_deref().unwrap_or_default(),
            grants: &grants,
            actor: guard.principal.user.id,
        })
        .await
        .map_err(|e| internal(&e))?;
    if !created {
        return Err(ApiError::conflict(
            code::DUPLICATE_PERMISSION_SET,
            format!("Ya existe un conjunto de permisos '{}'", req.key),
        ));
    }
    check_guarded(&mut tx, &before).await?;
    let row = tx
        .find_permission_set(&req.key)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::permission_set_not_found(&req.key))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(render(row))).into_response())
}

/// Changes only the members present; `description: null` clears it, `grants` replaces the list.
async fn update(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
    body: Bytes,
) -> Result<Json<PermissionSet>, ApiError> {
    let req: UpdatePermissionSetRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    if let Some(label) = &req.label {
        check_label(&mut fields, label);
    }
    if let Some(Some(description)) = &req.description {
        check_description(&mut fields, description);
    }
    fields.finish()?;
    let grants = req
        .grants
        .as_deref()
        .map(|g| parse_grants(g, "grants"))
        .transpose()?;
    existing_key(&key)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    if grants.is_some() {
        refuse_if_managed(&mut tx, &guard.principal.tenant, &key).await?;
    }
    // Only a grants replacement changes what people hold; a label edit takes no lock.
    let before = if grants.is_some() {
        Some(guard_permissions(&mut tx, guard.principal.user.id).await?)
    } else {
        None
    };
    let changes = PermissionSetChanges {
        label: req.label.as_deref(),
        description: req.description.as_ref().map(|d| d.as_deref().unwrap_or("")),
        grants: grants.as_deref(),
        actor: guard.principal.user.id,
    };
    if !tx
        .update_permission_set(&key, &changes)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::permission_set_not_found(&key));
    }
    if let Some(before) = &before {
        check_guarded(&mut tx, before).await?;
    }
    let row = tx
        .find_permission_set(&key)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::permission_set_not_found(&key))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(render(row)))
}

/// Answers 204; 409 `PERMISSION_SET_MANAGED` for a set managed from the repository; 409 `LAST_SETUP_MANAGER` when it would leave no `setup:manage` holder (S26). Removes the set's grants and its user assignments, and takes it out of every group that
/// contains it (the groups stay: ADR-0001 D24).
async fn remove(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
) -> Result<Response, ApiError> {
    existing_key(&key)?;
    let (mut tx, before) = begin_guarded(&state, &guard.principal).await?;
    refuse_if_managed(&mut tx, &guard.principal.tenant, &key).await?;
    if !tx
        .delete_permission_set(&key)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::permission_set_not_found(&key));
    }
    check_guarded(&mut tx, &before).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn assignments(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
) -> Result<Json<AssignmentsResponse>, ApiError> {
    existing_key(&key)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let set_id = tx
        .find_permission_set_id(&key)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::permission_set_not_found(&key))?;
    let rows = tx
        .list_set_assignments(set_id)
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(AssignmentsResponse {
        assignments: rows
            .into_iter()
            .map(|r| Assignment {
                user_id: r.user_id.to_string(),
                email: r.email,
                display_name: r.display_name,
                granted_at: iso(r.granted_at),
                expiration_date: r.expiration_date.map(iso),
            })
            .collect(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(v: &[&str]) -> Vec<String> {
        v.iter().map(ToString::to_string).collect()
    }

    #[test]
    fn grammar_failures_are_validation_errors_and_bad_resources_unknown_permissions() {
        let malformed = parse_grants(&strings(&["orders:read", "orders"]), "grants").unwrap_err();
        assert_eq!(malformed.code, code::VALIDATION_ERROR);
        assert_eq!(malformed.errors[0].pointer, "/grants/1");
        for bad in ["orders:fly", "tab:available", "customers:manage"] {
            let e = parse_grants(&strings(&[bad]), "grants").unwrap_err();
            assert_eq!(e.code, code::UNKNOWN_PERMISSION, "{bad}");
            assert_eq!(e.errors[0].pointer, "/grants/0");
        }
        assert_eq!(
            parse_grants(&strings(&["orders:write"]), "grants")
                .unwrap()
                .len(),
            1
        );
        let many = vec!["orders:read".to_string(); MAX_GRANTS + 1];
        assert_eq!(
            parse_grants(&many, "grants").unwrap_err().code,
            code::VALIDATION_ERROR
        );
    }
}
