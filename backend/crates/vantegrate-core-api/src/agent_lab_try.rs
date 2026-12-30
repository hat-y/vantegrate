//! Laboratorio → Probar (L3): a document read like Arconte does, with any model, or with other
//! reading rules and the model in use (S54), and next to what is in use. Nothing is stored but what
//! it cost (`lab_test`), and the money is the Laboratory's: its cap and its key (Ajustes), never
//! the company's cap.
//!
//! One test at a time per company: the cap is checked before calling, so tests sent together would
//! all pass it. The API runs as one process, so the marks live in memory.

use std::collections::HashSet;
use std::sync::{LazyLock, Mutex, PoisonError};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine;
use chrono::Utc;
use uuid::Uuid;
use vantegrate_core_outbound::{Outbound, document_mime};
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::lab_settings::LabSettings;
use vantegrate_core_store::secrets::SecretKeys;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::agent_lab::{LabReadRequest, LabReadResponse, LabReadingDto};
use vantegrate_core_types::arconte::{MAX_MODEL_CHARS, PROCESS_BODY_LIMIT};
use vantegrate_core_types::grants::{Action, ResourceType, TOOL_AGENT_LAB};
use vantegrate_core_types::modules::ARCONTE;
use vantegrate_core_types::vantios::{VantiosModelCatalogDto, VantiosModelSource};

use crate::agent_lab_instructions::rules_problem;
use crate::ai_ledger::{self, Spend};
use crate::app::AppState;
use crate::arconte::{MAX_PROCESS_TIMEOUT, reading_available};
use crate::arconte_documents::default_settings;
use crate::arconte_reading::{Call, given, lines_of, rules_in_force, try_model};
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::{ApiError, code};
use crate::external_credentials::{Payer, openrouter_client_for, payer_with};
use crate::permission_sets::{begin, internal};
use crate::vantios::models::{ModelList, load_with_images};
use crate::vantios::seconds_until_next_month;

/// Its size and its wait are raised in `hardening`.
pub(crate) const READ_PATH: &str = "/api/v1/admin/lab/arconte/read";

static RUNNING: LazyLock<Mutex<HashSet<Uuid>>> = LazyLock::new(Mutex::default);

/// The company's turn to test; it ends when this is dropped.
struct Turn(Uuid);

impl Turn {
    fn take(tenant: Uuid) -> Result<Self, ApiError> {
        let mut running = RUNNING.lock().unwrap_or_else(PoisonError::into_inner);
        if running.insert(tenant) {
            return Ok(Self(tenant));
        }
        Err(ApiError::conflict(
            code::LAB_BUSY,
            "Ya hay una prueba en curso en esta empresa. Esperá a que termine.",
        ))
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        let mut running = RUNNING.lock().unwrap_or_else(PoisonError::into_inner);
        running.remove(&self.0);
    }
}

pub(crate) fn routes() -> Router<AppState> {
    Router::new().route("/models", get(models)).route(
        "/arconte/read",
        post(read).layer(DefaultBodyLimit::max(PROCESS_BODY_LIMIT)),
    )
}

/// `GET /models`: the models that can look at a document, with their prices.
async fn models(
    State(state): State<AppState>,
    principal: Principal,
) -> Result<Json<VantiosModelCatalogDto>, ApiError> {
    principal.require(ResourceType::Tool, TOOL_AGENT_LAB, Action::Execute)?;
    Ok(Json(load_with_images(&state).await.dto()))
}

/// What `document_mime` answers here for a file that is none of the four types.
const UNKNOWN: &str = "unknown";

fn validate(req: &LabReadRequest) -> Result<(), ApiError> {
    let mut errors = Vec::new();
    let mut refuse = |pointer: &str, detail: &str| {
        errors.push(FieldError {
            pointer: pointer.into(),
            detail: detail.into(),
        });
    };
    let readable = base64::engine::general_purpose::STANDARD
        .decode(&req.base64)
        .is_ok_and(|bytes| !bytes.is_empty())
        && document_mime(&req.base64, UNKNOWN) != UNKNOWN;
    if !readable {
        refuse("/base64", "Subí un PDF o una imagen JPG, PNG o WebP.");
    }
    match (&req.rules, req.model.as_deref().map(str::trim)) {
        (Some(_), Some(_)) => refuse("/model", "Las reglas se prueban con el modelo en uso."),
        (Some(rules), None) => {
            if let Some(problem) = rules_problem(rules) {
                refuse("/rules", problem);
            }
        }
        (None, model) => {
            let listable = model.is_some_and(|m| {
                !m.is_empty() && m.chars().count() <= MAX_MODEL_CHARS && !m.contains('\0')
            });
            if !listable {
                refuse("/model", "Elegí un modelo de la lista.");
            }
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(ApiError::validation(errors))
    }
}

/// 429 `LAB_CAP_REACHED` once the tests of the month cost what Ajustes allows. The company's caps
/// are not asked: a test does not count for them. `per_unknown` is what a use without a cost counts;
/// when some does, the refusal says so.
pub(crate) async fn ensure_open(
    tx: &mut TenantTx,
    settings: &LabSettings,
    per_unknown: i64,
) -> Result<(), ApiError> {
    let month = tx.lab_month().await.map_err(|e| internal(&e))?;
    let spent = month.cost_micro_usd + month.unknown_cost_uses * per_unknown;
    if spent < i64::from(settings.monthly_cap_cents) * 10_000 {
        return Ok(());
    }
    let mut detail = "Se llegó al tope mensual de pruebas del Laboratorio. Lo podés cambiar en Laboratorio, Ajustes.".to_string();
    if per_unknown > 0 && month.unknown_cost_uses > 0 {
        let cents = per_unknown / 10_000;
        detail.push_str(&format!(
            " Para este tope, las lecturas sin costo informado cuentan como US$ 0,{cents:02} cada una."
        ));
    }
    let mut e = ApiError::new(StatusCode::TOO_MANY_REQUESTS, code::LAB_CAP_REACHED, detail);
    e.retry_after = Some(seconds_until_next_month(Utc::now()));
    Err(e)
}

/// Whose account pays: the key chosen in Ajustes, else the one the company uses. A chosen key that
/// cannot be used stops the test (409): another one never takes its place.
pub(crate) async fn payer(
    outbound: &Outbound,
    keys: Option<&SecretKeys>,
    tx: &mut TenantTx,
    settings: &LabSettings,
) -> Result<Payer, ApiError> {
    let Some(chosen) = &settings.credential else {
        return openrouter_client_for(outbound, keys, tx).await;
    };
    let offered = crate::agent_lab::keys(tx).await?;
    if offered.iter().any(|c| c.provider == *chosen)
        && let Some(payer) = payer_with(outbound, keys, tx, chosen).await?
    {
        return Ok(payer);
    }
    Err(ApiError::conflict(
        code::LAB_KEY_UNAVAILABLE,
        "La clave elegida para las pruebas no se puede usar. Elegí otra en Laboratorio, Ajustes.",
    ))
}

/// A document goes only to a model of the list, or to the one Arconte already uses. While the
/// catalogue cannot be fetched there is no list to compare with.
pub(crate) fn offered(list: &ModelList, model: &str, used: &str) -> bool {
    model == used || list.source == VantiosModelSource::Fallback || list.contains(model)
}

fn reading_dto(call: Call, model: String, in_use: bool, cost: Option<i64>) -> LabReadingDto {
    let latency_ms = call.processing.latencia_ms;
    let (fields, lines, error) = match call.read {
        Ok((reading, answer)) => (given(&reading, &answer), lines_of(&reading), None),
        Err(message) => (Vec::new(), Vec::new(), Some(message)),
    };
    LabReadingDto {
        model,
        in_use,
        provider: call.provider,
        fields,
        lines,
        error,
        cost_micro_usd: cost,
        latency_ms,
    }
}

/// `POST /arconte/read`. A model that fails is its own result, never a failed request.
async fn read(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<Json<LabReadResponse>, ApiError> {
    crate::agent_lab_cases::run_gate(&principal)?;
    let req: LabReadRequest = parse_json(&body)?;
    drop(body);
    validate(&req)?;
    reading_available(&state.outbound)?;

    let turn = Turn::take(principal.tenant.id())?;
    let list = load_with_images(&state).await;
    let mut tx = begin(&state, &principal.tenant).await?;
    let settings = tx.lab_settings().await.map_err(|e| internal(&e))?;
    ensure_open(&mut tx, &settings, 0).await?;
    let keys = state.config.channel_keys.as_deref();
    let payer = payer(&state.outbound, keys, &mut tx, &settings).await?;
    let arconte = tx
        .find_arconte_settings()
        .await
        .map_err(|e| internal(&e))?
        .unwrap_or_else(default_settings);
    let in_use = rules_in_force(&mut tx).await.map_err(|e| internal(&e))?;
    drop(tx);
    let seconds = u64::try_from(arconte.timeout_sec).unwrap_or(0).max(1);
    let timeout = Duration::from_secs(seconds).min(MAX_PROCESS_TIMEOUT);
    let used = arconte
        .reading_models
        .into_iter()
        .next()
        .unwrap_or_else(|| default_settings().reading_models.remove(0));

    // `(model, in use, rules)`: the ones in use, or the ones on screen.
    let mut asked = Vec::new();
    if let Some(rules) = req.rules {
        if req.compare {
            asked.push((used.clone(), true, in_use));
        }
        asked.push((used, false, rules));
    } else {
        let tried = req.model.unwrap_or_default().trim().to_string();
        if !offered(&list, &tried, &used) {
            return Err(ApiError::validation(vec![FieldError {
                pointer: "/model".into(),
                detail: "Elegí un modelo de la lista.".into(),
            }]));
        }
        if req.compare || tried == used {
            asked.push((used.clone(), true, in_use.clone()));
        }
        if tried != used {
            asked.push((tried, false, in_use));
        }
    }
    let mime = document_mime(&req.base64, UNKNOWN).to_string();
    let base64 = req.base64;
    let user = principal.user.id;
    let tenant = principal.tenant.clone();
    // On its own: the models are paid even if the person leaves, so what they cost is stored.
    let work = tokio::spawn(async move {
        let one = |model: String, rules: String| {
            let (payer, base64, mime) = (payer.clone(), base64.clone(), mime.clone());
            tokio::spawn(
                async move { try_model(&payer, base64, mime, timeout, &model, &rules).await },
            )
        };
        // All started before any is waited for: the models are asked at the same time.
        let running: Vec<_> = asked
            .iter()
            .map(|(model, _, rules)| one(model.clone(), rules.clone()))
            .collect();
        let mut spent = Vec::new();
        let mut results = Vec::new();
        for (call, (model, in_use, _)) in running.into_iter().zip(asked) {
            let call = call.await.unwrap_or_else(|e| {
                tracing::error!(event = "lab.read.task", error = %e, model);
                Call::failed(&model)
            });
            let entry = Spend::lab_test(ARCONTE, user).processing(&call.processing);
            let cost = entry.cost_known.then_some(entry.cost_micro_usd);
            if call.billed || call.unsettled {
                spent.push(entry);
            }
            results.push(reading_dto(call, model, in_use, cost));
        }
        ai_ledger::record(&state.store, &tenant, &spent).await;
        // Only now the next test sees in the cap what this one cost.
        drop(turn);
        results
    });
    let results = work.await.map_err(|e| ApiError::internal(&e))?;
    Ok(Json(LabReadResponse { results }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_document_goes_only_to_a_model_of_the_list_or_to_the_one_in_use() {
        let mut list = ModelList::fallback(Utc::now());
        let known = list.models[0].id.clone();
        assert!(offered(&list, "any/thing", "in/use"), "no list to compare");
        list.source = VantiosModelSource::Openrouter;
        assert!(offered(&list, &known, "in/use"));
        assert!(offered(&list, "in/use", "in/use"));
        assert!(!offered(&list, "any/thing", "in/use"));
        assert!(!offered(&list, &format!("{known}:online"), "in/use"));
    }
}
