//! Field-type strategies (TS `field-types/*`): per kind, `validate_config` (TS
//! `validateConfigShape`) and `validate_value` (TS `compileZod`). Pure and deterministic; T10b
//! applies `validate_value` to record data.
//!
//! Differences from TS (ADR-0001 D28): a non-object `config` is rejected (TS stored a number or a
//! string silently); text lengths must be non-negative integers and a text `regex` must compile
//! (the Rust regex dialect, linear time: no look-around or back-references; TS used a JS
//! `RegExp`); every error is a message the API turns into a 400.

use regex_automata::meta::Regex;
use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FieldKind {
    Text,
    Number,
    Date,
    Boolean,
    Picklist,
    Lookup,
    Image,
    Link,
}

impl FieldKind {
    pub const ALL: [FieldKind; 8] = [
        Self::Text,
        Self::Number,
        Self::Date,
        Self::Boolean,
        Self::Picklist,
        Self::Lookup,
        Self::Image,
        Self::Link,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Number => "number",
            Self::Date => "date",
            Self::Boolean => "boolean",
            Self::Picklist => "picklist",
            Self::Lookup => "lookup",
            Self::Image => "image",
            Self::Link => "link",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|k| k.as_str() == s)
    }
}

type Check<T> = Result<T, String>;

fn object_of<'a>(kind: &str, config: &'a Value) -> Check<&'a Map<String, Value>> {
    config
        .as_object()
        .ok_or_else(|| format!("{kind} config must be an object"))
}

fn number_member(kind: &str, c: &Map<String, Value>, key: &str) -> Check<Option<f64>> {
    match c.get(key) {
        None => Ok(None),
        Some(v) => v
            .as_f64()
            .map(Some)
            .ok_or_else(|| format!("{kind} config.{key} must be a number")),
    }
}

fn length_member(c: &Map<String, Value>, key: &str) -> Check<Option<u64>> {
    match c.get(key) {
        None => Ok(None),
        Some(v) => v
            .as_u64()
            .or_else(|| {
                v.as_f64()
                    .filter(|f| *f >= 0.0 && f.fract() == 0.0)
                    .map(|f| f as u64)
            })
            .map(Some)
            .ok_or_else(|| format!("text config.{key} must be a non-negative integer")),
    }
}

fn string_member<'a>(
    kind: &str,
    c: &'a Map<String, Value>,
    key: &str,
    what: &str,
) -> Check<Option<&'a str>> {
    match c.get(key) {
        None => Ok(None),
        Some(Value::String(s)) => Ok(Some(s)),
        Some(_) => Err(format!("{kind} config.{key} must be {what}")),
    }
}

/// The option values of a picklist config (`string` or `{value, label?}` entries); `None` when an
/// entry is neither.
fn option_values(options: &[Value]) -> Option<Vec<&str>> {
    options
        .iter()
        .map(|o| match o {
            Value::String(s) => Some(s.as_str()),
            Value::Object(m) => m.get("value").and_then(Value::as_str),
            _ => None,
        })
        .collect()
}

/// Validates the `config` of a field of `kind` and returns the value to store (`null` becomes
/// `{}`, boolean is always `{}`). `Err` carries the message of a 400 `VALIDATION_ERROR`.
pub fn validate_config(kind: FieldKind, config: &Value) -> Check<Value> {
    let empty = Value::Object(Map::new());
    let config = if config.is_null() && !matches!(kind, FieldKind::Lookup | FieldKind::Picklist) {
        &empty
    } else {
        config
    };
    let name = kind.as_str();
    match kind {
        FieldKind::Text => {
            let c = object_of(name, config)?;
            if let Some(pattern) = string_member(name, c, "regex", "a string")? {
                Regex::new(pattern)
                    .map_err(|_| "text config.regex is not a valid regex".to_string())?;
            }
            let (min, max) = (
                length_member(c, "minLength")?,
                length_member(c, "maxLength")?,
            );
            if let (Some(min), Some(max)) = (min, max)
                && min > max
            {
                return Err("text config.minLength must not exceed maxLength".into());
            }
        }
        FieldKind::Number => {
            let c = object_of(name, config)?;
            let (min, max) = (
                number_member(name, c, "min")?,
                number_member(name, c, "max")?,
            );
            if let Some(m) = number_member(name, c, "multipleOf")?
                && m <= 0.0
            {
                return Err("number config.multipleOf must be greater than 0".into());
            }
            if c.get("integer").is_some_and(|v| !v.is_boolean()) {
                return Err("number config.integer must be a boolean".into());
            }
            if let (Some(min), Some(max)) = (min, max)
                && min > max
            {
                return Err("number config.min must not exceed max".into());
            }
        }
        FieldKind::Date => {
            let c = object_of(name, config)?;
            if let Some(f) = c.get("format")
                && f != "date"
                && f != "datetime"
            {
                return Err("date config.format must be \"date\" or \"datetime\"".into());
            }
            for key in ["min", "max"] {
                string_member(name, c, key, "an ISO date string")?;
            }
        }
        FieldKind::Boolean => {
            if !object_of(name, config)?.is_empty() {
                return Err("boolean config must be empty".into());
            }
            return Ok(empty);
        }
        FieldKind::Picklist => {
            let options = config
                .as_object()
                .and_then(|c| c.get("options"))
                .ok_or("picklist config.options is required")?;
            let options = options
                .as_array()
                .filter(|a| !a.is_empty())
                .ok_or("picklist config.options must be a non-empty array")?;
            let values = option_values(options)
                .ok_or("picklist config.options must be string[] or { value, label }[]")?;
            if let Some(bad) = values.iter().find(|v| v.contains(',')) {
                return Err(format!(
                    "picklist option \"{bad}\" contains a comma; remove the comma or rename the option"
                ));
            }
        }
        FieldKind::Lookup => {
            let target = config
                .as_object()
                .ok_or("lookup config.objectApiName is required")?;
            match target.get("objectApiName") {
                Some(Value::String(s)) if !s.is_empty() => {}
                _ => return Err("lookup config.objectApiName must be a non-empty string".into()),
            }
        }
        FieldKind::Image | FieldKind::Link => {
            object_of(name, config)?;
        }
    }
    Ok(config.clone())
}

/// Validates one record value against a field (`config` as stored, `required`). A missing member
/// or `null` is represented by `Value::Null`: valid unless the field is required. `Err` carries
/// the message of the failed rule (T10b maps it to `errors[]` with the field pointer).
pub fn validate_value(kind: FieldKind, config: &Value, required: bool, value: &Value) -> Check<()> {
    if value.is_null() {
        return if required {
            Err("is required".into())
        } else {
            Ok(())
        };
    }
    let empty = Map::new();
    let c = config.as_object().unwrap_or(&empty);
    match kind {
        FieldKind::Text => text_value(c, required, value),
        FieldKind::Number => number_value(c, value),
        FieldKind::Date => date_value(c, value),
        FieldKind::Boolean => value
            .is_boolean()
            .then_some(())
            .ok_or_else(|| "must be a boolean".to_string()),
        FieldKind::Picklist => picklist_value(c, value),
        FieldKind::Lookup => match value.as_str() {
            Some(s) if is_uuid(s) => Ok(()),
            _ => Err("must be a UUID string".into()),
        },
        FieldKind::Image | FieldKind::Link => match value.as_str() {
            Some("") if !required => Ok(()),
            Some(s) if is_http_url(s) => Ok(()),
            _ => Err("must be an http or https URL".into()),
        },
    }
}

fn text_value(c: &Map<String, Value>, required: bool, value: &Value) -> Check<()> {
    let s = value.as_str().ok_or("must be a string")?;
    let len = s.chars().count() as u64;
    let min = c
        .get("minLength")
        .and_then(Value::as_f64)
        .map_or(0, |m| m as u64);
    // TS: a required text is never empty; an optional one is only bounded below by minLength > 1.
    let effective_min = if required {
        min.max(1)
    } else if min > 1 {
        min
    } else {
        0
    };
    if len < effective_min {
        return Err(format!("must be at least {effective_min} characters"));
    }
    if let Some(max) = c.get("maxLength").and_then(Value::as_f64)
        && len as f64 > max
    {
        return Err(format!("must be at most {max} characters"));
    }
    if let Some(pattern) = c.get("regex").and_then(Value::as_str) {
        // A stored pattern was compiled when the field was created; one that no longer does
        // (dialect change) rejects every value rather than accepting unchecked data.
        let ok = Regex::new(pattern).is_ok_and(|r| r.is_match(s));
        if !ok {
            return Err("does not match the required pattern".into());
        }
    }
    Ok(())
}

/// Decimal digits of the shortest representation (Zod `floatSafeRemainder`).
fn decimals(n: f64) -> usize {
    format!("{n}").split_once('.').map_or(0, |(_, d)| d.len())
}

fn is_multiple(value: f64, step: f64) -> bool {
    let dec = decimals(value).max(decimals(step)).min(15);
    let scaled = |n: f64| format!("{n:.dec$}").replace('.', "").parse::<i128>().ok();
    match (scaled(value), scaled(step)) {
        (Some(v), Some(s)) if s != 0 => v % s == 0,
        _ => false,
    }
}

fn number_value(c: &Map<String, Value>, value: &Value) -> Check<()> {
    let n = value.as_f64().ok_or("must be a number")?;
    if c.get("integer").and_then(Value::as_bool) == Some(true) && n.fract() != 0.0 {
        return Err("must be an integer".into());
    }
    if let Some(min) = c.get("min").and_then(Value::as_f64)
        && n < min
    {
        return Err(format!("must be >= {min}"));
    }
    if let Some(max) = c.get("max").and_then(Value::as_f64)
        && n > max
    {
        return Err(format!("must be <= {max}"));
    }
    if let Some(step) = c.get("multipleOf").and_then(Value::as_f64)
        && !is_multiple(n, step)
    {
        return Err(format!("must be a multiple of {step}"));
    }
    Ok(())
}

fn date_value(c: &Map<String, Value>, value: &Value) -> Check<()> {
    let s = value.as_str().ok_or("must be a string")?;
    if c.get("format").and_then(Value::as_str) == Some("datetime") {
        chrono::DateTime::parse_from_rfc3339(s)
            .map_err(|_| "must be an ISO 8601 datetime with an offset".to_string())?;
    } else {
        let shaped = s.len() == 10
            && s.bytes().enumerate().all(|(i, b)| {
                if i == 4 || i == 7 {
                    b == b'-'
                } else {
                    b.is_ascii_digit()
                }
            });
        if !shaped || chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_err() {
            return Err("must be a date (YYYY-MM-DD)".into());
        }
    }
    // ISO strings of one format compare lexicographically (TS did the same).
    if let Some(min) = c.get("min").and_then(Value::as_str)
        && s < min
    {
        return Err(format!("Date must be >= {min}"));
    }
    if let Some(max) = c.get("max").and_then(Value::as_str)
        && s > max
    {
        return Err(format!("Date must be <= {max}"));
    }
    Ok(())
}

fn picklist_value(c: &Map<String, Value>, value: &Value) -> Check<()> {
    let s = value.as_str().ok_or("must be a string")?;
    let options = c
        .get("options")
        .and_then(Value::as_array)
        .and_then(|o| option_values(o));
    match options {
        Some(values) if !values.is_empty() => {
            if values.contains(&s) {
                Ok(())
            } else {
                Err(format!("Value must be one of: {}", values.join(", ")))
            }
        }
        // Legacy open picklist: any non-empty string.
        _ if !s.is_empty() => Ok(()),
        _ => Err("must not be empty".into()),
    }
}

/// `8-4-4-4-12` hexadecimal groups (Zod `uuid()`).
fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| {
            if [8, 13, 18, 23].contains(&i) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

fn is_http_url(s: &str) -> bool {
    let rest = s
        .strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"));
    rest.is_some_and(|r| !r.is_empty() && !r.chars().any(char::is_whitespace))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn config(kind: FieldKind, c: Value) -> Result<Value, String> {
        validate_config(kind, &c)
    }

    fn ok(kind: FieldKind, c: Value, required: bool, v: Value) {
        validate_value(kind, &c, required, &v).unwrap_or_else(|e| panic!("{kind:?} {c} {v}: {e}"));
    }

    fn bad(kind: FieldKind, c: Value, required: bool, v: Value) {
        assert!(
            validate_value(kind, &c, required, &v).is_err(),
            "{kind:?} {c} {v} must fail"
        );
    }

    #[test]
    fn kinds_round_trip_and_unknown_ones_do_not_parse() {
        for k in FieldKind::ALL {
            assert_eq!(FieldKind::parse(k.as_str()), Some(k));
        }
        for s in ["", "Text", "currency", "text ", "formula"] {
            assert_eq!(FieldKind::parse(s), None, "{s:?}");
        }
    }

    #[test]
    fn configs_without_rules_default_to_an_empty_object_and_never_to_junk() {
        for kind in [
            FieldKind::Text,
            FieldKind::Number,
            FieldKind::Date,
            FieldKind::Boolean,
            FieldKind::Image,
            FieldKind::Link,
        ] {
            assert_eq!(config(kind, Value::Null).unwrap(), json!({}), "{kind:?}");
            for junk in [json!(5), json!("x"), json!([1]), json!(true)] {
                assert!(config(kind, junk.clone()).is_err(), "{kind:?} {junk}");
            }
        }
        assert!(config(FieldKind::Boolean, json!({ "a": 1 })).is_err());
        assert_eq!(config(FieldKind::Boolean, json!({})).unwrap(), json!({}));
    }

    #[test]
    fn text_config_rules() {
        let good = json!({ "regex": "^[a-z]+$", "minLength": 2, "maxLength": 5 });
        assert_eq!(config(FieldKind::Text, good.clone()).unwrap(), good);
        for b in [
            json!({ "regex": 5 }),
            json!({ "regex": "(" }),
            json!({ "minLength": "2" }),
            json!({ "maxLength": -1 }),
            json!({ "minLength": 1.5 }),
            json!({ "minLength": 5, "maxLength": 2 }),
        ] {
            assert!(config(FieldKind::Text, b.clone()).is_err(), "{b}");
        }
    }

    #[test]
    fn number_config_rules() {
        assert!(
            config(
                FieldKind::Number,
                json!({ "min": 0, "max": 9, "integer": true, "multipleOf": 3 })
            )
            .is_ok()
        );
        for b in [
            json!({ "min": "1" }),
            json!({ "max": null }),
            json!({ "integer": "yes" }),
            json!({ "multipleOf": 0 }),
            json!({ "multipleOf": -2 }),
            json!({ "min": 5, "max": 1 }),
        ] {
            assert!(config(FieldKind::Number, b.clone()).is_err(), "{b}");
        }
    }

    #[test]
    fn date_picklist_and_lookup_config_rules() {
        assert!(
            config(
                FieldKind::Date,
                json!({ "format": "datetime", "min": "2020-01-01" })
            )
            .is_ok()
        );
        for b in [
            json!({ "format": "time" }),
            json!({ "min": 5 }),
            json!({ "max": [] }),
        ] {
            assert!(config(FieldKind::Date, b).is_err());
        }
        assert!(
            config(
                FieldKind::Picklist,
                json!({ "options": ["a", { "value": "b", "label": "B" }] })
            )
            .is_ok()
        );
        for b in [
            Value::Null,
            json!({}),
            json!({ "options": [] }),
            json!({ "options": "a" }),
            json!({ "options": [1] }),
            json!({ "options": [{ "label": "x" }] }),
            json!({ "options": ["a,b"] }),
            json!({ "options": [{ "value": "a,b" }] }),
        ] {
            assert!(config(FieldKind::Picklist, b.clone()).is_err(), "{b}");
        }
        assert!(config(FieldKind::Lookup, json!({ "objectApiName": "Category" })).is_ok());
        for b in [
            Value::Null,
            json!({}),
            json!({ "objectApiName": "" }),
            json!({ "objectApiName": 3 }),
            json!(5),
        ] {
            assert!(config(FieldKind::Lookup, b.clone()).is_err(), "{b}");
        }
    }

    #[test]
    fn null_is_valid_only_for_optional_fields() {
        for kind in FieldKind::ALL {
            ok(kind, json!({}), false, Value::Null);
            bad(kind, json!({}), true, Value::Null);
        }
    }

    #[test]
    fn text_values() {
        let c = json!({ "minLength": 3, "maxLength": 5, "regex": "^[a-z]+$" });
        ok(FieldKind::Text, c.clone(), true, json!("abcd"));
        for v in [
            json!("ab"),
            json!("abcdef"),
            json!("ABCD"),
            json!(5),
            json!(true),
        ] {
            bad(FieldKind::Text, c.clone(), true, v);
        }
        // Required text is never empty; an optional empty string passes unless minLength > 1.
        bad(FieldKind::Text, json!({}), true, json!(""));
        ok(FieldKind::Text, json!({}), false, json!(""));
        ok(FieldKind::Text, json!({ "minLength": 1 }), false, json!(""));
        bad(FieldKind::Text, json!({ "minLength": 2 }), false, json!(""));
        ok(FieldKind::Text, json!({ "maxLength": 1 }), true, json!("ñ"));
    }

    #[test]
    fn number_values() {
        let c = json!({ "min": 1, "max": 10, "integer": true });
        for v in [json!(1), json!(10), json!(5.0)] {
            ok(FieldKind::Number, c.clone(), true, v);
        }
        for v in [json!(0), json!(11), json!(2.5), json!("3"), json!(null)] {
            bad(FieldKind::Number, c.clone(), true, v);
        }
        ok(
            FieldKind::Number,
            json!({ "multipleOf": 0.1 }),
            true,
            json!(0.3),
        );
        ok(
            FieldKind::Number,
            json!({ "multipleOf": 5 }),
            true,
            json!(-15),
        );
        bad(
            FieldKind::Number,
            json!({ "multipleOf": 5 }),
            true,
            json!(12),
        );
        bad(
            FieldKind::Number,
            json!({ "multipleOf": 0.1 }),
            true,
            json!(0.35),
        );
    }

    #[test]
    fn date_values() {
        let day = json!({ "min": "2024-01-01", "max": "2024-12-31" });
        for v in [
            json!("2024-01-01"),
            json!("2024-02-29"),
            json!("2024-12-31"),
        ] {
            ok(FieldKind::Date, day.clone(), true, v);
        }
        for v in [
            json!("2023-12-31"),
            json!("2025-01-01"),
            json!("2023-02-29"),
            json!("2024-1-5"),
            json!("24-01-01"),
            json!("2024-01-01T00:00:00Z"),
            json!(20240101),
        ] {
            bad(FieldKind::Date, day.clone(), true, v);
        }
        let dt = json!({ "format": "datetime" });
        for v in [
            json!("2024-05-01T10:00:00Z"),
            json!("2024-05-01T10:00:00.5+02:00"),
        ] {
            ok(FieldKind::Date, dt.clone(), true, v);
        }
        for v in [
            json!("2024-05-01"),
            json!("2024-05-01T10:00:00"),
            json!("nope"),
        ] {
            bad(FieldKind::Date, dt.clone(), true, v);
        }
    }

    #[test]
    fn boolean_picklist_lookup_and_url_values() {
        ok(FieldKind::Boolean, json!({}), true, json!(false));
        for v in [json!("true"), json!(1), json!(0)] {
            bad(FieldKind::Boolean, json!({}), true, v);
        }
        let options = json!({ "options": ["a", { "value": "b" }] });
        for v in ["a", "b"] {
            ok(FieldKind::Picklist, options.clone(), true, json!(v));
        }
        for v in [json!("c"), json!(""), json!(1)] {
            bad(FieldKind::Picklist, options.clone(), true, v);
        }
        ok(FieldKind::Picklist, json!({}), true, json!("anything"));
        bad(FieldKind::Picklist, json!({}), true, json!(""));
        let id = "0190f3a8-7b1e-7c2d-8a3b-1234567890ab";
        ok(FieldKind::Lookup, json!({}), true, json!(id));
        for v in [
            json!("0190f3a87b1e7c2d8a3b1234567890ab"),
            json!("not-a-uuid"),
            json!(5),
            json!(format!("{id}0")),
        ] {
            bad(FieldKind::Lookup, json!({}), true, v);
        }
        for kind in [FieldKind::Image, FieldKind::Link] {
            for v in [json!("http://x.test/a"), json!("https://x.test/a?b=c")] {
                ok(kind, json!({}), true, v);
            }
            for v in [
                json!("ftp://x.test"),
                json!("javascript:alert(1)"),
                json!("https://"),
                json!("https://a b"),
                json!("x.test"),
                json!(5),
            ] {
                bad(kind, json!({}), true, v);
            }
            ok(kind, json!({}), false, json!(""));
            bad(kind, json!({}), true, json!(""));
        }
    }
}
