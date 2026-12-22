//! Folders: list (archived included, counts), create (unique key per tenant), update
//! (label, sort order, archive), validation, no-op PATCH and the audit row of each change.

use super::*;

fn folder_path(id: Uuid) -> String {
    format!("/api/chat/folders/{id}")
}

fn snapshot(key: &str, label: &str, sort_order: i64, archived: bool) -> Value {
    json!({ "key": key, "label": label, "sortOrder": sort_order, "archived": archived })
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn creating_a_folder_stores_it_and_audits_it() {
    let t = admin(ACME).await;
    let before = counts(ACME).await;
    let key = base("new-");
    let res = post(
        ACME,
        FOLDERS,
        &t,
        json!({ "key": key, "label": "  Ventas  ", "sortOrder": -7 }),
    )
    .await;
    res.assert_status(201);
    let id = res.id();
    assert_eq!(res.body["key"], key);
    assert_eq!(res.body["label"], "Ventas", "the label is trimmed");
    assert_eq!(res.body["sortOrder"], -7);
    assert_eq!(res.body["archivedAt"], Value::Null);
    assert!(res.body["createdAt"].as_str().unwrap().ends_with('Z'));
    assert!(res.body["updatedAt"].as_str().unwrap().ends_with('Z'));
    assert!(
        res.body.get("conversationCount").is_none(),
        "only the list carries counts"
    );
    assert_eq!(folder_row(id).await.0, key);

    let after = counts(ACME).await;
    assert_eq!(
        (after.folders, after.rules, after.audit),
        (before.folders + 1, before.rules, before.audit + 1)
    );
    let rows = audit(ACME, id).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].action, "create");
    assert_eq!(rows[0].target_type, "chat_folder");
    assert_eq!(rows[0].before, None);
    assert_eq!(rows[0].after, Some(snapshot(&key, "Ventas", -7, false)));
    assert_eq!(rows[0].actor, Some(sub(&t)));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_folder_without_sort_order_goes_last_with_a_gap_of_ten() {
    let t = admin(ACME).await;
    let max: i32 = sqlx::query_scalar(
        "SELECT COALESCE(max(sort_order), 0) FROM chat_folders WHERE tenant_id = $1",
    )
    .bind(tenant_id(&sql().await, ACME).await)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    let (id, _) = create_folder(ACME, &t, "Last").await;
    assert_eq!(folder_row(id).await.2, max + 10);
    let (next, _) = create_folder(ACME, &t, "Even later").await;
    assert_eq!(folder_row(next).await.2, max + 20);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_duplicate_key_is_409_per_tenant_and_changes_nothing() {
    let t = admin(ACME).await;
    let (id, key) = create_folder(ACME, &t, "Original").await;
    archive(ACME, &t, id).await; // an archived folder still owns its key
    let before = counts(ACME).await;
    let row_before = folder_row(id).await;

    let res = post(ACME, FOLDERS, &t, json!({ "key": key, "label": "Copy" })).await;
    res.assert_problem(409, "DUPLICATE_FOLDER_KEY");
    assert_eq!(
        res.body["detail"],
        format!("Ya existe una carpeta con la clave '{key}'")
    );
    assert_eq!(counts(ACME).await, before);
    assert_eq!(folder_row(id).await, row_before, "the owner is untouched");

    // Keys are per tenant: globex may use the same one.
    set_licence("globex", true).await;
    let g = admin(GLOBEX).await;
    let res = post(
        GLOBEX,
        FOLDERS,
        &g,
        json!({ "key": key, "label": "Globex" }),
    )
    .await;
    res.assert_status(201);
    assert_ne!(res.id(), id);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn invalid_create_bodies_are_400_with_pointers_and_store_nothing() {
    let t = admin(ACME).await;
    let long_key = format!("a{}", "b".repeat(64));
    let long_label = "x".repeat(121);
    let cases: Vec<(Value, &str)> = vec![
        (json!({ "label": "L" }), "/key"),
        (json!({ "key": "a", "label": "L" }), "/key"),
        (json!({ "key": "Upper", "label": "L" }), "/key"),
        (json!({ "key": "1abc", "label": "L" }), "/key"),
        (json!({ "key": "has space", "label": "L" }), "/key"),
        (json!({ "key": "dot.key", "label": "L" }), "/key"),
        (json!({ "key": long_key, "label": "L" }), "/key"),
        (json!({ "key": 12, "label": "L" }), "/key"),
        (json!({ "key": "okey" }), "/label"),
        (json!({ "key": "okey", "label": "" }), "/label"),
        (json!({ "key": "okey", "label": "   " }), "/label"),
        (json!({ "key": "okey", "label": long_label }), "/label"),
        (json!({ "key": "okey", "label": "a\u{0}b" }), "/label"),
        (json!({ "key": "okey", "label": 5 }), "/label"),
        (
            json!({ "key": "okey", "label": "L", "sortOrder": 1.5 }),
            "/sortOrder",
        ),
        (
            json!({ "key": "okey", "label": "L", "sortOrder": "3" }),
            "/sortOrder",
        ),
        (
            json!({ "key": "okey", "label": "L", "sortOrder": null }),
            "/sortOrder",
        ),
        (
            json!({ "key": "okey", "label": "L", "sortOrder": 4_000_000_000_i64 }),
            "/sortOrder",
        ),
        (
            json!({ "key": "okey", "label": "L", "archived": true }),
            "/archived",
        ),
        (
            json!({ "key": "okey", "label": "L", "tenantId": "x" }),
            "/tenantId",
        ),
    ];
    let before = counts(ACME).await;
    for (body, pointer) in cases {
        let res = post(ACME, FOLDERS, &t, body.clone()).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer], "{body}");
    }
    for raw in [json!([]), json!("text"), json!(null)] {
        post(ACME, FOLDERS, &t, raw)
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    assert_eq!(counts(ACME).await, before);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM chat_folders WHERE key = 'okey'")
            .fetch_one(&sql().await)
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_list_includes_archived_folders_with_live_counts_and_the_unfiled_total() {
    let t = admin(ACME).await;
    let (open, open_key) = create_folder(ACME, &t, "Open").await;
    let (closed, closed_key) = create_folder(ACME, &t, "Closed").await;
    seed_conversation(ACME, Some(open), "Web").await;
    seed_conversation(ACME, Some(open), "Web").await;
    let gone = seed_conversation(ACME, Some(open), "Web").await;
    sqlx::query("UPDATE console_conversations SET deleted_at = now() WHERE id = $1")
        .bind(gone)
        .execute(&sql().await)
        .await
        .unwrap();
    seed_conversation(ACME, Some(closed), "Web").await;
    archive(ACME, &t, closed).await;

    let res = get(ACME, FOLDERS, &t).await;
    res.assert_status(200);
    let folders = res.body["folders"].as_array().unwrap();
    let find = |id: Uuid| {
        folders
            .iter()
            .find(|f| f["id"] == id.to_string())
            .expect("folder in the list")
    };
    assert_eq!(find(open)["key"], open_key);
    assert_eq!(
        find(open)["conversationCount"],
        2,
        "deleted ones do not count"
    );
    assert_eq!(find(open)["archivedAt"], Value::Null);
    assert_eq!(find(closed)["key"], closed_key);
    assert_eq!(
        find(closed)["conversationCount"],
        1,
        "archiving keeps conversations"
    );
    assert!(find(closed)["archivedAt"].as_str().unwrap().ends_with('Z'));
    for f in folders {
        assert!(f["createdAt"].is_string() && f["updatedAt"].is_string());
    }
    let orders: Vec<(i64, String)> = folders
        .iter()
        .map(|f| {
            (
                f["sortOrder"].as_i64().unwrap(),
                f["id"].as_str().unwrap().to_string(),
            )
        })
        .collect();
    let mut sorted = orders.clone();
    sorted.sort();
    assert_eq!(orders, sorted, "ordered by sortOrder then id");

    // The unfiled total follows the conversations without a folder.
    let unfiled = res.body["unfiledCount"].as_i64().unwrap();
    seed_conversation(ACME, None, "Web").await;
    let again = get(ACME, FOLDERS, &t).await;
    assert_eq!(again.body["unfiledCount"], unfiled + 1);
    let from_db: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM console_conversations \
         WHERE tenant_id = $1 AND folder_id IS NULL AND deleted_at IS NULL",
    )
    .bind(tenant_id(&sql().await, ACME).await)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(again.body["unfiledCount"], from_db);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn updating_label_and_sort_order_audits_before_and_after() {
    let t = admin(ACME).await;
    let (id, key) = create_folder(ACME, &t, "Before").await;
    let order = folder_row(id).await.2;
    let created = patch(ACME, &folder_path(id), &t, json!({})).await.body["createdAt"].clone();

    let res = patch(
        ACME,
        &folder_path(id),
        &t,
        json!({ "label": " After ", "sortOrder": 5 }),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["id"], id.to_string());
    assert_eq!(res.body["key"], key, "the key never changes");
    assert_eq!(res.body["label"], "After");
    assert_eq!(res.body["sortOrder"], 5);
    assert_eq!(res.body["createdAt"], created);
    assert!(res.body.get("conversationCount").is_none());
    let stored = folder_row(id).await;
    assert_eq!((stored.1.as_str(), stored.2, stored.3), ("After", 5, false));

    // Only the sent member changes, the audit row has both snapshots.
    patch(ACME, &folder_path(id), &t, json!({ "label": "Final" }))
        .await
        .assert_status(200);
    let rows = audit(ACME, id).await;
    assert_eq!(
        rows.iter().map(|r| r.action.as_str()).collect::<Vec<_>>(),
        ["create", "update", "update"]
    );
    assert_eq!(
        rows[1].before,
        Some(snapshot(&key, "Before", order.into(), false))
    );
    assert_eq!(rows[1].after, Some(snapshot(&key, "After", 5, false)));
    assert_eq!(rows[2].before, Some(snapshot(&key, "After", 5, false)));
    assert_eq!(rows[2].after, Some(snapshot(&key, "Final", 5, false)));
    assert!(
        rows[1..]
            .iter()
            .all(|r| r.actor == Some(sub(&t)) && r.target_type == "chat_folder")
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn archiving_keeps_the_conversations_and_blocks_moves_into_the_folder() {
    let t = admin(ACME).await;
    let (id, key) = create_folder(ACME, &t, "To archive").await;
    let filed = seed_conversation(ACME, Some(id), "Web").await;
    let loose = seed_conversation(ACME, None, "Web").await;

    let res = patch(ACME, &folder_path(id), &t, json!({ "archived": true })).await;
    res.assert_status(200);
    assert!(res.body["archivedAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(conversation_folder(filed).await, Some(id), "still filed");

    // T61: a conversation cannot be moved into an archived folder.
    let moved = patch(
        ACME,
        &format!("/api/chat/conversations/{loose}/folder"),
        &t,
        json!({ "folderId": id.to_string() }),
    )
    .await;
    moved.assert_problem(409, "FOLDER_ARCHIVED");
    assert_eq!(conversation_folder(loose).await, None);

    // Unarchive: the folder is usable again.
    let res = patch(ACME, &folder_path(id), &t, json!({ "archived": false })).await;
    res.assert_status(200);
    assert_eq!(res.body["archivedAt"], Value::Null);
    patch(
        ACME,
        &format!("/api/chat/conversations/{loose}/folder"),
        &t,
        json!({ "folderId": id.to_string() }),
    )
    .await
    .assert_status(200);

    let rows = audit(ACME, id).await;
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[1].after.as_ref().unwrap()["archived"], true);
    assert_eq!(rows[1].before.as_ref().unwrap()["archived"], false);
    assert_eq!(rows[2].after.as_ref().unwrap()["archived"], false);
    assert_eq!(
        rows[2].before,
        Some(snapshot(
            &key,
            "To archive",
            folder_row(id).await.2.into(),
            true
        ))
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_patch_that_changes_nothing_is_200_and_writes_nothing() {
    let t = admin(ACME).await;
    let (id, key) = create_folder(ACME, &t, "Same").await;
    let order = folder_row(id).await.2;
    let open = folder_row(id).await;
    let before = counts(ACME).await;
    for body in [
        json!({}),
        json!({ "label": "Same" }),
        json!({ "label": "  Same  " }),
        json!({ "sortOrder": order }),
        json!({ "archived": false }),
        json!({ "label": "Same", "sortOrder": order, "archived": false }),
    ] {
        let res = patch(ACME, &folder_path(id), &t, body.clone()).await;
        res.assert_status(200);
        assert_eq!(res.body["label"], "Same", "{body}");
        assert_eq!(res.body["key"], key);
    }
    assert_eq!(folder_row(id).await, open, "updated_at did not move");
    assert_eq!(counts(ACME).await, before);

    // The same holds for an already archived folder archived again.
    archive(ACME, &t, id).await;
    let archived = folder_row(id).await;
    let before = counts(ACME).await;
    let again = patch(ACME, &folder_path(id), &t, json!({ "archived": true })).await;
    again.assert_status(200);
    assert!(again.body["archivedAt"].is_string());
    assert_eq!(
        folder_row(id).await,
        archived,
        "archived_at and updated_at kept"
    );
    assert_eq!(counts(ACME).await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn invalid_patches_unknown_and_malformed_ids_change_nothing() {
    let t = admin(ACME).await;
    let (id, _) = create_folder(ACME, &t, "Keep").await;
    let row = folder_row(id).await;
    let before = counts(ACME).await;
    let cases: Vec<(Value, &str)> = vec![
        (json!({ "label": "" }), "/label"),
        (json!({ "label": "   " }), "/label"),
        (json!({ "label": "x".repeat(121) }), "/label"),
        (json!({ "label": null }), "/label"),
        (json!({ "sortOrder": 2.5 }), "/sortOrder"),
        (json!({ "sortOrder": "2" }), "/sortOrder"),
        (json!({ "archived": "true" }), "/archived"),
        (json!({ "archived": null }), "/archived"),
        (json!({ "archived": 1 }), "/archived"),
        (json!({ "key": "renamed" }), "/key"),
        (json!({ "id": Uuid::now_v7().to_string() }), "/id"),
    ];
    for (body, pointer) in cases {
        let res = patch(ACME, &folder_path(id), &t, body.clone()).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer], "{body}");
    }
    // A body problem comes before the 404 of the id.
    patch(
        ACME,
        &folder_path(Uuid::now_v7()),
        &t,
        json!({ "label": "" }),
    )
    .await
    .assert_problem(400, "VALIDATION_ERROR");

    for p in [
        folder_path(Uuid::now_v7()),
        "/api/chat/folders/12".into(),
        "/api/chat/folders/zzz".into(),
    ] {
        let res = patch(ACME, &p, &t, json!({ "label": "Ghost" })).await;
        res.assert_problem(404, "FOLDER_NOT_FOUND");
    }
    assert_eq!(folder_row(id).await, row);
    assert_eq!(counts(ACME).await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_console_folders_read_route_reports_the_same_unfiled_count_as_the_admin_list() {
    let t = admin(ACME).await;
    let unfiled = |path: &'static str, t: String| async move {
        let res = get(ACME, path, &t).await;
        assert_eq!(res.status, 200, "{}", res.body);
        res.body["unfiledCount"].as_i64().expect("unfiledCount")
    };
    let read = "/api/chat/folders";
    let before = unfiled(read, t.clone()).await;
    assert_eq!(before, unfiled(FOLDERS, t.clone()).await);
    seed_conversation(ACME, None, "Web").await;
    assert_eq!(unfiled(read, t.clone()).await, before + 1);
    assert_eq!(unfiled(FOLDERS, t.clone()).await, before + 1);
    let (folder, _) = create_folder(ACME, &t, "Read count").await;
    seed_conversation(ACME, Some(folder), "Web").await;
    assert_eq!(
        unfiled(read, t.clone()).await,
        before + 1,
        "a filed one is not unfiled"
    );
}
