//! Assistant runtime (T43, S2, S31, ADR-0001 D61) at the legacy paths the web Setup client and the
//! n8n workflow call (`/api/assistant-runtime-configs*`, outside `/api/v1` like the console, D54).
//! Port of braviktools-back `modules/assistant-runtime` (routes/service/repo). The prompt rules
//! live in [`crate::assistant_prompt`], the rows in `vantegrate-core-store::assistant_runtime`.
//!
//! Management routes need the `assistant-runtime` licence (403 `MODULE_NOT_LICENSED`, first) and
//! `setup:manage` (403 `FORBIDDEN`; TS: any user, `requireAdmin` for publish/archive); every write of
//! a config (create, edit, publish, archive, duplicate, personality) also needs
//! `tool.assistant-runtime:execute`, asked again inside its transaction. The tenant
//! is the Host's: `tenantId` in bodies and queries is accepted and ignored, `tenantId` in answers
//! is the tenant's slug.
//!
//! | Route | Success | Errors |
//! |---|---|---|
//! | `GET /api/assistant-runtime-configs?botId=` | 200 `{items, count}` (empty without `botId`) | |
//! | `POST /api/assistant-runtime-configs` | 201 draft | 400, 422 `UNRESOLVED_PLACEHOLDER` |
//! | `POST /api/assistant-runtime-configs/published/personality?botId=` | 200 new published | 400, 404, 422 |
//! | `GET /api/assistant-runtime-configs/{id}` | 200 | 404 `NOT_FOUND` |
//! | `PATCH /api/assistant-runtime-configs/{id}` | 200 | 400, 404, 409 `CONFIG_NOT_EDITABLE`, 422 |
//! | `POST .../{id}/preview` | 200 `{renderedPrompt, ...}` | 404, 422 |
//! | `POST .../{id}/chat-test` | 200 (OpenRouter, the row's own prompt) | 400, 404, 422, 502/503/504 |
//! | `POST .../{id}/chat-test-real` | 200 (n8n, the PUBLISHED prompt) | 400, 404 `CONFIG_NOT_PUBLISHED`, 502/503/504 |
//! | `POST .../{id}/publish` | 200 `{configId, previousPublishedId, status}` | 404, 409, 400, 422 |
//! | `POST .../{id}/archive` | 200 | 404 |
//! | `POST .../{id}/duplicate` | 201 new draft | 400, 404 |
//! | `GET .../{botId}/published` (n8n) | 200 | 401 `PROVIDER_UNAUTHORIZED`, 403 licence, 404 |
//! | `GET|PUT .../chat-assistant` ([`crate::chat_assistant`]) | 200 | 400, 403 |
//!
//! Every accepted change is audited in `setup_audit_trail` (section `assistant_runtime`); a change
//! that alters nothing (same draft values, archiving an archived row, a personality equal to the
//! published one) answers 200 and writes nothing. The published read is behind the n8n provider
//! gate ([`crate::provider_auth::ProviderAuth`]) instead of TS's no-auth read (D61).

use std::collections::HashMap;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Extension, Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use serde_json::{Map, Value, json};
use uuid::Uuid;
use vantegrate_core_auth::turn_pass;
use vantegrate_core_outbound::{
    ChatCompletionRequest, ChatMessage, ChatRole, OutboundError, Target, reply_text,
};
use vantegrate_core_store::assistant_runtime::{AssistantConfigRow, DraftEdit};
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::{TenantContext, TenantTx};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::assistant_runtime::*;

use crate::agent_auth::{self, AgentAuth};
use crate::ai_ledger::{self, Spend};
use crate::app::AppState;
use crate::assistant_prompt::{
    Mode, Unresolved, apply_guardrails, default_template, js_len, render, unknown_placeholders,
};
use crate::auth::parse_json;
use crate::capability::{AssistantRuntimeWrite, RequireCapability, SetupManage, recheck};
use crate::chat_assistant;
use crate::error::{ApiError, code};
use crate::modules::{AssistantRuntime, ModuleRequirement, RequireModule, require_module};
use crate::permission_sets::{begin, internal, iso};
use crate::validation::Fields;

const SECTION: &str = "assistant_runtime";
const TARGET: &str = "assistant_config";

pub fn routes() -> Router<AppState> {
    let base = "/api/assistant-runtime-configs";
    Router::new()
        .route(base, get(list).post(create))
        .route(
            &format!("{base}/chat-assistant"),
            get(chat_assistant::read).put(chat_assistant::write),
        )
        .route(
            &format!("{base}/published/personality"),
            post(apply_personality),
        )
        .route(&format!("{base}/{{id}}"), get(read).patch(update))
        .route(&format!("{base}/{{id}}/preview"), post(preview))
        .route(&format!("{base}/{{id}}/chat-test"), post(chat_test))
        .route(
            &format!("{base}/{{id}}/chat-test-real"),
            post(chat_test_real),
        )
        .route(&format!("{base}/{{id}}/publish"), post(publish))
        .route(&format!("{base}/{{id}}/archive"), post(archive))
        .route(&format!("{base}/{{id}}/duplicate"), post(duplicate))
        .route(&format!("{base}/{{id}}/published"), get(published_for_n8n))
}

// ---- Validation ----------------------------------------------------------------------------

fn field(pointer: &str, detail: impl Into<String>) -> FieldError {
    FieldError {
        pointer: pointer.to_string(),
        detail: detail.into(),
    }
}

/// Text of 1..=`max` characters without NUL (Postgres JSONB cannot hold `\u0000`).
fn text(f: &mut Fields, value: &str, pointer: &str, max: usize) {
    let len = value.chars().count();
    f.check(len >= 1, pointer, "must not be empty")
        .check(
            len <= max,
            pointer,
            &format!("must be at most {max} characters"),
        )
        .check(
            !value.contains('\0'),
            pointer,
            "must not contain NUL characters",
        );
}

fn choice(f: &mut Fields, value: &str, pointer: &str, allowed: &[&str]) {
    f.check(
        allowed.contains(&value),
        pointer,
        &format!("must be one of {}", allowed.join(", ")),
    );
}

fn trait_prompts(f: &mut Fields, p: Option<&TraitPrompts>, pointer: &str) {
    for (key, v) in [
        ("más", p.and_then(|p| p.mas.as_ref())),
        ("menos", p.and_then(|p| p.menos.as_ref())),
    ] {
        if let Some(v) = v {
            text(f, v, &format!("{pointer}/{key}"), MAX_FRAGMENT_CHARS);
        }
    }
}

/// TS `assistantConfigSchema`: closed enums, length bounds, optional dials.
fn validate_config(f: &mut Fields, c: &AssistantConfig, at: &str) {
    text(
        f,
        &c.identity.name,
        &format!("{at}/identity/name"),
        MAX_NAME_CHARS,
    );
    text(
        f,
        &c.identity.role,
        &format!("{at}/identity/role"),
        MAX_ROLE_CHARS,
    );
    let m = &c.communication;
    let p = |name: &str| format!("{at}/communication/{name}");
    choice(f, &m.language, &p("language"), &LANGUAGES);
    choice(f, &m.formality, &p("formality"), &FORMALITIES);
    text(
        f,
        &m.regional_style,
        &p("regionalStyle"),
        MAX_REGIONAL_STYLE_CHARS,
    );
    choice(f, &m.verbosity, &p("verbosity"), &VERBOSITIES);
    choice(
        f,
        &m.technical_level,
        &p("technicalLevel"),
        &TECHNICAL_LEVELS,
    );
    choice(f, &m.emoji_policy, &p("emojiPolicy"), &EMOJI_POLICIES);
    if let Some(v) = &m.base_style {
        choice(f, v, &p("baseStyle"), &BASE_STYLES);
    }
    for (name, v) in [
        ("warmth", &m.warmth),
        ("enthusiasm", &m.enthusiasm),
        ("listsAndHeadings", &m.lists_and_headings),
        ("emojiLevel", &m.emoji_level),
    ] {
        if let Some(v) = v {
            choice(f, v, &p(name), &TRAIT_LEVELS);
        }
    }
    choice(
        f,
        &c.conversation.ask_name_policy,
        &format!("{at}/conversation/askNamePolicy"),
        &ASK_NAME_POLICIES,
    );
    text(
        f,
        &c.commercial.primary_cta,
        &format!("{at}/commercial/primaryCta"),
        MAX_CTA_CHARS,
    );
    if let Some(lib) = &c.prompt_library {
        let at = format!("{at}/promptLibrary");
        if let Some(b) = &lib.base_styles {
            for (key, v) in [
                ("eficiente", &b.eficiente),
                ("profesional", &b.profesional),
                ("amigable", &b.amigable),
                ("franco", &b.franco),
                ("extravagante", &b.extravagante),
                ("cínico", &b.cinico),
            ] {
                if let Some(v) = v {
                    text(f, v, &format!("{at}/baseStyles/{key}"), MAX_FRAGMENT_CHARS);
                }
            }
        }
        trait_prompts(f, lib.warmth.as_ref(), &format!("{at}/warmth"));
        trait_prompts(f, lib.enthusiasm.as_ref(), &format!("{at}/enthusiasm"));
        trait_prompts(
            f,
            lib.lists_and_headings.as_ref(),
            &format!("{at}/listsAndHeadings"),
        );
        trait_prompts(f, lib.emoji.as_ref(), &format!("{at}/emoji"));
    }
}

/// TS `templateMarkdownSchema`: 1..=20 000 characters, only whitelisted placeholders.
fn validate_template(f: &mut Fields, t: &str, pointer: &str) {
    let len = js_len(t);
    f.check(len >= 1, pointer, "must not be empty")
        .check(
            len <= MAX_TEMPLATE_CHARS,
            pointer,
            &format!("must be at most {MAX_TEMPLATE_CHARS} characters"),
        )
        .check(
            !t.contains('\0'),
            pointer,
            "must not contain NUL characters",
        );
    let unknown = unknown_placeholders(t);
    f.check(
        unknown.is_empty(),
        pointer,
        &format!(
            "Template references placeholders outside the whitelist: {}",
            unknown.join(", ")
        ),
    );
}

fn validate_bot_id(f: &mut Fields, bot_id: &str) {
    text(f, bot_id, "/botId", MAX_BOT_ID_CHARS);
}

fn unresolved(e: Unresolved) -> ApiError {
    ApiError::unprocessable(code::UNRESOLVED_PLACEHOLDER, e.detail(), Vec::new())
}

fn session_map(v: Option<&Value>) -> Map<String, Value> {
    v.and_then(Value::as_object).cloned().unwrap_or_default()
}

fn config_of(row: &AssistantConfigRow) -> Result<AssistantConfig, ApiError> {
    serde_json::from_value(row.assistant_config.clone()).map_err(|e| ApiError::internal(&e))
}

/// The prompt a row renders to (guardrails included) and the placeholders left empty.
fn render_row(
    row: &AssistantConfigRow,
    session: &Map<String, Value>,
    mode: Mode,
) -> Result<(String, Vec<String>), ApiError> {
    let r = render(&row.template_markdown, &config_of(row)?, session, mode).map_err(unresolved)?;
    Ok((apply_guardrails(&r.system_prompt), r.unrendered))
}

// ---- Rendering -----------------------------------------------------------------------------

fn dto(
    row: AssistantConfigRow,
    tenant: &TenantContext,
) -> Result<AssistantRuntimeConfigDto, ApiError> {
    let assistant_config = config_of(&row)?;
    Ok(AssistantRuntimeConfigDto {
        id: row.id.to_string(),
        tenant_id: tenant.slug().to_string(),
        bot_id: row.bot_id,
        status: row.status,
        version: row.version,
        template_markdown: row.template_markdown,
        assistant_config,
        created_at: iso(row.created_at),
        updated_at: iso(row.updated_at),
        published_at: row.published_at.map(iso),
        created_by: row.created_by.map(|u| u.to_string()),
        updated_by: row.updated_by.map(|u| u.to_string()),
        approved_by: row.approved_by.map(|u| u.to_string()),
    })
}

fn not_found(what: &str) -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::NOT_FOUND,
        format!("{what} not found"),
    )
}

/// A malformed id cannot name a row of this tenant: 404, like an unknown one.
fn parse_id(raw: &str, what: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(raw).map_err(|_| not_found(what))
}

const CONFIG: &str = "Assistant runtime config";

async fn load(tx: &mut TenantTx, id: Uuid) -> Result<AssistantConfigRow, ApiError> {
    tx.find_assistant_config(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| not_found(CONFIG))
}

fn snapshot(r: &AssistantConfigRow) -> Value {
    json!({
        "botId": r.bot_id, "version": r.version, "status": r.status,
        "templateMarkdown": r.template_markdown, "assistantConfig": r.assistant_config,
    })
}

async fn audit(
    tx: &mut TenantTx,
    actor: Uuid,
    action: &str,
    id: Uuid,
    before: Option<&Value>,
    after: &Value,
) -> Result<(), ApiError> {
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action,
        section: SECTION,
        target_type: TARGET,
        target_key: &id.to_string(),
        before,
        after: Some(after),
    })
    .await
    .map_err(|e| internal(&e))
}

// ---- Reads ---------------------------------------------------------------------------------

async fn list(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<AssistantRuntimeConfigListDto>, ApiError> {
    let Some(bot_id) = query.get("botId").filter(|b| !b.is_empty()) else {
        return Ok(Json(AssistantRuntimeConfigListDto {
            items: Vec::new(),
            count: 0,
        }));
    };
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let rows = tx
        .list_assistant_configs(bot_id)
        .await
        .map_err(|e| internal(&e))?;
    let items = rows
        .into_iter()
        .map(|r| dto(r, &guard.principal.tenant))
        .collect::<Result<Vec<_>, _>>()?;
    let count = i32::try_from(items.len()).unwrap_or(i32::MAX);
    Ok(Json(AssistantRuntimeConfigListDto { items, count }))
}

async fn read(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
    Path(raw): Path<String>,
) -> Result<Json<AssistantRuntimeConfigDto>, ApiError> {
    let id = parse_id(&raw, CONFIG)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let row = load(&mut tx, id).await?;
    Ok(Json(dto(row, &guard.principal.tenant)?))
}

async fn preview(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
    Path(raw): Path<String>,
    body: Bytes,
) -> Result<Json<AssistantPreviewDto>, ApiError> {
    let id = parse_id(&raw, CONFIG)?;
    let session = if body.iter().all(u8::is_ascii_whitespace) {
        Map::new()
    } else {
        session_map(parse_json::<Value>(&body)?.get("session"))
    };
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let row = load(&mut tx, id).await?;
    let (prompt, unrendered) = render_row(&row, &session, Mode::Preview)?;
    Ok(Json(AssistantPreviewDto {
        char_count: i32::try_from(js_len(&prompt)).unwrap_or(i32::MAX),
        rendered_prompt: prompt,
        unrendered_placeholders: unrendered,
        version_of_template: row.version,
    }))
}

// ---- Draft lifecycle -----------------------------------------------------------------------

async fn create(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<AssistantRuntimeWrite>,
    body: Bytes,
) -> Result<(StatusCode, Json<AssistantRuntimeConfigDto>), ApiError> {
    let req: CreateAssistantConfigRequest = parse_json(&body)?;
    let submitted = req.template_markdown.as_deref().unwrap_or("");
    let mut f = Fields::new();
    validate_bot_id(&mut f, &req.bot_id);
    validate_config(&mut f, &req.assistant_config, "/assistantConfig");
    if !submitted.trim().is_empty() {
        validate_template(&mut f, submitted, "/templateMarkdown");
    }
    f.finish()?;
    // An empty template is generated from the configuration (TS REQ-ARC2-002); a draft that cannot
    // render is refused before anything is written.
    let template = match submitted.trim() {
        "" => default_template(&req.assistant_config),
        t => t.to_string(),
    };
    render(&template, &req.assistant_config, &Map::new(), Mode::Preview).map_err(unresolved)?;
    let actor = guard.principal.user.id;
    let config = serde_json::to_value(&req.assistant_config).map_err(|e| ApiError::internal(&e))?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<AssistantRuntimeWrite>(&mut tx, actor).await?;
    let row = tx
        .insert_assistant_draft(&req.bot_id, &template, &config, actor)
        .await
        .map_err(|e| internal(&e))?;
    audit(&mut tx, actor, "create", row.id, None, &snapshot(&row)).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((
        StatusCode::CREATED,
        Json(dto(row, &guard.principal.tenant)?),
    ))
}

async fn update(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<AssistantRuntimeWrite>,
    Path(raw): Path<String>,
    body: Bytes,
) -> Result<Json<AssistantRuntimeConfigDto>, ApiError> {
    let req: UpdateAssistantConfigRequest = parse_json(&body)?;
    let mut f = Fields::new();
    f.check(
        req.template_markdown.is_some() || req.assistant_config.is_some(),
        "",
        "At least one of templateMarkdown or assistantConfig must be present",
    );
    if let Some(t) = &req.template_markdown {
        validate_template(&mut f, t, "/templateMarkdown");
    }
    if let Some(c) = &req.assistant_config {
        validate_config(&mut f, c, "/assistantConfig");
    }
    f.finish()?;
    let id = parse_id(&raw, CONFIG)?;
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<AssistantRuntimeWrite>(&mut tx, actor).await?;
    let existing = load(&mut tx, id).await?;
    if existing.status != "draft" {
        return Err(not_editable(
            "Only drafts can be edited; duplicate the row first",
        ));
    }
    if let Some(t) = &req.template_markdown {
        let config = match &req.assistant_config {
            Some(c) => c.clone(),
            None => config_of(&existing)?,
        };
        render(t, &config, &Map::new(), Mode::Preview).map_err(unresolved)?;
    }
    let config = req
        .assistant_config
        .as_ref()
        .map(serde_json::to_value)
        .transpose()
        .map_err(|e| ApiError::internal(&e))?;
    let edit = tx
        .update_assistant_draft(id, req.template_markdown.as_deref(), config.as_ref(), actor)
        .await
        .map_err(|e| internal(&e))?;
    let row = match edit {
        DraftEdit::NotFound => return Err(not_found(CONFIG)),
        DraftEdit::NotDraft => {
            return Err(not_editable(
                "Only drafts can be edited; duplicate the row first",
            ));
        }
        DraftEdit::Unchanged(row) => *row,
        DraftEdit::Updated(change) => {
            let (before, after) = *change;
            audit(
                &mut tx,
                actor,
                "update",
                id,
                Some(&snapshot(&before)),
                &snapshot(&after),
            )
            .await?;
            tx.commit().await.map_err(|e| internal(&e))?;
            after
        }
    };
    Ok(Json(dto(row, &guard.principal.tenant)?))
}

fn not_editable(detail: &str) -> ApiError {
    ApiError::conflict(code::CONFIG_NOT_EDITABLE, detail)
}

async fn publish(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<AssistantRuntimeWrite>,
    Path(raw): Path<String>,
) -> Result<Json<AssistantPublishDto>, ApiError> {
    let id = parse_id(&raw, CONFIG)?;
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<AssistantRuntimeWrite>(&mut tx, actor).await?;
    let draft = tx
        .find_assistant_config_for_update(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| not_found(CONFIG))?;
    if draft.status != "draft" {
        return Err(not_editable("Only drafts can be published"));
    }
    let published = publish_draft(
        &mut tx,
        &draft,
        actor,
        "publish",
        &json!({ "status": "draft" }),
    )
    .await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(AssistantPublishDto {
        config_id: id.to_string(),
        previous_published_id: published.map(|p| p.to_string()),
        status: "published".to_string(),
    }))
}

/// The pre-publish gate (renders in preview mode, prompt of at least 200 characters) and the
/// promotion, audited. Returns the id of the row it archived.
async fn publish_draft(
    tx: &mut TenantTx,
    draft: &AssistantConfigRow,
    actor: Uuid,
    action: &str,
    before: &Value,
) -> Result<Option<Uuid>, ApiError> {
    let (prompt, _) = render_row(draft, &Map::new(), Mode::Preview)?;
    let len = js_len(&prompt);
    if len < MIN_PUBLISHED_PROMPT_CHARS {
        return Err(ApiError::validation(vec![field(
            "/templateMarkdown",
            format!(
                "Rendered system prompt length is {len} chars; minimum is {MIN_PUBLISHED_PROMPT_CHARS}"
            ),
        )]));
    }
    let previous = tx
        .publish_assistant_config(draft, actor)
        .await
        .map_err(|e| internal(&e))?;
    let mut after = snapshot(draft);
    after["status"] = json!("published");
    after["previousPublishedId"] = json!(previous);
    audit(tx, actor, action, draft.id, Some(before), &after).await?;
    Ok(previous)
}

async fn archive(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<AssistantRuntimeWrite>,
    Path(raw): Path<String>,
) -> Result<Json<AssistantRuntimeConfigDto>, ApiError> {
    let id = parse_id(&raw, CONFIG)?;
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<AssistantRuntimeWrite>(&mut tx, actor).await?;
    let (before, changed) = tx
        .archive_assistant_config(id, actor)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| not_found(CONFIG))?;
    if changed {
        let after =
            json!({ "botId": before.bot_id, "version": before.version, "status": "archived" });
        let was = json!({ "status": before.status });
        audit(&mut tx, actor, "archive", id, Some(&was), &after).await?;
    }
    let row = load(&mut tx, id).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(dto(row, &guard.principal.tenant)?))
}

async fn duplicate(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<AssistantRuntimeWrite>,
    Path(raw): Path<String>,
    body: Bytes,
) -> Result<(StatusCode, Json<AssistantRuntimeConfigDto>), ApiError> {
    let id = parse_id(&raw, "Source assistant runtime config")?;
    // The web client sends `{sourceConfigId}` next to the path id (TS read only the body): when
    // present it must name the same row.
    if !body.iter().all(u8::is_ascii_whitespace) {
        let sent = parse_json::<Value>(&body)?.get("sourceConfigId").cloned();
        let ok = sent
            .as_ref()
            .is_none_or(|v| v.as_str().and_then(|s| Uuid::parse_str(s).ok()) == Some(id));
        if !ok {
            return Err(ApiError::validation(vec![field(
                "/sourceConfigId",
                "sourceConfigId must be the id in the path",
            )]));
        }
    }
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<AssistantRuntimeWrite>(&mut tx, actor).await?;
    let source = tx
        .find_assistant_config(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| not_found("Source assistant runtime config"))?;
    let row = tx
        .insert_assistant_draft(
            &source.bot_id,
            &source.template_markdown,
            &source.assistant_config,
            actor,
        )
        .await
        .map_err(|e| internal(&e))?;
    let mut after = snapshot(&row);
    after["sourceConfigId"] = json!(id);
    audit(&mut tx, actor, "duplicate", row.id, None, &after).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((
        StatusCode::CREATED,
        Json(dto(row, &guard.principal.tenant)?),
    ))
}

/// Chat Console personality: duplicate the published row, replace its configuration, publish it,
/// in one transaction (TS ran three calls). Same configuration as the published one: nothing.
async fn apply_personality(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<AssistantRuntimeWrite>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Result<Json<AssistantRuntimeConfigDto>, ApiError> {
    let req: ApplyPersonalityRequest = parse_json(&body)?;
    let bot_id = query.get("botId").cloned().unwrap_or_default();
    let mut f = Fields::new();
    f.check(!bot_id.is_empty(), "/botId", "botId is required");
    validate_config(&mut f, &req.assistant_config, "/assistantConfig");
    f.finish()?;
    let config = serde_json::to_value(&req.assistant_config).map_err(|e| ApiError::internal(&e))?;
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<AssistantRuntimeWrite>(&mut tx, actor).await?;
    tx.lock_assistant_bot(&bot_id)
        .await
        .map_err(|e| internal(&e))?;
    let current = tx
        .find_published_assistant_config(&bot_id, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| not_found(&format!("Published config for bot {bot_id}")))?;
    if current.assistant_config == config {
        return Ok(Json(dto(current, &guard.principal.tenant)?));
    }
    let draft = tx
        .insert_assistant_draft(&bot_id, &current.template_markdown, &config, actor)
        .await
        .map_err(|e| internal(&e))?;
    publish_draft(
        &mut tx,
        &draft,
        actor,
        "apply_personality",
        &snapshot(&current),
    )
    .await?;
    let row = load(&mut tx, draft.id).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(dto(row, &guard.principal.tenant)?))
}

// ---- Chat tests ----------------------------------------------------------------------------

/// TS `chatTestBodySchema`: `session` is an object (its known members text), `message` 1..=8000.
fn parse_chat_test(
    body: &Bytes,
) -> Result<(AssistantChatTestRequest, Map<String, Value>), ApiError> {
    let req: AssistantChatTestRequest = parse_json(body)?;
    let mut f = Fields::new();
    let session = req.session.as_object().cloned();
    f.check(session.is_some(), "/session", "session must be an object");
    for key in [
        "displayName",
        "channel",
        "pageType",
        "pageUrl",
        "currentProductName",
    ] {
        let ok = session
            .as_ref()
            .and_then(|s| s.get(key))
            .is_none_or(Value::is_string);
        f.check(ok, &format!("/session/{key}"), "must be text");
    }
    let n = req.message.chars().count();
    f.check(n >= 1, "/message", "must not be empty").check(
        n <= MAX_MESSAGE_CHARS,
        "/message",
        &format!("must be at most {MAX_MESSAGE_CHARS} characters"),
    );
    f.finish()?;
    Ok((req, session.unwrap_or_default()))
}

fn transcript(prompt: &str, message: &str, answer: &str) -> Vec<AssistantChatMessageDto> {
    [("system", prompt), ("user", message), ("assistant", answer)]
        .into_iter()
        .map(|(role, content)| AssistantChatMessageDto {
            role: role.to_string(),
            content: content.to_string(),
        })
        .collect()
}

/// A real OpenRouter call with the row's own (draft or any) prompt, rendered in preview mode.
async fn chat_test(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
    Path(raw): Path<String>,
    body: Bytes,
) -> Result<Json<AssistantChatTestDto>, ApiError> {
    let (req, session) = parse_chat_test(&body)?;
    let id = parse_id(&raw, CONFIG)?;
    let (prompt, openrouter) = {
        let mut tx = begin(&state, &guard.principal.tenant).await?;
        let row = load(&mut tx, id).await?;
        let prompt = render_row(&row, &session, Mode::Preview)?.0;
        crate::ai_usage::ensure_open(&mut tx, "sellium").await?;
        // The tenant's own OpenRouter credential when it has one, else the platform's (S12).
        let openrouter = crate::external_credentials::openrouter_for(&state, &mut tx).await?;
        (prompt, openrouter)
        // The transaction ends here: the connection is not held during the provider call.
    };
    let request = ChatCompletionRequest {
        model: req.model.clone(),
        messages: vec![
            ChatMessage {
                role: ChatRole::System,
                content: prompt.clone(),
            },
            ChatMessage {
                role: ChatRole::User,
                content: req.message.clone(),
            },
        ],
        temperature: None,
        max_tokens: None,
    };
    let done = openrouter.client()?.complete(&request).await?;
    let spend = Spend::assistant_test(guard.principal.user.id).completion(&done);
    ai_ledger::record(&state.store, &guard.principal.tenant, &[spend]).await;
    Ok(Json(AssistantChatTestDto {
        messages: transcript(&prompt, &req.message, &done.content),
        response_text: done.content,
        model: done.model.or(req.model),
        rendered_system_prompt: prompt,
    }))
}

/// One turn through the production bot (n8n) for the draft's bot; `renderedSystemPrompt` is the
/// PUBLISHED config rendered in prod mode (what n8n reads). Nothing is stored.
async fn chat_test_real(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
    Path(raw): Path<String>,
    body: Bytes,
) -> Result<Json<AssistantChatTestRealDto>, ApiError> {
    let (req, session) = parse_chat_test(&body)?;
    let id = parse_id(&raw, CONFIG)?;
    let tenant = &guard.principal.tenant;
    let (prompt, environment, attendant, bot_id) = {
        let mut tx = begin(&state, &guard.principal.tenant).await?;
        let draft = load(&mut tx, id).await?;
        let published = tx
            .find_published_assistant_config(&draft.bot_id, false)
            .await
            .map_err(|e| internal(&e))?
            .ok_or_else(|| {
                ApiError::new(
                    StatusCode::NOT_FOUND,
                    code::CONFIG_NOT_PUBLISHED,
                    format!(
                        "No published config for bot {} — publish first before testing in real flow",
                        draft.bot_id
                    ),
                )
            })?;
        let prompt = render_row(&published, &session, Mode::Prod)?.0;
        crate::ai_usage::ensure_open(&mut tx, "sellium").await?;
        (
            prompt,
            tx.bot_environment().await.map_err(|e| internal(&e))?,
            chat_assistant::attendant(&mut tx).await?,
            draft.bot_id,
        )
    };
    let session_id = format!("arc-test-{id}-{}", vantegrate_core_store::new_id());
    // A pass of its own kind: the flow can read, preview and ask the model, and write nothing.
    let pass = agent_auth::new_test_turn(tenant, guard.principal.user.id);
    // The TS chat-trigger body (`chatInput`, `sessionId`) plus the dapsa parent contract's names.
    let request = json!({
        "chatInput": req.message, "sessionId": session_id, "userMsg": req.message,
        "waId": session_id, "displayName": session.get("displayName"), "channel": "Web",
        "adjuntos": [], "wamids": [], "tenant": guard.principal.tenant.slug(),
        "entorno": environment,
        "conversationId": pass.conversation_id,
        "turnPass": turn_pass::sign(&pass, state.config.jwt_secret.expose()),
        "apiUrl": state.config.public_web_url_template.replace("{slug}", tenant.slug()),
        "botId": bot_id,
        "assistantUserId": attendant.user_id,
    });
    let answer = state
        .outbound
        .n8n()
        .map_err(chat_flow_error)?
        .post(&request)
        .await
        .map_err(chat_flow_error)?;
    // A test that used the gateway is already in the ledger with its real cost.
    let recorded = {
        let mut tx = begin(&state, tenant).await?;
        tx.ai_chat_turn_recorded(pass.turn_id)
            .await
            .map_err(|e| internal(&e))?
    };
    if !recorded {
        let spend = Spend::assistant_test(guard.principal.user.id).flow(answer.body.as_ref());
        ai_ledger::record(&state.store, tenant, &[spend]).await;
    }
    let text = answer.body.as_ref().map(reply_text).unwrap_or_default();
    if text.is_empty() {
        return Err(chat_flow_error(OutboundError::Malformed {
            target: Target::N8n,
            reason: "no assistant text in the reply",
        }));
    }
    Ok(Json(AssistantChatTestRealDto {
        messages: transcript(&prompt, &req.message, &text),
        response_text: text,
        model: req.model,
        rendered_system_prompt: prompt,
        session_id,
        used_config: "published".to_string(),
    }))
}

/// The chat workflow is an n8n webhook too, so its failures are not told as reading failures.
fn chat_flow_error(e: OutboundError) -> ApiError {
    let detail = match e {
        OutboundError::NotConfigured(_) => "El flujo del asistente no está configurado.",
        _ => "No se pudo obtener respuesta del flujo del asistente. Probá de nuevo.",
    };
    let mut api = ApiError::from(e);
    api.detail = detail.into();
    api
}

// ---- n8n -----------------------------------------------------------------------------------

/// What the n8n workflow reads every turn (TS `getPublishedForBot`, no auth there). Takes a turn
/// pass or goes behind the provider gate (401 `PROVIDER_UNAUTHORIZED`: bearer, and HMAC over the empty body when the
/// deployment configured a key) and the licence; the tenant is the Host's (TS `x-tenant-id` is
/// ignored). Rendered in prod mode with an empty session.
async fn published_for_n8n(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    Path(bot_id): Path<String>,
    _gate: AgentAuth,
) -> Result<Json<AssistantPublishedDto>, ApiError> {
    let mut tx = begin(&state, &tenant).await?;
    let modules = tx.tenant_modules().await.map_err(|e| internal(&e))?;
    require_module(&modules, AssistantRuntime::KEY)?;
    let row = tx
        .find_published_assistant_config(&bot_id, false)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| not_found(&format!("Published config for bot {bot_id}")))?;
    let (system_prompt, _) = render_row(&row, &Map::new(), Mode::Prod)?;
    Ok(Json(AssistantPublishedDto {
        tenant_id: tenant.slug().to_string(),
        assistant_config: config_of(&row)?,
        bot_id: row.bot_id,
        status: "published".to_string(),
        version: row.version,
        template_markdown: row.template_markdown,
        system_prompt,
        updated_at: iso(row.updated_at),
        published_at: iso(row.published_at.unwrap_or(row.updated_at)),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// axum panics when two routes conflict (`/published/personality` next to `/{id}/...`):
    /// building the router is the check, no server needed.
    #[test]
    fn the_twelve_routes_do_not_conflict() {
        let _ = routes();
    }

    #[test]
    fn a_template_over_the_limit_or_with_unknown_names_is_refused_with_the_ts_message() {
        let mut f = Fields::new();
        validate_template(
            &mut f,
            "{{assistant.name}} {{x.y}} {{x.y}}",
            "/templateMarkdown",
        );
        let err = f.finish().unwrap_err();
        assert_eq!(
            err.errors[0].detail,
            "Template references placeholders outside the whitelist: x.y"
        );
        let mut f = Fields::new();
        validate_template(&mut f, &"a".repeat(MAX_TEMPLATE_CHARS + 1), "/t");
        assert!(f.finish().is_err());
        let mut f = Fields::new();
        validate_template(&mut f, &"a".repeat(MAX_TEMPLATE_CHARS), "/t");
        assert!(f.finish().is_ok());
    }

    #[test]
    fn a_failed_chat_flow_is_never_told_as_a_reading_failure() {
        const FAILED: &str =
            "No se pudo obtener respuesta del flujo del asistente. Probá de nuevo.";
        for (cause, status, code, detail) in [
            (
                OutboundError::NotConfigured(Target::N8n),
                503,
                "UPSTREAM_NOT_CONFIGURED",
                "El flujo del asistente no está configurado.",
            ),
            (
                OutboundError::Timeout(Target::N8n),
                504,
                "UPSTREAM_TIMEOUT",
                FAILED,
            ),
            (
                OutboundError::Unreachable(Target::N8n),
                502,
                "UPSTREAM_ERROR",
                FAILED,
            ),
        ] {
            let api = chat_flow_error(cause);
            assert_eq!(
                (api.status.as_u16(), api.code, api.detail.as_str()),
                (status, code, detail)
            );
        }
    }
}
