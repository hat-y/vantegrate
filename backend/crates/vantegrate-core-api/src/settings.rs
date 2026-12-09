//! `/api/v1/admin/settings` (T59, S34, ADR-0001 D51): tenant settings. Every route needs
//! `setup:manage` (401 without a session, 403 without the capability).
//!
//! | Route | Success | Errors |
//! |---|---|---|
//! | `GET /currency` | 200 `{currency}` (`ARS` until the tenant chooses) | |
//! | `PUT /currency` | 200 `{currency}` | 400 `VALIDATION_ERROR` (unknown currency, unknown member) |
//! | `GET /bot-environment` | 200 `{environment}` (`prod` until the tenant chooses; T70, D57) | |
//! | `PUT /bot-environment` | 200 `{environment}` | 400 `VALIDATION_ERROR` (not `[a-z0-9_-]{1,32}`, unknown member) |
//!
//! Only `ARS` and `USD` are accepted, exactly as written. A change appends one
//! `setup_audit_trail` row (before/after) in its transaction; a PUT of the current value writes
//! nothing. The default is applied by the records API when a Product is created without
//! `currency` (see `records::apply_tenant_currency`); existing records are never rewritten.

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::routing::get;
use serde_json::Value;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::settings::{
    BotEnvironmentSettingDto, CurrencySettingDto, SUPPORTED_CURRENCIES,
    UpdateBotEnvironmentRequest, UpdateCurrencyRequest, is_supported_currency,
    is_valid_bot_environment,
};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{RequireCapability, SetupManage};
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/currency", get(read_currency).put(write_currency))
        .route(
            "/bot-environment",
            get(read_bot_environment).put(write_bot_environment),
        )
}

fn field_error(pointer: &str, detail: String) -> ApiError {
    ApiError::validation(vec![FieldError {
        pointer: pointer.into(),
        detail,
    }])
}

/// A JSON object whose only allowed member is `member`.
fn strict_object(body: &Bytes, member: &str) -> Result<Value, ApiError> {
    let Value::Object(map) = parse_json::<Value>(body)? else {
        return Err(field_error("", "request body must be a JSON object".into()));
    };
    if let Some(unknown) = map.keys().find(|k| k.as_str() != member) {
        let pointer = format!("/{}", unknown.replace('~', "~0").replace('/', "~1"));
        return Err(field_error(&pointer, format!("unknown member {unknown}")));
    }
    Ok(Value::Object(map))
}

/// `{ "environment": "<[a-z0-9_-]{1,32}>" }` and nothing else.
fn parse_environment_body(body: &Bytes) -> Result<String, ApiError> {
    let req: UpdateBotEnvironmentRequest =
        serde_json::from_value(strict_object(body, "environment")?).map_err(|_| {
            field_error(
                "/environment",
                "environment is required and must be text".into(),
            )
        })?;
    if !is_valid_bot_environment(&req.environment) {
        return Err(field_error(
            "/environment",
            "environment must be 1 to 32 lower-case letters, digits, '-' or '_'".into(),
        ));
    }
    Ok(req.environment)
}

/// `{ "currency": "ARS" | "USD" }` and nothing else.
fn parse_body(body: &Bytes) -> Result<String, ApiError> {
    let req: UpdateCurrencyRequest = serde_json::from_value(strict_object(body, "currency")?)
        .map_err(|_| field_error("/currency", "currency is required and must be text".into()))?;
    if !is_supported_currency(&req.currency) {
        return Err(field_error(
            "/currency",
            format!(
                "currency must be one of {}",
                SUPPORTED_CURRENCIES.join(", ")
            ),
        ));
    }
    Ok(req.currency)
}

async fn read_currency(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<CurrencySettingDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let currency = tx.default_currency().await.map_err(|e| internal(&e))?;
    Ok(Json(CurrencySettingDto { currency }))
}

async fn write_currency(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Json<CurrencySettingDto>, ApiError> {
    let currency = parse_body(&body)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    tx.set_default_currency(&currency, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(CurrencySettingDto { currency }))
}

async fn read_bot_environment(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<BotEnvironmentSettingDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let environment = tx.bot_environment().await.map_err(|e| internal(&e))?;
    Ok(Json(BotEnvironmentSettingDto { environment }))
}

async fn write_bot_environment(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Json<BotEnvironmentSettingDto>, ApiError> {
    let environment = parse_environment_body(&body)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    tx.set_bot_environment(&environment, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(BotEnvironmentSettingDto { environment }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(s: &str) -> Bytes {
        Bytes::from(s.to_string())
    }

    #[test]
    fn environment_body_accepts_only_valid_slugs() {
        assert_eq!(
            parse_environment_body(&body(r#"{"environment":"dev"}"#)).unwrap(),
            "dev"
        );
        for bad in [
            r#"{"environment":"Dev"}"#,
            r#"{"environment":""}"#,
            r#"{"environment":null}"#,
            r#"{"environment":5}"#,
            r#"{}"#,
            r#"{"environment":"dev","x":1}"#,
            r#"{"currency":"USD"}"#,
            r#"[]"#,
        ] {
            let err = parse_environment_body(&body(bad)).unwrap_err();
            assert_eq!(err.status, axum::http::StatusCode::BAD_REQUEST, "{bad}");
        }
    }

    #[test]
    fn accepts_only_exact_supported_currencies() {
        assert_eq!(parse_body(&body(r#"{"currency":"USD"}"#)).unwrap(), "USD");
        assert_eq!(parse_body(&body(r#"{"currency":"ARS"}"#)).unwrap(), "ARS");
        for bad in [
            r#"{"currency":"EUR"}"#,
            r#"{"currency":"usd"}"#,
            r#"{"currency":""}"#,
            r#"{"currency":null}"#,
            r#"{"currency":5}"#,
            r#"{}"#,
            r#"{"currency":"USD","x":1}"#,
            r#"[]"#,
            r#"nope"#,
        ] {
            let err = parse_body(&body(bad)).unwrap_err();
            assert_eq!(err.status, axum::http::StatusCode::BAD_REQUEST, "{bad}");
        }
    }
}
