//! VantiOS, phase 1: a read-only turn over the caller's navigation.
//!
//! `POST /api/v1/ai/threads/:id/runs` persists the user message and the assistant message in
//! `ai_messages`, writes one row per SSE event, then streams
//! `TOOL_CALL_START → TOOL_CALL_RESULT → TEXT_MESSAGE_DELTA → RUN_FINISHED`.
//! `GET .../runs/:run_id` with `Last-Event-ID` replays later events and inserts nothing.
//! Write tools are not in the catalog and are refused if named.

use std::time::Instant;

use axum::Json;
use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_store::arconte_documents::ArconteDocumentFilter;
use vantegrate_core_store::new_id;
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_types::chat::TOOL_READ;
use vantegrate_core_types::grants::{Action, CapabilitySet, ResourceType, SETUP_KEY};
use vantegrate_core_types::modules::{ARCONTE, SELLIUM_CHAT, SELLIUM_ORDERS, VANTIOS};
use vantegrate_core_types::navigation::NavigationDto;
use vantegrate_core_types::vantios::{
    VantiosEvent, VantiosMessageDto, VantiosRole, VantiosRunContext, VantiosRunRequest,
    VantiosThreadDetailDto, VantiosThreadDto, VantiosToolStatus, VantiosToolTraceDto,
};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::custom_objects::load_by_api_name;
use crate::error::ApiError;
use crate::modules::{RequireModule, Vantios};
use crate::navigation::assemble_navigation;
use crate::permission_sets::{begin, internal};
use crate::records::{readable_fields, shape};

const MAX_TEXT: usize = 8_000;

/// Tools that change data. Phase 1 never catalogs them and never runs them.
const WRITE_TOOLS: &[&str] = &[
    "records.create",
    "records.update",
    "records.delete",
    "orders.transition",
    "arconte.approve_doc",
    "arconte.export_doc",
    "console.reply_thread",
    "console.assign_thread",
];

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/threads", post(create_thread))
        .route("/threads/{id}", get(read_thread))
        .route("/threads/{id}/runs", post(run))
        .route("/threads/{id}/runs/{run_id}", get(replay))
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
    let mut tools = vec![
        "nav.get_menu",
        "meta.describe_object",
        "records.list",
        "records.get",
    ];
    let arconte_read = has(ARCONTE)
        && (caps.allows(ResourceType::Object, "arconte_documents", Action::Read)
            || caps.allows(ResourceType::Setup, SETUP_KEY, Action::Manage));
    if arconte_read {
        tools.push("arconte.list_docs");
        tools.push("arconte.get_doc");
    }
    if has(SELLIUM_CHAT) || has(SELLIUM_ORDERS) {
        tools.push("console.read_panel");
    }
    if (has(SELLIUM_CHAT) || has(ARCONTE))
        && caps.allows(ResourceType::Tool, TOOL_READ, Action::Execute)
    {
        tools.push("console.summarize_thread");
    }
    tools.retain(|name| !is_write_tool(name));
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

pub fn pick_tool(catalog: &[&str], chip: Option<&ResolvedChip>) -> &'static str {
    let has = |name: &str| catalog.contains(&name);
    if let Some(chip) = chip {
        if chip.app == "arconte" && chip.record_id.is_some() && has("arconte.get_doc") {
            return "arconte.get_doc";
        }
        if chip.object_api_name.is_some() && chip.record_id.is_some() && has("records.get") {
            return "records.get";
        }
        if chip.app == "arconte" && has("arconte.list_docs") {
            return "arconte.list_docs";
        }
        if chip.object_api_name.is_some() && has("meta.describe_object") {
            return "meta.describe_object";
        }
    }
    if has("arconte.list_docs") {
        return "arconte.list_docs";
    }
    "nav.get_menu"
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

/// The four events of a phase-1 turn, in order. `tool_ms` is how long the tool took.
pub fn phase1_events(
    tool: &str,
    summary: &str,
    message_id: Uuid,
    tool_ms: u128,
    latency_ms: u128,
) -> Vec<SseEvent> {
    let call_id = "tc_01".to_string();
    let message_id = message_id.to_string();
    let typed = [
        VantiosEvent::ToolCallStart {
            call_id: call_id.clone(),
            tool: tool.to_string(),
            label: tool_label(tool).to_string(),
        },
        VantiosEvent::ToolCallResult {
            call_id,
            status: VantiosToolStatus::Ok,
            duration_ms: millis(tool_ms),
            summary: summary.to_string(),
        },
        VantiosEvent::TextMessageDelta {
            message_id: message_id.clone(),
            delta: summary.to_string(),
        },
        VantiosEvent::RunFinished {
            message_id,
            model: "phase1-reader".to_string(),
            latency_ms: millis(latency_ms),
        },
    ];
    typed
        .iter()
        .zip(1..)
        .map(|(event, seq)| SseEvent::from_typed(seq, event))
        .collect()
}

fn millis(ms: u128) -> u32 {
    u32::try_from(ms).unwrap_or(u32::MAX)
}

fn tool_label(tool: &str) -> &'static str {
    match tool {
        "arconte.list_docs" => "Revisando documentos de Arconte...",
        "arconte.get_doc" => "Abriendo el documento...",
        "records.get" => "Abriendo el registro...",
        "meta.describe_object" => "Leyendo los campos...",
        _ => "Mirando tus aplicaciones...",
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
    guard: RequireModule<Vantios>,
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
    guard: RequireModule<Vantios>,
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
    // The thread row carries no `updated_at` yet: the last message is its last activity.
    let updated_at = messages
        .last()
        .map_or(thread.created_at, |m| m.created_at.max(thread.created_at));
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
                tool_trace: Vec::new(),
                created_at: m.created_at.to_rfc3339(),
            })
        })
        .collect();
    Ok(Json(VantiosThreadDetailDto {
        id: thread.id.to_string(),
        title: thread.title,
        app_slug: None,
        created_at: thread.created_at.to_rfc3339(),
        updated_at: updated_at.to_rfc3339(),
        messages,
    }))
}

async fn run(
    State(state): State<AppState>,
    guard: RequireModule<Vantios>,
    Path(id): Path<Uuid>,
    body: axum::body::Bytes,
) -> Result<Response, ApiError> {
    let started = Instant::now();
    let req: VantiosRunRequest = parse_json(&body)?;
    let text = req.text.trim();
    if text.is_empty() || text.chars().count() > MAX_TEXT {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "VALIDATION_ERROR",
            "El mensaje está vacío o es demasiado largo",
        ));
    }
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let thread = tx
        .find_ai_thread(id, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    let rows = tx.navigation_rows().await.map_err(|e| internal(&e))?;
    let nav = assemble_navigation(&rows, &guard.principal);
    let chip = req.context.as_ref().and_then(|c: &VantiosRunContext| {
        let record_id = c.record_id.as_deref().and_then(|s| Uuid::parse_str(s).ok());
        resolve_chip(&nav, &c.app, &c.tab, c.component_key.as_deref(), record_id)
    });
    let catalog = phase1_catalog(&guard.principal.modules, &guard.principal.capabilities);
    let tool = pick_tool(&catalog, chip.as_ref());
    if is_write_tool(tool) {
        return Err(ApiError::forbidden(
            "Esta fase solo lee. La herramienta de escritura no se ejecuta",
        ));
    }
    let tool_started = Instant::now();
    let summary = run_tool(&mut tx, &guard.principal, tool, chip.as_ref(), &nav).await?;
    let tool_ms = tool_started.elapsed().as_millis();
    let message_id = new_id();
    let latency_ms = started.elapsed().as_millis();
    let events = phase1_events(tool, &summary, message_id, tool_ms, latency_ms);
    let trace = serde_json::to_value([VantiosToolTraceDto {
        call_id: "tc_01".into(),
        tool: tool.into(),
        label: tool_label(tool).into(),
        status: VantiosToolStatus::Ok,
        duration_ms: millis(tool_ms),
        summary: summary.clone(),
    }])
    .unwrap_or_else(|_| json!([]));
    tx.insert_ai_message(thread.id, "user", text, &json!([]))
        .await
        .map_err(|e| internal(&e))?;
    tx.insert_ai_message(thread.id, "assistant", &summary, &trace)
        .await
        .map_err(|e| internal(&e))?;
    let run_id = new_id();
    for event in &events {
        tx.insert_ai_run_event(thread.id, run_id, event.seq, &event.event, &event.data)
            .await
            .map_err(|e| internal(&e))?;
    }
    let title: String = text.chars().take(80).collect();
    tx.touch_ai_thread(thread.id, &title)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(sse_response(&events, run_id))
}

async fn replay(
    State(state): State<AppState>,
    guard: RequireModule<Vantios>,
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

fn sse_response(events: &[SseEvent], run_id: Uuid) -> Response {
    let mut response = Response::new(Body::from(encode_sse(events)));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static("text/event-stream"),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    if let Ok(value) = header::HeaderValue::from_str(&run_id.to_string()) {
        response.headers_mut().insert("x-run-id", value);
    }
    response
}

async fn run_tool(
    tx: &mut vantegrate_core_store::TenantTx,
    principal: &Principal,
    tool: &str,
    chip: Option<&ResolvedChip>,
    nav: &NavigationDto,
) -> Result<String, ApiError> {
    if is_write_tool(tool) {
        return Err(ApiError::forbidden(
            "Esta fase solo lee. La herramienta de escritura no se ejecuta",
        ));
    }
    let summary = match tool {
        "arconte.list_docs" => list_docs(tx).await?,
        "arconte.get_doc" => get_doc(tx, chip).await?,
        "records.get" => get_record(tx, principal, chip).await?,
        "meta.describe_object" => describe_object(tx, principal, chip).await?,
        _ => menu_summary(nav),
    };
    Ok(summary)
}

async fn list_docs(tx: &mut vantegrate_core_store::TenantTx) -> Result<String, ApiError> {
    let filter = ArconteDocumentFilter {
        status: None,
        source: None,
        since: None,
        search: None,
        alerts_only: false,
    };
    let rows = tx
        .list_arconte_documents(&filter, 8)
        .await
        .map_err(|e| internal(&e))?;
    let alerts: i32 = rows.iter().map(|r| r.alert_count).sum();
    let names: Vec<&str> = rows
        .iter()
        .filter_map(|r| r.supplier_name.as_deref().or(Some(r.code.as_str())))
        .take(4)
        .collect();
    let listed = if names.is_empty() {
        String::new()
    } else {
        format!(" Vi: {}.", names.join(", "))
    };
    Ok(format!(
        "En Arconte hay {} documentos en la primera página, {alerts} alertas entre ellos.{listed}",
        rows.len()
    ))
}

async fn get_doc(
    tx: &mut vantegrate_core_store::TenantTx,
    chip: Option<&ResolvedChip>,
) -> Result<String, ApiError> {
    let Some(id) = chip.and_then(|c| c.record_id) else {
        return Ok("No hay un documento elegido.".into());
    };
    let doc = tx
        .find_arconte_document(id, false)
        .await
        .map_err(|e| internal(&e))?;
    Ok(match doc {
        Some(doc) => format!(
            "{} está en estado {}, con {} alertas.",
            doc.code, doc.status, doc.alert_count
        ),
        None => "No encontré ese documento.".into(),
    })
}

async fn describe_object(
    tx: &mut vantegrate_core_store::TenantTx,
    principal: &Principal,
    chip: Option<&ResolvedChip>,
) -> Result<String, ApiError> {
    let Some(api_name) = chip.and_then(|c| c.object_api_name.as_deref()) else {
        return Ok("Esta vista no es un objeto.".into());
    };
    let object = match load_by_api_name(tx, api_name).await {
        Ok(object) => object,
        Err(_) => return Ok("No encontré ese objeto.".into()),
    };
    if principal
        .require(
            ResourceType::Object,
            &object.permission_resource,
            Action::Read,
        )
        .is_err()
    {
        return Ok("No tenés acceso a ese objeto.".into());
    }
    let fields = tx
        .record_fields(object.id)
        .await
        .map_err(|e| internal(&e))?;
    let readable = readable_fields(principal, &object, fields);
    let names: Vec<&str> = readable.iter().map(|f| f.key()).collect();
    Ok(format!(
        "{} tiene estos campos: {}.",
        object.label,
        if names.is_empty() {
            "ninguno visible".into()
        } else {
            names.join(", ")
        }
    ))
}

async fn get_record(
    tx: &mut vantegrate_core_store::TenantTx,
    principal: &Principal,
    chip: Option<&ResolvedChip>,
) -> Result<String, ApiError> {
    let Some(chip) = chip else {
        return Ok("No hay un registro elegido.".into());
    };
    let (Some(api_name), Some(id)) = (chip.object_api_name.as_deref(), chip.record_id) else {
        return Ok("No hay un registro elegido.".into());
    };
    let object = match load_by_api_name(tx, api_name).await {
        Ok(object) => object,
        Err(_) => return Ok("No encontré ese objeto.".into()),
    };
    if principal
        .require(
            ResourceType::Object,
            &object.permission_resource,
            Action::Read,
        )
        .is_err()
    {
        return Ok("No tenés acceso a ese objeto.".into());
    }
    let visibility = record_visibility_predicate(
        principal.user.id,
        &principal.capabilities,
        &object,
        AccessMode::Read,
    );
    let row = tx
        .find_record(object.id, id, visibility, false, false)
        .await
        .map_err(|e| internal(&e))?;
    let Some(row) = row else {
        return Ok("No encontré ese registro.".into());
    };
    let dto = shape(principal, &object, &row, None);
    let shown = serde_json::to_value(&dto).unwrap_or(Value::Null);
    let data = shown.get("data").cloned().unwrap_or(Value::Null);
    Ok(format!("Registro visible, sin campos restringidos: {data}"))
}

fn menu_summary(nav: &NavigationDto) -> String {
    if nav.apps.is_empty() {
        return "No tenés aplicaciones visibles.".into();
    }
    let apps: Vec<String> = nav
        .apps
        .iter()
        .map(|a| {
            let tabs: Vec<&str> = a.tabs.iter().map(|t| t.label.as_str()).collect();
            if tabs.is_empty() {
                a.label.clone()
            } else {
                format!("{} ({})", a.label, tabs.join(", "))
            }
        })
        .collect();
    format!("Tus aplicaciones: {}.", apps.join("; "))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::field_allowed;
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
        assert!(!without.iter().any(|t| t.starts_with("arconte.")));
        assert!(!without.iter().any(|t| is_write_tool(t)));
        let with = phase1_catalog(&modules, &caps(&["arconte_documents:read"]));
        assert!(with.contains(&"arconte.list_docs"));
        assert!(with.contains(&"arconte.get_doc"));
        assert!(!with.contains(&"arconte.approve_doc"));
        assert!(!with.contains(&"arconte.export_doc"));
        assert!(is_write_tool("records.create"));
        assert!(is_write_tool("console.reply_thread"));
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
    fn a_turn_emits_the_four_events_in_order_with_durations() {
        let id = Uuid::now_v7();
        let events = phase1_events(
            "arconte.list_docs",
            "En Arconte hay 2 documentos.",
            id,
            12,
            20,
        );
        let names: Vec<_> = events.iter().map(|e| e.event.as_str()).collect();
        assert_eq!(
            names,
            [
                "TOOL_CALL_START",
                "TOOL_CALL_RESULT",
                "TEXT_MESSAGE_DELTA",
                "RUN_FINISHED"
            ]
        );
        assert_eq!(events[2].data["message_id"], id.to_string());
        assert_eq!(events[1].data["duration_ms"], 12);
        assert_eq!(events[3].data["latency_ms"], 20);
        assert_eq!(events[0].data["call_id"], events[1].data["call_id"]);
        assert!(encode_sse(&events).contains("event: TEXT_MESSAGE_DELTA"));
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
