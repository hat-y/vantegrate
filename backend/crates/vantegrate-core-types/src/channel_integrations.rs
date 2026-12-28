//! Channel integrations (T69, S39, ADR-0001 D53): `/api/v1/admin/integrations/channels`.
//! Credentials are write-only: no DTO here can carry a stored value back to a client.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

use crate::groups::present;

/// The channels a line can serve (mirrors the CHECK of migration 0027 and the chat channels).
pub const CHANNELS: [&str; 4] = ["Whatsapp", "Instagram", "TikTok", "Web"];

/// Who answers the customers of a line.
pub const RESPONDERS: [&str; 2] = ["assistant", "people"];

/// A line of a channel: one WhatsApp `phone_number_id`, or one web chat.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChannelLineDto {
    pub id: String,
    /// `Whatsapp`, `Instagram`, `TikTok` or `Web`.
    pub channel: String,
    /// `meta_cloud` or `web`.
    pub provider: String,
    /// The provider's id of the line (Meta `phone_number_id`). For `web`, the public channel key
    /// the server made: it goes in the snippet and is not a secret. Immutable.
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
    /// The colour of a web chat, `#rrggbb` in lower case; `null` = the platform's.
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(rename = "accentColor")]
    pub accent_color: Option<String>,
    /// `pending` (not connected or not proven yet), `working` or `rejected` (Meta refused the key).
    /// A web chat works while it is on and has an authorized site.
    pub state: String,
    /// The line is on and its connection got no answer from Meta: it may already receive.
    #[serde(rename = "connectionUnconfirmed")]
    pub connection_unconfirmed: bool,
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
    /// One entry per line, in the order of `lines`.
    pub figures: Vec<ChannelFiguresDto>,
}

/// What happened on one line. It holds counts and a time only: no name and no text.
///
/// A customer message counts for the line it arrived through; one with no line of its own (stored
/// before lines were recorded) counts for the line of its chat today. Messages and chats that were
/// deleted do not count. The month is the Buenos Aires calendar month, the one of the other
/// summaries (every company uses that time zone).
///
/// * `lastCustomerMessageAt`: the newest customer message of the line, of any time.
/// * `conversationsThisMonth`: chats in which a customer message of the month counts for the line.
///   A chat that used two numbers counts once on each, never twice on one.
/// * The other three split those chats, by the answers since the first of those messages (an
///   answer whose delivery failed is not one): `answeredByPerson` when a person answered,
///   `answeredByAssistant` when only the assistant (or an automatic reply) did, and `unanswered`
///   when nobody did. There is one chat per customer, so an answer counts whichever number it left
///   from: a chat answered from another number is not waiting on this one.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChannelFiguresDto {
    #[serde(rename = "lineId")]
    pub line_id: String,
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(rename = "lastCustomerMessageAt")]
    pub last_customer_message_at: Option<String>,
    #[serde(rename = "conversationsThisMonth")]
    pub conversations_this_month: u32,
    #[serde(rename = "answeredByAssistant")]
    pub answered_by_assistant: u32,
    #[serde(rename = "answeredByPerson")]
    pub answered_by_person: u32,
    pub unanswered: u32,
}

/// One customer message of a line.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChannelMessageDto {
    pub id: String,
    #[serde(rename = "conversationId")]
    pub conversation_id: String,
    /// The name of the chat in the console, else the customer's number.
    pub sender: String,
    /// The first 200 characters.
    pub text: String,
    pub at: String,
    /// `assistant` or `person`: who sent the first answer after it, from whichever number; `null`
    /// while there is none.
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(rename = "answeredBy")]
    pub answered_by: Option<String>,
}

/// `GET .../lines/{id}/messages?limit=` (1-50, default 20): newest first.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChannelMessagesDto {
    pub messages: Vec<ChannelMessageDto>,
}

/// `POST /api/v1/admin/integrations/channels/lines` body. A `Web` line takes `channel` and
/// `displayName` only.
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
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(default, rename = "accountId", deserialize_with = "present")]
    pub account_id: Option<Option<String>>,
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(
        default,
        rename = "accessTokenCredential",
        deserialize_with = "present"
    )]
    pub access_token_credential: Option<Option<String>>,
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(default, rename = "appSecretCredential", deserialize_with = "present")]
    pub app_secret_credential: Option<Option<String>>,
    #[serde(default)]
    pub responder: Option<String>,
    /// Web chat lines only; `null` goes back to the platform's colour.
    #[typeshare(serialized_as = "Option<Option<String>>")]
    #[serde(default, rename = "accentColor", deserialize_with = "present")]
    pub accent_color: Option<Option<String>>,
}

/// Most hosts one web chat line may appear on.
pub const MAX_CHANNEL_SITES: usize = 20;

/// `PUT .../lines/{id}/sites` body: the whole list. Bare host names (no scheme, port, path or
/// wildcard); an international name goes in its punycode form (`xn--`).
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ReplaceChannelSitesRequest {
    #[serde(default)]
    pub sites: Vec<String>,
}

/// `GET` and `PUT .../lines/{id}/sites`: the hosts, lower case and sorted, and the line they belong
/// to (its `state` follows from them).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChannelSitesDto {
    pub sites: Vec<String>,
    pub line: ChannelLineDto,
}

/// `PUT .../credentials/{kind}` body: `{ "value": "<the credential>" }`. Not `Debug`.
#[typeshare]
#[derive(Clone, Default, Deserialize)]
pub struct PutChannelCredentialRequest {
    #[serde(default)]
    pub value: String,
}

/// Why a step of an operation with Meta did not pass. A screen must have a text for each.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChannelStepReason {
    KeyMissing,
    CredentialUnreadable,
    KeyRejected,
    NoAccount,
    NumberNotInAccount,
    NotSubscribed,
    NoPublicAddress,
    NoAppSecret,
    NotOurs,
    Refused,
    Unavailable,
    /// No answer to a change and reading it back did not show it.
    Unconfirmed,
}

/// One step of an operation with Meta.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChannelStepDto {
    /// `key`, `number`, `subscription`, `address`, `firstMessage` or `line`.
    pub step: String,
    /// `ok`, `failed` or `pending` (not reached, or not happened yet).
    pub result: String,
    #[typeshare(serialized_as = "Option<Option<ChannelStepReason>>")]
    pub reason: Option<ChannelStepReason>,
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
