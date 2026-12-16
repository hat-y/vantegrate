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

/// Default IANA timezone when a tenant never chose one (mirrors migration 0072).
pub const DEFAULT_TIMEZONE: &str = "America/Argentina/Buenos_Aires";

/// Maximum accepted company logo file size (2 MiB, mirrors migration 0072).
pub const COMPANY_LOGO_MAX_BYTES: usize = 2 * 1024 * 1024;
/// Multipart body cap for `POST /api/v1/admin/settings/company/logo` (2 MiB + framing).
pub const COMPANY_LOGO_BODY_LIMIT: usize = COMPANY_LOGO_MAX_BYTES + 64 * 1024;
/// Maximum accepted width or height in pixels for a company logo (mirrors migration 0072).
pub const COMPANY_LOGO_MAX_DIMENSION: u32 = 4096;
/// Accepted raster MIME types for a company logo (SVG is intentionally excluded).
pub const COMPANY_LOGO_CONTENT_TYPES: [&str; 3] = ["image/png", "image/jpeg", "image/webp"];

/// Validates an IANA timezone identifier (e.g. `UTC`, `America/Argentina/Buenos_Aires`).
pub fn is_valid_timezone(value: &str) -> bool {
    if !(1..=64).contains(&value.len()) {
        return false;
    }
    let segments: Vec<&str> = value.split('/').collect();
    if !(1..=3).contains(&segments.len()) {
        return false;
    }
    segments.iter().all(|seg| {
        !seg.is_empty()
            && *seg != "."
            && *seg != ".."
            && seg
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'+')
    })
}

/// Company profile returned by `GET`/`PUT /api/v1/admin/settings/company` and logo mutations.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanyProfileDto {
    pub display_name: String,
    pub slug: String,
    pub legal_name: Option<String>,
    pub tax_id: Option<String>,
    pub support_email: Option<String>,
    pub website: Option<String>,
    pub timezone: String,
    pub has_logo: bool,
    pub logo_version: Option<String>,
    pub logo_width: Option<i32>,
    pub logo_height: Option<i32>,
    pub logo_content_type: Option<String>,
}

/// Body of `PUT /api/v1/admin/settings/company`.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCompanyProfileRequest {
    pub display_name: String,
    #[serde(default)]
    pub legal_name: Option<String>,
    #[serde(default)]
    pub tax_id: Option<String>,
    #[serde(default)]
    pub support_email: Option<String>,
    #[serde(default)]
    pub website: Option<String>,
    pub timezone: String,
}

/// Public tenant branding returned by `GET /api/v1/auth/brand` (no session required).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicBrandDto {
    pub name: String,
    pub slug: String,
    pub has_logo: bool,
    pub logo_version: Option<String>,
    pub logo_width: Option<i32>,
    pub logo_height: Option<i32>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timezone_accepts_iana_identifiers_and_rejects_junk() {
        for ok in [
            DEFAULT_TIMEZONE,
            "UTC",
            "America/Montevideo",
            "America/Sao_Paulo",
            "Etc/GMT+3",
        ] {
            assert!(is_valid_timezone(ok), "{ok:?}");
        }
        for bad in [
            "",
            "/UTC",
            "UTC/",
            "America//Buenos_Aires",
            "America/Argentina/Buenos/Extra",
            "America/..",
            "America/Buenos Aires",
            "America/Buenos\nAires",
            &"a".repeat(65),
        ] {
            assert!(!is_valid_timezone(bad), "{bad:?}");
        }
    }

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
