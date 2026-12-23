use super::*;
use serde_json::json;

fn field(api: &str, kind: FieldKind, required: bool, default: Value, config: Value) -> RecordField {
    RecordField {
        is_standard: false,
        api_name: api.into(),
        kind,
        required,
        is_unique: false,
        is_indexed: false,
        default_value: default,
        config,
    }
}

fn fields() -> Vec<RecordField> {
    vec![
        field("Name__c", FieldKind::Text, true, Value::Null, json!({})),
        field(
            "Qty__c",
            FieldKind::Number,
            false,
            Value::Null,
            json!({ "min": 0 }),
        ),
        field("Level__c", FieldKind::Text, false, json!("L1"), json!({})),
    ]
}

fn map(v: Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap()
}

#[test]
fn payload_keys_strip_exactly_one_terminal_suffix() {
    assert_eq!(payload_key("Name"), "Name");
    assert_eq!(payload_key("Rating__c"), "Rating");
    assert_eq!(payload_key("a__c__c"), "a__c");
    assert_eq!(payload_key("a__cx"), "a__cx");
}

#[test]
fn create_applies_defaults_validates_and_drops_nulls() {
    let ok = prepare_create(&fields(), &map(json!({ "Name__c": "A", "Qty": null }))).unwrap();
    assert_eq!(Value::Object(ok), json!({ "Name": "A", "Level": "L1" }));
    let err = prepare_create(&fields(), &map(json!({ "Qty": -1 }))).unwrap_err();
    assert_eq!(err.code, "VALIDATION_ERROR");
    let mut pointers: Vec<&str> = err.issues.iter().map(|i| i.pointer.as_str()).collect();
    pointers.sort_unstable();
    assert_eq!(pointers, ["/data/Name", "/data/Qty"]);
}

#[test]
fn reserved_unknown_and_repeated_keys_are_refused_with_the_ts_codes() {
    for (data, code) in [
        (json!({ "ownerId": "x" }), "RESERVED_FIELD"),
        (json!({ "created_at": 1 }), "RESERVED_FIELD"),
        (json!({ "id__c": 1 }), "RESERVED_FIELD"),
        (json!({ "Nope": 1 }), "UNKNOWN_FIELD"),
        (json!({ "Qty": 1, "Qty__c": 2 }), "VALIDATION_ERROR"),
    ] {
        assert_eq!(
            prepare_create(&fields(), &map(data.clone()))
                .unwrap_err()
                .code,
            code,
            "{data}"
        );
        assert_eq!(
            prepare_patch(&fields(), &map(data.clone()))
                .unwrap_err()
                .code,
            code,
            "{data}"
        );
    }
}

#[test]
fn patch_rejects_an_empty_body_and_checks_only_the_named_fields() {
    assert_eq!(
        prepare_patch(&fields(), &Map::new()).unwrap_err().code,
        "EMPTY_PATCH"
    );
    // Name is required but absent from the patch: fine; clearing it is not.
    assert!(prepare_patch(&fields(), &map(json!({ "Qty": 2 }))).is_ok());
    assert_eq!(
        prepare_patch(&fields(), &map(json!({ "Name": null })))
            .unwrap_err()
            .code,
        "VALIDATION_ERROR"
    );
}

#[test]
fn apply_patch_reports_only_real_changes_and_removes_cleared_fields() {
    let current = map(json!({ "Name": "A", "Qty": 1 }));
    let (same, changed) = apply_patch(&current, &map(json!({ "Name": "A", "Level": null })));
    assert_eq!((same, changed), (current.clone(), vec![]));
    let (next, changed) = apply_patch(&current, &map(json!({ "Qty": null, "Level": "L2" })));
    assert_eq!(Value::Object(next), json!({ "Name": "A", "Level": "L2" }));
    assert_eq!(changed, ["Level", "Qty"]);
}

#[test]
fn projection_accepts_base_and_stored_names_and_always_adds_name() {
    let f = fields();
    assert_eq!(projection(&f, None).unwrap(), None);
    assert_eq!(projection(&f, Some("")).unwrap(), None);
    assert_eq!(
        projection(&f, Some("Qty__c, Qty ,Level")).unwrap(),
        Some(vec!["Qty".into(), "Level".into(), "Name".into()])
    );
    assert_eq!(
        projection(&f, Some("Name")).unwrap(),
        Some(vec!["Name".into()])
    );
    assert_eq!(
        projection(&f, Some("Nope")).unwrap_err().code,
        "INVALID_FIELD"
    );
    let many = (0..=MAX_PROJECTION_FIELDS)
        .map(|i| format!("F{i}"))
        .collect::<Vec<_>>()
        .join(",");
    assert_eq!(
        projection(&f, Some(&many)).unwrap_err().code,
        "INVALID_FIELDS_LIMIT"
    );
}
