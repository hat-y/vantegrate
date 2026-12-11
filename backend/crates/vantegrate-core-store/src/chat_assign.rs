//! Assignment, read markers and inbox views of the chat console (S37, migration 0026): who is in
//! charge of a conversation, which inbound messages a user has seen, and the per-user counts of
//! the view bar. Visibility is not restricted by assignment yet (everyone sees everything); these
//! functions only keep the data. Policies such as "replying reassigns to the replier", "closing
//! keeps the assignee" or "returning to the agent clears it" belong to the callers: they call
//! [`TenantTx::assign_chat_conversation`] (or not) at those moments.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::chat::{Actor, ChatConversation, EventSource, NewEvent};
use crate::{StoreError, TenantTx};

/// SQL predicate "conversation `conv` (a table alias) has an inbound message newer than the
/// marker of the user bound to placeholder `user`". With no marker every inbound message counts.
pub(crate) fn unread_sql(conv: &str, user: &str) -> String {
    format!(
        "EXISTS (SELECT 1 FROM console_messages m \
            WHERE m.conversation_id = {conv}.id AND m.tenant_id = {conv}.tenant_id \
              AND m.is_inbound AND m.deleted_at IS NULL \
              AND m.sent_date > COALESCE((SELECT r.last_read_message_date \
                    FROM console_conversation_reads r \
                    WHERE r.conversation_id = {conv}.id AND r.tenant_id = {conv}.tenant_id \
                      AND r.user_id = {user}), '-infinity'::timestamptz))"
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AssignOutcome {
    /// The assignment changed: the updated row and an `Assignment` event were written.
    Assigned(ChatConversation),
    /// Same user and group as before: nothing was written.
    Unchanged(ChatConversation),
    ConversationNotFound,
    /// The target user does not exist in this tenant or is inactive.
    UserUnavailable,
}

/// Counts of the view bar for one user, over open conversations (not closed, not deleted).
#[derive(Debug, Clone, Copy, PartialEq, Eq, FromRow)]
pub struct ViewCounts {
    /// Assigned to the user ("Mías").
    pub mine: i64,
    /// Assigned to nobody ("Sin asignar").
    pub unassigned: i64,
    /// Assigned to anybody ("Equipo").
    pub assigned: i64,
    /// The agent asked for a human ("Necesitan persona").
    pub needs_human: i64,
    /// The bot is in control: human-in-the-loop is off ("Con el agente").
    pub with_agent: i64,
    /// Unread for the user ("No leídas").
    pub unread: i64,
    /// All open ("Abiertas").
    pub open: i64,
}

/// An active user of the tenant (candidate to be an operator).
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ChatUserRow {
    pub id: Uuid,
    pub display_name: String,
    pub email: String,
}

impl TenantTx {
    /// Active users of the tenant by (display name, id): the candidates of the operators list (the
    /// caller keeps those whose effective capabilities include a console tool).
    pub async fn list_active_chat_users(&mut self) -> Result<Vec<ChatUserRow>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, display_name, email FROM users WHERE is_active ORDER BY display_name, id",
        )
        .fetch_all(&mut **self)
        .await?)
    }

    /// Assigns the conversation to `user` (or to nobody with `None`) and/or a group key. Under a
    /// row lock: when neither the user nor the group changes nothing is written (no event, same
    /// `assigned_at`); otherwise the three columns and an `Assignment` event (previous/new value =
    /// the user ids, `None` for nobody; the new group key as detail) are written in this
    /// transaction. `assigned_at` is `now` while a user or group is set and cleared when both are
    /// `None`.
    pub async fn assign_chat_conversation(
        &mut self,
        conversation_id: Uuid,
        user: Option<Uuid>,
        group: Option<&str>,
        actor: &Actor,
        now: DateTime<Utc>,
    ) -> Result<AssignOutcome, StoreError> {
        let current: Option<ChatConversation> = sqlx::query_as(&format!(
            "SELECT {} FROM console_conversations \
             WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
            crate::chat::CONV_COLS
        ))
        .bind(conversation_id)
        .fetch_optional(&mut **self)
        .await?;
        let Some(current) = current else {
            return Ok(AssignOutcome::ConversationNotFound);
        };
        if current.assigned_user_id == user && current.assignment_group_key.as_deref() == group {
            return Ok(AssignOutcome::Unchanged(current));
        }
        if let Some(user) = user {
            let usable: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND is_active)",
            )
            .bind(user)
            .fetch_one(&mut **self)
            .await?;
            if !usable {
                return Ok(AssignOutcome::UserUnavailable);
            }
        }
        let assigned_at = (user.is_some() || group.is_some()).then_some(now);
        let updated: ChatConversation = sqlx::query_as(&format!(
            "UPDATE console_conversations SET assigned_user_id = $2, \
                assignment_group_key = $3, assigned_at = $4, updated_at = clock_timestamp() \
             WHERE id = $1 RETURNING {}",
            crate::chat::CONV_COLS
        ))
        .bind(conversation_id)
        .bind(user)
        .bind(group)
        .bind(assigned_at)
        .fetch_one(&mut **self)
        .await?;
        let previous = current.assigned_user_id.map(|u| u.to_string());
        let new = user.map(|u| u.to_string());
        let external_id = Uuid::now_v7().to_string();
        self.record_chat_event(&NewEvent {
            conversation_id,
            related_message_id: None,
            event_type: "Assignment",
            event_detail: group,
            actor: Some(actor),
            rating: None,
            previous_value: previous.as_deref(),
            new_value: new.as_deref(),
            source: EventSource::Agent,
            external_id: &external_id,
        })
        .await?;
        Ok(AssignOutcome::Assigned(updated))
    }

    /// Records that `user` has seen the conversation's inbound messages up to `up_to` (the
    /// `sent_date` of the newest one shown). The marker only moves forward: an older `up_to`
    /// changes nothing. Whether the conversation exists (not deleted).
    pub async fn mark_chat_read(
        &mut self,
        conversation_id: Uuid,
        user: Uuid,
        up_to: DateTime<Utc>,
    ) -> Result<bool, StoreError> {
        let stored: Option<bool> = sqlx::query_scalar(
            "INSERT INTO console_conversation_reads \
                (tenant_id, conversation_id, user_id, last_read_message_date) \
             SELECT c.tenant_id, c.id, $2, $3 FROM console_conversations c \
             WHERE c.id = $1 AND c.deleted_at IS NULL \
             ON CONFLICT (tenant_id, conversation_id, user_id) DO UPDATE SET \
                last_read_message_date = GREATEST( \
                    console_conversation_reads.last_read_message_date, \
                    EXCLUDED.last_read_message_date), \
                updated_at = clock_timestamp() \
             RETURNING true",
        )
        .bind(conversation_id)
        .bind(user)
        .bind(up_to)
        .fetch_optional(&mut **self)
        .await?;
        Ok(stored.is_some())
    }

    /// Which of `conversation_ids` are unread for `user`.
    pub async fn unread_chat_conversations(
        &mut self,
        user: Uuid,
        conversation_ids: &[Uuid],
    ) -> Result<Vec<Uuid>, StoreError> {
        let unread = unread_sql("c", "$1");
        Ok(sqlx::query_scalar(&format!(
            "SELECT c.id FROM console_conversations c \
             WHERE c.id = ANY($2) AND c.deleted_at IS NULL AND {unread} ORDER BY c.id"
        ))
        .bind(user)
        .bind(conversation_ids)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The view bar counts for `user` in one aggregate query over open conversations.
    pub async fn chat_view_counts(&mut self, user: Uuid) -> Result<ViewCounts, StoreError> {
        self.chat_view_counts_in(user, false).await
    }

    /// [`Self::chat_view_counts`]; with `arconte_only` over the conversations that carry a live
    /// Arconte document only.
    pub async fn chat_view_counts_in(
        &mut self,
        user: Uuid,
        arconte_only: bool,
    ) -> Result<ViewCounts, StoreError> {
        let unread = unread_sql("c", "$1");
        Ok(sqlx::query_as(&format!(
            "SELECT count(*) FILTER (WHERE c.assigned_user_id = $1) AS mine, \
                    count(*) FILTER (WHERE c.assigned_user_id IS NULL) AS unassigned, \
                    count(*) FILTER (WHERE c.assigned_user_id IS NOT NULL) AS assigned, \
                    count(*) FILTER (WHERE c.needs_human_intervention) AS needs_human, \
                    count(*) FILTER (WHERE NOT c.is_human_in_the_loop) AS with_agent, \
                    count(*) FILTER (WHERE {unread}) AS unread, \
                    count(*) AS open \
             FROM console_conversations c WHERE c.deleted_at IS NULL AND NOT c.is_closed \
               AND (NOT $2 OR EXISTS (SELECT 1 FROM arconte_documents d \
                    WHERE d.conversation_id = c.id AND d.deleted_at IS NULL))"
        ))
        .bind(user)
        .bind(arconte_only)
        .fetch_one(&mut **self)
        .await?)
    }
}
