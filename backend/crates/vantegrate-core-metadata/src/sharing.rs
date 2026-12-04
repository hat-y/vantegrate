//! Sharing-rule criteria (T9d, S24, ADR-0001 D30): the pure validation of a rule's criteria
//! against the object's ACTIVE fields. A criterion is `{field, op: "eq", value}`; the stored form
//! uses the payload key of the field and a scalar value that the field's own type accepts. The
//! criteria are never interpolated anywhere: the visibility query compares them to the record's
//! JSONB with bound parameters only, so this module only has to refuse what cannot be compared.

use serde_json::{Map, Value, json};

use crate::field_types::validate_value;
use crate::records::{Issue, RecordField};

/// Most criteria one rule may hold (all must match). Bounds the per-record work of the predicate.
pub const MAX_CRITERIA: usize = 10;

fn issue(pointer: String, message: &str) -> Issue {
    Issue {
        pointer,
        message: message.into(),
    }
}

/// The normalized criteria (`[{"field": <payload key>, "op": "eq", "value": v}, ...]`) or every
/// problem found (`/criteria/<i>/<member>` pointers). The field is accepted as the payload key or
/// the stored api name and must be an active field of the object; `op` must be `eq`; `value` must
/// be a non-null string, number or boolean that the field type accepts; a field appears once.
pub fn parse_criteria(fields: &[RecordField], raw: &Value) -> Result<Value, Vec<Issue>> {
    let Value::Array(items) = raw else {
        return Err(vec![issue("/criteria".into(), "criteria must be an array")]);
    };
    if items.is_empty() || items.len() > MAX_CRITERIA {
        let message = format!("criteria must hold between 1 and {MAX_CRITERIA} items");
        return Err(vec![issue("/criteria".into(), &message)]);
    }
    let mut out = Vec::new();
    let mut issues = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let at = |member: &str| format!("/criteria/{i}/{member}");
        let Value::Object(map) = item else {
            issues.push(issue(
                format!("/criteria/{i}"),
                "a criterion must be an object",
            ));
            continue;
        };
        issues.extend(unknown_members(map, i));
        let named = map.get("field").and_then(Value::as_str);
        let field = named.and_then(|name| {
            fields
                .iter()
                .find(|f| f.key() == name || f.api_name == name)
        });
        let Some(field) = field else {
            issues.push(issue(
                at("field"),
                "field must name an active field of the object",
            ));
            continue;
        };
        if map.get("op").and_then(Value::as_str) != Some("eq") {
            issues.push(issue(at("op"), "op must be \"eq\""));
        }
        let value = map.get("value").unwrap_or(&Value::Null);
        if !matches!(value, Value::String(_) | Value::Number(_) | Value::Bool(_)) {
            issues.push(issue(
                at("value"),
                "value must be a string, number or boolean",
            ));
        } else if let Err(message) = validate_value(field.kind, &field.config, false, value) {
            issues.push(issue(at("value"), &format!("value {message}")));
        }
        let key = field.key().to_string();
        if seen.contains(&key) {
            issues.push(issue(at("field"), "a field can appear only once"));
        }
        out.push(json!({ "field": key, "op": "eq", "value": value }));
        seen.push(key);
    }
    if issues.is_empty() {
        Ok(Value::Array(out))
    } else {
        Err(issues)
    }
}

fn unknown_members(map: &Map<String, Value>, i: usize) -> Vec<Issue> {
    let mut keys: Vec<&String> = map
        .keys()
        .filter(|k| !matches!(k.as_str(), "field" | "op" | "value"))
        .collect();
    keys.sort();
    keys.into_iter()
        .map(|k| {
            let pointer = format!("/criteria/{i}/{}", k.replace('~', "~0").replace('/', "~1"));
            issue(pointer, "unknown member")
        })
        .collect()
}

#[cfg(test)]
#[path = "sharing_tests.rs"]
mod tests;
