//! Tenant resolution from the request Host subdomain (ADR-0001 D5, S10).

use axum::extract::{Request, State};
use axum::http::header::HOST;
use axum::middleware::Next;
use axum::response::Response;

use crate::app::AppState;
use crate::error::ApiError;

/// `sapsa.localhost:3000` / `sapsa.vantegrate.com` -> `sapsa`, given `base_domain`
/// (`localhost` / `vantegrate.com`). Exactly one DNS label in front of the base domain; the
/// apex, other domains, nested subdomains and invalid slugs yield `None`.
pub fn slug_from_host(host: &str, base_domain: &str) -> Option<String> {
    let host = host.trim().to_ascii_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host);
    let host = match host.rsplit_once(':') {
        Some((h, port)) if port.bytes().all(|b| b.is_ascii_digit()) => h,
        _ => host,
    };
    let slug = host.strip_suffix(base_domain)?.strip_suffix('.')?;
    is_valid_slug(slug).then(|| slug.to_string())
}

fn is_valid_slug(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 63
        && !s.starts_with('-')
        && !s.ends_with('-')
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Resolves the tenant and stores a `TenantContext` in the request extensions. Unknown or
/// inactive tenants (and hosts without a tenant subdomain) get a `TENANT_NOT_FOUND` 404.
pub async fn resolve_tenant(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let host = req
        .headers()
        .get(HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .or_else(|| req.uri().authority().map(|a| a.to_string()))
        .ok_or_else(ApiError::tenant_not_found)?;
    let slug =
        slug_from_host(&host, &state.config.base_domain).ok_or_else(ApiError::tenant_not_found)?;
    let tenant = state
        .store
        .find_active_tenant(&slug)
        .await
        .map_err(|e| ApiError::internal(&e))?
        .ok_or_else(ApiError::tenant_not_found)?;
    req.extensions_mut().insert(tenant);
    Ok(next.run(req).await)
}

#[cfg(test)]
mod tests {
    use super::slug_from_host as slug;

    #[test]
    fn extracts_the_single_label_before_the_base_domain() {
        assert_eq!(
            slug("sapsa.localhost:3000", "localhost").as_deref(),
            Some("sapsa")
        );
        assert_eq!(
            slug("sapsa.vantegrate.com", "vantegrate.com").as_deref(),
            Some("sapsa")
        );
        assert_eq!(
            slug("SAPSA.Vantegrate.com.", "vantegrate.com").as_deref(),
            Some("sapsa")
        );
        assert_eq!(
            slug("acme-2.vantegrate.com:443", "vantegrate.com").as_deref(),
            Some("acme-2")
        );
    }

    #[test]
    fn rejects_hosts_without_exactly_one_valid_tenant_label() {
        for host in [
            "vantegrate.com",
            "localhost:3000",
            "127.0.0.1:3000",
            "a.b.vantegrate.com",
            "sapsa.evil.com",
            "evilvantegrate.com",
            "xsapsa.vantegrate.com.evil.com",
            "-bad.vantegrate.com",
            "bad_.vantegrate.com",
            ".vantegrate.com",
            "",
        ] {
            assert_eq!(slug(host, "vantegrate.com"), None, "{host}");
        }
    }
}
