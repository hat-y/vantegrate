//! `GET /api/v1/admin/lab/agents` (laboratorio L1): the agents that run inside Vantegrate for this
//! company, by its contracted modules, each with the model it uses today.
//!
//! `GET`/`PUT /settings` (L2): what the tests may cost and which key pays them.
//!
//! Trying an agent is in `agent_lab_try` (L3), the cases of documents in `agent_lab_cases` (L4a),
//! the tests in `agent_lab_tests` (L5b), the versions of the reading rules in
//! `agent_lab_instructions` (L8a).
//!
//! Gate: `tool.agent-lab:execute`, on its own. What calls a model also asks
//! `tool.agent-lab-run:execute`, and changing the settings `tool.agent-lab-settings:execute`.

use axum::body::Bytes;
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::external_credentials::ExternalCredentialStatus;
use vantegrate_core_store::lab_settings::LabSettings;
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::agent_lab::{
    LabAgentDto, LabAgentKey, LabAgentModelDto, LabCredentialDto, LabSettingsDto,
    LabSettingsPageDto,
};
use vantegrate_core_types::external_credentials::PROVIDER_OPENROUTER;
use vantegrate_core_types::grants::{
    Action, ResourceType, TOOL_AGENT_LAB, TOOL_AGENT_LAB_SETTINGS,
};
use vantegrate_core_types::modules::{ARCONTE, SELLIUM_CHAT, SELLIUM_ORDERS, VANTIOS};

use crate::app::AppState;
use crate::arconte_documents::default_settings;
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/agents", get(agents))
        .route("/settings", get(read_settings).put(write_settings))
        .merge(crate::agent_lab_try::routes())
        .merge(crate::agent_lab_cases::routes())
        .merge(crate::agent_lab_reviews::routes())
        .merge(crate::agent_lab_tests::routes())
        .merge(crate::agent_lab_instructions::routes())
        .merge(crate::agent_lab_publications::routes())
}

/// The model of an agent that uses the same one everywhere.
fn everywhere(model: Option<String>) -> Vec<LabAgentModelDto> {
    model
        .map(|model| LabAgentModelDto { model, app: None })
        .into_iter()
        .collect()
}

/// The standard model VantiOS answers with in each contracted app, as `vantios::run` chooses it:
/// the app's own, else the company's. One entry when they are all the same.
async fn vantios_models(
    tx: &mut TenantTx,
    apps: &[&str],
) -> Result<Vec<LabAgentModelDto>, ApiError> {
    let general = tx
        .ai_settings()
        .await
        .map_err(|e| internal(&e))?
        .standard_model;
    let mut out: Vec<LabAgentModelDto> = Vec::new();
    for app in apps {
        let own = tx.ai_app_models(app).await.map_err(|e| internal(&e))?;
        out.push(LabAgentModelDto {
            model: own.map_or_else(|| general.clone(), |m| m.standard_model),
            app: Some((*app).to_string()),
        });
    }
    let first = out.first().map_or(general, |m| m.model.clone());
    if out.iter().all(|m| m.model == first) {
        return Ok(everywhere(Some(first)));
    }
    Ok(out)
}

async fn agents(
    State(state): State<AppState>,
    principal: Principal,
) -> Result<Json<Vec<LabAgentDto>>, ApiError> {
    principal.require(ResourceType::Tool, TOOL_AGENT_LAB, Action::Execute)?;
    let licensed = |module: &str| principal.modules.iter().any(|m| m == module);
    let mut tx = begin(&state, &principal.tenant).await?;
    let mut out = Vec::new();
    if licensed(VANTIOS) {
        let mut apps = Vec::new();
        if licensed(ARCONTE) {
            apps.push("arconte");
        }
        if licensed(SELLIUM_CHAT) || licensed(SELLIUM_ORDERS) {
            apps.push("sellium");
        }
        out.push(LabAgentDto {
            key: LabAgentKey::Vantios,
            models: vantios_models(&mut tx, &apps).await?,
        });
    }
    if licensed(ARCONTE) {
        let settings = tx
            .find_arconte_settings()
            .await
            .map_err(|e| internal(&e))?
            .unwrap_or_else(default_settings);
        out.push(LabAgentDto {
            key: LabAgentKey::ArconteReading,
            models: everywhere(settings.reading_models.into_iter().next()),
        });
    }
    if licensed(SELLIUM_CHAT) {
        // The summary names no model, so the client's default answers; the company's own key
        // changes who pays, not the model.
        let client = state.outbound.openrouter().ok();
        out.push(LabAgentDto {
            key: LabAgentKey::ChatSummary,
            models: everywhere(client.map(|c| c.default_model().to_string())),
        });
    }
    Ok(Json(out))
}

/// The most a month of tests can be allowed (US$ 10.000), the bound of the column.
const MAX_CAP_CENTS: i32 = 1_000_000;
const MAX_TEST_CENTS: i32 = 100_000;

fn settings_dto(s: &LabSettings) -> LabSettingsDto {
    LabSettingsDto {
        monthly_cap_cents: s.monthly_cap_cents,
        warn_at_percent: u8::try_from(s.warn_at_percent).unwrap_or(100),
        credential: s.credential.clone(),
        max_test_cents: s.max_test_cents,
        margin_points: i32::from(s.margin_points),
    }
}

/// The external credentials that can pay a test: the bearer keys named after OpenRouter
/// (`openrouter-<something>`, what Setup makes of «OpenRouter pruebas»). The key will be sent to
/// OpenRouter, so any other service's (WhatsApp, an ERP) is neither offered nor accepted. The plain
/// `openrouter` is the company's own: «the same the company uses».
pub(crate) async fn keys(tx: &mut TenantTx) -> Result<Vec<ExternalCredentialStatus>, ApiError> {
    let mut all = tx
        .external_credential_statuses()
        .await
        .map_err(|e| internal(&e))?;
    all.retain(|c| {
        let suffix = c.provider.strip_prefix(PROVIDER_OPENROUTER);
        c.auth_type == "bearer" && suffix.is_some_and(|s| s.starts_with(['-', '_']))
    });
    Ok(all)
}

async fn read_settings(
    State(state): State<AppState>,
    principal: Principal,
) -> Result<Json<LabSettingsPageDto>, ApiError> {
    principal.require(ResourceType::Tool, TOOL_AGENT_LAB, Action::Execute)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let settings = tx.lab_settings().await.map_err(|e| internal(&e))?;
    let month = tx.lab_month().await.map_err(|e| internal(&e))?;
    let credentials = keys(&mut tx)
        .await?
        .into_iter()
        .map(|c| LabCredentialDto {
            provider: c.provider,
            label: c.label,
        })
        .collect();
    Ok(Json(LabSettingsPageDto {
        settings: settings_dto(&settings),
        credentials,
        cost_micro_usd: month.cost_micro_usd,
        unknown_cost_uses: month.unknown_cost_uses,
    }))
}

/// 200 with what was saved. The grant is read again inside the transaction that writes; audited
/// once, and not at all when nothing changes.
async fn write_settings(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<Json<LabSettingsDto>, ApiError> {
    principal.require(ResourceType::Tool, TOOL_AGENT_LAB, Action::Execute)?;
    principal.require(ResourceType::Tool, TOOL_AGENT_LAB_SETTINGS, Action::Execute)?;
    let next: LabSettingsDto = parse_json(&body)?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    let held = tx
        .effective_capabilities(actor)
        .await
        .map_err(|e| internal(&e))?;
    if !held.allows(ResourceType::Tool, TOOL_AGENT_LAB, Action::Execute)
        || !held.allows(ResourceType::Tool, TOOL_AGENT_LAB_SETTINGS, Action::Execute)
    {
        return Err(ApiError::forbidden(
            "No tenés permiso para cambiar los ajustes del Laboratorio",
        ));
    }
    let mut errors = Vec::new();
    let mut refuse = |pointer: &str, detail: &str| {
        errors.push(FieldError {
            pointer: pointer.into(),
            detail: detail.into(),
        });
    };
    if !(0..=MAX_CAP_CENTS).contains(&next.monthly_cap_cents) {
        refuse(
            "/monthlyCapCents",
            "El tope del mes debe estar entre US$ 0 y US$ 10.000.",
        );
    }
    if !(1..=100).contains(&next.warn_at_percent) {
        refuse(
            "/warnAtPercent",
            "El aviso debe estar entre 1 % y 100 % del tope.",
        );
    }
    if let Some(chosen) = &next.credential
        && !keys(&mut tx).await?.iter().any(|c| c.provider == *chosen)
    {
        refuse(
            "/credential",
            "Esa clave ya no está en Credenciales externas. Elegí otra.",
        );
    }
    if !(10..=MAX_TEST_CENTS).contains(&next.max_test_cents) {
        refuse(
            "/maxTestCents",
            "El máximo por prueba debe estar entre US$ 0,10 y US$ 1.000.",
        );
    }
    if !(1..=20).contains(&next.margin_points) {
        refuse(
            "/marginPoints",
            "La calidad que se acepta arriesgar va de 1 a 20 puntos.",
        );
    }
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    let current = settings_dto(&tx.lab_settings().await.map_err(|e| internal(&e))?);
    if current != next {
        let row = LabSettings {
            monthly_cap_cents: next.monthly_cap_cents,
            warn_at_percent: i16::from(next.warn_at_percent),
            credential: next.credential.clone(),
            max_test_cents: next.max_test_cents,
            margin_points: i16::try_from(next.margin_points).unwrap_or(10),
        };
        tx.put_lab_settings(&row, actor)
            .await
            .map_err(|e| internal(&e))?;
        let json = |s: &LabSettingsDto| serde_json::to_value(s).unwrap_or_default();
        tx.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "update",
            section: "laboratory",
            target_type: "settings",
            target_key: "lab-settings",
            before: Some(&json(&current)),
            after: Some(&json(&next)),
        })
        .await
        .map_err(|e| internal(&e))?;
        tx.commit().await.map_err(|e| internal(&e))?;
    }
    Ok(Json(next))
}
