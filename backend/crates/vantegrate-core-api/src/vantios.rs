//! VantiOS: the chat turn over the caller's data.
//!
//! `POST /api/v1/ai/threads/:id/runs` checks the tenant's settings and quota, stores the user
//! message and answers at once with an SSE stream (`x-run-id` header). A task owned by the run
//! drives the model turn ([`turn`]): `TOOL_CALL_START → TOOL_CALL_RESULT → TEXT_MESSAGE_DELTA… →
//! RUN_FINISHED` (or `RUN_ERROR`), each event written to the client and to `ai_run_events` with a
//! monotonic id. `GET .../runs/:run_id` with `Last-Event-ID` replays the later stored events and
//! inserts nothing. The client going away cancels the model stream; the run is still finalized.
//! Tools are the read-only catalog filtered by the caller's licences and capabilities.
//! The Setup side (settings, client profile, playground, usage) lives in [`admin`] and
//! [`playground`]; the caller's own history, preferences and suggestions in [`user`].

mod actions;
pub(crate) mod actions_catalog;
mod admin;
pub(crate) use admin::recheck_manage;
pub(crate) use run::seconds_until_next_month;
mod attachment_files;
pub mod attachments;
mod conversations;
mod described;
pub mod knowledge;
mod model_values;
pub(crate) mod models;
mod order_proposals;
mod playground;
pub(crate) mod pricing;
mod redact;
pub mod retention;
mod review;
mod run;
mod tools;
mod toolsets;
mod turn;
mod user;
mod visual_stats;
pub mod voice;
mod write_tools;

use std::convert::Infallible;
use std::time::{Duration, Instant};

use axum::Json;
use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::Value;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use uuid::Uuid;
use vantegrate_core_store::new_id;
use vantegrate_core_store::vantios_conversations::RunContextRow;
use vantegrate_core_types::chat::{TOOL_READ, TOOL_SUMMARIZE};
use vantegrate_core_types::grants::{Action, CapabilitySet, ResourceType, SETUP_KEY};
use vantegrate_core_types::modules::{ARCONTE, SELLIUM_CHAT, SELLIUM_ORDERS, VANTIOS};
use vantegrate_core_types::navigation::NavigationDto;
use vantegrate_core_types::vantios::{
    VantiosEvent, VantiosMessageDto, VantiosRole, VantiosRunContext, VantiosRunRequest,
    VantiosThreadDetailDto, VantiosThreadDto, VantiosToolTraceDto, VantiosVisualReportDto,
};

use crate::abuse_limit::VantiosAction;
use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::modules::{RequireModule, Vantios};
use crate::navigation::assemble_navigation;
use crate::permission_sets::{begin, internal};
use crate::vantios_prompt::{RuntimeContext, VantiosApp, licensed_app_labels, new_data_delimiter};
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use vantegrate_core_types::vantios::{
    TOOL_ARCONTE_READ, TOOL_CONSOLE_READ, TOOL_KNOWLEDGE, TOOL_RECORDS_READ, TOOL_SELLIUM_READ,
    TOOL_USERS_READ, TOOL_VANTIOS, TOOL_VISUAL_STATS,
};

const MAX_TEXT: usize = 8_000;
/// Longest a run may take, tools and model rounds included.
const RUN_DEADLINE: Duration = Duration::from_secs(150);
/// Events buffered between the run and a slow client.
const CLIENT_BUFFER: usize = 64;

/// Tools that change data. They are offered only with their write capability and never run in the
/// turn: they store a pending action that the owner confirms (`actions`).
const WRITE_TOOLS: &[&str] = &[
    "records.create",
    "records.update",
    "records.delete",
    "orders.transition",
    "arconte.approve_doc",
    "arconte.export_doc",
    "console.reply_thread",
    "console.assign_thread",
    "arconte.reprocess_doc",
    "arconte.export_docs",
    "arconte.edit_fields",
    "console.close_thread",
    "console.reopen_thread",
    "console.take_control",
    "console.return_control",
    "records.restore",
    "orders.confirm",
    "orders.cancel",
    "orders.rollback",
    "orders.ship",
    "orders.deliver",
    "users.create",
    "sellium.import",
];

/// Route guard of every `/api/v1/ai/*` endpoint: the tenant holds the `vantios` licence (403
/// `MODULE_NOT_LICENSED`) AND the user holds `tool.vantios:execute` (403 `FORBIDDEN`). It runs as
/// an extractor, so neither the body nor any data is touched before it passes.
pub struct VantiosUser {
    pub principal: Principal,
}

impl FromRequestParts<AppState> for VantiosUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let licensed = RequireModule::<Vantios>::from_request_parts(parts, state).await?;
        licensed
            .principal
            .require(ResourceType::Tool, TOOL_VANTIOS, Action::Execute)?;
        Ok(Self {
            principal: licensed.principal,
        })
    }
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/threads",
            post(create_thread)
                .get(user::list_threads)
                .delete(user::delete_history),
        )
        .route(
            "/threads/{id}",
            get(read_thread)
                .patch(user::rename_thread)
                .delete(user::delete_thread),
        )
        .route("/prefs", get(user::read_prefs).put(user::write_prefs))
        .route("/suggestions", get(user::suggestions))
        .route("/threads/{id}/attachments", post(attachments::upload))
        .route("/threads/{id}/voice", post(voice::transcribe))
        .route("/voice/config", get(voice::config))
        .route("/attachments/config", get(attachments::config))
        .route(
            "/attachments/{id}",
            get(attachments::download).delete(attachments::remove),
        )
        .route("/threads/{id}/runs", post(run))
        .route("/threads/{id}/runs/{run_id}", get(replay))
        .route(
            "/messages/{id}/feedback",
            axum::routing::put(conversations::put_feedback).delete(conversations::delete_feedback),
        )
        .route("/actions/pending", get(actions::list_pending))
        .route("/actions/{id}/confirm", post(actions::confirm))
        .route("/actions/{id}/reject", post(actions::reject))
        .route(
            "/visual-stats/query",
            post(visual_stats::query_visual_report),
        )
        .route(
            "/saved",
            get(visual_stats::list_saved).post(visual_stats::create_saved),
        )
        .route(
            "/saved/{id}",
            axum::routing::delete(visual_stats::delete_saved),
        )
        .route("/saved/{id}/refresh", post(visual_stats::refresh_saved))
}

/// Setup > VantiOS, mounted at `/api/v1/admin/vantios` (`setup:manage`, see [`admin`]).
pub fn admin_routes() -> Router<AppState> {
    admin::routes()
}

pub fn is_write_tool(name: &str) -> bool {
    WRITE_TOOLS.contains(&name)
}

/// Read tools this user may be offered. The `vantios` licence is the route's job.
pub fn phase1_catalog(modules: &[String], caps: &CapabilitySet) -> Vec<&'static str> {
    let has = |key: &str| modules.iter().any(|m| m == key);
    if !has(VANTIOS) {
        return Vec::new();
    }
    // Every group below needs its own `tool.vantios-<app>-read:execute` grant (S6) on top of the
    // capability of the screen; navigation stays open to whoever may use VantiOS.
    let granted = |key: &str| caps.allows(ResourceType::Tool, key, Action::Execute);
    let mut tools = vec!["nav.get_menu"];
    if granted(TOOL_RECORDS_READ) {
        tools.extend(["meta.describe_object", "records.list", "records.get"]);
    }
    // The Arconte routes also need the app visible (licence, `app.arconte:visible`, not hidden):
    // a tool the executor would refuse is never offered.
    let arconte_visible = caps.allows(ResourceType::App, "arconte", Action::Visible)
        && !caps.allows(ResourceType::App, "arconte", Action::Hidden);
    let arconte_read = granted(TOOL_ARCONTE_READ)
        && has(ARCONTE)
        && arconte_visible
        && caps.allows(ResourceType::Object, "arconte_documents", Action::Read);
    if arconte_read {
        tools.push("arconte.list_docs");
        tools.push("arconte.get_doc");
        tools.push("arconte.insights");
        tools.push("arconte.purchase_prices");
        tools.push("arconte.analyze");
    }
    // The panel's sections are null unless the caller could read that data elsewhere, so it is
    // offered only when at least one section would have figures.
    let chat_section =
        has(SELLIUM_CHAT) && caps.allows(ResourceType::Tool, TOOL_READ, Action::Execute);
    let orders_section =
        has(SELLIUM_ORDERS) && caps.allows(ResourceType::Object, "orders", Action::Read);
    let object_section = caps.allows(ResourceType::Object, "customers", Action::Read)
        || caps.allows(ResourceType::Object, "products", Action::Read);
    if granted(TOOL_SELLIUM_READ)
        && (has(SELLIUM_CHAT) || has(SELLIUM_ORDERS))
        && (chat_section || orders_section || object_section)
    {
        tools.push("sellium.panel");
    }
    let sellium_sales_read = granted(TOOL_SELLIUM_READ)
        && has(SELLIUM_ORDERS)
        && caps.allows(ResourceType::Object, "orders", Action::Read);
    if sellium_sales_read {
        tools.push("sellium.sales");
    }
    if granted(TOOL_CONSOLE_READ)
        && (has(SELLIUM_CHAT) || has(SELLIUM_ORDERS))
        && caps.allows(ResourceType::Tool, TOOL_READ, Action::Execute)
    {
        tools.push("console.read_panel");
    }
    if granted(TOOL_CONSOLE_READ)
        && (has(SELLIUM_CHAT) || has(ARCONTE))
        && caps.allows(ResourceType::Tool, TOOL_READ, Action::Execute)
    {
        if caps.allows(ResourceType::Tool, TOOL_SUMMARIZE, Action::Execute) {
            tools.push("console.summarize_thread");
        }
        tools.push("console.list_threads");
    }
    // The knowledge base needs its own grant (S1, rule 7 of AGENTS.md); the licence and the
    // `vantios` route guard are already required.
    if granted(TOOL_KNOWLEDGE) {
        tools.push("kb.search");
    }
    if granted(TOOL_VISUAL_STATS) && (arconte_read || sellium_sales_read) {
        tools.push("ui.render_stats");
    }
    if granted(TOOL_USERS_READ) && caps.allows(ResourceType::Setup, SETUP_KEY, Action::Manage) {
        tools.push("users.list");
        tools.push("users.get");
    }
    tools.retain(|name| !is_write_tool(name));
    tools
}

/// Everything this caller may be offered: the read tools and the write tools (which only propose)
/// whose action grant `tool.vantios-*` the caller holds (assigned in Permission sets, S13) AND the
/// capability of the screen's REST route. The executors ask this same question again.
pub fn catalog(principal: &Principal) -> Vec<&'static str> {
    let mut tools = phase1_catalog(&principal.modules, &principal.capabilities);
    if tools.is_empty() {
        return tools;
    }
    for key in write_tools::WRITE_KEYS {
        if actions::write_allowed(principal, key).is_ok() {
            tools.push(key);
        }
    }
    tools
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedChip {
    pub app: String,
    pub tab: String,
    pub app_label: String,
    pub tab_label: String,
    pub component_key: Option<String>,
    pub object_api_name: Option<String>,
    pub record_id: Option<Uuid>,
}

/// `None` when the tab or component key is not in this user's navigation. The turn continues
/// without a chip.
pub fn resolve_chip(
    nav: &NavigationDto,
    app: &str,
    tab: &str,
    component_key: Option<&str>,
    record_id: Option<Uuid>,
) -> Option<ResolvedChip> {
    let app_dto = nav.apps.iter().find(|a| a.slug == app)?;
    let tab_dto = app_dto.tabs.iter().find(|t| t.slug == tab)?;
    if let Some(sent) = component_key.filter(|s| !s.is_empty()) {
        match tab_dto.component_key.as_deref() {
            Some(found) if found == sent => {}
            _ => return None,
        }
    }
    Some(ResolvedChip {
        app: app_dto.slug.clone(),
        tab: tab_dto.slug.clone(),
        app_label: app_dto.label.clone(),
        tab_label: tab_dto.label.clone(),
        component_key: tab_dto.component_key.clone(),
        object_api_name: tab_dto.object_api_name.clone(),
        record_id,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct SseEvent {
    pub seq: i32,
    pub event: String,
    pub data: Value,
}

impl SseEvent {
    /// Splits the typed event into the `event:` name and the `data:` payload of the stream.
    fn from_typed(seq: i32, event: &VantiosEvent) -> Self {
        let mut value = serde_json::to_value(event).unwrap_or(Value::Null);
        let name = value
            .get("event")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let data = value
            .get_mut("data")
            .map(Value::take)
            .unwrap_or(Value::Null);
        SseEvent {
            seq,
            event: name,
            data,
        }
    }
}

pub fn encode_sse(events: &[SseEvent]) -> String {
    let mut out = String::new();
    for event in events {
        out.push_str(&format!(
            "id: {}\nevent: {}\ndata: {}\n\n",
            event.seq, event.event, event.data
        ));
    }
    out
}

async fn create_thread(
    State(state): State<AppState>,
    guard: VantiosUser,
) -> Result<impl IntoResponse, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let id = tx
        .insert_ai_thread(guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    let now = chrono::Utc::now().to_rfc3339();
    let thread = VantiosThreadDto {
        id: id.to_string(),
        title: None,
        app_slug: None,
        created_at: now.clone(),
        updated_at: now,
    };
    Ok((StatusCode::CREATED, Json(thread)))
}

async fn read_thread(
    State(state): State<AppState>,
    guard: VantiosUser,
    Path(id): Path<Uuid>,
) -> Result<Json<VantiosThreadDetailDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let thread = tx
        .find_ai_thread(id, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    let messages = tx
        .list_ai_messages(thread.id)
        .await
        .map_err(|e| internal(&e))?;
    let marks = tx
        .list_ai_feedback_of(thread.id, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    let files = tx
        .list_ai_attachments_of_thread(thread.id)
        .await
        .map_err(|e| internal(&e))?;
    let messages: Vec<VantiosMessageDto> = messages
        .into_iter()
        .filter_map(|m| {
            let role = match m.role.as_str() {
                "user" => VantiosRole::User,
                "assistant" => VantiosRole::Assistant,
                "tool" => VantiosRole::Tool,
                _ => return None,
            };
            Some(VantiosMessageDto {
                id: m.id.to_string(),
                role,
                content: m.content,
                tool_trace: stored_trace(m.id, m.tool_trace),
                created_at: m.created_at.to_rfc3339(),
                feedback: marks
                    .iter()
                    .find(|f| f.message_id == m.id)
                    .and_then(conversations::feedback_dto),
                attachments: Some(
                    files
                        .iter()
                        .filter(|f| f.message_id == Some(m.id))
                        .map(attachments::dto)
                        .collect::<Vec<_>>(),
                )
                .filter(|list| !list.is_empty()),
                voice_seconds: m.voice_seconds.and_then(|s| u32::try_from(s).ok()),
                visual_reports: stored_reports(m.id, m.visual_reports),
            })
        })
        .collect();
    Ok(Json(VantiosThreadDetailDto {
        id: thread.id.to_string(),
        title: thread.title,
        app_slug: thread.app_slug,
        created_at: thread.created_at.to_rfc3339(),
        updated_at: thread.updated_at.to_rfc3339(),
        messages,
    }))
}

/// The tool trace of a stored message. A value that does not parse is logged (ids only, never
/// content) and shown as empty: the message itself is still readable.
fn stored_trace(message_id: Uuid, stored: Value) -> Vec<VantiosToolTraceDto> {
    match serde_json::from_value(stored) {
        Ok(trace) => trace,
        Err(_) => {
            tracing::warn!(%message_id, "vantios: stored tool_trace is invalid, returned empty");
            Vec::new()
        }
    }
}

fn stored_reports(message_id: Uuid, stored: Value) -> Option<Vec<VantiosVisualReportDto>> {
    match serde_json::from_value::<Vec<VantiosVisualReportDto>>(stored) {
        Ok(list) if !list.is_empty() => Some(list),
        Ok(_) => None,
        Err(_) => {
            tracing::warn!(%message_id, "vantios: stored visual_reports is invalid, returned none");
            None
        }
    }
}

async fn run(
    State(state): State<AppState>,
    guard: VantiosUser,
    Path(id): Path<Uuid>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let started = Instant::now();
    let req: VantiosRunRequest = parse_json(&body)?;
    let text = req.text.trim().to_string();
    // Files alone are a message (S9); a voice note always has its transcript.
    let files_only = text.is_empty()
        && req.voice_seconds.is_none()
        && req
            .attachment_ids
            .as_ref()
            .is_some_and(|ids| !ids.is_empty());
    if (text.is_empty() && !files_only) || text.chars().count() > MAX_TEXT {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "VALIDATION_ERROR",
            "El mensaje está vacío o es demasiado largo",
        ));
    }
    let principal = guard.principal;
    let attachment_ids = attachments::parse_ids(req.attachment_ids.as_deref())?;
    // Spreadsheets take a reading turn, so they are read before the transaction opens.
    let outlines = attachments::outlines(&state, &principal, id, &attachment_ids).await?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let thread = tx
        .find_ai_thread(id, principal.user.id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    let settings = tx.ai_settings().await.map_err(|e| internal(&e))?;
    // A voice note needs the grant and the tenant setting again at send time, and a duration the
    // setting allows. Its text is the transcript of `POST /threads/:id/voice`.
    let voice_seconds = match req.voice_seconds {
        None => None,
        Some(seconds) => {
            voice::ensure_allowed(&principal, settings.voice_enabled)?;
            Some(voice::check_seconds(seconds, settings.max_voice_seconds)?)
        }
    };
    let spent = tx
        .ai_usage_month_to_date_micro_usd()
        .await
        .map_err(|e| internal(&e))?;
    let user_spent = tx
        .ai_usage_month_to_date_micro_usd_for_user(principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    // The app of the run decides which models answer (S13): the chip's app, else the app the
    // person's modules point to. The navigation is read here, before the model is chosen.
    let rows = tx.navigation_rows().await.map_err(|e| internal(&e))?;
    let nav = assemble_navigation(&rows, &principal);
    let chip = req.context.as_ref().and_then(|c: &VantiosRunContext| {
        let record_id = c.record_id.as_deref().and_then(|s| Uuid::parse_str(s).ok());
        resolve_chip(&nav, &c.app, &c.tab, c.component_key.as_deref(), record_id)
    });
    let spend_app = chip.as_ref().and_then(|c| VantiosApp::from_slug(&c.app));
    let app = spend_app.unwrap_or(if principal.modules.iter().any(|m| m == ARCONTE) {
        VantiosApp::Arconte
    } else {
        VantiosApp::Sellium
    });
    let app_models = tx
        .ai_app_models(app.slug())
        .await
        .map_err(|e| internal(&e))?;
    let choice = run::choose_app_model(&settings, app_models.as_ref(), spent, user_spent)
        .map_err(|gate| run::gate_error(gate, chrono::Utc::now()))?;
    // Inside Arconte or Sellium the app's own cap counts too; outside, the one of `vantios`.
    crate::ai_usage::ensure_open(&mut tx, spend_app.map_or("vantios", |a| a.slug())).await?;
    state.abuse_limiter.vantios(
        VantiosAction::Run,
        principal.tenant.id(),
        principal.user.id,
        Instant::now(),
    )?;
    let run_id = new_id();
    let mut store = run::DbRunStore {
        state: state.clone(),
        tenant: principal.tenant.clone(),
        thread_id: thread.id,
        run_id,
        user_id: principal.user.id,
        app: spend_app,
    };
    // The tenant's own OpenRouter key when it has one, else the platform's (S12).
    let openrouter = crate::external_credentials::openrouter_for(&state, &mut tx).await?;
    let Some(provider) = openrouter.llm_provider() else {
        // Nothing to ask: the person gets the reason as the run's only event, replayable.
        drop(tx);
        let event = SseEvent::from_typed(1, &turn::not_configured_event());
        turn::RunStore::persist_events(&mut store, std::slice::from_ref(&event))
            .await
            .map_err(|_| ApiError::internal(&std::io::Error::other("run event not stored")))?;
        return Ok(sse_response(&[event], run_id));
    };

    // Files of this message: the grant and the setting are asked again at send time, the files
    // must be the caller's own pending ones, and the chosen model must be able to see images.
    // Their bytes are read now so a failure is told to the person before anything is stored.
    let delimiter = new_data_delimiter();
    let loaded = if attachment_ids.is_empty() {
        Vec::new()
    } else {
        attachments::ensure_allowed(&principal, settings.attachments_enabled)?;
        let rows = tx
            .find_pending_ai_attachments(thread.id, principal.user.id, &attachment_ids)
            .await
            .map_err(|e| internal(&e))?;
        if rows.len() != attachment_ids.len() {
            return Err(attachments::not_available());
        }
        let loaded = attachments::load(&state, &principal, rows).await?;
        if attachments::has_images(&loaded) && !models::accepts_images(&state, &choice.model).await
        {
            return Err(attachments::model_without_images());
        }
        loaded
    };
    let user_message = attachments::user_message(text.clone(), &loaded, &outlines, &delimiter)?;

    let profile = tx.published_ai_profile().await.map_err(|e| internal(&e))?;
    let role_label = tx
        .ai_role_label(principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    let mut past = tx
        .list_ai_messages(thread.id)
        .await
        .map_err(|e| internal(&e))?;
    let earlier_files = tx
        .list_ai_attachments_of_thread(thread.id)
        .await
        .map_err(|e| internal(&e))?;
    attachments::note_earlier_files(&mut past, &earlier_files, &delimiter);
    let message_row = match voice_seconds {
        Some(seconds) => tx.insert_ai_voice_message(thread.id, &text, seconds).await,
        None => {
            tx.insert_ai_message(thread.id, "user", &text, &serde_json::json!([]))
                .await
        }
    }
    .map_err(|e| internal(&e))?;
    if !attachment_ids.is_empty() {
        let linked = tx
            .link_ai_attachments(message_row, thread.id, principal.user.id, &attachment_ids)
            .await
            .map_err(|e| internal(&e))?;
        if usize::try_from(linked).ok() != Some(attachment_ids.len()) {
            // Another request took a file first (the same file sent twice): nothing is stored.
            return Err(attachments::not_available());
        }
    }
    // Where the person was and which prompt layers this run uses: what an administrator needs to
    // diagnose the turn later (S27, S30).
    let stored = tx
        .try_insert_ai_run_context(
            run_id,
            thread.id,
            &RunContextRow {
                run_id,
                app_label: chip.as_ref().map(|c| c.app_label.clone()),
                tab_label: chip.as_ref().map(|c| c.tab_label.clone()),
                record_id: chip
                    .as_ref()
                    .and_then(|c| c.record_id)
                    .map(|r| r.to_string()),
                core_version: crate::vantios_prompt::NUCLEO_VERSION.to_string(),
                profile_version: profile.as_ref().map(|p| p.version),
            },
        )
        .await
        .map_err(|e| internal(&e))?;
    if !stored {
        tracing::warn!(
            thread_id = %thread.id,
            run_id = %run_id,
            "vantios: run context not stored"
        );
    }
    let title: String = if text.is_empty() {
        // Files only: the first file's name names the conversation.
        loaded
            .first()
            .map(|f| f.row.file_name.chars().take(80).collect())
            .unwrap_or_default()
    } else {
        text.chars().take(80).collect()
    };
    tx.touch_ai_thread(thread.id, &title, chip.as_ref().map(|c| c.app.as_str()))
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;

    let runtime = RuntimeContext {
        user_display_name: principal.user.display_name.clone(),
        role_label: role_label.unwrap_or_else(|| "Sin rol".into()),
        app_label: chip
            .as_ref()
            .map_or_else(|| "VantegrateOS".into(), |c| c.app_label.clone()),
        tab_label: chip.as_ref().map(|c| c.tab_label.clone()),
        record_id: chip
            .as_ref()
            .and_then(|c| c.record_id)
            .map(|r| r.to_string()),
        now: chrono::Utc::now(),
        licensed_apps: licensed_app_labels(&principal.modules, |slug| {
            crate::navigation::app_visible(&principal, slug)
        }),
    };
    let mut messages = run::system_messages(profile.as_ref(), app, &runtime);
    messages.extend(run::history_window(&past));
    messages.push(user_message);

    let catalog = catalog(&principal);
    let plan = toolsets::ToolPlan::build(&catalog, chip.as_ref().map(|c| c.app.as_str()));
    let price = models::price_for(&state, &choice.model).await;
    let input = turn::RunInput {
        message_id: new_id(),
        model: choice.model,
        price,
        messages,
        tools: plan.initial_defs,
        catalog: plan.authorized_catalog,
        started,
        deadline: started + RUN_DEADLINE,
    };
    let mut executor = tools::DbTools {
        state,
        principal,
        nav,
        chip,
        delimiter,
        thread_id: thread.id,
        deferred_toolsets: plan.deferred,
    };
    let (client_tx, client_rx) = mpsc::channel::<Result<Bytes, Infallible>>(CLIENT_BUFFER);
    // The run owns its task: it ends when the turn does (answer, error, deadline or the client
    // dropping the stream). It is never awaited by the request, so a disconnect cannot skip the
    // finalization.
    tokio::spawn(async move {
        turn::drive(&provider, &mut executor, store, client_tx, input).await;
    });
    Ok(live_response(client_rx, run_id))
}

async fn replay(
    State(state): State<AppState>,
    guard: VantiosUser,
    Path((id, run_id)): Path<(Uuid, Uuid)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let after = headers
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<i32>().ok())
        .unwrap_or(0);
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let thread = tx
        .find_ai_thread(id, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    let stored = tx
        .ai_run_events_after(thread.id, run_id, after)
        .await
        .map_err(|e| internal(&e))?;
    let events: Vec<SseEvent> = stored
        .into_iter()
        .map(|e| SseEvent {
            seq: e.seq,
            event: e.event,
            data: e.payload,
        })
        .collect();
    Ok(sse_response(&events, run_id))
}

fn stream_headers(response: &mut Response, run_id: Uuid) {
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static("text/event-stream"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    // Proxies in front of the API must not hold the stream back.
    headers.insert("x-accel-buffering", header::HeaderValue::from_static("no"));
    if let Ok(value) = header::HeaderValue::from_str(&run_id.to_string()) {
        headers.insert("x-run-id", value);
    }
}

/// A finished list of events (replay).
fn sse_response(events: &[SseEvent], run_id: Uuid) -> Response {
    let mut response = Response::new(Body::from(encode_sse(events)));
    stream_headers(&mut response, run_id);
    response
}

/// The live stream of a run: the body ends when the run drops its sender.
fn live_response(rx: mpsc::Receiver<Result<Bytes, Infallible>>, run_id: Uuid) -> Response {
    let mut response = Response::new(Body::from_stream(ReceiverStream::new(rx)));
    stream_headers(&mut response, run_id);
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::field_allowed;
    use serde_json::json;
    use vantegrate_core_types::grants::parse_permission;
    use vantegrate_core_types::navigation::{NavAppDto, NavTabDto};

    fn caps(keys: &[&str]) -> CapabilitySet {
        CapabilitySet::from_grants(keys.iter().map(|k| parse_permission(k).unwrap()))
    }

    fn nav() -> NavigationDto {
        NavigationDto {
            apps: vec![NavAppDto {
                slug: "arconte".into(),
                label: "Arconte".into(),
                icon: None,
                sort_order: 0,
                tabs: vec![NavTabDto {
                    slug: "process".into(),
                    label: "Procesar".into(),
                    icon: None,
                    component_key: Some("ArconteProcessPage".into()),
                    object_api_name: None,
                    config: json!({}),
                    sort_order: 0,
                    default_on: true,
                }],
            }],
        }
    }

    #[test]
    fn the_catalog_hides_arconte_without_the_read_grant_and_never_offers_writes() {
        let modules = vec!["vantios".into(), "arconte".into(), "sellium-chat".into()];
        let unlicensed = phase1_catalog(
            &["arconte".into(), "sellium-chat".into()],
            &caps(&["arconte_documents:read"]),
        );
        assert!(unlicensed.is_empty());
        let without = phase1_catalog(&modules, &caps(&[]));
        assert!(!without.contains(&"console.read_panel"));
        let panel = phase1_catalog(
            &["vantios".into(), "sellium-chat".into()],
            &caps(&[
                "tool.chat-console-read:execute",
                "tool.vantios-console-read:execute",
            ]),
        );
        assert!(panel.contains(&"console.read_panel"));
        assert!(!without.iter().any(|t| t.starts_with("arconte.")));
        assert!(!without.iter().any(|t| is_write_tool(t)));
        let with = phase1_catalog(
            &modules,
            &caps(&[
                "app.arconte:visible",
                "arconte_documents:read",
                "tool.vantios-arconte-read:execute",
            ]),
        );
        // The Arconte routes need the app visible too: the read grant alone, or a hidden app,
        // offers nothing the executor would then refuse.
        for only_read in [
            caps(&["arconte_documents:read"]),
            caps(&[
                "app.arconte:visible",
                "app.arconte:hidden",
                "arconte_documents:read",
            ]),
        ] {
            let offered = phase1_catalog(&modules, &only_read);
            assert!(
                !offered.iter().any(|t| t.starts_with("arconte.")),
                "{offered:?}"
            );
        }
        assert!(with.contains(&"arconte.list_docs"));
        assert!(with.contains(&"arconte.get_doc"));
        assert!(with.contains(&"arconte.insights"));
        assert!(with.contains(&"arconte.purchase_prices"));
        assert!(with.contains(&"arconte.analyze"));
        assert!(!without.contains(&"arconte.insights"));
        assert!(!without.contains(&"arconte.purchase_prices"));
        assert!(!without.contains(&"arconte.analyze"));
        assert!(!with.contains(&"arconte.approve_doc"));
        assert!(!with.contains(&"arconte.export_doc"));
        assert!(is_write_tool("records.create"));
        assert!(is_write_tool("console.reply_thread"));
    }

    const READ_GROUPS: [(&str, &[&str]); 4] = [
        (
            "tool.vantios-arconte-read:execute",
            &[
                "arconte.list_docs",
                "arconte.get_doc",
                "arconte.insights",
                "arconte.purchase_prices",
                "arconte.analyze",
            ],
        ),
        (
            "tool.vantios-sellium-read:execute",
            &["sellium.panel", "sellium.sales"],
        ),
        (
            "tool.vantios-console-read:execute",
            &[
                "console.read_panel",
                "console.summarize_thread",
                "console.list_threads",
            ],
        ),
        (
            "tool.vantios-records-read:execute",
            &["records.list", "records.get", "meta.describe_object"],
        ),
    ];

    /// Everything the screens would allow: licences plus the capability of each screen.
    fn all_modules() -> Vec<String> {
        ["vantios", "arconte", "sellium-chat", "sellium-orders"]
            .iter()
            .map(|m| (*m).to_string())
            .collect()
    }

    fn screen_caps() -> Vec<&'static str> {
        vec![
            "app.arconte:visible",
            "arconte_documents:read",
            "tool.chat-console-read:execute",
            "tool.chat-console-summarize:execute",
            "orders:read",
        ]
    }

    #[test]
    fn each_read_group_is_offered_only_with_its_own_grant_and_the_screen_capability() {
        let modules = all_modules();
        let screen = screen_caps();
        for (grant, tools) in READ_GROUPS {
            // Grant + capability: the whole group is offered.
            let mut both = screen.clone();
            both.push(grant);
            let offered = phase1_catalog(&modules, &caps(&both));
            for tool in tools {
                assert!(offered.contains(tool), "{grant} + capability offers {tool}");
            }
            // Capability without the grant: none of the group, but the other groups stay.
            let offered = phase1_catalog(&modules, &caps(&screen));
            for tool in tools {
                assert!(!offered.contains(tool), "no grant must hide {tool}");
            }
            // The other three grants and the chat grant do not stand in for it.
            let mut others: Vec<&str> = READ_GROUPS
                .iter()
                .map(|(g, _)| *g)
                .filter(|g| *g != grant)
                .collect();
            others.extend(screen.iter().copied());
            others.push("tool.vantios:execute");
            let offered = phase1_catalog(&modules, &caps(&others));
            for tool in tools {
                assert!(
                    !offered.contains(tool),
                    "another grant must not offer {tool}"
                );
            }
        }
    }

    #[test]
    fn a_read_grant_without_the_screen_capability_offers_nothing_of_that_screen() {
        let modules = all_modules();
        let grants: Vec<&str> = READ_GROUPS.iter().map(|(g, _)| *g).collect();
        let offered = phase1_catalog(&modules, &caps(&grants));
        for hidden in [
            "arconte.list_docs",
            "arconte.get_doc",
            "arconte.insights",
            "arconte.purchase_prices",
            "arconte.analyze",
            "sellium.panel",
            "sellium.sales",
            "console.read_panel",
            "console.summarize_thread",
            "console.list_threads",
        ] {
            assert!(
                !offered.contains(&hidden),
                "{hidden} needs the capability too"
            );
        }
        // The records group has no screen capability in the catalog (the executor checks the
        // object per call), so its grant alone offers it.
        for tool in ["records.list", "records.get", "meta.describe_object"] {
            assert!(offered.contains(&tool), "{tool}");
        }
    }

    #[test]
    fn a_thread_is_brought_to_summarize_only_with_the_summarize_grant() {
        let mut held = vec![
            "tool.vantios-console-read:execute",
            "tool.chat-console-read:execute",
        ];
        let without = phase1_catalog(&all_modules(), &caps(&held));
        assert!(without.contains(&"console.list_threads"));
        assert!(!without.contains(&"console.summarize_thread"));
        held.push("tool.chat-console-summarize:execute");
        let with = phase1_catalog(&all_modules(), &caps(&held));
        assert!(with.contains(&"console.summarize_thread"));
    }

    #[test]
    fn navigation_and_knowledge_do_not_depend_on_the_read_grants() {
        let modules = vec!["vantios".to_string()];
        let offered = phase1_catalog(&modules, &caps(&[]));
        assert_eq!(offered, vec!["nav.get_menu"]);
        let kb = phase1_catalog(&modules, &caps(&["tool.vantios-knowledge:execute"]));
        assert_eq!(kb, vec!["nav.get_menu", "kb.search"]);
        // Without the licence nothing is offered, read grants or not.
        let grants: Vec<&str> = READ_GROUPS.iter().map(|(g, _)| *g).collect();
        assert!(phase1_catalog(&[], &caps(&grants)).is_empty());
    }

    #[test]
    fn kb_search_is_offered_only_with_the_knowledge_grant_and_the_licence() {
        let modules = vec!["vantios".to_string()];
        let with = phase1_catalog(&modules, &caps(&["tool.vantios-knowledge:execute"]));
        assert!(with.contains(&"kb.search"));
        // The chat grant alone, or another vantios grant, does not offer it.
        for other in [
            caps(&[]),
            caps(&["tool.vantios:execute"]),
            caps(&["tool.vantios-conversations:execute"]),
        ] {
            assert!(!phase1_catalog(&modules, &other).contains(&"kb.search"));
        }
        // Without the vantios licence nothing is offered, grant or not.
        let unlicensed = phase1_catalog(&[], &caps(&["tool.vantios-knowledge:execute"]));
        assert!(unlicensed.is_empty());
        assert!(!is_write_tool("kb.search"));
    }

    #[test]
    fn visual_stats_requires_its_own_grant_and_at_least_one_readable_source() {
        let arconte = vec!["vantios".to_string(), "arconte".to_string()];
        let both = caps(&[
            "tool.vantios-visual-stats:execute",
            "tool.vantios-arconte-read:execute",
            "app.arconte:visible",
            "arconte_documents:read",
        ]);
        assert!(phase1_catalog(&arconte, &both).contains(&"ui.render_stats"));

        // Without visual-stats grant, it is never offered even with Arconte read.
        let no_visual = caps(&[
            "tool.vantios-arconte-read:execute",
            "app.arconte:visible",
            "arconte_documents:read",
        ]);
        assert!(!phase1_catalog(&arconte, &no_visual).contains(&"ui.render_stats"));

        // Visual-stats grant alone without readable data source offers nothing.
        let only_visual = caps(&["tool.vantios-visual-stats:execute"]);
        assert!(!phase1_catalog(&arconte, &only_visual).contains(&"ui.render_stats"));
    }

    #[test]
    fn users_read_tools_require_both_users_read_grant_and_setup_manage() {
        let modules = vec!["vantios".to_string()];
        let both = caps(&["tool.vantios-users-read:execute", "setup:manage"]);
        let offered = phase1_catalog(&modules, &both);
        assert!(offered.contains(&"users.list"));
        assert!(offered.contains(&"users.get"));

        let grant_only = phase1_catalog(&modules, &caps(&["tool.vantios-users-read:execute"]));
        assert!(!grant_only.contains(&"users.list"));
        assert!(!grant_only.contains(&"users.get"));

        let setup_only = phase1_catalog(&modules, &caps(&["setup:manage"]));
        assert!(!setup_only.contains(&"users.list"));
        assert!(!setup_only.contains(&"users.get"));
    }

    #[test]
    fn sellium_statistics_follow_the_licence_and_the_orders_read_grant() {
        let chat = vec!["vantios".to_string(), "sellium-chat".to_string()];
        let orders = vec!["vantios".to_string(), "sellium-orders".to_string()];
        let read = caps(&["orders:read", "tool.vantios-sellium-read:execute"]);
        assert!(!phase1_catalog(&chat, &caps(&[])).contains(&"sellium.panel"));
        let panel_chat = phase1_catalog(
            &chat,
            &caps(&[
                "tool.chat-console-read:execute",
                "tool.vantios-sellium-read:execute",
            ]),
        );
        assert!(panel_chat.contains(&"sellium.panel"));
        assert!(!panel_chat.contains(&"sellium.sales"));
        // Chat licence alone never offers sales, even with the grant.
        assert!(!phase1_catalog(&chat, &read).contains(&"sellium.sales"));
        assert!(!phase1_catalog(&orders, &caps(&[])).contains(&"sellium.sales"));
        assert!(phase1_catalog(&orders, &read).contains(&"sellium.sales"));
        let none = vec!["vantios".to_string(), "arconte".to_string()];
        let without = phase1_catalog(&none, &read);
        assert!(!without.contains(&"sellium.panel") && !without.contains(&"sellium.sales"));
    }

    #[test]
    fn a_tab_or_component_key_outside_the_navigation_drops_the_chip() {
        let visible = resolve_chip(
            &nav(),
            "arconte",
            "process",
            Some("ArconteProcessPage"),
            None,
        );
        assert_eq!(visible.unwrap().tab_label, "Procesar");
        assert!(resolve_chip(&nav(), "arconte", "estadisticas", None, None).is_none());
        assert!(resolve_chip(&nav(), "arconte", "process", Some("OtraPagina"), None).is_none());
    }

    #[test]
    fn stored_events_encode_as_the_sse_the_client_parses() {
        let events = [
            SseEvent::from_typed(
                1,
                &VantiosEvent::TextMessageDelta {
                    message_id: "m".into(),
                    delta: "Hola".into(),
                },
            ),
            SseEvent::from_typed(
                2,
                &VantiosEvent::RunError {
                    code: "cancelled".into(),
                    message: "x".into(),
                    retryable: false,
                },
            ),
        ];
        assert_eq!(
            encode_sse(&events),
            "id: 1\nevent: TEXT_MESSAGE_DELTA\ndata: {\"delta\":\"Hola\",\"message_id\":\"m\"}\n\n\
             id: 2\nevent: RUN_ERROR\ndata: {\"code\":\"cancelled\",\"message\":\"x\",\"retryable\":false}\n\n"
        );
    }

    #[test]
    fn an_invalid_stored_trace_reads_as_empty_without_failing_the_message() {
        let id = Uuid::now_v7();
        assert!(stored_trace(id, json!({"not": "a list"})).is_empty());
        assert!(stored_trace(id, json!([{"tool": 3}])).is_empty());
        let ok = json!([{"callId":"tc_01","tool":"nav.get_menu","label":"x","status":"ok","durationMs":3,"summary":"s"}]);
        assert_eq!(
            stored_trace(id, ok).len(),
            1,
            "a trace saved before `sources` still reads"
        );
    }

    #[test]
    fn a_restricted_field_is_not_readable() {
        let capabilities = caps(&["customers.email:read"]);
        let object = vantegrate_core_store::custom_objects::ObjectRow {
            id: Uuid::now_v7(),
            api_name: "Customer".into(),
            label: "Cliente".into(),
            plural_label: "Clientes".into(),
            description: None,
            is_system: true,
            is_active: true,
            permission_resource: "customers".into(),
            owd: "Private".into(),
            version: 1,
            created_at: chrono::Utc::now(),
            updated_at: chrono::Utc::now(),
        };
        assert!(field_allowed(&capabilities, &object, "Name", Action::Read));
        assert!(field_allowed(&capabilities, &object, "email", Action::Read));
        assert!(!field_allowed(
            &capabilities,
            &object,
            "margen",
            Action::Read
        ));
    }
}
