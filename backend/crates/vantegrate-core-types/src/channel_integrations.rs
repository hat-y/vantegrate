//! Channel integrations (T69, S39, ADR-0001 D53): `/api/v1/admin/integrations/channels`.
//! Credentials are write-only: no DTO here can carry a stored value back to a client.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

use crate::groups::present;

/// The channels a line can serve (mirrors the CHECK of migration 0027 and the chat channels).
pub const CHANNELS: [&str; 4] = ["Whatsapp", "Instagram", "TikTok", "Web"];

/// Who answers the customers of a line.
pub const RESPONDERS: [&str; 2] = ["assistant", "people"];

/// A provider line (for Meta Cloud API: one WhatsApp `phone_number_id`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChannelLineDto {
    pub id: String,
    /// `Whatsapp`, `Instagram`, `TikTok` or `Web`.
    pub channel: String,
    /// `meta_cloud`.
    pub provider: String,
    /// The provider's id of the line (Meta `phone_number_id`). Immutable.
    #[serde(rename = "externalLineId")]
    pub external_line_id: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    #[serde(rename = "isActive")]
    pub is_active: bool,
    /// WhatsApp account (WABA) id.
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(rename = "accountId")]
    pub account_id: Option<String>,
    /// Key of the external credential used as access token; `null` = the company's.
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(rename = "accessTokenCredential")]
    pub access_token_credential: Option<String>,
    /// Key of the external credential used as app secret; `null` = the company's.
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(rename = "appSecretCredential")]
    pub app_secret_credential: Option<String>,
    /// `assistant` or `people` (the assistant does not answer: the chat waits for a person).
    pub responder: String,
    /// `pending` (not connected or not proven yet), `working` or `rejected` (Meta refused the key).
    pub state: String,
    /// The number customers see, as Meta reported it.
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(rename = "customerPhone")]
    pub customer_phone: Option<String>,
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(rename = "verifiedName")]
    pub verified_name: Option<String>,
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(rename = "connectedAt")]
    pub connected_at: Option<String>,
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(rename = "keyRejectedAt")]
    pub key_rejected_at: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

/// Whether one credential kind is stored. Never the value: only its last 4 characters.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChannelCredentialStatusDto {
    /// `access_token`, `app_secret` or `verify_token`.
    pub kind: String,
    pub configured: bool,
    /// Last 4 characters of the stored value; `null` when not configured.
    pub fingerprint: Option<String>,
    #[serde(rename = "updatedAt")]
    pub updated_at: Option<String>,
}

/// `GET /api/v1/admin/integrations/channels`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChannelIntegrationsDto {
    /// `false` when the server has no `CHANNEL_SECRETS_KEY`: lines can be managed but credentials
    /// cannot be stored or used (503 `INTEGRATIONS_NOT_CONFIGURED`).
    #[serde(rename = "encryptionEnabled")]
    pub encryption_enabled: bool,
    pub lines: Vec<ChannelLineDto>,
    /// One entry per kind, always all three, for the `meta_cloud` provider.
    pub credentials: Vec<ChannelCredentialStatusDto>,
}

/// `POST /api/v1/admin/integrations/channels/lines` body.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateChannelLineRequest {
    #[serde(default)]
    pub channel: String,
    #[serde(default, rename = "externalLineId")]
    pub external_line_id: String,
    #[serde(default, rename = "displayName")]
    pub display_name: String,
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(default, rename = "accountId")]
    pub account_id: Option<String>,
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(default, rename = "accessTokenCredential")]
    pub access_token_credential: Option<String>,
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(default, rename = "appSecretCredential")]
    pub app_secret_credential: Option<String>,
}

/// `PATCH .../lines/{id}` body: only these members can change. `null` clears the account id and
/// the credential references; an absent member leaves them.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateChannelLineRequest {
    #[serde(default, rename = "displayName")]
    pub display_name: Option<String>,
    #[serde(default, rename = "isActive")]
    pub is_active: Option<bool>,
    #[serde(default, rename = "accountId", deserialize_with = "present")]
    pub account_id: Option<Option<String>>,
    #[serde(
        default,
        rename = "accessTokenCredential",
        deserialize_with = "present"
    )]
    pub access_token_credential: Option<Option<String>>,
    #[serde(default, rename = "appSecretCredential", deserialize_with = "present")]
    pub app_secret_credential: Option<Option<String>>,
    #[serde(default)]
    pub responder: Option<String>,
}

/// `PUT .../credentials/{kind}` body: `{ "value": "<the credential>" }`. Not `Debug`.
#[typeshare]
#[derive(Clone, Default, Deserialize)]
pub struct PutChannelCredentialRequest {
    #[serde(default)]
    pub value: String,
}

/// One step of an operation with Meta.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChannelStepDto {
    /// `key`, `number`, `subscription`, `address`, `firstMessage` or `line`.
    pub step: String,
    /// `ok`, `failed` or `pending` (not reached, or not happened yet).
    pub result: String,
    /// `key_missing`, `credential_unreadable`, `key_rejected`, `no_account`,
    /// `number_not_in_account`, `not_subscribed`, `no_public_address`, `no_app_secret`,
    /// `not_ours`, `refused`, `unavailable` or `unconfirmed` (no answer to a change and reading
    /// it back did not show it).
    #[typeshare(serialized_as = "Option<Option<String>>")]
    pub reason: Option<String>,
}

/// `POST .../lines/{id}/connect`, `/test` and `/disconnect`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChannelOperationDto {
    pub steps: Vec<ChannelStepDto>,
    pub line: ChannelLineDto,
}

/// `POST .../lines/{id}/manual`: what to type in Meta's panel. The word is shown only here.
#[typeshare]
#[derive(Clone, Serialize)]
pub struct ChannelManualDto {
    pub address: String,
    #[serde(rename = "verifyToken")]
    pub verify_token: String,
    pub line: ChannelLineDto,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_status_dto_has_no_member_that_could_hold_a_value() {
        let status = ChannelCredentialStatusDto {
            kind: "access_token".into(),
            configured: true,
            fingerprint: Some("abcd".into()),
            updated_at: None,
        };
        let json = serde_json::to_value(&status).unwrap();
        let mut members: Vec<_> = json.as_object().unwrap().keys().cloned().collect();
        members.sort();
        assert_eq!(members, ["configured", "fingerprint", "kind", "updatedAt"]);
    }
}
