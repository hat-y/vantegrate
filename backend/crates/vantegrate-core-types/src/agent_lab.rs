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
    /// The most one test may cost (10..=100000).
    pub max_test_cents: i32,
    /// Points of quality accepted to risk for a cheaper model (1..=20).
    pub margin_points: i32,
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

/// Live cases a company may have.
pub const MAX_LAB_CASES: i64 = 500;
/// Documents of Arconte that become cases in one request.
pub const MAX_LAB_CASE_DOCUMENTS: usize = 20;

/// What the cases of a supplier are for. All the cases of one supplier share it.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabCaseGroup {
    /// «Para mejorar»: they can be looked at while the agent is changed.
    Improve,
    /// «Reservados»: they only decide.
    Reserved,
}

/// Where a case came from.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabCaseOrigin {
    Upload,
    Document,
}

/// A row of the list of cases.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseDto {
    pub id: String,
    pub file_name: String,
    /// The values the document should give; `null` when the paper does not say it.
    pub supplier_name: Option<String>,
    pub supplier_tax_id: Option<String>,
    pub document_type: Option<String>,
    pub letter: Option<String>,
    pub point_of_sale: Option<String>,
    pub document_number: Option<String>,
    pub issue_date: Option<String>,
    pub currency: Option<String>,
    pub total_amount: Option<String>,
    pub group: LabCaseGroup,
    /// Failing it is serious.
    pub severe: bool,
    pub origin: LabCaseOrigin,
    /// Live cases of the same invoice, this one included.
    pub copies: i32,
    /// Data whose right value is not what the model read; `null` when no reading is known.
    pub corrected: Option<i32>,
    pub created_at: String,
    /// Set only in the list of deleted ones.
    pub deleted_at: Option<String>,
}

/// `GET /api/v1/admin/lab/cases`; with `?deleted=true`, the deleted ones.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseListDto {
    /// Newest first.
    pub cases: Vec<LabCaseDto>,
    /// Live invoices of each group; the copies of an invoice count as one.
    pub improve_invoices: i32,
    pub reserved_invoices: i32,
}

/// A datum of a case.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseFieldDto {
    /// A key of the fields of Arconte's documents, never `lines`.
    pub field: String,
    /// What it should be; `null` when the paper does not say it.
    pub value: Option<String>,
    /// What the model read; `null` when it gave nothing or no reading is known.
    pub read: Option<String>,
}

/// `GET /api/v1/admin/lab/cases/{id}`, and what creating or changing one answers.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseDetailDto {
    pub summary: LabCaseDto,
    pub content_type: String,
    /// Every field, in the order of the review screen.
    pub fields: Vec<LabCaseFieldDto>,
    pub lines: Vec<ArconteDocumentLine>,
    /// The model that read it; `null` when no reading is known.
    pub read_model: Option<String>,
    pub read_lines: Vec<ArconteDocumentLine>,
    /// Goes back in `LabCasePatchRequest`.
    pub revision: i32,
    /// Other cases whose group changed with this write, being of the same supplier; 0 when only read.
    pub also_moved: i32,
}

/// The right value of a datum.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseValue {
    pub field: String,
    /// `null` = the paper does not say it. It must be present.
    #[serde(deserialize_with = "Option::deserialize")]
    pub value: Option<String>,
}

/// What a model read, as `LabReadingDto` gave it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseReading {
    pub model: String,
    pub fields: Vec<ArconteReadField>,
    pub lines: Vec<ArconteDocumentLine>,
}

/// Body of `POST /api/v1/admin/lab/cases` (201 `LabCaseDetailDto`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseCreateRequest {
    /// The document: a PDF, JPEG, PNG or WebP.
    pub base64: String,
    pub file_name: String,
    pub severe: bool,
    /// A field left out is `null`.
    pub fields: Vec<LabCaseValue>,
    pub lines: Vec<ArconteDocumentLine>,
    pub reading: Option<LabCaseReading>,
}

/// Body of `PATCH /api/v1/admin/lab/cases/{id}` (200 `LabCaseDetailDto`): only what changes.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCasePatchRequest {
    /// The one that was shown; 409 `LAB_CASE_CHANGED` when somebody changed the case since.
    pub revision: i32,
    pub fields: Option<Vec<LabCaseValue>>,
    pub lines: Option<Vec<ArconteDocumentLine>>,
    pub severe: Option<bool>,
}

/// An approved document of Arconte that is not a case yet.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseCandidateDto {
    pub id: String,
    pub file_name: String,
    pub supplier_name: Option<String>,
    pub document_type: Option<String>,
    pub letter: Option<String>,
    pub point_of_sale: Option<String>,
    pub document_number: Option<String>,
    pub issue_date: Option<String>,
    pub currency: Option<String>,
    pub total_amount: Option<String>,
}

/// `GET /api/v1/admin/lab/cases/documents?q=`: the 50 newest that match supplier, number or file.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseCandidatesDto {
    pub documents: Vec<LabCaseCandidateDto>,
}

/// Body of `POST /api/v1/admin/lab/cases/from-documents`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseFromDocumentsRequest {
    pub document_ids: Vec<String>,
    pub severe: bool,
}

/// A document that did not become a case.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseSkippedDto {
    pub document_id: String,
    /// Why, for the person.
    pub reason: String,
}

/// Response (200) of `POST /api/v1/admin/lab/cases/from-documents`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseFromDocumentsResponse {
    pub created: i32,
    pub skipped: Vec<LabCaseSkippedDto>,
    /// Cases that were already there and whose group changed, being of the same supplier.
    pub also_moved: i32,
}

/// Body of `POST /api/v1/admin/lab/cases/delete` and `/restore`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseIdsRequest {
    pub ids: Vec<String>,
}

/// Body of `POST /api/v1/admin/lab/cases/group`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseGroupRequest {
    pub ids: Vec<String>,
    pub group: LabCaseGroup,
}

/// What an action over several cases did.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCaseActionDto {
    /// Cases that changed, among the ones asked.
    pub changed: i32,
    /// Others whose group changed with them, being of the same supplier.
    pub also_changed: i32,
}
