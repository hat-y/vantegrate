//! Connecting a WhatsApp line with Meta (S29), under
//! `/api/v1/admin/integrations/channels/lines/{id}`. Every route needs what managing channels needs
//! ([`crate::channel_integrations`]) and `tool.external-credentials:execute`: each one uses or
//! creates a credential.
//!
//! | Route | Success | What it does |
//! |---|---|---|
//! | `POST connect` | 200 `{steps, line}` | key, number, subscription, address; stops at the first failure |
//! | `POST test` | 200 `{steps, line}` | the same checks, reading only, plus `firstMessage` |
//! | `POST disconnect` | 200 `{steps, line}` | line off, and the number's own address removed if it is ours |
//! | `POST manual` | 200 `{address, verifyToken, line}` | line on and a new verification word, shown once |
//!
//! Errors: 404 `CHANNEL_LINE_NOT_FOUND`, 400 for a line that is not WhatsApp's, 409
//! `CHANNEL_LINE_BUSY` while another operation holds the line, 409 `NO_PUBLIC_ADDRESS` (manual),
//! 503 `INTEGRATIONS_NOT_CONFIGURED`. A refusal of Meta is a step's reason code, never its text.
//!
//! No transaction is open during a call to Meta: the line is leased, and the operation runs in its
//! own task so a caller that goes away does not leave it half done.
//!
//! The line receives before Meta is told anything, so a lost answer or a process that dies never
//! leaves Meta sending to a line that is off. A change without an answer is read back: there, it is
//! done; otherwise it is `unconfirmed` and the line stays on, not `working`. Only a refusal puts
//! the line back as it was.

use std::future::Future;
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::post;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde_json::json;
use uuid::Uuid;
use vantegrate_core_auth::new_link_token;
use vantegrate_core_outbound::{MetaError, PhoneNumber, Secret};
use vantegrate_core_store::channel_integrations::{
    ChannelLine, CredentialsError, LineConnection, PROVIDER_META_CLOUD, external_key,
};
use vantegrate_core_store::secrets::SecretKeys;
use vantegrate_core_store::{TenantContext, TenantTx, new_id};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::channel_integrations::{
    ChannelManualDto, ChannelOperationDto, ChannelStepDto, ChannelStepReason as Reason,
};

use crate::app::AppState;
use crate::capability::recheck;
use crate::channel_integrations::{ChannelsAccess, SelliumChannels, not_found, render_line};
use crate::error::{ApiError, code};
use crate::external_credentials::{recheck_grant, require_grant};
use crate::hardening::CHANNEL_OPERATION_DEADLINE;
use crate::permission_sets::{begin, internal};

pub(crate) const LINE_BUSY: &str = "CHANNEL_LINE_BUSY";
const NO_PUBLIC_ADDRESS: &str = "NO_PUBLIC_ADDRESS";
/// Longest wait for one call to Meta, whatever `META_TIMEOUT_MS` says: an operation makes at most
/// eight, and all of them fit inside the request's deadline.
const CALL_LIMIT: Duration = Duration::from_secs(CHANNEL_OPERATION_DEADLINE.as_secs() / 9);

async fn bounded<T>(call: impl Future<Output = Result<T, MetaError>>) -> Result<T, MetaError> {
    tokio::time::timeout(CALL_LIMIT, call)
        .await
        .unwrap_or_else(|_| Err(MetaError::Retryable("Meta timed out".into())))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/lines/{id}/connect", post(connect))
        .route("/lines/{id}/test", post(test))
        .route("/lines/{id}/disconnect", post(disconnect))
        .route("/lines/{id}/manual", post(manual))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Operation {
    Connect,
    Test,
    Disconnect,
    Manual,
}

impl Operation {
    fn action(self) -> &'static str {
        match self {
            Self::Connect => "connect",
            Self::Test => "test",
            Self::Disconnect => "disconnect",
            Self::Manual => "manual_setup",
        }
    }

    fn steps(self) -> &'static [&'static str] {
        match self {
            Self::Connect => &["key", "number", "subscription", "address"],
            Self::Test => &["key", "number", "subscription", "address", "firstMessage"],
            Self::Disconnect => &["line", "address"],
            Self::Manual => &[],
        }
    }
}

/// Where Meta reaches this tenant; only an HTTPS address is one Meta accepts.
fn public_address(state: &AppState, tenant: &TenantContext) -> Option<String> {
    let base = state
        .config
        .public_web_url_template
        .replace("{slug}", tenant.slug());
    base.starts_with("https://")
        .then(|| format!("{base}/webhooks/meta/{}", tenant.slug()))
}

/// The lease of one operation on one line, and what it has found so far.
struct Held {
    state: AppState,
    tenant: TenantContext,
    actor: Uuid,
    kind: Operation,
    id: Uuid,
    lease: Uuid,
    /// The line as it was when the operation took it.
    line: ChannelLine,
    address: Option<String>,
    token: Result<Secret, Reason>,
    has_app_secret: bool,
    /// The verification word: the stored one (connect) or the new one (manual).
    word: Option<Secret>,
    /// When the key was read: what Meta says about it is dated then.
    read_at: DateTime<Utc>,
    steps: Vec<ChannelStepDto>,
    key_rejected: Option<bool>,
}

fn unreadable(e: CredentialsError) -> Result<Reason, ApiError> {
    match e {
        CredentialsError::Store(e) => Err(internal(&e)),
        CredentialsError::Secrets(e) => {
            tracing::error!(error = %e, "channel connection: a credential cannot be opened");
            Ok(Reason::CredentialUnreadable)
        }
    }
}

/// The tenant's verification word, created when it has none (`replace` always creates one).
async fn verification_word(
    tx: &mut TenantTx,
    keys: &SecretKeys,
    actor: Uuid,
    replace: bool,
) -> Result<Option<Secret>, ApiError> {
    let key = external_key(PROVIDER_META_CLOUD, "verify_token");
    let stored = match tx.load_external_credential(keys, &key).await {
        Ok(stored) => stored,
        // One that cannot be opened is replaced by a manual setup.
        Err(e) => {
            unreadable(e)?;
            if !replace {
                return Ok(None);
            }
            None
        }
    };
    if let Some(word) = stored.as_ref().filter(|_| !replace) {
        return Ok(Some(Secret::new(word.expose())));
    }
    let word = new_link_token();
    tx.put_channel_credential(keys, PROVIDER_META_CLOUD, "verify_token", &word, actor)
        .await
        .map_err(|e| ApiError::internal(&e))?;
    // Another line may be waiting for the word shown before to be typed in Meta's panel.
    if let Some(previous) = stored {
        tx.keep_previous_secret(keys, &key, previous.expose())
            .await
            .map_err(|e| ApiError::internal(&e))?;
    }
    Ok(Some(Secret::new(word)))
}

async fn take(
    state: AppState,
    tenant: TenantContext,
    actor: Uuid,
    kind: Operation,
    id: &str,
) -> Result<Held, ApiError> {
    let Some(keys) = state.config.channel_keys.clone() else {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            code::INTEGRATIONS_NOT_CONFIGURED,
            "Las integraciones de canales no están configuradas",
        ));
    };
    let id = Uuid::parse_str(id).map_err(|_| not_found())?;
    let address = public_address(&state, &tenant);
    let mut tx = begin(&state, &tenant).await?;
    recheck::<SelliumChannels>(&mut tx, actor).await?;
    recheck_grant(&mut tx, actor).await?;
    // Before the line's row, the order every writer of lines follows.
    tx.lock_channel_integrations()
        .await
        .map_err(|e| internal(&e))?;
    let line = tx
        .channel_line(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    if line.channel != "Whatsapp" || line.provider != PROVIDER_META_CLOUD {
        return Err(ApiError::validation(vec![FieldError {
            pointer: String::new(),
            detail: "Solo un canal de WhatsApp se conecta con Meta".into(),
        }]));
    }
    if kind == Operation::Manual && address.is_none() {
        return Err(ApiError::conflict(
            NO_PUBLIC_ADDRESS,
            "Todavía no hay una dirección pública segura para darle a Meta",
        ));
    }
    // Longer than every call to Meta an operation can make.
    let lease_for = CHANNEL_OPERATION_DEADLINE + Duration::from_secs(30);
    let lease = new_id();
    if !tx
        .claim_channel_line(id, lease, lease_for.as_secs_f64(), kind != Operation::Test)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::conflict(
            LINE_BUSY,
            "Ya hay una operación en curso para este canal",
        ));
    }
    let read_at = Utc::now();
    let named = line.access_token_credential.as_deref();
    let token = match tx.load_line_secret(&keys, named, "access_token").await {
        Ok(Some(token)) => Ok(Secret::new(token.expose())),
        Ok(None) => Err(Reason::KeyMissing),
        Err(e) => Err(unreadable(e)?),
    };
    let named = line.app_secret_credential.as_deref();
    let has_app_secret = match tx.load_line_secret(&keys, named, "app_secret").await {
        Ok(secret) => secret.is_some(),
        Err(e) => unreadable(e).map(|_| false)?,
    };
    let word = match kind {
        // Meta calls the address back at once, so the word is committed before it gets it.
        Operation::Connect if address.is_some() && token.is_ok() && has_app_secret => {
            verification_word(&mut tx, &keys, actor, false).await?
        }
        Operation::Manual => verification_word(&mut tx, &keys, actor, true).await?,
        _ => None,
    };
    let off = LineConnection {
        is_active: Some(false),
        forget: true,
        ..Default::default()
    };
    let by_hand = LineConnection {
        is_active: Some(true),
        forget: true,
        ..Default::default()
    };
    let change = match kind {
        Operation::Disconnect => Some(off),
        Operation::Manual => Some(by_hand),
        _ => None,
    };
    if let Some(change) = change {
        tx.set_channel_line_connection(id, lease, &change)
            .await
            .map_err(|e| internal(&e))?;
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    let steps = kind
        .steps()
        .iter()
        .map(|s| ChannelStepDto {
            step: (*s).into(),
            result: "pending".into(),
            reason: None,
        })
        .collect();
    Ok(Held {
        state,
        tenant,
        actor,
        kind,
        id,
        lease,
        line,
        address,
        token,
        has_app_secret,
        word,
        read_at,
        steps,
        key_rejected: None,
    })
}

/// A step that did not pass; the ones after it stay `pending`.
struct Failed(&'static str, Reason);

impl Held {
    fn mark(&mut self, step: &str, result: &str, reason: Option<Reason>) {
        if let Some(s) = self.steps.iter_mut().find(|s| s.step == step) {
            s.result = result.into();
            s.reason = reason;
        }
    }

    /// Meta's status and code, never its text: it can repeat what was sent.
    fn log_refusal(&self, step: &str, e: &MetaError) {
        let (status, code) = match e {
            MetaError::Permanent { status, code, .. } => (Some(*status), *code),
            MetaError::Retryable(_) => (None, None),
        };
        tracing::warn!(event = "channel.connection.refused", tenant = %self.tenant.slug(),
            line = %self.id, step, status, code, retryable = e.is_retryable());
    }

    /// The step's outcome, and what the answer says about the key.
    fn met<T>(&mut self, step: &'static str, answer: Result<T, MetaError>) -> Result<T, Failed> {
        if let Err(e) = &answer {
            self.log_refusal(step, e);
        }
        match answer {
            Ok(value) => {
                self.key_rejected = Some(false);
                Ok(value)
            }
            Err(e) if e.is_key_rejected() => {
                self.key_rejected = Some(true);
                Err(Failed(step, Reason::KeyRejected))
            }
            Err(e) if e.is_retryable() => Err(Failed(step, Reason::Unavailable)),
            Err(_) => Err(Failed(step, Reason::Refused)),
        }
    }

    async fn write(&self, change: &LineConnection<'_>) -> Result<(), ApiError> {
        let mut tx = begin(&self.state, &self.tenant).await?;
        tx.set_channel_line_connection(self.id, self.lease, change)
            .await
            .map_err(|e| internal(&e))?;
        tx.commit().await.map_err(|e| internal(&e))
    }

    /// As [`Self::write`], for what a test found: a test holds no edit off, so what it saw says
    /// nothing about a line that was turned off or changed since it started.
    async fn write_if_unchanged(&self, change: &LineConnection<'_>) -> Result<(), ApiError> {
        let mut tx = begin(&self.state, &self.tenant).await?;
        // The lock of every edit: none lands between this reading and the write.
        tx.lock_channel_integrations()
            .await
            .map_err(|e| internal(&e))?;
        let now = tx.channel_line(self.id).await.map_err(|e| internal(&e))?;
        let read = |l: &ChannelLine| {
            (
                l.is_active,
                l.account_id.clone(),
                l.access_token_credential.clone(),
                l.app_secret_credential.clone(),
            )
        };
        if now.is_some_and(|now| read(&now) == read(&self.line)) {
            tx.set_channel_line_connection(self.id, self.lease, change)
                .await
                .map_err(|e| internal(&e))?;
        }
        tx.commit().await.map_err(|e| internal(&e))
    }

    /// The first two checks, shared by connect and test.
    async fn check_key_and_number(&mut self) -> Result<(Secret, String, PhoneNumber), Failed> {
        let token = self.token.clone().map_err(|reason| Failed("key", reason))?;
        let meta = self.state.outbound.meta().clone();
        let phone = self.line.external_line_id.clone();
        let answer = bounded(meta.phone_number(&phone, &token)).await;
        let number = self.met("key", answer)?;
        self.mark("key", "ok", None);
        let account = self.line.account_id.clone();
        let account = account.ok_or(Failed("number", Reason::NoAccount))?;
        let answer = bounded(meta.account_has_number(&account, &phone, &token)).await;
        if !self.met("number", answer)? {
            return Err(Failed("number", Reason::NumberNotInAccount));
        }
        self.mark("number", "ok", None);
        Ok((token, account, number))
    }

    async fn connect(&mut self) -> Result<Result<(), Failed>, ApiError> {
        // Without these Meta would be given an address that cannot work: it is not called.
        let Some(address) = self.address.clone() else {
            return Ok(Err(Failed("address", Reason::NoPublicAddress)));
        };
        if let Err(reason) = &self.token {
            return Ok(Err(Failed("key", *reason)));
        }
        if !self.has_app_secret {
            return Ok(Err(Failed("address", Reason::NoAppSecret)));
        }
        let (token, account, number) = match self.check_key_and_number().await {
            Ok(found) => found,
            Err(failed) => return Ok(Err(failed)),
        };
        let meta = self.state.outbound.meta().clone();
        let Some(word) = self.word.clone() else {
            return Ok(Err(Failed("address", Reason::CredentialUnreadable)));
        };
        // On before Meta is told anything: it may send here from that moment on.
        let on = LineConnection {
            is_active: Some(true),
            ..Default::default()
        };
        self.write(&on).await?;
        let answer = bounded(meta.subscribe_app(&account, &token)).await;
        let subscribed = async {
            let app = meta.app_id(&token).await?;
            meta.is_app_subscribed(&account, &app, &token).await
        };
        if let Err(failed) = self.settle("subscription", answer, subscribed).await? {
            return Ok(Err(failed));
        }
        let phone = self.line.external_line_id.clone();
        let call = meta.set_number_callback(&phone, Some((&address, &word)), &token);
        let answer = bounded(call).await;
        let ours = async {
            let number = meta.phone_number(&phone, &token).await?;
            Ok(number.callback.as_deref() == Some(address.as_str()))
        };
        if let Err(failed) = self.settle("address", answer, ours).await? {
            return Ok(Err(failed));
        }
        let connected = LineConnection {
            customer_phone: number.display_phone_number.as_deref(),
            verified_name: number.verified_name.as_deref(),
            connected: true,
            ..Default::default()
        };
        self.write(&connected).await?;
        Ok(Ok(()))
    }

    /// Meta's answer to a change. Without one, `applied` reads it back; only a refusal puts the
    /// line back as it was.
    async fn settle(
        &mut self,
        step: &'static str,
        answer: Result<(), MetaError>,
        applied: impl Future<Output = Result<bool, MetaError>>,
    ) -> Result<Result<(), Failed>, ApiError> {
        if let Err(e) = answer.as_ref()
            && e.is_retryable()
        {
            self.log_refusal(step, e);
            let read = bounded(applied).await;
            if !matches!(self.met(step, read), Ok(true)) {
                let unproven = LineConnection {
                    forget: true,
                    unconfirmed: true,
                    ..Default::default()
                };
                self.write(&unproven).await?;
                return Ok(Err(Failed(step, Reason::Unconfirmed)));
            }
        } else if let Err(failed) = self.met(step, answer) {
            let back = LineConnection {
                is_active: Some(self.line.is_active),
                ..Default::default()
            };
            self.write(&back).await?;
            return Ok(Err(failed));
        }
        self.mark(step, "ok", None);
        Ok(Ok(()))
    }

    async fn test(&mut self) -> Result<Result<(), Failed>, ApiError> {
        if self.line.first_message_at.is_some() {
            self.mark("firstMessage", "ok", None);
        }
        let Some(address) = self.address.clone() else {
            return Ok(Err(Failed("address", Reason::NoPublicAddress)));
        };
        let (token, account, number) = match self.check_key_and_number().await {
            Ok(found) => found,
            Err(failed) => return Ok(Err(failed)),
        };
        let seen = LineConnection {
            customer_phone: number.display_phone_number.as_deref(),
            verified_name: number.verified_name.as_deref(),
            ..Default::default()
        };
        self.write(&seen).await?;
        let meta = self.state.outbound.meta().clone();
        let answer = bounded(meta.app_id(&token)).await;
        let app = match self.met("subscription", answer) {
            Ok(app) => app,
            Err(failed) => return Ok(Err(failed)),
        };
        let answer = bounded(meta.is_app_subscribed(&account, &app, &token)).await;
        let subscribed = match self.met("subscription", answer) {
            Ok(subscribed) => subscribed,
            Err(failed) => return Ok(Err(failed)),
        };
        let found = if !subscribed {
            Err(Failed("subscription", Reason::NotSubscribed))
        } else {
            self.mark("subscription", "ok", None);
            if number.callback.as_deref() == Some(&address) {
                self.mark("address", "ok", None);
                Ok(())
            } else {
                Err(Failed("address", Reason::NotOurs))
            }
        };
        // Evidence either way: events come here, or they do not.
        let evidence = LineConnection {
            connected: found.is_ok() && self.line.is_active,
            forget: found.is_err(),
            ..Default::default()
        };
        self.write_if_unchanged(&evidence).await?;
        Ok(found)
    }

    /// The line is already off; this gives Meta back the number's address.
    async fn disconnect(&mut self) -> Result<(), Failed> {
        self.mark("line", "ok", None);
        let token = self.token.clone().map_err(|r| Failed("address", r))?;
        let address = self.address.clone();
        let address = address.ok_or(Failed("address", Reason::NoPublicAddress))?;
        let meta = self.state.outbound.meta().clone();
        let phone = self.line.external_line_id.clone();
        let answer = bounded(meta.phone_number(&phone, &token)).await;
        let number = self.met("address", answer)?;
        if number.own_callback.as_deref() != Some(&address) {
            self.mark("address", "ok", Some(Reason::NotOurs));
            return Ok(());
        }
        let answer = bounded(meta.set_number_callback(&phone, None, &token)).await;
        if let Err(e) = answer.as_ref()
            && e.is_retryable()
        {
            self.log_refusal("address", e);
            let read = bounded(meta.phone_number(&phone, &token)).await;
            let returned = read.is_ok_and(|n| n.own_callback.as_deref() != Some(&address));
            if !returned {
                return Err(Failed("address", Reason::Unconfirmed));
            }
        } else {
            self.met("address", answer)?;
        }
        self.mark("address", "ok", None);
        Ok(())
    }

    async fn run(&mut self) -> Result<(), ApiError> {
        let outcome = match self.kind {
            Operation::Connect => self.connect().await?,
            Operation::Test => self.test().await?,
            Operation::Disconnect => self.disconnect().await,
            Operation::Manual => Ok(()),
        };
        if let Err(Failed(step, reason)) = outcome {
            self.mark(step, "failed", Some(reason));
        }
        Ok(())
    }

    /// Records what was found, audits and frees the line.
    async fn finish(self) -> Result<ChannelOperationDto, ApiError> {
        let mut tx = begin(&self.state, &self.tenant).await?;
        if let Some(rejected) = self.key_rejected {
            let named = self.line.access_token_credential.as_deref();
            tx.record_channel_key(named, self.read_at, rejected)
                .await
                .map_err(|e| internal(&e))?;
        }
        tx.release_channel_line(self.id, self.lease)
            .await
            .map_err(|e| internal(&e))?;
        let line = tx
            .channel_line(self.id)
            .await
            .map_err(|e| internal(&e))?
            .ok_or_else(not_found)?;
        let after = json!({ "steps": self.steps, "isActive": line.is_active });
        tx.audit_channel_line(self.id, self.kind.action(), &after, self.actor)
            .await
            .map_err(|e| internal(&e))?;
        tx.commit().await.map_err(|e| internal(&e))?;
        Ok(ChannelOperationDto {
            steps: self.steps,
            line: render_line(line),
        })
    }
}

/// Runs `work` to its end even if the request is dropped; a shutdown waits for it.
async fn detached<T: Send + 'static>(
    state: &AppState,
    work: impl Future<Output = Result<T, ApiError>> + Send + 'static,
) -> Result<T, ApiError> {
    let (answer, answered) = tokio::sync::oneshot::channel();
    state.relays.spawn(|_| async move {
        let _ = answer.send(work.await);
    });
    answered.await.map_err(|e| ApiError::internal(&e))?
}

async fn operate(
    state: AppState,
    guard: ChannelsAccess,
    kind: Operation,
    id: String,
) -> Result<(ChannelOperationDto, Option<(String, Secret)>), ApiError> {
    require_grant(&guard.principal.capabilities)?;
    let (tenant, actor) = (guard.principal.tenant.clone(), guard.principal.user.id);
    let task = state.clone();
    detached(&state, async move {
        let mut held = take(task, tenant, actor, kind, &id).await?;
        // The lease is freed whatever happens to the operation.
        let ran = held.run().await;
        let manual = held.address.clone().zip(held.word.clone());
        let done = held.finish().await?;
        ran.map(|()| (done, manual))
    })
    .await
}

async fn connect(
    State(state): State<AppState>,
    guard: ChannelsAccess,
    Path(id): Path<String>,
) -> Result<Json<ChannelOperationDto>, ApiError> {
    let (done, _) = operate(state, guard, Operation::Connect, id).await?;
    Ok(Json(done))
}

async fn test(
    State(state): State<AppState>,
    guard: ChannelsAccess,
    Path(id): Path<String>,
) -> Result<Json<ChannelOperationDto>, ApiError> {
    let (done, _) = operate(state, guard, Operation::Test, id).await?;
    Ok(Json(done))
}

async fn disconnect(
    State(state): State<AppState>,
    guard: ChannelsAccess,
    Path(id): Path<String>,
) -> Result<Json<ChannelOperationDto>, ApiError> {
    let (done, _) = operate(state, guard, Operation::Disconnect, id).await?;
    Ok(Json(done))
}

async fn manual(
    State(state): State<AppState>,
    guard: ChannelsAccess,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let (done, manual) = operate(state, guard, Operation::Manual, id).await?;
    let Some((address, word)) = manual else {
        return Err(ApiError::from_status(StatusCode::INTERNAL_SERVER_ERROR));
    };
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(ChannelManualDto {
            address,
            verify_token: word.expose().to_string(),
            line: done.line,
        }),
    ))
}
