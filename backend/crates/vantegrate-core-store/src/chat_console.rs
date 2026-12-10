//! Read helpers and grants of the chat console API (T61, ADR-0001 D54). Policies stay in the HTTP
//! layer; these only fetch what the console shows next to a conversation.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use uuid::Uuid;
use vantegrate_core_types::chat::{CONSOLE_TOOLS, TOOL_SEND, TOOL_TRANSFER};
use vantegrate_core_types::grants::{Action, ActionMask};

use crate::chat::{CONV_COLS, ChatConversation};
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

    /// Grants the console tools to every permission set holding `setup:manage` that does not have
    /// them yet (like the navigation grants; never widens or narrows an existing grant). Sets that
    /// already let their holders send also get `transfer` (assigning was part of send before the
    /// split), so no operator loses the ability.
    pub async fn seed_chat_console_grants(&mut self) -> Result<(), StoreError> {
        let execute = ActionMask::of(&[Action::Execute]);
        for tool in CONSOLE_TOOLS {
            self.grant_setup_managers("tool", tool, execute).await?;
        }
        let senders: Vec<Uuid> = sqlx::query_scalar(
            "SELECT permission_set_id FROM permission_set_grants              WHERE tenant_id = $1 AND resource_type = 'tool' AND resource_key = $2                AND (actions_mask & $3) = $3",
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
