//! Read helpers and grants of the chat console API (T61, ADR-0001 D54). Policies stay in the HTTP
//! layer; these only fetch what the console shows next to a conversation.

use std::collections::HashMap;

use uuid::Uuid;
use vantegrate_core_types::chat::CONSOLE_TOOLS;
use vantegrate_core_types::grants::{Action, ActionMask};

use crate::chat::{CONV_COLS, ChatConversation};
use crate::{StoreError, TenantTx};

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

    /// Outbox status per message (inbound messages have no row).
    pub async fn chat_delivery_statuses(
        &mut self,
        message_ids: &[Uuid],
    ) -> Result<HashMap<Uuid, String>, StoreError> {
        let rows: Vec<(Uuid, String)> = sqlx::query_as(
            "SELECT message_id, status FROM chat_outbound_messages WHERE message_id = ANY($1)",
        )
        .bind(message_ids)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows.into_iter().collect())
    }

    /// Grants the four console tools to every permission set holding `setup:manage` that does not
    /// have them yet (like the navigation grants; never widens or narrows an existing grant).
    pub async fn seed_chat_console_grants(&mut self) -> Result<(), StoreError> {
        let execute = ActionMask::of(&[Action::Execute]);
        for tool in CONSOLE_TOOLS {
            self.grant_setup_managers("tool", tool, execute).await?;
        }
        Ok(())
    }
}
