//! The tests of the Laboratory (`/api/v1/admin/lab/tests`): the model in use against one to three
//! others, over the same cases, where the one in use reads once for all of them; or the reading
//! rules of today against a version of the company, both read by the model in use.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

use crate::agent_lab::{LabCaseGroup, LabTestPublishDto};
use crate::arconte_documents::{ArconteDocumentLine, ArconteReadField};

/// Times each model reads each case.
pub const LAB_TEST_READINGS: i32 = 3;
/// Further times both read a case where the new one failed something serious.
pub const LAB_TEST_CONFIRMATIONS: i32 = 10;
/// Comparable invoices without which nothing is recommended.
pub const LAB_TEST_MIN_INVOICES: i32 = 30;
/// Models one test may try.
pub const LAB_TEST_MODELS: usize = 3;
/// Cases one test may be asked to read by id.
pub const LAB_TEST_CHOSEN_CASES: usize = 500;

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabTestStatus {
    Running,
    /// Everything was read.
    Finished,
    /// A person stopped it, or its key stopped working (`reason` says which).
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
    /// Undecided: the cases were picked (the ones that failed, or by hand), which changes the
    /// result. A confirmed serious failure is still `worse`.
    PickedCases,
    /// Undecided: the key that pays stopped working before it finished; see Ajustes.
    KeyUnavailable,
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

/// Which cases a test reads.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabTestCasesFrom {
    /// Every live case of one group.
    Group,
    /// The ones that failed something in an ended test.
    Failed,
    /// Picked by hand.
    Chosen,
}

/// Body of `POST /api/v1/admin/lab/tests` (201 `LabTestDto`). Exactly one of `group`, `fromTestId`
/// and `caseIds` says which cases, and exactly one of `models` and `instructionsId` what changes.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestCreateRequest {
    /// One to three different OpenRouter ids; one may be the model in use (a control).
    pub models: Option<Vec<String>>,
    /// One model, as the first version asked; not read when `models` is there.
    pub model: Option<String>,
    /// A live version of the reading rules, tried with the model in use.
    pub instructions_id: Option<String>,
    pub group: Option<LabCaseGroup>,
    /// An ended test: the live cases that failed something that counts in any of its readings.
    pub from_test_id: Option<String>,
    /// Up to 500 case ids; unknown and deleted ones are not counted.
    pub case_ids: Option<Vec<String>>,
    /// At most what Ajustes allows per test.
    pub max_cost_cents: i32,
}

/// Body of `POST /api/v1/admin/lab/tests/estimate` (200 `LabTestEstimateDto`): the same as to
/// create, while the form is filled. Nothing is stored or spent.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestEstimateRequest {
    /// As to create: this or `instructionsId`.
    pub models: Option<Vec<String>>,
    pub instructions_id: Option<String>,
    pub group: Option<LabCaseGroup>,
    pub from_test_id: Option<String>,
    pub case_ids: Option<Vec<String>>,
    /// Without it, `overMaximum` is `false`.
    pub max_cost_cents: Option<i32>,
}

/// Where a cost per reading comes from.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum LabCostSource {
    /// The median of the readings of that model in tests of the company.
    History,
    /// The catalogue's price over the median tokens of the readings of the model in use.
    Catalog,
}

/// What one model of the estimate would read and cost.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabModelEstimateDto {
    pub model: String,
    /// The one in use; a control asked for is another row with `false`.
    pub in_use: bool,
    pub readings: i32,
    /// `null`, and `source` too: nobody knows.
    #[typeshare(serialized_as = "Option<i32>")]
    pub cost_per_reading_micro_usd: Option<i64>,
    pub source: Option<LabCostSource>,
}

/// What a test would do before it starts. It does not count the confirmations of a serious
/// failure, which only the readings can tell.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestEstimateDto {
    pub cases: i32,
    pub invoices: i32,
    pub readings: i32,
    /// `null` when the cost of some model is not known.
    #[typeshare(serialized_as = "Option<i32>")]
    pub cost_micro_usd: Option<i64>,
    /// The one in use first, then the models asked.
    pub models: Vec<LabModelEstimateDto>,
    /// The estimate passes the maximum asked; the test may be started all the same.
    pub over_maximum: bool,
    /// It passes what is left of the month, or nothing is left.
    pub over_month: bool,
    #[typeshare(serialized_as = "i32")]
    pub month_left_micro_usd: i64,
    /// Comparable invoices without which no model can be recommended for being cheaper, even
    /// losing none: more models need more.
    pub invoices_for_cheaper: i32,
}

/// One model of a test in the list.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestModelDto {
    pub model: String,
    /// Against the one in use; `null` while it runs.
    pub verdict: Option<LabVerdict>,
    pub reason: Option<LabVerdictReason>,
}

/// The version of the reading rules a test tries, as it was named when the test started.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestInstructionsDto {
    pub id: String,
    pub name: String,
}

/// The reading rules a test copied when it started.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestRulesDto {
    pub tried: String,
    /// The ones of that day.
    pub current: String,
}

/// A row of the list of tests.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestDto {
    pub id: String,
    /// `null`: the test changes the model. Otherwise it changes the reading rules, and every model
    /// here is the one in use.
    pub instructions: Option<LabTestInstructionsDto>,
    pub used_model: String,
    /// The models tried. Once ended: the ones that are better first, then by invoices passed.
    pub models: Vec<LabTestModelDto>,
    /// The first model asked and its verdict, for a web that knows one model.
    pub tried_model: String,
    pub cases_from: LabTestCasesFrom,
    /// Only when `casesFrom` is `group`.
    pub group: Option<LabCaseGroup>,
    /// Only when `casesFrom` is `failed`.
    pub from_test_id: Option<String>,
    pub status: LabTestStatus,
    /// Of `triedModel`.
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

/// What one model tried did with one case.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestCaseModelDto {
    pub model: String,
    pub passed: i32,
    pub read: i32,
    pub failed: Vec<String>,
    /// As `usedLines` of the case.
    pub lines: Vec<String>,
    /// As `seriousConfirmed` of the case.
    pub serious_confirmed: Option<bool>,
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
    /// What failed in some reading of the one in use, by field.
    pub used_failed: Vec<String>,
    /// What of the lines failed in some of the first three readings of the one in use: `missing`,
    /// `extra` (another number of lines, and then nothing else of that reading), `quantity`,
    /// `unitPrice`, `vatRate`, `amount`, `description`, `code`, `unit`, in that order.
    pub used_lines: Vec<String>,
    /// The models tried, in the order of the result.
    pub models: Vec<LabTestCaseModelDto>,
    /// Of `triedModel`, for a web that knows one model.
    pub tried_passed: i32,
    pub tried_read: i32,
    pub tried_failed: Vec<String>,
    /// `true`: the new one failed something serious more than the one in use, confirmed. `false`:
    /// not confirmed, and it has to be looked at. `null`: it did not, or it did not happen again.
    pub serious_confirmed: Option<bool>,
}

/// One model tried against the one in use.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabModelResultDto {
    pub model: String,
    pub verdict: LabVerdict,
    pub reason: LabVerdictReason,
    /// Invoices both could be compared on, and the ones that changed.
    pub comparable: i32,
    pub won: i32,
    pub lost: i32,
    /// The one in use, over the invoices comparable with this model.
    pub used: LabVersionResultDto,
    pub tried: LabVersionResultDto,
    /// Only the data that failed some time, the most failed first.
    pub fields: Vec<LabFieldFailuresDto>,
}

/// The result; `results` and the parts below it are empty until the test ends.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTestDetailDto {
    pub summary: LabTestDto,
    /// Whether what it tried can be published to Arconte, and if not why.
    pub publish: LabTestPublishDto,
    /// Points of quality the test accepted to risk.
    pub margin_points: i32,
    /// Only in a test of instructions.
    pub instructions_rules: Option<LabTestRulesDto>,
    /// One per model tried: the ones that are better first, then by invoices passed. The better
    /// ones were not compared with each other.
    pub results: Vec<LabModelResultDto>,
    /// The cases some version fails: first the ones some model loses, then the ones it wins.
    pub cases: Vec<LabTestCaseDto>,
    /// The result of `triedModel`, for a web that knows one model.
    pub comparable: i32,
    pub won: i32,
    pub lost: i32,
    pub used: Option<LabVersionResultDto>,
    pub tried: Option<LabVersionResultDto>,
    pub fields: Vec<LabFieldFailuresDto>,
}

/// One reading of a case.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabTrialDto {
    /// Who read it.
    pub model: String,
    /// `false`: the one in use.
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
