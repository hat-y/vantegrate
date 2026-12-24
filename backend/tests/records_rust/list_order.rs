//! Order of record lists (standard-record-header S9, S10, S11): Spanish text, numbers and dates,
//! picklists by their options, references by the name shown (never by a name the reader cannot
//! read), empty values last and cursor pages that neither repeat nor skip rows, with a search too
//! and without any field being indexed.

use super::list_filters::{Fx, qs};
use super::list_paging::{forged, walk};
use super::*;

struct Order {
    fx: Fx,
    /// Reads the records but not the referenced object.
    no_target: String,
    /// `Name` of a referenced record -> its id.
    targets: Vec<(String, String)>,
}

impl Order {
    fn target(&self, name: &str) -> &str {
        &self.targets.iter().find(|(n, _)| n == name).unwrap().1
    }

    /// The order by `sort`, checked to be the same walking cursor pages and offset pages.
    async fn names(&self, token: &str, sort: &str) -> Vec<String> {
        let by_cursor = walk(&self.fx, token, &[("sort", sort)], 2).await;
        let mut by_offset = Vec::new();
        for page in 1..10 {
            let page = page.to_string();
            let query = qs(&[
                ("sort", sort),
                ("legacy", "offset"),
                ("pageSize", "3"),
                ("page", &page),
            ]);
            let res = self.fx.list(token, &query).await;
            res.assert_status(200);
            by_offset.extend(
                res.body["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|i| i["data"]["Name"].as_str().unwrap().to_string()),
            );
        }
        assert_eq!(by_cursor, by_offset, "sort {sort}");
        by_cursor
    }
}

/// Records `r1`..`r8`, created in that order (ties and empties fall back to newest first).
/// `indexed`: whether the fields are indexed (no order needs it).
async fn fixture(indexed: bool) -> Order {
    let host = host("acme");
    let admin = admin(&host).await;
    let target = object(&host, &admin, &[]).await;
    let field = |name: &str, kind: &str, config: Value| json!({ "apiName": name, "label": name, "kind": kind, "config": config, "isIndexed": indexed });
    let options = json!({ "options": [
        "zulu", { "value": "alpha", "label": "Alfa" }, "mike"
    ] });
    let obj = object(
        &host,
        &admin,
        &[
            field("Tx", "text", json!({})),
            field("Amt", "number", json!({})),
            field("Day", "date", json!({ "format": "date" })),
            field("Pick", "picklist", options),
            field("Ref", "lookup", json!({ "objectApiName": stored(&target) })),
        ],
    )
    .await;
    let actor = new_user(&host, &admin).await;
    let no_target = new_user(&host, &admin).await;
    for res in [&resource(&obj), &resource(&target)] {
        grant_on(
            &host,
            &admin,
            &actor,
            res,
            &["read", "create", "edit", "delete"],
        )
        .await;
    }
    grant_on(
        &host,
        &admin,
        &no_target,
        &resource(&obj),
        &["read", "view_all"],
    )
    .await;

    let mut targets = Vec::new();
    for name in ["beta", "Álvaro", "alberto", "Zoe", "gone", "private"] {
        let id = id_of(&create(&host, &actor, &target, json!({ "Name": name })).await);
        targets.push((name.to_string(), id));
    }
    let mut out = Order {
        fx: Fx {
            host,
            actor,
            obj,
            ids: vec![],
        },
        no_target,
        targets,
    };
    let rows = [
        ("r1", "banana", json!(-5), "2024-03-01", "alpha", "Zoe"),
        ("r2", "Árbol", json!(10), "2023-12-31", "mike", "beta"),
        ("r3", "alce", json!(2.5), "2024-01-15", "zulu", "Álvaro"),
        ("r4", "Zorro", json!(-100), "2024-03-01", "alpha", "alberto"),
        ("r5", "", Value::Null, "", "", ""),
        ("r6", "ñu", json!(10), "2022-05-05", "zulu", "gone"),
        ("r7", "nube", json!(0), "2025-01-01", "mike", "private"),
        ("r8", "banana", json!(100), "2024-02-01", "zulu", "beta"),
    ];
    for (name, tx, amt, day, pick, reference) in rows {
        let mut data = json!({ "Name": name });
        if !tx.is_empty() {
            data["Tx"] = json!(tx);
            data["Day"] = json!(day);
            data["Pick"] = json!(pick);
            data["Ref"] = json!(out.target(reference));
            data["Amt"] = amt;
        }
        let id = id_of(&create(&out.fx.host, &out.fx.actor, &out.fx.obj, data).await);
        out.fx.ids.push((name.to_string(), id));
    }
    // After being referenced: one target is deleted, another becomes somebody else's.
    let gone = out.target("gone").to_string();
    action(&out.fx.host, &out.fx.actor, &target, &gone, "delete")
        .await
        .assert_status(204);
    sqlx::query("UPDATE custom_object_records SET owner_id = $2 WHERE id = $1")
        .bind(Uuid::parse_str(out.target("private")).unwrap())
        .bind(sub(&admin))
        .execute(&sql().await)
        .await
        .unwrap();
    out
}

/// Each kind of column in both directions over `r1`..`r8`: (`sort`, expected `Name`s).
const CASES: [(&str, &str); 8] = [
    // alce, Árbol, banana (newest first), nube, ñu, Zorro, empty.
    ("Tx", "r3 r2 r8 r1 r7 r6 r4 r5"),
    ("-Tx", "r4 r6 r7 r8 r1 r2 r3 r5"),
    ("Amt", "r4 r1 r7 r3 r6 r2 r8 r5"),
    ("-Amt", "r8 r6 r2 r3 r7 r1 r4 r5"),
    ("Day", "r6 r2 r3 r8 r4 r1 r7 r5"),
    ("-Day", "r7 r4 r1 r8 r3 r2 r6 r5"),
    // The order of the options: zulu, alpha, mike.
    ("Pick", "r8 r6 r3 r4 r1 r7 r2 r5"),
    ("-Pick", "r7 r2 r4 r1 r8 r6 r3 r5"),
];

fn split(order: &str) -> Vec<String> {
    order.split(' ').map(str::to_string).collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn text_numbers_dates_and_picklists_are_ordered_as_shown_with_empties_last() {
    let o = fixture(true).await;
    let actor = o.fx.actor.clone();
    let cases = CASES;
    for (sort, expected) in cases {
        assert_eq!(o.names(&actor, sort).await, split(expected), "sort {sort}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn references_are_ordered_by_the_name_shown_and_hidden_names_do_not_count() {
    let o = fixture(true).await;
    let actor = o.fx.actor.clone();
    // alberto, Álvaro, beta (newest first), Zoe; a deleted or private target and no target at all
    // have no name to show.
    assert_eq!(
        o.names(&actor, "Ref").await,
        split("r4 r3 r8 r2 r1 r7 r6 r5")
    );
    assert_eq!(
        o.names(&actor, "-Ref").await,
        split("r1 r8 r2 r3 r4 r7 r6 r5")
    );
    // Without `read` on the referenced object no name counts: only the tie break is left.
    let newest = split("r8 r7 r6 r5 r4 r3 r2 r1");
    for sort in ["Ref", "-Ref"] {
        assert_eq!(o.names(&o.no_target, sort).await, newest, "sort {sort}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_cursor_issued_before_names_and_option_ranks_is_an_invalid_cursor() {
    let o = fixture(true).await;
    let id = o.fx.id("r1").to_string();
    for (field, value) in [("Ref", o.target("beta")), ("Pick", "alpha")] {
        let old = forged(
            json!([{ "field": field, "dir": "asc" }, { "field": "id", "dir": "desc" }]),
            json!([value, id]),
        );
        o.fx.list(&o.fx.actor, &qs(&[("sort", field), ("cursor", &old)]))
            .await
            .assert_problem(400, "INVALID_CURSOR");
    }
    // A text cursor issued before keeps working.
    let old = forged(
        json!([{ "field": "Tx", "dir": "asc" }, { "field": "id", "dir": "desc" }]),
        json!(["banana", id]),
    );
    o.fx.list(&o.fx.actor, &qs(&[("sort", "Tx"), ("cursor", &old)]))
        .await
        .assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_search_is_ordered_by_any_column_over_cursor_pages() {
    let o = fixture(false).await;
    let actor = o.fx.actor.clone();
    // No text of this one holds the searched letter.
    create(&o.fx.host, &actor, &o.fx.obj, json!({ "Name": "x9" }))
        .await
        .assert_status(201);
    let mut cases = CASES.to_vec();
    cases.extend([
        ("Ref", "r4 r3 r8 r2 r1 r7 r6 r5"),
        ("-Ref", "r1 r8 r2 r3 r4 r7 r6 r5"),
        ("Name", "r1 r2 r3 r4 r5 r6 r7 r8"),
        ("-Name", "r8 r7 r6 r5 r4 r3 r2 r1"),
    ]);
    for (sort, expected) in cases {
        for limit in [1, 2, 3] {
            let got = walk(&o.fx, &actor, &[("q", "r"), ("sort", sort)], limit).await;
            assert_eq!(got, split(expected), "sort {sort} limit {limit}");
        }
    }
}

/// A cursor holds the value it pages after, so a long text is ordered by its beginning: further
/// pages still work and the rows that share it keep the newest-first tie break.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn long_texts_page_by_cursor() {
    let o = fixture(false).await;
    let actor = o.fx.actor.clone();
    let shared = "ñ".repeat(1500);
    for (name, tail) in [("l1", "b"), ("l2", "a"), ("l3", "c")] {
        let data = json!({ "Name": name, "Tx": format!("{shared}{tail}") });
        create(&o.fx.host, &actor, &o.fx.obj, data)
            .await
            .assert_status(201);
    }
    for limit in [1, 2] {
        let got = walk(&o.fx, &actor, &[("q", "ñññ"), ("sort", "Tx")], limit).await;
        assert_eq!(got, split("l3 l2 l1"), "limit {limit}");
    }
}

/// Three text keys, each long enough to fill a cursor on its own: they share it.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn several_long_texts_still_page_by_cursor() {
    let o = fixture(false).await;
    let actor = o.fx.actor.clone();
    let host = &o.fx.host;
    let admin = admin(host).await;
    let text = |name: &str| json!({ "apiName": name, "label": name, "kind": "text", "config": {} });
    let obj = object(host, &admin, &[text("A"), text("B"), text("C")]).await;
    grant_on(host, &admin, &actor, &resource(&obj), &["read", "create"]).await;
    let fx = Fx {
        host: host.clone(),
        actor: actor.clone(),
        obj,
        ids: vec![],
    };
    for filler in ["ñandú ", "🙂"] {
        let long = filler.repeat(600);
        let tag = base("cut");
        // Same beyond the cut (newest first), except the first letter of one.
        for (name, first) in [("l1", "a"), ("l2", "b"), ("l3", "b")] {
            let value = format!("{first}{long}");
            let data =
                json!({ "Name": format!("{name}{tag}"), "A": value, "B": value, "C": value });
            create(host, &actor, &fx.obj, data).await.assert_status(201);
        }
        let extra = [("q", tag.as_str()), ("sort", "A,B,C")];
        let got = walk(&fx, &actor, &extra, 1).await;
        let expected: Vec<String> = ["l1", "l3", "l2"].map(|n| format!("{n}{tag}")).to_vec();
        assert_eq!(got, expected, "{filler}");
    }
}
