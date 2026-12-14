//! VantiOS retention (S16): the daily purge of conversations older than the tenant's
//! `retention_days` and of conversations their owner deleted more than 24 h ago.
//!
//! It reuses the Postgres job queue (T38): [`schedule`] ticks hourly and enqueues, per active
//! tenant, one job of queue [`QUEUE`] unless one is pending, running or less than a day old
//! (`enqueue_job_unless_recent`, serialized by an advisory lock, so any number of API instances
//! schedule one job per tenant per day); the job runner claims it (`SKIP LOCKED`) and
//! [`register`]'s handler runs [`vantegrate_core_store::Store::run_ai_retention`], which takes a
//! per-tenant advisory lock so even a second concurrent pass does nothing. The audit trail and
//! the usage ledger are never touched. Logs carry counts per tenant, never content.

use std::time::Duration;

use chrono::Utc;
use serde_json::json;
use tokio::sync::watch;
use vantegrate_core_jobs::{JobContext, JobError, JobRunner};
use vantegrate_core_store::Store;
use vantegrate_core_store::jobs::NewJob;

pub const QUEUE: &str = "vantios-retention";
/// How often the scheduler looks for tenants whose daily job is due.
const TICK: Duration = Duration::from_secs(3600);
/// Least time between two jobs of one tenant. Below the 24 h the runner keeps finished jobs, so
/// the previous run is still visible when the scheduler decides.
const GAP: Duration = Duration::from_secs(20 * 3600);

/// Registers the purge handler on the job runner.
pub fn register(runner: JobRunner) -> JobRunner {
    runner.register(QUEUE, |ctx| async move { handle(ctx).await })
}

async fn handle(ctx: JobContext) -> Result<(), JobError> {
    let JobContext { store, tenant, .. } = ctx;
    match store.run_ai_retention(&tenant, Utc::now()).await? {
        Some(report) => tracing::info!(
            event = "vantios.retention",
            tenant = %tenant.slug(),
            retention_days = report.retention_days,
            threads_deleted = report.threads_deleted,
            "vantios retention pass finished"
        ),
        None => tracing::info!(
            event = "vantios.retention.skipped",
            tenant = %tenant.slug(),
            "another instance holds the retention lock"
        ),
    }
    Ok(())
}

/// Enqueues the daily job of every active tenant that has none due. Returns how many were
/// enqueued. It stops between tenants once `stop` is true. A failure for one tenant is logged and does not stop the others.
pub async fn enqueue_due(store: &Store, stop: &watch::Receiver<bool>) -> usize {
    let tenants = match store.list_active_tenants().await {
        Ok(t) => t,
        Err(e) => {
            tracing::error!(error = %e, "vantios retention: listing tenants failed");
            return 0;
        }
    };
    let mut enqueued = 0;
    for tenant in &tenants {
        if *stop.borrow() {
            break;
        }
        let result = async {
            let mut tx = store.begin_tenant(tenant).await?;
            let job = tx
                .enqueue_job_unless_recent(
                    &NewJob {
                        queue: QUEUE,
                        payload: json!({}),
                        delay: Duration::ZERO,
                        max_attempts: 3,
                    },
                    GAP,
                )
                .await?;
            tx.commit().await?;
            Ok::<_, vantegrate_core_store::StoreError>(job.is_some())
        }
        .await;
        match result {
            Ok(true) => enqueued += 1,
            Ok(false) => {}
            Err(e) => {
                tracing::error!(tenant = %tenant.slug(), error = %e, "vantios retention: scheduling failed");
            }
        }
    }
    enqueued
}

/// Runs until `stop` turns true: one [`enqueue_due`] at start and then every [`TICK`].
pub async fn schedule(store: Store, mut stop: watch::Receiver<bool>) {
    while !*stop.borrow() {
        let n = enqueue_due(&store, &stop).await;
        if n > 0 {
            tracing::info!(tenants = n, "vantios retention: jobs enqueued");
        }
        tokio::select! {
            () = tokio::time::sleep(TICK) => {}
            _ = stop.changed() => {}
        }
    }
}
