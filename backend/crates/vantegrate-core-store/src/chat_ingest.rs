//! Store side of the Meta webhook (T63, ADR-0001 D55): look a conversation up by its session key
//! and apply a provider delivery receipt to the outbox row the dispatcher (T66) filled in.

use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::chat::{CONV_COLS, ChatChannel, ChatConversation};
use crate::{StoreError, TenantTx};

/// A delivery receipt of the provider, already parsed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeliveryReport<'a> {
    /// `sent`, `delivered` or `read`: nothing to record in the outbox (it has no state for them
    /// beyond `sent`, which the dispatcher wrote when the provider accepted the message).
    Progress,
    /// The provider could not deliver after accepting the message (e.g. 131047, outside the 24 h
    /// window).
    Failed {
        code: Option<&'a str>,
        title: Option<&'a str>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryOutcome {
    /// No outbox row carries that provider message id in this tenant.
    NotFound,
    /// The row exists and keeps its state (progress receipt, or already dead).
    Unchanged,
    /// The row is now `failed` and will not be retried.
    MarkedFailed,
}

/// `next_attempt_at` of a row the provider reported as failed: the claim query never picks it up
/// again (resending a message Meta already refused would not help and could duplicate).
const NEVER: &str = "9999-12-31T00:00:00Z";
const MAX_RECEIPT_ERROR_CHARS: usize = 500;

impl TenantTx {
    /// The live conversation of `(channel, session key)`.
    pub async fn find_chat_conversation_by_session(
        &mut self,
        channel: ChatChannel,
        session_key: &str,
    ) -> Result<Option<ChatConversation>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {CONV_COLS} FROM console_conversations \
             WHERE channel = $1 AND session_key = $2 AND deleted_at IS NULL"
        ))
        .bind(channel.as_str())
        .bind(session_key)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Applies a receipt to the outbox row whose `provider_message_id` is `provider_message_id`.
    /// A `Failed` receipt turns a `sending`/`sent`/`failed` row into `failed` with
    /// `last_error = "<code>: <title>"` and removes it from the retry schedule; a `dead` row and
    /// progress receipts change nothing. Replays are idempotent.
    pub async fn apply_chat_delivery_report(
        &mut self,
        provider_message_id: &str,
        report: &DeliveryReport<'_>,
        now: DateTime<Utc>,
    ) -> Result<DeliveryOutcome, StoreError> {
        let row: Option<(Uuid, String)> = sqlx::query_as(
            "SELECT id, status FROM chat_outbound_messages WHERE provider_message_id = $1 \
             ORDER BY created_at LIMIT 1 FOR UPDATE",
        )
        .bind(provider_message_id)
        .fetch_optional(&mut **self)
        .await?;
        let Some((id, status)) = row else {
            return Ok(DeliveryOutcome::NotFound);
        };
        let DeliveryReport::Failed { code, title } = report else {
            return Ok(DeliveryOutcome::Unchanged);
        };
        if status == "dead" {
            return Ok(DeliveryOutcome::Unchanged);
        }
        let error: String = match (code, title) {
            (Some(c), Some(t)) => format!("{c}: {t}"),
            (Some(c), None) => (*c).to_string(),
            (None, Some(t)) => (*t).to_string(),
            (None, None) => "delivery failed".to_string(),
        };
        let error: String = error.chars().take(MAX_RECEIPT_ERROR_CHARS).collect();
        sqlx::query(
            "UPDATE chat_outbound_messages SET status = 'failed', last_error = $2, \
                next_attempt_at = $4::timestamptz, updated_at = $3 WHERE id = $1",
        )
        .bind(id)
        .bind(error)
        .bind(now)
        .bind(NEVER)
        .execute(&mut **self)
        .await?;
        Ok(DeliveryOutcome::MarkedFailed)
    }
}
