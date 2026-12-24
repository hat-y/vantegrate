//! What surrounds the turn loop: quota and model choice, the prompt of a run, the sliding window
//! of past turns, and the Postgres-backed [`RunStore`].

use axum::http::StatusCode;
use chrono::{DateTime, Utc};
use serde_json::Value;
use uuid::Uuid;
use vantegrate_core_outbound::LlmMessage;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::vantios::{
    AiAppModels, AiMessage, AiProfile, AiSettings, AiUsageEntry, next_month_start,
};
use vantegrate_core_store::vantios_conversations::ToolCallRow;
use vantegrate_core_types::vantios::VantiosToolTraceDto;

use super::turn::{Finalized, RunStore, StoreFailed};
use crate::app::AppState;
use crate::error::ApiError;
use crate::vantios::SseEvent;
use crate::vantios_prompt::{
    AppAddenda, ComposedPrompt, PromptInput, RuntimeContext, TenantProfile, VantiosApp, compose,
};

/// Past turns (a user message and the answer) the model sees.
pub const WINDOW_TURNS: usize = 10;
/// 1 USD cent in micro-USD.
const MICRO_PER_CENT: i64 = 10_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelChoice {
    pub model: String,
    /// The monthly budget is spent and the tenant's policy is to keep going with the light model.
    pub degraded: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gate {
    Disabled,
    /// The tenant's monthly budget is spent and the policy is `pause`.
    Paused,
    /// This person's own monthly cap is reached and the policy is `pause` (S15).
    UserPaused,
}

/// Standard model by default; the light one when the budget of the tenant, or the cap of this
/// person, is spent and the policy is `degrade`; nothing when VantiOS is disabled or the policy is
/// `pause` and either is spent. The tenant budget is checked first, so its answer wins when both
/// are spent. `user_spent_micro_usd` is the caller's own month; no cap per person (`None`) never
/// limits anybody, and other people's spending never counts against this one.
pub fn choose_model(
    settings: &AiSettings,
    spent_micro_usd: i64,
    user_spent_micro_usd: i64,
) -> Result<ModelChoice, Gate> {
    choose_app_model(settings, None, spent_micro_usd, user_spent_micro_usd)
}

/// [`choose_model`] inside an app (S13): the models the tenant chose for that app, when it chose
/// any, replace the standard and light ones of `settings` (Consumo y topes). The budget, the cap per
/// person and the pause/degrade policy are the tenant's and do not change; degrading uses the light
/// model of the app.
pub fn choose_app_model(
    settings: &AiSettings,
    app_models: Option<&AiAppModels>,
    spent_micro_usd: i64,
    user_spent_micro_usd: i64,
) -> Result<ModelChoice, Gate> {
    let (standard_model, light_model) = match app_models {
        Some(m) => (&m.standard_model, &m.light_model),
        None => (&settings.standard_model, &settings.light_model),
    };
    if !settings.enabled {
        return Err(Gate::Disabled);
    }
    let tenant_spent = settings
        .monthly_budget_cents
        .is_some_and(|cap| spent_micro_usd >= cap.saturating_mul(MICRO_PER_CENT));
    let user_spent = settings
        .user_monthly_cap_cents
        .is_some_and(|cap| user_spent_micro_usd >= cap.saturating_mul(MICRO_PER_CENT));
    if !tenant_spent && !user_spent {
        return Ok(ModelChoice {
            model: standard_model.clone(),
            degraded: false,
        });
    }
    if settings.cap_policy == "pause" {
        return Err(if tenant_spent {
            Gate::Paused
        } else {
            Gate::UserPaused
        });
    }
    Ok(ModelChoice {
        model: light_model.clone(),
        degraded: true,
    })
}

pub fn gate_error(gate: Gate, now: DateTime<Utc>) -> ApiError {
    match gate {
        Gate::Disabled => ApiError::new(
            StatusCode::FORBIDDEN,
            "VANTIOS_DISABLED",
            "VantiOS está desactivado para esta organización.",
        ),
        Gate::Paused => {
            let mut e = ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "VANTIOS_QUOTA_EXHAUSTED",
                "Se agotó el cupo mensual de VantiOS. Vuelve a estar disponible el mes próximo o cuando un administrador amplíe el cupo.",
            );
            e.retry_after = Some(seconds_until_next_month(now));
            e
        }
        Gate::UserPaused => {
            let mut e = ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "VANTIOS_USER_QUOTA_EXHAUSTED",
                "Llegaste a tu tope mensual de VantiOS. Vuelve a estar disponible el mes próximo o cuando un administrador amplíe el tope por persona.",
            );
            e.retry_after = Some(seconds_until_next_month(now));
            e
        }
    }
}

/// Seconds until the first instant of the next Buenos Aires month (the month of every VantiOS
/// limit), at least 1.
pub(crate) fn seconds_until_next_month(now: DateTime<Utc>) -> u64 {
    u64::try_from((next_month_start(now) - now).num_seconds())
        .unwrap_or(1)
        .max(1)
}

/// The last [`WINDOW_TURNS`] turns as model messages. Rows that are not a user or assistant message
/// are skipped, and the window starts at a user message.
pub fn history_window(messages: &[AiMessage]) -> Vec<LlmMessage> {
    let mut chat: Vec<LlmMessage> = messages
        .iter()
        .filter_map(|m| match m.role.as_str() {
            "user" => Some(LlmMessage::User {
                content: m.content.clone(),
            }),
            "assistant" => Some(LlmMessage::Assistant {
                content: m.content.clone(),
                tool_calls: Vec::new(),
            }),
            _ => None,
        })
        .collect();
    let keep = WINDOW_TURNS * 2;
    if chat.len() > keep {
        chat.drain(..chat.len() - keep);
    }
    while matches!(chat.first(), Some(LlmMessage::Assistant { .. })) {
        chat.remove(0);
    }
    chat
}

fn non_blank(text: &str) -> Option<String> {
    (!text.trim().is_empty()).then(|| text.to_string())
}

/// The system messages of a run: core, published client profile, app base plus the client's
/// addendum for that app, and the context of the moment.
pub fn system_messages(
    profile: Option<&AiProfile>,
    app: VantiosApp,
    runtime: &RuntimeContext,
) -> Vec<LlmMessage> {
    compose_prompt(profile, app, runtime).system_messages()
}

/// The layered prompt of a run (the playground also reports the tokens of each layer).
pub fn compose_prompt(
    profile: Option<&AiProfile>,
    app: VantiosApp,
    runtime: &RuntimeContext,
) -> ComposedPrompt {
    let tenant_profile = profile.map(|p| TenantProfile {
        about: non_blank(&p.content.about),
        glossary: non_blank(&p.content.glossary),
        business_rules: non_blank(&p.content.business_rules),
        tone: non_blank(&p.content.tone),
        tone_note: non_blank(&p.content.tone_note),
    });
    let addendum = |slug: &str| {
        profile
            .and_then(|p| p.content.app_addenda.get(slug))
            .and_then(Value::as_str)
            .and_then(non_blank)
    };
    let addenda = AppAddenda {
        arconte: addendum("arconte"),
        sellium: addendum("sellium"),
    };
    compose(&PromptInput {
        profile: tenant_profile.as_ref(),
        app,
        addenda: &addenda,
        runtime,
    })
}

/// Writes events and the final rows of one run to Postgres, each in its own short transaction (no
/// connection is held while the model is streaming).
pub struct DbRunStore {
    pub state: AppState,
    pub tenant: TenantContext,
    pub thread_id: Uuid,
    pub run_id: Uuid,
    pub user_id: Uuid,
    /// The application the person was in, as the server resolved it.
    pub app: Option<VantiosApp>,
}

fn token_column(tokens: u64) -> i32 {
    i32::try_from(tokens).unwrap_or(i32::MAX)
}

impl DbRunStore {
    async fn try_persist(&self, events: &[SseEvent]) -> Result<(), ApiError> {
        let mut tx = self
            .state
            .store
            .begin_tenant(&self.tenant)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        for e in events {
            tx.insert_ai_run_event(self.thread_id, self.run_id, e.seq, &e.event, &e.data)
                .await
                .map_err(|e| ApiError::internal(&e))?;
        }
        tx.commit().await.map_err(|e| ApiError::internal(&e))
    }

    async fn try_finalize(&self, done: &Finalized) -> Result<(), ApiError> {
        let mut tx = self
            .state
            .store
            .begin_tenant(&self.tenant)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        if let Some(content) = &done.content {
            let trace = trace_json(&done.trace);
            let reports = serde_json::to_value(&done.visual_reports)
                .unwrap_or_else(|_| Value::Array(Vec::new()));
            tx.insert_ai_message_with_reports(
                done.message_id,
                self.thread_id,
                "assistant",
                content,
                &trace,
                &reports,
            )
            .await
            .map_err(|e| ApiError::internal(&e))?;
        }
        for call in &done.ledger {
            tx.insert_ai_usage(&AiUsageEntry {
                user_id: Some(self.user_id),
                run_id: Some(self.run_id),
                app: self.app.map_or("vantios", |a| a.slug()).into(),
                source: "chat_web".into(),
                model: call.model.clone(),
                tokens_in: token_column(call.tokens_in),
                tokens_cached: token_column(call.tokens_cached),
                tokens_out: token_column(call.tokens_out),
                cost_micro_usd: call.cost_micro_usd,
                cost_known: true,
            })
            .await
            .map_err(|e| ApiError::internal(&e))?;
        }
        tx.commit().await.map_err(|e| ApiError::internal(&e))
    }
}

impl DbRunStore {
    async fn try_store_tool_calls(&self, done: &Finalized) -> Result<(), ApiError> {
        if done.tool_calls.is_empty() {
            return Ok(());
        }
        let mut tx = self
            .state
            .store
            .begin_tenant(&self.tenant)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        for call in &done.tool_calls {
            tx.insert_ai_tool_call(
                self.thread_id,
                &ToolCallRow {
                    run_id: self.run_id,
                    call_id: call.call_id.clone(),
                    tool: call.tool.clone(),
                    arguments: call.arguments.clone(),
                    result: call.result.clone(),
                    result_truncated: call.result_truncated,
                },
            )
            .await
            .map_err(|e| ApiError::internal(&e))?;
        }
        tx.commit().await.map_err(|e| ApiError::internal(&e))
    }
}

fn trace_json(trace: &[VantiosToolTraceDto]) -> Value {
    serde_json::to_value(trace).unwrap_or_else(|_| Value::Array(Vec::new()))
}

impl RunStore for DbRunStore {
    async fn persist_events(&mut self, events: &[SseEvent]) -> Result<(), StoreFailed> {
        self.try_persist(events).await.map_err(|_| {
            tracing::warn!(
                thread_id = %self.thread_id,
                run_id = %self.run_id,
                events = events.len(),
                "vantios: run events not persisted"
            );
            StoreFailed
        })
    }

    async fn finalize(&mut self, done: Finalized) -> Result<(), StoreFailed> {
        let saved = self.try_finalize(&done).await.map_err(|_| StoreFailed);
        // Diagnosis data (S27) is best effort and never part of the answer's transaction: failing
        // to keep what a tool returned must not fail the person's turn.
        // Only after the answer was stored: otherwise they would be orphan rows.
        if saved.is_ok()
            && let Err(error) = self.try_store_tool_calls(&done).await
        {
            tracing::warn!(
                thread_id = %self.thread_id,
                run_id = %self.run_id,
                ?error,
                "vantios: tool call details not stored"
            );
        }
        saved
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use vantegrate_core_store::vantios::AiProfileContent;

    fn settings(budget_cents: i64, policy: &str) -> AiSettings {
        AiSettings {
            monthly_budget_cents: Some(budget_cents),
            cap_policy: policy.into(),
            ..AiSettings::default()
        }
    }

    #[test]
    fn without_a_general_cap_nothing_is_spent_out_and_a_cap_of_zero_allows_nothing() {
        let none = AiSettings {
            monthly_budget_cents: None,
            ..settings(100, "pause")
        };
        assert!(!choose_model(&none, i64::MAX, 0).unwrap().degraded);
        assert_eq!(choose_model(&settings(0, "pause"), 0, 0), Err(Gate::Paused));
    }

    #[test]
    fn the_standard_model_is_used_under_budget_and_the_light_one_when_degraded() {
        let under = choose_model(&settings(100, "degrade"), 999_999, 0).unwrap();
        assert_eq!(under.model, "openai/gpt-6-luna", "the platform default");
        assert!(!under.degraded);
        // 100 cents = 1_000_000 micro-USD: reaching the budget exactly is "spent".
        let spent = choose_model(&settings(100, "degrade"), 1_000_000, 0).unwrap();
        assert_eq!(spent.model, "google/gemini-2.5-flash-lite");
        assert!(spent.degraded);
    }

    fn arconte_models() -> AiAppModels {
        AiAppModels {
            standard_model: "vendor/arconte-main".into(),
            light_model: "vendor/arconte-light".into(),
        }
    }

    #[test]
    fn the_app_models_win_over_the_tenant_ones_and_the_tenant_ones_over_the_default() {
        let tenant = AiSettings {
            standard_model: "vendor/tenant-main".into(),
            light_model: "vendor/tenant-light".into(),
            ..settings(100, "degrade")
        };
        let app = arconte_models();
        let own = choose_app_model(&tenant, Some(&app), 0, 0).unwrap();
        assert_eq!(own.model, "vendor/arconte-main");
        let without = choose_app_model(&tenant, None, 0, 0).unwrap();
        assert_eq!(without.model, "vendor/tenant-main");
        assert_eq!(without, choose_model(&tenant, 0, 0).unwrap());
        let default = choose_app_model(&settings(100, "degrade"), None, 0, 0).unwrap();
        assert_eq!(default.model, "openai/gpt-6-luna");
    }

    #[test]
    fn degrading_uses_the_light_model_of_the_app_and_pausing_and_disabling_are_unchanged() {
        let app = arconte_models();
        let degraded =
            choose_app_model(&settings(100, "degrade"), Some(&app), 1_000_000, 0).unwrap();
        assert_eq!(degraded.model, "vendor/arconte-light");
        assert!(degraded.degraded);
        assert_eq!(
            choose_app_model(&settings(100, "pause"), Some(&app), 1_000_000, 0),
            Err(Gate::Paused)
        );
        let off = AiSettings {
            enabled: false,
            ..AiSettings::default()
        };
        assert_eq!(
            choose_app_model(&off, Some(&app), 0, 0),
            Err(Gate::Disabled)
        );
    }

    #[test]
    fn a_spent_budget_with_pause_and_a_disabled_tenant_are_refused() {
        assert_eq!(
            choose_model(&settings(100, "pause"), 1_000_000, 0),
            Err(Gate::Paused)
        );
        assert!(choose_model(&settings(100, "pause"), 10, 0).is_ok());
        let off = AiSettings {
            enabled: false,
            ..AiSettings::default()
        };
        assert_eq!(choose_model(&off, 0, 0), Err(Gate::Disabled));
        let now = Utc.with_ymd_and_hms(2026, 12, 11, 10, 0, 0).unwrap();
        let paused = gate_error(Gate::Paused, now);
        assert_eq!(paused.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(paused.retry_after, Some(20 * 86_400 + 17 * 3_600));
        assert!(paused.detail.contains("cupo"));
        assert_eq!(
            gate_error(Gate::Disabled, now).status,
            StatusCode::FORBIDDEN
        );
    }

    fn capped(cap_cents: Option<i64>, policy: &str) -> AiSettings {
        AiSettings {
            user_monthly_cap_cents: cap_cents,
            ..settings(10_000, policy)
        }
    }

    #[test]
    fn a_person_over_their_cap_is_degraded_or_paused_by_the_tenant_policy() {
        // 50 cents = 500_000 micro-USD; the tenant budget (100 USD) is far from spent.
        let under = choose_model(&capped(Some(50), "degrade"), 1_000_000, 499_999).unwrap();
        assert_eq!(under.model, "openai/gpt-6-luna");
        assert!(!under.degraded);
        let at_cap = choose_model(&capped(Some(50), "degrade"), 1_000_000, 500_000).unwrap();
        assert_eq!(at_cap.model, "google/gemini-2.5-flash-lite");
        assert!(at_cap.degraded);
        assert_eq!(
            choose_model(&capped(Some(50), "pause"), 1_000_000, 500_000),
            Err(Gate::UserPaused)
        );
        assert!(choose_model(&capped(Some(50), "pause"), 1_000_000, 499_999).is_ok());
    }

    #[test]
    fn no_cap_per_person_never_limits_and_the_tenant_budget_still_wins() {
        let huge = i64::MAX;
        assert!(
            !choose_model(&capped(None, "pause"), 0, huge)
                .unwrap()
                .degraded
        );
        // Both spent: the tenant's answer (the budget is checked first).
        assert_eq!(
            choose_model(&capped(Some(50), "pause"), 100_000_000, 500_000),
            Err(Gate::Paused)
        );
        // Only the tenant spent, person under their cap: still the tenant's.
        assert_eq!(
            choose_model(&capped(Some(50), "pause"), 100_000_000, 0),
            Err(Gate::Paused)
        );
        // A cap of 0 blocks from the first call, like a budget of 0.
        assert_eq!(
            choose_model(&capped(Some(0), "pause"), 0, 0),
            Err(Gate::UserPaused)
        );
        // Disabled beats everything.
        let off = AiSettings {
            enabled: false,
            ..capped(Some(50), "pause")
        };
        assert_eq!(choose_model(&off, 0, 0), Err(Gate::Disabled));
    }

    #[test]
    fn the_person_quota_error_is_a_429_with_its_own_code_and_a_retry_after() {
        let now = Utc.with_ymd_and_hms(2026, 12, 11, 10, 0, 0).unwrap();
        let e = gate_error(Gate::UserPaused, now);
        assert_eq!(e.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(e.code, "VANTIOS_USER_QUOTA_EXHAUSTED");
        assert_eq!(e.retry_after, Some(20 * 86_400 + 17 * 3_600));
        assert!(e.detail.contains("tope"));
        assert_ne!(e.code, gate_error(Gate::Paused, now).code);
    }

    #[test]
    fn retry_after_points_to_the_next_buenos_aires_month_start() {
        let at = |h, m| Utc.with_ymd_and_hms(2026, 12, 1, h, m, 0).unwrap();
        // 02:30Z is still 30 November there: December starts in 30 minutes (03:00Z).
        for gate in [Gate::Paused, Gate::UserPaused] {
            assert_eq!(gate_error(gate, at(2, 30)).retry_after, Some(1_800));
            // 03:00Z is December: the next month is January 1st 03:00Z, 31 days later.
            assert_eq!(gate_error(gate, at(3, 0)).retry_after, Some(31 * 86_400));
        }
    }

    fn msg(role: &str, text: &str) -> AiMessage {
        AiMessage {
            id: Uuid::now_v7(),
            role: role.into(),
            content: text.into(),
            tool_trace: Value::Array(vec![]),
            created_at: Utc::now(),
            voice_seconds: None,
            visual_reports: Value::Array(vec![]),
        }
    }

    #[test]
    fn the_window_keeps_the_last_ten_turns_and_starts_at_a_user_message() {
        let mut all = Vec::new();
        for i in 0..15 {
            all.push(msg("user", &format!("u{i}")));
            all.push(msg("assistant", &format!("a{i}")));
        }
        all.push(msg("tool", "ignored"));
        let window = history_window(&all);
        assert_eq!(window.len(), 20);
        assert_eq!(
            window[0],
            LlmMessage::User {
                content: "u5".into()
            }
        );
        let odd = history_window(&[msg("assistant", "huérfano"), msg("user", "hola")]);
        assert_eq!(odd.len(), 1);
    }

    #[test]
    fn the_prompt_carries_the_published_profile_and_only_the_active_app_addendum() {
        let profile = AiProfile {
            id: Uuid::now_v7(),
            version: 3,
            status: "published".into(),
            content: AiProfileContent {
                about: "Distribuidora de bebidas".into(),
                app_addenda: serde_json::json!({"arconte": "Mostrá el período", "sellium": "Tuteá"}),
                ..AiProfileContent::default()
            },
            created_by: None,
            created_at: Utc::now(),
            published_at: Some(Utc::now()),
        };
        let runtime = RuntimeContext {
            user_display_name: "Ana".into(),
            role_label: "Compras".into(),
            app_label: "Arconte".into(),
            tab_label: Some("Documentos".into()),
            record_id: None,
            now: Utc::now(),
            licensed_apps: vec![],
        };
        let text: String = system_messages(Some(&profile), VantiosApp::Arconte, &runtime)
            .into_iter()
            .map(|m| match m {
                LlmMessage::System { content } => content,
                _ => String::new(),
            })
            .collect::<Vec<_>>()
            .join("\n");
        assert!(text.contains("Distribuidora de bebidas"));
        assert!(text.contains("Mostrá el período"));
        assert!(!text.contains("Tuteá"));
        assert!(text.contains("Ana") && text.contains("Compras") && text.contains("Documentos"));
    }
}
