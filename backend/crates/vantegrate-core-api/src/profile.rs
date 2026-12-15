//! Profile routes (user-profile S2): `PUT /api/v1/me/display-name` (anybody renames themselves)
//! and `PUT /api/v1/admin/users/{id}/display-name` (`setup:manage`, same tenant only). The name
//! is trimmed, 1..=120 characters, with no control characters; every change is audited.

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::routing::put;
use uuid::Uuid;
use vantegrate_core_store::TenantContext;
use vantegrate_core_types::auth::{DisplayNameRequest, DisplayNameResponse};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{RequireCapability, SessionPrincipal, SetupManage};
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};
use crate::validation::Fields;

/// Longest accepted profile name, in characters.
pub const MAX_PROFILE_NAME_CHARS: usize = 120;

pub fn routes() -> Router<AppState> {
    Router::new().route("/display-name", put(rename_self))
}

pub fn admin_routes() -> Router<AppState> {
    Router::new().route("/{id}/display-name", put(rename_user))
}

/// The trimmed name, or 400 `VALIDATION_ERROR` at `/displayName`.
fn parse_name(body: &Bytes) -> Result<String, ApiError> {
    let req: DisplayNameRequest = parse_json(body)?;
    let name = req.display_name.trim();
    let mut fields = Fields::new();
    fields
        .required(name, "/displayName", "displayName")
        .max_chars(name, MAX_PROFILE_NAME_CHARS, "/displayName", "displayName")
        .check(
            !name.chars().any(char::is_control),
            "/displayName",
            "displayName must not contain control characters",
        );
    fields.finish()?;
    Ok(name.to_string())
}

async fn rename_self(
    State(state): State<AppState>,
    SessionPrincipal(principal): SessionPrincipal,
    body: Bytes,
) -> Result<Json<DisplayNameResponse>, ApiError> {
    let name = parse_name(&body)?;
    store_name(
        &state,
        &principal.tenant,
        principal.user.id,
        principal.user.id,
        name,
    )
    .await
}

async fn rename_user(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<DisplayNameResponse>, ApiError> {
    let user_id = Uuid::parse_str(&id).map_err(|_| ApiError::user_not_found())?;
    let name = parse_name(&body)?;
    let principal = &guard.principal;
    store_name(&state, &principal.tenant, principal.user.id, user_id, name).await
}

async fn store_name(
    state: &AppState,
    tenant: &TenantContext,
    actor: Uuid,
    user_id: Uuid,
    name: String,
) -> Result<Json<DisplayNameResponse>, ApiError> {
    let mut tx = begin(state, tenant).await?;
    if !tx
        .rename_user(actor, user_id, &name)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::user_not_found());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(DisplayNameResponse { display_name: name }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(name: &str) -> Bytes {
        Bytes::from(serde_json::json!({ "displayName": name }).to_string())
    }

    #[test]
    fn a_name_is_trimmed_and_bounded_without_control_characters() {
        assert_eq!(parse_name(&body("  Ana  ")).unwrap(), "Ana");
        assert!(parse_name(&body(&"ñ".repeat(120))).is_ok());
        for bad in ["", "   ", "tab\there", "a\u{7}b", "nul\u{0}"] {
            assert!(parse_name(&body(bad)).is_err(), "{bad:?}");
        }
        assert!(parse_name(&body(&"x".repeat(121))).is_err());
    }
}
