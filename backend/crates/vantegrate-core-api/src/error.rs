//! The one error type of the API. Handlers and middleware return [`ApiError`]; the outermost
//! middleware (`request_context`) renders it as RFC 9457 `application/problem+json`, adding
//! `instance` and `traceId`, so every error response — including router-generated 404/405 —
//! has the same shape.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use vantegrate_core_types::FieldError;

/// Stable machine-readable codes (ADR-0001 D2 `code` extension).
pub mod code {
    pub const NOT_FOUND: &str = "NOT_FOUND";
    /// Missing, malformed, expired or foreign-tenant credentials (TS `UNAUTHORIZED`).
    pub const UNAUTHORIZED: &str = "UNAUTHORIZED";
    /// Body failed validation (TS `VALIDATION_ERROR`).
    pub const VALIDATION_ERROR: &str = "VALIDATION_ERROR";
    pub const METHOD_NOT_ALLOWED: &str = "METHOD_NOT_ALLOWED";
    /// Host has no known, active tenant subdomain (unknown, inactive, or no subdomain at all —
    /// deliberately indistinguishable to the caller).
    pub const TENANT_NOT_FOUND: &str = "TENANT_NOT_FOUND";
    pub const NOT_READY: &str = "NOT_READY";
    pub const INTERNAL_ERROR: &str = "INTERNAL_ERROR";
    pub const REQUEST_TIMEOUT: &str = "REQUEST_TIMEOUT";
    pub const PAYLOAD_TOO_LARGE: &str = "PAYLOAD_TOO_LARGE";
    pub const REQUEST_HEADER_FIELDS_TOO_LARGE: &str = "REQUEST_HEADER_FIELDS_TOO_LARGE";
}

#[derive(Debug, Clone)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub detail: String,
    pub errors: Vec<FieldError>,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            status,
            code,
            detail: detail.into(),
            errors: Vec::new(),
        }
    }

    pub fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, code::NOT_FOUND, "resource not found")
    }

    pub fn tenant_not_found() -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            code::TENANT_NOT_FOUND,
            "no active tenant for this host",
        )
    }

    pub fn unauthorized(detail: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, code::UNAUTHORIZED, detail)
    }

    /// 400 `VALIDATION_ERROR` with one entry per offending member.
    pub fn validation(errors: Vec<FieldError>) -> Self {
        let mut e = Self::new(
            StatusCode::BAD_REQUEST,
            code::VALIDATION_ERROR,
            "validation failed",
        );
        e.errors = errors;
        e
    }

    pub fn not_ready(detail: impl Into<String>) -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, code::NOT_READY, detail)
    }

    /// Logs the cause; the client only sees a generic detail.
    pub fn internal(cause: &dyn std::error::Error) -> Self {
        tracing::error!(error = %cause, "internal error");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            code::INTERNAL_ERROR,
            "internal server error",
        )
    }

    /// Error for a bare status produced outside our handlers (router 405, panic guard, ...).
    pub fn from_status(status: StatusCode) -> Self {
        let (code, detail) = match status {
            StatusCode::NOT_FOUND => (code::NOT_FOUND, "resource not found"),
            StatusCode::METHOD_NOT_ALLOWED => (code::METHOD_NOT_ALLOWED, "method not allowed"),
            StatusCode::REQUEST_TIMEOUT => (code::REQUEST_TIMEOUT, "request took too long"),
            StatusCode::PAYLOAD_TOO_LARGE => (code::PAYLOAD_TOO_LARGE, "request body is too large"),
            StatusCode::REQUEST_HEADER_FIELDS_TOO_LARGE => (
                code::REQUEST_HEADER_FIELDS_TOO_LARGE,
                "request headers are too large",
            ),
            s if s.is_server_error() => (code::INTERNAL_ERROR, "internal server error"),
            _ => ("BAD_REQUEST", "request could not be processed"),
        };
        Self::new(status, code, detail)
    }
}

impl IntoResponse for ApiError {
    /// An empty response carrying the error as an extension; `request_context` renders it.
    fn into_response(self) -> Response {
        let mut res = self.status.into_response();
        res.extensions_mut().insert(self);
        res
    }
}
