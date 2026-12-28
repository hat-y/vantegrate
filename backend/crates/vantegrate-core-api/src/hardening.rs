//! Resource limits and failure containment around every route (T18): panic -> 500, handler
//! timeout -> 408, body size -> 413, header size -> 431. Every rejection is RFC 9457
//! problem+json because [`request_context`](crate::request_context) is the outermost layer.
//!
//! What this cannot cover: malformed HTTP is rejected by hyper's parser before any layer runs
//! (bare `400`, see ADR-0001 D11), and hyper bounds the header block itself at a size far above
//! `max_header_bytes` (a bare `431` beyond that).

use std::any::Any;

use axum::Router;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{Method, StatusCode, header};
use axum::middleware::{Next, from_fn, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use tower_http::catch_panic::CatchPanicLayer;
use vantegrate_core_types::arconte::PROCESS_BODY_LIMIT;
use vantegrate_core_types::arconte_documents::UPLOAD_BODY_LIMIT;
use vantegrate_core_types::media::MEDIA_UPLOAD_BODY_LIMIT;
use vantegrate_core_types::settings::COMPANY_LOGO_BODY_LIMIT;
use vantegrate_core_types::users::USER_PHOTO_BODY_LIMIT;

use std::time::Duration;

use crate::config::Limits;
use crate::error::{ApiError, code};
use crate::request_context;

/// Wraps `router` (outermost last): request context/problem rendering, header+declared-body
/// limits, streamed-body limit, handler timeout, panic guard.
pub fn harden<S>(router: Router<S>, limits: &Limits) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    router
        .layer(CatchPanicLayer::custom(panic_response))
        .layer(from_fn_with_state(limits.clone(), enforce_deadline))
        // Bodies without a Content-Length (chunked) are cut off while the handler's extractor
        // reads them; the 413 it produces is rendered as problem+json by `request_context`.
        .layer(DefaultBodyLimit::max(limits.max_body_bytes))
        .layer(from_fn_with_state(limits.clone(), enforce_limits))
        .layer(from_fn(request_context::request_context))
}

/// `POST /api/v1/arconte/process` (T39, ADR-0001 D45): the one route that legitimately exceeds the
/// global limits. TS gave it a route-scoped 16 MiB body (`arconte.routes.ts:51`) and no deadline;
/// here it gets that body size and a deadline above the longest reading it waits for (120 s).
pub const ARCONTE_PROCESS_PATH: &str = "/api/v1/arconte/process";
const ARCONTE_PROCESS_DEADLINE: Duration = Duration::from_secs(330);

/// `POST /api/v1/admin/lab/arconte/read`: a document in base64, and the wait for its models.
fn is_lab_read(req: &Request) -> bool {
    req.method() == Method::POST && req.uri().path() == crate::agent_lab_try::READ_PATH
}

/// `POST /api/v1/admin/lab/cases` and `…/cases/reviews`: a document in base64.
fn is_lab_case_create(req: &Request) -> bool {
    let path = req.uri().path();
    req.method() == Method::POST
        && (path == crate::agent_lab_cases::PATH || path == crate::agent_lab_reviews::PATH)
}

/// Bringing documents to the Laboratory copies up to 20 files.
fn is_lab_case_copy(req: &Request) -> bool {
    req.method() == Method::POST && req.uri().path() == crate::agent_lab_cases::FROM_DOCUMENTS_PATH
}

fn is_arconte_process(req: &Request) -> bool {
    req.method() == Method::POST && req.uri().path() == ARCONTE_PROCESS_PATH
}

/// `POST /api/admin/products/{id}/media` (T45, ADR-0001 D62): an image of up to 5 MiB plus the
/// multipart framing, so its declared body limit is `MEDIA_UPLOAD_BODY_LIMIT`, not the global one.
fn is_media_upload(req: &Request) -> bool {
    req.method() == Method::POST && crate::media::is_upload_path(req.uri().path())
}

/// `POST /api/v1/ai/threads/{id}/attachments` (vantios-knowledge S8): one file of up to the
/// tenant's `max_attachment_mb` (100 MiB at most) plus framing. The handler reads no more than that
/// tenant's own limit, after its cheaper checks.
fn is_vantios_upload(req: &Request) -> bool {
    req.method() == Method::POST && crate::vantios::attachments::is_upload_path(req.uri().path())
}

/// `POST /api/v1/ai/threads/{id}/voice` (vantios-knowledge S8): one voice note of up to the tenant's
/// `max_voice_seconds` (600 s at most) plus framing; the handler bounds it by that setting.
fn is_vantios_voice(req: &Request) -> bool {
    req.method() == Method::POST && crate::vantios::voice::is_upload_path(req.uri().path())
}

/// `POST /api/v1/arconte/documents/upload` (arconte-os T7): up to 8 files of 4 MB plus framing.
pub const ARCONTE_UPLOAD_PATH: &str = "/api/v1/arconte/documents/upload";

fn is_arconte_upload(req: &Request) -> bool {
    req.method() == Method::POST && req.uri().path() == ARCONTE_UPLOAD_PATH
}

/// `POST /api/v1/admin/settings/company/logo`: up to 2 MiB logo plus multipart framing.
pub const COMPANY_LOGO_UPLOAD_PATH: &str = "/api/v1/admin/settings/company/logo";

fn is_company_logo_upload(req: &Request) -> bool {
    req.method() == Method::POST && req.uri().path() == COMPANY_LOGO_UPLOAD_PATH
}

/// `PUT /api/v1/me/photo` and `PUT /api/v1/admin/users/{id}/photo`: a photo plus multipart framing.
fn is_user_photo_upload(req: &Request) -> bool {
    let path = req.uri().path();
    req.method() == Method::PUT
        && (path == "/api/v1/me/photo"
            || path
                .strip_prefix("/api/v1/admin/users/")
                .and_then(|rest| rest.strip_suffix("/photo"))
                .is_some_and(|id| !id.contains('/')))
}

/// `POST /api/v1/webhooks/inbound-email`: n8n posts a whole raw mail (attachments included) in base64.
fn is_inbound_email(req: &Request) -> bool {
    req.method() == Method::POST && req.uri().path() == crate::email_intake::INBOUND_PATH
}

/// Body limit of this request: the global one, or the route-scoped one of a large-body route.
/// `POST /api/v1/sellium/imports`: a person's file of up to 10 MiB plus framing.
fn is_import_upload(req: &Request) -> bool {
    req.method() == Method::POST && req.uri().path() == "/api/v1/sellium/imports"
}

/// Saving or undoing a load writes thousands of records in one transaction. Confirming an action
/// of VantiOS can be that save.
fn is_import_save(req: &Request) -> bool {
    let path = req.uri().path();
    req.method() == Method::POST
        && (path
            .strip_prefix("/api/v1/sellium/imports/")
            .is_some_and(|rest| rest.ends_with("/confirm") || rest.ends_with("/undo"))
            || path
                .strip_prefix("/api/v1/ai/actions/")
                .and_then(|rest| rest.strip_suffix("/confirm"))
                .is_some_and(|id| !id.contains('/')))
}

const IMPORT_SAVE_DEADLINE: Duration = Duration::from_secs(180);

fn body_limit_for(req: &Request, limits: &Limits) -> usize {
    if is_import_upload(req) {
        limits
            .max_body_bytes
            .max(crate::sellium_import::UPLOAD_BODY_LIMIT)
    } else if is_arconte_upload(req) {
        limits.max_body_bytes.max(UPLOAD_BODY_LIMIT)
    } else if is_inbound_email(req) {
        limits
            .max_body_bytes
            .max(vantegrate_core_types::email_mailbox::INBOUND_EMAIL_BODY_LIMIT)
    } else if is_arconte_process(req) || is_lab_read(req) || is_lab_case_create(req) {
        limits.max_body_bytes.max(PROCESS_BODY_LIMIT)
    } else if is_media_upload(req) {
        limits.max_body_bytes.max(MEDIA_UPLOAD_BODY_LIMIT)
    } else if is_company_logo_upload(req) {
        limits.max_body_bytes.max(COMPANY_LOGO_BODY_LIMIT)
    } else if is_user_photo_upload(req) {
        limits.max_body_bytes.max(USER_PHOTO_BODY_LIMIT)
    } else if is_vantios_upload(req) {
        limits
            .max_body_bytes
            .max(crate::vantios::attachments::UPLOAD_BODY_LIMIT)
    } else if is_vantios_voice(req) {
        limits
            .max_body_bytes
            .max(crate::vantios::voice::UPLOAD_BODY_LIMIT)
    } else {
        limits.max_body_bytes
    }
}

/// The model gateway answers when the provider does: above its own total timeout.
const AGENT_LLM_DEADLINE: Duration = Duration::from_secs(150);

/// Connecting, testing or disconnecting a channel: several calls to Meta, one after another.
fn is_channel_operation(req: &Request) -> bool {
    req.method() == Method::POST
        && req
            .uri()
            .path()
            .strip_prefix("/api/v1/admin/integrations/channels/lines/")
            .is_some_and(|rest| rest.contains('/'))
}

pub(crate) const CHANNEL_OPERATION_DEADLINE: Duration = Duration::from_secs(90);

/// How long the handler of this request may take: the global limit, longer only for what waits for
/// a model or writes a whole file.
fn deadline_for(req: &Request, limits: &Limits) -> Duration {
    if is_arconte_process(req) || is_lab_read(req) {
        limits.request_timeout.max(ARCONTE_PROCESS_DEADLINE)
    } else if is_import_save(req) || is_lab_case_copy(req) {
        limits.request_timeout.max(IMPORT_SAVE_DEADLINE)
    } else if is_channel_operation(req) {
        limits.request_timeout.max(CHANNEL_OPERATION_DEADLINE)
    } else if req.uri().path() == crate::agent_llm::PATH {
        limits.request_timeout.max(AGENT_LLM_DEADLINE)
    } else {
        limits.request_timeout
    }
}

/// Handler deadline (408).
async fn enforce_deadline(State(limits): State<Limits>, req: Request, next: Next) -> Response {
    let deadline = deadline_for(&req, &limits);
    match tokio::time::timeout(deadline, next.run(req)).await {
        Ok(res) => res,
        Err(_) => ApiError::from_status(StatusCode::REQUEST_TIMEOUT).into_response(),
    }
}

/// Rejects, before the handler runs, headers over `max_header_bytes` (431) and a declared
/// `Content-Length` over `max_body_bytes` (413).
async fn enforce_limits(
    State(limits): State<Limits>,
    req: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let header_bytes: usize = req
        .headers()
        .iter()
        .map(|(name, value)| name.as_str().len() + value.len())
        .sum();
    if header_bytes > limits.max_header_bytes {
        return Err(ApiError::new(
            StatusCode::REQUEST_HEADER_FIELDS_TOO_LARGE,
            code::REQUEST_HEADER_FIELDS_TOO_LARGE,
            format!("request headers exceed {} bytes", limits.max_header_bytes),
        ));
    }
    let declared = req
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    let max_body = body_limit_for(&req, &limits);
    if declared.is_some_and(|n| n > max_body as u64) {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            code::PAYLOAD_TOO_LARGE,
            format!("request body exceeds {max_body} bytes"),
        ));
    }
    Ok(next.run(req).await)
}

/// The panic payload is logged, never sent to the client.
fn panic_response(payload: Box<dyn Any + Send + 'static>) -> Response {
    let message = payload
        .downcast_ref::<&str>()
        .map(|s| (*s).to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "non-string panic payload".into());
    tracing::error!(panic = %message, "handler panicked");
    ApiError::from_status(StatusCode::INTERNAL_SERVER_ERROR).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confirming_an_action_of_vantios_waits_like_the_save_of_the_screen() {
        let limits = Limits::default();
        let request = |method: Method, path: &str| {
            Request::builder()
                .method(method)
                .uri(path)
                .body(axum::body::Body::empty())
                .unwrap()
        };
        let of = |method: Method, path: &str| deadline_for(&request(method, path), &limits);
        let screen = of(Method::POST, "/api/v1/sellium/imports/x/confirm");
        assert_eq!(screen, IMPORT_SAVE_DEADLINE);
        assert_eq!(of(Method::POST, "/api/v1/ai/actions/x/confirm"), screen);
        for (method, path) in [
            (Method::POST, "/api/v1/ai/actions/x/reject"),
            (Method::GET, "/api/v1/ai/actions/x/confirm"),
            (Method::POST, "/api/v1/ai/actions/x/y/confirm"),
        ] {
            assert_eq!(of(method, path), limits.request_timeout, "{path}");
        }
    }

    #[test]
    fn only_an_operation_on_a_channel_waits_for_meta() {
        let limits = Limits::default();
        let of = |method: Method, path: &str| {
            let path = format!("/api/v1/admin/integrations/channels{path}");
            let request = Request::builder().method(method).uri(path);
            deadline_for(&request.body(axum::body::Body::empty()).unwrap(), &limits)
        };
        for operation in ["connect", "test", "disconnect"] {
            let path = format!("/lines/x/{operation}");
            assert_eq!(of(Method::POST, &path), CHANNEL_OPERATION_DEADLINE);
        }
        for (method, path) in [
            (Method::POST, "/lines"),
            (Method::PATCH, "/lines/x"),
            (Method::GET, "/lines/x/messages"),
        ] {
            assert_eq!(of(method, path), limits.request_timeout, "{path}");
        }
    }

    #[test]
    fn a_case_takes_a_whole_document_and_bringing_documents_waits_for_its_copies() {
        let limits = Limits::default();
        let post = |path: &str| {
            Request::builder()
                .method(Method::POST)
                .uri(path)
                .body(axum::body::Body::empty())
                .unwrap()
        };
        let create = post("/api/v1/admin/lab/cases");
        assert_eq!(body_limit_for(&create, &limits), PROCESS_BODY_LIMIT);
        let copy = post("/api/v1/admin/lab/cases/from-documents");
        assert_eq!(deadline_for(&copy, &limits), IMPORT_SAVE_DEADLINE);
        assert_eq!(body_limit_for(&copy, &limits), limits.max_body_bytes);
        let delete = post("/api/v1/admin/lab/cases/delete");
        assert_eq!(body_limit_for(&delete, &limits), limits.max_body_bytes);
        assert_eq!(deadline_for(&delete, &limits), limits.request_timeout);
    }

    #[test]
    fn a_test_of_the_laboratory_waits_for_its_models_and_takes_a_whole_document() {
        let limits = Limits::default();
        let to = |method: Method, path: &str| {
            Request::builder()
                .method(method)
                .uri(path)
                .body(axum::body::Body::empty())
                .unwrap()
        };
        let read = to(Method::POST, "/api/v1/admin/lab/arconte/read");
        assert!(deadline_for(&read, &limits) > crate::arconte::MAX_PROCESS_TIMEOUT);
        assert_eq!(body_limit_for(&read, &limits), PROCESS_BODY_LIMIT);
        let settings = to(Method::PUT, "/api/v1/admin/lab/settings");
        assert_eq!(deadline_for(&settings, &limits), limits.request_timeout);
        assert_eq!(body_limit_for(&settings, &limits), limits.max_body_bytes);
    }
}
