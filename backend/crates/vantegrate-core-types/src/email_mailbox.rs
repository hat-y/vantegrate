//! Email intake (odd/tasks/email-intake.md, T3, migration 0076): the mailboxes of a tenant, the list
//! of the mail each one received and the inbound webhook n8n posts.
//!
//! A tenant has several mailboxes; each has a `purpose` (today only `arconte`: the attachments go
//! to Arconte), an optional own address (the client forwards its mail to the mailbox's alias) and
//! its own limits under the platform ceilings. `GET|POST /api/v1/admin/email-mailboxes`,
//! `GET|PUT|DELETE /api/v1/admin/email-mailboxes/{id}` and `GET .../{id}/messages` need the grant
//! `tool.email-mailbox:execute`; `POST /api/v1/webhooks/inbound-email` is n8n's (provider gate).

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

use crate::arconte_documents::UPLOAD_MAX_BYTES;

/// The grant that manages the tenant's mailboxes and reads their mail list
/// (`tool.email-mailbox:execute`).
pub const TOOL_EMAIL_MAILBOX: &str = "email-mailbox";

/// Tool grants of this area that setup managers get from the seed.
pub const EMAIL_TOOLS: [&str; 1] = [TOOL_EMAIL_MAILBOX];

/// The destination of a mailbox: Arconte reads its attachments. The list grows with new purposes.
pub const PURPOSE_ARCONTE: &str = "arconte";
pub const PURPOSES: [&str; 1] = [PURPOSE_ARCONTE];

/// Platform ceiling of the attachments taken from one mail.
pub const PLATFORM_MAX_ATTACHMENTS: i32 = 10;
/// Platform ceiling of one attachment's size: Arconte's upload limit.
pub const PLATFORM_MAX_ATTACHMENT_BYTES: i32 = UPLOAD_MAX_BYTES as i32;

/// Body limit of `POST /api/v1/webhooks/inbound-email`: the raw mail in base64 (10 files of 4 MiB
/// are about 54 MiB; real mail servers refuse mail over 25-35 MiB).
pub const INBOUND_EMAIL_BODY_LIMIT: usize = 48 * 1024 * 1024;

/// Result of a received mail: at least one Arconte document was created (or already existed).
pub const RESULT_CREATED: &str = "created";
/// Result of a received mail that created nothing; `reason` says why.
pub const RESULT_IGNORED: &str = "ignored";

pub const REASON_UNKNOWN_RECIPIENT: &str = "UNKNOWN_RECIPIENT";
pub const REASON_FORWARDING_CONFIRMATION: &str = "FORWARDING_CONFIRMATION";
pub const REASON_MODULE_NOT_LICENSED: &str = "MODULE_NOT_LICENSED";
pub const REASON_EMAIL_INTAKE_DISABLED: &str = "EMAIL_INTAKE_DISABLED";
pub const REASON_NO_VALID_ATTACHMENTS: &str = "NO_VALID_ATTACHMENTS";
/// Discard code of an attachment beyond the mailbox's limit.
pub const DISCARD_TOO_MANY_ATTACHMENTS: &str = "EMAIL_TOO_MANY_ATTACHMENTS";

/// `^[a-z0-9][a-z0-9-]{0,30}$`: the mailbox key, part of its alias (mirrors migration 0076).
pub fn is_valid_key(value: &str) -> bool {
    let bytes = value.as_bytes();
    if !(1..=31).contains(&bytes.len()) {
        return false;
    }
    let first = bytes[0];
    (first.is_ascii_lowercase() || first.is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

/// `^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`: a tenant slug, as `tenants.slug` allows it (up to 63
/// characters); the part of an alias before the mailbox key.
pub fn is_valid_tenant_slug(value: &str) -> bool {
    let bytes = value.as_bytes();
    let edge = |b: &u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    (1..=63).contains(&bytes.len())
        && bytes.first().is_some_and(edge)
        && bytes.last().is_some_and(edge)
        && bytes.iter().all(|b| edge(b) || *b == b'-')
}

/// Longest local part (before the `@`) of an address: RFC 5321, 64 octets.
pub const MAX_LOCAL_PART: usize = 64;

/// The lowercase form of an email address, or `None` when it is not a plain `local@domain`
/// (one `@`, no spaces, brackets, quotes or separators, a dotted domain; at most 254 characters).
pub fn normalize_address(raw: &str) -> Option<String> {
    let address = raw.trim().to_lowercase();
    if !(3..=254).contains(&address.len()) {
        return None;
    }
    let (local, domain) = address.split_once('@')?;
    let local_ok = (1..=64).contains(&local.len())
        && local
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._%+-'".contains(&b));
    let labels: Vec<&str> = domain.split('.').collect();
    let domain_ok = labels.len() >= 2
        && labels.iter().all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        });
    (local_ok && domain_ok).then_some(address)
}

/// One mailbox of the tenant. `alias_address` is its address in the platform's global inbox
/// (`<local>+<tenant slug>.<key>@<domain>`), read-only.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailMailboxDto {
    pub id: String,
    pub key: String,
    pub name: String,
    pub purpose: String,
    pub own_address: Option<String>,
    /// `None` when the platform has no global inbox configured.
    pub alias_address: Option<String>,
    pub max_attachments: i32,
    pub max_attachment_bytes: i32,
    pub platform_max_attachments: i32,
    pub platform_max_attachment_bytes: i32,
}

/// `GET /api/v1/admin/email-mailboxes`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailMailboxesDto {
    pub mailboxes: Vec<EmailMailboxDto>,
    pub platform_max_attachments: i32,
    pub platform_max_attachment_bytes: i32,
}

/// `POST /api/v1/admin/email-mailboxes`: the limits default to the platform ceilings.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailMailboxCreateRequest {
    pub key: String,
    pub name: String,
    pub purpose: String,
    #[serde(default)]
    pub own_address: Option<String>,
    #[serde(default)]
    pub max_attachments: Option<i32>,
    #[serde(default)]
    pub max_attachment_bytes: Option<i32>,
}

/// `PUT /api/v1/admin/email-mailboxes/{id}`: a full replacement of everything but the key; an
/// absent `ownAddress` clears it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailMailboxUpdateRequest {
    pub name: String,
    pub purpose: String,
    #[serde(default)]
    pub own_address: Option<String>,
    pub max_attachments: i32,
    pub max_attachment_bytes: i32,
}

/// An attachment that was not taken, and why (`ARCONTE_FILE_TYPE_NOT_SUPPORTED`,
/// `ARCONTE_FILE_TOO_LARGE`, `ARCONTE_FILE_EMPTY`, `EMAIL_TOO_MANY_ATTACHMENTS`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailDiscardedDto {
    pub code: String,
    pub attachment_index: i32,
}

/// One received mail of a mailbox, with its result. Never the body or the files.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailMessageDto {
    pub id: String,
    /// RFC 3339 UTC instant.
    pub received_at: String,
    pub message_id: String,
    pub from: String,
    pub subject: String,
    /// `created` or `ignored`.
    pub result: String,
    /// Why nothing was created (`ignored`), else absent.
    pub reason: Option<String>,
    pub documents_created: i32,
    pub discarded: Vec<EmailDiscardedDto>,
    /// The code of a Gmail/Outlook forwarding confirmation.
    pub confirmation_code: Option<String>,
}

/// `GET /api/v1/admin/email-mailboxes/{id}/messages`: newest first.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailMessagesDto {
    pub messages: Vec<EmailMessageDto>,
}

/// `POST /api/v1/webhooks/inbound-email`: what n8n transports.
#[typeshare]
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboundEmailRequest {
    /// The envelope recipients (the addresses the mail was delivered to).
    pub recipients: Vec<String>,
    /// The raw RFC 822 message, base64.
    pub raw_message: String,
}

impl std::fmt::Debug for InboundEmailRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Never the recipients or the message: they are other people's mail.
        f.debug_struct("InboundEmailRequest")
            .field("recipients", &self.recipients.len())
            .field("raw_message_chars", &self.raw_message.len())
            .finish()
    }
}

/// An Arconte document created (or already existing) from an attachment.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboundEmailDocumentDto {
    pub document_id: String,
    pub file_name: String,
    pub attachment_index: i32,
}

/// 202 answer of the inbound webhook.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboundEmailResponse {
    pub documents: Vec<InboundEmailDocumentDto>,
    pub discarded: Vec<EmailDiscardedDto>,
    /// Why nothing was created (`UNKNOWN_RECIPIENT`, `FORWARDING_CONFIRMATION`,
    /// `MODULE_NOT_LICENSED`, `EMAIL_INTAKE_DISABLED`, `NO_VALID_ATTACHMENTS`), else absent.
    pub ignored_reason: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::grants::parse_permission;

    #[test]
    fn the_grant_is_a_tool_execute_permission() {
        assert_eq!(TOOL_EMAIL_MAILBOX, "email-mailbox");
        assert!(parse_permission("tool.email-mailbox:execute").is_ok());
        assert!(EMAIL_TOOLS.contains(&TOOL_EMAIL_MAILBOX));
    }

    #[test]
    fn the_ceilings_are_arcontes_upload_limit_and_ten_files() {
        assert_eq!(PLATFORM_MAX_ATTACHMENTS, 10);
        assert_eq!(PLATFORM_MAX_ATTACHMENT_BYTES, 4 * 1024 * 1024);
    }

    #[test]
    fn keys_are_lowercase_labels_without_dots() {
        for ok in ["facturas", "a", "compras-2", "0abc"] {
            assert!(is_valid_key(ok), "{ok}");
        }
        for bad in [
            "",
            "Facturas",
            "con espacio",
            "a.b",
            "-a",
            "a_b",
            &"x".repeat(32),
        ] {
            assert!(!is_valid_key(bad), "{bad}");
        }
    }

    #[test]
    fn addresses_are_plain_and_lowercased() {
        assert_eq!(
            normalize_address(" Facturas@Clientes.Example.TEST ").as_deref(),
            Some("facturas@clientes.example.test")
        );
        assert_eq!(
            normalize_address("a+b.c@mail.example.test").as_deref(),
            Some("a+b.c@mail.example.test")
        );
        for bad in [
            "no-es-un-mail",
            "a@b",
            "a b@c.test",
            "<a@c.test>",
            "a@c.test, b@c.test",
            "a@@c.test",
            "@c.test",
            "a@-c.test",
            "a@c..test",
        ] {
            assert_eq!(normalize_address(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_inbound_request_debug_hides_the_mail() {
        let r = InboundEmailRequest {
            recipients: vec!["secreto@cliente.test".into()],
            raw_message: "Q29udGVuaWRv".into(),
        };
        let shown = format!("{r:?}");
        assert!(
            !shown.contains("secreto") && !shown.contains("Q29u"),
            "{shown}"
        );
    }
}
