//! VantiOS attachments (vantios-knowledge S8, migration 0058): the files of a message. The bytes
//! live in object storage (module `vantios`); `stored_objects` (0021) says which tenant owns the
//! key and `ai_attachments` ties it to a conversation. Every function runs in the tenant
//! transaction, and every read is scoped to the caller's own user id, so nobody reads another
//! person's file and another tenant's id is simply not found (RLS).
//!
//! A file is PENDING (`message_id` is `None`) from its upload until the message that carries it
//! is sent; [`TenantTx::link_ai_attachments`] sets the message once.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

/// What the caller knows after the bytes are stored.
pub struct NewAiAttachment<'a> {
    pub thread_id: Uuid,
    pub user_id: Uuid,
    /// A `stored_objects` row of module `vantios`, recorded in the same transaction.
    pub stored_object_id: Uuid,
    pub file_name: &'a str,
    /// `image`, `pdf`, `docx` or `text`.
    pub kind: &'a str,
    pub content_type: &'a str,
    pub size_bytes: i64,
}

/// An attachment with the key of its object (never the bytes).
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct AiAttachment {
    pub id: Uuid,
    pub thread_id: Uuid,
    pub message_id: Option<Uuid>,
    pub user_id: Uuid,
    pub stored_object_id: Uuid,
    pub object_key: String,
    pub file_name: String,
    pub kind: String,
    pub content_type: String,
    pub size_bytes: i64,
    pub created_at: DateTime<Utc>,
}

const COLUMNS: &str = "a.id, a.thread_id, a.message_id, a.user_id, a.stored_object_id, \
                       so.object_key, a.file_name, a.kind, a.content_type, a.size_bytes, \
                       a.created_at";
/// Live objects only: a soft-deleted stored object is gone.
const FROM: &str = "FROM ai_attachments a \
                    JOIN stored_objects so ON so.id = a.stored_object_id \
                         AND so.tenant_id = a.tenant_id AND so.deleted_at IS NULL \
                    JOIN ai_threads t ON t.id = a.thread_id AND t.tenant_id = a.tenant_id \
                         AND t.deleted_at IS NULL";

impl TenantTx {
    /// Adds a pending file, unless the person already has `max_pending` of them in the
    /// conversation (`None`). The conversation row is locked first, so two uploads at the same
    /// time cannot both slip under the limit.
    pub async fn insert_ai_attachment(
        &mut self,
        a: &NewAiAttachment<'_>,
        max_pending: i64,
    ) -> Result<Option<AiAttachment>, StoreError> {
        sqlx::query("SELECT 1 FROM ai_threads WHERE id = $1 FOR UPDATE")
            .bind(a.thread_id)
            .execute(&mut **self)
            .await?;
        if self
            .count_pending_ai_attachments(a.thread_id, a.user_id)
            .await?
            >= max_pending
        {
            return Ok(None);
        }
        let id = new_id();
        sqlx::query(
            "INSERT INTO ai_attachments \
               (id, tenant_id, thread_id, user_id, stored_object_id, file_name, kind, \
                content_type, size_bytes) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(a.thread_id)
        .bind(a.user_id)
        .bind(a.stored_object_id)
        .bind(a.file_name)
        .bind(a.kind)
        .bind(a.content_type)
        .bind(a.size_bytes)
        .execute(&mut **self)
        .await?;
        Ok(Some(
            sqlx::query_as(&format!("SELECT {COLUMNS} {FROM} WHERE a.id = $1"))
                .bind(id)
                .fetch_one(&mut **self)
                .await?,
        ))
    }

    /// Files of this person in this conversation that no message carries yet.
    pub async fn count_pending_ai_attachments(
        &mut self,
        thread_id: Uuid,
        user_id: Uuid,
    ) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT count(*) FROM ai_attachments a \
             JOIN stored_objects so ON so.id = a.stored_object_id \
                  AND so.tenant_id = a.tenant_id AND so.deleted_at IS NULL \
             WHERE a.thread_id = $1 AND a.user_id = $2 AND a.message_id IS NULL",
        )
        .bind(thread_id)
        .bind(user_id)
        .fetch_one(&mut **self)
        .await?)
    }

    /// One file of the caller (pending or sent); `None` for an unknown id, somebody else's file,
    /// a deleted conversation and another tenant's id.
    pub async fn find_ai_attachment(
        &mut self,
        id: Uuid,
        user_id: Uuid,
    ) -> Result<Option<AiAttachment>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {COLUMNS} {FROM} WHERE a.id = $1 AND a.user_id = $2"
        ))
        .bind(id)
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// The caller's pending files of the conversation among `ids`, in the order of `ids`.
    pub async fn find_pending_ai_attachments(
        &mut self,
        thread_id: Uuid,
        user_id: Uuid,
        ids: &[Uuid],
    ) -> Result<Vec<AiAttachment>, StoreError> {
        let mut rows: Vec<AiAttachment> = sqlx::query_as(&format!(
            "SELECT {COLUMNS} {FROM} \
             WHERE a.id = ANY($1) AND a.thread_id = $2 AND a.user_id = $3 \
               AND a.message_id IS NULL"
        ))
        .bind(ids)
        .bind(thread_id)
        .bind(user_id)
        .fetch_all(&mut **self)
        .await?;
        rows.sort_by_key(|r| ids.iter().position(|i| *i == r.id));
        Ok(rows)
    }

    /// Ties the pending files `ids` to `message_id`; returns how many were linked. A file that is
    /// already linked (or not the caller's, or of another conversation) is left alone, so the
    /// count tells the caller whether every id was accepted.
    pub async fn link_ai_attachments(
        &mut self,
        message_id: Uuid,
        thread_id: Uuid,
        user_id: Uuid,
        ids: &[Uuid],
    ) -> Result<u64, StoreError> {
        Ok(sqlx::query(
            "UPDATE ai_attachments SET message_id = $1 \
             WHERE id = ANY($2) AND thread_id = $3 AND user_id = $4 AND message_id IS NULL",
        )
        .bind(message_id)
        .bind(ids)
        .bind(thread_id)
        .bind(user_id)
        .execute(&mut **self)
        .await?
        .rows_affected())
    }

    /// The files of the messages already sent in a conversation, oldest first.
    pub async fn list_ai_attachments_of_thread(
        &mut self,
        thread_id: Uuid,
    ) -> Result<Vec<AiAttachment>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {COLUMNS} {FROM} \
             WHERE a.thread_id = $1 AND a.message_id IS NOT NULL \
             ORDER BY a.created_at, a.id"
        ))
        .bind(thread_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Removes a file the caller uploaded and never sent (the chip was removed). Returns its
    /// object key so the caller deletes the bucket copy; `None` when there is no such pending
    /// file (a sent file stays with its message).
    pub async fn delete_pending_ai_attachment(
        &mut self,
        id: Uuid,
        user_id: Uuid,
    ) -> Result<Option<String>, StoreError> {
        let stored: Option<Uuid> = sqlx::query_scalar(
            "DELETE FROM ai_attachments WHERE id = $1 AND user_id = $2 AND message_id IS NULL \
             RETURNING stored_object_id",
        )
        .bind(id)
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?;
        let Some(stored) = stored else {
            return Ok(None);
        };
        let key: String = sqlx::query_scalar(
            "UPDATE stored_objects SET deleted_at = clock_timestamp() \
             WHERE id = $1 RETURNING object_key",
        )
        .bind(stored)
        .fetch_one(&mut **self)
        .await?;
        Ok(Some(key))
    }
}
