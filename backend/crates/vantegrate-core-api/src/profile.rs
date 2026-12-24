//! Profile routes. `PUT /api/v1/me/details` and `PUT /api/v1/admin/users/{id}/details`: name, job
//! title and phone, by the person or by `setup:manage` of their tenant, audited when they change.
//!
//! Name only (user-profile S2): `PUT /api/v1/me/display-name` (anybody renames themselves)
//! and `PUT /api/v1/admin/users/{id}/display-name` (`setup:manage`, same tenant only). The name
//! is trimmed, 1..=120 characters, with no control characters; every change is audited.

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::routing::put;
use serde_json::Value;
use uuid::Uuid;
use vantegrate_core_store::TenantContext;
use vantegrate_core_types::auth::{DisplayNameRequest, DisplayNameResponse, PersonDetails};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{RequireCapability, SessionPrincipal, SetupManage};
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};
use crate::validation::Fields;

/// Longest accepted profile name, in characters.
pub const MAX_PROFILE_NAME_CHARS: usize = 120;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/display-name", put(rename_self))
        .route("/details", put(write_own))
}

pub fn admin_routes() -> Router<AppState> {
    Router::new()
        .route("/{id}/display-name", put(rename_user))
        .route("/{id}/details", put(write_user))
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

fn parse_details(body: &Bytes) -> Result<PersonDetails, ApiError> {
    let req: PersonDetails = parse_json(body)?;
    let sent: Value = parse_json(body)?;
    let kept = |v: &Option<String>| {
        v.as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
    };
    let next = PersonDetails {
        display_name: req.display_name.trim().to_string(),
        job_title: kept(&req.job_title),
        phone: kept(&req.phone),
    };
    let name = next.display_name.as_str();
    let job_title = next.job_title.as_deref().unwrap_or_default();
    let phone = next.phone.as_deref();
    let mut fields = Fields::new();
    fields
        .required(name, "/displayName", "displayName")
        .max_chars(name, MAX_PROFILE_NAME_CHARS, "/displayName", "displayName")
        .check(
            !name.chars().any(char::is_control),
            "/displayName",
            "displayName must not contain control characters",
        )
        // A client that forgets a key would otherwise erase it without saying so.
        .check(
            sent.get("jobTitle").is_some(),
            "/jobTitle",
            "jobTitle is required (null leaves it empty)",
        )
        .check(
            sent.get("phone").is_some(),
            "/phone",
            "phone is required (null leaves it empty)",
        )
        .max_chars(job_title, MAX_JOB_TITLE_CHARS, "/jobTitle", "jobTitle")
        .check(
            !job_title.chars().any(char::is_control),
            "/jobTitle",
            "jobTitle must not contain control characters",
        )
        .check(
            phone.is_none_or(|p| is_phone(p) && p.chars().count() <= MAX_PHONE_CHARS),
            "/phone",
            "phone must have 6 to 20 digits, with spaces and + - ( ) . / at most",
        );
    fields.finish()?;
    Ok(next)
}

async fn write_own(
    State(state): State<AppState>,
    SessionPrincipal(principal): SessionPrincipal,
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
    next: PersonDetails,
) -> Result<Json<PersonDetails>, ApiError> {
    let mut tx = begin(state, tenant).await?;
    if !tx
        .set_person_details(actor, user_id, &next)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::user_not_found());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(next))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(name: &str) -> Bytes {
        Bytes::from(serde_json::json!({ "displayName": name }).to_string())
    }

    fn details(name: &str, job_title: Value, phone: Value) -> Result<PersonDetails, ApiError> {
        let body =
            serde_json::json!({ "displayName": name, "jobTitle": job_title, "phone": phone });
        parse_details(&Bytes::from(body.to_string()))
    }

    #[test]
    fn details_are_trimmed_and_blank_is_empty() {
        let d = details(
            " Ana ",
            "  Encargada ".into(),
            " +54 (341) 555-0198 ".into(),
        )
        .unwrap();
        assert_eq!(
            (
                d.display_name.as_str(),
                d.job_title.as_deref(),
                d.phone.as_deref()
            ),
            ("Ana", Some("Encargada"), Some("+54 (341) 555-0198"))
        );
        for empty in [Value::Null, "".into(), "   ".into()] {
            let d = details("Ana", empty.clone(), empty).unwrap();
            assert_eq!((d.job_title, d.phone), (None, None));
        }
    }

    #[test]
    fn a_bad_detail_is_refused_at_its_field() {
        let refused = |r: Result<PersonDetails, ApiError>| {
            let e = r.unwrap_err();
            e.errors
                .iter()
                .map(|e| e.pointer.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            refused(details("", Value::Null, Value::Null)),
            ["/displayName"]
        );
        for bad in ["x".repeat(81), "a\u{7}b".to_string()] {
            assert_eq!(
                refused(details("Ana", bad.into(), Value::Null)),
                ["/jobTitle"]
            );
        }
        assert!(details("Ana", "ñ".repeat(80).into(), Value::Null).is_ok());
        for bad in [
            "12345",
            "555-0198 casa",
            "+".repeat(41).as_str(),
            "1".repeat(21).as_str(),
            "javascript:123456",
        ] {
            assert_eq!(
                refused(details("Ana", Value::Null, bad.into())),
                ["/phone"],
                "{bad}"
            );
        }
        let missing = Bytes::from(r#"{"displayName":"Ana"}"#);
        assert_eq!(refused(parse_details(&missing)), ["/jobTitle", "/phone"]);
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
