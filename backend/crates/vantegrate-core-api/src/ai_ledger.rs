//! The AI spend of the applications outside VantiOS, one ledger row per answered call.
//!
//! The app and the source come from the code that made the call, never from the client. A cost the
//! provider did not report is stored as unknown, not as free.

use serde_json::Value;
use uuid::Uuid;
use vantegrate_core_outbound::{ChatCompletion, usd_to_micro};
use vantegrate_core_store::{Store, StoreError, TenantContext, vantios::AiUsageEntry};
use vantegrate_core_types::arconte::ArconteProcessing;

/// The model of a call whose flow did not say which one it used.
pub(crate) const UNKNOWN_MODEL: &str = "unknown";
const MAX_MODEL_CHARS: usize = 200;

/// Who a call belongs to.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Spend {
    pub app: &'static str,
    pub source: &'static str,
    pub user_id: Option<Uuid>,
}

pub(crate) const ARCONTE_READ: Spend = Spend {
    app: "arconte",
    source: "arconte_read",
    user_id: None,
};
pub(crate) const CHAT_BOT: Spend = Spend {
    app: "sellium",
    source: "chat_bot",
    user_id: None,
};

impl Spend {
    pub(crate) fn arconte_test(user: Uuid) -> Self {
        Self::of("arconte", "arconte_test", user)
    }
    /// A test of the Laboratory over an agent of `app`: no figure of the company counts it (0106).
    pub(crate) fn lab_test(app: &'static str, user: Uuid) -> Self {
        Self::of(app, "lab_test", user)
    }
    pub(crate) fn chat_summary(user: Uuid) -> Self {
        Self::of("sellium", "chat_summary", user)
    }
    pub(crate) fn assistant_test(user: Uuid) -> Self {
        Self::of("sellium", "assistant_test", user)
    }
    fn of(app: &'static str, source: &'static str, user: Uuid) -> Self {
        Self {
            app,
            source,
            user_id: Some(user),
        }
    }

    fn entry(
        self,
        model: Option<&str>,
        tokens_in: Option<i32>,
        tokens_out: Option<i32>,
        cost_micro_usd: Option<i64>,
    ) -> AiUsageEntry {
        let model: String = model
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .unwrap_or(UNKNOWN_MODEL)
            .chars()
            // The database refuses a NUL, and the whole row would be lost.
            .filter(|c| *c != '\0')
            .take(MAX_MODEL_CHARS)
            .collect();
        AiUsageEntry {
            user_id: self.user_id,
            run_id: None,
            app: self.app.to_string(),
            source: self.source.to_string(),
            model,
            tokens_in: tokens_in.unwrap_or(0),
            tokens_cached: 0,
            tokens_out: tokens_out.unwrap_or(0),
            cost_micro_usd: cost_micro_usd.unwrap_or(0),
            cost_known: cost_micro_usd.is_some(),
        }
    }

    /// A call answered by OpenRouter.
    pub(crate) fn completion(self, done: &ChatCompletion) -> AiUsageEntry {
        let tokens = |n: Option<f64>| n.map(|n| n.clamp(0.0, f64::from(i32::MAX)) as i32);
        self.entry(
            done.model.as_deref(),
            tokens(done.prompt_tokens),
            tokens(done.completion_tokens),
            done.cost_micro_usd,
        )
    }

    /// A call the assistant's flow made through the gateway, stored under its turn. `usage` is the
    /// provider's object, `Null` when it sent none.
    pub(crate) fn gateway(self, turn: Uuid, model: &str, usage: &Value) -> AiUsageEntry {
        let tokens = |v: &Value| v.as_u64().map(|n| i32::try_from(n).unwrap_or(i32::MAX));
        let cost = usage["cost"].as_f64().filter(|c| *c >= 0.0);
        let mut entry = self.entry(
            Some(model),
            tokens(&usage["prompt_tokens"]),
            tokens(&usage["completion_tokens"]),
            cost.map(usd_to_micro),
        );
        entry.tokens_cached = tokens(&usage["prompt_tokens_details"]["cached_tokens"]).unwrap_or(0);
        entry.run_id = Some(turn);
        entry
    }

    /// A call reported as a `procesamiento`: a document read, or an n8n flow's answer.
    pub(crate) fn processing(self, p: &ArconteProcessing) -> AiUsageEntry {
        let cost = p.costo_usd.as_deref().and_then(|c| c.parse::<f64>().ok());
        self.entry(
            Some(&p.modelo),
            p.tokens_entrada,
            p.tokens_salida,
            cost.map(usd_to_micro),
        )
    }

    /// An answer of the assistant's n8n flow. The flow may report `procesamiento` (`modelo`, `tokens_entrada`, `tokens_salida`, `costo_usd`); without it the use counts
    /// with an unknown cost.
    pub(crate) fn flow(self, body: Option<&Value>) -> AiUsageEntry {
        let reported = crate::arconte::processing_of(body, UNKNOWN_MODEL, "");
        self.processing(&reported)
    }
}

/// Stores the rows in their own transaction: the calls are billed whatever happens next. A row that
/// cannot be stored is logged and never fails what the person or the job was doing.
pub(crate) async fn record(store: &Store, tenant: &TenantContext, entries: &[AiUsageEntry]) {
    if entries.is_empty() {
        return;
    }
    let stored: Result<(), StoreError> = async {
        let mut tx = store.begin_tenant(tenant).await?;
        for entry in entries {
            tx.insert_ai_usage(entry).await?;
        }
        tx.commit().await
    }
    .await;
    if let Err(e) = stored {
        tracing::error!(event = "ai.ledger.not_stored", tenant = %tenant.slug(), rows = entries.len(), error = %e);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_flow_that_reports_its_cost_is_stored_with_it() {
        let body = json!([{ "output": "Hola", "procesamiento": {
            "modelo": "m/real", "tokens_entrada": 900, "tokens_salida": 40, "costo_usd": 0.00123 } }]);
        let e = CHAT_BOT.flow(Some(&body));
        assert_eq!((e.app.as_str(), e.source.as_str()), ("sellium", "chat_bot"));
        assert_eq!(
            (e.model.as_str(), e.tokens_in, e.tokens_out),
            ("m/real", 900, 40)
        );
        assert_eq!((e.cost_micro_usd, e.cost_known), (1230, true));
    }

    #[test]
    fn a_flow_that_reports_nothing_counts_as_a_use_of_unknown_cost() {
        for body in [
            json!({ "output": "Hola" }),
            json!({ "procesamiento": { "costo_usd": -1 } }),
        ] {
            let e = CHAT_BOT.flow(Some(&body));
            assert_eq!(
                (e.model.as_str(), e.cost_micro_usd, e.cost_known),
                (UNKNOWN_MODEL, 0, false)
            );
        }
    }

    #[test]
    fn a_reported_cost_of_zero_is_known() {
        let e = CHAT_BOT.flow(Some(&json!({ "procesamiento": { "costo_usd": 0 } })));
        assert_eq!((e.cost_micro_usd, e.cost_known), (0, true));
    }
}
