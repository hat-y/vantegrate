//! The reader of the cases to review (S45, S46): one job reads one file, then enqueues the next.
//! The jobs of a company share a group, so it reads one file at a time, on a queue of its own: a
//! running test neither waits for it nor holds it.
//!
//! As in `lab_engine`, a reading is `running`, and committed, before its model is called; how it
//! ended and what it cost are written together, only while it is still `running`; and one found
//! `running` by a later job is not asked again, and its cost is unknown.

use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use serde_json::json;
use uuid::Uuid;
use vantegrate_core_jobs::{JobContext, JobError, JobRunner};
use vantegrate_core_outbound::Outbound;
use vantegrate_core_storage::{ObjectKey, ObjectStore, Scope, Storage};
use vantegrate_core_store::jobs::NewJob;
use vantegrate_core_store::lab_reviews::{LabReviewEnd, LabReviewRow};
use vantegrate_core_store::secrets::SecretKeys;
use vantegrate_core_store::{Store, StoreError, TenantContext, TenantTx};
use vantegrate_core_types::modules::ARCONTE;

use crate::ai_ledger::Spend;
use crate::arconte::MAX_PROCESS_TIMEOUT;
use crate::arconte_documents::default_settings;
use crate::arconte_reading::{Call, given, lines_of, rules_in_force, try_model};
use crate::error::code;
use crate::external_credentials::Payer;
use crate::lab_engine::{ASSUMED_COST_MICRO_USD, Error, key_unavailable};

const QUEUE: &str = "lab.reviews";
const GROUP: &str = "lab-reviews";
/// Times a reading that was refused without being charged is asked in all.
const MAX_REFUSALS: i16 = 3;
/// Wait after a refusal, times the refusals so far.
const RETRY_SECS: i32 = 5;
/// How long a reading waits out a storage that does not give its file.
const FILE_GRACE_SECS: i32 = 300;
const FILE_RETRY_SECS: i32 = 30;
const JOB_ATTEMPTS: i32 = 5;

async fn enqueue(tx: &mut TenantTx, delay: Duration) -> Result<(), StoreError> {
    let job = NewJob {
        queue: QUEUE,
        payload: json!({}),
        delay,
        max_attempts: JOB_ATTEMPTS,
    };
    tx.enqueue_grouped_job(&job, GROUP).await?;
    Ok(())
}

/// After a write that leaves a reading pending: a job that runs now could already have looked.
pub(crate) async fn ensure_waiting_job(tx: &mut TenantTx) -> Result<(), StoreError> {
    if !tx.group_has_job(QUEUE, GROUP, true).await? {
        enqueue(tx, Duration::ZERO).await?;
    }
    Ok(())
}

/// Enqueues the reader when something is unfinished and no job of it waits or runs: it may have
/// died.
pub(crate) async fn ensure_job(tx: &mut TenantTx) -> Result<(), StoreError> {
    if tx.lab_reviews_unfinished().await? && !tx.group_has_job(QUEUE, GROUP, false).await? {
        enqueue(tx, Duration::ZERO).await?;
    }
    Ok(())
}

struct Server {
    outbound: Outbound,
    storage: Storage,
    keys: Option<Arc<SecretKeys>>,
}

/// Registers the handler, under the same conditions as the tests of the Laboratory.
pub(crate) fn register(
    runner: JobRunner,
    outbound: Outbound,
    storage: Storage,
    keys: Option<Arc<SecretKeys>>,
) -> JobRunner {
    if outbound.openrouter().is_err() || !storage.is_configured() {
        return runner;
    }
    let server = Arc::new(Server {
        outbound,
        storage,
        keys,
    });
    runner.register(QUEUE, move |ctx| {
        let server = server.clone();
        async move { handle(ctx, &server).await }
    })
}

async fn handle(ctx: JobContext, server: &Server) -> Result<(), JobError> {
    let JobContext { store, tenant, .. } = ctx;
    let done = async {
        if let Some(next) = take(&store, &tenant, server).await? {
            read(&store, &tenant, server, next).await?;
        }
        let mut tx = store.begin_tenant(&tenant).await?;
        if let Some(wait) = tx.lab_review_wait().await?
            && !tx.group_has_job(QUEUE, GROUP, true).await?
        {
            enqueue(&mut tx, Duration::from_secs_f64(wait)).await?;
        }
        tx.commit().await?;
        Ok::<_, Error>(())
    }
    .await;
    done.map_err(|e| {
        tracing::warn!(event = "lab.review.read", error = %e);
        JobError(e.to_string())
    })
}

/// The reading about to be made, still `pending`.
struct Next {
    review: LabReviewRow,
    payer: Payer,
    model: String,
    /// The reading rules in use.
    rules: String,
    timeout: Duration,
}

/// The readings left `running` by a job that is gone.
async fn bury(tx: &mut TenantTx) -> Result<(), StoreError> {
    for review in tx.running_lab_reviews().await? {
        let end = LabReviewEnd {
            state: "unread",
            no_reading: Some("cut"),
            refusals: review.refusals,
            ..Default::default()
        };
        if tx.end_lab_review(review.id, &end).await? {
            let call = Call::failed(review.model.as_deref().unwrap_or_default());
            let entry = Spend::lab_test(ARCONTE, review.read_by).processing(&call.processing);
            tx.insert_ai_usage(&entry).await?;
        }
    }
    Ok(())
}

/// The next due reading, once the cap and the key were checked for it. Without money or key, every
/// pending one is given up and nothing is called.
async fn take(
    store: &Store,
    tenant: &TenantContext,
    server: &Server,
) -> Result<Option<Next>, Error> {
    let mut tx = store.begin_tenant(tenant).await?;
    bury(&mut tx).await?;
    let Some(review) = tx.next_lab_review().await? else {
        tx.commit().await?;
        return Ok(None);
    };
    let settings = tx.lab_settings().await?;
    let open = crate::agent_lab_try::ensure_open(&mut tx, &settings, ASSUMED_COST_MICRO_USD).await;
    let keys = server.keys.as_deref();
    let why = match open {
        Err(e) if e.code == code::LAB_CAP_REACHED => "cap-reached",
        Err(e) => return Err(Error::Other(e.detail)),
        Ok(()) => {
            match crate::agent_lab_try::payer(&server.outbound, keys, &mut tx, &settings).await {
                Ok(payer) => {
                    let arconte = tx
                        .find_arconte_settings()
                        .await?
                        .unwrap_or_else(default_settings);
                    let rules = rules_in_force(&mut tx).await?;
                    tx.commit().await?;
                    let seconds = u64::try_from(arconte.timeout_sec).unwrap_or(0).max(1);
                    let model = arconte
                        .reading_models
                        .into_iter()
                        .next()
                        .unwrap_or_else(|| default_settings().reading_models.remove(0));
                    return Ok(Some(Next {
                        review,
                        payer,
                        model,
                        rules,
                        timeout: Duration::from_secs(seconds).min(MAX_PROCESS_TIMEOUT),
                    }));
                }
                Err(e) if key_unavailable(e.code) => "key-unavailable",
                Err(e) => return Err(Error::Other(e.detail)),
            }
        }
    };
    tx.give_up_lab_reviews(why).await?;
    tx.commit().await?;
    Ok(None)
}

async fn file_of(
    store: &Store,
    tenant: &TenantContext,
    storage: &Storage,
    object: Uuid,
) -> Result<Vec<u8>, Error> {
    let mut tx = store.begin_tenant(tenant).await?;
    let object = tx.find_stored_object(object).await?;
    drop(tx);
    let object = object.ok_or_else(|| Error::Other("the file has no row".into()))?;
    let scope = Scope::new(tenant.id(), ARCONTE).map_err(|e| Error::Other(e.to_string()))?;
    let key = ObjectKey::parse(&object.object_key).map_err(|e| Error::Other(e.to_string()))?;
    let file = storage
        .get(&scope, &key)
        .await
        .map_err(|e| Error::Other(e.to_string()))?;
    Ok(file.bytes.to_vec())
}

/// How a call ended, and whether it may have been charged.
fn ended(review: &LabReviewRow, call: Call) -> Result<(LabReviewEnd, bool), Error> {
    let charged = call.billed || call.unsettled;
    let mut end = LabReviewEnd {
        state: "unread",
        refusals: review.refusals,
        ..Default::default()
    };
    match call.read {
        Ok((reading, answer)) => {
            // The database refuses a NUL, and what the call cost would be lost with it.
            let clean = |mut s: String| {
                s.retain(|c| c != '\0');
                s
            };
            let mut fields = given(&reading, &answer);
            for field in &mut fields {
                field.value = clean(std::mem::take(&mut field.value));
            }
            let mut lines = lines_of(&reading);
            for line in &mut lines {
                for text in [&mut line.code, &mut line.description, &mut line.unit] {
                    *text = text.take().map(clean);
                }
            }
            end.state = "read";
            end.read_fields = Some(serde_json::to_string(&fields)?);
            end.read_lines = Some(serde_json::to_string(&lines)?);
        }
        Err(_) if !charged && call.key_refused => end.no_reading = Some("key-unavailable"),
        Err(_) if !charged => {
            end.refusals += 1;
            if end.refusals < MAX_REFUSALS {
                end.state = "pending";
                end.wait_secs = RETRY_SECS * i32::from(end.refusals);
            } else {
                end.no_reading = Some("failed");
            }
        }
        Err(_) if call.billed => end.no_reading = Some("not-understood"),
        Err(_) => end.no_reading = Some("failed"),
    }
    Ok((end, charged))
}

/// Gets the file ready, marks the reading `running`, asks the model and writes the answer.
async fn read(
    store: &Store,
    tenant: &TenantContext,
    server: &Server,
    next: Next,
) -> Result<(), Error> {
    let id = next.review.id;
    let file = file_of(store, tenant, &server.storage, next.review.object_id).await;
    let mut tx = store.begin_tenant(tenant).await?;
    let file = match file {
        Ok(file) => file,
        Err(e) => {
            tracing::warn!(event = "lab.review.file", review = %id, error = %e);
            tx.defer_lab_review(id, FILE_RETRY_SECS, FILE_GRACE_SECS)
                .await?;
            tx.commit().await?;
            return Ok(());
        }
    };
    // Deleted meanwhile: no longer pending.
    let started = tx.start_lab_review(id, &next.model).await?;
    tx.commit().await?;
    if !started {
        return Ok(());
    }
    let base64 = base64::engine::general_purpose::STANDARD.encode(file);
    let call = try_model(
        &next.payer,
        base64,
        next.review.content_type.clone(),
        next.timeout,
        &next.model,
        &next.rules,
    )
    .await;
    let entry = Spend::lab_test(ARCONTE, next.review.read_by).processing(&call.processing);
    let (end, charged) = ended(&next.review, call)?;
    let mut tx = store.begin_tenant(tenant).await?;
    if tx.end_lab_review(id, &end).await? && charged {
        tx.insert_ai_usage(&entry).await?;
    }
    if end.no_reading == Some("key-unavailable") {
        tx.give_up_lab_reviews("key-unavailable").await?;
    }
    tx.commit().await?;
    Ok(())
}
