//! WhatsApp intake and automatic reply of Arconte (T11 of arconte-os, S4; port of the Salesforce
//! `ArconteWhatsAppHook` / `ArconteWhatsAppReply`).
//!
//! **Intake.** The Meta webhook stores an inbound `image` / `document` message like any other and,
//! when the tenant has the `arconte` licence and the `WhatsAppIntake` feature on, enqueues an
//! `arconte.whatsapp_media` job in the SAME transaction (so a stored message always has its job and
//! a Meta retry never enqueues twice). The job downloads the media with the Meta token of the line it
//! arrived on
//! ([`vantegrate_core_outbound::MetaCloudClient::download_media`]), judges the bytes like the manual
//! upload (PDF, JPG, PNG, WEBP, at most 4 MB; the type comes from the bytes), stores the file and
//! creates the document (`source = whatsapp`, `source_reference = <conversation id>:<message id>`,
//! `conversation_id`) with its reading job, all in one transaction ([`store_document`]). A job that
//! already created its document (same source reference) does nothing, so a retry is safe. A file
//! that cannot be used (too large, not a supported type, expired media) is answered with a short
//! text when `WhatsAppReply` is on; a transient Meta failure is retried by the runner.
//!
//! **Reply.** When the reading of a linked document finishes ([`reply_after_reading`], called by
//! the reading worker in its own transaction) and `WhatsAppReply` is on, a message from Arconte
//! (`source = arconte`, an agent message named "Arconte") is added to the conversation and queued in
//! the chat outbox, so the existing dispatcher sends it and the thread shows it like any other. It
//! is sent once per document (`reply_queued_at`), also when the document is read again, and it
//! never quotes the total: the reading is not verified yet.

use std::sync::Arc;

use chrono::Utc;
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_jobs::{JobContext, JobError, JobRunner};
use vantegrate_core_outbound::{MetaError, Outbound, Secret};
use vantegrate_core_storage::Storage;
use vantegrate_core_store::arconte_console::ArconteReplyContext;
use vantegrate_core_store::channel_integrations::CredentialsError;
use vantegrate_core_store::chat::{MessageSource, NewMessage};
use vantegrate_core_store::jobs::NewJob;
use vantegrate_core_store::secrets::SecretKeys;
use vantegrate_core_store::{Store, StoreError, TenantContext, TenantTx};
use vantegrate_core_types::arconte_documents::{UPLOAD_CONTENT_TYPES, UPLOAD_MAX_BYTES};
use vantegrate_core_types::modules;

use crate::arconte_documents::{feature_on, load_settings};
use crate::arconte_intake::{Origin, clean_name, judge, store_document};
use crate::chat_bot::flag_needs_human;
use crate::error::ApiError;
use crate::permission_sets::internal;

pub const MEDIA_QUEUE: &str = "arconte.whatsapp_media";
/// Runner attempts of a download (Meta down, timeouts) before the file is given up.
pub const MEDIA_MAX_ATTEMPTS: i32 = 5;
/// Name shown on Arconte's messages.
pub const SENDER_NAME: &str = "Arconte";
pub const SOURCE: &str = "whatsapp";

/// Said when a file cannot be read at all (too large, wrong type, expired).
pub const UNUSABLE_FILE_REPLY: &str = "No pudimos leer el archivo que mandaste. Enviá la factura como PDF o como foto más nítida (hasta 4 MB).";
/// Said when the reading failed: a person takes over.
pub const READ_FAILED_REPLY: &str =
    "No pudimos leer tu documento. Un integrante del equipo lo va a revisar.";

/// Told to the operators when a received file is given up for lack of its credential.
const FILE_NOT_FETCHED: &str =
    "No se pudo descargar un archivo recibido por WhatsApp. Revisá la credencial del canal.";
/// The same when the credential is not what failed.
const FILE_LOST: &str = "No se pudo descargar un archivo recibido por WhatsApp. Pedile al cliente que lo mande de nuevo.";

fn fetch_note(cause: &CredentialsError) -> &'static str {
    match cause {
        CredentialsError::Secrets(_) => FILE_NOT_FETCHED,
        CredentialsError::Store(_) => FILE_LOST,
    }
}

/// The media block of an inbound message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaRef {
    pub id: String,
    pub mime: Option<String>,
    pub file_name: Option<String>,
}

fn readable_mime(mime: Option<&str>) -> bool {
    mime.map(|m| {
        m.split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .to_lowercase()
    })
    .is_none_or(|m| UPLOAD_CONTENT_TYPES.contains(&m.as_str()))
}

/// Enqueues the intake of a stored inbound media message when the tenant takes documents by
/// WhatsApp; `false` when it does not (nothing is enqueued). Same transaction as the message.
pub(crate) async fn enqueue_media(
    tx: &mut TenantTx,
    conversation_id: Uuid,
    message_id: Uuid,
    line_id: Option<Uuid>,
    media: &MediaRef,
) -> Result<bool, ApiError> {
    if !readable_mime(media.mime.as_deref())
        || !tx
            .tenant_has_module(modules::ARCONTE)
            .await
            .map_err(|e| internal(&e))?
    {
        return Ok(false);
    }
    let settings = load_settings(tx).await?;
    if !feature_on(&settings.features, "WhatsAppIntake") {
        return Ok(false);
    }
    tx.enqueue_job(&NewJob {
        queue: MEDIA_QUEUE,
        payload: json!({
            "conversationId": conversation_id,
            "messageId": message_id,
            "lineId": line_id,
            "mediaId": media.id,
            "fileName": media.file_name,
        }),
        delay: std::time::Duration::ZERO,
        max_attempts: MEDIA_MAX_ATTEMPTS,
    })
    .await
    .map_err(|e| internal(&e))?;
    Ok(true)
}

/// Registers the intake handler; like the reading, only a server that can do the work claims it.
pub fn register(
    runner: JobRunner,
    outbound: Outbound,
    storage: Storage,
    keys: Option<Arc<SecretKeys>>,
) -> JobRunner {
    let Some(keys) = keys else {
        tracing::info!("arconte WhatsApp intake is off (needs the channel master key)");
        return runner;
    };
    if outbound.openrouter().is_err() || !storage.is_configured() {
        return runner;
    }
    runner.register(MEDIA_QUEUE, move |ctx| {
        let (outbound, storage, keys) = (outbound.clone(), storage.clone(), keys.clone());
        async move { handle(ctx, outbound, storage, keys).await }
    })
}

struct Job {
    conversation: Uuid,
    message: Uuid,
    /// Absent on jobs queued before lines had credentials.
    line: Option<Uuid>,
    media_id: String,
    file_name: Option<String>,
}

fn parse(payload: &Value) -> Option<Job> {
    let id = |k: &str| {
        payload
            .get(k)
            .and_then(Value::as_str)
            .and_then(|s| Uuid::parse_str(s).ok())
    };
    Some(Job {
        conversation: id("conversationId")?,
        message: id("messageId")?,
        line: id("lineId"),
        media_id: payload.get("mediaId")?.as_str()?.to_string(),
        file_name: payload
            .get("fileName")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

fn extension(content_type: &str) -> &'static str {
    match content_type {
        "application/pdf" => "pdf",
        "image/png" => "png",
        "image/webp" => "webp",
        _ => "jpg",
    }
}

async fn handle(
    ctx: JobContext,
    outbound: Outbound,
    storage: Storage,
    keys: Arc<SecretKeys>,
) -> Result<(), JobError> {
    let JobContext { store, tenant, job } = ctx;
    let Some(work) = parse(&job.payload) else {
        tracing::error!(event = "arconte.whatsapp.bad_job", job = %job.id);
        return Ok(());
    };
    let reference = format!("{}:{}", work.conversation, work.message);
    let mut tx = store.begin_tenant(&tenant).await?;
    if tx
        .find_arconte_document_by_reference(SOURCE, &reference)
        .await?
        .is_some()
    {
        return Ok(()); // a retry after the document was created
    }
    let lines = tx.list_channel_lines().await?;
    let named = lines
        .iter()
        .find(|l| Some(l.id) == work.line)
        .and_then(|l| l.access_token_credential.as_deref());
    let token = match tx.load_line_secret(&keys, named, "access_token").await {
        Ok(token) => token,
        Err(e) => {
            tracing::error!(event = "arconte.whatsapp.credentials", line = ?work.line,
                credential = named.unwrap_or("meta_cloud_access_token"), error = %e);
            // No more retries: the file is not coming, so a person has to see it on the chat.
            if job.attempts >= job.max_attempts {
                // A new transaction: a failed query leaves the other one unusable.
                drop(tx);
                let mut tx = store.begin_tenant(&tenant).await?;
                flag_needs_human(&mut tx, work.conversation, fetch_note(&e))
                    .await
                    .map_err(|_| JobError("the chat could not be flagged".into()))?;
                tx.commit().await?;
            }
            return Err(JobError(e.to_string()));
        }
    };
    drop(tx);
    let Some(token) = token else {
        tracing::warn!(event = "arconte.whatsapp.no_token", tenant = %tenant.slug());
        return Ok(());
    };
    let download = outbound
        .meta()
        .download_media(
            &work.media_id,
            &Secret::new(token.expose()),
            UPLOAD_MAX_BYTES,
        )
        .await;
    let file = match download {
        Ok(f) => f,
        Err(e @ MetaError::Retryable(_)) if job.attempts < job.max_attempts => {
            return Err(JobError(e.to_string()));
        }
        Err(e) => {
            tracing::warn!(event = "arconte.whatsapp.download_failed", error = %e);
            return unusable(&store, &tenant, work.conversation).await;
        }
    };
    let name = work
        .file_name
        .as_deref()
        .map(clean_name)
        .unwrap_or_default();
    let content_type = match judge(&name, &file.bytes) {
        Ok(t) => t,
        Err((code, _)) => {
            tracing::info!(event = "arconte.whatsapp.rejected", code);
            return unusable(&store, &tenant, work.conversation).await;
        }
    };
    let name = if name.is_empty() || name == "archivo" {
        format!(
            "whatsapp-{}.{}",
            &work.message.simple().to_string()[..8],
            extension(content_type)
        )
    } else {
        name
    };
    let origin = Origin {
        source: SOURCE,
        reference: Some(&reference),
        conversation: Some(work.conversation),
        created_by: None,
    };
    store_document(
        &store,
        &storage,
        &tenant,
        &name,
        content_type,
        &file.bytes,
        &origin,
    )
    .await
    .map(|_| ())
    .map_err(JobError)
}

/// Tells the sender the file could not be used (when the tenant replies by WhatsApp).
async fn unusable(
    store: &Store,
    tenant: &TenantContext,
    conversation: Uuid,
) -> Result<(), JobError> {
    let mut tx = store.begin_tenant(tenant).await?;
    let settings = tx.find_arconte_settings().await?;
    let features = settings.map_or_else(String::new, |s| s.features);
    if feature_on(&features, "WhatsAppReply") {
        queue_message(&mut tx, conversation, UNUSABLE_FILE_REPLY).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Adds Arconte's message to the conversation and queues it for delivery (same transaction).
pub(crate) async fn queue_message(
    tx: &mut TenantTx,
    conversation: Uuid,
    text: &str,
) -> Result<(), StoreError> {
    tx.append_chat_message_for_delivery(
        conversation,
        &NewMessage {
            text: text.to_string(),
            is_inbound: false,
            is_agent_message: true,
            is_human_message: false,
            display_name: Some(SENDER_NAME.to_string()),
            sent_date: Utc::now(),
            source: MessageSource::Arconte,
        },
    )
    .await?;
    Ok(())
}

/// "factura", "nota de crédito"... and whether it takes "la" (`true`) or "lo".
fn type_label(document_type: Option<&str>) -> (&'static str, bool) {
    match document_type {
        Some("Factura") => ("factura", true),
        Some("NotaCredito") => ("nota de crédito", true),
        Some("NotaDebito") => ("nota de débito", true),
        Some("Remito") => ("remito", false),
        Some("OrdenCompra") => ("orden de compra", true),
        Some("Recibo") => ("recibo", false),
        _ => ("documento", false),
    }
}

/// The text of the reply for a document: what was read of its name and supplier, never a total.
/// `Recibimos tu factura A 0004-00012345 de Distribuidora Pampa Norte S.R.L. La estamos revisando.`
pub(crate) fn reply_text(d: &ArconteReplyContext) -> String {
    if d.status == "error" || d.status == "processing" {
        return READ_FAILED_REPLY.to_string();
    }
    let (label, feminine) = type_label(d.document_type.as_deref());
    let mut name = format!("tu {label}");
    fn present(v: &Option<String>) -> Option<&str> {
        v.as_deref().map(str::trim).filter(|s| !s.is_empty())
    }
    if let (Some(_), Some(letter)) = (&d.document_type, present(&d.letter)) {
        name.push(' ');
        name.push_str(letter);
    }
    match (present(&d.point_of_sale), present(&d.document_number)) {
        (Some(pos), Some(number)) => name.push_str(&format!(" {pos}-{number}")),
        (None, Some(number)) => name.push_str(&format!(" {number}")),
        _ => {}
    }
    if let Some(supplier) = present(&d.supplier_name) {
        name.push_str(&format!(" de {supplier}"));
    }
    // A supplier like "S.R.L." already ends in a period.
    let stop = if name.ends_with('.') { "" } else { "." };
    let rest = if feminine {
        "La estamos revisando."
    } else {
        "Lo estamos revisando."
    };
    format!("Recibimos {name}{stop} {rest}")
}

/// After a reading (or its failure): the automatic reply of a document that arrived by WhatsApp,
/// when `WhatsAppReply` is on and it was not sent yet. Call it in the transaction that stored the
/// outcome.
pub(crate) async fn reply_after_reading(
    tx: &mut TenantTx,
    document: Uuid,
) -> Result<(), StoreError> {
    let features = tx
        .find_arconte_settings()
        .await?
        .map_or_else(String::new, |s| s.features);
    if !feature_on(&features, "WhatsAppReply") {
        return Ok(());
    }
    if let Some(context) = tx.claim_arconte_reply(document).await? {
        queue_message(tx, context.conversation_id, &reply_text(&context)).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn context(status: &str) -> ArconteReplyContext {
        ArconteReplyContext {
            conversation_id: Uuid::nil(),
            status: status.into(),
            document_type: Some("Factura".into()),
            letter: Some("A".into()),
            point_of_sale: Some("0004".into()),
            document_number: Some("00012345".into()),
            supplier_name: Some("Distribuidora Pampa Norte S.A".into()),
        }
    }

    #[test]
    fn the_reply_names_the_document_and_never_quotes_a_total() {
        assert_eq!(
            reply_text(&context("review")),
            "Recibimos tu factura A 0004-00012345 de Distribuidora Pampa Norte S.A. La estamos revisando."
        );
        assert_eq!(
            reply_text(&context("validated")),
            reply_text(&context("review"))
        );
    }

    #[test]
    fn a_supplier_ending_in_a_period_does_not_double_it() {
        let mut c = context("review");
        c.supplier_name = Some("Pampa S.R.L.".into());
        assert_eq!(
            reply_text(&c),
            "Recibimos tu factura A 0004-00012345 de Pampa S.R.L. La estamos revisando."
        );
    }

    #[test]
    fn what_could_not_be_read_is_left_out() {
        let c = ArconteReplyContext {
            document_type: None,
            letter: Some("A".into()),
            point_of_sale: None,
            document_number: None,
            supplier_name: None,
            ..context("review")
        };
        assert_eq!(
            reply_text(&c),
            "Recibimos tu documento. Lo estamos revisando."
        );
        let remito = ArconteReplyContext {
            document_type: Some("Remito".into()),
            letter: None,
            supplier_name: None,
            ..context("review")
        };
        assert_eq!(
            reply_text(&remito),
            "Recibimos tu remito 0004-00012345. Lo estamos revisando."
        );
    }

    #[test]
    fn a_file_not_fetched_blames_the_credential_only_when_it_is_the_cause() {
        use vantegrate_core_store::secrets::SecretsError;
        let secret = CredentialsError::Secrets(SecretsError::Open);
        assert!(fetch_note(&secret).contains("credencial"));
        let store = CredentialsError::Store(StoreError::InvalidEmail);
        assert!(!fetch_note(&store).contains("credencial"));
    }

    #[test]
    fn a_failed_reading_hands_over_to_a_person() {
        assert_eq!(reply_text(&context("error")), READ_FAILED_REPLY);
    }

    #[test]
    fn only_readable_types_are_taken_from_the_block() {
        assert!(readable_mime(None));
        assert!(readable_mime(Some("application/pdf")));
        assert!(readable_mime(Some("Image/JPEG; charset=x")));
        assert!(!readable_mime(Some("image/gif")));
        assert!(!readable_mime(Some("video/mp4")));
    }

    #[test]
    fn the_payload_needs_both_ids_and_the_media() {
        let id = Uuid::now_v7();
        let ok = json!({"conversationId": id, "messageId": id, "mediaId": "m1"});
        assert!(parse(&ok).is_some());
        assert!(parse(&json!({"conversationId": id, "mediaId": "m1"})).is_none());
        assert!(parse(&json!({"conversationId": "x", "messageId": id, "mediaId": "m1"})).is_none());
    }
}
