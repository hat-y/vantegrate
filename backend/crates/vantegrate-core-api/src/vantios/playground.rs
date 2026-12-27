//! "Probar borrador" (S6, artboard 06): `POST /api/v1/admin/vantios/playground`.
//!
//! An administrator asks a question with the DRAFT profile and picks a PERMISSION SET to answer
//! as. The answer streams with the same events as a run, preceded by one `PROMPT_REPORT` event
//! ("Ver cómo se armó": tokens per layer). Safety rules of this route:
//!
//! - the capabilities of the test are the INTERSECTION of the caller's own and the chosen set's
//!   grants: choosing a wider set never gives more than the caller already has;
//! - write tools are never offered and never run, whatever the capabilities say;
//! - nothing is stored as a thread: no thread, no message, no run events. The usage IS written
//!   to the ledger (source `playground`), so the test counts against the monthly budget.

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Instant;

use axum::body::Bytes;
use axum::extract::State;
use axum::response::Response;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use uuid::Uuid;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::new_id;
use vantegrate_core_store::vantios::AiUsageEntry;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::grants::{Action, ActionMask, CapabilitySet, Grant};
use vantegrate_core_types::modules::ARCONTE;
use vantegrate_core_types::vantios::{
    VantiosPlaygroundRequest, VantiosPromptLayerDto, VantiosPromptReportDto, VantiosToolStatus,
};

use super::admin::{VantiosAdmin, require_manage};
use super::run::{self, Gate};
use super::tools::{self, DbTools};
use super::turn::{self, ClientTx, Finalized, RunStore, StoreFailed, ToolExecutor, ToolOutput};
use super::{CLIENT_BUFFER, MAX_TEXT, RUN_DEADLINE, SseEvent, is_write_tool, live_response};
use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::navigation::assemble_navigation;
use crate::permission_sets::{begin, internal};
use crate::vantios_prompt::{
    NUCLEO_VERSION, PromptLayer, RuntimeContext, VantiosApp, licensed_app_labels,
    new_data_delimiter,
};

/// What `as_permission_set` may give the test: for each grant of the set, only the actions the
/// caller also has. Nothing the caller lacks survives, and nothing the set lacks is added.
pub(super) fn narrow(caller: &CapabilitySet, set: &[Grant]) -> CapabilitySet {
    CapabilitySet::from_grants(set.iter().filter_map(|grant| {
        let kept: Vec<Action> = grant
            .actions
            .actions()
            .into_iter()
            .filter(|a| caller.allows(grant.resource_type, &grant.resource_key, *a))
            .collect();
        (!kept.is_empty()).then(|| Grant {
            resource_type: grant.resource_type,
            resource_key: grant.resource_key.clone(),
            actions: ActionMask::of(&kept),
        })
    }))
}

/// The tools the playground may offer: the read tools the narrowed capabilities allow. A write
/// tool is dropped here and refused again by [`ReadOnly`].
pub(super) fn playground_catalog(
    modules: &[String],
    narrowed: &CapabilitySet,
) -> Vec<&'static str> {
    let mut tools = super::phase1_catalog(modules, narrowed);
    tools.retain(|name| !is_write_tool(name));
    tools
}

fn layer_key(layer: PromptLayer) -> &'static str {
    match layer {
        PromptLayer::Nucleo => "nucleo",
        PromptLayer::Perfil => "perfil",
        PromptLayer::BaseApp => "base_app",
        PromptLayer::Contexto => "contexto",
    }
}

/// Runs only the tools of `allowed`, and never a write: anything else is answered as an error
/// the model can read, without reaching the real executor.
struct ReadOnly<T> {
    inner: T,
    allowed: Vec<String>,
}

impl<T: ToolExecutor> ToolExecutor for ReadOnly<T> {
    async fn stored_arguments(&mut self, tool: &str, args: &Value) -> Value {
        self.inner.stored_arguments(tool, args).await
    }

    async fn execute(&mut self, tool: &str, args: &Value) -> ToolOutput {
        if is_write_tool(tool) || !self.allowed.iter().any(|a| a == tool) {
            let summary = "No tenés acceso a esa herramienta.".to_string();
            return ToolOutput {
                status: VantiosToolStatus::Error,
                content: format!("Error de la herramienta: {summary}"),
                summary,
                sources: Vec::new(),
                confirm: None,
                visual_report: None,
                activate_tools: Vec::new(),
            };
        }
        self.inner.execute(tool, args).await
    }
}

/// Stores nothing of the run but its cost.
struct PlaygroundStore {
    state: AppState,
    tenant: TenantContext,
    user_id: Uuid,
    run_id: Uuid,
}

impl RunStore for PlaygroundStore {
    async fn persist_events(&mut self, _events: &[SseEvent]) -> Result<(), StoreFailed> {
        Ok(())
    }

    async fn finalize(&mut self, done: Finalized) -> Result<(), StoreFailed> {
        // The write is one transaction: a failed attempt left nothing, so trying once more cannot
        // double-count. A second failure is the run's `RUN_ERROR internal`.
        with_one_retry(
            || self.write_usage(&done),
            |attempt| {
                tracing::warn!(
                    run_id = %self.run_id,
                    user_id = %self.user_id,
                    attempt,
                    "vantios: playground usage not written"
                );
            },
        )
        .await
    }
}

impl PlaygroundStore {
    async fn write_usage(&self, done: &Finalized) -> Result<(), StoreFailed> {
        let mut tx = self
            .state
            .store
            .begin_tenant(&self.tenant)
            .await
            .map_err(|_| StoreFailed)?;
        for call in &done.ledger {
            tx.insert_ai_usage(&AiUsageEntry {
                user_id: Some(self.user_id),
                run_id: Some(self.run_id),
                app: "vantios".into(),
                source: "playground".into(),
                model: call.model.clone(),
                tokens_in: i32::try_from(call.tokens_in).unwrap_or(i32::MAX),
                tokens_cached: i32::try_from(call.tokens_cached).unwrap_or(i32::MAX),
                tokens_out: i32::try_from(call.tokens_out).unwrap_or(i32::MAX),
                cost_micro_usd: call.cost_micro_usd,
                cost_known: true,
            })
            .await
            .map_err(|_| StoreFailed)?;
        }
        tx.commit().await.map_err(|_| StoreFailed)
    }
}

/// Runs `op`; when it fails, reports the failure (`on_failure(attempt)`) and runs it once more.
async fn with_one_retry<F, Fut>(mut op: F, on_failure: impl Fn(u32)) -> Result<(), StoreFailed>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<(), StoreFailed>>,
{
    for attempt in 1..=2 {
        if op().await.is_ok() {
            return Ok(());
        }
        on_failure(attempt);
    }
    Err(StoreFailed)
}

fn bad_request(pointer: &str, detail: &str) -> ApiError {
    ApiError::validation(vec![FieldError {
        pointer: pointer.into(),
        detail: detail.into(),
    }])
}

pub(super) async fn run(
    State(state): State<AppState>,
    guard: VantiosAdmin,
    body: Bytes,
) -> Result<Response, ApiError> {
    let started = Instant::now();
    let req: VantiosPlaygroundRequest = parse_json(&body)?;
    let text = req.text.trim().to_string();
    if text.is_empty() || text.chars().count() > MAX_TEXT {
        return Err(bad_request(
            "/text",
            "El mensaje está vacío o es demasiado largo",
        ));
    }
    let set_key = req.as_permission_set.trim().to_string();
    if set_key.is_empty() {
        return Err(bad_request(
            "/asPermissionSet",
            "Elegí el conjunto de permisos con el que probar.",
        ));
    }
    let app_choice = match req.app.as_deref() {
        None => None,
        Some(slug) => Some(
            VantiosApp::from_slug(slug)
                .ok_or_else(|| bad_request("/app", "La app debe ser arconte o sellium."))?,
        ),
    };
    let caller = guard.principal;
    let mut tx = begin(&state, &caller.tenant).await?;
    // Starting a model call spends money: the permission is read again inside the transaction.
    let fresh = tx
        .effective_capabilities(caller.user.id)
        .await
        .map_err(|e| internal(&e))?;
    require_manage(&fresh)?;
    let set = tx
        .find_permission_set(&set_key)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::permission_set_not_found(&set_key))?;
    let narrowed = narrow(&fresh, &set.grants);
    let tester = Principal {
        capabilities: Arc::new(narrowed.clone()),
        ..caller.clone()
    };

    let settings = tx.ai_settings().await.map_err(|e| internal(&e))?;
    let spent = tx
        .ai_usage_month_to_date_micro_usd()
        .await
        .map_err(|e| internal(&e))?;
    // A disabled VantiOS can still be tried from Setup (that is how it is configured); a spent
    // budget with the `pause` policy cannot, like the chat.
    let user_spent = tx
        .ai_usage_month_to_date_micro_usd_for_user(caller.user.id)
        .await
        .map_err(|e| internal(&e))?;
    // The playground tries what the app would do: same models as a turn of that app (S13).
    let app = app_choice.unwrap_or(if caller.modules.iter().any(|m| m == ARCONTE) {
        VantiosApp::Arconte
    } else {
        VantiosApp::Sellium
    });
    let app_models = tx
        .ai_app_models(app.slug())
        .await
        .map_err(|e| internal(&e))?;
    let model = match run::choose_app_model(&settings, app_models.as_ref(), spent, user_spent) {
        Ok(choice) => choice.model,
        Err(Gate::Disabled) => app_models
            .as_ref()
            .map_or(&settings.standard_model, |m| &m.standard_model)
            .clone(),
        Err(gate) => return Err(run::gate_error(gate, chrono::Utc::now())),
    };
    // Its spend has no app, so it is the cap of `vantios` it obeys.
    crate::ai_usage::ensure_open(&mut tx, "vantios").await?;
    let draft = tx.draft_ai_profile().await.map_err(|e| internal(&e))?;
    let (profile, profile_source) = match draft {
        Some(d) => (Some(d), "draft"),
        None => {
            let published = tx.published_ai_profile().await.map_err(|e| internal(&e))?;
            let source = if published.is_some() {
                "published"
            } else {
                "none"
            };
            (published, source)
        }
    };
    let rows = tx.navigation_rows().await.map_err(|e| internal(&e))?;
    // The tenant's own OpenRouter key when it has one, else the platform's (S12).
    let openrouter = crate::external_credentials::openrouter_for(&state, &mut tx).await?;
    drop(tx);
    let nav = assemble_navigation(&rows, &tester);

    let run_id = new_id();
    let store = PlaygroundStore {
        state: state.clone(),
        tenant: caller.tenant.clone(),
        user_id: caller.user.id,
        run_id,
    };
    let Some(provider) = openrouter.llm_provider() else {
        let event = SseEvent::from_typed(1, &turn::not_configured_event());
        return Ok(super::sse_response(&[event], run_id));
    };

    let runtime = RuntimeContext {
        user_display_name: "Prueba de instrucciones".into(),
        role_label: set.label.clone(),
        app_label: match app {
            VantiosApp::Arconte => "Arconte",
            VantiosApp::Sellium => "Sellium",
        }
        .into(),
        tab_label: None,
        record_id: None,
        now: chrono::Utc::now(),
        licensed_apps: licensed_app_labels(&tester.modules, |slug| {
            crate::navigation::app_visible(&tester, slug)
        }),
    };
    let composed = run::compose_prompt(profile.as_ref(), app, &runtime);
    let catalog = playground_catalog(&tester.modules, &narrowed);
    let report = VantiosPromptReportDto {
        profile_source: profile_source.into(),
        nucleo_version: NUCLEO_VERSION.into(),
        layers: composed
            .parts
            .iter()
            .map(|p| VantiosPromptLayerDto {
                layer: layer_key(p.layer).into(),
                label: p.layer.label().into(),
                tokens_estimate: p.tokens_estimate,
                cacheable: p.layer.is_stable(),
                content: Some(p.content.clone()),
            })
            .collect(),
        total_tokens: composed.total_tokens_estimate(),
        stable_tokens: composed.stable_tokens_estimate(),
        as_permission_set: set.key.clone(),
        tools: catalog.iter().map(|t| (*t).to_string()).collect(),
    };

    let mut messages = composed.system_messages();
    messages.push(vantegrate_core_outbound::LlmMessage::User { content: text });
    let price = super::models::price_for(&state, &model).await;
    let input = turn::RunInput {
        message_id: new_id(),
        model,
        price,
        messages,
        tools: tools::tool_defs(&catalog),
        catalog: catalog.iter().map(|n| (*n).to_string()).collect(),
        started,
        deadline: started + RUN_DEADLINE,
    };
    let mut executor = ReadOnly {
        inner: DbTools {
            state,
            principal: tester,
            nav,
            chip: None,
            delimiter: new_data_delimiter(),
            thread_id: Uuid::nil(),
            deferred_toolsets: std::collections::BTreeMap::new(),
        },
        allowed: catalog.iter().map(|n| (*n).to_string()).collect(),
    };
    let (client_tx, client_rx) = mpsc::channel::<Result<Bytes, Infallible>>(CLIENT_BUFFER);
    let first = format!(
        "id: 0\nevent: PROMPT_REPORT\ndata: {}\n\n",
        serde_json::to_string(&report).unwrap_or_else(|_| json!({}).to_string())
    );
    // The channel is empty: this cannot wait. A client that already left just does not get it.
    let _ = client_tx.try_send(Ok(Bytes::from(first)));
    let sender: ClientTx = client_tx;
    tokio::spawn(async move {
        turn::drive(&provider, &mut executor, store, sender, input).await;
    });
    Ok(live_response(client_rx, run_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use vantegrate_core_types::grants::parse_permission;

    fn grants(keys: &[&str]) -> Vec<Grant> {
        keys.iter().map(|k| parse_permission(k).unwrap()).collect()
    }

    fn caps(keys: &[&str]) -> CapabilitySet {
        CapabilitySet::from_grants(grants(keys))
    }

    #[tokio::test]
    async fn a_failed_usage_write_is_reported_and_retried_once() {
        use std::cell::Cell;
        let reported = Cell::new(0);
        let calls = Cell::new(0);
        let flaky = with_one_retry(
            || {
                calls.set(calls.get() + 1);
                let ok = calls.get() > 1;
                async move { if ok { Ok(()) } else { Err(StoreFailed) } }
            },
            |_| reported.set(reported.get() + 1),
        )
        .await;
        assert!(flaky.is_ok());
        assert_eq!((calls.get(), reported.get()), (2, 1));

        let (calls, reported) = (Cell::new(0), Cell::new(0));
        let broken = with_one_retry(
            || {
                calls.set(calls.get() + 1);
                async { Err(StoreFailed) }
            },
            |_| reported.set(reported.get() + 1),
        )
        .await;
        assert!(broken.is_err());
        assert_eq!(
            (calls.get(), reported.get()),
            (2, 2),
            "one retry, never more"
        );

        let calls = Cell::new(0);
        with_one_retry(
            || {
                calls.set(calls.get() + 1);
                async { Ok(()) }
            },
            |_| unreachable!("nothing failed"),
        )
        .await
        .unwrap();
        assert_eq!(calls.get(), 1);
    }

    #[test]
    fn the_test_capabilities_are_the_intersection_of_the_caller_and_the_set() {
        let caller = caps(&["setup:manage", "arconte_documents:read", "customers:read"]);
        // The set also holds what the caller lacks (`orders:read`) and more actions on a shared
        // resource (`customers:edit`): neither survives.
        let set = grants(&[
            "arconte_documents:read",
            "customers:read",
            "customers:edit",
            "orders:read",
        ]);
        let narrowed = narrow(&caller, &set);
        assert_eq!(
            narrowed.permissions(),
            vec!["arconte_documents:read", "customers:read"]
        );
        assert!(narrow(&caller, &grants(&["orders:read"])).is_empty());
        assert!(narrow(&caller, &[]).is_empty());
    }

    #[test]
    fn the_playground_never_offers_a_write_tool_even_with_every_capability() {
        let everything = caps(&[
            "setup:manage",
            "app.arconte:visible",
            "arconte_documents:read",
            "arconte_documents:edit",
            "tool.chat-console-read:execute",
            "tool.vantios-arconte-read:execute",
            "tool.vantios-console-read:execute",
        ]);
        let modules: Vec<String> = ["vantios", "arconte", "sellium-chat"]
            .iter()
            .map(ToString::to_string)
            .collect();
        let offered = playground_catalog(&modules, &everything);
        assert!(offered.contains(&"arconte.list_docs"));
        assert!(offered.contains(&"console.read_panel"));
        assert!(!offered.is_empty());
        assert!(offered.iter().all(|t| !is_write_tool(t)), "{offered:?}");
        assert!(!offered.contains(&"arconte.approve_doc"));
        let none = playground_catalog(&modules, &caps(&[]));
        assert!(!none.contains(&"arconte.list_docs"));
        assert!(!none.contains(&"console.read_panel"));
    }
}
