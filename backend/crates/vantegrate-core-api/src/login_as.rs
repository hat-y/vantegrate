//! "Ver como" (login-as, odd/tasks/login-as.md S2-S5, L4): an administrator who holds the grant
//! `tool.login-as:execute` acts as another person to check what they see and can do, with real,
//! audited actions.
//!
//! * `POST /api/v1/admin/users/{id}/login-as` starts a view: the person must be in the same tenant,
//!   active, not the caller and not an administrator (`setup:manage`, S4). It stores a
//!   `login_as_sessions` row, audits `login_as_start` and answers an access token whose `sub` is the
//!   PERSON and whose claims `act` (the administrator) and `las` (the session) name who is really
//!   there. There is no normal refresh token: the view is renewed only by
//! * `POST /api/v1/auth/login-as/refresh` (same token in, new token out) and ended by
//! * `POST /api/v1/auth/login-as/exit` (audits `login_as_end`; afterwards neither token works).
//!
//! The claims are only a pointer: [`validate_view`] runs on EVERY request (from the principal) and
//! refuses the token (401) unless the session row is open and matches `sub`/`act`, the
//! administrator is active, still holds the grant and his own session generation is current, and
//! the person is active, not an administrator and at the generation of the token. So exiting,
//! closing the person's sessions, deactivating either of them or taking the grant away ends the
//! view at once (S5). Writes made in the view carry `impersonator_id` through
//! `Store::begin_tenant` (see `TenantContext::with_impersonator`), not through each handler.

use axum::Json;
use axum::Router;
use axum::extract::{Path, State};
use axum::routing::post;
use uuid::Uuid;
use vantegrate_core_auth::ACCESS_TTL_SECS;
use vantegrate_core_store::TenantTx;
use vantegrate_core_types::grants::{
    Action, CapabilitySet, ResourceType, SETUP_KEY, TOOL_LOGIN_AS,
};
use vantegrate_core_types::users::{LoginAsExitResponse, LoginAsResponse};

use crate::app::AppState;
use crate::auth::{ActingClaim, UNAUTHENTICATED, access_token, session_revoked, unix_now};
use crate::capability::{ActingAdmin, RequireCapability, Requirement, SessionPrincipal};
use crate::error::{ApiError, code};
use crate::permission_sets::{begin, internal, opens_platform_tools};

/// `tool.login-as:execute`: who may open a view (S3).
pub struct LoginAs;

impl Requirement for LoginAs {
    const RESOURCE_TYPE: ResourceType = ResourceType::Tool;
    const KEY: &'static str = TOOL_LOGIN_AS;
    const ACTION: Action = Action::Execute;
}

/// Routes under `/api/v1/admin/users`.
pub fn admin_routes() -> Router<AppState> {
    Router::new().route("/{id}/login-as", post(start))
}

/// Routes under `/api/v1/auth` (they need the view token itself, not a grant).
pub fn auth_routes() -> Router<AppState> {
    Router::new()
        .route("/login-as/refresh", post(refresh))
        .route("/login-as/exit", post(exit))
}

/// Whether a person's effective capabilities make them an administrator (S4).
pub(crate) fn holds_setup_manage(capabilities: &CapabilitySet) -> bool {
    capabilities.allows(ResourceType::Setup, SETUP_KEY, Action::Manage)
}

/// The double validation of a "Ver como" token (see the module docs), against the database, for
/// the person (`user`, `user_capabilities`, already loaded and checked for activity and
/// generation by the caller) it names. Every failure is the same 401 a dead token gets.
pub(crate) async fn validate_view(
    tx: &mut TenantTx,
    acting: &ActingClaim,
    user: &vantegrate_core_store::auth::AuthUser,
    user_capabilities: &CapabilitySet,
) -> Result<ActingAdmin, ApiError> {
    let dead = || ApiError::unauthorized(UNAUTHENTICATED);
    let session = tx
        .find_login_as_session(acting.session_id)
        .await
        .map_err(|e| internal(&e))?
        .filter(|s| s.open && s.admin_id == acting.admin_id && s.user_id == user.id)
        .ok_or_else(dead)?;
    let admin = tx
        .find_user_by_id(session.admin_id)
        .await
        .map_err(|e| internal(&e))?
        .filter(|a| a.is_active)
        .ok_or_else(dead)?;
    let generation = u64::try_from(session.admin_session_generation).unwrap_or(0);
    if session_revoked(generation, admin.session_generation) {
        return Err(dead());
    }
    let admin_capabilities = tx
        .effective_capabilities(admin.id)
        .await
        .map_err(|e| internal(&e))?;
    if !admin_capabilities.allows(LoginAs::RESOURCE_TYPE, LoginAs::KEY, LoginAs::ACTION)
        || holds_setup_manage(user_capabilities)
        || opens_platform_tools(user_capabilities, &admin_capabilities)
    {
        return Err(dead());
    }
    Ok(ActingAdmin {
        id: admin.id,
        display_name: admin.display_name,
        session_id: session.id,
    })
}

/// 200 `{accessToken, expiresIn, sessionId}`. Order: 401 (no session), 403 (no grant, or the caller
/// is itself in a view), 404 `USER_NOT_FOUND` (malformed, unknown or another tenant's id), then
/// 409: `CONFLICT` for yourself or an administrator, `USER_INACTIVE` for a deactivated person.
/// Nothing is written by a refusal.
async fn start(
    State(state): State<AppState>,
    guard: RequireCapability<LoginAs>,
    Path(id): Path<String>,
) -> Result<Json<LoginAsResponse>, ApiError> {
    let principal = &guard.principal;
    if principal.acting_admin.is_some() {
        return Err(ApiError::forbidden(
            "No se puede abrir «Ver como» desde una sesión de «Ver como»",
        ));
    }
    let target_id = Uuid::parse_str(&id).map_err(|_| ApiError::user_not_found())?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let target = tx
        .find_user_by_id(target_id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::user_not_found)?;
    if target.id == principal.user.id {
        return Err(ApiError::conflict(
            code::CONFLICT,
            "No puedes ver como tu propia cuenta",
        ));
    }
    if !target.is_active {
        return Err(ApiError::conflict(
            code::USER_INACTIVE,
            "La persona está desactivada",
        ));
    }
    let capabilities = tx
        .effective_capabilities(target.id)
        .await
        .map_err(|e| internal(&e))?;
    if holds_setup_manage(&capabilities) {
        return Err(ApiError::conflict(
            code::CONFLICT,
            "No se puede ver como otra persona administradora",
        ));
    }
    if opens_platform_tools(&capabilities, &principal.capabilities) {
        return Err(ApiError::platform_permission());
    }
    let session = tx
        .create_login_as_session(
            principal.user.id,
            target.id,
            principal.user.session_generation,
        )
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(LoginAsResponse {
        access_token: access_token(
            &state,
            target.id,
            &principal.tenant,
            unix_now(),
            target.session_generation,
            None,
            Some((principal.user.id, session)),
        ),
        expires_in: ACCESS_TTL_SECS,
        session_id: session.to_string(),
    }))
}

/// The view token of this request, or the 401 of a token that is not one.
fn acting_of(principal: &crate::capability::Principal) -> Result<&ActingAdmin, ApiError> {
    principal
        .acting_admin
        .as_ref()
        .ok_or_else(|| ApiError::unauthorized(UNAUTHENTICATED))
}

/// 200 with a new token of the same view. The principal already ran [`validate_view`], so the
/// session is open and every condition of S5 holds right now; a closed view is a 401.
async fn refresh(
    State(state): State<AppState>,
    SessionPrincipal(principal): SessionPrincipal,
) -> Result<Json<LoginAsResponse>, ApiError> {
    let acting = acting_of(&principal)?;
    Ok(Json(LoginAsResponse {
        access_token: access_token(
            &state,
            principal.user.id,
            &principal.tenant,
            unix_now(),
            principal.user.session_generation,
            None,
            Some((acting.id, acting.session_id)),
        ),
        expires_in: ACCESS_TTL_SECS,
        session_id: acting.session_id.to_string(),
    }))
}

/// 200 `{ok: true}`: the view is closed for good and `login_as_end` is audited. The token that
/// asked is dead from then on, so a second exit is a 401.
async fn exit(
    State(state): State<AppState>,
    SessionPrincipal(principal): SessionPrincipal,
) -> Result<Json<LoginAsExitResponse>, ApiError> {
    let session_id = acting_of(&principal)?.session_id;
    let mut tx = begin(&state, &principal.tenant).await?;
    tx.exit_login_as_session(session_id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(LoginAsExitResponse { ok: true }))
}
