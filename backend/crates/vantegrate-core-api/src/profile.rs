//! Profile routes. `PATCH /api/v1/me/details` and `PATCH /api/v1/admin/users/{id}/details`: name, job
//! title and phone, by the person (never inside «Ver como») or by `setup:manage` of their tenant,
//! audited when they change.
//!
//! Name only (user-profile S2): `PUT /api/v1/me/display-name` (anybody renames themselves)
//! and `PUT /api/v1/admin/users/{id}/display-name` (`setup:manage`, same tenant only). The name
//! is trimmed, 1..=120 characters, with no control characters; every change is audited.

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::routing::{patch, put};
use uuid::Uuid;
use vantegrate_core_store::TenantContext;
use vantegrate_core_types::auth::{
    DisplayNameRequest, DisplayNameResponse, PersonDetails, PersonDetailsPatch,
};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{RequireCapability, SessionPrincipal, SetupManage};
use crate::error::ApiError;
use crate::me_account::Own;
use crate::permission_sets::{begin, internal};
use crate::validation::Fields;

/// Longest accepted profile name, in characters.
pub const MAX_PROFILE_NAME_CHARS: usize = 120;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/display-name", put(rename_self))
        .route("/details", patch(write_own))
}

pub fn admin_routes() -> Router<AppState> {
    Router::new()
        .route("/{id}/display-name", put(rename_user))
        .route("/{id}/details", patch(write_user))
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

const MAX_JOB_TITLE_CHARS: usize = 80;
const MAX_PHONE_CHARS: usize = 40;

/// Digits with the signs people write a phone with; it is kept as written, not normalised.
fn is_phone(raw: &str) -> bool {
    let digits = raw.chars().filter(char::is_ascii_digit).count();
    (6..=20).contains(&digits)
        && raw
            .chars()
            .all(|c| c.is_ascii_digit() || matches!(c, ' ' | '+' | '-' | '(' | ')' | '.' | '/'))
}

fn parse_details(body: &Bytes) -> Result<PersonDetailsPatch, ApiError> {
    let sent: PersonDetailsPatch = parse_json(body)?;
    let kept = |v: Option<String>| v.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let patch = PersonDetailsPatch {
        display_name: sent.display_name.map(|n| n.trim().to_string()),
        job_title: sent.job_title.map(kept),
        // What is pasted often brings no-break spaces and tabs.
        phone: sent
            .phone
            .map(|p| kept(p.map(|p| p.replace(|c: char| c.is_whitespace(), " ")))),
    };
    let mut fields = Fields::new();
    if let Some(name) = patch.display_name.as_deref() {
        fields
            .required(name, "/displayName", "displayName")
            .max_chars(name, MAX_PROFILE_NAME_CHARS, "/displayName", "displayName")
            .check(
                !name.chars().any(char::is_control),
                "/displayName",
                "displayName must not contain control characters",
            );
    }
    if let Some(Some(job_title)) = &patch.job_title {
        fields
            .max_chars(job_title, MAX_JOB_TITLE_CHARS, "/jobTitle", "jobTitle")
            .check(
                !job_title.chars().any(char::is_control)
                    && job_title.chars().any(char::is_alphanumeric),
                "/jobTitle",
                "jobTitle must have letters or numbers and no control characters",
            );
    }
    if let Some(Some(phone)) = &patch.phone {
        fields.check(
            is_phone(phone) && phone.chars().count() <= MAX_PHONE_CHARS,
            "/phone",
            "phone must have 6 to 20 digits, with spaces and + - ( ) . / at most",
        );
    }
    fields.finish()?;
    Ok(patch)
}

async fn write_own(
    State(state): State<AppState>,
    Own(principal): Own,
    body: Bytes,
) -> Result<Json<PersonDetails>, ApiError> {
    let next = parse_details(&body)?;
    let me = principal.user.id;
    store_details(&state, &principal.tenant, me, me, next).await
}

async fn write_user(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<PersonDetails>, ApiError> {
    let user_id = Uuid::parse_str(&id).map_err(|_| ApiError::user_not_found())?;
    let next = parse_details(&body)?;
    let principal = &guard.principal;
    store_details(&state, &principal.tenant, principal.user.id, user_id, next).await
}

async fn store_details(
    state: &AppState,
    tenant: &TenantContext,
    actor: Uuid,
    user_id: Uuid,
    next: PersonDetailsPatch,
) -> Result<Json<PersonDetails>, ApiError> {
    let mut tx = begin(state, tenant).await?;
    let stored = tx
        .patch_person_details(actor, user_id, next)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::user_not_found)?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(stored))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn body(name: &str) -> Bytes {
        Bytes::from(serde_json::json!({ "displayName": name }).to_string())
    }

    fn details(body: serde_json::Value) -> Result<PersonDetailsPatch, ApiError> {
        parse_details(&Bytes::from(body.to_string()))
    }

    #[test]
    fn details_are_trimmed_blank_is_empty_and_what_is_not_sent_stays_out() {
        let d = details(
            json!({ "displayName": " Ana ", "jobTitle": " Encargada ", "phone": " +54\u{a0}(341)\t555-0198 " }),
        );
        let d = d.unwrap();
        assert_eq!(d.display_name.as_deref(), Some("Ana"));
        assert_eq!(d.job_title, Some(Some("Encargada".into())));
        assert_eq!(d.phone, Some(Some("+54 (341) 555-0198".into())));
        for empty in [json!(null), json!(""), json!("   ")] {
            let d = details(json!({ "jobTitle": empty, "phone": empty })).unwrap();
            assert_eq!(
                (d.display_name, d.job_title, d.phone),
                (None, Some(None), Some(None))
            );
        }
        assert_eq!(details(json!({})).unwrap(), PersonDetailsPatch::default());
    }

    #[test]
    fn a_bad_detail_is_refused_at_its_field() {
        let long = |c: &str, n| json!(c.repeat(n));
        for (key, bad) in [
            ("displayName", vec![json!(""), long("x", 121)]),
            (
                "jobTitle",
                vec![long("x", 81), json!("a\u{7}b"), json!("\u{200b}")],
            ),
            (
                "phone",
                vec![
                    json!("12345"),
                    json!("555-0198 casa"),
                    long("+", 41),
                    long("1", 21),
                    json!("javascript:123456"),
                ],
            ),
        ] {
            for value in bad {
                let e = details(json!({ key: value })).unwrap_err();
                assert_eq!(e.errors[0].pointer, format!("/{key}"), "{value}");
            }
        }
        assert!(details(json!({ "jobTitle": "ñ".repeat(80) })).is_ok());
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
