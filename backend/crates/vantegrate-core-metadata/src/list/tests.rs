//! Unit tests of the list query rules (TS `parse-filter-params`, `filter-operators`,
//! `parse-filter-logic`, `filter-tree`, `records-cursor` test suites, adapted).

use serde_json::json;

use super::cursor::{self, SortField, SortSpec, SortTarget};
use super::filters::{FilterOp, FilterValue, Operand, coerce, is_iso_date, parse_filter_params};
use super::logic::{self, Logic, Node};
use super::{ListParams, query_pairs};
use crate::field_types::FieldKind;

fn pairs(q: &str) -> Vec<(String, String)> {
    query_pairs(q).unwrap()
}

fn params(q: &str) -> Result<ListParams, super::ListError> {
    ListParams::parse(&pairs(q))
}

#[test]
fn query_strings_decode_in_order_and_refuse_nul_and_bad_utf8() {
    let p = pairs("a=1&filter%5BName__in%5D=x%2Cy+z&a=2&flag");
    assert_eq!(p[1], ("filter[Name__in]".to_string(), "x,y z".to_string()));
    assert_eq!(p.len(), 4);
    assert_eq!(p[3], ("flag".to_string(), String::new()));
    for bad in ["q=%00", "q=%ff%fe", "%00=1"] {
        assert_eq!(query_pairs(bad).unwrap_err().code, "INVALID_QUERY", "{bad}");
    }
    // A lone `%` stays literal instead of failing.
    assert_eq!(pairs("q=100%")[0].1, "100%");
}

#[test]
fn parameters_default_and_fall_back_like_ts() {
    let p = params("").unwrap();
    assert_eq!(
        (p.limit, p.page_size, p.page, p.legacy, p.total),
        (20, 20, 1, false, false)
    );
    assert_eq!(p.sort, vec!["-created_at"]);
    // pageSize is the alias of limit; limit wins; legacy uses pageSize only.
    assert_eq!(params("pageSize=7").unwrap().limit, 7);
    let p = params("limit=5&pageSize=7").unwrap();
    assert_eq!((p.limit, p.page_size), (5, 7));
    assert!(params("total=true").unwrap().total && params("total=1").unwrap().total);
    assert!(!params("total=yes").unwrap().total && !params("total=false").unwrap().total);
    assert_eq!(params("q=%20%20abc%20").unwrap().q.as_deref(), Some("abc"));
    assert_eq!(
        params("sort=a,-b&sort=c").unwrap_err().code,
        "VALIDATION_ERROR"
    );
}

#[test]
fn bad_parameters_name_their_code_and_parameter() {
    for (q, param) in [
        ("limit=0", "limit"),
        ("limit=101", "limit"),
        ("limit=x", "limit"),
        ("limit=1.5", "limit"),
        ("limit=%2B5", "limit"),
        ("pageSize=0", "pageSize"),
        ("page=0", "page"),
        ("page=1000000001", "page"),
        ("legacy=cursor", "legacy"),
        ("limit=1&limit=2", "limit"),
        ("sort=a,b,c,d,e,f", "sort"),
    ] {
        let e = params(q).unwrap_err();
        assert_eq!(
            (e.code, e.param, e.unprocessable),
            ("VALIDATION_ERROR", Some(param), false),
            "{q}"
        );
    }
    for q in ["q=", "q=%20%20", &format!("q={}", "a".repeat(201))] {
        let e = params(q).unwrap_err();
        assert_eq!((e.code, e.unprocessable), ("INVALID_QUERY", false), "{q}");
    }
    assert!(params(&format!("q={}", "é".repeat(200))).is_ok());
    let e = params("cursor=aaa").map(|p| p.cursor).unwrap();
    assert_eq!(e.as_deref(), Some("aaa"));
    let many: String = (0..21).map(|i| format!("filter[F{i}]=1&")).collect();
    assert_eq!(params(&many).unwrap_err().code, "INVALID_QUERY");
}

#[test]
fn filter_keys_split_the_operator_like_the_ts_regex() {
    let cases = [
        ("filter[Status]=a", "Status", FilterOp::Eq),
        ("filter[Status__c]=a", "Status", FilterOp::Eq),
        ("filter[Amount__gt]=1", "Amount", FilterOp::Gt),
        ("filter[Amount__c__gt]=1", "Amount", FilterOp::Gt),
        ("filter[Amount__gte]=1", "Amount", FilterOp::Gte),
        ("filter[Name__in]=a,b", "Name", FilterOp::In),
        ("filter[Name__null]=true", "Name", FilterOp::Null),
        ("filter[Name__like]=a", "Name", FilterOp::Like),
        ("filter[Name__between]=1,2", "Name", FilterOp::Between),
    ];
    for (q, name, op) in cases {
        let f = &parse_filter_params(&pairs(q)).unwrap()[0];
        assert_eq!((f.field.as_str(), f.op), (name, op), "{q}");
    }
    // Not a filter: other parameters, empty brackets, no closing bracket.
    assert!(
        parse_filter_params(&pairs("sort=a&filter[]=1&filter[a=1&filtera]=1"))
            .unwrap()
            .is_empty()
    );
    let e = parse_filter_params(&pairs("filter[Name__zz]=1")).unwrap_err();
    assert_eq!((e.code, e.unprocessable), ("INVALID_FILTER_OPERATOR", true));
    // A name with a multibyte character never panics the splitter.
    for q in [
        "filter[é__gt]=1",
        "filter[__]=1",
        "filter[a__]=1",
        "filter[__a]=1",
        "filter[€€__in]=1",
    ] {
        let _ = parse_filter_params(&pairs(q));
    }
}

#[test]
fn every_kind_accepts_exactly_its_operators() {
    use FilterOp::*;
    let all = [Eq, Gt, Lt, Gte, Lte, In, Between, Like, Null];
    let ok = |kind: FieldKind| -> Vec<FilterOp> {
        all.into_iter().filter(|o| o.allowed_for(kind)).collect()
    };
    assert_eq!(ok(FieldKind::Text), [Eq, In, Like, Null]);
    for k in [FieldKind::Number, FieldKind::Date] {
        assert_eq!(ok(k), [Eq, Gt, Lt, Gte, Lte, In, Between, Null]);
    }
    for k in [
        FieldKind::Boolean,
        FieldKind::Picklist,
        FieldKind::Lookup,
        FieldKind::Image,
        FieldKind::Link,
    ] {
        assert_eq!(ok(k), [Eq, In, Null]);
    }
    let e = coerce(FieldKind::Boolean, Gt, "true").unwrap_err();
    assert_eq!(
        (e.code, e.unprocessable),
        ("INVALID_FILTER_OPERATOR_FOR_KIND", true)
    );
}

#[test]
fn values_are_typed_and_bad_ones_are_invalid_filter_value() {
    use FilterOp::*;
    let n = |s: &str| Operand::Number(s.into());
    assert_eq!(
        coerce(FieldKind::Number, Eq, " 12.5 ").unwrap(),
        FilterValue::One(n("12.5"))
    );
    assert_eq!(
        coerce(FieldKind::Number, In, "1, 2,,3").unwrap(),
        FilterValue::Many(vec![n("1"), n("2"), n("3")])
    );
    assert_eq!(
        coerce(FieldKind::Number, Between, "1,9").unwrap(),
        FilterValue::Range(n("1"), n("9"))
    );
    assert_eq!(
        coerce(FieldKind::Boolean, Eq, "true").unwrap(),
        FilterValue::One(Operand::Bool(true))
    );
    assert_eq!(
        coerce(FieldKind::Text, Like, "a_b%").unwrap(),
        FilterValue::Pattern("a_b%".into())
    );
    assert_eq!(
        coerce(FieldKind::Text, Null, "false").unwrap(),
        FilterValue::IsNull(false)
    );
    assert_eq!(
        coerce(FieldKind::Picklist, Eq, "").unwrap(),
        FilterValue::One(Operand::Text(String::new()))
    );
    let bad = [
        (FieldKind::Number, Eq, ""),
        (FieldKind::Number, Eq, "abc"),
        (FieldKind::Number, Gt, "NaN"),
        (FieldKind::Number, Gt, "inf"),
        (FieldKind::Number, Gt, "1e999"),
        (FieldKind::Number, In, " , "),
        (FieldKind::Number, Between, "1"),
        (FieldKind::Number, Between, "1,2,3"),
        (FieldKind::Boolean, Eq, "TRUE"),
        (FieldKind::Boolean, In, "true,maybe"),
        (FieldKind::Date, Eq, "yesterday"),
        (FieldKind::Date, Lt, "2024-13-01"),
        (FieldKind::Text, Like, ""),
        (FieldKind::Text, Null, "yes"),
        (FieldKind::Text, In, ""),
    ];
    for (kind, op, raw) in bad {
        let e = coerce(kind, op, raw).unwrap_err();
        assert_eq!(
            (e.code, e.unprocessable),
            ("INVALID_FILTER_VALUE", true),
            "{kind:?} {op:?} {raw:?}"
        );
    }
    let many = vec!["x"; 101].join(",");
    assert_eq!(
        coerce(FieldKind::Text, In, &many).unwrap_err().code,
        "INVALID_FILTER_VALUE"
    );
    assert_eq!(
        coerce(FieldKind::Text, Like, &"a".repeat(201))
            .unwrap_err()
            .code,
        "INVALID_FILTER_VALUE"
    );
}

#[test]
fn iso_dates_are_real_dates_postgres_accepts() {
    for ok in [
        "2024-02-29",
        "2024-05-01T10:00:00",
        "2024-05-01T10:00:00Z",
        "2024-05-01T10:00:00.123456+02:00",
        "0001-01-01",
        "2024-05-01T23:59:59-15:00",
    ] {
        assert!(is_iso_date(ok), "{ok}");
    }
    for bad in [
        "",
        "2024-02-30",
        "2023-02-29",
        "2024-13-01",
        "2024-00-10",
        "0000-01-01",
        "2024-5-1",
        "2024-05-01 10:00:00",
        "2024-05-01T24:00:00",
        "2024-05-01T10:60:00",
        "2024-05-01T10:00:60",
        "2024-05-01T10:00",
        "2024-05-01T10:00:00.",
        "2024-05-01T10:00:00+16:00",
        "2024-05-01T10:00:00+0200",
        "2024-05-01Tx",
        "２０２４-05-01",
        "2024-05-01'; DROP TABLE x;--",
    ] {
        assert!(!is_iso_date(bad), "{bad}");
    }
}

fn leaf(n: usize) -> Node {
    Node::Leaf(n)
}

#[test]
fn filter_logic_parses_the_ts_grammar() {
    assert_eq!(
        logic::parse("AND(1,2)").unwrap(),
        Node::Group(Logic::And, vec![leaf(1), leaf(2)])
    );
    let tree = logic::parse(" or ( 1 , and(2,3) ) ").unwrap();
    assert_eq!(
        tree,
        Node::Group(
            Logic::Or,
            vec![leaf(1), Node::Group(Logic::And, vec![leaf(2), leaf(3)])]
        )
    );
    assert_eq!(
        logic::parse("AND(1)").unwrap(),
        Node::Group(Logic::And, vec![leaf(1)])
    );
}

#[test]
fn filter_logic_errors_carry_the_ts_codes() {
    let cases = [
        ("", "MALFORMED"),
        ("   ", "MALFORMED"),
        ("XOR(1,2)", "UNKNOWN_LOGIC"),
        ("(1,2)", "UNKNOWN_LOGIC"),
        ("AND 1,2", "MALFORMED"),
        ("AND(1 2)", "MALFORMED"),
        ("AND(1,2", "MALFORMED"),
        ("AND(", "MALFORMED"),
        ("AND(1,2) x", "TRAILING"),
        ("AND(1,2))", "TRAILING"),
        ("AND()", "EMPTY_GROUP"),
        ("AND(x)", "UNKNOWN_LOGIC"),
        ("AND(,1)", "BAD_LEAF"),
        ("AND(-1)", "BAD_LEAF"),
        ("AND(0)", "BAD_LEAF"),
        ("AND(01)", "BAD_LEAF"),
        ("AND(1,OR(2,AND(3)))", "MAX_DEPTH"),
        ("AND(é)", "BAD_LEAF"),
    ];
    for (src, code) in cases {
        let e = logic::parse(src).unwrap_err();
        assert_eq!((e.code, e.unprocessable), (code, true), "{src:?}");
        assert!(e.message.starts_with(&format!("{code}: ")), "{}", e.message);
    }
}

#[test]
fn filter_logic_must_cite_every_filter_exactly_once() {
    assert_eq!(
        logic::tree(None, 0).unwrap(),
        Node::Group(Logic::And, vec![])
    );
    assert_eq!(
        logic::tree(None, 2).unwrap(),
        Node::Group(Logic::And, vec![leaf(1), leaf(2)])
    );
    assert!(logic::tree(Some("OR(1,AND(2,3))"), 3).is_ok());
    for (src, n, code) in [
        ("AND(1)", 2, "UNCITED_LEAF"),
        ("AND(1,3)", 2, "OUT_OF_RANGE"),
        ("AND(1,1)", 1, "DUPLICATE_LEAF"),
        ("AND(1)", 0, "OUT_OF_RANGE"),
        ("AND(99999999999999999999999)", 1, "OUT_OF_RANGE"),
    ] {
        assert_eq!(
            logic::tree(Some(src), n).unwrap_err().code,
            code,
            "{src} {n}"
        );
    }
}

fn fields() -> Vec<SortField> {
    let f = |name: &str, kind, is_indexed| SortField {
        name: name.into(),
        kind,
        is_indexed,
    };
    vec![
        f("Name", FieldKind::Text, false),
        f("Rating", FieldKind::Number, true),
    ]
}

fn raw(keys: &[&str]) -> Vec<String> {
    keys.iter().map(|k| k.to_string()).collect()
}

#[test]
fn sort_resolves_builtins_and_indexed_fields_and_appends_the_id_tiebreaker() {
    let s = cursor::resolve_sort(
        &raw(&["-createdAt", "Rating__c", "updated_at"]),
        &fields(),
        true,
    )
    .unwrap();
    let shape: Vec<(&str, bool)> = s.iter().map(|s| (s.target.name(), s.desc)).collect();
    assert_eq!(
        shape,
        [
            ("created_at", true),
            ("Rating", false),
            ("updated_at", false),
            ("id", true)
        ]
    );
    let s = cursor::resolve_sort(&raw(&["name"]), &fields(), false);
    assert_eq!(s.unwrap_err().code, "INVALID_SORT_KEY");
    // Last key already id: no second tiebreaker.
    let s = cursor::resolve_sort(&raw(&["id"]), &fields(), true).unwrap();
    assert_eq!(s.len(), 1);
    // Legacy mode sorts by any active field.
    assert!(cursor::resolve_sort(&raw(&["Name"]), &fields(), false).is_ok());
    let e = cursor::resolve_sort(&raw(&["Name"]), &fields(), true).unwrap_err();
    assert_eq!((e.code, e.unprocessable), ("CURSOR_UNSTABLE_SORT", true));
    // Unknown wins over unstable, whatever the order.
    let e = cursor::resolve_sort(&raw(&["Name", "Nope"]), &fields(), true).unwrap_err();
    assert_eq!((e.code, e.unprocessable), ("INVALID_SORT_KEY", false));
    for hostile in [
        "deleted_at",
        "-",
        "data->>'x'",
        "Rating; DROP TABLE x",
        "Rating--",
    ] {
        let e = cursor::resolve_sort(&raw(&[hostile]), &fields(), true).unwrap_err();
        assert_eq!(e.code, "INVALID_SORT_KEY", "{hostile}");
    }
}

fn spec(target: SortTarget, desc: bool) -> SortSpec {
    SortSpec { target, desc }
}

#[test]
fn cursors_round_trip_and_reject_everything_else() {
    let sort = vec![
        spec(
            SortTarget::Field {
                name: "Rating".into(),
                kind: FieldKind::Number,
            },
            true,
        ),
        spec(SortTarget::Id, true),
    ];
    let id = "01890a5d-ac96-774b-bcce-b302099a8057".to_string();
    let values = vec![Some("4.5".to_string()), Some(id)];
    let encoded = cursor::encode(&sort, &values);
    assert!(!encoded.contains('=') && !encoded.contains('+') && !encoded.contains('/'));
    let back = cursor::decode(&encoded).unwrap();
    assert_eq!(
        (back.values.clone(), back.matches(&sort)),
        (values.clone(), true)
    );
    assert!(!back.matches(&[spec(SortTarget::Created, true), spec(SortTarget::Id, true)]));
    assert!(cursor::validate_values(&sort, &values).is_ok());
    assert!(cursor::decode(&format!("{encoded}==")).is_ok());
    // NULL is only for nullable keys.
    assert!(cursor::validate_values(&sort, &[None, values[1].clone()]).is_ok());
    assert!(cursor::validate_values(&sort, &[values[0].clone(), None]).is_err());

    let b64 = |v: serde_json::Value| {
        use base64::Engine;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(v.to_string())
    };
    let ok_sort = json!([{ "field": "id", "dir": "desc" }]);
    for bad in [
        "".to_string(),
        "!!!".to_string(),
        b64(json!("x")),
        b64(json!({})),
        b64(json!({ "v": 2, "kind": "records", "sort": ok_sort, "values": ["x"] })),
        b64(json!({ "v": 1, "kind": "other", "sort": ok_sort, "values": ["x"] })),
        b64(json!({ "v": 1, "kind": "records", "sort": [], "values": [] })),
        b64(
            json!({ "v": 1, "kind": "records", "sort": [{ "field": "id", "dir": "up" }], "values": ["x"] }),
        ),
        b64(
            json!({ "v": 1, "kind": "records", "sort": [{ "field": "", "dir": "asc" }], "values": ["x"] }),
        ),
        b64(json!({ "v": 1, "kind": "records", "sort": ok_sort, "values": [] })),
        b64(json!({ "v": 1, "kind": "records", "sort": ok_sort, "values": [1] })),
    ] {
        assert_eq!(
            cursor::decode(&bad).unwrap_err().code,
            "INVALID_CURSOR",
            "{bad}"
        );
    }
}

#[test]
fn cursor_values_must_have_the_type_of_their_sort_key() {
    let ts = vec![spec(SortTarget::Created, false)];
    let id = vec![spec(SortTarget::Id, false)];
    let num = vec![spec(
        SortTarget::Field {
            name: "N".into(),
            kind: FieldKind::Number,
        },
        false,
    )];
    let boolean = vec![spec(
        SortTarget::Field {
            name: "B".into(),
            kind: FieldKind::Boolean,
        },
        false,
    )];
    let text = vec![spec(
        SortTarget::Field {
            name: "T".into(),
            kind: FieldKind::Text,
        },
        false,
    )];
    let one = |v: &str| vec![Some(v.to_string())];
    assert!(cursor::validate_values(&ts, &one("2024-05-01T10:00:00.123456Z")).is_ok());
    assert!(cursor::validate_values(&num, &one("-12.50")).is_ok());
    assert!(cursor::validate_values(&boolean, &one("false")).is_ok());
    assert!(cursor::validate_values(&text, &one("anything ' ; --")).is_ok());
    assert!(cursor::validate_values(&id, &one("01890a5d-ac96-774b-bcce-b302099a8057")).is_ok());
    for (sort, v) in [
        (&ts, "tomorrow"),
        (&ts, "2024-05-01"),
        (&ts, "2024-05-01T10:00:00'; --"),
        (&num, "abc"),
        (&num, "NaN"),
        (&num, "1e999"),
        (&boolean, "t"),
        (&boolean, "TRUE"),
        (&id, "not-a-uuid"),
        (&id, "1; DROP TABLE x"),
        (&text, "a\0b"),
    ] {
        assert!(cursor::validate_values(sort, &one(v)).is_err(), "{v}");
    }
    assert!(cursor::validate_values(&text, &one(&"x".repeat(2001))).is_err());
}

#[test]
fn deleted_is_a_strict_boolean_that_defaults_to_the_live_list() {
    assert!(!params("").unwrap().deleted);
    assert!(!params("deleted=false").unwrap().deleted);
    assert!(params("deleted=true").unwrap().deleted);
    assert!(params("deleted=1").unwrap().deleted);
    let bad = params("deleted=maybe").unwrap_err();
    assert_eq!(bad.code, "VALIDATION_ERROR");
    assert_eq!(bad.param, Some("deleted"));
}
