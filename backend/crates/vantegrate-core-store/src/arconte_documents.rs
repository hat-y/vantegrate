//! Arconte documents, lines and settings (T6 of arconte-os, migration 0037). Everything runs in a
//! [`TenantTx`] (RLS binds the tenant). NUMERIC and JSONB travel as text, like the rest of the
//! store; a document code (`ARC-000147`) is assigned by a database trigger, never by the caller.
//! Column names that reach SQL text are `&'static str` chosen by the API from a fixed table.

use chrono::{DateTime, NaiveDate, Utc};
use sqlx::{FromRow, Postgres, QueryBuilder};
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

pub(crate) const DOC_COLS: &str = "id, code, status, source, source_reference, file_name, content_type, \
    file_size, document_type, letter, point_of_sale, document_number, issue_date, due_date, \
    supplier_name, supplier_tax_id, supplier_foreign, buyer_name, buyer_tax_id, payment_terms, \
    currency, net_amount::text AS net_amount, non_taxed_amount::text AS non_taxed_amount, \
    vat_amount::text AS vat_amount, perceptions_amount::text AS perceptions_amount, \
    total_amount::text AS total_amount, cae, cae_due_date, confidence::text AS confidence, \
    field_confidence::text AS field_confidence, corrected_fields, human_touched, qr_status, \
    fiscal_codes::text AS fiscal_codes, notes, \
    alert_count, validation::text AS validation, alerts::text AS alerts, error_message, \
    processing_ms, model, approved_at, approved_by, exported_at, voided_at, voided_by, void_reason, created_by, created_at, updated_at, \
    conversation_id";

const LINE_COLS: &str = "line_number, code, description, quantity::text AS quantity, unit, \
    unit_price::text AS unit_price, vat_rate::text AS vat_rate, amount::text AS amount";

#[derive(Debug, Clone, PartialEq, FromRow)]
pub struct ArconteDocumentRow {
    pub id: Uuid,
    pub code: String,
    pub status: String,
    pub source: String,
    pub source_reference: Option<String>,
    pub file_name: Option<String>,
    pub content_type: Option<String>,
    pub file_size: Option<i64>,
    pub document_type: Option<String>,
    pub letter: Option<String>,
    pub point_of_sale: Option<String>,
    pub document_number: Option<String>,
    pub issue_date: Option<NaiveDate>,
    pub due_date: Option<NaiveDate>,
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
    pub cae_due_date: Option<NaiveDate>,
    pub confidence: Option<String>,
    /// jsonb as text.
    pub field_confidence: String,
    pub corrected_fields: Vec<String>,
    pub human_touched: bool,
    pub qr_status: Option<String>,
    /// The fiscal codes of the file (jsonb text); never served.
    pub fiscal_codes: Option<String>,
    pub notes: Option<String>,
    pub alert_count: i32,
    /// jsonb as text.
    pub validation: String,
    /// jsonb as text.
    pub alerts: String,
    pub error_message: Option<String>,
    pub processing_ms: Option<i32>,
    pub model: Option<String>,
    pub approved_at: Option<DateTime<Utc>>,
    pub approved_by: Option<Uuid>,
    pub exported_at: Option<DateTime<Utc>>,
    pub voided_at: Option<DateTime<Utc>>,
    pub voided_by: Option<Uuid>,
    pub void_reason: Option<String>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    /// Conversation of the console the document arrived in (WhatsApp); `None` for uploads.
    pub conversation_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ArconteLineRow {
    pub line_number: i32,
    pub code: Option<String>,
    pub description: Option<String>,
    pub quantity: Option<String>,
    pub unit: Option<String>,
    pub unit_price: Option<String>,
    pub vat_rate: Option<String>,
    pub amount: Option<String>,
}

/// A reading to keep. `fields`, `lines` and `answer` (the untouched JSON of the model) are jsonb
/// text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewArconteReading {
    /// `first` or `control`.
    pub kind: &'static str,
    pub model: String,
    pub prompt_version: String,
    pub fields: String,
    pub lines: String,
    pub answer: String,
}

/// A kept reading without its `answer`, which is never served.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ArconteReadingRow {
    pub id: Uuid,
    pub kind: String,
    pub model: String,
    pub prompt_version: String,
    pub fields: String,
    pub lines: String,
    pub created_at: DateTime<Utc>,
}

/// One column assignment of a document edit.
#[derive(Debug, Clone, PartialEq)]
pub enum PatchValue {
    Text(Option<String>),
    Bool(bool),
    Date(Option<NaiveDate>),
    /// Decimal text, cast to NUMERIC.
    Numeric(Option<String>),
}

/// A file received by an intake (manual upload, WhatsApp): the document starts in `processing`.
#[derive(Debug, Clone)]
pub struct NewArconteUpload<'a> {
    pub id: Uuid,
    /// `upload`, `whatsapp` or `email`.
    pub source: &'a str,
    /// `<conversation id>:<message id>` for WhatsApp; `None` for uploads.
    pub source_reference: Option<&'a str>,
    pub conversation_id: Option<Uuid>,
    pub storage_key: &'a str,
    pub file_name: &'a str,
    pub content_type: &'a str,
    pub file_size: i64,
    /// The person who uploaded it; `None` when it arrived by itself (WhatsApp).
    pub created_by: Option<Uuid>,
}

/// What the reading worker needs of a document: its status and the stored file.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ArconteFileRow {
    pub status: String,
    pub storage_key: Option<String>,
    pub file_name: Option<String>,
    pub content_type: Option<String>,
}

/// A document in `processing` for longer than this is stuck (its reading job died): it may be
/// reprocessed like one in `review`, `validated` or `error`.
pub const STUCK_PROCESSING_MINUTES: i32 = 10;

/// A previous document of the same supplier, for the alerts (T8).
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ArconteHistoryRow {
    pub id: Uuid,
    pub code: String,
    pub document_type: Option<String>,
    pub point_of_sale: Option<String>,
    pub document_number: Option<String>,
    pub issue_date: Option<NaiveDate>,
    pub total_amount: Option<String>,
    pub currency: Option<String>,
    /// Its lines with a unit price, in order (filled by [`TenantTx::arconte_supplier_history`]).
    #[sqlx(skip)]
    pub lines: Vec<ArconteHistoryLine>,
}

/// An export preview: the document ids it takes and, per currency, `(currency, how many, total)`.
pub type ExportPreview = (Vec<Uuid>, Vec<(Option<String>, i64, String)>);

/// A line with the document it belongs to (the export reads every line in one query).
#[derive(FromRow)]
struct OwnedLineRow {
    document_id: Uuid,
    #[sqlx(flatten)]
    line: ArconteLineRow,
}

/// A priced line joined to its approved or exported document.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ArcontePurchasePriceRow {
    pub document_id: Uuid,
    pub code: String,
    pub supplier_name: Option<String>,
    pub supplier_tax_id: Option<String>,
    pub issue_date: Option<NaiveDate>,
    pub currency: Option<String>,
    pub description: String,
    pub quantity: Option<String>,
    pub unit: Option<String>,
    pub unit_price: String,
    pub amount: Option<String>,
}

/// What the upload panel follows of a document.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ArconteStateRow {
    pub id: Uuid,
    pub status: String,
    pub error_message: Option<String>,
    pub updated_at: DateTime<Utc>,
}

/// A line with a unit price of a previous document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArconteHistoryLine {
    pub code: Option<String>,
    pub description: Option<String>,
    pub unit_price: String,
}

/// Filters of the list; `status` / `source` / `document_type` are single keys.
#[derive(Debug, Clone, Default)]
pub struct ArconteDocumentFilter {
    pub status: Option<String>,
    pub source: Option<String>,
    pub since: Option<DateTime<Utc>>,
    pub search: Option<String>,
    pub alerts_only: bool,
    pub document_type: Option<String>,
    pub supplier: Option<String>,
    /// Decimal text compared as NUMERIC in SQL (never float).
    pub min_total: Option<String>,
    pub max_total: Option<String>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    /// API names of the fields the caller may not read (field-level security): a filter or search
    /// term on one of them is left out of the query, so no answer depends on its values.
    pub hidden_fields: Vec<&'static str>,
}

/// Whitelisted SQL sort specification for `arconte_documents`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ArconteDocumentSort {
    pub column: &'static str,
    pub desc: bool,
}

/// Numbers above the list (see `ArconteDocumentSummary`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArconteSummaryRow {
    pub to_review: i64,
    pub ready_to_export: i64,
    /// Approved or exported in the period.
    pub finished: i64,
    /// Of those, the ones no person touched.
    pub finished_untouched: i64,
}

/// What every sum adds for a document: a credit note subtracts whatever its stored sign.
const SIGNED_TOTAL: &str = "CASE WHEN document_type = 'NotaCredito' THEN -abs(total_amount) \
    ELSE total_amount END";

/// The same rule for the lines `l`. The sum of the lines of a credit note says which way they are
/// stored, whatever its total says, so together they subtract and a discount inside it keeps its
/// relative sign.
const SIGNED_LINE_AMOUNT: &str = "CASE WHEN document_type = 'NotaCredito' \
    AND (SELECT COALESCE(sum(s.amount), 0) FROM arconte_document_lines s \
         WHERE s.document_id = l.document_id AND s.tenant_id = l.tenant_id) >= 0 \
    THEN -l.amount ELSE l.amount END";

const SIGNED_QUANTITY: &str = "CASE WHEN document_type = 'NotaCredito' THEN -abs(l.quantity) \
    ELSE l.quantity END";

/// The currency a sum is grouped by; a document without one is never counted as pesos.
const CURRENCY_KEY: &str = "COALESCE(upper(NULLIF(btrim(currency), '')), 'Sin moneda')";

/// Order of the per-currency totals: the group without currency last, so it is the main one only
/// when there is no other.
const CURRENCY_ORDER: &str = "bool_and(NULLIF(btrim(currency), '') IS NULL), count(*) DESC, 1";

/// `(key, documents, amount)` of one slice of the Estadísticas aggregates.
pub type ArconteSliceRow = (String, i64, Option<String>);

/// The business timezone of the Estadísticas page: period boundaries and day/week buckets use
/// its calendar days (a document created at 02:30 UTC counts on the previous Buenos Aires day).
/// There is no tenant timezone setting yet; a per-tenant value replaces this constant later.
pub const ARCONTE_BUSINESS_TIMEZONE: &str = "America/Argentina/Buenos_Aires";

/// The `date_trunc` unit of the insights series.
fn series_bucket(weekly: bool) -> &'static str {
    if weekly { "week" } else { "day" }
}

/// Dimension by which `arconte_analyze` groups documents or lines.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArconteAnalyzeGroup {
    Supplier,
    Month,
    Day,
    Status,
    DocumentType,
    Currency,
    Item,
}

/// Document status filter for `arconte_analyze`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArconteAnalyzeStatus {
    All,
    ApprovedOrExported,
    Exact(String),
}

/// Filter and grouping inputs for `TenantTx::arconte_analyze` (all values bound as parameters).
#[derive(Debug, Clone)]
pub struct ArconteAnalyzeFilter {
    pub group_by: ArconteAnalyzeGroup,
    pub since: Option<DateTime<Utc>>,
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub status: ArconteAnalyzeStatus,
    pub supplier: Option<String>,
    pub currency: Option<String>,
    pub limit: i64,
}

/// One aggregated row returned by `TenantTx::arconte_analyze`.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ArconteAnalyzeRow {
    pub bucket: String,
    pub currency: String,
    pub documents: i64,
    /// Exact NUMERIC text with 2 decimals.
    pub total: String,
    /// Exact NUMERIC text with 2 decimals (avg document total, or avg unit price for `Item`).
    pub average: String,
    /// Sum of line quantities for `Item`, `None` for document-level groups.
    pub quantity: Option<String>,
}

/// Complete analytics result plus global summary over the exact same filtered set.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArconteAnalyzeReport {
    pub rows: Vec<ArconteAnalyzeRow>,
    pub total_documents: i64,
    pub totals_by_currency: Vec<(String, i64, String)>,
}

fn push_analyze_filters(q: &mut QueryBuilder<'_, Postgres>, f: &ArconteAnalyzeFilter) {
    q.push(" WHERE d.deleted_at IS NULL");
    if let Some(since) = f.since {
        q.push(" AND d.created_at >= ").push_bind(since);
    }
    if let Some(from) = f.from {
        q.push(" AND COALESCE(d.issue_date, (d.created_at AT TIME ZONE '")
            .push(ARCONTE_BUSINESS_TIMEZONE)
            .push("')::date) >= ")
            .push_bind(from);
    }
    if let Some(to) = f.to {
        q.push(" AND COALESCE(d.issue_date, (d.created_at AT TIME ZONE '")
            .push(ARCONTE_BUSINESS_TIMEZONE)
            .push("')::date) <= ")
            .push_bind(to);
    }
    match &f.status {
        ArconteAnalyzeStatus::All => {
            q.push(" AND d.status <> 'voided'");
        }
        ArconteAnalyzeStatus::ApprovedOrExported => {
            q.push(" AND d.status IN ('approved', 'exported')");
        }
        ArconteAnalyzeStatus::Exact(status) => {
            q.push(" AND d.status = ").push_bind(status.clone());
        }
    }
    if let Some(supplier) = &f.supplier {
        let pattern = like_pattern(supplier);
        q.push(" AND (d.supplier_name ILIKE ")
            .push_bind(pattern.clone())
            .push(" OR d.supplier_tax_id ILIKE ")
            .push_bind(pattern)
            .push(")");
    }
    if let Some(currency) = &f.currency {
        q.push(" AND ")
            .push(CURRENCY_KEY)
            .push(" = ")
            .push_bind(currency.to_uppercase());
    }
}

/// Figures of one calendar month (business timezone) of the VantiOS statistics tool.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArconteMonthRow {
    /// First and last business-local day of the month.
    pub first_day: NaiveDate,
    pub last_day: NaiveDate,
    pub received: i64,
    pub read: i64,
    /// Approved or exported.
    pub approved: i64,
    pub waiting: i64,
    pub failed: i64,
    pub with_alerts: i64,
    pub by_status: Vec<ArconteSliceRow>,
    /// Approved/exported amount per currency, most documents first.
    pub totals: Vec<ArconteSliceRow>,
    /// Top suppliers by approved/exported amount in the first currency of `totals`.
    pub top_suppliers: Vec<ArconteSliceRow>,
}

/// Raw aggregates of the Estadísticas page (see `arconte_insights`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArconteInsightsRow {
    pub received: i64,
    pub read: i64,
    pub untouched: i64,
    pub waiting: i64,
    pub failed: i64,
    pub with_alerts: i64,
    /// Mean reading time in seconds, one decimal, as text.
    pub average_seconds: Option<String>,
    pub by_status: Vec<ArconteSliceRow>,
    pub by_source: Vec<ArconteSliceRow>,
    /// Approved/exported amount per currency, most documents first.
    pub totals: Vec<ArconteSliceRow>,
    /// Documents per bucket (`YYYY-MM-DD` of the day or of the Monday of the week), only buckets with some.
    pub series: Vec<ArconteSliceRow>,
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ArconteSettingsRow {
    /// jsonb as text: only the overrides.
    pub features: String,
    pub fiscal_formats: Vec<String>,
    pub confidence_threshold: i32,
    pub alert_amount_percent: i32,
    pub alert_price_percent: i32,
    pub alert_old_days: i32,
    pub due_soon_days: i32,
    pub default_days: i32,
    pub default_export_format: String,
    pub ask_objects: Vec<String>,
    pub manual_minutes: i32,
    pub reading_models: Vec<String>,
    pub control_model: String,
    pub timeout_sec: i32,
}

const SETTINGS_COLS: &str = "features::text AS features, fiscal_formats, confidence_threshold, \
    alert_amount_percent, alert_price_percent, alert_old_days, due_soon_days, default_days, \
    default_export_format, ask_objects, manual_minutes, reading_models, control_model, timeout_sec";

/// `%`, `_` and `\` of a user search taken literally.
pub fn like_pattern(search: &str) -> String {
    let mut out = String::from("%");
    for c in search.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('%');
    out
}

fn push_filters(
    q: &mut QueryBuilder<'_, Postgres>,
    f: &ArconteDocumentFilter,
    with_status: bool,
    with_source: bool,
) {
    q.push(" WHERE deleted_at IS NULL");
    if with_status {
        if let Some(status) = &f.status {
            q.push(" AND status = ").push_bind(status.clone());
        }
        if f.alerts_only {
            q.push(" AND alert_count > 0");
        }
    }
    if with_source && let Some(source) = &f.source {
        q.push(" AND source = ").push_bind(source.clone());
    }
    if let Some(since) = f.since {
        q.push(" AND created_at >= ").push_bind(since);
    }
    let hidden = |name: &str| f.hidden_fields.contains(&name);
    if let Some(search) = &f.search {
        let pattern = like_pattern(search);
        q.push(" AND (code ILIKE ").push_bind(pattern.clone());
        if !hidden("supplierName") {
            q.push(" OR supplier_name ILIKE ")
                .push_bind(pattern.clone());
        }
        if !hidden("documentNumber") {
            q.push(" OR document_number ILIKE ").push_bind(pattern);
        }
        q.push(")");
    }
    if let Some(doc_type) = f.document_type.as_ref().filter(|_| !hidden("documentType")) {
        q.push(" AND document_type = ").push_bind(doc_type.clone());
    }
    // The supplier text matches the name and the tax id: only the ones the caller may read.
    if let Some(supplier) = &f.supplier
        && (!hidden("supplierName") || !hidden("supplierTaxId"))
    {
        let pattern = like_pattern(supplier);
        q.push(" AND (");
        if !hidden("supplierName") {
            q.push("supplier_name ILIKE ").push_bind(pattern.clone());
        }
        if !hidden("supplierName") && !hidden("supplierTaxId") {
            q.push(" OR ");
        }
        if !hidden("supplierTaxId") {
            q.push("supplier_tax_id ILIKE ").push_bind(pattern);
        }
        q.push(")");
    }
    if let Some(min_total) = f.min_total.as_ref().filter(|_| !hidden("totalAmount")) {
        q.push(" AND total_amount >= ")
            .push_bind(min_total.clone())
            .push("::numeric");
    }
    if let Some(max_total) = f.max_total.as_ref().filter(|_| !hidden("totalAmount")) {
        q.push(" AND total_amount <= ")
            .push_bind(max_total.clone())
            .push("::numeric");
    }
    if let Some(date_from) = f.date_from.filter(|_| !hidden("issueDate")) {
        q.push(" AND issue_date >= ").push_bind(date_from);
    }
    if let Some(date_to) = f.date_to.filter(|_| !hidden("issueDate")) {
        q.push(" AND issue_date <= ").push_bind(date_to);
    }
}

/// What orders the inbox by `column`. `DOC_COLS` casts the amounts to text under their own names
/// and a bare name in `ORDER BY` means that output column, so numbers are qualified by the table.
/// `signed`: the reader sees the document type, so a credit note is shown, and ordered, negative.
fn order_expr(column: &str, signed: bool) -> String {
    match column {
        "total_amount" if signed => "(CASE WHEN document_type = 'NotaCredito' \
             THEN -abs(total_amount) ELSE total_amount END)"
            .to_string(),
        "total_amount" | "confidence" => format!("arconte_documents.{column}"),
        // The life of the document, not the English word.
        "status" => "array_position(ARRAY['processing', 'review', 'validated', 'approved', \
             'exported', 'error', 'voided'], status)"
            .to_string(),
        "supplier_name" => "NULLIF(supplier_name, '') COLLATE \"es-x-icu\"".to_string(),
        other => other.to_string(),
    }
}

impl TenantTx {
    pub async fn list_arconte_documents(
        &mut self,
        f: &ArconteDocumentFilter,
        limit: i64,
    ) -> Result<Vec<ArconteDocumentRow>, StoreError> {
        self.list_arconte_documents_page(f, None, limit, 0).await
    }

    pub async fn list_arconte_documents_page(
        &mut self,
        f: &ArconteDocumentFilter,
        sort: Option<ArconteDocumentSort>,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<ArconteDocumentRow>, StoreError> {
        let mut q = QueryBuilder::new(format!("SELECT {DOC_COLS} FROM arconte_documents"));
        push_filters(&mut q, f, true, true);
        match sort {
            Some(s) => {
                let dir = if s.desc { "DESC" } else { "ASC" };
                let signed = !f.hidden_fields.contains(&"documentType");
                q.push(format!(
                    " ORDER BY {} {dir} NULLS LAST, created_at DESC, id DESC LIMIT ",
                    order_expr(s.column, signed)
                ));
            }
            None => {
                q.push(" ORDER BY created_at DESC, id DESC LIMIT ");
            }
        }
        q.push_bind(limit);
        if offset > 0 {
            q.push(" OFFSET ").push_bind(offset);
        }
        Ok(q.build_query_as().fetch_all(&mut **self).await?)
    }

    /// `(total, alerts_total, per status, per source)`: each breakdown ignores its own filter.
    #[allow(clippy::type_complexity)]
    pub async fn arconte_document_counts(
        &mut self,
        f: &ArconteDocumentFilter,
    ) -> Result<(i64, i64, Vec<(String, i64)>, Vec<(String, i64)>), StoreError> {
        let mut total = QueryBuilder::new("SELECT count(*) FROM arconte_documents");
        push_filters(&mut total, f, true, true);
        let total: i64 = total.build_query_scalar().fetch_one(&mut **self).await?;

        let mut by_status = QueryBuilder::new(
            "SELECT status, count(*), count(*) FILTER (WHERE alert_count > 0) FROM arconte_documents",
        );
        push_filters(&mut by_status, f, false, true);
        by_status.push(" GROUP BY status");
        let status_rows = by_status
            .build_query_as::<(String, i64, i64)>()
            .fetch_all(&mut **self)
            .await?;
        let alerts_total: i64 = status_rows.iter().map(|(_, _, a)| *a).sum();
        let by_status: Vec<(String, i64)> =
            status_rows.into_iter().map(|(s, c, _)| (s, c)).collect();

        let mut by_source = QueryBuilder::new("SELECT source, count(*) FROM arconte_documents");
        push_filters(&mut by_source, f, true, false);
        by_source.push(" GROUP BY source");
        let by_source = by_source
            .build_query_as::<(String, i64)>()
            .fetch_all(&mut **self)
            .await?;
        Ok((total, alerts_total, by_status, by_source))
    }

    pub async fn arconte_document_summary(
        &mut self,
        since: DateTime<Utc>,
    ) -> Result<ArconteSummaryRow, StoreError> {
        let (to_review, ready_to_export, finished, finished_untouched): (i64, i64, i64, i64) =
            sqlx::query_as(
                "SELECT count(*) FILTER (WHERE status IN ('review', 'validated')), \
                        count(*) FILTER (WHERE status = 'approved'), \
                        count(*) FILTER (WHERE status IN ('approved', 'exported') AND created_at >= $1), \
                        count(*) FILTER (WHERE status IN ('approved', 'exported') AND created_at >= $1 \
                                           AND NOT human_touched) \
                 FROM arconte_documents WHERE deleted_at IS NULL",
            )
            .bind(since)
            .fetch_one(&mut **self)
            .await?;
        Ok(ArconteSummaryRow {
            to_review,
            ready_to_export,
            finished,
            finished_untouched,
        })
    }

    /// The period of the Estadísticas page: `days` business days back from today, in
    /// [`ARCONTE_BUSINESS_TIMEZONE`]. Returns the instant the first business day starts, that
    /// day and today (both business-local dates), so the window and the day/week buckets agree.
    pub async fn arconte_insight_period(
        &mut self,
        days: i64,
    ) -> Result<(DateTime<Utc>, NaiveDate, NaiveDate), StoreError> {
        Ok(sqlx::query_as(
            "SELECT (d.since::timestamp AT TIME ZONE $1), d.since, d.today FROM ( \
               SELECT (now() AT TIME ZONE $1)::date AS today, \
                      (now() AT TIME ZONE $1)::date - ($2::int) AS since) d",
        )
        .bind(ARCONTE_BUSINESS_TIMEZONE)
        .bind(days as i32)
        .fetch_one(&mut **self)
        .await?)
    }

    /// The raw aggregates of the Estadísticas page for the documents created since `since`
    /// (T10; port of the Salesforce `ArconteInsights.getImpact`). Days and weeks are those of
    /// [`ARCONTE_BUSINESS_TIMEZONE`], not UTC.
    pub async fn arconte_insights(
        &mut self,
        since: DateTime<Utc>,
        weekly: bool,
    ) -> Result<ArconteInsightsRow, StoreError> {
        let (received, read, untouched, waiting, failed, with_alerts, average_seconds): (
            i64,
            i64,
            i64,
            i64,
            i64,
            i64,
            Option<String>,
        ) = sqlx::query_as(
            "SELECT count(*), \
                    count(*) FILTER (WHERE status IN ('review', 'validated', 'approved', 'exported')), \
                    count(*) FILTER (WHERE status IN ('approved', 'exported') AND NOT human_touched), \
                    count(*) FILTER (WHERE status IN ('review', 'validated')), \
                    count(*) FILTER (WHERE status = 'error'), \
                    count(*) FILTER (WHERE alert_count > 0), \
                    round(avg(processing_ms) FILTER (WHERE processing_ms IS NOT NULL \
                      AND status IN ('review', 'validated', 'approved', 'exported')) / 1000.0, 1)::text \
             FROM arconte_documents WHERE deleted_at IS NULL AND created_at >= $1 \
               AND status <> 'voided'",
        )
        .bind(since)
        .fetch_one(&mut **self)
        .await?;
        let by_status = sqlx::query_as(
            "SELECT status, count(*), NULL::text FROM arconte_documents \
             WHERE deleted_at IS NULL AND created_at >= $1 AND status <> 'voided' GROUP BY status",
        )
        .bind(since)
        .fetch_all(&mut **self)
        .await?;
        let by_source = sqlx::query_as(
            "SELECT source, count(*), NULL::text FROM arconte_documents \
             WHERE deleted_at IS NULL AND created_at >= $1 AND status <> 'voided' GROUP BY source",
        )
        .bind(since)
        .fetch_all(&mut **self)
        .await?;
        let totals = sqlx::query_as(&format!(
            "SELECT {CURRENCY_KEY}, count(*), sum({SIGNED_TOTAL})::text \
             FROM arconte_documents WHERE deleted_at IS NULL AND created_at >= $1 \
               AND status IN ('approved', 'exported') AND total_amount IS NOT NULL \
             GROUP BY 1 ORDER BY {CURRENCY_ORDER}"
        ))
        .bind(since)
        .fetch_all(&mut **self)
        .await?;
        let series = sqlx::query_as(&format!(
            "SELECT to_char(date_trunc('{}', created_at AT TIME ZONE $2), 'YYYY-MM-DD'), \
                    count(*), NULL::text \
             FROM arconte_documents WHERE deleted_at IS NULL AND created_at >= $1 \
               AND status <> 'voided' \
             GROUP BY 1 ORDER BY 1",
            series_bucket(weekly)
        ))
        .bind(since)
        .bind(ARCONTE_BUSINESS_TIMEZONE)
        .fetch_all(&mut **self)
        .await?;
        Ok(ArconteInsightsRow {
            received,
            read,
            untouched,
            waiting,
            failed,
            with_alerts,
            average_seconds,
            by_status,
            by_source,
            totals,
            series,
        })
    }

    /// Top suppliers by approved/exported amount in one currency (`limit` rows).
    pub async fn arconte_top_suppliers(
        &mut self,
        since: DateTime<Utc>,
        currency: &str,
        limit: i64,
    ) -> Result<Vec<(String, i64, Option<String>)>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT supplier_name, count(*), sum({SIGNED_TOTAL})::text FROM arconte_documents \
             WHERE deleted_at IS NULL AND created_at >= $1 AND status IN ('approved', 'exported') \
               AND supplier_name IS NOT NULL AND total_amount IS NOT NULL \
               AND {CURRENCY_KEY} = $2 \
             GROUP BY supplier_name ORDER BY sum({SIGNED_TOTAL}) DESC, supplier_name LIMIT $3"
        ))
        .bind(since)
        .bind(currency)
        .bind(limit)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Documents approved or exported (never deleted) created since `since`: the count of
    /// "aprobadas" the statistics tool reports next to the REST figures.
    pub async fn arconte_approved_since(
        &mut self,
        since: DateTime<Utc>,
    ) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT count(*) FROM arconte_documents WHERE deleted_at IS NULL \
               AND created_at >= $1 AND status IN ('approved', 'exported')",
        )
        .bind(since)
        .fetch_one(&mut **self)
        .await?)
    }

    /// The figures of the calendar month `year`-`month` (1–12) in [`ARCONTE_BUSINESS_TIMEZONE`]:
    /// documents created from the first business-local instant of the month to the first of the
    /// next, so a document at 23:30 on the last night counts in that month, not the next.
    pub async fn arconte_month_figures(
        &mut self,
        year: i32,
        month: i32,
    ) -> Result<ArconteMonthRow, StoreError> {
        let (start, end, first_day, last_day): (
            DateTime<Utc>,
            DateTime<Utc>,
            NaiveDate,
            NaiveDate,
        ) = sqlx::query_as(
            "SELECT (m.d::timestamp AT TIME ZONE $3), \
                        ((m.d + interval '1 month')::timestamp AT TIME ZONE $3), \
                        m.d, (m.d + interval '1 month')::date - 1 \
                 FROM (SELECT make_date($1, $2, 1) AS d) m",
        )
        .bind(year)
        .bind(month)
        .bind(ARCONTE_BUSINESS_TIMEZONE)
        .fetch_one(&mut **self)
        .await?;
        let (received, read, approved, waiting, failed, with_alerts): (i64, i64, i64, i64, i64, i64) =
            sqlx::query_as(
                "SELECT count(*), \
                        count(*) FILTER (WHERE status IN ('review', 'validated', 'approved', 'exported')), \
                        count(*) FILTER (WHERE status IN ('approved', 'exported')), \
                        count(*) FILTER (WHERE status IN ('review', 'validated')), \
                        count(*) FILTER (WHERE status = 'error'), \
                        count(*) FILTER (WHERE alert_count > 0) \
                 FROM arconte_documents \
                 WHERE deleted_at IS NULL AND created_at >= $1 AND created_at < $2 \
                   AND status <> 'voided'",
            )
            .bind(start)
            .bind(end)
            .fetch_one(&mut **self)
            .await?;
        let by_status = sqlx::query_as(
            "SELECT status, count(*), NULL::text FROM arconte_documents \
             WHERE deleted_at IS NULL AND created_at >= $1 AND created_at < $2 \
               AND status <> 'voided' GROUP BY status",
        )
        .bind(start)
        .bind(end)
        .fetch_all(&mut **self)
        .await?;
        let totals: Vec<ArconteSliceRow> = sqlx::query_as(&format!(
            "SELECT {CURRENCY_KEY}, count(*), sum({SIGNED_TOTAL})::text \
             FROM arconte_documents WHERE deleted_at IS NULL AND created_at >= $1 \
               AND created_at < $2 AND status IN ('approved', 'exported') \
               AND total_amount IS NOT NULL \
             GROUP BY 1 ORDER BY {CURRENCY_ORDER}"
        ))
        .bind(start)
        .bind(end)
        .fetch_all(&mut **self)
        .await?;
        let top_suppliers = match totals.first() {
            Some((currency, _, _)) => sqlx::query_as(&format!(
                "SELECT supplier_name, count(*), sum({SIGNED_TOTAL})::text FROM arconte_documents \
                     WHERE deleted_at IS NULL AND created_at >= $1 AND created_at < $2 \
                       AND status IN ('approved', 'exported') \
                       AND supplier_name IS NOT NULL AND total_amount IS NOT NULL \
                       AND {CURRENCY_KEY} = $3 \
                     GROUP BY supplier_name ORDER BY sum({SIGNED_TOTAL}) DESC, supplier_name LIMIT 6"
            ))
            .bind(start)
            .bind(end)
            .bind(currency)
            .fetch_all(&mut **self)
            .await?,
            None => Vec::new(),
        };
        Ok(ArconteMonthRow {
            first_day,
            last_day,
            received,
            read,
            approved,
            waiting,
            failed,
            with_alerts,
            by_status,
            totals,
            top_suppliers,
        })
    }

    /// Inserts an uploaded document in `processing` (the code is assigned by the trigger).
    pub async fn insert_arconte_upload(
        &mut self,
        u: &NewArconteUpload<'_>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO arconte_documents (id, tenant_id, status, source, source_reference, \
               conversation_id, storage_key, file_name, content_type, file_size, created_by) \
             VALUES ($1, $2, 'processing', $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(u.id)
        .bind(self.tenant_id)
        .bind(u.source)
        .bind(u.source_reference)
        .bind(u.conversation_id)
        .bind(u.storage_key)
        .bind(u.file_name)
        .bind(u.content_type)
        .bind(u.file_size)
        .bind(u.created_by)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Status and stored file of a live document, for the reading worker.
    pub async fn arconte_document_file(
        &mut self,
        id: Uuid,
    ) -> Result<Option<ArconteFileRow>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT status, storage_key, file_name, content_type FROM arconte_documents \
             WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Stores a reading: every assigned column (a column the reading did not find is assigned
    /// NULL, so a re-reading leaves no stale value), the per-field confidence (jsonb text), the
    /// validation notes (jsonb text) and the lines. The document leaves `processing` for `status`
    /// (`review` or `validated`), the error is cleared and the edit trail starts again. Only a live
    /// document still in `processing` changes; `false` = no row matched (nothing is written).
    pub async fn complete_arconte_reading(
        &mut self,
        id: Uuid,
        status: &str,
        assignments: &[(&'static str, PatchValue)],
        field_confidence: &str,
        validation: &str,
        lines: &[ArconteLineRow],
    ) -> Result<bool, StoreError> {
        let mut q = QueryBuilder::new("UPDATE arconte_documents SET status = ");
        q.push_bind(status.to_string())
            .push(", error_message = NULL, human_touched = false, corrected_fields = '{}', ")
            .push("approved_at = NULL, approved_by = NULL, updated_at = clock_timestamp(), ")
            .push("field_confidence = ")
            .push_bind(field_confidence.to_string())
            .push("::text::jsonb, validation = ")
            .push_bind(validation.to_string())
            .push("::text::jsonb");
        for (column, value) in assignments {
            q.push(", ").push(*column).push(" = ");
            match value {
                PatchValue::Text(v) => q.push_bind(v.clone()),
                PatchValue::Bool(v) => q.push_bind(*v),
                PatchValue::Date(v) => q.push_bind(*v),
                PatchValue::Numeric(v) => q.push_bind(v.clone()).push("::text::numeric"),
            };
        }
        q.push(" WHERE deleted_at IS NULL AND status = 'processing' AND id = ")
            .push_bind(id);
        if q.build().execute(&mut **self).await?.rows_affected() == 0 {
            return Ok(false);
        }
        self.write_arconte_lines(id, lines).await?;
        Ok(true)
    }

    /// Keeps a reading. Append-only.
    pub async fn insert_arconte_reading(
        &mut self,
        document: Uuid,
        reading: &NewArconteReading,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO arconte_readings (id, tenant_id, document_id, kind, model, \
               prompt_version, fields, lines, answer) \
             VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb, $8::text::jsonb, \
               $9::text::jsonb)",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(document)
        .bind(reading.kind)
        .bind(&reading.model)
        .bind(&reading.prompt_version)
        .bind(&reading.fields)
        .bind(&reading.lines)
        .bind(&reading.answer)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The readings of a document, oldest first.
    pub async fn arconte_readings(
        &mut self,
        document: Uuid,
    ) -> Result<Vec<ArconteReadingRow>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, kind, model, prompt_version, fields::text AS fields, \
               lines::text AS lines, created_at \
             FROM arconte_readings WHERE document_id = $1 ORDER BY created_at, id",
        )
        .bind(document)
        .fetch_all(&mut **self)
        .await?)
    }

    /// What the search for the fiscal codes of the file gave (`codes` is jsonb text); it replaces
    /// what an earlier reading left.
    pub async fn save_arconte_fiscal_codes(
        &mut self,
        id: Uuid,
        status: Option<&str>,
        codes: Option<&str>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE arconte_documents SET qr_status = $2, fiscal_codes = $3::text::jsonb \
             WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(id)
        .bind(status)
        .bind(codes)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The oldest other live document (not `error`, `processing` or `voided`) with this duplicate
    /// key.
    pub async fn find_arconte_twin(
        &mut self,
        unique_key: &str,
        except: Uuid,
    ) -> Result<Option<(Uuid, String)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, code FROM arconte_documents WHERE deleted_at IS NULL AND unique_key = $1 \
               AND id <> $2 AND status NOT IN ('error', 'processing', 'voided') \
             ORDER BY created_at, id LIMIT 1",
        )
        .bind(unique_key)
        .bind(except)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// The most recent other documents (at most 25, not `error`, `processing` or `voided`; latest issue
    /// date first) of the supplier whose tax id has these digits, with their lines that carry a
    /// unit price.
    pub async fn arconte_supplier_history(
        &mut self,
        tax_id_digits: &str,
        except: Uuid,
    ) -> Result<Vec<ArconteHistoryRow>, StoreError> {
        if tax_id_digits.is_empty() {
            return Ok(Vec::new());
        }
        let mut docs: Vec<ArconteHistoryRow> = sqlx::query_as(
            "SELECT id, code, document_type, point_of_sale, document_number, issue_date, \
                    total_amount::text AS total_amount, currency \
             FROM arconte_documents \
             WHERE deleted_at IS NULL AND id <> $1 \
               AND status NOT IN ('error', 'processing', 'voided') \
               AND regexp_replace(supplier_tax_id, '[^0-9]', '', 'g') = $2 \
             ORDER BY issue_date DESC NULLS LAST, created_at DESC, id DESC LIMIT 25",
        )
        .bind(except)
        .bind(tax_id_digits)
        .fetch_all(&mut **self)
        .await?;
        let ids: Vec<Uuid> = docs.iter().map(|d| d.id).collect();
        let lines: Vec<(Uuid, Option<String>, Option<String>, String)> = sqlx::query_as(
            "SELECT document_id, code, description, unit_price::text \
             FROM arconte_document_lines \
             WHERE document_id = ANY($1) AND unit_price IS NOT NULL \
             ORDER BY document_id, line_number",
        )
        .bind(ids)
        .fetch_all(&mut **self)
        .await?;
        for (doc_id, code, description, unit_price) in lines {
            if let Some(doc) = docs.iter_mut().find(|d| d.id == doc_id) {
                doc.lines.push(ArconteHistoryLine {
                    code,
                    description,
                    unit_price,
                });
            }
        }
        Ok(docs)
    }

    /// Stores the validation and the alerts of a document (jsonb text) and its `alert_count`; for a
    /// document in `review` or `validated` also its status (`review` / `validated`). A document in
    /// `error` keeps its status. Only a live document in `review`, `validated` or `error` changes;
    /// `false` = no row matched.
    pub async fn save_arconte_assessment(
        &mut self,
        id: Uuid,
        status: &str,
        validation: &str,
        alerts: &str,
        alert_count: i32,
        qr_status: Option<&str>,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "UPDATE arconte_documents SET \
               status = CASE WHEN status IN ('review', 'validated') THEN $2 ELSE status END, \
               validation = $3::text::jsonb, alerts = $4::text::jsonb, alert_count = $5, \
               qr_status = COALESCE($6, qr_status), updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL AND status IN ('review', 'validated', 'error')",
        )
        .bind(id)
        .bind(status)
        .bind(validation)
        .bind(alerts)
        .bind(alert_count)
        .bind(qr_status)
        .execute(&mut **self)
        .await?
        .rows_affected()
            > 0)
    }

    /// `processing` -> `error` with the message shown to the person; `false` = no row matched.
    pub async fn fail_arconte_reading(
        &mut self,
        id: Uuid,
        message: &str,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "UPDATE arconte_documents SET status = 'error', error_message = $2, \
               updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL AND status = 'processing'",
        )
        .bind(id)
        .bind(message)
        .execute(&mut **self)
        .await?
        .rows_affected()
            > 0)
    }

    /// One live document; `lock` takes the row lock (`FOR UPDATE`) for a state change.
    pub async fn find_arconte_document(
        &mut self,
        id: Uuid,
        lock: bool,
    ) -> Result<Option<ArconteDocumentRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {DOC_COLS} FROM arconte_documents WHERE id = $1 AND deleted_at IS NULL{}",
            if lock { " FOR UPDATE" } else { "" }
        ))
        .bind(id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Status of the live documents among `ids`, in one query.
    pub async fn arconte_document_states(
        &mut self,
        ids: &[Uuid],
    ) -> Result<Vec<ArconteStateRow>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, status, error_message, updated_at FROM arconte_documents \
             WHERE id = ANY($1) AND deleted_at IS NULL",
        )
        .bind(ids.to_vec())
        .fetch_all(&mut **self)
        .await?)
    }

    pub async fn arconte_document_lines(
        &mut self,
        id: Uuid,
    ) -> Result<Vec<ArconteLineRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {LINE_COLS} FROM arconte_document_lines WHERE document_id = $1 \
             ORDER BY line_number"
        ))
        .bind(id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Applies a person's edit: the assigned columns, the corrected-field list, the per-field
    /// confidence (jsonb text) and `human_touched`. Only a live document in `review`, `validated`
    /// or `error` is touched (defense in depth: the API already locks and checks); `false` = no
    /// row matched.
    pub async fn update_arconte_document(
        &mut self,
        id: Uuid,
        assignments: &[(&'static str, PatchValue)],
        corrected_fields: &[String],
        field_confidence: &str,
    ) -> Result<bool, StoreError> {
        let mut q = QueryBuilder::new("UPDATE arconte_documents SET human_touched = true, ");
        q.push("updated_at = clock_timestamp(), corrected_fields = ")
            .push_bind(corrected_fields.to_vec())
            .push(", field_confidence = ")
            .push_bind(field_confidence.to_string())
            .push("::text::jsonb");
        for (column, value) in assignments {
            q.push(", ").push(*column).push(" = ");
            match value {
                PatchValue::Text(v) => q.push_bind(v.clone()),
                PatchValue::Bool(v) => q.push_bind(*v),
                PatchValue::Date(v) => q.push_bind(*v),
                PatchValue::Numeric(v) => q.push_bind(v.clone()).push("::text::numeric"),
            };
        }
        q.push(
            " WHERE deleted_at IS NULL AND status IN ('review', 'validated', 'error') AND id = ",
        )
        .push_bind(id);
        Ok(q.build().execute(&mut **self).await?.rows_affected() > 0)
    }

    /// Replaces every line of the document (numbered 1..n in order). The edit leaves a trace:
    /// `human_touched` and `"lines"` in `corrected_fields` (a lines-only correction included).
    /// Only a live document in `review`, `validated` or `error` is touched; `false` = no row
    /// matched and the lines are left as they were.
    pub async fn replace_arconte_lines(
        &mut self,
        id: Uuid,
        lines: &[ArconteLineRow],
    ) -> Result<bool, StoreError> {
        let touched = sqlx::query(
            "UPDATE arconte_documents SET updated_at = clock_timestamp(), human_touched = true, \
               corrected_fields = CASE WHEN 'lines' = ANY(corrected_fields) THEN corrected_fields \
                 ELSE array_append(corrected_fields, 'lines') END \
             WHERE id = $1 AND deleted_at IS NULL AND status IN ('review', 'validated', 'error')",
        )
        .bind(id)
        .execute(&mut **self)
        .await?
        .rows_affected();
        if touched == 0 {
            return Ok(false);
        }
        self.write_arconte_lines(id, lines).await?;
        Ok(true)
    }

    /// Replaces the lines of a document (numbered 1..n in order); the caller checked the document.
    async fn write_arconte_lines(
        &mut self,
        id: Uuid,
        lines: &[ArconteLineRow],
    ) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM arconte_document_lines WHERE document_id = $1")
            .bind(id)
            .execute(&mut **self)
            .await?;
        for (i, line) in lines.iter().enumerate() {
            sqlx::query(
                "INSERT INTO arconte_document_lines (id, tenant_id, document_id, line_number, code, \
                   description, quantity, unit, unit_price, vat_rate, amount) \
                 SELECT $1, $2, $3, $4, $5, $6, $7::text::numeric, $8, $9::text::numeric, \
                   $10::text::numeric, $11::text::numeric",
            )
            .bind(new_id())
            .bind(self.tenant_id)
            .bind(id)
            .bind(i as i32 + 1)
            .bind(&line.code)
            .bind(&line.description)
            .bind(&line.quantity)
            .bind(&line.unit)
            .bind(&line.unit_price)
            .bind(&line.vat_rate)
            .bind(&line.amount)
            .execute(&mut **self)
            .await?;
        }
        Ok(())
    }

    /// `approved`, stamped with who and when; a person approved it, so it counts as touched. Only a
    /// live document in `review` or `validated` changes; `false` = no row matched.
    pub async fn approve_arconte_document(
        &mut self,
        id: Uuid,
        approver: Uuid,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "UPDATE arconte_documents SET status = 'approved', approved_at = clock_timestamp(), \
               approved_by = $2, human_touched = true, updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL AND status IN ('review', 'validated')",
        )
        .bind(id)
        .bind(approver)
        .execute(&mut **self)
        .await?
        .rows_affected()
            > 0)
    }

    /// Back to `processing` (the API then enqueues the reading); clears the error and the approval stamp.
    /// Only a live document in `review`, `validated` or `error`, or one stuck in `processing` for
    /// more than [`STUCK_PROCESSING_MINUTES`], changes; `false` = no row matched.
    pub async fn reprocess_arconte_document(&mut self, id: Uuid) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "UPDATE arconte_documents SET status = 'processing', error_message = NULL, \
               approved_at = NULL, approved_by = NULL, updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL AND (status IN ('review', 'validated', 'error') \
               OR (status = 'processing' \
                   AND updated_at < clock_timestamp() - make_interval(mins => $2)))",
        )
        .bind(id)
        .bind(STUCK_PROCESSING_MINUTES)
        .execute(&mut **self)
        .await?
        .rows_affected()
            > 0)
    }

    /// `exported` -> `voided`, stamped with who, when and why; `false` = no row matched.
    pub async fn void_arconte_document(
        &mut self,
        id: Uuid,
        actor: Uuid,
        reason: &str,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "UPDATE arconte_documents SET status = 'voided', voided_at = clock_timestamp(), \
               voided_by = $2, void_reason = $3, updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL AND status = 'exported'",
        )
        .bind(id)
        .bind(actor)
        .bind(reason)
        .execute(&mut **self)
        .await?
        .rows_affected()
            > 0)
    }

    /// Locks, in id order, the other documents still open to a check that share the duplicate key
    /// of `id`: the ones whose `DUPLICATE` result changes when `id` stops counting.
    pub async fn lock_arconte_twins(&mut self, id: Uuid) -> Result<Vec<Uuid>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT id FROM arconte_documents \
             WHERE deleted_at IS NULL AND id <> $1 AND status IN ('review', 'validated', 'error') \
               AND unique_key = (SELECT unique_key FROM arconte_documents WHERE id = $1) \
             ORDER BY id FOR UPDATE",
        )
        .bind(id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Soft delete of a live document that never left in an export (an `exported` or `voided` one
    /// is kept); `false` = no row matched.
    pub async fn soft_delete_arconte_document(&mut self, id: Uuid) -> Result<bool, StoreError> {
        Ok(sqlx::query(
            "UPDATE arconte_documents SET deleted_at = clock_timestamp(), \
               updated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL AND status NOT IN ('exported', 'voided')",
        )
        .bind(id)
        .execute(&mut **self)
        .await?
        .rows_affected()
            > 0)
    }

    /// Documents to export (all of them, by issue date then code) with their lines: `ids` empty =
    /// every approved one; otherwise the chosen ones that are approved or already exported. No lock
    /// is needed: an approved or exported document cannot be edited, and `mark_arconte_exported`
    /// counts what it changed, so one voided or deleted meanwhile refuses the whole export.
    pub async fn arconte_documents_for_export(
        &mut self,
        ids: &[Uuid],
    ) -> Result<Vec<(ArconteDocumentRow, Vec<ArconteLineRow>)>, StoreError> {
        let mut q = QueryBuilder::new(format!(
            "SELECT {DOC_COLS} FROM arconte_documents WHERE deleted_at IS NULL AND "
        ));
        if ids.is_empty() {
            q.push("status = 'approved'");
        } else {
            q.push("status IN ('approved', 'exported') AND id = ANY(")
                .push_bind(ids.to_vec())
                .push(")");
        }
        q.push(" ORDER BY issue_date, code");
        let docs: Vec<ArconteDocumentRow> = q.build_query_as().fetch_all(&mut **self).await?;
        let found: Vec<Uuid> = docs.iter().map(|d| d.id).collect();
        let owned: Vec<OwnedLineRow> = sqlx::query_as(&format!(
            "SELECT document_id, {LINE_COLS} FROM arconte_document_lines \
             WHERE document_id = ANY($1) ORDER BY document_id, line_number"
        ))
        .bind(found)
        .fetch_all(&mut **self)
        .await?;
        let mut lines: std::collections::HashMap<Uuid, Vec<ArconteLineRow>> = Default::default();
        for row in owned {
            lines.entry(row.document_id).or_default().push(row.line);
        }
        Ok(docs
            .into_iter()
            .map(|d| {
                let own = lines.remove(&d.id).unwrap_or_default();
                (d, own)
            })
            .collect())
    }

    /// Moves the live `approved` / already `exported` documents among `ids` to `exported`;
    /// returns how many rows changed.
    pub async fn mark_arconte_exported(&mut self, ids: &[Uuid]) -> Result<u64, StoreError> {
        Ok(sqlx::query(
            "UPDATE arconte_documents SET status = 'exported', exported_at = clock_timestamp(), \
               updated_at = clock_timestamp() \
             WHERE id = ANY($1) AND deleted_at IS NULL AND status IN ('approved', 'exported')",
        )
        .bind(ids.to_vec())
        .execute(&mut **self)
        .await?
        .rows_affected())
    }

    /// The tenant's stored settings; `None` while nobody saved them (the API then uses defaults).
    pub async fn find_arconte_settings(
        &mut self,
    ) -> Result<Option<ArconteSettingsRow>, StoreError> {
        Ok(
            sqlx::query_as(&format!("SELECT {SETTINGS_COLS} FROM arconte_settings"))
                .fetch_optional(&mut **self)
                .await?,
        )
    }

    pub async fn save_arconte_settings(
        &mut self,
        s: &ArconteSettingsRow,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO arconte_settings (tenant_id, features, fiscal_formats, confidence_threshold, \
               alert_amount_percent, alert_price_percent, alert_old_days, due_soon_days, default_days, \
               default_export_format, ask_objects, manual_minutes, reading_models, control_model, \
               timeout_sec) \
             VALUES ($1, $2::text::jsonb, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) \
             ON CONFLICT (tenant_id) DO UPDATE SET features = EXCLUDED.features, \
               fiscal_formats = EXCLUDED.fiscal_formats, \
               confidence_threshold = EXCLUDED.confidence_threshold, \
               alert_amount_percent = EXCLUDED.alert_amount_percent, \
               alert_price_percent = EXCLUDED.alert_price_percent, \
               alert_old_days = EXCLUDED.alert_old_days, due_soon_days = EXCLUDED.due_soon_days, \
               default_days = EXCLUDED.default_days, \
               default_export_format = EXCLUDED.default_export_format, \
               ask_objects = EXCLUDED.ask_objects, manual_minutes = EXCLUDED.manual_minutes, \
               reading_models = EXCLUDED.reading_models, control_model = EXCLUDED.control_model, \
               timeout_sec = EXCLUDED.timeout_sec, updated_at = clock_timestamp()",
        )
        .bind(self.tenant_id)
        .bind(&s.features)
        .bind(&s.fiscal_formats)
        .bind(s.confidence_threshold)
        .bind(s.alert_amount_percent)
        .bind(s.alert_price_percent)
        .bind(s.alert_old_days)
        .bind(s.due_soon_days)
        .bind(s.default_days)
        .bind(&s.default_export_format)
        .bind(&s.ask_objects)
        .bind(s.manual_minutes)
        .bind(&s.reading_models)
        .bind(&s.control_model)
        .bind(s.timeout_sec)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Priced lines of approved and exported documents whose invoice date (or arrival day) is on
    /// or after `since`, newest invoice first, at most `limit`. A `supplier` text keeps only the
    /// documents whose supplier name or tax id contains it (case-insensitive, taken literally):
    /// the filter runs in SQL BEFORE the limit, so an old supplier is not cut off by newer lines.
    pub async fn arconte_purchase_prices(
        &mut self,
        since: NaiveDate,
        supplier: Option<&str>,
        limit: i64,
    ) -> Result<Vec<ArcontePurchasePriceRow>, StoreError> {
        let pattern = supplier.map(like_pattern);
        Ok(sqlx::query_as(
            "SELECT d.id AS document_id, d.code, d.supplier_name, d.supplier_tax_id, \
                    COALESCE(d.issue_date, (d.created_at AT TIME ZONE $2)::date) AS issue_date, \
                    d.currency, btrim(l.description) AS description, \
                    l.quantity::text AS quantity, l.unit, l.unit_price::text AS unit_price, \
                    l.amount::text AS amount \
             FROM arconte_document_lines l \
             JOIN arconte_documents d ON d.id = l.document_id AND d.tenant_id = l.tenant_id \
             WHERE d.deleted_at IS NULL \
               AND d.status IN ('approved', 'exported') \
               AND l.description IS NOT NULL AND btrim(l.description) <> '' \
               AND l.unit_price IS NOT NULL \
               AND COALESCE(d.issue_date, (d.created_at AT TIME ZONE $2)::date) >= $1 \
               AND ($3::text IS NULL OR d.supplier_name ILIKE $3 OR d.supplier_tax_id ILIKE $3) \
             ORDER BY 5 DESC, d.code, l.line_number \
             LIMIT $4",
        )
        .bind(since)
        .bind(ARCONTE_BUSINESS_TIMEZONE)
        .bind(pattern)
        .bind(limit)
        .fetch_all(&mut **self)
        .await?)
    }

    /// What an export of `ids` (every approved document when empty) would carry, as the export
    /// itself selects it: the id of each document and, per currency, how many and their total.
    pub async fn arconte_export_preview(
        &mut self,
        ids: &[Uuid],
    ) -> Result<ExportPreview, StoreError> {
        let mut q = QueryBuilder::new(
            "SELECT id, currency, total_amount::text FROM arconte_documents \
             WHERE deleted_at IS NULL AND ",
        );
        if ids.is_empty() {
            q.push("status = 'approved'");
        } else {
            q.push("status IN ('approved', 'exported') AND id = ANY(")
                .push_bind(ids.to_vec())
                .push(")");
        }
        q.push(" ORDER BY issue_date, code");
        let rows: Vec<(Uuid, Option<String>, Option<String>)> =
            q.build_query_as().fetch_all(&mut **self).await?;
        let found = rows.iter().map(|r| r.0).collect();
        let mut sums = Vec::new();
        for currency in rows
            .iter()
            .map(|r| r.1.clone())
            .collect::<std::collections::BTreeSet<_>>()
        {
            let in_currency: Vec<Uuid> = rows
                .iter()
                .filter(|r| r.1 == currency)
                .map(|r| r.0)
                .collect();
            let total: String = sqlx::query_scalar(&format!(
                "SELECT COALESCE(sum({SIGNED_TOTAL}), 0)::text FROM arconte_documents \
                 WHERE id = ANY($1)"
            ))
            .bind(&in_currency)
            .fetch_one(&mut **self)
            .await?;
            sums.push((currency, in_currency.len() as i64, total));
        }
        Ok((found, sums))
    }

    /// Runs flexible SQL aggregations over `arconte_documents` (and `arconte_document_lines` for
    /// [`ArconteAnalyzeGroup::Item`]) inside the caller's [`TenantTx`] with PostgreSQL RLS.
    pub async fn arconte_analyze(
        &mut self,
        f: &ArconteAnalyzeFilter,
    ) -> Result<ArconteAnalyzeReport, StoreError> {
        let mut count_q = QueryBuilder::new("SELECT count(*) FROM arconte_documents d");
        push_analyze_filters(&mut count_q, f);
        let total_documents: i64 = count_q.build_query_scalar().fetch_one(&mut **self).await?;

        let mut totals_q = QueryBuilder::new(format!(
            "SELECT {CURRENCY_KEY} AS currency, \
                    count(*) AS documents, \
                    round(COALESCE(sum({SIGNED_TOTAL}), 0), 2)::text AS total \
             FROM arconte_documents d"
        ));
        push_analyze_filters(&mut totals_q, f);
        totals_q.push(format!(" GROUP BY 1 ORDER BY {CURRENCY_ORDER}"));
        let totals_by_currency: Vec<(String, i64, String)> =
            totals_q.build_query_as().fetch_all(&mut **self).await?;

        let rows: Vec<ArconteAnalyzeRow> = if f.group_by == ArconteAnalyzeGroup::Item {
            let mut q = QueryBuilder::new(format!(
                "SELECT btrim(l.description) AS bucket, \
                        {CURRENCY_KEY} AS currency, \
                        count(DISTINCT d.id) AS documents, \
                        round(COALESCE(sum({SIGNED_LINE_AMOUNT}), 0), 2)::text AS total, \
                        round(COALESCE(avg(l.unit_price), 0), 2)::text AS average, \
                        round(COALESCE(sum({SIGNED_QUANTITY}), 0), 2)::text AS quantity \
                 FROM arconte_document_lines l \
                 JOIN arconte_documents d ON d.id = l.document_id AND d.tenant_id = l.tenant_id"
            ));
            push_analyze_filters(&mut q, f);
            q.push(" AND NULLIF(btrim(l.description), '') IS NOT NULL")
                .push(format!(
                    " GROUP BY 1, 2 ORDER BY COALESCE(sum({SIGNED_LINE_AMOUNT}), 0) DESC, 1, 2 LIMIT "
                ))
                .push_bind(f.limit);
            q.build_query_as().fetch_all(&mut **self).await?
        } else {
            let bucket_expr = match f.group_by {
                ArconteAnalyzeGroup::Supplier => {
                    "COALESCE(NULLIF(btrim(d.supplier_name), ''), 'Sin proveedor')".to_string()
                }
                ArconteAnalyzeGroup::Month => format!(
                    "to_char(date_trunc('month', COALESCE(d.issue_date::timestamp, d.created_at AT TIME ZONE '{ARCONTE_BUSINESS_TIMEZONE}')), 'YYYY-MM')"
                ),
                ArconteAnalyzeGroup::Day => format!(
                    "to_char(COALESCE(d.issue_date, (d.created_at AT TIME ZONE '{ARCONTE_BUSINESS_TIMEZONE}')::date), 'YYYY-MM-DD')"
                ),
                ArconteAnalyzeGroup::Status => "d.status".to_string(),
                ArconteAnalyzeGroup::DocumentType => {
                    "COALESCE(NULLIF(btrim(d.document_type), ''), 'Sin tipo')".to_string()
                }
                ArconteAnalyzeGroup::Currency => CURRENCY_KEY.to_string(),
                ArconteAnalyzeGroup::Item => unreachable!(),
            };
            let order_by = match f.group_by {
                ArconteAnalyzeGroup::Month | ArconteAnalyzeGroup::Day => "1 ASC, 2 ASC",
                ArconteAnalyzeGroup::Status => "count(*) DESC, 1, 2",
                _ => &format!("COALESCE(sum({SIGNED_TOTAL}), 0) DESC, 1, 2"),
            };
            let mut q = QueryBuilder::new(format!(
                "SELECT {bucket_expr} AS bucket, \
                        {CURRENCY_KEY} AS currency, \
                        count(*) AS documents, \
                        round(COALESCE(sum({SIGNED_TOTAL}), 0), 2)::text AS total, \
                        round(COALESCE(avg({SIGNED_TOTAL}), 0), 2)::text AS average, \
                        NULL::text AS quantity \
                 FROM arconte_documents d"
            ));
            push_analyze_filters(&mut q, f);
            q.push(format!(" GROUP BY 1, 2 ORDER BY {order_by} LIMIT "))
                .push_bind(f.limit);
            q.build_query_as().fetch_all(&mut **self).await?
        };

        Ok(ArconteAnalyzeReport {
            rows,
            total_documents,
            totals_by_currency,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::like_pattern;

    #[test]
    fn a_search_is_taken_literally_inside_a_like() {
        assert_eq!(like_pattern("acme"), "%acme%");
        assert_eq!(like_pattern("100%_x\\"), "%100\\%\\_x\\\\%");
    }
}

#[cfg(test)]
mod insights_tests {
    use super::*;

    #[test]
    fn the_series_bucket_follows_the_granularity() {
        assert_eq!(series_bucket(false), "day");
        assert_eq!(series_bucket(true), "week");
    }

    #[test]
    fn the_business_timezone_is_a_named_iana_zone() {
        assert_eq!(ARCONTE_BUSINESS_TIMEZONE, "America/Argentina/Buenos_Aires");
    }
}
