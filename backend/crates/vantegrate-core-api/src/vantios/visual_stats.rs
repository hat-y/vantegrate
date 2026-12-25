//! Safe declarative visual statistics (`ui.render_stats`, `POST /visual-stats/query`) and
//! extensible saved artifacts library (`/api/v1/ai/saved/*`, migration 0074).
//!
//! Security & math contract:
//! - The LLM NEVER supplies numeric chart values or HTML/JS. It only chooses a declarative query
//!   (`source`, `group_by`, period/filters, optional `title`/`chart_type`).
//! - All metrics, KPIs, series, shares and `sample_warning` are computed here in Rust from exact
//!   parameterized SQL results under PostgreSQL RLS using `i128` integer cents (never floats).

use std::collections::BTreeMap;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use chrono::{Datelike, NaiveDate, Utc, Weekday};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_store::arconte_documents::{
    ArconteAnalyzeFilter, ArconteAnalyzeGroup, ArconteAnalyzeStatus,
};
use vantegrate_core_store::sellium_panel::SalesGroup;
use vantegrate_core_store::vantios_saved::{AiSavedArtifact, NewAiSavedArtifact};
use vantegrate_core_types::arconte_documents::COUNTED_STATUSES;
use vantegrate_core_types::grants::{Action, ResourceType};
use vantegrate_core_types::modules::{ARCONTE, SELLIUM_ORDERS};
use vantegrate_core_types::vantios::{
    TOOL_ARCONTE_READ, TOOL_SELLIUM_READ, TOOL_VISUAL_STATS, VantiosRefreshArtifactRequest,
    VantiosSampleWarningDto, VantiosSaveArtifactRequest, VantiosSavedArtifactDto,
    VantiosSavedArtifactKind, VantiosSavedArtifactListDto, VantiosVisualBreakdownRowDto,
    VantiosVisualKpiDto, VantiosVisualQuerySpecDto, VantiosVisualReportDto, VantiosVisualSeriesDto,
    VantiosVisualStatsQueryRequest,
};

use super::VantiosUser;
use super::tools::{Failed, require_arconte};
use crate::app::AppState;
use crate::arconte_documents::{Cap, INSIGHT_PERIODS, readable_all};
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

/// Minimum sample size below which averages/shares are flagged as low-sample.
pub const MIN_RECOMMENDED_SAMPLE: i64 = 15;
const MAX_SAVED_LIST: i64 = 100;
const MAX_TITLE_CHARS: usize = 160;
const MAX_CANVAS_EXCERPT_CHARS: usize = 2_000;

/// Computes a deterministic caveat when a breakdown rests on fewer than
/// [`MIN_RECOMMENDED_SAMPLE`] documents/orders. Returns `None` when `doc_count == 0` or solid.
pub(super) fn compute_sample_warning(
    doc_count: i64,
    source: &str,
    current_days: Option<i32>,
    current_months: Option<i32>,
) -> Option<VantiosSampleWarningDto> {
    if doc_count <= 0 || doc_count >= MIN_RECOMMENDED_SAMPLE {
        return None;
    }
    let (suggested_period, widen_hint) = match source {
        "arconte" => {
            let d = current_days.unwrap_or(90);
            if d < 90 {
                (
                    Some("90d".to_string()),
                    " Conviene ampliar a 90 días o más para estabilizar el análisis.",
                )
            } else if d < 365 {
                (
                    Some("365d".to_string()),
                    " Conviene ampliar a 365 días para estabilizar el análisis.",
                )
            } else {
                (None, " Los promedios y porcentajes son orientativos.")
            }
        }
        "sellium" => {
            let m = current_months.unwrap_or(6);
            if m < 6 {
                (
                    Some("6m".to_string()),
                    " Conviene ampliar a 6 meses o más para estabilizar la tendencia.",
                )
            } else if m < 12 {
                (
                    Some("12m".to_string()),
                    " Conviene ampliar a 12 meses para estabilizar la tendencia.",
                )
            } else {
                (None, " Los promedios y porcentajes son orientativos.")
            }
        }
        _ => (None, " Los promedios y porcentajes son orientativos."),
    };
    let noun = if source == "sellium" {
        if doc_count == 1 { "pedido" } else { "pedidos" }
    } else if doc_count == 1 {
        "comprobante"
    } else {
        "comprobantes"
    };
    Some(VantiosSampleWarningDto {
        low_sample: true,
        document_count: i32::try_from(doc_count).unwrap_or(i32::MAX),
        recommended_min_documents: i32::try_from(MIN_RECOMMENDED_SAMPLE).unwrap_or(15),
        suggested_period,
        message: format!(
            "Con apenas {doc_count} {noun} en este período, un solo movimiento cambia mucho los porcentajes y el ticket promedio.{widen_hint}"
        ),
    })
}

/// Parses an exact decimal string into integer cents (`1` unit = `100` cents), rounding half-away
/// from zero at the 3rd decimal digit if any.
pub(super) fn parse_cents(raw: &str) -> i128 {
    let s = raw.trim();
    if s.is_empty() {
        return 0;
    }
    let (neg, rest) = if let Some(stripped) = s.strip_prefix('-') {
        (true, stripped)
    } else if let Some(stripped) = s.strip_prefix('+') {
        (false, stripped)
    } else {
        (false, s)
    };
    let mut parts = rest.splitn(2, '.');
    let whole_str = parts.next().unwrap_or("0");
    let frac_str = parts.next().unwrap_or("");
    let whole: i128 = whole_str.parse().unwrap_or(0);
    let bytes = frac_str.as_bytes();
    let d1 = bytes
        .first()
        .and_then(|b| char::from(*b).to_digit(10))
        .unwrap_or(0) as i128;
    let d2 = bytes
        .get(1)
        .and_then(|b| char::from(*b).to_digit(10))
        .unwrap_or(0) as i128;
    let d3 = bytes
        .get(2)
        .and_then(|b| char::from(*b).to_digit(10))
        .unwrap_or(0) as i128;
    let mut cents = whole.saturating_mul(100) + d1 * 10 + d2;
    if d3 >= 5 {
        cents += 1;
    }
    if neg { -cents } else { cents }
}

/// Formats integer cents as a plain dot-decimal string (`12345` -> `"123.45"`).
pub(super) fn cents_to_decimal(cents: i128) -> String {
    let sign = if cents < 0 { "-" } else { "" };
    let abs = cents.unsigned_abs();
    format!("{sign}{}.{:02}", abs / 100, abs % 100)
}

/// Formats integer cents with Argentine thousands separators (`"."`) and `,` decimals when non-zero.
pub(super) fn format_money_es(cents: i128, currency: &str) -> String {
    let sign = if cents < 0 { "-" } else { "" };
    let abs = cents.unsigned_abs();
    let whole = abs / 100;
    let rem = abs % 100;
    let whole_digits = whole.to_string();
    let mut grouped = String::with_capacity(whole_digits.len() + whole_digits.len() / 3);
    for (idx, ch) in whole_digits.chars().rev().enumerate() {
        if idx > 0 && idx % 3 == 0 {
            grouped.push('.');
        }
        grouped.push(ch);
    }
    let grouped: String = grouped.chars().rev().collect();
    let prefix = match currency {
        "ARS" | "$" => "$ ",
        other => {
            return if rem == 0 {
                format!("{sign}{other} {grouped}")
            } else {
                format!("{sign}{other} {grouped},{rem:02}")
            };
        }
    };
    if rem == 0 {
        format!("{sign}{prefix}{grouped}")
    } else {
        format!("{sign}{prefix}{grouped},{rem:02}")
    }
}

/// Computes `(part_cents / total_cents) * 100` with 1 decimal place as `"61.2"`.
pub(super) fn share_percent_str(part_cents: i128, total_cents: i128) -> String {
    if total_cents <= 0 || part_cents <= 0 {
        return "0.0".to_string();
    }
    // (part * 1000 + total / 2) / total gives tenths of a percent.
    let tenths = part_cents
        .saturating_mul(1_000)
        .saturating_add(total_cents / 2)
        / total_cents;
    format!("{}.{}", tenths / 10, tenths % 10)
}

/// What the shares of a breakdown are of: `total`, or with rows that subtract (credit notes) the
/// money moved, so that no share passes 100 %.
fn share_base_cents(total: i128, rows: &[i128]) -> i128 {
    if rows.iter().any(|cents| *cents < 0) {
        total.max(rows.iter().map(|cents| cents.abs()).sum())
    } else {
        total
    }
}

fn short_month_name_es(month: u32) -> &'static str {
    match month {
        1 => "Ene",
        2 => "Feb",
        3 => "Mar",
        4 => "Abr",
        5 => "May",
        6 => "Jun",
        7 => "Jul",
        8 => "Ago",
        9 => "Sep",
        10 => "Oct",
        11 => "Nov",
        12 => "Dic",
        _ => "",
    }
}

fn short_month_label(ym: &str, include_year: bool) -> String {
    let Some((y, m)) = ym.split_once('-') else {
        return ym.to_string();
    };
    let mon = m
        .parse::<u32>()
        .ok()
        .map(short_month_name_es)
        .filter(|s| !s.is_empty())
        .unwrap_or(m);
    if include_year && y.len() == 4 {
        format!("{mon} {}", &y[2..])
    } else {
        mon.to_string()
    }
}

pub(super) fn use_daily_granularity(from: Option<NaiveDate>, to: Option<NaiveDate>) -> bool {
    matches!((from, to), (Some(a), Some(b)) if (b - a).num_days() <= 31)
}

pub(super) fn format_day_label_es(iso: &str) -> String {
    let Ok(date) = NaiveDate::parse_from_str(iso.trim(), "%Y-%m-%d") else {
        return iso.to_string();
    };
    let wd = match date.weekday() {
        Weekday::Mon => "Lun",
        Weekday::Tue => "Mar",
        Weekday::Wed => "Mié",
        Weekday::Thu => "Jue",
        Weekday::Fri => "Vie",
        Weekday::Sat => "Sáb",
        Weekday::Sun => "Dom",
    };
    format!("{wd} {}", date.day())
}

pub(super) fn format_date_range_es(from: Option<NaiveDate>, to: Option<NaiveDate>) -> String {
    let fmt_d = |d: NaiveDate, with_year: bool| -> String {
        let mon = short_month_name_es(d.month()).to_lowercase();
        if with_year {
            format!("{} {mon} {}", d.day(), d.year())
        } else {
            format!("{} {mon}", d.day())
        }
    };
    match (from, to) {
        (Some(a), Some(b)) => {
            let diff_year = a.year() != b.year();
            format!("{} a {}", fmt_d(a, diff_year), fmt_d(b, diff_year))
        }
        (Some(a), None) => format!("Desde {}", fmt_d(a, true)),
        (None, Some(b)) => format!("Hasta {}", fmt_d(b, true)),
        (None, None) => "Período personalizado".to_string(),
    }
}

/// Maps raw internal database enum keys to natural Spanish labels for charts and tables.
pub(super) fn translate_bucket(source: &str, group_by: &str, raw: &str) -> String {
    let trimmed = raw.trim();
    if source == "arconte" && group_by == "status" {
        return match trimmed {
            "approved" => "Aprobado",
            "review" => "En revisión",
            "validated" => "Validado",
            "exported" => "Exportado",
            "processing" => "Procesando",
            "error" => "Con error",
            other => other,
        }
        .to_string();
    }
    if source == "arconte" && group_by == "document_type" {
        return match trimmed.to_ascii_lowercase().as_str() {
            "invoice" | "factura" => "Factura",
            "credit_note" | "nota_credito" | "nota de credito" | "nota de crédito" => {
                "Nota de crédito"
            }
            "debit_note" | "nota_debito" | "nota de debito" | "nota de débito" => "Nota de débito",
            "receipt" | "recibo" => "Recibo",
            "remito" => "Remito",
            _ => trimmed,
        }
        .to_string();
    }
    if source == "sellium" && group_by == "status" {
        return match trimmed.to_ascii_lowercase().as_str() {
            "borrador" | "draft" => "Borrador",
            "confirmado" | "confirmed" => "Confirmado",
            "en_preparacion" | "en preparacion" | "en preparación" | "preparing" => {
                "En preparación"
            }
            "enviado" | "shipped" => "Enviado",
            "entregado" | "delivered" => "Entregado",
            "cancelado" | "cancelled" | "canceled" => "Cancelado",
            "pendiente" | "pending" => "Pendiente",
            "pagado" | "paid" => "Pagado",
            _ => trimmed,
        }
        .to_string();
    }
    trimmed.to_string()
}

fn default_chart_type(view_mode: &str, group_by: &str) -> String {
    if view_mode == "single_chart" {
        match group_by {
            "status" | "document_type" | "currency" => "donut".to_string(),
            "month" | "day" => "line".to_string(),
            _ => "bar".to_string(),
        }
    } else {
        "bar_line".to_string()
    }
}

/// Validates and parses tool arguments from `ui.render_stats` into a clean query spec + title.
pub(super) fn parse_tool_spec(
    args: &Value,
) -> Result<(VantiosVisualQuerySpecDto, Option<String>), Failed> {
    let source = args
        .get("source")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| matches!(*s, "arconte" | "sellium"))
        .ok_or_else(|| Failed::new("Indicá source como arconte o sellium."))?
        .to_string();
    let default_group = if source == "arconte" {
        "supplier"
    } else {
        "customer"
    };
    let group_by = args
        .get("group_by")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default_group)
        .to_string();
    let days = args
        .get("days")
        .and_then(Value::as_i64)
        .map(|n| i32::try_from(n).unwrap_or(90));
    let months = args
        .get("months")
        .and_then(Value::as_i64)
        .map(|n| i32::try_from(n).unwrap_or(6));
    let from = args
        .get("from")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let to = args
        .get("to")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let status = args
        .get("status")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let supplier = args
        .get("supplier")
        .and_then(Value::as_str)
        .map(|s| s.trim().chars().take(120).collect::<String>())
        .filter(|s| !s.is_empty());
    let currency = args
        .get("currency")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty());
    let chart_type = args
        .get("chart_type")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| matches!(s.as_str(), "bar_line" | "bar" | "donut" | "line"));
    let view_mode = args
        .get("view_mode")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| matches!(s.as_str(), "single_chart" | "full_report"));
    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .map(|n| i32::try_from(n.clamp(1, 50)).unwrap_or(20));
    let title = args
        .get("title")
        .and_then(Value::as_str)
        .map(|s| s.trim().chars().take(MAX_TITLE_CHARS).collect::<String>())
        .filter(|s| !s.is_empty());

    Ok((
        VantiosVisualQuerySpecDto {
            source,
            group_by,
            days,
            months,
            from,
            to,
            status,
            supplier,
            currency,
            chart_type,
            view_mode,
            limit,
        },
        title,
    ))
}

fn require_visual_stats_grant(principal: &Principal) -> Result<(), Failed> {
    principal
        .require(ResourceType::Tool, TOOL_VISUAL_STATS, Action::Execute)
        .map_err(Failed::from)
}

/// Executes the parameterized SQL query described by `spec` under the caller's permissions and
/// PostgreSQL RLS, returning a complete ECharts-ready report with 0 LLM math.
pub(super) async fn build_visual_report(
    state: &AppState,
    principal: &Principal,
    spec: &VantiosVisualQuerySpecDto,
    title_override: Option<&str>,
) -> Result<VantiosVisualReportDto, Failed> {
    require_visual_stats_grant(principal)?;
    match spec.source.as_str() {
        "arconte" => build_arconte_report(state, principal, spec, title_override).await,
        "sellium" => build_sellium_report(state, principal, spec, title_override).await,
        _ => Err(Failed::new(
            "La fuente del reporte debe ser arconte o sellium.",
        )),
    }
}

/// The Arconte document fields a report of this spec reads (amounts, dates, its grouping field and
/// what it filters by); the same list gates building it and opening a saved snapshot of it.
fn arconte_report_fields(spec: &VantiosVisualQuerySpecDto) -> Vec<&'static str> {
    let mut needed = vec!["totalAmount", "currency", "issueDate"];
    match spec.group_by.as_str() {
        "supplier" | "month" | "day" => needed.push("supplierName"),
        "document_type" => needed.push("documentType"),
        "item" => needed.push("lines"),
        _ => {}
    }
    if spec.supplier.is_some() {
        needed.extend(["supplierName", "supplierTaxId"]);
    }
    needed
}

async fn build_arconte_report(
    state: &AppState,
    principal: &Principal,
    spec: &VantiosVisualQuerySpecDto,
    title_override: Option<&str>,
) -> Result<VantiosVisualReportDto, Failed> {
    if !principal.modules.iter().any(|m| m == ARCONTE) {
        return Err(Failed::new("No tenés acceso a Arconte."));
    }
    let visible = principal
        .capabilities
        .allows(ResourceType::App, "arconte", Action::Visible)
        && !principal
            .capabilities
            .allows(ResourceType::App, "arconte", Action::Hidden);
    if !visible {
        return Err(Failed::new("No tenés acceso a Arconte."));
    }
    principal
        .require(ResourceType::Tool, TOOL_ARCONTE_READ, Action::Execute)
        .map_err(Failed::from)?;
    require_arconte(principal, Cap::Read).map_err(Failed::from)?;

    let (group_by, breakdown_label, default_title) = match spec.group_by.as_str() {
        "supplier" => (
            ArconteAnalyzeGroup::Supplier,
            "Proveedor",
            "Compras por mes y top proveedores",
        ),
        "status" => (
            ArconteAnalyzeGroup::Status,
            "Estado",
            "Documentos de Arconte por estado",
        ),
        "document_type" => (
            ArconteAnalyzeGroup::DocumentType,
            "Tipo de comprobante",
            "Documentos por tipo de comprobante",
        ),
        "currency" => (
            ArconteAnalyzeGroup::Currency,
            "Moneda",
            "Documentos por moneda",
        ),
        "item" => (
            ArconteAnalyzeGroup::Item,
            "Ítem",
            "Principales ítems comprados",
        ),
        "month" => (
            ArconteAnalyzeGroup::Supplier,
            "Proveedor",
            "Evolución mensual de compras",
        ),
        "day" => (
            ArconteAnalyzeGroup::Supplier,
            "Proveedor",
            "Evolución diaria de compras",
        ),
        _ => {
            return Err(Failed::new(
                "Agrupá por supplier, month, day, status, document_type, currency o item.",
            ));
        }
    };

    // Field-level security: the report sums the total in its currency over time and groups by one
    // field, so it needs `:read` on every one of them (and on what it filters by). It never
    // answers with part of the data.
    if !readable_all(principal, &arconte_report_fields(spec)) {
        return Err(Failed::new(
            "No tenés permiso para leer algunos campos que ese reporte necesita.",
        ));
    }

    let view_mode = match spec.view_mode.as_deref() {
        None => "full_report".to_string(),
        Some("single_chart") => "single_chart".to_string(),
        Some("full_report") => "full_report".to_string(),
        Some(_) => {
            return Err(Failed::new(
                "El modo de vista debe ser single_chart o full_report.",
            ));
        }
    };
    let chart_type = match spec.chart_type.as_deref() {
        None => default_chart_type(&view_mode, spec.group_by.as_str()),
        Some(ct @ ("bar_line" | "bar" | "donut" | "line")) => ct.to_string(),
        Some(_) => {
            return Err(Failed::new(
                "El tipo de gráfico debe ser bar_line, bar, donut o line.",
            ));
        }
    };

    let days_val = spec
        .days
        .filter(|d| INSIGHT_PERIODS.contains(&i64::from(*d)));
    if spec.days.is_some() && days_val.is_none() {
        return Err(Failed::new("El período en días debe ser 30, 60, 90 o 365."));
    }
    let from = spec
        .from
        .as_deref()
        .map(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d"))
        .transpose()
        .map_err(|_| Failed::new("La fecha from debe ser AAAA-MM-DD."))?;
    let to = spec
        .to
        .as_deref()
        .map(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d"))
        .transpose()
        .map_err(|_| Failed::new("La fecha to debe ser AAAA-MM-DD."))?;
    if days_val.is_some() && (from.is_some() || to.is_some()) {
        return Err(Failed::new("Usá days o from/to, no los dos."));
    }
    if let (Some(a), Some(b)) = (from, to)
        && a > b
    {
        return Err(Failed::new("La fecha from no puede ser posterior a to."));
    }

    let status = match spec.status.as_deref() {
        None if spec.group_by == "status" => ArconteAnalyzeStatus::All,
        None | Some("approved_or_exported") => ArconteAnalyzeStatus::ApprovedOrExported,
        Some("all") => ArconteAnalyzeStatus::All,
        Some(s) if COUNTED_STATUSES.contains(&s) => ArconteAnalyzeStatus::Exact(s.to_string()),
        Some(_) => return Err(Failed::new("Estado de documento inválido.")),
    };
    let currency_filter = spec
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| (2..=10).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric()))
        .map(str::to_uppercase);
    let limit = i64::from(spec.limit.unwrap_or(20).clamp(1, 50));

    let mut tx = begin(state, &principal.tenant)
        .await
        .map_err(Failed::from)?;
    let (since, effective_days, period_label) = if from.is_none() && to.is_none() {
        let period_days = days_val.unwrap_or(90);
        let (since, _, _) = tx
            .arconte_insight_period(i64::from(period_days))
            .await
            .map_err(|e| Failed::from(ApiError::internal(&e)))?;
        (
            Some(since),
            Some(period_days),
            format!("Últimos {period_days} días"),
        )
    } else {
        let label = format_date_range_es(from, to);
        (None, None, label)
    };

    let daily = use_daily_granularity(from, to) || spec.group_by == "day";
    let series_group = if daily {
        ArconteAnalyzeGroup::Day
    } else {
        ArconteAnalyzeGroup::Month
    };

    let filter_base = ArconteAnalyzeFilter {
        group_by,
        since,
        from,
        to,
        status: status.clone(),
        supplier: spec.supplier.clone(),
        currency: currency_filter.clone(),
        limit,
    };
    let breakdown_report = tx
        .arconte_analyze(&filter_base)
        .await
        .map_err(|e| Failed::from(ApiError::internal(&e)))?;

    let month_report = tx
        .arconte_analyze(&ArconteAnalyzeFilter {
            group_by: series_group,
            since,
            from,
            to,
            status,
            supplier: spec.supplier.clone(),
            currency: currency_filter.clone(),
            limit: if daily { 35 } else { 24 },
        })
        .await
        .map_err(|e| Failed::from(ApiError::internal(&e)))?;

    // Choose the main currency (explicitly filtered, or highest document count / ARS).
    let primary_currency = currency_filter
        .clone()
        .or_else(|| {
            breakdown_report
                .totals_by_currency
                .first()
                .map(|(c, _, _)| c.clone())
        })
        .unwrap_or_else(|| "ARS".to_string());

    let (currency_docs, total_cents) = breakdown_report
        .totals_by_currency
        .iter()
        .find(|(c, _, _)| c == &primary_currency)
        .map(|(_, docs, total)| (*docs, parse_cents(total)))
        .unwrap_or((breakdown_report.total_documents, 0));

    let avg_cents = if currency_docs > 0 {
        total_cents / i128::from(currency_docs)
    } else {
        0
    };

    let breakdown_rows: Vec<_> = breakdown_report
        .rows
        .iter()
        .filter(|r| r.currency == primary_currency || spec.group_by == "currency")
        .collect();
    let row_cents: Vec<i128> = breakdown_rows
        .iter()
        .map(|r| parse_cents(&r.total))
        .collect();
    let breakdown_total_cents = share_base_cents(
        if spec.group_by == "currency" || spec.group_by == "item" {
            row_cents.iter().sum()
        } else {
            total_cents
        },
        &row_cents,
    );

    // Rows that subtract are no part of what the main ones add up to.
    let top3_cents: i128 = row_cents.iter().take(3).filter(|cents| **cents > 0).sum();
    let top_share = share_percent_str(top3_cents, breakdown_total_cents.max(total_cents));
    let top_name = breakdown_rows
        .first()
        .map(|r| translate_bucket("arconte", &spec.group_by, &r.bucket))
        .unwrap_or_else(|| "Sin datos".to_string());

    let total_docs_i64 = breakdown_report.total_documents;
    let doc_count_i32 = i32::try_from(total_docs_i64).unwrap_or(i32::MAX);
    let sample_warning = compute_sample_warning(total_docs_i64, "arconte", effective_days, None);

    let kpis = vec![
        VantiosVisualKpiDto {
            label: "Total período".into(),
            value: format_money_es(total_cents, &primary_currency),
            detail: Some(primary_currency.clone()),
            tone: Some("ok".into()),
        },
        VantiosVisualKpiDto {
            label: "Documentos".into(),
            value: format!("{total_docs_i64} docs"),
            detail: Some(if sample_warning.is_some() {
                "Muestra chica".into()
            } else {
                "Muestra sólida".into()
            }),
            tone: Some(if sample_warning.is_some() {
                "warn".into()
            } else {
                "ok".into()
            }),
        },
        VantiosVisualKpiDto {
            label: "Ticket promedio".into(),
            value: format_money_es(avg_cents, &primary_currency),
            detail: Some("Por comprobante".into()),
            tone: Some(if sample_warning.is_some() {
                "warn".into()
            } else {
                "ok".into()
            }),
        },
        VantiosVisualKpiDto {
            label: if breakdown_rows.len() >= 3 {
                "Top 3".into()
            } else {
                "Principal".into()
            },
            value: format!("{} %", top_share.replace('.', ",")),
            detail: Some(top_name),
            tone: Some("warn".into()),
        },
    ];

    let month_rows: Vec<_> = month_report
        .rows
        .iter()
        .filter(|r| r.currency == primary_currency)
        .collect();
    let include_year = month_rows
        .iter()
        .filter_map(|r| r.bucket.split('-').next())
        .collect::<std::collections::BTreeSet<_>>()
        .len()
        > 1;
    let labels: Vec<String> = if daily {
        month_rows
            .iter()
            .map(|r| format_day_label_es(&r.bucket))
            .collect()
    } else {
        month_rows
            .iter()
            .map(|r| short_month_label(&r.bucket, include_year))
            .collect()
    };
    let totals_vals: Vec<String> = month_rows
        .iter()
        .map(|r| cents_to_decimal(parse_cents(&r.total)))
        .collect();
    let avg_vals: Vec<String> = month_rows
        .iter()
        .map(|r| cents_to_decimal(parse_cents(&r.average)))
        .collect();

    let primary_series = if chart_type == "line" && view_mode == "single_chart" {
        vec![VantiosVisualSeriesDto {
            name: format!("Total {primary_currency}"),
            kind: "line".into(),
            labels,
            values: totals_vals,
        }]
    } else {
        vec![
            VantiosVisualSeriesDto {
                name: format!("Total {primary_currency}"),
                kind: if chart_type == "line" { "line" } else { "bar" }.into(),
                labels: labels.clone(),
                values: totals_vals,
            },
            VantiosVisualSeriesDto {
                name: "Ticket prom.".into(),
                kind: "line".into(),
                labels,
                values: avg_vals,
            },
        ]
    };

    let breakdown: Vec<VantiosVisualBreakdownRowDto> = breakdown_rows
        .into_iter()
        .map(|r| {
            let row_cents = parse_cents(&r.total);
            VantiosVisualBreakdownRowDto {
                name: translate_bucket("arconte", &spec.group_by, &r.bucket),
                count: i32::try_from(r.documents).unwrap_or(i32::MAX),
                share_percent: share_percent_str(row_cents, breakdown_total_cents),
                average: cents_to_decimal(parse_cents(&r.average)),
                total: cents_to_decimal(row_cents),
                quantity: r.quantity.clone(),
            }
        })
        .collect();

    let mut refresh_query = spec.clone();
    refresh_query.days = effective_days;
    refresh_query.chart_type = Some(chart_type.clone());
    refresh_query.view_mode = Some(view_mode.clone());
    refresh_query.limit = Some(limit as i32);

    Ok(VantiosVisualReportDto {
        id: Uuid::now_v7().to_string(),
        app_slug: "arconte".into(),
        title: title_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_title)
            .chars()
            .take(MAX_TITLE_CHARS)
            .collect(),
        period_label,
        currency: primary_currency,
        document_count: doc_count_i32,
        chart_type,
        view_mode: Some(view_mode),
        sample_warning,
        kpis,
        primary_series,
        breakdown_label: breakdown_label.into(),
        breakdown,
        refresh_query,
        generated_at: Utc::now().to_rfc3339(),
    })
}

struct SelliumRawRow {
    bucket: String,
    currency: Option<String>,
    orders: i64,
    total: String,
    quantity: Option<String>,
}

async fn build_sellium_report(
    state: &AppState,
    principal: &Principal,
    spec: &VantiosVisualQuerySpecDto,
    title_override: Option<&str>,
) -> Result<VantiosVisualReportDto, Failed> {
    if !principal.modules.iter().any(|m| m == SELLIUM_ORDERS) {
        return Err(Failed::new("No tenés acceso a Sellium."));
    }
    principal
        .require(ResourceType::Tool, TOOL_SELLIUM_READ, Action::Execute)
        .map_err(Failed::from)?;

    let from = spec
        .from
        .as_deref()
        .map(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d"))
        .transpose()
        .map_err(|_| Failed::new("La fecha from debe ser AAAA-MM-DD."))?;
    let to = spec
        .to
        .as_deref()
        .map(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d"))
        .transpose()
        .map_err(|_| Failed::new("La fecha to debe ser AAAA-MM-DD."))?;
    if spec.months.is_some() && (from.is_some() || to.is_some()) {
        return Err(Failed::new("Usá months o from/to, no los dos."));
    }
    if let (Some(a), Some(b)) = (from, to)
        && a > b
    {
        return Err(Failed::new("La fecha from no puede ser posterior a to."));
    }

    let requested_group = spec.group_by.as_str();
    let effective_group = match requested_group {
        "customer" | "product" | "status" | "month" | "day" => requested_group,
        _ => {
            return Err(Failed::new(
                "Agrupá por customer, product, status, month o day.",
            ));
        }
    };
    let view_mode = match spec.view_mode.as_deref() {
        None => "full_report".to_string(),
        Some("single_chart") => "single_chart".to_string(),
        Some("full_report") => "full_report".to_string(),
        Some(_) => {
            return Err(Failed::new(
                "El modo de vista debe ser single_chart o full_report.",
            ));
        }
    };
    let chart_type = match spec.chart_type.as_deref() {
        None => default_chart_type(&view_mode, effective_group),
        Some(ct @ ("bar_line" | "bar" | "donut" | "line")) => ct.to_string(),
        Some(_) => {
            return Err(Failed::new(
                "El tipo de gráfico debe ser bar_line, bar, donut o line.",
            ));
        }
    };

    let use_range = from.is_some() || to.is_some();
    let months_opt = if use_range {
        None
    } else {
        Some(spec.months.unwrap_or(6).clamp(1, 12))
    };
    let months_val = months_opt.unwrap_or(6);
    let daily = use_daily_granularity(from, to) || effective_group == "day";
    let time_group = if daily {
        SalesGroup::Day
    } else {
        SalesGroup::Month
    };

    let limit = i64::from(spec.limit.unwrap_or(20).clamp(1, 50));
    let mut tx = begin(state, &principal.tenant)
        .await
        .map_err(Failed::from)?;
    let (order_object, order_visibility) =
        crate::sellium_panel::readable(&mut tx, principal, "Order")
            .await
            .map_err(Failed::from)?
            .ok_or_else(|| Failed::new("No tenés acceso a pedidos."))?;

    let now = Utc::now();
    let month_rows = if use_range {
        tx.sales_report_range(order_object.id, order_visibility, from, to, time_group)
            .await
    } else {
        tx.sales_report(
            order_object.id,
            order_visibility,
            now,
            months_val,
            time_group,
        )
        .await
    }
    .map_err(|e| Failed::from(ApiError::internal(&e)))?;

    // Resolve breakdown dimension respecting visibility permissions.
    let (breakdown_label, default_title, raw_breakdown, breakdown_group): (
        &str,
        &str,
        Vec<SelliumRawRow>,
        &str,
    ) = match effective_group {
        "customer" | "month" | "day" => {
            if let Some((customer_object, customer_visibility)) =
                crate::sellium_panel::readable(&mut tx, principal, "Customer")
                    .await
                    .map_err(Failed::from)?
            {
                let rows = if use_range {
                    tx.sales_by_customer_range(
                        order_object.id,
                        order_visibility,
                        customer_object.id,
                        customer_visibility,
                        from,
                        to,
                        limit,
                    )
                    .await
                } else {
                    tx.sales_by_customer(
                        order_object.id,
                        order_visibility,
                        customer_object.id,
                        customer_visibility,
                        now,
                        months_val,
                        limit,
                    )
                    .await
                }
                .map_err(|e| Failed::from(ApiError::internal(&e)))?;
                (
                    "Cliente",
                    if daily {
                        "Evolución diaria de ventas"
                    } else {
                        "Ventas mensuales y top clientes"
                    },
                    rows.into_iter()
                        .map(|r| SelliumRawRow {
                            bucket: r.bucket,
                            currency: r.currency,
                            orders: r.orders,
                            total: r.total,
                            quantity: None,
                        })
                        .collect(),
                    "customer",
                )
            } else {
                let rows = if use_range {
                    tx.sales_report_range(
                        order_object.id,
                        order_visibility,
                        from,
                        to,
                        SalesGroup::Status,
                    )
                    .await
                } else {
                    tx.sales_report(
                        order_object.id,
                        order_visibility,
                        now,
                        months_val,
                        SalesGroup::Status,
                    )
                    .await
                }
                .map_err(|e| Failed::from(ApiError::internal(&e)))?;
                (
                    "Estado",
                    if daily {
                        "Evolución diaria de ventas"
                    } else {
                        "Ventas mensuales y por estado"
                    },
                    rows.into_iter()
                        .map(|r| SelliumRawRow {
                            bucket: r.bucket,
                            currency: r.currency,
                            orders: r.orders,
                            total: r.total,
                            quantity: None,
                        })
                        .collect(),
                    "status",
                )
            }
        }
        "product" => {
            let (product_object, product_visibility) =
                crate::sellium_panel::readable(&mut tx, principal, "Product")
                    .await
                    .map_err(Failed::from)?
                    .ok_or_else(|| Failed::new("No tenés permiso para ver productos."))?;
            let rows = if use_range {
                tx.sales_by_product_range(
                    order_object.id,
                    order_visibility,
                    product_object.id,
                    product_visibility,
                    from,
                    to,
                    limit,
                )
                .await
            } else {
                tx.sales_by_product(
                    order_object.id,
                    order_visibility,
                    product_object.id,
                    product_visibility,
                    now,
                    months_val,
                    limit,
                )
                .await
            }
            .map_err(|e| Failed::from(ApiError::internal(&e)))?;
            (
                "Producto",
                "Ventas y top productos",
                rows.into_iter()
                    .map(|r| SelliumRawRow {
                        bucket: r.bucket,
                        currency: r.currency,
                        orders: r.orders,
                        total: r.total,
                        quantity: Some(r.quantity.to_string()),
                    })
                    .collect(),
                "product",
            )
        }
        "status" => {
            let rows = if use_range {
                tx.sales_report_range(
                    order_object.id,
                    order_visibility,
                    from,
                    to,
                    SalesGroup::Status,
                )
                .await
            } else {
                tx.sales_report(
                    order_object.id,
                    order_visibility,
                    now,
                    months_val,
                    SalesGroup::Status,
                )
                .await
            }
            .map_err(|e| Failed::from(ApiError::internal(&e)))?;
            (
                "Estado",
                "Ventas por estado",
                rows.into_iter()
                    .map(|r| SelliumRawRow {
                        bucket: r.bucket,
                        currency: r.currency,
                        orders: r.orders,
                        total: r.total,
                        quantity: None,
                    })
                    .collect(),
                "status",
            )
        }
        _ => unreachable!(),
    };

    // Determine primary currency across sales rows.
    let mut currency_counts: BTreeMap<String, i64> = BTreeMap::new();
    for r in &month_rows {
        let curr = r.currency.clone().unwrap_or_else(|| "ARS".to_string());
        *currency_counts.entry(curr).or_insert(0) += r.orders;
    }
    let primary_currency = spec
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_uppercase)
        .or_else(|| {
            currency_counts
                .into_iter()
                .max_by_key(|(_, cnt)| *cnt)
                .map(|(c, _)| c)
        })
        .unwrap_or_else(|| "ARS".to_string());

    let primary_months: Vec<_> = month_rows
        .iter()
        .filter(|r| r.currency.as_deref().unwrap_or("ARS") == primary_currency)
        .collect();
    let total_orders: i64 = primary_months.iter().map(|r| r.orders).sum();
    let total_cents: i128 = primary_months.iter().map(|r| parse_cents(&r.total)).sum();
    let avg_cents = if total_orders > 0 {
        total_cents / i128::from(total_orders)
    } else {
        0
    };

    let filtered_breakdown: Vec<_> = raw_breakdown
        .into_iter()
        .filter(|r| r.currency.as_deref().unwrap_or("ARS") == primary_currency)
        .collect();
    let bd_total_cents: i128 = filtered_breakdown
        .iter()
        .map(|r| parse_cents(&r.total))
        .sum();
    let denom = if bd_total_cents > 0 {
        bd_total_cents
    } else {
        total_cents
    };

    let top3_cents: i128 = filtered_breakdown
        .iter()
        .take(3)
        .map(|r| parse_cents(&r.total))
        .sum();
    let top_share = share_percent_str(top3_cents, denom);
    let top_name = filtered_breakdown
        .first()
        .map(|r| translate_bucket("sellium", breakdown_group, &r.bucket))
        .unwrap_or_else(|| "Sin datos".to_string());

    let sample_warning = compute_sample_warning(total_orders, "sellium", None, months_opt);
    let kpis = vec![
        VantiosVisualKpiDto {
            label: "Ventas netas".into(),
            value: format_money_es(total_cents, &primary_currency),
            detail: Some(primary_currency.clone()),
            tone: Some("ok".into()),
        },
        VantiosVisualKpiDto {
            label: "Pedidos".into(),
            value: format!("{total_orders} pedidos"),
            detail: Some(if sample_warning.is_some() {
                "Muestra chica".into()
            } else {
                "Sin cancelados".into()
            }),
            tone: Some(if sample_warning.is_some() {
                "warn".into()
            } else {
                "ok".into()
            }),
        },
        VantiosVisualKpiDto {
            label: "Ticket promedio".into(),
            value: format_money_es(avg_cents, &primary_currency),
            detail: Some("Por pedido".into()),
            tone: Some(if sample_warning.is_some() {
                "warn".into()
            } else {
                "ok".into()
            }),
        },
        VantiosVisualKpiDto {
            label: if filtered_breakdown.len() >= 3 {
                "Top 3".into()
            } else {
                "Principal".into()
            },
            value: format!("{} %", top_share.replace('.', ",")),
            detail: Some(top_name),
            tone: Some("warn".into()),
        },
    ];

    let include_year = primary_months
        .iter()
        .filter_map(|r| r.bucket.split('-').next())
        .collect::<std::collections::BTreeSet<_>>()
        .len()
        > 1;
    let labels: Vec<String> = if daily {
        primary_months
            .iter()
            .map(|r| format_day_label_es(&r.bucket))
            .collect()
    } else {
        primary_months
            .iter()
            .map(|r| short_month_label(&r.bucket, include_year))
            .collect()
    };
    let totals_vals: Vec<String> = primary_months
        .iter()
        .map(|r| cents_to_decimal(parse_cents(&r.total)))
        .collect();
    let avg_vals: Vec<String> = primary_months
        .iter()
        .map(|r| {
            let c = parse_cents(&r.total);
            let a = if r.orders > 0 {
                c / i128::from(r.orders)
            } else {
                0
            };
            cents_to_decimal(a)
        })
        .collect();

    let primary_series = if chart_type == "line" && view_mode == "single_chart" {
        vec![VantiosVisualSeriesDto {
            name: format!("Ventas {primary_currency}"),
            kind: "line".into(),
            labels,
            values: totals_vals,
        }]
    } else {
        vec![
            VantiosVisualSeriesDto {
                name: format!("Ventas {primary_currency}"),
                kind: if chart_type == "line" { "line" } else { "bar" }.into(),
                labels: labels.clone(),
                values: totals_vals,
            },
            VantiosVisualSeriesDto {
                name: "Ticket prom.".into(),
                kind: "line".into(),
                labels,
                values: avg_vals,
            },
        ]
    };

    let breakdown: Vec<VantiosVisualBreakdownRowDto> = filtered_breakdown
        .into_iter()
        .map(|r| {
            let row_cents = parse_cents(&r.total);
            let row_avg = if r.orders > 0 {
                row_cents / i128::from(r.orders)
            } else {
                0
            };
            VantiosVisualBreakdownRowDto {
                name: translate_bucket("sellium", breakdown_group, &r.bucket),
                count: i32::try_from(r.orders).unwrap_or(i32::MAX),
                share_percent: share_percent_str(row_cents, denom),
                average: cents_to_decimal(row_avg),
                total: cents_to_decimal(row_cents),
                quantity: r.quantity,
            }
        })
        .collect();

    let period_label = if use_range {
        format_date_range_es(from, to)
    } else if months_val == 1 {
        "Último mes".to_string()
    } else {
        format!("Últimos {months_val} meses")
    };
    let mut refresh_query = spec.clone();
    refresh_query.months = months_opt;
    refresh_query.chart_type = Some(chart_type.clone());
    refresh_query.view_mode = Some(view_mode.clone());
    refresh_query.limit = Some(limit as i32);

    Ok(VantiosVisualReportDto {
        id: Uuid::now_v7().to_string(),
        app_slug: "sellium".into(),
        title: title_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_title)
            .chars()
            .take(MAX_TITLE_CHARS)
            .collect(),
        period_label,
        currency: primary_currency,
        document_count: i32::try_from(total_orders).unwrap_or(i32::MAX),
        chart_type,
        view_mode: Some(view_mode),
        sample_warning,
        kpis,
        primary_series,
        breakdown_label: breakdown_label.into(),
        breakdown,
        refresh_query,
        generated_at: Utc::now().to_rfc3339(),
    })
}

/// Concise JSON summary handed to the LLM after `ui.render_stats` executes, so the model can
/// write natural commentary while the chart itself renders directly from the typed report.
pub(super) fn summary_for_model(report: &VantiosVisualReportDto) -> Value {
    let top: Vec<Value> = report
        .breakdown
        .iter()
        .take(5)
        .map(|r| {
            json!({
                "nombre": r.name,
                "operaciones": r.count,
                "participacion_pct": r.share_percent,
                "total": r.total,
            })
        })
        .collect();
    let mut out = json!({
        "estado": "grafico_renderizado_en_pantalla",
        "titulo": report.title,
        "app": report.app_slug,
        "periodo": report.period_label,
        "moneda": report.currency,
        "cantidad_operaciones": report.document_count,
        "kpis": report.kpis.iter().map(|k| json!({"dato": k.label, "valor": k.value})).collect::<Vec<_>>(),
        "top_desglose": top,
    });
    if let Some(warn) = &report.sample_warning {
        out["aviso_muestra"] = json!(warn);
    }
    out
}

fn artifact_to_dto(principal: &Principal, row: AiSavedArtifact) -> VantiosSavedArtifactDto {
    let kind = match row.kind.as_str() {
        "canvas" => VantiosSavedArtifactKind::Canvas,
        _ => VantiosSavedArtifactKind::VisualReport,
    };
    let (visual_report, canvas_excerpt) = match kind {
        VantiosSavedArtifactKind::VisualReport => (
            serde_json::from_value::<VantiosVisualReportDto>(row.payload)
                .ok()
                // The snapshot holds the values as they were when saved: opening it rechecks the
                // field grants of today, so a person who lost `:read` on a field the report needs
                // gets no stored value (they still see the item, and refreshing refuses as building).
                .filter(|r| {
                    r.refresh_query.source != "arconte"
                        || readable_all(principal, &arconte_report_fields(&r.refresh_query))
                }),
            None,
        ),
        VantiosSavedArtifactKind::Canvas => (
            None,
            row.payload
                .get("excerpt")
                .and_then(Value::as_str)
                .map(ToString::to_string),
        ),
    };
    VantiosSavedArtifactDto {
        id: row.id.to_string(),
        kind,
        app_slug: row.app_slug,
        title: row.title,
        visual_report,
        canvas_excerpt,
        source_thread_id: row.source_thread_id.map(|id| id.to_string()),
        source_message_id: row.source_message_id.map(|id| id.to_string()),
        refreshed_at: row.refreshed_at.map(|t| t.to_rfc3339()),
        created_at: row.created_at.to_rfc3339(),
        updated_at: row.updated_at.to_rfc3339(),
    }
}

#[derive(Debug, Deserialize)]
pub(super) struct SavedListQuery {
    kind: Option<String>,
    app: Option<String>,
}

/// `POST /api/v1/ai/visual-stats/query`: recomputes a visual report for period switching with 0 LLM tokens.
pub(super) async fn query_visual_report(
    State(state): State<AppState>,
    guard: VantiosUser,
    body: Bytes,
) -> Result<Json<VantiosVisualReportDto>, ApiError> {
    let req: VantiosVisualStatsQueryRequest = parse_json(&body)?;
    guard
        .principal
        .require(ResourceType::Tool, TOOL_VISUAL_STATS, Action::Execute)?;
    let report = build_visual_report(&state, &guard.principal, &req.query, req.title.as_deref())
        .await
        .map_err(|f| ApiError::new(StatusCode::BAD_REQUEST, "VALIDATION_ERROR", f.message()))?;
    Ok(Json(report))
}

/// `GET /api/v1/ai/saved`
pub(super) async fn list_saved(
    State(state): State<AppState>,
    guard: VantiosUser,
    Query(q): Query<SavedListQuery>,
) -> Result<Json<VantiosSavedArtifactListDto>, ApiError> {
    let kind = match q.kind.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("all") => None,
        Some(k @ ("visual_report" | "canvas")) => Some(k),
        Some(_) => {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "VALIDATION_ERROR",
                "Tipo de artefacto inválido.",
            ));
        }
    };
    let app = q
        .app
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(str::to_lowercase);

    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let rows = tx
        .list_ai_saved_artifacts(
            guard.principal.user.id,
            kind,
            app.as_deref(),
            MAX_SAVED_LIST,
        )
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(VantiosSavedArtifactListDto {
        items: rows
            .into_iter()
            .map(|r| artifact_to_dto(&guard.principal, r))
            .collect(),
    }))
}

/// `POST /api/v1/ai/saved`
pub(super) async fn create_saved(
    State(state): State<AppState>,
    guard: VantiosUser,
    body: Bytes,
) -> Result<impl IntoResponse, ApiError> {
    let req: VantiosSaveArtifactRequest = parse_json(&body)?;
    let title = req.title.trim();
    if title.is_empty() || title.chars().count() > MAX_TITLE_CHARS {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "VALIDATION_ERROR",
            "El título es obligatorio y debe tener hasta 160 caracteres.",
        ));
    }
    let app_slug = req.app_slug.trim().to_lowercase();
    if app_slug.is_empty() || app_slug.chars().count() > 40 {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "VALIDATION_ERROR",
            "Indicá la aplicación del elemento guardado.",
        ));
    }

    let (kind_str, payload, refresh_query, refreshed_at) = match req.kind {
        VantiosSavedArtifactKind::VisualReport => {
            guard
                .principal
                .require(ResourceType::Tool, TOOL_VISUAL_STATS, Action::Execute)?;
            let report = req.visual_report.ok_or_else(|| {
                ApiError::new(
                    StatusCode::BAD_REQUEST,
                    "VALIDATION_ERROR",
                    "Faltan los datos del reporte visual.",
                )
            })?;
            let payload = serde_json::to_value(&report).map_err(|e| ApiError::internal(&e))?;
            let rq =
                serde_json::to_value(&report.refresh_query).map_err(|e| ApiError::internal(&e))?;
            ("visual_report", payload, Some(rq), Some(Utc::now()))
        }
        VantiosSavedArtifactKind::Canvas => {
            let excerpt: String = req
                .canvas_excerpt
                .unwrap_or_default()
                .trim()
                .chars()
                .take(MAX_CANVAS_EXCERPT_CHARS)
                .collect();
            ("canvas", json!({ "excerpt": excerpt }), None, None)
        }
    };

    let source_thread_id = req
        .source_thread_id
        .as_deref()
        .and_then(|s| Uuid::parse_str(s).ok());
    let source_message_id = req
        .source_message_id
        .as_deref()
        .and_then(|s| Uuid::parse_str(s).ok());

    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let row = tx
        .insert_ai_saved_artifact(&NewAiSavedArtifact {
            owner_id: guard.principal.user.id,
            kind: kind_str.into(),
            app_slug,
            title: title.to_string(),
            payload,
            refresh_query,
            source_thread_id,
            source_message_id,
            refreshed_at,
        })
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((
        StatusCode::CREATED,
        Json(artifact_to_dto(&guard.principal, row)),
    ))
}

/// `DELETE /api/v1/ai/saved/:id`
pub(super) async fn delete_saved(
    State(state): State<AppState>,
    guard: VantiosUser,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let deleted = tx
        .delete_ai_saved_artifact(id, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    if !deleted {
        return Err(ApiError::not_found());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/v1/ai/saved/:id/refresh`
pub(super) async fn refresh_saved(
    State(state): State<AppState>,
    guard: VantiosUser,
    Path(id): Path<Uuid>,
    body: Bytes,
) -> Result<Json<VantiosSavedArtifactDto>, ApiError> {
    guard
        .principal
        .require(ResourceType::Tool, TOOL_VISUAL_STATS, Action::Execute)?;
    let overrides: VantiosRefreshArtifactRequest = if body.is_empty() {
        VantiosRefreshArtifactRequest {
            days: None,
            months: None,
            group_by: None,
        }
    } else {
        parse_json(&body)?
    };

    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let existing = tx
        .find_ai_saved_artifact(id, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    drop(tx);

    let Some(rq_val) = existing.refresh_query else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "VALIDATION_ERROR",
            "Este elemento guardado no admite actualización automática.",
        ));
    };
    let mut spec: VantiosVisualQuerySpecDto =
        serde_json::from_value(rq_val).map_err(|e| ApiError::internal(&e))?;
    if let Some(d) = overrides.days {
        spec.days = Some(d);
        spec.from = None;
        spec.to = None;
    }
    if let Some(m) = overrides.months {
        spec.months = Some(m);
    }
    if let Some(g) = overrides.group_by.filter(|s| !s.trim().is_empty()) {
        spec.group_by = g;
    }

    let report = build_visual_report(&state, &guard.principal, &spec, Some(&existing.title))
        .await
        .map_err(|f| ApiError::new(StatusCode::BAD_REQUEST, "VALIDATION_ERROR", f.message()))?;
    let payload = serde_json::to_value(&report).map_err(|e| ApiError::internal(&e))?;
    let next_rq =
        serde_json::to_value(&report.refresh_query).map_err(|e| ApiError::internal(&e))?;
    let now = Utc::now();

    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let updated = tx
        .update_ai_saved_artifact_payload(
            id,
            guard.principal.user.id,
            &report.title,
            &payload,
            Some(&next_rq),
            now,
        )
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(artifact_to_dto(&guard.principal, updated)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_warning_triggers_only_between_1_and_14_documents() {
        assert!(compute_sample_warning(0, "arconte", Some(30), None).is_none());
        assert!(compute_sample_warning(15, "arconte", Some(30), None).is_none());
        assert!(compute_sample_warning(248, "arconte", Some(90), None).is_none());

        let w4 = compute_sample_warning(4, "arconte", Some(30), None).unwrap();
        assert!(w4.low_sample);
        assert_eq!(w4.document_count, 4);
        assert_eq!(w4.recommended_min_documents, 15);
        assert_eq!(w4.suggested_period.as_deref(), Some("90d"));
        assert!(w4.message.contains("4 comprobantes"));

        let w14 = compute_sample_warning(14, "arconte", Some(90), None).unwrap();
        assert_eq!(w14.suggested_period.as_deref(), Some("365d"));

        let s1 = compute_sample_warning(1, "sellium", None, Some(3)).unwrap();
        assert!(s1.message.contains("1 pedido"));
        assert_eq!(s1.suggested_period.as_deref(), Some("6m"));

        let s_wide = compute_sample_warning(8, "sellium", None, Some(12)).unwrap();
        assert!(s_wide.suggested_period.is_none());
    }

    #[test]
    fn exact_decimal_and_currency_formatting_never_uses_floats() {
        assert_eq!(parse_cents("38460000.00"), 3_846_000_000);
        assert_eq!(parse_cents("1854040.50"), 185_404_050);
        assert_eq!(parse_cents("10.005"), 1001);
        assert_eq!(parse_cents("-412500.25"), -41_250_025);
        assert_eq!(cents_to_decimal(3_846_000_000), "38460000.00");
        assert_eq!(format_money_es(3_846_000_000, "ARS"), "$ 38.460.000");
        assert_eq!(format_money_es(8_624_050, "ARS"), "$ 86.240,50");
        assert_eq!(format_money_es(1_240_000, "USD"), "USD 12.400");
        assert_eq!(share_percent_str(612, 1000), "61.2");
        assert_eq!(share_percent_str(1, 3), "33.3");
        assert_eq!(share_percent_str(0, 0), "0.0");
    }

    #[test]
    fn parse_tool_spec_applies_safe_defaults_and_rejects_bad_source() {
        assert!(parse_tool_spec(&json!({"source": "other"})).is_err());
        let (spec, title) = parse_tool_spec(&json!({
            "source": "arconte",
            "days": 90,
            "chart_type": "line",
            "view_mode": "single_chart",
            "title": "  Compras por proveedor  "
        }))
        .unwrap();
        assert_eq!(spec.source, "arconte");
        assert_eq!(spec.group_by, "supplier");
        assert_eq!(spec.days, Some(90));
        assert_eq!(spec.chart_type.as_deref(), Some("line"));
        assert_eq!(spec.view_mode.as_deref(), Some("single_chart"));
        assert_eq!(title.as_deref(), Some("Compras por proveedor"));
    }

    #[test]
    fn translate_bucket_converts_statuses_and_document_types_to_spanish() {
        assert_eq!(
            translate_bucket("arconte", "status", "approved"),
            "Aprobado"
        );
        assert_eq!(
            translate_bucket("arconte", "status", "review"),
            "En revisión"
        );
        assert_eq!(
            translate_bucket("arconte", "status", "validated"),
            "Validado"
        );
        assert_eq!(
            translate_bucket("arconte", "status", "exported"),
            "Exportado"
        );
        assert_eq!(
            translate_bucket("arconte", "status", "processing"),
            "Procesando"
        );
        assert_eq!(translate_bucket("arconte", "status", "error"), "Con error");

        assert_eq!(
            translate_bucket("arconte", "document_type", "invoice"),
            "Factura"
        );
        assert_eq!(
            translate_bucket("arconte", "document_type", "credit_note"),
            "Nota de crédito"
        );
        assert_eq!(
            translate_bucket("arconte", "document_type", "debit_note"),
            "Nota de débito"
        );
        assert_eq!(
            translate_bucket("arconte", "document_type", "receipt"),
            "Recibo"
        );

        assert_eq!(
            translate_bucket("sellium", "status", "borrador"),
            "Borrador"
        );
        assert_eq!(
            translate_bucket("sellium", "status", "cancelled"),
            "Cancelado"
        );
        assert_eq!(translate_bucket("sellium", "status", "paid"), "Pagado");
        assert_eq!(
            translate_bucket("arconte", "supplier", "Transportes Andinos"),
            "Transportes Andinos"
        );
    }

    #[test]
    fn daily_granularity_and_spanish_date_labels_cover_range_boundaries() {
        let mon = NaiveDate::from_ymd_opt(2026, 12, 7).unwrap();
        let fri = NaiveDate::from_ymd_opt(2026, 12, 11).unwrap();
        let jan_next = NaiveDate::from_ymd_opt(2027, 1, 15).unwrap();
        assert!(use_daily_granularity(Some(mon), Some(fri)));
        assert!(use_daily_granularity(
            Some(mon),
            Some(NaiveDate::from_ymd_opt(2027, 1, 7).unwrap())
        ));
        assert!(!use_daily_granularity(Some(mon), Some(jan_next)));
        assert!(!use_daily_granularity(Some(mon), None));

        assert_eq!(format_day_label_es("2026-12-09"), "Mié 9");
        assert_eq!(format_date_range_es(Some(mon), Some(fri)), "7 dic a 11 dic");
        assert_eq!(
            format_date_range_es(Some(mon), Some(jan_next)),
            "7 dic 2026 a 15 ene 2027"
        );
    }
}
