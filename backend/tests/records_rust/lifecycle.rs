//! Soft delete and restore, the audit rows, `fields=` projection and Order records
//! (ADR-0001 D29, S27).

use super::rules::setup;
use super::*;

async fn audit_rows(
    record: &str,
) -> Vec<(
    String,
    Option<Value>,
    Option<Value>,
    Option<Uuid>,
    i32,
    String,
)> {
    sqlx::query_as(
        "SELECT operation, old_value, new_value, actor_id, object_version, target_type \
         FROM custom_object_record_audit WHERE record_id = $1 ORDER BY created_at, id",
    )
    .bind(record.parse::<Uuid>().unwrap())
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn soft_delete_keeps_the_row_and_restore_brings_it_back_for_the_actor() {
    let (host, t, obj) = setup().await;
    let manager = new_user(&host, &t).await;
    grant_on(
        &host,
        &t,
        &manager,
        &resource(&obj),
        &["read", "delete", "modify_all"],
    )
    .await;
    let id = id_of(&create(&host, &t, &obj, json!({ "Name": "A", "Tx": "abc" })).await);
    let uuid: Uuid = id.parse().unwrap();
    let row = |what: &'static str| async move {
        sqlx::query_as::<_, (Option<Uuid>, Option<Uuid>, bool, bool)>(&format!(
            "SELECT owner_id, last_modified_by, deleted_at IS NOT NULL, {what} FROM custom_object_records WHERE id = $1"
        ))
        .bind(uuid)
        .fetch_one(&sql().await)
        .await
        .unwrap()
    };

    action(&host, &manager, &obj, &id, "delete")
        .await
        .assert_status(204);
    let (owner, last, deleted, _) = row("data = '{\"Name\":\"A\",\"Tx\":\"abc\"}'::jsonb").await;
    assert!(deleted);
    assert_eq!(
        (owner, last),
        (Some(sub(&t)), Some(sub(&t))),
        "delete keeps the last editor"
    );
    assert!(row("true").await.3, "the row and its data are kept");
    for res in [
        get(&host, &manager, &obj, &id).await,
        patch(&host, &t, &obj, &id, json!({ "Tx": "xyz" })).await,
    ] {
        res.assert_problem(404, "RECORD_NOT_FOUND");
    }
    action(&host, &t, &obj, &id, "delete")
        .await
        .assert_problem(409, "RECORD_ALREADY_DELETED");
    action(&host, &manager, &obj, &id, "delete")
        .await
        .assert_problem(409, "RECORD_ALREADY_DELETED");

    action(&host, &manager, &obj, &id, "restore")
        .await
        .assert_status(204);
    let (owner, last, deleted, _) = row("true").await;
    assert!(!deleted);
    assert_eq!(
        (owner, last),
        (Some(sub(&t)), Some(sub(&manager))),
        "restore records its actor"
    );
    action(&host, &manager, &obj, &id, "restore")
        .await
        .assert_problem(409, "RECORD_NOT_ACTIVE_DELETED");
    let back = get(&host, &t, &obj, &id).await;
    assert_eq!(
        back.body["data"],
        json!({ "Name": "A", "Tx": "abc", "Level": "L1" })
    );
    assert!(back.body["deletedAt"].is_null());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_disabled_object_has_no_usable_records_until_it_is_restored() {
    let (host, t, obj) = setup().await;
    let id = id_of(&create(&host, &t, &obj, json!({ "Name": "A" })).await);
    let oid = obj["id"].as_str().unwrap();
    let off = format!("{ADMIN_PATH}/objects/{oid}/disable");
    call(Method::POST, &host, &off, Some(&t), None)
        .await
        .assert_status(204);
    for res in [
        get(&host, &t, &obj, &id).await,
        create(&host, &t, &obj, json!({ "Name": "B" })).await,
        patch(&host, &t, &obj, &id, json!({ "Name": "B" })).await,
        action(&host, &t, &obj, &id, "delete").await,
        action(&host, &t, &obj, &id, "restore").await,
    ] {
        res.assert_problem(404, "OBJECT_NOT_FOUND");
    }
    let on = format!("{ADMIN_PATH}/objects/{oid}/restore");
    call(Method::POST, &host, &on, Some(&t), None)
        .await
        .assert_status(204);
    get(&host, &t, &obj, &id).await.assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_write_appends_one_audit_row_with_the_full_snapshot_and_the_actor() {
    let (host, t, obj) = setup().await;
    let actor = sub(&t);
    // Field creation bumped the object version: the audit rows copy the CURRENT one.
    let current = format!("{ADMIN_PATH}/objects/{}", obj["id"].as_str().unwrap());
    let current = call(Method::GET, &host, &current, Some(&t), None).await;
    let version = current.body["version"].as_i64().unwrap() as i32;
    let id = id_of(&create(&host, &t, &obj, json!({ "Name": "A", "Tx": "abc" })).await);
    let v0 = json!({ "Name": "A", "Tx": "abc", "Level": "L1" });
    let v1 = json!({ "Name": "A", "Tx": "xyz", "Level": "L1" });
    patch(&host, &t, &obj, &id, json!({ "Tx": "xyz" }))
        .await
        .assert_status(200);
    // Rejected writes and no-op patches leave no trace.
    patch(&host, &t, &obj, &id, json!({ "Tx": "xyz" }))
        .await
        .assert_status(200);
    patch(&host, &t, &obj, &id, json!({ "Qty": 99 }))
        .await
        .assert_status(400);
    action(&host, &t, &obj, &id, "restore")
        .await
        .assert_status(409);
    action(&host, &t, &obj, &id, "delete")
        .await
        .assert_status(204);
    action(&host, &t, &obj, &id, "delete")
        .await
        .assert_status(409);
    action(&host, &t, &obj, &id, "restore")
        .await
        .assert_status(204);

    let rows = audit_rows(&id).await;
    let ops: Vec<&str> = rows.iter().map(|r| r.0.as_str()).collect();
    assert_eq!(ops, ["create", "update", "delete", "restore"]);
    assert_eq!(
        (rows[0].1.clone(), rows[0].2.clone()),
        (None, Some(v0.clone()))
    );
    assert_eq!(
        (rows[1].1.clone(), rows[1].2.clone()),
        (Some(v0), Some(v1.clone()))
    );
    assert_eq!(
        (rows[2].1.clone(), rows[2].2.clone()),
        (Some(v1.clone()), None)
    );
    assert_eq!((rows[3].1.clone(), rows[3].2.clone()), (None, Some(v1)));
    for row in &rows {
        assert_eq!(
            (row.3, row.4, row.5.as_str()),
            (Some(actor), version, "record")
        );
    }
    // Failed creation: no record, no audit row for it.
    let before: i64 = sqlx::query_scalar("SELECT count(*) FROM custom_object_record_audit WHERE object_id = $1 AND target_type = 'record'")
        .bind(obj["id"].as_str().unwrap().parse::<Uuid>().unwrap()).fetch_one(&sql().await).await.unwrap();
    create(&host, &t, &obj, json!({ "Name": "x", "Qty": 99 }))
        .await
        .assert_status(400);
    let after: i64 = sqlx::query_scalar("SELECT count(*) FROM custom_object_record_audit WHERE object_id = $1 AND target_type = 'record'")
        .bind(obj["id"].as_str().unwrap().parse::<Uuid>().unwrap()).fetch_one(&sql().await).await.unwrap();
    assert_eq!((before, after), (4, 4));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_fields_query_narrows_data_and_always_keeps_name() {
    let (host, t, obj) = setup().await;
    let id = id_of(
        &create(
            &host,
            &t,
            &obj,
            json!({ "Name": "A", "Tx": "abc", "Qty": 2 }),
        )
        .await,
    );
    let path = format!("{}/{id}", records(&obj));
    let with = |q: &str| {
        let url = format!("{path}?fields={q}");
        let (host, t) = (host.clone(), t.clone());
        async move { call(Method::GET, &host, &url, Some(&t), None).await }
    };
    assert_eq!(
        with("Tx").await.body["data"],
        json!({ "Name": "A", "Tx": "abc" })
    );
    assert_eq!(
        with("Qty,Tx__c,Qty").await.body["data"],
        json!({ "Name": "A", "Tx": "abc", "Qty": 2 })
    );
    assert_eq!(
        with("").await.body["data"],
        json!({ "Name": "A", "Tx": "abc", "Qty": 2, "Level": "L1" })
    );
    for bad in ["Nope", "Tx,Nope", "%00", "id"] {
        with(bad).await.assert_problem(422, "INVALID_FIELD");
    }
    let many: Vec<String> = (0..51).map(|i| format!("F{i}")).collect();
    with(&many.join(","))
        .await
        .assert_problem(422, "INVALID_FIELDS_LIMIT");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn order_records_use_the_generic_routes_and_need_lines_to_be_created() {
    let host = host("acme");
    let t = admin(&host).await; // the fixture admin holds every orders action
    let order = call(
        Method::GET,
        &host,
        "/api/v1/objects/Order/schema",
        Some(&t),
        None,
    )
    .await;
    order.assert_status(200);
    let obj = order.body["object"].clone();
    assert_eq!(resource(&obj), "orders");
    let id = Uuid::now_v7().to_string();
    // The bridge answer (422 ORDER_BRIDGE_PENDING, T12) is gone: every route answers like any
    // other object. Other suites write Order rows on this shared tenant, so the refused calls
    // are checked by comparing the record count before and after.
    let oid: Uuid = obj["id"].as_str().unwrap().parse().unwrap();
    let pool = sql().await;
    let count = "SELECT count(*) FROM custom_object_records WHERE object_id = $1";
    let before: i64 = sqlx::query_scalar(count)
        .bind(oid)
        .fetch_one(&pool)
        .await
        .unwrap();
    get(&host, &t, &obj, &id)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    patch(&host, &t, &obj, &id, json!({ "Name": "o" }))
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    for what in ["delete", "restore"] {
        action(&host, &t, &obj, &id, what)
            .await
            .assert_problem(404, "RECORD_NOT_FOUND");
    }
    // An order is created with at least one line (`items`): without it, 400 at `/items`.
    let customer = create(
        &host,
        &t,
        &json!({ "apiName": "Customer" }),
        json!({ "Name": "lifecycle customer" }),
    )
    .await;
    let customer_id = id_of(&customer);
    let no_lines = create(
        &host,
        &t,
        &obj,
        json!({ "Name": "o", "customerId": customer_id }),
    )
    .await;
    no_lines.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(no_lines.pointers(), ["/items"]);
    let after: i64 = sqlx::query_scalar(count)
        .bind(oid)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(after, before);
    // The capability is still checked first.
    let nobody = new_user(&host, &t).await;
    create(&host, &nobody, &obj, json!({ "Name": "o" }))
        .await
        .assert_problem(403, "FORBIDDEN");
}
