//! Blocked contacts of the console. The identity is `(channel, session_key)`, the same one a
//! conversation uses. An active row (`unblocked_at` is null) drops inbound messages and refuses
//! replies. Unblocking keeps the row.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct BlockedContact {
    pub id: Uuid,
    pub channel: String,
    pub session_key: String,
    pub display_name: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BlockOutcome {
    Blocked(BlockedContact),
    AlreadyBlocked(BlockedContact),
    /// No live conversation with that id in this tenant.
    Missing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnblockOutcome {
    Unblocked,
    /// The contact was not blocked.
    NotBlocked,
    Missing,
}

const RETURNING: &str = "id, channel, session_key, display_name, created_at";

impl TenantTx {
    /// Whether an active block covers this contact.
    pub async fn chat_contact_is_blocked(
        &mut self,
        channel: &str,
        session_key: &str,
    ) -> Result<bool, StoreError> {
        let found: Option<i32> = sqlx::query_scalar(
            "SELECT 1 FROM chat_blocked_contacts \
             WHERE channel = $1 AND session_key = $2 AND unblocked_at IS NULL",
        )
        .bind(channel)
        .bind(session_key)
        .fetch_optional(&mut **self)
        .await?;
        Ok(found.is_some())
    }

    /// Active blocks whose session key is one of `session_keys` (the dispatcher's claimed batch).
    pub async fn active_blocks_for_sessions(
        &mut self,
        session_keys: &[String],
    ) -> Result<Vec<(String, String)>, StoreError> {
        if session_keys.is_empty() {
            return Ok(Vec::new());
        }
        Ok(sqlx::query_as(
            "SELECT channel, session_key FROM chat_blocked_contacts \
             WHERE unblocked_at IS NULL AND session_key = ANY($1)",
        )
        .bind(session_keys)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Active blocks, newest first. At most 200.
    pub async fn list_blocked_contacts(&mut self) -> Result<Vec<BlockedContact>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {RETURNING} FROM chat_blocked_contacts \
             WHERE unblocked_at IS NULL \
             ORDER BY created_at DESC, id DESC LIMIT 200"
        ))
        .fetch_all(&mut **self)
        .await?)
    }

    /// Blocks the contact of a live conversation. A second block of the same contact writes nothing.
    pub async fn block_chat_contact(
        &mut self,
        conversation_id: Uuid,
        blocked_by: Uuid,
    ) -> Result<BlockOutcome, StoreError> {
        let Some((channel, session_key, display_name)) = self.contact_of(conversation_id).await?
        else {
            return Ok(BlockOutcome::Missing);
        };
        if let Some(row) = self.active_block(&channel, &session_key).await? {
            return Ok(BlockOutcome::AlreadyBlocked(row));
        }
        let name = display_name.map(|n| n.chars().take(200).collect::<String>());
        let inserted: Option<BlockedContact> = sqlx::query_as(&format!(
            "INSERT INTO chat_blocked_contacts \
               (id, tenant_id, channel, session_key, display_name, blocked_by) \
             VALUES ($1, $2, $3, $4, $5, $6) \
             ON CONFLICT (tenant_id, channel, session_key) WHERE unblocked_at IS NULL \
             DO NOTHING RETURNING {RETURNING}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(&channel)
        .bind(&session_key)
        .bind(&name)
        .bind(blocked_by)
        .fetch_optional(&mut **self)
        .await?;
        if let Some(row) = inserted {
            return Ok(BlockOutcome::Blocked(row));
        }
        let row = self
            .active_block(&channel, &session_key)
            .await?
            .expect("the unique index lost the race to a row that is now active");
        Ok(BlockOutcome::AlreadyBlocked(row))
    }

    /// Clears one active block by its own id. `false` when that row is missing or already cleared.
    pub async fn unblock_blocked_contact(
        &mut self,
        id: Uuid,
        unblocked_by: Uuid,
    ) -> Result<bool, StoreError> {
        let done = sqlx::query(
            "UPDATE chat_blocked_contacts \
             SET unblocked_at = clock_timestamp(), unblocked_by = $2 \
             WHERE id = $1 AND unblocked_at IS NULL",
        )
        .bind(id)
        .bind(unblocked_by)
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    /// Clears the active block of the conversation's contact. A repeat writes nothing.
    pub async fn unblock_chat_contact(
        &mut self,
        conversation_id: Uuid,
        unblocked_by: Uuid,
    ) -> Result<UnblockOutcome, StoreError> {
        let Some((channel, session_key, _)) = self.contact_of(conversation_id).await? else {
            return Ok(UnblockOutcome::Missing);
        };
        let done = sqlx::query(
            "UPDATE chat_blocked_contacts \
             SET unblocked_at = clock_timestamp(), unblocked_by = $3 \
             WHERE channel = $1 AND session_key = $2 AND unblocked_at IS NULL",
        )
        .bind(channel)
        .bind(session_key)
        .bind(unblocked_by)
        .execute(&mut **self)
        .await?;
        Ok(if done.rows_affected() == 0 {
            UnblockOutcome::NotBlocked
        } else {
            UnblockOutcome::Unblocked
        })
    }

    async fn contact_of(
        &mut self,
        conversation_id: Uuid,
    ) -> Result<Option<(String, String, Option<String>)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT channel, session_key, display_name FROM console_conversations \
             WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(conversation_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    async fn active_block(
        &mut self,
        channel: &str,
        session_key: &str,
    ) -> Result<Option<BlockedContact>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {RETURNING} FROM chat_blocked_contacts \
             WHERE channel = $1 AND session_key = $2 AND unblocked_at IS NULL"
        ))
        .bind(channel)
        .bind(session_key)
        .fetch_optional(&mut **self)
        .await?)
    }
}
