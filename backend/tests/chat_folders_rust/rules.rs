//! Rules: CRUD, matcher validation, the folder checks (unknown 404, archived 409), no-op PATCH,
//! the audit row of each change and the end-to-end filing of a conversation by a rule.

use super::*;

fn rule_path(id: Uuid) -> String {
    format!("{RULES}/{id}")
}

/// The audit snapshot of a rule.
#[allow(clippy::too_many_arguments)]
fn snapshot(
    folder: Uuid,
    name: &str,
    channel: Value,
    needs_human: Value,
    is_hitl: Value,
    is_closed: Value,
    enabled: bool,
    priority: i64,
) -> Value {
    json!({
        "folderId": folder.to_string(),
        "name": name,
        "matchChannel": channel,
        "matchNeedsHuman": needs_human,
        "matchIsHitl": is_hitl,
        "matchIsClosed": is_closed,
        "enabled": enabled,
        "priority": priority,
    })
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn creating_a_rule_applies_the_defaults_and_audits_it() {
    let t = admin(ACME).await;
    let (folder, _) = create_folder(ACME, &t, "Rules home").await;
    let name = base("rule ");
    let before = counts(ACME).await;
    let res = post(
        ACME,
        RULES,
        &t,
        json!({ "folderId": folder.to_string(), "name": format!("  {name}  "), "matchIsHitl": true }),
    )
    .await;
    res.assert_status(201);
    let id = res.id();
    assert_eq!(res.body["folderId"], folder.to_string());
    assert_eq!(res.body["name"], name, "trimmed");
    assert_eq!(res.body["matchChannel"], Value::Null);
    assert_eq!(res.body["matchNeedsHuman"], Value::Null);
    assert_eq!(res.body["matchIsHitl"], true);
    assert_eq!(res.body["matchIsClosed"], Value::Null);
    assert_eq!(res.body["enabled"], true, "enabled by default");
    assert_eq!(res.body["priority"], 0, "priority 0 by default");
    assert!(res.body["createdAt"].as_str().unwrap().ends_with('Z'));
    assert!(res.body["updatedAt"].as_str().unwrap().ends_with('Z'));

    let after = counts(ACME).await;
    assert_eq!(
        (after.rules, after.audit, after.folders),
        (before.rules + 1, before.audit + 1, before.folders)
    );
    let rows = audit(ACME, id).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(
        (rows[0].action.as_str(), rows[0].target_type.as_str()),
        ("create", "chat_folder_rule")
    );
    assert_eq!(rows[0].before, None);
    assert_eq!(
        rows[0].after,
        Some(snapshot(
            folder,
            &name,
            Value::Null,
            Value::Null,
            json!(true),
            Value::Null,
            true,
            0
        ))
    );
    assert_eq!(rows[0].actor, Some(sub(&t)));
    purge_rules(&[id]).await; // enabled: it would file the other suites' conversations
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_list_is_ordered_by_priority_then_newest_and_shows_disabled_rules() {
    let t = admin(ACME).await;
    let (folder, _) = create_folder(ACME, &t, "Order").await;
    let mut ids = Vec::new();
    for (name, priority) in [
        ("low", -5),
        ("high", 2_000_000_000),
        ("mid", 10),
        ("mid-newer", 10),
    ] {
        let mut body = dormant(folder, &base(&format!("{name} ")));
        body["priority"] = json!(priority);
        ids.push(post(ACME, RULES, &t, body).await.assert_status(201).id());
    }
    let res = get(ACME, RULES, &t).await;
    res.assert_status(200);
    let listed: Vec<String> = res
        .body
        .as_array()
        .expect("a bare array, like TS")
        .iter()
        .map(|r| r["id"].as_str().unwrap().to_string())
        .collect();
    let position = |id: Uuid| {
        listed
            .iter()
            .position(|x| *x == id.to_string())
            .expect("listed")
    };
    assert!(position(ids[1]) < position(ids[3]), "priority first");
    assert!(position(ids[3]) < position(ids[2]), "ties: newest first");
    assert!(position(ids[2]) < position(ids[0]));
    // Whatever the other rules are, the whole list is in (priority desc, id desc) order.
    let keys: Vec<(i64, String)> = res
        .body
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            (
                -r["priority"].as_i64().unwrap(),
                r["id"].as_str().unwrap().to_string(),
            )
        })
        .collect();
    let mut by_priority = keys.clone();
    by_priority.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)));
    assert_eq!(keys, by_priority);
    assert_eq!(
        res.body.as_array().unwrap()[position(ids[0])]["enabled"],
        false,
        "disabled rules are listed"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn updating_a_rule_changes_only_what_was_sent_and_audits_before_and_after() {
    let t = admin(ACME).await;
    let (folder, _) = create_folder(ACME, &t, "Source").await;
    let (target, _) = create_folder(ACME, &t, "Target").await;
    let name = base("upd ");
    let id = post(
        ACME,
        RULES,
        &t,
        json!({
            "folderId": folder.to_string(), "name": name, "matchChannel": "Web",
            "matchNeedsHuman": false, "enabled": false, "priority": 3
        }),
    )
    .await
    .assert_status(201)
    .id();

    // Rename + reprioritize; matchers untouched.
    let res = patch(
        ACME,
        &rule_path(id),
        &t,
        json!({ "name": "Renamed", "priority": 7 }),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["name"], "Renamed");
    assert_eq!(res.body["priority"], 7);
    assert_eq!(res.body["matchChannel"], "Web");
    assert_eq!(res.body["matchNeedsHuman"], false);
    assert_eq!(res.body["enabled"], false);
    assert_eq!(res.body["folderId"], folder.to_string());

    // Clear one matcher with null, set another, move the rule.
    let res = patch(
        ACME,
        &rule_path(id),
        &t,
        json!({ "matchChannel": null, "matchIsClosed": true, "folderId": target.to_string() }),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["matchChannel"], Value::Null);
    assert_eq!(res.body["matchIsClosed"], true);
    assert_eq!(res.body["matchNeedsHuman"], false);
    assert_eq!(res.body["folderId"], target.to_string());
    let stored = rule_row(id).await.unwrap();
    assert_eq!(stored["folder_id"], target.to_string());
    assert_eq!(stored["match_channel"], Value::Null);

    let rows = audit(ACME, id).await;
    assert_eq!(
        rows.iter().map(|r| r.action.as_str()).collect::<Vec<_>>(),
        ["create", "update", "update"]
    );
    assert_eq!(
        rows[1].before,
        Some(snapshot(
            folder,
            &name,
            json!("Web"),
            json!(false),
            Value::Null,
            Value::Null,
            false,
            3
        ))
    );
    assert_eq!(
        rows[1].after,
        Some(snapshot(
            folder,
            "Renamed",
            json!("Web"),
            json!(false),
            Value::Null,
            Value::Null,
            false,
            7
        ))
    );
    assert_eq!(
        rows[2].after,
        Some(snapshot(
            target,
            "Renamed",
            Value::Null,
            json!(false),
            Value::Null,
            json!(true),
            false,
            7
        ))
    );
    assert!(rows[1..].iter().all(|r| r.actor == Some(sub(&t))));
    purge_rules(&[id]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn deleting_a_rule_audits_it_and_a_second_delete_is_404() {
    let t = admin(ACME).await;
    let (folder, _) = create_folder(ACME, &t, "Delete").await;
    let name = base("del ");
    let id = post(ACME, RULES, &t, dormant(folder, &name))
        .await
        .assert_status(201)
        .id();
    let before = counts(ACME).await;

    let res = call(Method::DELETE, ACME, &rule_path(id), Some(&t), None).await;
    assert_eq!(res.status, 204, "{}", res.body);
    assert!(res.body.is_null(), "no body");
    assert!(rule_row(id).await.is_none());
    let after = counts(ACME).await;
    assert_eq!(
        (after.rules, after.audit),
        (before.rules - 1, before.audit + 1)
    );
    let rows = audit(ACME, id).await;
    assert_eq!(rows.last().unwrap().action, "delete");
    assert_eq!(
        rows.last().unwrap().before,
        Some(snapshot(
            folder,
            &name,
            json!("TikTok"),
            Value::Null,
            Value::Null,
            Value::Null,
            false,
            0
        ))
    );
    assert_eq!(rows.last().unwrap().after, None);
    assert_eq!(rows.last().unwrap().actor, Some(sub(&t)));

    let before = counts(ACME).await;
    for p in [
        rule_path(id),
        rule_path(Uuid::now_v7()),
        format!("{RULES}/12"),
        format!("{RULES}/zzz"),
    ] {
        call(Method::DELETE, ACME, &p, Some(&t), None)
            .await
            .assert_problem(404, "FOLDER_RULE_NOT_FOUND");
    }
    assert_eq!(
        counts(ACME).await,
        before,
        "a refused delete audits nothing"
    );
    assert!(
        get(ACME, RULES, &t)
            .await
            .body
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["id"] != id.to_string())
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn invalid_rule_bodies_are_400_with_pointers_and_store_nothing() {
    let t = admin(ACME).await;
    let (folder, _) = create_folder(ACME, &t, "Validation").await;
    let f = folder.to_string();
    let long_name = "n".repeat(121);
    let cases: Vec<(Value, &str)> = vec![
        (json!({ "name": "r", "matchIsHitl": true }), "/folderId"),
        (
            json!({ "folderId": null, "name": "r", "matchIsHitl": true }),
            "/folderId",
        ),
        (
            json!({ "folderId": "12", "name": "r", "matchIsHitl": true }),
            "/folderId",
        ),
        (
            json!({ "folderId": 12, "name": "r", "matchIsHitl": true }),
            "/folderId",
        ),
        (json!({ "folderId": f, "matchIsHitl": true }), "/name"),
        (
            json!({ "folderId": f, "name": "", "matchIsHitl": true }),
            "/name",
        ),
        (
            json!({ "folderId": f, "name": "  ", "matchIsHitl": true }),
            "/name",
        ),
        (
            json!({ "folderId": f, "name": long_name, "matchIsHitl": true }),
            "/name",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchChannel": "Telegram" }),
            "/matchChannel",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchChannel": "web" }),
            "/matchChannel",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchChannel": 3 }),
            "/matchChannel",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchNeedsHuman": "true" }),
            "/matchNeedsHuman",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchIsHitl": 1 }),
            "/matchIsHitl",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchIsClosed": "no" }),
            "/matchIsClosed",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchIsHitl": true, "enabled": "yes" }),
            "/enabled",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchIsHitl": true, "enabled": null }),
            "/enabled",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchIsHitl": true, "priority": 1.5 }),
            "/priority",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchIsHitl": true, "priority": "5" }),
            "/priority",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchIsHitl": true, "priority": null }),
            "/priority",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchIsHitl": true, "priority": 3_000_000_000_i64 }),
            "/priority",
        ),
        (
            json!({ "folderId": f, "name": "r", "matchIsHitl": true, "color": "red" }),
            "/color",
        ),
        // No matcher at all (TS refine): the rule would match everything.
        (json!({ "folderId": f, "name": "r" }), ""),
        (
            json!({ "folderId": f, "name": "r", "matchChannel": null, "matchIsHitl": null }),
            "",
        ),
    ];
    let before = counts(ACME).await;
    for (body, pointer) in cases {
        let res = post(ACME, RULES, &t, body.clone()).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer], "{body}");
    }
    for raw in [json!([]), json!("x"), json!(null)] {
        post(ACME, RULES, &t, raw)
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    assert_eq!(counts(ACME).await, before);

    // The same member rules apply to PATCH; clearing the last matcher is refused.
    let id = post(ACME, RULES, &t, dormant(folder, &base("pv ")))
        .await
        .assert_status(201)
        .id();
    let row = rule_row(id).await;
    let before = counts(ACME).await;
    let patches: Vec<(Value, &str)> = vec![
        (json!({ "folderId": null }), "/folderId"),
        (json!({ "folderId": "nope" }), "/folderId"),
        (json!({ "name": "" }), "/name"),
        (json!({ "name": null }), "/name"),
        (json!({ "matchChannel": "Fax" }), "/matchChannel"),
        (json!({ "matchNeedsHuman": "false" }), "/matchNeedsHuman"),
        (json!({ "enabled": null }), "/enabled"),
        (json!({ "priority": 0.5 }), "/priority"),
        (json!({ "createdAt": "2020-01-01T00:00:00Z" }), "/createdAt"),
        (json!({ "id": Uuid::now_v7().to_string() }), "/id"),
        (json!({ "matchChannel": null }), ""),
    ];
    for (body, pointer) in patches {
        let res = patch(ACME, &rule_path(id), &t, body.clone()).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer], "{body}");
    }
    // A body problem comes before the 404 of the id.
    patch(ACME, &rule_path(Uuid::now_v7()), &t, json!({ "name": "" }))
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(rule_row(id).await, row);
    assert_eq!(counts(ACME).await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_rule_needs_an_existing_open_folder() {
    let t = admin(ACME).await;
    let (open, _) = create_folder(ACME, &t, "Open").await;
    let (closed, _) = create_folder(ACME, &t, "Closed").await;
    archive(ACME, &t, closed).await;
    let id = post(ACME, RULES, &t, dormant(open, &base("fo ")))
        .await
        .assert_status(201)
        .id();
    let row = rule_row(id).await;
    let before = counts(ACME).await;

    // Create: archived 409, unknown (or from another tenant) 404.
    let res = post(ACME, RULES, &t, dormant(closed, "On archived")).await;
    res.assert_problem(409, "FOLDER_ARCHIVED");
    post(ACME, RULES, &t, dormant(Uuid::now_v7(), "On nothing"))
        .await
        .assert_problem(404, "FOLDER_NOT_FOUND");
    // Move: same answers.
    patch(
        ACME,
        &rule_path(id),
        &t,
        json!({ "folderId": closed.to_string() }),
    )
    .await
    .assert_problem(409, "FOLDER_ARCHIVED");
    patch(
        ACME,
        &rule_path(id),
        &t,
        json!({ "folderId": Uuid::now_v7().to_string() }),
    )
    .await
    .assert_problem(404, "FOLDER_NOT_FOUND");
    assert_eq!(rule_row(id).await, row);
    assert_eq!(
        counts(ACME).await,
        before,
        "nothing stored, nothing audited"
    );

    // A rule already in a folder that gets archived can still be edited (TS checks only a move).
    let stay = post(ACME, RULES, &t, dormant(open, &base("stay ")))
        .await
        .assert_status(201)
        .id();
    archive(ACME, &t, open).await;
    let res = patch(
        ACME,
        &rule_path(stay),
        &t,
        json!({ "name": "Edited while archived", "folderId": open.to_string() }),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["name"], "Edited while archived");
    assert_eq!(res.body["folderId"], open.to_string());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_patch_that_changes_nothing_is_200_and_writes_nothing() {
    let t = admin(ACME).await;
    let (folder, _) = create_folder(ACME, &t, "Noop").await;
    let name = base("noop ");
    let id = post(
        ACME,
        RULES,
        &t,
        json!({
            "folderId": folder.to_string(), "name": name, "matchChannel": "TikTok",
            "matchIsHitl": true, "enabled": false, "priority": 4
        }),
    )
    .await
    .assert_status(201)
    .id();
    let row = rule_row(id).await;
    let before = counts(ACME).await;
    for body in [
        json!({}),
        json!({ "name": name }),
        json!({ "name": format!(" {name} ") }),
        json!({ "priority": 4, "enabled": false }),
        json!({ "matchChannel": "TikTok", "matchIsHitl": true }),
        json!({ "matchNeedsHuman": null }),
        json!({ "folderId": folder.to_string() }),
    ] {
        let res = patch(ACME, &rule_path(id), &t, body.clone()).await;
        res.assert_status(200);
        assert_eq!(res.body["name"], name, "{body}");
        assert_eq!(res.body["priority"], 4);
    }
    assert_eq!(rule_row(id).await, row, "updated_at did not move");
    assert_eq!(counts(ACME).await, before);
    purge_rules(&[id]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_rule_files_a_conversation_when_control_is_taken() {
    // The rule only matches TikTok conversations under human control, so it cannot capture the
    // conversations of the other suites; it is removed at the end.
    let t = admin(ACME).await;
    let (folder, _) = create_folder(ACME, &t, "Auto").await;
    let rule = post(
        ACME,
        RULES,
        &t,
        json!({
            "folderId": folder.to_string(), "name": base("auto "), "matchChannel": "TikTok",
            "matchIsHitl": true, "matchIsClosed": false, "priority": 2_000_000_000
        }),
    )
    .await
    .assert_status(201)
    .id();
    let hit = seed_conversation(ACME, None, "TikTok").await;
    let miss = seed_conversation(ACME, None, "Web").await;

    for id in [hit, miss] {
        let res = call(
            Method::PUT,
            ACME,
            &format!("/api/chat/conversations/{id}/human-in-the-loop"),
            Some(&t),
            Some(json!({ "isHumanInTheLoop": true })),
        )
        .await;
        res.assert_status(200);
    }
    assert_eq!(
        conversation_folder(hit).await,
        Some(folder),
        "the rule filed it"
    );
    assert_eq!(
        conversation_folder(miss).await,
        None,
        "another channel is left alone"
    );

    // Disabled, the rule stops filing.
    patch(ACME, &rule_path(rule), &t, json!({ "enabled": false }))
        .await
        .assert_status(200);
    let later = seed_conversation(ACME, None, "TikTok").await;
    call(
        Method::PUT,
        ACME,
        &format!("/api/chat/conversations/{later}/human-in-the-loop"),
        Some(&t),
        Some(json!({ "isHumanInTheLoop": true })),
    )
    .await
    .assert_status(200);
    assert_eq!(conversation_folder(later).await, None);
    purge_rules(&[rule]).await;
}
