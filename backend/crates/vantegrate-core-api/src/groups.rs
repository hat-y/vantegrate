//! `/api/v1/permission-set-groups` (T9c1, TS routes 11-18): CRUD of groups, their component
//! sets and the assignments listing. Every route needs `setup:manage` (S23): 401 without a
//! session, 403 without the capability. A group renders its muting set key read-only
//! (`mutingSetKey`; muting sets: `muting.rs`, T9c2).
//!
//! Differences from TS (ADR-0001 D26): a key that cannot be a group or set key is 404
//! (`GROUP_NOT_FOUND` / `SET_NOT_FOUND`), not 400; `initialSets` is all-or-nothing (TS left the
//! group created when a set was unknown); assignments carry `email` and `expirationDate`.
//! Removing a component can remove `setup:manage` from the members of the group, so it and the
//! group delete go through the last-administrator guard (S26).

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::groups::{GroupChanges, GroupRow, NewGroup};
use vantegrate_core_types::groups::{
    Component, ComponentRequest, CreateGroupRequest, Group, GroupsResponse, UpdateGroupRequest,
};
use vantegrate_core_types::permission_sets::{Assignment, AssignmentsResponse, is_valid_set_key};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{RequireCapability, SetupManage};
use crate::error::{ApiError, code};
use crate::permission_sets::{
    begin, begin_guarded, check_description, check_guarded, check_label, internal, iso,
};
use crate::validation::Fields;

/// Most `initialSets` one create may carry (bounds the work of one write).
const MAX_INITIAL_SETS: usize = 200;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", post(create).get(list))
        .route("/{key}", get(read).put(update).delete(remove))
        .route(
            "/{key}/components",
            post(add_component).delete(remove_component),
        )
        .route("/{key}/assignments", get(assignments))
}

/// A key that is not a valid group key (NUL and other control bytes included) can never name a
/// stored group: it is answered as not found before it reaches the database.
pub(crate) fn existing_group_key(key: &str) -> Result<(), ApiError> {
    if is_valid_set_key(key) {
        Ok(())
    } else {
        Err(ApiError::group_not_found(key))
    }
}

/// 400 unless `slug` names an app of the tenant (`/defaultAppSlug`, Spanish detail).
async fn check_default_app(
    tx: &mut TenantTx,
    fields: &mut Fields,
    slug: &str,
) -> Result<(), ApiError> {
    let well_formed = slug.len() <= 63
        && slug.starts_with(|c: char| c.is_ascii_lowercase())
        && slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-');
    let exists = well_formed && tx.app_slug_exists(slug).await.map_err(|e| internal(&e))?;
    fields.check(
        exists,
        "/defaultAppSlug",
        &format!(
            "La aplicación «{}» no existe en esta empresa",
            slug.escape_debug()
        ),
    );
    Ok(())
}

/// The foreign key of `default_app_slug` lost a race with an app removal: the same 400.
fn unknown_default_app(slug: &str) -> ApiError {
    let mut fields = Fields::new();
    fields.reject(
        "/defaultAppSlug",
        format!(
            "La aplicación «{}» no existe en esta empresa",
            slug.escape_debug()
        ),
    );
    match fields.finish() {
        Err(e) => e,
        Ok(()) => unreachable!("a rejected field always fails"),
    }
}

/// The id of the group, 404 `GROUP_NOT_FOUND` when the tenant has none with that key.
pub(crate) async fn group_id(tx: &mut TenantTx, key: &str) -> Result<Uuid, ApiError> {
    existing_group_key(key)?;
    tx.find_group_id(key)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::group_not_found(key))
}

/// The id of the set, 404 `SET_NOT_FOUND` when the tenant has none with that key.
async fn set_id(tx: &mut TenantTx, key: &str) -> Result<Uuid, ApiError> {
    if !is_valid_set_key(key) {
        return Err(ApiError::set_not_found(key));
    }
    tx.find_permission_set_id(key)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::set_not_found(key))
}

fn render(row: GroupRow) -> Group {
    Group {
        id: row.id.to_string(),
        key: row.key,
        label: row.label,
        description: Some(row.description).filter(|d| !d.is_empty()),
        component_sets: row
            .components
            .into_iter()
            .map(|c| Component {
                id: c.id.to_string(),
                key: c.key,
                label: c.label,
            })
            .collect(),
        muting_set_key: row.muting_set_key,
        default_app_slug: row.default_app_slug,
        created_at: iso(row.created_at),
        updated_at: iso(row.updated_at),
        created_by: row.created_by,
        last_modified_by: row.last_modified_by,
        people_assigned: None,
    }
}

async fn load(tx: &mut TenantTx, key: &str) -> Result<Group, ApiError> {
    tx.find_group(key)
        .await
        .map_err(|e| internal(&e))?
        .map(render)
        .ok_or_else(|| ApiError::group_not_found(key))
}

async fn list(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<GroupsResponse>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let rows = tx.list_groups().await.map_err(|e| internal(&e))?;
    let people = tx.group_people().await.map_err(|e| internal(&e))?;
    Ok(Json(GroupsResponse {
        groups: rows
            .into_iter()
            .map(|row| {
                let assigned = people.get(&row.id).copied().unwrap_or(0);
                let mut group = render(row);
                group.people_assigned = Some(assigned);
                group
            })
            .collect(),
    }))
}

async fn read(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
) -> Result<Json<Group>, ApiError> {
    existing_group_key(&key)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    Ok(Json(load(&mut tx, &key).await?))
}

/// 201 with the group; 409 `DUPLICATE_GROUP`; 404 `SET_NOT_FOUND` for an unknown `initialSets`
/// entry (nothing is written); 400 for a bad key or label.
async fn create(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let req: CreateGroupRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields.check(
        is_valid_set_key(&req.key),
        "/key",
        "key must be 1-63 characters: a lowercase letter, then lowercase letters, digits, '_' or '-'",
    );
    check_label(&mut fields, &req.label);
    check_description(&mut fields, req.description.as_deref().unwrap_or_default());
    fields.check(
        req.initial_sets.len() <= MAX_INITIAL_SETS,
        "/initialSets",
        "too many initial sets",
    );
    let (mut tx, before) = begin_guarded(&state, &guard.principal).await?;
    if let Some(slug) = &req.default_app_slug {
        check_default_app(&mut tx, &mut fields, slug).await?;
    }
    fields.finish()?;
    let created = tx
        .create_group(&NewGroup {
            key: &req.key,
            label: &req.label,
            description: req.description.as_deref().unwrap_or_default(),
            default_app_slug: req.default_app_slug.as_deref(),
            actor: guard.principal.user.id,
        })
        .await
        .map_err(|e| {
            if e.is_foreign_key_violation() {
                unknown_default_app(req.default_app_slug.as_deref().unwrap_or_default())
            } else {
                internal(&e)
            }
        })?;
    if !created {
        return Err(ApiError::conflict(
            code::DUPLICATE_GROUP,
            format!("Ya existe un grupo de conjuntos de permisos '{}'", req.key),
        ));
    }
    let id = group_id(&mut tx, &req.key).await?;
    for set_key in &req.initial_sets {
        let set = set_id(&mut tx, set_key).await?;
        // A set deleted between its lookup and this insert is a foreign-key violation: the same
        // 404 the lookup gives (nothing is committed), never a 500.
        tx.add_component(id, set).await.map_err(|e| {
            if e.is_foreign_key_violation() {
                ApiError::set_not_found(set_key)
            } else {
                internal(&e)
            }
        })?;
    }
    check_guarded(&mut tx, &before).await?;
    let group = load(&mut tx, &req.key).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(group)).into_response())
}

/// Changes only the members present; `description: null` and `defaultAppSlug: null` clear them.
async fn update(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
    body: Bytes,
) -> Result<Json<Group>, ApiError> {
    let req: UpdateGroupRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    if let Some(label) = &req.label {
        check_label(&mut fields, label);
    }
    if let Some(Some(description)) = &req.description {
        check_description(&mut fields, description);
    }
    existing_group_key(&key)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    if let Some(Some(slug)) = &req.default_app_slug {
        check_default_app(&mut tx, &mut fields, slug).await?;
    }
    fields.finish()?;
    let changes = GroupChanges {
        label: req.label.as_deref(),
        description: req.description.as_ref().map(|d| d.as_deref().unwrap_or("")),
        default_app_slug: req.default_app_slug.as_ref().map(Option::as_deref),
        actor: guard.principal.user.id,
    };
    if !tx.update_group(&key, &changes).await.map_err(|e| {
        if e.is_foreign_key_violation() {
            unknown_default_app(
                req.default_app_slug
                    .as_ref()
                    .and_then(|s| s.as_deref())
                    .unwrap_or_default(),
            )
        } else {
            internal(&e)
        }
    })? {
        return Err(ApiError::group_not_found(&key));
    }
    let group = load(&mut tx, &key).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(group))
}

/// 204; 409 `LAST_SETUP_MANAGER` when its members were the last `setup:manage` holders (S26).
/// Removes the group's components, muting set and user assignments with it.
async fn remove(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
) -> Result<Response, ApiError> {
    existing_group_key(&key)?;
    let (mut tx, before) = begin_guarded(&state, &guard.principal).await?;
    if !tx.delete_group(&key).await.map_err(|e| internal(&e))? {
        return Err(ApiError::group_not_found(&key));
    }
    check_guarded(&mut tx, &before).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// 200 with the group. The group is looked up before the set (TS order). Adding an existing
/// component changes nothing.
async fn add_component(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
    body: Bytes,
) -> Result<Json<Group>, ApiError> {
    let req: ComponentRequest = parse_json(&body)?;
    existing_group_key(&key)?;
    let (mut tx, before) = begin_guarded(&state, &guard.principal).await?;
    let group = group_id(&mut tx, &key).await?;
    let set = set_id(&mut tx, &req.set_key).await?;
    tx.add_component(group, set).await.map_err(|e| {
        // The group or the set was deleted between the lookups and the insert.
        if e.is_foreign_key_violation() {
            ApiError::set_not_found(&req.set_key)
        } else {
            internal(&e)
        }
    })?;
    check_guarded(&mut tx, &before).await?;
    tx.touch_group(group, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    let group = load(&mut tx, &key).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(group))
}

/// 200 with the group, also when the set was not a component; 409 `LAST_SETUP_MANAGER` (S26).
async fn remove_component(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
    body: Bytes,
) -> Result<Json<Group>, ApiError> {
    let req: ComponentRequest = parse_json(&body)?;
    existing_group_key(&key)?;
    let (mut tx, before) = begin_guarded(&state, &guard.principal).await?;
    let group = group_id(&mut tx, &key).await?;
    let set = set_id(&mut tx, &req.set_key).await?;
    tx.remove_component(group, set)
        .await
        .map_err(|e| internal(&e))?;
    tx.touch_group(group, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    check_guarded(&mut tx, &before).await?;
    let group = load(&mut tx, &key).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(group))
}

async fn assignments(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
) -> Result<Json<AssignmentsResponse>, ApiError> {
    existing_group_key(&key)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let id = group_id(&mut tx, &key).await?;
    let rows = tx
        .list_group_assignments(id)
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
