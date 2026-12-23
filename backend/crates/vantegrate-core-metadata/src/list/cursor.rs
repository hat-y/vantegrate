//! Sort keys and the opaque cursor (TS `records-cursor`). The cursor is base64url JSON
//! `{v: 1, kind: "records", sort: [{field, dir}], values: [text|null]}`; keyset pages always end
//! with `id` as a tiebreaker. Every cursor value is validated against the TYPE of its sort key
//! before the store binds it, so a forged cursor is `INVALID_CURSOR`, never a SQL error.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};

use super::ListError;
use super::filters::is_iso_date;
use crate::field_types::FieldKind;

/// Longest cursor value (a text field value is at most a few thousand characters).
const MAX_VALUE_BYTES: usize = 2000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SortTarget {
    Created,
    Updated,
    Id,
    /// An active field of the object: payload name and kind.
    Field {
        name: String,
        kind: FieldKind,
    },
}

/// What a sort expression yields (decides the cast of the keyset comparison).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortType {
    Text,
    Number,
    Timestamp,
    Boolean,
    Uuid,
}

impl SortTarget {
    pub fn name(&self) -> &str {
        match self {
            Self::Created => "created_at",
            Self::Updated => "updated_at",
            Self::Id => "id",
            Self::Field { name, .. } => name,
        }
    }

    pub fn ty(&self) -> SortType {
        match self {
            Self::Created | Self::Updated => SortType::Timestamp,
            Self::Id => SortType::Uuid,
            Self::Field { kind, .. } => match kind {
                FieldKind::Number => SortType::Number,
                FieldKind::Date => SortType::Timestamp,
                FieldKind::Boolean => SortType::Boolean,
                // Ordered by the rank of the option, not by its value.
                FieldKind::Picklist => SortType::Number,
                _ => SortType::Text,
            },
        }
    }

    /// The name of the sort inside a cursor. Lookups and picklists say what their values are: a
    /// cursor that stored the id or the option itself does not fit them.
    fn cursor_key(&self) -> String {
        match self {
            Self::Field {
                name,
                kind: FieldKind::Lookup,
            } => format!("{name}:name"),
            Self::Field {
                name,
                kind: FieldKind::Picklist,
            } => format!("{name}:rank"),
            other => other.name().to_string(),
        }
    }

    /// Only custom fields can hold nothing (NULLs sort last); the built-in columns are NOT NULL.
    pub fn nullable(&self) -> bool {
        matches!(self, Self::Field { .. })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SortSpec {
    pub target: SortTarget,
    pub desc: bool,
}

/// An active field as the sort rules need it.
#[derive(Debug, Clone)]
pub struct SortField {
    pub name: String,
    pub kind: FieldKind,
    pub is_indexed: bool,
}

/// `sort=-created_at,Rating` to specs. Built-ins: `created_at`/`createdAt`, `updated_at`/
/// `updatedAt`, `id`; a custom field by payload or stored name (`__c` stripped). Unknown name:
/// 400 `INVALID_SORT_KEY`. In cursor mode a custom field must be indexed (422
/// `CURSOR_UNSTABLE_SORT`; the legacy offset mode sorts by any field, as TS). `id` desc is
/// appended as the tiebreaker unless the last sort is already `id`.
pub fn resolve_sort(
    raw: &[String],
    fields: &[SortField],
    cursor_mode: bool,
) -> Result<Vec<SortSpec>, ListError> {
    let mut specs = Vec::new();
    for item in raw {
        let (desc, name) = item
            .strip_prefix('-')
            .map_or((false, item.as_str()), |n| (true, n));
        let name = name.strip_suffix("__c").unwrap_or(name);
        let target = match name {
            "created_at" | "createdAt" => SortTarget::Created,
            "updated_at" | "updatedAt" => SortTarget::Updated,
            "id" => SortTarget::Id,
            _ => match fields.iter().find(|f| f.name == name) {
                Some(f) => SortTarget::Field {
                    name: f.name.clone(),
                    kind: f.kind,
                },
                None => {
                    return Err(ListError::bad(
                        "INVALID_SORT_KEY",
                        format!("Unknown sort key: {item}"),
                    ));
                }
            },
        };
        specs.push(SortSpec { target, desc });
    }
    if cursor_mode {
        for spec in &specs {
            if let SortTarget::Field { name, .. } = &spec.target
                && !fields.iter().any(|f| &f.name == name && f.is_indexed)
            {
                return Err(ListError::unprocessable(
                    "CURSOR_UNSTABLE_SORT",
                    format!(
                        "Field \"{name}\" is not indexed and cannot be used as a cursor sort key"
                    ),
                ));
            }
        }
    }
    if specs.last().is_none_or(|s| s.target != SortTarget::Id) {
        specs.push(SortSpec {
            target: SortTarget::Id,
            desc: true,
        });
    }
    Ok(specs)
}

/// A decoded cursor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cursor {
    pub sort: Vec<(String, bool)>,
    pub values: Vec<Option<String>>,
}

fn malformed() -> ListError {
    ListError::bad("INVALID_CURSOR", "cursor is malformed")
}

/// The cursor after the row whose sort values are `values` (one per spec).
pub fn encode(sort: &[SortSpec], values: &[Option<String>]) -> String {
    let sort: Vec<Value> = sort
        .iter()
        .map(|s| json!({ "field": s.target.cursor_key(), "dir": if s.desc { "desc" } else { "asc" } }))
        .collect();
    let cursor = json!({ "v": 1, "kind": "records", "sort": sort, "values": values });
    URL_SAFE_NO_PAD.encode(cursor.to_string())
}

/// Decodes and shape-checks a cursor (`INVALID_CURSOR` 400 for anything else). Padding is
/// accepted (TS stripped it on encode and added it back on decode).
pub fn decode(raw: &str) -> Result<Cursor, ListError> {
    let bytes = URL_SAFE_NO_PAD
        .decode(raw.trim_end_matches('='))
        .map_err(|_| malformed())?;
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| malformed())?;
    let obj = value.as_object().ok_or_else(malformed)?;
    if obj.get("v") != Some(&json!(1)) || obj.get("kind") != Some(&json!("records")) {
        return Err(malformed());
    }
    let mut sort = Vec::new();
    let items = obj.get("sort").and_then(Value::as_array);
    for s in items.ok_or_else(malformed)? {
        let field = s
            .get("field")
            .and_then(Value::as_str)
            .filter(|f| !f.is_empty());
        let desc = match s.get("dir").and_then(Value::as_str) {
            Some("desc") => true,
            Some("asc") => false,
            _ => return Err(malformed()),
        };
        sort.push((field.ok_or_else(malformed)?.to_string(), desc));
    }
    let mut values = Vec::new();
    let items = obj.get("values").and_then(Value::as_array);
    for v in items.ok_or_else(malformed)? {
        match v {
            Value::Null => values.push(None),
            Value::String(s) => values.push(Some(s.clone())),
            _ => return Err(malformed()),
        }
    }
    if sort.is_empty() || values.len() != sort.len() {
        return Err(malformed());
    }
    Ok(Cursor { sort, values })
}

impl Cursor {
    /// Was it issued for this sort? (A different sort is `INVALID_QUERY`, as TS.)
    pub fn matches(&self, sort: &[SortSpec]) -> bool {
        self.names(sort, SortTarget::cursor_key)
    }

    /// Issued for this sort when a lookup or a picklist stored the id or the option itself: those
    /// values no longer fit, so the cursor is `INVALID_CURSOR`.
    pub fn outdated(&self, sort: &[SortSpec]) -> bool {
        !self.matches(sort) && self.names(sort, |t| t.name().to_string())
    }

    fn names(&self, sort: &[SortSpec], name_of: impl Fn(&SortTarget) -> String) -> bool {
        self.sort.len() == sort.len()
            && self
                .sort
                .iter()
                .zip(sort)
                .all(|((name, desc), s)| *name == name_of(&s.target) && *desc == s.desc)
    }
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// Is each of `values` a value of the type of its sort (`None` only for nullable ones)? The store
/// binds them cast to that type, so this is what keeps a forged cursor from being a SQL error.
pub fn validate_values(sort: &[SortSpec], values: &[Option<String>]) -> Result<(), ListError> {
    if sort.len() != values.len() {
        return Err(malformed());
    }
    for (spec, value) in sort.iter().zip(values) {
        let Some(v) = value else {
            if spec.target.nullable() {
                continue;
            }
            return Err(malformed());
        };
        let ok = v.len() <= MAX_VALUE_BYTES
            && !v.contains('\0')
            && match spec.target.ty() {
                SortType::Text => true,
                SortType::Number => v.parse::<f64>().is_ok_and(f64::is_finite),
                SortType::Timestamp => v.len() >= 19 && is_iso_date(v),
                SortType::Boolean => v == "true" || v == "false",
                SortType::Uuid => is_uuid(v),
            };
        if !ok {
            return Err(malformed());
        }
    }
    Ok(())
}
