//! The Arconte console (T11 of arconte-os, migration 0040): the chat console's conversations that
//! carry at least one live Arconte document, with the latest document of each and the counts of
//! Arconte's views. Everything runs in a [`TenantTx`] (RLS binds the tenant); the conversation
//! columns are the chat console's own ([`ChatConversation`]), so the DTO of the console is reused.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::arconte_documents::{ArconteDocumentRow, DOC_COLS};
use crate::chat::{CONV_COLS, ChatChannel, ChatConversation, Page};
use crate::{StoreError, TenantTx};

/// Filters of the Arconte console list. Every filter is an AND; the document filters (`status`,
/// `supplier`) match when ANY live document of the conversation does.
#[derive(Debug, Clone, Default)]
pub struct ArconteConversationFilter {
    pub channel: Option<ChatChannel>,
    /// A document status key (`review`, `error`, `approved`, `exported`...).
    pub document_status: Option<String>,
    /// Case-insensitive substring of a document's supplier name.
    pub supplier: Option<String>,
    /// Case-insensitive substring of the conversation (name, session key, preview) or of a
    /// document (code, supplier, file name).
    pub search: Option<String>,
    pub assigned_to: Option<Uuid>,
    /// Keyset position: `(last_message_date, id)` of the last row of the previous page.
    pub after: Option<(DateTime<Utc>, Uuid)>,
}

/// A conversation with its latest live document.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ArconteConversationRow {
    #[sqlx(flatten)]
    pub conversation: ChatConversation,
    pub latest_code: String,
    pub latest_status: String,
    pub latest_supplier: Option<String>,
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
    /// Page of conversations with at least one live document, newest message first.
    pub async fn list_arconte_conversations(
        &mut self,
        f: &ArconteConversationFilter,
        limit: i64,
    ) -> Result<Page<ArconteConversationRow>, StoreError> {
        let cols = CONV_COLS
            .split(", ")
            .map(|c| format!("c.{}", c.trim()))
            .collect::<Vec<_>>()
            .join(", ");
        let rows: Vec<ArconteConversationRow> = sqlx::query_as(&format!(
            "SELECT {cols}, l.latest_code, l.latest_status, l.latest_supplier, l.document_count \
             FROM console_conversations c \
             JOIN LATERAL ( \
                SELECT d.code AS latest_code, d.status AS latest_status, \
                       d.supplier_name AS latest_supplier, count(*) OVER () AS document_count \
                FROM arconte_documents d \
                WHERE d.conversation_id = c.id AND d.deleted_at IS NULL \
                ORDER BY d.created_at DESC, d.id DESC LIMIT 1) l ON true \
             WHERE c.deleted_at IS NULL \
               AND ($1::text IS NULL OR c.channel = $1) \
               AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM arconte_documents d \
                    WHERE d.conversation_id = c.id AND d.deleted_at IS NULL AND d.status = $2)) \
               AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM arconte_documents d \
                    WHERE d.conversation_id = c.id AND d.deleted_at IS NULL \
                      AND strpos(lower(COALESCE(d.supplier_name, '')), lower($3)) > 0)) \
               AND ($4::text IS NULL \
                    OR strpos(lower(COALESCE(c.display_name, '')), lower($4)) > 0 \
                    OR strpos(lower(c.session_key), lower($4)) > 0 \
                    OR strpos(lower(COALESCE(c.last_message_preview, '')), lower($4)) > 0 \
                    OR EXISTS (SELECT 1 FROM arconte_documents d \
                        WHERE d.conversation_id = c.id AND d.deleted_at IS NULL \
                          AND (strpos(lower(d.code), lower($4)) > 0 \
                            OR strpos(lower(COALESCE(d.supplier_name, '')), lower($4)) > 0 \
                            OR strpos(lower(COALESCE(d.file_name, '')), lower($4)) > 0))) \
               AND ($5::uuid IS NULL OR c.assigned_user_id = $5) \
               AND ($6::timestamptz IS NULL \
                    OR (c.last_message_date, c.id) < ($6::timestamptz, $7::uuid)) \
             ORDER BY c.last_message_date DESC, c.id DESC \
             LIMIT $8"
        ))
        .bind(f.channel.map(ChatChannel::as_str))
        .bind(f.document_status.as_deref())
        .bind(f.supplier.as_deref())
        .bind(f.search.as_deref())
        .bind(f.assigned_to)
        .bind(f.after.map(|a| a.0))
        .bind(f.after.map(|a| a.1))
        .bind(limit.max(0) + 1)
        .fetch_all(&mut **self)
        .await?;
        Ok(Page::from_rows(rows, limit))
    }

    /// The numbers of the view bar for `user`, over every conversation with a live document.
    pub async fn arconte_view_counts(
        &mut self,
        user: Uuid,
    ) -> Result<ArconteViewCounts, StoreError> {
        Ok(sqlx::query_as(
            "WITH per AS ( \
                SELECT c.id, c.assigned_user_id, \
                       bool_or(d.status = 'review') AS review, \
                       bool_or(d.status = 'error') AS error, \
                       bool_or(d.status = 'approved') AS approved, \
                       bool_or(d.status = 'exported') AS exported \
                FROM console_conversations c \
                JOIN arconte_documents d ON d.conversation_id = c.id AND d.deleted_at IS NULL \
                WHERE c.deleted_at IS NULL GROUP BY c.id, c.assigned_user_id) \
             SELECT count(*) AS \"all\", \
                    count(*) FILTER (WHERE review) AS to_review, \
                    count(*) FILTER (WHERE error) AS with_error, \
                    count(*) FILTER (WHERE approved) AS ready_to_export, \
                    count(*) FILTER (WHERE assigned_user_id = $1) AS mine, \
                    count(*) FILTER (WHERE exported) AS exported \
             FROM per",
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

    /// Claims the automatic reply of a document: the first caller gets what the reply needs, any
    /// later one (and a document without a conversation, or a deleted one) gets `None`.
    pub async fn claim_arconte_reply(
        &mut self,
        id: Uuid,
    ) -> Result<Option<ArconteReplyContext>, StoreError> {
        Ok(sqlx::query_as(
            "UPDATE arconte_documents SET reply_queued_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL AND conversation_id IS NOT NULL \
               AND reply_queued_at IS NULL \
             RETURNING conversation_id, status, document_type, letter, point_of_sale, \
                document_number, supplier_name",
        )
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }
}
