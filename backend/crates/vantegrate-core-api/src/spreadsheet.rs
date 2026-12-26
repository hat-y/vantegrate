//! A table as a file a person opens: `.xlsx` with real numbers and dates, or CSV the way an
//! Argentine Excel reads it (semicolon, decimal comma, `dd/mm/aaaa`, UTF-8 with BOM). Used by the
//! Sellium export and by the file of rows with problems of an import. A text never runs as a
//! formula: a string cell of a workbook is not one, and in CSV it gets a leading quote.

use chrono::{Datelike, NaiveDate};
use rust_xlsxwriter::{ExcelDateTime, Format, Workbook, XlsxError};

use crate::arconte_export::neutralize;

/// One cell.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Cell {
    Empty,
    Text(String),
    /// A number as decimal text with a point.
    Number(String),
    /// Money in cents, with the code of its currency when it is known.
    Money {
        cents: i64,
        currency: Option<String>,
    },
    Date(NaiveDate),
}

/// The bytes of a file, its extension and its content type.
pub(crate) struct File {
    pub bytes: Vec<u8>,
    pub extension: &'static str,
    pub content_type: &'static str,
}

/// The two formats a person can ask for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FileFormat {
    Xlsx,
    Csv,
}

impl FileFormat {
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        match raw {
            "xlsx" => Some(Self::Xlsx),
            "csv" => Some(Self::Csv),
            _ => None,
        }
    }
}

/// Cents as decimal text (`-1250` -> `-12.50`), never through a float.
pub(crate) fn decimal_of_cents(cents: i64) -> String {
    let sign = if cents < 0 { "-" } else { "" };
    let abs = cents.unsigned_abs();
    format!("{sign}{}.{:02}", abs / 100, abs % 100)
}

fn money_format(currency: Option<&str>) -> String {
    match currency {
        Some("ARS") => "\"$\" #,##0.00".into(),
        Some("USD") => "\"US$\" #,##0.00".into(),
        Some("EUR") => "\"€\" #,##0.00".into(),
        Some(code) if code.bytes().all(|b| b.is_ascii_uppercase()) => {
            format!("\"{code}\" #,##0.00")
        }
        _ => "#,##0.00".into(),
    }
}

/// An Excel sheet holds 31 characters of name and none of these.
fn sheet_name(raw: &str) -> String {
    let name: String = raw
        .chars()
        .filter(|c| !"[]:*?/\\".contains(*c))
        .take(31)
        .collect();
    if name.trim().is_empty() {
        "Hoja".into()
    } else {
        name
    }
}

fn workbook(name: &str, headers: &[String], rows: &[Vec<Cell>]) -> Result<Vec<u8>, XlsxError> {
    let mut book = Workbook::new();
    let sheet = book.add_worksheet();
    sheet.set_name(sheet_name(name))?;
    let bold = Format::new().set_bold();
    let day = Format::new().set_num_format("dd/mm/yyyy");
    let mut money: std::collections::HashMap<Option<String>, Format> = Default::default();
    for (c, header) in headers.iter().enumerate() {
        sheet.write_string_with_format(0, c as u16, header, &bold)?;
        sheet.set_column_width(c as u16, 18)?;
    }
    sheet.set_freeze_panes(1, 0)?;
    for (r, row) in rows.iter().enumerate() {
        let r = r as u32 + 1;
        for (c, cell) in row.iter().enumerate() {
            let c = c as u16;
            match cell {
                Cell::Empty => {}
                Cell::Text(t) => {
                    sheet.write_string(r, c, t)?;
                }
                Cell::Number(n) => match n.parse::<f64>() {
                    Ok(value) => {
                        sheet.write_number(r, c, value)?;
                    }
                    Err(_) => {
                        sheet.write_string(r, c, n)?;
                    }
                },
                Cell::Money { cents, currency } => {
                    let format = money.entry(currency.clone()).or_insert_with(|| {
                        Format::new().set_num_format(money_format(currency.as_deref()))
                    });
                    // Exact up to 2^53 cents.
                    sheet.write_number_with_format(r, c, *cents as f64 / 100.0, format)?;
                }
                Cell::Date(d) => {
                    // Excel has no date before 1900: such a day stays a text.
                    match u16::try_from(d.year()).ok().filter(|y| *y >= 1900) {
                        Some(year) => {
                            let when =
                                ExcelDateTime::from_ymd(year, d.month() as u8, d.day() as u8)?;
                            sheet.write_datetime_with_format(r, c, &when, &day)?;
                        }
                        None => {
                            sheet.write_string(r, c, local_day(*d))?;
                        }
                    }
                }
            }
        }
    }
    book.save_to_buffer()
}

pub(crate) fn local_day(d: NaiveDate) -> String {
    format!("{:02}/{:02}/{:04}", d.day(), d.month(), d.year())
}

fn field(value: &str) -> String {
    if value.contains([';', '"', '\r', '\n']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

fn csv(headers: &[String], rows: &[Vec<Cell>]) -> String {
    let mut out = String::from("\u{feff}");
    let head: Vec<String> = headers.iter().map(|h| field(&neutralize(h))).collect();
    out.push_str(&head.join(";"));
    out.push_str("\r\n");
    for row in rows {
        let cells: Vec<String> = row
            .iter()
            .map(|cell| match cell {
                Cell::Empty => String::new(),
                Cell::Text(t) => field(&neutralize(t)),
                Cell::Number(n) => n.replace('.', ","),
                Cell::Money { cents, .. } => decimal_of_cents(*cents).replace('.', ","),
                Cell::Date(d) => local_day(*d),
            })
            .collect();
        out.push_str(&cells.join(";"));
        out.push_str("\r\n");
    }
    out
}

/// The whole file in memory: it is sent complete or not at all.
pub(crate) fn build(
    format: FileFormat,
    name: &str,
    headers: &[String],
    rows: &[Vec<Cell>],
) -> Result<File, XlsxError> {
    Ok(match format {
        FileFormat::Xlsx => File {
            bytes: workbook(name, headers, rows)?,
            extension: "xlsx",
            content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
        FileFormat::Csv => File {
            bytes: csv(headers, rows).into_bytes(),
            extension: "csv",
            content_type: "text/csv; charset=utf-8",
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row() -> Vec<Cell> {
        vec![
            Cell::Text("=1+1".into()),
            Cell::Text("a;\"b\"\nc".into()),
            Cell::Money {
                cents: -5,
                currency: Some("ARS".into()),
            },
            Cell::Number("1.5".into()),
            Cell::Date(NaiveDate::from_ymd_opt(2026, 3, 7).unwrap()),
            Cell::Empty,
        ]
    }

    #[test]
    fn csv_neutralizes_formulas_and_writes_numbers_and_dates_as_in_argentina() {
        let out = csv(&["=h".into(), "b".into()], &[row()]);
        assert_eq!(
            out,
            "\u{feff}'=h;b\r\n'=1+1;\"a;\"\"b\"\"\nc\";-0,05;1,5;07/03/2026;\r\n"
        );
    }

    #[test]
    fn cents_become_decimal_text_without_a_float() {
        assert_eq!(decimal_of_cents(123_456), "1234.56");
        assert_eq!(decimal_of_cents(-5), "-0.05");
        assert_eq!(decimal_of_cents(i64::MIN), "-92233720368547758.08");
    }

    #[test]
    fn a_workbook_is_built_with_any_sheet_name() {
        let file = build(FileFormat::Xlsx, "a/b:c*[x]", &["h".into()], &[row()]).unwrap();
        assert_eq!(&file.bytes[..2], b"PK");
    }
}
