//! `/api/v1/me/sessions` and `/api/v1/me/email-change` (setup-vantegrate-look T13, S13, S14): where
//! one's account is open, closing sessions, and changing one's own email. No route takes a user id:
//! the person is the one of the token. All are refused inside «Ver como» and while a temporary
//! password is still in place.

use std::time::Instant;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{FromRequestParts, Path, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use uuid::Uuid;
use vantegrate_core_auth::hash_refresh_token;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::user_sessions::OpenSession;
use vantegrate_core_types::users::{
    ChangeEmailResponse, CloseSessionsResponse, MySession, MySessionsResponse,
    OwnEmailChangeRequest,
};

use crate::app::AppState;
use crate::auth::{
    AuthUser, ClientIp, REFRESH_COOKIE, active_user, check_current_password, cleared_cookies,
    cookie_value, parse_json,
};
use crate::capability::Principal;
use crate::error::{ApiError, code};
use crate::permission_sets::{begin, internal, iso};
use crate::users::{EmailChangeAsker, deliverable_email, start_email_change};
use crate::validation::{Fields, MAX_PASSWORD_LEN};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/sessions", get(list_sessions))
        .route("/sessions/close-others", post(close_others))
        .route("/sessions/{id}", delete(close_session))
        .route(
            "/email-change",
            get(pending_change)
                .post(request_change)
                .delete(cancel_change),
        )
        .route("/email-change/resend", post(resend_change))
}

/// The person acting on their own account.
pub(crate) struct Own(pub(crate) Principal);

impl FromRequestParts<AppState> for Own {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let principal = Principal::from_request_parts(parts, state).await?;
        if principal.acting_admin.is_some() {
            return Err(ApiError::forbidden(
                "No disponible mientras ves como otra persona",
            ));
        }
        Ok(Self(principal))
    }
}

/// Takes the person's turn to end sessions, then makes sure the one asking was not ended while
/// it waited: of two that would end each other, one stays.
async fn take_turn(tx: &mut TenantTx, auth: &AuthUser) -> Result<(), ApiError> {
    tx.lock_user_sessions(auth.user_id)
        .await
        .map_err(|e| internal(&e))?;
    active_user(tx, auth).await?;
    Ok(())
}

/// The session of the browser asking: the family of its live refresh cookie.
async fn current_session(
    tx: &mut TenantTx,
    user_id: Uuid,
    headers: &HeaderMap,
) -> Result<Option<Uuid>, ApiError> {
    Ok(match cookie_value(headers, REFRESH_COOKIE) {
        Some(token) => tx
            .live_family_of_token(user_id, &hash_refresh_token(&token))
            .await
            .map_err(|e| internal(&e))?,
        None => None,
    })
}

async fn open_sessions(tx: &mut TenantTx, user_id: Uuid) -> Result<Vec<OpenSession>, ApiError> {
    tx.open_sessions(user_id).await.map_err(|e| internal(&e))
}

/// Audited like the other session actions: who and how many, never an address or a device.
async fn audit_closed(
    tx: &mut TenantTx,
    user_id: Uuid,
    action: &str,
    closed: usize,
) -> Result<(), ApiError> {
    // Ending a session also ends an open «Ver como», like logging out does (login-as S5).
    tx.end_login_as_sessions_of_admin(user_id, "logout")
        .await
        .map_err(|e| internal(&e))?;
    tx.insert_setup_audit(&SetupAuditEntry {
        actor: user_id,
        action,
        section: "account",
        target_type: "user",
        target_key: &user_id.to_string(),
        before: None,
        after: Some(&serde_json::json!({ "closedSessions": closed })),
    })
    .await
    .map_err(|e| internal(&e))
}

/// 200 `{sessions}`: the current one first, then by last activity.
async fn list_sessions(
    State(state): State<AppState>,
    Own(principal): Own,
    headers: HeaderMap,
) -> Result<Json<MySessionsResponse>, ApiError> {
    let user_id = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    let current = current_session(&mut tx, user_id, &headers).await?;
    let mut rows = open_sessions(&mut tx, user_id).await?;
    // Stable: the rest keep the order by last activity.
    rows.sort_by_key(|s| Some(s.id) != current);
    Ok(Json(MySessionsResponse {
        sessions: rows
            .into_iter()
            .map(|s| MySession {
                current: Some(s.id) == current,
                id: s.id.to_string(),
                device: s.device,
                address: s.address,
                started_at: iso(s.started_at),
                last_seen_at: iso(s.last_seen_at),
            })
            .collect(),
    }))
}

/// Another person's, a closed and an unknown id are the same 404; a success is 204, and closing
/// the current one is a logout (the cookies are cleared too).
async fn close_session(
    State(state): State<AppState>,
    Own(principal): Own,
    auth: AuthUser,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let family = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let user_id = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    take_turn(&mut tx, &auth).await?;
    let current = current_session(&mut tx, user_id, &headers).await?;
    if !open_sessions(&mut tx, user_id)
        .await?
        .iter()
        .any(|s| s.id == family)
    {
        return Err(ApiError::not_found());
    }
    tx.close_session(user_id, family)
        .await
        .map_err(|e| internal(&e))?;
    audit_closed(&mut tx, user_id, "session_close", 1).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(if current == Some(family) {
        (StatusCode::NO_CONTENT, cleared_cookies()?).into_response()
    } else {
        StatusCode::NO_CONTENT.into_response()
    })
}

/// 200 `{closed}`. 409 without a recognisable current session: nothing is closed rather than all.
async fn close_others(
    State(state): State<AppState>,
    Own(principal): Own,
    auth: AuthUser,
    headers: HeaderMap,
) -> Result<Json<CloseSessionsResponse>, ApiError> {
    let user_id = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    take_turn(&mut tx, &auth).await?;
    let Some(current) = current_session(&mut tx, user_id, &headers).await? else {
        return Err(ApiError::conflict(
            code::CONFLICT,
            "No pudimos reconocer esta sesión. Volvé a ingresar para cerrar las demás.",
        ));
    };
    let closed = open_sessions(&mut tx, user_id)
        .await?
        .iter()
        .filter(|s| s.id != current)
        .count();
    tx.close_other_sessions(user_id, current)
        .await
        .map_err(|e| internal(&e))?;
    audit_closed(&mut tx, user_id, "sessions_close_others", closed).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(CloseSessionsResponse {
        closed: u32::try_from(closed).unwrap_or(u32::MAX),
    }))
}

/// 200 `{newEmail, expiresAt}` or `null`.
async fn pending_change(
    State(state): State<AppState>,
    Own(principal): Own,
) -> Result<Json<Option<ChangeEmailResponse>>, ApiError> {
    let mut tx = begin(&state, &principal.tenant).await?;
    let pending = tx
        .pending_email_change(principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(pending.map(|(new_email, expires_at)| {
        ChangeEmailResponse {
            new_email,
            expires_at: iso(expires_at),
        }
    })))
}

/// 202 `{newEmail, expiresAt}`, the administrator's change asked by the person with their password.
async fn request_change(
    State(state): State<AppState>,
    Own(principal): Own,
    auth: AuthUser,
    ClientIp(ip): ClientIp,
    body: Bytes,
) -> Result<Response, ApiError> {
    state
        .limiter
        .check_ip(ip, Instant::now())
        .map_err(|l| ApiError::rate_limited(l.retry_after_secs))?;
    let req: OwnEmailChangeRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields
        .email(&req.new_email, "/newEmail")
        .required(&req.password, "/password", "password")
        .max_bytes(&req.password, MAX_PASSWORD_LEN, "/password", "password");
    fields.finish()?;
    let new_email = deliverable_email(&req.new_email, "/newEmail")?;
    check_current_password(&state, &principal, req.password).await?;
    link_budget(&state, &principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    // The password was checked before this transaction. Under the lock a change of password
    // waits behind, so either it retires this link or it is seen here and nothing is stored.
    tx.lock_email_change(principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    let now = active_user(&mut tx, &auth).await?;
    if now.password_hash != principal.user.password_hash {
        return Err(ApiError::unauthorized("Invalid credentials"));
    }
    send_link(&state, &principal, tx, new_email).await
}

/// 202: a new link to the same address; the previous one stops working.
async fn resend_change(
    State(state): State<AppState>,
    Own(principal): Own,
) -> Result<Response, ApiError> {
    let user_id = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    tx.lock_email_change(user_id)
        .await
        .map_err(|e| internal(&e))?;
    let Some((new_email, _)) = tx
        .pending_email_change(user_id)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            code::NOT_FOUND,
            "No hay un cambio de correo pendiente",
        ));
    };
    link_budget(&state, &principal)?;
    send_link(&state, &principal, tx, new_email).await
}

/// 204, also with nothing pending.
async fn cancel_change(
    State(state): State<AppState>,
    Own(principal): Own,
) -> Result<StatusCode, ApiError> {
    let mut tx = begin(&state, &principal.tenant).await?;
    tx.cancel_email_change(principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}

fn link_budget(state: &AppState, principal: &Principal) -> Result<(), ApiError> {
    state
        .abuse_limiter
        .email_change(principal.tenant.id(), principal.user.id, Instant::now())
}

async fn send_link(
    state: &AppState,
    principal: &Principal,
    tx: TenantTx,
    new_email: String,
) -> Result<Response, ApiError> {
    let user_id = principal.user.id;
    let body = start_email_change(
        state,
        &principal.tenant,
        tx,
        user_id,
        user_id,
        new_email,
        EmailChangeAsker::Person,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(body)).into_response())
}
