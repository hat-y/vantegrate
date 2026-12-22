//! `/api/v1/muting-permission-sets` (T9c2, TS route 33 plus additive list/read/replace/delete).
//! Every route needs `setup:manage` (S23): 401 without a session, 403 without the capability.
//! A muting set belongs to exactly one group, at most one per group, and removes its `mutes`
//! from what that group contributes to its members, and only that (S22, S25). Mutes travel as
//! `resource:action` strings like set grants.
//!
//! Differences from TS (ADR-0001 D27): the group is named by key in `permissionSetGroupKey`
//! (TS sent the key as `permissionSetGroupId`); a second muting set for a group is a 409
//! `GROUP_HAS_MUTING_SET` (TS allowed it); a mute must be covered by the components of the group
//! action by action, not by exact key; any write that can remove `setup:manage` from a group's
//! members goes through the last-administrator guard (S26).

use std::collections::HashMap;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::muting::{CreateMuting, MutingSetChanges, MutingSetRow, NewMutingSet};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::grants::{CapabilitySet, Grant};
use vantegrate_core_types::muting::{CreateMutingSetRequest, MutingSet, UpdateMutingSetRequest};
use vantegrate_core_types::permission_sets::is_valid_set_key;

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{RequireCapability, SetupManage};
use crate::error::{ApiError, code};
use crate::groups::{existing_group_key, group_id};
use crate::permission_sets::{
    begin, begin_guarded, check_description, check_label, internal, iso, keep_a_setup_manager,
    parse_grants,
};
use crate::validation::Fields;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", post(create).get(list))
        .route("/{key}", get(read).put(update).delete(remove))
}

/// A key that is not a valid muting set key can never name a stored one: 404 before the database.
fn existing_muting_key(key: &str) -> Result<(), ApiError> {
    if is_valid_set_key(key) {
        Ok(())
    } else {
        Err(ApiError::muting_set_not_found(key))
    }
}

fn render(row: MutingSetRow) -> MutingSet {
    MutingSet {
        id: row.id.to_string(),
        key: row.key,
        label: row.label,
        description: Some(row.description).filter(|d| !d.is_empty()),
        permission_set_group_id: row.group_id.to_string(),
        permission_set_group_key: row.group_key,
        mutes: CapabilitySet::from_grants(row.mutes).permissions(),
        created_at: iso(row.created_at),
        updated_at: iso(row.updated_at),
    }
}

/// 400 `MUTED_KEY_NOT_IN_GROUP` (pointer `/mutes/<i>`) for the first mute that asks to remove an
/// action the group's component sets do not grant.
fn mutes_within_group(
    mutes: &[Grant],
    components: Vec<Grant>,
    group_key: &str,
) -> Result<(), ApiError> {
    let granted = CapabilitySet::from_grants(components);
    for (i, m) in mutes.iter().enumerate() {
        let missing = m
            .actions
            .actions()
            .into_iter()
            .find(|a| !granted.allows(m.resource_type, &m.resource_key, *a));
        if let Some(action) = missing {
            let field = FieldError {
                pointer: format!("/mutes/{i}"),
                detail: format!(
                    "{}:{} is not granted by any component set of group '{group_key}'",
                    m.resource_key,
                    action.name()
                ),
            };
            let mut err = ApiError::bad_request(code::MUTED_KEY_NOT_IN_GROUP, field.detail.clone());
            err.errors = vec![field];
            return Err(err);
        }
    }
    Ok(())
}

async fn load(tx: &mut TenantTx, key: &str) -> Result<MutingSetRow, ApiError> {
    tx.find_muting_set(key)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::muting_set_not_found(key))
}

/// Optional `?permissionSetGroupKey=` keeps only the muting set of that group (404 for a group
/// that does not exist).
async fn list(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Vec<MutingSet>>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let group = match query.get("permissionSetGroupKey") {
        Some(key) => Some(group_id(&mut tx, key).await?),
        None => None,
    };
    let rows = tx.list_muting_sets(group).await.map_err(|e| internal(&e))?;
    Ok(Json(rows.into_iter().map(render).collect()))
}

async fn read(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
) -> Result<Json<MutingSet>, ApiError> {
    existing_muting_key(&key)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    Ok(Json(render(load(&mut tx, &key).await?)))
}

/// 201 with the muting set. Order: 400 body/grammar, 404 `GROUP_NOT_FOUND`, 409
/// `DUPLICATE_MUTING_SET`, 409 `GROUP_HAS_MUTING_SET`, 400 `MUTED_KEY_NOT_IN_GROUP`, 409
/// `LAST_SETUP_MANAGER`; nothing is written on any of them.
async fn create(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let input: CreateMutingSetRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields.check(
        is_valid_set_key(&input.key),
        "/key",
        "key must be 1-63 characters: a lowercase letter, then lowercase letters, digits, '_' or '-'",
    );
    check_label(&mut fields, &input.label);
    check_description(
        &mut fields,
        input.description.as_deref().unwrap_or_default(),
    );
    fields.required_text(
        &input.permission_set_group_key,
        "/permissionSetGroupKey",
        "permissionSetGroupKey",
    );
    fields.finish()?;
    let mutes = parse_grants(&input.mutes, "mutes")?;
    let group_key = input.permission_set_group_key.as_str();
    existing_group_key(group_key)?;
    let (mut tx, before) = begin_guarded(&state, &guard.principal.tenant).await?;
    let group = group_id(&mut tx, group_key).await?;
    let key_taken = || {
        ApiError::conflict(
            code::DUPLICATE_MUTING_SET,
            format!("Ya existe un conjunto de silenciado '{}'", input.key),
        )
    };
    let group_taken = || {
        ApiError::conflict(
            code::GROUP_HAS_MUTING_SET,
            format!("El grupo '{group_key}' ya tiene un conjunto de silenciado"),
        )
    };
    if tx
        .find_muting_set(&input.key)
        .await
        .map_err(|e| internal(&e))?
        .is_some()
    {
        return Err(key_taken());
    }
    let existing = tx
        .list_muting_sets(Some(group))
        .await
        .map_err(|e| internal(&e))?;
    if !existing.is_empty() {
        return Err(group_taken());
    }
    let components = tx
        .group_component_grants(group)
        .await
        .map_err(|e| internal(&e))?;
    mutes_within_group(&mutes, components, group_key)?;
    let new = NewMutingSet {
        key: &input.key,
        label: &input.label,
        description: input.description.as_deref().unwrap_or_default(),
        group_id: group,
        mutes: &mutes,
    };
    // The group deleted between the lookup and the insert is a foreign-key violation: 404.
    let outcome = tx.create_muting_set(&new).await.map_err(|e| {
        if e.is_foreign_key_violation() {
            ApiError::group_not_found(group_key)
        } else {
            internal(&e)
        }
    })?;
    match outcome {
        CreateMuting::Created => {}
        CreateMuting::KeyTaken => return Err(key_taken()),
        CreateMuting::GroupHasOne => return Err(group_taken()),
    }
    keep_a_setup_manager(&mut tx, before).await?;
    let row = load(&mut tx, &input.key).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(render(row))).into_response())
}

/// Changes only the members present; `description: null` clears it, `mutes` replaces the list
/// (validated against the group's current components). The group and the key never change.
async fn update(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
    body: Bytes,
) -> Result<Json<MutingSet>, ApiError> {
    let input: UpdateMutingSetRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    if let Some(label) = &input.label {
        check_label(&mut fields, label);
    }
    if let Some(Some(description)) = &input.description {
        check_description(&mut fields, description);
    }
    fields.finish()?;
    let mutes = input
        .mutes
        .as_deref()
        .map(|m| parse_grants(m, "mutes"))
        .transpose()?;
    existing_muting_key(&key)?;
    // Only a mutes replacement can change what members hold; a label edit takes no lock.
    let (mut tx, before) = if mutes.is_some() {
        begin_guarded(&state, &guard.principal.tenant).await?
    } else {
        (begin(&state, &guard.principal.tenant).await?, 0)
    };
    let current = load(&mut tx, &key).await?;
    if let Some(mutes) = &mutes {
        let components = tx
            .group_component_grants(current.group_id)
            .await
            .map_err(|e| internal(&e))?;
        mutes_within_group(mutes, components, &current.group_key)?;
    }
    let changes = MutingSetChanges {
        label: input.label.as_deref(),
        description: input
            .description
            .as_ref()
            .map(|d| d.as_deref().unwrap_or("")),
        mutes: mutes.as_deref(),
    };
    if !tx
        .update_muting_set(&key, &changes)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::muting_set_not_found(&key));
    }
    if changes.mutes.is_some() {
        keep_a_setup_manager(&mut tx, before).await?;
    }
    let row = load(&mut tx, &key).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(render(row)))
}

/// 204; the group's members get its grants back. Deleting a muting set only adds capabilities,
/// so it cannot trip the last-administrator guard.
async fn remove(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
) -> Result<Response, ApiError> {
    existing_muting_key(&key)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    if !tx.delete_muting_set(&key).await.map_err(|e| internal(&e))? {
        return Err(ApiError::muting_set_not_found(&key));
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
