//! `/api/v1/arconte/documents` and `/settings` (T6 of arconte-os): list with filters and counts,
//! detail, edit, approve, reprocess, soft delete, export and the tenant settings. Port of the
//! Salesforce `ArconteController` / `ArconteExport` / `ArconteFeatures`. Reading (T7) and
//! validation / alerts (T8) fill the data this module stores and shows.
//!
//! Gate: the same as the pilot (`ArconteAccess`: module licence, then `app.arconte:visible`),
//! plus one capability per action, each satisfied only by its own explicit grant (Salesforce
//! style: `setup:manage` passes none of them, migration 0080 gave administrator sets every one):
//! read `arconte_documents:read`, edit `arconte_documents:edit`, delete `arconte_documents:delete`,
//! approve `tool.arconte_approve:execute`, export `tool.arconte_export:execute`, void (an exported
//! document, which is never deleted) `tool.arconte_void:execute`, re-read (Releer)
//! edit plus `tool.arconte_reprocess:execute`; settings are read with the read capability (the
//! screens use their thresholds) and written only with `tool.arconte-settings:execute`.

use std::collections::{BTreeMap, HashMap};

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use chrono::{DateTime, Datelike, Duration, NaiveDate, Utc};
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_storage::{ObjectKey, ObjectStore, Scope};
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::arconte_documents::{
    ArconteDocumentFilter, ArconteDocumentRow, ArconteDocumentSort, ArconteLineRow,
    ArcontePurchasePriceRow, ArconteReadingRow, ArconteSettingsRow, PatchValue,
    STUCK_PROCESSING_MINUTES,
};
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::arconte_documents::{
    ArconteDocument, ArconteDocumentCounts, ArconteDocumentLine, ArconteDocumentList,
    ArconteDocumentState, ArconteDocumentStates, ArconteDocumentStatesRequest,
    ArconteDocumentSummary, ArconteDuplicate, ArconteExportRequest, ArconteInsights,
    ArconteInsightsSlice, ArcontePurchasePrice, ArcontePurchasePrices, ArconteReadField,
    ArconteReading, ArconteSettings, ArconteSeverity, COUNTED_STATUSES, DOCUMENT_TYPES,
    EXPORT_FORMATS, SOURCES, STATES_LIMIT, STATUSES, UPLOAD_BODY_LIMIT,
};
use vantegrate_core_types::grants::{
    Action, ResourceType, TOOL_ARCONTE_SCREEN_APPROVE, TOOL_ARCONTE_SCREEN_EXPORT,
    TOOL_ARCONTE_SCREEN_REPROCESS, TOOL_ARCONTE_SCREEN_VOID, TOOL_ARCONTE_SETTINGS,
};
use vantegrate_core_types::modules;

use crate::app::AppState;
use crate::arconte::{ArconteAccess, iso};
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::custom_objects::{object_body, reject_unknown};
use crate::error::{ApiError, code};
use crate::permission_sets::{begin, internal};
use crate::validation::Fields;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/documents", get(list_documents))
        .route("/documents/export", post(export_documents))
        .route("/documents/states", post(document_states))
        .route(
            "/documents/upload",
            post(crate::arconte_intake::upload)
                .layer(axum::extract::DefaultBodyLimit::max(UPLOAD_BODY_LIMIT)),
        )
        .route(
            "/documents/{id}",
            get(get_document)
                .patch(patch_document)
                .delete(delete_document),
        )
        .route("/documents/{id}/file", get(get_document_file))
        .route("/documents/{id}/readings", get(get_document_readings))
        .route("/documents/{id}/approve", post(approve_document))
        .route("/documents/{id}/reprocess", post(reprocess_document))
        .route("/documents/{id}/void", post(void_document))
        .route("/settings", get(get_settings).put(put_settings))
        .route("/insights", get(get_insights))
        .route("/purchase-prices", get(get_purchase_prices))
        .route(
            "/conversations/{id}/documents",
            get(crate::arconte_console::conversation_documents),
        )
}

// ── Capabilities ───────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy)]
pub(crate) enum Cap {
    Read,
    Edit,
    Delete,
    Approve,
    Export,
    Void,
    /// Releer: the object `:edit` AND the user-run feature's grant.
    Reprocess,
    /// The Arconte feature settings (write).
    Settings,
}

/// Tool grant of the user-run feature «Releer» (the screen's capability; VantiOS has its own
/// `tool.vantios-arconte-reprocess:execute` on top, like approve and export).
pub(crate) const TOOL_REPROCESS: &str = TOOL_ARCONTE_SCREEN_REPROCESS;
/// Tool grant of the Setup surface of the Arconte feature switches and thresholds.
pub(crate) const TOOL_SETTINGS: &str = TOOL_ARCONTE_SETTINGS;

/// The action's own explicit grant is required, whoever the person is (403 names it):
/// `setup:manage` is not a pass.
pub(crate) fn require(p: &Principal, cap: Cap) -> Result<(), ApiError> {
    match cap {
        Cap::Read => p.require(ResourceType::Object, "arconte_documents", Action::Read),
        Cap::Edit => p.require(ResourceType::Object, "arconte_documents", Action::Edit),
        Cap::Delete => p.require(ResourceType::Object, "arconte_documents", Action::Delete),
        Cap::Approve => p.require(
            ResourceType::Tool,
            TOOL_ARCONTE_SCREEN_APPROVE,
            Action::Execute,
        ),
        Cap::Export => p.require(
            ResourceType::Tool,
            TOOL_ARCONTE_SCREEN_EXPORT,
            Action::Execute,
        ),
        Cap::Void => p.require(
            ResourceType::Tool,
            TOOL_ARCONTE_SCREEN_VOID,
            Action::Execute,
        ),
        Cap::Reprocess => {
            p.require(ResourceType::Object, "arconte_documents", Action::Edit)?;
            p.require(ResourceType::Tool, TOOL_REPROCESS, Action::Execute)
        }
        Cap::Settings => p.require(ResourceType::Tool, TOOL_SETTINGS, Action::Execute),
    }
}

fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::ARCONTE_DOCUMENT_NOT_FOUND,
        "El documento no existe.",
    )
}

fn invalid_state(detail: impl Into<String>) -> ApiError {
    ApiError::conflict(code::ARCONTE_INVALID_STATE, detail)
}

fn doc_id(raw: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(raw).map_err(|_| not_found())
}

// ── Pure helpers ───────────────────────────────────────────────────────────────────────────────

/// A JSON member or text as a decimal with at most `max_int` integer and `max_frac` fraction
/// digits (`-12.50`): returned trimmed, still text (never a float). `None` when it is not one.
pub(crate) fn parse_decimal(raw: &str, max_int: usize, max_frac: usize) -> Option<String> {
    let t = raw.trim();
    let digits = t.strip_prefix('-').unwrap_or(t);
    let (int, frac) = digits.split_once('.').unwrap_or((digits, ""));
    let all_digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    let well_formed = !int.is_empty()
        && all_digits(int)
        && all_digits(frac)
        && (frac.is_empty() == !digits.contains('.'));
    (well_formed && int.len() <= max_int && frac.len() <= max_frac).then(|| t.to_string())
}

/// `-0012.5000` -> `-12.5`, `0.00` -> `0`: equal numbers compare equal as text.
pub(crate) fn canonical_decimal(s: &str) -> String {
    let (neg, digits) = match s.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, s),
    };
    let (int, frac) = digits.split_once('.').unwrap_or((digits, ""));
    let int = int.trim_start_matches('0');
    let frac = frac.trim_end_matches('0');
    let int = if int.is_empty() { "0" } else { int };
    let zero = int == "0" && frac.is_empty();
    let sign = if neg && !zero { "-" } else { "" };
    if frac.is_empty() {
        format!("{sign}{int}")
    } else {
        format!("{sign}{int}.{frac}")
    }
}

/// Port of `ArconteExtractionService.uniqueKeyOf`: supplier digits (or, for a foreign supplier
/// without tax id, its upper-case alphanumeric name) | type | letter | point of sale and number
/// without leading zeros, cut to 80 characters. `None` without supplier or number.
pub(crate) fn unique_key_of(
    tax_id: Option<&str>,
    foreign: bool,
    name: Option<&str>,
    document_type: Option<&str>,
    letter: Option<&str>,
    point_of_sale: Option<&str>,
    number: Option<&str>,
) -> Option<String> {
    let mut supplier: String = tax_id
        .unwrap_or_default()
        .chars()
        .filter(char::is_ascii_digit)
        .collect();
    if supplier.is_empty() && foreign {
        supplier = name
            .unwrap_or_default()
            .to_uppercase()
            .chars()
            .filter(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
            .collect();
    }
    let number = number.map(str::trim).filter(|n| !n.is_empty())?;
    if supplier.is_empty() {
        return None;
    }
    let strip = |s: &str| s.trim_start_matches('0').to_string();
    let key = format!(
        "{supplier}|{}|{}|{}|{}",
        document_type.unwrap_or_default(),
        letter.unwrap_or_default(),
        strip(point_of_sale.unwrap_or_default()),
        strip(number)
    );
    Some(key.chars().take(80).collect())
}

/// Does the stored validation (T8: a JSON array of `{ "severity": "ERROR" | "WARN" | "OK", .. }`)
/// hold an ERROR? Empty or unreadable validation holds none.
pub(crate) fn validation_has_error(validation: &str) -> bool {
    serde_json::from_str::<Value>(validation)
        .ok()
        .and_then(|v| v.as_array().cloned())
        .is_some_and(|checks| {
            checks.iter().any(|c| {
                c.get("severity")
                    .and_then(Value::as_str)
                    .is_some_and(|s| s.eq_ignore_ascii_case("error"))
            })
        })
}

/// Whole percent, rounded half up, of `part` in `whole` (0 when there is nothing).
pub(crate) fn percent(part: i64, whole: i64) -> i32 {
    if whole <= 0 {
        return 0;
    }
    ((part * 100 + whole / 2) / whole) as i32
}

// ── Row -> DTO ─────────────────────────────────────────────────────────────────────────────────

fn day(d: Option<NaiveDate>) -> Option<String> {
    d.map(|d| d.format("%Y-%m-%d").to_string())
}

fn json_or(text: &str, empty: Value) -> Value {
    serde_json::from_str(text).unwrap_or(empty)
}

/// The entries of a stored jsonb array (validation checks, alerts) that have the expected shape.
fn list_of<T: serde::de::DeserializeOwned>(text: &str) -> Vec<T> {
    serde_json::from_str::<Vec<Value>>(text)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|mut v| {
            // An entry written without a message (older or hand-made rows) shows an empty one.
            if let Some(entry) = v.as_object_mut() {
                entry
                    .entry("message")
                    .or_insert(Value::String(String::new()));
            }
            serde_json::from_value(v).ok()
        })
        .collect()
}

pub(crate) fn line_dto(l: ArconteLineRow) -> ArconteDocumentLine {
    ArconteDocumentLine {
        line_number: l.line_number,
        code: l.code,
        description: l.description,
        quantity: l.quantity,
        unit: l.unit,
        unit_price: l.unit_price,
        vat_rate: l.vat_rate,
        amount: l.amount,
    }
}

pub(crate) fn to_dto(r: ArconteDocumentRow, lines: Option<Vec<ArconteLineRow>>) -> ArconteDocument {
    let processing_stuck = stuck_in_processing(&r).then_some(true);
    ArconteDocument {
        id: r.id.to_string(),
        code: r.code,
        status: r.status,
        source: r.source,
        source_reference: r.source_reference,
        file_name: r.file_name,
        content_type: r.content_type,
        file_size: r.file_size,
        document_type: r.document_type,
        letter: r.letter,
        point_of_sale: r.point_of_sale,
        document_number: r.document_number,
        issue_date: day(r.issue_date),
        due_date: day(r.due_date),
        supplier_name: r.supplier_name,
        supplier_tax_id: r.supplier_tax_id,
        supplier_foreign: r.supplier_foreign,
        buyer_name: r.buyer_name,
        buyer_tax_id: r.buyer_tax_id,
        payment_terms: r.payment_terms,
        currency: r.currency,
        net_amount: r.net_amount,
        non_taxed_amount: r.non_taxed_amount,
        vat_amount: r.vat_amount,
        perceptions_amount: r.perceptions_amount,
        total_amount: r.total_amount,
        cae: r.cae,
        cae_due_date: day(r.cae_due_date),
        confidence: r.confidence,
        field_confidence: json_or(&r.field_confidence, Value::Object(Map::new())),
        corrected_fields: r.corrected_fields,
        human_touched: r.human_touched,
        qr_status: r.qr_status,
        notes: r.notes,
        alert_count: r.alert_count,
        validation: list_of(&r.validation),
        alerts: list_of(&r.alerts),
        error_message: r.error_message,
        processing_ms: r.processing_ms,
        model: r.model,
        approved_at: r.approved_at.map(iso),
        approved_by: r.approved_by.map(|u| u.to_string()),
        exported_at: r.exported_at.map(iso),
        voided_at: r.voided_at.map(iso),
        voided_by: r.voided_by.map(|u| u.to_string()),
        voided_by_name: None,
        void_reason: r.void_reason,
        processing_stuck,
        created_by: r.created_by.map(|u| u.to_string()),
        created_at: iso(r.created_at),
        updated_at: iso(r.updated_at),
        email_from: None,
        email_subject: None,
        lines: lines.map(|l| l.into_iter().map(line_dto).collect()),
        duplicate_of: None,
    }
}

// ── Field-level security ───────────────────────────────────────────────────────────────────────

/// Resource the field grants hang on: `arconte_documents.<field>:read|edit` (the same shape the
/// Setup catalog builds with `fieldGrantKey(resource, apiName, action)`).
const FIELD_RESOURCE: &str = "arconte_documents";
/// The line items are one field for security: `arconte_documents.lines:read|edit`.
const LINES_FIELD: &str = "lines";

/// Field-level security of an Arconte document field, fail-closed (no grant, no access; read is
/// implied by `:edit`, as for records). `setup:manage` is no pass: an administrator holds the
/// field grants in their permission set (migration 0080) like anyone, and revoking one hides it.
pub(crate) fn field_allowed(p: &Principal, field: &str, action: Action) -> bool {
    crate::records::field_granted(&p.capabilities, FIELD_RESOURCE, field, action)
}

/// Every field of a document that is editable by hand or rewritten by a re-read.
fn all_fields() -> impl Iterator<Item = &'static str> {
    FIELDS.iter().map(|s| s.api).chain([LINES_FIELD])
}

/// 403 `FIELD_PERMISSION` with a `/<field>` pointer per field of `fields` the principal may not
/// edit; nothing is written by the caller before this answers.
pub(crate) fn require_field_edit<'a>(
    p: &Principal,
    fields: impl Iterator<Item = &'a str>,
) -> Result<(), ApiError> {
    require_fields(p, fields, Action::Edit)
}

/// The same 403 for `:read` (the export file carries every field).
pub(crate) fn require_field_read<'a>(
    p: &Principal,
    fields: impl Iterator<Item = &'a str>,
) -> Result<(), ApiError> {
    require_fields(p, fields, Action::Read)
}

/// 403 `FIELD_PERMISSION` unless the principal may read every field of a document (what a file
/// or a total over all of them carries); VantiOS' export proposal asks it before showing amounts.
pub(crate) fn require_all_fields_readable(p: &Principal) -> Result<(), ApiError> {
    require_field_read(p, all_fields())
}

fn require_fields<'a>(
    p: &Principal,
    fields: impl Iterator<Item = &'a str>,
    action: Action,
) -> Result<(), ApiError> {
    let verb = if action == Action::Edit {
        "edit"
    } else {
        "read"
    };
    let denied: Vec<FieldError> = fields
        .filter(|f| !field_allowed(p, f, action))
        .map(|f| FieldError {
            pointer: format!("/{f}"),
            detail: format!("missing capability to {verb} {f}"),
        })
        .collect();
    if denied.is_empty() {
        return Ok(());
    }
    let mut err = ApiError::new(
        StatusCode::FORBIDDEN,
        "FIELD_PERMISSION",
        "missing field capability",
    );
    err.errors = denied;
    Err(err)
}

/// Whether the principal may read every one of `fields`.
pub(crate) fn readable_all(p: &Principal, fields: &[&str]) -> bool {
    fields.iter().all(|f| field_allowed(p, f, Action::Read))
}

/// The API names of the fields this principal may NOT read (what a filter, sort or search of the
/// documents must not touch).
pub(crate) fn hidden_fields(p: &Principal) -> Vec<&'static str> {
    all_fields()
        .filter(|f| !field_allowed(p, f, Action::Read))
        .collect()
}

/// The fields whose values a validation check or an alert states in its message, by code. A check
/// or alert is shown only when every one of them (and its own `field`) is readable; a code that
/// quotes no field value (the QR status, the re-read note) is always shown.
fn quoted_fields(code: &str) -> &'static [&'static str] {
    match code {
        "REQUIRED" => &[
            "supplierName",
            "supplierTaxId",
            "documentNumber",
            "issueDate",
            "totalAmount",
            "currency",
        ],
        "SUPPLIER_TAX_ID" => &["supplierTaxId", "supplierForeign"],
        "BUYER_TAX_ID" => &["buyerTaxId"],
        "TOTALS" => &[
            "netAmount",
            "nonTaxedAmount",
            "vatAmount",
            "perceptionsAmount",
            "totalAmount",
        ],
        "LINES" => &["lines", "netAmount", "totalAmount"],
        "VAT" => &["lines", "netAmount", "vatAmount"],
        "CAE" => &["cae", "caeDueDate", "issueDate"],
        "DUPLICATE" => &[
            "supplierTaxId",
            "documentType",
            "pointOfSale",
            "documentNumber",
        ],
        // Names the fields read below the threshold.
        "CONFIDENCE" => &[
            "documentType",
            "letter",
            "supplierName",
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
        ],
        "FUTURE_DATE" | "OLD_DATE" => &["issueDate"],
        "OVERDUE" | "DUE_SOON" => &["dueDate"],
        "NEW_SUPPLIER" => &["supplierName", "supplierTaxId"],
        "TWIN" => &["supplierName", "totalAmount", "issueDate", "documentNumber"],
        "AMOUNT" => &["supplierName", "totalAmount"],
        "PRICE" => &["supplierName", "lines"],
        _ => &[],
    }
}

/// Whether a validation check or alert (`code`, with its own `field`) may be shown to `p`.
pub(crate) fn finding_visible(p: &Principal, code: &str, field: Option<&str>) -> bool {
    readable_all(p, quoted_fields(code)) && field.is_none_or(|f| field_allowed(p, f, Action::Read))
}

/// The insights as this principal may read them: the amounts need `totalAmount` and `currency`,
/// the supplier ranking needs `supplierName` and `totalAmount` as well.
pub(crate) fn redact_insights(p: &Principal, d: &mut ArconteInsights) {
    if !readable_all(p, &["totalAmount", "currency"]) {
        d.totals.clear();
        d.amount_processed = "0".to_string();
        d.amount_currency = None;
    }
    if !readable_all(p, &["supplierName", "totalAmount", "currency"]) {
        d.top_suppliers.clear();
    }
}

/// The purchase prices as this principal may read them: the priced lines need `lines`; each
/// document field next to a line needs its own `:read`.
pub(crate) fn redact_prices(p: &Principal, d: &mut ArcontePurchasePrices) {
    if !field_allowed(p, LINES_FIELD, Action::Read) {
        d.lines.clear();
        return;
    }
    let (name, tax, date, currency) = (
        field_allowed(p, "supplierName", Action::Read),
        field_allowed(p, "supplierTaxId", Action::Read),
        field_allowed(p, "issueDate", Action::Read),
        field_allowed(p, "currency", Action::Read),
    );
    for l in &mut d.lines {
        l.supplier_name = l.supplier_name.take().filter(|_| name);
        l.supplier_tax_id = l.supplier_tax_id.take().filter(|_| tax);
        l.issue_date = l.issue_date.take().filter(|_| date);
        l.currency = l.currency.take().filter(|_| currency);
    }
}

/// The document as this principal may read it: a field without `:read` (or `:edit`) comes back
/// empty (`null`, `false` for `supplierForeign`, no `lines`) and its confidence and correction
/// marks are dropped, so the wire type keeps its shape.
pub(crate) fn redact(p: &Principal, d: &mut ArconteDocument) {
    let hidden = |field: &str| !field_allowed(p, field, Action::Read);
    d.document_type = d.document_type.take().filter(|_| !hidden("documentType"));
    d.letter = d.letter.take().filter(|_| !hidden("letter"));
    d.supplier_name = d.supplier_name.take().filter(|_| !hidden("supplierName"));
    if hidden("supplierForeign") {
        d.supplier_foreign = false;
    }
    d.supplier_tax_id = d
        .supplier_tax_id
        .take()
        .filter(|_| !hidden("supplierTaxId"));
    d.buyer_name = d.buyer_name.take().filter(|_| !hidden("buyerName"));
    d.buyer_tax_id = d.buyer_tax_id.take().filter(|_| !hidden("buyerTaxId"));
    d.point_of_sale = d.point_of_sale.take().filter(|_| !hidden("pointOfSale"));
    d.document_number = d
        .document_number
        .take()
        .filter(|_| !hidden("documentNumber"));
    d.issue_date = d.issue_date.take().filter(|_| !hidden("issueDate"));
    d.due_date = d.due_date.take().filter(|_| !hidden("dueDate"));
    d.payment_terms = d.payment_terms.take().filter(|_| !hidden("paymentTerms"));
    d.currency = d.currency.take().filter(|_| !hidden("currency"));
    d.net_amount = d.net_amount.take().filter(|_| !hidden("netAmount"));
    d.non_taxed_amount = d
        .non_taxed_amount
        .take()
        .filter(|_| !hidden("nonTaxedAmount"));
    d.vat_amount = d.vat_amount.take().filter(|_| !hidden("vatAmount"));
    d.perceptions_amount = d
        .perceptions_amount
        .take()
        .filter(|_| !hidden("perceptionsAmount"));
    d.total_amount = d.total_amount.take().filter(|_| !hidden("totalAmount"));
    d.cae = d.cae.take().filter(|_| !hidden("cae"));
    d.cae_due_date = d.cae_due_date.take().filter(|_| !hidden("caeDueDate"));
    if hidden(LINES_FIELD) {
        d.lines = None;
    }
    if let Value::Object(map) = &mut d.field_confidence {
        map.retain(|k, _| !hidden(k));
    }
    d.corrected_fields.retain(|k| !hidden(k));
    // A check or alert that quotes a field the principal cannot read is dropped.
    d.validation
        .retain(|c| finding_visible(p, &c.code, c.field.as_deref()));
    d.alerts
        .retain(|a| finding_visible(p, &a.code, a.field.as_deref()));
}

// ── Settings ───────────────────────────────────────────────────────────────────────────────────

/// Feature keys (Salesforce `ArconteFeatures`) and whether each starts on. The two WhatsApp ones
/// change a channel shared with other uses, and `EmailIntake` needs a mailbox configured first, so
/// they start off.
const FEATURES: [(&str, bool); 11] = [
    ("AutoApprove", true),
    ("Reread", true),
    ("Agreement", true),
    ("ConfirmReading", true),
    ("Duplicates", true),
    ("Alerts", true),
    ("FiscalCode", true),
    ("Ask", true),
    ("EmailIntake", false),
    ("WhatsAppIntake", false),
    ("WhatsAppReply", false),
];
const FISCAL_FORMATS: [&str; 1] = ["AR"];
const ASK_OBJECTS: [&str; 2] = ["arconte_documents", "arconte_document_lines"];
const PERIODS: [i32; 4] = [30, 60, 90, 365];

pub(crate) fn default_settings() -> ArconteSettingsRow {
    ArconteSettingsRow {
        features: "{}".into(),
        fiscal_formats: vec!["AR".into()],
        confidence_threshold: 85,
        alert_amount_percent: 30,
        alert_price_percent: 10,
        alert_old_days: 180,
        due_soon_days: 7,
        default_days: 30,
        default_export_format: "xlsx".into(),
        ask_objects: ASK_OBJECTS.iter().map(|s| s.to_string()).collect(),
        manual_minutes: 5,
        reading_models: vec!["google/gemini-3.1-flash-lite".into()],
        control_model: "openai/gpt-4.1-mini".into(),
        timeout_sec: 120,
    }
}

/// Is the feature switched on? The stored overrides win over the default of `FEATURES`.
pub(crate) fn feature_on(features: &str, key: &str) -> bool {
    let stored: Map<String, Value> = serde_json::from_str(features).unwrap_or_default();
    stored
        .get(key)
        .and_then(Value::as_bool)
        .unwrap_or_else(|| FEATURES.iter().any(|(k, on)| *k == key && *on))
}

fn settings_dto(s: &ArconteSettingsRow) -> ArconteSettings {
    let stored: Map<String, Value> = serde_json::from_str(&s.features).unwrap_or_default();
    let features: BTreeMap<String, bool> = FEATURES
        .iter()
        .map(|(k, on)| {
            let value = stored.get(*k).and_then(Value::as_bool).unwrap_or(*on);
            (k.to_string(), value)
        })
        .collect();
    ArconteSettings {
        features,
        fiscal_formats: s.fiscal_formats.clone(),
        confidence_threshold: s.confidence_threshold,
        amount_percent: s.alert_amount_percent,
        price_percent: s.alert_price_percent,
        old_days: s.alert_old_days,
        due_soon_days: s.due_soon_days,
        default_days: s.default_days,
        default_export_format: s.default_export_format.clone(),
        ask_objects: s.ask_objects.clone(),
        manual_minutes: s.manual_minutes,
        reading_models: s.reading_models.clone(),
        control_model: s.control_model.clone(),
        timeout_sec: s.timeout_sec,
    }
}

/// Applies the members of a `PUT /settings` body over `current`; every wrong member is reported.
pub(crate) fn apply_settings(
    current: ArconteSettingsRow,
    body: &Map<String, Value>,
) -> Result<ArconteSettingsRow, ApiError> {
    let mut f = Fields::new();
    let mut s = current;
    let mut allowed = vec![
        "features",
        "fiscalFormats",
        "defaultDays",
        "defaultExportFormat",
        "askObjects",
        "readingModels",
        "controlModel",
    ];
    let ranged: [(&str, &str, i32, i32); 7] = [
        ("confidenceThreshold", "Umbral de confianza (%)", 50, 100),
        ("timeoutSec", "Tiempo máximo de espera (s)", 10, 600),
        (
            "amountPercent",
            "Total por encima del promedio del proveedor (%)",
            5,
            500,
        ),
        ("pricePercent", "Aumento del precio unitario (%)", 1, 500),
        (
            "oldDays",
            "Días para considerar un documento antiguo",
            30,
            3650,
        ),
        (
            "dueSoonDays",
            "Días de anticipación para avisar un vencimiento",
            1,
            60,
        ),
        (
            "manualMinutes",
            "Minutos que lleva cargar un documento a mano",
            1,
            120,
        ),
    ];
    for (key, name, lo, hi) in ranged {
        allowed.push(key);
        let Some(v) = body.get(key) else { continue };
        let n = v
            .as_i64()
            .filter(|n| (i64::from(lo)..=i64::from(hi)).contains(n))
            .map(|n| n as i32);
        let Some(n) = n else {
            f.reject(
                &format!("/{key}"),
                format!("{name} debe ser un número entero entre {lo} y {hi}."),
            );
            continue;
        };
        match key {
            "confidenceThreshold" => s.confidence_threshold = n,
            "timeoutSec" => s.timeout_sec = n,
            "amountPercent" => s.alert_amount_percent = n,
            "pricePercent" => s.alert_price_percent = n,
            "oldDays" => s.alert_old_days = n,
            "dueSoonDays" => s.due_soon_days = n,
            _ => s.manual_minutes = n,
        }
    }
    reject_unknown(&mut f, body, &allowed);

    if let Some(v) = body.get("defaultDays") {
        match v
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .filter(|n| PERIODS.contains(n))
        {
            Some(n) => s.default_days = n,
            None => {
                f.reject(
                    "/defaultDays",
                    "Período que se muestra al abrir debe ser 30, 60, 90 o 365 días.",
                );
            }
        }
    }
    if let Some(v) = body.get("defaultExportFormat") {
        match v.as_str().filter(|x| EXPORT_FORMATS.contains(x)) {
            Some(x) => s.default_export_format = x.to_string(),
            None => {
                f.reject(
                    "/defaultExportFormat",
                    "Formato de exportación que se ofrece primero debe ser xlsx, csv, csv-semicolon o tsv.",
                );
            }
        }
    }
    if let Some(v) = body.get("features") {
        let mut stored: Map<String, Value> = serde_json::from_str(&s.features).unwrap_or_default();
        match v.as_object() {
            None => {
                f.reject(
                    "/features",
                    "Las funciones deben ser un objeto {nombre: true|false}.",
                );
            }
            Some(map) => {
                for (k, on) in map {
                    if !FEATURES.iter().any(|(name, _)| name == k) {
                        f.reject(
                            &format!("/features/{k}"),
                            format!("No existe la función «{k}»."),
                        );
                    } else if let Some(b) = on.as_bool() {
                        stored.insert(k.clone(), Value::Bool(b));
                    } else {
                        f.reject(&format!("/features/{k}"), "Debe ser verdadero o falso.");
                    }
                }
            }
        }
        s.features = Value::Object(stored).to_string();
    }
    let strings = |v: &Value| -> Option<Vec<String>> {
        v.as_array()?
            .iter()
            .map(|x| x.as_str().map(|t| t.trim().to_string()))
            .collect()
    };
    if let Some(v) = body.get("fiscalFormats") {
        match strings(v) {
            Some(list) if list.iter().all(|c| FISCAL_FORMATS.contains(&c.as_str())) => {
                s.fiscal_formats = list;
            }
            _ => {
                f.reject(
                    "/fiscalFormats",
                    "Países cuyo código se cruza: los formatos válidos son AR.",
                );
            }
        }
    }
    if let Some(v) = body.get("askObjects") {
        match strings(v) {
            Some(list) => match list.iter().find(|n| !ASK_OBJECTS.contains(&n.as_str())) {
                None => s.ask_objects = list,
                Some(bad) => {
                    f.reject("/askObjects", format!("No existe la entidad «{bad}»."));
                }
            },
            None => {
                f.reject(
                    "/askObjects",
                    "Las entidades deben ser una lista de nombres.",
                );
            }
        }
    }
    let model_ok = |m: &str| !m.is_empty() && m.chars().count() <= 200 && !m.contains('\0');
    if let Some(v) = body.get("readingModels") {
        match strings(v) {
            Some(list) if (1..=4).contains(&list.len()) && list.iter().all(|m| model_ok(m)) => {
                s.reading_models = list;
            }
            _ => {
                f.reject(
                    "/readingModels",
                    "Los modelos de lectura deben ser entre 1 y 4 nombres de hasta 200 caracteres.",
                );
            }
        }
    }
    if let Some(v) = body.get("controlModel") {
        match v.as_str().map(str::trim).filter(|m| model_ok(m)) {
            Some(m) => s.control_model = m.to_string(),
            None => {
                f.reject(
                    "/controlModel",
                    "El modelo de control debe ser un nombre de hasta 200 caracteres.",
                );
            }
        }
    }
    f.finish()?;
    Ok(s)
}

pub(crate) async fn load_settings(
    tx: &mut vantegrate_core_store::TenantTx,
) -> Result<ArconteSettingsRow, ApiError> {
    Ok(tx
        .find_arconte_settings()
        .await
        .map_err(|e| internal(&e))?
        .unwrap_or_else(default_settings))
}

async fn get_settings(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
) -> Result<Json<ArconteSettings>, ApiError> {
    require(&principal, Cap::Read)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let s = load_settings(&mut tx).await?;
    Ok(Json(settings_dto(&s)))
}

async fn put_settings(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    body: Bytes,
) -> Result<Json<ArconteSettings>, ApiError> {
    require(&principal, Cap::Settings)?;
    let body = object_body(&body)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let current = load_settings(&mut tx).await?;
    let next = apply_settings(current, &body)?;
    tx.save_arconte_settings(&next)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(settings_dto(&next)))
}

// ── List ───────────────────────────────────────────────────────────────────────────────────────

const MAX_DAYS: i64 = 365;
const MAX_ROWS: i64 = 500;
const DEFAULT_PAGE_SIZE: i64 = 20;
const MAX_PAGE_SIZE: i64 = 100;

/// `days` of an [`ArconteDocumentList`] that reaches every date (`?days=all`).
const EVERY_DATE: i64 = 0;

struct ListArgs {
    filter: ArconteDocumentFilter,
    /// `None` = the tenant default; [`EVERY_DATE`] = no lower bound.
    days: Option<i64>,
    sort: Option<ArconteDocumentSort>,
    page: i64,
    page_size: i64,
}

fn parse_sort(raw: &str) -> Option<ArconteDocumentSort> {
    let (field, desc) = match raw.split_once(':') {
        Some((k, "asc")) => (k, false),
        Some((k, "desc")) => (k, true),
        Some(_) => return None,
        None => (raw, false),
    };
    let column = match field {
        "createdAt" => "created_at",
        "code" => "code",
        "supplierName" => "supplier_name",
        "issueDate" => "issue_date",
        "totalAmount" => "total_amount",
        "confidence" => "confidence",
        "status" => "status",
        "alertCount" => "alert_count",
        _ => return None,
    };
    Some(ArconteDocumentSort { column, desc })
}

/// The fields whose values a sort by `column` would order by (and so disclose through the order):
/// the column of a field is that field; the overall confidence and the alert count are computed
/// over all of them (the alerts and checks quote any field), so they need every one readable.
fn sort_needs(column: &str) -> Vec<&'static str> {
    if let Some(spec) = FIELDS.iter().find(|s| s.column == column) {
        return vec![spec.api];
    }
    match column {
        "confidence" | "alert_count" => all_fields().collect(),
        _ => Vec::new(),
    }
}

fn valid_decimal_str(raw: &str) -> bool {
    let s = raw.strip_prefix('-').unwrap_or(raw);
    if s.is_empty() || s.len() > 20 {
        return false;
    }
    let mut parts = s.split('.');
    let whole = parts.next().unwrap_or("");
    let frac = parts.next();
    if parts.next().is_some() || whole.is_empty() || !whole.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    match frac {
        None => true,
        Some(f) => !f.is_empty() && f.bytes().all(|b| b.is_ascii_digit()),
    }
}

fn parse_list(q: &HashMap<String, String>) -> Result<ListArgs, ApiError> {
    let mut f = Fields::new();
    let mut filter = ArconteDocumentFilter::default();
    let choice = |name: &str, allowed: &[&str], f: &mut Fields| -> Option<String> {
        let v = q.get(name).filter(|v| !v.is_empty())?;
        if allowed.contains(&v.as_str()) {
            Some(v.clone())
        } else {
            f.reject(&format!("/query/{name}"), format!("Valor inválido: {v}."));
            None
        }
    };
    filter.status = choice("status", &STATUSES, &mut f);
    filter.source = choice("source", &SOURCES, &mut f);
    filter.document_type = choice("documentType", &DOCUMENT_TYPES, &mut f);
    let mut days = None;
    if let Some(v) = q.get("days").filter(|v| !v.is_empty()) {
        match v.parse::<i64>() {
            _ if v == "all" => days = Some(EVERY_DATE),
            Ok(n) if (1..=MAX_DAYS).contains(&n) => days = Some(n),
            _ => {
                f.reject("/query/days", "Los días deben ser un entero entre 1 y 365.");
            }
        }
    }
    if let Some(v) = q.get("q").filter(|v| !v.is_empty()) {
        if v.contains('\0') || v.chars().count() > 200 {
            f.reject("/query/q", "La búsqueda admite hasta 200 caracteres.");
        } else {
            filter.search = Some(v.trim().to_string()).filter(|v| !v.is_empty());
        }
    }
    if let Some(v) = q.get("supplier").filter(|v| !v.is_empty()) {
        if v.contains('\0') || v.chars().count() > 200 {
            f.reject(
                "/query/supplier",
                "El proveedor admite hasta 200 caracteres.",
            );
        } else {
            filter.supplier = Some(v.trim().to_string()).filter(|v| !v.is_empty());
        }
    }
    if let Some(v) = q.get("minTotal").filter(|v| !v.is_empty()) {
        let trimmed = v.trim();
        if valid_decimal_str(trimmed) {
            filter.min_total = Some(trimmed.to_string());
        } else {
            f.reject("/query/minTotal", "El importe mínimo debe ser numérico.");
        }
    }
    if let Some(v) = q.get("maxTotal").filter(|v| !v.is_empty()) {
        let trimmed = v.trim();
        if valid_decimal_str(trimmed) {
            filter.max_total = Some(trimmed.to_string());
        } else {
            f.reject("/query/maxTotal", "El importe máximo debe ser numérico.");
        }
    }
    if let Some(v) = q.get("dateFrom").filter(|v| !v.is_empty()) {
        match NaiveDate::parse_from_str(v, "%Y-%m-%d") {
            Ok(d) => filter.date_from = Some(d),
            Err(_) => {
                f.reject(
                    "/query/dateFrom",
                    "La fecha desde debe tener formato YYYY-MM-DD.",
                );
            }
        }
    }
    if let Some(v) = q.get("dateTo").filter(|v| !v.is_empty()) {
        match NaiveDate::parse_from_str(v, "%Y-%m-%d") {
            Ok(d) => filter.date_to = Some(d),
            Err(_) => {
                f.reject(
                    "/query/dateTo",
                    "La fecha hasta debe tener formato YYYY-MM-DD.",
                );
            }
        }
    }
    match q.get("alertsOnly").map(String::as_str) {
        None | Some("") | Some("false") => {}
        Some("true") => filter.alerts_only = true,
        Some(_) => {
            f.reject("/query/alertsOnly", "Debe ser true o false.");
        }
    }
    let mut sort = None;
    if let Some(v) = q.get("sort").filter(|v| !v.is_empty()) {
        match parse_sort(v) {
            Some(s) => sort = Some(s),
            None => {
                f.reject("/query/sort", format!("Orden inválido: {v}."));
            }
        }
    }
    let page_param = q.get("page").filter(|v| !v.is_empty());
    let size_param = q.get("pageSize").filter(|v| !v.is_empty());
    let paginated = page_param.is_some() || size_param.is_some();
    let mut page: i64 = 1;
    let mut page_size: i64 = if paginated {
        DEFAULT_PAGE_SIZE
    } else {
        MAX_ROWS
    };
    if let Some(v) = page_param {
        match v.parse::<i64>() {
            Ok(n) if (1..=10_000).contains(&n) => page = n,
            _ => {
                f.reject(
                    "/query/page",
                    "La página debe ser un entero mayor o igual a 1.",
                );
            }
        }
    }
    if let Some(v) = size_param {
        match v.parse::<i64>() {
            Ok(n) if (1..=MAX_PAGE_SIZE).contains(&n) => page_size = n,
            _ => {
                f.reject(
                    "/query/pageSize",
                    format!("El tamaño de página debe estar entre 1 y {MAX_PAGE_SIZE}."),
                );
            }
        }
    }
    f.finish()?;
    Ok(ListArgs {
        filter,
        days,
        sort,
        page,
        page_size,
    })
}

/// Fills `email_from` / `email_subject` of the documents of source `email` from the received-mail
/// record their source reference names (`<mailbox id>:<message-id>:<index>`). Other sources, and
/// an email document whose record is gone, are left without them.
pub(crate) async fn attach_email_senders(
    tx: &mut TenantTx,
    documents: &mut [ArconteDocument],
) -> Result<(), ApiError> {
    let wanted: Vec<(Uuid, String)> = documents
        .iter()
        .filter(|d| d.source == crate::email_intake::SOURCE)
        .filter_map(|d| crate::email_intake::parse_reference(d.source_reference.as_deref()?))
        .collect();
    if wanted.is_empty() {
        return Ok(());
    }
    let found = tx.email_senders(&wanted).await.map_err(|e| internal(&e))?;
    for d in documents
        .iter_mut()
        .filter(|d| d.source == crate::email_intake::SOURCE)
    {
        let Some((mailbox, message)) = d
            .source_reference
            .as_deref()
            .and_then(crate::email_intake::parse_reference)
        else {
            continue;
        };
        if let Some(m) = found
            .iter()
            .find(|m| m.mailbox_id == mailbox && m.message_id == message)
        {
            d.email_from = Some(m.from_address.clone()).filter(|v| !v.is_empty());
            d.email_subject = Some(m.subject.clone()).filter(|v| !v.is_empty());
        }
    }
    Ok(())
}

async fn list_documents(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<ArconteDocumentList>, ApiError> {
    require(&principal, Cap::Read)?;
    let mut args = parse_list(&query)?;
    // Filters, search and sort never reach a field the principal cannot read: a filter on one is
    // ignored (like any unknown query parameter) and a sort by one is refused like an unknown order.
    args.filter.hidden_fields = hidden_fields(&principal);
    if let Some(sort) = args.sort
        && sort_needs(sort.column)
            .iter()
            .any(|api| args.filter.hidden_fields.contains(api))
    {
        let mut f = Fields::new();
        f.reject(
            "/query/sort",
            format!(
                "Orden inválido: {}.",
                query.get("sort").map_or("", String::as_str)
            ),
        );
        f.finish()?;
    }
    let mut tx = begin(&state, &principal.tenant).await?;
    let days = match args.days {
        Some(d) => d,
        None => i64::from(load_settings(&mut tx).await?.default_days),
    };
    let since = (days != EVERY_DATE).then(|| Utc::now() - Duration::days(days));
    args.filter.since = since;
    let offset = (args.page - 1).saturating_mul(args.page_size);
    let rows = tx
        .list_arconte_documents_page(&args.filter, args.sort, args.page_size, offset)
        .await
        .map_err(|e| internal(&e))?;
    let (total, alerts_total, by_status, by_source) = tx
        .arconte_document_counts(&args.filter)
        .await
        .map_err(|e| internal(&e))?;
    let summary = tx
        .arconte_document_summary(since.unwrap_or(DateTime::UNIX_EPOCH))
        .await
        .map_err(|e| internal(&e))?;
    let zero = |keys: &[&str], found: Vec<(String, i64)>| {
        let mut map: BTreeMap<String, i64> = keys.iter().map(|k| (k.to_string(), 0)).collect();
        map.extend(found);
        map
    };
    let mut documents: Vec<ArconteDocument> = rows.into_iter().map(|r| to_dto(r, None)).collect();
    attach_email_senders(&mut tx, &mut documents).await?;
    documents.iter_mut().for_each(|d| redact(&principal, d));
    Ok(Json(ArconteDocumentList {
        days: days as i32,
        total,
        page: args.page as i32,
        page_size: args.page_size as i32,
        documents,
        counts: ArconteDocumentCounts {
            by_status: zero(&STATUSES, by_status),
            by_source: zero(&SOURCES, by_source),
            alerts: alerts_total,
        },
        summary: ArconteDocumentSummary {
            to_review: summary.to_review,
            ready_to_export: summary.ready_to_export,
            straight_through_pct: percent(summary.finished_untouched, summary.finished),
        },
    }))
}

// ── Insights (T10) ─────────────────────────────────────────────────────────────────────────────

pub(crate) const INSIGHT_PERIODS: [i64; 4] = [30, 60, 90, 365];
const TOP_SUPPLIERS: i64 = 6;

fn slice(
    key: String,
    total: i64,
    amount: Option<String>,
    currency: Option<&str>,
) -> ArconteInsightsSlice {
    ArconteInsightsSlice {
        key,
        total,
        amount,
        currency: currency.map(str::to_string),
    }
}

/// One entry per key of `keys` (zeros included), in that order.
fn fixed_slices(
    keys: &[&str],
    found: Vec<(String, i64, Option<String>)>,
) -> Vec<ArconteInsightsSlice> {
    keys.iter()
        .map(|k| {
            let n = found.iter().find(|(key, _, _)| key == k).map_or(0, |r| r.1);
            slice((*k).to_string(), n, None, None)
        })
        .collect()
}

/// One entry per day (or Monday of the week) from `since` to `today`, zeros included.
fn fill_series(
    since: NaiveDate,
    today: NaiveDate,
    weekly: bool,
    found: &[(String, i64, Option<String>)],
) -> Vec<ArconteInsightsSlice> {
    let monday = |d: NaiveDate| d - Duration::days(i64::from(d.weekday().num_days_from_monday()));
    let (mut cursor, end, step) = if weekly {
        (monday(since), monday(today), 7)
    } else {
        (since, today, 1)
    };
    let mut out = Vec::new();
    while cursor <= end {
        let key = cursor.format("%Y-%m-%d").to_string();
        let n = found.iter().find(|r| r.0 == key).map_or(0, |r| r.1);
        out.push(slice(key, n, None, None));
        cursor += Duration::days(step);
    }
    out
}

/// `untouched × minutes / 60` rounded half up to one decimal, as text (`12.5`).
fn hours_saved(untouched: i64, minutes: i32) -> String {
    let tenths = (untouched * i64::from(minutes) * 10 + 30) / 60;
    format!("{}.{}", tenths / 10, tenths % 10)
}

/// The `days` query/argument of insights and purchase prices: one of [`INSIGHT_PERIODS`] or absent.
fn insight_days(raw: Option<&str>) -> Result<Option<i64>, ApiError> {
    let mut f = Fields::new();
    let mut requested = None;
    if let Some(v) = raw.filter(|v| !v.is_empty()) {
        match v.parse::<i64>() {
            Ok(n) if INSIGHT_PERIODS.contains(&n) => requested = Some(n),
            _ => {
                f.reject(
                    "/query/days",
                    "El período debe ser de 30, 60, 90 o 365 días.",
                );
            }
        }
    }
    f.finish()?;
    Ok(requested)
}

async fn get_insights(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<ArconteInsights>, ApiError> {
    require(&principal, Cap::Read)?;
    let requested = insight_days(query.get("days").map(String::as_str))?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let mut out = insights_in(&mut tx, requested).await?;
    redact_insights(&principal, &mut out);
    Ok(Json(out))
}

/// The Estadísticas figures for `requested` days (the tenant default when `None`), computed by SQL
/// inside `tx`. The caller has already passed the Arconte gate and `Cap::Read`.
pub(crate) async fn insights_in(
    tx: &mut TenantTx,
    requested: Option<i64>,
) -> Result<ArconteInsights, ApiError> {
    let settings = load_settings(tx).await?;
    let days = requested.unwrap_or_else(|| i64::from(settings.default_days));
    let weekly = days > 90;
    // Period and buckets in the business timezone (see ARCONTE_BUSINESS_TIMEZONE).
    let (since, since_day, today) = tx
        .arconte_insight_period(days)
        .await
        .map_err(|e| internal(&e))?;
    let row = tx
        .arconte_insights(since, weekly)
        .await
        .map_err(|e| internal(&e))?;
    let main = row.totals.first().map(|t| t.0.clone());
    let top = match &main {
        Some(currency) => tx
            .arconte_top_suppliers(since, currency, TOP_SUPPLIERS)
            .await
            .map_err(|e| internal(&e))?,
        None => Vec::new(),
    };
    let amount_processed = row
        .totals
        .first()
        .and_then(|t| t.2.clone())
        .unwrap_or_else(|| "0".to_string());
    Ok(ArconteInsights {
        days: days as i32,
        granularity: if weekly { "week" } else { "day" }.to_string(),
        received: row.received,
        read: row.read,
        untouched: row.untouched,
        waiting: row.waiting,
        failed: row.failed,
        with_alerts: row.with_alerts,
        average_seconds: row.average_seconds,
        manual_minutes: settings.manual_minutes,
        hours_saved: hours_saved(row.untouched, settings.manual_minutes),
        amount_processed,
        amount_currency: main.clone(),
        totals: row
            .totals
            .into_iter()
            .map(|(key, total, amount)| slice(key, total, amount, None))
            .collect(),
        series: fill_series(since_day, today, weekly, &row.series),
        top_suppliers: top
            .into_iter()
            .map(|(key, total, amount)| slice(key, total, amount, main.as_deref()))
            .collect(),
        by_status: fixed_slices(&COUNTED_STATUSES, row.by_status),
        by_source: fixed_slices(&SOURCES, row.by_source),
    })
}

async fn get_purchase_prices(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<ArcontePurchasePrices>, ApiError> {
    require(&principal, Cap::Read)?;
    let requested = insight_days(query.get("days").map(String::as_str))?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let mut out = purchase_prices_in(&mut tx, requested).await?;
    redact_prices(&principal, &mut out);
    Ok(Json(out))
}

/// The priced lines of approved documents for `requested` days (the tenant default when `None`).
/// The caller has already passed the Arconte gate and `Cap::Read`.
pub(crate) async fn purchase_prices_in(
    tx: &mut TenantTx,
    requested: Option<i64>,
) -> Result<ArcontePurchasePrices, ApiError> {
    purchase_prices_for(tx, requested, None, PURCHASE_PRICE_LIMIT).await
}

/// Most price lines one request reads.
pub(crate) const PURCHASE_PRICE_LIMIT: i64 = 2000;

/// [`purchase_prices_in`] narrowed to a supplier text (name or tax id), filtered in SQL before the
/// `limit` of lines.
pub(crate) async fn purchase_prices_for(
    tx: &mut TenantTx,
    requested: Option<i64>,
    supplier: Option<&str>,
    limit: i64,
) -> Result<ArcontePurchasePrices, ApiError> {
    let settings = load_settings(tx).await?;
    let days = requested.unwrap_or_else(|| i64::from(settings.default_days));
    let (_, since_day, _) = tx
        .arconte_insight_period(days)
        .await
        .map_err(|e| internal(&e))?;
    let rows = tx
        .arconte_purchase_prices(since_day, supplier, limit)
        .await
        .map_err(|e| internal(&e))?;
    Ok(ArcontePurchasePrices {
        days: days as i32,
        lines: rows.into_iter().map(purchase_price).collect(),
    })
}

fn purchase_price(row: ArcontePurchasePriceRow) -> ArcontePurchasePrice {
    ArcontePurchasePrice {
        document_id: row.document_id.to_string(),
        code: row.code,
        supplier_name: row.supplier_name,
        supplier_tax_id: row.supplier_tax_id,
        issue_date: day(row.issue_date),
        currency: row.currency,
        description: row.description,
        quantity: row.quantity,
        unit: row.unit,
        unit_price: row.unit_price,
        amount: row.amount,
    }
}

async fn detail(
    tx: &mut vantegrate_core_store::TenantTx,
    principal: &Principal,
    id: Uuid,
) -> Result<ArconteDocument, ApiError> {
    let row = tx
        .find_arconte_document(id, false)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    let lines = tx
        .arconte_document_lines(id)
        .await
        .map_err(|e| internal(&e))?;
    let voided_by = row.voided_by;
    let key = crate::arconte_validation::key_of(&row);
    let mut documents = [to_dto(row, Some(lines))];
    attach_email_senders(tx, &mut documents).await?;
    let [mut document] = documents;
    if let Some(user) = voided_by {
        document.voided_by_name = tx
            .chat_user_names(&[user])
            .await
            .map_err(|e| internal(&e))?
            .remove(&user);
    }
    redact(principal, &mut document);
    // Only while the check that says so reaches this reader.
    let repeated = document
        .validation
        .iter()
        .any(|c| c.code == "DUPLICATE" && c.severity == ArconteSeverity::Error);
    if repeated && let Some(key) = key {
        document.duplicate_of = duplicate_of(tx, principal, &key, id).await?;
    }
    Ok(document)
}

async fn duplicate_of(
    tx: &mut vantegrate_core_store::TenantTx,
    principal: &Principal,
    key: &str,
    except: Uuid,
) -> Result<Option<ArconteDuplicate>, ApiError> {
    let Some((id, _)) = tx
        .find_arconte_twin(key, except)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Ok(None);
    };
    let Some(row) = tx
        .find_arconte_document(id, false)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Ok(None);
    };
    let mut other = to_dto(row, None);
    redact(principal, &mut other);
    Ok(Some(ArconteDuplicate {
        id: other.id,
        code: other.code,
        status: other.status,
        supplier_name: other.supplier_name,
        document_type: other.document_type,
        letter: other.letter,
        point_of_sale: other.point_of_sale,
        document_number: other.document_number,
        total_amount: other.total_amount,
        currency: other.currency,
    }))
}

async fn get_document(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Path(id): Path<String>,
) -> Result<Json<ArconteDocument>, ApiError> {
    require(&principal, Cap::Read)?;
    let id = doc_id(&id)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    Ok(Json(detail(&mut tx, &principal, id).await?))
}

/// `GET /documents/{id}/file`: the stored original (PDF or image) with its content type, inline,
/// for the review page preview. Same gate as the detail; 404 for a missing, deleted or file-less
/// document. The original shows every field, so it also needs `:read` on all of them (decision
/// L9): 403 `FIELD_PERMISSION` and nothing is read from storage.
async fn get_document_file(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    require(&principal, Cap::Read)?;
    require_all_fields_readable(&principal)?;
    let id = doc_id(&id)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let file = tx
        .arconte_document_file(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    drop(tx);
    let key = file.storage_key.ok_or_else(not_found)?;
    let scope =
        Scope::new(principal.tenant.id(), modules::ARCONTE).map_err(|e| ApiError::internal(&e))?;
    let key = ObjectKey::parse(&key).map_err(|e| ApiError::internal(&e))?;
    let object = state.storage.get(&scope, &key).await?;
    let content_type = file
        .content_type
        .or(object.content_type)
        .unwrap_or_else(|| "application/octet-stream".to_string());
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "private, no-store".to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
            (header::CONTENT_DISPOSITION, "inline".to_string()),
        ],
        object.bytes,
    )
        .into_response())
}

/// A kept reading as this principal may read it: the values and the lines follow the same field
/// permissions as the document.
fn reading_dto(p: &Principal, r: ArconteReadingRow) -> Result<ArconteReading, ApiError> {
    let mut fields: Vec<ArconteReadField> =
        serde_json::from_str(&r.fields).map_err(|e| ApiError::internal(&e))?;
    fields.retain(|f| field_allowed(p, &f.field, Action::Read));
    let lines = if field_allowed(p, LINES_FIELD, Action::Read) {
        Some(serde_json::from_str(&r.lines).map_err(|e| ApiError::internal(&e))?)
    } else {
        None
    };
    Ok(ArconteReading {
        id: r.id.to_string(),
        kind: r.kind,
        model: r.model,
        prompt_version: r.prompt_version,
        fields,
        lines,
        created_at: iso(r.created_at),
    })
}

/// `GET /documents/{id}/readings`: what the AI read, oldest first, whatever was corrected or read
/// again later. Same gate as the detail; empty for a document nobody could read or read before
/// migration 0099.
async fn get_document_readings(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Path(id): Path<String>,
) -> Result<Json<Vec<ArconteReading>>, ApiError> {
    require(&principal, Cap::Read)?;
    let id = doc_id(&id)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    tx.find_arconte_document(id, false)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    let rows = tx.arconte_readings(id).await.map_err(|e| internal(&e))?;
    rows.into_iter()
        .map(|r| reading_dto(&principal, r))
        .collect::<Result<Vec<_>, _>>()
        .map(Json)
}

// ── Edit ───────────────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy)]
enum Kind {
    DocumentType,
    Text(usize),
    Bool,
    Date,
    Money,
}

struct Spec {
    api: &'static str,
    column: &'static str,
    kind: Kind,
}

const fn spec(api: &'static str, column: &'static str, kind: Kind) -> Spec {
    Spec { api, column, kind }
}

/// Editable document fields (the Salesforce `EDITABLE_FIELDS`).
const FIELDS: [Spec; 20] = [
    spec("documentType", "document_type", Kind::DocumentType),
    spec("letter", "letter", Kind::Text(2)),
    spec("supplierName", "supplier_name", Kind::Text(200)),
    spec("supplierForeign", "supplier_foreign", Kind::Bool),
    spec("supplierTaxId", "supplier_tax_id", Kind::Text(20)),
    spec("buyerName", "buyer_name", Kind::Text(200)),
    spec("buyerTaxId", "buyer_tax_id", Kind::Text(20)),
    spec("pointOfSale", "point_of_sale", Kind::Text(10)),
    spec("documentNumber", "document_number", Kind::Text(20)),
    spec("issueDate", "issue_date", Kind::Date),
    spec("dueDate", "due_date", Kind::Date),
    spec("paymentTerms", "payment_terms", Kind::Text(200)),
    spec("currency", "currency", Kind::Text(3)),
    spec("netAmount", "net_amount", Kind::Money),
    spec("nonTaxedAmount", "non_taxed_amount", Kind::Money),
    spec("vatAmount", "vat_amount", Kind::Money),
    spec("perceptionsAmount", "perceptions_amount", Kind::Money),
    spec("totalAmount", "total_amount", Kind::Money),
    spec("cae", "cae", Kind::Text(20)),
    spec("caeDueDate", "cae_due_date", Kind::Date),
];

const MAX_LINES: usize = 500;
const LINE_MEMBERS: [&str; 7] = [
    "code",
    "description",
    "quantity",
    "unit",
    "unitPrice",
    "vatRate",
    "amount",
];

fn text_of(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// One value of `spec` from the JSON member; a problem is recorded at `pointer`.
fn parse_value(spec: &Spec, v: &Value, pointer: &str, f: &mut Fields) -> Option<PatchValue> {
    if v.is_null() {
        return match spec.kind {
            Kind::Bool => {
                f.reject(pointer, "Debe ser verdadero o falso.");
                None
            }
            Kind::Date => Some(PatchValue::Date(None)),
            Kind::Money => Some(PatchValue::Numeric(None)),
            _ => Some(PatchValue::Text(None)),
        };
    }
    match spec.kind {
        Kind::Bool => match v.as_bool() {
            Some(b) => Some(PatchValue::Bool(b)),
            None => {
                f.reject(pointer, "Debe ser verdadero o falso.");
                None
            }
        },
        Kind::DocumentType => match v.as_str().filter(|t| DOCUMENT_TYPES.contains(t)) {
            Some(t) => Some(PatchValue::Text(Some(t.to_string()))),
            None => {
                f.reject(
                    pointer,
                    "Tipo de documento inválido: usá Factura, NotaCredito, NotaDebito, Remito, OrdenCompra, Recibo u Otro.",
                );
                None
            }
        },
        Kind::Text(max) => {
            let Some(t) = v.as_str() else {
                f.reject(pointer, "Debe ser un texto.");
                return None;
            };
            let t = t.trim();
            if t.contains('\0') || t.chars().count() > max {
                f.reject(
                    pointer,
                    format!("Admite hasta {max} caracteres, sin caracteres NUL."),
                );
                return None;
            }
            let t = if matches!(spec.api, "letter" | "currency") {
                t.to_uppercase()
            } else {
                t.to_string()
            };
            Some(PatchValue::Text(Some(t).filter(|t| !t.is_empty())))
        }
        Kind::Date => match v
            .as_str()
            .and_then(|t| NaiveDate::parse_from_str(t.trim(), "%Y-%m-%d").ok())
        {
            Some(d) => Some(PatchValue::Date(Some(d))),
            None => {
                f.reject(pointer, "Fecha inválida: usá el formato AAAA-MM-DD.");
                None
            }
        },
        Kind::Money => match text_of(v).and_then(|t| parse_decimal(&t, 16, 2)) {
            Some(t) => Some(PatchValue::Numeric(Some(t))),
            None => {
                f.reject(pointer, "Importe inválido: hasta 16 enteros y 2 decimales.");
                None
            }
        },
    }
}

/// Canonical text of an assignment, to tell whether an edit changed anything.
fn canonical(v: &PatchValue) -> Option<String> {
    match v {
        PatchValue::Text(t) => t.clone(),
        PatchValue::Bool(b) => Some(b.to_string()),
        PatchValue::Date(d) => day(*d),
        PatchValue::Numeric(n) => n.as_deref().map(canonical_decimal),
    }
}

/// The stored value of an editable field in the same canonical form as [`canonical`].
fn current(r: &ArconteDocumentRow, api: &str) -> Option<String> {
    let num = |v: &Option<String>| v.as_deref().map(canonical_decimal);
    match api {
        "documentType" => r.document_type.clone(),
        "letter" => r.letter.clone(),
        "supplierName" => r.supplier_name.clone(),
        "supplierForeign" => Some(r.supplier_foreign.to_string()),
        "supplierTaxId" => r.supplier_tax_id.clone(),
        "buyerName" => r.buyer_name.clone(),
        "buyerTaxId" => r.buyer_tax_id.clone(),
        "pointOfSale" => r.point_of_sale.clone(),
        "documentNumber" => r.document_number.clone(),
        "issueDate" => day(r.issue_date),
        "dueDate" => day(r.due_date),
        "paymentTerms" => r.payment_terms.clone(),
        "currency" => r.currency.clone(),
        "netAmount" => num(&r.net_amount),
        "nonTaxedAmount" => num(&r.non_taxed_amount),
        "vatAmount" => num(&r.vat_amount),
        "perceptionsAmount" => num(&r.perceptions_amount),
        "totalAmount" => num(&r.total_amount),
        "cae" => r.cae.clone(),
        "caeDueDate" => day(r.cae_due_date),
        _ => None,
    }
}

/// One field written as text, checked and normalised like a PATCH of a document: `Some(None)` =
/// blank; `None` = refused (at `pointer`) or `api` is no field.
pub(crate) fn field_value(
    api: &str,
    value: Option<&str>,
    pointer: &str,
    f: &mut Fields,
) -> Option<Option<String>> {
    let Some(spec) = FIELDS.iter().find(|s| s.api == api) else {
        f.reject(pointer, "Ese dato no existe.");
        return None;
    };
    let Some(text) = value.map(str::trim).filter(|t| !t.is_empty()) else {
        return Some(None);
    };
    let json = match (spec.kind, text) {
        (Kind::Bool, "true" | "false") => Value::Bool(text == "true"),
        _ => Value::String(text.to_string()),
    };
    Some(match parse_value(spec, &json, pointer, f)? {
        PatchValue::Text(t) => t,
        PatchValue::Numeric(n) => n,
        PatchValue::Bool(b) => Some(b.to_string()),
        PatchValue::Date(d) => day(d),
    })
}

/// The values of a document as it is now, as text, by field.
pub(crate) fn final_values(r: &ArconteDocumentRow) -> Vec<(&'static str, Option<String>)> {
    FIELDS
        .iter()
        .map(|s| {
            let value = match s.api {
                // As stored (`1210.00`), not the canonical form used to compare.
                "netAmount" => r.net_amount.clone(),
                "nonTaxedAmount" => r.non_taxed_amount.clone(),
                "vatAmount" => r.vat_amount.clone(),
                "perceptionsAmount" => r.perceptions_amount.clone(),
                "totalAmount" => r.total_amount.clone(),
                api => current(r, api),
            };
            (s.api, value)
        })
        .collect()
}

pub(crate) fn parse_lines(v: &Value, f: &mut Fields) -> Option<Vec<ArconteLineRow>> {
    let Some(items) = v.as_array() else {
        f.reject("/lines", "Los renglones deben ser una lista.");
        return None;
    };
    if items.len() > MAX_LINES {
        f.reject(
            "/lines",
            format!("Un documento admite hasta {MAX_LINES} renglones."),
        );
        return None;
    }
    let mut out = Vec::with_capacity(items.len());
    let before = f.is_empty();
    for (i, item) in items.iter().enumerate() {
        let at = format!("/lines/{i}");
        let Some(map) = item.as_object() else {
            f.reject(&at, "Cada renglón debe ser un objeto.");
            continue;
        };
        reject_unknown_at(f, map, &at);
        let text = |key: &str, f: &mut Fields| -> Option<String> {
            match map.get(key) {
                None | Some(Value::Null) => None,
                Some(Value::String(s)) if !s.contains('\0') && s.chars().count() <= 500 => {
                    Some(s.trim().to_string()).filter(|s| !s.is_empty())
                }
                _ => {
                    f.reject(
                        &format!("{at}/{key}"),
                        "Debe ser un texto de hasta 500 caracteres.",
                    );
                    None
                }
            }
        };
        let num = |key: &str, int: usize, frac: usize, f: &mut Fields| -> Option<String> {
            match map.get(key) {
                None | Some(Value::Null) => None,
                Some(v) => {
                    let parsed = text_of(v).and_then(|t| parse_decimal(&t, int, frac));
                    if parsed.is_none() {
                        f.reject(
                            &format!("{at}/{key}"),
                            format!("Número inválido: hasta {int} enteros y {frac} decimales."),
                        );
                    }
                    parsed
                }
            }
        };
        out.push(ArconteLineRow {
            line_number: i as i32 + 1,
            code: text("code", f),
            description: text("description", f),
            quantity: num("quantity", 14, 4, f),
            unit: text("unit", f),
            unit_price: num("unitPrice", 14, 4, f),
            vat_rate: num("vatRate", 3, 2, f),
            amount: num("amount", 16, 2, f),
        });
    }
    (before == f.is_empty()).then_some(out)
}

fn reject_unknown_at(f: &mut Fields, map: &Map<String, Value>, at: &str) {
    let mut keys: Vec<&String> = map
        .keys()
        .filter(|k| !LINE_MEMBERS.contains(&k.as_str()))
        .collect();
    keys.sort();
    for k in keys {
        f.reject(&format!("{at}/{k}"), "Miembro desconocido.");
    }
}

fn not_editable(status: &str) -> ApiError {
    invalid_state(match status {
        "approved" => "El documento está aprobado y no se puede modificar.",
        "exported" => "El documento ya fue exportado y no se puede modificar.",
        "processing" => "El documento todavía se está procesando y no se puede modificar.",
        "voided" => "El documento está anulado y no se puede modificar.",
        _ => "El documento no se puede modificar en este estado.",
    })
}

/// A PATCH body once parsed with the rules of the REST route: the editable fields it names (with
/// their validated values) and the line items. VantiOS' proposal and its confirmation parse with
/// this too, so a value is valid for Vanti exactly when it is valid for the screen.
pub(crate) struct Patch {
    edits: Vec<(&'static Spec, PatchValue)>,
    lines: Option<Vec<ArconteLineRow>>,
}

/// Unknown members and invalid values are 422 with one pointer per problem; nothing is read.
pub(crate) fn parse_patch(body: &Map<String, Value>) -> Result<Patch, ApiError> {
    let mut f = Fields::new();
    let mut allowed: Vec<&str> = FIELDS.iter().map(|s| s.api).collect();
    allowed.push("lines");
    reject_unknown(&mut f, body, &allowed);
    let mut edits: Vec<(&'static Spec, PatchValue)> = Vec::new();
    for s in &FIELDS {
        if let Some(v) = body.get(s.api)
            && let Some(parsed) = parse_value(s, v, &format!("/{}", s.api), &mut f)
        {
            edits.push((s, parsed));
        }
    }
    let lines = body.get("lines").and_then(|v| parse_lines(v, &mut f));
    f.finish()?;
    Ok(Patch { edits, lines })
}

impl Patch {
    /// Every field the body names, changed or not, `lines` included.
    fn named(&self) -> impl Iterator<Item = &'static str> + '_ {
        self.edits
            .iter()
            .map(|(s, _)| s.api)
            .chain(self.lines.as_ref().map(|_| LINES_FIELD))
    }
}

/// What a patch would change on a document as it is now.
struct Plan {
    changed: Vec<(&'static Spec, PatchValue)>,
    lines_changed: bool,
    stored_lines: usize,
}

/// The document states a patch can be applied to (the same ones the screen lets a person edit).
fn editable_status(row: &ArconteDocumentRow) -> Result<(), ApiError> {
    if matches!(row.status.as_str(), "review" | "validated" | "error") {
        Ok(())
    } else {
        Err(not_editable(&row.status))
    }
}

async fn plan_patch(
    tx: &mut TenantTx,
    row: &ArconteDocumentRow,
    patch: &Patch,
) -> Result<Plan, ApiError> {
    let changed: Vec<(&'static Spec, PatchValue)> = patch
        .edits
        .iter()
        .filter(|(s, v)| canonical(v) != current(row, s.api))
        .cloned()
        .collect();
    let (lines_changed, stored_lines) = match &patch.lines {
        Some(new) => {
            let stored = tx
                .arconte_document_lines(row.id)
                .await
                .map_err(|e| internal(&e))?;
            (&stored != new, stored.len())
        }
        None => (false, 0),
    };
    Ok(Plan {
        changed,
        lines_changed,
        stored_lines,
    })
}

/// One field a patch changes, as VantiOS words it on the confirmation card (only fields the person
/// may edit, hence read, ever get here).
pub(crate) struct FieldChange {
    pub label: &'static str,
    pub old: String,
    pub new: String,
}

/// What the document looks like to the person before the change is confirmed.
pub(crate) struct PatchPreview {
    pub code: String,
    pub changes: Vec<FieldChange>,
    /// The document's `updated_at` and the stored values of the changed fields, kept in the
    /// pending action so the confirmation can tell the document moved since.
    pub expected: Expected,
}

/// What a proposal saw: the confirmation refuses a document that is no longer that.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Expected {
    pub updated_at: chrono::DateTime<Utc>,
    pub before: BTreeMap<String, Option<String>>,
}

fn field_label(api: &str) -> &'static str {
    match api {
        "documentType" => "Tipo de documento",
        "letter" => "Letra",
        "supplierName" => "Proveedor",
        "supplierForeign" => "Proveedor del exterior",
        "supplierTaxId" => "CUIT del proveedor",
        "buyerName" => "Comprador",
        "buyerTaxId" => "CUIT del comprador",
        "pointOfSale" => "Punto de venta",
        "documentNumber" => "Número",
        "issueDate" => "Fecha de emisión",
        "dueDate" => "Vencimiento",
        "paymentTerms" => "Condición de pago",
        "currency" => "Moneda",
        "netAmount" => "Neto gravado",
        "nonTaxedAmount" => "No gravado",
        "vatAmount" => "IVA",
        "perceptionsAmount" => "Percepciones",
        "totalAmount" => "Total",
        "cae" => "CAE",
        "caeDueDate" => "Vencimiento del CAE",
        LINES_FIELD => "Renglones",
        _ => "Campo",
    }
}

fn shown(api: &str, value: Option<&str>) -> String {
    match (api, value) {
        (_, None) => "(vacío)".to_string(),
        ("supplierForeign", Some("true")) => "Sí".to_string(),
        ("supplierForeign", Some(_)) => "No".to_string(),
        (_, Some(v)) => v.to_string(),
    }
}

fn lines_phrase(n: usize) -> String {
    format!("{n} {}", if n == 1 { "renglón" } else { "renglones" })
}

/// Checks a patch against the live document without writing: the document is in an editable
/// state, the principal may edit every field it would change, and something does change. What a
/// VantiOS proposal runs; the confirmation runs [`patch_in_tx`], which asks the same again.
pub(crate) async fn preview_patch(
    tx: &mut TenantTx,
    principal: &Principal,
    id: Uuid,
    body: &Map<String, Value>,
) -> Result<PatchPreview, ApiError> {
    let patch = parse_patch(body)?;
    let row = tx
        .find_arconte_document(id, false)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    editable_status(&row)?;
    // A field the person cannot read is refused before its value is compared with the stored one,
    // so equal and different guesses answer the same.
    require_field_read(principal, patch.named())?;
    let plan = plan_patch(tx, &row, &patch).await?;
    require_field_edit(principal, plan.touched())?;
    let mut changes: Vec<FieldChange> = plan
        .changed
        .iter()
        .map(|(s, v)| FieldChange {
            label: field_label(s.api),
            old: shown(s.api, current(&row, s.api).as_deref()),
            new: shown(s.api, canonical(v).as_deref()),
        })
        .collect();
    if plan.lines_changed {
        changes.push(FieldChange {
            label: field_label(LINES_FIELD),
            old: lines_phrase(plan.stored_lines),
            new: lines_phrase(patch.lines.as_ref().map_or(0, Vec::len)),
        });
    }
    let before = plan
        .changed
        .iter()
        .map(|(s, _)| (s.api.to_string(), current(&row, s.api)))
        .collect();
    Ok(PatchPreview {
        code: row.code.clone(),
        changes,
        expected: Expected {
            updated_at: row.updated_at,
            before,
        },
    })
}

impl Plan {
    /// The fields (API names) this patch changes, `lines` included.
    fn touched(&self) -> impl Iterator<Item = &'static str> + '_ {
        self.changed
            .iter()
            .map(|(s, _)| s.api)
            .chain(self.lines_changed.then_some(LINES_FIELD))
    }
}

/// The one edit of a document, for the REST route and for VantiOS' confirmation: locks the live
/// document, checks its state, asks `:edit` on every field that would change (one denied field
/// refuses the whole call, nothing is written first), saves, recomputes validations and alerts.
/// With `expected` (VantiOS) the document must still be what the proposal saw (409
/// `ARCONTE_DOCUMENT_CHANGED` otherwise); with an `origin` it also leaves an audit row naming the
/// fields (never their values). The caller commits. Returns the document as it was.
pub(crate) async fn patch_in_tx(
    tx: &mut TenantTx,
    principal: &Principal,
    id: Uuid,
    patch: &Patch,
    expected: Option<&Expected>,
    origin: Option<Value>,
) -> Result<ArconteDocumentRow, ApiError> {
    let row = tx
        .find_arconte_document(id, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    editable_status(&row)?;
    require_field_read(principal, patch.named())?;
    if let Some(seen) = expected
        && (row.updated_at != seen.updated_at
            || seen
                .before
                .iter()
                .any(|(api, old)| &current(&row, api) != old))
    {
        return Err(ApiError::conflict(
            "ARCONTE_DOCUMENT_CHANGED",
            "El documento cambió desde que se propuso la edición.",
        ));
    }
    let plan = plan_patch(tx, &row, patch).await?;
    // Field-level security: every field this call would change needs its own `:edit`, checked
    // before anything is written.
    require_field_edit(principal, plan.touched())?;
    let changed = &plan.changed;
    if !changed.is_empty() {
        let value_of = |api: &str| -> Option<String> {
            changed
                .iter()
                .find(|(s, _)| s.api == api)
                .map_or_else(|| current(&row, api), |(_, v)| canonical(v))
        };
        let key = unique_key_of(
            value_of("supplierTaxId").as_deref(),
            value_of("supplierForeign").as_deref() == Some("true"),
            value_of("supplierName").as_deref(),
            value_of("documentType").as_deref(),
            value_of("letter").as_deref(),
            value_of("pointOfSale").as_deref(),
            value_of("documentNumber").as_deref(),
        );
        let mut assignments: Vec<(&'static str, PatchValue)> =
            changed.iter().map(|(s, v)| (s.column, v.clone())).collect();
        assignments.push(("unique_key", PatchValue::Text(key)));
        let mut corrected = row.corrected_fields.clone();
        let mut confidence: Map<String, Value> =
            serde_json::from_str(&row.field_confidence).unwrap_or_default();
        for (s, v) in changed {
            if !corrected.iter().any(|c| c == s.api) {
                corrected.push(s.api.to_string());
            }
            // A person's value is certain; a cleared one has no confidence.
            if canonical(v).is_some() {
                confidence.insert(s.api.to_string(), Value::from(100));
            } else {
                confidence.remove(s.api);
            }
        }
        if !tx
            .update_arconte_document(
                id,
                &assignments,
                &corrected,
                &Value::Object(confidence).to_string(),
            )
            .await
            .map_err(|e| internal(&e))?
        {
            return Err(not_editable(&row.status));
        }
    }
    // Replacing the lines also records "lines" in `corrected_fields` and marks the document as
    // touched, so a lines-only correction leaves a trace like any field edit.
    if let Some(lines) = &patch.lines
        && !tx
            .replace_arconte_lines(id, lines)
            .await
            .map_err(|e| internal(&e))?
    {
        return Err(not_editable(&row.status));
    }
    // Every edit recomputes the validations and alerts (and the status) on the saved data.
    if !changed.is_empty() || patch.lines.is_some() {
        let settings = load_settings(tx).await?;
        crate::arconte_validation::assess(tx, id, &settings)
            .await
            .map_err(|e| internal(&e))?;
    }
    if let Some(origin) = origin {
        let fields: Vec<&str> = plan.touched().collect();
        let mut after = serde_json::json!({"fields": fields});
        if let (Value::Object(extra), Some(members)) = (origin, after.as_object_mut()) {
            members.extend(extra);
        }
        tx.insert_setup_audit(&SetupAuditEntry {
            actor: principal.user.id,
            action: "edit_document_fields",
            section: "arconte",
            target_type: "arconte_document",
            target_key: &id.to_string(),
            before: None,
            after: Some(&after),
        })
        .await
        .map_err(|e| internal(&e))?;
    }
    Ok(row)
}

async fn patch_document(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<ArconteDocument>, ApiError> {
    require(&principal, Cap::Edit)?;
    let id = doc_id(&id)?;
    let body = object_body(&body)?;
    let patch = parse_patch(&body)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    patch_in_tx(&mut tx, &principal, id, &patch, None, None).await?;
    let out = detail(&mut tx, &principal, id).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(out))
}

// ── State changes ──────────────────────────────────────────────────────────────────────────────

async fn approve_document(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Path(id): Path<String>,
) -> Result<Json<ArconteDocument>, ApiError> {
    require(&principal, Cap::Approve)?;
    let id = doc_id(&id)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    approve_in_tx(&mut tx, principal.user.id, id, None).await?;
    let out = detail(&mut tx, &principal, id).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(out))
}

/// `Ok` when a document can be approved in its current state: in Revisión or Validado and without
/// unresolved validation errors.
pub(crate) fn approvable(row: &ArconteDocumentRow) -> Result<(), ApiError> {
    if !matches!(row.status.as_str(), "review" | "validated") {
        return Err(invalid_state(
            "Solo se puede aprobar un documento en Revisión o Validado.",
        ));
    }
    if validation_has_error(&row.validation) {
        return Err(ApiError::conflict(
            code::ARCONTE_VALIDATION_ERRORS,
            "El documento tiene errores de validación sin resolver: corregilos antes de aprobar.",
        ));
    }
    Ok(())
}

/// The one approval, for the REST route and for VantiOS' confirmation: locks the live document,
/// checks the state and the validations, approves it as `actor` and writes the audit row, all in
/// the caller's transaction (the caller commits). `origin` adds members to the audit `after`
/// (VantiOS sends where the approval came from). Returns the document as it was before.
pub(crate) async fn approve_in_tx(
    tx: &mut TenantTx,
    actor: Uuid,
    id: Uuid,
    origin: Option<Value>,
) -> Result<ArconteDocumentRow, ApiError> {
    let row = tx
        .find_arconte_document(id, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    approvable(&row)?;
    if !tx
        .approve_arconte_document(id, actor)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(invalid_state(
            "Solo se puede aprobar un documento en Revisión o Validado.",
        ));
    }
    let before = serde_json::json!({"status": row.status});
    let mut after = serde_json::json!({"status": "approved"});
    if let (Some(Value::Object(extra)), Some(members)) = (origin, after.as_object_mut()) {
        members.extend(extra);
    }
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action: "approve_document",
        section: "arconte",
        target_type: "arconte_document",
        target_key: &id.to_string(),
        before: Some(&before),
        after: Some(&after),
    })
    .await
    .map_err(|e| internal(&e))?;
    Ok(row)
}

/// Back to `processing` and enqueues the reading job (`arconte.read`) in the same transaction.
async fn reprocess_document(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Path(id): Path<String>,
) -> Result<Json<ArconteDocument>, ApiError> {
    require(&principal, Cap::Reprocess)?;
    let id = doc_id(&id)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    reprocess_in_tx(&mut tx, &principal, id, None).await?;
    let out = detail(&mut tx, &principal, id).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(out))
}

/// In `processing` for longer than STUCK_PROCESSING_MINUTES.
fn stuck_in_processing(row: &ArconteDocumentRow) -> bool {
    stuck_since(&row.status, row.updated_at)
}

fn stuck_since(status: &str, updated_at: DateTime<Utc>) -> bool {
    status == "processing"
        && Utc::now() - updated_at > Duration::minutes(i64::from(STUCK_PROCESSING_MINUTES))
}

/// Whether a document can be read again: in Revisión, Validado or Error, or in `processing` for
/// longer than STUCK_PROCESSING_MINUTES (the worker died and its reading job is lost).
pub(crate) fn reprocessable(row: &ArconteDocumentRow) -> Result<(), ApiError> {
    if !stuck_in_processing(row) && !matches!(row.status.as_str(), "review" | "validated" | "error")
    {
        return Err(invalid_state(
            "Solo se puede volver a procesar un documento en Revisión, Validado o Error.",
        ));
    }
    Ok(())
}

/// The one reprocess, for the REST route and for VantiOS' confirmation: locks the live document,
/// checks its state, sends it back to `processing` and enqueues the reading job, all in the
/// caller's transaction (the caller commits). With an `origin` (VantiOS) it also leaves an audit
/// row; the REST route has never audited this and still does not. Returns the document as it was.
pub(crate) async fn reprocess_in_tx(
    tx: &mut TenantTx,
    principal: &Principal,
    id: Uuid,
    origin: Option<Value>,
) -> Result<ArconteDocumentRow, ApiError> {
    // The tenant switch decides whether the feature exists at all (the person's grant is asked by
    // the caller): with `Reread` off there is no Releer, whoever holds the grant.
    let settings = load_settings(tx).await?;
    if !feature_on(&settings.features, "Reread") {
        return Err(ApiError::conflict(
            code::ARCONTE_FEATURE_OFF,
            "Releer está desactivado para tu organización.",
        ));
    }
    let row = tx
        .find_arconte_document(id, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    // A re-read overwrites every extracted field: it needs `:edit` on all of them (S4).
    require_field_edit(principal, all_fields())?;
    let actor = principal.user.id;
    reprocessable(&row)?;
    // Refused here and not by the job: the document would lose its state without being read.
    crate::ai_usage::ensure_open(tx, "arconte").await?;
    if !tx
        .reprocess_arconte_document(id)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(invalid_state(
            "Solo se puede volver a procesar un documento en Revisión, Validado o Error.",
        ));
    }
    crate::arconte_reading::enqueue_reading(tx, id).await?;
    if let Some(origin) = origin {
        let before = serde_json::json!({"status": row.status});
        let mut after = serde_json::json!({"status": "processing"});
        if let (Value::Object(extra), Some(members)) = (origin, after.as_object_mut()) {
            members.extend(extra);
        }
        tx.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "reprocess_document",
            section: "arconte",
            target_type: "arconte_document",
            target_key: &id.to_string(),
            before: Some(&before),
            after: Some(&after),
        })
        .await
        .map_err(|e| internal(&e))?;
    }
    Ok(row)
}

async fn delete_document(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    require(&principal, Cap::Delete)?;
    let id = doc_id(&id)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let row = tx
        .find_arconte_document(id, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    match row.status.as_str() {
        "exported" => {
            return Err(invalid_state(
                "El documento ya fue exportado y no se puede eliminar. Anulalo.",
            ));
        }
        "voided" => {
            return Err(invalid_state(
                "El documento está anulado y no se puede eliminar.",
            ));
        }
        _ => {}
    }
    if !tx
        .soft_delete_arconte_document(id)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(not_found());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Void ───────────────────────────────────────────────────────────────────────────────────────

const MAX_VOID_REASON: usize = 500;

/// The `reason` of the body, trimmed: 1 to 500 characters.
fn void_reason(body: &Map<String, Value>) -> Result<String, ApiError> {
    let mut f = Fields::new();
    reject_unknown(&mut f, body, &["reason"]);
    let reason = body
        .get("reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|r| (1..=MAX_VOID_REASON).contains(&r.chars().count()) && !r.contains('\0'));
    if reason.is_none() {
        f.reject("/reason", "Escribí el motivo, de 1 a 500 caracteres.");
    }
    f.finish()?;
    Ok(reason.unwrap_or_default().to_string())
}

/// `exported` -> `voided`, under the row lock, with its audit row. The documents that were marked
/// as its duplicates are checked again, so the right load of an invoice can be approved.
async fn void_document(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<ArconteDocument>, ApiError> {
    require(&principal, Cap::Void)?;
    let id = doc_id(&id)?;
    let reason = void_reason(&object_body(&body)?)?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    let row = tx
        .find_arconte_document(id, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    if row.status != "exported"
        || !tx
            .void_arconte_document(id, actor, &reason)
            .await
            .map_err(|e| internal(&e))?
    {
        return Err(invalid_state(
            "Solo se puede anular un documento exportado.",
        ));
    }
    let before = serde_json::json!({"status": row.status});
    let after = serde_json::json!({"status": "voided", "reason": reason});
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action: "void_document",
        section: "arconte",
        target_type: "arconte_document",
        target_key: &id.to_string(),
        before: Some(&before),
        after: Some(&after),
    })
    .await
    .map_err(|e| internal(&e))?;
    let settings = load_settings(&mut tx).await?;
    for twin in tx.lock_arconte_twins(id).await.map_err(|e| internal(&e))? {
        crate::arconte_validation::assess(&mut tx, twin, &settings)
            .await
            .map_err(|e| internal(&e))?;
    }
    let out = detail(&mut tx, &principal, id).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(out))
}

// ── States ─────────────────────────────────────────────────────────────────────────────────────

/// How the reading of many documents goes, so the upload panel follows every file it sent with one
/// request, whatever page or filter the list shows.
async fn document_states(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    body: Bytes,
) -> Result<Json<ArconteDocumentStates>, ApiError> {
    require(&principal, Cap::Read)?;
    let req: ArconteDocumentStatesRequest = parse_json(&body)?;
    let mut f = Fields::new();
    let mut ids = Vec::new();
    if req.ids.len() > STATES_LIMIT {
        f.reject(
            "/ids",
            format!("Se consultan hasta {STATES_LIMIT} documentos por vez."),
        );
    } else {
        for (i, raw) in req.ids.iter().enumerate() {
            match Uuid::parse_str(raw) {
                Ok(id) => ids.push(id),
                Err(_) => {
                    f.reject(&format!("/ids/{i}"), "Debe ser un identificador válido.");
                }
            }
        }
    }
    f.finish()?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let rows = tx
        .arconte_document_states(&ids)
        .await
        .map_err(|e| internal(&e))?;
    let documents = rows
        .into_iter()
        .map(|r| ArconteDocumentState {
            id: r.id.to_string(),
            processing_stuck: stuck_since(&r.status, r.updated_at).then_some(true),
            status: r.status,
            error_message: r.error_message,
        })
        .collect();
    Ok(Json(ArconteDocumentStates { documents }))
}

// ── Export ─────────────────────────────────────────────────────────────────────────────────────

/// How many documents are in the file (and were marked), for the notice of the screen.
const EXPORTED_COUNT_HEADER: &str = "x-arconte-exported-count";

/// Returns the file and moves the exported documents to `exported`: without `ids` every approved
/// document; with `ids` the chosen ones that are approved or already exported (a re-export in
/// another format).
async fn export_documents(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    body: Bytes,
) -> Result<Response, ApiError> {
    require(&principal, Cap::Export)?;
    let req: ArconteExportRequest = if body.is_empty() {
        ArconteExportRequest {
            format: None,
            ids: None,
        }
    } else {
        parse_json(&body)?
    };
    let mut f = Fields::new();
    let mut ids = Vec::new();
    for (i, raw) in req.ids.iter().flatten().enumerate() {
        match Uuid::parse_str(raw) {
            Ok(id) => ids.push(id),
            Err(_) => {
                f.reject(&format!("/ids/{i}"), "Debe ser un identificador válido.");
            }
        }
    }
    let format = req
        .format
        .as_deref()
        .map(str::trim)
        .filter(|x| !x.is_empty());
    if let Some(x) = format
        && !EXPORT_FORMATS.contains(&x)
    {
        f.reject(
            "/format",
            format!("Formato de exportación desconocido: {x}."),
        );
    }
    f.finish()?;

    let mut tx = begin(&state, &principal.tenant).await?;
    let (file, format, exported) =
        export_in_tx(&mut tx, &principal, &ids, format, false, None).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    let name = format!(
        "arconte-export-{}.{}",
        Utc::now().format("%Y%m%d-%H%M%S"),
        crate::arconte_export::extension(&format)
    );
    Ok((
        StatusCode::OK,
        [
            (
                header::CONTENT_TYPE,
                crate::arconte_export::content_type(&format).to_string(),
            ),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{name}\""),
            ),
            (
                header::HeaderName::from_static(EXPORTED_COUNT_HEADER),
                exported.len().to_string(),
            ),
        ],
        file,
    )
        .into_response())
}

/// The one export, for the REST route and for VantiOS' confirmation: selects the documents like
/// the route (every approved one without `ids`; with `ids`, the chosen ones that are approved or
/// already exported), builds the file, moves them to `exported` and returns `(file, format, ids
/// exported)`. `strict` (VantiOS: the ids it stored when it proposed) refuses when any of `ids`
/// is no longer exportable instead of exporting the rest. With an `origin` it audits the export;
/// the REST route has never audited this and still does not. The caller commits.
pub(crate) async fn export_in_tx(
    tx: &mut TenantTx,
    principal: &Principal,
    ids: &[Uuid],
    format: Option<&str>,
    strict: bool,
    origin: Option<Value>,
) -> Result<(Vec<u8>, String, Vec<Uuid>), ApiError> {
    // The file carries every field (and the lines): it needs `:read` on all of them, or nothing
    // is exported (a file with holes would not import anywhere).
    require_field_read(principal, all_fields())?;
    let actor = principal.user.id;
    let format = match format {
        Some(x) => x.to_string(),
        None => load_settings(tx).await?.default_export_format,
    };
    let docs = tx
        .arconte_documents_for_export(ids)
        .await
        .map_err(|e| internal(&e))?;
    if docs.is_empty() {
        return Err(ApiError::conflict(
            code::ARCONTE_NOTHING_TO_EXPORT,
            "No hay documentos aprobados para exportar.",
        ));
    }
    if strict && docs.len() != ids.len() {
        return Err(invalid_state(
            "Algún documento cambió de estado desde que se pidió la exportación.",
        ));
    }
    let file = crate::arconte_export::build(&docs, &format).map_err(|e| ApiError::internal(&e))?;
    let exported: Vec<Uuid> = docs.iter().map(|(d, _)| d.id).collect();
    let marked = tx
        .mark_arconte_exported(&exported)
        .await
        .map_err(|e| internal(&e))?;
    if marked != exported.len() as u64 {
        return Err(invalid_state(
            "Algún documento cambió de estado durante la exportación: volvé a intentarlo.",
        ));
    }
    if let Some(origin) = origin {
        let mut after = serde_json::json!({
            "status": "exported",
            "format": format,
            "documentIds": exported.iter().map(ToString::to_string).collect::<Vec<_>>(),
        });
        if let (Value::Object(extra), Some(members)) = (origin, after.as_object_mut()) {
            members.extend(extra);
        }
        tx.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "export_documents",
            section: "arconte",
            target_type: "arconte_export",
            target_key: &exported[0].to_string(),
            before: None,
            after: Some(&after),
        })
        .await
        .map_err(|e| internal(&e))?;
    }
    Ok((file, format, exported))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_field_grant_keys_are_the_editable_fields_plus_lines() {
        let keys: Vec<&str> = all_fields().collect();
        assert_eq!(keys, vantegrate_core_types::arconte_documents::FIELD_KEYS);
    }

    #[test]
    fn decimals_are_validated_as_text() {
        assert_eq!(
            parse_decimal(" 1210.50 ", 16, 2).as_deref(),
            Some("1210.50")
        );
        assert_eq!(parse_decimal("-5", 16, 2).as_deref(), Some("-5"));
        for bad in [
            "",
            "1.",
            ".5",
            "1.234",
            "abc",
            "1e3",
            "--1",
            "1,5",
            "12345678901234567",
        ] {
            assert_eq!(parse_decimal(bad, 16, 2), None, "{bad}");
        }
    }

    #[test]
    fn equal_numbers_have_one_canonical_text() {
        assert_eq!(canonical_decimal("0012.500"), "12.5");
        assert_eq!(canonical_decimal("100.00"), "100");
        assert_eq!(canonical_decimal("-0.00"), "0");
        assert_eq!(canonical_decimal("-3.10"), "-3.1");
    }

    #[test]
    fn the_unique_key_follows_the_salesforce_rule() {
        let key = unique_key_of(
            Some("30-71234567-8"),
            false,
            Some("Acme"),
            Some("Factura"),
            Some("A"),
            Some("0004"),
            Some("00001234"),
        );
        assert_eq!(key.as_deref(), Some("30712345678|Factura|A|4|1234"));
        let foreign = unique_key_of(None, true, Some("Acme Inc."), None, None, None, Some("9"));
        assert_eq!(foreign.as_deref(), Some("ACMEINC||||9"));
        assert_eq!(
            unique_key_of(Some("30712345678"), false, None, None, None, None, None),
            None
        );
        assert_eq!(
            unique_key_of(None, false, Some("Acme"), None, None, None, Some("1")),
            None
        );
    }

    #[test]
    fn only_an_error_check_blocks_the_approval() {
        assert!(!validation_has_error("[]"));
        assert!(!validation_has_error("not json"));
        assert!(!validation_has_error(
            r#"[{"code":"CAE","severity":"WARN"},{"severity":"OK"}]"#
        ));
        assert!(validation_has_error(
            r#"[{"code":"TOTALS","severity":"ERROR"}]"#
        ));
    }

    #[test]
    fn insights_helpers_fill_the_series_and_round_the_hours() {
        let d = |s: &str| NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap();
        let found = vec![("2026-06-03".to_string(), 4, None)];
        let days = fill_series(d("2026-06-02"), d("2026-06-04"), false, &found);
        let keys: Vec<_> = days.iter().map(|s| (s.key.as_str(), s.total)).collect();
        assert_eq!(
            keys,
            [("2026-06-02", 0), ("2026-06-03", 4), ("2026-06-04", 0)]
        );
        // 2026-06-03 is a Wednesday: the weeks start on Monday 2026-06-01 and 2026-06-08.
        let found = vec![("2026-06-01".to_string(), 2, None)];
        let weeks = fill_series(d("2026-06-03"), d("2026-06-10"), true, &found);
        let keys: Vec<_> = weeks.iter().map(|s| (s.key.as_str(), s.total)).collect();
        assert_eq!(keys, [("2026-06-01", 2), ("2026-06-08", 0)]);
        assert_eq!(hours_saved(0, 5), "0.0");
        assert_eq!(hours_saved(7, 5), "0.6");
        assert_eq!(hours_saved(30, 5), "2.5");
    }

    #[test]
    fn percent_rounds_half_up_and_survives_zero() {
        assert_eq!(percent(0, 0), 0);
        assert_eq!(percent(1, 3), 33);
        assert_eq!(percent(2, 3), 67);
        assert_eq!(percent(1, 2), 50);
    }

    #[test]
    fn the_list_query_is_validated() {
        let q = |pairs: &[(&str, &str)]| -> HashMap<String, String> {
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect()
        };
        let ok = parse_list(&q(&[
            ("status", "review"),
            ("days", "90"),
            ("q", " acme "),
            ("alertsOnly", "true"),
        ]))
        .unwrap();
        assert_eq!(ok.filter.status.as_deref(), Some("review"));
        assert_eq!(ok.days, Some(90));
        assert_eq!(ok.filter.search.as_deref(), Some("acme"));
        assert!(ok.filter.alerts_only);
        let err = parse_list(&q(&[
            ("status", "x"),
            ("source", "fax"),
            ("days", "0"),
            ("alertsOnly", "si"),
        ]))
        .err()
        .unwrap();
        let pointers: Vec<&str> = err.errors.iter().map(|e| e.pointer.as_str()).collect();
        assert_eq!(
            pointers,
            [
                "/query/status",
                "/query/source",
                "/query/days",
                "/query/alertsOnly"
            ]
        );
    }

    #[test]
    fn settings_changes_are_applied_over_the_current_values() {
        let body = json!({
            "confidenceThreshold": 90, "features": {"WhatsAppIntake": true},
            "readingModels": ["a/b", "c/d"], "defaultExportFormat": "tsv"
        });
        let s = apply_settings(default_settings(), body.as_object().unwrap()).unwrap();
        assert_eq!(s.confidence_threshold, 90);
        assert_eq!(s.reading_models, ["a/b", "c/d"]);
        assert_eq!(s.default_export_format, "tsv");
        assert_eq!(s.timeout_sec, 120);
        assert!(settings_dto(&s).features["WhatsAppIntake"]);
        assert!(settings_dto(&s).features["AutoApprove"]);
    }

    #[test]
    fn settings_errors_are_spanish_and_reported_together() {
        let body = json!({
            "confidenceThreshold": 49, "dueSoonDays": 61, "defaultDays": 45,
            "features": {"Nope": true}, "askObjects": ["x"], "color": 1
        });
        let err = apply_settings(default_settings(), body.as_object().unwrap())
            .err()
            .unwrap();
        let by: HashMap<&str, &str> = err
            .errors
            .iter()
            .map(|e| (e.pointer.as_str(), e.detail.as_str()))
            .collect();
        assert_eq!(
            by["/confidenceThreshold"],
            "Umbral de confianza (%) debe ser un número entero entre 50 y 100."
        );
        assert_eq!(
            by["/dueSoonDays"],
            "Días de anticipación para avisar un vencimiento debe ser un número entero entre 1 y 60."
        );
        assert_eq!(by["/askObjects"], "No existe la entidad «x».");
        assert_eq!(by["/features/Nope"], "No existe la función «Nope».");
        assert!(by.contains_key("/defaultDays") && by.contains_key("/color"));
    }

    #[test]
    fn list_query_parses_sort_pagination_and_extra_filters() {
        let q: HashMap<String, String> = [
            ("sort", "totalAmount:desc"),
            ("page", "2"),
            ("pageSize", "50"),
            ("documentType", "Factura"),
            ("supplier", "Pampa"),
            ("minTotal", "1000.50"),
            ("maxTotal", "50000"),
            ("dateFrom", "2026-01-01"),
            ("dateTo", "2026-12-31"),
        ]
        .into_iter()
        .map(|(k, v)| (k.into(), v.into()))
        .collect();
        let args = parse_list(&q).unwrap();
        assert_eq!(
            args.sort,
            Some(ArconteDocumentSort {
                column: "total_amount",
                desc: true
            })
        );
        assert_eq!(args.page, 2);
        assert_eq!(args.page_size, 50);
        assert_eq!(args.filter.document_type.as_deref(), Some("Factura"));
        assert_eq!(args.filter.supplier.as_deref(), Some("Pampa"));
        assert_eq!(args.filter.min_total.as_deref(), Some("1000.50"));
        assert_eq!(args.filter.max_total.as_deref(), Some("50000"));
        assert_eq!(
            args.filter.date_from,
            Some(NaiveDate::from_ymd_opt(2026, 1, 1).unwrap())
        );
        assert_eq!(
            args.filter.date_to,
            Some(NaiveDate::from_ymd_opt(2026, 12, 31).unwrap())
        );

        let bad: HashMap<String, String> = [
            ("sort", "drop_table:asc"),
            ("page", "0"),
            ("pageSize", "101"),
            ("minTotal", "abc"),
            ("dateFrom", "2026/01/01"),
        ]
        .into_iter()
        .map(|(k, v)| (k.into(), v.into()))
        .collect();
        let err = parse_list(&bad).err().unwrap();
        let pointers: Vec<&str> = err.errors.iter().map(|e| e.pointer.as_str()).collect();
        assert!(pointers.contains(&"/query/sort"));
        assert!(pointers.contains(&"/query/page"));
        assert!(pointers.contains(&"/query/pageSize"));
        assert!(pointers.contains(&"/query/minTotal"));
        assert!(pointers.contains(&"/query/dateFrom"));
    }
}
