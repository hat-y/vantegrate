//! `/api/v1/roles`: the role hierarchy (T9b1). A role is only a node of the per-tenant visibility
//! tree (ADR-0002, S24): it grants nothing, so the TS `GET/PUT /api/roles/:key/permissions` do
//! not exist (router 404, ADR-0001 D23). Every route needs `setup:manage` (S23): 401 without a
//! valid session, 403 without the capability, like the TS `authenticate` + `requireAdmin` pair.
//!
//! `GET /tree` and `PUT /:key/parent` follow TS (`braviktools-back/src/modules/roles/routes.ts`)
//! except that there is no `ADMIN_HAS_NO_PARENT` (admin is a capability, not a role). `POST`,
//! `PATCH` and `DELETE` are additive. All writes go through `TenantTx::insert_role` /
//! `move_role` / `delete_role`, which keep the closure table in step under one per-tenant lock.

use std::collections::HashMap;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use vantegrate_core_store::rbac::{DeleteRole, MoveRole, RoleRow};
use vantegrate_core_store::{StoreError, TenantContext, TenantTx};
use vantegrate_core_types::roles::{
    CreateRoleRequest, RenameRoleRequest, Role, RoleNode, RoleTreeResponse, SetParentRequest,
    SetParentResponse, is_valid_role_key,
};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{RequireCapability, SetupManage};
use crate::error::{ApiError, code};
use crate::validation::{Fields, MAX_DISPLAY_NAME_CHARS};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", post(create))
        .route("/tree", get(tree))
        .route("/{key}", axum::routing::patch(rename).delete(delete))
        .route("/{key}/parent", put(set_parent))
}

fn internal(e: &StoreError) -> ApiError {
    ApiError::internal(e)
}

async fn begin(state: &AppState, tenant: &TenantContext) -> Result<TenantTx, ApiError> {
    state
        .store
        .begin_tenant(tenant)
        .await
        .map_err(|e| internal(&e))
}

fn role_of(row: RoleRow) -> Role {
    Role {
        key: row.key,
        display_name: row.label,
        parent_key: row.parent_key,
    }
}

/// Nests the flat list: nodes are handled deepest first, so a node's children are complete when
/// it is attached to its parent; siblings share a depth and so keep their key order.
pub fn build_tree(mut rows: Vec<RoleRow>) -> Vec<RoleNode> {
    rows.sort_by(|a, b| b.depth.cmp(&a.depth).then_with(|| a.key.cmp(&b.key)));
    let mut pending: HashMap<String, Vec<RoleNode>> = HashMap::new();
    let mut roots = Vec::new();
    for row in rows {
        let children = pending.remove(&row.key).unwrap_or_default();
        let parent = row.parent_key.clone();
        let node = RoleNode {
            role: role_of(row),
            children,
        };
        match parent {
            Some(p) => pending.entry(p).or_default().push(node),
            None => roots.push(node),
        }
    }
    roots
}

/// A key that is not a valid role key (including any NUL or other control byte) can never name a
/// stored role, so it is answered as not found before it reaches the database.
fn existing_key(key: &str) -> Result<(), ApiError> {
    if is_valid_role_key(key) {
        Ok(())
    } else {
        Err(ApiError::role_not_found(key))
    }
}

async fn tree(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<RoleTreeResponse>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let rows = tx.list_roles().await.map_err(|e| internal(&e))?;
    Ok(Json(RoleTreeResponse {
        tree: build_tree(rows),
    }))
}

/// Order of checks like TS: role (404 `ROLE_NOT_FOUND`), self parent (400 `SELF_PARENT`), parent
/// (404 `ROLE_NOT_FOUND`), cycle (400 `CYCLE_DETECTED`).
async fn set_parent(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
    body: Bytes,
) -> Result<Json<SetParentResponse>, ApiError> {
    let req: SetParentRequest = parse_json(&body)?;
    existing_key(&key)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let role_id = tx
        .find_role_id_by_key(&key)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::role_not_found(&key))?;
    if req.parent_key.as_deref() == Some(key.as_str()) {
        return Err(ApiError::bad_request(
            code::SELF_PARENT,
            "A role cannot be its own parent",
        ));
    }
    let parent_id = match req.parent_key.as_deref() {
        None => None,
        Some(parent) => Some({
            existing_key(parent)?;
            tx.find_role_id_by_key(parent)
                .await
                .map_err(|e| internal(&e))?
                .ok_or_else(|| ApiError::role_not_found(parent))?
        }),
    };
    match tx
        .move_role(role_id, parent_id)
        .await
        .map_err(|e| internal(&e))?
    {
        MoveRole::Moved => {}
        // Deleted between the lookups above and the lock.
        MoveRole::NotFound => return Err(ApiError::role_not_found(&key)),
        MoveRole::WouldCycle => {
            return Err(ApiError::bad_request(
                code::CYCLE_DETECTED,
                "Setting this parent would create a cycle in the role hierarchy",
            ));
        }
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(SetParentResponse {
        key,
        parent_key: req.parent_key,
    }))
}

/// 201 with the role; 409 `CONFLICT` for a duplicate key, 404 `ROLE_NOT_FOUND` for an unknown
/// parent. The parent is optional: without it the role is a root.
async fn create(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let req: CreateRoleRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields
        .check(
            is_valid_role_key(&req.key),
            "/key",
            "key must be 1-63 characters: a lowercase letter, then lowercase letters, digits, '_' or '-'",
        )
        .required_text(&req.display_name, "/displayName", "displayName")
        .max_chars(
            &req.display_name,
            MAX_DISPLAY_NAME_CHARS,
            "/displayName",
            "displayName",
        );
    fields.finish()?;
    let parent_key = req.parent_key.as_deref();
    if let Some(parent) = parent_key {
        existing_key(parent)?;
    }
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let parent_id = match parent_key {
        None => None,
        Some(parent) => Some(
            tx.find_role_id_by_key(parent)
                .await
                .map_err(|e| internal(&e))?
                .ok_or_else(|| ApiError::role_not_found(parent))?,
        ),
    };
    let created = tx
        .insert_role(&req.key, &req.display_name, parent_id)
        .await
        .map_err(|e| match (&e, parent_key) {
            // The parent was deleted between the lookup and the insert (foreign key violation).
            (e, Some(parent)) if e.is_foreign_key_violation() => ApiError::role_not_found(parent),
            _ => internal(&e),
        })?;
    if created.is_none() {
        return Err(ApiError::conflict(
            code::CONFLICT,
            format!("a role with key '{}' already exists", req.key),
        ));
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    let role = Role {
        key: req.key,
        display_name: req.display_name,
        parent_key: req.parent_key,
    };
    Ok((StatusCode::CREATED, Json(role)).into_response())
}

async fn rename(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
    body: Bytes,
) -> Result<Json<Role>, ApiError> {
    let req: RenameRoleRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields
        .required_text(&req.display_name, "/displayName", "displayName")
        .max_chars(
            &req.display_name,
            MAX_DISPLAY_NAME_CHARS,
            "/displayName",
            "displayName",
        );
    fields.finish()?;
    existing_key(&key)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    if !tx
        .rename_role(&key, &req.display_name)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::role_not_found(&key));
    }
    let row = tx
        .find_role(&key)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::role_not_found(&key))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(role_of(row)))
}

/// Answers 204. Refused with 409 (`ROLE_HAS_CHILDREN`, `ROLE_HAS_USERS`; ADR-0001 D23): the hierarchy
/// is never orphaned and no user silently loses a role; move or reassign first. The sharing rules
/// that target the role are deleted with it, each with a `delete` audit row (T24).
async fn delete(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(key): Path<String>,
) -> Result<Response, ApiError> {
    existing_key(&key)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let actor = guard.principal.user.id;
    match tx
        .delete_role(&key, actor)
        .await
        .map_err(|e| internal(&e))?
    {
        DeleteRole::Deleted => {}
        DeleteRole::NotFound => return Err(ApiError::role_not_found(&key)),
        DeleteRole::HasChildren => {
            return Err(ApiError::conflict(
                code::ROLE_HAS_CHILDREN,
                format!("El rol '{key}' todavía tiene roles hijos"),
            ));
        }
        DeleteRole::HasUsers => {
            return Err(ApiError::conflict(
                code::ROLE_HAS_USERS,
                format!("El rol '{key}' todavía tiene usuarios asignados"),
            ));
        }
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(key: &str, parent: Option<&str>, depth: i32) -> RoleRow {
        RoleRow {
            key: key.into(),
            label: key.to_uppercase(),
            parent_key: parent.map(str::to_string),
            depth,
        }
    }

    fn keys(nodes: &[RoleNode]) -> Vec<&str> {
        nodes.iter().map(|n| n.role.key.as_str()).collect()
    }

    #[test]
    fn the_tree_nests_children_under_parents_sorted_by_key() {
        let tree = build_tree(vec![
            row("b", None, 0),
            row("a", None, 0),
            row("a2", Some("a"), 1),
            row("a1", Some("a"), 1),
            row("a1x", Some("a1"), 2),
        ]);
        assert_eq!(keys(&tree), ["a", "b"]);
        assert_eq!(keys(&tree[0].children), ["a1", "a2"]);
        assert_eq!(keys(&tree[0].children[0].children), ["a1x"]);
        assert!(tree[1].children.is_empty());
        assert_eq!(tree[0].children[0].role.parent_key.as_deref(), Some("a"));
        assert_eq!(tree[0].role.display_name, "A");
    }
}
