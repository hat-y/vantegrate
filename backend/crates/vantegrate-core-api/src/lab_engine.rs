//! The engine of the tests of the Laboratory (S22-S25). One job is one slice: a few readings asked
//! at the same time, then the job of the next slice. The jobs of a test share a group, so two of its
//! slices never run at once.
//!
//! A reading is `running`, and committed, right before its model is called: the file and its fiscal
//! code are ready by then. How it ended and what it cost are written together, only while it is
//! still `running`. A slice that finds a `running` reading
//! knows that whoever called is gone: it is not asked again and its cost is unknown.
//!
//! What a test does next is decided holding its row, which stopping it holds too: once a stop is
//! committed no reading starts.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::task::JoinSet;
use uuid::Uuid;
use vantegrate_core_jobs::{JobContext, JobError, JobRunner};
use vantegrate_core_outbound::Outbound;
use vantegrate_core_storage::{ObjectKey, ObjectStore, Scope, Storage};
use vantegrate_core_store::jobs::NewJob;
use vantegrate_core_store::lab_tests::{LabTestCaseRow, LabTestRow, LabTrialEnd, LabTrialRow};
use vantegrate_core_store::secrets::SecretKeys;
use vantegrate_core_store::vantios::AiUsageEntry;
use vantegrate_core_store::{Store, StoreError, TenantContext, TenantTx};
use vantegrate_core_types::agent_lab_tests::{
    LAB_TEST_CONFIRMATIONS, LAB_TEST_READINGS, LabFieldFailuresDto, LabVerdict, LabVerdictReason,
    LabVersionResultDto,
};
use vantegrate_core_types::arconte_documents::ArconteDocumentLine;
use vantegrate_core_types::modules::ARCONTE;

use crate::agent_lab_cases::Values;
use crate::ai_ledger::Spend;
use crate::arconte::MAX_PROCESS_TIMEOUT;
use crate::arconte_documents::feature_on;
use crate::arconte_reading::{Call, given, lines_of, original_rules, try_model};
use crate::error::{ApiError, code};
use crate::external_credentials::{CREDENTIAL_UNREADABLE, Payer};
use crate::fiscal_code;
use crate::lab_deciding::{self, Case, CaseTally, Measured, Outcome, Trial};
use crate::lab_grading::{Failure, Grade, ReviewRules, grade, sent_to_review, unreadable};

const QUEUE: &str = "lab.tests";
/// Readings asked at the same time: few, so a restart loses little and other queues have room.
const SLICE: usize = 4;
/// Times a reading that was refused without being charged is asked in all.
const MAX_REFUSALS: i16 = 3;
/// Wait after a refusal, times the refusals so far.
const RETRY_SECS: i32 = 5;
const JOB_ATTEMPTS: i32 = 5;
/// What a reading without a reported cost counts against the maximum of its test and the cap of the
/// month (US$ 0,05), or a model that never says its cost would never be stopped.
pub(crate) const ASSUMED_COST_MICRO_USD: i64 = 50_000;

const NO_ANSWER: &str = "No hubo respuesta del modelo: cuenta como error de conexión.";
const NO_FILE: &str = "No se pudo abrir el archivo de esta factura.";
const CUT: &str = "La lectura se cortó antes de guardarse y no se vuelve a pedir.";
const NOT_UNDERSTOOD: &str = "La respuesta del modelo no se entendió: cuenta como mal leída.";

/// What a test copied of the settings when it started (S22).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    pub confidence_threshold: i32,
    /// The feature overrides of Arconte, as stored.
    pub features: String,
    pub timeout_sec: i32,
    pub margin_points: i32,
}

/// The result of an ended test, computed once and stored.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredResult {
    /// The ones that are better first, then by invoices passed.
    pub models: Vec<StoredModel>,
    /// The cases that fail something, in the order they are shown.
    pub cases: Vec<StoredCase>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredModel {
    /// Its `candidate` in the readings.
    pub candidate: i16,
    pub model: String,
    pub verdict: LabVerdict,
    pub reason: LabVerdictReason,
    pub comparable: i32,
    pub won: i32,
    pub lost: i32,
    pub used: LabVersionResultDto,
    pub tried: LabVersionResultDto,
    pub fields: Vec<LabFieldFailuresDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredCase {
    pub id: Uuid,
    pub used: CaseTally,
    /// One per model, in the order of `models`.
    pub models: Vec<StoredTried>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredTried {
    pub tally: CaseTally,
    /// Set when it had to be confirmed: whether it was.
    pub serious_confirmed: Option<bool>,
}

/// What the first version stored of a test of one model; still written by it while a deploy lasts.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OneModelResult {
    comparable: i32,
    won: i32,
    lost: i32,
    used: LabVersionResultDto,
    tried: LabVersionResultDto,
    fields: Vec<LabFieldFailuresDto>,
    cases: Vec<OneModelCase>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OneModelCase {
    id: Uuid,
    used: CaseTally,
    tried: CaseTally,
    serious_confirmed: Option<bool>,
}

/// An enum of the contract from the word it is stored as.
pub(crate) fn word<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, Error> {
    Ok(serde_json::from_value(json!(text))?)
}

/// The stored result of a test; `None` while it runs.
pub(crate) fn result_of(test: &LabTestRow) -> Result<Option<StoredResult>, Error> {
    let Some(text) = &test.result else {
        return Ok(None);
    };
    let value: Value = serde_json::from_str(text)?;
    if value.get("models").is_some() {
        return Ok(Some(serde_json::from_value(value)?));
    }
    let old: OneModelResult = serde_json::from_value(value)?;
    let (Some(verdict), Some(reason)) = (&test.verdict, &test.reason) else {
        return Ok(None);
    };
    Ok(Some(StoredResult {
        models: vec![StoredModel {
            candidate: 0,
            model: test.tried_model.clone(),
            verdict: word(verdict)?,
            reason: word(reason)?,
            comparable: old.comparable,
            won: old.won,
            lost: old.lost,
            used: old.used,
            tried: old.tried,
            fields: old.fields,
        }],
        cases: old
            .cases
            .into_iter()
            .map(|c| StoredCase {
                id: c.id,
                used: c.used,
                models: vec![StoredTried {
                    tally: c.tried,
                    serious_confirmed: c.serious_confirmed,
                }],
            })
            .collect(),
    }))
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum Error {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Other(String),
}

pub(crate) fn stored<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, Error> {
    Ok(serde_json::from_str(text)?)
}

async fn enqueue(tx: &mut TenantTx, test: Uuid, delay: Duration) -> Result<(), StoreError> {
    let job = NewJob {
        queue: QUEUE,
        payload: json!({ "testId": test }),
        delay,
        max_attempts: JOB_ATTEMPTS,
    };
    tx.enqueue_grouped_job(&job, &test.to_string()).await?;
    Ok(())
}

/// Enqueues the next slice of a running test that has no job waiting nor running: its job may have
/// died. Holding the test, requests sent together enqueue one.
pub(crate) async fn ensure_job(tx: &mut TenantTx, test: Uuid) -> Result<(), StoreError> {
    // Looked at again once the test is held: this only spares the lock while its job lives.
    if tx.group_has_job(QUEUE, &test.to_string(), false).await? {
        return Ok(());
    }
    let running = tx
        .lock_lab_test(test)
        .await?
        .is_some_and(|t| t.status == "running");
    if running && !tx.group_has_job(QUEUE, &test.to_string(), false).await? {
        enqueue(tx, test, Duration::ZERO).await?;
    }
    Ok(())
}

fn measured(row: &LabTrialRow) -> Result<Trial, Error> {
    let outcome = match row.state.as_str() {
        "done" => {
            let failures: Vec<Failure> = stored(row.failed.as_deref().unwrap_or("[]"))?;
            Outcome::Read(Measured {
                passed: row.passed.unwrap_or(false),
                serious_datum: row.serious.unwrap_or(false),
                sent_to_review: row.sent_to_review.unwrap_or(false),
                failures,
                latency_ms: row.latency_ms,
            })
        }
        "failed" => Outcome::Lost,
        _ => Outcome::Open,
    };
    Ok(Trial {
        number: row.number,
        outcome,
        unknown_cost: row.charged && row.cost_micro_usd.is_none(),
        cost_micro_usd: row.cost_micro_usd,
    })
}

/// The readings of each case by the one in use and by the model `candidate`, as the decision takes
/// them, in the order of `cases`.
pub(crate) fn evidence(
    cases: &[LabTestCaseRow],
    trials: &[LabTrialRow],
    candidate: i16,
) -> Result<Vec<Case>, Error> {
    let mut out: Vec<Case> = cases
        .iter()
        .map(|c| Case {
            invoice: c.invoice.clone(),
            severe: c.severe,
            used: Vec::new(),
            tried: Vec::new(),
        })
        .collect();
    let at: HashMap<Uuid, usize> = cases.iter().map(|c| c.case_id).zip(0..).collect();
    for row in trials {
        if row.tried && row.candidate != candidate {
            continue;
        }
        if let Some(case) = at.get(&row.case_id).and_then(|i| out.get_mut(*i)) {
            let side = if row.tried {
                &mut case.tried
            } else {
                &mut case.used
            };
            side.push(measured(row)?);
        }
    }
    Ok(out)
}

fn candidate_numbers(test: &LabTestRow) -> impl Iterator<Item = i16> {
    (0i16..).take(test.models().len())
}

/// Who still owes the confirmations, once the first rounds ended: each model reads its own
/// candidates, and the one in use reads each of them once.
fn to_confirm(
    test: &LabTestRow,
    cases: &[LabTestCaseRow],
    trials: &[LabTrialRow],
) -> Result<Vec<(Uuid, bool, i16)>, Error> {
    let pending = trials.iter().any(|t| t.state == "pending");
    if pending || trials.iter().any(|t| t.number > LAB_TEST_READINGS) {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let mut used = BTreeSet::new();
    for candidate in candidate_numbers(test) {
        for i in lab_deciding::candidates(&evidence(cases, trials, candidate)?) {
            out.push((cases[i].case_id, true, candidate));
            used.insert(cases[i].case_id);
        }
    }
    out.extend(used.into_iter().map(|case| (case, false, 0)));
    Ok(out)
}

/// Ends the test with its verdicts and result, from the readings as they are. `cut` is why it did
/// not finish, when that is told apart.
async fn conclude(
    tx: &mut TenantTx,
    test: &LabTestRow,
    status: &str,
    cut: Option<LabVerdictReason>,
) -> Result<(), Error> {
    let cases = tx.lab_test_cases(test.id).await?;
    let trials = tx.lab_trials(test.id, None).await?;
    let snapshot: Snapshot = stored(&test.settings)?;
    let rules = lab_deciding::Rules {
        improve_group: test.picked.is_none() && test.case_group == "improve",
        finished: status == "finished",
        margin_points: snapshot.margin_points,
        picked: test.picked.is_some(),
        models: test.models().len(),
    };
    let mut decided = Vec::new();
    for (candidate, model) in candidate_numbers(test).zip(test.models()) {
        let evidence = evidence(&cases, &trials, candidate)?;
        let decision = lab_deciding::decide(&evidence, rules);
        decided.push((candidate, model.to_string(), evidence, decision));
    }
    let mut shown: Vec<usize> = decided.iter().flat_map(|d| d.3.shown.clone()).collect();
    shown.sort_unstable();
    shown.dedup();
    shown.sort_by_key(|i| {
        let invoice = &cases[*i].invoice;
        (
            !decided.iter().any(|d| d.3.lost_invoices.contains(invoice)),
            !decided.iter().any(|d| d.3.won_invoices.contains(invoice)),
        )
    });
    let reason_of = |reason| match cut {
        Some(cut) if reason == LabVerdictReason::NotFinished => cut,
        _ => reason,
    };
    // The row of the test keeps the verdict of the first model asked.
    let first = decided
        .first()
        .map(|d| (d.3.verdict, reason_of(d.3.reason)))
        .ok_or_else(|| Error::Other("a test without models".into()))?;
    // S38: the better ones first, then by invoices passed; they are not compared with each other.
    decided.sort_by_key(|d| (d.3.verdict != LabVerdict::Better, -d.3.tried.passed));
    let shown = shown
        .into_iter()
        .map(|i| StoredCase {
            id: cases[i].case_id,
            used: decided
                .first()
                .map(|d| lab_deciding::tally(&d.2[i].used))
                .unwrap_or_default(),
            models: decided
                .iter()
                .map(|(_, _, evidence, decision)| StoredTried {
                    tally: lab_deciding::tally(&evidence[i].tried),
                    serious_confirmed: decision
                        .serious
                        .iter()
                        .find(|(case, _)| *case == i)
                        .map(|(_, proven)| *proven),
                })
                .collect(),
        })
        .collect();
    let models = decided
        .into_iter()
        .map(|(candidate, model, _, decision)| {
            let (mut used, mut tried) = (decision.used, decision.tried);
            used.model.clone_from(&test.used_model);
            tried.model.clone_from(&model);
            StoredModel {
                candidate,
                model,
                verdict: decision.verdict,
                reason: reason_of(decision.reason),
                comparable: decision.comparable,
                won: decision.won,
                lost: decision.lost,
                used,
                tried,
                fields: decision.fields,
            }
        })
        .collect();
    let result = StoredResult {
        models,
        cases: shown,
    };
    let text = |v: Value| v.as_str().unwrap_or_default().to_string();
    let verdict = text(serde_json::to_value(first.0)?);
    let reason = text(serde_json::to_value(first.1)?);
    let result = serde_json::to_string(&result)?;
    tx.finish_lab_test(test.id, status, &verdict, &reason, &result)
        .await?;
    Ok(())
}

/// Ends a test a person stopped when nothing of it is being read; `false` when something is.
/// The caller holds the test.
pub(crate) async fn stop_now(tx: &mut TenantTx, test: &LabTestRow) -> Result<bool, Error> {
    let trials = tx.lab_trials(test.id, None).await?;
    if trials.iter().any(|t| t.state == "running") {
        return Ok(false);
    }
    let cases = tx.lab_test_cases(test.id).await?;
    let left = trials.iter().any(|t| t.state == "pending")
        || !to_confirm(test, &cases, &trials)?.is_empty();
    conclude(tx, test, if left { "stopped" } else { "finished" }, None).await?;
    Ok(true)
}

struct Server {
    outbound: Outbound,
    storage: Storage,
    keys: Option<Arc<SecretKeys>>,
}

/// Registers the handler. A server without OpenRouter or without object storage registers nothing.
pub(crate) fn register(
    runner: JobRunner,
    outbound: Outbound,
    storage: Storage,
    keys: Option<Arc<SecretKeys>>,
) -> JobRunner {
    if outbound.openrouter().is_err() || !storage.is_configured() {
        tracing::info!("laboratory tests are off (needs CHAT_OPENROUTER_KEY and STORAGE_S3_*)");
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
    let JobContext { store, tenant, job } = ctx;
    let Some(test) = job
        .payload
        .get(0)
        .and_then(|item| item.get("testId"))
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
    else {
        tracing::error!(event = "lab.test.bad_job", job = %job.id);
        return Ok(());
    };
    let done = async {
        let Some(slice) = take(&store, &tenant, server, test).await? else {
            return Ok(());
        };
        let key_refused = read(&store, &tenant, server, slice).await?;
        let mut tx = store.begin_tenant(&tenant).await?;
        let running = tx
            .lock_lab_test(test)
            .await?
            .filter(|t| t.status == "running");
        if let Some(running) = running {
            if key_refused {
                bury(&mut tx, &running).await?;
                let cut = Some(LabVerdictReason::KeyUnavailable);
                conclude(&mut tx, &running, "stopped", cut).await?;
            } else if !tx.group_has_job(QUEUE, &test.to_string(), true).await? {
                enqueue(&mut tx, test, Duration::ZERO).await?;
            }
        }
        tx.commit().await?;
        Ok::<_, Error>(())
    }
    .await;
    done.map_err(|e| {
        tracing::warn!(event = "lab.test.slice", test = %test, error = %e);
        JobError(e.to_string())
    })
}

/// The readings of one slice, still `pending`.
struct Slice {
    test: LabTestRow,
    snapshot: Snapshot,
    trials: Vec<LabTrialRow>,
    cases: Vec<LabTestCaseRow>,
    payer: Payer,
}

fn model_of<'a>(test: &'a LabTestRow, trial: &LabTrialRow) -> &'a str {
    let candidate = usize::try_from(trial.candidate).unwrap_or_default();
    match test.models().get(candidate) {
        Some(model) if trial.tried => model,
        _ => &test.used_model,
    }
}

/// The reading rules of a reading, from the copies of its test (S53, S71): the version tried, else
/// the ones in use when it started. A test stored without them reads with the originals.
fn rules_of<'a>(test: &'a LabTestRow, trial: &LabTrialRow) -> &'a str {
    let tried = test.instructions_rules.as_deref().filter(|_| trial.tried);
    tried
        .or(test.current_rules.as_deref())
        .unwrap_or_else(|| original_rules())
}

/// The readings left `running` by a slice that is gone.
async fn bury(tx: &mut TenantTx, test: &LabTestRow) -> Result<(), StoreError> {
    for trial in tx.lab_trials(test.id, None).await? {
        if trial.state != "running" {
            continue;
        }
        let end = LabTrialEnd {
            state: "failed",
            refusals: trial.refusals,
            error: Some(CUT.into()),
            charged: true,
            ..Default::default()
        };
        if tx.end_lab_trial(trial.id, &end).await? {
            let call = Call::failed(model_of(test, &trial));
            let entry = Spend::lab_test(ARCONTE, test.created_by).processing(&call.processing);
            tx.insert_ai_usage(&entry).await?;
        }
    }
    Ok(())
}

/// How a test ends: its status, and why when that is told apart.
type End = (&'static str, Option<LabVerdictReason>);

const CAPPED: End = ("cap-reached", None);

/// The refusals of `payer` that mean there is no key to pay with.
pub(crate) fn key_unavailable(code: &str) -> bool {
    [
        code::LAB_KEY_UNAVAILABLE,
        "UPSTREAM_NOT_CONFIGURED",
        CREDENTIAL_UNREADABLE,
    ]
    .contains(&code)
}

/// The account that pays this slice, or how the test ends for lack of money or of a key.
async fn pays(
    tx: &mut TenantTx,
    server: &Server,
    test: &LabTestRow,
    spent: i64,
) -> Result<Result<Payer, End>, Error> {
    let failed = |e: ApiError| Error::Other(e.detail);
    let settings = tx.lab_settings().await?;
    if spent >= i64::from(test.max_cost_cents) * 10_000 {
        return Ok(Err(CAPPED));
    }
    match crate::agent_lab_try::ensure_open(tx, &settings, ASSUMED_COST_MICRO_USD).await {
        Ok(()) => {}
        Err(e) if e.code == code::LAB_CAP_REACHED => return Ok(Err(CAPPED)),
        Err(e) => return Err(failed(e)),
    }
    let keys = server.keys.as_deref();
    match crate::agent_lab_try::payer(&server.outbound, keys, tx, &settings).await {
        Ok(payer) => Ok(Ok(payer)),
        Err(e) if key_unavailable(e.code) => {
            tracing::warn!(event = "lab.test.no_key", test = %test.id, code = %e.code);
            Ok(Err(("stopped", Some(LabVerdictReason::KeyUnavailable))))
        }
        Err(e) => Err(failed(e)),
    }
}

/// Decides what the test does now: ends it, waits, or gives the readings of the next slice.
async fn take(
    store: &Store,
    tenant: &TenantContext,
    server: &Server,
    id: Uuid,
) -> Result<Option<Slice>, Error> {
    let mut tx = store.begin_tenant(tenant).await?;
    let Some(test) = tx
        .lock_lab_test(id)
        .await?
        .filter(|t| t.status == "running")
    else {
        return Ok(None);
    };
    bury(&mut tx, &test).await?;
    let cases = tx.lab_test_cases(id).await?;
    let mut trials = tx.lab_trials(id, None).await?;
    let confirm = to_confirm(&test, &cases, &trials)?;
    let left = !confirm.is_empty() || trials.iter().any(|t| t.state == "pending");
    let spent = trials
        .iter()
        .map(|t| match t.cost_micro_usd {
            Some(cost) => cost,
            None if t.charged => ASSUMED_COST_MICRO_USD,
            None => 0,
        })
        .sum();
    let payer = if !left {
        Err(("finished", None))
    } else if test.stop_requested_at.is_some() {
        Err(("stopped", None))
    } else {
        pays(&mut tx, server, &test, spent).await?
    };
    let payer = match payer {
        Ok(payer) => payer,
        Err((status, cut)) => {
            conclude(&mut tx, &test, status, cut).await?;
            tx.commit().await?;
            return Ok(None);
        }
    };
    if !confirm.is_empty() {
        let numbers = LAB_TEST_READINGS + 1..=LAB_TEST_READINGS + LAB_TEST_CONFIRMATIONS;
        tx.insert_lab_trials(id, &confirm, numbers).await?;
        trials = tx.lab_trials(id, None).await?;
    }
    trials.retain(|t| t.state == "pending" && t.due);
    trials.truncate(SLICE);
    if trials.is_empty() {
        let wait = Duration::from_secs_f64(tx.lab_trial_wait(id).await?);
        if !tx.group_has_job(QUEUE, &id.to_string(), true).await? {
            enqueue(&mut tx, id, wait).await?;
        }
        tx.commit().await?;
        return Ok(None);
    }
    tx.commit().await?;
    let snapshot = stored(&test.settings)?;
    Ok(Some(Slice {
        test,
        snapshot,
        trials,
        cases,
        payer,
    }))
}

/// The file of a case, in base64, and its bytes for the fiscal code.
async fn file_of(
    store: &Store,
    tenant: &TenantContext,
    storage: &Storage,
    case: &LabTestCaseRow,
) -> Option<Vec<u8>> {
    let found = async {
        let mut tx = store.begin_tenant(tenant).await?;
        let object = tx.find_stored_object(case.object_id).await?;
        drop(tx);
        let Some(object) = object else {
            return Ok(None);
        };
        let scope = Scope::new(tenant.id(), ARCONTE).map_err(|e| Error::Other(e.to_string()))?;
        let key = ObjectKey::parse(&object.object_key).map_err(|e| Error::Other(e.to_string()))?;
        let file = storage
            .get(&scope, &key)
            .await
            .map_err(|e| Error::Other(e.to_string()))?;
        Ok::<_, Error>(Some(file.bytes.to_vec()))
    }
    .await;
    found.unwrap_or_else(|e| {
        tracing::warn!(event = "lab.test.file", case = %case.case_id, error = %e);
        None
    })
}

/// How long a test waits out a storage that gives no files before its readings spend their tries
/// (S42). One wait for the whole test, renewed by any file got: a file missing alone waits while
/// the others are read.
const FILE_GRACE_SECS: i32 = 300;

/// Why a reading cannot be asked.
#[derive(Debug, Clone, Copy)]
enum Unready {
    /// The object storage did not give the file.
    File,
    /// What its fiscal code said could not be saved.
    Code,
}

type Files = HashMap<Uuid, Result<String, Unready>>;

/// Not charged: tried again later, a few times; `why` is told when it is given up.
fn refused(trial: &LabTrialRow, why: &str) -> LabTrialEnd {
    let refusals = trial.refusals + 1;
    let again = refusals < MAX_REFUSALS;
    LabTrialEnd {
        state: if again { "pending" } else { "failed" },
        refusals,
        wait_secs: if again {
            RETRY_SECS * i32::from(refusals)
        } else {
            0
        },
        error: (!again).then(|| why.to_string()),
        ..Default::default()
    }
}

/// How a call ended and, when it may have been charged, its row of the ledger.
fn ended(
    slice: &Slice,
    case: &LabTestCaseRow,
    trial: &LabTrialRow,
    call: Call,
) -> Result<(LabTrialEnd, Option<AiUsageEntry>), Error> {
    let charged = call.billed || call.unsettled;
    if !charged && call.key_refused {
        // Not the reading's fault: it stays to be read, and the test ends.
        let end = LabTrialEnd {
            state: "pending",
            refusals: trial.refusals,
            ..Default::default()
        };
        return Ok((end, None));
    }
    if !charged && call.read.is_err() {
        return Ok((refused(trial, NO_ANSWER), None));
    }
    let entry = Spend::lab_test(ARCONTE, slice.test.created_by).processing(&call.processing);
    let mut end = LabTrialEnd {
        state: "done",
        refusals: trial.refusals,
        // The database refuses a NUL, and what the call cost would be lost with it.
        provider: call.provider.map(|p| p.replace('\0', "")),
        latency_ms: call.processing.latencia_ms,
        charged: true,
        cost_micro_usd: entry.cost_known.then_some(entry.cost_micro_usd),
        ..Default::default()
    };
    let expected: Values = stored(&case.fields)?;
    let expected_lines: Vec<ArconteDocumentLine> = stored(&case.lines)?;
    let (graded, review, fields, lines): (Grade, bool, _, _) = match call.read {
        Ok((reading, answer)) => {
            let (fields, lines) = (given(&reading, &answer), lines_of(&reading));
            let rules = ReviewRules {
                confidence_threshold: slice.snapshot.confidence_threshold,
                fiscal_code: feature_on(&slice.snapshot.features, "FiscalCode"),
                fiscal_codes: case.fiscal_codes.as_deref(),
                fiscal_status: case.fiscal_status.as_deref(),
            };
            let graded = grade(&expected, &expected_lines, &fields, &lines);
            (graded, sent_to_review(&reading, &rules), fields, lines)
        }
        // Charged and not a reading: everything is wrong, and Arconte would leave it to a person.
        Err(_) if call.billed => {
            end.error = Some(NOT_UNDERSTOOD.into());
            (
                unreadable(&expected, &expected_lines),
                true,
                Vec::new(),
                Vec::new(),
            )
        }
        Err(_) => {
            end.state = "failed";
            end.error = Some(NO_ANSWER.into());
            return Ok((end, Some(entry)));
        }
    };
    end.passed = Some(graded.passed());
    end.serious = Some(graded.serious());
    end.sent_to_review = Some(review);
    end.silent = Some(graded.serious() && !review);
    end.failed = Some(serde_json::to_string(&graded.failures)?);
    end.fields = Some(serde_json::to_string(&fields)?);
    end.lines = Some(serde_json::to_string(&lines)?);
    Ok((end, Some(entry)))
}

/// Writes how a reading ended and what it cost, together.
async fn keep(
    store: &Store,
    tenant: &TenantContext,
    trial: Uuid,
    end: &LabTrialEnd,
    entry: Option<&AiUsageEntry>,
) -> Result<(), StoreError> {
    let mut tx = store.begin_tenant(tenant).await?;
    if tx.end_lab_trial(trial, end).await?
        && let Some(entry) = entry
    {
        tx.insert_ai_usage(entry).await?;
    }
    tx.commit().await
}

/// The file of each case of the slice in base64, with its fiscal code read once.
async fn prepare(
    store: &Store,
    tenant: &TenantContext,
    storage: &Storage,
    slice: &mut Slice,
) -> Files {
    let code_on = feature_on(&slice.snapshot.features, "FiscalCode");
    let mut files = HashMap::new();
    for case in &mut slice.cases {
        if !slice.trials.iter().any(|t| t.case_id == case.case_id) {
            continue;
        }
        let mut bytes = file_of(store, tenant, storage, case)
            .await
            .ok_or(Unready::File);
        if let Ok(file) = &bytes
            && code_on
            && case.fiscal_status.is_none()
        {
            let found = fiscal_code::find(file, &case.content_type).await;
            let codes = found.stored();
            let kept = async {
                let mut tx = store.begin_tenant(tenant).await?;
                tx.set_lab_test_case_code(
                    slice.test.id,
                    case.case_id,
                    found.status(),
                    codes.as_deref(),
                )
                .await?;
                tx.commit().await
            }
            .await;
            match kept {
                Ok(()) => {
                    case.fiscal_status = Some(found.status().to_string());
                    case.fiscal_codes = codes;
                }
                Err(e) => {
                    tracing::warn!(event = "lab.test.code", case = %case.case_id, error = %e);
                    bytes = Err(Unready::Code);
                }
            }
        }
        let base64 = bytes.map(|b| base64::engine::general_purpose::STANDARD.encode(b));
        files.insert(case.case_id, base64);
    }
    files
}

/// Marks `running` the readings about to be asked, unless the test was stopped or ended meanwhile,
/// and returns them. One whose file is not ready goes back to wait or counts as refused: nothing
/// was called.
async fn start(
    store: &Store,
    tenant: &TenantContext,
    slice: &Slice,
    files: &Files,
) -> Result<Vec<Uuid>, StoreError> {
    let mut tx = store.begin_tenant(tenant).await?;
    let test = tx.lock_lab_test(slice.test.id).await?;
    if !test.is_some_and(|t| t.status == "running" && t.stop_requested_at.is_none()) {
        return Ok(Vec::new());
    }
    let ids: Vec<Uuid> = slice.trials.iter().map(|t| t.id).collect();
    let mut started = tx.start_lab_trials(&ids).await?;
    if files.values().any(|f| !matches!(f, Err(Unready::File))) {
        tx.end_lab_file_outage(slice.test.id).await?;
    }
    for trial in &slice.trials {
        let unready = match files.get(&trial.case_id) {
            Some(Ok(_)) => continue,
            Some(Err(why)) => *why,
            None => Unready::File,
        };
        if !started.contains(&trial.id) {
            continue;
        }
        let waits = matches!(unready, Unready::File)
            && tx
                .defer_lab_trial(slice.test.id, trial.id, FILE_GRACE_SECS)
                .await?;
        if !waits {
            tx.end_lab_trial(trial.id, &refused(trial, NO_FILE)).await?;
        }
        started.retain(|id| *id != trial.id);
    }
    tx.commit().await?;
    Ok(started)
}

/// Gets the files ready, asks the models at the same time and writes each answer as it comes;
/// `true` when the key that pays stopped working.
async fn read(
    store: &Store,
    tenant: &TenantContext,
    server: &Server,
    mut slice: Slice,
) -> Result<bool, Error> {
    let seconds = u64::try_from(slice.snapshot.timeout_sec)
        .unwrap_or(0)
        .max(1);
    let timeout = Duration::from_secs(seconds).min(MAX_PROCESS_TIMEOUT);
    let files = prepare(store, tenant, &server.storage, &mut slice).await;
    let started = start(store, tenant, &slice, &files).await?;
    let mut calls = JoinSet::new();
    for (i, trial) in slice.trials.iter().enumerate() {
        let case = slice.cases.iter().find(|c| c.case_id == trial.case_id);
        let file = files.get(&trial.case_id).and_then(|f| f.clone().ok());
        let (Some(case), Some(base64), true) = (case, file, started.contains(&trial.id)) else {
            continue;
        };
        let payer = slice.payer.clone();
        let mime = case.content_type.clone();
        let model = model_of(&slice.test, trial).to_string();
        let rules = rules_of(&slice.test, trial).to_string();
        calls.spawn(async move {
            let call = try_model(&payer, base64, mime, timeout, &model, &rules).await;
            (i, call)
        });
    }
    let mut failure = None;
    let mut key_refused = false;
    // A call whose task died stays `running`: the next slice writes it off.
    while let Some(joined) = calls.join_next().await {
        let Ok((i, call)) = joined else {
            tracing::error!(event = "lab.test.call_died", test = %slice.test.id);
            continue;
        };
        let trial = &slice.trials[i];
        let Some(case) = slice.cases.iter().find(|c| c.case_id == trial.case_id) else {
            continue;
        };
        key_refused |= call.key_refused && !call.billed && !call.unsettled;
        let written = match ended(&slice, case, trial, call) {
            Ok((end, entry)) => keep(store, tenant, trial.id, &end, entry.as_ref()).await,
            Err(e) => {
                failure = Some(e);
                continue;
            }
        };
        if let Err(e) = written {
            failure = Some(e.into());
        }
    }
    failure.map_or(Ok(key_refused), Err)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test(instructions: Option<&str>, current: Option<&str>) -> LabTestRow {
        LabTestRow {
            id: Uuid::nil(),
            used_model: "used".into(),
            tried_model: "used".into(),
            more_models: Vec::new(),
            case_group: "reserved".into(),
            picked: None,
            from_test: None,
            instructions_id: instructions.map(|_| Uuid::nil()),
            instructions_name: instructions.map(|_| "v".into()),
            instructions_rules: instructions.map(str::to_string),
            current_rules: current.map(str::to_string),
            max_cost_cents: 100,
            settings: "{}".into(),
            status: "running".into(),
            stop_requested_at: None,
            verdict: None,
            reason: None,
            result: None,
            created_by: Uuid::nil(),
            created_at: chrono::DateTime::UNIX_EPOCH,
            finished_at: None,
        }
    }

    fn trial(tried: bool) -> LabTrialRow {
        LabTrialRow {
            id: Uuid::nil(),
            case_id: Uuid::nil(),
            tried,
            candidate: 0,
            number: 1,
            state: "pending".into(),
            refusals: 0,
            due: true,
            passed: None,
            serious: None,
            silent: None,
            sent_to_review: None,
            failed: None,
            fields: None,
            lines: None,
            error: None,
            provider: None,
            latency_ms: None,
            charged: false,
            cost_micro_usd: None,
        }
    }

    /// S71: each side reads with its copy, and a test stored without one reads as it did.
    #[test]
    fn a_reading_asks_with_the_copies_of_its_test_and_without_them_with_the_originals() {
        let of_instructions = test(Some("new"), Some("in use"));
        assert_eq!(rules_of(&of_instructions, &trial(true)), "new");
        assert_eq!(rules_of(&of_instructions, &trial(false)), "in use");
        for tried in [false, true] {
            assert_eq!(
                rules_of(&test(None, Some("in use")), &trial(tried)),
                "in use"
            );
            assert_eq!(rules_of(&test(None, None), &trial(tried)), original_rules());
        }
    }
}
