//! `add-item` and `remove-item`: draft only, stock checked without reserving, at least one line
//! kept, concurrent edits of one order.

use super::*;

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn add_item_appends_a_line_with_its_price_snapshot_and_audits() {
    let host = acme();
    let t = admin(&host).await;
    let (p1, p2) = (
        product(&host, &t, 10, 400).await,
        product(&host, &t, 10, 250).await,
    );
    let order = draft(&host, &t, &[(&p1, 1)]).await;
    let id = order.id();
    let audit = audit_rows(&id).await;
    let res = act(
        &host,
        &t,
        &id,
        "add-item",
        Some(json!({ "productId": p2, "qty": 4 })),
    )
    .await;
    res.assert_status(200);
    let items = res.body["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[1]["productId"], p2.as_str());
    assert_eq!(items[1]["unitPriceCents"], 250);
    assert_eq!(items[1]["lineTotalCents"], 1000);
    assert_eq!(res.body["totalCents"], 1400);
    assert_eq!(res.status_field(), "borrador");
    assert_eq!(audit_rows(&id).await, audit + 1);
    // Nothing is reserved by adding.
    assert_eq!(stock_of(&p2).await, Some(10));
    assert_eq!(order_movements(&id).await, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn add_item_refuses_missing_products_short_stock_and_bad_bodies() {
    let host = acme();
    let t = admin(&host).await;
    let (p, scarce) = (
        product(&host, &t, 10, 100).await,
        product(&host, &t, 2, 100).await,
    );
    let order = draft(&host, &t, &[(&p, 1)]).await;
    let id = order.id();
    let ghost = Uuid::now_v7().to_string();
    act(
        &host,
        &t,
        &id,
        "add-item",
        Some(json!({ "productId": ghost, "qty": 1 })),
    )
    .await
    .assert_problem(404, "PRODUCT_NOT_FOUND");
    let short = act(
        &host,
        &t,
        &id,
        "add-item",
        Some(json!({ "productId": scarce, "qty": 3 })),
    )
    .await;
    short.assert_problem(409, "STOCK_INSUFFICIENT");
    assert_eq!(short.pointers(), [format!("/products/{scarce}")]);
    for bad in [
        json!({ "productId": p, "qty": 0 }),
        json!({ "productId": p, "qty": 1.5 }),
        json!({ "productId": "x", "qty": 1 }),
        json!({ "productId": p, "qty": 1, "extra": true }),
        json!({}),
    ] {
        act(&host, &t, &id, "add-item", Some(bad))
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    let after = get_order(&host, &t, &id).await;
    assert_eq!(after.body["items"].as_array().unwrap().len(), 1);
    assert_eq!(after.body["totalCents"], 100);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn remove_item_keeps_one_line_and_finds_only_lines_of_the_order() {
    let host = acme();
    let t = admin(&host).await;
    let (p1, p2) = (
        product(&host, &t, 10, 100).await,
        product(&host, &t, 10, 200).await,
    );
    let order = draft(&host, &t, &[(&p1, 1), (&p2, 2)]).await;
    let id = order.id();
    let first = order.body["items"][0]["id"].as_str().unwrap().to_string();
    let second = order.body["items"][1]["id"].as_str().unwrap().to_string();
    let other = draft(&host, &t, &[(&p1, 1)]).await;
    let foreign = other.body["items"][0]["id"].as_str().unwrap().to_string();
    // A line of another order is not found (the rule order is TS': emptiness first, then lookup).
    act(
        &host,
        &t,
        &id,
        "remove-item",
        Some(json!({ "itemId": foreign })),
    )
    .await
    .assert_problem(404, "ORDER_ITEM_NOT_FOUND");
    act(
        &host,
        &t,
        &id,
        "remove-item",
        Some(json!({ "itemId": "nope" })),
    )
    .await
    .assert_problem(400, "VALIDATION_ERROR");
    let audit = audit_rows(&id).await;
    let res = act(
        &host,
        &t,
        &id,
        "remove-item",
        Some(json!({ "itemId": first })),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["items"].as_array().unwrap().len(), 1);
    assert_eq!(res.body["items"][0]["id"], second.as_str());
    assert_eq!(res.body["totalCents"], 400);
    assert_eq!(audit_rows(&id).await, audit + 1);
    act(
        &host,
        &t,
        &id,
        "remove-item",
        Some(json!({ "itemId": second })),
    )
    .await
    .assert_problem(400, "ORDER_EMPTY");
    assert_eq!(
        get_order(&host, &t, &id).await.body["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        get_order(&host, &t, &other.id()).await.body["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn lines_can_only_change_in_borrador() {
    let host = acme();
    let t = admin(&host).await;
    let (p1, p2) = (
        product(&host, &t, 50, 100).await,
        product(&host, &t, 50, 100).await,
    );
    let paths: [&[&str]; 4] = [
        &["confirm"],
        &["confirm", "ship"],
        &["confirm", "ship", "deliver"],
        &["cancel"],
    ];
    for walk in paths {
        let order = draft(&host, &t, &[(&p1, 1), (&p2, 1)]).await;
        let id = order.id();
        let line = order.body["items"][0]["id"].as_str().unwrap().to_string();
        for what in walk {
            act(&host, &t, &id, what, None).await.assert_status(200);
        }
        refuse(&host, &t, &id, &line, &p1).await;
        let after = get_order(&host, &t, &id).await;
        assert_eq!(after.body["items"].as_array().unwrap().len(), 2, "{walk:?}");
    }
}

async fn refuse(host: &str, t: &str, id: &str, line: &str, product: &str) {
    act(
        host,
        t,
        id,
        "add-item",
        Some(json!({ "productId": product, "qty": 1 })),
    )
    .await
    .assert_problem(409, "INVALID_STATE_TRANSITION");
    act(host, t, id, "remove-item", Some(json!({ "itemId": line })))
        .await
        .assert_problem(409, "INVALID_STATE_TRANSITION");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn concurrent_line_edits_of_one_order_all_land_with_distinct_positions() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 100, 100).await;
    let order = draft(&host, &t, &[(&p, 1)]).await;
    let id = order.id();
    let mut tasks = Vec::new();
    for _ in 0..8 {
        let (host, t, id, p) = (host.clone(), t.clone(), id.clone(), p.clone());
        tasks.push(tokio::spawn(async move {
            act(
                &host,
                &t,
                &id,
                "add-item",
                Some(json!({ "productId": p, "qty": 1 })),
            )
            .await
        }));
    }
    for task in tasks {
        task.await.unwrap().assert_status(200);
    }
    let (lines, distinct): (i64, i64) = sqlx::query_as(
        "SELECT count(*), count(DISTINCT position) FROM order_items WHERE order_id = $1",
    )
    .bind(id.parse::<Uuid>().unwrap())
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!((lines, distinct), (9, 9));
    assert_eq!(get_order(&host, &t, &id).await.body["totalCents"], 900);
}
