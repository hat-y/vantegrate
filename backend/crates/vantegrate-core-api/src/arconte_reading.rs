//! Reading of Arconte documents (T7 of arconte-os, S5, S6, S8): the `arconte.read` job. One job per
//! document (enqueued by the upload and by reprocess) loads the stored file, asks OpenRouter to
//! read it with the first model of `arconte_settings.reading_models` (the company's own credential,
//! else the platform's), maps the answer onto the document and its lines and moves the document
//! from `processing` to `review` / `validated` or, on failure, to `error` with a Spanish message.
//! Every call waits at most `arconte_settings.timeout_sec` (the tenant's setting, or its default).
//! The request is [`vantegrate_core_outbound::DocumentRequest`] and the answer is mapped by
//! [`crate::arconte::ask`].
//!
//! The JSON the model writes is the Salesforce one (`ArconteExtractionService`): `tipoDocumento`,
//! `letra`, `proveedorExterior`, `campos.<clave> = { valor, confianza }`, `lineas[]`,
//! `observaciones`. Port of `ArconteExtractionService.apply`: dates, amounts and CUIT are
//! normalised, the confidence of every field found (0-100, 50 when the model gave none) is kept in
//! `field_confidence` under the API name of the field (`totalAmount`...), the overall confidence is
//! their rounded mean, and `unique_key` is computed for duplicate detection (T8).
//!
//! Re-reading (S8, `Reread` / `Agreement` features of `arconte_settings`, simplified from
//! `ArconteProcessQueueable`): when `Reread` is on and the overall confidence is below the
//! threshold, the file is read again with `control_model`, told which data were in doubt and what
//! was read before. The first reading stays the document's value; per field:
//! - both readings equal: with `Agreement` on, the confidence rises to the threshold (two
//!   independent readings agree); with it off, it stays as it was;
//! - they differ: the confidence drops below the threshold (flagged for a person).
//!
//! Every reading that answered is also kept (`arconte_readings`, laboratorio A1), in the transaction that fills the document: neither the agreement above, a correction nor a
//! later reading changes it.
//!
//! A `REREAD` entry in `validation` says what happened; the validations and alerts of T8
//! (`arconte_validation::assess`) run in the same transaction, keep that entry and set the status
//! (`validated` or `review`). A failed re-reading keeps the first reading.
//!
//! Failures that retrying cannot fix (provider down or slow, unreadable file or credential, unusable
//! answer) are not job errors: the document goes to `error` and a person reprocesses it. Only store errors are
//! returned to the runner (retried); when the last attempt fails too, the document goes to `error`
//! ("No se pudo leer el documento; probá Releer") instead of staying in `processing`. A worker that
//! dies in the middle leaves the document in `processing`: reprocess accepts it after
//! `STUCK_PROCESSING_MINUTES` (10).

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine;
use chrono::NaiveDate;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use vantegrate_core_jobs::{JobContext, JobError, JobRunner};
use vantegrate_core_outbound::{DocumentRequest, Outbound};
use vantegrate_core_storage::{ObjectKey, ObjectStore, Scope, Storage};
use vantegrate_core_store::Store;
use vantegrate_core_store::arconte_documents::{
    ArconteFileRow, ArconteLineRow, ArconteSettingsRow, NewArconteReading, PatchValue,
};
use vantegrate_core_store::jobs::NewJob;
use vantegrate_core_store::secrets::SecretKeys;
use vantegrate_core_store::vantios::AiUsageEntry;
use vantegrate_core_store::{StoreError, TenantContext, TenantTx};
use vantegrate_core_types::arconte::ArconteProcessing;
use vantegrate_core_types::arconte_documents::{ArconteDocumentLine, ArconteReadField};
use vantegrate_core_types::modules;

use crate::ai_ledger;
use crate::arconte::{ask, processing_of};
use crate::arconte_documents::{default_settings, feature_on, line_dto, unique_key_of};
use crate::error::ApiError;
use crate::external_credentials::{CREDENTIAL_UNREADABLE, Payer, openrouter_client_for};
use crate::fiscal_code::{self, Found};
use crate::permission_sets::internal;

pub const QUEUE: &str = "arconte.read";
/// Runner attempts (store failures only) before the job is dead.
pub const MAX_ATTEMPTS: i32 = 3;

/// The reading prompt: port of `ArconteExtractionService.INSTRUCTIONS` (shape and rules).
pub const PROMPT: &str = r#"Sos Arconte, un agente que lee comprobantes comerciales de Argentina (facturas A, B, C, M y E, notas de crédito y débito, remitos, órdenes de compra, recibos) y devuelve sus datos estructurados. Leé el documento adjunto y respondé SOLO con un objeto JSON válido, sin texto antes ni después y sin bloques de código, con esta forma exacta:
{"tipoDocumento":"Factura|NotaCredito|NotaDebito|Remito|OrdenCompra|Recibo|Otro","letra":"A|B|C|M|E o null","proveedorExterior":false,"codigoQr":false,"campos":{"proveedorRazonSocial":{"valor":"","confianza":0},"proveedorCuit":{"valor":"","confianza":0},"compradorRazonSocial":{"valor":"","confianza":0},"compradorCuit":{"valor":"","confianza":0},"puntoVenta":{"valor":"","confianza":0},"numero":{"valor":"","confianza":0},"fechaEmision":{"valor":"AAAA-MM-DD","confianza":0},"fechaVencimiento":{"valor":"AAAA-MM-DD","confianza":0},"condicionVenta":{"valor":"","confianza":0},"moneda":{"valor":"ARS|USD|EUR o null","confianza":0},"netoGravado":{"valor":0,"confianza":0},"noGravado":{"valor":0,"confianza":0},"iva":{"valor":0,"confianza":0},"percepciones":{"valor":0,"confianza":0},"total":{"valor":0,"confianza":0},"cae":{"valor":"","confianza":0},"caeVencimiento":{"valor":"AAAA-MM-DD","confianza":0}},"lineas":[{"codigo":"","descripcion":"","cantidad":0,"unidad":"","precioUnitario":0,"alicuotaIva":null,"importe":0}],"observaciones":""}
Reglas:
- El proveedor es quien EMITE el comprobante; el comprador es quien lo recibe.
- "valor" es null cuando el dato no figura en el documento. Nunca inventes ni completes un dato que no se lee.
- "confianza" es un entero de 0 a 100: qué tan seguro estás de haber leído bien ESE campo. Bajala cuando el texto esté borroso, tapado, manuscrito o sea ambiguo.
- Fechas en formato AAAA-MM-DD (los comprobantes argentinos escriben día/mes/año).
- Importes como números JSON con punto decimal y sin separador de miles ni símbolo de moneda.
- "puntoVenta" y "numero" van por separado, solo dígitos, conservando los ceros a la izquierda.
- "moneda" es el código ISO (ARS, USD, EUR). En un comprobante argentino el signo "$" solo es ARS. Si no figura ningún símbolo ni moneda, es null.
- "netoGravado" es el subtotal gravado; "noGravado" suma no gravado y exento; "iva" suma todas las alícuotas; "percepciones" suma percepciones, impuestos internos y otros tributos.
- "total" es el total DEL COMPROBANTE: neto gravado + no gravado + IVA + percepciones. Si el documento muestra además un "total a pagar", "saldo" o "importe a pagar" que suma o resta saldos anteriores, pagos a cuenta o intereses, NO es el total: usá el total del comprobante o del período.
- Antes de responder comprobá que netoGravado + noGravado + iva + percepciones dé el total. Si no da, volvé a leer esos importes en el pie del comprobante, dígito por dígito.
- El CUIT tiene 11 dígitos y el último es un dígito verificador: leelo dígito por dígito.
- "codigoQr" es true si en el documento se ve un código QR, sea el fiscal de ARCA o cualquier otro.
- "proveedorExterior" es true cuando el emisor no es argentino: no muestra CUIT y sí una identificación fiscal de otro país (EIN, VAT, RUT, RFC, NIF…) o un domicilio fuera de Argentina. En ese caso "proveedorCuit" lleva esa identificación tal como figura, con su sigla (por ejemplo "EIN 99-4690650"), o null si no figura ninguna. Un comprobante del exterior no lleva IVA argentino: si no discrimina impuestos, su importe va en "noGravado" y "netoGravado" e "iva" quedan en 0.
- En un ticket o tique factura el comprobante se identifica con "NRO.T.", "Nro. Comp." o similar, con la forma PPPP-NNNNNNNN (punto de venta y número). No uses el número de caja, de terminal, de transacción ni el código de un producto.
- "lineas" trae un elemento por renglón de producto o servicio, en el orden del documento. "alicuotaIva" es el porcentaje de IVA del renglón (21, 10.5, 27). Es null cuando el renglón no muestra su alícuota y el documento no la dice para ese renglón. Es 0 solo para un renglón que figura como exento o con 0 %. "importe" es el importe del renglón tal como figura.
- "observaciones": una oración breve con lo que un administrativo debería mirar (anotaciones a mano, sellos, datos ilegibles), o cadena vacía. Habla del documento: nunca de vos, ni de qué sos, ni de cómo se lee."#;

/// The last line of the answer format: [`PROMPT`] is that format followed by the reading rules.
const RULES_HEADER: &str = "\nReglas:\n";

fn format_and_rules() -> (&'static str, &'static str) {
    let at = PROMPT
        .find(RULES_HEADER)
        .map_or(PROMPT.len(), |i| i + RULES_HEADER.len());
    PROMPT.split_at(at)
}

/// The rules of the code («Las originales»): the part of [`PROMPT`] a company can change.
pub(crate) fn original_rules() -> &'static str {
    format_and_rules().1
}

/// The rules a company reads with: what it published last (S66), else the ones of the code. Every
/// reading of a document, and the Laboratory, ask here.
pub(crate) async fn rules_in_force(tx: &mut TenantTx) -> Result<String, StoreError> {
    let published = tx.lab_publication_in_force().await?.and_then(|p| p.rules);
    Ok(rules_of(published))
}

/// The rules of a publication's `rules`: `None` (the originals, or nothing published) is the code's.
pub(crate) fn rules_of(published: Option<String>) -> String {
    published.unwrap_or_else(|| original_rules().to_string())
}

/// [`PROMPT`] with `rules` instead of the original ones.
pub(crate) fn prompt_with(rules: &str) -> String {
    format!("{}{rules}", format_and_rules().0)
}

// ── Mapping (pure) ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// Text cut to this many characters.
    Text(usize),
    /// Text cut to this many characters, upper case.
    Upper(usize),
    /// CUIT: 11 digits become `NN-NNNNNNNN-N`.
    TaxId(usize),
    Date,
    Money,
}

/// `(model key, API name, column, Spanish label, kind)`: `ArconteExtractionService.FIELD_BY_KEY`.
/// Lengths are those of the T6 columns.
const FIELDS: [(&str, &str, &str, &str, Kind); 17] = [
    (
        "proveedorRazonSocial",
        "supplierName",
        "supplier_name",
        "razón social del proveedor",
        Kind::Text(200),
    ),
    (
        "proveedorCuit",
        "supplierTaxId",
        "supplier_tax_id",
        "CUIT del proveedor",
        Kind::TaxId(20),
    ),
    (
        "compradorRazonSocial",
        "buyerName",
        "buyer_name",
        "razón social del comprador",
        Kind::Text(200),
    ),
    (
        "compradorCuit",
        "buyerTaxId",
        "buyer_tax_id",
        "CUIT del comprador",
        Kind::TaxId(20),
    ),
    (
        "puntoVenta",
        "pointOfSale",
        "point_of_sale",
        "punto de venta",
        Kind::Text(10),
    ),
    (
        "numero",
        "documentNumber",
        "document_number",
        "número",
        Kind::Text(20),
    ),
    (
        "fechaEmision",
        "issueDate",
        "issue_date",
        "fecha de emisión",
        Kind::Date,
    ),
    (
        "fechaVencimiento",
        "dueDate",
        "due_date",
        "fecha de vencimiento",
        Kind::Date,
    ),
    (
        "condicionVenta",
        "paymentTerms",
        "payment_terms",
        "condición de venta",
        Kind::Text(200),
    ),
    ("moneda", "currency", "currency", "moneda", Kind::Upper(3)),
    (
        "netoGravado",
        "netAmount",
        "net_amount",
        "neto gravado",
        Kind::Money,
    ),
    (
        "noGravado",
        "nonTaxedAmount",
        "non_taxed_amount",
        "no gravado",
        Kind::Money,
    ),
    ("iva", "vatAmount", "vat_amount", "IVA", Kind::Money),
    (
        "percepciones",
        "perceptionsAmount",
        "perceptions_amount",
        "percepciones",
        Kind::Money,
    ),
    ("total", "totalAmount", "total_amount", "total", Kind::Money),
    ("cae", "cae", "cae", "CAE", Kind::Text(20)),
    (
        "caeVencimiento",
        "caeDueDate",
        "cae_due_date",
        "vencimiento del CAE",
        Kind::Date,
    ),
];

const DOCUMENT_TYPES: [&str; 7] = [
    "Factura",
    "NotaCredito",
    "NotaDebito",
    "Remito",
    "OrdenCompra",
    "Recibo",
    "Otro",
];
/// Confidence given to a value the model did not rate (`ArconteExtractionService.apply`).
const DEFAULT_CONFIDENCE: i32 = 50;
const MAX_LINES: usize = 500;

/// One field read: its normalised text (`YYYY-MM-DD` for dates, 2 decimals for amounts) and its
/// confidence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FieldRead {
    pub value: Option<String>,
    pub confidence: i32,
    /// Whether the model gave that confidence, or it is [`DEFAULT_CONFIDENCE`].
    pub rated: bool,
}

/// What one reading says about the document.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Reading {
    pub document_type: String,
    pub letter: Option<String>,
    pub supplier_foreign: bool,
    /// By API name; only the fields the model gave a value for.
    pub fields: BTreeMap<&'static str, FieldRead>,
    pub lines: Vec<ArconteLineRow>,
    pub notes: Option<String>,
}

/// A JSON member as trimmed text; `null`, empty and the word "null" are nothing.
fn text_of(v: &Value) -> Option<String> {
    let t = match v {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        _ => return None,
    };
    (!t.is_empty() && !t.eq_ignore_ascii_case("null")).then_some(t)
}

fn cut(s: &str, max: usize) -> String {
    s.chars().filter(|c| *c != '\0').take(max).collect()
}

/// `ArconteExtractionService.toDecimal`: a JSON number, or an amount written in the Argentine way
/// (`1.234,56`) or the English one (`1,234.56`), as plain decimal text (`-1234.56`).
pub(crate) fn to_decimal_text(v: &Value) -> Option<String> {
    let raw = match v {
        Value::Number(n) => {
            let s = n.to_string();
            if s.contains(['e', 'E']) {
                // A float in exponent form (1e-7): the only place a float is parsed; the model
                // wrote it as a float already.
                return Some(format!("{:.6}", s.parse::<f64>().ok()?));
            }
            s
        }
        Value::String(s) => s.clone(),
        _ => return None,
    };
    let mut s: String = raw
        .chars()
        .filter(|c| c.is_ascii_digit() || matches!(c, ',' | '.' | '-'))
        .collect();
    if s.is_empty() {
        return None;
    }
    match (s.rfind(','), s.rfind('.')) {
        (Some(c), Some(d)) if c > d => s = s.replace('.', "").replace(',', "."),
        (Some(_), Some(_)) => s = s.replace(',', ""),
        (Some(_), None) => s = s.replace(',', "."),
        _ => {}
    }
    let digits = s.strip_prefix('-').unwrap_or(&s);
    let (int, frac) = digits.split_once('.').unwrap_or((digits, ""));
    let all_digits = |p: &str| p.bytes().all(|b| b.is_ascii_digit());
    let well_formed = all_digits(int)
        && all_digits(frac)
        && !(int.is_empty() && frac.is_empty())
        && !digits.matches('.').skip(1).any(|_| true);
    well_formed.then_some(s)
}

/// Rounds decimal text half up to `scale` fraction digits, exactly (no float); `None` when the
/// integer part has more than `max_int` digits. `-0.001` at scale 2 is `0.00`.
pub(crate) fn round_decimal(s: &str, scale: usize, max_int: usize) -> Option<String> {
    let (neg, digits) = match s.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, s),
    };
    let (int, frac) = digits.split_once('.').unwrap_or((digits, ""));
    let mut all: Vec<u8> = int.bytes().chain(frac.bytes().take(scale)).collect();
    let mut kept_frac = frac.len().min(scale);
    while kept_frac < scale {
        all.push(b'0');
        kept_frac += 1;
    }
    if frac.as_bytes().get(scale).is_some_and(|d| *d >= b'5') {
        let mut i = all.len();
        loop {
            if i == 0 {
                all.insert(0, b'1');
                break;
            }
            i -= 1;
            if all[i] == b'9' {
                all[i] = b'0';
            } else {
                all[i] += 1;
                break;
            }
        }
    }
    let split = all.len() - scale;
    let int_part = String::from_utf8(all[..split].to_vec()).ok()?;
    let int_part = int_part.trim_start_matches('0');
    let int_part = if int_part.is_empty() { "0" } else { int_part };
    if int_part.len() > max_int {
        return None;
    }
    let frac_part = String::from_utf8(all[split..].to_vec()).ok()?;
    let zero = int_part == "0" && frac_part.bytes().all(|b| b == b'0');
    let sign = if neg && !zero { "-" } else { "" };
    Some(if scale == 0 {
        format!("{sign}{int_part}")
    } else {
        format!("{sign}{int_part}.{frac_part}")
    })
}

/// `ArconteExtractionService.toDate`: `AAAA-MM-DD` (anything after it is ignored) or the local
/// `D/M/AAAA` (`-` and `.` also separate; a 2-digit year is 20xx). `None` for an impossible date.
pub(crate) fn parse_date(s: &str) -> Option<NaiveDate> {
    let mut parts: Vec<String> = Vec::new();
    let mut cur = String::new();
    for c in s.trim().chars() {
        if c.is_ascii_digit() {
            cur.push(c);
        } else if matches!(c, '-' | '/' | '.') && !cur.is_empty() && parts.len() < 2 {
            parts.push(std::mem::take(&mut cur));
        } else {
            break;
        }
    }
    if !cur.is_empty() {
        parts.push(cur);
    }
    let [a, b, c] = <[String; 3]>::try_from(parts).ok()?;
    let n = |p: &str| p.parse::<u32>().ok();
    if a.len() == 4 {
        NaiveDate::from_ymd_opt(i32::try_from(n(&a)?).ok()?, n(&b)?, n(&c)?)
    } else if matches!(c.len(), 2 | 4) && a.len() <= 2 {
        let year = i32::try_from(n(&c)?).ok()? + if c.len() == 2 { 2000 } else { 0 };
        NaiveDate::from_ymd_opt(year, n(&b)?, n(&a)?)
    } else {
        None
    }
}

/// `ArconteExtractionService.formatTaxId`: 11 digits are written `NN-NNNNNNNN-N`.
pub(crate) fn format_tax_id(raw: &str) -> String {
    let digits: String = raw.chars().filter(char::is_ascii_digit).collect();
    if digits.len() == 11 {
        format!("{}-{}-{}", &digits[..2], &digits[2..10], &digits[10..])
    } else {
        raw.trim().to_string()
    }
}

fn normalize(kind: Kind, v: &Value, foreign_supplier_id: bool) -> Option<String> {
    match kind {
        Kind::Date => parse_date(&text_of(v)?).map(|d| d.format("%Y-%m-%d").to_string()),
        Kind::Money => round_decimal(&to_decimal_text(v)?, 2, 16),
        Kind::Text(max) => text_of(v).map(|t| cut(&t, max)),
        Kind::Upper(max) => text_of(v).map(|t| cut(&t, max).to_uppercase()),
        Kind::TaxId(max) => {
            let t = text_of(v)?;
            let t = if foreign_supplier_id {
                t
            } else {
                format_tax_id(&t)
            };
            Some(cut(&t, max))
        }
    }
}

fn is_true(v: Option<&Value>) -> bool {
    match v {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s.trim().eq_ignore_ascii_case("true"),
        _ => false,
    }
}

/// The 0..=100 integer of a model confidence (a number or numeric text), `None` if absent.
fn confidence_of(v: Option<&Value>) -> Option<i32> {
    let text = to_decimal_text(v?)?;
    let int = text.split('.').next()?;
    let n: i64 = int.parse().ok()?;
    Some(n.clamp(0, 100) as i32)
}

/// Port of `ArconteExtractionService.apply` over the JSON of `documento`. `Err` = the answer has
/// no `campos` object (nothing was read).
pub(crate) fn parse_reading(doc: &Value) -> Result<Reading, &'static str> {
    let campos = doc
        .get("campos")
        .and_then(Value::as_object)
        .ok_or("La lectura no devolvió los datos del comprobante.")?;
    let document_type = doc
        .get("tipoDocumento")
        .and_then(text_of_ref)
        .filter(|t| DOCUMENT_TYPES.contains(&t.as_str()))
        .unwrap_or_else(|| "Otro".to_string());
    let letter = doc
        .get("letra")
        .and_then(text_of_ref)
        .map(|l| cut(&l, 2).to_uppercase());
    let supplier_foreign = is_true(doc.get("proveedorExterior"));

    let mut fields = BTreeMap::new();
    for (key, api, _, _, kind) in FIELDS {
        let raw = campos.get(key);
        let (value, confidence) = match raw {
            Some(Value::Object(wrapped)) => (
                wrapped.get("valor").cloned().unwrap_or(Value::Null),
                confidence_of(wrapped.get("confianza")),
            ),
            Some(other) => (other.clone(), None),
            None => (Value::Null, None),
        };
        let foreign_id = supplier_foreign && api == "supplierTaxId";
        if let Some(text) = normalize(kind, &value, foreign_id) {
            fields.insert(
                api,
                FieldRead {
                    value: Some(text),
                    confidence: confidence.unwrap_or(DEFAULT_CONFIDENCE),
                    rated: confidence.is_some(),
                },
            );
        }
    }

    let mut lines = Vec::new();
    for item in doc
        .get("lineas")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(row) = item.as_object() else {
            continue;
        };
        let get = |k: &str| row.get(k).and_then(text_of_ref);
        let number = |k: &str, scale, max_int| {
            row.get(k)
                .and_then(to_decimal_text)
                .and_then(|t| round_decimal(&t, scale, max_int))
        };
        lines.push(ArconteLineRow {
            line_number: lines.len() as i32 + 1,
            code: get("codigo").map(|t| cut(&t, 50)),
            description: get("descripcion").map(|t| cut(&t, 255)),
            quantity: number("cantidad", 4, 14),
            unit: get("unidad").map(|t| cut(&t, 20)),
            unit_price: number("precioUnitario", 4, 14),
            vat_rate: number("alicuotaIva", 2, 3),
            amount: number("importe", 2, 16),
        });
        if lines.len() >= MAX_LINES {
            break;
        }
    }
    let notes = doc
        .get("observaciones")
        .and_then(text_of_ref)
        .map(|t| t.chars().filter(|c| *c != '\0').collect());
    Ok(Reading {
        document_type,
        letter,
        supplier_foreign,
        fields,
        lines,
        notes,
    })
}

fn text_of_ref(v: &Value) -> Option<String> {
    text_of(v)
}

impl Reading {
    pub(crate) fn value(&self, api: &str) -> Option<&str> {
        self.fields.get(api).and_then(|f| f.value.as_deref())
    }

    /// Mean confidence of the fields found, rounded half up; 0 when none was found.
    pub fn overall(confidence: &BTreeMap<&'static str, i32>) -> i32 {
        let n = confidence.len() as i32;
        if n == 0 {
            return 0;
        }
        (confidence.values().sum::<i32>() * 2 + n) / (2 * n)
    }

    pub fn confidence(&self) -> BTreeMap<&'static str, i32> {
        self.fields
            .iter()
            .map(|(api, f)| (*api, f.confidence))
            .collect()
    }

    pub fn unique_key(&self) -> Option<String> {
        unique_key_of(
            self.value("supplierTaxId"),
            self.supplier_foreign,
            self.value("supplierName"),
            Some(&self.document_type),
            self.letter.as_deref(),
            self.value("pointOfSale"),
            self.value("documentNumber"),
        )
    }
}

/// Start of the SHA-256 of the prompt sent: tells apart the readings made with another text.
fn prompt_version(prompt: &str) -> String {
    format!("{:x}", Sha256::digest(prompt))[..16].to_string()
}

/// The values the model gave, normalised, each with its own confidence and without the defaults of
/// [`parse_reading`].
pub(crate) fn given(reading: &Reading, answer: &Value) -> Vec<ArconteReadField> {
    let unrated = |field: &str, value: String| ArconteReadField {
        field: field.to_string(),
        value,
        confidence: None,
    };
    let gave = |key: &str| answer.get(key).and_then(text_of).is_some();
    let mut fields = Vec::new();
    if gave("tipoDocumento") {
        fields.push(unrated("documentType", reading.document_type.clone()));
    }
    fields.extend(reading.letter.clone().map(|l| unrated("letter", l)));
    if gave("proveedorExterior") {
        let foreign = reading.supplier_foreign.to_string();
        fields.push(unrated("supplierForeign", foreign));
    }
    for (_, api, _, _, _) in FIELDS {
        let Some(read) = reading.fields.get(api) else {
            continue;
        };
        fields.extend(read.value.clone().map(|value| ArconteReadField {
            field: api.to_string(),
            value,
            confidence: read.rated.then_some(read.confidence),
        }));
    }
    fields
}

pub(crate) fn lines_of(reading: &Reading) -> Vec<ArconteDocumentLine> {
    reading.lines.iter().cloned().map(line_dto).collect()
}

/// The reading as it is kept: what the model gave ([`given`]) plus its untouched `answer`.
pub(crate) fn kept(
    reading: &Reading,
    answer: &Value,
    kind: &'static str,
    model: &str,
    prompt: &str,
) -> Result<NewArconteReading, serde_json::Error> {
    Ok(NewArconteReading {
        kind,
        model: model.to_string(),
        prompt_version: prompt_version(prompt),
        fields: serde_json::to_string(&given(reading, answer))?,
        lines: serde_json::to_string(&lines_of(reading))?,
        answer: serde_json::to_string(answer)?,
    })
}

/// `(API name, Spanish label)` of every field a reading fills, in the order of the form.
pub(crate) fn field_labels() -> impl Iterator<Item = (&'static str, &'static str)> {
    FIELDS.iter().map(|(_, api, _, label, _)| (*api, *label))
}

/// How the second reading changed the confidence of the first one.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct Reconciled {
    pub confidence: BTreeMap<&'static str, i32>,
    /// Labels of the data that were in doubt and both readings agree on.
    pub agreed: Vec<&'static str>,
    /// Labels of the data the readings differ on.
    pub differ: Vec<&'static str>,
}

/// Per-field agreement of two readings (see the module docs). The saved values stay the first
/// reading's; only the confidence moves.
pub(crate) fn reconcile(
    first: &Reading,
    second: &Reading,
    threshold: i32,
    agreement: bool,
) -> Reconciled {
    let mut out = Reconciled::default();
    for (_, api, _, label, _) in FIELDS {
        let one = first.fields.get(api);
        let two = second.fields.get(api);
        match (one, two) {
            (None, None) => {}
            (None, Some(_)) => out.differ.push(label),
            (Some(a), Some(b)) if a.value == b.value => {
                let mut c = a.confidence;
                if agreement && c < threshold {
                    c = threshold;
                    out.agreed.push(label);
                }
                out.confidence.insert(api, c);
            }
            (Some(a), other) => {
                let theirs = other.map_or(0, |b| b.confidence);
                out.confidence
                    .insert(api, a.confidence.min(theirs).min(threshold - 1).max(0));
                out.differ.push(label);
            }
        }
    }
    out
}

/// The columns a reading assigns (every one, so a re-reading leaves nothing stale).
pub(crate) fn assignments(
    reading: &Reading,
    overall: i32,
    model: &str,
    processing_ms: i64,
) -> Vec<(&'static str, PatchValue)> {
    let mut out: Vec<(&'static str, PatchValue)> = vec![
        (
            "document_type",
            PatchValue::Text(Some(reading.document_type.clone())),
        ),
        ("letter", PatchValue::Text(reading.letter.clone())),
        (
            "supplier_foreign",
            PatchValue::Bool(reading.supplier_foreign),
        ),
    ];
    for (_, api, column, _, kind) in FIELDS {
        let value = reading.value(api).map(str::to_string);
        out.push((
            column,
            match kind {
                Kind::Date => PatchValue::Date(value.and_then(|v| parse_date(&v))),
                Kind::Money => PatchValue::Numeric(value),
                _ => PatchValue::Text(value),
            },
        ));
    }
    out.push(("notes", PatchValue::Text(reading.notes.clone())));
    out.push(("confidence", PatchValue::Numeric(Some(overall.to_string()))));
    out.push(("model", PatchValue::Text(Some(cut(model, 200)))));
    // `processing_ms` is an INTEGER column: the numeric text is assigned through `::numeric`.
    out.push((
        "processing_ms",
        PatchValue::Numeric(Some(processing_ms.clamp(0, i32::MAX as i64).to_string())),
    ));
    out.push(("unique_key", PatchValue::Text(reading.unique_key())));
    out
}

/// The note appended to the prompt of the second reading: what was in doubt and what was read.
pub(crate) fn reread_note(first: &Reading, threshold: i32) -> String {
    let doubts: Vec<String> = FIELDS
        .iter()
        .filter_map(|(key, api, _, _, _)| {
            let f = first.fields.get(api)?;
            (f.confidence < threshold)
                .then(|| format!("{key} (leído antes: {})", f.value.as_deref().unwrap_or("-")))
        })
        .collect();
    format!(
        "\n\nUna primera lectura de este mismo documento no quedó con suficiente seguridad en: {}. Volvé a leerlo con especial cuidado, dígito por dígito, y respondé el mismo JSON sin copiar lo anterior: si lo que ves es distinto, escribí lo que ves.",
        if doubts.is_empty() {
            "varios datos".to_string()
        } else {
            doubts.join("; ")
        }
    )
}

fn reread_validation(outcome: Option<&Reconciled>) -> Value {
    let (severity, message) = match outcome {
        None => (
            "WARN",
            "La relectura no se pudo completar: se conserva la primera lectura.".to_string(),
        ),
        Some(r) => {
            let mut message = "Relectura.".to_string();
            if !r.agreed.is_empty() {
                message.push_str(&format!(" Coinciden: {}.", r.agreed.join(", ")));
            }
            if !r.differ.is_empty() {
                message.push_str(&format!(" Difieren: {}.", r.differ.join(", ")));
            }
            (if r.differ.is_empty() { "OK" } else { "WARN" }, message)
        }
    };
    json!([{ "code": "REREAD", "severity": severity, "message": message }])
}

// ── The model ──────────────────────────────────────────────────────────────────────────────────

/// What every call about one document shares.
struct Source<'a> {
    payer: &'a Payer,
    base64: String,
    mime: String,
    timeout: Duration,
}

/// One call to a model about a document.
pub(crate) struct Call {
    pub processing: ArconteProcessing,
    /// A model worked on it, so it goes to the ledger.
    pub billed: bool,
    /// Sent, and nobody knows whether it was charged (`Asked::unsettled`).
    pub unsettled: bool,
    /// The key that paid stopped working (`Asked::key_refused`).
    pub key_refused: bool,
    pub provider: Option<String>,
    /// The reading with its untouched answer, or what to tell the person.
    pub read: Result<(Reading, Value), String>,
}

impl Call {
    /// A call that never told how it ended.
    pub(crate) fn failed(model: &str) -> Self {
        Self {
            processing: processing_of(None, model, ""),
            billed: false,
            unsettled: true,
            key_refused: false,
            provider: None,
            read: Err("El servicio de lectura no pudo procesar el documento.".into()),
        }
    }
}

/// One call with `model` asking `prompt`.
async fn call(source: &Source<'_>, model: &str, prompt: &str) -> Call {
    let request = DocumentRequest {
        model,
        prompt,
        base64: &source.base64,
        declared_mime: &source.mime,
    };
    let asked = ask(source.payer, &request, source.timeout).await;
    let read = match asked.result.documento {
        Some(documento) => parse_reading(&documento)
            .map(|reading| (reading, documento))
            .map_err(str::to_string),
        None => Err(asked
            .result
            .error
            .filter(|_| asked.explained)
            .unwrap_or_else(|| "El servicio de lectura no pudo procesar el documento.".into())),
    };
    Call {
        processing: asked.result.procesamiento,
        billed: asked.billed,
        unsettled: asked.unsettled,
        key_refused: asked.key_refused,
        provider: asked.provider,
        read,
    }
}

async fn read_once(
    source: &Source<'_>,
    prompt: &str,
    model: &str,
    note: Option<&str>,
    spent: &mut Vec<AiUsageEntry>,
) -> Result<(Reading, Value), String> {
    let prompt = format!("{prompt}{}", note.unwrap_or_default());
    let call = call(source, model, &prompt).await;
    if call.billed {
        spent.push(ai_ledger::ARCONTE_READ.processing(&call.processing));
    }
    call.read
}

/// The first reading of a document, with any model and any rules, storing nothing (the
/// Laboratory).
pub(crate) async fn try_model(
    payer: &Payer,
    base64: String,
    mime: String,
    timeout: Duration,
    model: &str,
    rules: &str,
) -> Call {
    let source = Source {
        payer,
        base64,
        mime,
        timeout,
    };
    call(&source, model, &prompt_with(rules)).await
}

/// What the worker stores when a document was read.
#[derive(Debug)]
pub(crate) struct Done {
    pub assignments: Vec<(&'static str, PatchValue)>,
    pub field_confidence: String,
    pub validation: String,
    pub lines: Vec<ArconteLineRow>,
    /// The readings to keep, in the order they were made.
    pub readings: Vec<NewArconteReading>,
    /// `None`: the comparison is off.
    pub fiscal_code: Option<Found>,
}

async fn read_document(
    payer: Result<Payer, String>,
    storage: &Storage,
    tenant: &TenantContext,
    file: &ArconteFileRow,
    settings: &ArconteSettingsRow,
    rules: &str,
    spent: &mut Vec<AiUsageEntry>,
) -> Result<Done, String> {
    const FILE_LOST: &str = "No se pudo recuperar el archivo subido. Probá volver a subirlo.";
    let key = file.storage_key.as_deref().ok_or(FILE_LOST)?;
    let scope = Scope::new(tenant.id(), modules::ARCONTE).map_err(|_| FILE_LOST)?;
    let key = ObjectKey::parse(key).map_err(|_| FILE_LOST)?;
    let object = storage.get(&scope, &key).await.map_err(|e| {
        tracing::warn!(event = "arconte.read.storage", error = %e);
        FILE_LOST.to_string()
    })?;
    if object.bytes.is_empty() {
        return Err("El archivo está vacío.".to_string());
    }
    let payer = payer?;
    let mime = file
        .content_type
        .clone()
        .or(object.content_type)
        .unwrap_or_else(|| "application/octet-stream".to_string());
    let source = Source {
        payer: &payer,
        base64: base64::engine::general_purpose::STANDARD.encode(&object.bytes),
        mime,
        timeout: Duration::from_secs(u64::try_from(settings.timeout_sec).unwrap_or(0).max(1)),
    };
    let model = settings
        .reading_models
        .first()
        .cloned()
        .unwrap_or_else(|| default_settings().reading_models.remove(0));
    let threshold = settings.confidence_threshold;

    let started = Instant::now();
    // The fiscal code is looked for meanwhile; whatever it gives, the reading goes on.
    let code = async {
        match feature_on(&settings.features, "FiscalCode") {
            true => Some(fiscal_code::find(&object.bytes, &source.mime).await),
            false => None,
        }
    };
    // Both readings ask with the same rules, whatever is published meanwhile.
    let prompt = prompt_with(rules);
    let (first, fiscal_code) = tokio::join!(read_once(&source, &prompt, &model, None, spent), code);
    let (first, answer) = first?;
    let keep = |reading: &Reading, answer: &Value, kind, model: &str| {
        kept(reading, answer, kind, model, &prompt).map_err(|e| {
            tracing::error!(event = "arconte.read.keep", error = %e);
            READ_FAILED.to_string()
        })
    };
    let mut readings = vec![keep(&first, &answer, "first", &model)?];
    let mut confidence = first.confidence();
    let mut validation = json!([]);
    if feature_on(&settings.features, "Reread") && Reading::overall(&confidence) < threshold {
        let note = reread_note(&first, threshold);
        let control = settings.control_model.as_str();
        match read_once(&source, &prompt, control, Some(&note), spent).await {
            Ok((second, answer)) => {
                readings.push(keep(&second, &answer, "control", control)?);
                let r = reconcile(
                    &first,
                    &second,
                    threshold,
                    feature_on(&settings.features, "Agreement"),
                );
                validation = reread_validation(Some(&r));
                confidence = r.confidence;
            }
            Err(_) => validation = reread_validation(None),
        }
    }
    let elapsed = started.elapsed().as_millis() as i64;
    let overall = Reading::overall(&confidence);
    Ok(Done {
        assignments: assignments(&first, overall, &model, elapsed),
        field_confidence: serde_json::to_string(&confidence).unwrap_or_else(|_| "{}".into()),
        validation: validation.to_string(),
        lines: first.lines,
        readings,
        fiscal_code,
    })
}

// ── Job ────────────────────────────────────────────────────────────────────────────────────────

/// Enqueues the reading of a document (same transaction as the change that needs it).
pub(crate) async fn enqueue_reading(tx: &mut TenantTx, document: Uuid) -> Result<(), ApiError> {
    tx.enqueue_job(&NewJob {
        queue: QUEUE,
        payload: json!({ "documentId": document }),
        delay: std::time::Duration::ZERO,
        max_attempts: MAX_ATTEMPTS,
    })
    .await
    .map_err(|e| internal(&e))?;
    Ok(())
}

/// Registers the handler. A server without OpenRouter or without object storage registers
/// nothing, so it never claims a reading it could not do (another server does).
pub fn register(
    runner: JobRunner,
    outbound: Outbound,
    storage: Storage,
    keys: Option<Arc<SecretKeys>>,
) -> JobRunner {
    if outbound.openrouter().is_err() || !storage.is_configured() {
        tracing::info!("arconte reading is off (needs CHAT_OPENROUTER_KEY and STORAGE_S3_*)");
        return runner;
    }
    runner.register(QUEUE, move |ctx| {
        let (outbound, storage, keys) = (outbound.clone(), storage.clone(), keys.clone());
        async move { handle(ctx, outbound, storage, keys).await }
    })
}

/// Shown when the job ran out of attempts: the person can press "Releer".
pub(crate) const READ_FAILED: &str = "No se pudo leer el documento; probá Releer";
/// Shown when Arconte's monthly AI cap stopped the reading.
pub(crate) const READ_CAPPED: &str = "Arconte llegó a su tope mensual de IA y no leyó este documento. Cargalo a mano o tocá Releer cuando se amplíe el tope o empiece el mes.";

async fn handle(
    ctx: JobContext,
    outbound: Outbound,
    storage: Storage,
    keys: Option<Arc<SecretKeys>>,
) -> Result<(), JobError> {
    let JobContext { store, tenant, job } = ctx;
    let Some(id) = job
        .payload
        .get("documentId")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
    else {
        tracing::error!(event = "arconte.read.bad_job", job = %job.id);
        return Ok(());
    };
    let result = process(&store, &tenant, id, &outbound, keys.as_deref(), &storage).await;
    if result.is_err() && job.attempts >= job.max_attempts {
        // The last attempt failed: the runner buries the job, so the document must not stay in
        // `processing`. Best effort: if this fails too, reprocess accepts it after 10 minutes.
        let marked = async {
            let mut tx = store.begin_tenant(&tenant).await?;
            tx.fail_arconte_reading(id, READ_FAILED).await?;
            crate::arconte_whatsapp::reply_after_reading(&mut tx, id).await?;
            tx.commit().await
        }
        .await;
        if let Err(e) = marked {
            tracing::error!(event = "arconte.read.mark_failed", document = %id, error = %e);
        }
    }
    result
}

/// One attempt: reads the document and stores the reading with its validations and alerts.
async fn process(
    store: &Store,
    tenant: &TenantContext,
    id: Uuid,
    outbound: &Outbound,
    keys: Option<&SecretKeys>,
    storage: &Storage,
) -> Result<(), JobError> {
    let mut tx = store.begin_tenant(tenant).await?;
    let file = tx.arconte_document_file(id).await?;
    let stored = tx.find_arconte_settings().await?;
    drop(tx); // never hold a transaction across the call to the model
    let settings = stored.unwrap_or_else(default_settings);
    let Some(file) = file.filter(|f| f.status == "processing") else {
        return Ok(()); // deleted, or already read by another job
    };
    // Arconte's own cap: the document stays, in `error`, to be typed in or read again later.
    let mut tx = store.begin_tenant(tenant).await?;
    if crate::ai_usage::stopped(&mut tx, "arconte").await? {
        tx.fail_arconte_reading(id, READ_CAPPED).await?;
        crate::arconte_whatsapp::reply_after_reading(&mut tx, id).await?;
        tx.commit().await?;
        return Ok(());
    }
    let payer = match openrouter_client_for(outbound, keys, &mut tx).await {
        Ok(payer) => Ok(payer),
        // Only a person can fix it, and the platform's account must not pay instead.
        Err(e) if e.code == CREDENTIAL_UNREADABLE => Err(e.detail),
        Err(e) => return Err(JobError(e.detail)),
    };
    let rules = rules_in_force(&mut tx).await?;
    drop(tx);

    let mut spent = Vec::new();
    let outcome = read_document(payer, storage, tenant, &file, &settings, &rules, &mut spent).await;
    ai_ledger::record(store, tenant, &spent).await;
    let mut tx = store.begin_tenant(tenant).await?;
    match outcome {
        Ok(done) => {
            // `review` until the validations decide.
            let stored = tx
                .complete_arconte_reading(
                    id,
                    "review",
                    &done.assignments,
                    &done.field_confidence,
                    &done.validation,
                    &done.lines,
                )
                .await?;
            if stored {
                for reading in &done.readings {
                    tx.insert_arconte_reading(id, reading).await?;
                }
                let found = done.fiscal_code.as_ref();
                let codes = found.and_then(Found::stored);
                tx.save_arconte_fiscal_codes(id, found.map(Found::status), codes.as_deref())
                    .await?;
                crate::arconte_validation::assess(&mut tx, id, &settings).await?;
                crate::arconte_whatsapp::reply_after_reading(&mut tx, id).await?;
            }
        }
        Err(message) => {
            tx.fail_arconte_reading(id, &message).await?;
            crate::arconte_whatsapp::reply_after_reading(&mut tx, id).await?;
        }
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A rate the model cannot see must arrive as `null`: a made-up 0 reads as an exempt line.
    #[test]
    fn the_prompt_asks_for_a_null_rate_unless_the_line_is_shown_as_exempt() {
        assert!(PROMPT.contains(r#""alicuotaIva":null"#));
        assert!(!PROMPT.contains(r#""alicuotaIva":0"#));
        assert!(PROMPT.contains(
            "\"alicuotaIva\" es el porcentaje de IVA del renglón (21, 10.5, 27). Es null cuando el renglón no muestra su alícuota y el documento no la dice para ese renglón. Es 0 solo para un renglón que figura como exento o con 0 %."
        ));
    }

    /// S49: the two parts are the text of before, and what Arconte records of it did not move.
    #[test]
    fn the_format_and_the_rules_of_today_are_the_prompt_byte_for_byte() {
        assert_eq!(prompt_version(PROMPT), "5eac428cbfb586b1");
        assert_eq!(prompt_with(original_rules()), PROMPT);
        let format = prompt_with("");
        assert!(format.starts_with("Sos Arconte"));
        assert!(format.contains(r#"{"tipoDocumento":"#));
        assert!(format.ends_with("\nReglas:\n"), "{format}");
        assert!(original_rules().starts_with("- El proveedor"));
        assert!(!original_rules().contains(r#"{"tipoDocumento":"#));
        assert_eq!(prompt_with("- otra"), format + "- otra");
    }

    fn doc() -> Value {
        json!({
            "tipoDocumento": "Factura", "letra": "a", "proveedorExterior": false,
            "campos": {
                "proveedorRazonSocial": {"valor": "  Ferretería Sur S.A. ", "confianza": 97},
                "proveedorCuit": {"valor": "30712345678", "confianza": 99},
                "puntoVenta": {"valor": "0004", "confianza": 90},
                "numero": {"valor": "00001234", "confianza": 60},
                "fechaEmision": {"valor": "18/06/2026", "confianza": 95},
                "fechaVencimiento": {"valor": null, "confianza": 0},
                "moneda": {"valor": "ars", "confianza": 100},
                "netoGravado": {"valor": 1000, "confianza": 98},
                "iva": {"valor": "210,50", "confianza": 98},
                "total": {"valor": "1.210,5", "confianza": 70},
                "cae": {"valor": "70123456789012"}
            },
            "lineas": [
                {"codigo": "A1", "descripcion": "Tornillos", "cantidad": 10, "unidad": "u",
                 "precioUnitario": 100.5, "alicuotaIva": 21, "importe": 1005},
                "basura",
                {"descripcion": "Flete", "importe": "1.234,567"}
            ],
            "observaciones": " Sello a mano "
        })
    }

    #[test]
    fn fields_are_normalised_and_rated() {
        let r = parse_reading(&doc()).unwrap();
        assert_eq!(r.document_type, "Factura");
        assert_eq!(r.letter.as_deref(), Some("A"));
        let v = |api: &str| r.fields[api].value.clone().unwrap();
        assert_eq!(v("supplierName"), "Ferretería Sur S.A.");
        assert_eq!(v("supplierTaxId"), "30-71234567-8");
        assert_eq!(v("pointOfSale"), "0004");
        assert_eq!(v("issueDate"), "2026-06-18");
        assert_eq!(v("currency"), "ARS");
        assert_eq!(v("netAmount"), "1000.00");
        assert_eq!(v("vatAmount"), "210.50");
        assert_eq!(v("totalAmount"), "1210.50");
        assert!(!r.fields.contains_key("dueDate"), "null is not a value");
        assert!(!r.fields.contains_key("buyerName"), "absent is not a value");
        // No confidence given = 50.
        assert_eq!(r.fields["cae"].confidence, 50);
        assert_eq!(r.fields["documentNumber"].confidence, 60);
        assert_eq!(r.notes.as_deref(), Some("Sello a mano"));
    }

    fn kept_fields(doc: &Value) -> (Vec<ArconteReadField>, Value) {
        let kept = kept(&parse_reading(doc).unwrap(), doc, "first", "m", PROMPT).unwrap();
        (
            serde_json::from_str(&kept.fields).unwrap(),
            serde_json::from_str(&kept.answer).unwrap(),
        )
    }

    #[test]
    fn a_kept_reading_does_not_claim_what_the_model_never_gave() {
        let (fields, _) = kept_fields(&doc());
        let confidence = |api: &str| fields.iter().find(|f| f.field == api).unwrap().confidence;
        assert_eq!(confidence("totalAmount"), Some(70));
        assert_eq!(confidence("cae"), None, "50 is ours, not the model's");
        assert!(fields.iter().all(|f| f.field != "dueDate"));

        let (fields, _) = kept_fields(&json!({"campos": {}}));
        assert!(fields.is_empty(), "the defaults are ours: {fields:?}");
    }

    #[test]
    fn what_could_not_be_understood_survives_in_the_answer() {
        let given = json!({
            "tipoDocumento": "Ticket",
            "campos": {"fechaEmision": {"valor": "31/02/2026", "confianza": 0.95}},
            "observaciones": "Sello"
        });
        let (fields, answer) = kept_fields(&given);
        assert!(fields.iter().all(|f| f.field != "issueDate"));
        assert_eq!(answer, given);
    }

    #[test]
    fn lines_keep_their_order_skip_garbage_and_round_to_the_column_scale() {
        let r = parse_reading(&doc()).unwrap();
        assert_eq!(r.lines.len(), 2);
        assert_eq!(r.lines[0].line_number, 1);
        assert_eq!(r.lines[0].quantity.as_deref(), Some("10.0000"));
        assert_eq!(r.lines[0].unit_price.as_deref(), Some("100.5000"));
        assert_eq!(r.lines[0].vat_rate.as_deref(), Some("21.00"));
        assert_eq!(r.lines[0].amount.as_deref(), Some("1005.00"));
        assert_eq!(r.lines[1].line_number, 2);
        assert_eq!(r.lines[1].description.as_deref(), Some("Flete"));
        assert_eq!(r.lines[1].amount.as_deref(), Some("1234.57"));
        assert_eq!(r.lines[1].quantity, None);
    }

    #[test]
    fn overall_confidence_is_the_rounded_mean_of_the_fields_found() {
        let r = parse_reading(&doc()).unwrap();
        let c = r.confidence();
        assert_eq!(c.len(), r.fields.len());
        let sum: i32 = c.values().sum();
        assert_eq!(
            Reading::overall(&c),
            (sum as f64 / c.len() as f64).round() as i32
        );
        assert_eq!(Reading::overall(&BTreeMap::new()), 0);
        let two: BTreeMap<&'static str, i32> = [("a", 85), ("b", 86)].into();
        assert_eq!(Reading::overall(&two), 86, "half rounds up");
    }

    #[test]
    fn an_unknown_type_is_otro_and_a_foreign_supplier_keeps_its_tax_id_as_written() {
        let r = parse_reading(&json!({
            "tipoDocumento": "Ticket", "letra": "null", "proveedorExterior": "true",
            "campos": {"proveedorCuit": {"valor": "EIN 99-4690650", "confianza": 80},
                       "proveedorRazonSocial": {"valor": "Acme Inc.", "confianza": 80},
                       "numero": {"valor": "0009", "confianza": 80}}
        }))
        .unwrap();
        assert_eq!(r.document_type, "Otro");
        assert_eq!(r.letter, None);
        assert!(r.supplier_foreign);
        assert_eq!(r.value("supplierTaxId"), Some("EIN 99-4690650"));
        assert_eq!(r.unique_key().as_deref(), Some("994690650|Otro|||9"));
    }

    #[test]
    fn the_unique_key_uses_supplier_type_letter_point_of_sale_and_number() {
        let r = parse_reading(&doc()).unwrap();
        assert_eq!(
            r.unique_key().as_deref(),
            Some("30712345678|Factura|A|4|1234")
        );
    }

    #[test]
    fn an_answer_without_campos_is_not_a_reading() {
        for bad in [
            json!({}),
            json!({"campos": []}),
            json!({"model": "x", "total": 1}),
        ] {
            assert!(parse_reading(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn amounts_are_decimal_text_rounded_half_up_without_floats() {
        let d = |v: Value| to_decimal_text(&v);
        assert_eq!(d(json!("1.234,56")).as_deref(), Some("1234.56"));
        assert_eq!(d(json!("1,234.56")).as_deref(), Some("1234.56"));
        assert_eq!(d(json!("$ 12,5")).as_deref(), Some("12.5"));
        assert_eq!(d(json!(-3)).as_deref(), Some("-3"));
        assert_eq!(d(json!("abc")), None);
        assert_eq!(d(json!("1.2.3")), None);
        assert_eq!(d(json!(true)), None);
        assert_eq!(round_decimal("0.005", 2, 16).as_deref(), Some("0.01"));
        assert_eq!(round_decimal("0.004", 2, 16).as_deref(), Some("0.00"));
        assert_eq!(round_decimal("99.995", 2, 16).as_deref(), Some("100.00"));
        assert_eq!(
            round_decimal("999.999", 2, 3).as_deref(),
            None,
            "1000.00 is 4 digits"
        );
        assert_eq!(round_decimal("-0.001", 2, 16).as_deref(), Some("0.00"));
        assert_eq!(round_decimal("-12.345", 2, 16).as_deref(), Some("-12.35"));
        assert_eq!(round_decimal("7", 0, 3).as_deref(), Some("7"));
        assert_eq!(round_decimal(".5", 2, 3).as_deref(), Some("0.50"));
    }

    #[test]
    fn dates_accept_iso_and_local_forms_and_refuse_impossible_ones() {
        let ymd = |s: &str| parse_date(s).map(|d| d.to_string());
        assert_eq!(ymd("2026-06-18").as_deref(), Some("2026-06-18"));
        assert_eq!(ymd("2026-6-8T10:00:00Z").as_deref(), Some("2026-06-08"));
        assert_eq!(ymd("18/06/2026").as_deref(), Some("2026-06-18"));
        assert_eq!(ymd("18-06-26").as_deref(), Some("2026-06-18"));
        assert_eq!(ymd("31/02/2026"), None);
        assert_eq!(ymd("junio"), None);
        assert_eq!(ymd(""), None);
    }

    fn read(fields: &[(&'static str, &str, i32)]) -> Reading {
        Reading {
            document_type: "Factura".into(),
            letter: None,
            supplier_foreign: false,
            fields: fields
                .iter()
                .map(|(api, v, c)| {
                    (
                        *api,
                        FieldRead {
                            value: Some(v.to_string()),
                            confidence: *c,
                            rated: true,
                        },
                    )
                })
                .collect(),
            lines: vec![],
            notes: None,
        }
    }

    #[test]
    fn agreeing_readings_raise_a_doubt_to_the_threshold_and_differing_ones_flag_it() {
        let first = read(&[
            ("documentNumber", "1234", 60),
            ("totalAmount", "100.00", 95),
            ("issueDate", "2026-06-18", 70),
            ("supplierName", "Acme", 90),
        ]);
        let second = read(&[
            ("documentNumber", "1234", 80),
            ("totalAmount", "120.00", 90),
            ("issueDate", "2026-06-18", 99),
        ]);
        let r = reconcile(&first, &second, 85, true);
        assert_eq!(
            r.confidence["documentNumber"], 85,
            "agreed and was in doubt: threshold"
        );
        assert_eq!(r.confidence["issueDate"], 85);
        assert_eq!(
            r.confidence["totalAmount"], 84,
            "differs: below the threshold"
        );
        assert_eq!(
            r.confidence["supplierName"], 0,
            "the control did not read it: flagged"
        );
        assert_eq!(r.agreed, ["número", "fecha de emisión"]);
        assert_eq!(r.differ, ["razón social del proveedor", "total"]);
    }

    #[test]
    fn without_agreement_a_doubt_is_not_raised() {
        let first = read(&[("documentNumber", "1234", 60)]);
        let second = read(&[("documentNumber", "1234", 99)]);
        let r = reconcile(&first, &second, 85, false);
        assert_eq!(r.confidence["documentNumber"], 60);
        assert!(r.agreed.is_empty() && r.differ.is_empty());
    }

    #[test]
    fn a_reading_assigns_every_column_so_a_reread_leaves_nothing_stale() {
        let r = read(&[("totalAmount", "10.00", 90)]);
        let a = assignments(&r, 90, "m/x", 1234);
        let columns: Vec<&str> = a.iter().map(|(c, _)| *c).collect();
        for c in [
            "document_type",
            "letter",
            "supplier_foreign",
            "supplier_name",
            "total_amount",
            "issue_date",
            "notes",
            "confidence",
            "model",
            "processing_ms",
            "unique_key",
        ] {
            assert!(columns.contains(&c), "{c}");
        }
        let total = a.iter().find(|(c, _)| *c == "total_amount").unwrap();
        assert_eq!(total.1, PatchValue::Numeric(Some("10.00".into())));
        let supplier = a.iter().find(|(c, _)| *c == "supplier_name").unwrap();
        assert_eq!(supplier.1, PatchValue::Text(None));
        let date = a.iter().find(|(c, _)| *c == "issue_date").unwrap();
        assert_eq!(date.1, PatchValue::Date(None));
    }

    #[test]
    fn the_reread_note_names_the_data_in_doubt_with_what_was_read() {
        let first = read(&[("documentNumber", "1234", 60), ("totalAmount", "10.00", 99)]);
        let note = reread_note(&first, 85);
        assert!(note.contains("numero (leído antes: 1234)"), "{note}");
        assert!(!note.contains("total ("), "{note}");
    }

    #[test]
    fn the_reread_entry_says_what_happened() {
        let r = Reconciled {
            agreed: vec!["número"],
            differ: vec!["total"],
            ..Default::default()
        };
        let v = reread_validation(Some(&r));
        assert_eq!(v[0]["code"], "REREAD");
        assert_eq!(v[0]["severity"], "WARN");
        assert_eq!(
            v[0]["message"],
            "Relectura. Coinciden: número. Difieren: total."
        );
        assert!(
            !v[0]["message"].as_str().unwrap_or("").contains("c/m"),
            "the message does not name a model"
        );
        assert_eq!(reread_validation(None)[0]["severity"], "WARN");
        let ok = Reconciled::default();
        assert_eq!(reread_validation(Some(&ok))[0]["severity"], "OK");
    }
}
