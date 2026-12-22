//! Unversioned health endpoints (ADR-0001 D1); they never require a tenant.

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use chrono::SecondsFormat;
use serde_json::{Value, json};
use std::collections::HashMap;
use vantegrate_core_types::FieldError;

use crate::app::AppState;
use crate::error::ApiError;

pub async fn health(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "status": "ok",
        "uptime": state.started.elapsed().as_secs_f64(),
        "timestamp": chrono::Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
    }))
}

pub async fn livez() -> Json<Value> {
    Json(json!({ "status": "alive" }))
}

pub async fn readyz(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    state.store.ping().await.map_err(|e| {
        tracing::warn!(error = %e, "readiness check failed");
        ApiError::not_ready("El servicio todavía no está disponible")
    })?;
    Ok(Json(json!({ "status": "ready", "db": "up" })))
}

/// Longest valid DNS name (RFC 1035).
const MAX_DOMAIN_LEN: usize = 253;

/// `GET /internal/tenant-status?domain=<host>`: the `ask` URL of Caddy's `on_demand_tls`.
/// 200 with an empty body only when `domain` is `<slug>.<BASE_DOMAIN>` of an active tenant;
/// 404 for everything else (unknown, inactive, apex, nested, foreign: indistinguishable); 400
/// when `domain` is missing, empty or longer than 253 bytes. The domain is read ONLY from the
/// query, never from `Host`. No auth: the route is internal (not in Caddy's `@rust` matcher).
pub async fn tenant_status(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<StatusCode, ApiError> {
    let domain = query.get("domain").map(|d| d.trim()).unwrap_or("");
    if domain.is_empty() || domain.len() > MAX_DOMAIN_LEN {
        return Err(ApiError::validation(vec![FieldError {
            pointer: "/domain".to_string(),
            detail: format!("domain es obligatorio y mide hasta {MAX_DOMAIN_LEN} caracteres"),
        }]));
    }
    let slug = crate::tenancy::ask_domain_slug(domain, &state.config.base_domain)
        .ok_or_else(ApiError::tenant_not_found)?;
    state
        .store
        .find_active_tenant(&slug)
        .await
        .map_err(|e| ApiError::internal(&e))?
        .ok_or_else(ApiError::tenant_not_found)?;
    Ok(StatusCode::OK)
}
