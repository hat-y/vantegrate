//! Email intake into Arconte (odd/tasks/email-intake.md, T3, S2-S4, S8-S11, S13): the inbound
//! webhook n8n posts and [`ingest`], the one function that decides what a mail becomes.
//!
//! **Transport.** `POST /api/v1/webhooks/inbound-email` is n8n's: it passes the provider gate
//! (bearer + HMAC over the raw body, [`ProviderAuth`]) and carries `{recipients, rawMessage}`: the
//! envelope recipients and the raw RFC 822 message in base64. n8n transports and nothing else: a
//! backend IMAP/OAuth reader (T7) calls [`ingest`] with the same two things, so the rules live here.
//! The route is outside the Host-based tenant resolution (the call is the platform's, not a
//! tenant's): the tenant comes from the recipient.
//!
//! **Who gets the mail.** Only the recipient decides, never the sender: a mailbox's own address, or
//! its alias `<local>+<tenant slug>.<key>@<domain>` in the platform's global inbox
//! (`EMAIL_INBOUND_ADDRESS`), both resolved by SECURITY DEFINER functions that return nothing but
//! the tenant and the mailbox. A recipient nobody owns is logged for the platform (the event and
//! the recipients' domains, never an address, a subject or a body) and shown to no tenant.
//!
//! **What it becomes**, in this order, each outcome listed in the mailbox's recent mail with its
//! reason: a Gmail/Outlook forwarding confirmation (`FORWARDING_CONFIRMATION`, with its code, even
//! with `EmailIntake` off: the client needs the code to turn forwarding on) -> the `arconte`
//! licence (`MODULE_NOT_LICENSED`) -> the `EmailIntake` feature (`EMAIL_INTAKE_DISABLED`, off by
//! default) -> its attachments, each judged like a manual upload ([`judge`]: PDF, JPG, PNG, WEBP,
//! by their bytes) under the mailbox's own limits, themselves under the platform ceilings; what is
//! not usable is discarded with its code, and a mail with nothing usable is
//! `NO_VALID_ATTACHMENTS`. Each usable attachment becomes an Arconte document through
//! [`store_document`] (source `email`, source reference `<mailbox id>:<message-id>:<index>`, so a
//! retry of the same mail creates nothing twice) with its reading queued.

use std::time::Instant;

use axum::Json;
use axum::Router;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::routing::post;
use base64::Engine;
use mail_parser::MessageParser;
use sha2::{Digest, Sha256};
use uuid::Uuid;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::chat::{ChatChannel, MessageSource, NewMessage as ChatNewMessage};
use vantegrate_core_store::email_mailboxes::{MailboxRow, NewMessage};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::chat::MAX_DISPLAY_NAME_CHARS;
use vantegrate_core_types::email_mailbox::{
    DISCARD_TOO_MANY_ATTACHMENTS, EmailDiscardedDto, INBOUND_EMAIL_BODY_LIMIT,
    InboundEmailDocumentDto, InboundEmailRequest, InboundEmailResponse,
    REASON_EMAIL_INTAKE_DISABLED, REASON_FORWARDING_CONFIRMATION, REASON_MODULE_NOT_LICENSED,
    REASON_NO_VALID_ATTACHMENTS, REASON_UNKNOWN_RECIPIENT, RESULT_CREATED, RESULT_IGNORED,
    is_valid_key, is_valid_tenant_slug, normalize_address,
};
use vantegrate_core_types::modules;

use crate::abuse_limit::Webhook;
use crate::app::AppState;
use crate::arconte_documents::{feature_on, load_settings};
use crate::arconte_intake::{FILE_TOO_LARGE, Origin, clean_name, judge, store_document};
use crate::auth::ClientIp;
use crate::email_console::console_text;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};
use crate::provider_auth::ProviderAuth;

/// Where n8n posts the raw mail.
pub const INBOUND_PATH: &str = "/api/v1/webhooks/inbound-email";
/// Largest raw RFC 822 message any transport hands to [`ingest`]: what the webhook's body limit
/// (base64) holds. The IMAP reader skips a mail above it without downloading it.
pub const MAX_RAW_MESSAGE_BYTES: usize = INBOUND_EMAIL_BODY_LIMIT / 4 * 3;
/// Source of the documents this intake creates.
pub const SOURCE: &str = "email";
/// Envelope recipients read from one call (a mail to more addresses is not a mailbox's mail).
const MAX_RECIPIENTS: usize = 50;
const MAX_SUBJECT_CHARS: usize = 300;
const MAX_FROM_CHARS: usize = 320;
/// `console_conversations.subscriber_id` is `VARCHAR(100)`.
const MAX_SUBSCRIBER_CHARS: usize = 100;
/// Characters of a body read for the Console; far above what a message keeps (it is cut there).
const MAX_BODY_CHARS: usize = 100_000;
/// Longest message-id kept as is in a source reference; longer ones are replaced by their hash.
const MAX_MESSAGE_ID_CHARS: usize = 300;

pub fn routes() -> Router<AppState> {
    Router::new().route(INBOUND_PATH, post(receive))
}

fn invalid(pointer: &str, detail: &str) -> ApiError {
    ApiError::validation(vec![FieldError {
        pointer: pointer.to_string(),
        detail: detail.to_string(),
    }])
}

/// `POST /api/v1/webhooks/inbound-email`: 202 with the documents created (or already there), the
/// attachments discarded and the reason a mail was ignored; 401 `PROVIDER_UNAUTHORIZED` for a call
/// the gate refuses (nothing is read or stored); 400 for a body that is not what n8n sends.
async fn receive(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    request: Request,
) -> Result<(StatusCode, Json<InboundEmailResponse>), ApiError> {
    // The bearer is refused before the body is read, so a flood without it costs nothing.
    let auth = match ProviderAuth::verify(
        request,
        &state.config.provider_gate,
        INBOUND_EMAIL_BODY_LIMIT,
    )
    .await
    {
        Ok(auth) => auth,
        Err(e) => {
            if e.status == StatusCode::UNAUTHORIZED {
                state
                    .abuse_limiter
                    .failure(Webhook::Email, ip, Instant::now())?;
            }
            return Err(e);
        }
    };
    state.abuse_limiter.accept_email(ip, Instant::now())?;
    let body: InboundEmailRequest = auth.json()?;
    if body.recipients.is_empty() || body.recipients.len() > MAX_RECIPIENTS {
        return Err(invalid(
            "/recipients",
            "Debe haber entre 1 y 50 destinatarios.",
        ));
    }
    let compact: String = body
        .raw_message
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    let raw = base64::engine::general_purpose::STANDARD
        .decode(compact)
        .map_err(|_| invalid("/rawMessage", "El mensaje no es base64 válido."))?;
    let outcome = ingest(&state, &body.recipients, &raw).await?;
    Ok((StatusCode::ACCEPTED, Json(outcome)))
}

// ---- The intake ----------------------------------------------------------------------------

/// What a mail becomes. The single entry point of every transport (the n8n webhook today, a
/// backend IMAP/OAuth reader later): `recipients` are the envelope addresses it was delivered to,
/// `raw` the RFC 822 message. Errors are the ones a transport should retry (storage or database
/// down, the Arconte reading not configured); everything about the mail itself is an `Ok` with its
/// reason.
pub async fn ingest(
    state: &AppState,
    recipients: &[String],
    raw: &[u8],
) -> Result<InboundEmailResponse, ApiError> {
    let targets = resolve_targets(state, recipients).await?;
    if targets.is_empty() {
        log_unknown_recipient(recipients);
        return Ok(ignored(REASON_UNKNOWN_RECIPIENT, Vec::new()));
    }
    let mail = ParsedMail::parse(raw);
    let mut documents = Vec::new();
    let mut discarded = Vec::new();
    let mut first_reason: Option<&'static str> = None;
    for (tenant, mailbox_id) in &targets {
        let outcome = deliver(state, tenant, *mailbox_id, &mail).await?;
        documents.extend(outcome.documents);
        discarded.extend(outcome.discarded);
        first_reason = first_reason.or(outcome.ignored);
    }
    let ignored_reason = if documents.is_empty() {
        Some(
            first_reason
                .unwrap_or(REASON_NO_VALID_ATTACHMENTS)
                .to_string(),
        )
    } else {
        None
    };
    Ok(InboundEmailResponse {
        documents,
        discarded,
        ignored_reason,
    })
}

fn ignored(reason: &str, discarded: Vec<EmailDiscardedDto>) -> InboundEmailResponse {
    InboundEmailResponse {
        documents: Vec::new(),
        discarded,
        ignored_reason: Some(reason.to_string()),
    }
}

struct Delivery {
    documents: Vec<InboundEmailDocumentDto>,
    discarded: Vec<EmailDiscardedDto>,
    ignored: Option<&'static str>,
}

impl Delivery {
    fn ignored(reason: &'static str, discarded: Vec<EmailDiscardedDto>) -> Self {
        Self {
            documents: Vec::new(),
            discarded,
            ignored: Some(reason),
        }
    }
}

/// One mailbox's handling of the mail: the decision, the documents and its line in the list.
async fn deliver(
    state: &AppState,
    tenant: &TenantContext,
    mailbox_id: Uuid,
    mail: &ParsedMail,
) -> Result<Delivery, ApiError> {
    let mut tx = begin(state, tenant).await?;
    let Some(mailbox) = tx
        .find_email_mailbox(mailbox_id)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Ok(Delivery::ignored(REASON_UNKNOWN_RECIPIENT, Vec::new()));
    };
    if let Some(confirmation) = &mail.confirmation {
        record(
            &mut tx,
            &mailbox,
            mail,
            Recorded::ignored(
                REASON_FORWARDING_CONFIRMATION,
                &[],
                confirmation.code.as_deref(),
            ),
        )
        .await?;
        commit(tx).await?;
        return Ok(Delivery::ignored(
            REASON_FORWARDING_CONFIRMATION,
            Vec::new(),
        ));
    }
    let licensed = tx
        .tenant_has_module(modules::ARCONTE)
        .await
        .map_err(|e| internal(&e))?;
    if !licensed {
        record(
            &mut tx,
            &mailbox,
            mail,
            Recorded::ignored(REASON_MODULE_NOT_LICENSED, &[], None),
        )
        .await?;
        commit(tx).await?;
        return Ok(Delivery::ignored(REASON_MODULE_NOT_LICENSED, Vec::new()));
    }
    let settings = load_settings(&mut tx).await?;
    if !feature_on(&settings.features, "EmailIntake") {
        record(
            &mut tx,
            &mailbox,
            mail,
            Recorded::ignored(REASON_EMAIL_INTAKE_DISABLED, &[], None),
        )
        .await?;
        commit(tx).await?;
        return Ok(Delivery::ignored(REASON_EMAIL_INTAKE_DISABLED, Vec::new()));
    }
    let limits = Limits {
        attachments: usize::try_from(mailbox.max_attachments).unwrap_or(0),
        bytes: usize::try_from(mailbox.max_attachment_bytes).unwrap_or(0),
    };
    let (accepted, discarded) = judge_attachments(&mail.attachments, &limits);
    if accepted.is_empty() {
        record(
            &mut tx,
            &mailbox,
            mail,
            Recorded::ignored(REASON_NO_VALID_ATTACHMENTS, &discarded, None),
        )
        .await?;
        commit(tx).await?;
        return Ok(Delivery::ignored(REASON_NO_VALID_ATTACHMENTS, discarded));
    }
    // Nothing would read the files otherwise: let the transport retry later.
    crate::arconte::reading_available(&state.outbound)?;
    if !state.storage.is_configured() {
        return Err(vantegrate_core_storage::StorageError::NotConfigured.into());
    }
    drop(tx);

    let mut documents = Vec::with_capacity(accepted.len());
    let mut document_ids = Vec::with_capacity(accepted.len());
    for file in &accepted {
        let reference = format!("{}:{}:{}", mailbox.id, mail.message_ref(), file.index);
        let id = create_document(state, tenant, file, &reference).await?;
        document_ids.push(id);
        documents.push(InboundEmailDocumentDto {
            document_id: id.to_string(),
            file_name: file.name.clone(),
            attachment_index: file.index,
        });
    }
    let mut tx = begin(state, tenant).await?;
    let created = i32::try_from(documents.len()).unwrap_or(i32::MAX);
    record(
        &mut tx,
        &mailbox,
        mail,
        Recorded {
            result: RESULT_CREATED,
            reason: None,
            documents_created: created,
            discarded: &discarded,
            confirmation_code: None,
        },
    )
    .await?;
    // Only a mail that brought a document reaches the Console (S2); the same transaction as its
    // line in the list, and idempotent per Message-ID, so a retry adds nothing.
    console_message(&mut tx, &mailbox, mail, &document_ids).await?;
    commit(tx).await?;
    Ok(Delivery {
        documents,
        discarded,
        ignored: None,
    })
}

/// The key of the sender's conversation in one mailbox: the mailbox and a hash of the lowercase
/// address (an address can be longer than the column; the address itself is the display name).
fn console_session_key(mailbox: Uuid, from: &str) -> String {
    let hash: String = Sha256::digest(from.as_bytes())
        .iter()
        .take(16)
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("{}:{hash}", mailbox.simple())
}

/// Writes the mail into the Console as one inbound message of the sender's `Email` conversation
/// and links the documents it created to that conversation. A blocked sender is not written.
async fn console_message(
    tx: &mut vantegrate_core_store::TenantTx,
    mailbox: &MailboxRow,
    mail: &ParsedMail,
    document_ids: &[Uuid],
) -> Result<(), ApiError> {
    if document_ids.is_empty() {
        return Ok(());
    }
    let key = console_session_key(mailbox.id, &mail.from);
    let channel = ChatChannel::Email;
    if tx
        .chat_contact_is_blocked(channel.as_str(), &key)
        .await
        .map_err(|e| internal(&e))?
    {
        return Ok(());
    }
    let now = chrono::Utc::now();
    let name: Option<String> = Some(mail.from.chars().take(MAX_DISPLAY_NAME_CHARS).collect())
        .filter(|n: &String| !n.is_empty());
    let address: Option<String> = Some(mail.from.chars().take(MAX_SUBSCRIBER_CHARS).collect())
        .filter(|n: &String| !n.is_empty());
    let (conversation, _) = tx
        .find_or_create_chat_conversation(channel, &key, address.as_deref(), name.as_deref(), now)
        .await
        .map_err(|e| internal(&e))?;
    let message = ChatNewMessage {
        text: console_text(&mail.subject, &mail.body),
        is_inbound: true,
        is_agent_message: false,
        is_human_message: false,
        display_name: None,
        sent_date: now,
        source: MessageSource::Channel,
    };
    let stored = tx
        .append_inbound_idempotent(conversation.id, &mail.message_ref(), &message)
        .await
        .map_err(|e| internal(&e))?;
    if matches!(stored, Some((_, true))) {
        tx.apply_chat_folder_rules(conversation.id)
            .await
            .map_err(|e| internal(&e))?;
    }
    tx.link_arconte_documents_to_conversation(document_ids, conversation.id)
        .await
        .map_err(|e| internal(&e))?;
    Ok(())
}

async fn commit(tx: vantegrate_core_store::TenantTx) -> Result<(), ApiError> {
    tx.commit().await.map_err(|e| internal(&e))
}

async fn existing_document(
    state: &AppState,
    tenant: &TenantContext,
    reference: &str,
) -> Result<Option<Uuid>, ApiError> {
    let mut tx = begin(state, tenant).await?;
    tx.find_arconte_document_by_reference(SOURCE, reference)
        .await
        .map_err(|e| internal(&e))
}

/// The document of an attachment: the one that already exists for this mail (a retry), or a new
/// one with its reading queued.
async fn create_document(
    state: &AppState,
    tenant: &TenantContext,
    file: &Accepted,
    reference: &str,
) -> Result<Uuid, ApiError> {
    if let Some(id) = existing_document(state, tenant, reference).await? {
        return Ok(id);
    }
    let origin = Origin {
        source: SOURCE,
        reference: Some(reference),
        conversation: None,
        created_by: None,
    };
    match store_document(
        &state.store,
        &state.storage,
        tenant,
        &file.name,
        file.content_type,
        &file.bytes,
        &origin,
    )
    .await
    {
        Ok(id) => Ok(id),
        // Two deliveries of the same mail at once: the other one won.
        Err(e) => match existing_document(state, tenant, reference).await? {
            Some(id) => Ok(id),
            None => {
                tracing::error!(event = "email.inbound.store_failed", error = %e);
                Err(ApiError::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    crate::error::code::INTERNAL_ERROR,
                    "No se pudo guardar el adjunto",
                ))
            }
        },
    }
}

/// The outcome to write on a mailbox's list.
struct Recorded<'a> {
    result: &'static str,
    reason: Option<&'a str>,
    documents_created: i32,
    discarded: &'a [EmailDiscardedDto],
    confirmation_code: Option<&'a str>,
}

impl<'a> Recorded<'a> {
    fn ignored(
        reason: &'a str,
        discarded: &'a [EmailDiscardedDto],
        confirmation_code: Option<&'a str>,
    ) -> Self {
        Self {
            result: RESULT_IGNORED,
            reason: Some(reason),
            documents_created: 0,
            discarded,
            confirmation_code,
        }
    }
}

async fn record(
    tx: &mut vantegrate_core_store::TenantTx,
    mailbox: &MailboxRow,
    mail: &ParsedMail,
    outcome: Recorded<'_>,
) -> Result<(), ApiError> {
    let discarded = serde_json::to_value(outcome.discarded).unwrap_or_default();
    tx.record_email_message(&NewMessage {
        mailbox_id: mailbox.id,
        message_id: &mail.message_ref(),
        from_address: &mail.from,
        subject: &mail.subject,
        result: outcome.result,
        reason: outcome.reason,
        documents_created: outcome.documents_created,
        discarded: &discarded,
        confirmation_code: outcome.confirmation_code,
    })
    .await
    .map_err(|e| internal(&e))
}

// ---- Recipients ----------------------------------------------------------------------------

/// The distinct (tenant, mailbox) pairs the recipients name. Never the sender.
async fn resolve_targets(
    state: &AppState,
    recipients: &[String],
) -> Result<Vec<(TenantContext, Uuid)>, ApiError> {
    let inbound = state.config.email_inbound_address.as_deref();
    let mut targets: Vec<(TenantContext, Uuid)> = Vec::new();
    for raw in recipients {
        let Some(address) = envelope_address(raw) else {
            continue;
        };
        let found = match inbound.and_then(|global| alias_parts(global, &address)) {
            Some((slug, key)) => state
                .store
                .resolve_email_mailbox_by_alias(&slug, &key)
                .await
                .map_err(|e| internal(&e))?,
            None if inbound.is_some_and(|g| is_inbox_form(g, &address)) => None,
            None => state
                .store
                .resolve_email_mailbox_by_address(&address)
                .await
                .map_err(|e| internal(&e))?,
        };
        let Some(found) = found else { continue };
        if targets.iter().any(|(_, id)| *id == found.mailbox_id) {
            continue;
        }
        let tenant = state
            .store
            .find_active_tenant(&found.tenant_slug)
            .await
            .map_err(|e| internal(&e))?;
        if let Some(tenant) = tenant {
            targets.push((tenant, found.mailbox_id));
        }
    }
    Ok(targets)
}

/// `(mailbox id, message-id)` of the source reference `<mailbox id>:<message-id>:<index>` of an
/// emailed document (the message-id may itself hold colons); `None` for any other shape.
pub(crate) fn parse_reference(reference: &str) -> Option<(Uuid, String)> {
    let (mailbox, rest) = reference.split_once(':')?;
    let (message, index) = rest.rsplit_once(':')?;
    index.parse::<u32>().ok()?;
    Some((Uuid::parse_str(mailbox).ok()?, message.to_string()))
}

/// `Name <a@b.c>` or `a@b.c` -> `a@b.c` lowercase; `None` when it is no plain address.
fn envelope_address(raw: &str) -> Option<String> {
    let inner = match (raw.rfind('<'), raw.rfind('>')) {
        (Some(open), Some(close)) if open < close => &raw[open + 1..close],
        _ => raw,
    };
    normalize_address(inner)
}

/// `(tenant slug, key)` of an alias of the global inbox: `<local>+<slug>.<key>@<domain>`.
fn alias_parts(global: &str, address: &str) -> Option<(String, String)> {
    let (g_local, g_domain) = global.split_once('@')?;
    let (local, domain) = address.split_once('@')?;
    if domain != g_domain {
        return None;
    }
    let tag = local.strip_prefix(g_local)?.strip_prefix('+')?;
    let (slug, key) = tag.split_once('.')?;
    (is_valid_key(key) && is_valid_tenant_slug(slug)).then(|| (slug.to_string(), key.to_string()))
}

/// The global inbox itself or one of its `+tag` forms: never somebody's own address.
fn is_inbox_form(global: &str, address: &str) -> bool {
    let (Some((g_local, g_domain)), Some((local, domain))) =
        (global.split_once('@'), address.split_once('@'))
    else {
        return false;
    };
    domain == g_domain && local.split('+').next() == Some(g_local)
}

/// S11: for the platform's team only. No address, subject or body: the event, how many recipients
/// and their domains.
fn log_unknown_recipient(recipients: &[String]) {
    let mut domains: Vec<String> = recipients
        .iter()
        .filter_map(|r| envelope_address(r))
        .filter_map(|a| a.split_once('@').map(|(_, d)| d.to_string()))
        .map(|d| d.chars().filter(|c| !c.is_control()).take(100).collect())
        .collect();
    domains.sort();
    domains.dedup();
    domains.truncate(5);
    tracing::warn!(
        event = "email.inbound.unknown_recipient",
        recipients = recipients.len(),
        domains = ?domains,
    );
}

// ---- The mail ------------------------------------------------------------------------------

struct Attachment {
    index: i32,
    name: Option<String>,
    bytes: Vec<u8>,
}

struct Confirmation {
    code: Option<String>,
}

/// What the intake reads of a raw message, owned (nothing borrows the raw bytes).
struct ParsedMail {
    message_id: Option<String>,
    raw_hash: String,
    from: String,
    subject: String,
    /// The readable body as plain text (`text/plain`, else the HTML converted), uncleaned.
    body: String,
    confirmation: Option<Confirmation>,
    attachments: Vec<Attachment>,
}

fn cut(text: &str, max: usize) -> String {
    text.chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect::<String>()
        .trim()
        .to_string()
}

impl ParsedMail {
    fn parse(raw: &[u8]) -> Self {
        let raw_hash: String = Sha256::digest(raw)
            .iter()
            .take(16)
            .map(|b| format!("{b:02x}"))
            .collect();
        let Some(message) = MessageParser::new().parse(raw) else {
            return Self {
                message_id: None,
                raw_hash,
                from: String::new(),
                subject: String::new(),
                body: String::new(),
                confirmation: None,
                attachments: Vec::new(),
            };
        };
        let from = message
            .from()
            .and_then(|list| list.first())
            .and_then(|m| m.address().map(str::to_lowercase))
            .unwrap_or_default();
        let subject = message.subject().unwrap_or_default().to_string();
        let full_body: String = crate::email_console::mail_body_text(&message)
            .chars()
            .take(MAX_BODY_CHARS)
            .collect();
        let head: String = full_body.chars().take(4000).collect();
        let confirmation = forwarding_confirmation(&from, &subject, &head);
        let attachments = if confirmation.is_some() {
            Vec::new()
        } else {
            message
                .attachments()
                .enumerate()
                .map(|(i, part)| Attachment {
                    index: i32::try_from(i).unwrap_or(i32::MAX),
                    name: part.attachment_name().map(str::to_string),
                    bytes: part.decoded().into_owned(),
                })
                .collect()
        };
        Self {
            message_id: message
                .message_id()
                .map(|m| m.trim().to_string())
                .filter(|m| !m.is_empty()),
            raw_hash,
            from: cut(&from, MAX_FROM_CHARS),
            subject: cut(&subject, MAX_SUBJECT_CHARS),
            body: full_body,
            confirmation,
            attachments,
        }
    }

    /// The message-id that identifies the mail in a mailbox: its `Message-ID`, or a hash of the
    /// bytes when it has none (so a retry is still the same mail).
    fn message_ref(&self) -> String {
        match &self.message_id {
            Some(id) if id.chars().count() <= MAX_MESSAGE_ID_CHARS => id.clone(),
            _ => format!("h-{}", self.raw_hash),
        }
    }
}

const CONFIRMATION_SENDERS: [&str; 9] = [
    "google.com",
    "gmail.com",
    "microsoft.com",
    "outlook.com",
    "office.com",
    "office365.com",
    "microsoftonline.com",
    "live.com",
    "hotmail.com",
];
const CONFIRMATION_SUBJECTS: [&str; 6] = [
    "forwarding confirmation",
    "forwarding verification",
    "confirmación de reenvío",
    "confirmacion de reenvio",
    "verificación de reenvío",
    "verificacion de reenvio",
];
const CODE_LABELS: [&str; 6] = [
    "confirmation code",
    "verification code",
    "código de confirmación",
    "codigo de confirmacion",
    "código de verificación",
    "codigo de verificacion",
];

/// S10: the confirmation Gmail or Outlook sends to a forwarding target. `Some` when it comes from
/// one of their domains and its subject says so; the code is the number after its label in the
/// body, or the `(#123456)` of the subject.
fn forwarding_confirmation(from: &str, subject: &str, body: &str) -> Option<Confirmation> {
    let domain = from.rsplit_once('@')?.1;
    let from_provider = CONFIRMATION_SENDERS
        .iter()
        .any(|d| domain == *d || domain.ends_with(&format!(".{d}")));
    let subject_lower = subject.to_lowercase();
    if !from_provider
        || !CONFIRMATION_SUBJECTS
            .iter()
            .any(|s| subject_lower.contains(s))
    {
        return None;
    }
    let body_lower = body.to_lowercase();
    let from_body = CODE_LABELS.iter().find_map(|label| {
        let after = &body_lower[body_lower.find(label)? + label.len()..];
        number_within(after, 40)
    });
    let code = from_body.or_else(|| {
        let after = &subject_lower[subject_lower.find('#')? + 1..];
        number_within(after, 1)
    });
    Some(Confirmation { code })
}

/// The first run of 4 to 10 digits that starts within `window` characters of `text`.
fn number_within(text: &str, window: usize) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len().min(window + 10) {
        if chars[i].is_ascii_digit() {
            let run: String = chars[i..]
                .iter()
                .take_while(|c| c.is_ascii_digit())
                .collect();
            if i <= window && (4..=10).contains(&run.len()) {
                return Some(run);
            }
            i += run.len();
        } else {
            i += 1;
        }
    }
    None
}

// ---- Attachments ---------------------------------------------------------------------------

struct Limits {
    attachments: usize,
    bytes: usize,
}

struct Accepted {
    index: i32,
    name: String,
    content_type: &'static str,
    bytes: Vec<u8>,
}

fn extension(content_type: &str) -> &'static str {
    match content_type {
        "application/pdf" => "pdf",
        "image/png" => "png",
        "image/webp" => "webp",
        _ => "jpg",
    }
}

/// Judges every attachment like a manual upload (type from its bytes, Arconte's size limit), then
/// the mailbox's own size limit, then its count limit (usable files only, in order). What is not
/// taken is discarded with its code and position.
fn judge_attachments(
    attachments: &[Attachment],
    limits: &Limits,
) -> (Vec<Accepted>, Vec<EmailDiscardedDto>) {
    let mut accepted: Vec<Accepted> = Vec::new();
    let mut discarded = Vec::new();
    for a in attachments {
        let name = a.name.as_deref().map(clean_name).unwrap_or_default();
        let discard = |code: &str| EmailDiscardedDto {
            code: code.to_string(),
            attachment_index: a.index,
        };
        match judge(&name, &a.bytes) {
            Err((code, _)) => discarded.push(discard(code)),
            Ok(_) if a.bytes.len() > limits.bytes => discarded.push(discard(FILE_TOO_LARGE)),
            Ok(_) if accepted.len() >= limits.attachments => {
                discarded.push(discard(DISCARD_TOO_MANY_ATTACHMENTS));
            }
            Ok(content_type) => {
                let name = if name.is_empty() || name == "archivo" {
                    format!("adjunto-{}.{}", a.index + 1, extension(content_type))
                } else {
                    name
                };
                accepted.push(Accepted {
                    index: a.index,
                    name,
                    content_type,
                    bytes: a.bytes.clone(),
                });
            }
        }
    }
    (accepted, discarded)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GLOBAL: &str = "intake@mail.example.test";

    #[test]
    fn an_alias_names_its_tenant_and_key_and_nothing_else_does() {
        let parts = |a: &str| alias_parts(GLOBAL, a);
        assert_eq!(
            parts("intake+acme.facturas@mail.example.test"),
            Some(("acme".into(), "facturas".into()))
        );
        assert_eq!(
            parts("intake+acme-2.compras-b@mail.example.test"),
            Some(("acme-2".into(), "compras-b".into()))
        );
        // A tenant slug may be up to 63 characters (the mailbox key stays at 31).
        let long = format!("a{}z", "b-".repeat(30));
        assert_eq!(long.len(), 62);
        assert_eq!(
            parts(&format!("intake+{long}.facturas@mail.example.test")),
            Some((long.clone(), "facturas".into()))
        );
        let longest = "s".repeat(63);
        assert_eq!(
            parts(&format!("intake+{longest}.k@mail.example.test")),
            Some((longest, "k".into()))
        );
        assert_eq!(
            parts(&format!("intake+{}.k@mail.example.test", "s".repeat(64))),
            None
        );
        assert_eq!(parts("intake+-acme.k@mail.example.test"), None);
        assert_eq!(parts("intake+acme-.k@mail.example.test"), None);
        for no in [
            "intake@mail.example.test",
            "intake+acme@mail.example.test",
            "intake+acme.@mail.example.test",
            "intake+.facturas@mail.example.test",
            "intake+acme.fac.turas@mail.example.test",
            "other+acme.facturas@mail.example.test",
            "intake+acme.facturas@other.example.test",
            "intakeX+acme.facturas@mail.example.test",
        ] {
            assert_eq!(parts(no), None, "{no}");
        }
        assert!(is_inbox_form(GLOBAL, "intake+whatever@mail.example.test"));
        assert!(is_inbox_form(GLOBAL, "intake@mail.example.test"));
        assert!(!is_inbox_form(GLOBAL, "intake@other.example.test"));
        assert!(!is_inbox_form(GLOBAL, "x@mail.example.test"));
    }

    #[test]
    fn a_reference_names_its_mailbox_and_message_and_nothing_else_does() {
        let mailbox = Uuid::now_v7();
        assert_eq!(
            parse_reference(&format!("{mailbox}:abc@mail.test:2")),
            Some((mailbox, "abc@mail.test".into()))
        );
        assert_eq!(
            parse_reference(&format!("{mailbox}:a:b:c:0")),
            Some((mailbox, "a:b:c".into()))
        );
        for no in [
            "",
            "x",
            "nope:abc:0",
            &format!("{mailbox}:abc"),
            &format!("{mailbox}:abc:x"),
        ] {
            assert_eq!(parse_reference(no), None, "{no}");
        }
    }

    #[test]
    fn the_envelope_address_is_the_plain_lowercase_one() {
        assert_eq!(
            envelope_address("Facturas <Facturas@Clientes.Example.test>").as_deref(),
            Some("facturas@clientes.example.test")
        );
        assert_eq!(envelope_address("no es un mail"), None);
    }

    #[test]
    fn gmail_and_outlook_confirmations_carry_their_code() {
        let gmail = forwarding_confirmation(
            "forwarding-noreply@google.com",
            "(#123456) Gmail Forwarding Confirmation - Receive Mail from a@b.test",
            "a@b.test has requested to automatically forward mail to you. Confirmation code: 123456",
        )
        .unwrap();
        assert_eq!(gmail.code.as_deref(), Some("123456"));
        let spanish = forwarding_confirmation(
            "forwarding-noreply@google.com",
            "Confirmación de reenvío de Gmail: recibir correo",
            "Código de confirmación: 654321",
        )
        .unwrap();
        assert_eq!(spanish.code.as_deref(), Some("654321"));
        let subject_only = forwarding_confirmation(
            "no-reply@accountprotection.microsoft.com",
            "(#987654) Forwarding verification",
            "Nothing to see",
        )
        .unwrap();
        assert_eq!(subject_only.code.as_deref(), Some("987654"));
        let no_code = forwarding_confirmation(
            "forwarding-noreply@google.com",
            "Gmail Forwarding Confirmation",
            "Open the link",
        )
        .unwrap();
        assert_eq!(no_code.code, None);
    }

    #[test]
    fn an_invoice_is_not_a_confirmation_whoever_sends_it() {
        assert!(
            forwarding_confirmation(
                "proveedor@ferreteria.test",
                "Factura",
                "Confirmation code: 123456"
            )
            .is_none()
        );
        assert!(
            forwarding_confirmation(
                "attacker@evil.test",
                "Gmail Forwarding Confirmation",
                "Confirmation code: 123456"
            )
            .is_none()
        );
        assert!(
            forwarding_confirmation("noreply@google.com", "Your invoice", "Confirmation code: 1")
                .is_none()
        );
    }

    #[test]
    fn a_code_is_four_to_ten_digits_near_its_label() {
        assert_eq!(
            number_within(": 123456 gracias", 40).as_deref(),
            Some("123456")
        );
        assert_eq!(number_within(" 12 ", 40), None);
        assert_eq!(number_within(&format!("{}1234", " ".repeat(60)), 40), None);
    }

    fn attachment(index: i32, name: &str, bytes: &[u8]) -> Attachment {
        Attachment {
            index,
            name: Some(name.to_string()),
            bytes: bytes.to_vec(),
        }
    }

    #[test]
    fn attachments_are_judged_then_limited_in_order() {
        let pdf = |tag: &str| format!("%PDF-1.4\n% {tag}\n").into_bytes();
        let list = vec![
            attachment(0, "a.zip", b"PK\x03\x04"),
            attachment(1, "big.pdf", &[pdf("x"), vec![b' '; 5000]].concat()),
            attachment(2, "uno.pdf", &pdf("1")),
            attachment(3, "dos.pdf", &pdf("2")),
            attachment(4, "tres.pdf", &pdf("3")),
        ];
        let (ok, no) = judge_attachments(
            &list,
            &Limits {
                attachments: 2,
                bytes: 4096,
            },
        );
        assert_eq!(
            ok.iter()
                .map(|a| (a.index, a.name.as_str()))
                .collect::<Vec<_>>(),
            [(2, "uno.pdf"), (3, "dos.pdf")]
        );
        assert_eq!(
            no.iter()
                .map(|d| (d.code.as_str(), d.attachment_index))
                .collect::<Vec<_>>(),
            [
                ("ARCONTE_FILE_TYPE_NOT_SUPPORTED", 0),
                ("ARCONTE_FILE_TOO_LARGE", 1),
                ("EMAIL_TOO_MANY_ATTACHMENTS", 4)
            ]
        );
    }

    #[test]
    fn a_nameless_attachment_gets_a_name_from_its_type() {
        let list = vec![Attachment {
            index: 0,
            name: None,
            bytes: b"%PDF-1.4\n".to_vec(),
        }];
        let (ok, _) = judge_attachments(
            &list,
            &Limits {
                attachments: 3,
                bytes: 4096,
            },
        );
        assert_eq!(ok[0].name, "adjunto-1.pdf");
    }

    #[test]
    fn a_mail_without_message_id_is_identified_by_its_bytes() {
        let raw = b"From: a@b.test\r\nSubject: x\r\n\r\nhola";
        let a = ParsedMail::parse(raw);
        let b = ParsedMail::parse(raw);
        assert!(a.message_id.is_none());
        assert_eq!(a.message_ref(), b.message_ref());
        assert!(a.message_ref().starts_with("h-"));
    }

    #[test]
    fn a_mail_is_parsed_into_owned_parts() {
        let raw = b"From: Prov <P@Ferreteria.test>\r\nSubject: Factura\r\nMessage-ID: <m1@x.test>\r\n\
MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"B\"\r\n\r\n\
--B\r\nContent-Type: text/plain\r\n\r\nhola\r\n\
--B\r\nContent-Type: application/pdf; name=\"f.pdf\"\r\nContent-Disposition: attachment; filename=\"f.pdf\"\r\n\
Content-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n--B--\r\n";
        let m = ParsedMail::parse(raw);
        assert_eq!(m.from, "p@ferreteria.test");
        assert_eq!(m.subject, "Factura");
        assert_eq!(m.message_ref(), "m1@x.test");
        assert_eq!(m.attachments.len(), 1);
        assert_eq!(m.attachments[0].name.as_deref(), Some("f.pdf"));
        assert_eq!(m.attachments[0].bytes, b"%PDF-1.4\n");
    }
}
