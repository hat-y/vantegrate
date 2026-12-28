//! What a column of someone's file is, and what its texts mean: recognised by their titles,
//! numbers and dates the Argentine or the English way. Pure.

use chrono::NaiveDate;
use serde_json::Value;

/// What a field takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TargetKind {
    Text,
    /// A whole number (stock).
    Count,
    Number,
    /// Pesos in the file, cents in the record.
    Money,
    Date,
    Boolean,
    Picklist,
    /// A category by its name.
    Category,
}

/// A field a column can be.
#[derive(Debug, Clone)]
pub(crate) struct Target {
    pub key: String,
    pub label: String,
    pub kind: TargetKind,
    pub required: bool,
    /// `(stored value, label)` of a picklist.
    pub options: Vec<(String, String)>,
}

/// Lower case, without accents, words separated by one space.
pub(crate) fn normalize(raw: &str) -> String {
    let mut out = String::new();
    for c in raw.to_lowercase().chars() {
        let c = match c {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'ñ' => 'n',
            other => other,
        };
        if c.is_alphanumeric() {
            out.push(c);
        } else if !out.ends_with(' ') && !out.is_empty() {
            out.push(' ');
        }
    }
    out.trim_end().to_string()
}

/// The titles each field goes by, the likeliest first.
fn synonyms(object: &str, key: &str) -> &'static [&'static str] {
    match (object, key) {
        ("Product", "Name") => &[
            "nombre",
            "producto",
            "nombre del producto",
            "articulo",
            "name",
            "descripcion",
            "detalle",
        ],
        ("Product", "sku") => &[
            "sku",
            "codigo",
            "cod",
            "codigo de producto",
            "codigo producto",
            "codigo de articulo",
            "cod art",
            "art",
            "referencia",
            "code",
        ],
        ("Product", "priceCents") => &[
            "precio",
            "precio de venta",
            "precio venta",
            "pvp",
            "precio final",
            "precio publico",
            "precio lista",
            "precio de lista",
            "importe",
            "price",
        ],
        ("Product", "costCents") => &["costo", "precio costo", "precio de costo", "cost"],
        ("Product", "currency") => &["moneda", "currency"],
        ("Product", "stock") => &[
            "stock",
            "cantidad",
            "existencia",
            "existencias",
            "inventario",
        ],
        ("Product", "minStock") => &["stock minimo", "minimo", "punto de reposicion"],
        ("Product", "familyId") => &["categoria", "familia", "rubro"],
        ("Product", "subcategory") => &["tipo", "subcategoria", "subrubro"],
        ("Product", "brand") => &["marca", "brand"],
        ("Product", "barcode") => &["codigo de barras", "cod barras", "ean", "upc", "barcode"],
        ("Product", "unit") => &["unidad", "unidad de medida", "um"],
        ("Product", "vatRate") => &["iva", "alicuota", "alicuota iva"],
        ("Product", "shortDescription") => &["resumen", "descripcion corta"],
        // «Descripción» and «Detalle» name the product itself when no column is its name.
        ("Product", "longDescription") => &[
            "descripcion larga",
            "descripcion ampliada",
            "detalle largo",
            "ficha",
            "observaciones",
            "comentarios",
            "texto",
            "descripcion",
            "detalle",
        ],
        ("Customer", "Name") => &[
            "nombre",
            "cliente",
            "razon social",
            "nombre y apellido",
            "apellido y nombre",
            "nombre completo",
            "empresa",
            "name",
        ],
        ("Customer", "email") => &["correo", "email", "e mail", "mail", "correo electronico"],
        ("Customer", "phone") => &["telefono", "tel", "celular", "whatsapp", "movil", "phone"],
        ("Customer", "identificacion") => &[
            "identificacion",
            "cuit",
            "cuil",
            "dni",
            "cuit dni",
            "cuit cuil",
            "documento",
            "nro doc",
            "nro documento",
        ],
        ("Customer", "direccion") => &["direccion", "domicilio", "calle", "calle y numero"],
        ("Customer", "city") => &["localidad", "ciudad"],
        ("Customer", "province") => &["provincia"],
        ("Customer", "postalCode") => &["cp", "codigo postal", "cod postal"],
        ("Customer", "customerType") => &["tipo", "tipo de cliente"],
        ("Customer", "vatCondition") => &[
            "condicion iva",
            "condicion frente al iva",
            "condicion ante el iva",
            "iva",
            "categoria iva",
        ],
        ("Customer", "notas") => &["notas", "observaciones", "comentarios"],
        // A category has no code: its name says which one it is.
        ("Category", "Name") => &[
            "nombre",
            "categoria",
            "nombre de la categoria",
            "nombre de categoria",
            "rubro",
            "familia",
            "name",
        ],
        ("Category", "description") => &["descripcion", "detalle"],
        ("Category", "displayOrder") => &["orden", "posicion"],
        (_, "status") => &["estado"],
        _ => &[],
    }
}

/// How well a title names a target: the smaller the better.
fn rank(object: &str, target: &Target, title: &str) -> Option<usize> {
    if title.is_empty() {
        return None;
    }
    if title == normalize(&target.label) || title == normalize(&target.key) {
        return Some(0);
    }
    synonyms(object, &target.key)
        .iter()
        .position(|s| *s == title)
        .map(|i| i + 1)
}

/// The field of each title; every field goes to one column at most.
pub(crate) fn recognise(
    object: &str,
    titles: &[String],
    targets: &[Target],
) -> Vec<Option<String>> {
    let mut found = Vec::new();
    for (column, title) in titles.iter().enumerate() {
        let title = normalize(title);
        for (order, target) in targets.iter().enumerate() {
            if let Some(rank) = rank(object, target, &title) {
                found.push((rank, column, order));
            }
        }
    }
    found.sort_unstable();
    let mut out = vec![None; titles.len()];
    let mut taken = std::collections::HashSet::new();
    for (_, column, order) in found {
        if out[column].is_none() && taken.insert(order) {
            out[column] = Some(targets[order].key.clone());
        }
    }
    out
}

/// Text of the file without what shows as nothing or reorders what is read next to it: control
/// characters other than spaces and line breaks, zero-width and direction marks, fillers,
/// variation selectors and tags.
pub(crate) fn visible(text: &str) -> String {
    text.chars()
        .filter(|c| {
            !(c.is_control() && !c.is_whitespace())
                && !matches!(c,
                    '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}'..='\u{1160}'
                    | '\u{17b4}'..='\u{17b5}' | '\u{180b}'..='\u{180f}'
                    | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
                    | '\u{2060}'..='\u{2069}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}'
                    | '\u{feff}' | '\u{ffa0}' | '\u{e0000}'..='\u{e007f}'
                    | '\u{e0100}'..='\u{e01ef}')
        })
        .collect()
}

/// The text of a stored cell.
pub(crate) fn text_of(cell: &Value) -> String {
    match cell {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// Which mark separates decimals in a column of numbers written as text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Decimals {
    Comma,
    Point,
}

/// What one text says by itself: `None` when it reads both ways (`1.500`, `10`).
fn evidence(raw: &str) -> Option<Decimals> {
    let (dot, comma) = (raw.rfind('.'), raw.rfind(','));
    match (dot, comma) {
        (Some(d), Some(c)) => Some(if d > c {
            Decimals::Point
        } else {
            Decimals::Comma
        }),
        (Some(at), None) | (None, Some(at)) => {
            let mark = if dot.is_some() { '.' } else { ',' };
            let after = raw[at + 1..].chars().filter(char::is_ascii_digit).count();
            let repeated = raw.matches(mark).count() > 1;
            let this = |d| Some(if mark == '.' { d } else { other(d) });
            if repeated {
                // A repeated mark separates thousands.
                this(Decimals::Comma)
            } else if after != 3 {
                this(Decimals::Point)
            } else {
                None
            }
        }
        (None, None) => None,
    }
}

fn other(d: Decimals) -> Decimals {
    match d {
        Decimals::Comma => Decimals::Point,
        Decimals::Point => Decimals::Comma,
    }
}

/// The style of a column: what most of its unambiguous values say, else the Argentine one.
pub(crate) fn decimals_of<'a>(values: impl Iterator<Item = &'a Value>) -> Decimals {
    let mut point = 0i64;
    for value in values {
        if let Value::String(s) = value {
            match evidence(s) {
                Some(Decimals::Point) => point += 1,
                Some(Decimals::Comma) => point -= 1,
                None => {}
            }
        }
    }
    if point > 0 {
        Decimals::Point
    } else {
        Decimals::Comma
    }
}

/// A number as plain decimal text (`-1234.5`), with the currency its symbol names.
fn plain_number(raw: &str, style: Decimals) -> Option<(String, Option<&'static str>)> {
    let mut text = raw.trim().to_uppercase();
    let mut currency = None;
    for (symbol, code) in [
        ("US$", Some("USD")),
        ("U$S", Some("USD")),
        ("USD", Some("USD")),
        ("ARS", Some("ARS")),
        ("EUR", Some("EUR")),
        ("€", Some("EUR")),
        ("$", None),
    ] {
        if text.contains(symbol) {
            currency = currency.or(code);
            text = text.replace(symbol, "");
        }
    }
    let text: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    let (sign, digits) = match text.strip_prefix('-') {
        Some(rest) => ("-", rest),
        None => ("", text.as_str()),
    };
    let (mark, group) = match style {
        Decimals::Comma => (',', '.'),
        Decimals::Point => ('.', ','),
    };
    let (whole, fraction) = digits.split_once(mark).unwrap_or((digits, ""));
    let groups: Vec<&str> = whole.split(group).collect();
    let grouped = groups.len() == 1
        || (!groups[0].is_empty()
            && groups[0].len() <= 3
            && groups[1..].iter().all(|g| g.len() == 3));
    let whole: String = groups.concat();
    let digits_only = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if !grouped
        || whole.is_empty() && fraction.is_empty()
        || !digits_only(&whole)
        || !digits_only(fraction)
    {
        return None;
    }
    let whole = if whole.is_empty() { "0" } else { &whole };
    let number = if fraction.is_empty() {
        format!("{sign}{whole}")
    } else {
        format!("{sign}{whole}.{fraction}")
    };
    Some((number, currency))
}

/// Most cents an amount holds, and most digits a number keeps: more are not exact.
const MAX_CENTS: i64 = 999_999_999_999_999;
const MAX_DIGITS: usize = 15;
const TOO_BIG: &str = "Es un número demasiado grande: revisalo.";
const MONEY: &str = "Escribí un importe, como 1.234,50: solo el número, con hasta dos decimales.";
const DECIMALS: &str = "Tiene más de dos decimales: redondealo, como 1.234,50.";
const COUNT: &str = "Escribí un número entero, como 12.";
const NUMBER: &str = "Escribí un número, como 12 o 3,5.";
const DATE: &str = "Escribí una fecha, como 31/12/2026.";
const LINK: &str = "Escribí una dirección que empiece con http:// o https://.";
pub(crate) const EMAIL_REASON: &str = "Escribí un correo válido, como nombre@dominio.com.";

/// Each reason that shows an example, in words: a model takes an example for a proposal.
const IN_WORDS: [(&str, &str); 7] = [
    (
        MONEY,
        "Escribí un importe: solo el número, con hasta dos decimales.",
    ),
    (DECIMALS, "Tiene más de dos decimales: redondealo."),
    (COUNT, "Escribí un número entero."),
    (NUMBER, "Escribí un número."),
    (DATE, "Escribí una fecha, con día, mes y año."),
    (
        LINK,
        "Escribí una dirección web completa, que empiece con el protocolo.",
    ),
    (
        EMAIL_REASON,
        "Escribí un correo válido, con su arroba y su dominio.",
    ),
];

/// The reason as the model is told it. The screen and the card keep their own text.
pub(crate) fn in_words(reason: &str) -> &str {
    IN_WORDS
        .iter()
        .find(|(said, _)| *said == reason)
        .map_or(reason, |(_, words)| words)
}

fn too_many_decimals() -> String {
    DECIMALS.into()
}

/// Cents of a plain decimal, exactly. `stored` is a number cell of a workbook, which carries the
/// noise of a float (`1234.5600000000002`).
fn cents(number: &str, stored: bool) -> Result<i64, String> {
    let (sign, digits) = match number.strip_prefix('-') {
        Some(rest) => (-1, rest),
        None => (1, number),
    };
    let (whole, fraction) = digits.split_once('.').unwrap_or((digits, ""));
    let (whole, fraction) = (
        whole.trim_start_matches('0'),
        fraction.trim_end_matches('0'),
    );
    if whole.len() > 13 {
        return Err(TOO_BIG.into());
    }
    if fraction.len() > 2 {
        if stored && let Ok(n) = number.parse::<f64>() {
            let scaled = n * 100.0;
            let near = scaled.round();
            let noise = (scaled.abs() * 1e-14).max(1e-6);
            // Never a value that is not zero down to zero.
            if (scaled - near).abs() < noise && near != 0.0 {
                return Ok(near as i64);
            }
        }
        return Err(too_many_decimals());
    }
    let too_big = |_| TOO_BIG.to_string();
    let whole: i64 = format!("0{whole}").parse().map_err(too_big)?;
    let fraction: i64 = format!("{fraction:0<2}").parse().map_err(too_big)?;
    let cents = whole * 100 + fraction;
    if cents > MAX_CENTS {
        return Err(TOO_BIG.into());
    }
    Ok(sign * cents)
}

/// The digits that count of a plain decimal.
fn significant(number: &str) -> usize {
    let digits: String = number.chars().filter(char::is_ascii_digit).collect();
    let digits = digits.trim_start_matches('0');
    if number.contains('.') {
        digits.trim_end_matches('0').len()
    } else {
        digits.len()
    }
}

/// Could a text mean another number than the one `style` reads? Its only mark is the column's
/// decimal one followed by three digits (`1.500` where `12.50` is written).
pub(crate) fn reads_two_ways(raw: &str, style: Decimals) -> bool {
    let kept: String = raw
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == '.' || *c == ',')
        .collect();
    let mark = match style {
        Decimals::Comma => ',',
        Decimals::Point => '.',
    };
    match kept.split_once(mark) {
        Some((whole, after)) => {
            after.len() == 3
                && after.bytes().all(|b| b.is_ascii_digit())
                && whole.bytes().all(|b| b.is_ascii_digit())
                && !whole.trim_start_matches('0').is_empty()
        }
        None => false,
    }
}

/// What is said of a text that reads two ways: what would be saved.
pub(crate) fn two_ways(kind: TargetKind, value: &Value, raw: &str) -> String {
    let saved = match (kind, value.as_i64()) {
        (TargetKind::Money, Some(cents)) => format!("{},{:02}", cents / 100, (cents % 100).abs()),
        _ => value.to_string().replace('.', ","),
    };
    let whole: String = raw.chars().filter(char::is_ascii_digit).collect();
    format!(
        "Se puede leer de dos formas. Se va a guardar {saved}; si querías {whole}, escribilo sin \
         separador."
    )
}

/// What a text becomes, and the currency it named.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Parsed {
    pub value: Value,
    pub currency: Option<&'static str>,
}

fn plain(value: Value) -> Result<Parsed, String> {
    Ok(Parsed {
        value,
        currency: None,
    })
}

fn date(raw: &str) -> Option<NaiveDate> {
    // Year first only with its four digits: `31-12-26` is a day.
    if raw.find('-') == Some(4) {
        return NaiveDate::parse_from_str(raw, "%Y-%m-%d").ok();
    }
    let parts: Vec<&str> = raw.split(['/', '-', '.']).collect();
    let [day, month, year] = parts.as_slice() else {
        return None;
    };
    let year: i32 = match year.len() {
        2 => 2000 + year.parse::<i32>().ok()?,
        4 => year.parse().ok()?,
        _ => return None,
    };
    NaiveDate::from_ymd_opt(year, month.parse().ok()?, day.parse().ok()?)
}

/// The option of a picklist a text means, or what to write instead.
fn option(target: &Target, raw: &str) -> Result<Parsed, String> {
    let squeeze = |s: &str| normalize(s).replace(' ', "");
    let wanted = squeeze(raw);
    let alias = match (target.key.as_str(), wanted.as_str()) {
        ("currency", "pesos" | "peso" | "pesosargentinos") => Some("ARS"),
        ("currency", "dolares" | "dolar" | "us" | "u s" | "uss" | "us s") => Some("USD"),
        // Symbols alone normalize to nothing: only these two are known.
        ("currency", "") => match raw.trim() {
            "$" => Some("ARS"),
            "€" => Some("EUR"),
            _ => None,
        },
        ("province", "caba" | "capitalfederal") => Some("Ciudad Autónoma de Buenos Aires"),
        ("vatCondition", "ri" | "respinscripto" | "inscripto") => Some("Responsable inscripto"),
        ("vatCondition", "cf" | "consfinal") => Some("Consumidor final"),
        ("vatCondition", "mono" | "monotributo") => Some("Monotributista"),
        _ => None,
    };
    let wanted = alias.map_or(wanted, squeeze);
    // A rate: «21», «21%», «10,5».
    let number = |s: &str| {
        s.replace(['%', ' '], "")
            .replace(',', ".")
            .parse::<f64>()
            .ok()
    };
    let rate = (target.key == "vatRate").then(|| number(raw)).flatten();
    target
        .options
        .iter()
        .find(|(value, label)| {
            squeeze(value) == wanted
                || squeeze(label) == wanted
                || squeeze(label.split('—').next().unwrap_or_default()) == wanted
                || rate.is_some() && number(value) == rate
        })
        .map(|(value, _)| Parsed {
            value: Value::String(value.clone()),
            currency: None,
        })
        .ok_or_else(|| {
            let options: Vec<&str> = target.options.iter().map(|(_, l)| l.as_str()).collect();
            format!("Escribí una de estas opciones: {}.", options.join(", "))
        })
}

/// What a non-empty text means for a field, or how to fix it.
pub(crate) fn parse(
    target: &Target,
    raw: &str,
    style: Decimals,
    stored: bool,
) -> Result<Parsed, String> {
    let raw = raw.trim();
    match target.kind {
        TargetKind::Text | TargetKind::Category => plain(Value::String(raw.to_string())),
        TargetKind::Money => {
            let (number, currency) = plain_number(raw, style).ok_or_else(|| MONEY.to_string())?;
            let cents = cents(&number, stored)?;
            if cents < 0 {
                return Err("No puede ser un número negativo.".into());
            }
            Ok(Parsed {
                value: Value::from(cents),
                currency,
            })
        }
        TargetKind::Count | TargetKind::Number => {
            let (number, _) = plain_number(raw, style).ok_or_else(|| {
                match target.kind {
                    TargetKind::Count => COUNT,
                    _ => NUMBER,
                }
                .to_string()
            })?;
            if !stored && significant(&number) > MAX_DIGITS {
                return Err(TOO_BIG.into());
            }
            let n: f64 = number
                .parse()
                .map_err(|_| "Escribí un número.".to_string())?;
            let whole = n.fract() == 0.0;
            if target.kind == TargetKind::Count {
                if !whole {
                    return Err("Escribí un número entero, sin decimales.".into());
                }
                if n.abs() > f64::from(i32::MAX) {
                    return Err("Es demasiado grande: admite hasta 2.147.483.647.".into());
                }
            }
            plain(if whole && n.abs() < 9_007_199_254_740_992.0 {
                Value::from(n as i64)
            } else {
                Value::from(n)
            })
        }
        TargetKind::Date => date(raw)
            .map(|d| Parsed {
                value: Value::String(d.to_string()),
                currency: None,
            })
            .ok_or_else(|| DATE.to_string()),
        TargetKind::Boolean => match normalize(raw).as_str() {
            "si" | "s" | "verdadero" | "true" | "1" | "x" => plain(Value::Bool(true)),
            "no" | "n" | "falso" | "false" | "0" => plain(Value::Bool(false)),
            _ => Err("Escribí «Sí» o «No».".into()),
        },
        TargetKind::Picklist => option(target, raw),
    }
}

/// The record rules' own message, said to the person.
pub(crate) fn spanish(message: &str) -> String {
    let rule = message.split_once(": ").map_or(message, |(_, rest)| rest);
    let number = || rule.split_whitespace().last().unwrap_or_default();
    if rule.starts_with("is required") {
        "Es obligatorio: completalo.".into()
    } else if rule.starts_with("must be at most") {
        let n = rule.split_whitespace().nth(4).unwrap_or_default();
        format!("Es demasiado largo: admite hasta {n} caracteres.")
    } else if rule.starts_with("must be at least") {
        "Es demasiado corto.".into()
    } else if rule.starts_with("must be >=") {
        format!("No puede ser menor que {}.", number())
    } else if rule.starts_with("must be <=") {
        format!("No puede ser mayor que {}.", number())
    } else if rule.starts_with("must be an integer") {
        "Escribí un número entero, sin decimales.".into()
    } else if rule.starts_with("must be an http") {
        LINK.into()
    } else {
        "No cumple el formato que pide este campo.".into()
    }
}

#[cfg(test)]
mod tests;
