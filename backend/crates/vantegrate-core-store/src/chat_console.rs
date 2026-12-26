//! Read helpers and grants of the chat console API (T61, ADR-0001 D54). Policies stay in the HTTP
//! layer; these only fetch what the console shows next to a conversation.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use uuid::Uuid;
use vantegrate_core_types::chat::{CONSOLE_TOOLS, TOOL_SEND, TOOL_TRANSFER};
use vantegrate_core_types::grants::{Action, ActionMask};

use crate::chat::{Actor, CONV_COLS, ChatConversation, EventSource, NewEvent};
use crate::{StoreError, TenantTx, new_id};

/// What the console shows about the delivery of one outgoing message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeliveryInfo {
    /// `pending`, `sending`, `sent`, `failed` or `dead`.
    pub status: String,
    pub delivered_at: Option<DateTime<Utc>>,
    pub read_at: Option<DateTime<Utc>>,
    /// Why it failed; only for `failed` and `dead`.
    pub last_error: Option<String>,
}

impl TenantTx {
    /// The conversation under a row lock (`None` when missing or deleted): the console reads the
    /// state it decides on and writes it in the same transaction.
    /// How many times a person wrote in the conversation or closed it: a number that only grows.
    pub async fn chat_person_marks(&mut self, conversation: Uuid) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT (SELECT count(*) FROM console_messages \
                     WHERE tenant_id = $1 AND conversation_id = $2 AND is_human_message) \
                  + (SELECT count(*) FROM console_events \
                     WHERE tenant_id = $1 AND conversation_id = $2 AND event_type = 'Closed')",
        )
        .bind(self.tenant_id)
        .bind(conversation)
        .fetch_one(&mut **self)
        .await?)
    }

    /// The customer the assistant resolved in the conversation (T28b5).
    pub async fn agent_customer(&mut self, conversation: Uuid) -> Result<Option<Uuid>, StoreError> {
        let stored: Option<Option<Uuid>> = sqlx::query_scalar(
            "SELECT agent_customer_id FROM console_conversations WHERE tenant_id = $1 AND id = $2",
        )
        .bind(self.tenant_id)
        .bind(conversation)
        .fetch_optional(&mut **self)
        .await?;
        Ok(stored.flatten())
    }

    pub async fn set_agent_customer(
        &mut self,
        conversation: Uuid,
        customer: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE console_conversations SET agent_customer_id = $3 \
             WHERE tenant_id = $1 AND id = $2",
        )
        .bind(self.tenant_id)
        .bind(conversation)
        .bind(customer)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The turn in which the assistant itself handed the conversation to a person.
    pub async fn agent_handover_turn(
        &mut self,
        conversation: Uuid,
    ) -> Result<Option<Uuid>, StoreError> {
        let stored: Option<Option<Uuid>> = sqlx::query_scalar(
            "SELECT agent_handover_turn FROM console_conversations \
             WHERE tenant_id = $1 AND id = $2",
        )
        .bind(self.tenant_id)
        .bind(conversation)
        .fetch_optional(&mut **self)
        .await?;
        Ok(stored.flatten())
    }

    pub async fn set_agent_handover_turn(
        &mut self,
        conversation: Uuid,
        turn: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE console_conversations SET agent_handover_turn = $3 \
             WHERE tenant_id = $1 AND id = $2",
        )
        .bind(self.tenant_id)
        .bind(conversation)
        .bind(turn)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn lock_chat_conversation(
        &mut self,
        id: Uuid,
    ) -> Result<Option<ChatConversation>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {CONV_COLS} FROM console_conversations \
             WHERE id = $1 AND deleted_at IS NULL FOR UPDATE"
        ))
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Runs the folder rules inside a savepoint so a rule failure cannot poison the transaction:
    /// the outer `Err` is a broken transaction (fatal); the inner `Err` is the rule failure, whose
    /// partial writes were rolled back to the savepoint, so the caller may log it and commit the
    /// rest (TS treated folder-rule failures as non-fatal).
    pub async fn apply_chat_folder_rules_isolated(
        &mut self,
        conversation_id: Uuid,
    ) -> Result<Result<Option<Uuid>, StoreError>, StoreError> {
        sqlx::query("SAVEPOINT chat_folder_rules")
            .execute(&mut **self)
            .await?;
        match self.apply_chat_folder_rules(conversation_id).await {
            Ok(moved) => {
                sqlx::query("RELEASE SAVEPOINT chat_folder_rules")
                    .execute(&mut **self)
                    .await?;
                Ok(Ok(moved))
            }
            Err(rule_error) => {
                sqlx::query("ROLLBACK TO SAVEPOINT chat_folder_rules")
                    .execute(&mut **self)
                    .await?;
                Ok(Err(rule_error))
            }
        }
    }

    /// Latest `Rating` event value per conversation (conversations never rated are absent).
    pub async fn latest_chat_ratings(
        &mut self,
        conversation_ids: &[Uuid],
    ) -> Result<HashMap<Uuid, i16>, StoreError> {
        let rows: Vec<(Uuid, i16)> = sqlx::query_as(
            "SELECT DISTINCT ON (conversation_id) conversation_id, rating FROM console_events \
             WHERE event_type = 'Rating' AND rating IS NOT NULL AND conversation_id = ANY($1) \
             ORDER BY conversation_id, created_at DESC, id DESC",
        )
        .bind(conversation_ids)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows.into_iter().collect())
    }

    /// Display names of users of this tenant.
    pub async fn chat_user_names(
        &mut self,
        user_ids: &[Uuid],
    ) -> Result<HashMap<Uuid, String>, StoreError> {
        let rows: Vec<(Uuid, String)> =
            sqlx::query_as("SELECT id, display_name FROM users WHERE id = ANY($1)")
                .bind(user_ids)
                .fetch_all(&mut **self)
                .await?;
        Ok(rows.into_iter().collect())
    }

    /// Outbox state per message (inbound messages have no row).
    pub async fn chat_delivery_statuses(
        &mut self,
        message_ids: &[Uuid],
    ) -> Result<HashMap<Uuid, DeliveryInfo>, StoreError> {
        #[derive(sqlx::FromRow)]
        struct Row {
            message_id: Uuid,
            status: String,
            delivered_at: Option<DateTime<Utc>>,
            read_at: Option<DateTime<Utc>>,
            last_error: Option<String>,
        }
        let rows: Vec<Row> = sqlx::query_as(
            "SELECT message_id, status, delivered_at, read_at, \
                CASE WHEN status IN ('failed', 'dead') THEN last_error END AS last_error \
             FROM chat_outbound_messages WHERE message_id = ANY($1)",
        )
        .bind(message_ids)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(|r| {
                (
                    r.message_id,
                    DeliveryInfo {
                        status: r.status,
                        delivered_at: r.delivered_at,
                        read_at: r.read_at,
                        last_error: r.last_error,
                    },
                )
            })
            .collect())
    }

    /// Display name of each line (`channel_lines`) among `line_ids`.
    pub async fn chat_line_labels(
        &mut self,
        line_ids: &[Uuid],
    ) -> Result<HashMap<Uuid, String>, StoreError> {
        let rows: Vec<(Uuid, String)> =
            sqlx::query_as("SELECT id, display_name FROM channel_lines WHERE id = ANY($1)")
                .bind(line_ids)
                .fetch_all(&mut **self)
                .await?;
        Ok(rows.into_iter().collect())
    }

    /// Records the line an inbound message sent at `sent` arrived through (the Meta webhook). The
    /// newest message wins: one older than another already stored does not move the line. Whether
    /// the line changed.
    pub async fn set_chat_conversation_line(
        &mut self,
        conversation_id: Uuid,
        line_id: Uuid,
        sent: DateTime<Utc>,
    ) -> Result<bool, StoreError> {
        let done = sqlx::query(
            "UPDATE console_conversations SET channel_line_id = $2 \
             WHERE id = $1 AND deleted_at IS NULL AND channel_line_id IS DISTINCT FROM $2 \
               AND (channel_line_id IS NULL OR NOT EXISTS (SELECT 1 FROM console_messages m \
                    WHERE m.conversation_id = $1 AND m.is_inbound AND m.sent_date > $3))",
        )
        .bind(conversation_id)
        .bind(line_id)
        .bind(sent)
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    /// `(average, count)` of the `Rating` events per conversation (never rated: absent). The
    /// average is rounded to two decimals.
    pub async fn chat_rating_stats(
        &mut self,
        conversation_ids: &[Uuid],
    ) -> Result<HashMap<Uuid, (f64, i64)>, StoreError> {
        let rows: Vec<(Uuid, f64, i64)> = sqlx::query_as(
            "SELECT conversation_id, round(avg(rating)::numeric, 2)::float8, count(*) \
             FROM console_events \
             WHERE event_type = 'Rating' AND rating IS NOT NULL AND conversation_id = ANY($1) \
             GROUP BY conversation_id",
        )
        .bind(conversation_ids)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(id, avg, n)| (id, (avg, n)))
            .collect())
    }

    /// `sent_date` of the newest inbound (customer) message per conversation (none: absent).
    pub async fn chat_last_inbound_dates(
        &mut self,
        conversation_ids: &[Uuid],
    ) -> Result<HashMap<Uuid, DateTime<Utc>>, StoreError> {
        let rows: Vec<(Uuid, DateTime<Utc>)> = sqlx::query_as(
            "SELECT conversation_id, max(sent_date) FROM console_messages \
             WHERE is_inbound AND deleted_at IS NULL AND conversation_id = ANY($1) \
             GROUP BY conversation_id",
        )
        .bind(conversation_ids)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows.into_iter().collect())
    }

    /// Closes (stamping `closed_at = now`) or reopens (clearing it) a conversation and writes a
    /// `Closed` / `Reopened` event with the previous and new state. The caller holds the row lock
    /// and has checked the transition. `None` when missing.
    pub async fn set_chat_closed(
        &mut self,
        conversation_id: Uuid,
        closed: bool,
        actor: &Actor,
        now: DateTime<Utc>,
    ) -> Result<Option<ChatConversation>, StoreError> {
        let conversation: Option<ChatConversation> = sqlx::query_as(&format!(
            "UPDATE console_conversations SET is_closed = $2, \
                closed_at = CASE WHEN $2 THEN $3::timestamptz END, \
                updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL RETURNING {CONV_COLS}"
        ))
        .bind(conversation_id)
        .bind(closed)
        .bind(now)
        .fetch_optional(&mut **self)
        .await?;
        if conversation.is_some() {
            let external_id = Uuid::now_v7().to_string();
            self.record_chat_event(&NewEvent {
                conversation_id,
                related_message_id: None,
                event_type: if closed { "Closed" } else { "Reopened" },
                event_detail: None,
                actor: Some(actor),
                rating: None,
                previous_value: Some(&(!closed).to_string()),
                new_value: Some(&closed.to_string()),
                source: EventSource::Agent,
                external_id: &external_id,
            })
            .await?;
        }
        Ok(conversation)
    }

    /// Clears a pending request for a person ("Descartar", Salesforce `dismissIntervention`):
    /// `needs_human_intervention` and the escalation reason go, nothing else changes (no
    /// takeover: `is_human_in_the_loop` and `had_human_intervention` stay, the conversation does
    /// not move in the inbox) and an `InterventionDismissed` event is written. The caller holds
    /// the row lock and has checked a request is pending. `None` when missing.
    pub async fn dismiss_chat_intervention(
        &mut self,
        conversation_id: Uuid,
        actor: &Actor,
    ) -> Result<Option<ChatConversation>, StoreError> {
        let conversation: Option<ChatConversation> = sqlx::query_as(&format!(
            "UPDATE console_conversations SET needs_human_intervention = false, \
                escalation_reason = NULL, updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL RETURNING {CONV_COLS}"
        ))
        .bind(conversation_id)
        .fetch_optional(&mut **self)
        .await?;
        if conversation.is_some() {
            let external_id = Uuid::now_v7().to_string();
            self.record_chat_event(&NewEvent {
                conversation_id,
                related_message_id: None,
                event_type: "InterventionDismissed",
                event_detail: None,
                actor: Some(actor),
                rating: None,
                previous_value: Some("NeedsHumanIntervention"),
                new_value: Some("AgentControl"),
                source: EventSource::Agent,
                external_id: &external_id,
            })
            .await?;
        }
        Ok(conversation)
    }

    /// Grants the console tools to every permission set holding `setup:manage` that does not have
    /// them yet (like the navigation grants; never widens or narrows an existing grant). Sets that
    /// already let their holders send also get `transfer` (assigning was part of send before the
    /// split), so no operator loses the ability. Sets managed from the repository are skipped: their grants
    /// are exactly the file's (re-adding one here would be undone by the next `provision` sync).
    pub async fn seed_chat_console_grants(&mut self) -> Result<(), StoreError> {
        let execute = ActionMask::of(&[Action::Execute]);
        for tool in CONSOLE_TOOLS {
            self.grant_setup_managers("tool", tool, execute).await?;
        }
        let senders: Vec<Uuid> = sqlx::query_scalar(
            "SELECT g.permission_set_id FROM permission_set_grants g \
             JOIN permission_sets s ON s.id = g.permission_set_id \
             WHERE g.tenant_id = $1 AND g.resource_type = 'tool' AND g.resource_key = $2 \
               AND (g.actions_mask & $3) = $3 AND NOT s.managed_by_repo",
        )
        .bind(self.tenant_id)
        .bind(TOOL_SEND)
        .bind(execute.to_db())
        .fetch_all(&mut **self)
        .await?;
        for set_id in senders {
            sqlx::query(
                "INSERT INTO permission_set_grants                    (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)                  VALUES ($1, $2, $3, 'tool', $4, $5) ON CONFLICT DO NOTHING",
            )
            .bind(new_id())
            .bind(self.tenant_id)
            .bind(set_id)
            .bind(TOOL_TRANSFER)
            .bind(execute.to_db())
            .execute(&mut **self)
            .await?;
        }
        Ok(())
    }
}
