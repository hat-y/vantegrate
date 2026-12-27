//! Outbox of the chat hub (T60, migration 0026, ADR-0001 D52): a message to deliver to its
//! channel is queued in the SAME transaction that stores it; a worker claims due rows, delivers
//! and marks them. Delivery itself (HTTP to the provider) belongs to the dispatcher (T66,
//! core-api `chat_dispatch`).
//!
//! Lifecycle: `pending` -> claim -> `sending` -> `sent`, or -> `failed` (retry at
//! `next_attempt_at`, exponential backoff) -> ... -> `dead` after `max_attempts`. A `sending` row
//! whose claimer died is reclaimed after `stale_after_secs`, unless it already used
//! `max_attempts`: then it becomes `dead` ("claim lease expired") instead of being handed out
//! forever.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::channel_integrations::{ChannelLine, only_whatsapp_line};
use crate::chat::{ChatChannel, ChatMessage, MESSAGE_COLS, NewMessage};
use crate::{StoreError, TenantTx, new_id};

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ChatOutbound {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub message_id: Uuid,
    pub channel: String,
    pub status: String,
    pub attempts: i32,
    pub next_attempt_at: DateTime<Utc>,
    pub last_error: Option<String>,
    pub provider_message_id: Option<String>,
}

const OUTBOUND_COLS: &str = "id, conversation_id, message_id, channel, status, attempts, \
    next_attempt_at, last_error, provider_message_id";

/// Backoff of a failed attempt: `base_secs * 2^(attempts - 1)`, capped at one hour.
pub const MAX_BACKOFF_SECS: f64 = 3600.0;

impl TenantTx {
    /// The line a WhatsApp reply queued now leaves from: the conversation's, else the only active
    /// one.
    pub async fn chat_reply_line(
        &mut self,
        conversation_id: Uuid,
    ) -> Result<Option<ChannelLine>, StoreError> {
        let conversation = self.find_chat_conversation(conversation_id).await?;
        let recorded = conversation.and_then(|c| c.channel_line_id);
        let lines = self.list_channel_lines().await?;
        Ok(match recorded {
            Some(id) => lines.into_iter().find(|l| l.id == id),
            None => only_whatsapp_line(&lines).ok().cloned(),
        })
    }

    /// Whether the conversation came by a web chat channel (S32) that is disconnected now: its
    /// visitor cannot read anything. A web chat without a channel line never is.
    pub async fn chat_web_line_is_off(
        &mut self,
        conversation_id: Uuid,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM console_conversations c JOIN channel_lines l \
               ON l.id = c.channel_line_id AND l.tenant_id = c.tenant_id \
             WHERE c.id = $1 AND c.channel = 'Web' AND NOT l.is_active)",
        )
        .bind(conversation_id)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Queues `message_id` for delivery on `channel`, due at `now`. A WhatsApp row records the line
    /// it leaves from: the conversation's, else the only active one. One row per message: queueing
    /// twice returns the existing row. Call it in the transaction that inserted the message.
    pub async fn enqueue_chat_outbound(
        &mut self,
        conversation_id: Uuid,
        message_id: Uuid,
        channel: ChatChannel,
        now: DateTime<Utc>,
    ) -> Result<ChatOutbound, StoreError> {
        let line = match channel {
            ChatChannel::Whatsapp => self.chat_reply_line(conversation_id).await?.map(|l| l.id),
            _ => None,
        };
        let inserted: Option<ChatOutbound> = sqlx::query_as(&format!(
            "INSERT INTO chat_outbound_messages (id, tenant_id, conversation_id, message_id, \
                channel, next_attempt_at, created_at, updated_at, channel_line_id) \
             VALUES ($1, $2, $3, $4, $5, $6, $6, $6, $7) \
             ON CONFLICT (message_id) DO NOTHING RETURNING {OUTBOUND_COLS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(conversation_id)
        .bind(message_id)
        .bind(channel.as_str())
        .bind(now)
        .bind(line)
        .fetch_optional(&mut **self)
        .await?;
        if let Some(row) = inserted {
            return Ok(row);
        }
        Ok(sqlx::query_as(&format!(
            "SELECT {OUTBOUND_COLS} FROM chat_outbound_messages WHERE message_id = $1"
        ))
        .bind(message_id)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Appends an operator/bot message and queues it for the conversation's channel, both in this
    /// transaction (a rollback leaves neither). `None` when the conversation does not exist.
    pub async fn append_chat_message_for_delivery(
        &mut self,
        conversation_id: Uuid,
        message: &NewMessage,
    ) -> Result<Option<(ChatMessage, ChatOutbound)>, StoreError> {
        let Some(conversation) = self.find_chat_conversation(conversation_id).await? else {
            return Ok(None);
        };
        let channel = ChatChannel::parse(&conversation.channel)
            .expect("channel is constrained by a CHECK to the known values");
        let Some(stored) = self.append_chat_message(conversation_id, message).await? else {
            return Ok(None);
        };
        let outbound = self
            .enqueue_chat_outbound(conversation_id, stored.id, channel, message.sent_date)
            .await?;
        Ok(Some((stored, outbound)))
    }

    /// Claims up to `limit` due rows (`pending`/`failed` with `next_attempt_at <= now`, plus
    /// `sending` rows untouched for `stale_after_secs`), oldest first, marking them `sending` and
    /// counting the attempt. `FOR UPDATE SKIP LOCKED`: two workers never get the same row. A stale
    /// `sending` row that already used `max_attempts` (the same limit as
    /// `mark_chat_outbound_failed`) is not handed out: it becomes `dead` with `last_error`
    /// `claim lease expired`.
    pub async fn claim_due_chat_outbound(
        &mut self,
        now: DateTime<Utc>,
        stale_after_secs: i64,
        max_attempts: i32,
        limit: i64,
    ) -> Result<Vec<ChatOutbound>, StoreError> {
        sqlx::query(
            "UPDATE chat_outbound_messages SET status = 'dead', \
                last_error = 'claim lease expired', updated_at = $1 \
             WHERE id IN ( \
                SELECT id FROM chat_outbound_messages \
                WHERE status = 'sending' AND attempts >= $3 \
                  AND updated_at <= $1 - make_interval(secs => $2) \
                FOR UPDATE SKIP LOCKED)",
        )
        .bind(now)
        .bind(stale_after_secs as f64)
        .bind(max_attempts)
        .execute(&mut **self)
        .await?;
        Ok(sqlx::query_as(&format!(
            "UPDATE chat_outbound_messages SET status = 'sending', attempts = attempts + 1, \
                updated_at = $1 \
             WHERE id IN ( \
                SELECT id FROM chat_outbound_messages \
                WHERE (status IN ('pending', 'failed') AND next_attempt_at <= $1) \
                   OR (status = 'sending' AND attempts < $4 \
                       AND updated_at <= $1 - make_interval(secs => $2)) \
                ORDER BY next_attempt_at, id LIMIT $3 FOR UPDATE SKIP LOCKED) \
             RETURNING {OUTBOUND_COLS}"
        ))
        .bind(now)
        .bind(stale_after_secs as f64)
        .bind(limit.max(0))
        .bind(max_attempts)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Marks a claimed row delivered, with the provider's id for it. Only a `sending` row
    /// changes; whether it did.
    pub async fn mark_chat_outbound_sent(
        &mut self,
        id: Uuid,
        provider_message_id: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<bool, StoreError> {
        let done = sqlx::query(
            "UPDATE chat_outbound_messages SET status = 'sent', provider_message_id = $2, \
                last_error = NULL, updated_at = $3 WHERE id = $1 AND status = 'sending'",
        )
        .bind(id)
        .bind(provider_message_id)
        .bind(now)
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    /// Records a failed attempt of a claimed row: `dead` when `attempts >= max_attempts`, else
    /// `failed` due after `backoff_base_secs * 2^(attempts - 1)` (capped). Returns the new
    /// status, `None` when the row was not `sending`.
    pub async fn mark_chat_outbound_failed(
        &mut self,
        id: Uuid,
        error: &str,
        now: DateTime<Utc>,
        max_attempts: i32,
        backoff_base_secs: f64,
    ) -> Result<Option<String>, StoreError> {
        Ok(sqlx::query_scalar(
            "UPDATE chat_outbound_messages SET last_error = $2, updated_at = $3, \
                status = CASE WHEN attempts >= $4 THEN 'dead' ELSE 'failed' END, \
                next_attempt_at = $3 + make_interval(secs => \
                    LEAST($5::float8 * power(2::float8, GREATEST(attempts - 1, 0)), $6::float8)) \
             WHERE id = $1 AND status = 'sending' RETURNING status",
        )
        .bind(id)
        .bind(error)
        .bind(now)
        .bind(max_attempts)
        .bind(backoff_base_secs)
        .bind(MAX_BACKOFF_SECS)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// What a claimed row needs to be delivered: the text and the addresses of its conversation.
    pub async fn chat_delivery_targets(
        &mut self,
        message_ids: &[Uuid],
    ) -> Result<Vec<DeliveryTarget>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT m.id AS message_id, m.text, c.session_key, c.subscriber_id, \
                COALESCE(o.channel_line_id, c.channel_line_id) AS channel_line_id \
             FROM console_messages m \
             LEFT JOIN chat_outbound_messages o ON o.message_id = m.id AND o.tenant_id = m.tenant_id \
             JOIN console_conversations c ON c.id = m.conversation_id AND c.tenant_id = m.tenant_id \
             WHERE m.id = ANY($1)",
        )
        .bind(message_ids)
        .fetch_all(&mut **self)
        .await?)
    }

    /// A live message of a conversation.
    pub async fn find_chat_message(
        &mut self,
        conversation_id: Uuid,
        message_id: Uuid,
    ) -> Result<Option<ChatMessage>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {MESSAGE_COLS} FROM console_messages \
             WHERE conversation_id = $1 AND id = $2 AND deleted_at IS NULL"
        ))
        .bind(conversation_id)
        .bind(message_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Puts a `failed` or `dead` row of `message_id` (a message of `conversation_id`) back to
    /// `pending`, due now, with a fresh attempt budget; the dispatcher delivers it again.
    /// A row whose last error is Meta's 131047 (outside the 24 h window) is refused: resending
    /// cannot succeed until the customer writes again.
    pub async fn retry_chat_outbound(
        &mut self,
        conversation_id: Uuid,
        message_id: Uuid,
        now: DateTime<Utc>,
    ) -> Result<RetryOutcome, StoreError> {
        let row: Option<(Uuid, String, Option<String>)> = sqlx::query_as(
            "SELECT id, status, last_error FROM chat_outbound_messages \
             WHERE conversation_id = $1 AND message_id = $2 FOR UPDATE",
        )
        .bind(conversation_id)
        .bind(message_id)
        .fetch_optional(&mut **self)
        .await?;
        let Some((id, status, last_error)) = row else {
            return Ok(RetryOutcome::NotFound);
        };
        if !matches!(status.as_str(), "failed" | "dead") {
            return Ok(RetryOutcome::NotRetryable(status));
        }
        if last_error
            .as_deref()
            .is_some_and(|e| e.starts_with(WINDOW_CLOSED_PREFIX))
        {
            return Ok(RetryOutcome::WindowClosed);
        }
        sqlx::query(
            "UPDATE chat_outbound_messages SET status = 'pending', attempts = 0, \
                next_attempt_at = $2, last_error = NULL, updated_at = $2 WHERE id = $1",
        )
        .bind(id)
        .bind(now)
        .execute(&mut **self)
        .await?;
        Ok(RetryOutcome::Requeued)
    }
}

/// Prefix of `last_error` for Meta's 131047 ("Re-engagement message": the 24 h window is closed),
/// written by the dispatcher and by the failed-status receipt (`"<code>: <title>"`).
pub const WINDOW_CLOSED_PREFIX: &str = "131047";

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct DeliveryTarget {
    pub message_id: Uuid,
    pub text: String,
    /// The conversation's session key (the normalized waId for WhatsApp).
    pub session_key: String,
    /// The provider's own id of the customer, as it first wrote it (the original Meta number).
    pub subscriber_id: Option<String>,
    /// The line the reply was queued for (the conversation's for a row without one).
    pub channel_line_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RetryOutcome {
    Requeued,
    /// No outbox row for that message in that conversation.
    NotFound,
    /// The row is not `failed`/`dead` (the current status).
    NotRetryable(String),
    /// Refused: the 24 h window is closed.
    WindowClosed,
}
