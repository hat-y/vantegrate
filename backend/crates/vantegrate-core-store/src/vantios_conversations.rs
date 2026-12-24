//! VantiOS conversations for diagnosis (S27, S28, S30, migration 0055): the administrator's list
//! and detail of other people's conversations, the context and tool-call records the turn writes,
//! and the author's thumb up/down on an answer. Every query runs on a [`TenantTx`] (RLS).

use chrono::{DateTime, NaiveDate, Utc};
use serde_json::Value;
use uuid::Uuid;

use crate::arconte_documents::like_pattern;
use crate::vantios::AiMessage;
use crate::{StoreError, TenantTx, new_id};

/// Column the list is ordered by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConversationSort {
    Date,
    Person,
    Title,
    Turns,
    Tools,
    Cost,
    Latency,
    State,
}

impl ConversationSort {
    pub fn parse(raw: &str) -> Option<Self> {
        Some(match raw {
            "fecha" => Self::Date,
            "persona" => Self::Person,
            "titulo" => Self::Title,
            "turnos" => Self::Turns,
            "herramientas" => Self::Tools,
            "costo" => Self::Cost,
            "latencia" => Self::Latency,
            "estado" => Self::State,
            _ => return None,
        })
    }

    /// Static SQL (never built from user text).
    fn sql(self) -> &'static str {
        match self {
            Self::Date => "created_at",
            Self::Person => "person COLLATE \"es-x-icu\"",
            Self::Title => "title COLLATE \"es-x-icu\"",
            Self::Turns => "turns",
            Self::Tools => "tools",
            Self::Cost => "cost",
            Self::Latency => "latency_ms",
            Self::State => "(CASE WHEN errors > 0 THEN 1 WHEN down > 0 THEN 2 ELSE 3 END)",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ConversationQuery {
    pub person: Option<Uuid>,
    /// First day (Buenos Aires), inclusive.
    pub from: Option<NaiveDate>,
    /// Last day (Buenos Aires), inclusive.
    pub to: Option<NaiveDate>,
    pub app: Option<String>,
    pub only_errors: bool,
    pub only_down: bool,
    pub search: Option<String>,
    pub sort: ConversationSort,
    pub descending: bool,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ConversationRow {
    pub id: Uuid,
    pub user_id: Uuid,
    pub person: String,
    pub title: Option<String>,
    pub app_slug: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub turns: i64,
    pub tools: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub cost: i64,
    pub errors: i64,
    pub latency_ms: Option<i64>,
    pub up: i64,
    pub down: i64,
    // Totals of everything the filters match, repeated on every row (window functions).
    pub t_rows: i64,
    pub t_errors: i64,
    pub t_down: i64,
    pub t_cost: i64,
    pub t_latency_ms: Option<i64>,
}

const LIST_SQL: &str = "\
WITH s AS ( \
  SELECT t.id, t.user_id, COALESCE(NULLIF(btrim(u.display_name), ''), u.email) AS person, \
         t.title, t.app_slug, t.created_at, t.updated_at, \
         (SELECT count(*) FROM ai_messages m \
           WHERE m.tenant_id = t.tenant_id AND m.thread_id = t.id AND m.role = 'user') AS turns, \
         (SELECT COALESCE(sum(CASE WHEN jsonb_typeof(m.tool_trace) = 'array' \
                                   THEN jsonb_array_length(m.tool_trace) ELSE 0 END), 0)::bigint \
            FROM ai_messages m \
           WHERE m.tenant_id = t.tenant_id AND m.thread_id = t.id AND m.role = 'assistant') AS tools, \
         l.tokens_in, l.tokens_out, l.cost, ev.errors, ev.latency_ms, fb.up, fb.down \
  FROM ai_threads t \
  JOIN users u ON u.id = t.user_id AND u.tenant_id = t.tenant_id \
  CROSS JOIN LATERAL ( \
    SELECT COALESCE(sum(x.tokens_in), 0)::bigint AS tokens_in, \
           COALESCE(sum(x.tokens_out), 0)::bigint AS tokens_out, \
           COALESCE(sum(x.cost_micro_usd), 0)::bigint AS cost \
    FROM ai_usage_ledger x \
    WHERE x.tenant_id = t.tenant_id \
      AND x.run_id IN (SELECT e.run_id FROM ai_run_events e \
                        WHERE e.tenant_id = t.tenant_id AND e.thread_id = t.id)) l \
  CROSS JOIN LATERAL ( \
    SELECT count(*) FILTER (WHERE e.event = 'RUN_ERROR' \
                              AND COALESCE(e.payload->>'code', '') <> 'cancelled')::bigint AS errors, \
           (avg(CASE WHEN e.payload->>'latency_ms' ~ '^[0-9]{1,15}(\\.[0-9]+)?$' \
                 THEN (e.payload->>'latency_ms')::numeric END) \
             FILTER (WHERE e.event = 'RUN_FINISHED'))::bigint \
             AS latency_ms \
    FROM ai_run_events e \
    WHERE e.tenant_id = t.tenant_id AND e.thread_id = t.id \
      AND e.event IN ('RUN_ERROR', 'RUN_FINISHED')) ev \
  CROSS JOIN LATERAL ( \
    SELECT count(*) FILTER (WHERE f.rating = 'up')::bigint AS up, \
           count(*) FILTER (WHERE f.rating = 'down')::bigint AS down \
    FROM ai_message_feedback f \
    WHERE f.tenant_id = t.tenant_id AND f.thread_id = t.id) fb \
  WHERE t.deleted_at IS NULL AND t.title IS NOT NULL \
    AND ($1::uuid IS NULL OR t.user_id = $1) \
    AND ($2::date IS NULL \
         OR t.created_at >= ($2::date)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires') \
    AND ($3::date IS NULL \
         OR t.created_at < (($3::date) + 1)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires') \
    AND ($4::text IS NULL OR t.app_slug = $4) \
    AND ($5::text IS NULL OR t.title ILIKE $5 OR u.display_name ILIKE $5 OR u.email ILIKE $5 \
         OR EXISTS (SELECT 1 FROM ai_messages m \
                     WHERE m.tenant_id = t.tenant_id AND m.thread_id = t.id AND m.content ILIKE $5) \
         OR EXISTS (SELECT 1 FROM ai_tool_calls c \
                     WHERE c.tenant_id = t.tenant_id AND c.thread_id = t.id AND c.tool ILIKE $5)) \
), f AS ( \
  SELECT * FROM s WHERE (NOT $6 OR errors > 0) AND (NOT $7 OR down > 0) \
) \
SELECT f.*, \
       count(*) OVER ()::bigint AS t_rows, \
       (count(*) FILTER (WHERE errors > 0) OVER ())::bigint AS t_errors, \
       (count(*) FILTER (WHERE down > 0) OVER ())::bigint AS t_down, \
       (COALESCE(sum(cost) OVER (), 0))::bigint AS t_cost, \
       (avg(latency_ms) OVER ())::bigint AS t_latency_ms \
FROM f ";

/// Conversations (those the list shows) in which a person wrote in `[$2, $3)`: one row per day of
/// the timezone `$4` and one for the whole range (`day` null), each counting a conversation once,
/// and how many of them have an answer marked bad or a failed run, as the list tells them.
pub const AI_ACTIVITY_SQL: &str = "\
WITH d AS ( \
  SELECT DISTINCT thread_id, (created_at AT TIME ZONE $4)::date AS day \
  FROM ai_messages \
  WHERE tenant_id = $1 AND role = 'user' AND created_at >= $2 AND created_at < $3 \
), j AS ( \
  SELECT d.thread_id, d.day FROM d \
  JOIN ai_threads t ON t.tenant_id = $1 AND t.id = d.thread_id \
  WHERE t.deleted_at IS NULL AND t.title IS NOT NULL \
), flags AS ( \
  SELECT w.thread_id, b.bad, e.failed \
  FROM (SELECT DISTINCT thread_id FROM j) w \
  LEFT JOIN LATERAL ( \
    SELECT true AS bad FROM ai_message_feedback f \
    WHERE f.tenant_id = $1 AND f.thread_id = w.thread_id AND f.rating = 'down' LIMIT 1) b ON true \
  LEFT JOIN LATERAL ( \
    SELECT true AS failed FROM ai_run_events x \
    WHERE x.tenant_id = $1 AND x.thread_id = w.thread_id AND x.event = 'RUN_ERROR' \
      AND COALESCE(x.payload->>'code', '') <> 'cancelled' LIMIT 1) e ON true \
) \
SELECT to_char(j.day, 'YYYY-MM-DD') AS day, count(DISTINCT j.thread_id) AS conversations, \
       count(DISTINCT j.thread_id) FILTER (WHERE flags.bad) AS marked_down, \
       count(DISTINCT j.thread_id) FILTER (WHERE flags.failed) AS with_errors \
FROM j JOIN flags ON flags.thread_id = j.thread_id \
GROUP BY GROUPING SETS ((j.day), ()) HAVING count(*) > 0 ORDER BY 1";

/// A row of [`AI_ACTIVITY_SQL`].
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ActivityRow {
    pub day: Option<String>,
    pub conversations: i64,
    pub marked_down: i64,
    pub with_errors: i64,
}

/// What was spent in `[$2, $3)` in conversations that are still stored, and how many those are.
/// The playground, and any spend that belongs to no conversation (voice, document reading,
/// deleted or purged conversations), has no run event of a live thread and is left out.
pub const AI_CONVERSATION_SPEND_SQL: &str = "\
SELECT count(DISTINCT t.id) AS conversations, \
       COALESCE(sum(l.cost_micro_usd), 0)::bigint AS cost_micro_usd \
FROM ai_usage_ledger l \
CROSS JOIN LATERAL ( \
  SELECT e.thread_id FROM ai_run_events e \
  WHERE e.tenant_id = $1 AND e.run_id = l.run_id LIMIT 1) r \
JOIN ai_threads t ON t.tenant_id = $1 AND t.id = r.thread_id \
WHERE l.tenant_id = $1 AND l.created_at >= $2 AND l.created_at < $3 AND l.source <> 'playground' \
  AND t.deleted_at IS NULL AND t.title IS NOT NULL";

/// A conversation with its owner.
#[derive(Debug, Clone)]
pub struct ConversationHead {
    pub id: Uuid,
    pub user_id: Uuid,
    pub person: String,
    pub role_label: Option<String>,
    pub title: Option<String>,
    pub app_slug: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct RunEventRow {
    pub run_id: Uuid,
    pub seq: i32,
    pub event: String,
    pub payload: Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct RunContextRow {
    pub run_id: Uuid,
    pub app_label: Option<String>,
    pub tab_label: Option<String>,
    pub record_id: Option<String>,
    pub core_version: String,
    pub profile_version: Option<i32>,
}

#[derive(Debug, Clone)]
pub struct ToolCallRow {
    pub run_id: Uuid,
    pub call_id: String,
    pub tool: String,
    pub arguments: Value,
    pub result: String,
    pub result_truncated: bool,
}

#[derive(Debug, Clone)]
pub struct LedgerRow {
    pub run_id: Uuid,
    pub model: String,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub cost_micro_usd: i64,
}

#[derive(Debug, Clone)]
pub struct PendingRow {
    pub id: Uuid,
    pub tool_name: String,
    pub title: String,
    pub summary: String,
    pub status: String,
    pub payload: Value,
    pub created_at: DateTime<Utc>,
    pub decided_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct FeedbackRow {
    pub message_id: Uuid,
    pub rating: String,
    pub reason: Option<String>,
    pub comment: Option<String>,
    pub updated_at: DateTime<Utc>,
}

/// Everything stored about one conversation, unassembled.
#[derive(Debug, Clone)]
pub struct ConversationBundle {
    pub head: ConversationHead,
    pub messages: Vec<AiMessage>,
    /// First event time of every run of the thread (deltas included).
    pub run_starts: Vec<(Uuid, DateTime<Utc>)>,
    /// Events other than text deltas, in time order.
    pub events: Vec<RunEventRow>,
    pub contexts: Vec<RunContextRow>,
    pub tool_calls: Vec<ToolCallRow>,
    pub ledger: Vec<LedgerRow>,
    pub pending: Vec<PendingRow>,
    pub feedback: Vec<FeedbackRow>,
    pub owner_name: String,
}

/// What a person's mark on an answer needs to be checked: the message is an assistant answer of a
/// live thread that belongs to the person.
#[derive(Debug, Clone, Copy)]
pub struct FeedbackTarget {
    pub thread_id: Uuid,
}

type ContextTuple = (
    Uuid,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
    Option<i32>,
);
type PendingTuple = (
    Uuid,
    String,
    String,
    String,
    String,
    String,
    DateTime<Utc>,
    Option<DateTime<Utc>>,
);
type FeedbackTuple = (Uuid, String, Option<String>, Option<String>, DateTime<Utc>);

fn parse_json(raw: &str) -> Value {
    serde_json::from_str(raw).unwrap_or(Value::Null)
}

impl TenantTx {
    /// The conversations matching the filters, one page, with the totals of the whole match.
    pub async fn list_ai_conversations(
        &mut self,
        q: &ConversationQuery,
    ) -> Result<Vec<ConversationRow>, StoreError> {
        let dir = if q.descending { "DESC" } else { "ASC" };
        let sql = format!(
            "{LIST_SQL}ORDER BY {} {dir} NULLS LAST, created_at DESC, id DESC LIMIT $8 OFFSET $9",
            q.sort.sql()
        );
        let search = q
            .search
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(like_pattern);
        Ok(sqlx::query_as(&sql)
            .bind(q.person)
            .bind(q.from)
            .bind(q.to)
            .bind(q.app.as_deref())
            .bind(search)
            .bind(q.only_errors)
            .bind(q.only_down)
            .bind(q.limit)
            .bind(q.offset)
            .fetch_all(&mut **self)
            .await?)
    }

    /// The rows of [`AI_ACTIVITY_SQL`]; empty when nobody wrote.
    pub async fn ai_conversation_activity(
        &mut self,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> Result<Vec<ActivityRow>, StoreError> {
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        Ok(sqlx::query_as(AI_ACTIVITY_SQL)
            .bind(self.tenant_id)
            .bind(from)
            .bind(to)
            .bind(crate::sellium_panel::SALES_TIMEZONE)
            .fetch_all(&mut **self)
            .await?)
    }

    /// `(conversations, cost in micro USD)` of [`AI_CONVERSATION_SPEND_SQL`].
    pub async fn ai_conversation_spend(
        &mut self,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> Result<(i64, i64), StoreError> {
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        Ok(sqlx::query_as(AI_CONVERSATION_SPEND_SQL)
            .bind(self.tenant_id)
            .bind(from)
            .bind(to)
            .fetch_one(&mut **self)
            .await?)
    }

    /// Every stored fact about a live conversation of any person of the tenant, or `None`.
    pub async fn ai_conversation_bundle(
        &mut self,
        thread_id: Uuid,
    ) -> Result<Option<ConversationBundle>, StoreError> {
        type HeadRow = (
            Uuid,
            Uuid,
            String,
            Option<String>,
            Option<String>,
            Option<String>,
            DateTime<Utc>,
            DateTime<Utc>,
        );
        let head: Option<HeadRow> = sqlx::query_as(
            "SELECT t.id, t.user_id, COALESCE(NULLIF(btrim(u.display_name), ''), u.email), \
                    r.label, t.title, t.app_slug, t.created_at, t.updated_at \
             FROM ai_threads t \
             JOIN users u ON u.id = t.user_id AND u.tenant_id = t.tenant_id \
             LEFT JOIN roles r ON r.id = u.role_id AND r.tenant_id = u.tenant_id \
             WHERE t.id = $1 AND t.deleted_at IS NULL",
        )
        .bind(thread_id)
        .fetch_optional(&mut **self)
        .await?;
        let Some((id, user_id, person, role_label, title, app_slug, created_at, updated_at)) = head
        else {
            return Ok(None);
        };
        let messages = self.list_ai_messages(thread_id).await?;

        let run_starts: Vec<(Uuid, DateTime<Utc>)> = sqlx::query_as(
            "SELECT run_id, min(created_at) FROM ai_run_events WHERE thread_id = $1 \
             GROUP BY run_id ORDER BY 2, 1",
        )
        .bind(thread_id)
        .fetch_all(&mut **self)
        .await?;

        let events: Vec<(Uuid, i32, String, String, DateTime<Utc>)> = sqlx::query_as(
            "SELECT run_id, seq, event, payload::text, created_at FROM ai_run_events \
             WHERE thread_id = $1 AND event <> 'TEXT_MESSAGE_DELTA' \
             ORDER BY created_at, run_id, seq",
        )
        .bind(thread_id)
        .fetch_all(&mut **self)
        .await?;

        let contexts: Vec<ContextTuple> = sqlx::query_as(
            "SELECT run_id, app_label, tab_label, record_id, core_version, profile_version \
                 FROM ai_run_contexts WHERE thread_id = $1",
        )
        .bind(thread_id)
        .fetch_all(&mut **self)
        .await?;

        let tool_calls: Vec<(Uuid, String, String, String, String, bool)> = sqlx::query_as(
            "SELECT run_id, call_id, tool, arguments::text, result, result_truncated \
             FROM ai_tool_calls WHERE thread_id = $1 ORDER BY created_at, id",
        )
        .bind(thread_id)
        .fetch_all(&mut **self)
        .await?;

        let ledger: Vec<(Uuid, String, i32, i32, i64)> = sqlx::query_as(
            "SELECT run_id, model, tokens_in, tokens_out, cost_micro_usd FROM ai_usage_ledger \
             WHERE run_id IN (SELECT run_id FROM ai_run_events WHERE thread_id = $1) \
             ORDER BY created_at, id",
        )
        .bind(thread_id)
        .fetch_all(&mut **self)
        .await?;

        let pending: Vec<PendingTuple> = sqlx::query_as(
            "SELECT id, tool_name, title, summary, status, payload::text, created_at, decided_at \
             FROM ai_pending_actions WHERE thread_id = $1 ORDER BY created_at, id",
        )
        .bind(thread_id)
        .fetch_all(&mut **self)
        .await?;

        let feedback: Vec<FeedbackTuple> = sqlx::query_as(
            "SELECT message_id, rating, reason, comment, updated_at \
                 FROM ai_message_feedback WHERE thread_id = $1 AND user_id = $2",
        )
        .bind(thread_id)
        .bind(user_id)
        .fetch_all(&mut **self)
        .await?;

        Ok(Some(ConversationBundle {
            owner_name: person.clone(),
            head: ConversationHead {
                id,
                user_id,
                person,
                role_label,
                title,
                app_slug,
                created_at,
                updated_at,
            },
            messages,
            run_starts,
            events: events
                .into_iter()
                .map(|(run_id, seq, event, payload, created_at)| RunEventRow {
                    run_id,
                    seq,
                    event,
                    payload: parse_json(&payload),
                    created_at,
                })
                .collect(),
            contexts: contexts
                .into_iter()
                .map(
                    |(run_id, app_label, tab_label, record_id, core_version, profile_version)| {
                        RunContextRow {
                            run_id,
                            app_label,
                            tab_label,
                            record_id,
                            core_version,
                            profile_version,
                        }
                    },
                )
                .collect(),
            tool_calls: tool_calls
                .into_iter()
                .map(
                    |(run_id, call_id, tool, arguments, result, result_truncated)| ToolCallRow {
                        run_id,
                        call_id,
                        tool,
                        arguments: parse_json(&arguments),
                        result,
                        result_truncated,
                    },
                )
                .collect(),
            ledger: ledger
                .into_iter()
                .map(
                    |(run_id, model, tokens_in, tokens_out, cost_micro_usd)| LedgerRow {
                        run_id,
                        model,
                        tokens_in: i64::from(tokens_in),
                        tokens_out: i64::from(tokens_out),
                        cost_micro_usd,
                    },
                )
                .collect(),
            pending: pending
                .into_iter()
                .map(
                    |(id, tool_name, title, summary, status, payload, created_at, decided_at)| {
                        PendingRow {
                            id,
                            tool_name,
                            title,
                            summary,
                            status,
                            payload: parse_json(&payload),
                            created_at,
                            decided_at,
                        }
                    },
                )
                .collect(),
            feedback: feedback
                .into_iter()
                .map(
                    |(message_id, rating, reason, comment, updated_at)| FeedbackRow {
                        message_id,
                        rating,
                        reason,
                        comment,
                        updated_at,
                    },
                )
                .collect(),
        }))
    }

    /// Records where the person was and which prompt layers the run used (one row per run).
    pub async fn insert_ai_run_context(
        &mut self,
        run_id: Uuid,
        thread_id: Uuid,
        c: &RunContextRow,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO ai_run_contexts \
               (run_id, tenant_id, thread_id, app_label, tab_label, record_id, core_version, \
                profile_version) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(run_id)
        .bind(self.tenant_id)
        .bind(thread_id)
        .bind(&c.app_label)
        .bind(&c.tab_label)
        .bind(&c.record_id)
        .bind(&c.core_version)
        .bind(c.profile_version)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Best-effort variant of [`Self::insert_ai_run_context`]: the insert runs inside a SAVEPOINT,
    /// so a failure is rolled back to it and the surrounding transaction stays usable (diagnosis
    /// data never breaks the person's turn, S27). Returns whether the row was stored.
    pub async fn try_insert_ai_run_context(
        &mut self,
        run_id: Uuid,
        thread_id: Uuid,
        c: &RunContextRow,
    ) -> Result<bool, StoreError> {
        sqlx::query("SAVEPOINT run_context")
            .execute(&mut **self)
            .await?;
        if self
            .insert_ai_run_context(run_id, thread_id, c)
            .await
            .is_ok()
        {
            sqlx::query("RELEASE SAVEPOINT run_context")
                .execute(&mut **self)
                .await?;
            Ok(true)
        } else {
            sqlx::query("ROLLBACK TO SAVEPOINT run_context")
                .execute(&mut **self)
                .await?;
            Ok(false)
        }
    }

    /// Records what a tool call received and returned. A repeated `(run, call)` is kept as it was.
    pub async fn insert_ai_tool_call(
        &mut self,
        thread_id: Uuid,
        c: &ToolCallRow,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO ai_tool_calls \
               (id, tenant_id, thread_id, run_id, call_id, tool, arguments, result, \
                result_truncated) \
             VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb, $8, $9) \
             ON CONFLICT (tenant_id, run_id, call_id) DO NOTHING",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(thread_id)
        .bind(c.run_id)
        .bind(&c.call_id)
        .bind(&c.tool)
        .bind(c.arguments.to_string())
        .bind(&c.result)
        .bind(c.result_truncated)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The thread of an assistant answer that belongs to `user_id` (and is not deleted), or `None`
    /// for another person's answer, a user message, a deleted thread or another tenant's message.
    pub async fn find_ai_feedback_target(
        &mut self,
        message_id: Uuid,
        user_id: Uuid,
    ) -> Result<Option<FeedbackTarget>, StoreError> {
        let row: Option<(Uuid,)> = sqlx::query_as(
            "SELECT t.id FROM ai_messages m \
             JOIN ai_threads t ON t.id = m.thread_id AND t.tenant_id = m.tenant_id \
             WHERE m.id = $1 AND m.role = 'assistant' AND t.user_id = $2 AND t.deleted_at IS NULL",
        )
        .bind(message_id)
        .bind(user_id)
        .fetch_optional(&mut **self)
        .await?;
        Ok(row.map(|(thread_id,)| FeedbackTarget { thread_id }))
    }

    /// Creates or replaces the person's mark on an answer.
    pub async fn upsert_ai_feedback(
        &mut self,
        thread_id: Uuid,
        message_id: Uuid,
        user_id: Uuid,
        rating: &str,
        reason: Option<&str>,
        comment: Option<&str>,
    ) -> Result<FeedbackRow, StoreError> {
        let (rating, reason, comment, updated_at): (
            String,
            Option<String>,
            Option<String>,
            DateTime<Utc>,
        ) = sqlx::query_as(
            "INSERT INTO ai_message_feedback \
               (id, tenant_id, thread_id, message_id, user_id, rating, reason, comment) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) \
             ON CONFLICT (tenant_id, message_id, user_id) DO UPDATE SET \
               rating = EXCLUDED.rating, reason = EXCLUDED.reason, comment = EXCLUDED.comment, \
               updated_at = clock_timestamp() \
             RETURNING rating, reason, comment, updated_at",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(thread_id)
        .bind(message_id)
        .bind(user_id)
        .bind(rating)
        .bind(reason)
        .bind(comment)
        .fetch_one(&mut **self)
        .await?;
        Ok(FeedbackRow {
            message_id,
            rating,
            reason,
            comment,
            updated_at,
        })
    }

    /// Withdraws the person's mark. `false` when there was none.
    pub async fn delete_ai_feedback(
        &mut self,
        message_id: Uuid,
        user_id: Uuid,
    ) -> Result<bool, StoreError> {
        let done =
            sqlx::query("DELETE FROM ai_message_feedback WHERE message_id = $1 AND user_id = $2")
                .bind(message_id)
                .bind(user_id)
                .execute(&mut **self)
                .await?;
        Ok(done.rows_affected() == 1)
    }

    /// The person's marks on the answers of one of their threads (the chat shows them).
    pub async fn list_ai_feedback_of(
        &mut self,
        thread_id: Uuid,
        user_id: Uuid,
    ) -> Result<Vec<FeedbackRow>, StoreError> {
        let rows: Vec<FeedbackTuple> = sqlx::query_as(
            "SELECT message_id, rating, reason, comment, updated_at \
                 FROM ai_message_feedback WHERE thread_id = $1 AND user_id = $2",
        )
        .bind(thread_id)
        .bind(user_id)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(message_id, rating, reason, comment, updated_at)| FeedbackRow {
                    message_id,
                    rating,
                    reason,
                    comment,
                    updated_at,
                },
            )
            .collect())
    }
}
