//! `/api/v1/admin/vantios/*` (T8, S5, S6): the Setup > VantiOS API. Every route needs the tenant's
//! `vantios` licence AND `setup:manage` (except the two model routes, which need the platform
//! grant instead, S26; the usage route also opens with
//! `tool.vantios-usage:execute`), answers RFC 9457 problems, and writes every accepted change to
//! `setup_audit_trail` (section `vantios`) in the transaction of the change.
//!
//! | Route | What |
//! |---|---|
//! | `GET`/`PUT /settings` | all `ai_tenant_settings` fields; money in cents; Spanish field errors |
//! | `GET /actions` | the write-action catalogue, which are enabled and the permission sets that hold each capability |
//! | `GET /profile` | published + draft + core version |
//! | `PUT /draft` | creates or rewrites the single draft |
//! | `POST /publish` | publishes the draft atomically; `setup:manage` is re-read inside the transaction |
//! | `GET /versions`, `GET /versions/:n` | history; one version in full |
//! | `POST /versions/:n/restore` | copies that version into the draft; no published/archived row is touched |
//! | `GET /draft/diff`, `POST /draft/review` | line diff against the published version; checks before publishing |
//! | `GET /models` | the selectable models with prices: OpenRouter's catalogue, or the built-in table. Needs the models grant (below) |
//! | `GET`/`PUT /models-settings` | the standard and light models (S26). Needs the licence and the grant `tool.vantios-models:execute` (a normal grant, included in the administrator sets; no `setup:manage` needed), re-read inside the write's transaction; the deep model is kept in the table and neither read nor written here |
//! | `GET /conversations`, `GET /conversations/:id`, `GET /conversations/:id/export` | other people's conversations to diagnose them (S27, S30): the licence and the grant `tool.vantios-conversations:execute`, re-read inside the transaction; opening or exporting one writes an audit row (see [`super::conversations`]) |
//! | `GET`/`PUT`/`DELETE /apps/{app}/models` | the models VantiOS uses in one app (`arconte`, `sellium`), `tool.vantios-models:execute` (S13) |
//! | `GET /usage` | the month so far: cost, budget, top 5 users, every user with their cap, split by source, per day and per model |
//!
//! The instructions of a client never give permissions (the core says so, and the review warns).

use std::collections::{BTreeMap, HashMap};

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{FromRequestParts, Path, State};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::routing::{get, post};
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::vantios::{
    AiAppModels, AiProfile, AiProfileContent, AiSettings, AiUsageByUser,
    buenos_aires_month_calendar, next_month_start,
};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::grants::{Action, CapabilitySet, ResourceType, SETUP_KEY};
use vantegrate_core_types::vantios::{
    TOOL_CONVERSATIONS, TOOL_MODELS, TOOL_USAGE, VantiosActionDto, VantiosActionPermissionSet,
    VantiosAppModelsDto, VantiosConversationCostDto, VantiosLimitAction, VantiosModelCatalogDto,
    VantiosModelSource, VantiosModelsSettingsDto, VantiosProfileContentDto, VantiosProfileDiffDto,
    VantiosProfileDto, VantiosProfileStatus, VantiosProfileVersionDto,
    VantiosProfileVersionSummaryDto, VantiosPublishResultDto, VantiosReviewDto, VantiosSettingsDto,
    VantiosSuggestedQuestion, VantiosTone, VantiosUsageAppDto, VantiosUsageDayDto, VantiosUsageDto,
    VantiosUsageModelDto, VantiosUsageSourceDto, VantiosUsageUserDto,
};

use super::actions_catalog::CATALOG;
use super::models::{self, ModelList};
use super::review;
use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::modules::{RequireModule, Vantios};
use crate::permission_sets::{begin, internal};
use crate::vantios_prompt::{NUCLEO_VERSION, VantiosApp, core_layers_for_modules};

const SECTION: &str = "vantios";
const MICRO_PER_CENT: i128 = 10_000;
const TOP_USERS: usize = 5;
const MAX_FIELD_CHARS: usize = 2_000;
const MAX_ADDENDUM_CHARS: usize = 600;
const MAX_NOTE_CHARS: usize = 500;
const MAX_QUESTIONS_PER_APP: usize = 4;
const MAX_QUESTION_CHARS: usize = 120;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/settings", get(read_settings).put(write_settings))
        .route("/models", get(list_models))
        .route("/models-settings", get(read_models).put(write_models))
        .route(
            "/apps/{app}/models",
            get(read_app_models)
                .put(write_app_models)
                .delete(delete_app_models),
        )
        .route("/actions", get(list_actions))
        .route("/profile", get(read_profile))
        .route("/draft", axum::routing::put(write_draft))
        .route("/draft/diff", get(draft_diff))
        .route("/draft/review", post(draft_review))
        .route("/publish", post(publish))
        .route("/versions", get(list_versions))
        .route("/versions/{n}", get(read_version))
        .route("/versions/{n}/restore", post(restore_version))
        .route("/usage", get(read_usage))
        .route("/conversations", get(super::conversations::list))
        .route("/conversations/month", get(super::conversations::month))
        .route("/conversations/{id}", get(super::conversations::detail))
        .route(
            "/conversations/{id}/export",
            get(super::conversations::export),
        )
        .route("/playground", post(super::playground::run))
}

/// Route guard of the Setup routes: the `vantios` licence (403 `MODULE_NOT_LICENSED`), then
/// `setup:manage` (403 `FORBIDDEN`). It runs as an extractor, before the body is read.
pub struct VantiosAdmin {
    pub principal: Principal,
}

impl FromRequestParts<AppState> for VantiosAdmin {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let licensed = RequireModule::<Vantios>::from_request_parts(parts, state).await?;
        licensed
            .principal
            .require(ResourceType::Setup, SETUP_KEY, Action::Manage)?;
        Ok(Self {
            principal: licensed.principal,
        })
    }
}

/// Route guard of the model routes (S26): the `vantios` licence, then the grant
/// `tool.vantios-models:execute` (403 `FORBIDDEN`). `setup:manage` alone is not enough, and the
/// grant alone is: it is a normal grant that the administrator sets carry and Permission sets assign.
pub struct VantiosModelsAdmin {
    pub principal: Principal,
}

impl FromRequestParts<AppState> for VantiosModelsAdmin {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let licensed = RequireModule::<Vantios>::from_request_parts(parts, state).await?;
        licensed
            .principal
            .require(ResourceType::Tool, TOOL_MODELS, Action::Execute)?;
        Ok(Self {
            principal: licensed.principal,
        })
    }
}

/// Like [`VantiosAdmin`] for the consumption screen: `tool.vantios-usage:execute` also opens it.
pub struct VantiosUsageViewer {
    pub principal: Principal,
}

impl FromRequestParts<AppState> for VantiosUsageViewer {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let licensed = RequireModule::<Vantios>::from_request_parts(parts, state).await?;
        let principal = licensed.principal;
        if principal
            .require(ResourceType::Setup, SETUP_KEY, Action::Manage)
            .is_err()
        {
            principal.require(ResourceType::Tool, TOOL_USAGE, Action::Execute)?;
        }
        Ok(Self { principal })
    }
}

/// `setup:manage` in these capabilities, or 403.
pub(super) fn require_manage(caps: &CapabilitySet) -> Result<(), ApiError> {
    if caps.allows(ResourceType::Setup, SETUP_KEY, Action::Manage) {
        Ok(())
    } else {
        Err(ApiError::forbidden("missing capability setup:manage"))
    }
}

/// Asks the database again, inside the transaction that is about to write, whether the actor
/// still holds `setup:manage` (R1-001): the extractor's answer is from before the transaction
/// began, and a revocation in between must not let the write through.
pub(crate) async fn recheck_manage(tx: &mut TenantTx, actor: Uuid) -> Result<(), ApiError> {
    let caps = tx
        .effective_capabilities(actor)
        .await
        .map_err(|e| internal(&e))?;
    require_manage(&caps)
}

/// The models grant in these capabilities, or 403.
pub(super) fn require_models(caps: &CapabilitySet) -> Result<(), ApiError> {
    if caps.allows(ResourceType::Tool, TOOL_MODELS, Action::Execute) {
        Ok(())
    } else {
        Err(ApiError::forbidden(format!(
            "missing capability tool.{TOOL_MODELS}:execute"
        )))
    }
}

/// [`recheck_manage`] for the model writes: the grant is read again inside the transaction.
async fn recheck_models(tx: &mut TenantTx, actor: Uuid) -> Result<(), ApiError> {
    let caps = tx
        .effective_capabilities(actor)
        .await
        .map_err(|e| internal(&e))?;
    require_models(&caps)
}

fn field_error(pointer: impl Into<String>, detail: impl Into<String>) -> FieldError {
    FieldError {
        pointer: pointer.into(),
        detail: detail.into(),
    }
}

fn no_draft() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "NO_DRAFT",
        "No hay un borrador del perfil. Guardá uno primero.",
    )
}

async fn audit(
    tx: &mut TenantTx,
    actor: Uuid,
    action: &str,
    target_type: &str,
    target_key: &str,
    before: Option<&Value>,
    after: &Value,
) -> Result<(), ApiError> {
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action,
        section: SECTION,
        target_type,
        target_key,
        before,
        after: Some(after),
    })
    .await
    .map_err(|e| internal(&e))
}

// ---- Settings -------------------------------------------------------------------------------

fn settings_dto(s: &AiSettings) -> VantiosSettingsDto {
    let suggested_questions = s
        .suggested_questions
        .iter()
        .flat_map(|(slug, list)| {
            list.iter().map(|text| VantiosSuggestedQuestion {
                app_slug: slug.clone(),
                text: text.clone(),
            })
        })
        .collect();
    VantiosSettingsDto {
        enabled: s.enabled,
        display_name: s.assistant_name.clone(),
        suggested_questions,
        light_model: s.light_model.clone(),
        standard_model: s.standard_model.clone(),
        deep_model: s.deep_model.clone(),
        monthly_budget_cents: s.monthly_budget_cents,
        warn_at_percent: u8::try_from(s.alert_threshold_pct).unwrap_or(100),
        on_limit: if s.cap_policy == "pause" {
            VantiosLimitAction::Pause
        } else {
            VantiosLimitAction::Degrade
        },
        retention_days: u32::try_from(s.retention_days).unwrap_or(0),
        allow_attachments: s.attachments_enabled,
        max_attachment_mb: u32::try_from(s.max_attachment_mb).unwrap_or(0),
        allow_voice: s.voice_enabled,
        max_voice_seconds: u32::try_from(s.max_voice_seconds).unwrap_or(0),
        allow_user_history_delete: s.users_can_delete_history,
        redact_pii: s.mask_pii,
        user_monthly_cap_cents: s.user_monthly_cap_cents.and_then(|c| i32::try_from(c).ok()),
    }
}

fn valid_slug(slug: &str) -> bool {
    (1..=64).contains(&slug.chars().count())
        && slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

fn too_long(max: usize, got: usize) -> String {
    format!("No puede superar los {max} caracteres (tiene {got}).")
}

/// The same limits as the table's CHECKs, with a Spanish message and a pointer per field. The
/// three models are NOT taken from the request: they stay as saved (`current`), because the client
/// administrator does not choose them (S26); whatever the request sends in those fields is
/// ignored (never a 403: a page loaded before the team changed a model must still save).
fn validate_settings(
    dto: &VantiosSettingsDto,
    current: &AiSettings,
) -> Result<AiSettings, ApiError> {
    let mut errors = Vec::new();
    let len = |s: &str| s.trim().chars().count();
    if !(1..=60).contains(&len(&dto.display_name)) {
        errors.push(field_error(
            "/displayName",
            "El nombre del asistente debe tener entre 1 y 60 caracteres.",
        ));
    }
    if dto.user_monthly_cap_cents.is_some_and(|c| c < 0) {
        errors.push(field_error(
            "/userMonthlyCapCents",
            "El tope mensual por persona no puede ser negativo.",
        ));
    }
    if dto.monthly_budget_cents.is_some_and(|c| c < 0) {
        errors.push(field_error(
            "/monthlyBudgetCents",
            "El cupo mensual no puede ser negativo.",
        ));
    }
    if !(1..=100).contains(&dto.warn_at_percent) {
        errors.push(field_error(
            "/warnAtPercent",
            "El aviso debe estar entre 1 % y 100 % del cupo.",
        ));
    }
    if ![30, 90, 180, 365].contains(&dto.retention_days) {
        errors.push(field_error(
            "/retentionDays",
            "La retención debe ser de 30, 90, 180 o 365 días.",
        ));
    }
    if !(1..=100).contains(&dto.max_attachment_mb) {
        errors.push(field_error(
            "/maxAttachmentMb",
            "El tamaño máximo de un adjunto debe estar entre 1 y 100 MB.",
        ));
    }
    if !(1..=600).contains(&dto.max_voice_seconds) {
        errors.push(field_error(
            "/maxVoiceSeconds",
            "La duración máxima de un audio debe estar entre 1 y 600 segundos.",
        ));
    }
    let mut suggested: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (i, q) in dto.suggested_questions.iter().enumerate() {
        let slug = q.app_slug.trim();
        let text = q.text.trim();
        if !valid_slug(slug) {
            errors.push(field_error(
                format!("/suggestedQuestions/{i}/appSlug"),
                "La app debe ser un identificador en minúsculas (letras, números, - y _).",
            ));
            continue;
        }
        let count = text.chars().count();
        if count == 0 || count > MAX_QUESTION_CHARS {
            errors.push(field_error(
                format!("/suggestedQuestions/{i}/text"),
                format!("Cada pregunta debe tener entre 1 y {MAX_QUESTION_CHARS} caracteres."),
            ));
            continue;
        }
        let list = suggested.entry(slug.to_string()).or_default();
        if list.len() >= MAX_QUESTIONS_PER_APP {
            errors.push(field_error(
                format!("/suggestedQuestions/{i}"),
                format!("Cada app admite hasta {MAX_QUESTIONS_PER_APP} preguntas sugeridas."),
            ));
            continue;
        }
        list.push(text.to_string());
    }
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    Ok(AiSettings {
        enabled: dto.enabled,
        assistant_name: dto.display_name.trim().to_string(),
        light_model: current.light_model.clone(),
        standard_model: current.standard_model.clone(),
        deep_model: current.deep_model.clone(),
        monthly_budget_cents: dto.monthly_budget_cents,
        alert_threshold_pct: i32::from(dto.warn_at_percent),
        cap_policy: match dto.on_limit {
            VantiosLimitAction::Degrade => "degrade",
            VantiosLimitAction::Pause => "pause",
        }
        .into(),
        retention_days: i32::try_from(dto.retention_days).unwrap_or(0),
        attachments_enabled: dto.allow_attachments,
        max_attachment_mb: i32::try_from(dto.max_attachment_mb).unwrap_or(0),
        voice_enabled: dto.allow_voice,
        max_voice_seconds: i32::try_from(dto.max_voice_seconds).unwrap_or(0),
        users_can_delete_history: dto.allow_user_history_delete,
        mask_pii: dto.redact_pii,
        suggested_questions: suggested,
        user_monthly_cap_cents: dto.user_monthly_cap_cents.map(i64::from),
    })
}

/// `GET /actions`: the catalogue as read-only information (S13). Per action: its own grant, the
/// capability of the screen and the permission sets that hold BOTH, so admins see who can use it.
/// Nothing is enabled here: access is assigned in Permission sets.
async fn list_actions(
    State(state): State<AppState>,
    guard: VantiosAdmin,
) -> Result<Json<Vec<VantiosActionDto>>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let sets = tx.list_permission_sets().await.map_err(|e| internal(&e))?;
    let actions = CATALOG
        .iter()
        .map(|a| VantiosActionDto {
            key: a.key.to_string(),
            app: a.app.to_string(),
            label: a.label.to_string(),
            description: a.description.to_string(),
            group: a.group,
            grant_key: a.grant_label(),
            required_capability: a.capability.label(),
            reversible: a.reversible,
            risk_note: a.risk_note.to_string(),
            permission_sets: sets
                .iter()
                .filter(|s| a.held_by_set(&s.grants))
                .map(|s| VantiosActionPermissionSet {
                    key: s.key.clone(),
                    label: s.label.clone(),
                })
                .collect(),
        })
        .collect();
    Ok(Json(actions))
}

/// `GET /models`: what Setup offers for the models (models grant, S26), with prices (S14). A refresh of a copy
/// older than 24 h happens here, never in the chat.
async fn list_models(
    State(state): State<AppState>,
    _guard: VantiosModelsAdmin,
) -> Result<Json<VantiosModelCatalogDto>, ApiError> {
    Ok(Json(models::load(&state).await.dto()))
}

fn models_settings_dto(s: &AiSettings) -> VantiosModelsSettingsDto {
    VantiosModelsSettingsDto {
        standard_model: s.standard_model.clone(),
        light_model: s.light_model.clone(),
    }
}

/// The chosen models must be in `models` (OpenRouter's catalogue, or the built-in table when that
/// is all there is); a model the tenant already has saved is accepted unchanged, so a model that
/// disappeared upstream does not block the other one.
fn validate_models(
    dto: &VantiosModelsSettingsDto,
    models: &ModelList,
    saved: (&str, &str),
) -> Result<(String, String), ApiError> {
    let mut errors = Vec::new();
    for (pointer, label, value, saved) in [
        ("/standardModel", "principal", &dto.standard_model, saved.0),
        ("/lightModel", "de ahorro", &dto.light_model, saved.1),
    ] {
        let id = value.trim();
        if !(1..=200).contains(&id.chars().count()) {
            errors.push(field_error(
                pointer,
                format!("El modelo {label} debe tener entre 1 y 200 caracteres."),
            ));
        } else if id != saved && !models.contains(id) {
            let origin = match models.source {
                VantiosModelSource::Openrouter => "el catálogo de modelos",
                VantiosModelSource::Fallback => "la lista de modelos disponibles",
            };
            errors.push(field_error(
                pointer,
                format!("El modelo {label} «{id}» no está en {origin}. Elegí uno de la lista."),
            ));
        }
    }
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    Ok((
        dto.standard_model.trim().to_string(),
        dto.light_model.trim().to_string(),
    ))
}

/// `GET /models-settings`: the two models in use.
async fn read_models(
    State(state): State<AppState>,
    guard: VantiosModelsAdmin,
) -> Result<Json<VantiosModelsSettingsDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let settings = tx.ai_settings().await.map_err(|e| internal(&e))?;
    Ok(Json(models_settings_dto(&settings)))
}

/// `PUT /models-settings`: writes the standard and light models, nothing else (the deep model and
/// every other setting stay as they are), audited like any other VantiOS setting.
async fn write_models(
    State(state): State<AppState>,
    guard: VantiosModelsAdmin,
    body: Bytes,
) -> Result<Json<VantiosModelsSettingsDto>, ApiError> {
    let dto: VantiosModelsSettingsDto = parse_json(&body)?;
    // Before the transaction: a refresh of the catalogue may take a while and holds no connection.
    let models = models::load(&state).await;
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck_models(&mut tx, actor).await?;
    let current = tx.ai_settings().await.map_err(|e| internal(&e))?;
    let (standard_model, light_model) = validate_models(
        &dto,
        &models,
        (&current.standard_model, &current.light_model),
    )?;
    let next = AiSettings {
        standard_model,
        light_model,
        ..current.clone()
    };
    if current != next {
        tx.upsert_ai_settings(&next, Some(actor))
            .await
            .map_err(|e| internal(&e))?;
        let before = serde_json::to_value(models_settings_dto(&current)).unwrap_or(Value::Null);
        let after = serde_json::to_value(models_settings_dto(&next)).unwrap_or(Value::Null);
        audit(
            &mut tx,
            actor,
            "update",
            "settings",
            "vantios-models",
            Some(&before),
            &after,
        )
        .await?;
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(models_settings_dto(&next)))
}

fn app_of(slug: &str) -> Result<&'static str, ApiError> {
    VantiosApp::from_slug(slug)
        .map(VantiosApp::slug)
        .ok_or_else(ApiError::not_found)
}

fn app_models_dto(
    app: &str,
    own: Option<&AiAppModels>,
    tenant: &AiSettings,
) -> VantiosAppModelsDto {
    VantiosAppModelsDto {
        app: app.to_string(),
        custom: own.is_some(),
        standard_model: own
            .map_or(&tenant.standard_model, |m| &m.standard_model)
            .clone(),
        light_model: own.map_or(&tenant.light_model, |m| &m.light_model).clone(),
        tenant_standard_model: tenant.standard_model.clone(),
        tenant_light_model: tenant.light_model.clone(),
    }
}

/// `GET /apps/{app}/models` (S13): the models VantiOS uses in that app, and whether they are the
/// app's own choice or those of Consumo y topes.
async fn read_app_models(
    State(state): State<AppState>,
    guard: VantiosModelsAdmin,
    Path(app): Path<String>,
) -> Result<Json<VantiosAppModelsDto>, ApiError> {
    let app = app_of(&app)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let tenant = tx.ai_settings().await.map_err(|e| internal(&e))?;
    let own = tx.ai_app_models(app).await.map_err(|e| internal(&e))?;
    Ok(Json(app_models_dto(app, own.as_ref(), &tenant)))
}

/// `PUT /apps/{app}/models`: the principal and light model of that app, validated against the same
/// catalogue as `PUT /models-settings`; audited once, and not at all when nothing changes.
async fn write_app_models(
    State(state): State<AppState>,
    guard: VantiosModelsAdmin,
    Path(app): Path<String>,
    body: Bytes,
) -> Result<Json<VantiosAppModelsDto>, ApiError> {
    let app = app_of(&app)?;
    let dto: VantiosModelsSettingsDto = parse_json(&body)?;
    let models = models::load(&state).await;
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck_models(&mut tx, actor).await?;
    let tenant = tx.ai_settings().await.map_err(|e| internal(&e))?;
    let current = tx.ai_app_models(app).await.map_err(|e| internal(&e))?;
    let saved = current.as_ref().map_or(
        (tenant.standard_model.as_str(), tenant.light_model.as_str()),
        |m| (m.standard_model.as_str(), m.light_model.as_str()),
    );
    let (standard_model, light_model) = validate_models(&dto, &models, saved)?;
    let next = AiAppModels {
        standard_model,
        light_model,
    };
    if current.as_ref() != Some(&next) {
        tx.put_ai_app_models(app, &next, actor)
            .await
            .map_err(|e| internal(&e))?;
        let before = current.as_ref().map(|c| {
            serde_json::to_value(app_models_dto(app, Some(c), &tenant)).unwrap_or(Value::Null)
        });
        let after =
            serde_json::to_value(app_models_dto(app, Some(&next), &tenant)).unwrap_or(Value::Null);
        audit(
            &mut tx,
            actor,
            "update",
            "settings",
            &format!("vantios-models-{app}"),
            before.as_ref(),
            &after,
        )
        .await?;
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(app_models_dto(app, Some(&next), &tenant)))
}

/// `DELETE /apps/{app}/models`: back to the models of Consumo y topes. Idempotent: with no choice
/// of its own it changes and audits nothing.
async fn delete_app_models(
    State(state): State<AppState>,
    guard: VantiosModelsAdmin,
    Path(app): Path<String>,
) -> Result<Json<VantiosAppModelsDto>, ApiError> {
    let app = app_of(&app)?;
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck_models(&mut tx, actor).await?;
    let tenant = tx.ai_settings().await.map_err(|e| internal(&e))?;
    let current = tx.ai_app_models(app).await.map_err(|e| internal(&e))?;
    if let Some(current) = current {
        tx.delete_ai_app_models(app)
            .await
            .map_err(|e| internal(&e))?;
        let before = serde_json::to_value(app_models_dto(app, Some(&current), &tenant))
            .unwrap_or(Value::Null);
        let after = serde_json::to_value(app_models_dto(app, None, &tenant)).unwrap_or(Value::Null);
        audit(
            &mut tx,
            actor,
            "delete",
            "settings",
            &format!("vantios-models-{app}"),
            Some(&before),
            &after,
        )
        .await?;
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(app_models_dto(app, None, &tenant)))
}

async fn read_settings(
    State(state): State<AppState>,
    guard: VantiosAdmin,
) -> Result<Json<VantiosSettingsDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let settings = tx.ai_settings().await.map_err(|e| internal(&e))?;
    Ok(Json(settings_dto(&settings)))
}

/// Both caps of the body must be present (explicit `null` is "no cap"): a client that omits one
/// would otherwise clear the saved cap without saying so.
fn require_cap_fields(body: &[u8]) -> Result<(), ApiError> {
    let sent = serde_json::from_slice::<Value>(body).unwrap_or(Value::Null);
    let missing: Vec<FieldError> = [
        (
            "monthlyBudgetCents",
            "Indicá el tope mensual, o null para no poner tope.",
        ),
        (
            "userMonthlyCapCents",
            "Indicá el tope mensual por persona, o null para no poner tope.",
        ),
    ]
    .into_iter()
    .filter(|(field, _)| sent.get(field).is_none())
    .map(|(field, detail)| field_error(format!("/{field}"), detail))
    .collect();
    if missing.is_empty() {
        return Ok(());
    }
    Err(ApiError::validation(missing))
}

async fn write_settings(
    State(state): State<AppState>,
    guard: VantiosAdmin,
    body: Bytes,
) -> Result<Json<VantiosSettingsDto>, ApiError> {
    let dto: VantiosSettingsDto = parse_json(&body)?;
    require_cap_fields(&body)?;
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck_manage(&mut tx, actor).await?;
    let current = tx.ai_settings().await.map_err(|e| internal(&e))?;
    let next = validate_settings(&dto, &current)?;
    if current != next {
        tx.upsert_ai_settings(&next, Some(actor))
            .await
            .map_err(|e| internal(&e))?;
        let before = serde_json::to_value(settings_dto(&current)).unwrap_or(Value::Null);
        let after = serde_json::to_value(settings_dto(&next)).unwrap_or(Value::Null);
        audit(
            &mut tx,
            actor,
            "update",
            "settings",
            "vantios",
            Some(&before),
            &after,
        )
        .await?;
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(settings_dto(&next)))
}

// ---- Profile --------------------------------------------------------------------------------

fn tone_of(tone: &str) -> VantiosTone {
    match tone {
        "formal" => VantiosTone::Formal,
        "directo" => VantiosTone::Directo,
        _ => VantiosTone::Cercano,
    }
}

fn content_dto(c: &AiProfileContent) -> VantiosProfileContentDto {
    let app_addenda: BTreeMap<String, String> = c
        .app_addenda
        .as_object()
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect()
        })
        .unwrap_or_default();
    VantiosProfileContentDto {
        about: c.about.clone(),
        glossary: c.glossary.clone(),
        business_rules: c.business_rules.clone(),
        tone: tone_of(&c.tone),
        tone_note: c.tone_note.clone(),
        app_addenda,
        note: c.note.clone(),
    }
}

/// The limits of the table's CHECKs (2000 per text, 600 per addendum, 500 the note), Spanish.
fn validate_content(dto: &VantiosProfileContentDto) -> Result<AiProfileContent, ApiError> {
    let mut errors = Vec::new();
    for (pointer, text, max) in [
        ("/about", &dto.about, MAX_FIELD_CHARS),
        ("/glossary", &dto.glossary, MAX_FIELD_CHARS),
        ("/businessRules", &dto.business_rules, MAX_FIELD_CHARS),
        ("/toneNote", &dto.tone_note, MAX_FIELD_CHARS),
        ("/note", &dto.note, MAX_NOTE_CHARS),
    ] {
        let count = text.chars().count();
        if count > max {
            errors.push(field_error(pointer, too_long(max, count)));
        }
    }
    let mut addenda = serde_json::Map::new();
    for (slug, text) in &dto.app_addenda {
        if !valid_slug(slug) {
            errors.push(field_error(
                format!("/appAddenda/{slug}"),
                "La app debe ser un identificador en minúsculas (letras, números, - y _).",
            ));
            continue;
        }
        let count = text.chars().count();
        if count > MAX_ADDENDUM_CHARS {
            errors.push(field_error(
                format!("/appAddenda/{slug}"),
                too_long(MAX_ADDENDUM_CHARS, count),
            ));
            continue;
        }
        if !text.trim().is_empty() {
            addenda.insert(slug.clone(), Value::String(text.clone()));
        }
    }
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    Ok(AiProfileContent {
        about: dto.about.clone(),
        glossary: dto.glossary.clone(),
        business_rules: dto.business_rules.clone(),
        tone: match dto.tone {
            VantiosTone::Cercano => "cercano",
            VantiosTone::Formal => "formal",
            VantiosTone::Directo => "directo",
        }
        .into(),
        tone_note: dto.tone_note.clone(),
        app_addenda: Value::Object(addenda),
        note: dto.note.clone(),
    })
}

fn status_of(status: &str) -> VantiosProfileStatus {
    match status {
        "published" => VantiosProfileStatus::Published,
        "archived" => VantiosProfileStatus::Archived,
        _ => VantiosProfileStatus::Draft,
    }
}

fn version_number(version: i32) -> u32 {
    u32::try_from(version).unwrap_or(0)
}

fn version_dto(p: &AiProfile, names: &HashMap<Uuid, String>) -> VantiosProfileVersionDto {
    VantiosProfileVersionDto {
        id: p.id.to_string(),
        version: version_number(p.version),
        status: status_of(&p.status),
        content: content_dto(&p.content),
        created_at: p.created_at.to_rfc3339(),
        created_by: p.created_by.map(|u| u.to_string()),
        created_by_name: p.created_by.and_then(|u| names.get(&u).cloned()),
        published_at: p.published_at.map(|t| t.to_rfc3339()),
    }
}

async fn names_of(
    tx: &mut TenantTx,
    profiles: &[&AiProfile],
) -> Result<HashMap<Uuid, String>, ApiError> {
    let ids: Vec<Uuid> = profiles.iter().filter_map(|p| p.created_by).collect();
    tx.ai_user_names(&ids).await.map_err(|e| internal(&e))
}

fn content_json(c: &AiProfileContent) -> Value {
    serde_json::to_value(content_dto(c)).unwrap_or(Value::Null)
}

async fn read_profile(
    State(state): State<AppState>,
    guard: VantiosAdmin,
) -> Result<Json<VantiosProfileDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let published = tx.published_ai_profile().await.map_err(|e| internal(&e))?;
    let draft = tx.draft_ai_profile().await.map_err(|e| internal(&e))?;
    let shown: Vec<&AiProfile> = published.iter().chain(draft.iter()).collect();
    let names = names_of(&mut tx, &shown).await?;
    let tenant_name = tx.tenant_name().await.map_err(|e| internal(&e))?;
    Ok(Json(VantiosProfileDto {
        published: published.as_ref().map(|p| version_dto(p, &names)),
        draft: draft.as_ref().map(|p| version_dto(p, &names)),
        nucleo_version: NUCLEO_VERSION.to_string(),
        tenant_name,
        core_layers: core_layers_for_modules(&guard.principal.modules),
    }))
}

/// Creates the draft or rewrites it, in the caller's transaction. Returns the stored draft.
async fn save_draft(
    tx: &mut TenantTx,
    actor: Uuid,
    content: &AiProfileContent,
    action: &str,
    extra: Option<(&str, Value)>,
) -> Result<AiProfile, ApiError> {
    let current = tx.draft_ai_profile().await.map_err(|e| internal(&e))?;
    let before = current.as_ref().map(|d| content_json(&d.content));
    let draft = match current {
        Some(existing) => {
            if existing.content != *content {
                tx.update_ai_profile_draft(content)
                    .await
                    .map_err(|e| internal(&e))?;
            } else {
                // Nothing to write. A restore is still a decision somebody took on a version, so
                // it leaves a row marked `noop`; an unchanged PUT does not.
                if action == "restore" {
                    let mut after = json!({
                        "version": existing.version,
                        "content": content_json(content),
                        "noop": true,
                    });
                    if let (Some((key, value)), Some(map)) = (extra, after.as_object_mut()) {
                        map.insert(key.to_string(), value);
                    }
                    let current = content_json(&existing.content);
                    audit(
                        tx,
                        actor,
                        action,
                        "profile",
                        &existing.version.to_string(),
                        Some(&current),
                        &after,
                    )
                    .await?;
                }
                return Ok(existing);
            }
            tx.draft_ai_profile()
                .await
                .map_err(|e| internal(&e))?
                .ok_or_else(no_draft)?
        }
        None => tx
            .insert_ai_profile_draft(content, Some(actor))
            .await
            .map_err(|e| internal(&e))?,
    };
    let mut after = json!({ "version": draft.version, "content": content_json(content) });
    if let (Some((key, value)), Some(map)) = (extra, after.as_object_mut()) {
        map.insert(key.to_string(), value);
    }
    audit(
        tx,
        actor,
        action,
        "profile",
        &draft.version.to_string(),
        before.as_ref(),
        &after,
    )
    .await?;
    Ok(draft)
}

async fn write_draft(
    State(state): State<AppState>,
    guard: VantiosAdmin,
    body: Bytes,
) -> Result<(StatusCode, Json<VantiosProfileVersionDto>), ApiError> {
    let dto: VantiosProfileContentDto = parse_json(&body)?;
    let content = validate_content(&dto)?;
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck_manage(&mut tx, actor).await?;
    let existed = tx
        .draft_ai_profile()
        .await
        .map_err(|e| internal(&e))?
        .is_some();
    let draft = save_draft(&mut tx, actor, &content, "save_draft", None).await?;
    let names = names_of(&mut tx, &[&draft]).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    let status = if existed {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((status, Json(version_dto(&draft, &names))))
}

async fn publish(
    State(state): State<AppState>,
    guard: VantiosAdmin,
) -> Result<Json<VantiosPublishResultDto>, ApiError> {
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    // R1-001: the permission is read again inside this transaction, right before the write.
    recheck_manage(&mut tx, actor).await?;
    // Both rows come from the store call, read under the draft's lock: what the audit records is
    // what was replaced and what went live, whatever edited the draft before.
    let done = tx
        .publish_ai_profile_draft()
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::CONFLICT,
                "NO_DRAFT",
                "No hay un borrador para publicar.",
            )
        })?;
    let version = done.published.version;
    let before_json = done
        .replaced
        .as_ref()
        .map(|p| json!({ "version": p.version, "content": content_json(&p.content) }));
    let after = json!({
        "version": version,
        "content": content_json(&done.published.content),
    });
    audit(
        &mut tx,
        actor,
        "publish",
        "profile",
        &version.to_string(),
        before_json.as_ref(),
        &after,
    )
    .await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(VantiosPublishResultDto {
        version: version_number(version),
    }))
}

async fn list_versions(
    State(state): State<AppState>,
    guard: VantiosAdmin,
) -> Result<Json<Vec<VantiosProfileVersionSummaryDto>>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let versions = tx
        .list_ai_profile_versions()
        .await
        .map_err(|e| internal(&e))?;
    let all: Vec<&AiProfile> = versions.iter().collect();
    let names = names_of(&mut tx, &all).await?;
    Ok(Json(
        versions
            .iter()
            .map(|p| VantiosProfileVersionSummaryDto {
                version: version_number(p.version),
                status: status_of(&p.status),
                note: p.content.note.clone(),
                created_by: p.created_by.map(|u| u.to_string()),
                created_by_name: p.created_by.and_then(|u| names.get(&u).cloned()),
                created_at: p.created_at.to_rfc3339(),
                published_at: p.published_at.map(|t| t.to_rfc3339()),
            })
            .collect(),
    ))
}

async fn read_version(
    State(state): State<AppState>,
    guard: VantiosAdmin,
    Path(n): Path<i32>,
) -> Result<Json<VantiosProfileVersionDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let version = tx
        .ai_profile_version(n)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    let names = names_of(&mut tx, &[&version]).await?;
    Ok(Json(version_dto(&version, &names)))
}

async fn restore_version(
    State(state): State<AppState>,
    guard: VantiosAdmin,
    Path(n): Path<i32>,
) -> Result<Json<VantiosProfileVersionDto>, ApiError> {
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck_manage(&mut tx, actor).await?;
    let source = tx
        .ai_profile_version(n)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    if source.status == "draft" {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "ALREADY_DRAFT",
            "Esa versión ya es el borrador.",
        ));
    }
    let mut content = source.content.clone();
    content.note = format!("Restaurada desde la versión {n}");
    // Only the draft is written; the restored version stays exactly as it was.
    let draft = save_draft(
        &mut tx,
        actor,
        &content,
        "restore",
        Some(("restoredFrom", json!(n))),
    )
    .await?;
    let names = names_of(&mut tx, &[&draft]).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(version_dto(&draft, &names)))
}

async fn draft_diff(
    State(state): State<AppState>,
    guard: VantiosAdmin,
) -> Result<Json<VantiosProfileDiffDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let draft = tx
        .draft_ai_profile()
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(no_draft)?;
    let published = tx.published_ai_profile().await.map_err(|e| internal(&e))?;
    let fields = review::profile_diff(published.as_ref().map(|p| &p.content), &draft.content);
    Ok(Json(VantiosProfileDiffDto {
        published_version: published.as_ref().map(|p| version_number(p.version)),
        draft_version: version_number(draft.version),
        changed: fields.iter().any(|f| f.changed),
        fields,
    }))
}

async fn draft_review(
    State(state): State<AppState>,
    guard: VantiosAdmin,
) -> Result<Json<VantiosReviewDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let draft = tx
        .draft_ai_profile()
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(no_draft)?;
    Ok(Json(review::review(&draft.content)))
}

// ---- Usage ----------------------------------------------------------------------------------

fn cents(micro_usd: i64) -> i64 {
    let rounded = (i128::from(micro_usd) + MICRO_PER_CENT / 2) / MICRO_PER_CENT;
    i64::try_from(rounded).unwrap_or(i64::MAX)
}

/// Whole percent of the budget spent. A budget of 0 counts as fully spent once anything is.
fn percent_of(spent_micro_usd: i64, budget_cents: i64) -> u32 {
    let budget = i128::from(budget_cents) * MICRO_PER_CENT;
    if budget <= 0 {
        return if spent_micro_usd > 0 { 100 } else { 0 };
    }
    u32::try_from(i128::from(spent_micro_usd) * 100 / budget).unwrap_or(u32::MAX)
}

/// One person's month with the status against the per-person cap (S15).
fn user_usage(u: AiUsageByUser, cap_cents: Option<i64>) -> VantiosUsageUserDto {
    VantiosUsageUserDto {
        user_id: u.user_id.to_string(),
        name: u.name,
        tokens: u.tokens,
        cost_micro_usd: u.cost_micro_usd,
        cost_cents: cents(u.cost_micro_usd),
        unknown_cost_uses: u32::try_from(u.unknown_cost_uses).unwrap_or(u32::MAX),
        cap_cents: cap_cents.and_then(|c| i32::try_from(c).ok()),
        cap_percent: cap_cents.map(|c| percent_of(u.cost_micro_usd, c)),
        cap_reached: cap_cents
            .is_some_and(|c| i128::from(u.cost_micro_usd) >= i128::from(c) * MICRO_PER_CENT),
    }
}

/// The Spanish name of an app in the usage breakdown; an app this build does not know keeps its
/// own name, and no app is «Sin app».
fn app_usage_label(app: Option<&str>) -> String {
    match app {
        None => "Sin app".into(),
        Some("arconte") => "Arconte".into(),
        Some("sellium") => "Sellium".into(),
        Some("vantios") => "VantiOS".into(),
        Some(other) => other.into(),
    }
}

async fn read_usage(
    State(state): State<AppState>,
    guard: VantiosUsageViewer,
) -> Result<Json<VantiosUsageDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let settings = tx.ai_settings().await.map_err(|e| internal(&e))?;
    let spent = tx
        .ai_usage_month_to_date_micro_usd()
        .await
        .map_err(|e| internal(&e))?;
    let everyone = tx.ai_usage_by_user().await.map_err(|e| internal(&e))?;
    let sources = tx.ai_usage_by_source().await.map_err(|e| internal(&e))?;
    let by_day = tx.ai_usage_by_day().await.map_err(|e| internal(&e))?;
    let by_model = tx.ai_usage_by_model().await.map_err(|e| internal(&e))?;
    let by_app = tx.ai_usage_by_app().await.map_err(|e| internal(&e))?;
    let now = chrono::Utc::now();
    let (month_start, today, days_in_month) = buenos_aires_month_calendar(now);
    // A conversation figure: only for who may also see conversations.
    let cost_per_conversation = if guard
        .principal
        .require(ResourceType::Tool, TOOL_CONVERSATIONS, Action::Execute)
        .is_ok()
    {
        let (conversations, cost) = tx
            .ai_conversation_spend(
                vantegrate_core_store::vantios::month_start(now),
                next_month_start(now),
            )
            .await
            .map_err(|e| internal(&e))?;
        (conversations > 0).then(|| VantiosConversationCostDto {
            conversations: u32::try_from(conversations).unwrap_or(u32::MAX),
            cost_micro_usd: (cost + conversations / 2) / conversations,
        })
    } else {
        None
    };
    let users: Vec<VantiosUsageUserDto> = everyone
        .into_iter()
        .map(|u| user_usage(u, settings.user_monthly_cap_cents))
        .collect();
    let budget = settings.monthly_budget_cents;
    let percent = budget.map_or(0, |b| percent_of(spent, b));
    let warn_at = u8::try_from(settings.alert_threshold_pct).unwrap_or(100);
    Ok(Json(VantiosUsageDto {
        cost_per_conversation,
        month_to_date_micro_usd: spent,
        month_to_date_cents: cents(spent),
        budget_cents: budget,
        percent,
        warn_at_percent: warn_at,
        over_warning: budget.is_some() && percent >= u32::from(warn_at),
        top_users: users.iter().take(TOP_USERS).cloned().collect(),
        user_cap_cents: settings
            .user_monthly_cap_cents
            .and_then(|c| i32::try_from(c).ok()),
        users,
        by_source: sources
            .into_iter()
            .map(|s| VantiosUsageSourceDto {
                source: s.source,
                tokens: s.tokens,
                cost_micro_usd: s.cost_micro_usd,
                cost_cents: cents(s.cost_micro_usd),
            })
            .collect(),
        month_start,
        today,
        days_in_month,
        by_day: by_day
            .into_iter()
            .map(|d| VantiosUsageDayDto {
                day: d.day,
                cost_micro_usd: d.cost_micro_usd,
                cost_cents: cents(d.cost_micro_usd),
            })
            .collect(),
        by_model: by_model
            .into_iter()
            .map(|m| VantiosUsageModelDto {
                model: m.model,
                calls: m.calls,
                tokens_in: m.tokens_in,
                tokens_out: m.tokens_out,
                cost_micro_usd: m.cost_micro_usd,
                cost_cents: cents(m.cost_micro_usd),
                unknown_cost_uses: u32::try_from(m.unknown_cost_uses).unwrap_or(u32::MAX),
            })
            .collect(),
        by_app: by_app
            .into_iter()
            .map(|a| VantiosUsageAppDto {
                label: app_usage_label(a.app.as_deref()),
                app: a.app,
                cost_micro_usd: a.cost_micro_usd,
                cost_cents: cents(a.cost_micro_usd),
                uses: a.uses,
            })
            .collect(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use vantegrate_core_types::grants::parse_permission;

    fn caps(keys: &[&str]) -> CapabilitySet {
        CapabilitySet::from_grants(keys.iter().map(|k| parse_permission(k).unwrap()))
    }

    fn settings() -> VantiosSettingsDto {
        settings_dto(&AiSettings::default())
    }

    fn fallback() -> ModelList {
        ModelList::fallback(chrono::Utc::now())
    }

    fn validate(dto: &VantiosSettingsDto) -> Result<AiSettings, ApiError> {
        validate_settings(dto, &AiSettings::default())
    }

    fn pointers(err: &ApiError) -> Vec<&str> {
        err.errors.iter().map(|e| e.pointer.as_str()).collect()
    }

    #[test]
    fn the_default_settings_are_valid_and_round_trip() {
        let dto = settings();
        let back = validate(&dto).unwrap();
        assert_eq!(back, AiSettings::default());
        assert_eq!(settings_dto(&back), dto);
    }

    #[test]
    fn each_settings_limit_names_its_field_in_spanish() {
        let mut dto = settings();
        dto.display_name = "  ".into();
        dto.monthly_budget_cents = Some(-1);
        dto.warn_at_percent = 0;
        dto.retention_days = 45;
        dto.max_attachment_mb = 101;
        dto.max_voice_seconds = 601;
        let err = validate(&dto).unwrap_err();
        assert_eq!(err.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            pointers(&err),
            [
                "/displayName",
                "/monthlyBudgetCents",
                "/warnAtPercent",
                "/retentionDays",
                "/maxAttachmentMb",
                "/maxVoiceSeconds"
            ]
        );
        assert_eq!(
            err.errors[2].detail,
            "El aviso debe estar entre 1 % y 100 % del cupo."
        );
        dto.warn_at_percent = 101;
        assert!(pointers(&validate(&dto).unwrap_err()).contains(&"/warnAtPercent"));
    }

    #[test]
    fn suggested_questions_are_limited_to_four_per_app_of_120_characters() {
        let mut dto = settings();
        let q = |app: &str, text: &str| VantiosSuggestedQuestion {
            app_slug: app.into(),
            text: text.into(),
        };
        dto.suggested_questions = (0..4).map(|i| q("arconte", &format!("p{i}"))).collect();
        dto.suggested_questions.push(q("sellium", &"a".repeat(120)));
        let ok = validate(&dto).unwrap();
        assert_eq!(ok.suggested_questions["arconte"].len(), 4);
        dto.suggested_questions.push(q("arconte", "quinta"));
        dto.suggested_questions.push(q("sellium", &"a".repeat(121)));
        dto.suggested_questions.push(q("Mala App", "hola"));
        dto.suggested_questions.push(q("sellium", "  "));
        let err = validate(&dto).unwrap_err();
        assert_eq!(
            pointers(&err),
            [
                "/suggestedQuestions/5",
                "/suggestedQuestions/6/text",
                "/suggestedQuestions/7/appSlug",
                "/suggestedQuestions/8/text"
            ]
        );
    }

    #[test]
    fn profile_texts_are_limited_to_2000_and_addenda_to_600() {
        let mut content = content_dto(&AiProfileContent::default());
        assert!(validate_content(&content).is_ok());
        content.about = "a".repeat(2001);
        content.note = "n".repeat(501);
        content
            .app_addenda
            .insert("arconte".into(), "x".repeat(601));
        content
            .app_addenda
            .insert("sellium".into(), "x".repeat(600));
        content.app_addenda.insert("vacio".into(), "  ".into());
        let err = validate_content(&content).unwrap_err();
        assert_eq!(pointers(&err), ["/about", "/note", "/appAddenda/arconte"]);
        assert!(err.errors[0].detail.contains("2000"));
        content.about = "a".repeat(2000);
        content.note = String::new();
        content.app_addenda.remove("arconte");
        let ok = validate_content(&content).unwrap();
        assert!(
            ok.app_addenda.get("vacio").is_none(),
            "a blank addendum is not stored"
        );
        assert!(ok.app_addenda.get("sellium").is_some());
    }

    #[test]
    fn publishing_needs_setup_manage_in_the_capabilities_read_inside_the_transaction() {
        assert!(require_manage(&caps(&["setup:manage"])).is_ok());
        let err = require_manage(&caps(&["tool.vantios:execute"])).unwrap_err();
        assert_eq!(err.status, StatusCode::FORBIDDEN);
        assert_eq!(err.detail, "missing capability setup:manage");
        assert!(require_manage(&caps(&[])).is_err());
    }

    #[test]
    fn money_is_integer_cents_and_the_percent_is_whole() {
        assert_eq!(cents(0), 0);
        assert_eq!(cents(4_999), 0);
        assert_eq!(cents(5_000), 1);
        assert_eq!(cents(1_234_567), 123);
        assert_eq!(percent_of(2_500_000, 5000), 5);
        assert_eq!(percent_of(40_000_000, 5000), 80);
        assert_eq!(percent_of(60_000_000, 5000), 120);
        assert_eq!(percent_of(0, 0), 0);
        assert_eq!(percent_of(1, 0), 100);
    }

    fn models(standard: &str, light: &str) -> VantiosModelsSettingsDto {
        VantiosModelsSettingsDto {
            standard_model: standard.into(),
            light_model: light.into(),
        }
    }

    #[test]
    fn a_model_outside_the_list_is_refused_in_spanish_unless_it_is_the_one_already_saved() {
        let saved = AiSettings::default();
        let dto = models("vendor/otro-modelo", "openai/gpt-6-luna");
        let err = validate_models(
            &dto,
            &fallback(),
            (&saved.standard_model, &saved.light_model),
        )
        .unwrap_err();
        assert_eq!(pointers(&err), ["/standardModel"]);
        assert_eq!(
            err.errors[0].detail,
            "El modelo principal «vendor/otro-modelo» no está en la lista de modelos disponibles. Elegí uno de la lista."
        );
        // With OpenRouter's catalogue the message names it.
        let mut live = fallback();
        live.source = VantiosModelSource::Openrouter;
        let err =
            validate_models(&dto, &live, (&saved.standard_model, &saved.light_model)).unwrap_err();
        assert!(err.errors[0].detail.contains("catálogo de modelos"));
        // The same id already saved passes: a model that left the catalogue must not block the other.
        let saved = AiSettings {
            standard_model: "vendor/otro-modelo".into(),
            ..AiSettings::default()
        };
        assert_eq!(
            validate_models(&dto, &live, (&saved.standard_model, &saved.light_model))
                .unwrap()
                .0,
            "vendor/otro-modelo"
        );
        let blank = validate_models(
            &models(" ", &"x".repeat(201)),
            &live,
            (&saved.standard_model, &saved.light_model),
        )
        .unwrap_err();
        assert_eq!(pointers(&blank), ["/standardModel", "/lightModel"]);
        assert_eq!(
            blank.errors[1].detail,
            "El modelo de ahorro debe tener entre 1 y 200 caracteres."
        );
    }

    #[test]
    fn the_client_save_ignores_whatever_models_the_request_sends() {
        let saved = AiSettings::default();
        let mut dto = settings();
        dto.display_name = "Otro".into();
        dto.standard_model = "vendor/x".into();
        dto.light_model = "vendor/z".into();
        dto.deep_model = "vendor/y".into();
        let next = validate_settings(&dto, &saved).unwrap();
        assert_eq!(next.standard_model, saved.standard_model);
        assert_eq!(next.light_model, saved.light_model);
        assert_eq!(next.deep_model, saved.deep_model);
        assert_eq!(next.assistant_name, "Otro");
    }

    #[test]
    fn the_model_routes_need_the_models_grant_and_setup_manage_is_not_enough() {
        assert!(require_models(&caps(&["tool.vantios-models:execute"])).is_ok());
        let err = require_models(&caps(&["setup:manage", "tool.vantios:execute"])).unwrap_err();
        assert_eq!(err.status, StatusCode::FORBIDDEN);
        assert_eq!(err.detail, "missing capability tool.vantios-models:execute");
    }

    #[test]
    fn both_cap_fields_must_be_sent_even_when_they_are_null() {
        let err = require_cap_fields(br#"{"enabled":true}"#).unwrap_err();
        assert_eq!(
            pointers(&err),
            ["/monthlyBudgetCents", "/userMonthlyCapCents"]
        );
        let err = require_cap_fields(br#"{"monthlyBudgetCents":null}"#).unwrap_err();
        assert_eq!(pointers(&err), ["/userMonthlyCapCents"]);
        for cents in ["null", "0"] {
            let body = format!(r#"{{"monthlyBudgetCents":{cents},"userMonthlyCapCents":{cents}}}"#);
            assert!(require_cap_fields(body.as_bytes()).is_ok());
        }
    }

    #[test]
    fn the_cap_per_person_is_optional_and_never_negative() {
        let mut dto = settings();
        assert_eq!(dto.user_monthly_cap_cents, None);
        assert_eq!(validate(&dto).unwrap().user_monthly_cap_cents, None);
        dto.user_monthly_cap_cents = Some(2_500);
        let ok = validate(&dto).unwrap();
        assert_eq!(ok.user_monthly_cap_cents, Some(2_500));
        assert_eq!(settings_dto(&ok).user_monthly_cap_cents, Some(2_500));
        dto.user_monthly_cap_cents = Some(0);
        assert_eq!(validate(&dto).unwrap().user_monthly_cap_cents, Some(0));
        dto.user_monthly_cap_cents = Some(-1);
        let err = validate(&dto).unwrap_err();
        assert_eq!(pointers(&err), ["/userMonthlyCapCents"]);
        assert_eq!(
            err.errors[0].detail,
            "El tope mensual por persona no puede ser negativo."
        );
    }

    #[test]
    fn each_person_shows_their_status_against_the_cap() {
        let user = |cost| AiUsageByUser {
            user_id: Uuid::nil(),
            name: "Ana".into(),
            tokens: 10,
            cost_micro_usd: cost,
            unknown_cost_uses: 0,
        };
        let none = user_usage(user(9_999_999), None);
        assert_eq!(
            (none.cap_cents, none.cap_percent, none.cap_reached),
            (None, None, false)
        );
        // Cap of 100 cents = 1_000_000 micro-USD.
        let under = user_usage(user(250_000), Some(100));
        assert_eq!(
            (under.cap_cents, under.cap_percent, under.cap_reached),
            (Some(100), Some(25), false)
        );
        assert_eq!(under.cost_cents, 25);
        let at = user_usage(user(1_000_000), Some(100));
        assert_eq!((at.cap_percent, at.cap_reached), (Some(100), true));
        let over = user_usage(user(1_500_000), Some(100));
        assert_eq!((over.cap_percent, over.cap_reached), (Some(150), true));
    }
}
