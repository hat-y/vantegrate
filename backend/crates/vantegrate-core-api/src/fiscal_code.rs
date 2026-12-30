//! The fiscal QR code of an invoice (laboratorio A2): what ARCA prints on it, read without AI and
//! compared with what the model read.
//!
//! ARCA's format: `https://www.arca.gob.ar/fe/qr/?p=<base64 of a JSON>` (`afip.gob.ar` before), with
//! the date, the supplier's CUIT, point of sale, type, number, total, currency and authorization
//! code, and sometimes the buyer. A code that matches confirms what is printed, not that the invoice
//! is genuine: anybody can print one.
//!
//! The file comes from outside, so it is opened by a process of its own (the `read-qr` command of
//! this same binary, see [`read_qr_command`]) without the server's environment, with little memory
//! and little time.

use std::process::Stdio;
use std::time::Duration;

use base64::Engine;
use base64::alphabet::STANDARD;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::Semaphore;
use vantegrate_core_store::arconte_documents::ArconteDocumentRow;
use vantegrate_core_types::agent_lab::{
    LabFiscalCodeDto, LabFiscalCodeFieldDto, LabFiscalCodeStatus,
};

use crate::arconte_reading::{format_tax_id, round_decimal, to_decimal_text};
use crate::arconte_validation::{Amount, money, parse_amount};

/// The command of the binary that reads the codes of one file.
pub const READ_QR: &str = "read-qr";
const READ_WITHIN: Duration = Duration::from_secs(15);
const MAX_ANSWER_BYTES: u64 = 256 * 1024;
/// Files opened at once: each may take a gigabyte.
static READERS: Semaphore = Semaphore::const_new(1);
/// With many slow files ahead, the reading goes on without its code.
const WAIT_WITHIN: Duration = Duration::from_secs(45);

/// What a fiscal code says, normalised like the document.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FiscalCode {
    issue_date: NaiveDate,
    supplier_tax_id: String,
    point_of_sale: u64,
    type_code: u64,
    document_number: u64,
    /// Decimal text with two decimals.
    total_amount: String,
    /// ISO code; `None` for a currency this list does not know.
    currency: Option<String>,
    buyer_tax_id: Option<String>,
    cae: String,
}

/// What was found in the file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Found {
    Nothing,
    /// Only codes of something else, a payment for instance.
    NotFiscal,
    Fiscal(Vec<FiscalCode>),
    /// The file could not be opened, or the fiscal code carries no usable data.
    Failed,
}

impl Found {
    /// The stored `qr_status`, until the comparison decides between `verified` and `differs`.
    pub fn status(&self) -> &'static str {
        match self {
            Self::Nothing => "not_found",
            Self::NotFiscal => "not_fiscal",
            Self::Fiscal(_) => "differs",
            Self::Failed => "failed",
        }
    }

    /// The codes as stored (jsonb text).
    pub fn stored(&self) -> Option<String> {
        match self {
            Self::Fiscal(codes) => serde_json::to_string(codes).ok(),
            _ => None,
        }
    }
}

// ── The code ───────────────────────────────────────────────────────────────────────────────────

/// The `p` parameter of a text that is an address of ARCA's.
fn payload(text: &str) -> Option<&str> {
    let text = text.trim();
    let rest = text
        .strip_prefix("https://")
        .or_else(|| text.strip_prefix("http://"))?;
    let (host, path) = rest.split_once('/')?;
    let host = host.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    if !matches!(host, "arca.gob.ar" | "afip.gob.ar") {
        return None;
    }
    let (path, query) = path.split_once('?')?;
    if path.trim_end_matches('/') != "fe/qr" {
        return None;
    }
    query.split('&').find_map(|pair| pair.strip_prefix("p="))
}

/// A whole number written as a JSON number or as text (`1`, `"001"`).
fn whole(v: Option<&Value>) -> Option<u64> {
    match v? {
        Value::Number(n) => n.as_u64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn parse(payload: &str) -> Option<FiscalCode> {
    // Issuers write the base64 in every way: with or without padding, url-safe, percent-encoded.
    let standard = payload
        .replace("%3D", "=")
        .replace("%3d", "=")
        .replace("%2B", "+")
        .replace("%2b", "+")
        .replace("%2F", "/")
        .replace("%2f", "/")
        .replace(['-', ' '], "+")
        .replace('_', "/");
    let lenient = GeneralPurposeConfig::new()
        .with_decode_padding_mode(DecodePaddingMode::Indifferent)
        .with_decode_allow_trailing_bits(true);
    let data = GeneralPurpose::new(&STANDARD, lenient)
        .decode(standard)
        .ok()?;
    let data: Value = serde_json::from_slice(&data).ok()?;
    let tax_id = |key: &str| {
        let digits = whole(data.get(key))?.to_string();
        (digits.len() == 11).then(|| format_tax_id(&digits))
    };
    let buyer_is_tax_id = matches!(whole(data.get("tipoDocRec")), Some(80 | 86));
    Some(FiscalCode {
        issue_date: NaiveDate::parse_from_str(data.get("fecha")?.as_str()?.trim(), "%Y-%m-%d")
            .ok()?,
        supplier_tax_id: tax_id("cuit")?,
        point_of_sale: whole(data.get("ptoVta"))?,
        type_code: whole(data.get("tipoCmp"))?,
        document_number: whole(data.get("nroCmp"))?,
        total_amount: round_decimal(&to_decimal_text(data.get("importe")?)?, 2, 16)?,
        currency: match data.get("moneda").and_then(Value::as_str).map(str::trim) {
            Some("PES" | "ARS") => Some("ARS".into()),
            Some("DOL" | "USD") => Some("USD".into()),
            Some("060" | "EUR") => Some("EUR".into()),
            _ => None,
        },
        buyer_tax_id: tax_id("nroDocRec").filter(|_| buyer_is_tax_id),
        cae: whole(data.get("codAut"))?.to_string(),
    })
}

/// Sorts out the texts of the codes of a file.
pub(crate) fn sort_out(texts: &[String]) -> Found {
    if texts.is_empty() {
        return Found::Nothing;
    }
    let payloads: Vec<&str> = texts.iter().filter_map(|t| payload(t)).collect();
    if payloads.is_empty() {
        return Found::NotFiscal;
    }
    let codes: Vec<FiscalCode> = payloads.into_iter().filter_map(parse).collect();
    if codes.is_empty() {
        return Found::Failed;
    }
    Found::Fiscal(codes)
}

impl FiscalCode {
    /// `(field of a case, values)`.
    fn data(&self) -> [(&'static str, Vec<String>); 10] {
        let (document_type, letters) = type_of(self.type_code).unzip();
        let one = |value: &str| vec![value.to_string()];
        [
            (
                "documentType",
                document_type.into_iter().map(Into::into).collect(),
            ),
            (
                "letter",
                letters.into_iter().flatten().map(|l| (*l).into()).collect(),
            ),
            ("supplierTaxId", one(&self.supplier_tax_id)),
            (
                "buyerTaxId",
                self.buyer_tax_id.clone().into_iter().collect(),
            ),
            ("pointOfSale", one(&self.point_of_sale.to_string())),
            ("documentNumber", one(&self.document_number.to_string())),
            (
                "issueDate",
                one(&self.issue_date.format("%Y-%m-%d").to_string()),
            ),
            ("currency", self.currency.clone().into_iter().collect()),
            (
                "totalAmount",
                one(self.total_amount.trim_start_matches('-')),
            ),
            ("cae", one(&self.cae)),
        ]
    }
}

// ── The comparison ─────────────────────────────────────────────────────────────────────────────

/// A field the document and the code disagree on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Difference {
    pub field: &'static str,
    pub message: String,
}

/// ARCA's type codes: `(document type, letters)`. The codes of the old M invoices are also those of
/// the A ones with a legend that replaced them (RG 5762/2025).
fn type_of(code: u64) -> Option<(&'static str, &'static [&'static str])> {
    Some(match code {
        1 | 201 => ("Factura", &["A"]),
        2 | 202 => ("NotaDebito", &["A"]),
        3 | 203 => ("NotaCredito", &["A"]),
        4 => ("Recibo", &["A"]),
        6 | 206 => ("Factura", &["B"]),
        7 | 207 => ("NotaDebito", &["B"]),
        8 | 208 => ("NotaCredito", &["B"]),
        9 => ("Recibo", &["B"]),
        11 | 211 => ("Factura", &["C"]),
        12 | 212 => ("NotaDebito", &["C"]),
        13 | 213 => ("NotaCredito", &["C"]),
        15 => ("Recibo", &["C"]),
        19 => ("Factura", &["E"]),
        20 => ("NotaDebito", &["E"]),
        21 => ("NotaCredito", &["E"]),
        51 => ("Factura", &["A", "M"]),
        52 => ("NotaDebito", &["A", "M"]),
        53 => ("NotaCredito", &["A", "M"]),
        _ => return None,
    })
}

fn type_label(document_type: &str) -> &str {
    match document_type {
        "NotaCredito" => "Nota de crédito",
        "NotaDebito" => "Nota de débito",
        "OrdenCompra" => "Orden de compra",
        other => other,
    }
}

fn digits(s: &str) -> String {
    s.chars().filter(char::is_ascii_digit).collect()
}

/// `0001-00001234` and `00001234` are the same number.
fn last_number(s: &str) -> Option<u64> {
    digits(s.rsplit('-').next().unwrap_or(s)).parse().ok()
}

/// One line per disagreement.
#[derive(Default)]
struct Comparison(Vec<Difference>);

impl Comparison {
    fn add(
        &mut self,
        field: &'static str,
        label: &str,
        same: bool,
        read: Option<String>,
        code: String,
    ) {
        if same {
            return;
        }
        let message = match read.filter(|r| !r.trim().is_empty()) {
            Some(read) => format!("{label}: se leyó {read} y el código QR dice {code}."),
            None => format!("{label}: no se leyó y el código QR dice {code}."),
        };
        self.0.push(Difference { field, message });
    }
}

impl FiscalCode {
    fn differences(&self, d: &ArconteDocumentRow) -> Vec<Difference> {
        let mut out = Comparison::default();
        let same_digits = |read: &Option<String>, code: &str| {
            digits(read.as_deref().unwrap_or_default()) == digits(code)
        };
        if let Some((document_type, letters)) = type_of(self.type_code) {
            out.add(
                "documentType",
                "Tipo de documento",
                d.document_type.as_deref() == Some(document_type),
                d.document_type
                    .as_deref()
                    .map(|t| type_label(t).to_string()),
                type_label(document_type).to_string(),
            );
            out.add(
                "letter",
                "Letra",
                d.letter.as_deref().is_some_and(|l| letters.contains(&l)),
                d.letter.clone(),
                letters.join(" o "),
            );
        }
        out.add(
            "supplierTaxId",
            "CUIT del proveedor",
            same_digits(&d.supplier_tax_id, &self.supplier_tax_id),
            d.supplier_tax_id.clone(),
            self.supplier_tax_id.clone(),
        );
        if let Some(buyer) = &self.buyer_tax_id {
            out.add(
                "buyerTaxId",
                "CUIT del cliente",
                same_digits(&d.buyer_tax_id, buyer),
                d.buyer_tax_id.clone(),
                buyer.clone(),
            );
        }
        out.add(
            "pointOfSale",
            "Punto de venta",
            d.point_of_sale.as_deref().and_then(last_number) == Some(self.point_of_sale),
            d.point_of_sale.clone(),
            self.point_of_sale.to_string(),
        );
        out.add(
            "documentNumber",
            "Número",
            d.document_number.as_deref().and_then(last_number) == Some(self.document_number),
            d.document_number.clone(),
            self.document_number.to_string(),
        );
        let day = |d: NaiveDate| d.format("%d/%m/%Y").to_string();
        out.add(
            "issueDate",
            "Fecha de emisión",
            d.issue_date == Some(self.issue_date),
            d.issue_date.map(day),
            day(self.issue_date),
        );
        // An invoice in pesos often prints no currency: not reading it is not a mistake.
        let unread_pesos = |code: &str| code == "ARS" && d.currency.is_none();
        if let Some(currency) = self.currency.as_ref().filter(|c| !unread_pesos(c)) {
            out.add(
                "currency",
                "Moneda",
                d.currency.as_ref() == Some(currency),
                d.currency.clone(),
                currency.clone(),
            );
        }
        let read: Option<Amount> = parse_amount(d.total_amount.as_deref());
        if let Some(total) = parse_amount(Some(&self.total_amount)) {
            out.add(
                "totalAmount",
                "Total",
                // Some models read the total of a credit note as negative.
                read.map(Amount::abs) == Some(total.abs()),
                read.map(money),
                money(total),
            );
        }
        out.add(
            "cae",
            "CAE",
            same_digits(&d.cae, &self.cae),
            d.cae.clone(),
            self.cae.clone(),
        );
        out.0
    }
}

/// How the document and its fiscal code differ: empty when they match, `None` without a code. A file
/// with the codes of several invoices is compared with the closest one.
pub(crate) fn compare(d: &ArconteDocumentRow) -> Option<Vec<Difference>> {
    let codes: Vec<FiscalCode> = serde_json::from_str(d.fiscal_codes.as_deref()?).ok()?;
    codes
        .iter()
        .map(|code| code.differences(d))
        .min_by_key(Vec::len)
}

// ── What a case should say ─────────────────────────────────────────────────────────────────────

/// What the codes of a file give as right for each datum of a Laboratory case, written as a case
/// keeps it: what one code says, or each distinct value when several disagree. Unlike `compare`,
/// pesos are a datum like any other. Numbers go without leading zeros and totals without sign, which
/// is how both are compared.
pub(crate) fn answers(found: &Found) -> LabFiscalCodeDto {
    let (status, codes): (_, &[FiscalCode]) = match found {
        Found::Fiscal(codes) => (LabFiscalCodeStatus::Found, codes),
        Found::Nothing | Found::NotFiscal => (LabFiscalCodeStatus::None, &[]),
        Found::Failed => (LabFiscalCodeStatus::Failed, &[]),
    };
    let all: Vec<_> = codes.iter().map(FiscalCode::data).collect();
    let mut fields: Vec<LabFiscalCodeFieldDto> = Vec::new();
    // Every code lists the same data in the same order; an empty one is a datum it does not say.
    for (at, (field, _)) in all.first().into_iter().flatten().enumerate() {
        let mut accepts: Vec<String> = Vec::new();
        for value in all.iter().flat_map(|data| &data[at].1) {
            if !accepts.contains(value) {
                accepts.push(value.clone());
            }
        }
        if !accepts.is_empty() {
            fields.push(LabFiscalCodeFieldDto {
                field: (*field).to_string(),
                accepts,
            });
        }
    }
    LabFiscalCodeDto { status, fields }
}

/// Under the deadline of a request: a code that takes longer is told as `failed`, not as an error.
const ANSWER_WITHIN: Duration = Duration::from_secs(20);

/// [`find`] and [`answers`], for a request that waits.
pub(crate) async fn read(file: &[u8], content_type: &str) -> LabFiscalCodeDto {
    let found = tokio::time::timeout(ANSWER_WITHIN, find(file, content_type)).await;
    answers(&found.unwrap_or_else(|_| {
        tracing::warn!(event = "lab.fiscal_code.timeout", bytes = file.len());
        Found::Failed
    }))
}

// ── The process that opens the file ────────────────────────────────────────────────────────────

/// `read-qr <content type>`: the file comes in, the texts of its codes go out as they are found, a
/// JSON string per line.
pub fn read_qr_command(args: &[String]) -> Result<(), String> {
    use std::io::{Read, Write};
    vantegrate_core_qr::limit_this_process();
    let content_type = args.first().ok_or("read-qr needs a content type")?;
    let mut file = Vec::new();
    std::io::stdin()
        .read_to_end(&mut file)
        .map_err(|e| e.to_string())?;
    let mut out = std::io::stdout();
    vantegrate_core_qr::texts(file, content_type, |text| {
        // Nobody listens any more: the limits of the process end it.
        let _ = writeln!(out, "{}", Value::from(text)).and_then(|()| out.flush());
    })
    .map_err(|e| e.to_string())
}

/// The codes of a file. Never an error: a reading does not depend on this.
pub(crate) async fn find(file: &[u8], content_type: &str) -> Found {
    let program = match std::env::current_exe() {
        Ok(path) => path,
        Err(e) => {
            tracing::warn!(event = "arconte.qr", error = %e);
            return Found::Failed;
        }
    };
    let mut command = Command::new(program);
    command.args([READ_QR, content_type]);
    let Ok(Ok(_turn)) = tokio::time::timeout(WAIT_WITHIN, READERS.acquire()).await else {
        tracing::warn!(event = "arconte.qr", reason = "busy");
        return Found::Failed;
    };
    match run(command, file, READ_WITHIN).await {
        Ok(texts) => sort_out(&texts),
        Err(reason) => {
            tracing::info!(event = "arconte.qr", reason, content_type);
            Found::Failed
        }
    }
}

/// Runs `command`, gives it `file` and reads the texts it finds. It is killed when the time is over;
/// what it found until then counts.
async fn run(
    mut command: Command,
    file: &[u8],
    within: Duration,
) -> Result<Vec<String>, &'static str> {
    let mut child = command
        // The server's keys are in its environment: the process that opens a stranger's file gets none.
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "spawn")?;
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Err("pipes");
    };
    let mut answer = Vec::new();
    let work = async {
        // A process that dies early closes the pipe: its exit code tells.
        let _ = stdin.write_all(file).await;
        drop(stdin);
        let mut stdout = stdout.take(MAX_ANSWER_BYTES);
        while stdout.read_buf(&mut answer).await.map_err(|_| "read")? > 0 {}
        match child.wait().await {
            Ok(status) if status.success() => Ok(()),
            _ => Err("unreadable"),
        }
    };
    let ended = tokio::time::timeout(within, work)
        .await
        .unwrap_or(Err("too slow"));
    // Only whole lines: the last one may have been cut.
    let whole = answer.iter().rposition(|b| *b == b'\n').unwrap_or(0);
    let texts: Vec<String> = answer[..whole]
        .split(|b| *b == b'\n')
        .filter(|line| !line.is_empty())
        .map(serde_json::from_slice)
        .collect::<Result<_, _>>()
        .map_err(|_| "answer")?;
    match ended {
        Err(reason) if texts.is_empty() => Err(reason),
        _ => Ok(texts),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn address(data: &Value) -> String {
        let p = base64::engine::general_purpose::STANDARD.encode(data.to_string());
        format!("https://www.afip.gob.ar/fe/qr/?p={p}")
    }

    /// The example of ARCA's specification.
    fn example() -> Value {
        json!({
            "ver": 1, "fecha": "2020-10-13", "cuit": 30_000_000_007_u64, "ptoVta": 10,
            "tipoCmp": 1, "nroCmp": 94, "importe": 12100, "moneda": "DOL", "ctz": 65,
            "tipoDocRec": 80, "nroDocRec": 20_000_000_001_u64, "tipoCodAut": "E",
            "codAut": 70_417_054_367_476_u64
        })
    }

    fn one(text: &str) -> FiscalCode {
        match sort_out(&[text.to_string()]) {
            Found::Fiscal(codes) => codes[0].clone(),
            other => panic!("{other:?}: {text}"),
        }
    }

    #[test]
    fn the_example_of_arca_is_read_however_the_issuer_wrote_it() {
        let want = FiscalCode {
            issue_date: NaiveDate::from_ymd_opt(2020, 10, 13).unwrap(),
            supplier_tax_id: "30-00000000-7".into(),
            point_of_sale: 10,
            type_code: 1,
            document_number: 94,
            total_amount: "12100.00".into(),
            currency: Some("USD".into()),
            buyer_tax_id: Some("20-00000000-1".into()),
            cae: "70417054367476".into(),
        };
        let printed = address(&example());
        assert_eq!(one(&printed), want);
        assert_eq!(one(&printed.replace("www.afip", "arca")), want);
        assert_eq!(one(printed.trim_end_matches('=')), want, "no padding");
        assert_eq!(
            one(&printed.replace('=', "%3D").replacen("p%3D", "p=", 1)),
            want
        );
        // Numbers as text, as some issuers print them.
        let mut text = example();
        text["tipoCmp"] = json!("001");
        text["cuit"] = json!("30000000007");
        assert_eq!(one(&address(&text)), want);
    }

    #[test]
    fn what_is_not_a_usable_fiscal_code_is_told_apart() {
        let sorted =
            |texts: &[&str]| sort_out(&texts.iter().map(ToString::to_string).collect::<Vec<_>>());
        let printed = address(&example());
        assert_eq!(sorted(&[]), Found::Nothing);
        for other in [
            "https://pagos.example.test/x",
            "hola",
            &printed.replace("afip.gob.ar", "afip.gob.ar.example.test"),
            &printed.replace("https://www.", "https://x@"),
            &printed.replace("fe/qr", "otra/cosa"),
        ] {
            assert_eq!(sorted(&[other]), Found::NotFiscal, "{other}");
        }
        assert_eq!(
            sorted(&["https://www.arca.gob.ar/fe/qr/?p=???"]),
            Found::Failed
        );
        for missing in [
            "fecha", "cuit", "ptoVta", "tipoCmp", "nroCmp", "importe", "codAut",
        ] {
            let mut data = example();
            data.as_object_mut().unwrap().remove(missing);
            assert_eq!(
                sorted(&[&address(&data)]),
                Found::Failed,
                "without {missing}"
            );
        }
        let both = sorted(&["https://pagos.example.test/x", &printed]);
        assert!(matches!(both, Found::Fiscal(codes) if codes.len() == 1));
    }

    fn answered(found: &Found) -> (LabFiscalCodeStatus, Vec<(String, Vec<String>)>) {
        let dto = answers(found);
        let fields = dto.fields.into_iter().map(|f| (f.field, f.accepts));
        (dto.status, fields.collect())
    }

    fn rows(list: &[(&str, &[&str])]) -> Vec<(String, Vec<String>)> {
        list.iter()
            .map(|(f, v)| {
                (
                    (*f).to_string(),
                    v.iter().map(ToString::to_string).collect(),
                )
            })
            .collect()
    }

    fn found(changes: &[Value]) -> Found {
        let texts: Vec<String> = changes
            .iter()
            .map(|change| {
                let mut data = example();
                for (key, value) in change.as_object().unwrap() {
                    data[key] = value.clone();
                }
                address(&data)
            })
            .collect();
        sort_out(&texts)
    }

    #[test]
    fn a_code_says_what_a_case_should_keep_pesos_included() {
        let (status, fields) = answered(&found(&[json!({ "moneda": "PES" })]));
        assert_eq!(status, LabFiscalCodeStatus::Found);
        assert_eq!(
            fields,
            rows(&[
                ("documentType", &["Factura"]),
                ("letter", &["A"]),
                ("supplierTaxId", &["30-00000000-7"]),
                ("buyerTaxId", &["20-00000000-1"]),
                ("pointOfSale", &["10"]),
                ("documentNumber", &["94"]),
                ("issueDate", &["2020-10-13"]),
                ("currency", &["ARS"]),
                ("totalAmount", &["12100.00"]),
                ("cae", &["70417054367476"]),
            ])
        );
    }

    #[test]
    fn what_the_code_does_not_say_is_absent() {
        let other = json!({ "moneda": "XYZ", "tipoCmp": 999, "tipoDocRec": 96 });
        let (_, fields) = answered(&found(&[other]));
        let keys: Vec<&str> = fields.iter().map(|f| f.0.as_str()).collect();
        assert_eq!(
            keys,
            [
                "supplierTaxId",
                "pointOfSale",
                "documentNumber",
                "issueDate",
                "totalAmount",
                "cae"
            ]
        );
    }

    #[test]
    fn a_code_of_two_letters_and_a_credit_note() {
        // The total of a credit note is given without sign, as `compare` takes it.
        let note = json!({ "tipoCmp": 53, "importe": -12.5 });
        let (_, fields) = answered(&found(&[note]));
        assert_eq!(fields[0], rows(&[("documentType", &["NotaCredito"])])[0]);
        assert_eq!(fields[1], rows(&[("letter", &["A", "M"])])[0]);
        assert_eq!(fields[8], rows(&[("totalAmount", &["12.50"])])[0]);
    }

    #[test]
    fn several_codes_give_each_value_once() {
        let (_, fields) = answered(&found(&[json!({}), json!({ "nroCmp": 95, "tipoCmp": 6 })]));
        assert_eq!(fields[1], rows(&[("letter", &["A", "B"])])[0]);
        assert_eq!(fields[5], rows(&[("documentNumber", &["94", "95"])])[0]);
        assert_eq!(fields[0], rows(&[("documentType", &["Factura"])])[0]);
    }

    #[test]
    fn without_a_usable_code_there_are_no_data() {
        for (found, status) in [
            (Found::Nothing, LabFiscalCodeStatus::None),
            (Found::NotFiscal, LabFiscalCodeStatus::None),
            (Found::Failed, LabFiscalCodeStatus::Failed),
        ] {
            assert_eq!(answered(&found), (status, Vec::new()), "{found:?}");
        }
    }

    #[tokio::test]
    async fn the_reader_does_not_receive_the_settings_of_the_server() {
        // Cargo sets this one for every test, like the server has its keys.
        assert!(std::env::var_os("CARGO_MANIFEST_DIR").is_some());
        let mut asks = Command::new("sh");
        asks.args(["-c", r#"printf '"%s"\n' "${CARGO_MANIFEST_DIR:-nothing}""#]);
        assert_eq!(
            run(asks, b"", Duration::from_secs(10)).await,
            Ok(vec!["nothing".into()])
        );
    }

    #[tokio::test]
    async fn a_reader_that_hangs_or_fails_is_given_up() {
        let started = std::time::Instant::now();
        let mut hangs = Command::new("sleep");
        hangs.arg("30");
        let within = Duration::from_millis(200);
        assert_eq!(run(hangs, b"x", within).await, Err("too slow"));
        assert!(started.elapsed() < Duration::from_secs(5));
        let within = Duration::from_secs(10);
        assert_eq!(
            run(Command::new("false"), b"x", within).await,
            Err("unreadable")
        );
        assert_eq!(
            run(Command::new("cat"), b"x\n", within).await,
            Err("answer")
        );
        assert_eq!(run(Command::new("cat"), b"", within).await, Ok(vec![]));
        assert_eq!(
            run(Command::new("cat"), b"\"a\"\n\"b\"\n", within).await,
            Ok(vec!["a".into(), "b".into()])
        );
        // What it found before failing or hanging still counts.
        for end in ["exit 9", "sleep 30"] {
            let mut late = Command::new("sh");
            late.args(["-c", &format!("cat; {end}")]);
            let within = Duration::from_secs(1);
            assert_eq!(
                run(late, b"\"a\"\n\"b", within).await,
                Ok(vec!["a".into()]),
                "{end}"
            );
        }
    }
}
