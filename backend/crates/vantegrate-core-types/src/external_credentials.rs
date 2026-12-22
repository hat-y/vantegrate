//! External credentials (S12 of vantios-knowledge + migration 0073): encrypted, write-only
//! credentials a tenant stores for external services (like Salesforce's Named/External Credentials).
//! `openrouter` is validated live against OpenRouter and consumed automatically by every AI call
//! of the tenant; custom keys (`erp_bravik`, `n8n_facturas`, ...) store Bearer, custom header, or
//! Basic secrets referenced solely by identifier so secrets never enter LLM prompts.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// The grant that lists, sets, replaces and removes the tenant's external credentials
/// (`tool.external-credentials:execute`).
pub const TOOL_EXTERNAL_CREDENTIALS: &str = "external-credentials";

/// Tool grants of this area that setup managers get from the seed.
pub const CREDENTIAL_TOOLS: [&str; 1] = [TOOL_EXTERNAL_CREDENTIALS];

/// OpenRouter: the LLM, transcription and embeddings provider.
pub const PROVIDER_OPENROUTER: &str = "openrouter";
pub const OPENROUTER_BASE_URL: &str = "https://openrouter.ai/api/v1";

/// Built-in providers with live validation.
pub const EXTERNAL_PROVIDERS: [&str; 1] = [PROVIDER_OPENROUTER];

pub const AUTH_TYPE_BEARER: &str = "bearer";
pub const AUTH_TYPE_HEADER: &str = "header";
pub const AUTH_TYPE_BASIC: &str = "basic";
pub const SUPPORTED_AUTH_TYPES: [&str; 3] = [AUTH_TYPE_BEARER, AUTH_TYPE_HEADER, AUTH_TYPE_BASIC];

/// Validates a credential identifier (`^[a-z0-9][a-z0-9_-]{0,47}$`, mirrors migration 0073).
pub fn is_valid_credential_key(value: &str) -> bool {
    let bytes = value.as_bytes();
    if !(1..=48).contains(&bytes.len()) {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_' || *b == b'-')
}

/// Prefix of the keys the channel integrations own (`meta_cloud_access_token`, ...): they are
/// written only through their channel route, which validates them.
pub const CHANNEL_MANAGED_KEY_PREFIX: &str = "meta_cloud_";

/// Whether `key` belongs to a channel integration and so is not managed by the generic endpoints.
pub fn is_channel_managed_key(key: &str) -> bool {
    key.starts_with(CHANNEL_MANAGED_KEY_PREFIX)
}

/// Validates a custom authentication header name (blocks hop-by-hop/cookie/host headers).
pub fn is_valid_header_name(value: &str) -> bool {
    if !(1..=64).contains(&value.len())
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return false;
    }
    !matches!(
        value.to_ascii_lowercase().as_str(),
        "host" | "content-length" | "transfer-encoding" | "connection" | "cookie"
    )
}

/// Name shown for a built-in provider when the administrator gave none.
pub fn default_label(provider: &str) -> &'static str {
    match provider {
        PROVIDER_OPENROUTER => "OpenRouter",
        _ => "",
    }
}

/// One stored external credential of the tenant. The secret is never part of it: only its last
/// four characters and metadata.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCredentialDto {
    /// Unique identifier (`openrouter`, `erp_bravik`, `n8n_facturas`, ...).
    pub provider: String,
    /// Human-readable display name.
    pub label: String,
    /// `true` for stored credentials; `false` on deletion response.
    pub configured: bool,
    /// `"bearer"`, `"header"`, or `"basic"`.
    pub auth_type: String,
    /// Present when `auth_type == "header"` (e.g. `"X-API-Key"`).
    pub header_name: Option<String>,
    /// Present when `auth_type == "basic"`.
    pub username: Option<String>,
    /// Optional base URL the credential belongs to.
    pub base_url: Option<String>,
    pub last4: Option<String>,
    /// RFC 3339 UTC instant the provider accepted the secret (built-in providers with live check).
    pub validated_at: Option<String>,
    /// RFC 3339 UTC instant of the last change.
    pub updated_at: Option<String>,
}

/// `GET /api/v1/admin/external-credentials`: stored credentials of the tenant.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCredentialsDto {
    pub credentials: Vec<ExternalCredentialDto>,
}

/// `PUT /api/v1/admin/external-credentials/{provider}`: write-only secret and optional metadata.
#[typeshare]
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCredentialRequest {
    pub secret: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub auth_type: Option<String>,
    #[serde(default)]
    pub header_name: Option<String>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
}

impl std::fmt::Debug for ExternalCredentialRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ExternalCredentialRequest")
            .field("secret", &"***")
            .field("label", &self.label)
            .field("auth_type", &self.auth_type)
            .field("header_name", &self.header_name)
            .field("username", &self.username)
            .field("base_url", &self.base_url)
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_grant_is_a_normal_tool_grant_outside_the_vantios_lists_and_the_request_never_prints_the_secret()
     {
        use crate::grants::{ResourceType, is_valid_resource_key, parse_permission};
        use crate::vantios::{VANTIOS_ACTION_TOOLS, VANTIOS_TOOLS};
        assert_eq!(TOOL_EXTERNAL_CREDENTIALS, "external-credentials");
        assert!(is_valid_resource_key(
            ResourceType::Tool,
            TOOL_EXTERNAL_CREDENTIALS
        ));
        let grant = parse_permission("tool.external-credentials:execute").unwrap();
        assert_eq!(grant.resource_key, TOOL_EXTERNAL_CREDENTIALS);
        assert!(CREDENTIAL_TOOLS.contains(&TOOL_EXTERNAL_CREDENTIALS));
        assert!(!VANTIOS_TOOLS.contains(&TOOL_EXTERNAL_CREDENTIALS));
        assert!(!VANTIOS_ACTION_TOOLS.contains(&TOOL_EXTERNAL_CREDENTIALS));
        let req: ExternalCredentialRequest =
            serde_json::from_value(serde_json::json!({"secret": "sk-or-v1-secret-value"})).unwrap();
        assert!(!format!("{req:?}").contains("secret-value"));
        assert_eq!(default_label(PROVIDER_OPENROUTER), "OpenRouter");
        assert_eq!(EXTERNAL_PROVIDERS, [PROVIDER_OPENROUTER]);
    }

    #[test]
    fn credential_keys_and_header_names_follow_safe_shapes() {
        for ok in [
            "openrouter",
            "erp_bravik",
            "n8n-facturas",
            "a",
            &"a".repeat(48),
        ] {
            assert!(is_valid_credential_key(ok), "{ok:?}");
        }
        for bad in [
            "",
            "OpenRouter",
            "_bad",
            "-bad",
            "has space",
            "a.b",
            &"a".repeat(49),
        ] {
            assert!(!is_valid_credential_key(bad), "{bad:?}");
        }
        for ok in ["X-API-Key", "X-Bravik-Token", "Api-Key"] {
            assert!(is_valid_header_name(ok), "{ok:?}");
        }
        for bad in ["", "Host", "Cookie", "Content-Length", "X Bad", "X:Bad"] {
            assert!(!is_valid_header_name(bad), "{bad:?}");
        }
    }
}
