//! Postgres job queue (T38, migration 0022, ADR-0001 D44). Everything runs in the tenant
//! transaction ([`crate::Store::begin_tenant`]): RLS is the only access path, so a claim made for
//! tenant A can never see or touch tenant B's jobs. The worker loop in `vantegrate-core-jobs`
//! iterates the active tenants and claims per tenant.
//!
//! Lifecycle: `pending` -> `running` (claim; attempt counted, lease taken) -> `done`, or back to
//! `pending` with a backoff (`fail`), or `dead` when the attempts are exhausted. A `running` job
//! whose lease expired is claimable again (crashed worker); `complete`/`fail`/`release`/
//! `extend_lease` are fenced by the attempt number, so a worker that lost its lease cannot
//! overwrite the outcome of the one that took over.

use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::Row;
use sqlx::postgres::PgRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

/// Longest `last_error` kept (the table CHECK allows 4000 characters).
const MAX_ERROR_CHARS: usize = 2000;

#[derive(Debug, Clone, PartialEq)]
pub struct Job {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub queue: String,
    pub dedupe_key: Option<String>,
    pub payload: Value,
    pub run_at: DateTime<Utc>,
    /// Attempts started so far (the claim that returned this job included).
    pub attempts: i32,
    pub max_attempts: i32,
    pub locked_until: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub state: String,
    pub batch_open: bool,
    pub created_at: DateTime<Utc>,
}

const COLUMNS: &str = "id, tenant_id, queue, dedupe_key, payload::text AS payload, run_at, \
    attempts, max_attempts, locked_until, last_error, state, batch_open, created_at";

fn job_from_row(r: &PgRow) -> Result<Job, StoreError> {
    let payload: String = r.try_get("payload")?;
    Ok(Job {
        id: r.try_get("id")?,
        tenant_id: r.try_get("tenant_id")?,
        queue: r.try_get("queue")?,
        dedupe_key: r.try_get("dedupe_key")?,
        payload: serde_json::from_str(&payload).map_err(|e| sqlx::Error::Decode(Box::new(e)))?,
        run_at: r.try_get("run_at")?,
        attempts: r.try_get("attempts")?,
        max_attempts: r.try_get("max_attempts")?,
        locked_until: r.try_get("locked_until")?,
        last_error: r.try_get("last_error")?,
        state: r.try_get("state")?,
        batch_open: r.try_get("batch_open")?,
        created_at: r.try_get("created_at")?,
    })
}

/// A plain (non-debounced) job.
pub struct NewJob<'a> {
    pub queue: &'a str,
    pub payload: Value,
    /// Wait before the job becomes due.
    pub delay: Duration,
    pub max_attempts: i32,
}

/// How a debounced window behaves when another item joins it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DebounceMode {
    /// The window starts with the first item and is NOT extended (the TS batcher: its timer starts
    /// only when idle, `inbound-batcher.ts:130-140`). Bounded latency, no starvation.
    Fixed,
    /// Every new item pushes `run_at` to now + window (classic trailing debounce).
    Trailing,
}

/// One item for a debounced batch: same (tenant, queue, key) -> same pending job.
pub struct DebouncedItem<'a> {
    pub queue: &'a str,
    /// Debounce group within the queue, e.g. `Web:<sessionId>` (the TS batcher's map key).
    pub group: &'a str,
    pub item: Value,
    pub window: Duration,
    pub mode: DebounceMode,
    /// A batch holding this many items is closed and due immediately; the next item starts a new
    /// job. At least 1.
    pub max_batch: i32,
    pub max_attempts: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Enqueued {
    pub job_id: Uuid,
    /// False when the item joined an already pending job.
    pub created: bool,
    /// The batch reached `max_batch` with this item (it is closed and due now).
    pub batch_full: bool,
}

fn secs(d: Duration) -> f64 {
    d.as_secs_f64()
}

/// Backoff before attempt `attempts + 1`: `base * 2^(attempts - 1)` capped at `cap` (jitter is
/// applied by the database on top: between 50% and 100% of this value).
pub fn backoff_delay(attempts: i32, base: Duration, cap: Duration) -> Duration {
    let exp = u32::try_from(attempts.saturating_sub(1).clamp(0, 30)).unwrap_or(30);
    base.saturating_mul(1u32 << exp).min(cap)
}

/// Result of [`TenantTx::fail_job`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailOutcome {
    /// Back to `pending`, due after the backoff.
    Retry,
    /// Attempts exhausted: `dead`, `last_error` kept.
    Dead,
    /// The lease was lost (expired and reclaimed, or already finished): nothing changed.
    LeaseLost,
}

fn truncate_error(e: &str) -> String {
    e.chars().take(MAX_ERROR_CHARS).collect()
}

/// `COLUMNS` qualified for the claim's `UPDATE ... FROM due` (`id` would be ambiguous).
const CLAIM_COLUMNS: &str = "jobs.id, jobs.tenant_id, jobs.queue, jobs.dedupe_key, \
    jobs.payload::text AS payload, jobs.run_at, jobs.attempts, jobs.max_attempts, \
    jobs.locked_until, jobs.last_error, jobs.state, jobs.batch_open, jobs.created_at";

impl crate::Store {
    /// Every active tenant, as the tenant contexts the worker loop claims for. `tenants` has no
    /// RLS (tenant resolution reads it too), so this exposes ids and slugs only, never jobs.
    pub async fn list_active_tenants(&self) -> Result<Vec<crate::TenantContext>, StoreError> {
        let rows: Vec<(Uuid, String)> =
            sqlx::query_as("SELECT id, slug FROM tenants WHERE is_active ORDER BY id")
                .fetch_all(&self.pool)
                .await?;
        Ok(rows
            .into_iter()
            .map(|(id, slug)| crate::TenantContext::new(id, slug))
            .collect())
    }
}

impl TenantTx {
    /// Enqueues a plain job.
    pub async fn enqueue_job(&mut self, j: &NewJob<'_>) -> Result<Job, StoreError> {
        self.insert_job(j, None, j.payload.to_string()).await
    }

    /// A job of a group: [`Self::claim_jobs`] never runs two of one group at once. Its payload is
    /// an array of one item, like every job with a group.
    pub async fn enqueue_grouped_job(
        &mut self,
        j: &NewJob<'_>,
        group: &str,
    ) -> Result<Job, StoreError> {
        let payload = Value::Array(vec![j.payload.clone()]).to_string();
        self.insert_job(j, Some(group), payload).await
    }

    async fn insert_job(
        &mut self,
        j: &NewJob<'_>,
        group: Option<&str>,
        payload: String,
    ) -> Result<Job, StoreError> {
        let row = sqlx::query(&format!(
            "INSERT INTO jobs (id, tenant_id, queue, payload, run_at, max_attempts, dedupe_key) \
             VALUES ($1, $2, $3, $4::text::jsonb, clock_timestamp() + make_interval(secs => $5), $6, $7) \
             RETURNING {COLUMNS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(j.queue)
        .bind(payload)
        .bind(secs(j.delay))
        .bind(j.max_attempts)
        .bind(group)
        .fetch_one(&mut **self)
        .await?;
        job_from_row(&row)
    }

    /// Whether a job of this group waits (`pending_only`) or waits or runs.
    pub async fn group_has_job(
        &mut self,
        queue: &str,
        group: &str,
        pending_only: bool,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM jobs WHERE queue = $1 AND dedupe_key = $2 \
               AND (state = 'pending' OR (state = 'running' AND NOT $3)))",
        )
        .bind(queue)
        .bind(group)
        .bind(pending_only)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Enqueues a plain job unless the tenant's queue already has one pending or running, or one
    /// created less than `gap` ago: how a periodic job (a daily purge) is scheduled by every API
    /// instance without running twice. Serialized per (tenant, queue) by a transaction advisory
    /// lock, so two instances ticking at once enqueue one job. `None` when nothing was enqueued.
    pub async fn enqueue_job_unless_recent(
        &mut self,
        j: &NewJob<'_>,
        gap: Duration,
    ) -> Result<Option<Job>, StoreError> {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!("job-schedule:{}:{}", self.tenant_id, j.queue))
            .execute(&mut **self)
            .await?;
        let (exists,): (bool,) = sqlx::query_as(
            "SELECT EXISTS (SELECT 1 FROM jobs WHERE queue = $1 AND ( \
                 state IN ('pending', 'running') \
                 OR created_at > clock_timestamp() - make_interval(secs => $2)))",
        )
        .bind(j.queue)
        .bind(secs(gap))
        .fetch_one(&mut **self)
        .await?;
        if exists {
            return Ok(None);
        }
        self.enqueue_job(j).await.map(Some)
    }

    /// Adds `item` to the open pending batch of (this tenant, queue, group), or starts one. The
    /// item is appended at the END of the payload array (arrival order). A batch that reaches
    /// `max_batch` is closed and due now; the next item starts a new job, which the claim query
    /// runs after it and never at the same time (same-group serialization).
    pub async fn enqueue_debounced(
        &mut self,
        d: &DebouncedItem<'_>,
    ) -> Result<Enqueued, StoreError> {
        let max_batch = d.max_batch.max(1);
        let item = d.item.to_string();
        let trailing = d.mode == DebounceMode::Trailing;
        // The unique index allows one open batch per group, so a conflict means "join it". The
        // WHERE skips a batch that is already full (only possible if `max_batch` shrank between
        // calls): close it and insert again.
        for _ in 0..3 {
            let row = sqlx::query(
                "INSERT INTO jobs (id, tenant_id, queue, dedupe_key, payload, run_at, max_attempts, batch_open) \
                 VALUES ($1, $2, $3, $4, jsonb_build_array($5::text::jsonb), \
                         CASE WHEN $9 <= 1 THEN clock_timestamp() \
                              ELSE clock_timestamp() + make_interval(secs => $6) END, \
                         $7, $9 > 1) \
                 ON CONFLICT (tenant_id, queue, dedupe_key) WHERE state = 'pending' AND batch_open \
                 DO UPDATE SET \
                    payload = jobs.payload || jsonb_build_array($5::text::jsonb), \
                    batch_open = jsonb_array_length(jobs.payload) + 1 < $9, \
                    run_at = CASE \
                        WHEN jsonb_array_length(jobs.payload) + 1 >= $9 \
                            THEN LEAST(jobs.run_at, clock_timestamp()) \
                        WHEN $8 THEN clock_timestamp() + make_interval(secs => $6) \
                        ELSE jobs.run_at END, \
                    updated_at = clock_timestamp() \
                 WHERE jsonb_array_length(jobs.payload) < $9 \
                 RETURNING id, (xmax = 0) AS created, NOT batch_open AS full",
            )
            .bind(new_id())
            .bind(self.tenant_id)
            .bind(d.queue)
            .bind(d.group)
            .bind(&item)
            .bind(secs(d.window))
            .bind(d.max_attempts)
            .bind(trailing)
            .bind(max_batch)
            .fetch_optional(&mut **self)
            .await?;
            if let Some(row) = row {
                return Ok(Enqueued {
                    job_id: row.try_get("id")?,
                    created: row.try_get("created")?,
                    batch_full: row.try_get("full")?,
                });
            }
            sqlx::query(
                "UPDATE jobs SET batch_open = false, run_at = LEAST(run_at, clock_timestamp()), \
                        updated_at = clock_timestamp() \
                 WHERE queue = $1 AND dedupe_key = $2 AND state = 'pending' AND batch_open",
            )
            .bind(d.queue)
            .bind(d.group)
            .execute(&mut **self)
            .await?;
        }
        Err(StoreError::Db(sqlx::Error::Protocol(
            "debounced enqueue did not settle".into(),
        )))
    }

    /// Claims up to `limit` due jobs of `queues` for this tenant: `FOR UPDATE SKIP LOCKED`, so
    /// concurrent workers never get the same job; each claim counts an attempt and takes a lease
    /// of `lease`. Also recovers crashed workers: a `running` job whose lease expired is claimed
    /// again, or marked `dead` when its attempts are already exhausted. Jobs with a group wait for
    /// an earlier job of the same group (running, or pending and due earlier), so a group is never
    /// processed concurrently nor out of order. Returned in (run_at, id) order.
    pub async fn claim_jobs(
        &mut self,
        queues: &[String],
        limit: i64,
        lease: Duration,
    ) -> Result<Vec<Job>, StoreError> {
        // SKIP LOCKED here too: two claimers must not queue up behind each other's expiry sweep.
        // Scoped to `queues`: a claimer of another queue must not lock (and so hide, until it
        // commits) rows this claimer's caller expects to be swept.
        sqlx::query(
            "UPDATE jobs SET state = 'dead', locked_until = NULL, updated_at = clock_timestamp(), \
                    last_error = COALESCE(last_error, 'lease expired') \
             WHERE id IN (SELECT id FROM jobs \
                           WHERE queue = ANY($1) AND state = 'running' \
                             AND locked_until < clock_timestamp() \
                             AND attempts >= max_attempts \
                           FOR UPDATE SKIP LOCKED)",
        )
        .bind(queues)
        .execute(&mut **self)
        .await?;
        let rows = sqlx::query(&format!(
            "WITH due AS ( \
               SELECT j.id FROM jobs j \
                WHERE j.queue = ANY($1) \
                  AND ((j.state = 'pending' AND j.run_at <= clock_timestamp()) \
                    OR (j.state = 'running' AND j.locked_until < clock_timestamp())) \
                  AND (j.dedupe_key IS NULL OR NOT EXISTS ( \
                        SELECT 1 FROM jobs o \
                         WHERE o.tenant_id = j.tenant_id AND o.queue = j.queue \
                           AND o.dedupe_key = j.dedupe_key AND o.id <> j.id \
                           AND (o.state = 'running' \
                                OR (o.state = 'pending' AND (o.run_at, o.id) < (j.run_at, j.id))))) \
                ORDER BY j.run_at, j.id LIMIT $2 \
                FOR UPDATE OF j SKIP LOCKED) \
             UPDATE jobs SET state = 'running', attempts = attempts + 1, batch_open = false, \
                    locked_until = clock_timestamp() + make_interval(secs => $3), \
                    updated_at = clock_timestamp() \
             FROM due WHERE jobs.id = due.id \
             RETURNING {CLAIM_COLUMNS}"
        ))
        .bind(queues)
        .bind(limit)
        .bind(secs(lease))
        .fetch_all(&mut **self)
        .await?;
        let mut jobs = rows
            .iter()
            .map(job_from_row)
            .collect::<Result<Vec<_>, _>>()?;
        jobs.sort_by_key(|j| (j.run_at, j.id));
        Ok(jobs)
    }

    /// Marks a claimed job `done`. False when the lease was lost (attempt mismatch / not running).
    pub async fn complete_job(&mut self, id: Uuid, attempt: i32) -> Result<bool, StoreError> {
        let n = sqlx::query(
            "UPDATE jobs SET state = 'done', locked_until = NULL, updated_at = clock_timestamp() \
             WHERE id = $1 AND state = 'running' AND attempts = $2",
        )
        .bind(id)
        .bind(attempt)
        .execute(&mut **self)
        .await?
        .rows_affected();
        Ok(n == 1)
    }

    /// Records a failed attempt: back to `pending` after `delay` (jittered down by up to 50%), or
    /// `dead` when this was the last allowed attempt. `last_error` is kept either way.
    pub async fn fail_job(
        &mut self,
        id: Uuid,
        attempt: i32,
        error: &str,
        delay: Duration,
    ) -> Result<FailOutcome, StoreError> {
        let state: Option<String> = sqlx::query_scalar(
            "UPDATE jobs SET \
                state = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'pending' END, \
                locked_until = NULL, last_error = $3, \
                run_at = CASE WHEN attempts >= max_attempts THEN run_at \
                         ELSE clock_timestamp() + make_interval(secs => $4 * (0.5 + random() * 0.5)) END, \
                updated_at = clock_timestamp() \
             WHERE id = $1 AND state = 'running' AND attempts = $2 RETURNING state",
        )
        .bind(id)
        .bind(attempt)
        .bind(truncate_error(error))
        .bind(secs(delay))
        .fetch_optional(&mut **self)
        .await?;
        Ok(match state.as_deref() {
            Some("dead") => FailOutcome::Dead,
            Some(_) => FailOutcome::Retry,
            None => FailOutcome::LeaseLost,
        })
    }

    /// Gives a claimed job back without counting the attempt (graceful shutdown): `pending`, due
    /// now.
    pub async fn release_job(&mut self, id: Uuid, attempt: i32) -> Result<bool, StoreError> {
        let n = sqlx::query(
            "UPDATE jobs SET state = 'pending', attempts = attempts - 1, locked_until = NULL, \
                    run_at = clock_timestamp(), updated_at = clock_timestamp() \
             WHERE id = $1 AND state = 'running' AND attempts = $2",
        )
        .bind(id)
        .bind(attempt)
        .execute(&mut **self)
        .await?
        .rows_affected();
        Ok(n == 1)
    }

    /// Renews the lease of a job that is still being processed. False when the lease was lost.
    pub async fn extend_job_lease(
        &mut self,
        id: Uuid,
        attempt: i32,
        lease: Duration,
    ) -> Result<bool, StoreError> {
        let n = sqlx::query(
            "UPDATE jobs SET locked_until = clock_timestamp() + make_interval(secs => $3), \
                    updated_at = clock_timestamp() \
             WHERE id = $1 AND state = 'running' AND attempts = $2 AND locked_until >= clock_timestamp()",
        )
        .bind(id)
        .bind(attempt)
        .bind(secs(lease))
        .execute(&mut **self)
        .await?
        .rows_affected();
        Ok(n == 1)
    }

    pub async fn get_job(&mut self, id: Uuid) -> Result<Option<Job>, StoreError> {
        let row = sqlx::query(&format!("SELECT {COLUMNS} FROM jobs WHERE id = $1"))
            .bind(id)
            .fetch_optional(&mut **self)
            .await?;
        row.as_ref().map(job_from_row).transpose()
    }

    /// Retention: deletes this tenant's `done` jobs older than `done_for` and `dead` jobs older
    /// than `dead_for` (the durable successor of the TS batcher's idle-key sweep, 5 min /
    /// 30 min, `inbound-batcher.ts:19-25`). Returns the rows removed.
    pub async fn purge_finished_jobs(
        &mut self,
        done_for: Duration,
        dead_for: Duration,
    ) -> Result<u64, StoreError> {
        Ok(sqlx::query(
            "DELETE FROM jobs WHERE \
               (state = 'done' AND updated_at < clock_timestamp() - make_interval(secs => $1)) \
            OR (state = 'dead' AND updated_at < clock_timestamp() - make_interval(secs => $2))",
        )
        .bind(secs(done_for))
        .bind(secs(dead_for))
        .execute(&mut **self)
        .await?
        .rows_affected())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: Duration = Duration::from_secs(1);

    #[test]
    fn backoff_doubles_per_attempt_and_is_capped() {
        let cap = Duration::from_secs(600);
        let d = |a| backoff_delay(a, Duration::from_secs(5), cap);
        assert_eq!(d(1), 5 * S);
        assert_eq!(d(2), 10 * S);
        assert_eq!(d(3), 20 * S);
        assert_eq!(d(8), 600 * S);
        assert_eq!(d(1000), cap);
        assert_eq!(d(0), 5 * S);
    }

    #[test]
    fn errors_are_truncated_on_characters() {
        let e = "é".repeat(5000);
        assert_eq!(truncate_error(&e).chars().count(), MAX_ERROR_CHARS);
    }
}
