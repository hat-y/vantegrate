//! The messages the AI summary reads (T65, ADR-0001 D60).

use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx};

/// What the summary prompt needs of one message.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct SummaryMessage {
    pub text: String,
    pub is_inbound: bool,
    pub display_name: Option<String>,
}

impl TenantTx {
    /// The first `limit` visible messages of a conversation, oldest first (TS `listMessages` with
    /// `limit: 100`): the contact's (`channel`), the bot's and the operators', never `system` lines
    /// (internal notes) nor soft-deleted rows.
    pub async fn list_chat_summary_messages(
        &mut self,
        conversation_id: Uuid,
        limit: i64,
    ) -> Result<Vec<SummaryMessage>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT text, is_inbound, display_name FROM console_messages \
             WHERE conversation_id = $1 AND deleted_at IS NULL \
               AND source IN ('channel', 'bot', 'human') \
             ORDER BY sent_date, id LIMIT $2",
        )
        .bind(conversation_id)
        .bind(limit.max(0))
        .fetch_all(&mut **self)
        .await?)
    }
}
