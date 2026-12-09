//! Salesforce hierarchy semantics (T23, S24, S29, ADR-0001 D29/D30, odd L68): "Grant Access Using
//! Hierarchies" (a manager reaches what is owned by OR shared with anybody below, at the same
//! level), rule roles reaching the roles above, lookups limited to readable records, the 300-rule
//! cap, the audit of rule changes, role ids behind rule targets and the fixture admin's grants.

use super::sharing::{criteria, rule, rule_body, rule_id, rules, tier_field};
use super::visibility::{ALL, actor, role};
use super::*;

async fn status_of(host: &str, t: &str, obj: &Value, id: &str) -> u16 {
    get(host, t, obj, id).await.status.as_u16()
}

async fn tier_record(host: &str, t: &str, obj: &Value, tier: &str) -> String {
    id_of(&create(host, t, obj, json!({ "Name": "H", "Tier": tier })).await)
}

async fn share(host: &str, t: &str, obj: &Value, id: &str, user: Uuid, level: &str) {
    let path = format!("{}/{id}/shares", records(obj));
    let body = json!({ "userId": user.to_string(), "accessLevel": level });
    call(Method::POST, host, &path, Some(t), Some(body))
        .await
        .assert_status(201);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn managers_reach_what_is_shared_with_anybody_below_them_at_the_same_level() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[tier_field()]).await;
    let p = base("hs");
    // boss > mgr > rep, boss > mgr2 > rep2, and mgr > peer.
    let r = |s: &str| format!("{p}{s}");
    role(&host, &admin, &r("b"), None).await;
    role(&host, &admin, &r("m"), Some(&r("b"))).await;
    role(&host, &admin, &r("r"), Some(&r("m"))).await;
    role(&host, &admin, &r("p"), Some(&r("m"))).await;
    role(&host, &admin, &r("n"), Some(&r("b"))).await;
    role(&host, &admin, &r("q"), Some(&r("n"))).await;
    let mk = |role: String| {
        let (host, admin, obj) = (host.clone(), admin.clone(), obj.clone());
        async move { actor(&host, &admin, &obj, Some(&role), &ALL).await }
    };
    let (boss, _) = mk(r("b")).await;
    let (mgr, _) = mk(r("m")).await;
    let (rep, rep_id) = mk(r("r")).await;
    let (peer, _) = mk(r("p")).await;
    let (mgr2, _) = mk(r("n")).await;
    let (rep2, _) = mk(r("q")).await;
    let (stranger, _) = actor(&host, &admin, &obj, None, &ALL).await;

    // Manual share with rep at read: managers above rep read, never edit; everyone else is out.
    let id = tier_record(&host, &stranger, &obj, "X").await;
    share(&host, &stranger, &obj, &id, rep_id, "read").await;
    for (who, label, want) in [
        (&rep, "grantee", 200),
        (&mgr, "grantee's manager", 200),
        (&boss, "manager's manager", 200),
        (&peer, "grantee's peer", 404),
        (&mgr2, "superior of a peer", 404),
        (&rep2, "peer's subordinate", 404),
    ] {
        assert_eq!(status_of(&host, who, &obj, &id).await, want, "{label}");
    }
    patch(&host, &mgr, &obj, &id, json!({ "Name": "E" }))
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    // The same share at edit: the managers above edit too.
    let id = tier_record(&host, &stranger, &obj, "X").await;
    share(&host, &stranger, &obj, &id, rep_id, "edit").await;
    for who in [&mgr, &boss] {
        patch(&host, who, &obj, &id, json!({ "Name": "E" }))
            .await
            .assert_status(200);
    }
    patch(&host, &mgr2, &obj, &id, json!({ "Name": "E" }))
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");

    // A rule that targets rep (user) reaches the managers above rep with the rule's level.
    let id = tier_record(&host, &stranger, &obj, "VIP").await;
    let made = rule(
        &host,
        &admin,
        &obj,
        rule_body(json!("VIP"), "user", &rep_id.to_string(), "read"),
    )
    .await;
    rule_id(&made);
    for (who, want) in [(&rep, 200), (&mgr, 200), (&boss, 200), (&peer, 404)] {
        assert_eq!(status_of(&host, who, &obj, &id).await, want, "user rule");
    }
    patch(&host, &mgr, &obj, &id, json!({ "Name": "E" }))
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    // A rule on rep's role_and_subordinates reaches rep's role, the roles above (mgr, boss) but
    // not the sibling branches.
    let id = tier_record(&host, &stranger, &obj, "GOLD").await;
    rule_id(
        &rule(
            &host,
            &admin,
            &obj,
            rule_body(json!("GOLD"), "role_and_subordinates", &r("r"), "read"),
        )
        .await,
    );
    for (who, want) in [
        (&rep, 200),
        (&mgr, 200),
        (&boss, 200),
        (&peer, 404),
        (&mgr2, 404),
    ] {
        assert_eq!(status_of(&host, who, &obj, &id).await, want, "role rule");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_lookup_may_only_point_to_a_record_the_caller_can_read() {
    let host = host("acme");
    let admin = admin(&host).await;
    let target_obj = object(&host, &admin, &[]).await;
    let lookup = json!({ "apiName": "Ref", "label": "Ref", "kind": "lookup",
                         "config": { "objectApiName": stored(&target_obj) } });
    let obj = object(&host, &admin, &[lookup]).await;
    let (owner, _) = actor(&host, &admin, &target_obj, None, &ALL).await;
    let (user, user_id) = actor(&host, &admin, &obj, None, &["create", "read"]).await;
    grant_on(&host, &admin, &user, &resource(&target_obj), &["read"]).await;
    let hidden = id_of(&create(&host, &owner, &target_obj, json!({ "Name": "T" })).await);

    // An invisible target answers exactly like a missing one: no existence leak.
    let missing = Uuid::now_v7().to_string();
    let a = create(&host, &user, &obj, json!({ "Name": "A", "Ref": hidden })).await;
    let b = create(&host, &user, &obj, json!({ "Name": "A", "Ref": missing })).await;
    a.assert_problem(422, "LOOKUP_TARGET_MISSING");
    b.assert_problem(422, "LOOKUP_TARGET_MISSING");
    assert_eq!(
        (a.body["detail"].clone(), a.pointers()),
        (b.body["detail"].clone(), b.pointers())
    );
    // Once the caller can read it (a share), the reference is accepted; revoking changes nothing
    // that was stored but blocks new references.
    share(&host, &owner, &target_obj, &hidden, user_id, "read").await;
    create(&host, &user, &obj, json!({ "Name": "A", "Ref": hidden }))
        .await
        .assert_status(201);
    // A user with view_all on the target reads every record of it, so may reference anything.
    let (viewer, _) = actor(&host, &admin, &obj, None, &["create"]).await;
    grant_on(
        &host,
        &admin,
        &viewer,
        &resource(&target_obj),
        &["view_all"],
    )
    .await;
    create(&host, &viewer, &obj, json!({ "Name": "A", "Ref": hidden }))
        .await
        .assert_status(201);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_object_holds_at_most_300_sharing_rules_even_under_concurrency() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[tier_field()]).await;
    let (_, uid) = actor(&host, &admin, &obj, None, &ALL).await;
    let jobs = (0..320).map(|_| {
        let (host, admin, obj, uid) = (host.clone(), admin.clone(), obj.clone(), uid.to_string());
        tokio::spawn(async move {
            rule(
                &host,
                &admin,
                &obj,
                rule_body(json!("VIP"), "user", &uid, "read"),
            )
            .await
        })
    });
    let mut ok = 0;
    for job in jobs.collect::<Vec<_>>() {
        let res = job.await.unwrap();
        match res.status.as_u16() {
            201 => ok += 1,
            _ => {
                res.assert_problem(409, "RULE_LIMIT_REACHED");
            }
        }
    }
    assert_eq!(ok, 300);
    let list = call(Method::GET, &host, &rules(&obj), Some(&admin), None).await;
    assert_eq!(list.body["rules"].as_array().unwrap().len(), 300);
}

async fn rule_audit(rule_id: &str) -> Vec<(String, Option<Value>, Option<Value>, Option<Uuid>)> {
    sqlx::query_as(
        "SELECT operation, old_value, new_value, actor_id FROM custom_object_record_audit \
         WHERE record_id = $1 AND target_type = 'sharing_rule' ORDER BY created_at, id",
    )
    .bind(rule_id.parse::<Uuid>().unwrap())
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn rule_changes_are_audited_with_the_actor_and_both_snapshots() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[tier_field()]).await;
    let (_, uid) = actor(&host, &admin, &obj, None, &ALL).await;
    let made = rule(
        &host,
        &admin,
        &obj,
        rule_body(json!("VIP"), "user", &uid.to_string(), "read"),
    )
    .await;
    let rid = rule_id(&made);
    let path = format!("{}/{rid}", rules(&obj));
    let put = call(
        Method::PUT,
        &host,
        &path,
        Some(&admin),
        Some(json!({ "accessLevel": "edit", "active": false })),
    )
    .await;
    put.assert_status(200);
    // A refused write leaves no row.
    call(
        Method::PUT,
        &host,
        &path,
        Some(&admin),
        Some(json!({ "accessLevel": "all" })),
    )
    .await
    .assert_status(400);
    call(Method::DELETE, &host, &path, Some(&admin), None)
        .await
        .assert_status(204);
    let rows = rule_audit(&rid).await;
    let ops: Vec<&str> = rows.iter().map(|r| r.0.as_str()).collect();
    assert_eq!(ops, ["create", "update", "delete"]);
    let actor_id = Some(sub(&admin));
    assert!(rows.iter().all(|r| r.3 == actor_id));
    assert_eq!(rows[0].1, None);
    assert_eq!(rows[0].2.as_ref().unwrap()["accessLevel"], "read");
    assert_eq!(rows[1].1.as_ref().unwrap()["accessLevel"], "read");
    assert_eq!(rows[1].2.as_ref().unwrap()["accessLevel"], "edit");
    assert_eq!(rows[1].2.as_ref().unwrap()["active"], false);
    assert_eq!(rows[2].1.as_ref().unwrap()["accessLevel"], "edit");
    assert_eq!(rows[2].2, None);
    assert_eq!(
        rows[0].2.as_ref().unwrap()["criteria"],
        criteria(json!("VIP"))
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_rule_survives_a_role_rename_because_it_stores_the_role_id() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[tier_field()]).await;
    let (old, new) = (base("rn"), base("rm"));
    role(&host, &admin, &old, None).await;
    let (member, _) = actor(&host, &admin, &obj, Some(&old), &ALL).await;
    let (owner, _) = actor(&host, &admin, &obj, None, &ALL).await;
    let id = tier_record(&host, &owner, &obj, "VIP").await;
    let rid = rule_id(
        &rule(
            &host,
            &admin,
            &obj,
            rule_body(json!("VIP"), "role", &old, "read"),
        )
        .await,
    );
    assert_eq!(status_of(&host, &member, &obj, &id).await, 200);
    let done = sqlx::query("UPDATE roles SET key = $2 WHERE key = $1")
        .bind(&old)
        .bind(&new)
        .execute(&sql().await)
        .await
        .unwrap();
    assert_eq!(done.rows_affected(), 1);
    assert_eq!(status_of(&host, &member, &obj, &id).await, 200);
    let read = call(
        Method::GET,
        &host,
        &format!("{}/{rid}", rules(&obj)),
        Some(&admin),
        None,
    )
    .await;
    assert_eq!(
        read.body["rule"]["sharedWithId"], new,
        "the API returns the current key"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_fixture_admin_holds_every_action_on_every_builtin_object() {
    let host = host("acme");
    let admin = admin(&host).await;
    let me = call(Method::GET, &host, "/api/v1/auth/me", Some(&admin), None).await;
    let perms: Vec<&str> = me.body["user"]["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    for object in ["categories", "customers", "orders", "products"] {
        for action in ["read", "create", "edit", "delete", "view_all", "modify_all"] {
            let key = format!("{object}:{action}");
            assert!(perms.contains(&key.as_str()), "missing {key} in {perms:?}");
        }
    }
}

// ── T24 ──────────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_lookup_needs_read_on_the_target_object_too() {
    let host = host("acme");
    let admin = admin(&host).await;
    let target_obj = object(&host, &admin, &[]).await;
    let lookup = json!({ "apiName": "Ref", "label": "Ref", "kind": "lookup",
                         "config": { "objectApiName": stored(&target_obj) } });
    let obj = object(&host, &admin, &[lookup]).await;
    let (owner, _) = actor(&host, &admin, &target_obj, None, &ALL).await;
    let (user, user_id) = actor(&host, &admin, &obj, None, &["create", "read", "edit"]).await;
    let target = id_of(&create(&host, &owner, &target_obj, json!({ "Name": "T" })).await);
    // The record is shared with the user, but the user holds no capability on the target object.
    share(&host, &owner, &target_obj, &target, user_id, "read").await;
    let missing = Uuid::now_v7().to_string();
    let a = create(&host, &user, &obj, json!({ "Name": "A", "Ref": target })).await;
    let b = create(&host, &user, &obj, json!({ "Name": "A", "Ref": missing })).await;
    a.assert_problem(422, "LOOKUP_TARGET_MISSING");
    b.assert_problem(422, "LOOKUP_TARGET_MISSING");
    assert_eq!(
        (a.body["detail"].clone(), a.pointers()),
        (b.body["detail"].clone(), b.pointers())
    );
    let own = id_of(&create(&host, &user, &obj, json!({ "Name": "B" })).await);
    patch(&host, &user, &obj, &own, json!({ "Ref": target }))
        .await
        .assert_problem(422, "LOOKUP_TARGET_MISSING");
    assert_eq!(
        get(&host, &user, &obj, &own).await.body["data"].get("Ref"),
        None
    );
    // With `read` on the target object the same reference is accepted.
    grant_on(&host, &admin, &user, &resource(&target_obj), &["read"]).await;
    create(&host, &user, &obj, json!({ "Name": "A", "Ref": target }))
        .await
        .assert_status(201);
    patch(&host, &user, &obj, &own, json!({ "Ref": target }))
        .await
        .assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_rule_put_that_changes_nothing_writes_no_audit_row() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[tier_field()]).await;
    let (_, uid) = actor(&host, &admin, &obj, None, &ALL).await;
    let made = rule(
        &host,
        &admin,
        &obj,
        rule_body(json!("VIP"), "user", &uid.to_string(), "read"),
    )
    .await;
    let rid = rule_id(&made);
    let before = made.body["rule"].clone();
    let path = format!("{}/{rid}", rules(&obj));
    for body in [
        json!({ "accessLevel": "read" }),
        json!({ "active": true, "name": "R" }),
        json!({ "criteria": criteria(json!("VIP")), "sharedWithType": "user", "sharedWithId": uid.to_string() }),
    ] {
        let put = call(Method::PUT, &host, &path, Some(&admin), Some(body.clone())).await;
        put.assert_status(200);
        assert_eq!(put.body["rule"], before, "{body}");
    }
    let ops: Vec<String> = rule_audit(&rid).await.into_iter().map(|r| r.0).collect();
    assert_eq!(ops, ["create"]);
    // Same for a role target (the key resolves to the stored role id).
    let key = base("t24-noop-");
    role(&host, &admin, &key, None).await;
    let made = rule(
        &host,
        &admin,
        &obj,
        rule_body(json!("VIP"), "role", &key, "read"),
    )
    .await;
    let role_rule = rule_id(&made);
    let role_path = format!("{}/{role_rule}", rules(&obj));
    let same = json!({ "sharedWithType": "role", "sharedWithId": key, "accessLevel": "read" });
    let put = call(Method::PUT, &host, &role_path, Some(&admin), Some(same)).await;
    put.assert_status(200);
    assert_eq!(put.body["rule"], made.body["rule"]);
    let ops: Vec<String> = rule_audit(&role_rule)
        .await
        .into_iter()
        .map(|r| r.0)
        .collect();
    assert_eq!(ops, ["create"]);
    // A real change is still audited.
    call(
        Method::PUT,
        &host,
        &path,
        Some(&admin),
        Some(json!({ "accessLevel": "edit" })),
    )
    .await
    .assert_status(200);
    let ops: Vec<String> = rule_audit(&rid).await.into_iter().map(|r| r.0).collect();
    assert_eq!(ops, ["create", "update"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn deleting_a_role_audits_every_rule_it_takes_with_it() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[tier_field()]).await;
    let key = base("t24-gone-");
    role(&host, &admin, &key, None).await;
    let mut ids = Vec::new();
    for (kind, level) in [("role", "read"), ("role_and_subordinates", "edit")] {
        let made = rule(
            &host,
            &admin,
            &obj,
            rule_body(json!("VIP"), kind, &key, level),
        )
        .await;
        ids.push(rule_id(&made));
    }
    // A rule on an object disabled afterwards is audited too.
    let off = object(&host, &admin, &[tier_field()]).await;
    let made = rule(
        &host,
        &admin,
        &off,
        rule_body(json!("VIP"), "role", &key, "read"),
    )
    .await;
    ids.push(rule_id(&made));
    let disable = format!(
        "{ADMIN_PATH}/objects/{}/disable",
        off["id"].as_str().unwrap()
    );
    call(Method::POST, &host, &disable, Some(&admin), None)
        .await
        .assert_status(204);
    let path = format!("/api/v1/roles/{key}");
    call(Method::DELETE, &host, &path, Some(&admin), None)
        .await
        .assert_status(204);
    let left = call(Method::GET, &host, &rules(&obj), Some(&admin), None).await;
    assert_eq!(left.body["rules"], json!([]), "{}", left.body);
    for rid in &ids {
        let rows = rule_audit(rid).await;
        let ops: Vec<&str> = rows.iter().map(|r| r.0.as_str()).collect();
        assert_eq!(ops, ["create", "delete"], "{rid}");
        let gone = &rows[1];
        assert_eq!(gone.1.as_ref().unwrap()["sharedWithId"], key.as_str());
        assert_eq!(gone.2, None);
        assert_eq!(gone.3, Some(sub(&admin)));
    }
}

/// The L70 verifier matrix, pinned (T24): one rule per object, the tree top > mid > low plus a
/// peer branch top > peer, and two users in `mid` (same-role peers). Salesforce: a `role` target
/// reaches the role and the roles above; `role_and_subordinates` also the roles below; a `user`
/// target reaches the user and everybody above (Grant Access Using Hierarchies), never same-role
/// peers or other branches.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn rule_targets_reach_exactly_the_salesforce_roles() {
    let host = host("acme");
    let admin = admin(&host).await;
    let top = base("t24-top-");
    let (mid, low, peer) = (
        format!("{top}-mid"),
        format!("{top}-low"),
        format!("{top}-peer"),
    );
    role(&host, &admin, &top, None).await;
    role(&host, &admin, &mid, Some(&top)).await;
    role(&host, &admin, &low, Some(&mid)).await;
    role(&host, &admin, &peer, Some(&top)).await;

    for (kind, want) in [
        ("role", [true, true, true, false, false]),
        ("role_and_subordinates", [true, true, true, true, false]),
        ("user", [true, true, false, false, false]),
    ] {
        let obj = object(&host, &admin, &[tier_field()]).await;
        let (owner, _) = actor(&host, &admin, &obj, None, &ALL).await;
        let mut users = Vec::new();
        for r in [&top, &mid, &mid, &low, &peer] {
            users.push(actor(&host, &admin, &obj, Some(r), &["read"]).await);
        }
        let target = match kind {
            "user" => users[1].1.to_string(),
            _ => mid.clone(),
        };
        rule_id(
            &rule(
                &host,
                &admin,
                &obj,
                rule_body(json!("VIP"), kind, &target, "read"),
            )
            .await,
        );
        let hit = tier_record(&host, &owner, &obj, "VIP").await;
        let miss = tier_record(&host, &owner, &obj, "Basic").await;
        let names = ["top", "mid", "mid (same role)", "low", "peer"];
        for ((name, (t, _)), expected) in names.iter().zip(&users).zip(want) {
            let seen = status_of(&host, t, &obj, &hit).await == 200;
            assert_eq!(seen, expected, "{kind} -> {name}");
            assert_eq!(
                status_of(&host, t, &obj, &miss).await,
                404,
                "{kind} -> {name} (no match)"
            );
        }
    }
}

// ── T30 ──────────────────────────────────────────────────────────────────────────────────────

/// A rule create racing the delete of its target role: 201 (then audited away with the role) or
/// 400 `UNKNOWN_TARGET`, never a 500, and never a rule left behind or unaudited.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_rule_create_racing_its_role_delete_is_201_or_400_never_500() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[tier_field()]).await;
    for round in 0..10 {
        let key = base(&format!("t30-race-{round}-"));
        role(&host, &admin, &key, None).await;
        let creates: Vec<_> = (0..4)
            .map(|_| {
                let (host, admin, obj, key) =
                    (host.clone(), admin.clone(), obj.clone(), key.clone());
                tokio::spawn(async move {
                    rule(
                        &host,
                        &admin,
                        &obj,
                        rule_body(json!("VIP"), "role", &key, "read"),
                    )
                    .await
                })
            })
            .collect();
        let path = format!("/api/v1/roles/{key}");
        call(Method::DELETE, &host, &path, Some(&admin), None)
            .await
            .assert_status(204);
        for job in creates {
            let res = job.await.unwrap();
            match res.status.as_u16() {
                201 => {
                    let rid = rule_id(&res);
                    let ops: Vec<String> =
                        rule_audit(&rid).await.into_iter().map(|r| r.0).collect();
                    assert_eq!(ops, ["create", "delete"], "round {round}: {rid}");
                }
                _ => {
                    res.assert_problem(400, "UNKNOWN_TARGET");
                }
            }
        }
    }
    let left = call(Method::GET, &host, &rules(&obj), Some(&admin), None).await;
    assert_eq!(left.body["rules"], json!([]), "{}", left.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_same_criteria_in_another_order_are_no_change() {
    let host = host("acme");
    let admin = admin(&host).await;
    let zone = json!({ "apiName": "Zone", "label": "Zone", "kind": "text" });
    let obj = object(&host, &admin, &[tier_field(), zone]).await;
    let (_, uid) = actor(&host, &admin, &obj, None, &ALL).await;
    let a = json!({ "field": "Tier", "op": "eq", "value": "VIP" });
    let b = json!({ "field": "Zone", "op": "eq", "value": "North" });
    let body = json!({ "name": "R", "criteria": [a, b], "sharedWithType": "user",
                       "sharedWithId": uid.to_string(), "accessLevel": "read" });
    let made = rule(&host, &admin, &obj, body).await;
    let rid = rule_id(&made);
    let path = format!("{}/{rid}", rules(&obj));
    let put = call(
        Method::PUT,
        &host,
        &path,
        Some(&admin),
        Some(json!({ "criteria": [b, a] })),
    )
    .await;
    put.assert_status(200);
    assert_eq!(put.body["rule"], made.body["rule"]);
    let ops: Vec<String> = rule_audit(&rid).await.into_iter().map(|r| r.0).collect();
    assert_eq!(ops, ["create"]);
}
