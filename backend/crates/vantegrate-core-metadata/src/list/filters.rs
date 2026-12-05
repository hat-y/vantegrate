//! `filter[<field>]` and `filter[<field>__<op>]` (TS `parse-filter-params`, `filter-operators`):
//! the closed operator enum, the operators each field kind supports and the typed, validated
//! operands. Nothing here touches SQL: a value that passes [`coerce`] is safe to bind.

use super::ListError;
use crate::field_types::FieldKind;
use crate::records::payload_key;

/// Most `filter[...]` parameters one request may carry.
pub const MAX_FILTERS: usize = 20;
/// Most values of `__in`.
pub const MAX_IN_VALUES: usize = 100;
/// Longest `__like` pattern, in characters.
pub const MAX_LIKE_CHARS: usize = 200;

/// The closed set of operators (TS `FilterOperator`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FilterOp {
    Eq,
    Gt,
    Lt,
    Gte,
    Lte,
    In,
    Between,
    Like,
    Null,
}

impl FilterOp {
    fn from_suffix(s: &str) -> Option<Self> {
        Some(match s {
            "gt" => Self::Gt,
            "lt" => Self::Lt,
            "gte" => Self::Gte,
            "lte" => Self::Lte,
            "in" => Self::In,
            "between" => Self::Between,
            "like" => Self::Like,
            "null" => Self::Null,
            _ => return None,
        })
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Eq => "eq",
            Self::Gt => "gt",
            Self::Lt => "lt",
            Self::Gte => "gte",
            Self::Lte => "lte",
            Self::In => "in",
            Self::Between => "between",
            Self::Like => "like",
            Self::Null => "null",
        }
    }

    /// The operators of each kind (TS `OPERATORS_FOR_KIND`).
    pub fn allowed_for(self, kind: FieldKind) -> bool {
        match kind {
            FieldKind::Text => matches!(self, Self::Eq | Self::In | Self::Like | Self::Null),
            FieldKind::Number | FieldKind::Date => !matches!(self, Self::Like),
            _ => matches!(self, Self::Eq | Self::In | Self::Null),
        }
    }
}

/// One `filter[...]` parameter as received: the payload key (`__c` stripped), the operator and
/// the raw value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedFilter {
    pub field: String,
    pub op: FilterOp,
    pub raw: String,
}

/// Splits `Amount__gt` into (`Amount`, `gt`) the way the TS regex `^(.+)__([a-z]+)$` does (the
/// rightmost `__` followed by lowercase letters only).
fn split_operator(inner: &str) -> Option<(&str, &str)> {
    let bytes = inner.as_bytes();
    (1..bytes.len().saturating_sub(2)).rev().find_map(|i| {
        // `__` is ASCII, so both slices below are on character boundaries.
        if &bytes[i..i + 2] != b"__" {
            return None;
        }
        let tail = &inner[i + 2..];
        (!tail.is_empty() && tail.bytes().all(|b| b.is_ascii_lowercase()))
            .then(|| (&inner[..i], tail))
    })
}

/// The `filter[...]` entries of the query, in order (the order is the ordinal of `filterLogic`).
/// `INVALID_FILTER_OPERATOR` (422) for a suffix that is not an operator.
pub fn parse_filter_params(pairs: &[(String, String)]) -> Result<Vec<ParsedFilter>, ListError> {
    let mut out = Vec::new();
    for (key, raw) in pairs {
        let Some(inner) = key
            .strip_prefix("filter[")
            .and_then(|k| k.strip_suffix(']'))
            .filter(|k| !k.is_empty())
        else {
            continue;
        };
        let stripped = inner.strip_suffix("__c").unwrap_or(inner);
        let (base, op) = match split_operator(stripped) {
            Some((head, tail)) => match FilterOp::from_suffix(tail) {
                Some(op) => (payload_key(head), op),
                None => {
                    return Err(ListError::unprocessable(
                        "INVALID_FILTER_OPERATOR",
                        format!("Unknown filter operator: \"{tail}\""),
                    ));
                }
            },
            None => (stripped, FilterOp::Eq),
        };
        out.push(ParsedFilter {
            field: base.to_string(),
            op,
            raw: raw.clone(),
        });
    }
    Ok(out)
}

/// A typed operand. Numbers keep their (validated) text so no precision is lost, dates are
/// validated ISO 8601 text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Operand {
    Text(String),
    Number(String),
    Date(String),
    Bool(bool),
}

/// The validated value of one filter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FilterValue {
    One(Operand),
    Many(Vec<Operand>),
    Range(Operand, Operand),
    /// `__like`: the raw pattern.
    Pattern(String),
    /// `__null=true|false`.
    IsNull(bool),
}

fn invalid(message: impl Into<String>) -> ListError {
    ListError::unprocessable("INVALID_FILTER_VALUE", message)
}

fn number(raw: &str) -> Result<Operand, ListError> {
    let t = raw.trim();
    match t.parse::<f64>() {
        Ok(n) if n.is_finite() && !t.is_empty() => Ok(Operand::Number(t.to_string())),
        _ if t.is_empty() => Err(invalid("Expected numeric value, got empty string")),
        _ => Err(invalid(format!("Expected numeric value, got \"{raw}\""))),
    }
}

/// `YYYY-MM-DD` with an optional `THH:MM:SS[.f+][Z|+HH:MM]` (TS regex) that is also a real
/// calendar date and clock time Postgres accepts (year 1-9999, seconds below 60, offset up to 15 h).
pub fn is_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    let digits = |from: usize, n: usize| {
        b.get(from..from + n)
            .is_some_and(|d| d.iter().all(u8::is_ascii_digit))
    };
    let num = |from: usize, n: usize| s[from..from + n].parse::<u32>().unwrap_or(99);
    if !(b.len() >= 10
        && digits(0, 4)
        && b[4] == b'-'
        && digits(5, 2)
        && b[7] == b'-'
        && digits(8, 2))
    {
        return false;
    }
    let (year, month, day) = (num(0, 4) as i32, num(5, 2), num(8, 2));
    if year < 1 || chrono::NaiveDate::from_ymd_opt(year, month, day).is_none() {
        return false;
    }
    if b.len() == 10 {
        return true;
    }
    if !(b[10] == b'T'
        && b.len() >= 19
        && digits(11, 2)
        && b[13] == b':'
        && digits(14, 2)
        && b[16] == b':'
        && digits(17, 2))
    {
        return false;
    }
    if num(11, 2) > 23 || num(14, 2) > 59 || num(17, 2) > 59 {
        return false;
    }
    let mut rest = &s[19..];
    if let Some(frac) = rest.strip_prefix('.') {
        let n = frac.bytes().take_while(u8::is_ascii_digit).count();
        if n == 0 {
            return false;
        }
        rest = &frac[n..];
    }
    match rest {
        "" | "Z" => true,
        z => {
            let rb = z.as_bytes();
            z.len() == 6
                && (rb[0] == b'+' || rb[0] == b'-')
                && rb[3] == b':'
                && z[1..3].bytes().all(|c| c.is_ascii_digit())
                && z[4..6].bytes().all(|c| c.is_ascii_digit())
                && z[1..3].parse::<u32>().is_ok_and(|h| h <= 15)
                && z[4..6].parse::<u32>().is_ok_and(|m| m <= 59)
        }
    }
}

fn scalar(kind: FieldKind, raw: &str) -> Result<Operand, ListError> {
    match kind {
        FieldKind::Number => number(raw),
        FieldKind::Boolean => match raw {
            "true" => Ok(Operand::Bool(true)),
            "false" => Ok(Operand::Bool(false)),
            _ => Err(invalid(format!(
                "Expected boolean (\"true\" or \"false\"), got \"{raw}\""
            ))),
        },
        FieldKind::Date if is_iso_date(raw) => Ok(Operand::Date(raw.to_string())),
        FieldKind::Date => Err(invalid(format!("Expected ISO date, got \"{raw}\""))),
        _ => Ok(Operand::Text(raw.to_string())),
    }
}

fn csv(raw: &str) -> Vec<&str> {
    raw.split(',')
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .collect()
}

/// Checks the operator against the kind (`INVALID_FILTER_OPERATOR_FOR_KIND`) and types the raw
/// value (`INVALID_FILTER_VALUE`); both 422 as in TS.
pub fn coerce(kind: FieldKind, op: FilterOp, raw: &str) -> Result<FilterValue, ListError> {
    if !op.allowed_for(kind) {
        return Err(ListError::unprocessable(
            "INVALID_FILTER_OPERATOR_FOR_KIND",
            format!(
                "Operator \"{}\" is not supported for field kind \"{}\"",
                op.name(),
                kind.as_str()
            ),
        ));
    }
    match op {
        FilterOp::Eq | FilterOp::Gt | FilterOp::Lt | FilterOp::Gte | FilterOp::Lte => {
            scalar(kind, raw).map(FilterValue::One)
        }
        FilterOp::In => {
            let parts = csv(raw);
            if parts.is_empty() {
                return Err(invalid("__in requires at least one value"));
            }
            if parts.len() > MAX_IN_VALUES {
                return Err(invalid(format!(
                    "__in accepts at most {MAX_IN_VALUES} values"
                )));
            }
            let values: Result<Vec<_>, _> = parts.iter().map(|p| scalar(kind, p)).collect();
            values.map(FilterValue::Many)
        }
        FilterOp::Between => match csv(raw).as_slice() {
            [low, high] => Ok(FilterValue::Range(scalar(kind, low)?, scalar(kind, high)?)),
            _ => Err(invalid(
                "__between requires exactly two comma-separated values",
            )),
        },
        FilterOp::Like if raw.is_empty() => Err(invalid("__like requires a non-empty pattern")),
        FilterOp::Like if raw.chars().count() > MAX_LIKE_CHARS => Err(invalid(format!(
            "__like accepts at most {MAX_LIKE_CHARS} characters"
        ))),
        FilterOp::Like => Ok(FilterValue::Pattern(raw.to_string())),
        FilterOp::Null => match raw {
            "true" => Ok(FilterValue::IsNull(true)),
            "false" => Ok(FilterValue::IsNull(false)),
            _ => Err(invalid("__null requires \"true\" or \"false\"")),
        },
    }
}
