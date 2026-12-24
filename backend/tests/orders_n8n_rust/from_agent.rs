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
    assert_eq!(res.body["data"]["Name"], number, "named by its number");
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
    assert_eq!(stock_of(&p1).await, Some(10), "a draft reserves no stock");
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

/// The agent acts as its user (S8): the route asks the same capability the record API asks of a
/// user (`orders:create`, 403 `FORBIDDEN`), before it reads anything of the body's customer.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn an_agent_user_without_orders_create_is_403_and_no_order_is_written() {
    let host = acme();
    let t = admin(&host).await;
    let (p, c) = (product(&host, &t, 10, 100).await, customer(&host, &t).await);
    let req = body(&c, &[(&p, 1)]);
    let before = footprint("acme").await;
    let read_only = user_with(&host, &t, &["orders:read", "orders.customerId:edit"]).await;
    let nothing = user_with(&host, &t, &[]).await;
    for agent in [&read_only, &nothing] {
        let res = n8n(&host, FROM_AGENT, &req, Some(agent)).await;
        res.assert_problem(403, "FORBIDDEN");
        assert_eq!(res.body["detail"], "missing capability orders:create");
    }
    // The refusal comes before the customer lookup: no existence leak to an unprivileged user.
    let ghost = body(&Uuid::now_v7().to_string(), &[(&p, 1)]);
    n8n(&host, FROM_AGENT, &ghost, Some(&nothing))
        .await
        .assert_problem(403, "FORBIDDEN");
    assert_eq!(footprint("acme").await, before, "nothing written");
    // The same call as a user that holds the grants.
    let agent = new_user(&host, &t).await;
    n8n(&host, FROM_AGENT, &req, Some(&agent))
        .await
        .assert_status(201);
}

/// Field-level security applies to what the agent writes, like on a record create: 403
/// `FIELD_PERMISSION` with a `/data/<field>` pointer, nothing written.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn an_agent_user_without_edit_on_a_written_field_is_refused_like_the_record_api() {
    let host = acme();
    let t = admin(&host).await;
    let (p, c) = (product(&host, &t, 10, 100).await, customer(&host, &t).await);
    let before = footprint("acme").await;
    let no_notes = user_with(
        &host,
        &t,
        &[
            "orders:create",
            "orders.Name:edit",
            "orders.customerId:edit",
        ],
    )
    .await;
    let mut with_notes = body(&c, &[(&p, 1)]);
    with_notes["notes"] = json!("entregar mañana");
    let res = n8n(&host, FROM_AGENT, &with_notes, Some(&no_notes)).await;
    res.assert_problem(403, "FIELD_PERMISSION");
    assert_eq!(res.pointers(), ["/data/notes"]);
    let no_customer_field = user_with(&host, &t, &["orders:create", "orders.Name:edit"]).await;
    let res = n8n(
        &host,
        FROM_AGENT,
        &body(&c, &[(&p, 1)]),
        Some(&no_customer_field),
    )
    .await;
    res.assert_problem(403, "FIELD_PERMISSION");
    assert_eq!(res.pointers(), ["/data/customerId"]);
    assert_eq!(footprint("acme").await, before, "nothing written");
    // Without the optional field in the body the same user drafts the order.
    n8n(&host, FROM_AGENT, &body(&c, &[(&p, 1)]), Some(&no_notes))
        .await
        .assert_status(201);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn the_bot_cannot_mix_currencies_in_one_order() {
    let host = acme();
    let t = admin(&host).await;
    let agent = new_user(&host, &t).await;
    let pesos = product(&host, &t, 10, 100).await;
    let dollars = product(&host, &t, 10, 100).await;
    let path = format!("/api/v1/objects/Product/records/{dollars}");
    let change = json!({ "data": { "currency": "USD" } });
    let headers = [("authorization", format!("Bearer {t}"))];
    send(
        Method::PATCH,
        &host,
        &path,
        &headers,
        Some(change.to_string().into_bytes()),
    )
    .await
    .assert_status(200);
    let c = customer(&host, &t).await;
    let before = footprint("acme").await;
    let req = body(&c, &[(&pesos, 1), (&dollars, 1)]);
    let res = n8n(&host, FROM_AGENT, &req, Some(&agent)).await;
    res.assert_problem(409, "ORDER_CURRENCY_MISMATCH");
    assert_eq!(res.pointers(), ["/items/1/productId"]);
    let after = footprint("acme").await;
    assert_eq!(
        (after.orders, after.lines, after.counters),
        (before.orders, before.lines, before.counters)
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn a_draft_born_in_a_chat_is_pending_of_payment_and_takes_its_channel() {
    let host = acme();
    let t = admin(&host).await;
    let agent = user_with(
        &host,
        &t,
        &[
            AGENT_GRANTS,
            &[
                "customers:create",
                "customers.Name:edit",
                "customers.phone:edit",
            ],
        ]
        .concat(),
    )
    .await;
    let p = product(&host, &t, 50, 100).await;
    let chat_client = |channel: &'static str| {
        let (host, agent) = (host.clone(), agent.clone());
        async move {
            let phone = base("54911");
            let body = json!({ "channel": channel, "displayName": "Chat", "phone": phone });
            let res = n8n(&host, "/api/customers/from-agent", &body, Some(&agent)).await;
            res.assert_status(201);
            res.body["id"].as_str().unwrap().to_string()
        }
    };
    let order = |customer: String, channel: Option<&'static str>| {
        let mut req = body(&customer, &[(&p, 1)]);
        if let Some(channel) = channel {
            req["channel"] = json!(channel);
        }
        let (host, agent) = (host.clone(), agent.clone());
        async move {
            let res = n8n(&host, FROM_AGENT, &req, Some(&agent)).await;
            res.assert_status(201);
            assert_eq!(
                res.body["data"]["paymentStatus"], "Pendiente",
                "{}",
                res.body
            );
            res.body["data"]["origin"].clone()
        }
    };
    // The channel of the conversation the order comes from, else the one the client wrote from.
    let insta = chat_client("instagram").await;
    assert_eq!(order(insta.clone(), None).await, "Instagram");
    assert_eq!(order(insta.clone(), Some("Whatsapp")).await, "WhatsApp");
    // A blank channel says nothing: the client's counts.
    assert_eq!(order(insta.clone(), Some("")).await, "Instagram");
    assert_eq!(order(insta.clone(), Some("   ")).await, "Instagram");
    assert_eq!(order(chat_client("web").await, None).await, "Web");
    // A channel with no origin of its own, or a client with none, leaves it empty.
    assert!(order(chat_client("TikTok").await, None).await.is_null());
    assert!(order(customer(&host, &t).await, None).await.is_null());
}
