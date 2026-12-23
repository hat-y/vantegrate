//! Record data rules (T10b, TS `createRecordService` / `patchRecordService` / `parseProjection`):
//! canonical payload keys, reserved and unknown fields, defaults, per-kind value validation (the
//! `field_types` strategies), PATCH merge and the `fields=` projection. Pure: no I/O.
//!
//! Data keys are payload keys: the field api name without the `__c` suffix (a custom object's
//! `Name__c` is `Name` in `data`). An absent member and `null` are the same thing; a cleared field
//! is removed from the stored data.

use serde_json::{Map, Value};

use crate::field_types::{FieldKind, validate_value};

/// Built-in record columns a client must never send as data (TS `RESERVED_RECORD_KEYS`).
pub const RESERVED_KEYS: [&str; 13] = [
    "id",
    "object_id",
    "objectId",
    "owner_id",
    "ownerId",
    "last_modified_by",
    "lastModifiedBy",
    "created_at",
    "createdAt",
    "updated_at",
    "updatedAt",
    "deleted_at",
    "deletedAt",
];

/// Most distinct names `?fields=` accepts (TS `MAX_PROJECTION_FIELDS`).
pub const MAX_PROJECTION_FIELDS: usize = 50;

/// An active field of the object, as the record rules need it.
#[derive(Debug, Clone)]
pub struct RecordField {
    /// The stored api name (`Rating__c`, `Name`).
    pub api_name: String,
    /// The platform's own field, not one the tenant made with the same name.
    pub is_standard: bool,
    pub kind: FieldKind,
    pub required: bool,
    pub is_unique: bool,
    /// Indexed fields may be a cursor sort key (T10c) and are promoted to a column by T10e.
    pub is_indexed: bool,
    /// `Value::Null` when the field has no default.
    pub default_value: Value,
    pub config: Value,
}

impl RecordField {
    /// The key in record data and payloads.
    pub fn key(&self) -> &str {
        payload_key(&self.api_name)
    }
}

/// The payload key of a stored api name: exactly one terminal `__c` stripped (TS
/// `payloadKeyForStoredApiName`).
pub fn payload_key(stored: &str) -> &str {
    stored.strip_suffix("__c").unwrap_or(stored)
}

/// One problem with a pointer (`/data/<key>`).
#[derive(Debug, Clone, PartialEq)]
pub struct Issue {
    pub pointer: String,
    pub message: String,
}

/// Why a write body is refused: the TS code (`RESERVED_FIELD`, `UNKNOWN_FIELD`, `EMPTY_PATCH`,
/// `VALIDATION_ERROR`) and the problems.
#[derive(Debug, Clone, PartialEq)]
pub struct RecordError {
    pub code: &'static str,
    pub issues: Vec<Issue>,
}

fn pointer_of(key: &str) -> String {
    format!("/data/{}", key.replace('~', "~0").replace('/', "~1"))
}

fn failure(code: &'static str, key: &str, message: String) -> RecordError {
    RecordError {
        code,
        issues: vec![Issue {
            pointer: pointer_of(key),
            message,
        }],
    }
}

/// Maps every key to its payload key and refuses reserved and unknown fields (first one in key
/// order, as TS does) and the same field given twice (`Tx` and `Tx__c`).
fn canonical(
    fields: &[RecordField],
    data: &Map<String, Value>,
) -> Result<Map<String, Value>, RecordError> {
    let mut out = Map::new();
    for (raw, value) in data {
        let key = payload_key(raw);
        if RESERVED_KEYS.contains(&key) || RESERVED_KEYS.contains(&raw.as_str()) {
            return Err(failure(
                "RESERVED_FIELD",
                raw,
                format!("Field \"{raw}\" is a reserved built-in column"),
            ));
        }
        if !fields.iter().any(|f| f.key() == key) {
            return Err(failure(
                "UNKNOWN_FIELD",
                raw,
                format!("Unknown field: {raw}"),
            ));
        }
        if out.insert(key.to_string(), value.clone()).is_some() {
            return Err(failure(
                "VALIDATION_ERROR",
                raw,
                format!("field {key} is given more than once"),
            ));
        }
    }
    Ok(out)
}

/// The payload keys a write body names (`Tx__c` -> `Tx`), in key order, after the same reserved /
/// unknown / duplicate refusals as `prepare_create` and `prepare_patch`; the API checks field
/// security on exactly these keys (defaults filled by the system are not the caller's writes).
pub fn given_keys(
    fields: &[RecordField],
    data: &Map<String, Value>,
) -> Result<Vec<String>, RecordError> {
    Ok(canonical(fields, data)?
        .into_iter()
        .map(|(k, _)| k)
        .collect())
}

fn validation(issues: Vec<Issue>) -> Result<(), RecordError> {
    if issues.is_empty() {
        Ok(())
    } else {
        Err(RecordError {
            code: "VALIDATION_ERROR",
            issues,
        })
    }
}

fn check(field: &RecordField, value: &Value, issues: &mut Vec<Issue>) {
    if let Err(message) = validate_value(field.kind, &field.config, field.required, value) {
        issues.push(Issue {
            pointer: pointer_of(field.key()),
            message: format!("{}: {message}", field.key()),
        });
    }
}

/// The data to store for a new record: canonical keys, defaults for absent members, every value
/// validated, nulls dropped.
pub fn prepare_create(
    fields: &[RecordField],
    data: &Map<String, Value>,
) -> Result<Map<String, Value>, RecordError> {
    let given = canonical(fields, data)?;
    let mut out = Map::new();
    let mut issues = Vec::new();
    for field in fields {
        let value = match given.get(field.key()) {
            Some(v) => v.clone(),
            None => field.default_value.clone(),
        };
        check(field, &value, &mut issues);
        if !value.is_null() {
            out.insert(field.key().to_string(), value);
        }
    }
    validation(issues)?;
    Ok(out)
}

/// The validated members of a PATCH body by payload key (`null` = clear the field). A body
/// without members is `EMPTY_PATCH`.
pub fn prepare_patch(
    fields: &[RecordField],
    data: &Map<String, Value>,
) -> Result<Map<String, Value>, RecordError> {
    let given = canonical(fields, data)?;
    if given.is_empty() {
        return Err(RecordError {
            code: "EMPTY_PATCH",
            issues: vec![Issue {
                pointer: "/data".into(),
                message: "Los datos a modificar no pueden estar vacíos".into(),
            }],
        });
    }
    let mut issues = Vec::new();
    for field in fields {
        if let Some(value) = given.get(field.key()) {
            check(field, value, &mut issues);
        }
    }
    validation(issues)?;
    Ok(given)
}

/// The data after a patch and the keys whose value really changed (equal values are no change,
/// clearing an absent field is none).
pub fn apply_patch(
    current: &Map<String, Value>,
    patch: &Map<String, Value>,
) -> (Map<String, Value>, Vec<String>) {
    let mut next = current.clone();
    let mut changed = Vec::new();
    for (key, value) in patch {
        if value.is_null() {
            if next.remove(key).is_some() {
                changed.push(key.clone());
            }
        } else if next.get(key) != Some(value) {
            next.insert(key.clone(), value.clone());
            changed.push(key.clone());
        }
    }
    (next, changed)
}

/// Why `?fields=` is refused (both are 422 in TS).
#[derive(Debug, Clone, PartialEq)]
pub struct ProjectionError {
    pub code: &'static str,
    pub message: String,
}

/// The payload keys `?fields=<csv>` asks for (stored or base names, deduplicated), always with
/// `Name`; `None` for an absent or empty value (everything).
pub fn projection(
    fields: &[RecordField],
    raw: Option<&str>,
) -> Result<Option<Vec<String>>, ProjectionError> {
    let Some(raw) = raw.filter(|r| !r.is_empty()) else {
        return Ok(None);
    };
    let mut wanted: Vec<&str> = Vec::new();
    for token in raw.split(',').map(str::trim).filter(|t| !t.is_empty()) {
        if !wanted.contains(&token) {
            wanted.push(token);
        }
    }
    if wanted.len() > MAX_PROJECTION_FIELDS {
        return Err(ProjectionError {
            code: "INVALID_FIELDS_LIMIT",
            message: format!(
                "?fields= accepts at most {MAX_PROJECTION_FIELDS} distinct fields, got {}",
                wanted.len()
            ),
        });
    }
    let mut keys: Vec<String> = Vec::new();
    for token in wanted {
        let field = fields
            .iter()
            .find(|f| f.key() == token || f.api_name == token)
            .ok_or_else(|| ProjectionError {
                code: "INVALID_FIELD",
                message: format!("Unknown field in ?fields=: \"{token}\""),
            })?;
        if !keys.iter().any(|k| k == field.key()) {
            keys.push(field.key().to_string());
        }
    }
    if !keys.iter().any(|k| k == "Name") {
        keys.push("Name".into());
    }
    Ok(Some(keys))
}

#[cfg(test)]
#[path = "records_tests.rs"]
mod tests;
