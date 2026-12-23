//! List route paging and sort (T10c, ADR-0001 D31): keyset cursor pages (also across NULLs and
//! mixed directions), sort rules and codes, forged cursors, the legacy offset envelope, parameter
//! validation and cursor stability under concurrent writes.

use super::list_filters::{Fx, fixture, names, qs};
use super::*;
use base64::Engine;

/// The names of the pages, in order, following `nextCursor` until it is null.
pub(crate) async fn walk(
    fx: &Fx,
    token: &str,
    extra: &[(&str, &str)],
    limit: usize,
) -> Vec<String> {
    let limit = limit.to_string();
    let mut out = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..50 {
        let mut pairs = extra.to_vec();
        pairs.push(("limit", &limit));
        if let Some(c) = &cursor {
            pairs.push(("cursor", c));
        }
        let res = fx.list(token, &qs(&pairs)).await;
        res.assert_status(200);
        for item in res.body["items"].as_array().unwrap() {
            out.push(item["data"]["Name"].as_str().unwrap().to_string());
        }
        match res.body["nextCursor"].as_str() {
            Some(next) => cursor = Some(next.to_string()),
            None => return out,
        }
    }
    panic!("the cursor never ended");
}

pub(crate) fn forged(sort: Value, values: Value) -> String {
    let doc = json!({ "v": 1, "kind": "records", "sort": sort, "values": values });
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(doc.to_string())
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn cursor_pages_cover_every_row_once_newest_first() {
    let fx = fixture().await;
    let newest_first = ["Epsilon", "Delta", "Gamma", "Beta", "Alpha"];
    for limit in [1, 2, 3, 5, 100] {
        assert_eq!(
            walk(&fx, &fx.actor, &[], limit).await,
            newest_first,
            "limit {limit}"
        );
    }
    let first = fx.list(&fx.actor, &qs(&[("limit", "2")])).await;
    first.assert_status(200);
    let keys: Vec<&String> = first.body.as_object().unwrap().keys().collect();
    assert_eq!(
        keys,
        ["items", "nextCursor", "pageSize"],
        "no total unless asked"
    );
    assert_eq!(first.body["pageSize"], 2);
    // `pageSize` is the alias of `limit`; `limit` wins.
    let alias = fx.list(&fx.actor, &qs(&[("pageSize", "3")])).await;
    assert_eq!(alias.body["items"].as_array().unwrap().len(), 3);
    let wins = fx
        .list(&fx.actor, &qs(&[("pageSize", "3"), ("limit", "1")]))
        .await;
    assert_eq!(wins.body["items"].as_array().unwrap().len(), 1);
    let total = fx
        .list(&fx.actor, &qs(&[("limit", "2"), ("total", "true")]))
        .await;
    assert_eq!(
        (
            total.body["total"].clone(),
            total.body["items"].as_array().unwrap().len()
        ),
        (json!(5), 2)
    );
    let last = fx.list(&fx.actor, &qs(&[("limit", "5")])).await;
    assert!(last.body["nextCursor"].is_null(), "{}", last.body);
    // Items have the record shape.
    let item = &first.body["items"][0];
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
        assert!(item.get(member).is_some(), "{member}: {item}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn sorts_by_builtins_and_indexed_fields_with_nulls_last_across_pages() {
    let fx = fixture().await;
    let cases: Vec<(&str, Vec<&str>)> = vec![
        (
            "created_at",
            vec!["Alpha", "Beta", "Gamma", "Delta", "Epsilon"],
        ),
        (
            "-createdAt",
            vec!["Epsilon", "Delta", "Gamma", "Beta", "Alpha"],
        ),
        (
            "updated_at",
            vec!["Alpha", "Beta", "Gamma", "Delta", "Epsilon"],
        ),
        ("Qty", vec!["Alpha", "Beta", "Gamma", "Epsilon", "Delta"]),
        (
            "-Qty__c",
            vec!["Epsilon", "Gamma", "Beta", "Alpha", "Delta"],
        ),
        (
            "Day,-Qty",
            vec!["Alpha", "Beta", "Epsilon", "Gamma", "Delta"],
        ),
        (
            "-Day,Qty",
            vec!["Gamma", "Epsilon", "Beta", "Alpha", "Delta"],
        ),
        (
            " -Qty , created_at ",
            vec!["Epsilon", "Gamma", "Beta", "Alpha", "Delta"],
        ),
    ];
    for (sort, expected) in cases {
        for limit in [1, 2, 5] {
            assert_eq!(
                walk(&fx, &fx.actor, &[("sort", sort)], limit).await,
                expected,
                "sort {sort} limit {limit}"
            );
        }
    }
    // Numbers sort as numbers (10 after 2.5), not as text.
    let res = fx
        .list(&fx.actor, &qs(&[("sort", "Qty"), ("filter[Qty__gt]", "0")]))
        .await;
    assert_eq!(res.body["items"][2]["data"]["Name"], "Gamma");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn sort_keys_are_checked_against_the_definitions() {
    let fx = fixture().await;
    // Not indexed: unstable as a cursor key, fine for the legacy offset mode.
    for sort in ["Tx", "-Pick", "Name", "Flag"] {
        let res = fx.list(&fx.actor, &qs(&[("sort", sort)])).await;
        res.assert_problem(422, "CURSOR_UNSTABLE_SORT");
        let legacy = fx
            .list(&fx.actor, &qs(&[("sort", sort), ("legacy", "offset")]))
            .await;
        assert_eq!(names(&legacy).len(), 5, "legacy {sort}");
    }
    for sort in [
        "Nope",
        "deleted_at",
        "-",
        "data->>'Tx'",
        "Qty;DROP TABLE x",
        "owner_id",
        "Qty,Nope",
    ] {
        fx.list(&fx.actor, &qs(&[("sort", sort)]))
            .await
            .assert_problem(400, "INVALID_SORT_KEY");
        fx.list(&fx.actor, &qs(&[("sort", sort), ("legacy", "offset")]))
            .await
            .assert_problem(400, "INVALID_SORT_KEY");
    }
    let six = qs(&[("sort", "created_at,updated_at,Qty,Day,id,-id")]);
    let res = fx.list(&fx.actor, &six).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(res.pointers(), ["/sort"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn forged_and_mismatched_cursors_are_400_never_a_server_error() {
    let fx = fixture().await;
    let page = fx.list(&fx.actor, &qs(&[("limit", "1")])).await;
    let cursor = page.body["nextCursor"].as_str().unwrap().to_string();
    // Another sort, or the legacy mode, with a real cursor.
    fx.list(&fx.actor, &qs(&[("cursor", &cursor), ("sort", "-Qty")]))
        .await
        .assert_problem(400, "INVALID_QUERY");
    let legacy = qs(&[("cursor", &cursor), ("legacy", "offset")]);
    fx.list(&fx.actor, &legacy)
        .await
        .assert_problem(400, "INVALID_QUERY");
    let default_sort =
        json!([{ "field": "created_at", "dir": "desc" }, { "field": "id", "dir": "desc" }]);
    let id = "01890a5d-ac96-774b-bcce-b302099a8057";
    let ts = "2999-01-01T00:00:00.000000Z";
    let shapes = vec![
        "!!!not base64".to_string(),
        "e30".to_string(),
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode("[1,2]"),
        forged(json!([]), json!([])),
        forged(default_sort.clone(), json!([ts])),
        forged(default_sort.clone(), json!([ts, id, "x"])),
        forged(default_sort.clone(), json!([1, id])),
        forged(default_sort.clone(), json!([null, id])),
        forged(default_sort.clone(), json!(["yesterday", id])),
        forged(
            default_sort.clone(),
            json!([ts, "'; DROP TABLE custom_object_records;--"]),
        ),
        forged(
            default_sort.clone(),
            json!([ts, "01890a5d-ac96-774b-bcce-b302099a805z"]),
        ),
        forged(
            default_sort.clone(),
            json!(["2024-05-01T10:00:00'; --", id]),
        ),
        forged(json!([{ "field": "id", "dir": "sideways" }]), json!([id])),
        "A".repeat(5000),
    ];
    for cursor in shapes {
        let res = fx.list(&fx.actor, &qs(&[("cursor", &cursor)])).await;
        res.assert_problem(400, "INVALID_CURSOR");
    }
    // A well-formed cursor of this sort with other values just pages from there: past the
    // newest row nothing is left.
    let far_future = forged(
        default_sort.clone(),
        json!(["1999-01-01T00:00:00.000000Z", id]),
    );
    assert!(names(&fx.list(&fx.actor, &qs(&[("cursor", &far_future)])).await).is_empty());
    let from_top = forged(default_sort, json!(["2999-01-01T00:00:00.000000Z", id]));
    assert_eq!(
        names(&fx.list(&fx.actor, &qs(&[("cursor", &from_top)])).await).len(),
        5
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn legacy_offset_envelope_is_items_total_page_page_size() {
    let fx = fixture().await;
    let page = |n: &str, size: &str| qs(&[("legacy", "offset"), ("page", n), ("pageSize", size)]);
    let second = fx.list(&fx.actor, &page("2", "2")).await;
    second.assert_status(200);
    let keys: Vec<&String> = second.body.as_object().unwrap().keys().collect();
    assert_eq!(keys, ["items", "page", "pageSize", "total"]);
    assert_eq!(
        (
            second.body["total"].clone(),
            second.body["page"].clone(),
            second.body["pageSize"].clone()
        ),
        (json!(5), json!(2), json!(2))
    );
    assert_eq!(
        names(&second),
        ["Beta", "Gamma"],
        "newest first: Epsilon Delta | Gamma Beta | Alpha"
    );
    assert_eq!(names(&fx.list(&fx.actor, &page("3", "2")).await), ["Alpha"]);
    let beyond = fx.list(&fx.actor, &page("9", "2")).await;
    assert_eq!(
        (names(&beyond).len(), beyond.body["total"].clone()),
        (0, json!(5))
    );
    // Defaults, filters count in the total, `limit` is the cursor parameter and is ignored here.
    let plain = fx
        .list(&fx.actor, &qs(&[("legacy", "offset"), ("limit", "1")]))
        .await;
    assert_eq!(
        (
            names(&plain).len(),
            plain.body["pageSize"].clone(),
            plain.body["page"].clone()
        ),
        (5, json!(20), json!(1))
    );
    let filtered = qs(&[
        ("legacy", "offset"),
        ("filter[Pick]", "red"),
        ("pageSize", "1"),
    ]);
    let res = fx.list(&fx.actor, &filtered).await;
    assert_eq!(
        (names(&res).len(), res.body["total"].clone()),
        (1, json!(2))
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn bad_paging_parameters_are_400_validation_errors_with_a_pointer() {
    let fx = fixture().await;
    let bad = [
        ("limit", "0"),
        ("limit", "101"),
        ("limit", "x"),
        ("limit", "1.5"),
        ("limit", "-1"),
        ("limit", ""),
        ("pageSize", "0"),
        ("pageSize", "101"),
        ("page", "0"),
        ("page", "1000000001"),
        ("page", "x"),
        ("legacy", "cursor"),
        ("legacy", ""),
    ];
    for (param, value) in bad {
        let res = fx.list(&fx.actor, &qs(&[(param, value)])).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [format!("/{param}")], "{param}={value}");
    }
    fx.list(&fx.actor, "?limit=1&limit=2")
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    // A value Zod would coerce away is not an error: unknown parameters and a non-boolean `total`.
    for ok in ["?unknown=1", "?total=maybe", "?limit=100", "?page=2"] {
        fx.list(&fx.actor, ok).await.assert_status(200);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn pages_stay_consistent_while_records_are_created_and_deleted() {
    let fx = fixture().await;
    for (sort, newer_rows_are_seen) in [("-created_at", false), ("created_at", true)] {
        let first = fx
            .list(&fx.actor, &qs(&[("limit", "2"), ("sort", sort)]))
            .await;
        let mut seen = names(&first);
        let cursor = first.body["nextCursor"].as_str().unwrap().to_string();
        // Between the pages: three rows are created and one not-yet-seen row is deleted.
        let late: Vec<String> = (0..3).map(|i| format!("Late{i}")).collect();
        for name in &late {
            id_of(&create(&fx.host, &fx.actor, &fx.obj, json!({ "Name": name })).await);
        }
        let victim = if sort == "created_at" {
            "Delta"
        } else {
            "Beta"
        };
        action(&fx.host, &fx.actor, &fx.obj, fx.id(victim), "delete")
            .await
            .assert_status(204);
        let mut next = Some(cursor);
        while let Some(cursor) = next {
            let res = fx
                .list(
                    &fx.actor,
                    &qs(&[("limit", "2"), ("sort", sort), ("cursor", &cursor)]),
                )
                .await;
            res.assert_status(200);
            seen.extend(
                res.body["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|i| i["data"]["Name"].as_str().unwrap().to_string()),
            );
            next = res.body["nextCursor"].as_str().map(str::to_string);
        }
        let mut unique = seen.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(
            unique.len(),
            seen.len(),
            "{sort}: a row came twice: {seen:?}"
        );
        assert!(
            !seen.contains(&victim.to_string()) || seen[..2].contains(&victim.to_string()),
            "{sort}: {seen:?}"
        );
        for original in ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"]
            .iter()
            .filter(|n| **n != victim)
        {
            assert!(
                seen.contains(&original.to_string()),
                "{sort}: {original} skipped: {seen:?}"
            );
        }
        let saw_late = late.iter().filter(|n| seen.contains(n)).count();
        assert_eq!(
            saw_late,
            if newer_rows_are_seen { 3 } else { 0 },
            "{sort}: {seen:?}"
        );
        // Bring the deleted row back and the late rows are cleaned for the next round.
        action(&fx.host, &fx.actor, &fx.obj, fx.id(victim), "restore")
            .await
            .assert_status(204);
        let all = fx
            .list(&fx.actor, &qs(&[("pageSize", "100"), ("legacy", "offset")]))
            .await;
        for item in all.body["items"].as_array().unwrap() {
            if item["data"]["Name"].as_str().unwrap().starts_with("Late") {
                let id = item["id"].as_str().unwrap();
                action(&fx.host, &fx.actor, &fx.obj, id, "delete")
                    .await
                    .assert_status(204);
            }
        }
    }
}

/// T25: a stored value that does not parse as its field's kind (hand-written or legacy data; the
/// API never writes one) sorts with the NULLs and matches no comparison, on every page, instead
/// of failing the list.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_stored_value_that_does_not_parse_sorts_last_and_never_fails_the_list() {
    let fx = fixture().await;
    let gamma: Uuid = fx.id("Gamma").to_string().parse().unwrap();
    sqlx::query(
        "UPDATE custom_object_records \
         SET data = data || '{\"Qty\": \"abc\", \"Day\": \"garbage\"}'::jsonb WHERE id = $1",
    )
    .bind(gamma)
    .execute(&sql().await)
    .await
    .unwrap();

    for (sort, head) in [
        ("Qty", ["Alpha", "Beta", "Epsilon"]),
        ("-Qty", ["Epsilon", "Beta", "Alpha"]),
    ] {
        let mut seen = Vec::new();
        for limit in [1, 2, 5] {
            let names = walk(&fx, &fx.actor, &[("sort", sort)], limit).await;
            assert_eq!(names[..3], head, "sort {sort} limit {limit}: {names:?}");
            let mut tail = names[3..].to_vec();
            tail.sort();
            assert_eq!(tail, ["Delta", "Gamma"], "sort {sort} limit {limit}");
            seen.push(names);
        }
        assert!(
            seen.windows(2).all(|w| w[0] == w[1]),
            "pages agree: {seen:?}"
        );
    }
    for sort in ["Day", "-Day"] {
        let names = walk(&fx, &fx.actor, &[("sort", sort)], 2).await;
        assert_eq!(names.len(), 5, "{sort}: {names:?}");
        let at = names.iter().position(|n| n == "Gamma").unwrap();
        assert!(at >= 3, "{sort}: Gamma sorts with the NULLs: {names:?}");
    }
    // Comparisons skip it; the count and the legacy envelope still answer.
    for (key, value) in [("filter[Qty__gt]", "0"), ("filter[Day__lt]", "2100-01-01")] {
        let res = fx.list(&fx.actor, &qs(&[(key, value)])).await;
        res.assert_status(200);
        let names: Vec<&str> = res.body["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["data"]["Name"].as_str().unwrap())
            .collect();
        assert!(!names.contains(&"Gamma"), "{key}: {names:?}");
    }
    let res = fx
        .list(&fx.actor, &qs(&[("sort", "Qty"), ("total", "true")]))
        .await;
    res.assert_status(200);
    assert_eq!(res.body["total"], 5, "{}", res.body);
    let res = fx
        .list(&fx.actor, &qs(&[("sort", "Qty"), ("legacy", "offset")]))
        .await;
    res.assert_status(200);
    assert_eq!(res.body["total"], 5, "{}", res.body);
}
