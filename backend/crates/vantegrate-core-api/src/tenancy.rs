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
///
/// Accepted shape: `<label>.<base>[.][:<port>]` (one optional trailing dot, case-insensitive,
/// optional port of 1-5 digits). Everything else fails closed: an empty or non-numeric port,
/// more than one `:`, and bracketed IPv6 literals never resolve.
pub fn slug_from_host(host: &str, base_domain: &str) -> Option<String> {
    let host = host.trim().to_ascii_lowercase();
    if host.starts_with('[') {
        return None; // IPv6 literal (or an attempt to look like one)
    }
    let name = match host.split_once(':') {
        None => host.as_str(),
        Some((name, port))
            if (1..=5).contains(&port.len()) && port.bytes().all(|b| b.is_ascii_digit()) =>
        {
            name
        }
        Some(_) => return None,
    };
    let name = name.strip_suffix('.').unwrap_or(name);
    let slug = name.strip_suffix(base_domain)?.strip_suffix('.')?;
    is_valid_slug(slug).then(|| slug.to_string())
}

/// Slug named by the `domain` Caddy sends to its on-demand TLS `ask` endpoint: only
/// `<slug>.<base_domain>` qualifies (same rules as [`slug_from_host`]; Caddy sends the bare
/// host, but a port or one trailing dot is tolerated and changes nothing about the answer).
pub fn ask_domain_slug(domain: &str, base_domain: &str) -> Option<String> {
    slug_from_host(domain, base_domain)
}

/// Tenant slug of a request, from the `Host` header and/or the authority of an absolute-form
/// request target (`GET http://acme.localhost/ ...`, HTTP/2 `:authority`).
///
/// RFC 9112 says the target wins when both are present; we instead require them to name the
/// SAME tenant and fail closed otherwise, so a proxy and this server can never resolve
/// different tenants for one request. Ports and case may differ.
pub fn slug_from_request(
    host_header: Option<&str>,
    uri_authority: Option<&str>,
    base_domain: &str,
) -> Option<String> {
    match (host_header, uri_authority) {
        (Some(h), Some(a)) => {
            let from_host = slug_from_host(h, base_domain)?;
            (slug_from_host(a, base_domain)? == from_host).then_some(from_host)
        }
        (Some(only), None) | (None, Some(only)) => slug_from_host(only, base_domain),
        (None, None) => None,
    }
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
    // Repeated or non-UTF-8 Host headers are ambiguous: fail closed.
    let mut hosts = req.headers().get_all(HOST).iter();
    let host_header = match (hosts.next(), hosts.next()) {
        (None, _) => None,
        (Some(v), None) => Some(v.to_str().map_err(|_| ApiError::tenant_not_found())?),
        (Some(_), Some(_)) => return Err(ApiError::tenant_not_found()),
    };
    let authority = req.uri().authority().map(|a| a.as_str());
    let slug = slug_from_request(host_header, authority, &state.config.base_domain)
        .ok_or_else(ApiError::tenant_not_found)?;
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
    use super::{ask_domain_slug, slug_from_host as slug, slug_from_request};

    #[test]
    fn ask_domain_names_exactly_one_tenant_label_under_the_base_domain() {
        let ask = |d: &str| ask_domain_slug(d, "my.example.com");
        assert_eq!(ask("acme.my.example.com").as_deref(), Some("acme"));
        assert_eq!(ask("ACME.My.Example.com").as_deref(), Some("acme"));
        for no in [
            "my.example.com",      // apex
            "a.b.my.example.com",  // nested
            "acme.example.com",    // sibling zone
            "acme.my.example.org", // other domain
            "acme.my.example.com.evil.test",
            "xmy.example.com",
            "-acme.my.example.com",
            "",
            " ",
        ] {
            assert_eq!(ask(no), None, "{no:?}");
        }
    }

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
    fn accepts_the_fqdn_trailing_dot_before_the_port() {
        for host in [
            "acme.localhost.:3000",
            "ACME.localhost.:3000",
            "acme.localhost.",
        ] {
            assert_eq!(slug(host, "localhost").as_deref(), Some("acme"), "{host}");
        }
    }

    #[test]
    fn malformed_ports_never_resolve() {
        for host in [
            "acme.localhost:",
            "acme.localhost:abc",
            "acme.localhost:80:80",
            "acme.localhost:123456",
            "acme.localhost:-1",
            "acme.localhost:+80",
            "acme.localhost.:",
            "acme.localhost..:3000",
            "acme.localhost: 80",
        ] {
            assert_eq!(slug(host, "localhost"), None, "{host}");
        }
    }

    #[test]
    fn bracketed_ipv6_hosts_never_resolve() {
        for host in [
            "[::1]",
            "[::1]:3000",
            "[acme.localhost]",
            "[acme.localhost]:3000",
            "[::acme.localhost]",
        ] {
            assert_eq!(slug(host, "localhost"), None, "{host}");
        }
    }

    #[test]
    fn host_header_and_absolute_form_authority_must_name_the_same_tenant() {
        let r = |h, a| slug_from_request(h, a, "localhost");
        // one source
        assert_eq!(
            r(Some("acme.localhost:3000"), None).as_deref(),
            Some("acme")
        );
        assert_eq!(r(None, Some("acme.localhost")).as_deref(), Some("acme"));
        assert_eq!(r(None, None), None);
        // both, same tenant (port/case may differ)
        assert_eq!(
            r(Some("acme.localhost"), Some("ACME.localhost:3000")).as_deref(),
            Some("acme")
        );
        // both, different or unresolvable: fail closed
        assert_eq!(r(Some("globex.localhost"), Some("acme.localhost")), None);
        assert_eq!(r(Some("acme.localhost"), Some("globex.localhost")), None);
        assert_eq!(r(Some("acme.localhost"), Some("localhost")), None);
        assert_eq!(r(Some("localhost"), Some("acme.localhost")), None);
        assert_eq!(r(Some("acme.localhost"), Some("[::1]:3000")), None);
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
