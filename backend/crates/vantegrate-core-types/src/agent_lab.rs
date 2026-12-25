//! The laboratory of agents (`/api/v1/admin/lab`).

use serde::Serialize;
use typeshare::typeshare;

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
