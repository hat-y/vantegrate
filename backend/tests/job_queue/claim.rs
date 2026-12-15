//! Claim, lease, retry/backoff/dead and cross-tenant behaviour of the store functions.

use super::*;
use vantegrate_core_store::jobs::{FailOutcome, backoff_delay};

async fn due(store: &Store, t: &TenantContext, q: &str, group: &str, n: i64) -> Uuid {
    let mut i = Item::new(q, group, n);
    i.window = Duration::ZERO;
    enqueue(store, t, &i).await.job_id
}

async fn fail(store: &Store, t: &TenantContext, j: &Job, delay: Duration) -> FailOutcome {
    let mut tx = store.begin_tenant(t).await.unwrap();
    let out = tx
        .fail_job(j.id, j.attempts, "boom: upstream 502", delay)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    out
}

async fn complete(store: &Store, t: &TenantContext, j: &Job) -> bool {
    let mut tx = store.begin_tenant(t).await.unwrap();
    let ok = tx.complete_job(j.id, j.attempts).await.unwrap();
    tx.commit().await.unwrap();
    ok
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn concurrent_claimers_never_get_the_same_job() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    for n in 0..40 {
        enqueue_plain(&s, &acme, &q, n, 3).await;
    }
    let mut tasks = Vec::new();
    for _ in 0..8 {
        let (s, acme, q) = (s.clone(), acme.clone(), q.clone());
        tasks.push(tokio::spawn(async move {
            let mut got = Vec::new();
            loop {
                let batch = claim(&s, &acme, &q, 3, LEASE).await;
                if batch.is_empty() {
                    break;
                }
                got.extend(batch.into_iter().map(|j| j.id));
            }
            got
        }));
    }
    let mut all = Vec::new();
    for t in tasks {
        all.extend(t.await.unwrap());
    }
    assert_eq!(all.len(), 40, "every job claimed once");
    all.sort();
    all.dedup();
    assert_eq!(all.len(), 40, "no job claimed twice");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_group_is_processed_one_job_at_a_time_in_order() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let first = due(&s, &acme, &q, "Web:s1", 1).await;
    let claimed = claim(&s, &acme, &q, 10, LEASE).await;
    assert_eq!(claimed.iter().map(|j| j.id).collect::<Vec<_>>(), [first]);
    let second = due(&s, &acme, &q, "Web:s1", 2).await; // arrives while the first runs
    assert_ne!(first, second);
    assert!(
        claim(&s, &acme, &q, 10, LEASE).await.is_empty(),
        "blocked by the running job"
    );
    assert!(complete(&s, &acme, &claimed[0]).await);
    let next = claim(&s, &acme, &q, 10, LEASE).await;
    assert_eq!(
        next.iter()
            .map(|j| (j.id, j.payload.clone()))
            .collect::<Vec<_>>(),
        [(second, json!([2]))]
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_failure_retries_with_backoff_then_goes_dead_keeping_the_last_error() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let id = enqueue_plain(&s, &acme, &q, 1, 3).await.id;
    for attempt in 1..=2 {
        let j = claim(&s, &acme, &q, 1, LEASE).await.remove(0);
        assert_eq!((j.id, j.attempts), (id, attempt));
        assert_eq!(
            fail(&s, &acme, &j, Duration::from_secs(30)).await,
            FailOutcome::Retry
        );
        let after = job(&s, &acme, id).await;
        assert_eq!(after.state, "pending");
        assert_eq!(after.last_error.as_deref(), Some("boom: upstream 502"));
        // Backoff 30 s with jitter keeps at least half of it: not due.
        // Compared with the database clock: the host's may drift (container VM).
        let mut tx = s.begin_tenant(&acme).await.unwrap();
        let now: chrono::DateTime<chrono::Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        let wait = (after.run_at - now).num_seconds();
        assert!((14..=31).contains(&wait), "wait {wait}s");
        assert!(claim(&s, &acme, &q, 1, LEASE).await.is_empty());
        // Make it due again for the next round (the app role may update run_at).
        let mut tx = s.begin_tenant(&acme).await.unwrap();
        sqlx::query("UPDATE jobs SET run_at = clock_timestamp() WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    }
    let j = claim(&s, &acme, &q, 1, LEASE).await.remove(0);
    assert_eq!(j.attempts, 3);
    assert_eq!(
        fail(&s, &acme, &j, Duration::from_secs(30)).await,
        FailOutcome::Dead
    );
    let dead = job(&s, &acme, id).await;
    assert_eq!((dead.state.as_str(), dead.attempts), ("dead", 3));
    assert_eq!(dead.last_error.as_deref(), Some("boom: upstream 502"));
    assert!(dead.locked_until.is_none());
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(
        claim(&s, &acme, &q, 1, LEASE).await.is_empty(),
        "dead is final"
    );
}

#[test]
fn backoff_is_exponential_and_capped() {
    let (base, cap) = (Duration::from_secs(5), Duration::from_secs(60));
    let d: Vec<u64> = (1..=6)
        .map(|a| backoff_delay(a, base, cap).as_secs())
        .collect();
    assert_eq!(d, [5, 10, 20, 40, 60, 60]);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn an_expired_lease_is_reclaimed_and_the_old_worker_cannot_overwrite_it() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let id = enqueue_plain(&s, &acme, &q, 1, 3).await.id;
    let crashed = claim(&s, &acme, &q, 1, Duration::from_millis(200))
        .await
        .remove(0);
    assert_eq!(crashed.attempts, 1);
    assert!(
        claim(&s, &acme, &q, 1, LEASE).await.is_empty(),
        "lease still valid"
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    let again = claim(&s, &acme, &q, 1, LEASE).await.remove(0);
    assert_eq!((again.id, again.attempts), (id, 2));
    // The crashed worker wakes up: every write fenced by the attempt is a no-op.
    assert!(!complete(&s, &acme, &crashed).await);
    assert_eq!(
        fail(&s, &acme, &crashed, Duration::ZERO).await,
        FailOutcome::LeaseLost
    );
    assert_eq!(job(&s, &acme, id).await.state, "running");
    assert!(complete(&s, &acme, &again).await);
    assert_eq!(job(&s, &acme, id).await.state, "done");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_job_whose_lease_keeps_expiring_ends_dead_not_in_a_loop() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let id = enqueue_plain(&s, &acme, &q, 1, 2).await.id;
    for attempt in 1..=2 {
        let j = claim(&s, &acme, &q, 1, Duration::from_millis(100))
            .await
            .remove(0);
        assert_eq!(j.attempts, attempt);
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    assert!(claim(&s, &acme, &q, 1, LEASE).await.is_empty());
    let dead = job(&s, &acme, id).await;
    assert_eq!(
        (dead.state.as_str(), dead.last_error.as_deref()),
        ("dead", Some("lease expired"))
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn another_queues_claimer_does_not_hold_back_the_expiry_sweep_of_this_queue() {
    // A claimer of another queue (the runner tests, the server's runner) has its transaction
    // open while ours sweeps: its sweep must not lock this queue's rows, or SKIP LOCKED makes
    // ours skip them and the exhausted job still reads `running`.
    let (s, q, other) = (store().await, queue(), queue());
    let acme = tenant(&s, "acme").await;
    let id = enqueue_plain(&s, &acme, &q, 1, 1).await.id;
    claim(&s, &acme, &q, 1, Duration::from_millis(50)).await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    let mut busy = s.begin_tenant(&acme).await.unwrap();
    assert!(
        busy.claim_jobs(&[other], 1, LEASE)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(claim(&s, &acme, &q, 1, LEASE).await.is_empty());
    let dead = job(&s, &acme, id).await; // read while the other claimer is still open
    busy.commit().await.unwrap();
    assert_eq!(
        (dead.state.as_str(), dead.last_error.as_deref()),
        ("dead", Some("lease expired"))
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn releasing_a_job_does_not_count_the_attempt() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let id = enqueue_plain(&s, &acme, &q, 1, 3).await.id;
    let j = claim(&s, &acme, &q, 1, LEASE).await.remove(0);
    let mut tx = s.begin_tenant(&acme).await.unwrap();
    assert!(tx.release_job(j.id, j.attempts).await.unwrap());
    tx.commit().await.unwrap();
    let back = job(&s, &acme, id).await;
    assert_eq!((back.state.as_str(), back.attempts), ("pending", 0));
    assert_eq!(claim(&s, &acme, &q, 1, LEASE).await[0].attempts, 1);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_claim_path_is_per_tenant_and_cannot_touch_another_tenants_jobs() {
    let (s, q) = (store().await, queue());
    let (acme, globex) = (tenant(&s, "acme").await, tenant(&s, "globex").await);
    let theirs = enqueue_plain(&s, &globex, &q, 1, 3).await;
    // Claiming as acme finds nothing, whatever the queue.
    assert!(claim(&s, &acme, &q, 10, LEASE).await.is_empty());
    // Knowing the id is not enough to read or change it from acme's transaction.
    let mut tx = s.begin_tenant(&acme).await.unwrap();
    assert!(tx.get_job(theirs.id).await.unwrap().is_none());
    assert!(!tx.complete_job(theirs.id, 0).await.unwrap());
    assert!(!tx.release_job(theirs.id, 0).await.unwrap());
    assert!(!tx.extend_job_lease(theirs.id, 0, LEASE).await.unwrap());
    tx.commit().await.unwrap();
    let still = job(&s, &globex, theirs.id).await;
    assert_eq!(
        (still.state.as_str(), still.attempts, still.payload.clone()),
        ("pending", 0, json!({"n": 1}))
    );
    // The only cross-tenant read the worker has is the list of tenants: ids and slugs.
    let tenants = s.list_active_tenants().await.unwrap();
    assert!(tenants.iter().any(|t| t.id() == globex.id()));
    // Globex still claims its own.
    assert_eq!(claim(&s, &globex, &q, 10, LEASE).await.len(), 1);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn finished_jobs_are_purged_after_their_retention_and_pending_ones_never() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let done = enqueue_plain(&s, &acme, &q, 1, 3).await;
    let pending = enqueue_plain(&s, &acme, &q, 2, 3).await;
    let j = claim(&s, &acme, &q, 1, LEASE).await.remove(0);
    assert_eq!(j.id, done.id);
    assert!(complete(&s, &acme, &j).await);
    // Retention is per tenant and other tests keep jobs in acme: age only this one.
    let hour = Duration::from_secs(3600);
    let mut tx = s.begin_tenant(&acme).await.unwrap();
    assert_eq!(
        tx.purge_finished_jobs(hour, hour).await.unwrap(),
        0,
        "too recent"
    );
    sqlx::query(
        "UPDATE jobs SET updated_at = clock_timestamp() - interval '2 hours' WHERE id = $1",
    )
    .bind(done.id)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE jobs SET updated_at = clock_timestamp() - interval '2 hours' WHERE id = $1",
    )
    .bind(pending.id)
    .execute(&mut *tx)
    .await
    .unwrap();
    assert_eq!(tx.purge_finished_jobs(hour, hour).await.unwrap(), 1);
    tx.commit().await.unwrap();
    assert_eq!(count(&s, &acme, &q).await, 1);
    assert_eq!(
        job(&s, &acme, pending.id).await.state,
        "pending",
        "pending jobs are never purged"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_claim_skips_jobs_locked_by_an_open_claim_instead_of_waiting() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let a = enqueue_plain(&s, &acme, &q, 1, 3).await.id;
    let b = enqueue_plain(&s, &acme, &q, 2, 3).await.id;
    // Worker 1 has claimed one job and not committed yet.
    let mut tx1 = s.begin_tenant(&acme).await.unwrap();
    let first = tx1
        .claim_jobs(std::slice::from_ref(&q), 1, LEASE)
        .await
        .unwrap();
    assert_eq!(first.iter().map(|j| j.id).collect::<Vec<_>>(), [a]);
    // Worker 2 must not wait for it: it gets the other job right away.
    let second = tokio::time::timeout(Duration::from_secs(2), claim(&s, &acme, &q, 1, LEASE))
        .await
        .expect("the second claim must not block on the first");
    assert_eq!(second.iter().map(|j| j.id).collect::<Vec<_>>(), [b]);
    tx1.commit().await.unwrap();
    assert_eq!(job(&s, &acme, a).await.attempts, 1);
}
