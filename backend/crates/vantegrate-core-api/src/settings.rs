//! `/api/v1/admin/settings` (T59, S34, ADR-0001 D51): tenant settings. Every route needs
//! `setup:manage` (401 without a session, 403 without the capability).
//!
//! | Route | Success | Errors |
//! |---|---|---|
//! | `GET /currency` | 200 `{currency}` (`ARS` until the tenant chooses) | |
//! | `PUT /currency` | 200 `{currency}` | 400 `VALIDATION_ERROR` (unknown currency, unknown member) |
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
    CurrencySettingDto, SUPPORTED_CURRENCIES, UpdateCurrencyRequest, is_supported_currency,
};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{RequireCapability, SetupManage};
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

pub fn routes() -> Router<AppState> {
    Router::new().route("/currency", get(read_currency).put(write_currency))
}

fn field_error(pointer: &str, detail: String) -> ApiError {
    ApiError::validation(vec![FieldError {
        pointer: pointer.into(),
        detail,
    }])
}

/// `{ "currency": "ARS" | "USD" }` and nothing else.
fn parse_body(body: &Bytes) -> Result<String, ApiError> {
    let Value::Object(map) = parse_json::<Value>(body)? else {
        return Err(field_error("", "request body must be a JSON object".into()));
    };
    if let Some(unknown) = map.keys().find(|k| k.as_str() != "currency") {
        let pointer = format!("/{}", unknown.replace('~', "~0").replace('/', "~1"));
        return Err(field_error(&pointer, format!("unknown member {unknown}")));
    }
    let req: UpdateCurrencyRequest = serde_json::from_value(Value::Object(map))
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

#[cfg(test)]
mod tests {
    use super::*;

    fn body(s: &str) -> Bytes {
        Bytes::from(s.to_string())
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
