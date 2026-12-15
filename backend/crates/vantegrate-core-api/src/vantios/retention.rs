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
use vantegrate_core_storage::{ObjectKey, ObjectStore, Scope, Storage};
use vantegrate_core_store::Store;
use vantegrate_core_store::jobs::NewJob;

pub const QUEUE: &str = "vantios-retention";
/// How often the scheduler looks for tenants whose daily job is due.
const TICK: Duration = Duration::from_secs(3600);
/// Least time between two jobs of one tenant. Below the 24 h the runner keeps finished jobs, so
/// the previous run is still visible when the scheduler decides.
const GAP: Duration = Duration::from_secs(20 * 3600);

/// Registers the purge handler on the job runner. `storage` is where the attachments of the purged
/// conversations live: their rows go with the conversation and the bucket copies are removed here.
pub fn register(runner: JobRunner, storage: Storage) -> JobRunner {
    runner.register(QUEUE, move |ctx| {
        let storage = storage.clone();
        async move { handle(ctx, &storage).await }
    })
}

async fn handle(ctx: JobContext, storage: &Storage) -> Result<(), JobError> {
    let JobContext { store, tenant, .. } = ctx;
    match store.run_ai_retention(&tenant, Utc::now()).await? {
        Some(report) => {
            let removed = remove_objects(storage, &tenant, &report.object_keys).await;
            tracing::info!(
                event = "vantios.retention",
                tenant = %tenant.slug(),
                retention_days = report.retention_days,
                threads_deleted = report.threads_deleted,
                attachments_deleted = removed,
                "vantios retention pass finished"
            );
        }
        None => tracing::info!(
            event = "vantios.retention.skipped",
            tenant = %tenant.slug(),
            "another instance holds the retention lock"
        ),
    }
    Ok(())
}

/// Deletes the bucket copies of the attachments of purged conversations. Best effort: the rows are
/// already gone, so a failure is logged with the key (an operator can reap it) and never fails the
/// job (a retry would find nothing to do). Returns how many were removed.
async fn remove_objects(
    storage: &Storage,
    tenant: &vantegrate_core_store::TenantContext,
    keys: &[String],
) -> usize {
    if keys.is_empty() {
        return 0;
    }
    let Ok(scope) = Scope::new(tenant.id(), vantegrate_core_types::modules::VANTIOS) else {
        return 0;
    };
    let mut removed = 0;
    for raw in keys {
        let Ok(key) = ObjectKey::parse(raw) else {
            continue;
        };
        match storage.delete(&scope, &key).await {
            Ok(()) => removed += 1,
            Err(e) => tracing::warn!(
                error = %e,
                object_key = %raw,
                "vantios retention: could not delete an attachment object"
            ),
        }
    }
    removed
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
