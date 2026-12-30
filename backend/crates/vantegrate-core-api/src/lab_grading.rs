//! How one reading of a case is graded (S26) and whether Arconte would send it to a person. Pure.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};

use chrono::Utc;
use uuid::Uuid;
use vantegrate_core_store::arconte_documents::ArconteDocumentRow;
use vantegrate_core_types::arconte_documents::{ArconteDocumentLine, ArconteReadField, FIELD_KEYS};

use crate::agent_lab_cases::{Values, comparable};
use crate::arconte_documents::canonical_decimal;
use crate::arconte_reading::{Reading, parse_date};
use crate::arconte_validation::{Twin, ValidationOptions, status_for, validate};
use crate::sellium_import::columns::normalize;

pub(crate) const LINES: &str = "lines";
const SERIOUS: [&str; 9] = [
    "documentType",
    "letter",
    "supplierTaxId",
    "pointOfSale",
    "documentNumber",
    "issueDate",
    "currency",
    "totalAmount",
    "cae",
];
/// They neither pay nor identify the invoice: told, never counted, invented ones neither.
const INFORMS: [&str; 2] = ["buyerName", "paymentTerms"];
/// Amounts where 0 and nothing are the same answer: they add up the same. Never the total.
const ZERO_IS_NONE: [&str; 4] = [
    "netAmount",
    "nonTaxedAmount",
    "vatAmount",
    "perceptionsAmount",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Kind {
    Wrong,
    Missing,
    Invented,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Failure {
    /// A key of Arconte's fields, or `lines`.
    pub field: String,
    pub kind: Kind,
    pub serious: bool,
    pub only_informs: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Grade {
    pub failures: Vec<Failure>,
}

impl Grade {
    pub fn passed(&self) -> bool {
        self.failures.iter().all(|f| f.only_informs)
    }

    /// A serious datum is wrong (the mark of the case is not looked at here).
    pub fn serious(&self) -> bool {
        self.failures.iter().any(|f| f.serious)
    }
}

fn failure(field: &str, kind: Kind, serious: bool, only_informs: bool) -> Failure {
    Failure {
        field: field.to_string(),
        kind,
        // Lines are never serious: after a missed one, the rest move up and look made up.
        serious: field != LINES && (serious || kind == Kind::Invented) && !only_informs,
        only_informs,
    }
}

/// Whether two texts are the same but for one letter.
fn one_letter_apart(a: &str, b: &str) -> bool {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let same = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let rest = |v: &[char], skip: usize| v.get(same + skip..).map(<[char]>::to_vec);
    a == b
        || [(1, 1), (1, 0), (0, 1)]
            .iter()
            .any(|(i, j)| rest(&a, *i).is_some_and(|x| Some(x) == rest(&b, *j)))
}

fn same_value(field: &str, expected: &str, read: &str) -> bool {
    match field {
        "supplierName" => {
            let fold = |s: &str| normalize(s).replace(' ', "");
            one_letter_apart(&fold(expected), &fold(read))
        }
        "pointOfSale" | "documentNumber" => {
            expected.trim_start_matches('0') == read.trim_start_matches('0')
        }
        _ => expected == read,
    }
}

fn differs(field: &str, expected: Option<&str>, read: Option<&str>) -> Option<Kind> {
    let given =
        |value| comparable(field, value).filter(|v| !(ZERO_IS_NONE.contains(&field) && v == "0"));
    match (given(expected), given(read)) {
        (None, None) => None,
        (Some(_), None) => Some(Kind::Missing),
        (None, Some(_)) => Some(Kind::Invented),
        (Some(a), Some(b)) => (!same_value(field, &a, &b)).then_some(Kind::Wrong),
    }
}

pub(crate) const LINE_KEYS: [&str; 9] = [
    "missing",
    "extra",
    "quantity",
    "unitPrice",
    "vatRate",
    "amount",
    "description",
    "code",
    "unit",
];

/// What of the lines one reading got wrong, in the order of [`LINE_KEYS`].
pub(crate) fn line_keys(
    expected: &[ArconteDocumentLine],
    read: &[ArconteDocumentLine],
) -> Vec<&'static str> {
    // With another number of lines the rest move up, and nothing else can be told.
    match read.len().cmp(&expected.len()) {
        Ordering::Less => vec!["missing"],
        Ordering::Greater => vec!["extra"],
        Ordering::Equal => {
            let found: Vec<&str> = line_differences(expected, read).map(|d| d.0).collect();
            LINE_KEYS
                .into_iter()
                .filter(|k| found.contains(k))
                .collect()
        }
    }
}

/// `(key, the paper does not have it)` of each datum that differs between the lines at the same
/// places.
fn line_differences<'a>(
    expected: &'a [ArconteDocumentLine],
    read: &'a [ArconteDocumentLine],
) -> impl Iterator<Item = (&'static str, bool)> + 'a {
    let number = |v: &Option<String>| v.as_deref().map(canonical_decimal);
    expected.iter().zip(read).flat_map(move |(e, r)| {
        let figures = [
            ("quantity", &e.quantity, &r.quantity),
            ("unitPrice", &e.unit_price, &r.unit_price),
            ("vatRate", &e.vat_rate, &r.vat_rate),
            ("amount", &e.amount, &r.amount),
        ]
        .into_iter()
        .filter_map(move |(key, a, b)| {
            let (a, b) = (number(a), number(b));
            (a != b).then(|| (key, a.is_none()))
        });
        let texts = [
            ("description", &e.description, &r.description),
            ("code", &e.code, &r.code),
            ("unit", &e.unit, &r.unit),
        ]
        .into_iter()
        .filter(|(_, a, b)| a != b)
        .map(|(key, a, _)| (key, a.is_none()));
        figures.chain(texts)
    })
}

/// One entry for all the lines. Number of lines, quantity, price, VAT and amount count; the rest
/// informs.
fn line_failure(expected: &[ArconteDocumentLine], read: &[ArconteDocumentLine]) -> Option<Failure> {
    let mut counted = (expected.len() != read.len()).then_some(Kind::Wrong);
    if expected.is_empty() && !read.is_empty() {
        counted = Some(Kind::Invented);
    } else if read.is_empty() && !expected.is_empty() {
        counted = Some(Kind::Missing);
    }
    let mut informs = false;
    for (key, invented) in line_differences(expected, read) {
        if matches!(key, "description" | "code" | "unit") {
            informs = true;
        } else if invented {
            counted = Some(Kind::Invented);
        } else {
            counted.get_or_insert(Kind::Wrong);
        }
    }
    match counted {
        Some(kind) => Some(failure(LINES, kind, false, false)),
        None => informs.then(|| failure(LINES, Kind::Wrong, false, true)),
    }
}

/// What a reading got wrong against what the case says it should read.
pub(crate) fn grade(
    expected: &Values,
    expected_lines: &[ArconteDocumentLine],
    read: &[ArconteReadField],
    read_lines: &[ArconteDocumentLine],
) -> Grade {
    let read: BTreeMap<&str, &str> = read
        .iter()
        .map(|f| (f.field.as_str(), f.value.as_str()))
        .collect();
    let mut failures: Vec<Failure> = FIELD_KEYS
        .into_iter()
        .filter(|f| *f != LINES)
        .filter_map(|field| {
            let value = expected.get(field).and_then(Option::as_deref);
            let kind = differs(field, value, read.get(field).copied())?;
            Some(failure(
                field,
                kind,
                SERIOUS.contains(&field),
                INFORMS.contains(&field),
            ))
        })
        .collect();
    failures.extend(line_failure(expected_lines, read_lines));
    Grade { failures }
}

/// A charged answer nobody can understand: everything the paper says is missing.
pub(crate) fn unreadable(expected: &Values, expected_lines: &[ArconteDocumentLine]) -> Grade {
    let mut grade = grade(expected, expected_lines, &[], &[]);
    // Also for a case that expects no serious datum.
    if !grade.serious() {
        grade
            .failures
            .push(failure("documentType", Kind::Missing, true, false));
    }
    grade
}

/// What the review of a reading needs besides the reading.
pub(crate) struct ReviewRules<'a> {
    pub confidence_threshold: i32,
    /// The comparison with the fiscal code is on.
    pub fiscal_code: bool,
    pub fiscal_codes: Option<&'a str>,
    pub fiscal_status: Option<&'a str>,
}

/// Arconte's rule over this reading, as a new document, without looking for duplicates.
pub(crate) fn sent_to_review(reading: &Reading, rules: &ReviewRules<'_>) -> bool {
    let value = |api: &str| reading.value(api).map(str::to_string);
    let date = |api: &str| reading.value(api).and_then(parse_date);
    let confidence: HashMap<&str, i32> = reading.confidence().into_iter().collect();
    let now = Utc::now();
    let row = ArconteDocumentRow {
        id: Uuid::nil(),
        code: String::new(),
        status: "review".into(),
        source: "upload".into(),
        source_reference: None,
        file_name: None,
        content_type: None,
        file_size: None,
        document_type: Some(reading.document_type.clone()),
        letter: reading.letter.clone(),
        point_of_sale: value("pointOfSale"),
        document_number: value("documentNumber"),
        issue_date: date("issueDate"),
        due_date: date("dueDate"),
        supplier_name: value("supplierName"),
        supplier_tax_id: value("supplierTaxId"),
        supplier_foreign: reading.supplier_foreign,
        buyer_name: value("buyerName"),
        buyer_tax_id: value("buyerTaxId"),
        payment_terms: value("paymentTerms"),
        currency: value("currency"),
        net_amount: value("netAmount"),
        non_taxed_amount: value("nonTaxedAmount"),
        vat_amount: value("vatAmount"),
        perceptions_amount: value("perceptionsAmount"),
        total_amount: value("totalAmount"),
        cae: value("cae"),
        cae_due_date: date("caeDueDate"),
        confidence: None,
        field_confidence: serde_json::to_string(&confidence).unwrap_or_else(|_| "{}".into()),
        corrected_fields: Vec::new(),
        human_touched: false,
        qr_status: rules.fiscal_status.map(str::to_string),
        fiscal_codes: rules.fiscal_codes.map(str::to_string),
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
    };
    let options = ValidationOptions {
        threshold: rules.confidence_threshold,
        fiscal_code: rules.fiscal_code,
    };
    let checks = validate(&row, &reading.lines, &options, &Twin::Skipped);
    status_for(&checks) == "review"
}

#[cfg(test)]
#[path = "lab_grading_tests.rs"]
mod tests;
