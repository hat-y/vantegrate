//! S20: a person holding only the ready sets «Consulta de Sellium» and «Consulta de Arconte»
//! opens what they should and is refused by every route that changes something. The routes come
//! from the same file `vantegrate-core-api` checks against its sources (`route_inventory`).

use super::*;

const ROUTES: &str = include_str!("../fixtures/sellium_arconte_routes.txt");

/// A new person of acme with the two ready sets and nothing else.
async fn reader(host: &str, admin_token: &str) -> String {
    let user = new_user(host, admin_token).await;
    for set in ["sellium_read_only", "arconte_read_only"] {
        let path = format!("/api/v1/users/{}/permission-sets/{set}", sub(&user));
        call(
            Method::POST,
            host,
            &path,
            Some(admin_token),
            Some(json!({})),
        )
        .await
        .assert_status(201);
    }
    user
}

struct Fx {
    host: String,
    product: String,
    customer: String,
    order: String,
    item: String,
    admin: String,
}

async fn fixture() -> Fx {
    let host = acme();
    let admin = admin(&host).await;
    let product = product(&host, &admin, 10, 100).await;
    let customer = customer(&host, &admin).await;
    let order = make_order(&host, &admin, &customer, &[(&product, 1)]).await;
    order.assert_status(201);
    let item = order.body["items"][0]["id"].as_str().unwrap().to_string();
    Fx {
        host,
        product,
        customer,
        order: order.id(),
        item,
        admin,
    }
}

/// The listed path with real records where one is looked up, and a body that parses.
fn requests(fx: &Fx, path: &str) -> Vec<(String, Value)> {
    let nobody = Uuid::now_v7().to_string();
    if path.ends_with("/actions/{action}") {
        let at = path
            .replace("{api_name}", "Order")
            .replace("{record_id}", &fx.order);
        return [
            ("confirm", json!({})),
            ("ship", json!({})),
            ("deliver", json!({})),
            ("cancel", json!({})),
            ("rollback", json!({})),
            ("add-item", json!({ "productId": fx.product, "qty": 1 })),
            ("remove-item", json!({ "itemId": fx.item })),
            ("set-qty", json!({ "itemId": fx.item, "qty": 2 })),
        ]
        .into_iter()
        .map(|(action, body)| (at.replace("{action}", action), body))
        .collect();
    }
    let body = if path.ends_with("/shares") {
        json!({ "userId": sub(&fx.admin), "accessLevel": "read" })
    } else if path.ends_with("/stock-adjustments") {
        json!({ "reason": "count", "quantity": 1 })
    } else if path.ends_with("/records") || path.ends_with("/records/{record_id}") {
        json!({ "data": { "Name": "x" } })
    } else {
        json!({})
    };
    let id = if path.contains("/products/") {
        &fx.product
    } else {
        &nobody
    };
    let path = path
        .replace("{api_name}", "Customer")
        .replace("{record_id}", &fx.customer)
        .replace("{user_id}", &nobody)
        .replace("{rule_id}", &nobody)
        .replace("{view_id}", &nobody)
        .replace("{message_id}", &nobody)
        .replace("{kind}", "access_token")
        .replace("{tenant}", "acme")
        .replace("{id}", id);
    vec![(path, body)]
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn who_only_reads_is_refused_by_every_route_that_changes_something() {
    let fx = fixture().await;
    let reader = reader(&fx.host, &fx.admin).await;
    let mut wrong = Vec::new();
    for line in ROUTES.lines() {
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        let mut parts = line.split_whitespace();
        let (method, path, kind) = (
            parts.next().unwrap(),
            parts.next().unwrap(),
            parts.next().unwrap(),
        );
        // The public chat has no person to refuse.
        if kind == "public" {
            continue;
        }
        let method = Method::from_bytes(method.as_bytes()).unwrap();
        for (at, body) in requests(&fx, path) {
            let res = call(method.clone(), &fx.host, &at, Some(&reader), Some(body)).await;
            let status = res.status.as_u16();
            let code = res.body["code"].as_str().unwrap_or_default();
            let as_listed = match kind {
                "grant" | "owner" => {
                    status == 403 && ["FORBIDDEN", "FIELD_PERMISSION"].contains(&code)
                }
                // Kept as it was: once a grant closes one, move it to `grant`.
                "open" => status != 401 && status != 403,
                // A session is not the provider's credential, nor Meta's signature.
                _ => status == 401,
            };
            if !as_listed {
                wrong.push(format!("{kind} {method} {at} -> {status} {code}"));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn who_only_reads_opens_sellium_and_arconte_without_the_cost() {
    let fx = fixture().await;
    let cost = json!({ "data": { "costCents": 77 } });
    let path = format!("/api/v1/objects/Product/records/{}", fx.product);
    call(
        Method::PATCH,
        &fx.host,
        &path,
        Some(&fx.admin),
        Some(cost.clone()),
    )
    .await
    .assert_status(200);
    let reader = reader(&fx.host, &fx.admin).await;
    for open in [
        "/api/v1/objects/Customer/records",
        "/api/v1/objects/Category/records",
        "/api/v1/objects/Order/records",
        "/api/v1/sellium/panel",
        "/api/chat/conversations",
        "/api/v1/arconte/documents",
    ] {
        call(Method::GET, &fx.host, open, Some(&reader), None)
            .await
            .assert_status(200);
    }
    // Somebody else's order, with its lines and no step to run.
    let order = get_order(&fx.host, &reader, &fx.order).await;
    order.assert_status(200);
    assert_eq!(order.body["items"].as_array().unwrap().len(), 1);
    assert!(order.body.get("steps").is_none(), "{}", order.body);
    let seen = call(Method::GET, &fx.host, &path, Some(&reader), None).await;
    seen.assert_status(200);
    assert_eq!(seen.body["data"]["priceCents"], 100, "{}", seen.body);
    assert!(
        seen.body["data"].get("costCents").is_none(),
        "{}",
        seen.body
    );
}
