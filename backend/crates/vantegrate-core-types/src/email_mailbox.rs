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
    /// Direct IMAP reading of the client's own mailbox (odd/tasks/email-imap-reader.md); always
    /// present in answers. Optional only so a client that builds this type keeps compiling.
    pub imap: Option<EmailImapStatusDto>,
}

/// The IMAP reading of a mailbox: its configuration and how the last poll went. Never a secret:
/// `credential` is the KEY of a credential of Setup > Credenciales externas.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailImapStatusDto {
    pub enabled: bool,
    pub host: Option<String>,
    pub port: i32,
    pub folder: String,
    pub credential: Option<String>,
    /// RFC 3339 UTC instant of the last poll (successful or not).
    pub last_polled_at: Option<String>,
    /// A short, generic message about the last poll; absent when it went well.
    pub last_error: Option<String>,
}

/// `PUT /api/v1/admin/email-mailboxes/{id}/imap`: turns direct IMAP reading on or off. Reading
/// needs the mailbox's own address; the connection is TLS only. Starting it (or pointing it at
/// another server or folder) reads only the mail that arrives afterwards.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailImapUpdateRequest {
    pub enabled: bool,
    pub host: Option<String>,
    /// Defaults to 993.
    #[serde(default)]
    pub port: Option<i32>,
    /// Defaults to `INBOX`.
    #[serde(default)]
    pub folder: Option<String>,
    /// The `provider` key of a `basic` credential of Setup > Credenciales externas.
    pub credential: Option<String>,
}

/// `POST /api/v1/admin/email-mailboxes/{id}/imap/test`: the connection works (it connected, logged
/// in and opened the folder read-only).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailImapTestDto {
    pub ok: bool,
}

/// Default IMAP port: implicit TLS (IMAPS). There is no plaintext mode.
pub const IMAP_DEFAULT_PORT: i32 = 993;
/// Default folder read by the IMAP reader.
pub const IMAP_DEFAULT_FOLDER: &str = "INBOX";

/// `^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$`: an IMAP server's host name or IP (lowercase; mirrors
/// migration 0077). Labels are not empty and have at most 63 characters.
pub fn is_valid_imap_host(value: &str) -> bool {
    let bytes = value.as_bytes();
    let edge = |b: &u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    (1..=253).contains(&bytes.len())
        && bytes.first().is_some_and(edge)
        && bytes.last().is_some_and(edge)
        && bytes.iter().all(|b| edge(b) || *b == b'.' || *b == b'-')
        && value.split('.').all(|l| (1..=63).contains(&l.len()))
}

/// Whether an address is not a public internet one: loopback, private (RFC 1918), CGNAT, link-local
/// (cloud metadata included), unique-local, unspecified, multicast, broadcast, documentation,
/// benchmarking or reserved ranges, or an IPv4-mapped/compatible/NAT64 form of any of those. The
/// IMAP reader refuses to connect to one (SSRF), and an admin cannot configure one as a host.
pub fn is_internal_ip(ip: std::net::IpAddr) -> bool {
    use std::net::{IpAddr, Ipv4Addr};
    fn v4(a: Ipv4Addr) -> bool {
        let [o0, o1, o2, _] = a.octets();
        a.is_loopback()
            || a.is_private()
            || a.is_link_local()
            || a.is_unspecified()
            || a.is_multicast()
            || a.is_broadcast()
            || a.is_documentation()
            || o0 == 0 // 0.0.0.0/8 "this network"
            || (o0 == 100 && (64..=127).contains(&o1)) // CGNAT 100.64.0.0/10
            || (o0 == 192 && o1 == 0 && o2 == 0) // IETF protocol assignments
            || (o0 == 192 && o1 == 88 && o2 == 99) // deprecated 6to4 relay anycast
            || (o0 == 198 && (o1 == 18 || o1 == 19)) // benchmarking 198.18.0.0/15
            || o0 >= 240 // reserved
    }
    match ip {
        IpAddr::V4(a) => v4(a),
        IpAddr::V6(a) => {
            let s = a.segments();
            if let Some(mapped) = a.to_ipv4_mapped() {
                return v4(mapped);
            }
            // `::a.b.c.d` (deprecated IPv4-compatible) and NAT64 `64:ff9b::/96` embed an IPv4 address.
            let embedded = |hi: u16, lo: u16| {
                let [a0, a1] = hi.to_be_bytes();
                let [a2, a3] = lo.to_be_bytes();
                Ipv4Addr::new(a0, a1, a2, a3)
            };
            if s[..6].iter().all(|x| *x == 0) && v4(embedded(s[6], s[7])) {
                return true;
            }
            if s[0] == 0x64 && s[1] == 0xff9b && s[2..6].iter().all(|x| *x == 0) {
                return v4(embedded(s[6], s[7]));
            }
            a.is_loopback()
                || a.is_unspecified()
                || a.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // unique local fc00::/7
                || (s[0] & 0xffc0) == 0xfe80 // link-local fe80::/10
                || (s[0] & 0xffc0) == 0xfec0 // site-local fec0::/10 (deprecated)
                || (s[0] == 0x2001 && s[1] == 0x0db8) // documentation 2001:db8::/32
                || s[0] == 0x2002 // 6to4 2002::/16: embeds an IPv4 address, refused whole
                || (s[0] == 0x2001 && s[1] == 0) // Teredo 2001::/32, refused whole
                || (s[0] == 0x64 && s[1] == 0xff9b && s[2] == 1) // local-use NAT64 64:ff9b:1::/48
                || (s[0] == 0x100 && s[1..4].iter().all(|x| *x == 0)) // discard-only 100::/64
        }
    }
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
    fn an_imap_host_is_a_lowercase_name_or_ip_without_empty_labels() {
        for ok in ["imap.gmail.com", "127.0.0.1", "mail-1.example.test", "a"] {
            assert!(is_valid_imap_host(ok), "{ok:?}");
        }
        for bad in [
            "",
            "Imap.Gmail.com",
            "imap..gmail.com",
            ".imap.com",
            "imap.com.",
            "-imap.com",
            "imap.com/x",
            "imap.com:993",
            "im ap.com",
            "imap_x.com",
            &format!("{}.com", "a".repeat(64)),
        ] {
            assert!(!is_valid_imap_host(bad), "{bad:?}");
        }
    }

    #[test]
    fn the_classifier_refuses_every_non_public_range_and_accepts_public_addresses() {
        let internal = [
            "127.0.0.1",
            "127.255.255.254",
            "10.0.0.1",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "100.64.0.1",
            "100.127.255.255",
            "169.254.0.1",
            "169.254.169.254",
            "0.0.0.0",
            "0.1.2.3",
            "224.0.0.1",
            "239.255.255.255",
            "255.255.255.255",
            "192.0.2.1",
            "198.51.100.7",
            "203.0.113.9",
            "192.0.0.8",
            "198.18.0.1",
            "240.0.0.1",
            "::1",
            "::",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "febf::1",
            "fec0::1",
            "ff02::1",
            "2001:db8::1",
            "::ffff:127.0.0.1",
            "::ffff:10.1.2.3",
            "::ffff:169.254.169.254",
            "::ffff:100.64.0.1",
            "::127.0.0.1",
            "64:ff9b::a00:1",
        ];
        for ip in internal {
            assert!(is_internal_ip(ip.parse().unwrap()), "{ip} must be refused");
        }
        let public = [
            "8.8.8.8",
            "1.1.1.1",
            "172.15.255.255",
            "172.32.0.1",
            "100.63.255.255",
            "100.128.0.1",
            "169.253.1.1",
            "142.250.78.109",
            "2606:4700:4700::1111",
            "2a00:1450:4001::200e",
            "::ffff:8.8.8.8",
        ];
        for ip in public {
            assert!(!is_internal_ip(ip.parse().unwrap()), "{ip} is public");
        }
    }

    #[test]
    fn the_classifier_refuses_tunnel_and_special_purpose_prefixes_whole() {
        for ip in [
            "2002:7f00:1::",
            "2002:a9fe:a9fe::",
            "2002::1",
            "64:ff9b:1::7f00:1",
            "64:ff9b:1:ffff::1",
            "100::1",
            "2001::1",
            "2001:0:4136:e378:8000:63bf:3fff:fdd2",
            "192.88.99.1",
            "192.88.99.255",
        ] {
            assert!(is_internal_ip(ip.parse().unwrap()), "{ip} must be refused");
        }
        for ip in [
            "2001:1::1",
            "2001:4860:4860::8888",
            "100:0:0:1::1",
            "192.88.98.1",
            "192.88.100.1",
        ] {
            assert!(!is_internal_ip(ip.parse().unwrap()), "{ip} is public");
        }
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
