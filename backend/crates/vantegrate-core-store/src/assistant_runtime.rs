//! Assistant runtime configs (T43, migration 0030, ADR-0001 D61): one row per (bot, version) of the
//! tenant. A draft is edited in place, publishing promotes it and archives the bot's previous
//! published row in the same transaction, rows are never deleted. Every write that changes a
//! bot's rows first takes the bot's advisory lock (versions are `MAX + 1`; two publishes must not
//! interleave). Callers audit through `insert_setup_audit` in the same transaction.

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

const COLS: &str = "id, bot_id, status, version, template_markdown, \
    assistant_config::text AS config_text, created_at, updated_at, published_at, \
    created_by, updated_by, approved_by";

#[derive(FromRow)]
struct Raw {
    id: Uuid,
    bot_id: String,
    status: String,
    version: i32,
    template_markdown: String,
    config_text: String,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    published_at: Option<DateTime<Utc>>,
    created_by: Option<Uuid>,
    updated_by: Option<Uuid>,
    approved_by: Option<Uuid>,
}

/// One stored version of a bot's configuration.
#[derive(Debug, Clone, PartialEq)]
pub struct AssistantConfigRow {
    pub id: Uuid,
    pub bot_id: String,
    pub status: String,
    pub version: i32,
    pub template_markdown: String,
    pub assistant_config: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub published_at: Option<DateTime<Utc>>,
    pub created_by: Option<Uuid>,
    pub updated_by: Option<Uuid>,
    pub approved_by: Option<Uuid>,
}

impl TryFrom<Raw> for AssistantConfigRow {
    type Error = StoreError;

    fn try_from(r: Raw) -> Result<Self, StoreError> {
        let assistant_config = serde_json::from_str(&r.config_text)
            .map_err(|e| StoreError::Db(sqlx::Error::Decode(Box::new(e))))?;
        Ok(Self {
            id: r.id,
            bot_id: r.bot_id,
            status: r.status,
            version: r.version,
            template_markdown: r.template_markdown,
            assistant_config,
            created_at: r.created_at,
            updated_at: r.updated_at,
            published_at: r.published_at,
            created_by: r.created_by,
            updated_by: r.updated_by,
            approved_by: r.approved_by,
        })
    }
}

/// What an edit of a draft did (`Updated` holds the row before and after).
#[derive(Debug)]
pub enum DraftEdit {
    NotFound,
    /// The row exists but is published or archived: only drafts are edited.
    NotDraft,
    /// The values sent are the stored ones: nothing was written.
    Unchanged(Box<AssistantConfigRow>),
    Updated(Box<(AssistantConfigRow, AssistantConfigRow)>),
}

impl TenantTx {
    /// Serializes the writes that change one bot's rows until the transaction ends.
    pub async fn lock_assistant_bot(&mut self, bot_id: &str) -> Result<(), StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('assistant-runtime:' || $1::text || ':' || $2, 0))",
        )
        .bind(self.tenant_id.to_string())
        .bind(bot_id)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn find_assistant_config(
        &mut self,
        id: Uuid,
    ) -> Result<Option<AssistantConfigRow>, StoreError> {
        self.config_by_id(id, "").await
    }

    /// Like [`Self::find_assistant_config`], holding the row until the transaction ends.
    pub async fn find_assistant_config_for_update(
        &mut self,
        id: Uuid,
    ) -> Result<Option<AssistantConfigRow>, StoreError> {
        self.config_by_id(id, " FOR UPDATE").await
    }

    async fn config_by_id(
        &mut self,
        id: Uuid,
        lock: &str,
    ) -> Result<Option<AssistantConfigRow>, StoreError> {
        let sql = format!("SELECT {COLS} FROM assistant_runtime_configs WHERE id = $1{lock}");
        let raw: Option<Raw> = sqlx::query_as(&sql)
            .bind(id)
            .fetch_optional(&mut **self)
            .await?;
        raw.map(AssistantConfigRow::try_from).transpose()
    }

    /// The bot's published row; `for_update` holds it until the transaction ends.
    pub async fn find_published_assistant_config(
        &mut self,
        bot_id: &str,
        for_update: bool,
    ) -> Result<Option<AssistantConfigRow>, StoreError> {
        let lock = if for_update { " FOR UPDATE" } else { "" };
        let sql = format!(
            "SELECT {COLS} FROM assistant_runtime_configs \
             WHERE bot_id = $1 AND status = 'published'{lock}"
        );
        let raw: Option<Raw> = sqlx::query_as(&sql)
            .bind(bot_id)
            .fetch_optional(&mut **self)
            .await?;
        raw.map(AssistantConfigRow::try_from).transpose()
    }

    /// `(bot, assistant name)` of every published assistant, the latest published first.
    pub async fn published_assistant_bots(&mut self) -> Result<Vec<(String, String)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT bot_id, COALESCE(NULLIF(assistant_config->'identity'->>'name', ''), bot_id) \
             FROM assistant_runtime_configs WHERE tenant_id = $1 AND status = 'published' \
             ORDER BY published_at DESC NULLS LAST, bot_id",
        )
        .bind(self.tenant_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Every version of a bot, oldest first.
    pub async fn list_assistant_configs(
        &mut self,
        bot_id: &str,
    ) -> Result<Vec<AssistantConfigRow>, StoreError> {
        let sql = format!(
            "SELECT {COLS} FROM assistant_runtime_configs WHERE bot_id = $1 ORDER BY version"
        );
        let raws: Vec<Raw> = sqlx::query_as(&sql)
            .bind(bot_id)
            .fetch_all(&mut **self)
            .await?;
        raws.into_iter().map(AssistantConfigRow::try_from).collect()
    }

    /// Inserts a new draft with the bot's next version.
    pub async fn insert_assistant_draft(
        &mut self,
        bot_id: &str,
        template: &str,
        config: &Value,
        actor: Uuid,
    ) -> Result<AssistantConfigRow, StoreError> {
        self.lock_assistant_bot(bot_id).await?;
        let sql = format!(
            "INSERT INTO assistant_runtime_configs \
               (id, tenant_id, bot_id, status, version, template_markdown, assistant_config, created_by) \
             SELECT $1, $2, $3, 'draft', COALESCE(MAX(version), 0) + 1, $4, $5::text::jsonb, $6 \
             FROM assistant_runtime_configs WHERE bot_id = $3 \
             RETURNING {COLS}"
        );
        let raw: Raw = sqlx::query_as(&sql)
            .bind(new_id())
            .bind(self.tenant_id)
            .bind(bot_id)
            .bind(template)
            .bind(config.to_string())
            .bind(actor)
            .fetch_one(&mut **self)
            .await?;
        raw.try_into()
    }

    /// Replaces the template and/or the configuration of a draft (`None` keeps the stored one).
    pub async fn update_assistant_draft(
        &mut self,
        id: Uuid,
        template: Option<&str>,
        config: Option<&Value>,
        actor: Uuid,
    ) -> Result<DraftEdit, StoreError> {
        let Some(before) = self.find_assistant_config_for_update(id).await? else {
            return Ok(DraftEdit::NotFound);
        };
        if before.status != "draft" {
            return Ok(DraftEdit::NotDraft);
        }
        let template = template.unwrap_or(&before.template_markdown);
        let config = config.unwrap_or(&before.assistant_config);
        if template == before.template_markdown && *config == before.assistant_config {
            return Ok(DraftEdit::Unchanged(Box::new(before)));
        }
        let sql = format!(
            "UPDATE assistant_runtime_configs SET template_markdown = $2, \
               assistant_config = $3::text::jsonb, updated_at = clock_timestamp(), updated_by = $4 \
             WHERE id = $1 RETURNING {COLS}"
        );
        let raw: Raw = sqlx::query_as(&sql)
            .bind(id)
            .bind(template)
            .bind(config.to_string())
            .bind(actor)
            .fetch_one(&mut **self)
            .await?;
        Ok(DraftEdit::Updated(Box::new((before, raw.try_into()?))))
    }

    /// Promotes `draft` (the caller holds its row, checked it is a draft and validated it) to
    /// published and archives the bot's previous published row. Returns that previous row's id.
    pub async fn publish_assistant_config(
        &mut self,
        draft: &AssistantConfigRow,
        actor: Uuid,
    ) -> Result<Option<Uuid>, StoreError> {
        self.lock_assistant_bot(&draft.bot_id).await?;
        let previous = self
            .find_published_assistant_config(&draft.bot_id, true)
            .await?
            .map(|p| p.id);
        if let Some(previous) = previous {
            self.set_assistant_status(previous, "archived", actor)
                .await?;
        }
        self.set_assistant_status(draft.id, "published", actor)
            .await?;
        Ok(previous)
    }

    /// Archives a row that is not archived yet; returns it as it was (`None`: unknown id) and
    /// whether anything changed. Archiving the published row leaves the bot without one.
    pub async fn archive_assistant_config(
        &mut self,
        id: Uuid,
        actor: Uuid,
    ) -> Result<Option<(AssistantConfigRow, bool)>, StoreError> {
        let Some(before) = self.find_assistant_config_for_update(id).await? else {
            return Ok(None);
        };
        if before.status == "archived" {
            return Ok(Some((before, false)));
        }
        self.set_assistant_status(id, "archived", actor).await?;
        Ok(Some((before, true)))
    }

    async fn set_assistant_status(
        &mut self,
        id: Uuid,
        status: &str,
        actor: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE assistant_runtime_configs SET status = $2, updated_at = clock_timestamp(), \
               updated_by = $3, \
               published_at = CASE WHEN $2 = 'published' THEN clock_timestamp() ELSE published_at END, \
               approved_by = CASE WHEN $2 = 'published' THEN $3 ELSE approved_by END \
             WHERE id = $1",
        )
        .bind(id)
        .bind(status)
        .bind(actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }
}
