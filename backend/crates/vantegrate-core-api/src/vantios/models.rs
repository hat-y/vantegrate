//! The models VantiOS can use (S14): OpenRouter's catalogue (tool-capable models with real
//! prices, cached 24 h by `ModelCatalog`) or, when that is not available, the built-in table of
//! `pricing.rs`. Used by `GET /admin/vantios/models`, by the settings validation and to price
//! every call of the ledger.

use chrono::{DateTime, Utc};
use vantegrate_core_types::vantios::{VantiosModelCatalogDto, VantiosModelDto, VantiosModelSource};

use super::pricing::{self, BUILTIN, Price};
use crate::app::AppState;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelEntry {
    pub id: String,
    pub name: String,
    pub context_length: Option<u32>,
    pub price: Price,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelList {
    pub models: Vec<ModelEntry>,
    pub source: VantiosModelSource,
    pub fetched_at: DateTime<Utc>,
}

impl ModelList {
    pub fn contains(&self, id: &str) -> bool {
        self.models.iter().any(|m| m.id == id)
    }

    /// The built-in table as a list.
    pub fn fallback(now: DateTime<Utc>) -> Self {
        Self {
            models: BUILTIN
                .iter()
                .map(|m| ModelEntry {
                    id: m.id.to_string(),
                    name: m.name.to_string(),
                    context_length: m.context_length,
                    price: m.price,
                })
                .collect(),
            source: VantiosModelSource::Fallback,
            fetched_at: now,
        }
    }

    pub fn dto(&self) -> VantiosModelCatalogDto {
        VantiosModelCatalogDto {
            source: self.source,
            fetched_at: self.fetched_at.to_rfc3339(),
            models: self
                .models
                .iter()
                .map(|m| VantiosModelDto {
                    id: m.id.clone(),
                    name: m.name.clone(),
                    context_length: m.context_length,
                    input_micro_usd_per_mtok: to_i64(m.price.input),
                    output_micro_usd_per_mtok: to_i64(m.price.output),
                    input_price_display: price_display(m.price.input),
                    output_price_display: price_display(m.price.output),
                })
                .collect(),
        }
    }
}

fn to_i64(v: u64) -> i64 {
    i64::try_from(v).unwrap_or(i64::MAX)
}

/// `100000` (micro-USD per 1M tokens) as `US$ 0,10`: at least two decimals, as many more as the
/// price needs (up to six), comma decimal separator. Integer math only.
pub fn price_display(micro_per_mtok: u64) -> String {
    let whole = micro_per_mtok / 1_000_000;
    let frac = micro_per_mtok % 1_000_000;
    let mut decimals = format!("{frac:06}");
    while decimals.len() > 2 && decimals.ends_with('0') {
        decimals.pop();
    }
    format!("US$ {whole},{decimals}")
}

/// The list for Setup and validation: waits for a refresh when the copy is older than 24 h.
pub async fn load(state: &AppState) -> ModelList {
    let snapshot = state.outbound.model_catalog().fresh().await;
    from_snapshot(snapshot.as_deref(), |_| true)
}

/// [`load`] without the models that cannot look at a document.
pub async fn load_with_images(state: &AppState) -> ModelList {
    let snapshot = state.outbound.model_catalog().fresh().await;
    from_snapshot(snapshot.as_deref(), |m| m.accepts_images())
}

fn from_snapshot(
    snapshot: Option<&vantegrate_core_outbound::CatalogSnapshot>,
    offered: impl Fn(&vantegrate_core_outbound::CatalogModel) -> bool,
) -> ModelList {
    match snapshot {
        Some(s) => ModelList {
            models: s
                .models
                .iter()
                .filter(|m| offered(m))
                .map(|m| ModelEntry {
                    id: m.id.clone(),
                    name: m.name.clone(),
                    context_length: m.context_length,
                    price: pricing::price_of_catalog(m),
                })
                .collect(),
            source: VantiosModelSource::Openrouter,
            fetched_at: s.fetched_at.into(),
        },
        None => ModelList::fallback(Utc::now()),
    }
}

/// The price a call of `model` is charged: the catalogue's, else the built-in table's, else the
/// rate of the most expensive built-in model. Never makes the chat wait for a refresh once a copy
/// exists (a stale one is used and refreshed in the background).
pub async fn price_for(state: &AppState, model: &str) -> Price {
    let snapshot = state.outbound.model_catalog().current().await;
    price_in(snapshot.as_deref(), model)
}

/// Whether `model` can take images. Only a catalogue that says it does not (its
/// `input_modalities` has no `image`) answers no: a model the catalogue does not list, or does not
/// describe, gets the benefit of the doubt.
pub async fn accepts_images(state: &AppState, model: &str) -> bool {
    let snapshot = state.outbound.model_catalog().current().await;
    snapshot
        .as_deref()
        .and_then(|s| s.find(model))
        .is_none_or(vantegrate_core_outbound::CatalogModel::accepts_images)
}

fn price_in(snapshot: Option<&vantegrate_core_outbound::CatalogSnapshot>, model: &str) -> Price {
    snapshot
        .and_then(|s| s.find(model))
        .map_or_else(|| pricing::price_of(model), pricing::price_of_catalog)
}

#[cfg(test)]
mod tests {
    use std::time::SystemTime;

    use vantegrate_core_outbound::{CatalogModel, CatalogSnapshot};

    use super::*;

    fn snapshot() -> CatalogSnapshot {
        CatalogSnapshot {
            models: vec![CatalogModel {
                id: "openai/gpt-6-luna".into(),
                name: "GPT-6 Luna".into(),
                context_length: Some(400_000),
                input_micro_per_mtok: 100_000,
                cached_input_micro_per_mtok: 10_000,
                output_micro_per_mtok: 500_000,
                input_modalities: vec![],
            }],
            fetched_at: SystemTime::UNIX_EPOCH,
        }
    }

    #[test]
    fn prices_display_with_two_to_six_decimals_and_a_comma() {
        assert_eq!(price_display(0), "US$ 0,00");
        assert_eq!(price_display(100_000), "US$ 0,10");
        assert_eq!(price_display(500_000), "US$ 0,50");
        assert_eq!(price_display(1_250_000), "US$ 1,25");
        assert_eq!(price_display(12_345), "US$ 0,012345");
        assert_eq!(price_display(75_000_000), "US$ 75,00");
    }

    #[test]
    fn a_catalogue_list_carries_its_source_prices_and_time() {
        let list = from_snapshot(Some(&snapshot()), |_| true);
        assert_eq!(list.source, VantiosModelSource::Openrouter);
        assert_eq!(list.fetched_at.to_rfc3339(), "1970-01-01T00:00:00+00:00");
        let dto = list.dto();
        assert_eq!(dto.models.len(), 1);
        assert_eq!(dto.models[0].id, "openai/gpt-6-luna");
        assert_eq!(dto.models[0].context_length, Some(400_000));
        assert_eq!(dto.models[0].input_micro_usd_per_mtok, 100_000);
        assert_eq!(dto.models[0].output_micro_usd_per_mtok, 500_000);
        assert_eq!(dto.models[0].output_price_display, "US$ 0,50");
        assert!(list.contains("openai/gpt-6-luna"));
        assert!(
            !list.contains("google/gemini-2.5-flash"),
            "only what the catalogue has"
        );
    }

    #[test]
    fn without_a_catalogue_the_list_is_the_builtin_table_with_the_default_model() {
        let list = from_snapshot(None, |_| true);
        assert_eq!(list.source, VantiosModelSource::Fallback);
        for id in [
            "openai/gpt-6-luna",
            "google/gemini-2.5-flash-lite",
            "google/gemini-2.5-pro",
        ] {
            assert!(list.contains(id), "{id}");
        }
    }

    #[test]
    fn a_call_is_priced_by_the_catalogue_then_the_table_then_the_highest_rate() {
        let snap = snapshot();
        let luna = price_in(Some(&snap), "openai/gpt-6-luna");
        assert_eq!(
            (luna.input, luna.cached_input, luna.output),
            (100_000, 10_000, 500_000)
        );
        // Not in the catalogue but in the table.
        assert_eq!(
            price_in(Some(&snap), "google/gemini-2.5-flash"),
            pricing::price_of("google/gemini-2.5-flash")
        );
        // In neither: the highest built-in rate, with or without a catalogue.
        let unknown = price_in(Some(&snap), "vendor/new");
        assert_eq!(unknown, pricing::price_of("google/gemini-2.5-pro"));
        assert_eq!(price_in(None, "vendor/new"), unknown);
        // No catalogue: the table (luna at its built-in price).
        assert_eq!(
            price_in(None, "openai/gpt-6-luna"),
            pricing::price_of("openai/gpt-6-luna")
        );
    }
}
