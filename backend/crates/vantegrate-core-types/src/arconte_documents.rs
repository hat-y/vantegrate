//! Arconte documents DTOs (`/api/v1/arconte/documents`, `/settings`, T6 of arconte-os; migration
//! 0034). Member names are camelCase. Money, quantities and confidence are decimal strings
//! (AGENTS.md rule 4: never a float); dates are `YYYY-MM-DD`, instants ISO-8601 UTC.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use typeshare::typeshare;

/// The field-level-security keys of an Arconte document (`arconte_documents.<key>:read|edit`): the
/// 20 editable fields of the documents API plus `lines`. The API pins its `FIELDS` against this.
pub const FIELD_KEYS: [&str; 21] = [
    "documentType",
    "letter",
    "supplierName",
    "supplierForeign",
    "supplierTaxId",
    "buyerName",
    "buyerTaxId",
    "pointOfSale",
    "documentNumber",
    "issueDate",
    "dueDate",
    "paymentTerms",
    "currency",
    "netAmount",
    "nonTaxedAmount",
    "vatAmount",
    "perceptionsAmount",
    "totalAmount",
    "cae",
    "caeDueDate",
    "lines",
];

/// Statuses (lowercase keys): `processing`, `review`, `validated`, `approved`, `exported`, `error`,
/// `voided`.
pub const STATUSES: [&str; 7] = [
    "processing",
    "review",
    "validated",
    "approved",
    "exported",
    "error",
    "voided",
];
/// The statuses a figure can count: a `voided` document is in no total.
pub const COUNTED_STATUSES: [&str; 6] = [
    "processing",
    "review",
    "validated",
    "approved",
    "exported",
    "error",
];
/// Intake channels: `upload`, `whatsapp`, `email`.
pub const SOURCES: [&str; 3] = ["upload", "whatsapp", "email"];
/// Document types (the Salesforce picklist values).
pub const DOCUMENT_TYPES: [&str; 7] = [
    "Factura",
    "NotaCredito",
    "NotaDebito",
    "Remito",
    "OrdenCompra",
    "Recibo",
    "Otro",
];
/// Export formats.
pub const EXPORT_FORMATS: [&str; 4] = ["xlsx", "csv", "csv-semicolon", "tsv"];

/// Severity of a validation check (T8): `OK`, `WARN` or `ERROR`. An `ERROR` blocks the approval.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum ArconteSeverity {
    Ok,
    Warn,
    Error,
}

/// One validation check of a document (port of `ArconteValidator.Check`): `code` is the stable
/// technical name (`REQUIRED`, `SUPPLIER_TAX_ID`, `BUYER_TAX_ID`, `TOTALS`, `LINES`, `CAE`,
/// `DUPLICATE`, `CONFIDENCE`, `QR`, `REREAD`), `message` is shown to the person (Spanish) and
/// `field` is the API name of the field to fix (`totalAmount`, `supplierTaxId`...), when there is one.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteValidationCheck {
    pub code: String,
    pub severity: ArconteSeverity,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
}

/// Level of an alert (T8): `warn` counts in `alertCount`, `info` only informs.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ArconteAlertLevel {
    Warn,
    Info,
}

/// One alert of a document (port of `ArconteAlerts.Alert`): what draws attention compared with
/// what is known of the same supplier. They inform; they never block the approval.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteAlert {
    /// `FUTURE_DATE`, `OLD_DATE`, `NEW_SUPPLIER`, `TWIN`, `AMOUNT`, `PRICE`, `DUE_SOON`, `OVERDUE`.
    pub code: String,
    pub level: ArconteAlertLevel,
    /// Short title (Spanish).
    pub label: String,
    /// What was compared and found (Spanish).
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
}

/// One line of a document.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteDocumentLine {
    pub line_number: i32,
    pub code: Option<String>,
    pub description: Option<String>,
    pub quantity: Option<String>,
    pub unit: Option<String>,
    pub unit_price: Option<String>,
    pub vat_rate: Option<String>,
    pub amount: Option<String>,
}

/// The other live document a duplicate looks like. A field the reader may not see is absent.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteDuplicate {
    pub id: String,
    pub code: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supplier_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub letter: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub point_of_sale: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document_number: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_amount: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
}

/// One value of a reading, by the API name of the field.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteReadField {
    pub field: String,
    pub value: String,
    /// What the model said, 0 to 100; `null` for the data it gives without one (type, letter).
    pub confidence: Option<i32>,
}

/// What a model read in a document, before any correction (`GET /documents/{id}/readings`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteReading {
    pub id: String,
    /// `first` (it fills the document) or `control` (the second reading of a doubtful one).
    pub kind: String,
    pub model: String,
    /// Two readings with the same value were made with the same prompt.
    pub prompt_version: String,
    /// Only the values it found, without the fields the caller may not read.
    pub fields: Vec<ArconteReadField>,
    /// `null` when the caller may not read the lines.
    pub lines: Option<Vec<ArconteDocumentLine>>,
    pub created_at: String,
}

/// A document. `lines` is only present in the detail (`GET /documents/{id}` and the actions).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteDocument {
    pub id: String,
    /// `ARC-000147`.
    pub code: String,
    pub status: String,
    pub source: String,
    pub source_reference: Option<String>,
    pub file_name: Option<String>,
    pub content_type: Option<String>,
    #[typeshare(serialized_as = "Option<i32>")]
    pub file_size: Option<i64>,
    pub document_type: Option<String>,
    pub letter: Option<String>,
    pub point_of_sale: Option<String>,
    pub document_number: Option<String>,
    pub issue_date: Option<String>,
    pub due_date: Option<String>,
    pub supplier_name: Option<String>,
    pub supplier_tax_id: Option<String>,
    pub supplier_foreign: bool,
    pub buyer_name: Option<String>,
    pub buyer_tax_id: Option<String>,
    pub payment_terms: Option<String>,
    pub currency: Option<String>,
    pub net_amount: Option<String>,
    pub non_taxed_amount: Option<String>,
    pub vat_amount: Option<String>,
    pub perceptions_amount: Option<String>,
    pub total_amount: Option<String>,
    pub cae: Option<String>,
    pub cae_due_date: Option<String>,
    pub confidence: Option<String>,
    /// `{ "totalAmount": 97.5, ... }`.
    pub field_confidence: Value,
    /// API names of the fields a person changed.
    pub corrected_fields: Vec<String>,
    pub human_touched: bool,
    pub qr_status: Option<String>,
    pub notes: Option<String>,
    pub alert_count: i32,
    /// Validation checks, recomputed after every reading and every edit (T8).
    pub validation: Vec<ArconteValidationCheck>,
    /// Alerts, recomputed with the validation (T8); `alertCount` counts the `warn` ones.
    pub alerts: Vec<ArconteAlert>,
    pub error_message: Option<String>,
    pub processing_ms: Option<i32>,
    pub model: Option<String>,
    pub approved_at: Option<String>,
    pub approved_by: Option<String>,
    pub exported_at: Option<String>,
    /// Who voided the document, when and why; only for status `voided`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voided_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voided_by: Option<String>,
    /// Display name of `voidedBy`; only in the detail and the actions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voided_by_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub void_reason: Option<String>,
    /// `true` for a document in `processing` past the server's limit (its reading did not finish
    /// and it can be read again); absent otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub processing_stuck: Option<bool>,
    pub created_by: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// Sender of the mail the document arrived in; only for source `email` (the list and the
    /// detail), absent otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email_from: Option<String>,
    /// Subject of that mail; only for source `email`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email_subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lines: Option<Vec<ArconteDocumentLine>>,
    /// Who the `DUPLICATE` error is about; only in the detail and the actions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duplicate_of: Option<ArconteDuplicate>,
}

/// Counts for the filter bar: per status, per source, and with alerts (each ignores its own filter).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteDocumentCounts {
    #[typeshare(serialized_as = "HashMap<String, i32>")]
    pub by_status: BTreeMap<String, i64>,
    #[typeshare(serialized_as = "HashMap<String, i32>")]
    pub by_source: BTreeMap<String, i64>,
    #[typeshare(serialized_as = "i32")]
    pub alerts: i64,
}

/// Numbers above the list.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteDocumentSummary {
    /// Documents in `review` or `validated` (all periods).
    #[typeshare(serialized_as = "i32")]
    pub to_review: i64,
    /// Documents in `approved` (all periods).
    #[typeshare(serialized_as = "i32")]
    pub ready_to_export: i64,
    /// Share (0..100, whole) of the approved/exported documents of the period nobody touched.
    pub straight_through_pct: i32,
}

/// Most documents one `POST /api/v1/arconte/documents/states` answers.
pub const STATES_LIMIT: usize = 500;

/// Body of `POST /api/v1/arconte/documents/states`: at most [`STATES_LIMIT`] ids.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArconteDocumentStatesRequest {
    pub ids: Vec<String>,
}

/// How the reading of one document goes.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteDocumentState {
    pub id: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    /// `processing` for longer than a reading takes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub processing_stuck: Option<bool>,
}

/// Answer of `POST /api/v1/arconte/documents/states`: the live documents among the ids asked, in
/// no particular order. An id without an entry is gone (or was never this company's).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteDocumentStates {
    pub documents: Vec<ArconteDocumentState>,
}

/// `GET /api/v1/arconte/documents`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteDocumentList {
    /// The period listed, in days; `0` = every date (`?days=all`).
    pub days: i32,
    #[typeshare(serialized_as = "i32")]
    pub total: i64,
    pub page: i32,
    pub page_size: i32,
    pub documents: Vec<ArconteDocument>,
    pub counts: ArconteDocumentCounts,
    pub summary: ArconteDocumentSummary,
}

/// Body of `POST /api/v1/arconte/documents/export`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteExportRequest {
    /// `xlsx`, `csv`, `csv-semicolon` or `tsv`; blank = the tenant's default.
    pub format: Option<String>,
    /// Chosen documents (approved or already exported); empty = every approved one.
    pub ids: Option<Vec<String>>,
}

/// Largest file of the upload intake (4 MB: the base64 and the n8n request must fit in memory).
pub const UPLOAD_MAX_BYTES: usize = 4 * 1024 * 1024;
/// Most files of one upload request.
pub const UPLOAD_MAX_FILES: usize = 8;
/// Body limit of `POST /documents/upload`: the files plus the multipart framing.
pub const UPLOAD_BODY_LIMIT: usize = UPLOAD_MAX_FILES * UPLOAD_MAX_BYTES + 256 * 1024;
/// Content types the intake stores (decided from the file's bytes, never from its name).
pub const UPLOAD_CONTENT_TYPES: [&str; 4] =
    ["application/pdf", "image/jpeg", "image/png", "image/webp"];

/// Outcome of one file of `POST /api/v1/arconte/documents/upload`: accepted with the new document
/// (status `processing`), or rejected with a `code` (`ARCONTE_FILE_TYPE_NOT_SUPPORTED`,
/// `ARCONTE_FILE_TOO_LARGE`, `ARCONTE_FILE_EMPTY`, `ARCONTE_UPLOAD_FAILED`) and a Spanish `reason`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteUploadFile {
    pub file_name: String,
    pub accepted: bool,
    pub document_id: Option<String>,
    pub code: Option<String>,
    pub reason: Option<String>,
}

/// Answer of the upload: one entry per file, in the order received.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteUploadResponse {
    pub files: Vec<ArconteUploadFile>,
}

/// Settings of the tenant (`GET` / `PUT /api/v1/arconte/settings`). `features` keys: AutoApprove,
/// Reread, Agreement, ConfirmReading, Duplicates, Alerts, FiscalCode, Ask, EmailIntake,
/// WhatsAppIntake, WhatsAppReply.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteSettings {
    #[typeshare(serialized_as = "HashMap<String, bool>")]
    pub features: BTreeMap<String, bool>,
    pub fiscal_formats: Vec<String>,
    pub confidence_threshold: i32,
    pub amount_percent: i32,
    pub price_percent: i32,
    pub old_days: i32,
    pub due_soon_days: i32,
    pub default_days: i32,
    pub default_export_format: String,
    pub ask_objects: Vec<String>,
    pub manual_minutes: i32,
    pub reading_models: Vec<String>,
    pub control_model: String,
    pub timeout_sec: i32,
}

/// One slice of the Estadísticas charts: a status, a channel, a day/week, a supplier or a currency.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteInsightsSlice {
    /// Status / channel key, `YYYY-MM-DD` (series), supplier name or currency code (totals).
    pub key: String,
    #[typeshare(serialized_as = "i32")]
    pub total: i64,
    /// Approved/exported amount, NUMERIC as a decimal string (suppliers and totals only).
    pub amount: Option<String>,
    /// Currency of `amount` (suppliers only).
    pub currency: Option<String>,
}

/// `GET /api/v1/arconte/insights?days=30|60|90|365`: the figures of the period for the tenant
/// (port of the Salesforce `ArconteInsights.getImpact`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArconteInsights {
    pub days: i32,
    /// `day` (up to 90 days) or `week` (365 days); the series has one entry per bucket, zeros included.
    pub granularity: String,
    /// Everything that came in during the period.
    #[typeshare(serialized_as = "i32")]
    pub received: i64,
    /// Read: in review, validated, approved or exported.
    #[typeshare(serialized_as = "i32")]
    pub read: i64,
    /// Approved or exported with no human touch.
    #[typeshare(serialized_as = "i32")]
    pub untouched: i64,
    /// In `review` or `validated`.
    #[typeshare(serialized_as = "i32")]
    pub waiting: i64,
    /// In `error`.
    #[typeshare(serialized_as = "i32")]
    pub failed: i64,
    #[typeshare(serialized_as = "i32")]
    pub with_alerts: i64,
    /// Mean reading time in seconds (one decimal), absent without readings.
    pub average_seconds: Option<String>,
    pub manual_minutes: i32,
    /// `untouched × manualMinutes / 60`, one decimal, as text.
    pub hours_saved: String,
    /// Sum of the approved/exported totals in `amountCurrency` (the currency with most documents).
    pub amount_processed: String,
    pub amount_currency: Option<String>,
    /// Approved/exported amount per currency.
    pub totals: Vec<ArconteInsightsSlice>,
    pub series: Vec<ArconteInsightsSlice>,
    /// Top 6 suppliers by amount in `amountCurrency`.
    pub top_suppliers: Vec<ArconteInsightsSlice>,
    /// One entry per status, zeros included.
    pub by_status: Vec<ArconteInsightsSlice>,
    /// One entry per channel, zeros included.
    pub by_source: Vec<ArconteInsightsSlice>,
}

/// One priced line of an approved or exported document (`GET /purchase-prices`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArcontePurchasePrice {
    pub document_id: String,
    pub code: String,
    pub supplier_name: Option<String>,
    pub supplier_tax_id: Option<String>,
    /// `YYYY-MM-DD` of the invoice, or of the day it arrived when the invoice has no date.
    pub issue_date: Option<String>,
    pub currency: Option<String>,
    pub description: String,
    pub quantity: Option<String>,
    pub unit: Option<String>,
    pub unit_price: String,
    pub amount: Option<String>,
}

/// `GET /api/v1/arconte/purchase-prices?days=30|60|90|365`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArcontePurchasePrices {
    pub days: i32,
    pub lines: Vec<ArcontePurchasePrice>,
}
