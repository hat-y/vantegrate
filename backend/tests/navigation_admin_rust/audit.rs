//! Setup audit trail (S30, migration 0018): one row per accepted mutation, written in the same
//! transaction, none for a rejected request.

use super::*;

struct Entry {
    id: Uuid,
    actor: Option<Uuid>,
    action: String,
    section: String,
    target_type: String,
    before: Option<Value>,
    after: Option<Value>,
    recent: bool,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    actor_id: Option<Uuid>,
    action: String,
    section: String,
    target_type: String,
    before: Option<String>,
    after: Option<String>,
    recent: bool,
}

async fn entries(target_type: &str, key: &str) -> Vec<Entry> {
    let pool = sql().await;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id, actor_id, action, section, target_type, before::text AS before, after::text AS after, \
                    created_at > now() - interval '5 minutes' AS recent \
             FROM setup_audit_trail WHERE tenant_id = $1 AND target_type = $2 AND target_key = $3 \
             ORDER BY created_at, id",
    )
    .bind(tenant_id(&pool).await)
    .bind(target_type)
    .bind(key)
    .fetch_all(&pool)
    .await
    .unwrap();
    rows.into_iter()
        .map(|r| Entry {
            id: r.id,
            actor: r.actor_id,
            action: r.action,
            section: r.section,
            target_type: r.target_type,
            before: r.before.map(|b| serde_json::from_str(&b).unwrap()),
            after: r.after.map(|a| serde_json::from_str(&a).unwrap()),
            recent: r.recent,
        })
        .collect()
}

async fn total() -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM setup_audit_trail WHERE section = 'navigation'")
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_accepted_mutation_writes_one_row_with_before_and_after() {
    sweep().await;
    let admin = admin().await;
    let actor = sub(&admin);
    let (app, tab) = (slug(), slug());
    create_app(&admin, &app).await.assert_status(201);
    let rows = entries("app", &app).await;
    assert_eq!(rows.len(), 1);
    let e = &rows[0];
    assert_eq!(e.id.get_version_num(), 7, "UUIDv7");
    assert_eq!(e.actor, Some(actor));
    assert_eq!(
        (e.action.as_str(), e.section.as_str()),
        ("create", "navigation")
    );
    assert_eq!(e.target_type, "app");
    assert!(e.recent);
    assert_eq!(e.before, None);
    let after = e.after.as_ref().unwrap();
    assert_eq!(after["slug"], app.as_str());
    assert_eq!(after["label"], "Nav app");
    assert_eq!(after["isActive"], true);

    let path = format!("{ADMIN}/apps/{app}");
    call(
        Method::PATCH,
        &path,
        Some(&admin),
        Some(json!({ "label": "Renamed" })),
    )
    .await
    .assert_status(200);
    // A no-op edit answers 200 and writes nothing.
    call(
        Method::PATCH,
        &path,
        Some(&admin),
        Some(json!({ "label": "Renamed" })),
    )
    .await
    .assert_status(200);
    call(
        Method::PATCH,
        &path,
        Some(&admin),
        Some(json!({ "isActive": false })),
    )
    .await
    .assert_status(200);
    call(
        Method::PATCH,
        &path,
        Some(&admin),
        Some(json!({ "isActive": true })),
    )
    .await
    .assert_status(200);
    let rows = entries("app", &app).await;
    let actions: Vec<&str> = rows.iter().map(|e| e.action.as_str()).collect();
    assert_eq!(actions, ["create", "update", "disable", "enable"]);
    assert_eq!(rows[1].before.as_ref().unwrap()["label"], "Nav app");
    assert_eq!(rows[1].after.as_ref().unwrap()["label"], "Renamed");
    assert_eq!(rows[2].before.as_ref().unwrap()["isActive"], true);
    assert_eq!(rows[2].after.as_ref().unwrap()["isActive"], false);
    assert_eq!(rows[3].after.as_ref().unwrap()["isActive"], true);
    assert!(
        rows.iter()
            .all(|e| e.actor == Some(actor) && e.section == "navigation")
    );

    create_component_tab(&admin, &app, &tab)
        .await
        .assert_status(201);
    let key = format!("{app}.{tab}");
    call(
        Method::PATCH,
        &format!("{path}/tabs/{tab}"),
        Some(&admin),
        Some(json!({ "label": "T2", "config": { "a": 1 } })),
    )
    .await
    .assert_status(200);
    let rows = entries("tab", &key).await;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].action, "create");
    assert_eq!(rows[0].after.as_ref().unwrap()["componentKey"], "NavPage");
    assert_eq!(rows[1].action, "update");
    assert_eq!(rows[1].before.as_ref().unwrap()["config"], json!({}));
    assert_eq!(rows[1].after.as_ref().unwrap()["config"], json!({ "a": 1 }));
    assert_eq!(rows[1].after.as_ref().unwrap()["label"], "T2");

    // Reorders record the lists before and after.
    let second = slug();
    create_component_tab(&admin, &app, &second)
        .await
        .assert_status(201);
    call(
        Method::PUT,
        &format!("{path}/tabs/order"),
        Some(&admin),
        Some(json!({ "slugs": [second, tab] })),
    )
    .await
    .assert_status(200);
    let rows = entries("tab_order", &app).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].action, "reorder");
    assert_eq!(
        rows[0].before.as_ref().unwrap()["slugs"],
        json!([tab, second])
    );
    assert_eq!(
        rows[0].after.as_ref().unwrap()["slugs"],
        json!([second, tab])
    );
    let current: Vec<String> = listing(&admin).await.into_iter().map(|(s, _)| s).collect();
    let mut reversed = current.clone();
    reversed.reverse();
    let before = entries("app_order", "*").await.len();
    call(
        Method::PUT,
        &format!("{ADMIN}/apps/order"),
        Some(&admin),
        Some(json!({ "slugs": reversed })),
    )
    .await
    .assert_status(200);
    let rows = entries("app_order", "*").await;
    assert_eq!(rows.len(), before + 1);
    let last = rows.last().unwrap();
    assert_eq!(last.before.as_ref().unwrap()["slugs"], json!(current));
    assert_eq!(last.after.as_ref().unwrap()["slugs"], json!(reversed));
    sweep().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_rejected_request_writes_no_audit_row() {
    sweep().await;
    let admin = admin().await;
    let (app, tab) = (slug(), slug());
    create_app(&admin, &app).await.assert_status(201);
    create_component_tab(&admin, &app, &tab)
        .await
        .assert_status(201);
    let before = total().await;
    create_app(&admin, &app)
        .await
        .assert_problem(409, "DUPLICATE_APP");
    create_component_tab(&admin, &app, &tab)
        .await
        .assert_problem(409, "DUPLICATE_TAB");
    let bad_tab = json!({ "slug": slug(), "label": "X", "objectApiName": "NoSuchObject" });
    call(
        Method::POST,
        &format!("{ADMIN}/apps/{app}/tabs"),
        Some(&admin),
        Some(bad_tab),
    )
    .await
    .assert_problem(422, "INVALID_OBJECT");
    call(
        Method::PATCH,
        &format!("{ADMIN}/apps/{app}"),
        Some(&admin),
        Some(json!({ "label": "X", "slug": "other" })),
    )
    .await
    .assert_problem(400, "VALIDATION_ERROR");
    call(
        Method::PATCH,
        &format!("{ADMIN}/apps/{app}/tabs/missing"),
        Some(&admin),
        Some(json!({ "label": "X" })),
    )
    .await
    .assert_problem(404, "TAB_NOT_FOUND");
    call(
        Method::PUT,
        &format!("{ADMIN}/apps/{app}/tabs/order"),
        Some(&admin),
        Some(json!({ "slugs": [] })),
    )
    .await
    .assert_problem(422, "INVALID_ORDER");
    assert_eq!(total().await, before);
    sweep().await;
}
