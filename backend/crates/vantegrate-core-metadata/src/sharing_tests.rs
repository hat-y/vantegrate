use super::*;
use crate::field_types::FieldKind;

fn field(api: &str, kind: FieldKind, config: Value) -> RecordField {
    RecordField {
        is_standard: false,
        api_name: api.into(),
        kind,
        required: false,
        is_unique: false,
        is_indexed: false,
        default_value: Value::Null,
        config,
    }
}

fn fields() -> Vec<RecordField> {
    vec![
        field("Name", FieldKind::Text, json!({})),
        field("Tier__c", FieldKind::Text, json!({ "maxLength": 5 })),
        field("Qty__c", FieldKind::Number, json!({})),
        field("Flag__c", FieldKind::Boolean, json!({})),
    ]
}

fn pointers(raw: Value) -> Vec<String> {
    parse_criteria(&fields(), &raw)
        .unwrap_err()
        .into_iter()
        .map(|i| i.pointer)
        .collect()
}

#[test]
fn normalizes_to_the_payload_key_and_keeps_scalar_values() {
    let raw = json!([
        { "field": "Tier__c", "op": "eq", "value": "VIP" },
        { "field": "Qty", "op": "eq", "value": 2.5 },
        { "field": "Flag", "op": "eq", "value": false },
    ]);
    let got = parse_criteria(&fields(), &raw).unwrap();
    assert_eq!(
        got,
        json!([
            { "field": "Tier", "op": "eq", "value": "VIP" },
            { "field": "Qty", "op": "eq", "value": 2.5 },
            { "field": "Flag", "op": "eq", "value": false },
        ])
    );
}

#[test]
fn refuses_everything_that_cannot_be_compared() {
    let eq =
        |name: &str, op: Value, value: Value| json!([{ "field": name, "op": op, "value": value }]);
    for (raw, pointer) in [
        (json!({}), "/criteria"),
        (json!([]), "/criteria"),
        (json!(["x"]), "/criteria/0"),
        (eq("Nope", json!("eq"), json!("x")), "/criteria/0/field"),
        (
            eq("Tier' OR '1'='1", json!("eq"), json!("x")),
            "/criteria/0/field",
        ),
        (eq("Tier", json!("ne"), json!("x")), "/criteria/0/op"),
        (eq("Tier", json!(null), json!("x")), "/criteria/0/op"),
        (eq("Tier", json!("eq"), json!(null)), "/criteria/0/value"),
        (eq("Tier", json!("eq"), json!(["x"])), "/criteria/0/value"),
        (
            eq("Tier", json!("eq"), json!({ "$ne": 1 })),
            "/criteria/0/value",
        ),
        (eq("Tier", json!("eq"), json!(1)), "/criteria/0/value"),
        (
            eq("Tier", json!("eq"), json!("toolong")),
            "/criteria/0/value",
        ),
        (eq("Qty", json!("eq"), json!("1")), "/criteria/0/value"),
    ] {
        assert_eq!(pointers(raw.clone()), vec![pointer.to_string()], "{raw}");
    }
    let many: Vec<Value> = (0..=MAX_CRITERIA)
        .map(|i| json!({ "field": "Tier", "op": "eq", "value": i.to_string() }))
        .collect();
    assert_eq!(pointers(Value::Array(many)), vec!["/criteria".to_string()]);
    let dup = json!([
        { "field": "Tier", "op": "eq", "value": "a" },
        { "field": "Tier__c", "op": "eq", "value": "b" },
    ]);
    assert_eq!(pointers(dup), vec!["/criteria/1/field".to_string()]);
    let extra = json!([{ "field": "Tier", "op": "eq", "value": "a", "sql": "1=1" }]);
    assert_eq!(pointers(extra), vec!["/criteria/0/sql".to_string()]);
}
