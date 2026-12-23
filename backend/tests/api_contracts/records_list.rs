//! The records list (T10c): TS route 16 (`GET /api/objects/:apiName/records`), the query features
//! whose shapes and codes exist on both targets, on the system object `Customer` (see `records`).
//! Expectations come from braviktools-back `RecordListQuerySchema`, `filter-operators`,
//! `records-cursor` and their unit tests. Rust-only (`records_rust`, ADR-0001 D31): visibility of
//! every row, the `filterLogic` tree (a TS feature flag, off in the baseline), every operator per
//! kind, hostile input, cursor stability under writes, the stricter parameter ranges.

use crate::adapter::{Adapter, Response};
use crate::groups::{admin_token, call};
use crate::records::{create, customer};
use reqwest::Method;
use serde_json::json;

const RECORDS: &str = "/api/objects/Customer/records";

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

async fn list(a: &Adapter, t: &str, pairs: &[(&str, &str)]) -> Response {
    let query: Vec<String> = pairs
        .iter()
        .map(|(k, v)| format!("{}={}", enc(k), enc(v)))
        .collect();
    call(
        a,
        Method::GET,
        &format!("{RECORDS}?{}", query.join("&")),
        t,
        None,
    )
    .await
}

fn names(res: &Response) -> Vec<String> {
    assert_eq!(res.status, 200, "{}", res.body);
    res.body["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|i| i["data"]["Name"].as_str().unwrap().to_string())
        .collect()
}

/// Three customers with a unique `notas` tag, created in order A, B, C (B has no email).
async fn tagged(a: &Adapter, t: &str) -> String {
    let tag = format!("tag{}", uuid::Uuid::now_v7().simple());
    for (name, email) in [
        ("A", Some("a@list.test")),
        ("B", None),
        ("C", Some("c@list.test")),
    ] {
        let mut data = json!({ "Name": name, "notas": tag });
        if let Some(email) = email {
            data["email"] = json!(email);
        }
        let made = create(a, t, data).await;
        assert_eq!(made.status, 201, "{}", made.body);
    }
    tag
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn the_cursor_envelope_pages_newest_first_and_the_legacy_envelope_counts() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    let (_, t) = customer(&a, &admin).await;
    let tag = tagged(&a, &t).await;
    let filter = ("filter[notas]", tag.as_str());

    let first = list(&a, &t, &[filter, ("limit", "2")]).await;
    assert_eq!(names(&first), ["C", "B"], "{}", first.body);
    assert_eq!(first.body["pageSize"], 2);
    let cursor = first.body["nextCursor"]
        .as_str()
        .expect("nextCursor")
        .to_string();
    let second = list(&a, &t, &[filter, ("limit", "2"), ("cursor", &cursor)]).await;
    assert_eq!(names(&second), ["A"], "{}", second.body);
    assert!(second.body["nextCursor"].is_null(), "{}", second.body);
    let first_item = &first.body["items"][0];
    for member in [
        "id",
        "objectId",
        "data",
        "createdAt",
        "updatedAt",
        "deletedAt",
        "ownerId",
        "lastModifiedBy",
    ] {
        assert!(first_item.get(member).is_some(), "{member}: {first_item}");
    }
    let asc = list(&a, &t, &[filter, ("sort", "created_at")]).await;
    assert_eq!(names(&asc), ["A", "B", "C"]);
    let total = list(&a, &t, &[filter, ("limit", "1"), ("total", "true")]).await;
    assert_eq!(total.body["total"], 3, "{}", total.body);

    let legacy = list(
        &a,
        &t,
        &[
            filter,
            ("legacy", "offset"),
            ("page", "2"),
            ("pageSize", "2"),
        ],
    )
    .await;
    assert_eq!(names(&legacy), ["A"], "{}", legacy.body);
    for (member, expected) in [
        ("total", json!(3)),
        ("page", json!(2)),
        ("pageSize", json!(2)),
    ] {
        assert_eq!(legacy.body[member], expected, "{}", legacy.body);
    }
    assert!(legacy.body.get("nextCursor").is_none(), "{}", legacy.body);
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn filters_search_and_projection_select_rows() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    let (_, t) = customer(&a, &admin).await;
    let tag = tagged(&a, &t).await;
    fn scoped<'a>(tag: &'a str, extra: (&'a str, &'a str)) -> Vec<(&'a str, &'a str)> {
        vec![("filter[notas]", tag), extra]
    }
    let sorted = |mut v: Vec<String>| {
        v.sort();
        v
    };
    for (extra, expected) in [
        (("filter[email]", "a@list.test"), vec!["A"]),
        (
            ("filter[email__in]", "a@list.test,c@list.test"),
            vec!["A", "C"],
        ),
        (("filter[email__like]", "%@LIST.test"), vec!["A", "C"]),
        (("filter[email__null]", "true"), vec!["B"]),
        (("filter[email__null]", "false"), vec!["A", "C"]),
        (("filter[Name__in]", "A,B"), vec!["A", "B"]),
        (("q", "list.test"), vec!["A", "C"]),
        (("q", "50%_none"), vec![]),
    ] {
        let res = list(&a, &t, &scoped(&tag, extra)).await;
        assert_eq!(sorted(names(&res)), expected, "{extra:?}");
    }
    let projected = list(
        &a,
        &t,
        &[
            ("filter[notas]", &tag),
            ("fields", "email"),
            ("filter[Name]", "A"),
        ],
    )
    .await;
    assert_eq!(
        projected.body["items"][0]["data"],
        json!({ "Name": "A", "email": "a@list.test" })
    );
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn bad_list_queries_get_the_stable_codes() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    let (_, t) = customer(&a, &admin).await;
    let cursor = {
        let tag = tagged(&a, &t).await;
        let page = list(&a, &t, &[("filter[notas]", &tag), ("limit", "1")]).await;
        page.body["nextCursor"]
            .as_str()
            .expect("nextCursor")
            .to_string()
    };
    type Case<'a> = (Vec<(&'a str, &'a str)>, u16, &'a str);
    let cases: Vec<Case> = vec![
        (
            vec![("filter[email__gt]", "a")],
            422,
            "INVALID_FILTER_OPERATOR_FOR_KIND",
        ),
        (
            vec![("filter[email__zz]", "a")],
            422,
            "INVALID_FILTER_OPERATOR",
        ),
        (vec![("filter[Nope]", "a")], 422, "INVALID_FILTER_KEY"),
        (
            vec![("filter[email__null]", "maybe")],
            422,
            "INVALID_FILTER_VALUE",
        ),
        (
            vec![("filter[email__like]", "")],
            422,
            "INVALID_FILTER_VALUE",
        ),
        (vec![("sort", "Nope")], 400, "INVALID_SORT_KEY"),
        (vec![("cursor", "!!!")], 400, "INVALID_CURSOR"),
        (
            vec![("cursor", &cursor), ("legacy", "offset")],
            400,
            "INVALID_QUERY",
        ),
        (
            vec![("cursor", &cursor), ("sort", "created_at")],
            400,
            "INVALID_QUERY",
        ),
        (vec![("q", "   ")], 400, "INVALID_QUERY"),
        (vec![("fields", "Nope")], 422, "INVALID_FIELD"),
    ];
    for (pairs, status, code) in cases {
        let res = list(&a, &t, &pairs).await;
        a.assert_error(&res, status, code);
    }
    let unindexed = list(&a, &t, &[("sort", "notas")]).await;
    a.assert_unindexed_cursor_sort(&unindexed);
    let anonymous = a.get(RECORDS).await;
    assert_eq!(anonymous.status, 401, "{}", anonymous.body);
}
