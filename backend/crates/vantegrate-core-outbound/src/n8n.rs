//! n8n webhook client (`chat.gateway.ts` `callN8nChatTrigger`).

use std::time::Duration;

use serde_json::Value;

use crate::config::N8nConfig;
use crate::error::{OutboundError, Target};
use crate::http::Transport;

#[derive(Debug, Clone, PartialEq)]
pub struct N8nResponse {
    pub status: u16,
    /// The JSON body; `None` when it is empty or not JSON (TS answered `''`).
    pub body: Option<Value>,
}

#[derive(Clone)]
pub struct N8nClient {
    transport: Transport,
    config: N8nConfig,
}

impl N8nClient {
    pub(crate) fn new(transport: Transport, config: N8nConfig) -> Self {
        Self { transport, config }
    }

    pub async fn post(&self, body: &Value) -> Result<N8nResponse, OutboundError> {
        self.post_within(body, self.config.timeout).await
    }

    pub async fn post_within(
        &self,
        body: &Value,
        timeout: Duration,
    ) -> Result<N8nResponse, OutboundError> {
        let payload = serde_json::to_vec(body).map_err(|_| OutboundError::Malformed {
            target: Target::N8n,
            reason: "request body is not serializable",
        })?;
        // No credentials: n8n has no auth on its side (`chat.routes.ts:113`), the secret is the
        // webhook URL itself.
        let (status, raw) = self
            .transport
            .post_json(
                Target::N8n,
                &self.config.webhook_url,
                None,
                payload,
                timeout,
            )
            .await?;
        Ok(N8nResponse {
            status,
            body: serde_json::from_slice(&raw).ok(),
        })
    }
}

/// The assistant text of an n8n chat-trigger answer (`chat.gateway.ts:285-305`): an array is
/// unwrapped to its first object-shaped item, then the first non-empty string among `output`,
/// `text`, `message`, trimmed; anything else is `""`.
pub fn reply_text(body: &Value) -> String {
    let object = match body {
        Value::Array(items) => items.iter().find(|i| i.is_object() || i.is_array()),
        Value::Object(_) => Some(body),
        _ => None,
    };
    let Some(Value::Object(map)) = object else {
        return String::new();
    };
    ["output", "text", "message"]
        .iter()
        .filter_map(|k| map.get(*k).and_then(Value::as_str))
        .find(|s| !s.is_empty())
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}
