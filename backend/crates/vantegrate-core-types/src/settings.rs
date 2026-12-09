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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_ars_and_usd_are_supported_exactly() {
        assert!(is_supported_currency("ARS") && is_supported_currency("USD"));
        for bad in ["", "ars", "usd", "EUR", "ARS ", "BRL"] {
            assert!(!is_supported_currency(bad), "{bad:?}");
        }
        assert!(is_supported_currency(DEFAULT_CURRENCY));
    }
}
