//! Create, read, patch and list of Order records: lines, numbering, price snapshot, totals,
//! read-only `orderNumber` / `status`, tenant isolation.

use super::*;

fn sequence(number: &str) -> (i32, i64) {
    let rest = number.strip_prefix("ORD-").expect(number);
    let (year, n) = rest.split_once('-').expect(number);
    assert!(n.len() >= 3, "{number}");
    (year.parse().unwrap(), n.parse().unwrap())
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn create_stores_lines_a_number_the_price_snapshot_and_the_total() {
    let host = acme();
    let t = admin(&host).await;
    let (p1, p2) = (
        product(&host, &t, 50, 1250).await,
        product(&host, &t, 50, 300).await,
    );
    let order = draft(&host, &t, &[(&p1, 2), (&p2, 3)]).await;
    assert_eq!(order.status_field(), "borrador");
    let (year, _) = sequence(&order.number());
    assert_eq!(year, chrono::Datelike::year(&chrono::Utc::now()));
    let items = order.body["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["productId"], p1.as_str());
    assert_eq!(items[0]["qty"], 2);
    assert_eq!(items[0]["unitPriceCents"], 1250);
    assert_eq!(items[0]["lineTotalCents"], 2500);
    assert_eq!(items[1]["lineTotalCents"], 900);
    assert_eq!(order.body["totalCents"], 3400);
    // The snapshot survives a later price change of the product.
    let path = format!("/api/v1/objects/Product/records/{p1}");
    let body = Some(json!({ "data": { "priceCents": 9999 } }));
    call(Method::PATCH, &host, &path, Some(&t), body)
        .await
        .assert_status(200);
    let again = get_order(&host, &t, &order.id()).await;
    again.assert_status(200);
    assert_eq!(again.body["items"][0]["unitPriceCents"], 1250);
    assert_eq!(again.body["totalCents"], 3400);
    assert_eq!(again.number(), order.number());
    assert_eq!(again.body["items"], order.body["items"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn numbers_grow_per_tenant_and_year() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 10, 100).await;
    let first = draft(&host, &t, &[(&p, 1)]).await;
    let second = draft(&host, &t, &[(&p, 1)]).await;
    let (y1, n1) = sequence(&first.number());
    let (y2, n2) = sequence(&second.number());
    assert_eq!(y1, y2);
    assert!(n2 > n1, "{} then {}", first.number(), second.number());
    // The counter of THIS tenant and year holds at least the last number handed out.
    let last: i64 = sqlx::query_scalar(
        "SELECT c.last_value FROM order_number_counters c JOIN tenants t ON t.id = c.tenant_id \
         WHERE t.slug = 'acme' AND c.year = $1",
    )
    .bind(y2)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert!(last >= n2);
    // Another tenant numbers on its own counter (no shared sequence).
    let g_host = "globex.localhost".to_string();
    let g = admin(&g_host).await;
    let gp = product(&g_host, &g, 10, 100).await;
    let other = draft(&g_host, &g, &[(&gp, 1)]).await;
    let (_, gn) = sequence(&other.number());
    let g_last: i64 = sqlx::query_scalar(
        "SELECT c.last_value FROM order_number_counters c JOIN tenants t ON t.id = c.tenant_id \
         WHERE t.slug = 'globex' AND c.year = $1",
    )
    .bind(y2)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert!(g_last >= gn);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn create_validates_the_lines_and_stores_nothing_when_it_fails() {
    let host = acme();
    let t = admin(&host).await;
    let c = customer(&host, &t).await;
    let p = product(&host, &t, 5, 100).await;
    let name = base("Bad ");
    let post = |body: Value| {
        let (host, t) = (host.clone(), t.clone());
        async move {
            let path = "/api/v1/objects/Order/records";
            call(Method::POST, &host, path, Some(&t), Some(body)).await
        }
    };
    let data = json!({ "Name": name, "customerId": c });
    let line = json!({ "productId": p, "qty": 1 });
    let no_items = post(json!({ "data": data })).await;
    no_items.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(no_items.pointers(), ["/items"]);
    let empty = post(json!({ "data": data, "items": [] })).await;
    empty.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(empty.pointers(), ["/items"]);
    let zero = post(json!({ "data": data, "items": [{ "productId": p, "qty": 0 }] })).await;
    zero.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(zero.pointers(), ["/items/0/qty"]);
    let ghost = Uuid::now_v7().to_string();
    let missing =
        post(json!({ "data": data, "items": [line, { "productId": ghost, "qty": 1 }] })).await;
    missing.assert_problem(404, "PRODUCT_NOT_FOUND");
    assert_eq!(missing.pointers(), ["/items/1/productId"]);
    // A Customer is not a Product.
    let wrong = post(json!({ "data": data, "items": [{ "productId": c, "qty": 1 }] })).await;
    wrong.assert_problem(404, "PRODUCT_NOT_FOUND");
    let no_customer = post(json!({ "data": { "Name": name }, "items": [line] })).await;
    no_customer.assert_problem(400, "VALIDATION_ERROR");
    // Nothing was stored for any of the refused creates.
    let stored: i64 =
        sqlx::query_scalar("SELECT count(*) FROM custom_object_records WHERE data ->> 'Name' = $1")
            .bind(&name)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(stored, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn order_number_and_status_are_read_only_on_create_and_patch() {
    let host = acme();
    let t = admin(&host).await;
    let c = customer(&host, &t).await;
    let p = product(&host, &t, 5, 100).await;
    let items = json!([{ "productId": p, "qty": 1 }]);
    let name = base("RO ");
    for (key, value) in [("orderNumber", "ORD-1999-001"), ("status", "confirmado")] {
        let mut data = json!({ "Name": name, "customerId": c });
        data[key] = json!(value);
        let body = json!({ "data": data, "items": items });
        let path = "/api/v1/objects/Order/records";
        let res = call(Method::POST, &host, path, Some(&t), Some(body)).await;
        res.assert_problem(400, "READ_ONLY_FIELD");
        assert_eq!(res.pointers(), [format!("/data/{key}")]);
    }
    let stored: i64 =
        sqlx::query_scalar("SELECT count(*) FROM custom_object_records WHERE data ->> 'Name' = $1")
            .bind(&name)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(stored, 0);
    let order = draft(&host, &t, &[(&p, 1)]).await;
    let path = format!("/api/v1/objects/Order/records/{}", order.id());
    let patch = |data: Value| {
        let (host, t, path) = (host.clone(), t.clone(), path.clone());
        async move {
            let body = Some(json!({ "data": data }));
            call(Method::PATCH, &host, &path, Some(&t), body).await
        }
    };
    let both = patch(json!({ "status": "enviado", "orderNumber": "ORD-1-1" })).await;
    both.assert_problem(400, "READ_ONLY_FIELD");
    assert_eq!(both.pointers(), ["/data/orderNumber", "/data/status"]);
    assert!(both.body["detail"].as_str().unwrap().contains("read-only"));
    // Lines are not patchable either.
    let body = Some(json!({ "data": { "notes": "x" }, "items": [] }));
    let lines = call(Method::PATCH, &host, &path, Some(&t), body).await;
    lines.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(lines.pointers(), ["/items"]);
    // Nothing changed; a plain field still patches and the response keeps lines and total.
    let after = get_order(&host, &t, &order.id()).await;
    assert_eq!(after.status_field(), "borrador");
    assert_eq!(after.number(), order.number());
    let ok = patch(json!({ "notes": "entregar de tarde" })).await;
    ok.assert_status(200);
    assert_eq!(ok.body["data"]["notes"], "entregar de tarde");
    assert_eq!(ok.number(), order.number());
    assert_eq!(ok.body["items"].as_array().unwrap().len(), 1);
    assert_eq!(ok.body["totalCents"], 100);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_list_answers_orders_and_other_tenants_cannot_reach_them() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 5, 100).await;
    let order = draft(&host, &t, &[(&p, 1)]).await;
    let list = call(
        Method::GET,
        &host,
        "/api/v1/objects/Order/records?limit=100",
        Some(&t),
        None,
    )
    .await;
    list.assert_status(200);
    // Other suites write Order rows directly on this shared tenant: check only this test's order.
    let rows = list.body["items"].as_array().unwrap();
    for r in rows {
        assert!(r.get("items").is_none(), "the list answers plain records");
    }
    let mine = rows
        .iter()
        .find(|r| r["id"] == order.body["id"])
        .expect("the new order is listed");
    assert!(mine["data"].get("orderNumber").is_some(), "{mine}");
    let g_host = "globex.localhost".to_string();
    let g = admin(&g_host).await;
    get_order(&g_host, &g, &order.id())
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    for what in ["confirm", "cancel"] {
        act(&g_host, &g, &order.id(), what, None)
            .await
            .assert_problem(404, "RECORD_NOT_FOUND");
    }
    assert_eq!(
        get_order(&host, &t, &order.id()).await.status_field(),
        "borrador"
    );
}

/// S26: the name of an order is its number; who still sends one keeps it.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_order_without_a_name_is_named_by_its_number() {
    let host = acme();
    let t = admin(&host).await;
    let c = customer(&host, &t).await;
    let p = product(&host, &t, 10, 100).await;
    let path = "/api/v1/objects/Order/records";
    let post = |data: Value| {
        let body = json!({ "data": data, "items": [{ "productId": p, "qty": 1 }] });
        call(Method::POST, &host, path, Some(&t), Some(body))
    };
    for data in [
        json!({ "customerId": c }),
        json!({ "customerId": c, "Name": "  " }),
    ] {
        let res = post(data).await;
        res.assert_status(201);
        assert_eq!(res.body["data"]["Name"], res.number(), "{}", res.body);
    }
    let res = post(json!({ "customerId": c, "Name": "Pedido de mostrador" })).await;
    res.assert_status(201);
    assert_eq!(res.body["data"]["Name"], "Pedido de mostrador");
}
