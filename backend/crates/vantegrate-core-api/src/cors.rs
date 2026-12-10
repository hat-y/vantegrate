//! CORS for the public, unauthenticated, tenant-resolved routes the Bravik landing calls from the
//! browser (ADR-0001 D69): the catalog reads and the web chat. Nothing else gets CORS headers.
//!
//! Exact origins only (`CORS_ALLOWED_ORIGINS`), the matching one reflected (never `*`), no
//! credentials, `Vary: Origin`. A preflight from an allowed origin is answered 204; from any other
//! origin it is refused (403) with no CORS headers. With no origin configured the layer is not
//! installed at all.

use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{HeaderName, HeaderValue, Method, StatusCode, header};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use tower_http::cors::{AllowOrigin, CorsLayer};

/// Validates one entry of `CORS_ALLOWED_ORIGINS`: an absolute http(s) origin (scheme, host, optional
/// port) with no path, query, fragment or credentials. Returns it normalized to lowercase.
pub fn parse_origin(raw: &str) -> Result<String, String> {
    let v = raw.trim().to_ascii_lowercase();
    let v = v.as_str();
    let rest = v
        .strip_prefix("https://")
        .or_else(|| v.strip_prefix("http://"))
        .ok_or_else(|| format!("'{v}' is not an absolute http(s) origin"))?;
    let (host, port) = match rest.rsplit_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (rest, None),
    };
    let host_ok = !host.is_empty()
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        && !host.starts_with(['.', '-'])
        && !host.ends_with(['.', '-'])
        && !host.contains("..");
    let port_ok = port.is_none_or(|p| {
        !p.is_empty() && p.len() <= 5 && p.chars().all(|c| c.is_ascii_digit()) && p != "0"
    });
    if !host_ok || !port_ok {
        return Err(format!(
            "'{v}' must be scheme://host[:port] with no path, query, fragment or credentials"
        ));
    }
    Ok(v.to_string())
}

/// Parses the comma-separated variable: whitespace trimmed, empty entries ignored, duplicates merged.
pub fn parse_origins(raw: &str) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for part in raw.split(',').map(str::trim).filter(|p| !p.is_empty()) {
        let o = parse_origin(part)?;
        if !out.contains(&o) {
            out.push(o);
        }
    }
    Ok(out)
}

/// Wraps `public` (the routes the landing calls) with CORS for `origins`; no origins = unchanged.
pub fn apply<S>(public: Router<S>, origins: &[String]) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    let values: Vec<HeaderValue> = origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();
    if values.is_empty() {
        return public;
    }
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(values.clone()))
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([
            header::CONTENT_TYPE,
            HeaderName::from_static("idempotency-key"),
        ])
        // The widget reads Retry-After from a 429 (braviktools-front lib/chat.ts).
        .expose_headers([header::RETRY_AFTER])
        .max_age(Duration::from_secs(600));
    public
        .layer(cors)
        .layer(from_fn_with_state(Arc::new(values), preflight_status))
}

/// tower-http answers every preflight 200 (allowed or not): an allowed origin gets 204, any other
/// origin a plain 403 without CORS headers.
async fn preflight_status(
    State(allowed): State<Arc<Vec<HeaderValue>>>,
    req: Request,
    next: Next,
) -> Response {
    let is_preflight = req.method() == Method::OPTIONS
        && req
            .headers()
            .contains_key(header::ACCESS_CONTROL_REQUEST_METHOD);
    if !is_preflight {
        return next.run(req).await;
    }
    let origin_ok = req
        .headers()
        .get(header::ORIGIN)
        .is_some_and(|o| allowed.contains(o));
    if !origin_ok {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut res = next.run(req).await;
    *res.status_mut() = StatusCode::NO_CONTENT;
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_exact_http_and_https_origins() {
        assert_eq!(
            parse_origin("https://braviktools.vantegrateos.com").unwrap(),
            "https://braviktools.vantegrateos.com"
        );
        assert_eq!(
            parse_origin(" HTTP://Localhost:3000 ").unwrap(),
            "http://localhost:3000"
        );
    }

    #[test]
    fn rejects_everything_that_is_not_a_bare_origin() {
        for bad in [
            "braviktools.vantegrateos.com",
            "ftp://example.com",
            "https://",
            "https://example.com/",
            "https://example.com/path",
            "https://example.com?x=1",
            "https://example.com#f",
            "https://user@example.com",
            "https://exa mple.com",
            "https://example.com:",
            "https://example.com:abc",
            "https://example.com:0",
            "https://example.com:123456",
            "https://*.example.com",
            "*",
            "null",
            "https://.example.com",
        ] {
            assert!(parse_origin(bad).is_err(), "{bad} must be rejected");
        }
    }

    #[test]
    fn a_list_is_trimmed_deduplicated_and_empty_means_none() {
        assert_eq!(parse_origins("").unwrap(), Vec::<String>::new());
        assert_eq!(parse_origins(" , ").unwrap(), Vec::<String>::new());
        assert_eq!(
            parse_origins("https://a.com, https://b.com:8443,https://A.com,").unwrap(),
            vec![
                "https://a.com".to_string(),
                "https://b.com:8443".to_string()
            ]
        );
        assert!(parse_origins("https://a.com,https://b.com/x").is_err());
    }
}
