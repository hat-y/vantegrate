//! AI spend and monthly caps of the company and of each application (Setup > Aplicaciones >
//! Consumo y topes, and «Consumo y tope» of each application). Money is integer micro-USD or cents.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// What happens when a cap is reached.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiCapAction {
    /// Warn and go on. Only for the cap of an application.
    Warn,
    /// VantiOS goes on with the cheaper model. Only for the general cap.
    Degrade,
    /// Stop until next month: VantiOS (general cap) or the AI of the application (its cap).
    Pause,
}

/// A monthly cap. No cap is `null` wherever one is optional; a cap of 0 allows nothing.
/// Also the body of `PUT /api/v1/admin/ai-usage/caps/{scope}`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCapDto {
    pub cap_cents: i32,
    /// Percent of the cap at which people who see the spend are warned (1..=100).
    pub warn_at_percent: u8,
    pub on_limit: AiCapAction,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsageDayDto {
    /// `YYYY-MM-DD` in Buenos Aires.
    pub day: String,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
}

/// What the AI was used for.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AiUsageKind {
    /// Questions to VantiOS.
    Vantios,
    Voice,
    /// Knowledge search.
    Search,
    /// Tests of the VantiOS instructions.
    Playground,
    /// Arconte reading a document, the control reading included.
    DocumentReading,
    /// Comparing models over a document.
    ModelComparison,
    /// The assistant that answers customer chats.
    CustomerAssistant,
    ChatSummary,
    /// Tests of the customer assistant.
    AssistantTest,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsageKindDto {
    pub kind: AiUsageKind,
    pub uses: u32,
    /// Of those, how many came without a cost: they add nothing to `costMicroUsd`.
    pub unknown_cost_uses: u32,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsageOfAppDto {
    /// `arconte`, `sellium` or `vantios` (VantiOS used outside those two).
    pub app: String,
    pub uses: u32,
    pub unknown_cost_uses: u32,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    pub cap: Option<AiCapDto>,
}

/// `GET /api/v1/admin/ai-usage` (the company) and `GET /api/v1/admin/ai-usage?app=arconte` (one
/// application): the Buenos Aires month so far. With `setup:manage` or
/// `tool.vantios-usage:execute`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsageDto {
    /// `null` for the whole company.
    pub app: Option<String>,
    /// First day of the month, `YYYY-MM-DD`.
    pub month_start: String,
    /// Today, `YYYY-MM-DD`.
    pub today: String,
    pub days_in_month: u8,
    /// Spent this month by the company or by the application asked for.
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    pub uses: u32,
    pub unknown_cost_uses: u32,
    /// Oldest first; days without spend are not listed.
    pub by_day: Vec<AiUsageDayDto>,
    /// Biggest cost first.
    pub by_kind: Vec<AiUsageKindDto>,
    /// Licensed applications, and any other with spend, biggest cost first; it adds up to the
    /// total. Empty when one application was asked for.
    pub by_app: Vec<AiUsageOfAppDto>,
    /// The cap of what was asked for: the general one, or the application's own.
    pub cap: Option<AiCapDto>,
    /// The general cap and what the whole company spent: it always applies.
    pub general_cap: Option<AiCapDto>,
    #[typeshare(serialized_as = "i32")]
    pub company_cost_micro_usd: i64,
    /// Whether the person may change caps (`setup:manage`).
    pub can_change: bool,
}
