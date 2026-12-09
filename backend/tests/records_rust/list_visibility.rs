//! The list route under record visibility (T10c, S24, ADR-0001 D30/D31): a user never sees, counts
//! or pages into rows the predicate hides; also the capability gate, deleted rows, Order and
//! cross-tenant isolation.

use super::list_filters::{enc, names, qs};
use super::sharing::{rule, rule_body, rule_id, tier_field};
use super::visibility::{ALL, actor, role, set_owd};
use super::*;

struct World {
    host: String,
    admin: String,
    obj: Value,
    rep: String,
    rep2: String,
    mgr: String,
    boss: String,
    stranger: String,
    stranger_id: Uuid,
    rep_records: Vec<String>,
}

async fn page(w: &World, token: &str, query: &str) -> Res {
    let path = format!("{}{query}", records(&w.obj));
    call(Method::GET, &w.host, &path, Some(token), None).await
}

fn named(prefix: &str, n: usize) -> Vec<String> {
    (0..n).map(|i| format!("{prefix}-{i}")).collect()
}

/// boss > mgr > rep, rep2 (same role as rep); a user without a role. Records (Private OWD):
/// rep 3 (+ one deleted), rep2 2, mgr 2, stranger 2, all with `Tier = "std"`.
async fn world() -> World {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[tier_field()]).await;
    let p = base("lv");
    let (boss_r, mgr_r, rep_r) = (format!("{p}b"), format!("{p}m"), format!("{p}r"));
    role(&host, &admin, &boss_r, None).await;
    role(&host, &admin, &mgr_r, Some(&boss_r)).await;
    role(&host, &admin, &rep_r, Some(&mgr_r)).await;
    let (rep, _) = actor(&host, &admin, &obj, Some(&rep_r), &ALL).await;
    let (rep2, _) = actor(&host, &admin, &obj, Some(&rep_r), &ALL).await;
    let (mgr, _) = actor(&host, &admin, &obj, Some(&mgr_r), &ALL).await;
    let (boss, _) = actor(&host, &admin, &obj, Some(&boss_r), &ALL).await;
    let (stranger, stranger_id) = actor(&host, &admin, &obj, None, &ALL).await;
    let mut rep_records = Vec::new();
    for (who, prefix, n) in [
        (&rep, "rep", 3),
        (&rep2, "rep2", 2),
        (&mgr, "mgr", 2),
        (&stranger, "str", 2),
    ] {
        for name in named(prefix, n) {
            let id = id_of(&create(&host, who, &obj, json!({ "Name": name, "Tier": "std" })).await);
            if prefix == "rep" {
                rep_records.push(id);
            }
        }
    }
    let gone = id_of(
        &create(
            &host,
            &rep,
            &obj,
            json!({ "Name": "rep-gone", "Tier": "std" }),
        )
        .await,
    );
    action(&host, &rep, &obj, &gone, "delete")
        .await
        .assert_status(204);
    World {
        host,
        admin,
        obj,
        rep,
        rep2,
        mgr,
        boss,
        stranger,
        stranger_id,
        rep_records,
    }
}

/// What `who` may see: the three ways of listing agree on it, and nothing else shows up.
async fn assert_sees(w: &World, who: &str, label: &str, expected: &[String]) {
    let mut expected = expected.to_vec();
    expected.sort();
    let legacy = page(w, who, &qs(&[("legacy", "offset"), ("pageSize", "100")])).await;
    assert_eq!(names(&legacy), expected, "{label}: legacy");
    assert_eq!(
        legacy.body["total"],
        expected.len(),
        "{label}: legacy total"
    );
    let cursor = page(w, who, &qs(&[("limit", "100"), ("total", "true")])).await;
    assert_eq!(names(&cursor), expected, "{label}: cursor");
    assert_eq!(
        cursor.body["total"],
        expected.len(),
        "{label}: cursor total"
    );
    for limit in ["1", "2"] {
        let mut seen = Vec::new();
        let mut next: Option<String> = None;
        loop {
            let mut pairs = vec![("limit", limit), ("total", "true")];
            if let Some(c) = &next {
                pairs.push(("cursor", c));
            }
            let res = page(w, who, &qs(&pairs)).await;
            res.assert_status(200);
            assert_eq!(
                res.body["total"],
                expected.len(),
                "{label}: total on a later page"
            );
            seen.extend(names(&res));
            match res.body["nextCursor"].as_str() {
                Some(c) => next = Some(c.to_string()),
                None => break,
            }
        }
        seen.sort();
        assert_eq!(seen, expected, "{label}: pages of {limit}");
    }
    // Filters, a tree, search and sort cannot reach what the predicate hides.
    let like = page(
        w,
        who,
        &qs(&[
            ("filter[Name__like]", "%"),
            ("filter[Tier]", "std"),
            ("filterLogic", "OR(1,2)"),
        ]),
    )
    .await;
    assert_eq!(names(&like), expected, "{label}: filter tree");
    let all_text = page(
        w,
        who,
        &qs(&[("q", "-"), ("sort", "-created_at"), ("limit", "100")]),
    )
    .await;
    assert_eq!(names(&all_text), expected, "{label}: search");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_listing_shows_exactly_what_the_visibility_predicate_allows() {
    let w = world().await;
    let (rep, rep2, mgr, strg) = (
        named("rep", 3),
        named("rep2", 2),
        named("mgr", 2),
        named("str", 2),
    );
    assert_sees(&w, &w.rep, "rep owns its rows only", &rep).await;
    assert_sees(&w, &w.rep2, "same role grants nothing", &rep2).await;
    assert_sees(&w, &w.stranger, "a user without a role", &strg).await;
    let below_mgr: Vec<String> = [rep.clone(), rep2.clone(), mgr.clone()].concat();
    assert_sees(
        &w,
        &w.mgr,
        "a manager sees its own and the subordinates'",
        &below_mgr,
    )
    .await;
    assert_sees(&w, &w.boss, "the boss sees everyone below", &below_mgr).await;
    // A hidden row cannot be found by asking for it.
    for hidden in ["rep-0", "mgr-1"] {
        let q = qs(&[("q", hidden)]);
        assert!(
            names(&page(&w, &w.stranger, &q).await).is_empty(),
            "search {hidden}"
        );
        let q = qs(&[("filter[Name]", hidden)]);
        assert!(
            names(&page(&w, &w.stranger, &q).await).is_empty(),
            "filter {hidden}"
        );
    }
    // `view_all` reads every live row (the deleted one never).
    let viewer = new_user(&w.host, &w.admin).await;
    grant_on(
        &w.host,
        &w.admin,
        &viewer,
        &resource(&w.obj),
        &["read", "view_all"],
    )
    .await;
    let everyone: Vec<String> = [rep.clone(), rep2, mgr, strg.clone()].concat();
    assert_sees(&w, &viewer, "view_all", &everyone).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn shares_rules_and_the_org_wide_default_widen_the_list_the_same_way_as_a_read() {
    let w = world().await;
    let strg = named("str", 2);
    // A manual share of one rep row, then a rule on the tier.
    let share = json!({ "userId": w.stranger_id.to_string(), "accessLevel": "read" });
    let path = format!("{}/{}/shares", records(&w.obj), w.rep_records[0]);
    call(Method::POST, &w.host, &path, Some(&w.rep), Some(share))
        .await
        .assert_status(201);
    let mut with_share = strg.clone();
    with_share.push("rep-0".into());
    assert_sees(&w, &w.stranger, "after a manual share", &with_share).await;
    // Revoking takes it back from the listing at once.
    let del = format!("{path}/{}", w.stranger_id);
    call(Method::DELETE, &w.host, &del, Some(&w.rep), None)
        .await
        .assert_status(204);
    assert_sees(&w, &w.stranger, "after revoking", &strg).await;
    // A rule for the stranger on Tier = std shares every row of that tier (nobody else gains).
    let body = rule_body(json!("std"), "user", &w.stranger_id.to_string(), "read");
    let rid = rule_id(&rule(&w.host, &w.admin, &w.obj, body).await);
    let all: Vec<String> = [
        named("rep", 3),
        named("rep2", 2),
        named("mgr", 2),
        strg.clone(),
    ]
    .concat();
    assert_sees(&w, &w.stranger, "a rule on the tier", &all).await;
    assert_sees(
        &w,
        &w.rep,
        "the rule does not widen others",
        &named("rep", 3),
    )
    .await;
    let off = format!("/api/v1/objects/{}/sharing-rules/{rid}", stored(&w.obj));
    call(
        Method::PUT,
        &w.host,
        &off,
        Some(&w.admin),
        Some(json!({ "active": false })),
    )
    .await
    .assert_status(200);
    assert_sees(&w, &w.stranger, "after deactivating the rule", &strg).await;
    // OWD: public_read lists everything for everybody, private brings the filter back.
    set_owd(&w.host, &w.admin, &w.obj, "public_read").await;
    assert_sees(&w, &w.stranger, "public_read", &all).await;
    set_owd(&w.host, &w.admin, &w.obj, "private").await;
    assert_sees(&w, &w.stranger, "private again", &strg).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn listing_needs_the_read_capability_and_an_active_object() {
    let w = world().await;
    let nobody = new_user(&w.host, &w.admin).await;
    page(&w, &nobody, "").await.assert_problem(403, "FORBIDDEN");
    let create_only = new_user(&w.host, &w.admin).await;
    grant_on(
        &w.host,
        &w.admin,
        &create_only,
        &resource(&w.obj),
        &["create", "edit", "delete"],
    )
    .await;
    let res = page(&w, &create_only, "").await;
    res.assert_problem(403, "FORBIDDEN");
    assert!(
        res.body["detail"]
            .as_str()
            .unwrap()
            .contains(&format!("{}:read", resource(&w.obj)))
    );
    // `setup:manage` is not a record capability (a set that gains it after the object was created
    // has no grant on it, T29).
    let late = new_user(&w.host, &w.admin).await;
    grant(&w.host, &w.admin, &late, &["setup:manage".to_string()]).await;
    page(&w, &late, "").await.assert_problem(403, "FORBIDDEN");
    let anonymous = call(Method::GET, &w.host, &records(&w.obj), None, None).await;
    assert_eq!(anonymous.status.as_u16(), 401);
    let missing = call(
        Method::GET,
        &w.host,
        "/api/v1/objects/Nope__c/records",
        Some(&w.rep),
        None,
    )
    .await;
    missing.assert_problem(404, "OBJECT_NOT_FOUND");
    let (reader, _) = actor(&w.host, &w.admin, &w.obj, None, &ALL).await;
    grant_on(&w.host, &w.admin, &reader, "orders", &["read"]).await;
    let order = call(
        Method::GET,
        &w.host,
        "/api/v1/objects/Order/records",
        Some(&reader),
        None,
    )
    .await;
    // Order records list like any object (T57: the T12 bridge refusal is gone); this reader owns
    // none and has no `view_all`, so it sees none of the Order rows other suites wrote.
    order.assert_status(200);
    assert_eq!(order.body["items"], json!([]));
    // Errors in the query are answered before the object is looked up (TS order).
    let bad = call(
        Method::GET,
        &w.host,
        "/api/v1/objects/Nope__c/records?limit=0",
        Some(&w.rep),
        None,
    )
    .await;
    bad.assert_problem(400, "VALIDATION_ERROR");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_tenant_lists_only_its_own_rows_even_for_the_same_api_name() {
    let w = world().await;
    let globex = host("globex");
    let globex_admin = admin(&globex).await;
    // The same api name in the other tenant, with a row only that tenant has.
    let api = stored(&w.obj);
    let body =
        json!({ "apiName": api.trim_end_matches("__c"), "label": "Twin", "pluralLabel": "Twins" });
    let path = format!("{ADMIN_PATH}/objects");
    let made = call(
        Method::POST,
        &globex,
        &path,
        Some(&globex_admin),
        Some(body),
    )
    .await;
    made.assert_status(201);
    let twin = made.body;
    let (g_user, _) = actor(&globex, &globex_admin, &twin, None, &ALL).await;
    id_of(&create(&globex, &g_user, &twin, json!({ "Name": "globex-secret" })).await);
    let theirs = call(
        Method::GET,
        &globex,
        &format!("{}?limit=100", records(&twin)),
        Some(&g_user),
        None,
    )
    .await;
    assert_eq!(names(&theirs), ["globex-secret"]);
    let ours = page(&w, &w.boss, &format!("?limit=100&q={}", enc("globex"))).await;
    assert!(names(&ours).is_empty());
    assert_eq!(names(&page(&w, &w.boss, "?limit=100").await).len(), 7);
    // A token of one tenant means nothing on the other host.
    let crossed = call(Method::GET, &globex, &records(&twin), Some(&w.boss), None).await;
    assert!(
        matches!(crossed.status.as_u16(), 401 | 403 | 404),
        "{}",
        crossed.body
    );
    let crossed = call(Method::GET, &w.host, &records(&w.obj), Some(&g_user), None).await;
    assert!(
        matches!(crossed.status.as_u16(), 401 | 403 | 404),
        "{}",
        crossed.body
    );
}
