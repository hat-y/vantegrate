//! Cost of one model call in micro-USD (1 USD = 1 000 000), integer math only.
//!
//! The table is code on purpose: a price change is a reviewed commit, not a settings edit. Prices
//! are micro-USD per one million tokens (so `$0.30 / 1M` is `300_000`). A model that is not in the
//! table is charged like the most expensive one: the budget errs on the safe side.

/// Micro-USD per million tokens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Price {
    pub input: u64,
    pub cached_input: u64,
    pub output: u64,
}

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

pub fn price_of(model: &str) -> Price {
    match model {
        "google/gemini-2.5-flash-lite" => FLASH_LITE,
        "google/gemini-2.5-flash" => FLASH,
        _ => PRO,
    }
}

/// Cost of one call, rounded up to a whole micro-USD (a call is never free). `cached_tokens` are
/// a part of `input_tokens` and are charged at the cached price.
pub fn cost_micro_usd(
    model: &str,
    input_tokens: u64,
    cached_tokens: u64,
    output_tokens: u64,
) -> i64 {
    let price = price_of(model);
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
}
