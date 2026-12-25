//! The columns the list of orders counts and no field stores (sellium-records S23). Whoever
//! reads an order reads its lines, its prices and its date (the detail gives all of them, with or
//! without permission on the products), so these ask nothing more, and the record visibility of
//! the list applies to every row and every count.

use vantegrate_core_metadata::field_types::FieldKind;
use vantegrate_core_metadata::list::ListError;
use vantegrate_core_metadata::list::filters::{FilterOp, FilterValue, Operand, coerce};
use vantegrate_core_metadata::records::RecordField;

pub(crate) const CREATED_AT: &str = "createdAt";
pub(crate) const LINE_COUNT: &str = "lineCount";
pub(crate) const TOTAL: &str = "total";
/// With `?productId=`, how many units of it each order holds.
pub(crate) const PRODUCT_QTY: &str = "productQty";

pub(crate) fn kind_of(name: &str) -> Option<FieldKind> {
    match name {
        CREATED_AT => Some(FieldKind::Date),
        LINE_COUNT | TOTAL | PRODUCT_QTY => Some(FieldKind::Number),
        _ => None,
    }
}

/// Neither is ever empty nor is a text; a day is asked by ranges, not by a list.
pub(crate) fn allows(kind: FieldKind, op: FilterOp) -> bool {
    op.allowed_for(kind) && op != FilterOp::Null && !(kind == FieldKind::Date && op == FilterOp::In)
}

/// The value of one filter, typed with the errors of the fields; a date is a day, without a time.
pub(crate) fn value(
    name: &str,
    kind: FieldKind,
    op: FilterOp,
    raw: &str,
) -> Result<FilterValue, ListError> {
    if op.allowed_for(kind) && !allows(kind, op) {
        return Err(ListError::unprocessable(
            "INVALID_FILTER_OPERATOR_FOR_KIND",
            format!("Operator \"{}\" is not supported for \"{name}\"", op.name()),
        ));
    }
    let value = coerce(kind, op, raw)?;
    let with_time = |o: &Operand| matches!(o, Operand::Date(day) if day.len() != 10);
    let bad = match &value {
        FilterValue::One(o) => with_time(o),
        FilterValue::Range(low, high) => with_time(low) || with_time(high),
        _ => false,
    };
    if bad {
        return Err(ListError::unprocessable(
            "INVALID_FILTER_VALUE",
            format!("Expected a date (YYYY-MM-DD), got \"{raw}\""),
        ));
    }
    Ok(value)
}

/// As a saved view of orders may name them; the units of one product are of no view.
pub(crate) fn view_fields(fields: &[RecordField]) -> Vec<RecordField> {
    [CREATED_AT, LINE_COUNT, TOTAL]
        .into_iter()
        .filter(|name| !fields.iter().any(|f| f.key() == *name))
        .filter_map(|name| {
            Some(RecordField {
                api_name: name.to_string(),
                is_standard: true,
                kind: kind_of(name)?,
                required: false,
                is_unique: false,
                is_indexed: false,
                default_value: serde_json::Value::Null,
                config: serde_json::Value::Null,
            })
        })
        .collect()
}
