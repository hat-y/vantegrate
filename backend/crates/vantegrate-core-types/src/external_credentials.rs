//! External credentials (S12 of vantios-knowledge): the secrets a CLIENT brings for services the
//! platform calls on its behalf, kept per tenant, encrypted at rest and write-only (like Salesforce's
//! Named/External Credentials). OpenRouter is the first provider: with one stored, EVERY AI call of
//! that tenant (VantiOS, chat summaries, the assistant runtime) uses it instead of the platform's
//! `CHAT_OPENROUTER_KEY`. Not a VantiOS setting: its grant is not part of `VANTIOS_TOOLS` nor tied to
//! a module licence.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// The grant that lists, sets, replaces and removes the tenant's external credentials
/// (`tool.external-credentials:execute`). A normal grant: setup managers get it from the seed
/// ([`CREDENTIAL_TOOLS`]), migration 0065 gives it to every set that already holds `setup:manage`,
/// and Permission sets assign or remove it. The one place the name is written (SQL aside).
pub const TOOL_EXTERNAL_CREDENTIALS: &str = "external-credentials";

/// Tool grants of this area that setup managers get from the seed.
pub const CREDENTIAL_TOOLS: [&str; 1] = [TOOL_EXTERNAL_CREDENTIALS];

/// OpenRouter: the LLM, transcription and embeddings provider.
pub const PROVIDER_OPENROUTER: &str = "openrouter";

/// Providers that can hold a credential (mirrors the CHECK of migration 0065), in display order.
pub const EXTERNAL_PROVIDERS: [&str; 1] = [PROVIDER_OPENROUTER];

/// Name shown for a provider when the administrator gave the credential none.
pub fn default_label(provider: &str) -> &'static str {
    match provider {
        PROVIDER_OPENROUTER => "OpenRouter",
        _ => "",
    }
}

/// One provider's credential of the tenant. The secret is never part of it: only its last four
/// characters and when OpenRouter (or the provider) last accepted it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCredentialDto {
    /// `openrouter`.
    pub provider: String,
    /// Name the administrator gave it (default: the provider's name).
    pub label: String,
    /// `false`: the tenant has none and the platform's credential is used.
    pub configured: bool,
    pub last4: Option<String>,
    /// RFC 3339 UTC instant the provider accepted the secret.
    pub validated_at: Option<String>,
    /// RFC 3339 UTC instant of the last change.
    pub updated_at: Option<String>,
}

/// `GET /api/v1/admin/external-credentials`: one entry per supported provider.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCredentialsDto {
    pub credentials: Vec<ExternalCredentialDto>,
}

/// `PUT /api/v1/admin/external-credentials/{provider}`: the secret to store (printable ASCII, no
/// spaces) and an optional name.
#[typeshare]
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCredentialRequest {
    pub secret: String,
    pub label: Option<String>,
}

impl std::fmt::Debug for ExternalCredentialRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ExternalCredentialRequest")
            .field("secret", &"***")
            .field("label", &self.label)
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
}
