//! The laboratory of agents (`/api/v1/admin/lab`).

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

use crate::arconte_documents::{ArconteDocumentLine, ArconteReadField};

/// The agents that run inside Vantegrate.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabAgentKey {
    Vantios,
    ArconteReading,
    ChatSummary,
}

/// A model an agent uses today, by its OpenRouter id.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabAgentModelDto {
    pub model: String,
    /// `arconte` or `sellium` when it is used only inside that app; absent when everywhere.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
}

/// One agent of the company.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabAgentDto {
    pub key: LabAgentKey,
    /// Empty when the server has none configured.
    pub models: Vec<LabAgentModelDto>,
}

/// Laboratorio → Ajustes. Also the body of `PUT /api/v1/admin/lab/settings`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabSettingsDto {
    /// What the tests may cost in a month; 0 allows none.
    pub monthly_cap_cents: i32,
    /// Percent of the cap at which the page warns (1..=100).
    pub warn_at_percent: u8,
    /// `provider` of the external credential that pays; `null` = the key the company uses. It must
    /// be present: leaving it out is an error, not a change of key.
    #[serde(deserialize_with = "Option::deserialize")]
    pub credential: Option<String>,
}

/// A key that can pay the tests; never its secret.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCredentialDto {
    pub provider: String,
    pub label: String,
}

/// `GET /api/v1/admin/lab/settings`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabSettingsPageDto {
    pub settings: LabSettingsDto,
    /// Without the one in `settings` when it was deleted.
    pub credentials: Vec<LabCredentialDto>,
    /// What the tests of this month cost; no figure of the company includes it.
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    /// Tests that came without a cost: they add nothing to `costMicroUsd`.
    #[typeshare(serialized_as = "i32")]
    pub unknown_cost_uses: i64,
}

/// Body of `POST /api/v1/admin/lab/arconte/read`.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
pub struct LabReadRequest {
    /// The document: a PDF, JPEG, PNG or WebP.
    pub base64: String,
    /// The OpenRouter id of the model to try.
    pub model: String,
    /// Read it also with the model in use.
    pub compare: bool,
}

/// What one model read, and what it took.
#[typeshare]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabReadingDto {
    pub model: String,
    /// The one Arconte reads with today.
    pub in_use: bool,
    /// Who served the model behind OpenRouter, when it says.
    pub provider: Option<String>,
    /// Only the values it gave; empty when it failed.
    pub fields: Vec<ArconteReadField>,
    pub lines: Vec<ArconteDocumentLine>,
    /// Why there is no reading, for the person.
    pub error: Option<String>,
    /// Absent when nobody reported a cost: it is not free.
    #[typeshare(serialized_as = "Option<i32>")]
    pub cost_micro_usd: Option<i64>,
    pub latency_ms: Option<i32>,
}

/// Response (200) of `POST /api/v1/admin/lab/arconte/read`.
#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct LabReadResponse {
    /// The model in use first, when it was asked.
    pub results: Vec<LabReadingDto>,
}
