//! Laboratorio → Pruebas (S22-S25, S35-S42, S52, S53): `/api/v1/admin/lab/tests`. A test reads
//! some cases with the model in use and with one to three others, or with that model alone and the
//! reading rules of today against a version of the company; `lab_engine` runs it.
//!
//! Gate: `tool.agent-lab:execute` and the Arconte module; starting, stopping and estimating also
//! ask `tool.agent-lab-run:execute`. Every write takes the company's lock of the cases and reads
//! the grants again. The audit names the models, the group and the version, never a value.

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::json;
use uuid::Uuid;
use vantegrate_core_storage::StorageError;
use vantegrate_core_store::lab_instructions::LabInstructionsRow;
use vantegrate_core_store::lab_settings::LabSettings;
use vantegrate_core_store::lab_tests::{
    LabLineReading, LabTestCaseRow, LabTestRow, LabTrialRow, NewLabTest, NewLabTestInstructions,
};
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::{TenantTx, new_id};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::agent_lab::LabCaseGroup;
use vantegrate_core_types::agent_lab_tests::{
    LAB_TEST_CHOSEN_CASES, LAB_TEST_MODELS, LAB_TEST_READINGS, LabCostSource, LabModelEstimateDto,
    LabModelResultDto, LabTestCaseDetailDto, LabTestCaseDto, LabTestCaseModelDto, LabTestCasesFrom,
    LabTestCreateRequest, LabTestDetailDto, LabTestDto, LabTestEstimateDto, LabTestEstimateRequest,
    LabTestInstructionsDto, LabTestListDto, LabTestModelDto, LabTestRulesDto, LabTestStatus,
    LabTrialDto, LabVerdict, LabVerdictReason,
};
use vantegrate_core_types::arconte::MAX_MODEL_CHARS;
use vantegrate_core_types::arconte_documents::{ArconteDocumentLine, ArconteReadField, FIELD_KEYS};

use crate::agent_lab_cases::{Values, gate, run_gate, running};
use crate::agent_lab_publications::publishable;
use crate::agent_lab_try::{ensure_open, offered, payer};
use crate::app::AppState;
use crate::arconte::{iso, reading_available};
use crate::arconte_documents::default_settings;
use crate::arconte_reading::rules_in_force;
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::{ApiError, code};
use crate::lab_deciding::{self, CaseTally};
use crate::lab_engine::{self, ASSUMED_COST_MICRO_USD, Snapshot, StoredTried, result_of, word};
use crate::lab_grading::{LINE_KEYS, LINES, line_keys};
use crate::permission_sets::{begin, internal};
use crate::vantios::models::{ModelList, load_with_images};
use crate::vantios::pricing::cost_with_price;

/// The least one test may be allowed to cost.
const MIN_TEST_CENTS: i32 = 10;

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/tests", get(list).post(create))
        .route("/tests/estimate", post(estimate))
        .route("/tests/{id}", get(read))
        .route("/tests/{id}/stop", post(stop))
        .route("/tests/{id}/cases/{caseId}", get(read_case))
}

fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::NOT_FOUND,
        "La prueba no existe.",
    )
}

fn stored<T: serde::de::DeserializeOwned>(json: &str) -> Result<T, ApiError> {
    serde_json::from_str(json).map_err(|e| ApiError::internal(&e))
}

fn count(n: i64) -> i32 {
    i32::try_from(n).unwrap_or(i32::MAX)
}

fn cases_from(row: &LabTestRow) -> LabTestCasesFrom {
    match row.picked.as_deref() {
        Some("failed") => LabTestCasesFrom::Failed,
        Some(_) => LabTestCasesFrom::Chosen,
        None => LabTestCasesFrom::Group,
    }
}

async fn summary(tx: &mut TenantTx, row: &LabTestRow) -> Result<LabTestDto, ApiError> {
    let totals = tx.lab_test_totals(row.id).await.map_err(|e| internal(&e))?;
    let result = result_of(row).map_err(|e| ApiError::internal(&e))?;
    let models = match result {
        Some(result) => result
            .models
            .into_iter()
            .map(|m| LabTestModelDto {
                model: m.model,
                verdict: Some(m.verdict),
                reason: Some(m.reason),
            })
            .collect(),
        None => row
            .models()
            .into_iter()
            .map(|model| LabTestModelDto {
                model: model.to_string(),
                verdict: None,
                reason: None,
            })
            .collect(),
    };
    let read = |e| ApiError::internal(&e);
    let group = match &row.picked {
        None => Some(word::<LabCaseGroup>(&row.case_group).map_err(read)?),
        Some(_) => None,
    };
    let instructions = row
        .instructions_id
        .zip(row.instructions_name.clone())
        .map(|(id, name)| LabTestInstructionsDto {
            id: id.to_string(),
            name,
        });
    Ok(LabTestDto {
        id: row.id.to_string(),
        instructions,
        used_model: row.used_model.clone(),
        models,
        tried_model: row.tried_model.clone(),
        cases_from: cases_from(row),
        group,
        from_test_id: row.from_test.map(|id| id.to_string()),
        status: word::<LabTestStatus>(&row.status).map_err(read)?,
        verdict: row
            .verdict
            .as_deref()
            .map(word::<LabVerdict>)
            .transpose()
            .map_err(read)?,
        reason: row
            .reason
            .as_deref()
            .map(word::<LabVerdictReason>)
            .transpose()
            .map_err(read)?,
        cases: count(totals.cases),
        invoices: count(totals.invoices),
        readings_done: count(totals.readings_done),
        readings_total: count(totals.readings_total),
        cost_micro_usd: totals.cost_micro_usd,
        unknown_costs: count(totals.unknown_costs),
        max_cost_cents: row.max_cost_cents,
        created_at: iso(row.created_at),
        finished_at: row.finished_at.map(iso),
    })
}

/// What of the lines failed in the readings of one version of a case (`candidate` is `None` for the
/// one in use).
fn lines_failed(
    expected: &[ArconteDocumentLine],
    readings: &[LabLineReading],
    candidate: Option<i16>,
) -> Result<Vec<String>, ApiError> {
    let mut found = Vec::new();
    for r in readings {
        if candidate.map_or(!r.tried, |c| r.tried && r.candidate == c) {
            found.extend(line_keys(expected, &stored::<Vec<_>>(&r.lines)?));
        }
    }
    Ok(LINE_KEYS
        .into_iter()
        .filter(|k| found.contains(k))
        .map(String::from)
        .collect())
}

/// `models`, each with its `candidate`, in the order of the result; `first` is the one the
/// single-model fields speak of. `readings` are the ones of this case that failed its lines.
fn case_dto(
    case: &LabTestCaseRow,
    used: CaseTally,
    models: Vec<(i16, String, StoredTried)>,
    first: &str,
    readings: &[LabLineReading],
) -> Result<LabTestCaseDto, ApiError> {
    let values: Values = stored(&case.fields)?;
    let v = |field: &str| values.get(field).cloned().flatten();
    let tried = models
        .iter()
        .find(|(_, model, _)| model == first)
        .map(|(_, _, tried)| tried.clone());
    let (tried, serious_confirmed) =
        tried.map_or_else(Default::default, |t| (t.tally, t.serious_confirmed));
    let expected: Vec<ArconteDocumentLine> = stored(&case.lines)?;
    let models = models
        .into_iter()
        .map(|(candidate, model, t)| {
            Ok(LabTestCaseModelDto {
                model,
                passed: t.tally.passed,
                read: t.tally.read,
                failed: t.tally.failed,
                lines: lines_failed(&expected, readings, Some(candidate))?,
                serious_confirmed: t.serious_confirmed,
            })
        })
        .collect::<Result<_, ApiError>>()?;
    Ok(LabTestCaseDto {
        id: case.case_id.to_string(),
        file_name: case.file_name.clone(),
        supplier_name: v("supplierName"),
        document_type: v("documentType"),
        letter: v("letter"),
        point_of_sale: v("pointOfSale"),
        document_number: v("documentNumber"),
        severe: case.severe,
        used_passed: used.passed,
        used_read: used.read,
        used_failed: used.failed,
        used_lines: lines_failed(&expected, readings, None)?,
        models,
        tried_passed: tried.passed,
        tried_read: tried.read,
        tried_failed: tried.failed,
        serious_confirmed,
    })
}

/// `GET /tests`. A running test whose job died is put back in the queue.
async fn list(
    State(state): State<AppState>,
    principal: Principal,
) -> Result<Json<LabTestListDto>, ApiError> {
    gate(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    if let Some(running) = tx.running_lab_test().await.map_err(|e| internal(&e))? {
        lab_engine::ensure_job(&mut tx, running)
            .await
            .map_err(|e| ApiError::internal(&e))?;
    }
    let rows = tx.lab_test_list().await.map_err(|e| internal(&e))?;
    let mut tests = Vec::with_capacity(rows.len());
    for row in &rows {
        tests.push(summary(&mut tx, row).await?);
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(LabTestListDto { tests }))
}

async fn audit(tx: &mut TenantTx, actor: Uuid, action: &str, id: Uuid) -> Result<(), ApiError> {
    let test = tx
        .lab_test(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    let after = json!({
        "models": test.models(),
        "instructions": test.instructions_name,
        "cases": cases_from(&test),
        "group": test.picked.is_none().then_some(&test.case_group),
    });
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action,
        section: "laboratory",
        target_type: "test",
        target_key: &id.to_string(),
        before: None,
        after: Some(&after),
    })
    .await
    .map_err(|e| internal(&e))
}

fn invalid(pointer: &str, detail: String) -> ApiError {
    let mut e = ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        code::VALIDATION_ERROR,
        "Revisá los datos ingresados",
    );
    e.errors = vec![FieldError {
        pointer: pointer.into(),
        detail,
    }];
    e
}

/// `$ 5` or `$ 0,10`.
fn dollars(cents: i32) -> String {
    match cents % 100 {
        0 => format!("US$ {}", cents / 100),
        rest => format!("US$ {},{rest:02}", cents / 100),
    }
}

/// The model Arconte reads with.
pub(crate) async fn model_in_use(tx: &mut TenantTx) -> Result<String, ApiError> {
    let arconte = tx.find_arconte_settings().await.map_err(|e| internal(&e))?;
    Ok(arconte
        .and_then(|a| a.reading_models.into_iter().next())
        .unwrap_or_else(|| default_settings().reading_models.remove(0)))
}

/// The models to try, trimmed: one to three different ones of the list.
fn checked_models(
    asked: &[String],
    list: &ModelList,
    used: &str,
    pointer: &str,
) -> Result<Vec<String>, ApiError> {
    let out: Vec<String> = asked.iter().map(|m| m.trim().to_string()).collect();
    if !(1..=LAB_TEST_MODELS).contains(&out.len()) {
        return Err(invalid(pointer, "Elegí de uno a tres modelos.".into()));
    }
    for (i, model) in out.iter().enumerate() {
        if model.is_empty()
            || model.chars().count() > MAX_MODEL_CHARS
            || model.contains('\0')
            || !offered(list, model, used)
        {
            return Err(invalid(pointer, "Elegí un modelo de la lista.".into()));
        }
        if out[..i].contains(model) {
            return Err(invalid(pointer, "Elegí modelos distintos.".into()));
        }
    }
    Ok(out)
}

/// What a test changes against what is in use (S52).
enum Change<'a> {
    /// The models asked, and where they came in the request.
    Models(Vec<String>, &'static str),
    /// The id of a version of the reading rules.
    Instructions(&'a str),
}

fn change<'a>(
    models: Option<&[String]>,
    model: Option<&str>,
    instructions_id: Option<&'a str>,
) -> Result<Change<'a>, ApiError> {
    match (instructions_id, models, model) {
        (Some(id), None, None) => Ok(Change::Instructions(id)),
        (Some(_), _, _) => Err(invalid(
            "/instructionsId",
            "Una prueba cambia las instrucciones o el modelo, no los dos.".into(),
        )),
        (None, Some(models), _) => Ok(Change::Models(models.to_vec(), "/models")),
        (None, None, Some(model)) => Ok(Change::Models(vec![model.to_string()], "/model")),
        (None, None, None) => Err(invalid(
            "/models",
            "Elegí qué cambia: las instrucciones o el modelo.".into(),
        )),
    }
}

/// The models a test reads with next to the one in use, and the version it tries, if it is one.
async fn tried(
    tx: &mut TenantTx,
    change: Change<'_>,
    list: &ModelList,
    used: &str,
) -> Result<(Vec<String>, Option<LabInstructionsRow>), ApiError> {
    let id = match change {
        Change::Models(asked, pointer) => {
            return Ok((checked_models(&asked, list, used, pointer)?, None));
        }
        Change::Instructions(id) => Uuid::parse_str(id).ok(),
    };
    let version = match id {
        Some(id) => tx.lab_instructions(id).await.map_err(|e| internal(&e))?,
        None => None,
    };
    let Some(version) = version.filter(|v| v.deleted_at.is_none()) else {
        return Err(invalid(
            "/instructionsId",
            "Esa versión ya no está. Elegí otra.".into(),
        ));
    };
    Ok((vec![used.to_string()], Some(version)))
}

/// The cases a test would read now, and how they were chosen.
struct Selection {
    group: &'static str,
    picked: Option<&'static str>,
    from_test: Option<Uuid>,
    /// `(id, what groups its copies)`.
    cases: Vec<(Uuid, String)>,
}

async fn select(
    tx: &mut TenantTx,
    group: Option<LabCaseGroup>,
    from_test: Option<&str>,
    ids: Option<&[String]>,
) -> Result<Selection, ApiError> {
    let mut out = Selection {
        // Says nothing when the cases are picked; the column takes no NULL.
        group: "improve",
        picked: None,
        from_test: None,
        cases: Vec::new(),
    };
    let found = match (group, from_test, ids) {
        (Some(group), None, None) => {
            out.group = match group {
                LabCaseGroup::Improve => "improve",
                LabCaseGroup::Reserved => "reserved",
            };
            tx.lab_selected_cases(Some(out.group), None).await
        }
        (None, Some(test), None) => {
            let ended = match Uuid::parse_str(test) {
                Ok(id) => tx.lab_test(id).await.map_err(|e| internal(&e))?,
                Err(_) => None,
            };
            let Some(test) = ended.filter(|t| t.status != "running") else {
                return Err(invalid("/fromTestId", "Elegí una prueba terminada.".into()));
            };
            out.picked = Some("failed");
            out.from_test = Some(test.id);
            let failed = tx
                .failed_lab_cases(test.id)
                .await
                .map_err(|e| internal(&e))?;
            tx.lab_selected_cases(None, Some(&failed)).await
        }
        (None, None, Some(ids)) => {
            if ids.len() > LAB_TEST_CHOSEN_CASES {
                return Err(invalid(
                    "/caseIds",
                    format!("Elegí hasta {LAB_TEST_CHOSEN_CASES} casos."),
                ));
            }
            out.picked = Some("chosen");
            let ids: Vec<Uuid> = ids.iter().filter_map(|i| Uuid::parse_str(i).ok()).collect();
            tx.lab_selected_cases(None, Some(&ids)).await
        }
        _ => {
            return Err(invalid(
                "/group",
                "Elegí qué casos leer: un grupo, los que fallaron o una selección.".into(),
            ));
        }
    };
    out.cases = found.map_err(|e| internal(&e))?;
    Ok(out)
}

/// `POST /tests`: copies the models, the reading rules when they are what is tried, the cases, the reading settings of Arconte and the rules to
/// decide, and puts the first slice in the queue.
async fn create(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<(StatusCode, Json<LabTestDto>), ApiError> {
    run_gate(&principal)?;
    let req: LabTestCreateRequest = parse_json(&body)?;
    reading_available(&state.outbound)?;
    if !state.storage.is_configured() {
        return Err(StorageError::NotConfigured.into());
    }
    let list = load_with_images(&state).await;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    running(&mut tx, &principal).await?;
    if let Some(running) = tx.running_lab_test().await.map_err(|e| internal(&e))? {
        lab_engine::ensure_job(&mut tx, running)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        tx.commit().await.map_err(|e| internal(&e))?;
        return Err(ApiError::conflict(
            code::LAB_TEST_RUNNING,
            "Ya hay una prueba corriendo. Esperá a que termine o frenala.",
        ));
    }
    let settings = tx.lab_settings().await.map_err(|e| internal(&e))?;
    let arconte = tx
        .find_arconte_settings()
        .await
        .map_err(|e| internal(&e))?
        .unwrap_or_else(default_settings);
    let used = model_in_use(&mut tx).await?;
    let asked = change(
        req.models.as_deref(),
        req.model.as_deref(),
        req.instructions_id.as_deref(),
    )?;
    // Versions are written under the lock this transaction holds: the copy is what was asked.
    let (models, version) = tried(&mut tx, asked, &list, &used).await?;
    if !(MIN_TEST_CENTS..=settings.max_test_cents).contains(&req.max_cost_cents) {
        return Err(invalid(
            "/maxCostCents",
            format!(
                "El máximo va de {} a {} por prueba.",
                dollars(MIN_TEST_CENTS),
                dollars(settings.max_test_cents)
            ),
        ));
    }
    ensure_open(&mut tx, &settings, ASSUMED_COST_MICRO_USD).await?;
    let keys = state.config.channel_keys.as_deref();
    payer(&state.outbound, keys, &mut tx, &settings).await?;
    let selection = select(
        &mut tx,
        req.group,
        req.from_test_id.as_deref(),
        req.case_ids.as_deref(),
    )
    .await?;
    if selection.cases.is_empty() {
        return Err(ApiError::conflict(
            code::LAB_NO_CASES,
            match selection.picked {
                None => "No hay casos en ese grupo. Cargá casos antes de probar.",
                Some("failed") => "No queda ningún caso de los que fallaron en esa prueba.",
                Some(_) => "No queda ningún caso de los elegidos.",
            },
        ));
    }
    let snapshot = Snapshot {
        confidence_threshold: arconte.confidence_threshold,
        features: arconte.features,
        timeout_sec: arconte.timeout_sec,
        margin_points: i32::from(settings.margin_points),
    };
    let id = new_id();
    let snapshot = serde_json::to_string(&snapshot).map_err(|e| ApiError::internal(&e))?;
    // Publications are written under the lock this transaction holds: the copy is what is in use.
    let current_rules = rules_in_force(&mut tx).await.map_err(|e| internal(&e))?;
    tx.insert_lab_test(&NewLabTest {
        id,
        used_model: &used,
        models: &models,
        case_group: selection.group,
        picked: selection.picked,
        from_test: selection.from_test,
        max_cost_cents: req.max_cost_cents,
        settings: &snapshot,
        actor,
        instructions: version.as_ref().map(|v| NewLabTestInstructions {
            id: v.id,
            name: &v.name,
            rules: &v.rules,
        }),
        current_rules: &current_rules,
    })
    .await
    .map_err(|e| internal(&e))?;
    let cases: Vec<Uuid> = selection.cases.iter().map(|c| c.0).collect();
    tx.copy_lab_cases(id, &cases)
        .await
        .map_err(|e| internal(&e))?;
    let readers: Vec<(Uuid, bool, i16)> = cases
        .iter()
        .flat_map(|case| {
            let tried = (0i16..).take(models.len()).map(|i| (*case, true, i));
            std::iter::once((*case, false, 0)).chain(tried)
        })
        .collect();
    tx.insert_lab_trials(id, &readers, 1..=LAB_TEST_READINGS)
        .await
        .map_err(|e| internal(&e))?;
    lab_engine::ensure_job(&mut tx, id)
        .await
        .map_err(|e| ApiError::internal(&e))?;
    audit(&mut tx, actor, "create", id).await?;
    let row = tx
        .lab_test(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    let out = summary(&mut tx, &row).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(out)))
}

/// The likely cost of one reading of `model` (S40): what it cost in tests before, else the
/// catalogue's price over the tokens the readings of the one in use took.
async fn reading_cost(
    tx: &mut TenantTx,
    list: &ModelList,
    model: &str,
    tokens: Option<(i64, i64)>,
) -> Result<(Option<i64>, Option<LabCostSource>), ApiError> {
    let before = tx
        .lab_median_reading_cost(model)
        .await
        .map_err(|e| internal(&e))?;
    if before.is_some() {
        return Ok((before, Some(LabCostSource::History)));
    }
    let price = list.models.iter().find(|m| m.id == model).map(|m| m.price);
    let priced = price.zip(tokens).map(|(price, (input, output))| {
        let tokens = |n: i64| u64::try_from(n).unwrap_or_default();
        cost_with_price(price, tokens(input), 0, tokens(output))
    });
    Ok((priced, priced.map(|_| LabCostSource::Catalog)))
}

/// What is left of the cap of the month, a use without a cost counting as in a test.
async fn month_left(tx: &mut TenantTx, settings: &LabSettings) -> Result<i64, ApiError> {
    let month = tx.lab_month().await.map_err(|e| internal(&e))?;
    let spent = month.cost_micro_usd + month.unknown_cost_uses * ASSUMED_COST_MICRO_USD;
    Ok((i64::from(settings.monthly_cap_cents) * 10_000 - spent).max(0))
}

/// `POST /tests/estimate`: what a test would read and likely cost. Nothing is written.
async fn estimate(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<Json<LabTestEstimateDto>, ApiError> {
    run_gate(&principal)?;
    let req: LabTestEstimateRequest = parse_json(&body)?;
    let list = load_with_images(&state).await;
    let mut tx = begin(&state, &principal.tenant).await?;
    let settings = tx.lab_settings().await.map_err(|e| internal(&e))?;
    let used = model_in_use(&mut tx).await?;
    let asked = change(req.models.as_deref(), None, req.instructions_id.as_deref())?;
    let (models, _) = tried(&mut tx, asked, &list, &used).await?;
    let selection = select(
        &mut tx,
        req.group,
        req.from_test_id.as_deref(),
        req.case_ids.as_deref(),
    )
    .await?;
    let cases = selection.cases.len();
    let invoices: std::collections::HashSet<&str> =
        selection.cases.iter().map(|c| c.1.as_str()).collect();
    let readings = i32::try_from(cases)
        .unwrap_or(i32::MAX)
        .saturating_mul(LAB_TEST_READINGS);
    let tokens = tx
        .lab_median_reading_tokens(&used)
        .await
        .map_err(|e| internal(&e))?;
    let mut rows = Vec::new();
    for (model, in_use) in std::iter::once((&used, true)).chain(models.iter().map(|m| (m, false))) {
        let (cost, source) = reading_cost(&mut tx, &list, model, tokens).await?;
        rows.push(LabModelEstimateDto {
            model: model.clone(),
            in_use,
            readings,
            cost_per_reading_micro_usd: cost,
            source,
        });
    }
    let cost: Option<i64> = rows
        .iter()
        .map(|r| {
            r.cost_per_reading_micro_usd
                .map(|c| c.saturating_mul(i64::from(r.readings)))
        })
        .sum();
    let left = month_left(&mut tx, &settings).await?;
    let over = |limit: i64| cost.is_some_and(|c| c > limit);
    Ok(Json(LabTestEstimateDto {
        cases: i32::try_from(cases).unwrap_or(i32::MAX),
        invoices: i32::try_from(invoices.len()).unwrap_or(i32::MAX),
        readings: rows.iter().map(|r| r.readings).sum(),
        cost_micro_usd: cost,
        over_maximum: req
            .max_cost_cents
            .is_some_and(|c| over(i64::from(c) * 10_000)),
        over_month: left == 0 || over(left),
        month_left_micro_usd: left,
        invoices_for_cheaper: lab_deciding::invoices_for_cheaper(
            i32::from(settings.margin_points),
            models.len(),
        ),
        models: rows,
    }))
}

async fn find(tx: &mut TenantTx, id: &str) -> Result<LabTestRow, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| not_found())?;
    tx.lab_test(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)
}

/// `POST /tests/{id}/stop`. What is being read ends and is kept, and the test stays `running` until
/// then; nothing new starts. Asking again changes nothing.
async fn stop(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<LabTestDto>, ApiError> {
    run_gate(&principal)?;
    let id = Uuid::parse_str(&id).map_err(|_| not_found())?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    running(&mut tx, &principal).await?;
    let test = tx
        .lock_lab_test(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    if test.status == "running" {
        if tx
            .request_lab_test_stop(id)
            .await
            .map_err(|e| internal(&e))?
        {
            audit(&mut tx, actor, "stop", id).await?;
        }
        if !lab_engine::stop_now(&mut tx, &test)
            .await
            .map_err(|e| ApiError::internal(&e))?
        {
            lab_engine::ensure_job(&mut tx, id)
                .await
                .map_err(|e| ApiError::internal(&e))?;
        }
    }
    let row = tx
        .lab_test(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    let out = summary(&mut tx, &row).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(out))
}

/// `GET /tests/{id}`: the stored result; its parts are empty while the test runs. A running test
/// whose job died is put back in the queue.
async fn read(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<LabTestDetailDto>, ApiError> {
    gate(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let row = find(&mut tx, &id).await?;
    let snapshot: Snapshot = stored(&row.settings)?;
    let mut out = LabTestDetailDto {
        summary: summary(&mut tx, &row).await?,
        publish: publishable(&mut tx, &row).await?,
        margin_points: snapshot.margin_points,
        instructions_rules: row
            .instructions_rules
            .clone()
            .zip(row.current_rules.clone())
            .map(|(tried, current)| LabTestRulesDto { tried, current }),
        results: Vec::new(),
        cases: Vec::new(),
        comparable: 0,
        won: 0,
        lost: 0,
        used: None,
        tried: None,
        fields: Vec::new(),
    };
    if let Some(result) = result_of(&row).map_err(|e| ApiError::internal(&e))? {
        let cases = tx.lab_test_cases(row.id).await.map_err(|e| internal(&e))?;
        // One query for every case some version failed the lines of.
        let lines = |failed: &[String]| failed.iter().any(|f| f == LINES);
        let ids: Vec<Uuid> = result
            .cases
            .iter()
            .filter(|c| lines(&c.used.failed) || c.models.iter().any(|m| lines(&m.tally.failed)))
            .map(|c| c.id)
            .collect();
        let mut readings: HashMap<Uuid, Vec<LabLineReading>> = HashMap::new();
        if !ids.is_empty() {
            for reading in tx
                .lab_failed_line_readings(row.id, &ids, LAB_TEST_READINGS)
                .await
                .map_err(|e| internal(&e))?
            {
                readings.entry(reading.case_id).or_default().push(reading);
            }
        }
        for shown in result.cases {
            if let Some(case) = cases.iter().find(|c| c.case_id == shown.id) {
                let models = result.models.iter().map(|m| (m.candidate, m.model.clone()));
                out.cases.push(case_dto(
                    case,
                    shown.used,
                    models
                        .zip(shown.models)
                        .map(|((candidate, model), t)| (candidate, model, t))
                        .collect(),
                    &row.tried_model,
                    readings.get(&shown.id).map_or(&[], Vec::as_slice),
                )?);
            }
        }
        if let Some(first) = result.models.iter().find(|m| m.candidate == 0) {
            out.comparable = first.comparable;
            out.won = first.won;
            out.lost = first.lost;
            out.used = Some(first.used.clone());
            out.tried = Some(first.tried.clone());
            out.fields.clone_from(&first.fields);
        }
        out.results = result
            .models
            .into_iter()
            .map(|m| LabModelResultDto {
                model: m.model,
                verdict: m.verdict,
                reason: m.reason,
                comparable: m.comparable,
                won: m.won,
                lost: m.lost,
                used: m.used,
                tried: m.tried,
                fields: m.fields,
            })
            .collect();
    }
    if row.status == "running" {
        lab_engine::ensure_job(&mut tx, row.id)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        tx.commit().await.map_err(|e| internal(&e))?;
    }
    Ok(Json(out))
}

fn trial_dto(test: &LabTestRow, row: &LabTrialRow) -> Result<LabTrialDto, ApiError> {
    let failed: Vec<crate::lab_grading::Failure> = stored(row.failed.as_deref().unwrap_or("[]"))?;
    let model = usize::try_from(row.candidate)
        .ok()
        .and_then(|i| test.models().get(i).copied())
        .filter(|_| row.tried)
        .unwrap_or(&test.used_model);
    Ok(LabTrialDto {
        model: model.to_string(),
        tried: row.tried,
        number: row.number,
        passed: row.passed,
        fields: stored(row.fields.as_deref().unwrap_or("[]"))?,
        lines: stored(row.lines.as_deref().unwrap_or("[]"))?,
        failed: failed.into_iter().map(|f| f.field).collect(),
        sent_to_review: row.sent_to_review,
        error: row.error.clone(),
        provider: row.provider.clone(),
    })
}

/// `GET /tests/{id}/cases/{caseId}`: from the copy of the test, so a case changed or deleted since
/// reads as it was.
async fn read_case(
    State(state): State<AppState>,
    principal: Principal,
    Path((id, case)): Path<(String, String)>,
) -> Result<Json<LabTestCaseDetailDto>, ApiError> {
    gate(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let test = find(&mut tx, &id).await?;
    let case = Uuid::parse_str(&case).map_err(|_| not_found())?;
    let cases = tx.lab_test_cases(test.id).await.map_err(|e| internal(&e))?;
    let at = cases
        .iter()
        .position(|c| c.case_id == case)
        .ok_or_else(not_found)?;
    let trials = tx
        .lab_trials(test.id, Some(case))
        .await
        .map_err(|e| internal(&e))?;
    let row = &cases[at];
    let result = result_of(&test).map_err(|e| ApiError::internal(&e))?;
    // The models in the order of the result, or as asked while it runs.
    let order: Vec<(i16, &str)> = match &result {
        Some(r) => r
            .models
            .iter()
            .map(|m| (m.candidate, m.model.as_str()))
            .collect(),
        None => (0i16..).zip(test.models()).collect(),
    };
    let confirmed = result
        .as_ref()
        .and_then(|r| r.cases.iter().find(|c| c.id == case));
    let mut used = CaseTally::default();
    let mut models = Vec::new();
    for (i, (candidate, model)) in order.into_iter().enumerate() {
        let evidence = lab_engine::evidence(std::slice::from_ref(row), &trials, candidate)
            .map_err(|e| ApiError::internal(&e))?;
        let Some(evidence) = evidence.first() else {
            continue;
        };
        used = lab_deciding::tally(&evidence.used);
        let tried = StoredTried {
            tally: lab_deciding::tally(&evidence.tried),
            serious_confirmed: confirmed
                .and_then(|c| c.models.get(i))
                .and_then(|m| m.serious_confirmed),
        };
        models.push((candidate, model.to_string(), tried));
    }
    let values: Values = stored(&row.fields)?;
    let expected = FIELD_KEYS
        .into_iter()
        .filter_map(|field| {
            let value = values.get(field).cloned().flatten()?;
            Some(ArconteReadField {
                field: field.to_string(),
                value,
                confidence: None,
            })
        })
        .collect();
    let readings: Vec<LabLineReading> = trials
        .iter()
        .filter(|t| t.state == "done" && t.number <= LAB_TEST_READINGS)
        .filter_map(|t| {
            Some(LabLineReading {
                case_id: t.case_id,
                tried: t.tried,
                candidate: t.candidate,
                lines: t.lines.clone()?,
            })
        })
        .collect();
    Ok(Json(LabTestCaseDetailDto {
        summary: case_dto(row, used, models, &test.tried_model, &readings)?,
        expected,
        expected_lines: stored(&row.lines)?,
        trials: trials
            .iter()
            .map(|t| trial_dto(&test, t))
            .collect::<Result<_, _>>()?,
    }))
}
