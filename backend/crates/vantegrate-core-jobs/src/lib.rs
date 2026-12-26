//! Background job runner over the Postgres queue of `vantegrate-core-store::jobs` (T38,
//! ADR-0001 D44). No product handler lives here: each module registers a handler per queue name
//! (the chat batcher of T42 is the first). The runner claims per tenant (RLS is the only access
//! path, no cross-tenant role), keeps leases alive while a handler runs, retries failures with
//! exponential backoff and jitter until `max_attempts` then marks the job `dead`, and on shutdown
//! stops claiming, lets running handlers finish within the drain and gives the rest back.

use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio::time::Instant;
use vantegrate_core_store::jobs::{FailOutcome, Job, backoff_delay};
use vantegrate_core_store::{Store, StoreError, TenantContext};

/// What a handler gets: the job (its payload is the batch for debounced jobs, items in arrival
/// order), the tenant it belongs to and the store to open `begin_tenant` transactions with.
pub struct JobContext {
    pub store: Store,
    pub tenant: TenantContext,
    pub job: Job,
}

/// A failed attempt. Every error is retried until the job's `max_attempts`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JobError(pub String);

impl fmt::Display for JobError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl From<StoreError> for JobError {
    fn from(e: StoreError) -> Self {
        JobError(e.to_string())
    }
}

pub type HandlerFuture = Pin<Box<dyn Future<Output = Result<(), JobError>> + Send>>;
pub type Handler = Arc<dyn Fn(JobContext) -> HandlerFuture + Send + Sync>;

#[derive(Debug, Clone)]
pub struct RunnerConfig {
    /// Sleep between polls when nothing was claimed.
    pub poll_interval: Duration,
    /// Lease taken at claim; renewed every third of it while the handler runs. A worker that
    /// crashes loses the job after this long.
    pub lease: Duration,
    /// Most jobs claimed per tenant per poll.
    pub claim_batch: i64,
    /// Most handlers running at once in this process.
    pub max_concurrency: usize,
    pub backoff_base: Duration,
    pub backoff_cap: Duration,
    /// How often finished jobs are purged (the TS batcher swept every 5 minutes).
    pub purge_interval: Duration,
    pub done_retention: Duration,
    pub dead_retention: Duration,
}

impl Default for RunnerConfig {
    fn default() -> Self {
        Self {
            poll_interval: Duration::from_secs(1),
            lease: Duration::from_secs(60),
            claim_batch: 10,
            max_concurrency: 8,
            backoff_base: Duration::from_secs(5),
            backoff_cap: Duration::from_secs(600),
            purge_interval: Duration::from_secs(5 * 60),
            done_retention: Duration::from_secs(24 * 3600),
            dead_retention: Duration::from_secs(7 * 24 * 3600),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunOutcome {
    /// Every running handler finished inside the drain.
    Drained,
    /// The drain elapsed: the remaining handlers were cancelled and their jobs given back.
    DrainTimedOut,
}

pub struct JobRunner {
    store: Store,
    cfg: RunnerConfig,
    handlers: HashMap<String, Handler>,
}

impl JobRunner {
    pub fn new(store: Store, cfg: RunnerConfig) -> Self {
        Self {
            // Nobody waits on a job: it is never hurried by a large write (`Store::large_write`).
            store: store.patient(),
            cfg,
            handlers: HashMap::new(),
        }
    }

    /// Registers the handler of `queue` (replaces a previous one).
    #[must_use]
    pub fn register<F, Fut>(mut self, queue: &str, handler: F) -> Self
    where
        F: Fn(JobContext) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<(), JobError>> + Send + 'static,
    {
        let h: Handler = Arc::new(move |ctx| Box::pin(handler(ctx)));
        self.handlers.insert(queue.to_string(), h);
        self
    }

    /// True when no queue has a handler: there is nothing to run.
    pub fn is_empty(&self) -> bool {
        self.handlers.is_empty()
    }

    fn queues(&self) -> Vec<String> {
        let mut q: Vec<String> = self.handlers.keys().cloned().collect();
        q.sort();
        q
    }

    /// Runs until `shutdown` turns true, then drains for at most `drain`.
    pub async fn run(self, mut shutdown: watch::Receiver<bool>, drain: Duration) -> RunOutcome {
        let queues = self.queues();
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let mut running: JoinSet<()> = JoinSet::new();
        let mut cursor = 0usize;
        let mut next_purge = Instant::now() + self.cfg.purge_interval;
        while !*shutdown.borrow() {
            while running.try_join_next().is_some() {}
            let claimed = self
                .poll_once(&queues, &mut running, &cancel_rx, &shutdown, &mut cursor)
                .await;
            if Instant::now() >= next_purge {
                self.purge().await;
                next_purge = Instant::now() + self.cfg.purge_interval;
            }
            if claimed == 0 {
                tokio::select! {
                    () = tokio::time::sleep(self.cfg.poll_interval) => {}
                    _ = shutdown.changed() => {}
                }
            }
        }
        tracing::info!(running = running.len(), "job runner draining");
        let finished = tokio::time::timeout(drain, async {
            while running.join_next().await.is_some() {}
        })
        .await
        .is_ok();
        if finished {
            return RunOutcome::Drained;
        }
        // Cancel what is left: each task drops its handler and releases its job.
        let _ = cancel_tx.send(true);
        let _ = tokio::time::timeout(Duration::from_secs(5), async {
            while running.join_next().await.is_some() {}
        })
        .await;
        RunOutcome::DrainTimedOut
    }

    /// Claims for each active tenant (starting at a rotating offset, so a busy tenant cannot
    /// starve the others) and spawns the handlers. Returns how many jobs were claimed.
    async fn poll_once(
        &self,
        queues: &[String],
        running: &mut JoinSet<()>,
        cancel: &watch::Receiver<bool>,
        shutdown: &watch::Receiver<bool>,
        cursor: &mut usize,
    ) -> usize {
        let mut free = self.cfg.max_concurrency.saturating_sub(running.len());
        if free == 0 {
            return 0;
        }
        let tenants = match self.store.list_active_tenants().await {
            Ok(t) => t,
            Err(e) => {
                tracing::error!(error = %e, "job runner: listing tenants failed");
                return 0;
            }
        };
        if tenants.is_empty() {
            return 0;
        }
        let start = *cursor % tenants.len();
        *cursor = cursor.wrapping_add(1);
        let mut claimed = 0;
        for i in 0..tenants.len() {
            if free == 0 || *shutdown.borrow() {
                break;
            }
            let tenant = &tenants[(start + i) % tenants.len()];
            let limit = self
                .cfg
                .claim_batch
                .min(i64::try_from(free).unwrap_or(i64::MAX));
            let jobs = match self.claim(tenant, queues, limit).await {
                Ok(j) => j,
                Err(e) => {
                    tracing::error!(tenant = %tenant.slug(), error = %e, "job runner: claim failed");
                    continue;
                }
            };
            // Shutdown requested while this claim was in flight: give the jobs back untouched
            // instead of starting work the drain did not account for.
            if *shutdown.borrow() {
                self.release_claimed(tenant, &jobs).await;
                break;
            }
            for job in jobs {
                let Some(handler) = self.handlers.get(&job.queue).cloned() else {
                    continue;
                };
                free = free.saturating_sub(1);
                claimed += 1;
                let task = Task {
                    store: self.store.clone(),
                    tenant: tenant.clone(),
                    cfg: self.cfg.clone(),
                    handler,
                };
                running.spawn(task.run(job, cancel.clone()));
            }
        }
        claimed
    }

    async fn claim(
        &self,
        tenant: &TenantContext,
        queues: &[String],
        limit: i64,
    ) -> Result<Vec<Job>, StoreError> {
        let mut tx = self.store.begin_tenant(tenant).await?;
        let jobs = tx.claim_jobs(queues, limit, self.cfg.lease).await?;
        tx.commit().await?;
        Ok(jobs)
    }

    async fn release_claimed(&self, tenant: &TenantContext, jobs: &[Job]) {
        if jobs.is_empty() {
            return;
        }
        let result = async {
            let mut tx = self.store.begin_tenant(tenant).await?;
            for job in jobs {
                tx.release_job(job.id, job.attempts).await?;
            }
            tx.commit().await?;
            Ok::<_, StoreError>(())
        }
        .await;
        if let Err(e) = result {
            // The leases expire and the jobs are reclaimed later; nothing is lost.
            tracing::error!(tenant = %tenant.slug(), error = %e, "job runner: releasing claimed jobs on shutdown failed");
        }
    }

    async fn purge(&self) {
        let Ok(tenants) = self.store.list_active_tenants().await else {
            return;
        };
        for tenant in &tenants {
            let result = async {
                let mut tx = self.store.begin_tenant(tenant).await?;
                let n = tx
                    .purge_finished_jobs(self.cfg.done_retention, self.cfg.dead_retention)
                    .await?;
                tx.commit().await?;
                Ok::<_, StoreError>(n)
            }
            .await;
            match result {
                Ok(0) => {}
                Ok(n) => {
                    tracing::debug!(tenant = %tenant.slug(), purged = n, "job runner: purged finished jobs")
                }
                Err(e) => {
                    tracing::error!(tenant = %tenant.slug(), error = %e, "job runner: purge failed")
                }
            }
        }
    }
}

/// One claimed job being processed.
struct Task {
    store: Store,
    tenant: TenantContext,
    cfg: RunnerConfig,
    handler: Handler,
}

impl Task {
    async fn run(self, job: Job, mut cancel: watch::Receiver<bool>) {
        let (id, attempt) = (job.id, job.attempts);
        let (max, queue) = (job.max_attempts, job.queue.clone());
        // The handler runs in its own task so a panic is a failed attempt, not a lost job.
        let mut handle = tokio::spawn((self.handler)(JobContext {
            store: self.store.clone(),
            tenant: self.tenant.clone(),
            job,
        }));
        let mut renew = tokio::time::interval((self.cfg.lease / 3).max(Duration::from_millis(50)));
        renew.tick().await; // the first tick is immediate
        let result = loop {
            tokio::select! {
                res = &mut handle => {
                    break match res {
                        Ok(r) => r,
                        Err(e) => Err(JobError(format!("handler panicked: {e}"))),
                    };
                }
                _ = renew.tick() => {
                    match self.with_tx(|tx| Box::pin(async move {
                        tx.extend_job_lease(id, attempt, self.cfg.lease).await
                    })).await {
                        Ok(true) => {}
                        Ok(false) => tracing::warn!(%id, queue = %queue, "job lease lost while running"),
                        Err(e) => tracing::error!(%id, error = %e, "job lease renewal failed"),
                    }
                }
                _ = cancel.changed() => {
                    handle.abort();
                    let released = self.with_tx(|tx| Box::pin(async move {
                        tx.release_job(id, attempt).await
                    })).await;
                    tracing::info!(%id, queue = %queue, ?released, "job released on shutdown");
                    return;
                }
            }
        };
        match result {
            Ok(()) => {
                match self
                    .with_tx(|tx| Box::pin(async move { tx.complete_job(id, attempt).await }))
                    .await
                {
                    Ok(true) => {}
                    Ok(false) => {
                        tracing::warn!(%id, queue = %queue, "job finished after its lease was lost")
                    }
                    Err(e) => {
                        tracing::error!(%id, error = %e, "recording job completion failed (the lease will expire)")
                    }
                }
            }
            Err(err) => {
                tracing::warn!(%id, queue = %queue, attempt, max, error = %err, "job attempt failed");
                let delay = backoff_delay(attempt, self.cfg.backoff_base, self.cfg.backoff_cap);
                let message = err.0;
                match self
                    .with_tx(|tx| {
                        Box::pin(async move { tx.fail_job(id, attempt, &message, delay).await })
                    })
                    .await
                {
                    Ok(FailOutcome::Dead) => {
                        tracing::error!(%id, queue = %queue, "job is dead after {attempt} attempts")
                    }
                    Ok(_) => {}
                    Err(e) => {
                        tracing::error!(%id, error = %e, "recording job failure failed (the lease will expire)")
                    }
                }
            }
        }
    }

    async fn with_tx<'a, T>(
        &'a self,
        f: impl for<'t> FnOnce(
            &'t mut vantegrate_core_store::TenantTx,
        )
            -> Pin<Box<dyn Future<Output = Result<T, StoreError>> + Send + 't>>,
    ) -> Result<T, StoreError> {
        let mut tx = self.store.begin_tenant(&self.tenant).await?;
        let out = f(&mut tx).await?;
        tx.commit().await?;
        Ok(out)
    }
}
