//! The tests of the Laboratory (`/api/v1/admin/lab/tests`): the model in use against another one,
//! over the same cases.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

use crate::agent_lab::LabCaseGroup;
use crate::arconte_documents::{ArconteDocumentLine, ArconteReadField};

/// Times each model reads each case.
pub const LAB_TEST_READINGS: i32 = 3;
/// Further times both read a case where the new one failed something serious.
pub const LAB_TEST_CONFIRMATIONS: i32 = 10;
/// Comparable invoices without which nothing is recommended.
pub const LAB_TEST_MIN_INVOICES: i32 = 30;

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabTestStatus {
    Running,
    /// Everything was read.
    Finished,
    /// A person stopped it.
    Stopped,
    /// It reached its maximum, or the cap of the month.
    CapReached,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabVerdict {
    Better,
    Worse,
    NoDifference,
    Undecided,
}

/// Why the verdict is that one; the first that applies in the order of S29.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabVerdictReason {
    /// Worse: a serious failure, confirmed.
    SeriousFailure,
    /// Worse: it loses clearly more invoices than it wins.
    LosesMore,
    /// Undecided: the cases are the ones to improve.
    ImproveGroup,
    /// Undecided: it did not finish.
    NotFinished,
    /// Undecided: too many readings that never came.
    ConnectionErrors,
    /// Undecided: fewer than 30 comparable invoices.
    FewInvoices,
    /// Better: it wins clearly more invoices than it loses.
    WinsMore,
    /// Better: the same quality, for less money or time.
    Cheaper,
    /// No difference: a serious failure that was not confirmed has to be looked at.
    SeriousToReview,
    /// No difference: nothing else can be said.
    NotProven,
}

/// Body of `POST /api/v1/admin/lab/tests` (201 `LabTestDto`).
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestCreateRequest {
    /// The OpenRouter id of the model to try; it may be the one in use.
    pub model: String,
    pub group: LabCaseGroup,
    /// At most what Ajustes allows per test.
    pub max_cost_cents: i32,
}

/// A row of the list of tests.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestDto {
    pub id: String,
    pub used_model: String,
    pub tried_model: String,
    pub group: LabCaseGroup,
    pub status: LabTestStatus,
    /// `null` while it runs.
    pub verdict: Option<LabVerdict>,
    pub reason: Option<LabVerdictReason>,
    pub cases: i32,
    pub invoices: i32,
    /// Readings that ended, of the ones to be done so far; the confirmations add to both.
    pub readings_done: i32,
    pub readings_total: i32,
    #[typeshare(serialized_as = "i32")]
    pub cost_micro_usd: i64,
    /// Readings whose cost nobody reported.
    pub unknown_costs: i32,
    pub max_cost_cents: i32,
    pub created_at: String,
    pub finished_at: Option<String>,
}

/// `GET /api/v1/admin/lab/tests`: the 50 newest.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestListDto {
    pub tests: Vec<LabTestDto>,
}

/// How often a datum failed, over the readings of a version.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabFieldFailuresDto {
    /// A key of the fields of Arconte's documents, or `lines`.
    pub field: String,
    pub used: i32,
    pub tried: i32,
    pub serious: bool,
    /// Failing it does not make a reading fail.
    pub only_informs: bool,
}

/// What one version did.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabVersionResultDto {
    pub model: String,
    /// Comparable invoices that passed every time.
    pub passed: i32,
    /// Readings of the first three rounds that came, and the ones that never came.
    pub readings: i32,
    pub connection_errors: i32,
    /// Readings that Arconte would send to a person.
    pub sent_to_review: i32,
    /// Readings with a serious datum wrong that nobody would review.
    pub silent_errors: i32,
    /// Invoices with a silent error, and up to how many of 1,000 it could really be (95 %).
    pub silent_invoices: i32,
    pub silent_upper_per_mille: i32,
    /// `null` when some reading has no known cost.
    #[typeshare(serialized_as = "Option<i32>")]
    pub median_cost_micro_usd: Option<i64>,
    pub median_latency_ms: Option<i32>,
    /// The slowest 5 % takes this or more.
    pub slow_latency_ms: Option<i32>,
}

/// A case of a test.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestCaseDto {
    /// Of the case in the test; the case itself may have been changed or deleted since.
    pub id: String,
    pub file_name: String,
    pub supplier_name: Option<String>,
    pub document_type: Option<String>,
    pub letter: Option<String>,
    pub point_of_sale: Option<String>,
    pub document_number: Option<String>,
    pub severe: bool,
    /// Readings that passed and that came, of the first three rounds.
    pub used_passed: i32,
    pub used_read: i32,
    pub tried_passed: i32,
    pub tried_read: i32,
    /// What failed in some reading of each version, by field.
    pub used_failed: Vec<String>,
    pub tried_failed: Vec<String>,
    /// `true`: the new one failed something serious more than the one in use, confirmed. `false`:
    /// not confirmed, and it has to be looked at. `null`: it did not, or it did not happen again.
    pub serious_confirmed: Option<bool>,
}

/// The result; `null` parts are not known until the test ends.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestDetailDto {
    pub summary: LabTestDto,
    /// Invoices both could be compared on, and the ones that changed.
    pub comparable: i32,
    pub won: i32,
    pub lost: i32,
    /// Points of quality the test accepted to risk.
    pub margin_points: i32,
    pub used: Option<LabVersionResultDto>,
    pub tried: Option<LabVersionResultDto>,
    /// Only the data that failed some time, the most failed first.
    pub fields: Vec<LabFieldFailuresDto>,
    /// First the ones the new version loses, then the ones it wins, then the rest that fail.
    pub cases: Vec<LabTestCaseDto>,
}

/// One reading of a case.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTrialDto {
    pub tried: bool,
    /// From 1; past 3 it is a confirmation.
    pub number: i32,
    /// `null` until it ends.
    pub passed: Option<bool>,
    pub fields: Vec<ArconteReadField>,
    pub lines: Vec<ArconteDocumentLine>,
    /// What failed, by field.
    pub failed: Vec<String>,
    pub sent_to_review: Option<bool>,
    /// Why there is no reading, for the person.
    pub error: Option<String>,
    pub provider: Option<String>,
}

/// `GET /api/v1/admin/lab/tests/{id}/cases/{caseId}`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestCaseDetailDto {
    pub summary: LabTestCaseDto,
    /// What it had to be when the test started; a datum the paper does not say is left out.
    pub expected: Vec<ArconteReadField>,
    pub expected_lines: Vec<ArconteDocumentLine>,
    pub trials: Vec<LabTrialDto>,
}
