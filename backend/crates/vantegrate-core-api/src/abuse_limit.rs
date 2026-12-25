//! Burst limits of the Meta and inbound email webhooks, of VantiOS and of the assistant's model calls. State is in memory: every
//! budget is per instance.

use std::future::Future;
use std::net::IpAddr;
use std::time::{Duration, Instant};

use uuid::Uuid;
use vantegrate_core_auth::{KeyedLimiter, Limited, turn_pass};

use crate::error::ApiError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AbuseLimits {
    pub webhook_window: Duration,
    /// Failed authentications per client address, per webhook.
    pub webhook_auth_fail_ip_max: u32,
    /// Signed Meta deliveries per tenant.
    pub webhook_meta_max: u32,
    /// Signed inbound mails per client address.
    pub webhook_email_max: u32,
    pub vantios_window: Duration,
    /// Per tenant and person.
    pub vantios_runs_max: u32,
    pub vantios_uploads_max: u32,
    pub vantios_voice_max: u32,
    pub agent_window: Duration,
    /// Model calls of the assistant, per tenant and conversation.
    pub agent_llm_max: u32,
    /// Model calls for one message (one turn pass), so a flow in a loop stops by itself.
    pub agent_turn_max: u32,
    /// Upper bound of tracked keys per counter.
    pub max_entries: usize,
}

impl Default for AbuseLimits {
    fn default() -> Self {
        Self {
            webhook_window: Duration::from_secs(60),
            webhook_auth_fail_ip_max: 30,
            webhook_meta_max: 6000,
            webhook_email_max: 6000,
            vantios_window: Duration::from_secs(60),
            vantios_runs_max: 20,
            vantios_uploads_max: 30,
            vantios_voice_max: 15,
            agent_window: Duration::from_secs(60),
            agent_llm_max: 60,
            // n8n's agent stops at 10 steps by default, one call each; with room for a retried node.
            agent_turn_max: 15,
            max_entries: 10_000,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Webhook {
    Meta,
    Email,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VantiosAction {
    Run,
    Upload,
    Voice,
}

/// Email-change links a person may ask for (request and resend together) in an hour.
const EMAIL_CHANGE_MAX: u32 = 5;
const EMAIL_CHANGE_WINDOW: Duration = Duration::from_secs(3600);

pub struct AbuseLimiter {
    email_changes: KeyedLimiter<(Uuid, Uuid)>,
    failures: KeyedLimiter<(Webhook, IpAddr)>,
    meta: KeyedLimiter<String>,
    email: KeyedLimiter<IpAddr>,
    runs: KeyedLimiter<(Uuid, Uuid)>,
    uploads: KeyedLimiter<(Uuid, Uuid)>,
    voice: KeyedLimiter<(Uuid, Uuid)>,
    agent: KeyedLimiter<(Uuid, Uuid)>,
    turns: KeyedLimiter<(Uuid, Uuid)>,
}

fn webhook_limited(l: Limited) -> ApiError {
    tracing::warn!(event = "webhook.rate_limited");
    ApiError::rate_limited_with(
        "Demasiados pedidos; intentá de nuevo más tarde.",
        l.retry_after_secs,
    )
}

impl AbuseLimiter {
    pub fn new(c: AbuseLimits) -> Self {
        let n = c.max_entries;
        let (hook, vantios) = (c.webhook_window, c.vantios_window);
        Self {
            email_changes: KeyedLimiter::new(EMAIL_CHANGE_MAX, EMAIL_CHANGE_WINDOW, n),
            failures: KeyedLimiter::new(c.webhook_auth_fail_ip_max, hook, n),
            meta: KeyedLimiter::new(c.webhook_meta_max, hook, n),
            email: KeyedLimiter::new(c.webhook_email_max, hook, n),
            runs: KeyedLimiter::new(c.vantios_runs_max, vantios, n),
            uploads: KeyedLimiter::new(c.vantios_uploads_max, vantios, n),
            voice: KeyedLimiter::new(c.vantios_voice_max, vantios, n),
            agent: KeyedLimiter::new(c.agent_llm_max, c.agent_window, n),
            turns: KeyedLimiter::new(
                c.agent_turn_max,
                Duration::from_secs(turn_pass::TTL_SECS),
                n,
            ),
        }
    }

    /// Runs `verify` (skipped when the request cannot possibly pass) and counts a failure.
    /// Whatever passes is accepted, and without waiting, however many others failed from the same
    /// address: behind the proxy, that address may be everyone's.
    pub async fn authenticate<T>(
        &self,
        hook: Webhook,
        ip: IpAddr,
        now: Instant,
        plausible: bool,
        refusal: ApiError,
        verify: impl Future<Output = Result<Option<T>, ApiError>>,
    ) -> Result<T, ApiError> {
        if plausible && let Some(value) = verify.await? {
            return Ok(value);
        }
        self.failure(hook, ip, now)?;
        Err(refusal)
    }

    /// Counts one failed authentication; `Err` (429) when the address is over its budget.
    pub fn failure(&self, hook: Webhook, ip: IpAddr, now: Instant) -> Result<(), ApiError> {
        self.failures
            .check(&(hook, ip), now)
            .map_err(webhook_limited)
    }

    pub fn accept_meta(&self, tenant: &str, now: Instant) -> Result<(), ApiError> {
        self.meta
            .check(&tenant.to_string(), now)
            .map_err(webhook_limited)
    }

    pub fn accept_email(&self, ip: IpAddr, now: Instant) -> Result<(), ApiError> {
        self.email.check(&ip, now).map_err(webhook_limited)
    }

    pub fn email_change(&self, tenant: Uuid, user: Uuid, now: Instant) -> Result<(), ApiError> {
        self.email_changes.check(&(tenant, user), now).map_err(|l| {
            ApiError::rate_limited_with(
                "Pediste demasiados enlaces seguidos. Probá de nuevo más tarde.",
                l.retry_after_secs,
            )
        })
    }

    pub fn agent_llm(
        &self,
        tenant: Uuid,
        conversation: Uuid,
        now: Instant,
    ) -> Result<(), ApiError> {
        self.agent.check(&(tenant, conversation), now).map_err(|l| {
            ApiError::rate_limited_with(
                "Demasiados pedidos al modelo en esta conversación; intentá de nuevo en un momento.",
                l.retry_after_secs,
            )
        })
    }

    /// Calls of one turn; the window is the life of its pass.
    pub fn agent_turn(&self, tenant: Uuid, turn: Uuid, now: Instant) -> Result<(), ApiError> {
        self.turns.check(&(tenant, turn), now).map_err(|l| {
            let mut e = ApiError::rate_limited_with(
                "Se llegó al máximo de llamadas al modelo para este mensaje.",
                l.retry_after_secs,
            );
            e.code = "TURN_CALL_LIMIT";
            e
        })
    }

    pub fn vantios(
        &self,
        action: VantiosAction,
        tenant: Uuid,
        user: Uuid,
        now: Instant,
    ) -> Result<(), ApiError> {
        let limiter = match action {
            VantiosAction::Run => &self.runs,
            VantiosAction::Upload => &self.uploads,
            VantiosAction::Voice => &self.voice,
        };
        limiter.check(&(tenant, user), now).map_err(|l| {
            let secs = l.retry_after_secs;
            let unit = if secs == 1 { "segundo" } else { "segundos" };
            ApiError::rate_limited_with(
                format!(
                    "Hiciste muchos pedidos seguidos a VantiOS. Probá de nuevo en {secs} {unit}."
                ),
                secs,
            )
        })
    }
}
