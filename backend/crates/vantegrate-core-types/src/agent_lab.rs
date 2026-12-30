//! The laboratory of agents (`/api/v1/admin/lab`).

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

use crate::agent_lab_tests::{LabTestStatus, LabVerdict};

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
    /// The OpenRouter id of the model to try. Without it, `rules` says what is tried.
    pub model: Option<String>,
    /// Reading rules to try, saved or not, with the model in use.
    pub rules: Option<String>,
    /// Read it also with what is in use: the model, or with `rules`, the rules of today.
    pub compare: bool,
}

/// What one model read, and what it took.
#[typeshare]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabReadingDto {
    pub model: String,
    /// The model, and the rules, Arconte reads with today.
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
    /// Uploaded files still being read, and the ones waiting for a person (`/cases/reviews`). None
    /// of them is in `cases` nor in the invoices.
    pub reading: i32,
    pub to_review: i32,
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

/// What the fiscal QR code of the file of a case could give.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabFiscalCodeStatus {
    Found,
    /// The file has no QR code, or none that is fiscal.
    None,
    /// The file or its fiscal code could not be read.
    Failed,
}

/// What the fiscal code says about one datum of the case.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabFiscalCodeFieldDto {
    pub field: String,
    /// The values the code takes as right, written as a case keeps them. More than one only for
    /// `letter`, or when the file has several fiscal codes that disagree.
    pub accepts: Vec<String>,
}

/// `GET /api/v1/admin/lab/cases/{id}/fiscal-code` and `…/cases/reviews/{id}/fiscal-code`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabFiscalCodeDto {
    pub status: LabFiscalCodeStatus,
    /// Only the data the code carries; empty unless `found`.
    pub fields: Vec<LabFiscalCodeFieldDto>,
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

/// Where a case to review is.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabReviewState {
    /// Its file waits for the model, or is being read. It cannot be confirmed yet.
    Reading,
    /// A person can confirm it, with what the model read or without a reading.
    ToReview,
}

/// Why a case to review has no reading.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabNoReadingReason {
    /// The month cap of the Laboratory was reached: nothing was called.
    CapReached,
    /// The key that pays cannot be used (Laboratorio, Ajustes).
    KeyUnavailable,
    /// The model did not answer.
    Failed,
    /// The model answered, and was charged, but what it said could not be understood.
    NotUnderstood,
    /// The reading was cut before it was stored; it is not asked again by itself.
    Cut,
    /// The uploaded file could not be opened.
    FileUnavailable,
    /// It was deleted before being read.
    Cancelled,
}

/// A file uploaded to become a case, until somebody confirms it. It has no group nor supplier, and
/// enters no test, estimate or total; it counts for the 500 cases.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabReviewDto {
    pub id: String,
    pub file_name: String,
    pub state: LabReviewState,
    /// Set when it is `to-review` without a reading.
    pub no_reading: Option<LabNoReadingReason>,
    /// What the model read, to tell the files apart; `null` without a reading.
    pub supplier_name: Option<String>,
    pub document_number: Option<String>,
    pub total_amount: Option<String>,
    pub created_at: String,
    /// Set only in the list of deleted ones.
    pub deleted_at: Option<String>,
}

/// `GET /api/v1/admin/lab/cases/reviews`; `?state=reading|to-review` filters, `?deleted=true` lists
/// the deleted ones.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabReviewListDto {
    /// In the order they were uploaded.
    pub reviews: Vec<LabReviewDto>,
    /// Counts of the ones not deleted, whatever the filter.
    pub reading: i32,
    pub to_review: i32,
}

/// `GET /api/v1/admin/lab/cases/reviews/{id}`, and what uploading (201) or reading again answers.
/// The file is at `…/{id}/file`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabReviewDetailDto {
    pub summary: LabReviewDto,
    pub content_type: String,
    /// Every field, as in a case: `value` and `read` are what the model read, to start from.
    pub fields: Vec<LabCaseFieldDto>,
    pub lines: Vec<ArconteDocumentLine>,
    /// The model that read it; `null` without a reading.
    pub read_model: Option<String>,
}

/// Body of `POST /api/v1/admin/lab/cases/reviews`: one file, which is read later.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabReviewUploadRequest {
    /// The document: a PDF, JPEG, PNG or WebP.
    pub base64: String,
    pub file_name: String,
}

/// Body of `POST /api/v1/admin/lab/cases/reviews/{id}/confirm`, with the rules of creating a case.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabReviewConfirmRequest {
    pub severe: bool,
    /// A field left out is `null`.
    pub fields: Vec<LabCaseValue>,
    pub lines: Vec<ArconteDocumentLine>,
}

/// Response (201) of confirming.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabReviewConfirmResponse {
    /// The case it became: its group is in `summary`, and `alsoMoved` says who followed it.
    pub case: LabCaseDetailDto,
    /// The next one to review, for «Guardar y seguir»: the first `to-review` uploaded after this
    /// one, else the first of all; `null` when none is ready.
    pub next_id: Option<String>,
    pub reading: i32,
    pub to_review: i32,
}

/// Longest name of a version of the reading rules, and longest rules, in characters.
pub const MAX_LAB_INSTRUCTIONS_NAME: usize = 80;
pub const MAX_LAB_INSTRUCTIONS_RULES: usize = 20_000;

/// The reading rules Arconte uses today: always there, never edited or deleted.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabCurrentInstructionsDto {
    /// What Arconte reads with, and what the Laboratory compares against.
    pub rules: String,
    /// Those of the code, whether or not something was published before.
    pub originals: bool,
    pub original_rules: String,
    /// `null` while nothing was ever published, like `since` and `publishedBy`.
    pub publication_id: Option<String>,
    /// The version they came from; `null` with the originals, like `name`.
    pub instructions_id: Option<String>,
    /// The name the version had when published.
    pub name: Option<String>,
    pub since: Option<String>,
    pub published_by: Option<String>,
    /// The version's rules are no longer the ones published.
    pub edited_since: bool,
}

/// A publication «Volver a esta» goes back to.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabPublishedDto {
    pub publication_id: String,
    /// The copies published.
    pub name: String,
    pub rules: String,
    pub published_at: String,
    pub published_by: String,
    /// The version's rules are no longer these.
    pub edited_since: bool,
}

/// Body of `POST /api/v1/admin/lab/publications`: **exactly one** of the three. 201
/// `LabCurrentInstructionsDto` with what is now in force; 200, changing nothing, when it already
/// was.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabPublishRequest {
    /// An ended test of instructions that says «Conviene».
    pub test_id: Option<String>,
    /// One published before, as it was published.
    pub publication_id: Option<String>,
    /// `true`: back to the rules of the code.
    pub originals: Option<bool>,
}

/// Why what a test tried cannot be published.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabPublishBlock {
    /// It is what Arconte reads with already.
    InUse,
    NotFinished,
    ModelsTest,
    /// It did not read the whole «Para decidir» group.
    NotReserved,
    NotBetter,
    VersionDeleted,
    VersionChanged,
    /// The rules in use are no longer the ones it compared with.
    RulesChanged,
    /// Nor the model.
    ModelChanged,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestPublishDto {
    pub can_publish: bool,
    /// `null` when it can.
    pub reason: Option<LabPublishBlock>,
}

/// The newest test that tried a version.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabInstructionsTestDto {
    pub id: String,
    pub status: LabTestStatus,
    /// `null` while it runs.
    pub verdict: Option<LabVerdict>,
    pub created_at: String,
}

/// A version of the reading rules of a company.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabInstructionsDto {
    pub id: String,
    pub name: String,
    pub rules: String,
    /// Sent back to change it.
    pub revision: i32,
    pub created_at: String,
    /// When its name or rules last changed.
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub last_test: Option<LabInstructionsTestDto>,
    /// Arconte reads with a publication of this version.
    pub in_use: bool,
    /// Its last publication; `null` if it was never published.
    pub published: Option<LabPublishedDto>,
    /// What is in force; only in the answers about one version, not in the list.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<LabCurrentInstructionsDto>,
}

/// `GET /api/v1/admin/lab/instructions` (`?deleted=true` for the deleted ones): the last edited
/// first.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabInstructionsListDto {
    pub current: LabCurrentInstructionsDto,
    pub versions: Vec<LabInstructionsDto>,
    /// The other texts published before, newest first, that no version's `published` offers nor are
    /// in force: of versions edited and published again, and of deleted ones. Empty with
    /// `?deleted=true`.
    pub earlier: Vec<LabPublishedDto>,
}

/// Body of `POST /api/v1/admin/lab/instructions` (201 `LabInstructionsDto`).
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabInstructionsCreateRequest {
    /// Unique among the live ones, capitals apart.
    pub name: String,
    /// Without it, the rules in use.
    pub rules: Option<String>,
}

/// Body of `PUT /api/v1/admin/lab/instructions/{id}`.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabInstructionsUpdateRequest {
    pub name: String,
    pub rules: String,
    pub revision: i32,
}
