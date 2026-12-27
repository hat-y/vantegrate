//! Outbound dispatcher of the chat hub (T66, S36, S39, ADR-0001 D56): the only sender of bot and
//! operator replies. It drains the outbox of `chat_outbound_messages` (D52):
//!
//! 1. per tenant, in a tenant transaction, claim due rows (`FOR UPDATE SKIP LOCKED`, so any number
//!    of server instances can run it) and load what delivery needs (text, addresses, the tenant's
//!    Meta line and decrypted token); COMMIT: the claim is now visible to everyone and holds no
//!    transaction open while the network is used;
//! 2. deliver outside any transaction (the Meta call can take seconds);
//! 3. one short transaction per row records the outcome: `sent` with the wamid, `failed` (retry
//!    with capped exponential backoff) or `dead`.
//!
//! **Why its own loop and not the T38 job runner:** the outbox row already is the queue entry (it
//! has its own claim, lease, attempts, backoff and dead state, and the console shows them);
//! running it through `jobs` would need a second row per message with its own retry counters and
//! a way to keep the two in step. The loop copies the runner's shape (per tenant claims, shutdown
//! stops claiming and lets running deliveries finish within the drain) and is registered in
//! `background.rs`.
//!
//! Routing: `Whatsapp` -> Meta Cloud API from the line the reply was queued for (the outbox row's
//! `channel_line_id`; the conversation's for a row without one) with that line's access token (its own credential, else the tenant's); an
//! inactive line never sends through another one. A conversation with no recorded line uses the
//! tenant's line only when exactly one WhatsApp line is active. To the customer's original Meta number (`subscriber_id`, falling back to the normalized session key);
//! `Web` -> marked `sent` at once (the widget reads the history), `dead` when its web chat channel
//! is disconnected (nobody can read it; the retry route sends it once reconnected); anything else -> `dead`
//! (`channel not supported`). Missing integration, line or token -> `failed` with a clear
//! `last_error` and backoff (an admin can fix it; the row keeps retrying until `MAX_ATTEMPTS`).
//! A text over 4096 characters is split in bubbles sent one after another; the row keeps the LAST
//! wamid, and a retry after a later bubble failed resends the earlier ones (one outbox row per
//! bubble is out of scope).
//!
//! Delivery is at-least-once: a crash after Meta accepted a message and before `sent` is recorded
//! lets the lease expire and the message be sent again. Neither the token nor message text is
//! ever logged.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Utc};
use tokio::sync::watch;
use tokio::task::JoinSet;
use uuid::Uuid;
use vantegrate_core_outbound::{MetaError, Outbound, Secret, split_bubbles};
use vantegrate_core_store::channel_integrations::{ChannelLine, NoOnlyLine, only_whatsapp_line};
use vantegrate_core_store::chat_outbound::{ChatOutbound, DeliveryTarget, WINDOW_CLOSED_PREFIX};
use vantegrate_core_store::secrets::SecretKeys;
use vantegrate_core_store::{Store, StoreError, TenantContext, TenantTx};

/// Rows claimed per tenant per poll (they are delivered one after another).
pub const CLAIM_BATCH: i64 = 10;
/// Attempts of a retryable failure before the row is `dead`.
pub const MAX_ATTEMPTS: i32 = 5;
/// A `sending` row untouched for this long (its claimer died) is claimed again; longer than a
/// full batch of slow Meta calls.
pub const STALE_AFTER_SECS: i64 = 600;
const CONTACT_BLOCKED: &str = "contact is blocked";
const NO_INTEGRATIONS: &str = "channel integrations are not configured on this server";
const NO_LINE: &str = "no active WhatsApp line is configured";
const LINE_INACTIVE: &str = "the WhatsApp line of the conversation is not active";
const LINE_UNKNOWN: &str = "the conversation has no recorded WhatsApp line and several are active";
const BAD_CREDENTIALS: &str = "the stored Meta credentials cannot be opened";
const NO_TOKEN: &str = "no Meta access token is configured";
const WEB_DISCONNECTED: &str = "the web chat channel is disconnected";
const UNSUPPORTED_CHANNEL: &str = "channel not supported";
const MESSAGE_GONE: &str = "the message no longer exists";
const MESSAGE_EMPTY: &str = "the message is empty";
/// `last_error` of a 131047 refusal; starts with the code so the retry route recognizes it.
pub const WINDOW_CLOSED_ERROR: &str = "131047: outside the 24 h window";

#[derive(Debug, Clone)]
pub struct DispatchConfig {
    /// `CHAT_DISPATCH_ENABLED` (default true). Every instance of a deployment normally runs it;
    /// a test harness that shares one database between several servers turns it off on the ones
    /// that must not touch the outbox.
    pub enabled: bool,
    /// `CHAT_DISPATCH_POLL_MS`: sleep between polls when nothing was claimed (default 1000).
    pub poll_interval: Duration,
    /// `CHAT_DISPATCH_BACKOFF_BASE_MS`: first retry delay, doubling per attempt up to one hour
    /// (default 30000).
    pub backoff_base: Duration,
}

impl Default for DispatchConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            poll_interval: Duration::from_secs(1),
            backoff_base: Duration::from_secs(30),
        }
    }
}

/// What happened to one claimed row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Sent(Option<String>),
    /// Try again later (the text is the row's `last_error`).
    Retry(String),
    /// Never again.
    Dead(String),
}

/// What one message needs to reach Meta, or why it cannot.
type MetaAccess = Result<MetaLine, String>;

struct MetaLine {
    /// The access key the line names (`None`: the company's).
    credential: Option<String>,
    phone_number_id: String,
    token: Secret,
}

#[derive(Clone)]
pub struct Dispatcher {
    store: Store,
    outbound: Outbound,
    keys: Option<Arc<SecretKeys>>,
    cfg: DispatchConfig,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DispatchOutcome {
    Drained,
    DrainTimedOut,
}

impl Dispatcher {
    pub fn new(
        store: Store,
        outbound: Outbound,
        keys: Option<Arc<SecretKeys>>,
        cfg: DispatchConfig,
    ) -> Self {
        Self {
            store,
            outbound,
            keys,
            cfg,
        }
    }

    /// Runs until `shutdown` turns true, then lets running deliveries finish for at most `drain`.
    pub async fn run(
        self,
        mut shutdown: watch::Receiver<bool>,
        drain: Duration,
    ) -> DispatchOutcome {
        let mut work = Box::pin(self.work(shutdown.clone()));
        tokio::select! {
            () = &mut work => DispatchOutcome::Drained,
            () = async {
                let _ = shutdown.wait_for(|stop| *stop).await;
                tokio::time::sleep(drain).await;
            } => DispatchOutcome::DrainTimedOut,
        }
    }

    async fn work(&self, mut shutdown: watch::Receiver<bool>) {
        while !*shutdown.borrow() {
            if self.poll_once(&shutdown).await == 0 {
                tokio::select! {
                    () = tokio::time::sleep(self.cfg.poll_interval) => {}
                    _ = shutdown.changed() => {}
                }
            }
        }
        tracing::info!("chat dispatcher stopped");
    }

    /// One pass over the active tenants; returns how many rows were claimed.
    pub async fn poll_once(&self, shutdown: &watch::Receiver<bool>) -> usize {
        let tenants = match self.store.list_active_tenants().await {
            Ok(t) => t,
            Err(e) => {
                tracing::error!(error = %e, "chat dispatcher: listing tenants failed");
                return 0;
            }
        };
        let mut tasks: JoinSet<usize> = JoinSet::new();
        for tenant in tenants {
            if *shutdown.borrow() {
                break;
            }
            let this = self.clone();
            tasks.spawn(async move { this.drain_tenant(&tenant).await });
        }
        let mut claimed = 0;
        while let Some(done) = tasks.join_next().await {
            claimed += done.unwrap_or_else(|e| {
                tracing::error!(error = %e, "chat dispatcher: a tenant task failed");
                0
            });
        }
        claimed
    }

    /// Claim (committed), deliver, record, for one tenant. Returns the rows claimed.
    async fn drain_tenant(&self, tenant: &TenantContext) -> usize {
        // What Meta says about a key read in this claim is dated here.
        let claimed_at = Utc::now();
        let (rows, targets, access, blocked, unreachable) = match self.claim(tenant).await {
            Ok(c) => c,
            Err(e) => {
                tracing::error!(tenant = %tenant.slug(), error = %e, "chat dispatcher: claim failed");
                return 0;
            }
        };
        for row in &rows {
            let target = targets.iter().find(|t| t.message_id == row.message_id);
            let access = access.get(&row.message_id);
            let mut key_answer = None;
            let verdict = if target
                .is_some_and(|t| blocked.contains(&(row.channel.clone(), t.session_key.clone())))
            {
                Verdict::Dead(CONTACT_BLOCKED.into())
            } else if unreachable.contains(&row.message_id) {
                Verdict::Dead(WEB_DISCONNECTED.into())
            } else {
                self.deliver(row, target, access, &mut key_answer).await
            };
            if let Err(e) = self.record(tenant, row, &verdict).await {
                // The lease expires and the row is claimed again: nothing is lost.
                tracing::error!(tenant = %tenant.slug(), outbound = %row.id, error = %e,
                    "chat dispatcher: recording the outcome failed");
            }
            // After the outcome: a crash here must not send the message again.
            if let Some((credential, rejected)) = key_answer
                && let Err(e) = self
                    .record_key(tenant, credential.as_deref(), claimed_at, rejected)
                    .await
            {
                tracing::error!(tenant = %tenant.slug(), credential = ?credential, error = %e,
                    "chat dispatcher: recording the key state failed");
            }
        }
        rows.len()
    }

    async fn claim(
        &self,
        tenant: &TenantContext,
    ) -> Result<
        (
            Vec<ChatOutbound>,
            Vec<DeliveryTarget>,
            HashMap<Uuid, MetaAccess>,
            HashSet<(String, String)>,
            HashSet<Uuid>,
        ),
        StoreError,
    > {
        let mut tx = self.store.begin_tenant(tenant).await?;
        let rows = tx
            .claim_due_chat_outbound(Utc::now(), STALE_AFTER_SECS, MAX_ATTEMPTS, CLAIM_BATCH)
            .await?;
        let ids: Vec<Uuid> = rows.iter().map(|r| r.message_id).collect();
        let targets = if rows.is_empty() {
            Vec::new()
        } else {
            tx.chat_delivery_targets(&ids).await?
        };
        let sessions: Vec<String> = targets.iter().map(|t| t.session_key.clone()).collect();
        let blocked = tx
            .active_blocks_for_sessions(&sessions)
            .await?
            .into_iter()
            .collect();
        let mut unreachable = HashSet::new();
        for row in rows.iter().filter(|r| r.channel == "Web") {
            if tx.chat_web_line_is_off(row.conversation_id).await? {
                unreachable.insert(row.message_id);
            }
        }
        let mut access = HashMap::new();
        if rows.iter().any(|r| r.channel == "Whatsapp") {
            let lines = tx.list_channel_lines().await?;
            for t in &targets {
                let line = self.meta_access(&mut tx, &lines, t.channel_line_id).await?;
                access.insert(t.message_id, line);
            }
        }
        tx.commit().await?;
        Ok((rows, targets, access, blocked, unreachable))
    }

    async fn meta_access(
        &self,
        tx: &mut TenantTx,
        lines: &[ChannelLine],
        recorded: Option<Uuid>,
    ) -> Result<MetaAccess, StoreError> {
        let Some(keys) = &self.keys else {
            return Ok(Err(NO_INTEGRATIONS.into()));
        };
        let line = match recorded {
            Some(id) => match lines.iter().find(|l| l.id == id && l.sends_meta()) {
                Some(line) => line,
                None => return Ok(Err(LINE_INACTIVE.into())),
            },
            None => match only_whatsapp_line(lines) {
                Ok(line) => line,
                Err(NoOnlyLine::NoneActive) => return Ok(Err(NO_LINE.into())),
                Err(NoOnlyLine::SeveralActive) => return Ok(Err(LINE_UNKNOWN.into())),
            },
        };
        let named = line.access_token_credential.as_deref();
        Ok(
            match tx.load_line_secret(keys, named, "access_token").await {
                Ok(Some(token)) => Ok(MetaLine {
                    credential: line.access_token_credential.clone(),
                    phone_number_id: line.external_line_id.clone(),
                    token: Secret::new(token.expose()),
                }),
                Ok(None) => Err(NO_TOKEN.into()),
                Err(e) => {
                    tracing::error!(line = %line.id, credential = named.unwrap_or("meta_cloud_access_token"),
                    error = %e,
                    "chat dispatcher: opening the channel credentials failed");
                    Err(BAD_CREDENTIALS.into())
                }
            },
        )
    }

    /// Delivers one claimed row; no transaction is open.
    async fn deliver(
        &self,
        row: &ChatOutbound,
        target: Option<&DeliveryTarget>,
        access: Option<&MetaAccess>,
        key_answer: &mut Option<(Option<String>, bool)>,
    ) -> Verdict {
        match row.channel.as_str() {
            // The widget reads the history: stored is delivered.
            "Web" => Verdict::Sent(None),
            "Whatsapp" => self.send_whatsapp(target, access, key_answer).await,
            _ => Verdict::Dead(UNSUPPORTED_CHANNEL.into()),
        }
    }

    async fn send_whatsapp(
        &self,
        target: Option<&DeliveryTarget>,
        access: Option<&MetaAccess>,
        key_answer: &mut Option<(Option<String>, bool)>,
    ) -> Verdict {
        let (Some(target), Some(access)) = (target, access) else {
            return Verdict::Dead(MESSAGE_GONE.into());
        };
        let line = match access {
            Ok(line) => line,
            Err(reason) => return Verdict::Retry(reason.clone()),
        };
        // The customer's number as Meta first reported it; the session key is the normalized one.
        let to = target
            .subscriber_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&target.session_key);
        let bubbles = split_bubbles(&target.text);
        if bubbles.is_empty() {
            return Verdict::Dead(MESSAGE_EMPTY.into());
        }
        let mut wamid = None;
        for (index, bubble) in bubbles.iter().enumerate() {
            match self
                .outbound
                .meta()
                .send_text(&line.phone_number_id, to, bubble, &line.token)
                .await
            {
                Ok(id) => {
                    *key_answer = Some((line.credential.clone(), false));
                    wamid = Some(id);
                }
                Err(e) => {
                    if e.is_key_rejected() {
                        *key_answer = Some((line.credential.clone(), true));
                    }
                    if index > 0 {
                        tracing::warn!(
                            bubble = index + 1,
                            of = bubbles.len(),
                            "chat dispatcher: a later bubble failed after earlier ones were sent"
                        );
                    }
                    return failure(&e);
                }
            }
        }
        Verdict::Sent(wamid)
    }

    async fn record_key(
        &self,
        tenant: &TenantContext,
        credential: Option<&str>,
        at: DateTime<Utc>,
        rejected: bool,
    ) -> Result<(), StoreError> {
        let mut tx = self.store.begin_tenant(tenant).await?;
        tx.record_channel_key(credential, at, rejected).await?;
        tx.commit().await
    }

    async fn record(
        &self,
        tenant: &TenantContext,
        row: &ChatOutbound,
        verdict: &Verdict,
    ) -> Result<(), StoreError> {
        let now = Utc::now();
        let mut tx = self.store.begin_tenant(tenant).await?;
        let status = match verdict {
            Verdict::Sent(wamid) => tx
                .mark_chat_outbound_sent(row.id, wamid.as_deref(), now)
                .await?
                .then(|| "sent".to_string()),
            Verdict::Retry(error) => {
                tx.mark_chat_outbound_failed(
                    row.id,
                    error,
                    now,
                    MAX_ATTEMPTS,
                    self.cfg.backoff_base.as_secs_f64(),
                )
                .await?
            }
            // `attempts >= 1` after any claim: a limit of 1 makes the row dead at once.
            Verdict::Dead(error) => {
                tx.mark_chat_outbound_failed(row.id, error, now, 1, 0.0)
                    .await?
            }
        };
        tx.commit().await?;
        tracing::info!(tenant = %tenant.slug(), outbound = %row.id, channel = %row.channel,
            attempt = row.attempts, status = status.as_deref().unwrap_or("unchanged"),
            "chat outbound delivered");
        Ok(())
    }
}

/// What a reader of the message is told; the stored text stays for logs and the retry route.
pub(crate) fn delivery_error(stored: &str) -> &'static str {
    if stored.starts_with(WINDOW_CLOSED_PREFIX) {
        return "Pasaron más de 24 horas desde el último mensaje de la persona: tiene que volver a escribir.";
    }
    match stored {
        CONTACT_BLOCKED => "El contacto está bloqueado.",
        NO_LINE => "No hay una línea de WhatsApp activa.",
        LINE_INACTIVE => "La línea de WhatsApp de este chat está desactivada.",
        LINE_UNKNOWN => "No se sabe desde qué línea de WhatsApp responder: hay más de una activa.",
        NO_TOKEN | BAD_CREDENTIALS | NO_INTEGRATIONS => {
            "La integración de WhatsApp no está configurada."
        }
        WEB_DISCONNECTED => "El chat web está desconectado.",
        UNSUPPORTED_CHANNEL => "Este canal no admite envíos.",
        MESSAGE_GONE => "El mensaje ya no existe.",
        MESSAGE_EMPTY => "El mensaje está vacío.",
        _ => "No se pudo entregar el mensaje.",
    }
}

/// Meta's refusal as a verdict: 131047 is dead with the window reason, any other permanent error
/// is dead with its code and title, a retryable one is retried.
pub fn failure(error: &MetaError) -> Verdict {
    if error.is_window_closed() {
        debug_assert!(WINDOW_CLOSED_ERROR.starts_with(WINDOW_CLOSED_PREFIX));
        Verdict::Dead(WINDOW_CLOSED_ERROR.into())
    } else if error.is_retryable() {
        Verdict::Retry(error.to_string())
    } else {
        Verdict::Dead(error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stored_delivery_error_is_told_in_spanish() {
        const UNSET: &str = "La integración de WhatsApp no está configurada.";
        const FAILED: &str = "No se pudo entregar el mensaje.";
        for (stored, told) in [
            (
                WINDOW_CLOSED_ERROR,
                "Pasaron más de 24 horas desde el último mensaje de la persona: tiene que volver a escribir.",
            ),
            ("contact is blocked", "El contacto está bloqueado."),
            (
                "no active WhatsApp line is configured",
                "No hay una línea de WhatsApp activa.",
            ),
            ("no Meta access token is configured", UNSET),
            ("the stored Meta credentials cannot be opened", UNSET),
            (
                "channel integrations are not configured on this server",
                UNSET,
            ),
            ("channel not supported", "Este canal no admite envíos."),
            (
                "the web chat channel is disconnected",
                "El chat web está desconectado.",
            ),
            ("the message no longer exists", "El mensaje ya no existe."),
            ("the message is empty", "El mensaje está vacío."),
            ("Meta answered HTTP 500", FAILED),
            ("190: Invalid OAuth access token", FAILED),
        ] {
            assert_eq!(delivery_error(stored), told, "{stored}");
        }
    }

    #[test]
    fn meta_refusals_map_to_the_row_outcome() {
        let permanent = |code, title: &str| MetaError::Permanent {
            status: 400,
            code,
            title: title.into(),
        };
        assert_eq!(
            failure(&permanent(Some(131_047), "Re-engagement message")),
            Verdict::Dead("131047: outside the 24 h window".into())
        );
        assert_eq!(
            failure(&permanent(Some(190), "Invalid OAuth access token")),
            Verdict::Dead("190: Invalid OAuth access token".into())
        );
        assert_eq!(
            failure(&permanent(Some(131_026), "Message undeliverable")),
            Verdict::Dead("131026: Message undeliverable".into())
        );
        assert_eq!(
            failure(&MetaError::Retryable("Meta answered HTTP 500".into())),
            Verdict::Retry("Meta answered HTTP 500".into())
        );
    }
}
