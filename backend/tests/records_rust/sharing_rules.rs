//! Sharing rules (T9d, ADR-0001 D30, TS routes 23-26): criteria evaluated inside the visibility
//! query, user/role/role-and-subordinates targets, the `setup:manage` gate, ids scoped to the
//! object and the tenant, and criteria that try to inject SQL (a 400 or a literal match, never SQL).

use super::sharing::{criteria, rule, rule_body, rule_id, rules, tier_field};
use super::visibility::{ALL, actor, role};
use super::*;

async fn tiered(host: &str, admin: &str) -> Value {
    object(host, admin, &[tier_field()]).await
}

async fn record_with(host: &str, t: &str, obj: &Value, tier: &str) -> String {
    id_of(&create(host, t, obj, json!({ "Name": "T", "Tier": tier })).await)
}

async fn status_of(host: &str, t: &str, obj: &Value, id: &str) -> u16 {
    get(host, t, obj, id).await.status.as_u16()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_rule_shares_matching_records_with_its_target_and_only_while_active() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = tiered(&host, &admin).await;
    let (owner, _) = actor(&host, &admin, &obj, None, &ALL).await;
    let (target, target_id) = actor(&host, &admin, &obj, None, &ALL).await;
    let (bystander, _) = actor(&host, &admin, &obj, None, &ALL).await;
    let vip = record_with(&host, &owner, &obj, "VIP").await;
    let std = record_with(&host, &owner, &obj, "STD").await;

    let made = rule(
        &host,
        &admin,
        &obj,
        rule_body(json!("VIP"), "user", &target_id.to_string(), "read"),
    )
    .await;
    let rid = rule_id(&made);
    let r = &made.body["rule"];
    assert_eq!(r["name"], "R");
    assert_eq!(r["criteria"], criteria(json!("VIP")));
    assert_eq!(r["sharedWithType"], "user");
    assert_eq!(r["sharedWithId"], target_id.to_string());
    assert_eq!(
        (r["accessLevel"].as_str(), r["active"].as_bool()),
        (Some("read"), Some(true))
    );
    assert_eq!(r["createdBy"], sub(&admin).to_string());

    assert_eq!(status_of(&host, &target, &obj, &vip).await, 200);
    assert_eq!(status_of(&host, &target, &obj, &std).await, 404);
    assert_eq!(status_of(&host, &bystander, &obj, &vip).await, 404);
    patch(&host, &target, &obj, &vip, json!({ "Name": "X" }))
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");

    let path = format!("{}/{rid}", rules(&obj));
    let put = |body: Value| call(Method::PUT, &host, &path, Some(&admin), Some(body));
    let upd = put(json!({ "accessLevel": "edit" })).await;
    upd.assert_status(200);
    assert_eq!(upd.body["rule"]["accessLevel"], "edit");
    assert_eq!(upd.body["rule"]["name"], "R", "absent members stay");
    patch(&host, &target, &obj, &vip, json!({ "Name": "X" }))
        .await
        .assert_status(200);
    action(&host, &target, &obj, &vip, "delete")
        .await
        .assert_status(204);
    action(&host, &target, &obj, &vip, "restore")
        .await
        .assert_status(204);

    // The record stops matching when its data changes, and matches again when it is changed back.
    patch(&host, &owner, &obj, &vip, json!({ "Tier": "STD" }))
        .await
        .assert_status(200);
    assert_eq!(status_of(&host, &target, &obj, &vip).await, 404);
    patch(&host, &owner, &obj, &vip, json!({ "Tier": "VIP" }))
        .await
        .assert_status(200);
    assert_eq!(status_of(&host, &target, &obj, &vip).await, 200);
    // A cleared field (null = absent) never equals the criterion.
    patch(&host, &owner, &obj, &vip, json!({ "Tier": null }))
        .await
        .assert_status(200);
    assert_eq!(status_of(&host, &target, &obj, &vip).await, 404);
    patch(&host, &owner, &obj, &vip, json!({ "Tier": "VIP" }))
        .await
        .assert_status(200);

    put(json!({ "active": false })).await.assert_status(200);
    assert_eq!(status_of(&host, &target, &obj, &vip).await, 404);
    put(json!({ "active": true, "criteria": criteria(json!("STD")) }))
        .await
        .assert_status(200);
    assert_eq!(status_of(&host, &target, &obj, &vip).await, 404);
    assert_eq!(status_of(&host, &target, &obj, &std).await, 200);
    call(Method::DELETE, &host, &path, Some(&admin), None)
        .await
        .assert_status(204);
    assert_eq!(status_of(&host, &target, &obj, &std).await, 404);
    call(Method::GET, &host, &path, Some(&admin), None)
        .await
        .assert_problem(404, "RULE_NOT_FOUND");
    call(Method::DELETE, &host, &path, Some(&admin), None)
        .await
        .assert_problem(404, "RULE_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn role_targets_mean_that_role_or_that_role_and_everything_below() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = tiered(&host, &admin).await;
    let p = base("rt");
    let (top_r, mid_r, low_r, other_r) = (
        format!("{p}t"),
        format!("{p}m"),
        format!("{p}l"),
        format!("{p}o"),
    );
    role(&host, &admin, &top_r, None).await;
    role(&host, &admin, &mid_r, Some(&top_r)).await;
    role(&host, &admin, &low_r, Some(&mid_r)).await;
    role(&host, &admin, &other_r, None).await;
    let (owner, _) = actor(&host, &admin, &obj, None, &ALL).await;
    let (top, _) = actor(&host, &admin, &obj, Some(&top_r), &ALL).await;
    let (mid, _) = actor(&host, &admin, &obj, Some(&mid_r), &ALL).await;
    let (low, _) = actor(&host, &admin, &obj, Some(&low_r), &ALL).await;
    let (other, _) = actor(&host, &admin, &obj, Some(&other_r), &ALL).await;
    let (norole, _) = actor(&host, &admin, &obj, None, &ALL).await;
    let id = record_with(&host, &owner, &obj, "VIP").await;

    for (kind, expect) in [
        (
            "role",
            [
                (&top, 404),
                (&mid, 200),
                (&low, 404),
                (&other, 404),
                (&norole, 404),
            ],
        ),
        (
            "role_and_subordinates",
            [
                (&top, 404),
                (&mid, 200),
                (&low, 200),
                (&other, 404),
                (&norole, 404),
            ],
        ),
    ] {
        let made = rule(
            &host,
            &admin,
            &obj,
            rule_body(json!("VIP"), kind, &mid_r, "read"),
        )
        .await;
        let rid = rule_id(&made);
        assert_eq!(made.body["rule"]["sharedWithType"], kind);
        assert_eq!(made.body["rule"]["sharedWithId"], mid_r);
        for (who, want) in expect {
            assert_eq!(status_of(&host, who, &obj, &id).await, want, "{kind}");
        }
        let path = format!("{}/{rid}", rules(&obj));
        call(Method::DELETE, &host, &path, Some(&admin), None)
            .await
            .assert_status(204);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn criteria_cannot_inject_sql_and_values_match_literally() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = tiered(&host, &admin).await;
    let (owner, _) = actor(&host, &admin, &obj, None, &ALL).await;
    let (target, target_id) = actor(&host, &admin, &obj, None, &ALL).await;
    let t = target_id.to_string();
    let crit = |c: Value| {
        json!({ "name": "R", "criteria": c, "sharedWithType": "user",
                                  "sharedWithId": t, "accessLevel": "read" })
    };
    let one = |field: &str, op: &str, value: Value| {
        crit(json!([{ "field": field, "op": op, "value": value }]))
    };

    let attacks = [
        one("Tier' OR '1'='1", "eq", json!("x")),
        one("Tier\"; DROP TABLE users;--", "eq", json!("x")),
        one("Tier\u{0}", "eq", json!("x")),
        one("data", "eq", json!("x")),
        one("ownerId", "eq", json!("x")),
        one("", "eq", json!("x")),
        one("Tier", "ne", json!("x")),
        one("Tier", "like", json!("%")),
        one("Tier", "= 'x' OR 1=1 --", json!("x")),
        one("Tier", "", json!("x")),
        one("Tier", "EQ", json!("x")),
        one("Tier", "eq", json!(null)),
        one("Tier", "eq", json!({ "$ne": "x" })),
        one("Tier", "eq", json!(["x"])),
        one("Tier", "eq", json!({ "a": { "b": [1, { "c": "'; --" }] } })),
        one("Tier", "eq", json!(5)),
        one("Tier", "eq", json!(true)),
        one("Tier", "eq", json!("x\u{0}")),
        crit(json!([{ "field": "Tier", "op": "eq" }])),
        crit(json!([{ "field": "Tier", "value": "x" }])),
        crit(json!([{ "op": "eq", "value": "x" }])),
        crit(json!([{ "field": "Tier", "op": "eq", "value": "x", "sql": "1=1" }])),
        crit(json!([{ "field": ["Tier"], "op": "eq", "value": "x" }])),
        crit(
            json!([{ "field": "Tier", "op": "eq", "value": "x" }, { "field": "Tier", "op": "eq", "value": "y" }]),
        ),
        crit(json!(["Tier = 'x'"])),
        crit(json!([[]])),
        crit(json!([])),
        crit(json!({ "Tier": "x" })),
        crit(json!("Tier = 'x' OR 1=1")),
        crit(json!(null)),
        crit(json!(
            (0..11)
                .map(|i| json!({ "field": "Tier", "op": "eq", "value": i.to_string() }))
                .collect::<Vec<_>>()
        )),
    ];
    for (i, body) in attacks.into_iter().enumerate() {
        let res = rule(&host, &admin, &obj, body.clone()).await;
        assert_eq!(res.status, 400, "attack {i}: {body} -> {}", res.body);
        assert_eq!(res.body["code"], "VALIDATION_ERROR", "{i}: {}", res.body);
    }

    // Quotes, wildcards and SQL words are plain text in a value: only exact equality matches.
    let weird = "x' OR '1'='1";
    let hit = record_with(&host, &owner, &obj, weird).await;
    let near = record_with(&host, &owner, &obj, "x").await;
    let wild = record_with(&host, &owner, &obj, "VIPS").await;
    let made = rule(
        &host,
        &admin,
        &obj,
        rule_body(json!(weird), "user", &t, "read"),
    )
    .await;
    rule_id(&made);
    assert_eq!(status_of(&host, &target, &obj, &hit).await, 200);
    assert_eq!(status_of(&host, &target, &obj, &near).await, 404);
    let made = rule(
        &host,
        &admin,
        &obj,
        rule_body(json!("VIP%"), "user", &t, "read"),
    )
    .await;
    rule_id(&made);
    assert_eq!(
        status_of(&host, &target, &obj, &wild).await,
        404,
        "% is not a wildcard"
    );
    let made = rule(
        &host,
        &admin,
        &obj,
        rule_body(json!("%"), "user", &t, "read"),
    )
    .await;
    rule_id(&made);
    assert_eq!(status_of(&host, &target, &obj, &near).await, 404);
    // The tables survived every attempt.
    let pool = sql().await;
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM users")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(rows > 0);
    // A criterion on the builtin Name field and the stored name (`Tier__c`) both resolve.
    let made = rule(
        &host,
        &admin,
        &obj,
        json!({ "name": "N", "sharedWithType": "user", "sharedWithId": t,
        "accessLevel": "read", "criteria": [{ "field": "Tier__c", "op": "eq", "value": "VIPS" }] }),
    )
    .await;
    assert_eq!(
        made.assert_status(201).body["rule"]["criteria"][0]["field"],
        "Tier"
    );
    assert_eq!(status_of(&host, &target, &obj, &wild).await, 200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn rules_need_setup_manage_and_are_scoped_to_their_object_and_tenant() {
    let host = host("acme");
    let admin = admin(&host).await;
    let other_host = self::host("globex");
    let other_admin = super::admin(&other_host).await;
    let obj = tiered(&host, &admin).await;
    let sibling = tiered(&host, &admin).await;
    let (user, uid) = actor(&host, &admin, &obj, None, &ALL).await;
    let made = rule(
        &host,
        &admin,
        &obj,
        rule_body(json!("VIP"), "user", &uid.to_string(), "read"),
    )
    .await;
    let rid = rule_id(&made);
    let one = format!("{}/{rid}", rules(&obj));
    let body = Some(rule_body(json!("VIP"), "user", &uid.to_string(), "read"));

    // setup:manage gate: a user with every object action is 403, no session 401, on all five.
    for (method, path, b) in [
        (Method::POST, rules(&obj), body.clone()),
        (Method::GET, rules(&obj), None),
        (Method::GET, one.clone(), None),
        (Method::PUT, one.clone(), Some(json!({ "active": false }))),
        (Method::DELETE, one.clone(), None),
    ] {
        let res = call(method.clone(), &host, &path, Some(&user), b.clone()).await;
        res.assert_problem(403, "FORBIDDEN");
        let res = call(method, &host, &path, None, b).await;
        res.assert_problem(401, "UNAUTHORIZED");
    }
    // The rule id belongs to ITS object (TS answered for any object) and its tenant.
    let wrong = format!("{}/{rid}", rules(&sibling));
    for (method, b) in [
        (Method::GET, None),
        (Method::PUT, Some(json!({ "active": false }))),
        (Method::DELETE, None),
    ] {
        let res = call(method, &host, &wrong, Some(&admin), b).await;
        res.assert_problem(404, "RULE_NOT_FOUND");
    }
    let theirs = format!("/api/v1/objects/Customer/sharing-rules/{rid}");
    let res = call(Method::GET, &other_host, &theirs, Some(&other_admin), None).await;
    res.assert_problem(404, "RULE_NOT_FOUND");
    let list = call(Method::GET, &host, &rules(&sibling), Some(&admin), None).await;
    assert_eq!(list.assert_status(200).body["rules"], json!([]));
    let list = call(Method::GET, &host, &rules(&obj), Some(&admin), None).await;
    assert_eq!(list.assert_status(200).body["rules"][0]["id"], rid);
    // Deactivated rules stay listed (TS hid them from the admin).
    call(
        Method::PUT,
        &host,
        &one,
        Some(&admin),
        Some(json!({ "active": false })),
    )
    .await
    .assert_status(200);
    let list = call(Method::GET, &host, &rules(&obj), Some(&admin), None).await;
    assert_eq!(list.body["rules"][0]["active"], false);
    let got = call(Method::GET, &host, &one, Some(&admin), None).await;
    assert_eq!(got.assert_status(200).body["rule"]["id"], rid);

    // Unknown targets: a user or role of another tenant does not exist here.
    let foreign_user = sub(&other_admin).to_string();
    let p = base("ft");
    role(&other_host, &other_admin, &p, None).await;
    for (kind, target) in [
        ("user", Uuid::now_v7().to_string()),
        ("user", foreign_user.clone()),
        ("role", p.clone()),
        ("role_and_subordinates", p.clone()),
        ("role", "no-such-role".to_string()),
        ("user", "not-a-uuid".to_string()),
        ("role", "BAD KEY\u{0}".to_string()),
    ] {
        let res = rule(
            &host,
            &admin,
            &obj,
            rule_body(json!("VIP"), kind, &target, "read"),
        )
        .await;
        res.assert_problem(400, "UNKNOWN_TARGET");
    }
    // Switching the type without a matching target is an unknown target, not a 500.
    let res = call(
        Method::PUT,
        &host,
        &one,
        Some(&admin),
        Some(json!({ "sharedWithType": "role" })),
    )
    .await;
    res.assert_problem(400, "UNKNOWN_TARGET");
    // Unknown or malformed object names and rule ids.
    let res = call(
        Method::GET,
        &host,
        "/api/v1/objects/Nope__c/sharing-rules",
        Some(&admin),
        None,
    )
    .await;
    res.assert_problem(404, "OBJECT_NOT_FOUND");
    for raw in ["x", "%00", "ñ", "1".repeat(300).as_str()] {
        let path = format!("{}/{raw}", rules(&obj));
        for method in [Method::GET, Method::PUT, Method::DELETE] {
            let b = (method == Method::PUT).then(|| json!({ "active": true }));
            let res = call(method, &host, &path, Some(&admin), b).await;
            res.assert_problem(404, "RULE_NOT_FOUND");
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn malformed_rule_bodies_are_4xx_and_the_rule_count_is_capped() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = tiered(&host, &admin).await;
    let (_, uid) = actor(&host, &admin, &obj, None, &ALL).await;
    let t = uid.to_string();
    let good = || rule_body(json!("VIP"), "user", &t, "read");
    let with = |k: &str, v: Value| {
        let mut b = good();
        b[k] = v;
        b
    };
    let bad = [
        json!({}),
        json!([]),
        json!("x"),
        json!(null),
        json!(7),
        with("name", json!("")),
        with("name", json!("  ")),
        with("name", json!("a".repeat(201))),
        with("name", json!("a\u{0}b")),
        with("name", json!(5)),
        with("accessLevel", json!("write")),
        with("accessLevel", json!(null)),
        with("sharedWithType", json!("group")),
        with("sharedWithType", json!("USER")),
        with("sharedWithId", json!(5)),
        with("sharedWithId", json!("a".repeat(5000))),
        with("active", json!(true)),
        with("recordType", json!("custom_objects")),
    ];
    for body in bad {
        let res = rule(&host, &admin, &obj, body.clone()).await;
        assert_eq!(res.status, 400, "{body} -> {}", res.body);
        assert_eq!(res.body["code"], "VALIDATION_ERROR", "{}", res.body);
    }
    let rid = rule_id(&rule(&host, &admin, &obj, good()).await);
    let path = format!("{}/{rid}", rules(&obj));
    for body in [
        json!({}),
        json!([]),
        json!(null),
        json!({ "name": "" }),
        json!({ "criteria": [] }),
        json!({ "criteria": { "Tier": "x" } }),
        json!({ "accessLevel": "all" }),
        json!({ "active": "yes" }),
        json!({ "sharedWithType": "group" }),
        json!({ "objectApiName": "Other" }),
        json!({ "id": Uuid::now_v7().to_string() }),
    ] {
        let res = call(Method::PUT, &host, &path, Some(&admin), Some(body.clone())).await;
        assert_eq!(res.status, 400, "{body} -> {}", res.body);
        assert_eq!(res.body["code"], "VALIDATION_ERROR", "{}", res.body);
    }
    // The cap bounds the work the visibility query does per record (D30): 100 rules per object.
    let rows: Vec<Res> = {
        let mut out = Vec::new();
        for _ in 0..99 {
            out.push(rule(&host, &admin, &obj, good()).await);
        }
        out
    };
    assert!(rows.iter().all(|r| r.status == 201));
    rule(&host, &admin, &obj, good())
        .await
        .assert_problem(409, "RULE_LIMIT_REACHED");
}
