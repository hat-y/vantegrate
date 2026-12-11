//! Chat folder administration (T62, S2, S35, ADR-0001 D58): folders and auto-filing rules as the
//! Setup admin manages them. Every accepted change appends one `setup_audit_trail` row (section
//! `chat`, `before`/`after` snapshots) in the change's own transaction; a change that alters
//! nothing writes nothing (no row touched, no audit row). All writes of a tenant serialise on one
//! advisory lock, so "folder is not archived" cannot race the archive of that folder and the
//! sort order of a new folder is computed on a stable maximum.
//!
//! The matching of rules against a conversation is `apply_chat_folder_rules*` in `chat.rs`
//! (T60/T61); this module only edits what it reads.

use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use sqlx::FromRow;
use uuid::Uuid;

use crate::chat::{ChatChannel, FolderPatch, NewRule, RulePatch};
use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx, new_id};

const SECTION: &str = "chat";
/// Gap a new folder leaves after the highest `sort_order` (TS `maxFolderSortOrder() + 10`).
pub const SORT_ORDER_STEP: i32 = 10;

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct AdminFolder {
    pub id: Uuid,
    pub key: String,
    pub label: String,
    pub sort_order: i32,
    pub archived_at: Option<DateTime<Utc>>,
    /// Live conversations filed in the folder; 0 outside [`TenantTx::list_chat_folders_admin`].
    pub conversation_count: i64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct AdminRule {
    pub id: Uuid,
    pub folder_id: Uuid,
    pub name: String,
    pub match_channel: Option<String>,
    pub match_needs_human: Option<bool>,
    pub match_is_hitl: Option<bool>,
    pub match_is_closed: Option<bool>,
    pub enabled: bool,
    pub priority: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Result of creating or updating a rule.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuleWrite {
    Saved(AdminRule),
    RuleNotFound,
    /// The target folder does not exist in this tenant.
    FolderNotFound,
    /// The target folder is archived.
    FolderArchived,
    /// The change would leave the rule with no matcher at all (it would match everything).
    NoCriteria,
}

const FOLDER_COLS: &str = "id, key, label, sort_order, archived_at, 0::bigint AS conversation_count, \
    created_at, updated_at";
const RULE_COLS: &str = "id, folder_id, name, match_channel, match_needs_human, match_is_hitl, \
    match_is_closed, enabled, priority, created_at, updated_at";

fn folder_snapshot(f: &AdminFolder) -> Value {
    json!({
        "key": f.key,
        "label": f.label,
        "sortOrder": f.sort_order,
        "archived": f.archived_at.is_some(),
    })
}

fn rule_snapshot(r: &AdminRule) -> Value {
    json!({
        "folderId": r.folder_id,
        "name": r.name,
        "matchChannel": r.match_channel,
        "matchNeedsHuman": r.match_needs_human,
        "matchIsHitl": r.match_is_hitl,
        "matchIsClosed": r.match_is_closed,
        "enabled": r.enabled,
        "priority": r.priority,
    })
}

impl TenantTx {
    async fn lock_chat_folders(&mut self) -> Result<(), StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('chat-folders:' || $1::text, 0))",
        )
        .bind(self.tenant_id.to_string())
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Every folder (archived included) by (sort_order, id) with its live conversation count.
    pub async fn list_chat_folders_admin(&mut self) -> Result<Vec<AdminFolder>, StoreError> {
        self.list_chat_folders_admin_in(false).await
    }

    /// [`Self::list_chat_folders_admin`]; with `arconte_only` the counts only have conversations
    /// that carry a live Arconte document.
    pub async fn list_chat_folders_admin_in(
        &mut self,
        arconte_only: bool,
    ) -> Result<Vec<AdminFolder>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT f.id, f.key, f.label, f.sort_order, f.archived_at, \
                    count(c.id) AS conversation_count, f.created_at, f.updated_at \
             FROM chat_folders f \
             LEFT JOIN console_conversations c \
                    ON c.folder_id = f.id AND c.tenant_id = f.tenant_id AND c.deleted_at IS NULL \
                   AND (NOT $1 OR EXISTS (SELECT 1 FROM arconte_documents d \
                        WHERE d.conversation_id = c.id AND d.deleted_at IS NULL)) \
             GROUP BY f.id ORDER BY f.sort_order, f.id",
        )
        .bind(arconte_only)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Live conversations that sit in no folder.
    pub async fn count_unfiled_chat_conversations(&mut self) -> Result<i64, StoreError> {
        self.count_unfiled_chat_conversations_in(false).await
    }

    /// [`Self::count_unfiled_chat_conversations`]; with `arconte_only` only those that carry a
    /// live Arconte document.
    pub async fn count_unfiled_chat_conversations_in(
        &mut self,
        arconte_only: bool,
    ) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT count(*) FROM console_conversations c \
             WHERE c.folder_id IS NULL AND c.deleted_at IS NULL \
               AND (NOT $1 OR EXISTS (SELECT 1 FROM arconte_documents d \
                    WHERE d.conversation_id = c.id AND d.deleted_at IS NULL))",
        )
        .bind(arconte_only)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Creates a folder (without a `sort_order` it goes last) and audits it. `None` when the key
    /// is taken in this tenant (TS `DUPLICATE_FOLDER_KEY`): nothing is written then.
    pub async fn create_chat_folder_audited(
        &mut self,
        key: &str,
        label: &str,
        sort_order: Option<i32>,
        actor: Uuid,
    ) -> Result<Option<AdminFolder>, StoreError> {
        self.lock_chat_folders().await?;
        let sort_order = match sort_order {
            Some(order) => order,
            None => self
                .max_chat_folder_sort_order()
                .await?
                .saturating_add(SORT_ORDER_STEP),
        };
        let row: Option<AdminFolder> = sqlx::query_as(&format!(
            "INSERT INTO chat_folders (id, tenant_id, key, label, sort_order) \
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, key) DO NOTHING \
             RETURNING {FOLDER_COLS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(key)
        .bind(label)
        .bind(sort_order)
        .fetch_optional(&mut **self)
        .await?;
        let Some(folder) = row else {
            return Ok(None);
        };
        let after = folder_snapshot(&folder);
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "create",
            section: SECTION,
            target_type: "chat_folder",
            target_key: &folder.id.to_string(),
            before: None,
            after: Some(&after),
        })
        .await?;
        Ok(Some(folder))
    }

    /// Applies `patch`; `None` = no such folder. A patch that changes nothing (including
    /// archiving an archived folder) writes nothing. Archiving keeps its conversations.
    pub async fn update_chat_folder_audited(
        &mut self,
        id: Uuid,
        patch: &FolderPatch,
        actor: Uuid,
    ) -> Result<Option<AdminFolder>, StoreError> {
        self.lock_chat_folders().await?;
        let before: Option<AdminFolder> = sqlx::query_as(&format!(
            "SELECT {FOLDER_COLS} FROM chat_folders WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&mut **self)
        .await?;
        let Some(before) = before else {
            return Ok(None);
        };
        let unchanged = patch.label.as_ref().is_none_or(|l| *l == before.label)
            && patch.sort_order.is_none_or(|o| o == before.sort_order)
            && patch
                .archived
                .is_none_or(|a| a == before.archived_at.is_some());
        if unchanged {
            return Ok(Some(before));
        }
        let after = self
            .update_chat_folder(id, patch)
            .await?
            .ok_or_else(|| StoreError::Db(sqlx::Error::RowNotFound))?;
        // `update_chat_folder` returns the short row: reload with the timestamps.
        let after: AdminFolder = sqlx::query_as(&format!(
            "SELECT {FOLDER_COLS} FROM chat_folders WHERE id = $1"
        ))
        .bind(after.id)
        .fetch_one(&mut **self)
        .await?;
        let (old, new) = (folder_snapshot(&before), folder_snapshot(&after));
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "update",
            section: SECTION,
            target_type: "chat_folder",
            target_key: &id.to_string(),
            before: Some(&old),
            after: Some(&new),
        })
        .await?;
        Ok(Some(after))
    }

    /// Every rule, highest priority first (disabled ones included).
    pub async fn list_chat_folder_rules_admin(&mut self) -> Result<Vec<AdminRule>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {RULE_COLS} FROM chat_folder_rules ORDER BY priority DESC, id DESC"
        ))
        .fetch_all(&mut **self)
        .await?)
    }

    /// `Ok(())` when the folder exists and is open; the refusal otherwise.
    async fn usable_folder(&mut self, folder: Uuid) -> Result<Result<(), RuleWrite>, StoreError> {
        let archived: Option<bool> =
            sqlx::query_scalar("SELECT archived_at IS NOT NULL FROM chat_folders WHERE id = $1")
                .bind(folder)
                .fetch_optional(&mut **self)
                .await?;
        Ok(match archived {
            None => Err(RuleWrite::FolderNotFound),
            Some(true) => Err(RuleWrite::FolderArchived),
            Some(false) => Ok(()),
        })
    }

    /// Creates a rule on an open folder and audits it. The caller checks that at least one
    /// matcher is set.
    pub async fn create_chat_folder_rule_audited(
        &mut self,
        rule: &NewRule,
        actor: Uuid,
    ) -> Result<RuleWrite, StoreError> {
        self.lock_chat_folders().await?;
        if let Err(refused) = self.usable_folder(rule.folder_id).await? {
            return Ok(refused);
        }
        let row: AdminRule = sqlx::query_as(&format!(
            "INSERT INTO chat_folder_rules (id, tenant_id, folder_id, name, match_channel, \
                match_needs_human, match_is_hitl, match_is_closed, enabled, priority) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING {RULE_COLS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(rule.folder_id)
        .bind(&rule.name)
        .bind(rule.match_channel.map(ChatChannel::as_str))
        .bind(rule.match_needs_human)
        .bind(rule.match_is_hitl)
        .bind(rule.match_is_closed)
        .bind(rule.enabled)
        .bind(rule.priority)
        .fetch_one(&mut **self)
        .await?;
        let after = rule_snapshot(&row);
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "create",
            section: SECTION,
            target_type: "chat_folder_rule",
            target_key: &row.id.to_string(),
            before: None,
            after: Some(&after),
        })
        .await?;
        Ok(RuleWrite::Saved(row))
    }

    /// Applies `patch` to a rule. Moving it checks the target folder (missing: `FolderNotFound`,
    /// archived: `FolderArchived`); a patch that touches matchers and leaves none is
    /// `NoCriteria`. A patch that changes nothing writes nothing.
    pub async fn update_chat_folder_rule_audited(
        &mut self,
        id: Uuid,
        patch: &RulePatch,
        actor: Uuid,
    ) -> Result<RuleWrite, StoreError> {
        self.lock_chat_folders().await?;
        let before: Option<AdminRule> = sqlx::query_as(&format!(
            "SELECT {RULE_COLS} FROM chat_folder_rules WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&mut **self)
        .await?;
        let Some(before) = before else {
            return Ok(RuleWrite::RuleNotFound);
        };
        let mut next = before.clone();
        if let Some(folder) = patch.folder_id {
            next.folder_id = folder;
        }
        if let Some(name) = &patch.name {
            next.name = name.clone();
        }
        if let Some(channel) = patch.match_channel {
            next.match_channel = channel.map(|c| c.as_str().to_string());
        }
        if let Some(v) = patch.match_needs_human {
            next.match_needs_human = v;
        }
        if let Some(v) = patch.match_is_hitl {
            next.match_is_hitl = v;
        }
        if let Some(v) = patch.match_is_closed {
            next.match_is_closed = v;
        }
        if let Some(v) = patch.enabled {
            next.enabled = v;
        }
        if let Some(v) = patch.priority {
            next.priority = v;
        }
        let touches_matchers = patch.match_channel.is_some()
            || patch.match_needs_human.is_some()
            || patch.match_is_hitl.is_some()
            || patch.match_is_closed.is_some();
        if touches_matchers
            && next.match_channel.is_none()
            && next.match_needs_human.is_none()
            && next.match_is_hitl.is_none()
            && next.match_is_closed.is_none()
        {
            return Ok(RuleWrite::NoCriteria);
        }
        if rule_snapshot(&next) == rule_snapshot(&before) {
            return Ok(RuleWrite::Saved(before));
        }
        if next.folder_id != before.folder_id
            && let Err(refused) = self.usable_folder(next.folder_id).await?
        {
            return Ok(refused);
        }
        let after: AdminRule = sqlx::query_as(&format!(
            "UPDATE chat_folder_rules SET folder_id = $2, name = $3, match_channel = $4, \
                match_needs_human = $5, match_is_hitl = $6, match_is_closed = $7, enabled = $8, \
                priority = $9, updated_at = clock_timestamp() \
             WHERE id = $1 RETURNING {RULE_COLS}"
        ))
        .bind(id)
        .bind(next.folder_id)
        .bind(&next.name)
        .bind(&next.match_channel)
        .bind(next.match_needs_human)
        .bind(next.match_is_hitl)
        .bind(next.match_is_closed)
        .bind(next.enabled)
        .bind(next.priority)
        .fetch_one(&mut **self)
        .await?;
        let (old, new) = (rule_snapshot(&before), rule_snapshot(&after));
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "update",
            section: SECTION,
            target_type: "chat_folder_rule",
            target_key: &id.to_string(),
            before: Some(&old),
            after: Some(&new),
        })
        .await?;
        Ok(RuleWrite::Saved(after))
    }

    /// Deletes a rule and audits it (`before` = the rule); `false` = no such rule.
    pub async fn delete_chat_folder_rule_audited(
        &mut self,
        id: Uuid,
        actor: Uuid,
    ) -> Result<bool, StoreError> {
        self.lock_chat_folders().await?;
        let gone: Option<AdminRule> = sqlx::query_as(&format!(
            "DELETE FROM chat_folder_rules WHERE id = $1 RETURNING {RULE_COLS}"
        ))
        .bind(id)
        .fetch_optional(&mut **self)
        .await?;
        let Some(rule) = gone else {
            return Ok(false);
        };
        let old = rule_snapshot(&rule);
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "delete",
            section: SECTION,
            target_type: "chat_folder_rule",
            target_key: &id.to_string(),
            before: Some(&old),
            after: None,
        })
        .await?;
        Ok(true)
    }
}
