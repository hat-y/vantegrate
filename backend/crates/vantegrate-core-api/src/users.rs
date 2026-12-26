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
use axum::extract::{Extension, Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use chrono::{DateTime, Duration, Utc};
use std::time::Instant;
use uuid::Uuid;
use vantegrate_core_auth::{hash_refresh_token, new_link_token};
use vantegrate_core_mailer::{Mail, templates};
use vantegrate_core_store::user_admin::{
    ActiveChange, EmailChangeConfirm, EmailChangeRequest, NewEmailChange,
};
use vantegrate_core_store::{TenantContext, TenantTx};
use vantegrate_core_types::permission_sets::{
    AssignRequest, AssignResponse, AssignableUser, ExpirationRequest, UsersResponse,
};
use vantegrate_core_types::users::{
    ChangeEmailRequest, ChangeEmailResponse, ConfirmEmailChangeRequest, EmailChangeTokenInfo,
    RevokeSessionsResponse, UserActiveResponse, user_photo_url,
};
use vantegrate_core_types::{FieldError, canonical_email};

use crate::app::AppState;
use crate::auth::{ClientIp, parse_json};
use crate::capability::{RequireCapability, SetupManage};
use crate::error::{ApiError, code};
use crate::groups::group_id;
use crate::onboarding::{gone, link_url_at, load_email_brand, mail_not_sent, token_hash_of};
use crate::permission_sets::{
    begin_guarded, check_guarded, existing_key, internal, iso, keep_platform_tools,
    opens_platform_tools,
};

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

/// `/api/v1/admin/users/{id}/...` routes of user administration (user-admin S4, S5), merged with
/// the other admin user routes. All need `setup:manage`; the user is looked up inside the caller's
/// tenant (RLS), so a user of another tenant is a 404 `USER_NOT_FOUND` like an unknown or
/// malformed id.
pub fn admin_routes() -> Router<AppState> {
    Router::new()
        .route("/{id}/deactivate", axum::routing::post(deactivate))
        .route("/{id}/reactivate", axum::routing::post(reactivate))
        .route(
            "/{id}/sessions/revoke",
            axum::routing::post(revoke_sessions),
        )
        .route("/{id}/email", axum::routing::post(change_email))
}

/// Public routes of the email change (nested under `/auth`): the link works with no session, the
/// tenant comes from the Host, like the password links.
pub fn email_change_public_routes() -> Router<AppState> {
    Router::new()
        .route("/email-change/token/{token}", get(email_change_info))
        .route(
            "/email-change/confirm",
            axum::routing::post(confirm_email_change),
        )
}

/// How long an email-change link works.
pub const EMAIL_CHANGE_TTL_HOURS: u32 = 24;
/// Path of the web page that confirms the change (`?token=`).
pub const EMAIL_CHANGE_LINK_PATH: &str = "/confirmar-email";

fn user_id_of(id: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(id).map_err(|_| ApiError::user_not_found())
}

/// `LAST_SETUP_MANAGER` in the words an administrator reads (the shared guard's text is English).
async fn keep_a_manager(tx: &mut TenantTx, before: i64) -> Result<(), ApiError> {
    if tx
        .ensure_setup_manager_remains(before)
        .await
        .map_err(|e| internal(&e))?
    {
        return Ok(());
    }
    Err(ApiError::conflict(
        code::LAST_SETUP_MANAGER,
        "Debe quedar al menos una persona administradora activa en la organización",
    ))
}

/// 200 `{id, isActive: false, changed}`. Order: 404 (id), 409 `CANNOT_DEACTIVATE_SELF`, then the
/// last-administrator guard (409 `LAST_SETUP_MANAGER`, same lock and count as the permission
/// routes, S26) around the write. Deactivating closes every session of the person at once.
/// Idempotent: an inactive person answers `changed: false` and nothing is written or audited.
async fn deactivate(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
) -> Result<Json<UserActiveResponse>, ApiError> {
    let user_id = user_id_of(&id)?;
    let principal = &guard.principal;
    if user_id == principal.user.id {
        return Err(ApiError::cannot_deactivate_self());
    }
    let (mut tx, before) = begin_guarded(&state, principal).await?;
    let change = tx
        .set_user_active(principal.user.id, user_id, false)
        .await
        .map_err(|e| internal(&e))?;
    if change == ActiveChange::NotFound {
        return Err(ApiError::user_not_found());
    }
    keep_a_manager(&mut tx, before.managers).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(UserActiveResponse {
        id: user_id.to_string(),
        is_active: false,
        changed: change == ActiveChange::Changed,
    }))
}

/// 200 `{id, isActive: true, changed}`; the password is unchanged and the sessions closed by the
/// deactivation stay closed (the person logs in again). Idempotent like `deactivate`.
async fn reactivate(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
) -> Result<Json<UserActiveResponse>, ApiError> {
    let user_id = user_id_of(&id)?;
    let principal = &guard.principal;
    let (mut tx, before) = begin_guarded(&state, principal).await?;
    let change = tx
        .set_user_active(principal.user.id, user_id, true)
        .await
        .map_err(|e| internal(&e))?;
    if change == ActiveChange::NotFound {
        return Err(ApiError::user_not_found());
    }
    keep_platform_tools(&mut tx, &before).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(UserActiveResponse {
        id: user_id.to_string(),
        is_active: true,
        changed: change == ActiveChange::Changed,
    }))
}

/// 200 `{revoked}`: every refresh token of the person is revoked and their access tokens stop
/// working at once; the account stays active and they can log in again. Works on the caller too
/// (their next request is then a 401). Audited as `user_sessions_revoke`.
async fn revoke_sessions(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
) -> Result<Json<RevokeSessionsResponse>, ApiError> {
    let user_id = user_id_of(&id)?;
    let principal = &guard.principal;
    let mut tx = crate::permission_sets::begin(&state, &principal.tenant).await?;
    let revoked = tx
        .revoke_user_sessions(principal.user.id, user_id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::user_not_found)?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(RevokeSessionsResponse { revoked }))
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
                photo_url: u
                    .photo_version
                    .map(|v| user_photo_url(&u.id.to_string(), &v)),
                id: u.id.to_string(),
                email: u.email,
                display_name: u.display_name,
                is_active: u.is_active,
                role_key: u.role_key,
                role_label: u.role_label,
                created_at: iso(u.created_at),
                last_login_at: u.last_login_at.map(iso),
                job_title: u.job_title,
                phone: u.phone,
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
    let (mut tx, before) = begin_guarded(&state, &guard.principal).await?;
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
    check_guarded(&mut tx, &before).await?;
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
    let (mut tx, before) = begin_guarded(&state, &guard.principal).await?;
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
    check_guarded(&mut tx, &before).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// 204, also when the user did not hold the set (TS parity); 409 `LAST_SETUP_MANAGER` (S26).
async fn revoke(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((id, key)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let (mut tx, before) = begin_guarded(&state, &guard.principal).await?;
    let (user_id, set_id) = resolve(&mut tx, &id, &key).await?;
    tx.revoke_permission_set(user_id, set_id)
        .await
        .map_err(|e| internal(&e))?;
    check_guarded(&mut tx, &before).await?;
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
    let (mut tx, before) = begin_guarded(&state, &guard.principal).await?;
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
    check_guarded(&mut tx, &before).await?;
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
    let (mut tx, before) = begin_guarded(&state, &guard.principal).await?;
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
    check_guarded(&mut tx, &before).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// 204, also when the user was not a member (TS parity); 409 `LAST_SETUP_MANAGER` (S26).
async fn revoke_group(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((id, key)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let (mut tx, before) = begin_guarded(&state, &guard.principal).await?;
    let (user_id, group) = resolve_group(&mut tx, &id, &key).await?;
    tx.revoke_permission_set_group(user_id, group)
        .await
        .map_err(|e| internal(&e))?;
    check_guarded(&mut tx, &before).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// 202 `{newEmail, expiresAt}`. Order: 404 (id) -> 400 (body) -> 404 (user) -> 409 `USER_INACTIVE`,
/// 400 (same address) and 409 `EMAIL_IN_USE`, all before anything is stored. The person keeps
/// their current email until the owner of the new one opens the link (24 h, one use, only its
/// hash stored): a confirmation with the link goes to the NEW address and a notice without any
/// link to the CURRENT one. A newer request ends the earlier pending link. The notice goes out
/// first and the link only after it; `503 EMAIL_NOT_SENT` when either mail cannot be sent, and
/// then nothing was stored (see the transaction note below), so no link stays usable.
async fn change_email(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let user_id = user_id_of(&id)?;
    let req: ChangeEmailRequest = parse_json(&body)?;
    let mut fields = crate::validation::Fields::new();
    fields.email(&req.email, "/email");
    fields.finish()?;
    let new_email = deliverable_email(&req.email, "/email")?;
    let tenant = &guard.principal.tenant;
    let mut tx = crate::permission_sets::begin(&state, tenant).await?;
    // Whoever reads the new mailbox can reset the password: it is a way into the account.
    let theirs = tx
        .effective_capabilities(user_id)
        .await
        .map_err(|e| internal(&e))?;
    if opens_platform_tools(&theirs, &guard.principal.capabilities) {
        return Err(ApiError::platform_permission());
    }
    let res = start_email_change(
        &state,
        tenant,
        tx,
        guard.principal.user.id,
        user_id,
        new_email,
        EmailChangeAsker::Administrator,
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(res)).into_response())
}

/// `raw` as the canonical address a change can be mailed to; 400 on `pointer` otherwise.
pub(crate) fn deliverable_email(raw: &str, pointer: &str) -> Result<String, ApiError> {
    let invalid = |detail: &str| {
        ApiError::validation(vec![FieldError {
            pointer: pointer.into(),
            detail: detail.into(),
        }])
    };
    let new_email =
        canonical_email(raw).ok_or_else(|| invalid("email must be a valid email address"))?;
    if !vantegrate_core_mailer::is_deliverable_address(&new_email) {
        return Err(invalid("email must be an address that can receive mail"));
    }
    Ok(new_email)
}

/// Who asks for a change of address: the mails say it, and the refusals point at their field.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EmailChangeAsker {
    Administrator,
    Person,
}

/// Stores the pending change of `user_id` asked by `actor` (an administrator or the person), mails
/// the notice and the link, and commits `tx` only when both mails were accepted.
pub(crate) async fn start_email_change(
    state: &AppState,
    tenant: &TenantContext,
    mut tx: TenantTx,
    actor: Uuid,
    user_id: Uuid,
    new_email: String,
    asker: EmailChangeAsker,
) -> Result<ChangeEmailResponse, ApiError> {
    let token = new_link_token();
    let expires_at = Utc::now() + Duration::hours(i64::from(EMAIL_CHANGE_TTL_HOURS));
    let outcome = tx
        .request_email_change(
            actor,
            &NewEmailChange {
                user_id,
                new_email: new_email.clone(),
                token_hash: hash_refresh_token(&token),
                expires_at,
            },
        )
        .await
        .map_err(|e| internal(&e))?;
    let (current_email, display_name) = match outcome {
        EmailChangeRequest::NotFound => return Err(ApiError::user_not_found()),
        EmailChangeRequest::Inactive => {
            return Err(ApiError::conflict(
                code::USER_INACTIVE,
                "La persona está desactivada: reactivala antes de cambiar su correo",
            ));
        }
        EmailChangeRequest::Same => {
            return Err(ApiError::validation(vec![FieldError {
                pointer: match asker {
                    EmailChangeAsker::Administrator => "/email".into(),
                    EmailChangeAsker::Person => "/newEmail".into(),
                },
                detail: "El email tiene que ser distinto del actual".into(),
            }]));
        }
        EmailChangeRequest::InUse => return Err(email_in_use()),
        EmailChangeRequest::Created {
            current_email,
            display_name,
        } => (current_email, display_name),
    };
    let (tenant_name, tenant_logo) = load_email_brand(&mut tx).await?;

    let link = link_url_at(
        &state.config.public_web_url_template,
        tenant.slug(),
        EMAIL_CHANGE_LINK_PATH,
        &token,
    );
    let logo = tenant_logo.as_ref();
    let (confirmation, notice) = match asker {
        EmailChangeAsker::Administrator => (
            templates::email_change_confirmation_with_logo(
                &tenant_name,
                &display_name,
                &new_email,
                &link,
                EMAIL_CHANGE_TTL_HOURS,
                logo,
            ),
            templates::email_change_notice_with_logo(&tenant_name, &display_name, &new_email, logo),
        ),
        EmailChangeAsker::Person => (
            templates::own_email_change_confirmation_with_logo(
                &tenant_name,
                &display_name,
                &new_email,
                &link,
                EMAIL_CHANGE_TTL_HOURS,
                logo,
            ),
            templates::own_email_change_notice_with_logo(
                &tenant_name,
                &display_name,
                &new_email,
                logo,
            ),
        ),
    };
    let to_new = Mail {
        to: new_email.clone(),
        to_name: display_name.clone(),
        content: confirmation,
    };
    let to_current = Mail {
        to: current_email,
        to_name: display_name.clone(),
        content: notice,
    };
    // The transaction stays open while the mail goes out and is committed only when BOTH were
    // accepted: on any failure it is dropped (rolled back), so the token and the audit row never
    // existed and there is no "retire the token" step that could itself fail and leave a live
    // link. The cost is the user row lock (taken by `request_email_change`) held for the SMTP
    // calls (bounded by the mailer timeout) on a rare admin action. A commit that fails after the
    // mail is out leaves a link that finds nothing: dead, never live.
    if let Err((stage, e)) = send_email_change(to_current, to_new, |m| {
        let mailer = &state.mailer;
        async move { mailer.send(&m).await }
    })
    .await
    {
        return Err(mail_not_sent(
            match stage {
                EmailChangeStage::Notice => "No se pidió el cambio",
                EmailChangeStage::Confirmation => {
                    "No se pidió el cambio (ya se avisó a la dirección actual)"
                }
            },
            &e,
        ));
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(ChangeEmailResponse {
        new_email,
        expires_at: iso(expires_at),
    })
}

/// Which of the two mails of an email change failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EmailChangeStage {
    Notice,
    Confirmation,
}

/// Sends the notice to the CURRENT address first and only if it was accepted the confirmation
/// (with the link) to the new one: a failed notice sends no link at all, and a link is never
/// mailed for a change whose owner could not be told.
async fn send_email_change<F, Fut, E>(
    notice: Mail,
    confirmation: Mail,
    mut send: F,
) -> Result<(), (EmailChangeStage, E)>
where
    F: FnMut(Mail) -> Fut,
    Fut: std::future::Future<Output = Result<(), E>>,
{
    send(notice)
        .await
        .map_err(|e| (EmailChangeStage::Notice, e))?;
    send(confirmation)
        .await
        .map_err(|e| (EmailChangeStage::Confirmation, e))
}

fn email_in_use() -> ApiError {
    ApiError::conflict(
        code::EMAIL_IN_USE,
        "Ese correo ya lo usa otra persona de la organización",
    )
}

/// `GET /api/v1/auth/email-change/token/{token}`: what the holder of the link needs to recognise
/// it; 410 `LINK_INVALID` / `LINK_EXPIRED` for a dead one (budgeted per IP like the password links).
async fn email_change_info(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    ClientIp(ip): ClientIp,
    Path(token): Path<String>,
) -> Result<Json<EmailChangeTokenInfo>, ApiError> {
    state
        .limiter
        .check_ip(ip, Instant::now())
        .map_err(|l| ApiError::rate_limited(l.retry_after_secs))?;
    let hash = token_hash_of(&token)?;
    let mut tx = state
        .store
        .begin_tenant(&tenant)
        .await
        .map_err(|e| internal(&e))?;
    let view = tx
        .find_email_change_token(&hash)
        .await
        .map_err(|e| internal(&e))?;
    drop(tx);
    let Some(v) = view else {
        return Err(gone(code::LINK_INVALID, "This link is not valid"));
    };
    if v.used || !v.user_is_active {
        return Err(gone(code::LINK_INVALID, "This link is not valid"));
    }
    if v.expired {
        return Err(gone(code::LINK_EXPIRED, "This link has expired"));
    }
    Ok(Json(EmailChangeTokenInfo {
        display_name: v.display_name,
        new_email: v.new_email,
        expires_at: iso(v.expires_at),
    }))
}

/// `POST /api/v1/auth/email-change/confirm` (204): spends the link, re-checks that the address is
/// still free (409 `EMAIL_IN_USE`, nothing changes), replaces the email and closes every session
/// of the person, who logs in again with the new address. 410 `LINK_INVALID` / `LINK_EXPIRED`.
async fn confirm_email_change(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    ClientIp(ip): ClientIp,
    body: Bytes,
) -> Result<Response, ApiError> {
    state
        .limiter
        .check_ip(ip, Instant::now())
        .map_err(|l| ApiError::rate_limited(l.retry_after_secs))?;
    let req: ConfirmEmailChangeRequest = parse_json(&body)?;
    let mut fields = crate::validation::Fields::new();
    fields.required(&req.token, "/token", "token");
    fields.finish()?;
    let hash = token_hash_of(&req.token)?;
    let mut tx = state
        .store
        .begin_tenant(&tenant)
        .await
        .map_err(|e| internal(&e))?;
    // Queues with the writes of permissions: a grant is either seen below or made afterwards.
    tx.lock_setup_managers().await.map_err(|e| internal(&e))?;
    match tx
        .confirm_email_change(&hash)
        .await
        .map_err(|e| internal(&e))?
    {
        EmailChangeConfirm::Confirmed {
            user_id, asked_by, ..
        } => {
            // Asked by somebody else while the person did not hold it yet (see `change_email`).
            if asked_by != Some(user_id) {
                let theirs = tx
                    .effective_capabilities(user_id)
                    .await
                    .map_err(|e| internal(&e))?;
                let asker = tx
                    .effective_capabilities(asked_by.unwrap_or_default())
                    .await
                    .map_err(|e| internal(&e))?;
                if opens_platform_tools(&theirs, &asker) {
                    return Err(gone(code::LINK_INVALID, "This link is not valid"));
                }
            }
            tx.commit().await.map_err(|e| internal(&e))?;
            Ok(StatusCode::NO_CONTENT.into_response())
        }
        EmailChangeConfirm::Expired => Err(gone(code::LINK_EXPIRED, "This link has expired")),
        EmailChangeConfirm::Invalid => Err(gone(code::LINK_INVALID, "This link is not valid")),
        EmailChangeConfirm::InUse => Err(email_in_use()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mail(to: &str) -> Mail {
        Mail {
            to: to.into(),
            to_name: String::new(),
            content: templates::email_change_notice("Acme", "Ana", "new@example.test"),
        }
    }

    /// Runs `send_email_change` with a sender that refuses `failing` and records every attempt.
    async fn run(failing: Option<&str>) -> (Vec<String>, Result<(), EmailChangeStage>) {
        let attempts = std::sync::Mutex::new(Vec::new());
        let result = send_email_change(mail("old@example.test"), mail("new@example.test"), |m| {
            attempts.lock().unwrap().push(m.to.clone());
            let refused = failing == Some(m.to.as_str());
            async move { if refused { Err("refused") } else { Ok(()) } }
        })
        .await
        .map_err(|(stage, _)| stage);
        (attempts.into_inner().unwrap(), result)
    }

    #[tokio::test]
    async fn the_notice_goes_first_and_the_link_only_after_it() {
        let (sent, result) = run(None).await;
        assert_eq!(sent, ["old@example.test", "new@example.test"]);
        assert_eq!(result, Ok(()));
    }

    #[tokio::test]
    async fn a_failed_notice_sends_no_link() {
        let (sent, result) = run(Some("old@example.test")).await;
        assert_eq!(
            sent,
            ["old@example.test"],
            "the new address is never mailed"
        );
        assert_eq!(result, Err(EmailChangeStage::Notice));
    }

    #[tokio::test]
    async fn a_failed_confirmation_is_reported_after_the_notice_went_out() {
        let (sent, result) = run(Some("new@example.test")).await;
        assert_eq!(sent, ["old@example.test", "new@example.test"]);
        assert_eq!(result, Err(EmailChangeStage::Confirmation));
    }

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
