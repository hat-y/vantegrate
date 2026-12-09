//! `POST /api/v1/n8n/orders/from-agent`: a draft through the T57 create path, owned by the
//! `X-Agent-Session-User` user.

use super::*;

fn body(customer: &str, items: &[(&str, i64)]) -> Value {
    let items: Vec<Value> = items
        .iter()
        .map(|(p, q)| json!({ "productId": p, "qty": q }))
        .collect();
    json!({ "customerId": customer, "items": items })
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn creates_a_numbered_draft_owned_by_the_agent_user_with_the_price_snapshot() {
    let host = acme();
    let t = admin(&host).await;
    let agent = new_user(&host, &t).await;
    let (p1, p2) = (
        product(&host, &t, 10, 1250).await,
        product(&host, &t, 4, 99).await,
    );
    let c = customer(&host, &t).await;
    let before = footprint("acme").await;
    let mut req = body(&c, &[(&p1, 2), (&p2, 1)]);
    req["notes"] = json!("  entregar por la tarde ");
    req["items"][0]["displayName"] = json!("Caja de lapices");
    let res = n8n(&host, FROM_AGENT, &req, Some(&agent)).await;
    res.assert_status(201);
    assert!(res.content_type.starts_with("application/json"));
    assert_eq!(res.body["ownerId"], agent);
    assert_eq!(res.body["lastModifiedBy"], agent);
    assert_eq!(res.body["data"]["status"], "borrador");
    assert_eq!(res.body["data"]["customerId"], c);
    assert_eq!(res.body["data"]["notes"], "entregar por la tarde");
    let number = res.body["data"]["orderNumber"].as_str().unwrap();
    let year = chrono::Utc::now().format("%Y").to_string();
    assert!(number.starts_with(&format!("ORD-{year}-")), "{number}");
    let items = res.body["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["productId"], p1);
    assert_eq!(items[0]["unitPriceCents"], 1250);
    assert_eq!(items[0]["lineTotalCents"], 2500);
    assert_eq!(items[1]["unitPriceCents"], 99);
    assert_eq!(res.body["totalCents"], 2599);
    assert!(
        !res.body.to_string().contains("Caja de lapices"),
        "displayName is accepted and not stored"
    );
    let after = footprint("acme").await;
    assert_eq!(after.orders, before.orders + 1);
    assert_eq!(after.lines, before.lines + 2);
    assert_eq!(after.audits, before.audits + 1, "one create audit row");
    assert_eq!(after.counters, before.counters + 1, "one number allocated");
    assert_eq!(
        (after.stock_rows, after.movements),
        (before.stock_rows, before.movements)
    );
    assert_eq!(stock_of(&p1).await, None, "a draft reserves no stock");
    // The record API reads the same order back, and the T57 actions work on it.
    let id = res.body["id"].as_str().unwrap();
    let read = get(&host, &t, &format!("/api/v1/objects/Order/records/{id}")).await;
    read.assert_status(200);
    assert_eq!(read.body["data"]["orderNumber"], number);
    assert_eq!(read.body["totalCents"], 2599);
    act(&host, &t, id, "confirm").await.assert_status(200);
    assert_eq!(stock_of(&p1).await, Some(8));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn two_drafts_get_two_different_numbers() {
    let host = acme();
    let t = admin(&host).await;
    let agent = new_user(&host, &t).await;
    let (p, c) = (product(&host, &t, 10, 100).await, customer(&host, &t).await);
    let a = n8n(&host, FROM_AGENT, &body(&c, &[(&p, 1)]), Some(&agent)).await;
    let b = n8n(&host, FROM_AGENT, &body(&c, &[(&p, 1)]), Some(&agent)).await;
    a.assert_status(201);
    b.assert_status(201);
    assert_ne!(a.body["data"]["orderNumber"], b.body["data"]["orderNumber"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn a_missing_or_malformed_agent_header_is_400_and_stores_nothing() {
    let host = acme();
    let t = admin(&host).await;
    let (p, c) = (product(&host, &t, 10, 100).await, customer(&host, &t).await);
    let req = body(&c, &[(&p, 1)]);
    let before = footprint("acme").await;
    let bad = ["not-a-uuid", "", "0192f3c07a5e7b1c8d2e0123456789ab"];
    let mut calls = vec![n8n(&host, FROM_AGENT, &req, None).await];
    for agent in bad {
        calls.push(n8n(&host, FROM_AGENT, &req, Some(agent)).await);
    }
    for res in calls {
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), ["/headers/x-agent-session-user"]);
    }
    assert_eq!(footprint("acme").await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn an_agent_user_that_is_not_a_user_of_the_tenant_is_400() {
    let (host, other) = (acme(), globex());
    let t = admin(&host).await;
    let (p, c) = (product(&host, &t, 10, 100).await, customer(&host, &t).await);
    let req = body(&c, &[(&p, 1)]);
    let before = footprint("acme").await;
    let stranger = new_user(&other, &admin(&other).await).await;
    for agent in [Uuid::now_v7().to_string(), stranger] {
        let res = n8n(&host, FROM_AGENT, &req, Some(&agent)).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), ["/headers/x-agent-session-user"]);
    }
    assert_eq!(footprint("acme").await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn an_unknown_customer_or_product_is_404_and_stores_nothing() {
    let (host, other) = (acme(), globex());
    let t = admin(&host).await;
    let agent = new_user(&host, &t).await;
    let (p, c) = (product(&host, &t, 10, 100).await, customer(&host, &t).await);
    // A product or customer of another tenant is as unknown as a random id.
    let ot = admin(&other).await;
    let (foreign_p, foreign_c) = (
        product(&other, &ot, 5, 100).await,
        customer(&other, &ot).await,
    );
    let before = footprint("acme").await;
    let ghost = Uuid::now_v7().to_string();
    for c_id in [&ghost, &foreign_c] {
        let res = n8n(&host, FROM_AGENT, &body(c_id, &[(&p, 1)]), Some(&agent)).await;
        res.assert_problem(404, "CUSTOMER_NOT_FOUND");
        assert_eq!(res.pointers(), ["/customerId"]);
    }
    for (i, p_id) in [&ghost, &foreign_p].into_iter().enumerate() {
        let res = n8n(
            &host,
            FROM_AGENT,
            &body(&c, &[(&p, 1), (p_id, 1)]),
            Some(&agent),
        )
        .await;
        res.assert_problem(404, "PRODUCT_NOT_FOUND");
        assert_eq!(res.pointers(), ["/items/1/productId"], "case {i}");
    }
    assert_eq!(
        footprint("acme").await,
        before,
        "a rolled-back draft keeps no order, line or number"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn an_invalid_body_is_400_with_pointers_and_stores_nothing() {
    let host = acme();
    let t = admin(&host).await;
    let agent = new_user(&host, &t).await;
    let (p, c) = (product(&host, &t, 10, 100).await, customer(&host, &t).await);
    let before = footprint("acme").await;
    let cases = [
        (
            json!({ "items": [{ "productId": p, "qty": 1 }] }),
            "/customerId",
        ),
        (json!({ "customerId": c }), "/items"),
        (json!({ "customerId": c, "items": [] }), "/items"),
        (body(&c, &[(&p, 0)]), "/items/0/qty"),
        (
            json!({ "customerId": c, "items": [{ "productId": "x", "qty": 1 }] }),
            "/items/0/productId",
        ),
        (
            json!({ "customerId": c, "notes": 5, "items": [{ "productId": p, "qty": 1 }] }),
            "/notes",
        ),
        (
            json!({ "customerId": "x", "items": [{ "productId": p, "qty": 1 }] }),
            "/customerId",
        ),
    ];
    for (req, pointer) in cases {
        let res = n8n(&host, FROM_AGENT, &req, Some(&agent)).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(
            res.pointers().contains(&pointer.to_string()),
            "{pointer}: {}",
            res.body
        );
    }
    // Not even JSON.
    let bytes = b"{not json".to_vec();
    let headers = gate_headers(&bytes, Some(&agent));
    let res = send(Method::POST, &host, FROM_AGENT, &headers, Some(bytes)).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(footprint("acme").await, before);
}
