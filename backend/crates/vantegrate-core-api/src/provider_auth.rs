//! n8n provider gate (T36, ADR-0001 D42): [`ProviderAuth`] is the extractor of every route the
//! n8n workflow writes to (T39+ mount it; none yet).

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{FromRef, FromRequest, Request};
use axum::http::header;
use uuid::Uuid;
use vantegrate_core_auth::webhook::ProviderGateConfig;

use crate::app::AppState;
use crate::error::ApiError;

/// What the extractor needs from the router state.
#[derive(Clone)]
pub struct ProviderGateState {
    pub gate: Arc<ProviderGateConfig>,
    pub max_body_bytes: usize,
}

impl FromRef<AppState> for ProviderGateState {
    fn from_ref(state: &AppState) -> Self {
        Self {
            gate: state.config.provider_gate.clone(),
            max_body_bytes: state.config.limits.max_body_bytes,
        }
    }
}

/// A call that passed the n8n gate. Order of checks (cheap and secret-independent last):
/// bearer, body (bounded), HMAC over the raw body, `X-Agent-Session-User`. Nothing is read from
/// the database: the tenant is the one `resolve_tenant` already put in the request extensions
/// from the Host (D5), as for every other `/api/v1` route; handlers take `Extension<TenantContext>`.
///
/// Failures: any credential problem is 401 `PROVIDER_UNAUTHORIZED` with a generic detail (the
/// reason code goes to the log, never the secret); a body over the limit is 413; a present but
/// malformed `X-Agent-Session-User` is 400 (TS `customers.routes.ts:78-82` ignored it; TS
/// `orders.routes.ts:42-50` refused it).
pub struct ProviderAuth {
    /// `X-Agent-Session-User`, when the caller sent one.
    pub agent_user: Option<Uuid>,
    /// The body exactly as received (the bytes the signature covers).
    pub body: Bytes,
}

impl ProviderAuth {
    /// The agent identity for routes that write rows owned by it (orders): 400 when absent.
    pub fn require_agent_user(&self) -> Result<Uuid, ApiError> {
        self.agent_user.ok_or_else(ApiError::missing_agent_user)
    }

    /// Parses the body as JSON: 400 `VALIDATION_ERROR` when it is not valid for `T`.
    pub fn json<T: serde::de::DeserializeOwned>(&self) -> Result<T, ApiError> {
        serde_json::from_slice(&self.body).map_err(|_| {
            ApiError::new(
                axum::http::StatusCode::BAD_REQUEST,
                crate::error::code::VALIDATION_ERROR,
                "request body is not valid JSON for this route",
            )
        })
    }
}

fn refuse(reason: &'static str) -> ApiError {
    // Reason code only: never headers, signatures or the token.
    tracing::warn!(event = "provider.auth.failed", reason);
    ApiError::provider_unauthorized()
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

impl ProviderAuth {
    /// Runs the gate on `req` reading at most `max_body_bytes` (a route that legitimately carries a
    /// big body, like the inbound email webhook, passes its own limit; the checks are the same).
    pub async fn verify(
        req: Request,
        gate: &ProviderGateConfig,
        max_body_bytes: usize,
    ) -> Result<Self, ApiError> {
        let (parts, body) = req.into_parts();
        let text = |name: &str| parts.headers.get(name).and_then(|v| v.to_str().ok());

        gate.verify_bearer(text(header::AUTHORIZATION.as_str()))
            .map_err(|f| refuse(f.code()))?;

        let body = read_body(body, max_body_bytes).await?;

        gate.verify_hmac(
            text("x-webhook-signature"),
            text("x-webhook-timestamp"),
            &body,
            unix_now(),
        )
        .map_err(|f| refuse(f.code()))?;

        let agent_user = agent_user_of(&parts.headers)?;
        Ok(Self { agent_user, body })
    }
}

impl<S> FromRequest<S> for ProviderAuth
where
    S: Send + Sync,
    ProviderGateState: FromRef<S>,
{
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        let ProviderGateState {
            gate,
            max_body_bytes,
        } = ProviderGateState::from_ref(state);
        Self::verify(req, &gate, max_body_bytes).await
    }
}

pub(crate) async fn read_body(
    body: axum::body::Body,
    max_body_bytes: usize,
) -> Result<Bytes, ApiError> {
    axum::body::to_bytes(body, max_body_bytes)
        .await
        .map_err(|_| {
            ApiError::new(
                axum::http::StatusCode::PAYLOAD_TOO_LARGE,
                crate::error::code::PAYLOAD_TOO_LARGE,
                format!("request body exceeds {max_body_bytes} bytes"),
            )
        })
}

/// `X-Agent-Session-User`, at most once.
pub(crate) fn agent_user_of(headers: &header::HeaderMap) -> Result<Option<Uuid>, ApiError> {
    let mut agents = headers.get_all("x-agent-session-user").iter();
    match (agents.next(), agents.next()) {
        (None, _) => Ok(None),
        (Some(v), None) => Ok(Some(parse_agent_user(v)?)),
        (Some(_), Some(_)) => Err(ApiError::bad_agent_user(
            "Invalid X-Agent-Session-User header",
        )),
    }
}

/// Hyphenated UUID only (zod `.uuid()` in `agent-session.ts:12`); not the simple, braced or urn
/// forms `Uuid::parse_str` would also take.
fn parse_agent_user(value: &header::HeaderValue) -> Result<Uuid, ApiError> {
    value
        .to_str()
        .ok()
        .filter(|s| s.len() == 36)
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| ApiError::bad_agent_user("Invalid X-Agent-Session-User header"))
}
