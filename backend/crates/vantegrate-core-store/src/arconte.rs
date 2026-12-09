//! Arconte run history (T39, migration 0023, ADR-0001 D45). A run header and its per-model
//! results are written in ONE transaction by [`TenantTx::insert_arconte_run`]; reads are filtered
//! by the creator in SQL (a run of another user is simply not found, like TS `getRunDetail`).
//! JSONB and NUMERIC travel as text, like the rest of the store.

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

/// One model's outcome to persist.
#[derive(Debug, Clone, PartialEq)]
pub struct NewArconteResult {
    /// Index of the model in the request (0..=3).
    pub position: i16,
    pub model: String,
    /// The extracted document; `Some` exactly when the model succeeded.
    pub response: Option<Value>,
    pub error: Option<String>,
    pub latency_ms: Option<i32>,
    pub prompt_tokens: Option<i32>,
    pub completion_tokens: Option<i32>,
    /// Decimal text for `numeric(12,8)`, e.g. `0.00123400`; never a float.
    pub cost_usd: Option<String>,
    pub is_error: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NewArconteRun {
    pub id: Uuid,
    /// When the request started (before the fan-out).
    pub run_ts: DateTime<Utc>,
    pub prompt: String,
    pub schema_hint: Option<String>,
    pub models: Vec<String>,
    pub created_by: Uuid,
    pub results: Vec<NewArconteResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ArconteRunRow {
    pub id: Uuid,
    pub run_ts: DateTime<Utc>,
    pub prompt: String,
    pub schema_hint: Option<String>,
    pub models: Vec<String>,
    pub created_by: Uuid,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, FromRow)]
pub struct ArconteResultRow {
    pub id: Uuid,
    pub model: String,
    /// jsonb as text; `None` for a failed model.
    pub response: Option<String>,
    pub error: Option<String>,
    pub latency_ms: Option<i32>,
    pub prompt_tokens: Option<i32>,
    pub completion_tokens: Option<i32>,
    pub cost_usd: Option<String>,
    pub is_error: bool,
    pub created_at: DateTime<Utc>,
}

const RUN_COLUMNS: &str = "id, run_ts, prompt, schema_hint, models, created_by, created_at";

impl TenantTx {
    /// Inserts the run header and every result (the caller commits: all or nothing).
    pub async fn insert_arconte_run(&mut self, run: &NewArconteRun) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO arconte_runs (id, tenant_id, run_ts, prompt, schema_hint, models, created_by) \
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(run.id)
        .bind(self.tenant_id)
        .bind(run.run_ts)
        .bind(&run.prompt)
        .bind(&run.schema_hint)
        .bind(&run.models)
        .bind(run.created_by)
        .execute(&mut **self)
        .await?;
        for r in &run.results {
            let response = r.response.as_ref().map(Value::to_string);
            sqlx::query(
                "INSERT INTO arconte_run_results \
                   (id, tenant_id, run_id, ordinal, model, response, error, latency_ms, \
                    prompt_tokens, completion_tokens, cost_usd, is_error) \
                 VALUES ($1, $2, $3, $4, $5, $6::text::jsonb, $7, $8, $9, $10, $11::text::numeric, $12)",
            )
            .bind(new_id())
            .bind(self.tenant_id)
            .bind(run.id)
            .bind(r.position)
            .bind(&r.model)
            .bind(response)
            .bind(&r.error)
            .bind(r.latency_ms)
            .bind(r.prompt_tokens)
            .bind(r.completion_tokens)
            .bind(&r.cost_usd)
            .bind(r.is_error)
            .execute(&mut **self)
            .await?;
        }
        Ok(())
    }

    /// The caller's runs, newest first (`run_ts`, then insertion order), at most `limit`.
    pub async fn list_arconte_runs(
        &mut self,
        created_by: Uuid,
        limit: i64,
    ) -> Result<Vec<ArconteRunRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {RUN_COLUMNS} FROM arconte_runs WHERE created_by = $1 \
             ORDER BY run_ts DESC, id DESC LIMIT $2"
        ))
        .bind(created_by)
        .bind(limit)
        .fetch_all(&mut **self)
        .await?)
    }

    /// One run of `created_by` with its results in request order; `None` when it does not exist
    /// or belongs to another user or tenant (indistinguishable on purpose).
    pub async fn find_arconte_run(
        &mut self,
        id: Uuid,
        created_by: Uuid,
    ) -> Result<Option<(ArconteRunRow, Vec<ArconteResultRow>)>, StoreError> {
        let Some(run) = sqlx::query_as::<_, ArconteRunRow>(&format!(
            "SELECT {RUN_COLUMNS} FROM arconte_runs WHERE id = $1 AND created_by = $2"
        ))
        .bind(id)
        .bind(created_by)
        .fetch_optional(&mut **self)
        .await?
        else {
            return Ok(None);
        };
        let results = sqlx::query_as(
            "SELECT id, model, response::text AS response, error, latency_ms, prompt_tokens, \
                    completion_tokens, cost_usd::text AS cost_usd, is_error, created_at \
             FROM arconte_run_results WHERE run_id = $1 ORDER BY ordinal",
        )
        .bind(id)
        .fetch_all(&mut **self)
        .await?;
        Ok(Some((run, results)))
    }
}
