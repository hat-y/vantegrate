//! `GET /api/v1/admin/lab/agents` (laboratorio L1): the agents that run inside Vantegrate for this
//! company, by its contracted modules, each with the model it uses today.
//!
//! Gate: `tool.agent-lab:execute`, on its own.

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use vantegrate_core_store::TenantTx;
use vantegrate_core_types::agent_lab::{LabAgentDto, LabAgentKey, LabAgentModelDto};
use vantegrate_core_types::grants::{Action, ResourceType, TOOL_AGENT_LAB};
use vantegrate_core_types::modules::{ARCONTE, SELLIUM_CHAT, SELLIUM_ORDERS, VANTIOS};

use crate::app::AppState;
use crate::arconte_documents::default_settings;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

pub fn routes() -> Router<AppState> {
    Router::new().route("/agents", get(agents))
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
