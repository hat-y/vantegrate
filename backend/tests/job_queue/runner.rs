//! The runner: handler dispatch, retries to dead, two runners, lease renewal, shutdown drain.

use super::*;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::watch;
use vantegrate_core_jobs::{JobError, JobRunner, RunOutcome, RunnerConfig};

fn fast() -> RunnerConfig {
    RunnerConfig {
        poll_interval: Duration::from_millis(50),
        lease: Duration::from_secs(5),
        backoff_base: Duration::from_millis(20),
        backoff_cap: Duration::from_millis(40),
        ..RunnerConfig::default()
    }
}

/// Polls `f` until it is true (5 s at most).
async fn until<F: AsyncFn() -> bool>(f: F) {
    for _ in 0..100 {
        if f().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("condition not reached in 5 s");
}

fn start(
    runner: JobRunner,
    drain: Duration,
) -> (watch::Sender<bool>, tokio::task::JoinHandle<RunOutcome>) {
    let (tx, rx) = watch::channel(false);
    (tx, tokio::spawn(runner.run(rx, drain)))
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_registered_handler_gets_the_batch_and_the_job_ends_done() {
    let (s, q) = (store().await, queue());
    let (acme, globex) = (tenant(&s, "acme").await, tenant(&s, "globex").await);
    let seen: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
    let sink = seen.clone();
    let runner = JobRunner::new(s.clone(), fast()).register(&q, move |ctx| {
        let sink = sink.clone();
        async move {
            sink.lock()
                .unwrap()
                .push((ctx.tenant.slug().to_string(), ctx.job.payload.clone()));
            Ok(())
        }
    });
    let mut a = Item::new(&q, "Web:s1", 1);
    a.window = Duration::from_millis(300);
    let first = enqueue(&s, &acme, &a).await;
    a.value = json!(2);
    enqueue(&s, &acme, &a).await;
    let theirs = enqueue(&s, &globex, &Item::new(&q, "Web:s1", 9)).await; // LONG window: stays pending
    let (stop, task) = start(runner, Duration::from_secs(5));
    until(async || job(&s, &acme, first.job_id).await.state == "done").await;
    stop.send(true).unwrap();
    assert_eq!(task.await.unwrap(), RunOutcome::Drained);
    assert_eq!(*seen.lock().unwrap(), [("acme".to_string(), json!([1, 2]))]);
    assert_eq!(job(&s, &globex, theirs.job_id).await.state, "pending");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_failing_or_panicking_handler_retries_then_the_job_is_dead_with_its_error() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let calls = Arc::new(AtomicUsize::new(0));
    let c = calls.clone();
    let runner = JobRunner::new(s.clone(), fast()).register(&q, move |_| {
        let n = c.fetch_add(1, Ordering::SeqCst);
        async move {
            if n == 0 {
                panic!("kaboom");
            }
            Err(JobError(format!("upstream 502 on call {n}")))
        }
    });
    let id = enqueue_plain(&s, &acme, &q, 1, 3).await.id;
    let (stop, task) = start(runner, Duration::from_secs(5));
    until(async || job(&s, &acme, id).await.state == "dead").await;
    stop.send(true).unwrap();
    task.await.unwrap();
    let dead = job(&s, &acme, id).await;
    assert_eq!((dead.attempts, calls.load(Ordering::SeqCst)), (3, 3));
    assert_eq!(dead.last_error.as_deref(), Some("upstream 502 on call 2"));
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn two_runners_never_run_the_same_job_twice() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let runs: Arc<Mutex<HashMap<Uuid, usize>>> = Arc::default();
    let make = || {
        let runs = runs.clone();
        JobRunner::new(s.clone(), fast()).register(&q, move |ctx| {
            let runs = runs.clone();
            async move {
                *runs.lock().unwrap().entry(ctx.job.id).or_default() += 1;
                tokio::time::sleep(Duration::from_millis(30)).await;
                Ok(())
            }
        })
    };
    let mut ids = Vec::new();
    for n in 0..30 {
        ids.push(enqueue_plain(&s, &acme, &q, n, 3).await.id);
    }
    let (stop_a, a) = start(make(), Duration::from_secs(5));
    let (stop_b, b) = start(make(), Duration::from_secs(5));
    until(async || {
        let mut tx = s.begin_tenant(&acme).await.unwrap();
        let n: i64 =
            sqlx::query_scalar("SELECT count(*) FROM jobs WHERE queue = $1 AND state = 'done'")
                .bind(&q)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        n == 30
    })
    .await;
    stop_a.send(true).unwrap();
    stop_b.send(true).unwrap();
    a.await.unwrap();
    b.await.unwrap();
    let runs = runs.lock().unwrap();
    assert_eq!(runs.len(), 30);
    assert!(ids.iter().all(|id| runs[id] == 1), "{runs:?}");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_lease_is_renewed_while_a_slow_handler_runs() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let mut cfg = fast();
    cfg.lease = Duration::from_millis(600);
    let runner = JobRunner::new(s.clone(), cfg).register(&q, |_| async {
        tokio::time::sleep(Duration::from_millis(1800)).await;
        Ok(())
    });
    let id = enqueue_plain(&s, &acme, &q, 1, 3).await.id;
    let (stop, task) = start(runner, Duration::from_secs(5));
    tokio::time::sleep(Duration::from_millis(1200)).await; // two leases later
    assert!(
        claim(&s, &acme, &q, 1, LEASE).await.is_empty(),
        "still leased"
    );
    until(async || job(&s, &acme, id).await.state == "done").await;
    stop.send(true).unwrap();
    task.await.unwrap();
    assert_eq!(job(&s, &acme, id).await.attempts, 1);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn shutdown_lets_a_running_job_finish_and_stops_claiming() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let started = Arc::new(AtomicUsize::new(0));
    let st = started.clone();
    let runner = JobRunner::new(s.clone(), fast()).register(&q, move |_| {
        st.fetch_add(1, Ordering::SeqCst);
        async {
            tokio::time::sleep(Duration::from_millis(500)).await;
            Ok(())
        }
    });
    let running = enqueue_plain(&s, &acme, &q, 1, 3).await.id;
    let (stop, task) = start(runner, Duration::from_secs(5));
    until(async || started.load(Ordering::SeqCst) == 1).await;
    stop.send(true).unwrap();
    let late = enqueue_plain(&s, &acme, &q, 2, 3).await.id;
    assert_eq!(task.await.unwrap(), RunOutcome::Drained);
    assert_eq!(job(&s, &acme, running).await.state, "done");
    let late = job(&s, &acme, late).await;
    assert_eq!((late.state.as_str(), late.attempts), ("pending", 0));
    assert_eq!(started.load(Ordering::SeqCst), 1);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_handler_that_outlives_the_drain_is_cancelled_and_its_job_given_back() {
    let (s, q) = (store().await, queue());
    let acme = tenant(&s, "acme").await;
    let started = Arc::new(AtomicUsize::new(0));
    let st = started.clone();
    let runner = JobRunner::new(s.clone(), fast()).register(&q, move |_| {
        st.fetch_add(1, Ordering::SeqCst);
        async {
            tokio::time::sleep(Duration::from_secs(60)).await;
            Ok(())
        }
    });
    let id = enqueue_plain(&s, &acme, &q, 1, 3).await.id;
    let (stop, task) = start(runner, Duration::from_millis(300));
    until(async || started.load(Ordering::SeqCst) == 1).await;
    stop.send(true).unwrap();
    assert_eq!(task.await.unwrap(), RunOutcome::DrainTimedOut);
    let back = job(&s, &acme, id).await;
    assert_eq!((back.state.as_str(), back.attempts), ("pending", 0));
    assert!(back.locked_until.is_none());
    // Another worker takes it right away.
    assert_eq!(claim(&s, &acme, &q, 1, LEASE).await.len(), 1);
}

/// A large write of a company makes its requests wait little for a lock; its background jobs
/// keep waiting as long as it takes, so it never costs them an attempt.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_large_write_does_not_hurry_the_jobs_of_its_company() {
    let s = store().await;
    let acme = tenant(&s, "acme").await;
    let q = queue();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let _large = s.large_write(&acme);
    let runner = JobRunner::new(s.clone(), fast()).register(&q, move |ctx| {
        let sink = sink.clone();
        async move {
            let mut tx = ctx.store.begin_tenant(&ctx.tenant).await.unwrap();
            let wait: String = sqlx::query_scalar("SELECT current_setting('lock_timeout')")
                .fetch_one(&mut *tx)
                .await
                .unwrap();
            sink.lock().unwrap().push(wait);
            Ok(())
        }
    });
    let mut tx = s.begin_tenant(&acme).await.unwrap();
    let wait: String = sqlx::query_scalar("SELECT current_setting('lock_timeout')")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(wait, "1800ms", "a request waits little");
    drop(tx);
    enqueue_plain(&s, &acme, &q, 1, 3).await;
    let (stop, task) = start(runner, Duration::from_secs(5));
    for _ in 0..100 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if !seen.lock().unwrap().is_empty() {
            break;
        }
    }
    stop.send(true).unwrap();
    task.await.unwrap();
    assert_eq!(*seen.lock().unwrap(), ["0"]);
}
