//! Export of Arconte documents (T6 of arconte-os), port of Salesforce `ArconteExport`: a flat
//! table, one row per line with the document header repeated (a document without lines is one
//! row). Formats: `xlsx` (typed numbers and dates), `csv` (comma, point decimal, ISO dates, BOM),
//! `csv-semicolon` (semicolon, comma decimal, DD/MM/YYYY dates, BOM: what a Spanish Excel opens)
//! and `tsv` (tabs, point decimal, ISO dates). Amounts are printed from the stored decimal text,
//! never through a float (only the xlsx number cell is a float, as the format requires).

use chrono::{Datelike, NaiveDate};
use rust_xlsxwriter::{ExcelDateTime, Format, Workbook, XlsxError};
use vantegrate_core_store::arconte_documents::{ArconteDocumentRow, ArconteLineRow};

/// One cell of the table.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Cell {
    Empty,
    Text(String),
    Date(NaiveDate),
    /// Decimal text exactly as stored (`1210.00`).
    Number(String),
}

pub(crate) const HEADERS: [&str; 26] = [
    "Tipo de documento",
    "Letra",
    "Punto de venta",
    "Número",
    "Fecha de emisión",
    "Vencimiento",
    "CUIT proveedor",
    "Proveedor",
    "Condición de venta",
    "Moneda",
    "Renglón",
    "Código",
    "Descripción",
    "Cantidad",
    "Unidad",
    "Precio unitario",
    "IVA %",
    "Importe del renglón",
    "Neto gravado",
    "No gravado / exento",
    "IVA",
    "Percepciones y otros tributos",
    "Total",
    "CAE",
    "Vencimiento CAE",
    "Referencia Arconte",
];

/// Sheet (tab) name of the workbook.
const SHEET_NAME: &str = "Exportar";

pub(crate) fn extension(format: &str) -> &'static str {
    match format {
        "xlsx" => "xlsx",
        "tsv" => "tsv",
        _ => "csv",
    }
}

pub(crate) fn content_type(format: &str) -> &'static str {
    match format {
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "tsv" => "text/tab-separated-values; charset=utf-8",
        _ => "text/csv; charset=utf-8",
    }
}

fn text(v: &Option<String>) -> Cell {
    v.as_ref().map_or(Cell::Empty, |s| Cell::Text(s.clone()))
}

fn number(v: &Option<String>) -> Cell {
    v.as_ref().map_or(Cell::Empty, |s| Cell::Number(s.clone()))
}

fn date(v: Option<NaiveDate>) -> Cell {
    v.map_or(Cell::Empty, Cell::Date)
}

/// The table of the documents: the 26 columns of [`HEADERS`], one row per line.
pub(crate) fn rows(docs: &[(ArconteDocumentRow, Vec<ArconteLineRow>)]) -> Vec<Vec<Cell>> {
    let mut out = Vec::new();
    for (d, lines) in docs {
        let tax_id = d
            .supplier_tax_id
            .as_ref()
            .map(|t| t.chars().filter(char::is_ascii_digit).collect::<String>());
        let head = |line: Option<&ArconteLineRow>| {
            vec![
                text(&d.document_type),
                text(&d.letter),
                text(&d.point_of_sale),
                text(&d.document_number),
                date(d.issue_date),
                date(d.due_date),
                text(&tax_id),
                text(&d.supplier_name),
                text(&d.payment_terms),
                text(&d.currency),
                line.map_or(Cell::Empty, |l| Cell::Number(l.line_number.to_string())),
                line.map_or(Cell::Empty, |l| text(&l.code)),
                line.map_or(Cell::Empty, |l| text(&l.description)),
                line.map_or(Cell::Empty, |l| number(&l.quantity)),
                line.map_or(Cell::Empty, |l| text(&l.unit)),
                line.map_or(Cell::Empty, |l| number(&l.unit_price)),
                line.map_or(Cell::Empty, |l| number(&l.vat_rate)),
                line.map_or(Cell::Empty, |l| number(&l.amount)),
                number(&d.net_amount),
                number(&d.non_taxed_amount),
                number(&d.vat_amount),
                number(&d.perceptions_amount),
                number(&d.total_amount),
                text(&d.cae),
                date(d.cae_due_date),
                Cell::Text(d.code.clone()),
            ]
        };
        if lines.is_empty() {
            out.push(head(None));
        } else {
            out.extend(lines.iter().map(|l| head(Some(l))));
        }
    }
    out
}

fn iso_day(d: NaiveDate) -> String {
    format!("{:04}-{:02}-{:02}", d.year(), d.month(), d.day())
}

fn local_day(d: NaiveDate) -> String {
    format!("{:02}/{:02}/{:04}", d.day(), d.month(), d.year())
}

/// Neutralizes a free-text cell for spreadsheets (OWASP CSV injection): a text that starts with
/// `=`, `+`, `-`, `@`, TAB or CR would run as a formula, so it gets a leading single quote. Only
/// text cells go through this; amount and quantity columns are [`Cell::Number`] and may be
/// legitimately negative (a credit note total).
pub(crate) fn neutralize(value: &str) -> String {
    if value.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{value}")
    } else {
        value.to_string()
    }
}

/// A text as a delimited cell: line breaks become a space; tabs have no quoting (the text cannot
/// carry one), the other separators quote a cell that holds the separator or a quote.
fn quoted(value: &str, separator: char) -> String {
    let clean: String = value
        .split(['\r', '\n'])
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if separator == '\t' {
        return clean.replace('\t', " ");
    }
    if clean.contains(separator) || clean.contains('"') {
        return format!("\"{}\"", clean.replace('"', "\"\""));
    }
    clean
}

fn delimited(
    table: &[Vec<Cell>],
    separator: char,
    decimal_comma: bool,
    local_dates: bool,
) -> String {
    let sep = separator.to_string();
    let mut lines = vec![
        HEADERS
            .iter()
            .map(|h| quoted(h, separator))
            .collect::<Vec<_>>()
            .join(&sep),
    ];
    for row in table {
        let cells: Vec<String> = row
            .iter()
            .map(|c| match c {
                Cell::Empty => String::new(),
                Cell::Text(t) => quoted(&neutralize(t), separator),
                Cell::Date(d) if local_dates => local_day(*d),
                Cell::Date(d) => iso_day(*d),
                Cell::Number(n) if decimal_comma => n.replace('.', ","),
                Cell::Number(n) => n.clone(),
            })
            .collect();
        lines.push(cells.join(&sep));
    }
    lines.join("\r\n") + "\r\n"
}

/// Why an export could not be built.
#[derive(Debug)]
pub(crate) enum ExportError {
    Xlsx(XlsxError),
    /// A stored decimal that is not a number (never exported as 0).
    BadNumber(String),
}

impl std::fmt::Display for ExportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Xlsx(e) => write!(f, "xlsx export failed: {e}"),
            Self::BadNumber(n) => write!(f, "stored decimal is not a number: {n:?}"),
        }
    }
}

impl std::error::Error for ExportError {}

impl From<XlsxError> for ExportError {
    fn from(e: XlsxError) -> Self {
        Self::Xlsx(e)
    }
}

fn workbook(table: &[Vec<Cell>]) -> Result<Vec<u8>, ExportError> {
    let mut book = Workbook::new();
    let sheet = book.add_worksheet();
    sheet.set_name(SHEET_NAME)?;
    let bold = Format::new().set_bold();
    let day = Format::new().set_num_format("dd/mm/yyyy");
    let money = Format::new().set_num_format("#,##0.00");
    for (c, header) in HEADERS.iter().enumerate() {
        sheet.write_string_with_format(0, c as u16, *header, &bold)?;
        sheet.set_column_width(c as u16, 18)?;
    }
    sheet.set_freeze_panes(1, 0)?;
    for (r, row) in table.iter().enumerate() {
        let (r, mut c) = (r as u32 + 1, 0u16);
        for cell in row {
            match cell {
                Cell::Empty => {}
                Cell::Text(t) => {
                    sheet.write_string(r, c, t)?;
                }
                Cell::Date(d) => {
                    let when =
                        ExcelDateTime::from_ymd(d.year() as u16, d.month() as u8, d.day() as u8)?;
                    sheet.write_datetime_with_format(r, c, &when, &day)?;
                }
                Cell::Number(n) => {
                    let value: f64 = n.parse().map_err(|_| ExportError::BadNumber(n.clone()))?;
                    // Two-decimal amounts get the thousands format; other numbers stay plain.
                    if n.rsplit_once('.').is_some_and(|(_, f)| f.len() == 2) {
                        sheet.write_number_with_format(r, c, value, &money)?;
                    } else {
                        sheet.write_number(r, c, value)?;
                    }
                }
            }
            c += 1;
        }
    }
    Ok(book.save_to_buffer()?)
}

/// The file for `format` (`xlsx`, `csv`, `csv-semicolon`, `tsv`; anything else is a caller bug).
pub(crate) fn build(
    docs: &[(ArconteDocumentRow, Vec<ArconteLineRow>)],
    format: &str,
) -> Result<Vec<u8>, ExportError> {
    let table = rows(docs);
    Ok(match format {
        "xlsx" => workbook(&table)?,
        "tsv" => delimited(&table, '\t', false, false).into_bytes(),
        "csv-semicolon" => format!("\u{feff}{}", delimited(&table, ';', true, true)).into_bytes(),
        _ => format!("\u{feff}{}", delimited(&table, ',', false, false)).into_bytes(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> Vec<Vec<Cell>> {
        let mut row = vec![Cell::Empty; HEADERS.len()];
        row[0] = Cell::Text("Factura".into());
        row[4] = Cell::Date(NaiveDate::from_ymd_opt(2026, 6, 18).unwrap());
        row[7] = Cell::Text("Perez, \"Hnos\"\nSA".into());
        row[22] = Cell::Number("1210.50".into());
        vec![row]
    }

    #[test]
    fn csv_uses_comma_point_decimal_and_iso_dates() {
        let out = delimited(&table(), ',', false, false);
        let lines: Vec<&str> = out.split("\r\n").collect();
        assert!(lines[0].starts_with("Tipo de documento,Letra,"));
        assert_eq!(
            lines[1],
            "Factura,,,,2026-06-18,,,\"Perez, \"\"Hnos\"\" SA\",,,,,,,,,,,,,,,1210.50,,,"
        );
        assert_eq!(lines[2], "");
    }

    #[test]
    fn semicolon_csv_uses_decimal_comma_and_local_dates() {
        let out = delimited(&table(), ';', true, true);
        let row = out.split("\r\n").nth(1).unwrap();
        assert!(row.contains(";18/06/2026;"));
        assert!(row.contains(";1210,50;"));
        assert!(row.contains(";\"Perez, \"\"Hnos\"\" SA\";"));
    }

    #[test]
    fn tsv_has_no_quoting() {
        let out = delimited(&table(), '\t', false, false);
        assert!(
            out.split("\r\n")
                .nth(1)
                .unwrap()
                .contains("\tPerez, \"Hnos\" SA\t")
        );
    }

    #[test]
    fn neutralize_prefixes_formula_starters_only() {
        for t in ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"] {
            assert_eq!(neutralize(t), format!("'{t}"));
        }
        for t in ["", "Perez", "a=b", "'=x", " =x", "1-2"] {
            assert_eq!(neutralize(t), t);
        }
    }

    #[test]
    fn text_is_neutralized_but_numbers_keep_their_sign() {
        let mut row = vec![Cell::Empty; HEADERS.len()];
        row[7] = Cell::Text("=HYPERLINK(\"x\")".into());
        row[22] = Cell::Number("-123.45".into());
        let table = vec![row];
        let csv = delimited(&table, ',', false, false);
        assert!(csv.contains("\"'=HYPERLINK(\"\"x\"\")\""));
        assert!(csv.contains(",-123.45,"));
        let semi = delimited(&table, ';', true, true);
        assert!(semi.contains(";-123,45;"));
        let tsv = delimited(&table, '\t', false, false);
        assert!(tsv.contains("\t'=HYPERLINK(\"x\")\t"));
        assert!(tsv.contains("\t-123.45\t"));
    }

    #[test]
    fn xlsx_fails_on_a_stored_decimal_that_is_not_a_number() {
        let mut row = vec![Cell::Empty; HEADERS.len()];
        row[22] = Cell::Number("abc".into());
        assert!(matches!(
            workbook(&[row]),
            Err(ExportError::BadNumber(n)) if n == "abc"
        ));
    }

    #[test]
    fn xlsx_is_a_zip_with_the_sheet() {
        let bytes = workbook(&table()).unwrap();
        assert_eq!(&bytes[..2], b"PK");
        let name = b"xl/worksheets/sheet1.xml";
        assert!(bytes.windows(name.len()).any(|w| w == name));
    }

    #[test]
    fn formats_map_to_extension_and_type() {
        assert_eq!(extension("csv-semicolon"), "csv");
        assert_eq!(extension("tsv"), "tsv");
        assert_eq!(extension("xlsx"), "xlsx");
        assert!(content_type("tsv").starts_with("text/tab-separated-values"));
    }
}
