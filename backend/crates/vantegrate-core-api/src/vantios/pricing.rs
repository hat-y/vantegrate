//! Cost of one model call in micro-USD (1 USD = 1 000 000), integer math only.
//!
//! Prices are micro-USD per one million tokens (so `$0.30 / 1M` is `300_000`). The live price is
//! OpenRouter's catalogue (`models.rs`, S14); the table here is the fallback when the catalogue is
//! not available and is code on purpose: a change is a reviewed commit. A model that is in neither
//! is charged like the most expensive built-in one: the budget errs on the safe side.

use vantegrate_core_outbound::CatalogModel;

/// Micro-USD per million tokens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Price {
    pub input: u64,
    pub cached_input: u64,
    pub output: u64,
}

const LUNA: Price = Price {
    input: 100_000,
    // OpenRouter lists no cache price for it: the input price (the budget errs on the safe side).
    cached_input: 100_000,
    output: 500_000,
};
const FLASH_LITE: Price = Price {
    input: 100_000,
    cached_input: 10_000,
    output: 400_000,
};
const FLASH: Price = Price {
    input: 300_000,
    cached_input: 30_000,
    output: 2_500_000,
};
const PRO: Price = Price {
    input: 1_250_000,
    cached_input: 125_000,
    output: 10_000_000,
};

/// A model of the built-in table: the fallback when OpenRouter's catalogue is not available.
pub struct BuiltinModel {
    pub id: &'static str,
    pub name: &'static str,
    pub context_length: Option<u32>,
    pub price: Price,
}

/// The built-in table (id order). `openai/gpt-6-luna` is the platform default, so it must be
/// choosable even while OpenRouter is down.
pub const BUILTIN: [BuiltinModel; 4] = [
    BuiltinModel {
        id: "google/gemini-2.5-flash",
        name: "Gemini 2.5 Flash",
        context_length: Some(1_048_576),
        price: FLASH,
    },
    BuiltinModel {
        id: "google/gemini-2.5-flash-lite",
        name: "Gemini 2.5 Flash Lite",
        context_length: Some(1_048_576),
        price: FLASH_LITE,
    },
    BuiltinModel {
        id: "google/gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        context_length: Some(1_048_576),
        price: PRO,
    },
    BuiltinModel {
        id: "openai/gpt-6-luna",
        name: "GPT-6 Luna",
        context_length: None,
        price: LUNA,
    },
];

/// The built-in price of a model, when it has one.
pub fn builtin_price(model: &str) -> Option<Price> {
    BUILTIN.iter().find(|m| m.id == model).map(|m| m.price)
}

/// Built-in price, and for a model that is not in the table the rate of the most expensive one.
pub fn price_of(model: &str) -> Price {
    builtin_price(model).unwrap_or(PRO)
}

/// The price of a catalogue model (integer micro-USD per million tokens, already exact).
pub fn price_of_catalog(model: &CatalogModel) -> Price {
    Price {
        input: model.input_micro_per_mtok,
        cached_input: model.cached_input_micro_per_mtok,
        output: model.output_micro_per_mtok,
    }
}

/// Cost of one call at the built-in price of `model`.
#[cfg(test)]
pub fn cost_micro_usd(
    model: &str,
    input_tokens: u64,
    cached_tokens: u64,
    output_tokens: u64,
) -> i64 {
    cost_with_price(price_of(model), input_tokens, cached_tokens, output_tokens)
}

/// Cost of one call at `price`, rounded up to a whole micro-USD (a call is never free unless its
/// price is). `cached_tokens` are a part of `input_tokens` and are charged at the cached price.
pub fn cost_with_price(
    price: Price,
    input_tokens: u64,
    cached_tokens: u64,
    output_tokens: u64,
) -> i64 {
    let cached = cached_tokens.min(input_tokens);
    let fresh = input_tokens - cached;
    let total = u128::from(fresh) * u128::from(price.input)
        + u128::from(cached) * u128::from(price.cached_input)
        + u128::from(output_tokens) * u128::from(price.output);
    let micro = total.div_ceil(1_000_000);
    i64::try_from(micro).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cost_is_integer_micro_usd_with_the_cached_part_at_the_cached_price() {
        // 1 000 fresh * 0.30 + 2 000 cached * 0.03 + 500 out * 2.50 (micro per token)
        // = 300 + 60 + 1250 = 1610 micro-USD.
        assert_eq!(
            cost_micro_usd("google/gemini-2.5-flash", 3_000, 2_000, 500),
            1_610
        );
    }

    #[test]
    fn a_tiny_call_is_rounded_up_and_never_free() {
        assert_eq!(cost_micro_usd("google/gemini-2.5-flash-lite", 1, 0, 0), 1);
        assert_eq!(cost_micro_usd("google/gemini-2.5-flash-lite", 0, 0, 0), 0);
    }

    #[test]
    fn an_unknown_model_is_charged_like_the_most_expensive_one() {
        assert_eq!(
            cost_micro_usd("vendor/new-model", 1_000_000, 0, 1_000_000),
            cost_micro_usd("google/gemini-2.5-pro", 1_000_000, 0, 1_000_000)
        );
        assert_eq!(
            cost_micro_usd("google/gemini-2.5-pro", 1_000_000, 0, 0),
            1_250_000
        );
    }

    #[test]
    fn cached_tokens_above_the_input_are_clamped() {
        assert_eq!(
            cost_micro_usd("google/gemini-2.5-flash", 100, 500, 0),
            cost_micro_usd("google/gemini-2.5-flash", 100, 100, 0)
        );
    }

    #[test]
    fn the_default_model_is_priced_and_a_catalogue_price_is_exact() {
        assert_eq!(builtin_price("openai/gpt-6-luna"), Some(LUNA));
        // 600 fresh * 0.10 + 400 cached * 0.10 + 20 out * 0.50 = 60 + 40 + 10 micro-USD.
        assert_eq!(cost_micro_usd("openai/gpt-6-luna", 1_000, 400, 20), 110);
        let catalog = CatalogModel {
            id: "vendor/x".into(),
            name: "X".into(),
            context_length: None,
            input_micro_per_mtok: 100_000,
            cached_input_micro_per_mtok: 10_000,
            output_micro_per_mtok: 500_000,
            input_modalities: vec![],
        };
        let price = price_of_catalog(&catalog);
        assert_eq!(cost_with_price(price, 1_000, 400, 20), 74);
        let free = Price {
            input: 0,
            cached_input: 0,
            output: 0,
        };
        assert_eq!(
            cost_with_price(free, 9_999, 0, 9_999),
            0,
            "a free model costs nothing"
        );
    }

    #[test]
    fn the_builtin_table_is_sorted_by_id_for_the_fallback_list() {
        let ids: Vec<&str> = BUILTIN.iter().map(|m| m.id).collect();
        let mut sorted = ids.clone();
        sorted.sort_unstable();
        assert_eq!(ids, sorted);
    }
}
