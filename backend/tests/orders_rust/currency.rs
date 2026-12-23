//! One order, one currency (setup-vantegrate-look T23, S19h): the first line fixes it and a line of
//! another one is refused with `ORDER_CURRENCY_MISMATCH` and a pointer to the line; the currency
//! of a line is frozen like its price; an old mixed order is shown with one total per currency.

use super::*;

async fn priced(host: &str, t: &str, currency: &str, price_cents: i64) -> String {
    let data = json!({
        "Name": base("Prod "), "stock": 10, "priceCents": price_cents, "currency": currency,
    });
    let res = record(host, t, "Product", data).await;
    res.assert_status(201);
    res.id()
}

async fn add(host: &str, t: &str, order: &str, product: &str) -> Res {
    let body = json!({ "productId": product, "qty": 1 });
    act(host, t, order, "add-item", Some(body)).await
}

fn totals(body: &Value) -> Vec<(String, i64)> {
    body["totals"]
        .as_array()
        .unwrap_or_else(|| panic!("totals: {body}"))
        .iter()
        .map(|t| {
            (
                t["currency"].as_str().unwrap().to_string(),
                t["totalCents"].as_i64().unwrap(),
            )
        })
        .collect()
}

fn of(currency: &str, cents: i64) -> (String, i64) {
    (currency.to_string(), cents)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_line_of_another_currency_is_refused_on_create_and_nothing_is_stored() {
    let host = acme();
    let t = admin(&host).await;
    let pesos = priced(&host, &t, "ARS", 1000).await;
    let dollars = priced(&host, &t, "USD", 500).await;
    let c = customer(&host, &t).await;
    let res = make_order(&host, &t, &c, &[(&pesos, 1), (&pesos, 2), (&dollars, 1)]).await;
    res.assert_problem(409, "ORDER_CURRENCY_MISMATCH");
    assert_eq!(res.pointers(), ["/items/2/productId"]);
    let stored: i64 =
        sqlx::query_scalar("SELECT count(*) FROM order_items WHERE product_id = ANY($1)")
            .bind(vec![
                pesos.parse::<Uuid>().unwrap(),
                dollars.parse::<Uuid>().unwrap(),
            ])
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(stored, 0);

    let res = make_order(&host, &t, &c, &[(&dollars, 3)]).await;
    res.assert_status(201);
    assert_eq!(res.body["currency"], "USD");
    assert_eq!(res.body["items"][0]["currency"], "USD");
    assert_eq!(res.body["totalCents"], 1500);
    assert_eq!(totals(&res.body), [of("USD", 1500)]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn add_item_keeps_the_currency_the_order_started_in() {
    let host = acme();
    let t = admin(&host).await;
    let pesos = priced(&host, &t, "ARS", 1000).await;
    let dollars = priced(&host, &t, "USD", 500).await;
    let order = draft(&host, &t, &[(&pesos, 1)]).await;
    let id = order.id();
    let audit = audit_rows(&id).await;
    let res = add(&host, &t, &id, &dollars).await;
    res.assert_problem(409, "ORDER_CURRENCY_MISMATCH");
    assert_eq!(res.pointers(), ["/productId"]);
    assert_eq!(audit_rows(&id).await, audit);

    // A product that changes currency later: the line keeps what it was sold in, and the same
    // product in its new currency is another currency.
    let path = format!("/api/v1/objects/Product/records/{pesos}");
    let change = json!({ "data": { "currency": "USD" } });
    call(Method::PATCH, &host, &path, Some(&t), Some(change))
        .await
        .assert_status(200);
    let res = get_order(&host, &t, &id).await;
    assert_eq!(res.body["items"].as_array().unwrap().len(), 1);
    assert_eq!(res.body["currency"], "ARS");
    assert_eq!(res.body["totalCents"], 1000);
    add(&host, &t, &id, &pesos)
        .await
        .assert_problem(409, "ORDER_CURRENCY_MISMATCH");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_old_mixed_order_shows_one_total_per_currency_and_takes_no_more_lines() {
    let host = acme();
    let t = admin(&host).await;
    let pesos = priced(&host, &t, "ARS", 1000).await;
    let dollars = priced(&host, &t, "USD", 500).await;
    let order = draft(&host, &t, &[(&pesos, 2)]).await;
    let id = order.id();
    // What was stored before the rule existed.
    sqlx::query(
        "INSERT INTO order_items (id, tenant_id, order_id, order_object_id, product_id, \
           product_object_id, position, qty, unit_price_cents, currency) \
         SELECT $1, o.tenant_id, o.id, o.object_id, p.id, p.object_id, 1, 1, 500, 'USD' \
         FROM custom_object_records o, custom_object_records p WHERE o.id = $2 AND p.id = $3",
    )
    .bind(Uuid::now_v7())
    .bind(id.parse::<Uuid>().unwrap())
    .bind(dollars.parse::<Uuid>().unwrap())
    .execute(&sql().await)
    .await
    .unwrap();
    let res = get_order(&host, &t, &id).await;
    res.assert_status(200);
    assert_eq!(res.body.get("currency"), Some(&Value::Null));
    assert_eq!(res.body.get("totalCents"), Some(&Value::Null), "no sum");
    assert_eq!(totals(&res.body), [of("ARS", 2000), of("USD", 500)]);
    for product in [&pesos, &dollars] {
        let res = add(&host, &t, &id, product).await;
        res.assert_problem(409, "ORDER_CURRENCY_MISMATCH");
        let detail = res.body["detail"].as_str().unwrap();
        assert!(
            detail.contains("mezcla ARS y USD") && !detail.contains("está en"),
            "{detail}"
        );
    }
    // Removing the odd line makes it an ordinary order again.
    let line = res.body["items"][1]["id"].as_str().unwrap();
    let body = json!({ "itemId": line });
    let res = act(&host, &t, &id, "remove-item", Some(body)).await;
    res.assert_status(200);
    assert_eq!(res.body["currency"], "ARS");
    assert_eq!(res.body["totalCents"], 2000);
}
