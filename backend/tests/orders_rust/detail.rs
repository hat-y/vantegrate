//! sellium-records S7-S11: what the lines of an order say about their products, the change of a
//! quantity, the totals of the list of orders and the list of low-stock products.

use super::*;

fn lines(res: &Res) -> &Vec<Value> {
    res.body["items"].as_array().expect("items")
}

fn line_id(res: &Res, i: usize) -> String {
    lines(res)[i]["id"].as_str().unwrap().to_string()
}

async fn set_qty(host: &str, t: &str, order: &str, item: &str, qty: Value) -> Res {
    let body = json!({ "itemId": item, "qty": qty });
    act(host, t, order, "set-qty", Some(body)).await
}

async fn named(host: &str, t: &str, name: &str, sku: &str, stock: i64) -> String {
    let data = json!({ "Name": name, "sku": sku, "stock": stock, "priceCents": 500 });
    let res = record(host, t, "Product", data).await;
    res.assert_status(201);
    res.id()
}

async fn patch(host: &str, t: &str, object: &str, id: &str, data: Value) {
    let path = format!("/api/v1/objects/{object}/records/{id}");
    let body = Some(json!({ "data": data }));
    call(Method::PATCH, host, &path, Some(t), body)
        .await
        .assert_status(200);
}

/// The record of `id` as the list of its object answers it.
async fn listed(host: &str, t: &str, query: &str, id: &str) -> Option<Value> {
    let path = format!("/api/v1/objects/{query}");
    let res = call(Method::GET, host, &path, Some(t), None).await;
    res.assert_status(200);
    res.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .cloned()
}

async fn delete(host: &str, t: &str, object: &str, id: &str) {
    let path = format!("/api/v1/objects/{object}/records/{id}/delete");
    call(Method::POST, host, &path, Some(t), Some(json!({})))
        .await
        .assert_status(204);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_lines_name_their_product_with_sku_and_what_there_is() {
    let host = acme();
    let t = admin(&host).await;
    let (name, sku) = (base("Taladro "), base("SKU-"));
    let p = named(&host, &t, &name, &sku, 7).await;
    let order = draft(&host, &t, &[(&p, 2)]).await;
    let line = &lines(&order)[0];
    assert_eq!(line["productName"], name.as_str());
    assert_eq!(line["productSku"], sku.as_str());
    assert_eq!(line["available"], 7);
    assert!(line.get("productDeleted").is_none(), "{line}");
    assert!(order.body.get("stockShort").is_none(), "{}", order.body);

    // The stock changed since the order was written.
    patch(&host, &t, "Product", &p, json!({ "stock": 1 })).await;
    let now = get_order(&host, &t, &order.id()).await;
    assert_eq!(lines(&now)[0]["available"], 1);
    assert_eq!(now.body["stockShort"], true);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_product_on_two_lines_is_short_by_their_sum_and_only_a_draft_says_so() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 5, 100).await;
    let fits = draft(&host, &t, &[(&p, 3), (&p, 2)]).await;
    assert!(fits.body.get("stockShort").is_none(), "{}", fits.body);
    let short = draft(&host, &t, &[(&p, 3), (&p, 3)]).await;
    assert_eq!(short.body["stockShort"], true);
    act(&host, &t, &fits.id(), "confirm", None)
        .await
        .assert_status(200);
    let confirmed = get_order(&host, &t, &fits.id()).await;
    assert_eq!(lines(&confirmed)[0]["available"], 0);
    assert!(confirmed.body.get("stockShort").is_none());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_deleted_product_keeps_its_line_and_is_marked() {
    let host = acme();
    let t = admin(&host).await;
    let name = base("Lijadora ");
    let p = named(&host, &t, &name, &base("SKU-"), 7).await;
    let order = draft(&host, &t, &[(&p, 2)]).await;
    delete(&host, &t, "Product", &p).await;
    let now = get_order(&host, &t, &order.id()).await;
    now.assert_status(200);
    assert_eq!(lines(&now)[0]["productName"], name.as_str());
    assert_eq!(lines(&now)[0]["productDeleted"], true);
    assert_eq!(lines(&now)[0]["lineTotalCents"], 1000);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn each_missing_permission_takes_away_only_what_it_guards() {
    let host = acme();
    let t = admin(&host).await;
    let p = named(&host, &t, &base("Casco "), &base("SKU-"), 1).await;
    let order = draft(&host, &t, &[(&p, 2)]).await;
    let all = [
        "orders:read",
        "orders:view_all",
        "orders.status:read",
        "products:read",
        "products:view_all",
        "products.sku:read",
        "products.stock:read",
    ];
    let cases: [(&str, &[&str]); 4] = [
        ("", &["productName", "productSku", "available"]),
        ("products.stock:read", &["productName", "productSku"]),
        ("products.sku:read", &["productName", "available"]),
        ("products:read", &[]),
    ];
    for (without, kept) in cases {
        let user = new_user(&host, &t).await;
        let grants: Vec<String> = all
            .iter()
            .filter(|g| **g != without)
            .map(|g| g.to_string())
            .collect();
        grant(&host, &t, &user, &grants).await;
        let res = get_order(&host, &user, &order.id()).await;
        res.assert_status(200);
        for key in ["productName", "productSku", "available"] {
            assert_eq!(
                lines(&res)[0].get(key).is_some(),
                kept.contains(&key),
                "without {without}: {key} in {}",
                res.body
            );
        }
        assert_eq!(res.body["stockShort"], true, "without {without}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn set_qty_changes_one_line_at_the_price_it_was_added_at() {
    let host = acme();
    let t = admin(&host).await;
    let (p1, p2) = (
        product(&host, &t, 10, 400).await,
        product(&host, &t, 10, 250).await,
    );
    let order = draft(&host, &t, &[(&p1, 1), (&p2, 2)]).await;
    let (id, first) = (order.id(), line_id(&order, 0));
    patch(&host, &t, "Product", &p1, json!({ "priceCents": 999 })).await;
    let audit = audit_rows(&id).await;

    let res = set_qty(&host, &t, &id, &first, json!(3)).await;
    res.assert_status(200);
    assert_eq!(lines(&res)[0]["id"], first.as_str());
    assert_eq!(lines(&res)[0]["qty"], 3);
    assert_eq!(lines(&res)[0]["unitPriceCents"], 400);
    assert_eq!(lines(&res)[1]["qty"], 2);
    assert_eq!(res.body["totalCents"], 1700);
    assert_eq!(audit_rows(&id).await, audit + 1);
    assert_eq!(stock_of(&p1).await, Some(10));
    assert_eq!(order_movements(&id).await, 0);

    // The same number again writes nothing.
    set_qty(&host, &t, &id, &first, json!(3))
        .await
        .assert_status(200);
    assert_eq!(audit_rows(&id).await, audit + 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn set_qty_takes_one_up_to_the_largest_quantity_and_nothing_else() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 2, 100).await;
    let order = draft(&host, &t, &[(&p, 2)]).await;
    let (id, item) = (order.id(), line_id(&order, 0));
    for bad in [
        json!(0),
        json!(-1),
        json!(1.5),
        json!(2147483648_i64),
        json!("3"),
    ] {
        set_qty(&host, &t, &id, &item, bad)
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    for body in [
        json!({ "itemId": item }),
        json!({ "qty": 1 }),
        json!({ "itemId": item, "qty": 1, "unitPriceCents": 1 }),
    ] {
        act(&host, &t, &id, "set-qty", Some(body))
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    assert_eq!(lines(&get_order(&host, &t, &id).await)[0]["qty"], 2);
    // A draft reserves nothing: it may ask for more than there is, and confirming refuses.
    let most = set_qty(&host, &t, &id, &item, json!(2147483647_i64)).await;
    most.assert_status(200);
    assert_eq!(most.body["stockShort"], true);
    act(&host, &t, &id, "confirm", None)
        .await
        .assert_problem(409, "STOCK_INSUFFICIENT");
    let one = set_qty(&host, &t, &id, &item, json!(1)).await;
    assert_eq!(lines(&one)[0]["qty"], 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn set_qty_only_in_draft_and_only_on_a_line_of_the_order() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 50, 100).await;
    let other = draft(&host, &t, &[(&p, 1)]).await;
    let paths: [&[&str]; 4] = [
        &["confirm"],
        &["confirm", "ship"],
        &["confirm", "ship", "deliver"],
        &["cancel"],
    ];
    for walk in paths {
        let order = draft(&host, &t, &[(&p, 1)]).await;
        let (id, item) = (order.id(), line_id(&order, 0));
        set_qty(&host, &t, &id, &line_id(&other, 0), json!(2))
            .await
            .assert_problem(404, "ORDER_ITEM_NOT_FOUND");
        for what in walk {
            act(&host, &t, &id, what, None).await.assert_status(200);
        }
        set_qty(&host, &t, &id, &item, json!(2))
            .await
            .assert_problem(409, "INVALID_STATE_TRANSITION");
        assert_eq!(lines(&get_order(&host, &t, &id).await)[0]["qty"], 1);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn set_qty_needs_orders_edit_and_write_access_to_the_order() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 50, 100).await;
    let order = draft(&host, &t, &[(&p, 1)]).await;
    let (id, item) = (order.id(), line_id(&order, 0));
    let reader = new_user(&host, &t).await;
    grant_on(&host, &t, &reader, "orders", &["read", "view_all"]).await;
    set_qty(&host, &reader, &id, &item, json!(2))
        .await
        .assert_problem(403, "FORBIDDEN");
    let editor = new_user(&host, &t).await;
    grant_on(&host, &t, &editor, "orders", &["read", "edit"]).await;
    set_qty(&host, &editor, &id, &item, json!(2))
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    assert_eq!(lines(&get_order(&host, &t, &id).await)[0]["qty"], 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn two_people_editing_one_draft_both_land_and_a_removed_line_is_not_found() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 100, 100).await;
    let order = draft(&host, &t, &[(&p, 1), (&p, 1), (&p, 1)]).await;
    let id = order.id();
    let (a, b, c) = (line_id(&order, 0), line_id(&order, 1), line_id(&order, 2));
    let (one, two) = tokio::join!(
        set_qty(&host, &t, &id, &a, json!(5)),
        set_qty(&host, &t, &id, &b, json!(7)),
    );
    one.assert_status(200);
    two.assert_status(200);
    let body = json!({ "itemId": c });
    act(&host, &t, &id, "remove-item", Some(body))
        .await
        .assert_status(200);
    set_qty(&host, &t, &id, &c, json!(2))
        .await
        .assert_problem(404, "ORDER_ITEM_NOT_FOUND");
    let after = get_order(&host, &t, &id).await;
    let qty: Vec<i64> = lines(&after)
        .iter()
        .map(|l| l["qty"].as_i64().unwrap())
        .collect();
    assert_eq!(qty, [5, 7]);
    assert_eq!(after.body["totalCents"], 1200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_list_of_orders_answers_products_and_total_and_no_total_when_mixed() {
    let host = acme();
    let t = admin(&host).await;
    let (p1, p2) = (
        product(&host, &t, 10, 400).await,
        product(&host, &t, 10, 250).await,
    );
    let buyer = customer(&host, &t).await;
    let one = make_order(&host, &t, &buyer, &[(&p1, 2), (&p2, 1)]).await;
    let mixed = make_order(&host, &t, &buyer, &[(&p1, 1), (&p2, 1)]).await;
    let empty = make_order(&host, &t, &buyer, &[(&p1, 1)]).await;
    let pool = sql().await;
    sqlx::query("UPDATE order_items SET currency = 'USD' WHERE order_id = $1 AND position = 1")
        .bind(mixed.id().parse::<Uuid>().unwrap())
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM order_items WHERE order_id = $1")
        .bind(empty.id().parse::<Uuid>().unwrap())
        .execute(&pool)
        .await
        .unwrap();
    let query = format!("Order/records?legacy=offset&filter[customerId]={buyer}");
    let row = listed(&host, &t, &query, &one.id()).await.unwrap();
    assert_eq!(row["data"]["lineCount"], 2);
    assert_eq!(row["data"]["totalCents"], 1050);
    assert_eq!(row["data"]["currency"], "ARS");
    let row = listed(&host, &t, &query, &mixed.id()).await.unwrap();
    assert_eq!(row["data"]["lineCount"], 2);
    assert_eq!(row["data"]["totalCents"], Value::Null);
    assert_eq!(row["data"]["totals"].as_array().unwrap().len(), 2);
    let row = listed(&host, &t, &query, &empty.id()).await.unwrap();
    assert_eq!(row["data"]["lineCount"], 0);
    assert_eq!(row["data"]["totals"], json!([]));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_products_list_narrows_to_low_stock_as_the_panel_counts_it() {
    let host = acme();
    let t = admin(&host).await;
    let tag = base("Low ");
    let mut made = Vec::new();
    for (suffix, stock, min, status) in [
        ("short", 1, 2, "activo"),
        ("at", 2, 2, "activo"),
        ("over", 3, 2, "activo"),
        ("nomin", 0, 0, "activo"),
        ("off", 1, 2, "inactivo"),
    ] {
        let data = json!({ "Name": format!("{tag}{suffix}"), "stock": stock, "minStock": min,
            "status": status, "priceCents": 1 });
        let res = record(&host, &t, "Product", data).await;
        res.assert_status(201);
        made.push(res.id());
    }
    let query = format!(
        "Product/records?legacy=offset&pageSize=100&lowStock=true&filter[Name__like]={}%25",
        tag.trim()
    );
    let mut found = Vec::new();
    for id in &made {
        found.push(listed(&host, &t, &query, id).await.is_some());
    }
    assert_eq!(found, [true, true, false, false, false]);
    let path = "/api/v1/objects/Customer/records?lowStock=true";
    call(Method::GET, &host, path, Some(&t), None)
        .await
        .assert_status(400);
}

/// sellium-records X5: the list orders and finds orders by their number, not their `Name`.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_list_of_orders_sorts_and_searches_by_the_order_number() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 10, 100).await;
    let buyer = customer(&host, &t).await;
    let mut ids = Vec::new();
    let mut numbers = Vec::new();
    for _ in 0..3 {
        let res = make_order(&host, &t, &buyer, &[(&p, 1)]).await;
        res.assert_status(201);
        ids.push(res.id());
        numbers.push(res.number());
    }
    // Names in the opposite order, and a number past the three digits.
    let pool = sql().await;
    let long = format!(
        "{}-{}",
        &numbers[2][..8],
        4_000_000_000_u64 + u64::from(Uuid::now_v7().as_u128() as u32)
    );
    numbers[2] = long.clone();
    for (i, name) in ["Pedido 9", "Pedido 5", "Pedido 1"].iter().enumerate() {
        sqlx::query(
            "UPDATE custom_object_records SET data = data || \
             jsonb_build_object('Name', $2::text, 'orderNumber', $3::text) WHERE id = $1",
        )
        .bind(ids[i].parse::<Uuid>().unwrap())
        .bind(name)
        .bind(&numbers[i])
        .execute(&pool)
        .await
        .unwrap();
    }
    let found = |query: String| {
        let (host, t) = (host.clone(), t.clone());
        async move {
            let path = format!("/api/v1/objects/Order/records?{query}");
            let res = call(Method::GET, &host, &path, Some(&t), None).await;
            res.assert_status(200);
            res.body["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| r["id"].as_str().unwrap().to_string())
                .collect::<Vec<_>>()
        }
    };
    let filter = format!("filter[customerId]={buyer}");
    let sorted = found(format!("legacy=offset&sort=Name&{filter}")).await;
    assert_eq!(sorted, ids);
    let back = found(format!("legacy=offset&sort=-Name&{filter}")).await;
    assert_eq!(back, [ids[2].clone(), ids[1].clone(), ids[0].clone()]);
    // Paged by cursor, the same order.
    let path = format!("/api/v1/objects/Order/records?limit=2&sort=Name&{filter}");
    let first = call(Method::GET, &host, &path, Some(&t), None).await;
    let cursor = first.body["nextCursor"].as_str().expect("a next page");
    let rest = found(format!("limit=2&sort=Name&{filter}&cursor={cursor}")).await;
    assert_eq!(rest, ids[2..]);
    assert_eq!(found(format!("q={long}")).await, [ids[2].clone()]);
}
