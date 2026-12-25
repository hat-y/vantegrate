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

/// Cents of a plain decimal; `None` when it has a third decimal or does not fit.
fn cents(number: &str) -> Option<i64> {
    let (sign, digits) = match number.strip_prefix('-') {
        Some(rest) => (-1, rest),
        None => (1, number),
    };
    let (whole, fraction) = digits.split_once('.').unwrap_or((digits, ""));
    let fraction = fraction.trim_end_matches('0');
    if fraction.len() > 2 || whole.len() > 13 {
        return None;
    }
    let fraction: i64 = format!("{fraction:0<2}").parse().ok()?;
    Some(sign * (whole.parse::<i64>().ok()? * 100 + fraction))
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
        ("currency", "") => Some("ARS"),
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
pub(crate) fn parse(target: &Target, raw: &str, style: Decimals) -> Result<Parsed, String> {
    let raw = raw.trim();
    match target.kind {
        TargetKind::Text | TargetKind::Category => plain(Value::String(raw.to_string())),
        TargetKind::Money => {
            let bad = || {
                "Escribí un importe, como 1.234,50: solo el número, con hasta dos decimales."
                    .to_string()
            };
            // A number cell of a workbook already is one: two decimals, give or take a float.
            let (number, currency) = plain_number(raw, style).ok_or_else(bad)?;
            let cents = cents(&number)
                .or_else(|| {
                    let n: f64 = number.parse().ok()?;
                    let scaled = n * 100.0;
                    ((scaled - scaled.round()).abs() < 1e-6).then(|| scaled.round() as i64)
                })
                .ok_or_else(bad)?;
            if cents < 0 {
                return Err("No puede ser un número negativo.".into());
            }
            Ok(Parsed {
                value: Value::from(cents),
                currency,
            })
        }
        TargetKind::Count | TargetKind::Number => {
            let (number, _) = plain_number(raw, style)
                .ok_or_else(|| "Escribí un número, como 12 o 3,5.".to_string())?;
            if let Ok(whole) = number.parse::<i64>() {
                return plain(Value::from(whole));
            }
            let n: f64 = number
                .parse()
                .map_err(|_| "Escribí un número.".to_string())?;
            if target.kind == TargetKind::Count && n.fract() != 0.0 {
                return Err("Escribí un número entero, sin decimales.".into());
            }
            plain(if n.fract() == 0.0 {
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
            .ok_or_else(|| "Escribí una fecha, como 31/12/2026.".to_string()),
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
        "Escribí una dirección que empiece con http:// o https://.".into()
    } else {
        "No cumple el formato que pide este campo.".into()
    }
}

#[cfg(test)]
mod tests;
