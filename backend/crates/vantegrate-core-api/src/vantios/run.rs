//! What surrounds the turn loop: quota and model choice, the prompt of a run, the sliding window
//! of past turns, and the Postgres-backed [`RunStore`].

use axum::http::StatusCode;
use chrono::{DateTime, Datelike, TimeZone, Utc};
use serde_json::Value;
use uuid::Uuid;
use vantegrate_core_outbound::LlmMessage;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::vantios::{AiMessage, AiProfile, AiSettings, AiUsageEntry};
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
    Paused,
}

/// Standard model by default; the light one when the budget is spent and the policy is `degrade`;
/// nothing when VantiOS is disabled or the budget is spent and the policy is `pause`.
pub fn choose_model(settings: &AiSettings, spent_micro_usd: i64) -> Result<ModelChoice, Gate> {
    if !settings.enabled {
        return Err(Gate::Disabled);
    }
    let budget = settings.monthly_budget_cents.saturating_mul(MICRO_PER_CENT);
    if spent_micro_usd < budget {
        return Ok(ModelChoice {
            model: settings.standard_model.clone(),
            degraded: false,
        });
    }
    if settings.cap_policy == "pause" {
        return Err(Gate::Paused);
    }
    Ok(ModelChoice {
        model: settings.light_model.clone(),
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
    }
}

fn seconds_until_next_month(now: DateTime<Utc>) -> u64 {
    let (year, month) = if now.month() == 12 {
        (now.year() + 1, 1)
    } else {
        (now.year(), now.month() + 1)
    };
    Utc.with_ymd_and_hms(year, month, 1, 0, 0, 0)
        .single()
        .map_or(3600, |next| {
            u64::try_from((next - now).num_seconds())
                .unwrap_or(1)
                .max(1)
        })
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
            tx.insert_ai_message_with_id(
                done.message_id,
                self.thread_id,
                "assistant",
                content,
                &trace,
            )
            .await
            .map_err(|e| ApiError::internal(&e))?;
        }
        for call in &done.ledger {
            tx.insert_ai_usage(&AiUsageEntry {
                user_id: Some(self.user_id),
                run_id: Some(self.run_id),
                source: "chat_web".into(),
                model: call.model.clone(),
                tokens_in: token_column(call.tokens_in),
                tokens_cached: token_column(call.tokens_cached),
                tokens_out: token_column(call.tokens_out),
                cost_micro_usd: call.cost_micro_usd,
            })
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
        self.try_finalize(&done).await.map_err(|_| StoreFailed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vantegrate_core_store::vantios::AiProfileContent;

    fn settings(budget_cents: i64, policy: &str) -> AiSettings {
        AiSettings {
            monthly_budget_cents: budget_cents,
            cap_policy: policy.into(),
            ..AiSettings::default()
        }
    }

    #[test]
    fn the_standard_model_is_used_under_budget_and_the_light_one_when_degraded() {
        let under = choose_model(&settings(100, "degrade"), 999_999).unwrap();
        assert_eq!(under.model, "google/gemini-2.5-flash");
        assert!(!under.degraded);
        // 100 cents = 1_000_000 micro-USD: reaching the budget exactly is "spent".
        let spent = choose_model(&settings(100, "degrade"), 1_000_000).unwrap();
        assert_eq!(spent.model, "google/gemini-2.5-flash-lite");
        assert!(spent.degraded);
    }

    #[test]
    fn a_spent_budget_with_pause_and_a_disabled_tenant_are_refused() {
        assert_eq!(
            choose_model(&settings(100, "pause"), 1_000_000),
            Err(Gate::Paused)
        );
        assert!(choose_model(&settings(100, "pause"), 10).is_ok());
        let off = AiSettings {
            enabled: false,
            ..AiSettings::default()
        };
        assert_eq!(choose_model(&off, 0), Err(Gate::Disabled));
        let now = Utc.with_ymd_and_hms(2026, 12, 11, 10, 0, 0).unwrap();
        let paused = gate_error(Gate::Paused, now);
        assert_eq!(paused.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(paused.retry_after, Some(20 * 86_400 + 14 * 3_600));
        assert!(paused.detail.contains("cupo"));
        assert_eq!(
            gate_error(Gate::Disabled, now).status,
            StatusCode::FORBIDDEN
        );
    }

    fn msg(role: &str, text: &str) -> AiMessage {
        AiMessage {
            id: Uuid::now_v7(),
            role: role.into(),
            content: text.into(),
            tool_trace: Value::Array(vec![]),
            created_at: Utc::now(),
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
