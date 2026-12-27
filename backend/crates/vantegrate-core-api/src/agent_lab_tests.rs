//! Laboratorio → Pruebas (L5b, S22-S25): `/api/v1/admin/lab/tests`. A test reads the cases of one
//! group with the model in use and with another one; `lab_engine` runs it.
//!
//! Gate: `tool.agent-lab:execute` and the Arconte module; every write takes the company's lock of
//! the cases and reads the grant again. The audit names the models and the group, never a value.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::json;
use uuid::Uuid;
use vantegrate_core_storage::StorageError;
use vantegrate_core_store::lab_tests::{LabTestCaseRow, LabTestRow, LabTrialRow, NewLabTest};
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::{TenantTx, new_id};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::agent_lab::LabCaseGroup;
use vantegrate_core_types::agent_lab_tests::{
    LAB_TEST_READINGS, LabTestCaseDetailDto, LabTestCaseDto, LabTestCreateRequest,
    LabTestDetailDto, LabTestDto, LabTestListDto, LabTestStatus, LabTrialDto, LabVerdict,
    LabVerdictReason,
};
use vantegrate_core_types::arconte::MAX_MODEL_CHARS;
use vantegrate_core_types::arconte_documents::{ArconteReadField, FIELD_KEYS};

use crate::agent_lab_cases::{Values, gate, writing};
use crate::agent_lab_try::{ensure_open, offered, payer};
use crate::app::AppState;
use crate::arconte::{iso, reading_available};
use crate::arconte_documents::default_settings;
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::{ApiError, code};
use crate::lab_deciding::{self, CaseTally};
use crate::lab_engine::{self, ASSUMED_COST_MICRO_USD, Snapshot, StoredResult};
use crate::permission_sets::{begin, internal};
use crate::vantios::models::load_with_images;

/// The least one test may be allowed to cost.
const MIN_TEST_CENTS: i32 = 10;

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/tests", get(list).post(create))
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

/// An enum of the contract from the word it is stored as.
fn word<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, ApiError> {
    serde_json::from_value(json!(text)).map_err(|e| ApiError::internal(&e))
}

fn count(n: i64) -> i32 {
    i32::try_from(n).unwrap_or(i32::MAX)
}

async fn summary(tx: &mut TenantTx, row: &LabTestRow) -> Result<LabTestDto, ApiError> {
    let totals = tx.lab_test_totals(row.id).await.map_err(|e| internal(&e))?;
    Ok(LabTestDto {
        id: row.id.to_string(),
        used_model: row.used_model.clone(),
        tried_model: row.tried_model.clone(),
        group: word::<LabCaseGroup>(&row.case_group)?,
        status: word::<LabTestStatus>(&row.status)?,
        verdict: row.verdict.as_deref().map(word::<LabVerdict>).transpose()?,
        reason: row
            .reason
            .as_deref()
            .map(word::<LabVerdictReason>)
            .transpose()?,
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

fn case_dto(
    case: &LabTestCaseRow,
    used: CaseTally,
    tried: CaseTally,
    serious_confirmed: Option<bool>,
) -> Result<LabTestCaseDto, ApiError> {
    let values: Values = stored(&case.fields)?;
    let v = |field: &str| values.get(field).cloned().flatten();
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
        tried_passed: tried.passed,
        tried_read: tried.read,
        used_failed: used.failed,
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
    let after = json!({ "model": test.tried_model, "group": test.case_group });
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

/// `POST /tests`: copies the models, the cases of the group, the reading settings of Arconte and
/// the rules to decide, and puts the first slice in the queue.
async fn create(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<(StatusCode, Json<LabTestDto>), ApiError> {
    gate(&principal)?;
    let req: LabTestCreateRequest = parse_json(&body)?;
    reading_available(&state.outbound)?;
    if !state.storage.is_configured() {
        return Err(StorageError::NotConfigured.into());
    }
    let models = load_with_images(&state).await;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    writing(&mut tx, &principal).await?;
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
    let used = arconte
        .reading_models
        .first()
        .cloned()
        .unwrap_or_else(|| default_settings().reading_models.remove(0));
    let tried = req.model.trim().to_string();
    if tried.is_empty()
        || tried.chars().count() > MAX_MODEL_CHARS
        || tried.contains('\0')
        || !offered(&models, &tried, &used)
    {
        return Err(invalid("/model", "Elegí un modelo de la lista.".into()));
    }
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
    let snapshot = Snapshot {
        confidence_threshold: arconte.confidence_threshold,
        features: arconte.features,
        timeout_sec: arconte.timeout_sec,
        margin_points: i32::from(settings.margin_points),
    };
    let group = match req.group {
        LabCaseGroup::Improve => "improve",
        LabCaseGroup::Reserved => "reserved",
    };
    let id = new_id();
    let snapshot = serde_json::to_string(&snapshot).map_err(|e| ApiError::internal(&e))?;
    tx.insert_lab_test(&NewLabTest {
        id,
        used_model: &used,
        tried_model: &tried,
        case_group: group,
        max_cost_cents: req.max_cost_cents,
        settings: &snapshot,
        actor,
    })
    .await
    .map_err(|e| internal(&e))?;
    let cases = tx
        .copy_lab_cases(id, group)
        .await
        .map_err(|e| internal(&e))?;
    if cases.is_empty() {
        return Err(ApiError::conflict(
            code::LAB_NO_CASES,
            "No hay casos en ese grupo. Cargá casos antes de probar.",
        ));
    }
    tx.insert_lab_trials(id, &cases, 1..=LAB_TEST_READINGS)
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
    gate(&principal)?;
    let id = Uuid::parse_str(&id).map_err(|_| not_found())?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    writing(&mut tx, &principal).await?;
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
        comparable: 0,
        won: 0,
        lost: 0,
        margin_points: snapshot.margin_points,
        used: None,
        tried: None,
        fields: Vec::new(),
        cases: Vec::new(),
    };
    if let Some(result) = &row.result {
        let result: StoredResult = stored(result)?;
        let cases = tx.lab_test_cases(row.id).await.map_err(|e| internal(&e))?;
        for shown in result.cases {
            if let Some(case) = cases.iter().find(|c| c.case_id == shown.id) {
                out.cases.push(case_dto(
                    case,
                    shown.used,
                    shown.tried,
                    shown.serious_confirmed,
                )?);
            }
        }
        out.comparable = result.comparable;
        out.won = result.won;
        out.lost = result.lost;
        out.used = Some(result.used);
        out.tried = Some(result.tried);
        out.fields = result.fields;
    }
    if row.status == "running" {
        lab_engine::ensure_job(&mut tx, row.id)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        tx.commit().await.map_err(|e| internal(&e))?;
    }
    Ok(Json(out))
}

fn trial_dto(row: &LabTrialRow) -> Result<LabTrialDto, ApiError> {
    let failed: Vec<crate::lab_grading::Failure> = stored(row.failed.as_deref().unwrap_or("[]"))?;
    Ok(LabTrialDto {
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
    let evidence = lab_engine::evidence(std::slice::from_ref(row), &trials)
        .map_err(|e| ApiError::internal(&e))?;
    let confirmed = match &test.result {
        Some(result) => stored::<StoredResult>(result)?
            .cases
            .into_iter()
            .find(|c| c.id == case)
            .and_then(|c| c.serious_confirmed),
        None => None,
    };
    let (used, tried) = evidence.first().map_or_else(Default::default, |c| {
        (lab_deciding::tally(&c.used), lab_deciding::tally(&c.tried))
    });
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
    Ok(Json(LabTestCaseDetailDto {
        summary: case_dto(row, used, tried, confirmed)?,
        expected,
        expected_lines: stored(&row.lines)?,
        trials: trials.iter().map(trial_dto).collect::<Result<_, _>>()?,
    }))
}
