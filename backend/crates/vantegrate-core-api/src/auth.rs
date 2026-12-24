//! `/api/v1/auth/*`: login, refresh, logout, logout-all, register, me. Behavior, status codes,
//! `code` values, cookie names/flags and bodies follow the TS baseline
//! (`braviktools-back/src/modules/auth`); the differences are in ADR-0001 (D1 prefix, D2
//! problem+json, D5 email login, D7 claims, D10 refresh reuse, D14-D17).

use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{ConnectInfo, Extension, FromRef, FromRequestParts, State};
use axum::http::header::{AUTHORIZATION, COOKIE, SET_COOKIE, USER_AGENT};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{AppendHeaders, IntoResponse, Response};
use axum::routing::{get, post};
use chrono::{DateTime, Utc};
use serde::de::DeserializeOwned;
use uuid::Uuid;
use vantegrate_core_auth::jwt::{self, Claims};
use vantegrate_core_auth::{
    ACCESS_TTL_SECS, LoginLimiter, REFRESH_TTL_SECS, hash_password, hash_refresh_token,
    new_refresh_token, verify_dummy_password, verify_password,
};
use vantegrate_core_store::auth::{NewRefreshToken, RotateOutcome};
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::user_sessions::SessionSeen;
use vantegrate_core_store::{StoreError, TenantContext};
use vantegrate_core_types::auth::{
    ActingAs, ChangePasswordRequest, ChangePasswordResponse, LoginRequest, LoginResponse,
    LogoutAllResponse, LogoutRequest, LogoutResponse, MeResponse, MeUser, RefreshRequest,
    RefreshResponse, RegisterRequest, RegisterResponse,
};
use vantegrate_core_types::users::user_photo_url;
use vantegrate_core_types::{FieldError, canonical_email};

use crate::app::AppState;
use crate::capability::{RequireCapability, SessionPrincipal, SetupManage};
use crate::client_ip::{TrustedProxies, bucket, client_ip};
use crate::device::device_label;
use crate::error::{ApiError, code};
use crate::validation::{
    Fields, MAX_DISPLAY_NAME_CHARS, MAX_EMAIL_LEN, MAX_PASSWORD_LEN, MIN_NEW_PASSWORD_LEN,
    require_strong_password,
};

pub const SESSION_COOKIE: &str = "vantegrate_session";
pub const REFRESH_COOKIE: &str = "vantegrate_refresh";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/login", post(login))
        .route("/refresh", post(refresh))
        .route("/logout", post(logout))
        .route("/logout-all", post(logout_all))
        .route("/register", post(register))
        .route("/password", post(change_password))
        .route("/me", get(me))
}

fn internal(e: &StoreError) -> ApiError {
    ApiError::internal(e)
}

pub(crate) fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// `Set-Cookie` value with the flags of the TS baseline. Values are base64url (the JWT also
/// contains dots), which `encodeURIComponent` leaves untouched, so no percent-encoding is needed.
fn set_cookie(name: &str, value: &str, max_age_secs: u64) -> Result<HeaderValue, ApiError> {
    HeaderValue::from_str(&format!(
        "{name}={value}; Path=/; Max-Age={max_age_secs}; HttpOnly; Secure; SameSite=Lax"
    ))
    .map_err(|e| ApiError::internal(&e))
}

pub(crate) type CookiePair = AppendHeaders<[(HeaderName, HeaderValue); 2]>;

/// Both auth cookies with the freshly issued values.
fn session_cookies(access_token: &str, refresh_token: &str) -> Result<CookiePair, ApiError> {
    Ok(AppendHeaders([
        (
            SET_COOKIE,
            set_cookie(SESSION_COOKIE, access_token, ACCESS_TTL_SECS)?,
        ),
        (
            SET_COOKIE,
            set_cookie(REFRESH_COOKIE, refresh_token, REFRESH_TTL_SECS)?,
        ),
    ]))
}

/// Both auth cookies emptied and expired.
pub(crate) fn cleared_cookies() -> Result<CookiePair, ApiError> {
    Ok(AppendHeaders([
        (SET_COOKIE, set_cookie(SESSION_COOKIE, "", 0)?),
        (SET_COOKIE, set_cookie(REFRESH_COOKIE, "", 0)?),
    ]))
}

/// Whether a token issued at session generation `token_generation` (the `sg` claim; a token
/// without it counts as 0, so it cannot bypass a revocation) was invalidated by the user's
/// `session_generation` (user-admin S4/S5): refused when it is lower. A pure comparison of two
/// counters: no clock takes part, so no timing of events can let a token survive.
pub(crate) fn session_revoked(token_generation: u64, session_generation: i64) -> bool {
    i128::from(token_generation) < i128::from(session_generation)
}

/// Signs an access token for `user_id`. `acting` is `(administrator, login_as session)` for the
/// token of a "Ver como" view (claims `act` and `las`), `None` for every ordinary token.
pub(crate) fn access_token(
    state: &AppState,
    user_id: Uuid,
    tenant: &TenantContext,
    now: u64,
    session_generation: i64,
    session: Option<Uuid>,
    acting: Option<(Uuid, Uuid)>,
) -> String {
    jwt::sign(
        &Claims {
            sub: user_id.to_string(),
            tenant_id: tenant.id().to_string(),
            profile_id: None, // the profile claim is filled by the task that reads profiles
            org_slug: tenant.slug().to_string(),
            iat: now,
            exp: now + ACCESS_TTL_SECS,
            nbf: None,
            sg: Some(u64::try_from(session_generation).unwrap_or(0)),
            sid: session.map(|s| s.to_string()),
            act: acting.map(|(admin, _)| admin.to_string()),
            las: acting.map(|(_, session)| session.to_string()),
        },
        state.config.jwt_secret.expose(),
    )
}

/// What a sign-in or renewal records of its session. The raw `User-Agent` goes no further.
fn session_seen(headers: &HeaderMap, ip: IpAddr, user_id: Uuid, family_id: Uuid) -> SessionSeen {
    SessionSeen {
        family_id,
        user_id,
        device: headers
            .get(USER_AGENT)
            .and_then(|v| v.to_str().ok())
            .and_then(device_label),
        address: ip.to_string(),
    }
}

fn refresh_expiry(now: u64) -> Result<DateTime<Utc>, ApiError> {
    i64::try_from(now + REFRESH_TTL_SECS)
        .ok()
        .and_then(|secs| DateTime::from_timestamp(secs, 0))
        .ok_or_else(|| ApiError::internal(&std::fmt::Error))
}

/// 403 for the credential and session routes that a "Ver como" view must not use.
fn not_in_a_view() -> ApiError {
    ApiError::forbidden("No disponible mientras ves como otra persona")
}

pub(crate) fn not_json(e: &serde_json::Error) -> ApiError {
    tracing::debug!(error = %e, "request body rejected");
    ApiError::validation(vec![FieldError {
        pointer: String::new(),
        detail: "Los datos enviados no tienen el formato esperado.".into(),
    }])
}

pub(crate) fn parse_json<T: DeserializeOwned>(body: &[u8]) -> Result<T, ApiError> {
    serde_json::from_slice(body).map_err(|e| not_json(&e))
}

/// The address of the caller for rate limiting: the socket peer, or `X-Forwarded-For` when the
/// peer is a configured trusted proxy (see [`crate::client_ip`]).
#[derive(Debug, Clone, Copy)]
pub struct ClientIp(pub IpAddr);

/// The server was built without `into_make_service_with_connect_info`: a wiring bug, never a
/// property of one request.
#[derive(Debug, thiserror::Error)]
#[error("ConnectInfo<SocketAddr> is missing: the server must be served with connect info")]
struct MissingConnectInfo;

impl FromRef<AppState> for TrustedProxies {
    fn from_ref(state: &AppState) -> Self {
        state.config.trusted_proxies.clone()
    }
}

impl<S> FromRequestParts<S> for ClientIp
where
    S: Send + Sync,
    TrustedProxies: FromRef<S>,
{
    /// Without the socket peer there is no honest client address: fail closed with a logged
    /// 500 instead of putting every caller into one shared bucket (ADR-0001 D15).
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let trusted = TrustedProxies::from_ref(state);
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|c| c.0.ip())
            .ok_or_else(|| ApiError::internal(&MissingConnectInfo))?;
        // A header that is not text makes the whole chain unusable: fall back to the peer.
        let forwarded: Vec<&str> = parts
            .headers
            .get_all("x-forwarded-for")
            .iter()
            .map(|v| v.to_str().unwrap_or("?"))
            .collect();
        let ip = client_ip(peer, &forwarded, &trusted);
        Ok(Self(bucket(ip)))
    }
}

/// Runs `attempt` (the password check) holding one reserved failure slot of the email+tenant.
/// `429` when the budget is already spent (`attempt` is not run). A server error (5xx) from
/// `attempt` gives the slot back; any other outcome keeps it (a success clears the counter
/// separately, a client error is a recorded failure).
async fn with_reserved_slot<T, Fut>(
    limiter: &LoginLimiter,
    tenant_key: &str,
    email: &str,
    attempt: impl FnOnce() -> Fut,
) -> Result<T, ApiError>
where
    Fut: Future<Output = Result<T, ApiError>>,
{
    limiter
        .reserve_account(tenant_key, email, Instant::now())
        .map_err(|l| ApiError::rate_limited(l.retry_after_secs))?;
    let result = attempt().await;
    if let Err(e) = &result
        && e.status.is_server_error()
    {
        limiter.refund_account(tenant_key, email, Instant::now());
    }
    result
}

/// Looks the user up and verifies the password; `401` for unknown, inactive or wrong.
async fn verify_credentials(
    state: &AppState,
    tenant: &TenantContext,
    email: &str,
    password: String,
) -> Result<vantegrate_core_store::auth::AuthUser, ApiError> {
    // Short read-only transaction: the (slow) password check below does not hold a connection.
    let mut tx = state
        .store
        .begin_tenant(tenant)
        .await
        .map_err(|e| internal(&e))?;
    let user = tx
        .find_user_by_email(email)
        .await
        .map_err(|e| internal(&e))?
        .filter(|u| u.is_active);
    drop(tx);

    // Unknown email and wrong password cost the same and answer the same (no enumeration).
    let candidate = user.clone();
    let verified = tokio::task::spawn_blocking(move || match &candidate {
        Some(u) => verify_password(&password, &u.password_hash),
        None => verify_dummy_password(&password),
    })
    .await
    .map_err(|e| ApiError::internal(&e))?;
    match user {
        Some(u) if verified => Ok(u),
        _ => Err(ApiError::unauthorized("Invalid credentials")),
    }
}

async fn login(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    // Every attempt spends the per-IP budget, before any work is done (S18).
    let limiter = &state.limiter;
    limiter
        .check_ip(ip, Instant::now())
        .map_err(|l| ApiError::rate_limited(l.retry_after_secs))?;

    let req: LoginRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields
        .required(&req.email, "/email", "email")
        .required(&req.password, "/password", "password");
    fields
        .max_bytes(&req.email, MAX_EMAIL_LEN, "/email", "email")
        .canonical_email(&req.email, "/email")
        .max_bytes(&req.password, MAX_PASSWORD_LEN, "/password", "password");
    fields.finish()?;

    // Reserve one failure slot of the email+tenant NOW, atomically, before the (slow) password
    // check: parallel attempts cannot all pass a read-only check. Once the budget is spent even
    // the right password is refused, without touching the database or argon2. Only validated,
    // bounded emails become limiter keys. A wrong password keeps its slot (it is the recorded
    // failure); a server error does not: infrastructure faults are not failed logins.
    // The canonical email (validated above) is the limiter key, the lookup key and the stored
    // value: one normalization, so the limiter and the database cannot disagree (T21).
    let email = canonical_email(&req.email).ok_or_else(|| internal(&StoreError::InvalidEmail))?;
    let tenant_key = tenant.id().to_string();
    let user = with_reserved_slot(limiter, &tenant_key, &email, || {
        verify_credentials(&state, &tenant, &email, req.password)
    })
    .await?;
    // A success clears the email+tenant slots, never the IP window (ADR-0001 D15).
    limiter.record_success(&tenant_key, &email);

    let now = unix_now();
    let family_id = vantegrate_core_store::new_id();
    let access_token = access_token(
        &state,
        user.id,
        &tenant,
        now,
        user.session_generation,
        Some(family_id),
        None,
    );
    let refresh_token = new_refresh_token();
    let expires_at = refresh_expiry(now)?;
    let mut tx = state
        .store
        .begin_tenant(&tenant)
        .await
        .map_err(|e| internal(&e))?;
    tx.insert_refresh_token(&NewRefreshToken {
        user_id: user.id,
        family_id,
        token_hash: hash_refresh_token(&refresh_token),
        expires_at,
        session_generation: user.session_generation,
    })
    .await
    .map_err(|e| internal(&e))?;
    tx.record_session(&session_seen(&headers, ip, user.id, family_id))
        .await
        .map_err(|e| internal(&e))?;
    tx.record_sign_in(user.id).await.map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;

    let cookies = session_cookies(&access_token, &refresh_token)?;
    let body = LoginResponse {
        token: access_token.clone(),
        access_token,
        refresh_token,
        expires_in: ACCESS_TTL_SECS,
    };
    Ok((StatusCode::OK, cookies, Json(body)).into_response())
}

/// Rotates the refresh token inside its family. Like the TS route the token comes from the
/// refresh cookie FIRST (even when empty: an empty cookie is a token that matches nothing), and
/// only without a cookie from the JSON body `{refreshToken}`.
///
/// Reuse of a rotated/revoked token answers 401 **after committing** the revocation of the
/// whole family (ADR-0001 D10, S13): the revocation is a committed write, not something the
/// failing request rolls back (that is the TS bug). Unknown, expired and foreign-tenant tokens
/// and tokens of deactivated users answer the same 401 without side effects.
async fn refresh(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    // Every call spends the per-IP refresh budget, before any work is done (ADR-0001 D15).
    state
        .limiter
        .check_refresh_ip(ip, Instant::now())
        .map_err(|l| ApiError::rate_limited(l.retry_after_secs))?;
    let presented = match cookie_raw(&headers, REFRESH_COOKIE) {
        Some(token) => token,
        None => {
            // No body at all is the same as `{}`: a missing member, not a syntax error.
            let req: RefreshRequest = if body.is_empty() {
                RefreshRequest::default()
            } else {
                parse_json(&body)?
            };
            let mut fields = Fields::new();
            fields.required(&req.refresh_token, "/refreshToken", "refreshToken");
            fields.finish()?;
            req.refresh_token
        }
    };
    let denied = || ApiError::unauthorized("Invalid refresh token");

    let now = unix_now();
    let next_token = new_refresh_token();
    let mut tx = state
        .store
        .begin_tenant(&tenant)
        .await
        .map_err(|e| internal(&e))?;
    tx.fill_missing_sign_in(&hash_refresh_token(&presented))
        .await
        .map_err(|e| internal(&e))?;
    let outcome = tx
        .rotate_refresh_token(
            &hash_refresh_token(&presented),
            &hash_refresh_token(&next_token),
            refresh_expiry(now)?,
        )
        .await
        .map_err(|e| internal(&e))?;
    let (user_id, family_id) = match outcome {
        RotateOutcome::Rotated { user_id, family_id } => (user_id, family_id),
        RotateOutcome::Reused => {
            tx.commit().await.map_err(|e| internal(&e))?;
            return Err(denied());
        }
        RotateOutcome::Unknown | RotateOutcome::Expired | RotateOutcome::Stale => {
            return Err(denied());
        }
    };
    // A deactivated (or vanished) user gets nothing: dropping `tx` rolls the rotation back.
    let user = tx
        .find_user_by_id(user_id)
        .await
        .map_err(|e| internal(&e))?
        .filter(|u| u.is_active)
        .ok_or_else(denied)?;
    // Closed while this renewal was running: dropping `tx` rolls the rotation back.
    if !tx
        .record_session(&session_seen(&headers, ip, user.id, family_id))
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(denied());
    }
    tx.commit().await.map_err(|e| internal(&e))?;

    let access = access_token(
        &state,
        user.id,
        &tenant,
        now,
        user.session_generation,
        Some(family_id),
        None,
    );
    let cookies = session_cookies(&access, &next_token)?;
    let body = RefreshResponse {
        access_token: access,
        refresh_token: next_token,
        expires_in: ACCESS_TTL_SECS,
    };
    Ok((StatusCode::OK, cookies, Json(body)).into_response())
}

/// Like the TS route, the refresh token comes from the body only. An unknown or foreign-tenant
/// token still answers `200 {ok:true}` (no enumeration of valid tokens); both cookies are
/// cleared either way.
async fn logout(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let req: LogoutRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields.required(&req.refresh_token, "/refreshToken", "refreshToken");
    fields.finish()?;
    let mut tx = state
        .store
        .begin_tenant(&tenant)
        .await
        .map_err(|e| internal(&e))?;
    let token_hash = hash_refresh_token(&req.refresh_token);
    // An administrator leaving this device also leaves the view they had open (login-as S5).
    if let Some(owner) = tx
        .live_refresh_token_owner(&token_hash)
        .await
        .map_err(|e| internal(&e))?
    {
        tx.end_login_as_sessions_of_admin(owner, "logout")
            .await
            .map_err(|e| internal(&e))?;
    }
    tx.revoke_family_of_token(&token_hash)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;

    Ok((
        StatusCode::OK,
        cleared_cookies()?,
        Json(LogoutResponse { ok: true }),
    )
        .into_response())
}

/// Revokes every live refresh token of the authenticated user, in the Host's tenant only, and
/// clears both cookies (TS `logout-all`). The access token stays valid until it expires (TS too:
/// it is stateless, and the shared auth contract relies on it); the administrator's "close
/// sessions" is the one that also ends access tokens (`close_all_sessions_of_user`). Unlike TS
/// the user must still exist and be active in this tenant, and the token must not predate a
/// revocation.
async fn logout_all(State(state): State<AppState>, auth: AuthUser) -> Result<Response, ApiError> {
    // A "Ver como" token is the administrator's visit, not the person's session: it cannot close
    // the person's sessions (login-as S2).
    if auth.acting.is_some() {
        return Err(not_in_a_view());
    }
    let mut tx = state
        .store
        .begin_tenant(&auth.tenant)
        .await
        .map_err(|e| internal(&e))?;
    tx.lock_user_sessions(auth.user_id)
        .await
        .map_err(|e| internal(&e))?;
    if active_user(&mut tx, &auth).await?.must_change_password {
        return Err(ApiError::password_change_required());
    }
    let revoked = tx
        .revoke_all_refresh_tokens_of_user(auth.user_id, auth.session_id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((
        StatusCode::OK,
        cleared_cookies()?,
        Json(LogoutAllResponse { revoked }),
    )
        .into_response())
}

/// Creates a user through the invitation path (user-onboarding S5): the person gets an email with
/// a link to create their own password; nobody types a password for them, so a `password` member
/// is refused. The one creation code is [`crate::onboarding::create_invited_user`].
///
/// TS gates this route on the `admin` role; here the gate is the `setup:manage` capability
/// (S23, ADR-0002, ADR-0001 D16). `roleKey` is optional (a role node is only a position in the
/// visibility tree): when present it must name a role of this tenant (`409 UNKNOWN_ROLE`
/// otherwise, like TS for an unknown role) and the user is created under it. Order like TS:
/// authentication (401), authorization (403), validation (400), role (409), creation (409 on a
/// duplicate email, 201), then the email (503 `EMAIL_NOT_SENT` when it could not be sent; the
/// user exists and the admin resends from `password-link`).
async fn register(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let tenant = guard.principal.tenant.clone();

    let req: RegisterRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields
        .email(&req.email, "/email")
        .required_text(&req.display_name, "/displayName", "displayName")
        .max_chars(
            &req.display_name,
            MAX_DISPLAY_NAME_CHARS,
            "/displayName",
            "displayName",
        );
    if req.password.is_some() {
        fields.reject(
            "/password",
            "password is not accepted: the user creates their own from the invitation link",
        );
    }
    fields.finish()?;
    let role_key = req.role_key.as_deref().filter(|r| !r.is_empty());
    let role = match role_key {
        None => None,
        // A key that is not a valid role key cannot name a stored role (and a NUL byte would
        // otherwise reach Postgres as a 500).
        Some(key) if !vantegrate_core_types::roles::is_valid_role_key(key) => {
            return Err(ApiError::conflict(
                code::UNKNOWN_ROLE,
                format!("No existe el rol '{key}'"),
            ));
        }
        Some(key) => {
            let mut tx = state
                .store
                .begin_tenant(&tenant)
                .await
                .map_err(|e| internal(&e))?;
            let id = tx
                .find_role_id_by_key(key)
                .await
                .map_err(|e| internal(&e))?;
            Some((
                id.ok_or_else(|| {
                    ApiError::conflict(code::UNKNOWN_ROLE, format!("No existe el rol '{key}'"))
                })?,
                key.to_string(),
            ))
        }
    };
    let invited = crate::onboarding::create_invited_user(
        &state,
        &guard,
        crate::onboarding::Invite {
            email: req.email,
            display_name: req.display_name,
            role,
            permission_set_keys: Vec::new(),
        },
    )
    .await?;

    let body = RegisterResponse {
        id: invited.id.to_string(),
        email: invited.email,
        display_name: invited.display_name,
        role_key: role_key.map(str::to_string),
    };
    Ok((StatusCode::CREATED, Json(body)).into_response())
}

/// The logged-in person's password again, under one reserved failure slot of the email+tenant
/// (the login bucket): 429 when spent, 401 when wrong; a success clears the slots.
pub(crate) async fn check_current_password(
    state: &AppState,
    principal: &crate::capability::Principal,
    password: String,
) -> Result<(), ApiError> {
    let tenant_key = principal.tenant.id().to_string();
    let email = &principal.user.email;
    let current_hash = principal.user.password_hash.clone();
    with_reserved_slot(&state.limiter, &tenant_key, email, || async move {
        let verified =
            tokio::task::spawn_blocking(move || verify_password(&password, &current_hash))
                .await
                .map_err(|e| ApiError::internal(&e))?;
        if verified {
            Ok(())
        } else {
            Err(ApiError::unauthorized("Invalid credentials"))
        }
    })
    .await?;
    state.limiter.record_success(&tenant_key, email);
    Ok(())
}

/// `POST /api/v1/auth/password` (S29): the logged-in user replaces their own password; it is also
/// the way out of a provisioned one-time password (`mustChangePassword`).
///
/// Order: authentication (401) -> per-IP budget (429, the login bucket) -> body (400) -> the
/// password policy (400: at least [`MIN_NEW_PASSWORD_LEN`] characters, not the current password,
/// not the email, then strength «Media» or better as 400 `PASSWORD_TOO_WEAK`) -> the current password under one reserved failure slot of the email+tenant,
/// the login bucket (429 when spent, 401 `Invalid credentials` when wrong, nothing changes).
/// Success clears the slots, stores the argon2id hash, clears `must_change_password`, writes a
/// `setup_audit_trail` row (no hash, no password) and revokes every OTHER refresh token family
/// of the user. The session that made the change (the family of the refresh cookie) and its
/// access token keep working, so the user is not logged out of the browser they are using; when
/// no live refresh cookie is presented every family is revoked.
async fn change_password(
    State(state): State<AppState>,
    SessionPrincipal(principal): SessionPrincipal,
    auth: AuthUser,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    // Nobody sets a person's password by viewing as them (login-as S2).
    if principal.acting_admin.is_some() {
        return Err(not_in_a_view());
    }
    state
        .limiter
        .check_ip(ip, Instant::now())
        .map_err(|l| ApiError::rate_limited(l.retry_after_secs))?;

    let req: ChangePasswordRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields
        .required(&req.current_password, "/currentPassword", "currentPassword")
        .max_bytes(
            &req.current_password,
            MAX_PASSWORD_LEN,
            "/currentPassword",
            "currentPassword",
        )
        .required(&req.new_password, "/newPassword", "newPassword")
        .min_chars(
            &req.new_password,
            MIN_NEW_PASSWORD_LEN,
            "/newPassword",
            "newPassword",
        )
        .max_bytes(
            &req.new_password,
            MAX_PASSWORD_LEN,
            "/newPassword",
            "newPassword",
        );
    if !req.new_password.is_empty() && req.new_password == req.current_password {
        fields.reject(
            "/newPassword",
            "newPassword must differ from the current password",
        );
    }
    if req.new_password.trim().to_lowercase() == principal.user.email {
        fields.reject("/newPassword", "newPassword must not be the email address");
    }
    fields.finish()?;
    require_strong_password(
        &req.new_password,
        &principal.user.email,
        principal.tenant.slug(),
    )?;

    check_current_password(&state, &principal, req.current_password).await?;
    let tenant = principal.tenant.clone();
    let user_id = principal.user.id;

    let new_password = req.new_password;
    let new_hash = tokio::task::spawn_blocking(move || hash_password(&new_password))
        .await
        .map_err(|e| ApiError::internal(&e))?
        .map_err(|e| ApiError::internal(&e))?;
    let mut tx = state
        .store
        .begin_tenant(&tenant)
        .await
        .map_err(|e| internal(&e))?;
    tx.lock_user_sessions(user_id)
        .await
        .map_err(|e| internal(&e))?;
    // Closed by another session while this one waited: nothing changes.
    active_user(&mut tx, &auth).await?;
    let keep_family = match cookie_value(&headers, REFRESH_COOKIE) {
        Some(token) => tx
            .live_family_of_token(user_id, &hash_refresh_token(&token))
            .await
            .map_err(|e| internal(&e))?,
        None => None,
    };
    let revoked = tx
        .change_own_password(user_id, &new_hash, keep_family, auth.session_id)
        .await
        .map_err(|e| internal(&e))?;
    let after = serde_json::json!({"revokedSessions": revoked});
    tx.insert_setup_audit(&SetupAuditEntry {
        actor: user_id,
        action: "password_change",
        section: "account",
        target_type: "user",
        target_key: &user_id.to_string(),
        before: None,
        after: Some(&after),
    })
    .await
    .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((
        StatusCode::OK,
        Json(ChangePasswordResponse { ok: true, revoked }),
    )
        .into_response())
}

/// The authenticated user's row; 401 when it does not exist (or is inactive) in this tenant,
/// e.g. a token whose `sub` belongs to another tenant.
pub(crate) async fn active_user(
    tx: &mut vantegrate_core_store::TenantTx,
    auth: &AuthUser,
) -> Result<vantegrate_core_store::auth::AuthUser, ApiError> {
    let found = tx
        .find_session_user(auth.user_id, auth.session_id)
        .await
        .map_err(|e| internal(&e))?
        .filter(|s| s.user.is_active)
        .ok_or_else(|| ApiError::unauthorized("User not found"))?;
    ensure_session_valid(auth, &found)?;
    Ok(found.user)
}

/// 401 when the session of this request's token was ended, or the token was issued before the
/// user's sessions were closed.
pub(crate) fn ensure_session_valid(
    auth: &AuthUser,
    found: &vantegrate_core_store::auth::SessionUser,
) -> Result<(), ApiError> {
    if found.session_ended || session_revoked(auth.generation, found.user.session_generation) {
        return Err(ApiError::unauthorized(UNAUTHENTICATED));
    }
    Ok(())
}

/// `role_key` is the user's role node (or `null`), `permissions` the effective capabilities
/// (permission sets + groups - muting, never roles) as sorted `resource:action` strings
/// (ADR-0001 D13). The principal, capabilities included, is loaded once for the request.
async fn me(
    State(state): State<AppState>,
    SessionPrincipal(principal): SessionPrincipal,
) -> Result<Json<MeResponse>, ApiError> {
    let mut tx = crate::permission_sets::begin(&state, &principal.tenant).await?;
    let default_app_slug = default_app_of(&mut tx, &principal).await?;
    let photo_url = tx
        .user_photo_version(principal.user.id)
        .await
        .map_err(|e| internal(&e))?
        .map(|v| user_photo_url(&principal.user.id.to_string(), &v));
    // Whoever views as somebody may not administer the company: these two are not theirs to read.
    let (job_title, phone) = if principal.acting_admin.is_some() {
        (None, None)
    } else {
        tx.job_title_and_phone(principal.user.id)
            .await
            .map_err(|e| internal(&e))?
    };
    // Last on purpose: a failed statement aborts the transaction, and the label is cosmetic.
    let permission_set_label = match tx.main_permission_set_label(principal.user.id).await {
        Ok(label) => label,
        Err(e) => {
            tracing::warn!(error = %e, "could not load the main permission set label for /me");
            None
        }
    };
    Ok(Json(MeResponse {
        user: MeUser {
            email: principal.user.email.clone(),
            role_key: principal.role_key.clone(),
            display_name: principal.user.display_name.clone(),
            permission_set_label,
            permissions: principal.capabilities.permissions(),
            must_change_password: principal.user.must_change_password,
            photo_url,
            job_title,
            phone,
        },
        modules: principal.modules.to_vec(),
        default_app_slug,
        acting_as: principal.acting_admin.as_ref().map(|admin| ActingAs {
            admin_display_name: admin.display_name.clone(),
            user_display_name: principal.user.display_name.clone(),
        }),
    }))
}

/// The default app of the user's first group (label, case-insensitive, then key) that has one
/// the user can see (see `MeResponse::default_app_slug`).
async fn default_app_of(
    tx: &mut vantegrate_core_store::TenantTx,
    principal: &crate::capability::Principal,
) -> Result<Option<String>, ApiError> {
    let mut groups = tx
        .user_group_default_apps(principal.user.id)
        .await
        .map_err(|e| crate::permission_sets::internal(&e))?;
    if groups.is_empty() {
        return Ok(None);
    }
    let rows = tx
        .navigation_rows()
        .await
        .map_err(|e| crate::permission_sets::internal(&e))?;
    groups.sort_by_cached_key(|(label, key, _)| (label.to_lowercase(), key.clone()));
    let licensed = |key: &Option<String>| {
        key.as_deref()
            .is_none_or(|k| principal.modules.iter().any(|m| m == k))
    };
    Ok(groups.into_iter().map(|(_, _, slug)| slug).find(|slug| {
        rows.iter().any(|r| {
            r.app_slug == *slug
                && licensed(&r.app_module_key)
                && crate::navigation::app_visible(principal, slug)
        })
    }))
}

/// An authenticated request: a valid access token (`Authorization: Bearer` or the session
/// cookie, like the TS `authenticate`) whose `tenant_id` is the tenant of the Host.
#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user_id: Uuid,
    pub tenant: TenantContext,
    /// The token's `sg` claim (0 when absent): compared with the user's `session_generation`
    /// where the user is loaded (`load_principal`, `logout-all`).
    pub generation: u64,
    /// The token's `sid` claim: the session it belongs to, when it says.
    pub session_id: Option<Uuid>,
    /// The token's `act` + `las` claims: a "Ver como" token (login-as L4). Only a pointer: the
    /// principal validates it against the database on every request.
    pub acting: Option<ActingClaim>,
}

/// The `act` (administrator) and `las` (login-as session) claims of a "Ver como" token.
#[derive(Debug, Clone, Copy)]
pub struct ActingClaim {
    pub admin_id: Uuid,
    pub session_id: Uuid,
}

pub(crate) const UNAUTHENTICATED: &str = "Invalid or missing token";

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let deny = || ApiError::unauthorized(UNAUTHENTICATED);
        let tenant = parts
            .extensions
            .get::<TenantContext>()
            .cloned()
            .ok_or_else(ApiError::tenant_not_found)?;
        let token = match parts.headers.get(AUTHORIZATION) {
            // An Authorization header is final: when it is not a valid bearer token the session
            // cookie is NOT tried (TS: "Bearer asserted — verify or fail closed").
            Some(value) => bearer_token(value.to_str().map_err(|_| deny())?)
                .ok_or_else(deny)?
                .to_string(),
            None => cookie_value(&parts.headers, SESSION_COOKIE).ok_or_else(deny)?,
        };
        let claims = jwt::verify(&token, state.config.jwt_secret.expose(), unix_now())
            .map_err(|_| deny())?;
        // D7: a token is only good on the tenant it was issued for.
        let token_tenant: Uuid = claims.tenant_id.parse().map_err(|_| deny())?;
        if token_tenant != tenant.id() {
            return Err(deny());
        }
        let user_id = claims.sub.parse().map_err(|_| deny())?;
        // Both actor claims or neither: half a "Ver como" token is a forgery or a bug, never valid.
        let acting = match (&claims.act, &claims.las) {
            (None, None) => None,
            (Some(admin), Some(session)) => Some(ActingClaim {
                admin_id: admin.parse().map_err(|_| deny())?,
                session_id: session.parse().map_err(|_| deny())?,
            }),
            _ => return Err(deny()),
        };
        Ok(Self {
            user_id,
            tenant,
            generation: claims.sg.unwrap_or(0),
            session_id: claims
                .sid
                .map(|s| s.parse().map_err(|_| deny()))
                .transpose()?,
            acting,
        })
    }
}

fn bearer_token(header: &str) -> Option<&str> {
    let (scheme, token) = header.split_once(' ')?;
    let token = token.trim();
    (scheme.eq_ignore_ascii_case("bearer") && !token.is_empty()).then_some(token)
}

/// The value of the named cookie, present even when empty.
fn cookie_raw(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v.to_string())
}

/// Like [`cookie_raw`] but an empty value counts as absent.
pub(crate) fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    cookie_raw(headers, name).filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::client_ip::TrustedProxies;

    #[test]
    fn a_token_is_revoked_only_when_its_generation_is_below_the_users() {
        assert!(!session_revoked(0, 0), "never revoked");
        assert!(!session_revoked(3, 3), "issued at the current generation");
        assert!(!session_revoked(4, 3));
        assert!(session_revoked(2, 3));
        assert!(
            session_revoked(0, 1),
            "a token without the claim counts as 0: any revocation kills it"
        );
    }

    #[test]
    fn cookies_carry_the_ts_flags_and_max_age() {
        assert_eq!(
            set_cookie(SESSION_COOKIE, "a.b.c", 900).unwrap(),
            "vantegrate_session=a.b.c; Path=/; Max-Age=900; HttpOnly; Secure; SameSite=Lax"
        );
        assert_eq!(
            set_cookie(REFRESH_COOKIE, "", 0).unwrap(),
            "vantegrate_refresh=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax"
        );
    }

    #[test]
    fn bearer_requires_the_scheme_and_a_token() {
        assert_eq!(bearer_token("Bearer abc"), Some("abc"));
        assert_eq!(bearer_token("bearer abc"), Some("abc"));
        for bad in ["Basic abc", "Bearer", "Bearer ", "abc", ""] {
            assert_eq!(bearer_token(bad), None, "{bad}");
        }
    }

    #[test]
    fn cookie_lookup_finds_the_named_cookie_among_several_headers() {
        let mut h = HeaderMap::new();
        h.append(
            COOKIE,
            "theme=dark; vantegrate_session=tok1".parse().unwrap(),
        );
        h.append(COOKIE, "other=x".parse().unwrap());
        assert_eq!(cookie_value(&h, SESSION_COOKIE).as_deref(), Some("tok1"));
        assert_eq!(cookie_value(&h, "other").as_deref(), Some("x"));
        assert_eq!(cookie_value(&h, "missing"), None);
        h.clear();
        h.append(COOKIE, "vantegrate_session=".parse().unwrap());
        assert_eq!(
            cookie_value(&h, SESSION_COOKIE),
            None,
            "empty value is absent"
        );
    }

    // --- login slot refund (S18, ADR-0001 D15) -------------------------------------------------

    fn one_failure_limiter() -> LoginLimiter {
        LoginLimiter::new(vantegrate_core_auth::RateLimitConfig {
            email_max_failures: 1,
            ..Default::default()
        })
    }

    fn server_error() -> ApiError {
        ApiError::internal(&std::io::Error::other("database unavailable"))
    }

    #[tokio::test]
    async fn a_server_error_after_the_reservation_refunds_the_slot() {
        let l = one_failure_limiter();
        let failed: Result<(), _> =
            with_reserved_slot(&l, "t", "a@example.test", || async { Err(server_error()) }).await;
        assert_eq!(
            failed.unwrap_err().status,
            StatusCode::INTERNAL_SERVER_ERROR
        );
        // Budget is 1: had the 500 kept its slot, the next attempt would be a 429.
        for _ in 0..3 {
            let again: Result<(), _> =
                with_reserved_slot(&l, "T", " A@example.test", || async { Err(server_error()) })
                    .await;
            assert_eq!(again.unwrap_err().status, StatusCode::INTERNAL_SERVER_ERROR);
        }
    }

    #[tokio::test]
    async fn a_wrong_password_keeps_its_slot_and_a_spent_budget_skips_the_attempt() {
        let l = one_failure_limiter();
        let denied: Result<(), _> = with_reserved_slot(&l, "t", "a@example.test", || async {
            Err(ApiError::unauthorized("Invalid credentials"))
        })
        .await;
        assert_eq!(denied.unwrap_err().status, StatusCode::UNAUTHORIZED);
        let ran = std::cell::Cell::new(false);
        let limited: Result<(), _> = with_reserved_slot(&l, "t", "a@example.test", || {
            ran.set(true);
            async { Ok(()) }
        })
        .await;
        let limited = limited.unwrap_err();
        assert_eq!(limited.status, StatusCode::TOO_MANY_REQUESTS);
        assert!(limited.retry_after.is_some());
        assert!(
            !ran.get(),
            "a refused attempt never reaches the password check"
        );
    }

    #[tokio::test]
    async fn a_refund_only_returns_the_slot_of_the_failed_attempt() {
        let l = LoginLimiter::new(vantegrate_core_auth::RateLimitConfig {
            email_max_failures: 2,
            ..Default::default()
        });
        let wrong: Result<(), _> = with_reserved_slot(&l, "t", "a@example.test", || async {
            Err(ApiError::unauthorized("Invalid credentials"))
        })
        .await;
        assert!(wrong.is_err());
        let boom: Result<(), _> =
            with_reserved_slot(&l, "t", "a@example.test", || async { Err(server_error()) }).await;
        assert!(boom.is_err());
        // One wrong password is still on record (1 of 2): exactly one more attempt fits.
        let ok: Result<(), _> = with_reserved_slot(&l, "t", "a@example.test", || async {
            Err(ApiError::unauthorized("Invalid credentials"))
        })
        .await;
        assert_eq!(ok.unwrap_err().status, StatusCode::UNAUTHORIZED);
        let spent: Result<(), _> =
            with_reserved_slot(&l, "t", "a@example.test", || async { Ok(()) }).await;
        assert_eq!(spent.unwrap_err().status, StatusCode::TOO_MANY_REQUESTS);
    }

    // --- client address (never a shared bucket) -----------------------------------------------

    async fn probe(connect: Option<SocketAddr>, xff: Option<&str>) -> (StatusCode, String, String) {
        let app = Router::new()
            .route(
                "/ip",
                get(|ClientIp(ip): ClientIp| async move { ip.to_string() }),
            )
            .with_state(TrustedProxies::parse("10.0.0.0/8").unwrap());
        let app = crate::hardening::harden(app, &crate::config::Limits::default());
        let mut req = axum::http::Request::get("/ip");
        if let Some(x) = xff {
            req = req.header("x-forwarded-for", x);
        }
        let mut req = req.body(axum::body::Body::empty()).unwrap();
        if let Some(addr) = connect {
            req.extensions_mut().insert(ConnectInfo(addr));
        }
        let res = tower::ServiceExt::oneshot(app, req).await.unwrap();
        let (status, ct) = (
            res.status(),
            res.headers()
                .get("content-type")
                .map(|v| v.to_str().unwrap().to_string())
                .unwrap_or_default(),
        );
        let body = axum::body::to_bytes(res.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, ct, String::from_utf8(body.to_vec()).unwrap())
    }

    #[tokio::test]
    async fn without_connect_info_the_request_fails_closed_with_a_problem() {
        let (status, ct, body) = probe(None, Some("1.2.3.4")).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert!(ct.starts_with("application/problem+json"), "{ct}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(json["code"], "INTERNAL_ERROR", "{json}");
        assert!(!body.contains("0.0.0.0"), "no shared bucket leaks: {body}");
    }

    #[tokio::test]
    async fn with_connect_info_the_peer_or_the_trusted_forwarded_address_is_the_client() {
        let peer: SocketAddr = "203.0.113.9:5000".parse().unwrap();
        assert_eq!(probe(Some(peer), Some("1.2.3.4")).await.2, "203.0.113.9");
        let proxy: SocketAddr = "10.1.1.1:5000".parse().unwrap();
        assert_eq!(
            probe(Some(proxy), Some("198.51.100.7")).await.2,
            "198.51.100.7"
        );
    }
}
