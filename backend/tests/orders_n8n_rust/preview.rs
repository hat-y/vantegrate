//! `POST /api/v1/n8n/orders/preview`: read-only totals and availability.

use super::*;

fn items(lines: &[(&str, i64)]) -> Value {
    let items: Vec<Value> = lines
        .iter()
        .map(|(p, q)| json!({ "productId": p, "qty": q }))
        .collect();
    json!({ "items": items })
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn totals_availability_and_display_prices_in_integer_cents() {
    let host = acme();
    let t = admin(&host).await;
    let (p1, p2) = (
        product(&host, &t, 10, 1250).await,
        product(&host, &t, 3, 45050).await,
    );
    // The same product twice collapses into one line (TS), quantities summed.
    let res = n8n(
        &host,
        PREVIEW,
        &items(&[(&p1, 2), (&p2, 1), (&p1, 1)]),
        None,
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["currency"], "ARS");
    assert_eq!(res.body["allItemsOk"], true);
    assert_eq!(res.body["warnings"], json!([]));
    let lines = res.body["items"].as_array().unwrap();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["productId"], p1);
    assert_eq!(lines[0]["qty"], 3);
    assert_eq!(lines[0]["priceCents"], 1250);
    assert_eq!(lines[0]["priceDisplay"], "$12,50 ARS");
    assert_eq!(lines[0]["lineTotalCents"], 3750);
    assert_eq!(lines[0]["stockAvailable"], 10);
    assert_eq!(lines[0]["stockOk"], true);
    assert_eq!(lines[1]["lineTotalDisplay"], "$450,50 ARS");
    assert_eq!(res.body["subtotalCents"], 3750 + 45050);
    assert_eq!(res.body["subtotalDisplay"], "$488 ARS");
    for key in ["priceCents", "lineTotalCents"] {
        assert!(lines[0][key].is_i64(), "{key} is an integer");
    }
    assert!(res.body["subtotalCents"].is_i64());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn insufficient_stock_and_unknown_or_inactive_products_are_flagged() {
    let host = acme();
    let t = admin(&host).await;
    let short = product(&host, &t, 2, 500).await;
    let inactive = record(
        &host,
        &t,
        "Product",
        json!({ "Name": base("Off "), "stock": 9, "priceCents": 100, "status": "inactivo" }),
    )
    .await;
    inactive.assert_status(201);
    let inactive = inactive.body["id"].as_str().unwrap().to_string();
    let ghost = Uuid::now_v7().to_string();
    let lines = [
        (short.as_str(), 5),
        (inactive.as_str(), 1),
        (ghost.as_str(), 1),
    ];
    let res = n8n(&host, PREVIEW, &items(&lines), None).await;
    res.assert_status(200);
    assert_eq!(res.body["allItemsOk"], false);
    let warnings: Vec<String> = res.body["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w.as_str().unwrap().to_string())
        .collect();
    assert_eq!(warnings.len(), 3, "{warnings:?}");
    assert!(warnings.contains(&format!("{ghost}: producto no encontrado")));
    assert!(warnings.iter().any(|w| w.ends_with(": producto no activo")));
    assert!(
        warnings
            .iter()
            .any(|w| w.ends_with(": stock insuficiente (disponible 2, pedido 5)")),
        "{warnings:?}"
    );
    // Only the active, existing product is a line: it is short, not hidden.
    let lines = res.body["items"].as_array().unwrap();
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0]["stockOk"], false);
    assert_eq!(lines[0]["stockAvailable"], 2);
    assert_eq!(res.body["subtotalCents"], 2500);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn a_preview_writes_nothing_and_sees_stock_changes() {
    let host = acme();
    let t = admin(&host).await;
    let (p, c) = (product(&host, &t, 6, 100).await, customer(&host, &t).await);
    let before = footprint("acme").await;
    assert_eq!(stock_of(&p).await, Some(6));
    let first = n8n(&host, PREVIEW, &items(&[(&p, 4)]), None).await;
    first.assert_status(200);
    assert_eq!(
        first.body["items"][0]["stockAvailable"], 6,
        "the stock it was created with"
    );
    assert_eq!(
        footprint("acme").await,
        before,
        "no order, stock row, ledger row, audit or number"
    );
    assert_eq!(stock_of(&p).await, Some(6), "no stock moved");
    // After a real confirm the preview reads what is left.
    let agent = new_user(&host, &t).await;
    let req = json!({ "customerId": c, "items": [{ "productId": p, "qty": 4 }] });
    let order = n8n(&host, FROM_AGENT, &req, Some(&agent)).await;
    order.assert_status(201);
    act(&host, &t, order.body["id"].as_str().unwrap(), "confirm")
        .await
        .assert_status(200);
    let mid = footprint("acme").await;
    let second = n8n(&host, PREVIEW, &items(&[(&p, 4)]), None).await;
    assert_eq!(second.body["items"][0]["stockAvailable"], 2);
    assert_eq!(second.body["items"][0]["stockOk"], false);
    assert_eq!(second.body["allItemsOk"], false);
    assert_eq!(footprint("acme").await, mid);
    assert_eq!(stock_of(&p).await, Some(2));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn the_tenant_comes_from_the_host_and_an_agent_header_is_not_needed() {
    let (host, other) = (acme(), globex());
    let t = admin(&host).await;
    let p = product(&host, &t, 6, 100).await;
    let res = n8n(&other, PREVIEW, &items(&[(&p, 1)]), None).await;
    res.assert_status(200);
    assert_eq!(
        res.body["items"],
        json!([]),
        "globex never sees an acme product"
    );
    assert_eq!(res.body["allItemsOk"], false);
    assert_eq!(res.body["subtotalCents"], 0);
    assert_eq!(res.body["currency"], "ARS");
    assert_eq!(
        res.body["warnings"],
        json!([format!("{p}: producto no encontrado")])
    );
    let own = n8n(&host, PREVIEW, &items(&[(&p, 1)]), None).await;
    assert_eq!(own.body["items"].as_array().unwrap().len(), 1);
    // An unknown host is no tenant at all.
    let unknown = n8n("nobody.localhost", PREVIEW, &items(&[(&p, 1)]), None).await;
    unknown.assert_problem(404, "TENANT_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn an_invalid_preview_body_is_400_with_pointers() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 6, 100).await;
    let cases = [
        (json!({}), "/items"),
        (json!({ "items": [] }), "/items"),
        (items(&[(&p, 0)]), "/items/0/qty"),
        (items(&[(&p, 1000)]), "/items/0/qty"),
        (items(&[("x", 1)]), "/items/0/productId"),
        (
            json!({ "items": [{ "productId": p, "qty": 1.5 }] }),
            "/items/0/qty",
        ),
    ];
    for (req, pointer) in cases {
        let res = n8n(&host, PREVIEW, &req, None).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(
            res.pointers().contains(&pointer.to_string()),
            "{pointer}: {}",
            res.body
        );
    }
    // n8n expressions often yield numeric strings; zod coerces them, so do we.
    let coerced = json!({ "items": [{ "productId": p, "qty": "2" }] });
    let res = n8n(&host, PREVIEW, &coerced, None).await;
    res.assert_status(200);
    assert_eq!(res.body["items"][0]["qty"], 2);
}

/// What n8n reads never says what a product costs (S17).
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn neither_the_preview_nor_the_draft_say_what_a_product_costs() {
    let host = acme();
    let t = admin(&host).await;
    let agent = new_user(&host, &t).await;
    let cost = 918_273_645_i64;
    let data = json!({ "Name": base("Prod "), "stock": 5, "priceCents": 500, "costCents": cost });
    let res = record(&host, &t, "Product", data).await;
    res.assert_status(201);
    let p = res.body["id"].as_str().unwrap().to_string();
    let lines = json!([{ "productId": p, "qty": 1 }]);
    let preview = n8n(&host, PREVIEW, &json!({ "items": lines }), None).await;
    preview.assert_status(200);
    let req = json!({ "customerId": customer(&host, &t).await, "items": lines });
    let draft = n8n(&host, FROM_AGENT, &req, Some(&agent)).await;
    draft.assert_status(201);
    for res in [preview, draft] {
        let body = res.body.to_string();
        assert!(
            !body.contains(&cost.to_string()) && !body.contains("costCents"),
            "{body}"
        );
    }
}
