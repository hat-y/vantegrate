//! `/api/v1/auth/*` (T8a): login, me, logout. Behavior, status codes, `code` values, cookie
//! names/flags and bodies follow the TS baseline (`braviktools-back/src/modules/auth`); the
//! differences are in ADR-0001 (D1 prefix, D2 problem+json, D5 email login, D7 claims).
//! Refresh rotation, logout-all and register are T8b.

use std::time::{SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Extension, FromRequestParts, State};
use axum::http::header::{AUTHORIZATION, COOKIE, SET_COOKIE};
use axum::http::request::Parts;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{AppendHeaders, IntoResponse, Response};
use axum::routing::{get, post};
use serde::de::DeserializeOwned;
use uuid::Uuid;
use vantegrate_core_auth::jwt::{self, Claims};
use vantegrate_core_auth::{
    ACCESS_TTL_SECS, REFRESH_TTL_SECS, hash_refresh_token, new_refresh_token,
    verify_dummy_password, verify_password,
};
use vantegrate_core_store::auth::NewRefreshToken;
use vantegrate_core_store::{StoreError, TenantContext};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::auth::{
    LoginRequest, LoginResponse, LogoutRequest, LogoutResponse, MeResponse, MeUser,
};

use crate::app::AppState;
use crate::error::ApiError;

pub const SESSION_COOKIE: &str = "vantegrate_session";
pub const REFRESH_COOKIE: &str = "vantegrate_refresh";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/login", post(login))
        .route("/logout", post(logout))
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

fn parse_json<T: DeserializeOwned>(body: &[u8]) -> Result<T, ApiError> {
    serde_json::from_slice(body).map_err(|e| {
        ApiError::validation(vec![FieldError {
            pointer: String::new(),
            detail: format!("request body is not valid JSON for this route: {e}"),
        }])
    })
}

fn required(value: &str, pointer: &str, name: &str, errors: &mut Vec<FieldError>) {
    if value.is_empty() {
        errors.push(FieldError {
            pointer: pointer.into(),
            detail: format!("{name} is required"),
        });
    }
}

async fn login(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let req: LoginRequest = parse_json(&body)?;
    let mut errors = Vec::new();
    required(&req.email, "/email", "email", &mut errors);
    required(&req.password, "/password", "password", &mut errors);
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }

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
        _ => return Err(ApiError::unauthorized("Invalid credentials")),
    };

    let now = unix_now();
    let access_token = jwt::sign(
        &Claims {
            sub: user.id.to_string(),
            tenant_id: tenant.id().to_string(),
            profile_id: None, // until profiles exist (T9)
            org_slug: tenant.slug().to_string(),
            iat: now,
            exp: now + ACCESS_TTL_SECS,
        },
        state.config.jwt_secret.expose(),
    );
    let refresh_token = new_refresh_token();
    let expires_at = chrono::DateTime::from_timestamp((now + REFRESH_TTL_SECS) as i64, 0)
        .ok_or_else(|| ApiError::internal(&std::fmt::Error))?;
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

    let cookies = AppendHeaders([
        (
            SET_COOKIE,
            set_cookie(SESSION_COOKIE, &access_token, ACCESS_TTL_SECS)?,
        ),
        (
            SET_COOKIE,
            set_cookie(REFRESH_COOKIE, &refresh_token, REFRESH_TTL_SECS)?,
        ),
    ]);
    let body = LoginResponse {
        token: access_token.clone(),
        access_token,
        refresh_token,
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
    let mut errors = Vec::new();
    required(
        &req.refresh_token,
        "/refreshToken",
        "refreshToken",
        &mut errors,
    );
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    let mut tx = state
        .store
        .begin_tenant(&tenant)
        .await
        .map_err(|e| internal(&e))?;
    tx.revoke_family_of_token(&hash_refresh_token(&req.refresh_token))
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;

    let cookies = AppendHeaders([
        (SET_COOKIE, set_cookie(SESSION_COOKIE, "", 0)?),
        (SET_COOKIE, set_cookie(REFRESH_COOKIE, "", 0)?),
    ]);
    Ok((StatusCode::OK, cookies, Json(LogoutResponse { ok: true })).into_response())
}

async fn me(State(state): State<AppState>, auth: AuthUser) -> Result<Json<MeResponse>, ApiError> {
    let mut tx = state
        .store
        .begin_tenant(&auth.tenant)
        .await
        .map_err(|e| internal(&e))?;
    let user = tx
        .find_user_by_id(auth.user_id)
        .await
        .map_err(|e| internal(&e))?
        .filter(|u| u.is_active)
        .ok_or_else(|| ApiError::unauthorized("User not found"))?;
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

fn cookie_value(headers: &axum::http::HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v.to_string())
        .filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderMap;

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
