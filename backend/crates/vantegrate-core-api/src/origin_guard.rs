//! Writes asked for by a browser must come from the app's own origin: Caddy sends `/api/v1/*` and
//! some `/api/*` paths straight here, and `SameSite=Lax` does not stop a sibling tenant subdomain,
//! nor a cross-site login, which needs no cookie. Same rules as `apps/web/src/core/auth/requestOrigin.ts`.

use axum::extract::Request;
use axum::http::{HeaderMap, Method, Uri, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::error::ApiError;

/// Never read the session: the public web chat is embedded in other sites, and webhooks carry
/// their own signature.
fn is_cross_site_by_design(path: &str) -> bool {
    path == "/api/chat/send"
        || path.starts_with("/webhooks/")
        || path.starts_with("/api/v1/webhooks/")
}

pub async fn guard(req: Request, next: Next) -> Response {
    let writes = matches!(
        *req.method(),
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    );
    if writes
        && !is_cross_site_by_design(req.uri().path())
        // Another site cannot send this header without a CORS preflight.
        && !req.headers().contains_key(header::AUTHORIZATION)
        && is_foreign(req.headers(), req.uri())
    {
        tracing::warn!(event = "request.foreign_origin");
        return ApiError::forbidden("Solicitud no permitida desde otro origen.").into_response();
    }
    next.run(req).await
}

/// Whether the browser's evidence names another origin. No evidence is not foreign: servers and
/// the web BFF, which forwards the cookie and none of these headers.
fn is_foreign(headers: &HeaderMap, uri: &Uri) -> bool {
    let text = |name: &str| {
        headers
            .get(name)
            .map(|v| v.to_str().unwrap_or("?").trim())
            .filter(|v| !v.is_empty())
    };
    if let Some(site) = text("sec-fetch-site") {
        return !["same-origin", "none"]
            .iter()
            .any(|ok| site.eq_ignore_ascii_case(ok));
    }
    let Some(sent) = text("origin").or_else(|| text("referer")) else {
        return false;
    };
    let own = text("host").or_else(|| uri.authority().map(|a| a.as_str()));
    !own.is_some_and(|own| same_host(sent, own))
}

/// Whether the URL `sent` names the host `own`; the default port of its scheme is optional.
fn same_host(sent: &str, own: &str) -> bool {
    let Some((scheme, rest)) = sent.split_once("://") else {
        return false;
    };
    let port = match scheme.to_ascii_lowercase().as_str() {
        "https" => ":443",
        "http" => ":80",
        _ => return false,
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.contains('@') {
        return false;
    }
    let bare = |host: &str| {
        let host = host.to_ascii_lowercase();
        host.strip_suffix(port).map(str::to_string).unwrap_or(host)
    };
    bare(authority) == bare(own)
}
