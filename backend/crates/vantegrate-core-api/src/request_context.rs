//! Outermost middleware: assigns a `request_id` (UUIDv7, also the problem `traceId`), opens the
//! logging span, and turns every error response into `application/problem+json`.

use axum::body::Body;
use axum::extract::Request;
use axum::http::{HeaderName, HeaderValue, header};
use axum::middleware::Next;
use axum::response::Response;
use std::time::Instant;
use tracing::Instrument;
use vantegrate_core_types::{PROBLEM_CONTENT_TYPE, Problem};

use crate::error::ApiError;

pub const REQUEST_ID_HEADER: HeaderName = HeaderName::from_static("x-request-id");

/// Marks an error answer whose body is already in the shape its client reads.
#[derive(Debug, Clone, Copy)]
pub struct OwnErrorBody;

#[derive(Debug, Clone)]
pub struct RequestId(pub String);

pub async fn request_context(mut req: Request, next: Next) -> Response {
    let request_id = uuid::Uuid::now_v7().to_string();
    let instance = req.uri().path().to_string();
    let method = req.method().clone();
    req.extensions_mut().insert(RequestId(request_id.clone()));

    let span = tracing::info_span!("request", request_id = %request_id, method = %method, path = %instance);
    let started = Instant::now();
    let mut res = next.run(req).instrument(span.clone()).await;

    let status = res.status();
    if (status.is_client_error() || status.is_server_error())
        && res.extensions().get::<OwnErrorBody>().is_none()
    {
        let err = res
            .extensions_mut()
            .remove::<ApiError>()
            .unwrap_or_else(|| ApiError::from_status(status));
        res = render_problem(res, &err, &instance, &request_id);
    }
    if let Ok(v) = HeaderValue::from_str(&request_id) {
        res.headers_mut().insert(REQUEST_ID_HEADER, v);
    }
    span.in_scope(|| {
        tracing::info!(
            status = res.status().as_u16(),
            latency_ms = started.elapsed().as_millis() as u64,
            "request completed"
        );
    });
    res
}

fn render_problem(res: Response, err: &ApiError, instance: &str, trace_id: &str) -> Response {
    let (mut parts, _) = res.into_parts();
    let problem = Problem {
        type_uri: Problem::type_for_code(err.code),
        title: err.status.canonical_reason().unwrap_or("Error").to_string(),
        status: err.status.as_u16(),
        detail: err.detail.clone(),
        instance: instance.to_string(),
        trace_id: trace_id.to_string(),
        errors: err.errors.clone(),
        code: err.code.to_string(),
    };
    let body = serde_json::to_vec(&problem).unwrap_or_default();
    parts.status = err.status;
    parts.headers.remove(header::CONTENT_LENGTH);
    parts.headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(PROBLEM_CONTENT_TYPE),
    );
    Response::from_parts(parts, Body::from(body))
}
