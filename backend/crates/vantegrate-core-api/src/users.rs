//! `/api/v1/users` (T9b2, TS routes 27-30; T9c1: 31-32 and PATCH): the assignable-user catalog and the direct permission
//! set assignments of a user, optionally expiring. Every route needs `setup:manage` (S23).
//!
//! A user id that is not a UUID of this tenant is 404 `USER_NOT_FOUND` and a set key that cannot
//! name a set is 404 `PERMISSION_SET_NOT_FOUND`, never a 500 (NUL, over-long, malformed).
//! Capabilities are loaded per request, so an assignment change shows in the affected user's
//! next request (ADR-0001 D16, D24).

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use chrono::{DateTime, Utc};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::permission_sets::{
    AssignRequest, AssignResponse, AssignableUser, ExpirationRequest, UsersResponse,
};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{RequireCapability, SetupManage};
use crate::error::{ApiError, code};
use crate::groups::group_id;
use crate::permission_sets::{begin_guarded, existing_key, internal, iso, keep_a_setup_manager};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list))
        .route(
            "/{id}/permission-sets/{key}",
            axum::routing::post(assign)
                .patch(set_expiration)
                .delete(revoke),
        )
        .route(
            "/{id}/permission-set-groups/{key}",
            axum::routing::post(assign_group)
                .patch(set_group_expiration)
                .delete(revoke_group),
        )
}

async fn list(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<UsersResponse>, ApiError> {
    let mut tx = crate::permission_sets::begin(&state, &guard.principal.tenant).await?;
    let rows = tx.list_users().await.map_err(|e| internal(&e))?;
    Ok(Json(UsersResponse {
        users: rows
            .into_iter()
            .map(|u| AssignableUser {
                id: u.id.to_string(),
                email: u.email,
                display_name: u.display_name,
                is_active: u.is_active,
                role_key: u.role_key,
                role_label: u.role_label,
                created_at: iso(u.created_at),
            })
            .collect(),
    }))
}

/// `None` (no expiration) or an RFC 3339 instant strictly in the future: else 400
/// `VALIDATION_ERROR` (not a date) or 400 `EXPIRATION_IN_PAST` (at or before now).
pub(crate) fn parse_expiration(raw: Option<&str>) -> Result<Option<DateTime<Utc>>, ApiError> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let at = DateTime::parse_from_rfc3339(raw)
        .map_err(|_| {
            ApiError::validation(vec![FieldError {
                pointer: "/expirationDate".into(),
                detail: "expirationDate must be an RFC 3339 date-time".into(),
            }])
        })?
        .with_timezone(&Utc);
    if at <= Utc::now() {
        return Err(ApiError::bad_request(
            code::EXPIRATION_IN_PAST,
            format!("Expiration date must be in the future: {raw}"),
        ));
    }
    Ok(Some(at))
}

/// The set (404 `PERMISSION_SET_NOT_FOUND`) and then the user (404 `USER_NOT_FOUND`) of an
/// assignment route, both looked up inside the caller's tenant.
async fn resolve(tx: &mut TenantTx, id: &str, key: &str) -> Result<(Uuid, Uuid), ApiError> {
    existing_key(key)?;
    let set_id = tx
        .find_permission_set_id(key)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::permission_set_not_found(key))?;
    // A set with a platform-only grant (S26) is neither assigned, re-dated nor revoked here.
    if tx
        .set_holds_platform_grant(set_id)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::platform_grant());
    }
    let user_id = Uuid::parse_str(id).map_err(|_| ApiError::user_not_found())?;
    if !tx.user_exists(user_id).await.map_err(|e| internal(&e))? {
        return Err(ApiError::user_not_found());
    }
    Ok((user_id, set_id))
}

/// 201. Assigning again updates the expiration (the body is optional: none = no expiration).
async fn assign(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((id, key)): Path<(String, String)>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let req: AssignRequest = if body.is_empty() {
        AssignRequest::default()
    } else {
        parse_json(&body)?
    };
    let expiration = parse_expiration(req.expiration_date.as_deref())?;
    let (mut tx, before) = begin_guarded(&state, &guard.principal.tenant).await?;
    let (user_id, set_id) = resolve(&mut tx, &id, &key).await?;
    tx.assign_permission_set(user_id, set_id, expiration)
        .await
        .map_err(|e| {
            // The user or the set was deleted between the lookups and the insert.
            if e.is_foreign_key_violation() {
                ApiError::user_not_found()
            } else {
                internal(&e)
            }
        })?;
    // A re-assign can move the expiration earlier (S26).
    keep_a_setup_manager(&mut tx, before).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    let res = AssignResponse {
        user_id: user_id.to_string(),
        permission_set_key: key,
    };
    Ok((StatusCode::CREATED, Json(res)).into_response())
}

/// 200 `{ok: true}`; 404 `GRANT_NOT_FOUND` when the user does not hold the set.
async fn set_expiration(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((id, key)): Path<(String, String)>,
    body: Bytes,
) -> Result<Json<serde_json::Value>, ApiError> {
    let req: ExpirationRequest = parse_json(&body)?;
    let expiration = parse_expiration(req.expiration_date.as_deref())?;
    let (mut tx, before) = begin_guarded(&state, &guard.principal.tenant).await?;
    let (user_id, set_id) = resolve(&mut tx, &id, &key).await?;
    if !tx
        .update_assignment_expiration(user_id, set_id, expiration)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            code::GRANT_NOT_FOUND,
            format!("No grant found for user {user_id} and set {key}"),
        ));
    }
    keep_a_setup_manager(&mut tx, before).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// 204, also when the user did not hold the set (TS parity); 409 `LAST_SETUP_MANAGER` (S26).
async fn revoke(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((id, key)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let (mut tx, before) = begin_guarded(&state, &guard.principal.tenant).await?;
    let (user_id, set_id) = resolve(&mut tx, &id, &key).await?;
    tx.revoke_permission_set(user_id, set_id)
        .await
        .map_err(|e| internal(&e))?;
    keep_a_setup_manager(&mut tx, before).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// The group (404 `GROUP_NOT_FOUND`) and then the user (404 `USER_NOT_FOUND`) of a group
/// membership route, both looked up inside the caller's tenant.
async fn resolve_group(tx: &mut TenantTx, id: &str, key: &str) -> Result<(Uuid, Uuid), ApiError> {
    let group = group_id(tx, key).await?;
    let user_id = Uuid::parse_str(id).map_err(|_| ApiError::user_not_found())?;
    if !tx.user_exists(user_id).await.map_err(|e| internal(&e))? {
        return Err(ApiError::user_not_found());
    }
    Ok((user_id, group))
}

/// 204 (TS parity). Assigning again updates the expiration (the body is optional: none = no
/// expiration); that can move it earlier, so the guard runs (S25, S26).
async fn assign_group(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((id, key)): Path<(String, String)>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let req: AssignRequest = if body.is_empty() {
        AssignRequest::default()
    } else {
        parse_json(&body)?
    };
    let expiration = parse_expiration(req.expiration_date.as_deref())?;
    let (mut tx, before) = begin_guarded(&state, &guard.principal.tenant).await?;
    let (user_id, group) = resolve_group(&mut tx, &id, &key).await?;
    tx.assign_permission_set_group(user_id, group, expiration)
        .await
        .map_err(|e| {
            // The user or the group was deleted between the lookups and the insert.
            if e.is_foreign_key_violation() {
                ApiError::user_not_found()
            } else {
                internal(&e)
            }
        })?;
    keep_a_setup_manager(&mut tx, before).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// 200 `{ok: true}`; 404 `GRANT_NOT_FOUND` when the user is not a member of the group.
async fn set_group_expiration(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((id, key)): Path<(String, String)>,
    body: Bytes,
) -> Result<Json<serde_json::Value>, ApiError> {
    let req: ExpirationRequest = parse_json(&body)?;
    let expiration = parse_expiration(req.expiration_date.as_deref())?;
    let (mut tx, before) = begin_guarded(&state, &guard.principal.tenant).await?;
    let (user_id, group) = resolve_group(&mut tx, &id, &key).await?;
    if !tx
        .update_group_assignment_expiration(user_id, group, expiration)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            code::GRANT_NOT_FOUND,
            format!("No grant found for user {user_id} and group {key}"),
        ));
    }
    keep_a_setup_manager(&mut tx, before).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// 204, also when the user was not a member (TS parity); 409 `LAST_SETUP_MANAGER` (S26).
async fn revoke_group(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((id, key)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let (mut tx, before) = begin_guarded(&state, &guard.principal.tenant).await?;
    let (user_id, group) = resolve_group(&mut tx, &id, &key).await?;
    tx.revoke_permission_set_group(user_id, group)
        .await
        .map_err(|e| internal(&e))?;
    keep_a_setup_manager(&mut tx, before).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_expiration_must_be_a_future_rfc3339_instant() {
        assert_eq!(parse_expiration(None).unwrap(), None);
        let future = (Utc::now() + chrono::Duration::hours(1)).to_rfc3339();
        assert!(parse_expiration(Some(&future)).unwrap().is_some());
        let past = (Utc::now() - chrono::Duration::seconds(1)).to_rfc3339();
        assert_eq!(
            parse_expiration(Some(&past)).unwrap_err().code,
            code::EXPIRATION_IN_PAST
        );
        for bad in ["tomorrow", "", "2030-01-01", "2030-01-01T00:00:00\u{0}Z"] {
            assert_eq!(
                parse_expiration(Some(bad)).unwrap_err().code,
                code::VALIDATION_ERROR,
                "{bad:?}"
            );
        }
    }
}
