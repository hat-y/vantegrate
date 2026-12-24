//! One stock number (sellium-records S1-S5): the ledger, mirrored in the record's `stock`.

use super::*;

const ADJUST: &str = "tool.sellium-stock-adjust:execute";

async fn adjust(host: &str, t: &str, product: &str, body: Value) -> Res {
    let path = format!("/api/v1/sellium/products/{product}/stock-adjustments");
    call(Method::POST, host, &path, Some(t), Some(body)).await
}

async fn movements(host: &str, t: &str, product: &str, query: &str) -> Res {
    let path = format!("/api/v1/sellium/products/{product}/stock-movements{query}");
    call(Method::GET, host, &path, Some(t), None).await
}

async fn patch_product(host: &str, t: &str, product: &str, data: Value) -> Res {
    let path = format!("/api/v1/objects/Product/records/{product}");
    let body = Some(json!({ "data": data }));
    call(Method::PATCH, host, &path, Some(t), body).await
}

async fn record_stock(host: &str, t: &str, product: &str) -> Value {
    let path = format!("/api/v1/objects/Product/records/{product}");
    let res = call(Method::GET, host, &path, Some(t), None).await;
    res.assert_status(200);
    res.body["data"]["stock"].clone()
}

/// Leaves a product as one from before the ledger: only the record says a number.
async fn forget_ledger(product: &str) {
    for table in ["stock_movements", "product_stock"] {
        sqlx::query(&format!("DELETE FROM {table} WHERE product_id = $1"))
            .bind(product.parse::<Uuid>().unwrap())
            .execute(&sql().await)
            .await
            .unwrap();
    }
}

/// The record says what the ledger says, and returns it.
async fn one_number(host: &str, t: &str, product: &str) -> i64 {
    let ledger_says = stock_of(product).await.map(i64::from);
    let record_says = record_stock(host, t, product).await;
    assert_eq!(record_says.as_i64(), ledger_says, "{product}");
    let sum: i64 = ledger(product)
        .await
        .iter()
        .map(|(d, _)| i64::from(*d))
        .sum();
    assert_eq!(Some(sum), ledger_says, "the movements add up to {product}");
    ledger_says.unwrap()
}

fn entries(res: &Res) -> Vec<(String, i64, i64)> {
    res.body["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|m| {
            (
                m["reason"].as_str().unwrap().to_string(),
                m["change"].as_i64().unwrap(),
                m["quantity"].as_i64().unwrap(),
            )
        })
        .collect()
}

fn entry(reason: &str, change: i64, quantity: i64) -> (String, i64, i64) {
    (reason.to_string(), change, quantity)
}

/// A category, so the product shows in the public catalog.
async fn catalog_product(host: &str, t: &str, stock: i64) -> (String, String) {
    let slug = base("cat-");
    let category = record(host, t, "Category", json!({ "Name": slug, "slug": slug })).await;
    category.assert_status(201);
    let name = base("Prod ");
    let slug = base("prod-");
    let data = json!({ "Name": name, "slug": slug, "stock": stock, "priceCents": 100,
                       "minStock": 1000, "familyId": category.id() });
    let made = record(host, t, "Product", data).await;
    made.assert_status(201);
    (made.id(), slug)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_number_typed_in_the_record_is_the_one_an_order_sells_from() {
    let host = acme();
    let t = admin(&host).await;
    let (p, slug) = catalog_product(&host, &t, 25).await;
    let first = draft(&host, &t, &[(&p, 5)]).await.id();
    act(&host, &t, &first, "confirm", None)
        .await
        .assert_status(200);
    assert_eq!(one_number(&host, &t, &p).await, 20);

    let set = patch_product(&host, &t, &p, json!({ "stock": 100 })).await;
    set.assert_status(200);
    assert_eq!(set.body["data"]["stock"], 100);
    assert_eq!(one_number(&host, &t, &p).await, 100);
    let second = draft(&host, &t, &[(&p, 50)]).await.id();
    act(&host, &t, &second, "confirm", None)
        .await
        .assert_status(200);
    assert_eq!(one_number(&host, &t, &p).await, 50);

    let listed = call(
        Method::GET,
        &host,
        &format!("/api/products/{slug}"),
        None,
        None,
    )
    .await;
    listed.assert_status(200);
    assert_eq!(listed.body["stock"], 50, "catalog");
    assert_eq!(
        ledger(&p)
            .await
            .iter()
            .map(|(d, r)| (*d, r.as_str()))
            .collect::<Vec<_>>(),
        [
            (25, "seed"),
            (-5, "confirm"),
            (80, "count"),
            (-50, "confirm")
        ]
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_way_of_writing_stock_through_the_records_api_is_a_count() {
    let host = acme();
    let t = admin(&host).await;

    // A new product: its initial stock is a movement of whoever created it.
    let p = product(&host, &t, 7, 100).await;
    let first = movements(&host, &t, &p, "").await;
    first.assert_status(200);
    assert_eq!(entries(&first), [entry("seed", 7, 7)]);
    assert!(
        first.body["items"][0]["actorName"].is_string(),
        "{}",
        first.body
    );

    // The same number again, or another field, moves nothing.
    patch_product(&host, &t, &p, json!({ "stock": 7 }))
        .await
        .assert_status(200);
    patch_product(&host, &t, &p, json!({ "minStock": 2 }))
        .await
        .assert_status(200);
    assert_eq!(ledger(&p).await.len(), 1);

    // A decimal keeps being accepted, as the whole units the ledger counts.
    let cut = patch_product(&host, &t, &p, json!({ "stock": 9.8 })).await;
    cut.assert_status(200);
    assert_eq!(cut.body["data"]["stock"], 9);
    assert_eq!(one_number(&host, &t, &p).await, 9);
    let huge = patch_product(&host, &t, &p, json!({ "stock": 1e18 })).await;
    huge.assert_status(200);
    assert_eq!(one_number(&host, &t, &p).await, i64::from(i32::MAX));
    patch_product(&host, &t, &p, json!({ "stock": 4 }))
        .await
        .assert_status(200);

    // Clearing the field leaves the number there is.
    let cleared = patch_product(&host, &t, &p, json!({ "stock": null })).await;
    cleared.assert_status(200);
    assert_eq!(one_number(&host, &t, &p).await, 4);

    // Negative stays refused and writes nothing.
    let before = ledger(&p).await;
    patch_product(&host, &t, &p, json!({ "stock": -1 }))
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(ledger(&p).await, before);

    // Without a number there is no ledger until one is written; a product with a number from
    // before the ledger keeps it as its initial movement.
    let bare = record(
        &host,
        &t,
        "Product",
        json!({ "Name": base("Prod "), "stock": null }),
    )
    .await;
    bare.assert_status(201);
    let bare = bare.id();
    forget_ledger(&bare).await;
    sqlx::query("UPDATE custom_object_records SET data = data || '{\"stock\": 30}' WHERE id = $1")
        .bind(bare.parse::<Uuid>().unwrap())
        .execute(&sql().await)
        .await
        .unwrap();
    patch_product(&host, &t, &bare, json!({ "stock": 12 }))
        .await
        .assert_status(200);
    assert_eq!(
        ledger(&bare)
            .await
            .iter()
            .map(|(d, r)| (*d, r.as_str()))
            .collect::<Vec<_>>(),
        [(30, "seed"), (-18, "count")]
    );
    assert_eq!(one_number(&host, &t, &bare).await, 12);

    // Back from the recycle bin, with the units a cancelled order returned meanwhile.
    let gone = product(&host, &t, 10, 100).await;
    let order = draft(&host, &t, &[(&gone, 4)]).await.id();
    act(&host, &t, &order, "confirm", None)
        .await
        .assert_status(200);
    let base_path = format!("/api/v1/objects/Product/records/{gone}");
    call(
        Method::POST,
        &host,
        &format!("{base_path}/delete"),
        Some(&t),
        None,
    )
    .await
    .assert_status(204);
    adjust(
        &host,
        &t,
        &gone,
        json!({ "reason": "count", "quantity": 1 }),
    )
    .await
    .assert_problem(404, "RECORD_NOT_FOUND");
    movements(&host, &t, &gone, "")
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    act(&host, &t, &order, "cancel", None)
        .await
        .assert_status(200);
    call(
        Method::POST,
        &host,
        &format!("{base_path}/restore"),
        Some(&t),
        None,
    )
    .await
    .assert_status(204);
    assert_eq!(one_number(&host, &t, &gone).await, 10);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_adjustment_sets_adds_or_takes_and_never_goes_below_zero() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 10, 100).await;
    for (reason, quantity, left) in [("count", 25, 25), ("received", 5, 30), ("lost", 30, 0)] {
        let note = if reason == "lost" {
            json!("  Se mojó  ")
        } else {
            Value::Null
        };
        let res = adjust(
            &host,
            &t,
            &p,
            json!({ "reason": reason, "quantity": quantity, "note": note }),
        )
        .await;
        res.assert_status(200);
        assert_eq!(res.body["quantity"], left, "{reason}");
        assert_eq!(one_number(&host, &t, &p).await, left);
    }
    let page = movements(&host, &t, &p, "").await;
    assert_eq!(
        entries(&page),
        [
            entry("lost", -30, 0),
            entry("received", 5, 30),
            entry("count", 15, 25),
            entry("seed", 10, 10)
        ]
    );
    assert_eq!(page.body["items"][0]["note"], "Se mojó");
    assert!(page.body["items"][1]["note"].is_null());

    let before = (ledger(&p).await, audit_rows(&p).await);
    adjust(&host, &t, &p, json!({ "reason": "lost", "quantity": 1 }))
        .await
        .assert_problem(409, "STOCK_INSUFFICIENT");
    adjust(&host, &t, &p, json!({ "reason": "count", "quantity": 0 }))
        .await
        .assert_problem(409, "STOCK_UNCHANGED");
    for (body, pointer) in [
        (json!({ "reason": "count", "quantity": -1 }), "/quantity"),
        (json!({ "reason": "count", "quantity": 1.5 }), "/quantity"),
        (
            json!({ "reason": "count", "quantity": 2147483648_i64 }),
            "/quantity",
        ),
        (json!({ "reason": "count", "quantity": 1e30 }), "/quantity"),
        (json!({ "reason": "count", "quantity": "5" }), "/quantity"),
        (json!({ "reason": "count" }), "/quantity"),
        (json!({ "reason": "received", "quantity": 0 }), "/quantity"),
        (json!({ "reason": "lost", "quantity": 0 }), "/quantity"),
        (json!({ "reason": "confirm", "quantity": 1 }), "/reason"),
        (
            json!({ "reason": "count", "quantity": 1, "note": "á".repeat(501) }),
            "/note",
        ),
        (
            json!({ "reason": "count", "quantity": 1, "note": 7 }),
            "/note",
        ),
    ] {
        let res = adjust(&host, &t, &p, body.clone()).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer], "{body}");
    }
    adjust(
        &host,
        &t,
        &p,
        json!({ "reason": "received", "quantity": i32::MAX }),
    )
    .await
    .assert_status(200);
    adjust(
        &host,
        &t,
        &p,
        json!({ "reason": "received", "quantity": 1 }),
    )
    .await
    .assert_problem(409, "STOCK_OVERFLOW");
    adjust(&host, &t, &p, json!({ "reason": "count", "quantity": 0 }))
        .await
        .assert_status(200);
    assert_eq!(ledger(&p).await.len(), before.0.len() + 2);
    assert_eq!(one_number(&host, &t, &p).await, 0);
    let long = adjust(
        &host,
        &t,
        &p,
        json!({ "reason": "count", "quantity": 1, "note": "á".repeat(500) }),
    )
    .await;
    long.assert_status(200);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn two_adjustments_and_a_confirmation_at_once_lose_no_units() {
    let host = acme();
    let t = admin(&host).await;
    for _ in 0..5 {
        let p = product(&host, &t, 10, 100).await;
        let q = product(&host, &t, 10, 100).await;
        let order = draft(&host, &t, &[(&q, 1), (&p, 8)]).await.id();
        let (a, b, c, d) = tokio::join!(
            adjust(&host, &t, &p, json!({ "reason": "lost", "quantity": 5 })),
            adjust(
                &host,
                &t,
                &p,
                json!({ "reason": "received", "quantity": 1 })
            ),
            act(&host, &t, &order, "confirm", None),
            patch_product(&host, &t, &p, json!({ "minStock": 3 })),
        );
        b.assert_status(200);
        d.assert_status(200);
        let mut expected = 11;
        for (res, taken) in [(&a, 5), (&c, 8)] {
            if res.status == 200 {
                expected -= taken;
            } else {
                res.assert_problem(409, "STOCK_INSUFFICIENT");
            }
        }
        assert!(a.status == 200 || c.status == 200);
        assert!(expected >= 0);
        assert_eq!(one_number(&host, &t, &p).await, expected);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn after_any_series_of_movements_record_catalog_and_panel_agree() {
    let host = acme();
    let t = admin(&host).await;
    let (p, slug) = catalog_product(&host, &t, 20).await;
    let mut confirmed: Vec<String> = Vec::new();
    let mut seed = Uuid::now_v7().as_u128();
    for _ in 0..30 {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        let n = ((seed >> 33) % 7) as i64 + 1;
        let res = match (seed >> 40) % 6 {
            0 => {
                adjust(
                    &host,
                    &t,
                    &p,
                    json!({ "reason": "received", "quantity": n }),
                )
                .await
            }
            1 => adjust(&host, &t, &p, json!({ "reason": "lost", "quantity": n })).await,
            2 => {
                adjust(
                    &host,
                    &t,
                    &p,
                    json!({ "reason": "count", "quantity": n * 3 }),
                )
                .await
            }
            3 => patch_product(&host, &t, &p, json!({ "stock": n * 2 })).await,
            4 => {
                let order = draft(&host, &t, &[(&p, n)]).await.id();
                let res = act(&host, &t, &order, "confirm", None).await;
                if res.status == 200 {
                    confirmed.push(order);
                }
                res
            }
            _ => match confirmed.pop() {
                Some(order) => act(&host, &t, &order, "cancel", None).await,
                None => continue,
            },
        };
        assert!(res.status == 200 || res.status == 409, "{}", res.body);
        one_number(&host, &t, &p).await;
    }
    let now = one_number(&host, &t, &p).await;
    let listed = call(
        Method::GET,
        &host,
        &format!("/api/products/{slug}"),
        None,
        None,
    )
    .await;
    assert_eq!(listed.body["stock"].as_i64(), Some(now), "catalog");
    adjust(&host, &t, &p, json!({ "reason": "count", "quantity": 0 })).await;
    one_number(&host, &t, &p).await;
    let panel = call(Method::GET, &host, "/api/v1/sellium/panel", Some(&t), None).await;
    panel.assert_status(200);
    let item = panel.body["lowStockProducts"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == p.as_str())
        .cloned()
        .expect("panel");
    assert_eq!(item["available"], 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn adjusting_takes_its_own_grant_and_a_muted_or_foreign_one_opens_nothing() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 10, 100).await;
    let one = json!({ "reason": "received", "quantity": 1 });

    let editor = new_user(&host, &t).await;
    grant_on(
        &host,
        &t,
        &editor,
        "products",
        &["read", "edit", "view_all", "modify_all"],
    )
    .await;
    adjust(&host, &editor, &p, one.clone())
        .await
        .assert_problem(403, "FORBIDDEN");

    // The grant without editing products is not enough either.
    let reader = new_user(&host, &t).await;
    grant_on(&host, &t, &reader, "products", &["read", "view_all"]).await;
    grant(&host, &t, &reader, &[ADJUST.to_string()]).await;
    adjust(&host, &reader, &p, one.clone())
        .await
        .assert_problem(403, "FORBIDDEN");

    // The grant coming from a group that mutes it.
    let muted = new_user(&host, &t).await;
    grant_on(
        &host,
        &t,
        &muted,
        "products",
        &["read", "edit", "view_all", "modify_all"],
    )
    .await;
    let (set, group) = (base("adj-set-"), base("adj-group-"));
    let body = json!({ "key": set, "label": "Adj", "grants": [ADJUST] });
    call(
        Method::POST,
        &host,
        "/api/v1/permission-sets",
        Some(&t),
        Some(body),
    )
    .await
    .assert_status(201);
    let body = json!({ "key": group, "label": "G", "initialSets": [set] });
    call(
        Method::POST,
        &host,
        "/api/v1/permission-set-groups",
        Some(&t),
        Some(body),
    )
    .await
    .assert_status(201);
    let path = format!(
        "/api/v1/users/{}/permission-set-groups/{group}",
        sub(&muted)
    );
    call(Method::POST, &host, &path, Some(&t), Some(json!({})))
        .await
        .assert_status(204);
    adjust(&host, &muted, &p, one.clone())
        .await
        .assert_status(200);
    let body = json!({ "key": base("mute-"), "label": "M", "permissionSetGroupKey": group, "mutes": [ADJUST] });
    call(
        Method::POST,
        &host,
        "/api/v1/muting-permission-sets",
        Some(&t),
        Some(body),
    )
    .await
    .assert_status(201);
    adjust(&host, &muted, &p, one.clone())
        .await
        .assert_problem(403, "FORBIDDEN");

    // Another tenant does not reach the product.
    let globex = "globex.localhost".to_string();
    let other = admin(&globex).await;
    adjust(&globex, &other, &p, one.clone())
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    movements(&globex, &other, &p, "")
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    assert_eq!(one_number(&host, &t, &p).await, 11);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn movements_come_by_pages_newest_first_and_hide_orders_the_person_cannot_read() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 27, 100).await;
    adjust(&host, &t, &p, json!({ "reason": "count", "quantity": 25 }))
        .await
        .assert_status(200);
    let order = draft(&host, &t, &[(&p, 5)]).await;
    act(&host, &t, &order.id(), "confirm", None)
        .await
        .assert_status(200);

    let first = movements(&host, &t, &p, "?limit=2").await;
    first.assert_status(200);
    assert_eq!(
        entries(&first),
        [entry("confirm", -5, 20), entry("count", -2, 25)]
    );
    let newest = &first.body["items"][0];
    assert_eq!(newest["orderId"], order.id().as_str());
    assert_eq!(newest["orderNumber"], order.number().as_str());
    assert!(
        newest["actorName"].is_string() && newest["createdAt"].is_string(),
        "{newest}"
    );
    let cursor = first.body["nextCursor"].as_str().expect("more").to_string();
    let second = movements(&host, &t, &p, &format!("?limit=2&cursor={cursor}")).await;
    assert_eq!(entries(&second), [entry("seed", 27, 27)]);
    assert!(second.body["nextCursor"].is_null());
    movements(&host, &t, &p, "?limit=0")
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    movements(&host, &t, &p, "?limit=101")
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    movements(&host, &t, &p, "?cursor=nope")
        .await
        .assert_problem(400, "VALIDATION_ERROR");

    // Reads the product, not the orders.
    let reader = new_user(&host, &t).await;
    movements(&host, &reader, &p, "")
        .await
        .assert_problem(403, "FORBIDDEN");
    grant_on(&host, &t, &reader, "products", &["read", "view_all"]).await;
    let seen = movements(&host, &reader, &p, "").await;
    seen.assert_status(200);
    assert_eq!(seen.body["items"][0]["reason"], "confirm");
    assert!(seen.body["items"][0]["orderId"].is_null(), "{}", seen.body);
    assert!(
        seen.body["items"][0]["orderNumber"].is_null(),
        "{}",
        seen.body
    );
    assert!(!seen.body.to_string().contains(&order.number()));
    // With the orders object but not this order.
    grant_on(&host, &t, &reader, "orders", &["read"]).await;
    let still = movements(&host, &reader, &p, "").await;
    assert!(
        still.body["items"][0]["orderId"].is_null(),
        "{}",
        still.body
    );

    // Without the field, no numbers.
    let blind = new_user(&host, &t).await;
    grant(
        &host,
        &t,
        &blind,
        &["products:read".into(), "products:view_all".into()],
    )
    .await;
    movements(&host, &blind, &p, "")
        .await
        .assert_problem(403, "FORBIDDEN");
}

/// The page of a product with a long history is read through its index.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_page_of_fifty_thousand_movements_is_read_by_index() {
    let host = acme();
    let t = admin(&host).await;
    let p: Uuid = product(&host, &t, 1, 100).await.parse().unwrap();
    let pool = sql().await;
    let mut tx = pool.begin().await.unwrap();
    sqlx::query(
        "INSERT INTO stock_movements (id, tenant_id, product_id, delta, reason) \
         SELECT gen_uuid_v7(), tenant_id, product_id, 1, 'received' \
         FROM product_stock, generate_series(1, 50000) WHERE product_id = $1",
    )
    .bind(p)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("ANALYZE stock_movements")
        .execute(&mut *tx)
        .await
        .unwrap();
    let tenant: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = 'acme'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let middle: Uuid = sqlx::query_scalar(
        "SELECT id FROM stock_movements WHERE product_id = $1 \
         ORDER BY created_at DESC, id DESC OFFSET 25000 LIMIT 1",
    )
    .bind(p)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    for cursor in [None, Some(middle)] {
        let plan: Vec<String> = sqlx::query_scalar(&format!(
            "EXPLAIN (ANALYZE, BUFFERS) {}",
            vantegrate_core_store::stock::MOVEMENTS_PAGE_SQL
        ))
        .bind(tenant)
        .bind(p)
        .bind(cursor)
        .bind(21_i64)
        .fetch_all(&mut *tx)
        .await
        .unwrap();
        let plan = plan.join("\n");
        println!("{plan}");
        assert!(
            plan.contains("Index Scan Backward using stock_movements_product_idx"),
            "{plan}"
        );
        assert!(!plan.contains("Seq Scan on stock_movements"), "{plan}");
        assert!(!plan.contains("Rows Removed by Filter"), "{plan}");
    }
}

/// sellium-records X1: changing the number through the record asks the adjustment's grant too.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn writing_another_stock_in_the_record_needs_the_adjust_grant() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 10, 100).await;
    let editor = new_user(&host, &t).await;
    let acts = ["read", "create", "edit", "view_all", "modify_all"];
    grant_on(&host, &t, &editor, "products", &acts).await;

    for data in [
        json!({ "stock": 11 }),
        json!({ "stock": 0 }),
        json!({ "stock": 11, "priceCents": 5 }),
    ] {
        let res = patch_product(&host, &editor, &p, data).await;
        res.assert_problem(403, "STOCK_ADJUST_REQUIRED");
        assert_eq!(
            res.body["detail"],
            "Para cambiar el stock hace falta el permiso «Ajustar stock». No se guardó nada."
        );
        assert_eq!(res.pointers(), ["/data/stock"]);
    }
    assert_eq!(one_number(&host, &t, &p).await, 10);
    let path = format!("/api/v1/objects/Product/records/{p}");
    let kept = call(Method::GET, &host, &path, Some(&t), None).await;
    assert_eq!(kept.body["data"]["priceCents"], 100);

    // The same number, other fields, clearing it and the initial number of a new product do not.
    for data in [
        json!({ "stock": 10 }),
        json!({ "stock": 10.7, "priceCents": 7 }),
        json!({ "stock": null }),
        json!({ "priceCents": 9 }),
    ] {
        patch_product(&host, &editor, &p, data)
            .await
            .assert_status(200);
    }
    assert_eq!(one_number(&host, &t, &p).await, 10);

    // A product from before the ledger: clearing its number is no way around the grant.
    let old = product(&host, &t, 8, 100).await;
    forget_ledger(&old).await;
    patch_product(&host, &editor, &old, json!({ "stock": null }))
        .await
        .assert_status(200);
    assert_eq!(one_number(&host, &t, &old).await, 8);

    let data = json!({ "Name": base("Prod "), "stock": 6 });
    let made = record(&host, &editor, "Product", data).await;
    made.assert_status(201);
    assert_eq!(one_number(&host, &t, &made.id()).await, 6);

    grant(&host, &t, &editor, &[ADJUST.to_string()]).await;
    patch_product(&host, &editor, &p, json!({ "stock": 11 }))
        .await
        .assert_status(200);
    assert_eq!(one_number(&host, &t, &p).await, 11);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn movements_are_ordered_by_any_column_and_filtered_by_reason_and_date() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 10, 100).await;
    for (reason, quantity) in [("received", 5), ("lost", 2), ("received", 1)] {
        adjust(
            &host,
            &t,
            &p,
            json!({ "reason": reason, "quantity": quantity }),
        )
        .await
        .assert_status(200);
    }
    // Newest first: (received 1 -> 14), (lost -2 -> 13), (received 5 -> 15), (seed 10 -> 10).
    let left = |res: &Res| entries(res).iter().map(|e| e.2).collect::<Vec<_>>();
    for (query, want) in [
        ("", vec![14, 13, 15, 10]),
        ("?sort=when", vec![10, 15, 13, 14]),
        ("?sort=change", vec![13, 14, 15, 10]),
        ("?sort=-change", vec![10, 15, 14, 13]),
        ("?sort=left", vec![10, 13, 14, 15]),
        ("?sort=-left", vec![15, 14, 13, 10]),
        // «Entró mercadería», «Rotura o pérdida», «Stock inicial»; ties by date.
        ("?sort=what", vec![15, 14, 13, 10]),
        ("?sort=-what", vec![10, 13, 14, 15]),
        ("?reason=received", vec![14, 15]),
        ("?reason=received&sort=left", vec![14, 15]),
        ("?from=2000-01-01&to=2999-12-31", vec![14, 13, 15, 10]),
        ("?from=2999-01-01", vec![]),
        ("?to=2000-01-01", vec![]),
    ] {
        let res = movements(&host, &t, &p, query).await;
        res.assert_status(200);
        assert_eq!(left(&res), want, "{query}");
    }
    // Pages of a sorted and filtered list: none repeated nor skipped.
    for (query, want) in [
        ("sort=left", vec![10, 13, 14, 15]),
        ("sort=-what", vec![10, 13, 14, 15]),
    ] {
        let mut seen = Vec::new();
        let mut cursor = String::new();
        loop {
            let res = movements(&host, &t, &p, &format!("?{query}&limit=3{cursor}")).await;
            res.assert_status(200);
            seen.extend(left(&res));
            match res.body["nextCursor"].as_str() {
                Some(c) => cursor = format!("&cursor={c}"),
                None => break,
            }
        }
        assert_eq!(seen, want, "{query}");
    }
    for bad in [
        "sort=note",
        "reason=gift",
        "from=yesterday",
        "to=2026-13-01",
        "from=2026-1-5",
        "to=%2B262142-12-31",
        "from=-4714-01-01",
        "from=2026-03-10T10:00:00Z",
        "reason=lost&reason=received",
        "sort=left&sort=when",
        "limit=1&limit=2",
        "from=2026-01-01&from=2026-01-02",
    ] {
        movements(&host, &t, &p, &format!("?{bad}"))
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
}
