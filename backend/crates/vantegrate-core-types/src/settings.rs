//! Tenant settings (T59, S34, ADR-0001 D51): `GET`/`PUT /api/v1/admin/settings/currency`.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// The currencies a tenant can choose as its default (mirrors the CHECK of migration 0025).
pub const SUPPORTED_CURRENCIES: [&str; 2] = ["ARS", "USD"];
/// The default of a tenant that never chose one.
pub const DEFAULT_CURRENCY: &str = "ARS";

pub fn is_supported_currency(code: &str) -> bool {
    SUPPORTED_CURRENCIES.contains(&code)
}

/// The `entorno` a tenant sends to its bot when it never chose one (T70, S41, D57).
pub const DEFAULT_BOT_ENVIRONMENT: &str = "prod";

/// A bot environment is 1..=32 of lower-case ASCII letters, digits, `-` and `_` (mirrors the CHECK
/// of migration 0029).
pub fn is_valid_bot_environment(value: &str) -> bool {
    (1..=32).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

/// The tenant default currency (`"ARS"` or `"USD"`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CurrencySettingDto {
    pub currency: String,
}

/// Body of `PUT /api/v1/admin/settings/currency`: `{ "currency": "USD" }` and nothing else.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
pub struct UpdateCurrencyRequest {
    pub currency: String,
}

/// The `entorno` the tenant's bot receives (`GET`/`PUT /api/v1/admin/settings/bot-environment`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BotEnvironmentSettingDto {
    pub environment: String,
}

/// Body of `PUT /api/v1/admin/settings/bot-environment`: `{ "environment": "dev" }` and nothing else.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
pub struct UpdateBotEnvironmentRequest {
    pub environment: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bot_environment_is_lowercase_slug_up_to_32() {
        for ok in ["prod", "dev", "stage-2", "a_b", "0", &"a".repeat(32)] {
            assert!(is_valid_bot_environment(ok), "{ok:?}");
        }
        for bad in [
            "",
            "Prod",
            "pr od",
            "dev!",
            "é",
            "a.b",
            &"a".repeat(33),
            "dev\n",
        ] {
            assert!(!is_valid_bot_environment(bad), "{bad:?}");
        }
        assert!(is_valid_bot_environment(DEFAULT_BOT_ENVIRONMENT));
    }

    #[test]
    fn only_ars_and_usd_are_supported_exactly() {
        assert!(is_supported_currency("ARS") && is_supported_currency("USD"));
        for bad in ["", "ars", "usd", "EUR", "ARS ", "BRL"] {
            assert!(!is_supported_currency(bad), "{bad:?}");
        }
        assert!(is_supported_currency(DEFAULT_CURRENCY));
    }
}
