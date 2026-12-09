//! Postgres job queue (T38, migration 0022, ADR-0001 D44) against a real database as the
//! NON-superuser app role (`RLS_DATABASE_URL`, migrated + seeded with acme and globex). Every test
//! uses its own queue name, so tests (and other suites) never see each other's jobs.
//!
//! Run: `scripts/contracts/run-rust.sh` or
//! `RLS_DATABASE_URL=... cargo test -p vantegrate-integration-tests --test job_queue -- --ignored`

mod claim;
mod debounce;
mod runner;

use std::time::Duration;

use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_store::jobs::{DebounceMode, DebouncedItem, Enqueued, Job, NewJob};
use vantegrate_core_store::{Store, TenantContext};

pub const LONG: Duration = Duration::from_secs(60);
pub const LEASE: Duration = Duration::from_secs(30);

pub async fn store() -> Store {
    let url = std::env::var("RLS_DATABASE_URL").expect("RLS_DATABASE_URL is required");
    Store::connect(&url, 16).await.expect("connect as app role")
}

pub async fn tenant(store: &Store, slug: &str) -> TenantContext {
    store
        .find_active_tenant(slug)
        .await
        .unwrap()
        .unwrap_or_else(|| panic!("tenant {slug} must be seeded"))
}

/// A queue name no other test uses (matches the table CHECK).
pub fn queue() -> String {
    format!("t38-{}", Uuid::now_v7().simple())
}

pub struct Item<'a> {
    pub queue: &'a str,
    pub group: &'a str,
    pub value: Value,
    pub window: Duration,
    pub mode: DebounceMode,
    pub max_batch: i32,
}

impl<'a> Item<'a> {
    pub fn new(queue: &'a str, group: &'a str, n: i64) -> Self {
        Self {
            queue,
            group,
            value: json!(n),
            window: LONG,
            mode: DebounceMode::Fixed,
            max_batch: 100,
        }
    }
}

pub async fn enqueue(store: &Store, t: &TenantContext, i: &Item<'_>) -> Enqueued {
    let mut tx = store.begin_tenant(t).await.unwrap();
    let e = tx
        .enqueue_debounced(&DebouncedItem {
            queue: i.queue,
            group: i.group,
            item: i.value.clone(),
            window: i.window,
            mode: i.mode,
            max_batch: i.max_batch,
            max_attempts: 5,
        })
        .await
        .unwrap();
    tx.commit().await.unwrap();
    e
}

pub async fn enqueue_plain(store: &Store, t: &TenantContext, q: &str, n: i64, max: i32) -> Job {
    let mut tx = store.begin_tenant(t).await.unwrap();
    let j = tx
        .enqueue_job(&NewJob {
            queue: q,
            payload: json!({ "n": n }),
            delay: Duration::ZERO,
            max_attempts: max,
        })
        .await
        .unwrap();
    tx.commit().await.unwrap();
    j
}

pub async fn job(store: &Store, t: &TenantContext, id: Uuid) -> Job {
    let mut tx = store.begin_tenant(t).await.unwrap();
    let j = tx.get_job(id).await.unwrap().expect("job exists");
    tx.commit().await.unwrap();
    j
}

pub async fn claim(
    store: &Store,
    t: &TenantContext,
    q: &str,
    limit: i64,
    lease: Duration,
) -> Vec<Job> {
    let mut tx = store.begin_tenant(t).await.unwrap();
    let jobs = tx.claim_jobs(&[q.to_string()], limit, lease).await.unwrap();
    tx.commit().await.unwrap();
    jobs
}

pub async fn count(store: &Store, t: &TenantContext, q: &str) -> i64 {
    let mut tx = store.begin_tenant(t).await.unwrap();
    let n = sqlx::query_scalar("SELECT count(*) FROM jobs WHERE queue = $1")
        .bind(q)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    n
}
