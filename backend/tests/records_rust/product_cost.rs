//! The cost of a product (S17) never reaches a person without its field permission, on any door of
//! the records API, the order it is sold in, the Sellium panel or an error.

use super::*;

const COST: i64 = 918_273_645;
const PRODUCTS: &str = "/api/v1/objects/Product/records";

/// Nothing of the answer carries the cost.
fn without_cost(res: &Res, door: &str) {
    let body = res.body.to_string();
    assert!(
        !body.contains(&COST.to_string()) && !body.contains("costCents"),
        "{door}: {body}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_cost_of_a_product_stays_with_who_may_read_it() {
    let host = host("acme");
    let t = admin(&host).await;
    let sku = base("COST-");
    let data = json!({ "Name": base("Prod "), "sku": sku, "priceCents": 500, "costCents": COST,
        "stock": 5, "minStock": 9, "status": "activo" });
    let body = json!({ "data": data });
    let made = call(Method::POST, &host, PRODUCTS, Some(&t), Some(body)).await;
    made.assert_status(201);
    assert_eq!(made.body["data"]["costCents"], COST, "who may read it does");
    let id = made.body["id"].as_str().unwrap().to_string();

    // Sells products and edits them, with every field but the cost.
    let seller = new_user(&host, &t).await;
    let mut grants: Vec<String> = [
        "products:read",
        "products:create",
        "products:edit",
        "products:delete",
        "products:view_all",
        "products:modify_all",
        "orders:read",
        "orders:create",
        "orders:view_all",
        "customers:read",
        "customers:create",
        "customers.Name:edit",
        "orders.Name:edit",
        "orders.customerId:edit",
    ]
    .map(String::from)
    .to_vec();
    for key in field_keys(&host, "products").await {
        if key != "costCents" {
            grants.push(format!("products.{key}:read"));
            grants.push(format!("products.{key}:edit"));
        }
    }
    grant(&host, &t, &seller, &grants).await;

    let one = format!("{PRODUCTS}/{id}");
    let get = |path: String| {
        let (host, seller) = (host.clone(), seller.clone());
        async move { call(Method::GET, &host, &path, Some(&seller), None).await }
    };
    let record = get(one.clone()).await;
    record.assert_status(200);
    assert_eq!(record.body["data"]["sku"], sku.as_str());
    without_cost(&record, "record");
    let listed = get(format!("{PRODUCTS}?q={sku}")).await;
    listed.assert_status(200);
    assert_eq!(listed.body["items"].as_array().unwrap().len(), 1);
    without_cost(&listed, "list");
    let by_value = get(format!("{PRODUCTS}?q={COST}")).await;
    assert_eq!(by_value.body["items"], json!([]), "{}", by_value.body);
    // Projection, filter and order answer it like a field that does not exist.
    for query in [
        "fields=costCents",
        "filter%5BcostCents%5D=1",
        "sort=costCents",
    ] {
        let hidden = get(format!("{PRODUCTS}?{query}")).await;
        let unknown = get(format!("{PRODUCTS}?{}", query.replace("costCents", "nope"))).await;
        assert!(hidden.status.as_u16() >= 400, "{query}: {}", hidden.body);
        assert_eq!(hidden.status, unknown.status, "{query}");
        assert_eq!(hidden.body["code"], unknown.body["code"], "{query}");
    }
    without_cost(
        &get("/api/v1/objects/Product/schema".into()).await,
        "schema",
    );

    let patch = |data: Value| {
        let (host, seller, one) = (host.clone(), seller.clone(), one.clone());
        async move {
            let body = Some(json!({ "data": data }));
            call(Method::PATCH, &host, &one, Some(&seller), body).await
        }
    };
    let refused = patch(json!({ "costCents": 1 })).await;
    refused.assert_status(403);
    assert!(!refused.body.to_string().contains(&COST.to_string()));
    let saved = patch(json!({ "brand": "Acme" })).await;
    saved.assert_status(200);
    without_cost(&saved, "patch answer");
    let taken = json!({ "data": { "Name": base("Twin "), "sku": sku } });
    let twin = call(Method::POST, &host, PRODUCTS, Some(&seller), Some(taken)).await;
    twin.assert_status(409);
    without_cost(&twin, "duplicate error");

    // The order it is sold in and the panel.
    let customer = json!({ "data": { "Name": base("Cust ") } });
    let path = "/api/v1/objects/Customer/records";
    let customer = call(Method::POST, &host, path, Some(&seller), Some(customer)).await;
    customer.assert_status(201);
    let order = json!({ "data": { "Name": base("Ord "), "customerId": customer.body["id"] },
        "items": [{ "productId": id, "qty": 1 }] });
    let path = "/api/v1/objects/Order/records";
    let order = call(Method::POST, &host, path, Some(&seller), Some(order)).await;
    order.assert_status(201);
    without_cost(&order, "order lines");
    for (path, door) in [
        ("/api/v1/sellium/panel".to_string(), "panel"),
        (
            format!("/api/v1/sellium/products/{id}/stock-movements"),
            "movements",
        ),
    ] {
        let res = get(path).await;
        res.assert_status(200);
        without_cost(&res, door);
    }

    // Deleted, it is in the recycle bin without it.
    let path = format!("{one}/delete");
    let res = call(Method::POST, &host, &path, Some(&seller), Some(json!({}))).await;
    res.assert_status(204);
    let bin = get(format!("{PRODUCTS}?deleted=true&q={sku}")).await;
    bin.assert_status(200);
    assert_eq!(bin.body["items"].as_array().unwrap().len(), 1);
    without_cost(&bin, "recycle bin");
}
