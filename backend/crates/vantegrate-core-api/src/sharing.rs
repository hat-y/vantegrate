//! Record shares (T9d, TS routes 19-21) under `/api/v1/objects/:apiName/records/:id/shares`.
//! Who may share or list the shares of a record: its owner, a `modify_all` holder on the object or
//! a `setup:manage` administrator (TS: owner or admin); the others see the record (404 when they
//! cannot, no enumeration) and get 403 `FORBIDDEN` when they can. Everything about which records
//! a user reaches is in `vantegrate_core_store::records::record_visibility_predicate` (S24);
//! shares are only data it reads. Shares are kept when their record is soft-deleted (restore
//! brings the access back); the share routes answer 404 for a deleted record.
//! Sharing rules (TS routes 22-26) are in [`crate::sharing_rules`].

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::ObjectRow;
use vantegrate_core_store::records::{
    AccessMode, RecordRow, Visibility, record_visibility_predicate,
};
use vantegrate_core_types::grants::{Action, ResourceType, SETUP_KEY};
use vantegrate_core_types::sharing::{ShareList, ShareResponse};

use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_objects::reject_unknown;
use crate::custom_objects::{load_by_api_name, not_found, object_body, object_not_found, parse_id};
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};
use crate::records::record_not_found;
use crate::validation::Fields;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/{api_name}/records/{record_id}/shares",
            get(list).post(create),
        )
        .route(
            "/{api_name}/records/{record_id}/shares/{user_id}",
            delete(revoke),
        )
        .merge(crate::sharing_rules::routes())
}

pub(crate) const LEVELS: [&str; 2] = ["read", "edit"];

/// The transaction, the active object and the record (locked) the principal may share: see the
/// module doc for who that is. Order: object 404, capability 403 (administrators skip it), record
/// 404 (invisible, deleted or malformed id alike), not allowed to share 403.
async fn open_shareable(
    state: &AppState,
    principal: &Principal,
    api_name: &str,
    raw_id: &str,
) -> Result<(TenantTx, ObjectRow, RecordRow), ApiError> {
    let mut tx = begin(state, &principal.tenant).await?;
    let object = load_by_api_name(&mut tx, api_name).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    let caps = &principal.capabilities;
    let admin = caps.allows(ResourceType::Setup, SETUP_KEY, Action::Manage);
    if !admin {
        principal.require(
            ResourceType::Object,
            &object.permission_resource,
            Action::Read,
        )?;
    }
    let id = parse_id(raw_id).ok_or_else(record_not_found)?;
    let user = principal.user.id;
    let visibility = if admin {
        Visibility::All
    } else {
        record_visibility_predicate(user, caps, &object, AccessMode::Read)
    };
    let row = tx
        .find_record(object.id, id, visibility, false, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(record_not_found)?;
    let modify_all = caps.allows(
        ResourceType::Object,
        &object.permission_resource,
        Action::ModifyAll,
    );
    if !(admin || modify_all || row.owner_id == Some(user)) {
        return Err(ApiError::forbidden(
            "Solo pueden compartir este registro su dueño, un administrador o quien pueda modificar todos",
        ));
    }
    Ok((tx, object, row))
}

/// 200 `{shares}`, oldest first.
async fn list(
    State(state): State<AppState>,
    principal: Principal,
    Path((api_name, raw_id)): Path<(String, String)>,
) -> Result<Json<ShareList>, ApiError> {
    let (mut tx, _, record) = open_shareable(&state, &principal, &api_name, &raw_id).await?;
    let rows = tx.list_shares(record.id).await.map_err(|e| internal(&e))?;
    Ok(Json(ShareList {
        shares: rows.iter().map(|r| r.dto()).collect(),
    }))
}

/// `{userId, accessLevel}` and nothing else.
fn share_body(body: &[u8]) -> Result<(Uuid, String), ApiError> {
    let map = object_body(body)?;
    let mut f = Fields::new();
    reject_unknown(&mut f, &map, &["userId", "accessLevel"]);
    let user = map
        .get("userId")
        .and_then(|v| v.as_str())
        .and_then(parse_id);
    f.check(user.is_some(), "/userId", "userId must be a UUID");
    let level = map.get("accessLevel").and_then(|v| v.as_str());
    f.check(
        level.is_some_and(|l| LEVELS.contains(&l)),
        "/accessLevel",
        "accessLevel must be read or edit",
    );
    f.finish()?;
    Ok((
        user.unwrap_or_default(),
        level.unwrap_or_default().to_string(),
    ))
}

/// 201 `{share}`. 400 `UNKNOWN_TARGET` for a user that does not exist in the tenant, 409
/// `SHARE_ALREADY_EXISTS` for a user the record is already shared with (any level: revoke first).
async fn create(
    State(state): State<AppState>,
    principal: Principal,
    Path((api_name, raw_id)): Path<(String, String)>,
    body: Bytes,
) -> Result<(StatusCode, Json<ShareResponse>), ApiError> {
    let (target, level) = share_body(&body)?;
    let (mut tx, _, record) = open_shareable(&state, &principal, &api_name, &raw_id).await?;
    if !tx.user_exists(target).await.map_err(|e| internal(&e))? {
        let mut err = ApiError::bad_request(
            "UNKNOWN_TARGET",
            format!("No se encontró el usuario {target}"),
        );
        err.errors = vec![vantegrate_core_types::FieldError {
            pointer: "/userId".into(),
            detail: "No se encontró el usuario".into(),
        }];
        return Err(err);
    }
    let share = tx
        .insert_share(record.id, target, &level, principal.user.id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| {
            ApiError::conflict(
                "SHARE_ALREADY_EXISTS",
                "El registro ya está compartido con esa persona",
            )
        })?;
    let dto = share.dto();
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(ShareResponse { share: dto })))
}

/// 204; 404 `SHARE_NOT_FOUND` (also for a user id that cannot have a share).
async fn revoke(
    State(state): State<AppState>,
    principal: Principal,
    Path((api_name, raw_id, raw_user)): Path<(String, String, String)>,
) -> Result<StatusCode, ApiError> {
    let (mut tx, _, record) = open_shareable(&state, &principal, &api_name, &raw_id).await?;
    let missing = || not_found("SHARE_NOT_FOUND", "No se encontró el recurso compartido");
    let user = parse_id(&raw_user).ok_or_else(missing)?;
    if !tx
        .delete_share(record.id, user)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(missing());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}
