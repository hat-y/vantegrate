//! `/api/v1/auth/*`: login, refresh, logout, logout-all, register, me. Behavior, status codes,
//! `code` values, cookie names/flags and bodies follow the TS baseline
//! (`braviktools-back/src/modules/auth`); the differences are in ADR-0001 (D1 prefix, D2
//! problem+json, D5 email login, D7 claims, D10 refresh reuse, D14-D17).

use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{ConnectInfo, Extension, FromRequestParts, State};
use axum::http::header::{AUTHORIZATION, COOKIE, SET_COOKIE};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{AppendHeaders, IntoResponse, Response};
use axum::routing::{get, post};
use chrono::{DateTime, Utc};
use serde::de::DeserializeOwned;
use uuid::Uuid;
use vantegrate_core_auth::jwt::{self, Claims};
use vantegrate_core_auth::{
    ACCESS_TTL_SECS, REFRESH_TTL_SECS, hash_password, hash_refresh_token, new_refresh_token,
    verify_dummy_password, verify_password,
};
use vantegrate_core_store::auth::{NewRefreshToken, NewUser, RotateOutcome};
use vantegrate_core_store::{StoreError, TenantContext};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::auth::{
    LoginRequest, LoginResponse, LogoutAllResponse, LogoutRequest, LogoutResponse, MeResponse,
    MeUser, RefreshRequest, RefreshResponse, RegisterRequest, RegisterResponse,
};

use crate::app::AppState;
use crate::client_ip::{bucket, client_ip};
use crate::error::{ApiError, code};
use crate::validation::{
    Fields, MAX_DISPLAY_NAME_CHARS, MAX_EMAIL_LEN, MAX_PASSWORD_LEN, MIN_PASSWORD_LEN,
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
        .route("/me", get(me))
}

fn internal(e: &StoreError) -> ApiError {
    ApiError::internal(e)
}

fn unix_now() -> u64 {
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

type CookiePair = AppendHeaders<[(HeaderName, HeaderValue); 2]>;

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
fn cleared_cookies() -> Result<CookiePair, ApiError> {
    Ok(AppendHeaders([
        (SET_COOKIE, set_cookie(SESSION_COOKIE, "", 0)?),
        (SET_COOKIE, set_cookie(REFRESH_COOKIE, "", 0)?),
    ]))
}

fn access_token(state: &AppState, user_id: Uuid, tenant: &TenantContext, now: u64) -> String {
    jwt::sign(
        &Claims {
            sub: user_id.to_string(),
            tenant_id: tenant.id().to_string(),
            profile_id: None, // until profiles exist (T9)
            org_slug: tenant.slug().to_string(),
            iat: now,
            exp: now + ACCESS_TTL_SECS,
        },
        state.config.jwt_secret.expose(),
    )
}

fn refresh_expiry(now: u64) -> Result<DateTime<Utc>, ApiError> {
    i64::try_from(now + REFRESH_TTL_SECS)
        .ok()
        .and_then(|secs| DateTime::from_timestamp(secs, 0))
        .ok_or_else(|| ApiError::internal(&std::fmt::Error))
}

fn not_json(e: &serde_json::Error) -> ApiError {
    ApiError::validation(vec![FieldError {
        pointer: String::new(),
        detail: format!("request body is not valid JSON for this route: {e}"),
    }])
}

fn parse_json<T: DeserializeOwned>(body: &[u8]) -> Result<T, ApiError> {
    serde_json::from_slice(body).map_err(|e| not_json(&e))
}

/// The address of the caller for rate limiting: the socket peer, or `X-Forwarded-For` when the
/// peer is a configured trusted proxy (see [`crate::client_ip`]).
#[derive(Debug, Clone, Copy)]
pub struct ClientIp(pub IpAddr);

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        // No `ConnectInfo` only happens for in-process routers without a socket.
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map_or(IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED), |c| c.0.ip());
        // A header that is not text makes the whole chain unusable: fall back to the peer.
        let forwarded: Vec<&str> = parts
            .headers
            .get_all("x-forwarded-for")
            .iter()
            .map(|v| v.to_str().unwrap_or("?"))
            .collect();
        let ip = client_ip(peer, &forwarded, &state.config.trusted_proxies);
        Ok(Self(bucket(ip)))
    }
}

async fn login(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    ClientIp(ip): ClientIp,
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
        .max_bytes(&req.password, MAX_PASSWORD_LEN, "/password", "password");
    fields.finish()?;

    // Reserve one failure slot of the email+tenant NOW, atomically, before the (slow) password
    // check: parallel attempts cannot all pass a read-only check. Once the budget is spent even
    // the right password is refused, without touching the database or argon2. Only validated,
    // bounded emails become limiter keys.
    let tenant_key = tenant.id().to_string();
    limiter
        .reserve_account(&tenant_key, &req.email, Instant::now())
        .map_err(|l| ApiError::rate_limited(l.retry_after_secs))?;

    // Short read-only transaction: the (slow) password check below does not hold a connection.
    let mut tx = state
        .store
        .begin_tenant(&tenant)
        .await
        .map_err(|e| internal(&e))?;
    let user = tx
        .find_user_by_email(&req.email)
        .await
        .map_err(|e| internal(&e))?
        .filter(|u| u.is_active);
    drop(tx);

    // Unknown email and wrong password cost the same and answer the same (no enumeration).
    let candidate = user.clone();
    let password = req.password;
    let verified = tokio::task::spawn_blocking(move || match &candidate {
        Some(u) => verify_password(&password, &u.password_hash),
        None => verify_dummy_password(&password),
    })
    .await
    .map_err(|e| ApiError::internal(&e))?;
    let user = match user {
        Some(u) if verified => u,
        // The reserved slot stays spent: it is the recorded failure.
        _ => return Err(ApiError::unauthorized("Invalid credentials")),
    };
    // A success clears the email+tenant slots, never the IP window (ADR-0001 D15).
    limiter.record_success(&tenant_key, &req.email);

    let now = unix_now();
    let access_token = access_token(&state, user.id, &tenant, now);
    let refresh_token = new_refresh_token();
    let expires_at = refresh_expiry(now)?;
    let mut tx = state
        .store
        .begin_tenant(&tenant)
        .await
        .map_err(|e| internal(&e))?;
    tx.insert_refresh_token(&NewRefreshToken {
        user_id: user.id,
        family_id: vantegrate_core_store::new_id(),
        token_hash: hash_refresh_token(&refresh_token),
        expires_at,
    })
    .await
    .map_err(|e| internal(&e))?;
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
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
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
    let outcome = tx
        .rotate_refresh_token(
            &hash_refresh_token(&presented),
            &hash_refresh_token(&next_token),
            refresh_expiry(now)?,
        )
        .await
        .map_err(|e| internal(&e))?;
    let user_id = match outcome {
        RotateOutcome::Rotated { user_id } => user_id,
        RotateOutcome::Reused => {
            tx.commit().await.map_err(|e| internal(&e))?;
            return Err(denied());
        }
        RotateOutcome::Unknown | RotateOutcome::Expired => return Err(denied()),
    };
    // A deactivated (or vanished) user gets nothing: dropping `tx` rolls the rotation back.
    let user = tx
        .find_user_by_id(user_id)
        .await
        .map_err(|e| internal(&e))?
        .filter(|u| u.is_active)
        .ok_or_else(denied)?;
    tx.commit().await.map_err(|e| internal(&e))?;

    let access = access_token(&state, user.id, &tenant, now);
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
    tx.revoke_family_of_token(&hash_refresh_token(&req.refresh_token))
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
/// clears both cookies (TS `logout-all`). The access token stays valid until it expires (TS
/// too: it is stateless). Unlike TS the user must still exist and be active in this tenant.
async fn logout_all(State(state): State<AppState>, auth: AuthUser) -> Result<Response, ApiError> {
    let mut tx = state
        .store
        .begin_tenant(&auth.tenant)
        .await
        .map_err(|e| internal(&e))?;
    active_user(&mut tx, &auth).await?;
    let revoked = tx
        .revoke_all_refresh_tokens_of_user(auth.user_id)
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

/// Creates a user in the caller's tenant (the Host's tenant: the token must belong to it).
///
/// TS gates this route on the `admin` role and requires an existing `roleKey`. Roles arrive
/// with RBAC (T9), so until then the gate is the `REGISTER_ADMIN_EMAILS` allowlist (empty =
/// nobody, 403) and a `roleKey` can only be refused (`409 UNKNOWN_ROLE`, like TS for an unknown
/// role): ADR-0001 D16. Order like TS: authentication (401), authorization (403), validation
/// (400), role (409), creation (409 on a duplicate email, 201).
async fn register(
    State(state): State<AppState>,
    auth: AuthUser,
    body: Bytes,
) -> Result<Response, ApiError> {
    let mut tx = state
        .store
        .begin_tenant(&auth.tenant)
        .await
        .map_err(|e| internal(&e))?;
    let actor = active_user(&mut tx, &auth).await?;
    drop(tx);
    if !state
        .config
        .register_admin_emails
        .contains(&actor.email.to_lowercase())
    {
        return Err(ApiError::forbidden("admin role required"));
    }

    let req: RegisterRequest = parse_json(&body)?;
    let mut fields = Fields::new();
    fields
        .email(&req.email, "/email")
        .required(&req.password, "/password", "password")
        .min_chars(&req.password, MIN_PASSWORD_LEN, "/password", "password")
        .max_bytes(&req.password, MAX_PASSWORD_LEN, "/password", "password")
        .required_text(&req.display_name, "/displayName", "displayName")
        .max_chars(
            &req.display_name,
            MAX_DISPLAY_NAME_CHARS,
            "/displayName",
            "displayName",
        );
    fields.finish()?;
    if let Some(role) = req.role_key.as_deref().filter(|r| !r.is_empty()) {
        return Err(ApiError::conflict(
            code::UNKNOWN_ROLE,
            format!("Unknown role: {role}"),
        ));
    }

    let password = req.password;
    let password_hash = tokio::task::spawn_blocking(move || hash_password(&password))
        .await
        .map_err(|e| ApiError::internal(&e))?
        .map_err(|e| ApiError::internal(&e))?;
    let mut tx = state
        .store
        .begin_tenant(&auth.tenant)
        .await
        .map_err(|e| internal(&e))?;
    let created = tx
        .insert_user(&NewUser {
            email: req.email,
            password_hash,
            display_name: req.display_name,
        })
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| {
            ApiError::conflict(code::CONFLICT, "a user with this email already exists")
        })?;
    tx.commit().await.map_err(|e| internal(&e))?;

    let body = RegisterResponse {
        id: created.id.to_string(),
        email: created.email,
        display_name: created.display_name,
        role_key: None, // RBAC: T9
    };
    Ok((StatusCode::CREATED, Json(body)).into_response())
}

/// The authenticated user's row; 401 when it does not exist (or is inactive) in this tenant,
/// e.g. a token whose `sub` belongs to another tenant.
async fn active_user(
    tx: &mut vantegrate_core_store::TenantTx,
    auth: &AuthUser,
) -> Result<vantegrate_core_store::auth::AuthUser, ApiError> {
    tx.find_user_by_id(auth.user_id)
        .await
        .map_err(|e| internal(&e))?
        .filter(|u| u.is_active)
        .ok_or_else(|| ApiError::unauthorized("User not found"))
}

async fn me(State(state): State<AppState>, auth: AuthUser) -> Result<Json<MeResponse>, ApiError> {
    let mut tx = state
        .store
        .begin_tenant(&auth.tenant)
        .await
        .map_err(|e| internal(&e))?;
    let user = active_user(&mut tx, &auth).await?;
    Ok(Json(MeResponse {
        user: MeUser {
            email: user.email,
            role_key: None, // RBAC: T9
            display_name: user.display_name,
            permissions: Vec::new(), // RBAC: T9
        },
    }))
}

/// An authenticated request: a valid access token (`Authorization: Bearer` or the session
/// cookie, like the TS `authenticate`) whose `tenant_id` is the tenant of the Host.
#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user_id: Uuid,
    pub tenant: TenantContext,
}

const UNAUTHENTICATED: &str = "Invalid or missing token";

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
        Ok(Self { user_id, tenant })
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
fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    cookie_raw(headers, name).filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
