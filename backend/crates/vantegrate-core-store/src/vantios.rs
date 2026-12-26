//! VantiOS threads, messages, run events, settings, client profile, pending actions and usage
//! ledger (migration 0046). Every query runs on a [`TenantTx`]. The owner's delete is soft: a thread
//! disappears by `deleted_at` and reads skip it. Only the retention pass ([`Store::run_ai_retention`],
//! migration 0052) removes threads for good, with their messages, run events and pending actions;
//! the usage ledger and the audit trail are never touched.

use std::collections::{BTreeMap, HashMap};

use chrono::{DateTime, Datelike, Duration, TimeZone, Utc};
use serde_json::Value;
use uuid::Uuid;

use crate::ai_usage::{LEDGER, ROW_APP};

use vantegrate_core_types::grants::{Action, ActionMask};
use vantegrate_core_types::vantios::VANTIOS_TOOLS;

use crate::{Store, StoreError, TenantContext, TenantTx, new_id};

/// Threads removed per batch of a retention pass, and batches per pass (so one tenant's backlog
/// cannot hold its transaction forever; the next daily run continues).
pub const RETENTION_BATCH: i64 = 1000;
pub const RETENTION_MAX_BATCHES: usize = 10;
/// How long a thread the owner deleted stays recoverable by an operator before it is purged.
pub const SOFT_DELETE_GRACE_HOURS: i64 = 24;

fn thread_from_row(
    (id, user_id, title, app_slug, created_at, updated_at): AiThreadRow,
) -> AiThread {
    AiThread {
        id,
        user_id,
        title,
        app_slug,
        created_at,
        updated_at,
    }
}

/// What one retention pass did for one tenant. Counts only, never content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RetentionReport {
    pub retention_days: i32,
    pub threads_deleted: u64,
    /// Bucket keys of the attachments of the purged conversations; the job deletes the objects.
    pub object_keys: Vec<String>,
}

type AiThreadRow = (
    Uuid,
    Uuid,
    Option<String>,
    Option<String>,
    DateTime<Utc>,
    DateTime<Utc>,
);

/// Per-tenant limits and switches (`ai_tenant_settings`). The defaults equal the column
/// defaults, so a tenant without a row behaves like one with a fresh row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiSettings {
    pub enabled: bool,
    pub assistant_name: String,
    pub light_model: String,
    pub standard_model: String,
    pub deep_model: String,
    /// `None`: no general cap.
    pub monthly_budget_cents: Option<i64>,
    pub alert_threshold_pct: i32,
    /// `degrade` or `pause`.
    pub cap_policy: String,
    pub retention_days: i32,
    pub attachments_enabled: bool,
    pub max_attachment_mb: i32,
    pub voice_enabled: bool,
    pub max_voice_seconds: i32,
    pub users_can_delete_history: bool,
    pub mask_pii: bool,
    /// `{ "<app slug>": [up to 4 questions of up to 120 chars] }`.
    pub suggested_questions: BTreeMap<String, Vec<String>>,
    /// Optional monthly cap per person, in USD cents (S15). `None`: no cap per person.
    pub user_monthly_cap_cents: Option<i64>,
}

impl Default for AiSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            assistant_name: "VantiOS".into(),
            light_model: "google/gemini-2.5-flash-lite".into(),
            // Platform default (S14, S18): the migration 0051 column default says the same.
            standard_model: "openai/gpt-6-luna".into(),
            deep_model: "google/gemini-2.5-pro".into(),
            monthly_budget_cents: Some(5000),
            alert_threshold_pct: 80,
            cap_policy: "degrade".into(),
            retention_days: 90,
            attachments_enabled: false,
            max_attachment_mb: 10,
            voice_enabled: false,
            max_voice_seconds: 90,
            users_can_delete_history: true,
            mask_pii: true,
            suggested_questions: BTreeMap::new(),
            user_monthly_cap_cents: None,
        }
    }
}

/// The models a tenant chose for VantiOS inside one app (`ai_app_models`, S13). Without a row the
/// models of [`AiSettings`] apply.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiAppModels {
    pub standard_model: String,
    pub light_model: String,
}

#[derive(sqlx::FromRow)]
struct AiSettingsRow {
    enabled: bool,
    assistant_name: String,
    light_model: String,
    standard_model: String,
    deep_model: String,
    monthly_budget_cents: Option<i64>,
    alert_threshold_pct: i32,
    cap_policy: String,
    retention_days: i32,
    attachments_enabled: bool,
    max_attachment_mb: i32,
    voice_enabled: bool,
    max_voice_seconds: i32,
    users_can_delete_history: bool,
    mask_pii: bool,
    suggested_questions: String,
    user_monthly_cap_cents: Option<i64>,
}

/// The editable text of a profile version (layer 2 of the prompt).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiProfileContent {
    pub about: String,
    pub glossary: String,
    pub business_rules: String,
    /// `cercano`, `formal` or `directo`.
    pub tone: String,
    pub tone_note: String,
    /// `{ "<app slug>": "<addendum up to 600 chars>" }`.
    pub app_addenda: Value,
    pub note: String,
}

impl Default for AiProfileContent {
    fn default() -> Self {
        Self {
            about: String::new(),
            glossary: String::new(),
            business_rules: String::new(),
            tone: "cercano".into(),
            tone_note: String::new(),
            app_addenda: Value::Object(serde_json::Map::new()),
            note: String::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct AiProfile {
    pub id: Uuid,
    pub version: i32,
    /// `draft`, `published` or `archived`.
    pub status: String,
    pub content: AiProfileContent,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub published_at: Option<DateTime<Utc>>,
}

type AiProfileRow = (
    Uuid,
    i32,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    Option<Uuid>,
    DateTime<Utc>,
    Option<DateTime<Utc>>,
);

const PROFILE_COLUMNS: &str = "id, version, status, about, glossary, business_rules, tone, \
     tone_note, app_addenda::text, note, created_by, created_at, published_at";

fn profile_from_row(row: AiProfileRow) -> AiProfile {
    let (
        id,
        version,
        status,
        about,
        glossary,
        business_rules,
        tone,
        tone_note,
        app_addenda,
        note,
        created_by,
        created_at,
        published_at,
    ) = row;
    AiProfile {
        id,
        version,
        status,
        content: AiProfileContent {
            about,
            glossary,
            business_rules,
            tone,
            tone_note,
            app_addenda: serde_json::from_str(&app_addenda)
                .unwrap_or_else(|_| Value::Object(serde_json::Map::new())),
            note,
        },
        created_by,
        created_at,
        published_at,
    }
}

/// What publishing the draft did: the row that went live and the one it replaced.
#[derive(Debug, Clone, PartialEq)]
pub struct AiPublished {
    pub replaced: Option<AiProfile>,
    pub published: AiProfile,
}

/// A write tool waiting for the same user to confirm it.
#[derive(Debug, Clone, PartialEq)]
pub struct AiPendingAction {
    pub id: Uuid,
    pub thread_id: Uuid,
    pub user_id: Uuid,
    pub tool_name: String,
    pub payload: Value,
    pub title: String,
    pub summary: String,
    /// `pending`, `confirmed`, `rejected` or `expired`.
    pub status: String,
    pub expires_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
    pub decided_at: Option<DateTime<Utc>>,
}

type AiPendingRow = (
    Uuid,
    Uuid,
    Uuid,
    String,
    String,
    String,
    String,
    String,
    DateTime<Utc>,
    DateTime<Utc>,
    Option<DateTime<Utc>>,
);

fn pending_from_row(
    (
        id,
        thread_id,
        user_id,
        tool_name,
        payload,
        title,
        summary,
        status,
        expires_at,
        created_at,
        decided_at,
    ): AiPendingRow,
) -> AiPendingAction {
    AiPendingAction {
        id,
        thread_id,
        user_id,
        tool_name,
        payload: serde_json::from_str(&payload).unwrap_or(Value::Null),
        title,
        summary,
        status,
        expires_at,
        created_at,
        decided_at,
    }
}

/// One LLM call. `cost_micro_usd` is an integer (1 USD = 1_000_000).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiUsageEntry {
    pub user_id: Option<Uuid>,
    pub run_id: Option<Uuid>,
    /// Slug of the application the spend belongs to; `vantios` is VantiOS outside an application.
    pub app: String,
    /// One of the values of `ai_usage_ledger_source_check` (0096, 0106).
    pub source: String,
    pub model: String,
    pub tokens_in: i32,
    pub tokens_cached: i32,
    pub tokens_out: i32,
    pub cost_micro_usd: i64,
    /// `false` when nobody reported a cost: the row counts the use and its cost is 0.
    pub cost_known: bool,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiThread {
    pub id: Uuid,
    pub user_id: Uuid,
    pub title: Option<String>,
    pub app_slug: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AiMessage {
    pub id: Uuid,
    pub role: String,
    pub content: String,
    pub tool_trace: Value,
    pub created_at: DateTime<Utc>,
    /// Seconds of the voice note this user message was transcribed from (`content` is the
    /// transcript); `None` for typed messages.
    pub voice_seconds: Option<i32>,
    /// Declarative visual report snapshots stored with assistant messages (Fase 3).
    pub visual_reports: Value,
}

/// `id, role, content, tool_trace, created_at, voice_seconds, visual_reports` of an `ai_messages` row.
type AiMessageRow = (
    Uuid,
    String,
    String,
    String,
    DateTime<Utc>,
    Option<i32>,
    String,
);

#[derive(Debug, Clone, PartialEq)]
pub struct AiRunEvent {
    pub seq: i32,
    pub event: String,
    pub payload: Value,
}

impl TenantTx {
    pub async fn insert_ai_thread(&mut self, user_id: Uuid) -> Result<Uuid, StoreError> {
        let id = new_id();
        sqlx::query("INSERT INTO ai_threads (id, tenant_id, user_id) VALUES ($1, $2, $3)")
            .bind(id)
            .bind(self.tenant_id)
            .bind(user_id)
            .execute(&mut **self)
            .await?;
        Ok(id)
    }

    /// The caller's live thread. Another tenant's id and another user's thread are both `None`.
    pub async fn find_ai_thread(
        &mut self,
        id: Uuid,
        user_id: Uuid,
    ) -> Result<Option<AiThread>, StoreError> {
        let row: Option<AiThreadRow> = sqlx::query_as(
            "SELECT id, user_id, title, app_slug, created_at, updated_at FROM ai_threads \
             WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL",
        )
        .bind(id)
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map(
            |(id, user_id, title, app_slug, created_at, updated_at)| AiThread {
                id,
                user_id,
                title,
                app_slug,
                created_at,
                updated_at,
            },
        ))
    }

    /// Renames the caller's live thread. `None` for another user's thread, another tenant's and a
    /// deleted one. The rename is not activity: `updated_at` (history order, retention) is kept.
    pub async fn rename_ai_thread(
        &mut self,
        id: Uuid,
        user_id: Uuid,
        title: &str,
    ) -> Result<Option<AiThread>, StoreError> {
        let row: Option<AiThreadRow> = sqlx::query_as(
            "UPDATE ai_threads SET title = $3 \
             WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL \
             RETURNING id, user_id, title, app_slug, created_at, updated_at",
        )
        .bind(id)
        .bind(user_id)
        .bind(title)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map(thread_from_row))
    }

    /// Soft-deletes the caller's live thread: hidden from every read at once, purged later by the
    /// retention pass. False when there is no such live thread of the caller.
    pub async fn soft_delete_ai_thread(
        &mut self,
        id: Uuid,
        user_id: Uuid,
    ) -> Result<bool, StoreError> {
        let done = sqlx::query(
            "UPDATE ai_threads SET deleted_at = clock_timestamp() \
             WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL",
        )
        .bind(id)
        .bind(user_id)
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    /// Soft-deletes every live thread of the caller. Returns how many.
    pub async fn soft_delete_ai_threads_of(&mut self, user_id: Uuid) -> Result<u64, StoreError> {
        let done = sqlx::query(
            "UPDATE ai_threads SET deleted_at = clock_timestamp() \
             WHERE user_id = $1 AND deleted_at IS NULL",
        )
        .bind(user_id)
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected())
    }

    /// Takes the transaction-scoped retention lock of this tenant without waiting. False when
    /// another pass (another API instance) holds it: that one is doing the work.
    pub async fn try_lock_ai_retention(&mut self) -> Result<bool, StoreError> {
        let (locked,): (bool,) =
            sqlx::query_as("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0))")
                .bind(format!("vantios-retention:{}", self.tenant_id))
                .fetch_one(&mut **self)
                .await?;
        Ok(locked)
    }

    /// Physically deletes up to `limit` threads: idle since before `now - retention_days`, or
    /// soft-deleted before `now - 24 h`. Messages, run events and pending actions go with them
    /// (ON DELETE CASCADE); the usage ledger and the audit trail are not referenced. `now` is a
    /// parameter so the thresholds are testable with fixed instants.
    pub async fn purge_ai_threads(
        &mut self,
        now: DateTime<Utc>,
        retention_days: i32,
        limit: i64,
    ) -> Result<u64, StoreError> {
        Ok(self
            .purge_ai_threads_with_objects(now, retention_days, limit)
            .await?
            .0)
    }

    /// Like [`Self::purge_ai_threads`], and also returns the object keys of the attachments the
    /// purged conversations carried. Their `stored_objects` rows are soft-deleted in the same
    /// statement (the attachment rows themselves go with the thread, ON DELETE CASCADE), so the
    /// caller only has to remove the bucket copies.
    pub async fn purge_ai_threads_with_objects(
        &mut self,
        now: DateTime<Utc>,
        retention_days: i32,
        limit: i64,
    ) -> Result<(u64, Vec<String>), StoreError> {
        let (purged, keys): (i64, Vec<String>) = sqlx::query_as(
            "WITH doomed AS ( \
                SELECT id FROM ai_threads \
                WHERE updated_at < $1 - make_interval(hours => $2) \
                   OR (deleted_at IS NOT NULL AND deleted_at < $1 - make_interval(hours => $3)) \
                ORDER BY updated_at, id LIMIT $4 FOR UPDATE SKIP LOCKED), \
             gone AS ( \
                UPDATE stored_objects SET deleted_at = clock_timestamp() \
                WHERE deleted_at IS NULL AND id IN ( \
                    SELECT stored_object_id FROM ai_attachments \
                    WHERE thread_id IN (SELECT id FROM doomed)) \
                RETURNING object_key), \
             purged AS ( \
                DELETE FROM ai_threads WHERE id IN (SELECT id FROM doomed) RETURNING id) \
             SELECT (SELECT count(*) FROM purged), \
                    COALESCE((SELECT array_agg(object_key) FROM gone), '{}')",
        )
        .bind(now)
        // Hours, not days: a day is always 24 h here whatever the session time zone does.
        .bind(retention_days.saturating_mul(24))
        .bind(i32::try_from(SOFT_DELETE_GRACE_HOURS).unwrap_or(24))
        .bind(limit)
        .fetch_one(&mut **self)
        .await?;
        Ok((u64::try_from(purged).unwrap_or(0), keys))
    }

    /// Bumps `updated_at`; the title and the app the thread started in are set once and kept.
    pub async fn touch_ai_thread(
        &mut self,
        id: Uuid,
        title: &str,
        app_slug: Option<&str>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE ai_threads SET title = COALESCE(title, $2), \
                    app_slug = COALESCE(app_slug, $3), updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(id)
        .bind(title)
        .bind(app_slug)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn insert_ai_message(
        &mut self,
        thread_id: Uuid,
        role: &str,
        content: &str,
        tool_trace: &Value,
    ) -> Result<Uuid, StoreError> {
        let id = new_id();
        self.insert_ai_message_with_id(id, thread_id, role, content, tool_trace)
            .await?;
        Ok(id)
    }

    /// A user message that is the transcript of a voice note of `voice_seconds` seconds (1..=600,
    /// the table checks it). The audio is not stored anywhere; only this mark remains.
    pub async fn insert_ai_voice_message(
        &mut self,
        thread_id: Uuid,
        transcript: &str,
        voice_seconds: i32,
    ) -> Result<Uuid, StoreError> {
        let id = new_id();
        sqlx::query(
            "INSERT INTO ai_messages (id, tenant_id, thread_id, role, content, tool_trace, \
                 voice_seconds) \
             VALUES ($1, $2, $3, 'user', $4, '[]'::jsonb, $5)",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(thread_id)
        .bind(transcript)
        .bind(voice_seconds)
        .execute(&mut **self)
        .await?;
        Ok(id)
    }

    /// Like [`Self::insert_ai_message`] with an id chosen by the caller (the assistant message id
    /// is announced in the SSE events before the row exists).
    pub async fn insert_ai_message_with_id(
        &mut self,
        id: Uuid,
        thread_id: Uuid,
        role: &str,
        content: &str,
        tool_trace: &Value,
    ) -> Result<(), StoreError> {
        self.insert_ai_message_with_reports(
            id,
            thread_id,
            role,
            content,
            tool_trace,
            &Value::Array(Vec::new()),
        )
        .await
    }

    /// Inserts a message along with its declarative visual report snapshots.
    pub async fn insert_ai_message_with_reports(
        &mut self,
        id: Uuid,
        thread_id: Uuid,
        role: &str,
        content: &str,
        tool_trace: &Value,
        visual_reports: &Value,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO ai_messages (id, tenant_id, thread_id, role, content, tool_trace, visual_reports) \
             VALUES ($1, $2, $3, $4, $5, $6::text::jsonb, $7::text::jsonb)",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(thread_id)
        .bind(role)
        .bind(content)
        .bind(tool_trace.to_string())
        .bind(visual_reports.to_string())
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The label of the user's role (prompt layer 4), `None` without a role.
    pub async fn ai_role_label(&mut self, user_id: Uuid) -> Result<Option<String>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT r.label FROM users u \
             JOIN roles r ON r.id = u.role_id AND r.tenant_id = u.tenant_id WHERE u.id = $1",
        )
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    pub async fn list_ai_messages(
        &mut self,
        thread_id: Uuid,
    ) -> Result<Vec<AiMessage>, StoreError> {
        let rows: Vec<AiMessageRow> = sqlx::query_as(
            "SELECT m.id, m.role, m.content, m.tool_trace::text, m.created_at, m.voice_seconds, \
                    m.visual_reports::text \
             FROM ai_messages m \
             JOIN ai_threads t ON t.id = m.thread_id AND t.tenant_id = m.tenant_id \
             WHERE m.thread_id = $1 AND t.deleted_at IS NULL \
             ORDER BY m.created_at, m.id",
        )
        .bind(thread_id)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(id, role, content, tool_trace, created_at, voice_seconds, visual_reports)| {
                    AiMessage {
                        id,
                        role,
                        content,
                        tool_trace: serde_json::from_str(&tool_trace)
                            .unwrap_or_else(|_| Value::Array(Vec::new())),
                        created_at,
                        voice_seconds,
                        visual_reports: serde_json::from_str(&visual_reports)
                            .unwrap_or_else(|_| Value::Array(Vec::new())),
                    }
                },
            )
            .collect())
    }

    pub async fn insert_ai_run_event(
        &mut self,
        thread_id: Uuid,
        run_id: Uuid,
        seq: i32,
        event: &str,
        payload: &Value,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO ai_run_events (id, tenant_id, thread_id, run_id, seq, event, payload) \
             VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb)",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(thread_id)
        .bind(run_id)
        .bind(seq)
        .bind(event)
        .bind(payload.to_string())
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Events of a run with `seq` greater than `after`. Reading them does not write.
    pub async fn ai_run_events_after(
        &mut self,
        thread_id: Uuid,
        run_id: Uuid,
        after: i32,
    ) -> Result<Vec<AiRunEvent>, StoreError> {
        let rows: Vec<(i32, String, String)> = sqlx::query_as(
            "SELECT e.seq, e.event, e.payload::text \
             FROM ai_run_events e \
             JOIN ai_threads t ON t.id = e.thread_id AND t.tenant_id = e.tenant_id \
             WHERE e.thread_id = $1 AND e.run_id = $2 AND e.seq > $3 AND t.deleted_at IS NULL \
             ORDER BY e.seq",
        )
        .bind(thread_id)
        .bind(run_id)
        .bind(after)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(seq, event, payload)| AiRunEvent {
                seq,
                event,
                payload: serde_json::from_str(&payload).unwrap_or(Value::Null),
            })
            .collect())
    }
}

impl TenantTx {
    /// Grants the four VantiOS tools to every permission set holding `setup:manage` that does not
    /// have them yet (like the console tools; never widens or narrows an existing grant). Regular
    /// sets get `tool.vantios:execute` from the tenant file or Setup, never implicitly.
    pub async fn seed_vantios_grants(&mut self) -> Result<(), StoreError> {
        let execute = ActionMask::of(&[Action::Execute]);
        for tool in VANTIOS_TOOLS {
            self.grant_setup_managers("tool", tool, execute).await?;
        }
        Ok(())
    }

    /// The models chosen for `app` (`arconte` or `sellium`), if the tenant chose any.
    pub async fn ai_app_models(&mut self, app: &str) -> Result<Option<AiAppModels>, StoreError> {
        let row: Option<(String, String)> = sqlx::query_as(
            "SELECT standard_model, light_model FROM ai_app_models \
             WHERE tenant_id = $1 AND app = $2",
        )
        .bind(self.tenant_id)
        .bind(app)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map(|(standard_model, light_model)| AiAppModels {
            standard_model,
            light_model,
        }))
    }

    /// Creates or replaces the models of `app`.
    pub async fn put_ai_app_models(
        &mut self,
        app: &str,
        models: &AiAppModels,
        updated_by: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO ai_app_models (tenant_id, app, standard_model, light_model, updated_by) \
             VALUES ($1, $2, $3, $4, $5) \
             ON CONFLICT (tenant_id, app) DO UPDATE SET \
                 standard_model = EXCLUDED.standard_model, light_model = EXCLUDED.light_model, \
                 updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()",
        )
        .bind(self.tenant_id)
        .bind(app)
        .bind(&models.standard_model)
        .bind(&models.light_model)
        .bind(updated_by)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Removes the models of `app` (back to the tenant's). Whether there was a row.
    pub async fn delete_ai_app_models(&mut self, app: &str) -> Result<bool, StoreError> {
        let done = sqlx::query("DELETE FROM ai_app_models WHERE tenant_id = $1 AND app = $2")
            .bind(self.tenant_id)
            .bind(app)
            .execute(&mut **self)
            .await?;
        Ok(done.rows_affected() > 0)
    }

    /// The tenant's settings, or the defaults when it never saved any.
    pub async fn ai_settings(&mut self) -> Result<AiSettings, StoreError> {
        let row: Option<AiSettingsRow> = sqlx::query_as(
            "SELECT enabled, assistant_name, light_model, standard_model, deep_model, \
                    monthly_budget_cents, alert_threshold_pct, cap_policy, retention_days, \
                    attachments_enabled, max_attachment_mb, voice_enabled, max_voice_seconds, \
                    users_can_delete_history, mask_pii, suggested_questions::text, \
                    user_monthly_cap_cents \
             FROM ai_tenant_settings",
        )
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map_or_else(AiSettings::default, |r| AiSettings {
            enabled: r.enabled,
            assistant_name: r.assistant_name,
            light_model: r.light_model,
            standard_model: r.standard_model,
            deep_model: r.deep_model,
            monthly_budget_cents: r.monthly_budget_cents,
            alert_threshold_pct: r.alert_threshold_pct,
            cap_policy: r.cap_policy,
            retention_days: r.retention_days,
            attachments_enabled: r.attachments_enabled,
            max_attachment_mb: r.max_attachment_mb,
            voice_enabled: r.voice_enabled,
            max_voice_seconds: r.max_voice_seconds,
            users_can_delete_history: r.users_can_delete_history,
            mask_pii: r.mask_pii,
            suggested_questions: serde_json::from_str(&r.suggested_questions).unwrap_or_default(),
            user_monthly_cap_cents: r.user_monthly_cap_cents,
        }))
    }

    /// Creates or replaces the tenant's settings. The table's CHECKs refuse bad values.
    pub async fn upsert_ai_settings(
        &mut self,
        s: &AiSettings,
        updated_by: Option<Uuid>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO ai_tenant_settings (tenant_id, enabled, assistant_name, light_model, \
                 standard_model, deep_model, monthly_budget_cents, alert_threshold_pct, \
                 cap_policy, retention_days, attachments_enabled, max_attachment_mb, \
                 voice_enabled, max_voice_seconds, users_can_delete_history, mask_pii, \
                 suggested_questions, updated_by, user_monthly_cap_cents) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, \
                 $17::text::jsonb, $18, $19) \
             ON CONFLICT (tenant_id) DO UPDATE SET \
                 enabled = EXCLUDED.enabled, assistant_name = EXCLUDED.assistant_name, \
                 light_model = EXCLUDED.light_model, standard_model = EXCLUDED.standard_model, \
                 deep_model = EXCLUDED.deep_model, \
                 monthly_budget_cents = EXCLUDED.monthly_budget_cents, \
                 alert_threshold_pct = EXCLUDED.alert_threshold_pct, \
                 cap_policy = EXCLUDED.cap_policy, retention_days = EXCLUDED.retention_days, \
                 attachments_enabled = EXCLUDED.attachments_enabled, \
                 max_attachment_mb = EXCLUDED.max_attachment_mb, \
                 voice_enabled = EXCLUDED.voice_enabled, \
                 max_voice_seconds = EXCLUDED.max_voice_seconds, \
                 users_can_delete_history = EXCLUDED.users_can_delete_history, \
                 mask_pii = EXCLUDED.mask_pii, \
                 suggested_questions = EXCLUDED.suggested_questions, \
                 updated_by = EXCLUDED.updated_by, \
                 user_monthly_cap_cents = EXCLUDED.user_monthly_cap_cents, \
                 updated_at = clock_timestamp()",
        )
        .bind(self.tenant_id)
        .bind(s.enabled)
        .bind(&s.assistant_name)
        .bind(&s.light_model)
        .bind(&s.standard_model)
        .bind(&s.deep_model)
        .bind(s.monthly_budget_cents)
        .bind(s.alert_threshold_pct)
        .bind(&s.cap_policy)
        .bind(s.retention_days)
        .bind(s.attachments_enabled)
        .bind(s.max_attachment_mb)
        .bind(s.voice_enabled)
        .bind(s.max_voice_seconds)
        .bind(s.users_can_delete_history)
        .bind(s.mask_pii)
        .bind(serde_json::to_string(&s.suggested_questions).unwrap_or_else(|_| "{}".into()))
        .bind(updated_by)
        .bind(s.user_monthly_cap_cents)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The version the prompt uses.
    pub async fn published_ai_profile(&mut self) -> Result<Option<AiProfile>, StoreError> {
        self.profile_by_status("published").await
    }

    pub async fn draft_ai_profile(&mut self) -> Result<Option<AiProfile>, StoreError> {
        self.profile_by_status("draft").await
    }

    async fn profile_by_status(&mut self, status: &str) -> Result<Option<AiProfile>, StoreError> {
        let row: Option<AiProfileRow> = sqlx::query_as(&format!(
            "SELECT {PROFILE_COLUMNS} FROM ai_tenant_profiles WHERE status = $1"
        ))
        .bind(status)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map(profile_from_row))
    }

    pub async fn ai_profile_version(
        &mut self,
        version: i32,
    ) -> Result<Option<AiProfile>, StoreError> {
        let row: Option<AiProfileRow> = sqlx::query_as(&format!(
            "SELECT {PROFILE_COLUMNS} FROM ai_tenant_profiles WHERE version = $1"
        ))
        .bind(version)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map(profile_from_row))
    }

    /// Every version, newest first.
    pub async fn list_ai_profile_versions(&mut self) -> Result<Vec<AiProfile>, StoreError> {
        let rows: Vec<AiProfileRow> = sqlx::query_as(&format!(
            "SELECT {PROFILE_COLUMNS} FROM ai_tenant_profiles ORDER BY version DESC"
        ))
        .fetch_all(&mut **self)
        .await?;
        Ok(rows.into_iter().map(profile_from_row).collect())
    }

    /// A new draft with the next version number. A second draft violates the one-draft index.
    pub async fn insert_ai_profile_draft(
        &mut self,
        content: &AiProfileContent,
        created_by: Option<Uuid>,
    ) -> Result<AiProfile, StoreError> {
        let row: AiProfileRow = sqlx::query_as(&format!(
            "INSERT INTO ai_tenant_profiles (id, tenant_id, version, status, about, glossary, \
                 business_rules, tone, tone_note, app_addenda, note, created_by) \
             VALUES ($1, $2, \
                 (SELECT COALESCE(MAX(version), 0) + 1 FROM ai_tenant_profiles WHERE tenant_id = $2), \
                 'draft', $3, $4, $5, $6, $7, $8::text::jsonb, $9, $10) \
             RETURNING {PROFILE_COLUMNS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(&content.about)
        .bind(&content.glossary)
        .bind(&content.business_rules)
        .bind(&content.tone)
        .bind(&content.tone_note)
        .bind(content.app_addenda.to_string())
        .bind(&content.note)
        .bind(created_by)
        .fetch_one(&mut **self)
        .await?;
        Ok(profile_from_row(row))
    }

    /// Rewrites the draft. Returns the rows changed: 0 when there is no draft (a published or
    /// archived version is never touched).
    pub async fn update_ai_profile_draft(
        &mut self,
        content: &AiProfileContent,
    ) -> Result<u64, StoreError> {
        let done = sqlx::query(
            "UPDATE ai_tenant_profiles SET about = $1, glossary = $2, business_rules = $3, \
                 tone = $4, tone_note = $5, app_addenda = $6::text::jsonb, note = $7 \
             WHERE status = 'draft'",
        )
        .bind(&content.about)
        .bind(&content.glossary)
        .bind(&content.business_rules)
        .bind(&content.tone)
        .bind(&content.tone_note)
        .bind(content.app_addenda.to_string())
        .bind(&content.note)
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected())
    }

    /// Archives the published version and publishes the draft, inside the caller's transaction
    /// (commit both or neither). The draft row is locked first, so a concurrent edit of it waits
    /// and then finds nothing to edit; what is returned is the row as it was actually published
    /// (and the one it replaced, read under the same lock). `None` when there is no draft, in
    /// which case nothing changed.
    pub async fn publish_ai_profile_draft(&mut self) -> Result<Option<AiPublished>, StoreError> {
        let draft: Option<(Uuid,)> =
            sqlx::query_as("SELECT id FROM ai_tenant_profiles WHERE status = 'draft' FOR UPDATE")
                .fetch_optional(&mut **self)
                .await?;
        let Some((draft_id,)) = draft else {
            return Ok(None);
        };
        let replaced: Option<AiProfileRow> = sqlx::query_as(&format!(
            "SELECT {PROFILE_COLUMNS} FROM ai_tenant_profiles WHERE status = 'published'"
        ))
        .fetch_optional(&mut **self)
        .await?;
        sqlx::query("UPDATE ai_tenant_profiles SET status = 'archived' WHERE status = 'published'")
            .execute(&mut **self)
            .await?;
        let published: AiProfileRow = sqlx::query_as(&format!(
            "UPDATE ai_tenant_profiles SET status = 'published', published_at = clock_timestamp() \
             WHERE id = $1 RETURNING {PROFILE_COLUMNS}"
        ))
        .bind(draft_id)
        .fetch_one(&mut **self)
        .await?;
        Ok(Some(AiPublished {
            replaced: replaced.map(profile_from_row),
            published: profile_from_row(published),
        }))
    }

    /// Seed only: stores `content` as published v1 when the tenant has no profile at all.
    /// Returns whether it inserted; an existing profile (any status) is never touched.
    pub async fn seed_ai_profile_if_absent(
        &mut self,
        content: &AiProfileContent,
    ) -> Result<bool, StoreError> {
        let done = sqlx::query(
            "INSERT INTO ai_tenant_profiles (id, tenant_id, version, status, about, glossary, \
                 business_rules, tone, tone_note, app_addenda, note, published_at) \
             SELECT $1, $2, 1, 'published', $3, $4, $5, $6, $7, $8::text::jsonb, $9, clock_timestamp() \
             WHERE NOT EXISTS (SELECT 1 FROM ai_tenant_profiles) \
             ON CONFLICT DO NOTHING",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(&content.about)
        .bind(&content.glossary)
        .bind(&content.business_rules)
        .bind(&content.tone)
        .bind(&content.tone_note)
        .bind(content.app_addenda.to_string())
        .bind(&content.note)
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    /// Display name of this transaction's tenant (`tenants.name`, read-only for the app role).
    pub async fn tenant_name(&mut self) -> Result<String, StoreError> {
        let (name,): (String,) = sqlx::query_as("SELECT name FROM tenants WHERE id = $1")
            .bind(self.tenant_id)
            .fetch_one(&mut **self)
            .await?;
        Ok(name)
    }

    /// Stores a write waiting for its owner's confirmation. `None` (nothing stored) when the
    /// thread is not a live thread of `user_id` in this tenant.
    #[allow(clippy::too_many_arguments)]
    pub async fn insert_ai_pending_action(
        &mut self,
        thread_id: Uuid,
        user_id: Uuid,
        tool_name: &str,
        payload: &Value,
        title: &str,
        summary: &str,
        expires_at: DateTime<Utc>,
    ) -> Result<Option<Uuid>, StoreError> {
        let id = new_id();
        let done = sqlx::query(
            "INSERT INTO ai_pending_actions (id, tenant_id, thread_id, user_id, tool_name, \
                 payload, title, summary, expires_at) \
             SELECT $1, $2, t.id, t.user_id, $5, $6::text::jsonb, $7, $8, $9 \
             FROM ai_threads t WHERE t.id = $3 AND t.user_id = $4 AND t.deleted_at IS NULL",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(thread_id)
        .bind(user_id)
        .bind(tool_name)
        .bind(payload.to_string())
        .bind(title)
        .bind(summary)
        .bind(expires_at)
        .execute(&mut **self)
        .await?;
        Ok((done.rows_affected() == 1).then_some(id))
    }

    /// The caller's own action. Another user's id (same tenant) and another tenant's id are
    /// both `None`.
    pub async fn find_ai_pending_action(
        &mut self,
        id: Uuid,
        user_id: Uuid,
    ) -> Result<Option<AiPendingAction>, StoreError> {
        let row: Option<AiPendingRow> = sqlx::query_as(
            "SELECT id, thread_id, user_id, tool_name, payload::text, title, summary, status, \
                    expires_at, created_at, decided_at \
             FROM ai_pending_actions WHERE id = $1 AND user_id = $2",
        )
        .bind(id)
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map(pending_from_row))
    }

    /// The user's own actions that can still be decided: `pending`, not past `expires_at`, on a
    /// live thread. Newest first.
    pub async fn list_open_ai_pending_actions(
        &mut self,
        user_id: Uuid,
    ) -> Result<Vec<AiPendingAction>, StoreError> {
        let rows: Vec<AiPendingRow> = sqlx::query_as(
            "SELECT a.id, a.thread_id, a.user_id, a.tool_name, a.payload::text, a.title, \
                    a.summary, a.status, a.expires_at, a.created_at, a.decided_at \
             FROM ai_pending_actions a \
             JOIN ai_threads t ON t.id = a.thread_id AND t.tenant_id = a.tenant_id \
             WHERE a.user_id = $1 AND a.status = 'pending' \
               AND a.expires_at > clock_timestamp() AND t.deleted_at IS NULL \
             ORDER BY a.created_at DESC, a.id DESC",
        )
        .bind(user_id)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows.into_iter().map(pending_from_row).collect())
    }

    /// `pending` to `confirmed` or `rejected`, only for the owner, only before it expires and only
    /// while its thread is not deleted.
    /// Returns the rows changed: 1 the first time, 0 for a second decision, an expired action,
    /// another user's action or an unknown id.
    pub async fn decide_ai_pending_action(
        &mut self,
        id: Uuid,
        user_id: Uuid,
        confirm: bool,
    ) -> Result<u64, StoreError> {
        let done = sqlx::query(
            "UPDATE ai_pending_actions SET status = $3, decided_at = clock_timestamp() \
             WHERE id = $1 AND user_id = $2 AND status = 'pending' \
               AND expires_at > clock_timestamp() \
               AND EXISTS (SELECT 1 FROM ai_threads t \
                            WHERE t.id = ai_pending_actions.thread_id \
                              AND t.tenant_id = ai_pending_actions.tenant_id \
                              AND t.deleted_at IS NULL)",
        )
        .bind(id)
        .bind(user_id)
        .bind(if confirm { "confirmed" } else { "rejected" })
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected())
    }

    /// Marks every overdue `pending` action as `expired`. Returns how many.
    pub async fn expire_ai_pending_actions(&mut self) -> Result<u64, StoreError> {
        let done = sqlx::query(
            "UPDATE ai_pending_actions SET status = 'expired', decided_at = clock_timestamp() \
             WHERE status = 'pending' AND expires_at <= clock_timestamp()",
        )
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected())
    }

    pub async fn insert_ai_usage(&mut self, e: &AiUsageEntry) -> Result<Uuid, StoreError> {
        let id = new_id();
        sqlx::query(
            "INSERT INTO ai_usage_ledger (id, tenant_id, user_id, run_id, source, model, \
                 tokens_in, tokens_cached, tokens_out, cost_micro_usd, spend_app, cost_known) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(e.user_id)
        .bind(e.run_id)
        .bind(&e.source)
        .bind(&e.model)
        .bind(e.tokens_in)
        .bind(e.tokens_cached)
        .bind(e.tokens_out)
        .bind(e.cost_micro_usd)
        .bind(&e.app)
        .bind(e.cost_known)
        .execute(&mut **self)
        .await?;
        Ok(id)
    }

    /// Micro-USD spent by this tenant since the start of the current Buenos Aires month ([`month_start`]).
    pub async fn ai_usage_month_to_date_micro_usd(&mut self) -> Result<i64, StoreError> {
        let (total,): (i64,) = sqlx::query_as(
            "SELECT COALESCE(SUM(cost_micro_usd), 0)::bigint FROM ai_usage_ledger \
             WHERE created_at >= $1",
        )
        .bind(month_start(Utc::now()))
        .fetch_one(&mut **self)
        .await?;
        Ok(total)
    }

    /// Micro-USD this one person spent in this tenant since the start of the current Buenos
    /// Aires month (the same month as the tenant budget).
    pub async fn ai_usage_month_to_date_micro_usd_for_user(
        &mut self,
        user_id: Uuid,
    ) -> Result<i64, StoreError> {
        let (total,): (i64,) = sqlx::query_as(
            "SELECT COALESCE(SUM(cost_micro_usd), 0)::bigint FROM ai_usage_ledger \
             WHERE tenant_id = $1 AND user_id = $2 AND created_at >= $3",
        )
        .bind(self.tenant_id)
        .bind(user_id)
        .bind(month_start(Utc::now()))
        .fetch_one(&mut **self)
        .await?;
        Ok(total)
    }
}

/// The panel preferences of one user (`ai_user_prefs`). A user without a row has the defaults.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiUserPrefs {
    pub show_steps: bool,
    pub open_with_context: bool,
    pub enter_sends: bool,
    pub voice_language: String,
}

impl Default for AiUserPrefs {
    fn default() -> Self {
        Self {
            show_steps: true,
            open_with_context: true,
            enter_sends: true,
            voice_language: "es-AR".into(),
        }
    }
}

/// What one user spent this month (`user_id` is the ledger's; the name is `display_name`, or the
/// email when the name is blank).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiUsageByUser {
    pub user_id: Uuid,
    pub name: String,
    pub tokens: i64,
    pub cost_micro_usd: i64,
    pub unknown_cost_uses: i64,
}

/// What one Buenos Aires day spent (`day` is `YYYY-MM-DD`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiUsageByDay {
    pub day: String,
    pub cost_micro_usd: i64,
}

/// What one app spent this month; `app` is `None` for the rows that belong to no app.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiUsageByApp {
    pub app: Option<String>,
    pub uses: i64,
    pub cost_micro_usd: i64,
}

/// What one model spent this month.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiUsageByModel {
    pub model: String,
    pub calls: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub cost_micro_usd: i64,
    pub unknown_cost_uses: i64,
}

/// Where `now` falls in its Buenos Aires month: the first day, today and the length, as
/// `YYYY-MM-DD` strings and a day count (the same month as [`month_start`]).
pub fn buenos_aires_month_calendar(now: DateTime<Utc>) -> (String, String, u8) {
    let local = now - Duration::hours(BUENOS_AIRES_OFFSET_HOURS);
    let days = (next_month_start(now) - month_start(now)).num_days();
    (
        format!("{:04}-{:02}-01", local.year(), local.month()),
        format!(
            "{:04}-{:02}-{:02}",
            local.year(),
            local.month(),
            local.day()
        ),
        u8::try_from(days).unwrap_or(31),
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiUsageBySource {
    pub source: String,
    pub tokens: i64,
    pub cost_micro_usd: i64,
}

/// Where the thread list stops: the next page starts strictly after this `(updated_at, id)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AiThreadCursor {
    pub updated_at: DateTime<Utc>,
    pub id: Uuid,
}

/// Offset of `America/Argentina/Buenos_Aires` from UTC, in hours. Argentina has had no DST since
/// 2009, so a fixed -3 is exact (the prompt and the actions already rely on it).
const BUENOS_AIRES_OFFSET_HOURS: i64 = 3;

/// First instant of the Buenos Aires calendar month that contains `now`: the 1st at 00:00 local
/// time, i.e. 03:00 UTC. This is the month of the VantiOS budget, the per-person cap, the usage
/// screen and the "next month" of `Retry-After`, so every limit resets together.
pub fn month_start(now: DateTime<Utc>) -> DateTime<Utc> {
    let local = now - Duration::hours(BUENOS_AIRES_OFFSET_HOURS);
    Utc.with_ymd_and_hms(local.year(), local.month(), 1, 0, 0, 0)
        .single()
        .map_or(now, |first| {
            first + Duration::hours(BUENOS_AIRES_OFFSET_HOURS)
        })
}

/// First instant of the Buenos Aires month after the one that contains `now`.
pub fn next_month_start(now: DateTime<Utc>) -> DateTime<Utc> {
    let local = now - Duration::hours(BUENOS_AIRES_OFFSET_HOURS);
    let (year, month) = if local.month() == 12 {
        (local.year() + 1, 1)
    } else {
        (local.year(), local.month() + 1)
    };
    Utc.with_ymd_and_hms(year, month, 1, 0, 0, 0)
        .single()
        .map_or(now + Duration::hours(1), |first| {
            first + Duration::hours(BUENOS_AIRES_OFFSET_HOURS)
        })
}

impl TenantTx {
    /// The caller's own preferences, or the defaults when never saved.
    pub async fn ai_user_prefs(&mut self, user_id: Uuid) -> Result<AiUserPrefs, StoreError> {
        let row: Option<(bool, bool, bool, String)> = sqlx::query_as(
            "SELECT show_steps, open_with_context, enter_sends, voice_language \
             FROM ai_user_prefs WHERE tenant_id = $1 AND user_id = $2",
        )
        .bind(self.tenant_id)
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map_or_else(
            AiUserPrefs::default,
            |(show_steps, open_with_context, enter_sends, voice_language)| AiUserPrefs {
                show_steps,
                open_with_context,
                enter_sends,
                voice_language,
            },
        ))
    }

    /// Creates or replaces the caller's own row; no other user's row can be named.
    pub async fn upsert_ai_user_prefs(
        &mut self,
        user_id: Uuid,
        p: &AiUserPrefs,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO ai_user_prefs (tenant_id, user_id, show_steps, open_with_context, \
                 enter_sends, voice_language) \
             VALUES ($1, $2, $3, $4, $5, $6) \
             ON CONFLICT (tenant_id, user_id) DO UPDATE SET \
                 show_steps = EXCLUDED.show_steps, \
                 open_with_context = EXCLUDED.open_with_context, \
                 enter_sends = EXCLUDED.enter_sends, \
                 voice_language = EXCLUDED.voice_language, updated_at = clock_timestamp()",
        )
        .bind(self.tenant_id)
        .bind(user_id)
        .bind(p.show_steps)
        .bind(p.open_with_context)
        .bind(p.enter_sends)
        .bind(&p.voice_language)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The caller's own live threads that already had a question (a title), newest first. Fetches
    /// `limit` rows after `after`; the caller asks for one more than it shows to know if there is
    /// a next page.
    pub async fn list_ai_threads(
        &mut self,
        user_id: Uuid,
        after: Option<AiThreadCursor>,
        limit: i64,
    ) -> Result<Vec<AiThread>, StoreError> {
        let rows: Vec<AiThreadRow> = sqlx::query_as(
            "SELECT id, user_id, title, app_slug, created_at, updated_at FROM ai_threads \
             WHERE user_id = $1 AND deleted_at IS NULL AND title IS NOT NULL \
               AND ($2::timestamptz IS NULL OR (updated_at, id) < ($2, $3)) \
             ORDER BY updated_at DESC, id DESC LIMIT $4",
        )
        .bind(user_id)
        .bind(after.map(|c| c.updated_at))
        .bind(after.map_or_else(Uuid::nil, |c| c.id))
        .bind(limit)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(id, user_id, title, app_slug, created_at, updated_at)| AiThread {
                    id,
                    user_id,
                    title,
                    app_slug,
                    created_at,
                    updated_at,
                },
            )
            .collect())
    }

    /// Display names (the email when the name is blank) of the given users.
    pub async fn ai_user_names(
        &mut self,
        ids: &[Uuid],
    ) -> Result<HashMap<Uuid, String>, StoreError> {
        let rows: Vec<(Uuid, String)> = sqlx::query_as(
            "SELECT id, COALESCE(NULLIF(btrim(display_name), ''), email) FROM users \
             WHERE id = ANY($1)",
        )
        .bind(ids)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows.into_iter().collect())
    }

    /// The five users who spent the most this month (Buenos Aires), by cost then tokens.
    pub async fn ai_usage_top_users(&mut self, n: i64) -> Result<Vec<AiUsageByUser>, StoreError> {
        let rows: Vec<(Uuid, String, i64, i64, i64)> = sqlx::query_as(
            "SELECT l.user_id, COALESCE(NULLIF(btrim(u.display_name), ''), u.email), \
                    SUM(l.tokens_in + l.tokens_out)::bigint, SUM(l.cost_micro_usd)::bigint, \
                    COUNT(*) FILTER (WHERE NOT l.cost_known)::bigint \
             FROM ai_usage_ledger l \
             JOIN users u ON u.id = l.user_id AND u.tenant_id = l.tenant_id \
             WHERE l.created_at >= $2 \
             GROUP BY l.user_id, u.display_name, u.email \
             ORDER BY SUM(l.cost_micro_usd) DESC, SUM(l.tokens_in + l.tokens_out) DESC, l.user_id \
             LIMIT $1",
        )
        .bind(n)
        .bind(month_start(Utc::now()))
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(user_id, name, tokens, cost_micro_usd, unknown_cost_uses)| AiUsageByUser {
                    user_id,
                    name,
                    tokens,
                    cost_micro_usd,
                    unknown_cost_uses,
                },
            )
            .collect())
    }

    /// Every person with usage this month (Buenos Aires), by cost then tokens: no limit.
    pub async fn ai_usage_by_user(&mut self) -> Result<Vec<AiUsageByUser>, StoreError> {
        self.ai_usage_top_users(i64::MAX).await
    }

    /// This month's (Buenos Aires) tokens and cost per ledger source, biggest cost first.
    pub async fn ai_usage_by_source(&mut self) -> Result<Vec<AiUsageBySource>, StoreError> {
        let rows: Vec<(String, i64, i64)> = sqlx::query_as(
            "SELECT source, SUM(tokens_in + tokens_out)::bigint, SUM(cost_micro_usd)::bigint \
             FROM ai_usage_ledger WHERE created_at >= $1 \
             GROUP BY source ORDER BY SUM(cost_micro_usd) DESC, source",
        )
        .bind(month_start(Utc::now()))
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(source, tokens, cost_micro_usd)| AiUsageBySource {
                source,
                tokens,
                cost_micro_usd,
            })
            .collect())
    }

    /// This month's (Buenos Aires) cost per Buenos Aires calendar day, oldest first; days with
    /// no usage are absent.
    pub async fn ai_usage_by_day(&mut self) -> Result<Vec<AiUsageByDay>, StoreError> {
        let rows: Vec<(String, i64)> = sqlx::query_as(
            "SELECT to_char((created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, \
                            'YYYY-MM-DD') AS day, SUM(cost_micro_usd)::bigint \
             FROM ai_usage_ledger WHERE created_at >= $1 \
             GROUP BY day ORDER BY day",
        )
        .bind(month_start(Utc::now()))
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(day, cost_micro_usd)| AiUsageByDay {
                day,
                cost_micro_usd,
            })
            .collect())
    }

    /// This month's (Buenos Aires) uses (ledger rows) and cost per app, biggest cost first. The app
    /// of a row is [`ai_usage::ROW_APP`](crate::ai_usage). The rest (voice, search) is `None`.
    pub async fn ai_usage_by_app(&mut self) -> Result<Vec<AiUsageByApp>, StoreError> {
        let sql = format!(
            "SELECT {ROW_APP} AS app, COUNT(*)::bigint, SUM(l.cost_micro_usd)::bigint \
             FROM {LEDGER} WHERE l.created_at >= $1 \
             GROUP BY 1 ORDER BY SUM(l.cost_micro_usd) DESC, 1 NULLS LAST"
        );
        let rows: Vec<(Option<String>, i64, i64)> = sqlx::query_as(&sql)
            .bind(month_start(Utc::now()))
            .fetch_all(&mut **self)
            .await?;
        Ok(rows
            .into_iter()
            .map(|(app, uses, cost_micro_usd)| AiUsageByApp {
                app: app.filter(|a| !a.is_empty()),
                uses,
                cost_micro_usd,
            })
            .collect())
    }

    /// This month's (Buenos Aires) calls, tokens and cost per model, biggest cost first.
    pub async fn ai_usage_by_model(&mut self) -> Result<Vec<AiUsageByModel>, StoreError> {
        let rows: Vec<(String, i64, i64, i64, i64, i64)> = sqlx::query_as(
            "SELECT model, COUNT(*)::bigint, SUM(tokens_in)::bigint, SUM(tokens_out)::bigint, \
                    SUM(cost_micro_usd)::bigint, COUNT(*) FILTER (WHERE NOT cost_known)::bigint \
             FROM ai_usage_ledger WHERE created_at >= $1 \
             GROUP BY model ORDER BY SUM(cost_micro_usd) DESC, model",
        )
        .bind(month_start(Utc::now()))
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(model, calls, tokens_in, tokens_out, cost_micro_usd, unknown_cost_uses)| {
                    AiUsageByModel {
                        model,
                        calls,
                        tokens_in,
                        tokens_out,
                        cost_micro_usd,
                        unknown_cost_uses,
                    }
                },
            )
            .collect())
    }
}

impl Store {
    /// One retention pass for one tenant, in ONE transaction bound to that tenant (RLS is the only
    /// access path: it cannot see another tenant's threads). Takes the tenant's advisory lock
    /// first: `Ok(None)` means another instance holds it and nothing was done. The retention is
    /// the tenant's `retention_days` (the default when it never opened Setup). Safe to repeat.
    pub async fn run_ai_retention(
        &self,
        tenant: &TenantContext,
        now: DateTime<Utc>,
    ) -> Result<Option<RetentionReport>, StoreError> {
        let mut tx = self.begin_tenant(tenant).await?;
        if !tx.try_lock_ai_retention().await? {
            return Ok(None);
        }
        let retention_days = tx.ai_settings().await?.retention_days;
        let mut threads_deleted = 0;
        let mut object_keys = Vec::new();
        for _ in 0..RETENTION_MAX_BATCHES {
            let (n, keys) = tx
                .purge_ai_threads_with_objects(now, retention_days, RETENTION_BATCH)
                .await?;
            threads_deleted += n;
            object_keys.extend(keys);
            if i64::try_from(n).unwrap_or(i64::MAX) < RETENTION_BATCH {
                break;
            }
        }
        tx.commit().await?;
        Ok(Some(RetentionReport {
            retention_days,
            threads_deleted,
            object_keys,
        }))
    }
}

#[cfg(test)]
mod month_tests {
    use super::*;

    fn at(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(y, mo, d, h, mi, 0).unwrap()
    }

    #[test]
    fn the_month_starts_on_the_1st_at_midnight_in_buenos_aires_which_is_03_00_utc() {
        let december = at(2026, 12, 1, 3, 0);
        // 02:30Z on 1 December is still 23:30 of 30 November in Buenos Aires.
        assert_eq!(month_start(at(2026, 12, 1, 2, 30)), at(2026, 11, 1, 3, 0));
        assert_eq!(month_start(at(2026, 12, 1, 2, 59)), at(2026, 11, 1, 3, 0));
        // 03:00Z is 00:00 local: December.
        assert_eq!(month_start(at(2026, 12, 1, 3, 0)), december);
        assert_eq!(month_start(at(2026, 12, 31, 23, 59)), december);
        // The last local hours of December are already January in UTC.
        assert_eq!(month_start(at(2027, 1, 1, 2, 59)), december);
        assert_eq!(month_start(at(2027, 1, 1, 3, 0)), at(2027, 1, 1, 3, 0));
        // A month start is its own month start.
        assert_eq!(month_start(december), december);
    }

    #[test]
    fn the_next_month_start_is_the_following_1st_at_03_00_utc_across_the_year_end() {
        assert_eq!(
            next_month_start(at(2026, 12, 1, 2, 30)),
            at(2026, 12, 1, 3, 0)
        );
        assert_eq!(
            next_month_start(at(2026, 12, 1, 3, 0)),
            at(2027, 1, 1, 3, 0)
        );
        assert_eq!(
            next_month_start(at(2026, 12, 11, 10, 0)),
            at(2027, 1, 1, 3, 0)
        );
        assert_eq!(
            next_month_start(at(2027, 1, 1, 2, 59)),
            at(2027, 1, 1, 3, 0)
        );
        assert_eq!(
            next_month_start(at(2026, 2, 28, 12, 0)),
            at(2026, 3, 1, 3, 0)
        );
        for now in [
            at(2026, 12, 1, 2, 30),
            at(2026, 6, 15, 9, 0),
            at(2027, 1, 1, 2, 59),
        ] {
            assert!(next_month_start(now) > now);
            assert_eq!(month_start(next_month_start(now)), next_month_start(now));
        }
    }
}
