//! The values of a record as a person says them, between the model and the stored data: money in
//! pesos (never the stored cents), options by their label, dates as `dd/mm/aaaa`. What is written
//! is always the stored value. Everything comes from the one description of the object
//! (`objects::describe`), so it covers only fields the person may read.

use serde_json::{Map, Value, json};
use vantegrate_core_metadata::field_types::FieldKind;
use vantegrate_core_metadata::records::payload_key;
use vantegrate_core_types::custom_objects::FieldDefinition;

use super::actions::format_money;

/// The suffix of a standard field kept in cents; the model knows it without it (`price`).
const CENTS: &str = "Cents";
const CURRENCY: &str = "currency";

/// The name the model uses for a field: the payload key, except for money.
pub(super) fn model_key(fields: &[FieldDefinition], field: &FieldDefinition) -> String {
    let key = payload_key(&field.api_name);
    money_alias(fields, field).unwrap_or_else(|| key.to_string())
}

/// `price` for the platform's `priceCents`: only when no other field already has that name.
fn money_alias(fields: &[FieldDefinition], field: &FieldDefinition) -> Option<String> {
    let alias = payload_key(&field.api_name).strip_suffix(CENTS)?;
    let free = !fields.iter().any(|f| payload_key(&f.api_name) == alias);
    (field.is_standard && field.kind == FieldKind::Number.as_str() && free)
        .then(|| alias.to_string())
}

pub(super) fn is_money(fields: &[FieldDefinition], field: &FieldDefinition) -> bool {
    money_alias(fields, field).is_some()
}

/// `125050` cents of `currency` → `$ 1.250,50`.
pub(super) fn money(currency: Option<&str>, cents: i64) -> String {
    let abs = cents.unsigned_abs();
    let sign = if cents < 0 { "-" } else { "" };
    format_money(currency, &format!("{sign}{}.{:02}", abs / 100, abs % 100))
}

/// The cents of an amount in pesos: a number, or text as written here (`1.250,50`, `1.250`,
/// `900`). No float takes part.
fn cents(said: &Value) -> Option<i64> {
    let text = match said {
        Value::Number(n) => n.to_string(),
        Value::String(s) => {
            let s = s.trim().trim_start_matches('$').trim();
            let thousands = s.split('.').enumerate().all(|(i, part)| {
                part.bytes().all(|b| b.is_ascii_digit()) && (i == 0 || part.len() == 3)
            });
            if s.contains(',') {
                s.replace('.', "").replace(',', ".")
            } else if thousands {
                s.replace('.', "")
            } else {
                s.to_string()
            }
        }
        _ => return None,
    };
    let (whole, fraction) = text.split_once('.').unwrap_or((&text, ""));
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if whole.is_empty() || !digits(whole) || !digits(fraction) || fraction.len() > 2 {
        return None;
    }
    let fraction: i64 = format!("{fraction:0<2}").parse().ok()?;
    whole
        .parse::<i64>()
        .ok()?
        .checked_mul(100)?
        .checked_add(fraction)
}

/// The options of a picklist as `(stored, label)`.
fn options(field: &FieldDefinition) -> Vec<(String, String)> {
    let Some(list) = field.config.get("options").and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|o| match o {
            Value::String(s) => Some((s.clone(), s.clone())),
            Value::Object(m) => {
                let value = m.get("value")?.as_str()?;
                let label = m.get("label").and_then(Value::as_str).unwrap_or(value);
                Some((value.to_string(), label.to_string()))
            }
            _ => None,
        })
        .collect()
}

pub(super) fn option_labels(field: &FieldDefinition) -> Vec<String> {
    options(field).into_iter().map(|(_, label)| label).collect()
}

fn loose(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect()
}

/// The stored option a person named by its value or its label.
pub(super) fn option_value(field: &FieldDefinition, said: &str) -> Option<String> {
    let said = loose(said);
    options(field)
        .into_iter()
        .find(|(value, label)| loose(value) == said || loose(label) == said)
        .map(|(value, _)| value)
}

/// `15/03/2027` → `2027-03-15`; anything else is left for the field's own validation.
fn iso_date(said: &str) -> String {
    chrono::NaiveDate::parse_from_str(said.trim(), "%d/%m/%Y")
        .map_or_else(|_| said.to_string(), |d| d.format("%Y-%m-%d").to_string())
}

pub(super) fn shown_date(stored: &str) -> String {
    chrono::NaiveDate::parse_from_str(stored, "%Y-%m-%d")
        .map_or_else(|_| stored.to_string(), |d| d.format("%d/%m/%Y").to_string())
}

/// The data a model wrote, as it is stored. `Err` is what to tell it.
pub(super) fn stored(
    fields: &[FieldDefinition],
    input: &Map<String, Value>,
) -> Result<Map<String, Value>, String> {
    let mut out = Map::new();
    for (name, said) in input {
        let field = fields.iter().find(|f| model_key(fields, f) == *name);
        let Some(field) = field else {
            // The stored name of an amount would be read as cents.
            if let Some(f) = fields
                .iter()
                .find(|f| payload_key(&f.api_name) == name && is_money(fields, f))
            {
                return Err(format!(
                    "«{}» se carga en pesos con el campo `{}`.",
                    f.label,
                    model_key(fields, f)
                ));
            }
            out.insert(name.clone(), said.clone());
            continue;
        };
        let value = match said {
            Value::Null => Value::Null,
            _ if is_money(fields, field) => json!(cents(said).ok_or_else(|| format!(
                "«{}» tiene que ser un importe en pesos, por ejemplo 1.250,50.",
                field.label
            ))?),
            Value::String(s) if field.kind == FieldKind::Picklist.as_str() => {
                Value::String(option_value(field, s).unwrap_or_else(|| s.clone()))
            }
            Value::String(s) if field.kind == FieldKind::Date.as_str() => {
                Value::String(iso_date(s))
            }
            other => other.clone(),
        };
        out.insert(payload_key(&field.api_name).to_string(), value);
    }
    Ok(out)
}

/// One stored value as a person reads it; `None` for an empty one. Lookups stay as ids: who knows
/// the record's name says it.
pub(super) fn shown(
    fields: &[FieldDefinition],
    field: &FieldDefinition,
    value: &Value,
    currency: Option<&str>,
) -> Option<String> {
    match value {
        Value::Null => None,
        _ if is_money(fields, field) => value.as_i64().map(|c| money(currency, c)),
        Value::String(s) if field.kind == FieldKind::Picklist.as_str() => Some(
            options(field)
                .into_iter()
                .find(|(stored, _)| stored == s)
                .map_or_else(|| s.clone(), |(_, label)| label),
        ),
        Value::String(s) if field.kind == FieldKind::Date.as_str() => Some(shown_date(s)),
        Value::String(s) => Some(s.clone()),
        Value::Bool(b) => Some(if *b { "Sí" } else { "No" }.to_string()),
        other => Some(other.to_string()),
    }
}

/// The currency the amounts of a record are in: its own, else the tenant's.
pub(super) fn currency_of<'a>(data: &'a Map<String, Value>, default: &'a str) -> &'a str {
    data.get(CURRENCY)
        .and_then(Value::as_str)
        .filter(|c| !c.trim().is_empty())
        .unwrap_or(default)
}

/// The data of a record as the model reads it.
pub(super) fn said(
    fields: &[FieldDefinition],
    data: &Map<String, Value>,
    default_currency: &str,
) -> Map<String, Value> {
    let currency = currency_of(data, default_currency);
    let mut out = Map::new();
    for (key, value) in data {
        let field = fields.iter().find(|f| payload_key(&f.api_name) == key);
        match field {
            Some(f) if is_money(fields, f) => {
                let amount = shown(fields, f, value, Some(currency)).map(Value::String);
                out.insert(model_key(fields, f), amount.unwrap_or(Value::Null));
            }
            Some(f)
                if f.kind == FieldKind::Picklist.as_str() || f.kind == FieldKind::Date.as_str() =>
            {
                let text = shown(fields, f, value, None).map(Value::String);
                out.insert(key.clone(), text.unwrap_or(Value::Null));
            }
            _ => {
                out.insert(key.clone(), value.clone());
            }
        }
    }
    out
}

/// One line of a card: no control characters nor line breaks of the stored text, bounded.
pub(super) fn one_line(text: &str, max: usize) -> String {
    let flat: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let flat = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    let cut: String = flat.chars().take(max.saturating_sub(1)).collect();
    format!("{cut}…")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amounts_are_read_as_written_here_and_never_through_a_float() {
        for (said, expected) in [
            (json!("1.250,50"), Some(125_050)),
            (json!("$ 1.250"), Some(125_000)),
            (json!("12.5"), Some(1_250)),
            (json!("0,5"), Some(50)),
            (json!(900), Some(90_000)),
            (json!(1250.5), Some(125_050)),
            (json!("1,234"), None),
            (json!("-3"), None),
            (json!("mil"), None),
            (json!(""), None),
        ] {
            assert_eq!(cents(&said), expected, "{said}");
        }
        assert_eq!(money(Some("ARS"), 125_050), "$ 1.250,50");
        assert_eq!(money(Some("USD"), 5), "US$ 0,05");
    }

    #[test]
    fn a_line_of_a_card_cannot_be_made_into_two() {
        assert_eq!(one_line("Tocar\nTotal:\t$ 0", 80), "Tocar Total: $ 0");
        assert_eq!(one_line("abcdef", 4), "abc…");
    }
}
