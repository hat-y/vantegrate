//! Validations and alerts of Arconte documents (T8 of arconte-os, S6, S8): port of the Salesforce
//! `ArconteValidator.validate` and `ArconteAlerts.compute`. Both are pure functions over the
//! stored document (see [`validate`] and [`compute_alerts`]); [`assess`] is the only part that
//! touches the database: it loads what the rules compare with (a possible twin, the history of the
//! supplier), runs them and stores `validation`, `alerts`, `alert_count` and the status.
//!
//! When it runs: at the end of every successful reading (the `arconte.read` job) and after every
//! edit (`PATCH`), in the same transaction as the change.
//!
//! Validation checks, in order (`code`: severity): `REQUIRED` (ERROR: supplier, supplier tax id
//! unless foreign, number, issue date, total and currency for invoices); `SUPPLIER_TAX_ID` (ERROR when the CUIT
//! check digit fails; a foreign supplier is not checked, WARN when it has no identification);
//! `BUYER_TAX_ID` (WARN); `TOTALS` (ERROR: net + non taxed + VAT + perceptions against the total,
//! tolerance one peso or 0.05 % of the total, whichever is larger, as in Salesforce); `LINES`
//! (WARN: the lines add up to neither the subtotal nor the total, or there are none in an
//! invoice); `VAT` (ERROR, invoices with a net and a VAT amount whose lines all have a rate and
//! an amount and add up to the net, with or without the non taxed amount: the VAT of each rate
//! against the VAT read, with the tolerance of `TOTALS`; not run when every rate is 0 and VAT was
//! read, nor on a B or C invoice with VAT 0); `CAE` (WARN: missing, not 14 digits, expires before the issue date; invoices of a
//! local supplier); `DUPLICATE` (ERROR: another live document has the same `unique_key`, feature
//! `Duplicates`); `CONFIDENCE` (WARN listing the fields read below the threshold); `QR` (feature
//! `FiscalCode`; see `fiscal_code`: OK when the code printed on the document says what was read, one
//! WARN per field that differs; without a code, a WARN on local invoices). The `REREAD` note of the
//! reading (T7) is kept in front of them.
//!
//! Status: `validated` when no check is an ERROR, `CONFIDENCE` is not a WARN and no field differs from
//! the fiscal code, `review` otherwise (a document in `error` keeps its status). Approving stays blocked by any ERROR.
//!
//! Left out of the Salesforce validator: `CONTROL` (the second reading of T7 reports itself as
//! `REREAD`), `worthRereading` / `confirmAgreeing` (T7 decides to re-read from the overall
//! confidence), the "blocking" warnings (every WARN other than `CONFIDENCE` leaves the document
//! `validated`) and the automatic approval (`AutoApprove`).
//!
//! Alerts (feature `Alerts`; only `warn` ones count in `alert_count`): `FUTURE_DATE` (warn),
//! `OLD_DATE` (info, older than `alert_old_days`), `NEW_SUPPLIER` (info, no earlier document of
//! the supplier), `TWIN` (warn, same supplier, type, total and date as another document with a
//! different number), `AMOUNT` (warn, total at least `alert_amount_percent` above the average of
//! the last 2..=6 earlier documents of the same type and currency), `PRICE` (warn, a unit price at
//! least `alert_price_percent` above the last time the supplier billed that item), `DUE_SOON` (info,
//! due within `due_soon_days`) and `OVERDUE` (warn, already due: the mockup shows both). The due
//! alerts depend on the day they are computed, so they are only as fresh as the last reading or
//! edit. History = documents of the same supplier tax id (digits) in the tenant, not in `error` nor
//! `processing`, issued before this one for AMOUNT and PRICE.

use std::collections::{BTreeMap, HashMap};

use chrono::{Duration, NaiveDate, Utc};
use serde_json::Value;
use uuid::Uuid;
use vantegrate_core_store::arconte_documents::{
    ArconteDocumentRow, ArconteHistoryRow, ArconteLineRow, ArconteSettingsRow,
};
use vantegrate_core_store::{StoreError, TenantTx};
use vantegrate_core_types::arconte_documents::{
    ArconteAlert, ArconteAlertLevel, ArconteSeverity, ArconteValidationCheck,
};

use crate::arconte_documents::{feature_on, unique_key_of};
use crate::arconte_reading::field_labels;
use crate::fiscal_code;

/// An amount with 4 decimals as an integer (`1210.50` is `12_105_000`): money is never a float.
pub(crate) type Amount = i128;
const UNIT: Amount = 10_000;
/// Earlier documents averaged for AMOUNT: at least, at most.
const AMOUNT_MIN_HISTORY: usize = 2;
const AMOUNT_MAX_HISTORY: usize = 6;
/// Items detailed in a PRICE alert; the rest is counted.
const PRICE_DETAILED: usize = 3;

// ── Numbers and text ───────────────────────────────────────────────────────────────────────────

/// Decimal text (`-1210.5`, `50.0000`) as an [`Amount`], rounded half up at the fourth decimal.
pub(crate) fn parse_amount(raw: Option<&str>) -> Option<Amount> {
    let t = raw?.trim();
    let (neg, digits) = match t.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, t),
    };
    let (int, frac) = digits.split_once('.').unwrap_or((digits, ""));
    let all_digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if (int.is_empty() && frac.is_empty()) || !all_digits(int) || !all_digits(frac) {
        return None;
    }
    let mut value: Amount = if int.is_empty() { 0 } else { int.parse().ok()? };
    value = value.checked_mul(UNIT)?;
    let mut scaled = String::from(frac);
    while scaled.len() < 5 {
        scaled.push('0');
    }
    let head: Amount = scaled[..4].parse().ok()?;
    value += head;
    if scaled.as_bytes()[4] >= b'5' {
        value += 1;
    }
    Some(if neg { -value } else { value })
}

/// `$ 1.210,50` (es-AR: dot for thousands, comma for decimals, always two decimals).
pub(crate) fn money(a: Amount) -> String {
    let abs = a.abs();
    let cents = (abs + 50) / 100;
    let digits = (cents / 100).to_string();
    let mut grouped = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            grouped.push('.');
        }
        grouped.push(c);
    }
    let sign = if a < 0 && cents != 0 { "-" } else { "" };
    format!("{sign}$ {grouped},{:02}", cents % 100)
}

/// What the rounding of the amounts is forgiven: one peso, or 0.05 % of the total when larger.
fn tolerance(total: Amount) -> Amount {
    let rounded_cents = ((total.abs() * 5 + 5_000) / 10_000 + 50) / 100;
    (rounded_cents * 100).max(UNIT)
}

/// Whole percent, half up (away from zero), that `value` is above `base` (`base > 0`).
fn percent_above(value: Amount, base: Amount) -> i64 {
    let num = (value - base) * 100;
    let rounded = (num.abs() * 2 + base) / (2 * base);
    (if num < 0 { -rounded } else { rounded }) as i64
}

/// Why a CUIT / CUIL fails its check, with what is needed to explain it.
#[derive(Debug, PartialEq, Eq)]
enum TaxIdFault {
    Length(usize),
    /// With these first ten digits no check digit is valid (the remainder gives 10).
    NoValidDigit,
    WrongDigit {
        expected: u32,
        printed: u32,
    },
}

/// Check digit (modulo 11) of a CUIT / CUIL: 11 digits, dashes and spaces ignored. The web repeats
/// it (`core/lib/cuit.ts`); `backend/tests/fixtures/cuit_vectors.json` keeps both the same.
fn tax_id_fault(tax_id: &str) -> Option<TaxIdFault> {
    let digits: Vec<u32> = tax_id.chars().filter_map(|c| c.to_digit(10)).collect();
    if digits.len() != 11 {
        return Some(TaxIdFault::Length(digits.len()));
    }
    const WEIGHTS: [u32; 10] = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
    let sum: u32 = digits.iter().zip(WEIGHTS).map(|(d, w)| d * w).sum();
    let expected = match 11 - sum % 11 {
        11 => 0,
        10 => return Some(TaxIdFault::NoValidDigit),
        v => v,
    };
    (digits[10] != expected).then_some(TaxIdFault::WrongDigit {
        expected,
        printed: digits[10],
    })
}

#[cfg(test)]
pub(crate) fn valid_tax_id(tax_id: &str) -> bool {
    tax_id_fault(tax_id).is_none()
}

/// The CUIT as `XX-XXXXXXXX-X` when it has 11 digits, otherwise as written.
fn display_tax_id(tax_id: &str) -> String {
    let digits: String = tax_id.chars().filter(char::is_ascii_digit).collect();
    if digits.len() == 11 {
        format!("{}-{}-{}", &digits[..2], &digits[2..10], &digits[10..])
    } else {
        tax_id.trim().to_string()
    }
}

/// The explanation of a failed CUIT check; `supplier` picks who is asked to fix a printed CUIT.
fn tax_id_message(tax_id: &str, fault: &TaxIdFault, supplier: bool) -> String {
    let shown = display_tax_id(tax_id);
    match fault {
        TaxIdFault::Length(n) => {
            format!(
                "El CUIT tiene {n} dígitos y debe tener 11: revisá que esté completo y bien leído."
            )
        }
        TaxIdFault::NoValidDigit => format!(
            "El CUIT {shown} no es válido: con esos primeros 10 dígitos ningún dígito verificador es válido, así que ese CUIT no puede existir. Revisá los primeros dígitos."
        ),
        TaxIdFault::WrongDigit { expected, printed } => {
            let who = if supplier {
                "el CUIT impreso es incorrecto y conviene pedirle al proveedor que la corrija"
            } else {
                "el CUIT del comprador impreso es incorrecto"
            };
            format!(
                "El CUIT {shown} no es válido: con esos primeros 10 dígitos el dígito verificador debería ser {expected}, no {printed}. Revisá que esté bien leído; si en la factura figura así, {who}."
            )
        }
    }
}

fn blank(v: &Option<String>) -> bool {
    v.as_deref().is_none_or(|s| s.trim().is_empty())
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

fn check(
    code: &str,
    severity: ArconteSeverity,
    message: impl Into<String>,
    field: Option<&str>,
) -> ArconteValidationCheck {
    ArconteValidationCheck {
        code: code.to_string(),
        severity,
        message: message.into(),
        field: field.map(str::to_string),
    }
}

// ── Validation ─────────────────────────────────────────────────────────────────────────────────

/// What the database says about the duplicate key of the document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Twin {
    /// Feature off or no key: no `DUPLICATE` check.
    Skipped,
    /// Nobody else has the key.
    Unique,
    /// The code of the oldest other document that has it.
    Of(String),
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ValidationOptions {
    pub threshold: i32,
    pub fiscal_code: bool,
}

fn is_invoice(d: &ArconteDocumentRow) -> bool {
    matches!(
        d.document_type.as_deref(),
        Some("Factura" | "NotaCredito" | "NotaDebito")
    )
}

/// Does the document hold a value for this field (API name)?
fn has_value(d: &ArconteDocumentRow, api: &str) -> bool {
    match api {
        "supplierName" => d.supplier_name.is_some(),
        "supplierTaxId" => d.supplier_tax_id.is_some(),
        "buyerName" => d.buyer_name.is_some(),
        "buyerTaxId" => d.buyer_tax_id.is_some(),
        "pointOfSale" => d.point_of_sale.is_some(),
        "documentNumber" => d.document_number.is_some(),
        "issueDate" => d.issue_date.is_some(),
        "dueDate" => d.due_date.is_some(),
        "paymentTerms" => d.payment_terms.is_some(),
        "currency" => d.currency.is_some(),
        "netAmount" => d.net_amount.is_some(),
        "nonTaxedAmount" => d.non_taxed_amount.is_some(),
        "vatAmount" => d.vat_amount.is_some(),
        "perceptionsAmount" => d.perceptions_amount.is_some(),
        "totalAmount" => d.total_amount.is_some(),
        "cae" => d.cae.is_some(),
        "caeDueDate" => d.cae_due_date.is_some(),
        _ => false,
    }
}

/// The line amounts added by VAT rate; `None` without lines or when one lacks its rate or amount.
fn bases_by_rate(lines: &[ArconteLineRow]) -> Option<BTreeMap<Amount, Amount>> {
    let mut bases = BTreeMap::new();
    for l in lines {
        let rate = parse_amount(l.vat_rate.as_deref())?;
        *bases.entry(rate).or_insert(0) += parse_amount(l.amount.as_deref())?;
    }
    (!bases.is_empty()).then_some(bases)
}

/// `rate` percent of `base`, half up (away from zero).
fn vat_of(base: Amount, rate: Amount) -> Amount {
    let product = base * rate;
    let scale = 100 * UNIT;
    (product.abs() + scale / 2) / scale * product.signum()
}

/// `21` or `10,5`.
fn percent(rate: Amount) -> String {
    let text = format!("{},{:04}", rate / UNIT, rate % UNIT);
    text.trim_end_matches('0').trim_end_matches(',').to_string()
}

/// Whether a difference would mean the VAT is wrong: all rates at 0 with VAT read means the rates
/// were not read, and a B or C invoice does not itemize VAT.
fn vat_can_be_judged(bases: &BTreeMap<Amount, Amount>, read: Amount, letter: Option<&str>) -> bool {
    if read == 0 {
        !matches!(letter, Some("B" | "C"))
    } else {
        bases.keys().any(|rate| *rate != 0)
    }
}

fn vat_check(
    bases: &BTreeMap<Amount, Amount>,
    read: Amount,
    allowed: Amount,
) -> ArconteValidationCheck {
    let calculated: Amount = bases.iter().map(|(rate, base)| vat_of(*base, *rate)).sum();
    let field = Some("vatAmount");
    if (calculated - read).abs() <= allowed {
        return check(
            "VAT",
            ArconteSeverity::Ok,
            format!("El IVA coincide con los renglones: {}.", money(calculated)),
            field,
        );
    }
    let message = match bases.first_key_value() {
        Some((rate, base)) if bases.len() == 1 => format!(
            "El {} % de {} es {} y se leyó {}.",
            percent(*rate),
            money(*base),
            money(calculated),
            money(read)
        ),
        _ => format!(
            "Según los renglones el IVA es {} y se leyó {}.",
            money(calculated),
            money(read)
        ),
    };
    check("VAT", ArconteSeverity::Error, message, field)
}

/// The checks of a document, in the order the person sees them (the `REREAD` note is not here).
pub(crate) fn validate(
    d: &ArconteDocumentRow,
    lines: &[ArconteLineRow],
    opts: &ValidationOptions,
    twin: &Twin,
) -> Vec<ArconteValidationCheck> {
    use ArconteSeverity::{Error, Ok, Warn};
    let mut out = Vec::new();
    let invoice = is_invoice(d);
    let foreign = d.supplier_foreign;

    // REQUIRED
    let mut missing = Vec::new();
    if blank(&d.supplier_name) {
        missing.push("Proveedor");
    }
    if blank(&d.supplier_tax_id) && !foreign {
        missing.push("CUIT del proveedor");
    }
    if blank(&d.document_number) {
        missing.push("Número");
    }
    if d.issue_date.is_none() {
        missing.push("Fecha de emisión");
    }
    if invoice && d.total_amount.is_none() {
        missing.push("Total");
    }
    if invoice && blank(&d.currency) {
        missing.push("Moneda");
    }
    out.push(if missing.is_empty() {
        check("REQUIRED", Ok, "Están todos los datos obligatorios.", None)
    } else {
        check(
            "REQUIRED",
            Error,
            format!("No se pudo leer: {}.", missing.join(", ")),
            None,
        )
    });

    // SUPPLIER_TAX_ID / BUYER_TAX_ID
    if foreign {
        out.push(if blank(&d.supplier_tax_id) {
            check(
                "SUPPLIER_TAX_ID",
                Warn,
                "Proveedor del exterior sin identificación en el documento: los duplicados se buscan por su nombre.",
                Some("supplierTaxId"),
            )
        } else {
            check(
                "SUPPLIER_TAX_ID",
                Ok,
                "Proveedor del exterior: tiene su propia identificación fiscal, no hay CUIT para controlar.",
                Some("supplierTaxId"),
            )
        });
    } else if let Some(tax_id) = d
        .supplier_tax_id
        .as_deref()
        .filter(|t| !t.trim().is_empty())
    {
        out.push(match tax_id_fault(tax_id) {
            None => check(
                "SUPPLIER_TAX_ID",
                Ok,
                "El dígito verificador coincide.",
                Some("supplierTaxId"),
            ),
            Some(fault) => check(
                "SUPPLIER_TAX_ID",
                Error,
                tax_id_message(tax_id, &fault, true),
                Some("supplierTaxId"),
            ),
        });
    }
    if let Some(tax_id) = d.buyer_tax_id.as_deref().filter(|t| !t.trim().is_empty()) {
        out.push(match tax_id_fault(tax_id) {
            None => check(
                "BUYER_TAX_ID",
                Ok,
                "El dígito verificador coincide.",
                Some("buyerTaxId"),
            ),
            Some(fault) => check(
                "BUYER_TAX_ID",
                Warn,
                tax_id_message(tax_id, &fault, false),
                Some("buyerTaxId"),
            ),
        });
    }

    // TOTALS
    let amount = |v: &Option<String>| parse_amount(v.as_deref());
    let total = amount(&d.total_amount);
    let net = amount(&d.net_amount).unwrap_or(0) + amount(&d.non_taxed_amount).unwrap_or(0);
    let taxes = amount(&d.vat_amount).unwrap_or(0) + amount(&d.perceptions_amount).unwrap_or(0);
    let has_breakdown = d.net_amount.is_some() || d.non_taxed_amount.is_some();
    if let Some(total) = total {
        if !has_breakdown {
            out.push(check(
                "TOTALS",
                Ok,
                "El documento no desglosa impuestos: se toma el total tal cual.",
                Some("totalAmount"),
            ));
        } else {
            let calculated = net + taxes;
            let difference = (calculated - total).abs();
            out.push(if difference <= tolerance(total) {
                check(
                    "TOTALS",
                    Ok,
                    format!(
                        "Subtotal + impuestos = total: {} + {} = {}.",
                        money(net),
                        money(taxes),
                        money(calculated)
                    ),
                    Some("totalAmount"),
                )
            } else {
                check(
                    "TOTALS",
                    Error,
                    format!(
                        "Subtotal + impuestos = total: calculado {}, leído {}, diferencia {}.",
                        money(calculated),
                        money(total),
                        money(difference)
                    ),
                    Some("totalAmount"),
                )
            });
        }
    }

    // LINES
    if lines.is_empty() {
        if invoice {
            out.push(check("LINES", Warn, "No se leyeron renglones.", None));
        }
    } else if let Some(total) = total {
        let sum: Amount = lines
            .iter()
            .map(|l| parse_amount(l.amount.as_deref()).unwrap_or(0))
            .sum();
        let allowed = tolerance(total);
        let matches_net = has_breakdown && (sum - net).abs() <= allowed;
        let matches_total = (sum - total).abs() <= allowed;
        let n = lines.len();
        let (noun, adds, matches) = if n == 1 {
            ("renglón", "suma", "coincide")
        } else {
            ("renglones", "suman", "coinciden")
        };
        out.push(if matches_net {
            check(
                "LINES",
                Ok,
                format!("{n} {noun} {adds} {}, igual al subtotal.", money(sum)),
                None,
            )
        } else if matches_total {
            check(
                "LINES",
                Ok,
                format!("{n} {noun} {adds} {}, igual al total.", money(sum)),
                None,
            )
        } else {
            check(
                "LINES",
                Warn,
                format!(
                    "{n} {noun} {adds} {} y no {matches} con el subtotal ({}) ni con el total ({}).",
                    money(sum),
                    money(net),
                    money(total)
                ),
                None,
            )
        });
    }

    // VAT
    if invoice
        && let Some(taxed) = amount(&d.net_amount)
        && let (Some(read), Some(total)) = (amount(&d.vat_amount), total)
        && let Some(bases) = bases_by_rate(lines)
        && {
            // The non-taxed amount may or may not be among the lines.
            let sum: Amount = bases.values().sum();
            [taxed, net]
                .iter()
                .any(|base| (sum - base).abs() <= tolerance(total))
        }
        && vat_can_be_judged(&bases, read, d.letter.as_deref())
    {
        out.push(vat_check(&bases, read, tolerance(total)));
    }

    // CAE (given by ARCA: a foreign invoice has none)
    if invoice && !foreign {
        let cae: String = d
            .cae
            .as_deref()
            .unwrap_or_default()
            .chars()
            .filter(char::is_ascii_digit)
            .collect();
        let expired =
            matches!((d.cae_due_date, d.issue_date), (Some(due), Some(issued)) if due < issued);
        out.push(if cae.is_empty() {
            check("CAE", Warn, "No se leyó el CAE del documento.", Some("cae"))
        } else if cae.len() != 14 {
            check(
                "CAE",
                Warn,
                format!(
                    "El CAE debería tener 14 dígitos y se leyeron {}.",
                    cae.len()
                ),
                Some("cae"),
            )
        } else if expired {
            check(
                "CAE",
                Warn,
                "El CAE vence antes de la fecha de emisión.",
                Some("caeDueDate"),
            )
        } else {
            check("CAE", Ok, "CAE de 14 dígitos.", Some("cae"))
        });
    }

    // DUPLICATE
    match twin {
        Twin::Skipped => {}
        Twin::Unique => out.push(check(
            "DUPLICATE",
            Ok,
            "Ningún otro documento tiene el mismo CUIT, tipo y número.",
            None,
        )),
        Twin::Of(code) => out.push(check(
            "DUPLICATE",
            Error,
            format!("{code} ya existe con el mismo CUIT, tipo, punto de venta y número."),
            Some("documentNumber"),
        )),
    }

    // CONFIDENCE: the fields found below the threshold, in the order of the form.
    let confidence: serde_json::Map<String, Value> =
        serde_json::from_str(&d.field_confidence).unwrap_or_default();
    let threshold = f64::from(opts.threshold);
    let doubtful: Vec<String> = field_labels()
        .filter_map(|(api, label)| {
            let value = confidence.get(api).and_then(Value::as_f64)?;
            (value < threshold && has_value(d, api))
                .then(|| format!("{} ({}%)", capitalize(label), value.trunc() as i64))
        })
        .collect();
    out.push(if doubtful.is_empty() {
        check(
            "CONFIDENCE",
            Ok,
            format!("Todos los campos superan el umbral de {}%.", opts.threshold),
            None,
        )
    } else {
        check(
            "CONFIDENCE",
            Warn,
            format!(
                "Por debajo del umbral de {}%: {}.",
                opts.threshold,
                doubtful.join(", ")
            ),
            None,
        )
    });

    // QR. With a code, whatever the document was read as: a misread type shows here too.
    const MATCHES: &str = "El código QR fiscal coincide con los datos leídos.";
    if !opts.fiscal_code {
        return out;
    }
    if let Some(differences) = fiscal_code::compare(d) {
        if differences.is_empty() {
            out.push(check("QR", Ok, MATCHES, None));
        }
        for difference in differences {
            let field = Some(difference.field);
            out.push(check("QR", Warn, difference.message, field));
        }
    } else if invoice && !foreign {
        match d.qr_status.as_deref().map(str::trim).unwrap_or_default() {
            "failed" => out.push(check(
                "QR",
                Warn,
                "El código QR fiscal del documento no se pudo leer.",
                None,
            )),
            "" | "not_found" | "not_fiscal" => out.push(check(
                "QR",
                Warn,
                "No se encontró un código QR fiscal en el documento.",
                None,
            )),
            "verified" | "corrected" => out.push(check("QR", Ok, MATCHES, None)),
            "differs" | "accepted" | "conflict" => out.push(check(
                "QR",
                Warn,
                "El código QR fiscal no coincide con los datos leídos: revisalos.",
                None,
            )),
            _ => {}
        }
    }
    out
}

/// `validated` when nothing needs a person (no ERROR, no doubtful field, no field that differs from
/// the fiscal code), else `review`.
pub(crate) fn status_for(checks: &[ArconteValidationCheck]) -> &'static str {
    let needs_person = checks.iter().any(|c| {
        c.severity == ArconteSeverity::Error
            || (c.severity == ArconteSeverity::Warn
                && (c.code == "CONFIDENCE" || (c.code == "QR" && c.field.is_some())))
    });
    if needs_person { "review" } else { "validated" }
}

/// The `REREAD` notes of the stored validation (T7): they do not come from the checks, so a
/// recomputation keeps them.
pub(crate) fn reread_notes(stored: &str) -> Vec<ArconteValidationCheck> {
    serde_json::from_str::<Vec<Value>>(stored)
        .unwrap_or_default()
        .into_iter()
        .filter(|v| v.get("code").and_then(Value::as_str) == Some("REREAD"))
        .filter_map(|v| serde_json::from_value(v).ok())
        .collect()
}

// ── Alerts ─────────────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy)]
pub(crate) struct AlertOptions {
    pub amount_percent: i32,
    pub price_percent: i32,
    pub old_days: i32,
    pub due_soon_days: i32,
}

fn alert(
    code: &str,
    level: ArconteAlertLevel,
    label: &str,
    message: impl Into<String>,
    field: Option<&str>,
) -> ArconteAlert {
    ArconteAlert {
        code: code.to_string(),
        level,
        label: label.to_string(),
        message: message.into(),
        field: field.map(str::to_string),
    }
}

/// An item of a document: its code, or its description when it has none.
fn item_key(code: &Option<String>, description: &Option<String>) -> Option<String> {
    if let Some(c) = code.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
        return Some(format!("c:{}", c.to_lowercase()));
    }
    let d = description
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())?;
    let squeezed: Vec<&str> = d.split_whitespace().collect();
    Some(format!("d:{}", squeezed.join(" ").to_lowercase()))
}

fn dmy(d: NaiveDate) -> String {
    d.format("%d/%m/%Y").to_string()
}

/// The alerts of a document against the history of its supplier (`history` newest first).
pub(crate) fn compute_alerts(
    d: &ArconteDocumentRow,
    lines: &[ArconteLineRow],
    history: &[ArconteHistoryRow],
    today: NaiveDate,
    opts: &AlertOptions,
) -> Vec<ArconteAlert> {
    use ArconteAlertLevel::{Info, Warn};
    let mut out = Vec::new();
    if let Some(issued) = d.issue_date {
        let age = (today - issued).num_days();
        if issued > today {
            out.push(alert(
                "FUTURE_DATE",
                Warn,
                "Fecha de emisión futura",
                "La fecha de emisión es posterior a hoy.",
                Some("issueDate"),
            ));
        } else if age > i64::from(opts.old_days) {
            out.push(alert(
                "OLD_DATE",
                Info,
                "Documento antiguo",
                format!("Se emitió hace {age} días."),
                Some("issueDate"),
            ));
        }
    }
    if !blank(&d.supplier_tax_id) {
        supplier_alerts(d, lines, history, opts, &mut out);
    }
    if let Some(due) = d.due_date {
        let days = (due - today).num_days();
        if days < 0 {
            let message = if days == -1 {
                "Venció ayer.".to_string()
            } else {
                format!("Venció hace {} días.", -days)
            };
            out.push(alert("OVERDUE", Warn, "Vencido", message, Some("dueDate")));
        } else if days <= i64::from(opts.due_soon_days) {
            let message = match days {
                0 => "Vence hoy.".to_string(),
                1 => "Vence mañana.".to_string(),
                n => format!("Vence en {n} días."),
            };
            out.push(alert(
                "DUE_SOON",
                Info,
                "Vence pronto",
                message,
                Some("dueDate"),
            ));
        }
    }
    out
}

/// The alerts that compare with the earlier documents of the same supplier.
fn supplier_alerts(
    d: &ArconteDocumentRow,
    lines: &[ArconteLineRow],
    history: &[ArconteHistoryRow],
    opts: &AlertOptions,
    out: &mut Vec<ArconteAlert>,
) {
    use ArconteAlertLevel::{Info, Warn};
    if history.is_empty() {
        out.push(alert(
            "NEW_SUPPLIER",
            Info,
            "Proveedor nuevo",
            "Es el primer documento de este proveedor.",
            Some("supplierTaxId"),
        ));
        return;
    }
    let total = parse_amount(d.total_amount.as_deref());

    // The same amount on the same day with another number: probably the same paper twice.
    if let (Some(total), Some(issued)) = (total, d.issue_date)
        && let Some(other) = history.iter().find(|h| {
            parse_amount(h.total_amount.as_deref()) == Some(total)
                && h.issue_date == Some(issued)
                && h.document_type == d.document_type
                && (h.document_number != d.document_number || h.point_of_sale != d.point_of_sale)
        })
    {
        out.push(alert(
            "TWIN",
            Warn,
            "Posible repetido",
            format!(
                "Mismo proveedor, importe y fecha que {}, con otro número: puede ser el mismo documento cargado dos veces.",
                other.code
            ),
            None,
        ));
    }

    // What was issued before this document.
    let earlier: Vec<&ArconteHistoryRow> = match d.issue_date {
        Some(issued) => history
            .iter()
            .filter(|h| h.issue_date.is_some_and(|i| i < issued))
            .collect(),
        None => Vec::new(),
    };

    if let Some(total) = total.filter(|t| *t > 0) {
        let mut sum: Amount = 0;
        let mut counted: usize = 0;
        for h in &earlier {
            let other = parse_amount(h.total_amount.as_deref()).filter(|t| *t > 0);
            if let Some(other) = other
                && h.document_type == d.document_type
                && h.currency == d.currency
            {
                sum += other;
                counted += 1;
                if counted == AMOUNT_MAX_HISTORY {
                    break;
                }
            }
        }
        if counted >= AMOUNT_MIN_HISTORY {
            let n = counted as Amount;
            let above = percent_above(total * n, sum);
            if above >= i64::from(opts.amount_percent) {
                out.push(alert(
                    "AMOUNT",
                    Warn,
                    "Importe superior al habitual",
                    format!(
                        "El total está {above}% por encima del promedio de los {counted} documentos anteriores de este proveedor ({}).",
                        money((sum + n / 2) / n)
                    ),
                    Some("totalAmount"),
                ));
            }
        }
    }

    // Unit price: each item against the last time this supplier billed it.
    if !lines.is_empty() && !earlier.is_empty() {
        let mut last: HashMap<String, (Amount, String)> = HashMap::new();
        for h in &earlier {
            for l in &h.lines {
                let Some(key) = item_key(&l.code, &l.description) else {
                    continue;
                };
                let Some(price) = parse_amount(Some(&l.unit_price)) else {
                    continue;
                };
                let since = h.issue_date.map_or_else(|| h.code.clone(), dmy);
                last.entry(key).or_insert((price, since));
            }
        }
        let mut details = Vec::new();
        let mut raised = 0usize;
        let mut seen = std::collections::HashSet::new();
        for l in lines {
            let Some(key) = item_key(&l.code, &l.description) else {
                continue;
            };
            let Some(now) = parse_amount(l.unit_price.as_deref()) else {
                continue;
            };
            let Some((before, since)) = last.get(&key) else {
                continue;
            };
            if !seen.insert(key) || *before <= 0 {
                continue;
            }
            let up = percent_above(now, *before);
            if up < i64::from(opts.price_percent) {
                continue;
            }
            raised += 1;
            if details.len() < PRICE_DETAILED {
                let name: String = match l.description.as_deref().map(str::trim) {
                    Some(desc) if !desc.is_empty() => desc.chars().take(80).collect(),
                    _ => l.code.clone().unwrap_or_default(),
                };
                details.push(format!(
                    "«{name}»: subió {up}% desde el {since} ({} → {}).",
                    money(*before),
                    money(now)
                ));
            }
        }
        if raised > 0 {
            if raised > details.len() {
                let more = raised - details.len();
                details.push(if more == 1 {
                    "Y 1 renglón más.".to_string()
                } else {
                    format!("Y {more} renglones más.")
                });
            }
            out.push(alert(
                "PRICE",
                Warn,
                "Subió el precio unitario",
                details.join(" "),
                None,
            ));
        }
    }
}

/// How many alerts ask for attention (the `warn` ones).
pub(crate) fn warn_count(alerts: &[ArconteAlert]) -> i32 {
    alerts
        .iter()
        .filter(|a| a.level == ArconteAlertLevel::Warn)
        .count() as i32
}

/// Today in Argentina (UTC-3), the day the due and old-date alerts are measured from.
pub(crate) fn today() -> NaiveDate {
    (Utc::now() - Duration::hours(3)).date_naive()
}

// ── Database ───────────────────────────────────────────────────────────────────────────────────

/// Recomputes the validation and the alerts of a document and stores them with its status (see
/// the module docs); the `REREAD` note stays. Nothing happens for a document that does not exist
/// or is not in `review`, `validated` or `error`.
pub(crate) fn key_of(row: &ArconteDocumentRow) -> Option<String> {
    unique_key_of(
        row.supplier_tax_id.as_deref(),
        row.supplier_foreign,
        row.supplier_name.as_deref(),
        row.document_type.as_deref(),
        row.letter.as_deref(),
        row.point_of_sale.as_deref(),
        row.document_number.as_deref(),
    )
}

pub(crate) async fn assess(
    tx: &mut TenantTx,
    id: Uuid,
    settings: &ArconteSettingsRow,
) -> Result<(), StoreError> {
    let Some(row) = tx.find_arconte_document(id, false).await? else {
        return Ok(());
    };
    let lines = tx.arconte_document_lines(id).await?;
    let key = key_of(&row);
    let twin = match key {
        Some(key) if feature_on(&settings.features, "Duplicates") => {
            match tx.find_arconte_twin(&key, id).await? {
                Some((_, code)) => Twin::Of(code),
                None => Twin::Unique,
            }
        }
        _ => Twin::Skipped,
    };
    let compares = feature_on(&settings.features, "FiscalCode");
    // Kept up to date with the comparison off too: a mark must not outlive a correction.
    let qr_status = fiscal_code::compare(&row).map(|differences| match differences.is_empty() {
        true => "verified",
        false => "differs",
    });
    let checks = validate(
        &row,
        &lines,
        &ValidationOptions {
            threshold: settings.confidence_threshold,
            fiscal_code: compares,
        },
        &twin,
    );
    let alerts = if feature_on(&settings.features, "Alerts") {
        let digits: String = row
            .supplier_tax_id
            .as_deref()
            .unwrap_or_default()
            .chars()
            .filter(char::is_ascii_digit)
            .collect();
        let history = tx.arconte_supplier_history(&digits, id).await?;
        compute_alerts(
            &row,
            &lines,
            &history,
            today(),
            &AlertOptions {
                amount_percent: settings.alert_amount_percent,
                price_percent: settings.alert_price_percent,
                old_days: settings.alert_old_days,
                due_soon_days: settings.due_soon_days,
            },
        )
    } else {
        Vec::new()
    };
    let status = status_for(&checks);
    let mut validation = reread_notes(&row.validation);
    validation.extend(checks);
    // Plain strings and enums: serialising cannot fail.
    let validation_json = serde_json::to_string(&validation).unwrap_or_else(|_| "[]".into());
    let alerts_json = serde_json::to_string(&alerts).unwrap_or_else(|_| "[]".into());
    tx.save_arconte_assessment(
        id,
        status,
        &validation_json,
        &alerts_json,
        warn_count(&alerts),
        qr_status,
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn date(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    /// A clean invoice: valid CUITs, 1000 + 210 = 1210, two lines of 500, a 14-digit CAE.
    fn row() -> ArconteDocumentRow {
        let now = Utc::now();
        ArconteDocumentRow {
            id: Uuid::now_v7(),
            code: "ARC-000001".into(),
            status: "review".into(),
            source: "upload".into(),
            source_reference: None,
            file_name: None,
            content_type: None,
            file_size: None,
            document_type: Some("Factura".into()),
            letter: Some("A".into()),
            point_of_sale: Some("0004".into()),
            document_number: Some("00001234".into()),
            issue_date: Some(date("2026-06-18")),
            due_date: None,
            supplier_name: Some("Ferretería Sur S.A.".into()),
            supplier_tax_id: Some("30-71234567-1".into()),
            supplier_foreign: false,
            buyer_name: Some("Comercial Sur Austral S.R.L.".into()),
            buyer_tax_id: Some("30-36151743-8".into()),
            payment_terms: None,
            currency: Some("ARS".into()),
            net_amount: Some("1000.00".into()),
            non_taxed_amount: Some("0.00".into()),
            vat_amount: Some("210.00".into()),
            perceptions_amount: Some("0.00".into()),
            total_amount: Some("1210.00".into()),
            cae: Some("70123456789012".into()),
            cae_due_date: Some(date("2026-06-28")),
            confidence: None,
            field_confidence: "{}".into(),
            corrected_fields: vec![],
            human_touched: false,
            qr_status: Some("verified".into()),
            fiscal_codes: None,
            notes: None,
            alert_count: 0,
            validation: "[]".into(),
            alerts: "[]".into(),
            error_message: None,
            processing_ms: None,
            model: None,
            approved_at: None,
            approved_by: None,
            exported_at: None,
            voided_at: None,
            voided_by: None,
            void_reason: None,
            created_by: None,
            created_at: now,
            updated_at: now,
            conversation_id: None,
        }
    }

    fn line(code: &str, price: &str, amount: &str) -> ArconteLineRow {
        ArconteLineRow {
            line_number: 1,
            code: Some(code.into()),
            description: Some(format!("Artículo {code}")),
            quantity: Some("1.0000".into()),
            unit: None,
            unit_price: Some(price.into()),
            vat_rate: None,
            amount: Some(amount.into()),
        }
    }

    fn two_lines() -> Vec<ArconteLineRow> {
        vec![
            line("A", "500.0000", "500.00"),
            line("B", "500.0000", "500.00"),
        ]
    }

    const OPTS: ValidationOptions = ValidationOptions {
        threshold: 85,
        fiscal_code: true,
    };

    fn run(d: &ArconteDocumentRow, lines: &[ArconteLineRow]) -> Vec<ArconteValidationCheck> {
        validate(d, lines, &OPTS, &Twin::Unique)
    }

    fn find<'a>(checks: &'a [ArconteValidationCheck], code: &str) -> &'a ArconteValidationCheck {
        checks
            .iter()
            .find(|c| c.code == code)
            .unwrap_or_else(|| panic!("no {code} in {checks:?}"))
    }

    fn sev(checks: &[ArconteValidationCheck], code: &str) -> ArconteSeverity {
        find(checks, code).severity
    }

    #[test]
    fn a_clean_invoice_passes_every_check_in_order() {
        let checks = run(&row(), &two_lines());
        let codes: Vec<&str> = checks.iter().map(|c| c.code.as_str()).collect();
        assert_eq!(
            codes,
            [
                "REQUIRED",
                "SUPPLIER_TAX_ID",
                "BUYER_TAX_ID",
                "TOTALS",
                "LINES",
                "CAE",
                "DUPLICATE",
                "CONFIDENCE",
                "QR"
            ]
        );
        assert!(
            checks.iter().all(|c| c.severity == ArconteSeverity::Ok),
            "{checks:?}"
        );
        assert_eq!(status_for(&checks), "validated");
    }

    #[test]
    fn the_tax_id_check_digit_is_modulo_11() {
        assert!(valid_tax_id("30-71234567-1"));
        assert!(valid_tax_id("30712345671"));
        assert!(valid_tax_id("30-36151743-8"));
        assert!(
            valid_tax_id("30000000090"),
            "11 - 0 mod 11 is check digit 0"
        );
        assert!(!valid_tax_id("30-71234567-8"), "wrong digit");
        assert!(!valid_tax_id("30000000040"), "a result of 10 never matches");
        assert!(!valid_tax_id("3071234567"), "10 digits");
        assert!(!valid_tax_id("307123456711"), "12 digits");
        assert!(!valid_tax_id(""));
    }

    #[test]
    fn a_cuit_fails_here_for_the_same_reason_as_in_the_web() {
        let vectors: Vec<Value> =
            serde_json::from_str(include_str!("../../../tests/fixtures/cuit_vectors.json"))
                .unwrap();
        assert!(!vectors.is_empty());
        for v in vectors {
            let number = |key: &str| v[key].as_u64().unwrap();
            let expected = match v["fault"].as_str() {
                None => None,
                Some("length") => Some(TaxIdFault::Length(number("digits") as usize)),
                Some("noValidDigit") => Some(TaxIdFault::NoValidDigit),
                Some("wrongDigit") => Some(TaxIdFault::WrongDigit {
                    expected: number("expected") as u32,
                    printed: number("printed") as u32,
                }),
                Some(other) => panic!("unknown fault {other}"),
            };
            assert_eq!(tax_id_fault(v["taxId"].as_str().unwrap()), expected, "{v}");
        }
    }

    #[test]
    fn the_cuit_message_says_which_digit_it_expected() {
        let mut d = row();
        d.supplier_tax_id = Some("30-71234567-9".into());
        let m = find(&run(&d, &two_lines()), "SUPPLIER_TAX_ID")
            .message
            .clone();
        assert!(m.contains("debería ser 1, no 9"), "{m}");
        assert!(m.starts_with("El CUIT 30-71234567-9 no es válido"), "{m}");
    }

    #[test]
    fn the_cuit_message_says_how_many_digits_it_has() {
        let mut d = row();
        d.supplier_tax_id = Some("30-7123456-7".into());
        let m = find(&run(&d, &two_lines()), "SUPPLIER_TAX_ID")
            .message
            .clone();
        assert!(
            m.starts_with("El CUIT tiene 10 dígitos y debe tener 11"),
            "{m}"
        );
        assert!(m.contains("revisá"), "{m}");
    }

    #[test]
    fn the_cuit_message_says_when_no_check_digit_exists() {
        let mut d = row();
        d.supplier_tax_id = Some("30000000040".into());
        let m = find(&run(&d, &two_lines()), "SUPPLIER_TAX_ID")
            .message
            .clone();
        assert!(m.contains("ningún dígito verificador es válido"), "{m}");
        assert!(m.contains("30-00000004-0"), "{m}");
    }

    #[test]
    fn a_wrong_supplier_cuit_is_an_error_and_a_wrong_buyer_cuit_a_warning() {
        let mut d = row();
        d.supplier_tax_id = Some("30-71234567-8".into());
        d.buyer_tax_id = Some("30-36151743-1".into());
        let checks = run(&d, &two_lines());
        let supplier = find(&checks, "SUPPLIER_TAX_ID");
        assert_eq!(supplier.severity, ArconteSeverity::Error);
        assert_eq!(
            supplier.message,
            "El CUIT 30-71234567-8 no es válido: con esos primeros 10 dígitos el dígito verificador debería ser 1, no 8. Revisá que esté bien leído; si en la factura figura así, el CUIT impreso es incorrecto y conviene pedirle al proveedor que la corrija."
        );
        assert_eq!(supplier.field.as_deref(), Some("supplierTaxId"));
        let buyer = find(&checks, "BUYER_TAX_ID");
        assert_eq!(buyer.severity, ArconteSeverity::Warn);
        assert_eq!(
            buyer.message,
            "El CUIT 30-36151743-1 no es válido: con esos primeros 10 dígitos el dígito verificador debería ser 8, no 1. Revisá que esté bien leído; si en la factura figura así, el CUIT del comprador impreso es incorrecto."
        );
        assert_eq!(buyer.field.as_deref(), Some("buyerTaxId"));
        assert_eq!(status_for(&checks), "review");
        d.buyer_tax_id = None;
        assert!(run(&d, &[]).iter().all(|c| c.code != "BUYER_TAX_ID"));
    }

    #[test]
    fn a_foreign_supplier_is_not_asked_for_a_cuit() {
        let mut d = row();
        d.supplier_foreign = true;
        d.supplier_tax_id = Some("EIN 99-4690650".into());
        d.cae = None;
        let checks = run(&d, &two_lines());
        assert_eq!(sev(&checks, "SUPPLIER_TAX_ID"), ArconteSeverity::Ok);
        assert_eq!(sev(&checks, "REQUIRED"), ArconteSeverity::Ok);
        assert!(
            checks.iter().all(|c| c.code != "CAE" && c.code != "QR"),
            "{checks:?}"
        );
        d.supplier_tax_id = None;
        let checks = run(&d, &two_lines());
        assert_eq!(sev(&checks, "SUPPLIER_TAX_ID"), ArconteSeverity::Warn);
        assert_eq!(sev(&checks, "REQUIRED"), ArconteSeverity::Ok);
    }

    #[test]
    fn missing_required_data_is_an_error_naming_what_is_missing() {
        let mut d = row();
        d.supplier_name = None;
        d.document_number = Some("  ".into());
        d.issue_date = None;
        d.total_amount = None;
        let checks = run(&d, &[]);
        let required = find(&checks, "REQUIRED");
        assert_eq!(required.severity, ArconteSeverity::Error);
        assert_eq!(
            required.message,
            "No se pudo leer: Proveedor, Número, Fecha de emisión, Total."
        );
        // The total is only required in an invoice.
        d.document_type = Some("Remito".into());
        let checks = run(&d, &[]);
        assert_eq!(
            find(&checks, "REQUIRED").message,
            "No se pudo leer: Proveedor, Número, Fecha de emisión."
        );
    }

    #[test]
    fn totals_are_checked_with_a_one_peso_or_half_per_mille_tolerance() {
        let with_total = |total: &str| {
            let mut d = row();
            d.total_amount = Some(total.into());
            run(&d, &[])
        };
        assert_eq!(sev(&with_total("1210.00"), "TOTALS"), ArconteSeverity::Ok);
        assert_eq!(
            sev(&with_total("1211.00"), "TOTALS"),
            ArconteSeverity::Ok,
            "1.00 is within"
        );
        assert_eq!(sev(&with_total("1209.00"), "TOTALS"), ArconteSeverity::Ok);
        let bad = with_total("1211.01");
        assert_eq!(sev(&bad, "TOTALS"), ArconteSeverity::Error, "1.01 is not");
        assert_eq!(
            find(&bad, "TOTALS").message,
            "Subtotal + impuestos = total: calculado $ 1.210,00, leído $ 1.211,01, diferencia $ 1,01."
        );
        assert_eq!(find(&bad, "TOTALS").field.as_deref(), Some("totalAmount"));
        // A big total forgives 0.05 % (half up to the cent) instead of one peso.
        let big = |net: &str, vat: &str, total: &str| {
            let mut d = row();
            d.net_amount = Some(net.into());
            d.vat_amount = Some(vat.into());
            d.total_amount = Some(total.into());
            run(&d, &[])
        };
        assert_eq!(
            sev(&big("82644.63", "17355.37", "100050.03"), "TOTALS"),
            ArconteSeverity::Ok,
            "0.05 % of 100050.03 is 50.03"
        );
        assert_eq!(
            sev(&big("82644.63", "17355.37", "100050.04"), "TOTALS"),
            ArconteSeverity::Error
        );
    }

    #[test]
    fn totals_without_a_breakdown_are_taken_as_they_are_and_perceptions_count() {
        let mut d = row();
        d.net_amount = None;
        d.non_taxed_amount = None;
        d.vat_amount = None;
        d.total_amount = Some("999.00".into());
        let checks = run(&d, &[]);
        let totals = find(&checks, "TOTALS");
        assert_eq!(totals.severity, ArconteSeverity::Ok);
        assert_eq!(
            totals.message,
            "El documento no desglosa impuestos: se toma el total tal cual."
        );
        d.total_amount = None;
        assert!(run(&d, &[]).iter().all(|c| c.code != "TOTALS"));
        // Non taxed and perceptions are part of the sum.
        let mut d = row();
        d.non_taxed_amount = Some("50.00".into());
        d.perceptions_amount = Some("30.00".into());
        d.total_amount = Some("1290.00".into());
        assert_eq!(sev(&run(&d, &[]), "TOTALS"), ArconteSeverity::Ok);
    }

    #[test]
    fn lines_must_add_up_to_the_subtotal_or_the_total() {
        let mut d = row();
        let ok = run(&d, &two_lines());
        assert_eq!(
            find(&ok, "LINES").message,
            "2 renglones suman $ 1.000,00, igual al subtotal."
        );
        let on_total = vec![line("A", "1210.0000", "1210.00")];
        let checks = run(&d, &on_total);
        assert_eq!(
            find(&checks, "LINES").message,
            "1 renglón suma $ 1.210,00, igual al total."
        );
        let bad = vec![line("A", "10.0000", "10.00"), line("B", "5.0000", "5.00")];
        let checks = run(&d, &bad);
        assert_eq!(sev(&checks, "LINES"), ArconteSeverity::Warn);
        assert_eq!(
            find(&checks, "LINES").message,
            "2 renglones suman $ 15,00 y no coinciden con el subtotal ($ 1.000,00) ni con el total ($ 1.210,00)."
        );
        // No lines: a warning for an invoice, nothing for a remito.
        assert_eq!(
            find(&run(&d, &[]), "LINES").message,
            "No se leyeron renglones."
        );
        d.document_type = Some("Remito".into());
        assert!(run(&d, &[]).iter().all(|c| c.code != "LINES"));
        // Within the tolerance of one peso.
        d.document_type = Some("Factura".into());
        let near = vec![line("A", "1001.0000", "1001.00")];
        assert_eq!(sev(&run(&d, &near), "LINES"), ArconteSeverity::Ok);
        let far = vec![line("A", "1001.0100", "1001.01")];
        assert_eq!(sev(&run(&d, &far), "LINES"), ArconteSeverity::Warn);
    }

    fn rated(rate: &str, amount: &str) -> ArconteLineRow {
        let mut l = line("A", amount, amount);
        l.vat_rate = Some(rate.into());
        l
    }

    /// Net, VAT and total as read, plus perceptions.
    fn taxed(net: &str, vat: &str, perceptions: &str, total: &str) -> ArconteDocumentRow {
        let mut d = row();
        d.net_amount = Some(net.into());
        d.vat_amount = Some(vat.into());
        d.perceptions_amount = Some(perceptions.into());
        d.total_amount = Some(total.into());
        d
    }

    fn no_vat_check(d: &ArconteDocumentRow, lines: &[ArconteLineRow]) -> bool {
        run(d, lines).iter().all(|c| c.code != "VAT")
    }

    #[test]
    fn a_vat_that_is_not_the_rate_of_the_lines_blocks_the_approval() {
        let d = taxed("262500.00", "51125.00", "11875.00", "325500.00");
        let lines = [rated("21", "178500.00"), rated("21.00", "84000.00")];
        let checks = run(&d, &lines);
        let vat = find(&checks, "VAT");
        assert_eq!(vat.severity, ArconteSeverity::Error);
        assert_eq!(vat.field.as_deref(), Some("vatAmount"));
        assert_eq!(
            vat.message,
            "El 21 % de $ 262.500,00 es $ 55.125,00 y se leyó $ 51.125,00."
        );
        assert_eq!(sev(&checks, "TOTALS"), ArconteSeverity::Ok);
        assert_eq!(status_for(&checks), "review");

        let right = taxed("262500.00", "55125.00", "11875.00", "329500.00");
        let checks = run(&right, &lines);
        let vat = find(&checks, "VAT");
        assert_eq!(vat.severity, ArconteSeverity::Ok);
        assert_eq!(
            vat.message,
            "El IVA coincide con los renglones: $ 55.125,00."
        );
    }

    #[test]
    fn the_vat_tolerance_is_the_one_of_the_totals() {
        let lines = [rated("21", "1000.00")];
        let with_vat = |vat: &str| {
            let d = taxed("1000.00", vat, "0.00", "1210.00");
            sev(&run(&d, &lines), "VAT")
        };
        assert_eq!(with_vat("211.00"), ArconteSeverity::Ok, "1.00 is within");
        assert_eq!(with_vat("209.00"), ArconteSeverity::Ok);
        assert_eq!(with_vat("211.01"), ArconteSeverity::Error, "1.01 is not");
        assert_eq!(with_vat("208.99"), ArconteSeverity::Error);
        // 0.05 % of a big total: 162.75 for 325500.
        let big = [rated("21", "262500.00")];
        let d = taxed("262500.00", "55287.75", "11875.00", "325500.00");
        assert_eq!(sev(&run(&d, &big), "VAT"), ArconteSeverity::Ok);
        let d = taxed("262500.00", "55287.76", "11875.00", "325500.00");
        assert_eq!(sev(&run(&d, &big), "VAT"), ArconteSeverity::Error);
    }

    #[test]
    fn a_non_taxed_amount_outside_the_lines_does_not_switch_the_vat_check_off() {
        let mut d = taxed("1000.00", "100.00", "0.00", "1300.00");
        d.non_taxed_amount = Some("200.00".into());
        let checks = run(&d, &[rated("21", "1000.00")]);
        assert_eq!(sev(&checks, "VAT"), ArconteSeverity::Error);
        assert_eq!(sev(&checks, "TOTALS"), ArconteSeverity::Ok);

        // The non-taxed part may also be a line of its own.
        let mut d = taxed("1000.00", "210.00", "0.00", "1410.00");
        d.non_taxed_amount = Some("200.00".into());
        let lines = [rated("21", "1000.00"), rated("0", "200.00")];
        assert_eq!(sev(&run(&d, &lines), "VAT"), ArconteSeverity::Ok);
    }

    #[test]
    fn rates_that_were_not_read_do_not_accuse_the_vat() {
        let zero = [rated("0", "1000.00"), rated("0.00", "500.00")];
        let d = taxed("1500.00", "315.00", "0.00", "1815.00");
        assert!(no_vat_check(&d, &zero), "every rate is 0 and VAT was read");
        // Exempt lines with no VAT are a check that passes.
        let d = taxed("1500.00", "0.00", "0.00", "1500.00");
        assert_eq!(sev(&run(&d, &zero), "VAT"), ArconteSeverity::Ok);
        // One rate read is enough to check.
        let d = taxed("1500.00", "315.00", "0.00", "1815.00");
        let mixed = [rated("21", "1000.00"), rated("0", "500.00")];
        assert_eq!(sev(&run(&d, &mixed), "VAT"), ArconteSeverity::Error);
    }

    #[test]
    fn a_b_or_c_invoice_without_itemized_vat_is_not_checked() {
        let lines = [rated("21", "1000.00")];
        let with_letter = |letter: Option<&str>, vat: &str| {
            let mut d = taxed("1000.00", vat, "0.00", "1000.00");
            d.letter = letter.map(str::to_string);
            run(&d, &lines)
        };
        for letter in ["B", "C"] {
            assert!(
                with_letter(Some(letter), "0.00")
                    .iter()
                    .all(|c| c.code != "VAT"),
                "{letter}"
            );
            // A VAT that was itemized is still checked.
            assert_eq!(
                sev(&with_letter(Some(letter), "100.00"), "VAT"),
                ArconteSeverity::Error,
                "{letter}"
            );
        }
        for letter in [Some("A"), Some("M"), None] {
            assert_eq!(
                sev(&with_letter(letter, "0.00"), "VAT"),
                ArconteSeverity::Error,
                "{letter:?}"
            );
        }
    }

    #[test]
    fn several_rates_are_added_up_by_rate() {
        let lines = [rated("21", "1000.00"), rated("10.5", "1000.00")];
        let d = taxed("2000.00", "315.00", "0.00", "2315.00");
        assert_eq!(sev(&run(&d, &lines), "VAT"), ArconteSeverity::Ok);
        let d = taxed("2000.00", "420.00", "0.00", "2420.00");
        let checks = run(&d, &lines);
        assert_eq!(sev(&checks, "VAT"), ArconteSeverity::Error);
        assert_eq!(
            find(&checks, "VAT").message,
            "Según los renglones el IVA es $ 315,00 y se leyó $ 420,00."
        );
        // A rate with decimals is written the Argentine way.
        let d = taxed("1000.00", "210.00", "0.00", "1210.00");
        assert_eq!(
            find(&run(&d, &[rated("10.50", "1000.00")]), "VAT").message,
            "El 10,5 % de $ 1.000,00 es $ 105,00 y se leyó $ 210,00."
        );
    }

    #[test]
    fn the_vat_is_only_checked_on_an_invoice_with_rated_lines_that_match_the_net() {
        let d = taxed("1000.00", "100.00", "0.00", "1100.00");
        let lines = [rated("21", "1000.00")];
        assert_eq!(sev(&run(&d, &lines), "VAT"), ArconteSeverity::Error);

        assert!(no_vat_check(&d, &[]), "no lines");
        assert!(no_vat_check(
            &d,
            &[rated("21", "500.00"), line("B", "500", "500.00")]
        ));
        let mut no_amount = rated("21", "1000.00");
        no_amount.amount = None;
        assert!(no_vat_check(&d, &[rated("21", "1000.00"), no_amount]));
        assert!(
            no_vat_check(&d, &[rated("21", "1100.00")]),
            "the lines match the total, not the net"
        );
        assert!(no_vat_check(&d, &[rated("21", "700.00")]));
        let mut no_net = d.clone();
        no_net.net_amount = None;
        assert!(no_vat_check(&no_net, &lines));
        let mut unread = d.clone();
        unread.vat_amount = None;
        assert!(no_vat_check(&unread, &lines));
        for kind in ["Remito", "OrdenCompra", "Recibo", "Otro"] {
            let mut other = d.clone();
            other.document_type = Some(kind.into());
            assert!(no_vat_check(&other, &lines), "{kind}");
        }
        for kind in ["NotaCredito", "NotaDebito"] {
            let mut invoice = d.clone();
            invoice.document_type = Some(kind.into());
            assert_eq!(sev(&run(&invoice, &lines), "VAT"), ArconteSeverity::Error);
        }
        let mut foreign = d.clone();
        foreign.supplier_foreign = true;
        assert_eq!(sev(&run(&foreign, &lines), "VAT"), ArconteSeverity::Error);
    }

    #[test]
    fn an_invoice_without_currency_is_missing_a_required_datum() {
        for currency in [None, Some("  ".to_string())] {
            let mut d = row();
            d.currency = currency;
            let checks = run(&d, &two_lines());
            let required = find(&checks, "REQUIRED");
            assert_eq!(required.severity, ArconteSeverity::Error);
            assert_eq!(required.message, "No se pudo leer: Moneda.");
            assert_eq!(status_for(&checks), "review");
            d.document_type = Some("Remito".into());
            assert_eq!(sev(&run(&d, &[]), "REQUIRED"), ArconteSeverity::Ok);
        }
    }

    #[test]
    fn the_cae_needs_14_digits_and_must_not_expire_before_the_issue_date() {
        let with_cae = |cae: Option<&str>| {
            let mut d = row();
            d.cae = cae.map(str::to_string);
            run(&d, &[])
        };
        let c14 = with_cae(Some("70123456789012"));
        assert_eq!(find(&c14, "CAE").message, "CAE de 14 dígitos.");
        assert_eq!(sev(&c14, "CAE"), ArconteSeverity::Ok);
        let c13 = with_cae(Some("7012345678901"));
        assert_eq!(sev(&c13, "CAE"), ArconteSeverity::Warn);
        assert_eq!(
            find(&c13, "CAE").message,
            "El CAE debería tener 14 dígitos y se leyeron 13."
        );
        assert_eq!(find(&c13, "CAE").field.as_deref(), Some("cae"));
        assert_eq!(
            find(&with_cae(Some("701234567890123")), "CAE").message,
            "El CAE debería tener 14 dígitos y se leyeron 15."
        );
        assert_eq!(
            find(&with_cae(Some("7012-3456-7890-12")), "CAE").severity,
            ArconteSeverity::Ok,
            "only the digits count"
        );
        assert_eq!(
            find(&with_cae(None), "CAE").message,
            "No se leyó el CAE del documento."
        );
        let mut d = row();
        d.cae_due_date = Some(date("2026-06-17"));
        let expired = run(&d, &[]);
        assert_eq!(sev(&expired, "CAE"), ArconteSeverity::Warn);
        assert_eq!(
            find(&expired, "CAE").message,
            "El CAE vence antes de la fecha de emisión."
        );
        assert_eq!(find(&expired, "CAE").field.as_deref(), Some("caeDueDate"));
        d.cae_due_date = Some(date("2026-06-18"));
        assert_eq!(
            sev(&run(&d, &[]), "CAE"),
            ArconteSeverity::Ok,
            "due the same day is fine"
        );
        d.document_type = Some("Recibo".into());
        d.cae = None;
        assert!(
            run(&d, &[]).iter().all(|c| c.code != "CAE"),
            "only invoices carry a CAE"
        );
    }

    #[test]
    fn a_twin_is_an_error_and_no_twin_or_the_feature_off_is_quiet() {
        let d = row();
        let dup = validate(&d, &[], &OPTS, &Twin::Of("ARC-000007".into()));
        let check = find(&dup, "DUPLICATE");
        assert_eq!(check.severity, ArconteSeverity::Error);
        assert_eq!(
            check.message,
            "ARC-000007 ya existe con el mismo CUIT, tipo, punto de venta y número."
        );
        assert_eq!(status_for(&dup), "review");
        let unique = validate(&d, &[], &OPTS, &Twin::Unique);
        assert_eq!(find(&unique, "DUPLICATE").severity, ArconteSeverity::Ok);
        let skipped = validate(&d, &[], &OPTS, &Twin::Skipped);
        assert!(skipped.iter().all(|c| c.code != "DUPLICATE"));
    }

    #[test]
    fn confidence_lists_only_fields_with_a_value_below_the_threshold() {
        let mut d = row();
        d.field_confidence =
            r#"{"documentNumber": 60, "totalAmount": 85, "issueDate": 84.9, "dueDate": 10, "cae": 99}"#
                .into();
        let checks = run(&d, &two_lines());
        let c = find(&checks, "CONFIDENCE");
        assert_eq!(c.severity, ArconteSeverity::Warn);
        assert_eq!(
            c.message,
            "Por debajo del umbral de 85%: Número (60%), Fecha de emisión (84%)."
        );
        assert_eq!(status_for(&checks), "review");
        // At the threshold is fine; a field with no value (dueDate) is not listed.
        d.field_confidence = r#"{"totalAmount": 85, "dueDate": 10}"#.into();
        let checks = run(&d, &two_lines());
        assert_eq!(
            find(&checks, "CONFIDENCE").message,
            "Todos los campos superan el umbral de 85%."
        );
        assert_eq!(status_for(&checks), "validated");
        // The threshold is the setting's.
        let strict = ValidationOptions {
            threshold: 86,
            ..OPTS
        };
        let checks = validate(&d, &two_lines(), &strict, &Twin::Unique);
        assert_eq!(
            find(&checks, "CONFIDENCE").message,
            "Por debajo del umbral de 86%: Total (85%)."
        );
    }

    #[test]
    fn the_fiscal_code_check_depends_on_the_feature_and_the_qr_status() {
        let mut d = row();
        d.qr_status = None;
        let warn = run(&d, &[]);
        assert_eq!(sev(&warn, "QR"), ArconteSeverity::Warn);
        assert_eq!(
            find(&warn, "QR").message,
            "No se encontró un código QR fiscal en el documento."
        );
        assert_eq!(
            status_for(&warn),
            "validated",
            "a QR warning does not need a person"
        );
        d.qr_status = Some("not_found".into());
        assert_eq!(sev(&run(&d, &[]), "QR"), ArconteSeverity::Warn);
        d.qr_status = Some("corrected".into());
        assert_eq!(sev(&run(&d, &[]), "QR"), ArconteSeverity::Ok);
        d.qr_status = Some("conflict".into());
        assert_eq!(sev(&run(&d, &[]), "QR"), ArconteSeverity::Warn);
        d.qr_status = Some("too_large".into());
        assert!(run(&d, &[]).iter().all(|c| c.code != "QR"));
        d.qr_status = None;
        let off = ValidationOptions {
            fiscal_code: false,
            ..OPTS
        };
        assert!(
            validate(&d, &[], &off, &Twin::Unique)
                .iter()
                .all(|c| c.code != "QR")
        );
    }

    #[test]
    fn the_fiscal_code_is_compared_field_by_field() {
        let mut d = row();
        let code = |changes: &[(&str, serde_json::Value)]| {
            let mut code = serde_json::json!({
                "issueDate": "2026-06-18", "supplierTaxId": "30-71234567-1", "pointOfSale": 4,
                "typeCode": 1, "documentNumber": 1234, "totalAmount": "1210.00",
                "currency": "ARS", "buyerTaxId": "30-36151743-8", "cae": "70123456789012"
            });
            for (key, value) in changes {
                code[*key] = value.clone();
            }
            code
        };
        let said = |d: &ArconteDocumentRow| -> Vec<(Option<String>, String)> {
            run(d, &[])
                .into_iter()
                .filter(|c| c.code == "QR" && c.severity == ArconteSeverity::Warn)
                .map(|c| (c.field, c.message))
                .collect()
        };
        let one = |changes: &[(&str, serde_json::Value)], d: &mut ArconteDocumentRow| {
            d.fiscal_codes = Some(serde_json::json!([code(changes)]).to_string());
        };
        one(&[], &mut d);
        assert_eq!(sev(&run(&d, &[]), "QR"), ArconteSeverity::Ok);
        for (key, value, field, message) in [
            (
                "typeCode",
                serde_json::json!(3),
                "documentType",
                "Tipo de documento: se leyó Factura y el código QR dice Nota de crédito.",
            ),
            (
                "typeCode",
                serde_json::json!(6),
                "letter",
                "Letra: se leyó A y el código QR dice B.",
            ),
            (
                "supplierTaxId",
                serde_json::json!("30-71234567-9"),
                "supplierTaxId",
                "CUIT del proveedor: se leyó 30-71234567-1 y el código QR dice 30-71234567-9.",
            ),
            (
                "buyerTaxId",
                serde_json::json!("30-36151743-9"),
                "buyerTaxId",
                "CUIT del cliente: se leyó 30-36151743-8 y el código QR dice 30-36151743-9.",
            ),
            (
                "pointOfSale",
                serde_json::json!(5),
                "pointOfSale",
                "Punto de venta: se leyó 0004 y el código QR dice 5.",
            ),
            (
                "documentNumber",
                serde_json::json!(1235),
                "documentNumber",
                "Número: se leyó 00001234 y el código QR dice 1235.",
            ),
            (
                "issueDate",
                serde_json::json!("2026-06-19"),
                "issueDate",
                "Fecha de emisión: se leyó 18/06/2026 y el código QR dice 19/06/2026.",
            ),
            (
                "currency",
                serde_json::json!("USD"),
                "currency",
                "Moneda: se leyó ARS y el código QR dice USD.",
            ),
            (
                "totalAmount",
                serde_json::json!("1210.01"),
                "totalAmount",
                "Total: se leyó $ 1.210,00 y el código QR dice $ 1.210,01.",
            ),
            (
                "cae",
                serde_json::json!("70123456789013"),
                "cae",
                "CAE: se leyó 70123456789012 y el código QR dice 70123456789013.",
            ),
        ] {
            one(&[(key, value)], &mut d);
            assert_eq!(said(&d), [(Some(field.to_string()), message.to_string())]);
        }
        // Unknown type and currency, and no buyer: nothing to compare them with.
        one(
            &[
                ("typeCode", serde_json::json!(999)),
                ("currency", serde_json::Value::Null),
                ("buyerTaxId", serde_json::Value::Null),
            ],
            &mut d,
        );
        assert_eq!(said(&d), []);
        // The A invoice with a legend keeps the code of the old M ones.
        one(&[("typeCode", serde_json::json!(51))], &mut d);
        assert_eq!(said(&d), []);
        // The codes of several invoices in one file: the closest one counts.
        d.fiscal_codes = Some(
            serde_json::json!([
                code(&[
                    ("documentNumber", serde_json::json!(9)),
                    ("totalAmount", serde_json::json!("5.00"))
                ]),
                code(&[])
            ])
            .to_string(),
        );
        assert_eq!(said(&d), []);
        // A peso invoice prints no currency, and some models read a credit note as negative.
        one(&[], &mut d);
        d.currency = None;
        d.total_amount = Some("-1210.00".into());
        assert_eq!(said(&d), []);
        one(&[("currency", serde_json::json!("USD"))], &mut d);
        assert_eq!(
            said(&d),
            [(
                Some("currency".into()),
                "Moneda: no se leyó y el código QR dice USD.".into()
            )]
        );
        d.currency = Some("ARS".into());
        // What the model did not read, and a type it misread: compared all the same.
        one(&[], &mut d);
        d.total_amount = None;
        d.document_type = Some("Remito".into());
        assert_eq!(
            said(&d),
            [
                (
                    Some("documentType".into()),
                    "Tipo de documento: se leyó Remito y el código QR dice Factura.".into()
                ),
                (
                    Some("totalAmount".into()),
                    "Total: no se leyó y el código QR dice $ 1.210,00.".into()
                ),
            ]
        );
    }

    #[test]
    fn an_error_or_a_doubtful_field_sends_the_document_to_a_person() {
        let c = |code: &str, severity| ArconteValidationCheck {
            code: code.into(),
            severity,
            message: String::new(),
            field: None,
        };
        use ArconteSeverity::{Error, Ok, Warn};
        assert_eq!(
            status_for(&[c("CAE", Warn), c("LINES", Warn), c("CONFIDENCE", Ok)]),
            "validated"
        );
        assert_eq!(status_for(&[c("TOTALS", Error)]), "review");
        assert_eq!(status_for(&[c("CONFIDENCE", Warn)]), "review");
        assert_eq!(status_for(&[c("QR", Warn)]), "validated", "no code");
        let differs = ArconteValidationCheck {
            field: Some("totalAmount".into()),
            ..c("QR", Warn)
        };
        assert_eq!(status_for(&[differs]), "review");
        assert_eq!(status_for(&[]), "validated");
    }

    #[test]
    fn the_reread_note_is_the_only_entry_kept_from_the_stored_validation() {
        let stored = r#"[{"code":"REREAD","severity":"WARN","message":"Relectura con x."},
                         {"code":"TOTALS","severity":"ERROR","message":"viejo"}]"#;
        let kept = reread_notes(stored);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].code, "REREAD");
        assert_eq!(kept[0].message, "Relectura con x.");
        assert!(reread_notes("not json").is_empty());
        assert!(reread_notes("[]").is_empty());
    }

    #[test]
    fn money_is_written_the_argentine_way() {
        assert_eq!(money(12_105_000), "$ 1.210,50");
        assert_eq!(money(0), "$ 0,00");
        assert_eq!(money(5), "$ 0,00");
        assert_eq!(money(50), "$ 0,01", "half a cent rounds up");
        assert_eq!(money(12_345_678_900), "$ 1.234.567,89");
        assert_eq!(money(-12_105_000), "-$ 1.210,50");
        assert_eq!(money(10_000_000_000), "$ 1.000.000,00");
        assert_eq!(parse_amount(Some("1210.5")), Some(12_105_000));
        assert_eq!(parse_amount(Some("-0.0050")), Some(-50));
        assert_eq!(parse_amount(Some("0.00005")), Some(1));
        assert_eq!(parse_amount(Some("x")), None);
        assert_eq!(parse_amount(None), None);
    }

    // ── Alerts ────────────────────────────────────────────────────────────────────────────────

    const ALERTS: AlertOptions = AlertOptions {
        amount_percent: 30,
        price_percent: 10,
        old_days: 180,
        due_soon_days: 7,
    };

    fn hist(code: &str, issued: &str, total: &str) -> ArconteHistoryRow {
        ArconteHistoryRow {
            id: Uuid::now_v7(),
            code: code.into(),
            document_type: Some("Factura".into()),
            point_of_sale: Some("0004".into()),
            document_number: Some(format!("n-{code}")),
            issue_date: Some(date(issued)),
            total_amount: Some(total.into()),
            currency: Some("ARS".into()),
            lines: vec![],
        }
    }

    fn alerts_of(
        d: &ArconteDocumentRow,
        lines: &[ArconteLineRow],
        history: &[ArconteHistoryRow],
    ) -> Vec<ArconteAlert> {
        compute_alerts(d, lines, history, date("2026-06-20"), &ALERTS)
    }

    fn codes(alerts: &[ArconteAlert]) -> Vec<&str> {
        alerts.iter().map(|a| a.code.as_str()).collect()
    }

    #[test]
    fn a_future_date_warns_and_an_old_one_informs_only_past_the_limit() {
        let mut d = row();
        d.issue_date = Some(date("2026-06-21"));
        let future = alerts_of(&d, &[], &[hist("ARC-1", "2026-01-01", "1.00")]);
        assert_eq!(future[0].code, "FUTURE_DATE");
        assert_eq!(future[0].level, ArconteAlertLevel::Warn);
        assert_eq!(future[0].message, "La fecha de emisión es posterior a hoy.");
        d.issue_date = Some(date("2026-06-20"));
        assert!(
            !codes(&alerts_of(&d, &[], &[hist("ARC-1", "2026-01-01", "1.00")]))
                .contains(&"FUTURE_DATE")
        );
        // 180 days old is not old; 181 is (OLD_DATE is info).
        d.issue_date = Some(date("2025-12-22"));
        assert!(
            !codes(&alerts_of(&d, &[], &[hist("ARC-1", "2025-01-01", "1.00")]))
                .contains(&"OLD_DATE")
        );
        d.issue_date = Some(date("2025-12-21"));
        let old = alerts_of(&d, &[], &[hist("ARC-1", "2025-01-01", "1.00")]);
        assert_eq!(old[0].code, "OLD_DATE");
        assert_eq!(old[0].level, ArconteAlertLevel::Info);
        assert_eq!(old[0].message, "Se emitió hace 181 días.");
        assert_eq!(warn_count(&old), 0);
    }

    #[test]
    fn a_supplier_without_history_is_new_and_without_a_tax_id_nothing_is_compared() {
        let d = row();
        let alerts = alerts_of(&d, &[], &[]);
        assert_eq!(codes(&alerts), ["NEW_SUPPLIER"]);
        assert_eq!(alerts[0].level, ArconteAlertLevel::Info);
        assert_eq!(
            alerts[0].message,
            "Es el primer documento de este proveedor."
        );
        let mut none = row();
        none.supplier_tax_id = None;
        assert!(alerts_of(&none, &[], &[]).is_empty());
    }

    #[test]
    fn the_same_amount_and_date_with_another_number_is_a_twin() {
        let d = row();
        let mut twin = hist("ARC-9", "2026-06-18", "1210.00");
        let alerts = alerts_of(&d, &[], &[twin.clone()]);
        assert_eq!(codes(&alerts), ["TWIN"]);
        assert_eq!(alerts[0].level, ArconteAlertLevel::Warn);
        assert!(alerts[0].message.contains("ARC-9"), "{}", alerts[0].message);
        // The same number is the DUPLICATE validation's business, not a twin.
        twin.document_number = d.document_number.clone();
        assert!(alerts_of(&d, &[], &[twin.clone()]).is_empty());
        // Another amount, date or type is not a twin.
        for (total, issued, kind) in [
            ("1210.01", "2026-06-18", "Factura"),
            ("1210.00", "2026-06-17", "Factura"),
            ("1210.00", "2026-06-18", "NotaCredito"),
        ] {
            let mut other = hist("ARC-9", issued, total);
            other.document_type = Some(kind.into());
            assert!(!codes(&alerts_of(&d, &[], &[other])).contains(&"TWIN"));
        }
    }

    fn amount_history(totals: &[&str]) -> Vec<ArconteHistoryRow> {
        totals
            .iter()
            .enumerate()
            .map(|(i, t)| hist(&format!("ARC-{i}"), &format!("2026-05-{:02}", 20 - i), t))
            .collect()
    }

    #[test]
    fn an_amount_at_the_threshold_above_the_average_warns() {
        let mut d = row();
        // Average of 1000 and 1000 is 1000; 1300 is +30 %, the threshold.
        d.total_amount = Some("1300.00".into());
        let alerts = alerts_of(&d, &[], &amount_history(&["1000.00", "1000.00"]));
        assert_eq!(codes(&alerts), ["AMOUNT"]);
        assert_eq!(alerts[0].level, ArconteAlertLevel::Warn);
        assert_eq!(
            alerts[0].message,
            "El total está 30% por encima del promedio de los 2 documentos anteriores de este proveedor ($ 1.000,00)."
        );
        assert_eq!(alerts[0].field.as_deref(), Some("totalAmount"));
        assert_eq!(warn_count(&alerts), 1);
        // 29.9 % rounds to 30 (half up) and still warns; 29.4 % does not.
        d.total_amount = Some("1299.00".into());
        assert_eq!(
            codes(&alerts_of(
                &d,
                &[],
                &amount_history(&["1000.00", "1000.00"])
            )),
            ["AMOUNT"]
        );
        d.total_amount = Some("1294.00".into());
        assert!(alerts_of(&d, &[], &amount_history(&["1000.00", "1000.00"])).is_empty());
    }

    #[test]
    fn the_amount_average_needs_two_documents_and_uses_the_last_six_of_the_same_kind() {
        let mut d = row();
        d.total_amount = Some("5000.00".into());
        assert!(
            alerts_of(&d, &[], &amount_history(&["1000.00"])).is_empty(),
            "one is no average"
        );
        // Only the 6 most recent count: the old 100000 is out of the average.
        let alerts = alerts_of(
            &d,
            &[],
            &amount_history(&[
                "1000.00",
                "1000.00",
                "1000.00",
                "1000.00",
                "1000.00",
                "1000.00",
                "100000.00",
            ]),
        );
        assert!(
            alerts[0].message.contains("de los 6 documentos"),
            "{}",
            alerts[0].message
        );
        assert!(
            alerts[0].message.contains("$ 1.000,00"),
            "{}",
            alerts[0].message
        );
        // Another currency or type is not compared.
        let mut usd = amount_history(&["1000.00", "1000.00"]);
        usd.iter_mut().for_each(|h| h.currency = Some("USD".into()));
        assert!(alerts_of(&d, &[], &usd).is_empty());
        let mut nc = amount_history(&["1000.00", "1000.00"]);
        nc.iter_mut()
            .for_each(|h| h.document_type = Some("NotaCredito".into()));
        assert!(alerts_of(&d, &[], &nc).is_empty());
        // Nor are documents issued after this one.
        let mut later = amount_history(&["1000.00", "1000.00"]);
        later
            .iter_mut()
            .for_each(|h| h.issue_date = Some(date("2026-06-19")));
        assert!(alerts_of(&d, &[], &later).is_empty());
    }

    fn priced(code: &str, price: &str) -> ArconteHistoryRow {
        let mut h = hist("ARC-5", "2026-04-14", "1.00");
        h.lines = vec![
            vantegrate_core_store::arconte_documents::ArconteHistoryLine {
                code: Some(code.into()),
                description: None,
                unit_price: price.into(),
            },
        ];
        h
    }

    #[test]
    fn a_unit_price_at_the_threshold_above_the_last_time_warns() {
        let d = row();
        let history = [priced("A", "100.0000")];
        // +10 % exactly is the threshold: warns; +9 % does not.
        let alerts = alerts_of(&d, &[line("A", "110.0000", "110.00")], &history);
        assert_eq!(codes(&alerts), ["PRICE"]);
        assert_eq!(alerts[0].level, ArconteAlertLevel::Warn);
        assert_eq!(
            alerts[0].message,
            "«Artículo A»: subió 10% desde el 14/04/2026 ($ 100,00 → $ 110,00)."
        );
        assert!(alerts_of(&d, &[line("A", "109.0000", "109.00")], &history).is_empty());
        // The key is the code; an item never billed before is not compared.
        assert!(alerts_of(&d, &[line("Z", "999.0000", "999.00")], &history).is_empty());
    }

    #[test]
    fn at_most_three_price_rises_are_detailed_and_the_rest_counted() {
        let d = row();
        let mut h = hist("ARC-5", "2026-04-14", "1.00");
        for c in ["A", "B", "C", "D", "E"] {
            h.lines.push(
                vantegrate_core_store::arconte_documents::ArconteHistoryLine {
                    code: Some(c.into()),
                    description: None,
                    unit_price: "10.0000".into(),
                },
            );
        }
        let lines: Vec<ArconteLineRow> = ["A", "B", "C", "D", "E"]
            .iter()
            .map(|c| line(c, "20.0000", "20.00"))
            .collect();
        let alerts = alerts_of(&d, &lines, &[h.clone()]);
        let message = &alerts[0].message;
        assert_eq!(message.matches("subió 100%").count(), 3, "{message}");
        assert!(message.ends_with("Y 2 renglones más."), "{message}");
        let alerts = alerts_of(&d, &lines[..4], &[h]);
        assert!(
            alerts[0].message.ends_with("Y 1 renglón más."),
            "{}",
            alerts[0].message
        );
    }

    #[test]
    fn the_price_is_compared_with_the_most_recent_earlier_document_that_billed_the_item() {
        let d = row();
        let newer = priced("A", "100.0000");
        let mut older = priced("A", "10.0000");
        older.issue_date = Some(date("2026-01-10"));
        older.code = "ARC-1".into();
        // newest first, as the store returns them: 110 vs 100 is +10 %, not +1000 %.
        let alerts = alerts_of(&d, &[line("A", "110.0000", "110.00")], &[newer, older]);
        let price = alerts.iter().find(|a| a.code == "PRICE").unwrap();
        assert!(price.message.contains("subió 10%"), "{}", price.message);
    }

    #[test]
    fn due_dates_are_due_soon_within_the_window_and_overdue_after() {
        let mut d = row();
        let due = |d: &mut ArconteDocumentRow, day: &str| {
            d.due_date = Some(date(day));
            let alerts = alerts_of(d, &[], &[hist("ARC-1", "2026-01-01", "1.00")]);
            alerts
                .into_iter()
                .find(|a| a.code == "DUE_SOON" || a.code == "OVERDUE")
        };
        let today = due(&mut d, "2026-06-20").unwrap();
        assert_eq!(
            (today.code.as_str(), today.message.as_str()),
            ("DUE_SOON", "Vence hoy.")
        );
        assert_eq!(today.level, ArconteAlertLevel::Info);
        assert_eq!(due(&mut d, "2026-06-21").unwrap().message, "Vence mañana.");
        let edge = due(&mut d, "2026-06-27").unwrap();
        assert_eq!(edge.message, "Vence en 7 días.");
        assert!(
            due(&mut d, "2026-06-28").is_none(),
            "8 days is outside the window"
        );
        let yesterday = due(&mut d, "2026-06-19").unwrap();
        assert_eq!(yesterday.code, "OVERDUE");
        assert_eq!(yesterday.level, ArconteAlertLevel::Warn);
        assert_eq!(yesterday.message, "Venció ayer.");
        assert_eq!(
            due(&mut d, "2026-06-10").unwrap().message,
            "Venció hace 10 días."
        );
        // The window is the setting's.
        let wide = AlertOptions {
            due_soon_days: 10,
            ..ALERTS
        };
        d.due_date = Some(date("2026-06-30"));
        let alerts = compute_alerts(
            &d,
            &[],
            &[hist("ARC-1", "2026-01-01", "1.00")],
            date("2026-06-20"),
            &wide,
        );
        assert_eq!(alerts[0].message, "Vence en 10 días.");
    }

    #[test]
    fn only_warn_alerts_are_counted() {
        let mut d = row();
        d.total_amount = Some("1300.00".into());
        d.due_date = Some(date("2026-06-21"));
        let mut history = amount_history(&["1000.00", "1000.00"]);
        history.push(hist("ARC-T", "2026-06-18", "1300.00"));
        let alerts = alerts_of(&d, &[], &history);
        assert_eq!(codes(&alerts), ["TWIN", "AMOUNT", "DUE_SOON"]);
        assert_eq!(warn_count(&alerts), 2);
    }
}
