//! The Arconte side of the chat console (T11/T13 of arconte-os, migration 0040): the scope "has at
//! least one live Arconte document", the latest document of each conversation and the counts of
//! Arconte's views (by the latest document's status). The list itself is the chat console's
//! (`ConversationFilter::arconte`). Everything runs in a [`TenantTx`] (RLS binds the tenant).

use sqlx::FromRow;
use uuid::Uuid;

use crate::arconte_documents::{ArconteDocumentRow, DOC_COLS};
use crate::{StoreError, TenantTx};

/// The newest live document of a conversation and how many it carries.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ArconteLatestRow {
    pub conversation_id: Uuid,
    pub id: Uuid,
    pub code: String,
    pub status: String,
    pub supplier_name: Option<String>,
    pub document_count: i64,
}

/// Conversations per Arconte view (a conversation counts in a view when any of its live documents
/// has that status; `mine` is by assignee).
#[derive(Debug, Clone, Copy, PartialEq, Eq, FromRow)]
pub struct ArconteViewCounts {
    pub all: i64,
    pub to_review: i64,
    pub with_error: i64,
    pub ready_to_export: i64,
    pub mine: i64,
    pub exported: i64,
}

/// What the automatic reply says about a document, read while claiming the reply.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ArconteReplyContext {
    pub conversation_id: Uuid,
    pub status: String,
    pub document_type: Option<String>,
    pub letter: Option<String>,
    pub point_of_sale: Option<String>,
    pub document_number: Option<String>,
    pub supplier_name: Option<String>,
}

impl TenantTx {
    /// Whether the conversation carries at least one live Arconte document (the scope of an
    /// Arconte-only tenant and of `scope=arconte`).
    pub async fn conversation_has_arconte_documents(
        &mut self,
        conversation_id: Uuid,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM arconte_documents \
             WHERE conversation_id = $1 AND deleted_at IS NULL)",
        )
        .bind(conversation_id)
        .fetch_one(&mut **self)
        .await?)
    }

    /// The newest live document (and the live count) of each of `conversation_ids` that has any.
    pub async fn latest_arconte_documents(
        &mut self,
        conversation_ids: &[Uuid],
    ) -> Result<Vec<ArconteLatestRow>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT DISTINCT ON (d.conversation_id) d.conversation_id, d.id, d.code, d.status, \
                    d.supplier_name, count(*) OVER (PARTITION BY d.conversation_id) AS document_count \
             FROM arconte_documents d \
             WHERE d.conversation_id = ANY($1) AND d.deleted_at IS NULL \
             ORDER BY d.conversation_id, d.created_at DESC, d.id DESC",
        )
        .bind(conversation_ids)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The numbers of the view bar for `user`, over every conversation with a live document.
    pub async fn arconte_view_counts(
        &mut self,
        user: Uuid,
    ) -> Result<ArconteViewCounts, StoreError> {
        Ok(sqlx::query_as(
            "WITH per AS ( \
                SELECT c.id, c.assigned_user_id, \
                       (SELECT d.status FROM arconte_documents d \
                        WHERE d.conversation_id = c.id AND d.deleted_at IS NULL \
                        ORDER BY d.created_at DESC, d.id DESC LIMIT 1) AS latest \
                FROM console_conversations c WHERE c.deleted_at IS NULL) \
             SELECT count(*) AS \"all\", \
                    count(*) FILTER (WHERE latest = 'review') AS to_review, \
                    count(*) FILTER (WHERE latest = 'error') AS with_error, \
                    count(*) FILTER (WHERE latest = 'approved') AS ready_to_export, \
                    count(*) FILTER (WHERE assigned_user_id = $1) AS mine, \
                    count(*) FILTER (WHERE latest = 'exported') AS exported \
             FROM per WHERE latest IS NOT NULL",
        )
        .bind(user)
        .fetch_one(&mut **self)
        .await?)
    }

    /// The live documents linked to a conversation, oldest first.
    pub async fn list_arconte_documents_of_conversation(
        &mut self,
        conversation_id: Uuid,
    ) -> Result<Vec<ArconteDocumentRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {DOC_COLS} FROM arconte_documents \
             WHERE conversation_id = $1 AND deleted_at IS NULL ORDER BY created_at, id"
        ))
        .bind(conversation_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The document of a source reference (`None` when there is none): intake is idempotent.
    pub async fn find_arconte_document_by_reference(
        &mut self,
        source: &str,
        reference: &str,
    ) -> Result<Option<Uuid>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT id FROM arconte_documents WHERE source = $1 AND source_reference = $2",
        )
        .bind(source)
        .bind(reference)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Ties documents that have no conversation yet to `conversation_id` (the email intake does it
    /// once the mail's Console conversation exists). A document that already has one keeps it.
    pub async fn link_arconte_documents_to_conversation(
        &mut self,
        document_ids: &[Uuid],
        conversation_id: Uuid,
    ) -> Result<u64, StoreError> {
        Ok(sqlx::query(
            "UPDATE arconte_documents SET conversation_id = $2 \
             WHERE id = ANY($1) AND conversation_id IS NULL AND deleted_at IS NULL",
        )
        .bind(document_ids)
        .bind(conversation_id)
        .execute(&mut **self)
        .await?
        .rows_affected())
    }

    /// Claims the automatic reply of a document: the first caller gets what the reply needs, any
    /// later one (and a document without a conversation, a deleted one, or one whose conversation
    /// is of a receive-only channel) gets `None`.
    pub async fn claim_arconte_reply(
        &mut self,
        id: Uuid,
    ) -> Result<Option<ArconteReplyContext>, StoreError> {
        Ok(sqlx::query_as(
            "UPDATE arconte_documents SET reply_queued_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL AND conversation_id IS NOT NULL \
               AND reply_queued_at IS NULL \
               AND conversation_id IN (SELECT id FROM console_conversations WHERE channel <> 'Email') \
             RETURNING conversation_id, status, document_type, letter, point_of_sale, \
                document_number, supplier_name",
        )
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }
}
