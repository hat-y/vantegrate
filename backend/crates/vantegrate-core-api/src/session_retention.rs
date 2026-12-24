//! The daily purge of sessions unused for 90 days (setup-vantegrate-look T13), on the Postgres job
//! queue like VantiOS retention: [`schedule`] ticks hourly and enqueues at most one job per tenant
//! a day. The purge is a plain delete, so running it twice is harmless.

use std::time::Duration;

use chrono::Utc;
use serde_json::json;
use tokio::sync::watch;
use vantegrate_core_jobs::{JobContext, JobRunner};
use vantegrate_core_store::Store;
use vantegrate_core_store::jobs::NewJob;

pub const QUEUE: &str = "user-sessions-retention";
const TICK: Duration = Duration::from_secs(3600);
/// Below the 24 h the runner keeps finished jobs, so the previous run is still visible.
const GAP: Duration = Duration::from_secs(20 * 3600);

pub fn register(runner: JobRunner) -> JobRunner {
    runner.register(QUEUE, |ctx| async move {
        let JobContext { store, tenant, .. } = ctx;
        let deleted = store.purge_user_sessions(&tenant, Utc::now()).await?;
        tracing::info!(
            event = "sessions.retention",
            tenant = %tenant.slug(),
            sessions_deleted = deleted,
            "session retention pass finished"
        );
        Ok(())
    })
}

/// Enqueues the daily job of every active tenant that has none due. A failure for one tenant is
/// logged and does not stop the others.
async fn enqueue_due(store: &Store, stop: &watch::Receiver<bool>) {
    let tenants = match store.list_active_tenants().await {
        Ok(t) => t,
        Err(e) => {
            tracing::error!(error = %e, "session retention: listing tenants failed");
            return;
        }
    };
    for tenant in &tenants {
        if *stop.borrow() {
            break;
        }
        let result = async {
            let mut tx = store.begin_tenant(tenant).await?;
            tx.enqueue_job_unless_recent(
                &NewJob {
                    queue: QUEUE,
                    payload: json!({}),
                    delay: Duration::ZERO,
                    max_attempts: 3,
                },
                GAP,
            )
            .await?;
            tx.commit().await
        }
        .await;
        if let Err(e) = result {
            tracing::error!(tenant = %tenant.slug(), error = %e, "session retention: scheduling failed");
        }
    }
}

/// Runs until `stop` turns true: one pass at start and then every hour.
pub async fn schedule(store: Store, mut stop: watch::Receiver<bool>) {
    while !*stop.borrow() {
        enqueue_due(&store, &stop).await;
        tokio::select! {
            () = tokio::time::sleep(TICK) => {}
            _ = stop.changed() => {}
        }
    }
}
