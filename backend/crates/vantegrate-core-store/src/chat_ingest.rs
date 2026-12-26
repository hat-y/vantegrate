//! Store side of the Meta webhook (T63, ADR-0001 D55): look a conversation up by its session key
//! and apply a provider delivery receipt to the outbox row the dispatcher (T66) filled in.

use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::chat::{CONV_COLS, ChatChannel, ChatConversation, ChatMessage, MESSAGE_COLS, Page};
use crate::{StoreError, TenantTx};

/// A delivery receipt of the provider, already parsed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeliveryReport<'a> {
    /// `sent`: nothing to record (the dispatcher wrote `sent` when the provider accepted the
    /// message).
    Progress,
    /// `delivered`: reached the customer's device. Sets `delivered_at` once.
    Delivered,
    /// `read`: the customer opened it. Sets `read_at` once (and `delivered_at` when a `delivered`
    /// receipt was lost or arrived later: a read message was delivered).
    Read,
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
    /// A `delivered`/`read` receipt was applied (a replay or an older state changes nothing and
    /// reports `Unchanged`).
    Recorded,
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

    /// The messages of a conversation a contact may see (the public web chat, T64): the contact's
    /// own, the bot's and the operators' replies; never `system` lines (needs-human notes, internal
    /// events). Oldest first by (sent_date, id); `after` is the polling cursor.
    pub async fn list_chat_messages_visible_to_contact(
        &mut self,
        conversation_id: Uuid,
        after: Option<(DateTime<Utc>, Uuid)>,
        limit: i64,
    ) -> Result<Page<ChatMessage>, StoreError> {
        let rows: Vec<ChatMessage> = sqlx::query_as(&format!(
            "SELECT {MESSAGE_COLS} FROM console_messages \
             WHERE conversation_id = $1 AND deleted_at IS NULL \
               AND source IN ('channel', 'bot', 'human') \
               AND ($2::timestamptz IS NULL OR (sent_date, id) > ($2::timestamptz, $3::uuid)) \
             ORDER BY sent_date, id LIMIT $4"
        ))
        .bind(conversation_id)
        .bind(after.map(|a| a.0))
        .bind(after.map(|a| a.1))
        .bind(limit.max(0) + 1)
        .fetch_all(&mut **self)
        .await?;
        Ok(Page::from_rows(rows, limit))
    }

    /// Whether `line` may report on the reply with this provider id: its conversation came in by
    /// that line, or has none recorded and `or_unrecorded`.
    pub async fn chat_reply_is_of_line(
        &mut self,
        provider_message_id: &str,
        line: Uuid,
        or_unrecorded: bool,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM chat_outbound_messages o \
             JOIN console_conversations c ON c.id = o.conversation_id AND c.tenant_id = o.tenant_id \
             WHERE o.provider_message_id = $1 \
               AND (c.channel_line_id = $2 OR (c.channel_line_id IS NULL AND $3)))",
        )
        .bind(provider_message_id)
        .bind(line)
        .bind(or_unrecorded)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Applies a receipt to the outbox row whose `provider_message_id` is `provider_message_id`.
    /// A `Failed` receipt turns a `sending`/`sent`/`failed` row into `failed` with
    /// `last_error = "<code>: <title>"` and removes it from the retry schedule; a `dead` row and
    /// `sent` receipts change nothing. `Delivered`/`Read` set `delivered_at`/`read_at` once.
    /// Replays are idempotent.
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
        let (code, title) = match report {
            DeliveryReport::Progress => return Ok(DeliveryOutcome::Unchanged),
            DeliveryReport::Delivered | DeliveryReport::Read => {
                // The first value wins: a replay or an out-of-order receipt never moves a
                // timestamp, and `read` never leaves `delivered_at` empty.
                let read = matches!(report, DeliveryReport::Read);
                let changed = sqlx::query(
                    "UPDATE chat_outbound_messages SET \
                        delivered_at = COALESCE(delivered_at, $2), \
                        read_at = CASE WHEN $3 THEN COALESCE(read_at, $2) ELSE read_at END, \
                        updated_at = $2 \
                     WHERE id = $1 AND (delivered_at IS NULL OR ($3 AND read_at IS NULL))",
                )
                .bind(id)
                .bind(now)
                .bind(read)
                .execute(&mut **self)
                .await?;
                return Ok(if changed.rows_affected() == 1 {
                    DeliveryOutcome::Recorded
                } else {
                    DeliveryOutcome::Unchanged
                });
            }
            DeliveryReport::Failed { code, title } => (code, title),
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
