//! What the standard fields of an order do (S16): what a new one starts with, where the delivery
//! address comes from, and the reason of a cancellation, which only the cancel action writes.

use super::*;

const ORDERS: &str = "/api/v1/objects/Order/records";

async fn client(host: &str, t: &str, address: &str) -> String {
    let data = json!({ "Name": base("Cust "), "direccion": address });
    let res = record(host, t, "Customer", data).await;
    res.assert_status(201);
    res.id()
}

/// An order of `customer` with one unit of a new product and `extra` in its data.
async fn order_with(host: &str, t: &str, admin_token: &str, customer: &str, extra: Value) -> Res {
    let p = product(host, admin_token, 10, 500).await;
    let mut data = json!({ "Name": base("Ord "), "customerId": customer });
    for (key, value) in extra.as_object().unwrap() {
        data[key] = value.clone();
    }
    let body = json!({ "data": data, "items": [{ "productId": p, "qty": 1 }] });
    call(Method::POST, host, ORDERS, Some(t), Some(body)).await
}

async fn patch(host: &str, t: &str, order: &str, data: Value) -> Res {
    let path = format!("{ORDERS}/{order}");
    let body = Some(json!({ "data": data }));
    call(Method::PATCH, host, &path, Some(t), body).await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_new_order_is_pending_of_payment_unless_it_says_otherwise() {
    let host = acme();
    let t = admin(&host).await;
    let c = customer(&host, &t).await;
    let res = order_with(&host, &t, &t, &c, json!({})).await;
    res.assert_status(201);
    assert_eq!(res.body["data"]["paymentStatus"], "Pendiente");
    let paid = order_with(&host, &t, &t, &c, json!({ "paymentStatus": "Pagado" })).await;
    paid.assert_status(201);
    assert_eq!(paid.body["data"]["paymentStatus"], "Pagado");
    // Nobody wrote an origin, a reason or an address.
    for field in ["origin", "cancelReason", "deliveryAddress"] {
        assert!(
            res.body["data"].get(field).is_none(),
            "{field}: {}",
            res.body
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_delivery_takes_the_client_address_when_none_is_given() {
    let host = acme();
    let t = admin(&host).await;
    let c = client(&host, &t, "Córdoba 123").await;
    let address = |res: &Res| res.body["data"]["deliveryAddress"].clone();

    for extra in [
        json!({ "deliveryMethod": "Envío" }),
        json!({ "deliveryMethod": "Envío", "deliveryAddress": "" }),
    ] {
        let res = order_with(&host, &t, &t, &c, extra).await;
        res.assert_status(201);
        assert_eq!(address(&res), "Córdoba 123");
    }
    let given = json!({ "deliveryMethod": "Envío", "deliveryAddress": "Salta 9" });
    let res = order_with(&host, &t, &t, &c, given).await;
    assert_eq!(address(&res), "Salta 9");
    let res = order_with(&host, &t, &t, &c, json!({ "deliveryMethod": "Retiro" })).await;
    assert!(
        res.body["data"].get("deliveryAddress").is_none(),
        "{}",
        res.body
    );

    // Turning it into a delivery later does the same; clearing the address afterwards stays.
    let id = res.id();
    let res = patch(&host, &t, &id, json!({ "deliveryMethod": "Envío" })).await;
    res.assert_status(200);
    assert_eq!(address(&res), "Córdoba 123");
    let res = patch(&host, &t, &id, json!({ "deliveryAddress": null })).await;
    res.assert_status(200);
    assert!(address(&res).is_null(), "{}", res.body);
    let res = patch(&host, &t, &id, json!({ "notes": "x" })).await;
    assert!(address(&res).is_null(), "{}", res.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_client_address_the_person_cannot_read_is_not_copied() {
    let host = acme();
    let t = admin(&host).await;
    let c = client(&host, &t, "Córdoba 123").await;
    let user = new_user(&host, &t).await;
    grant_on(&host, &t, &user, "orders", &["read", "create", "edit"]).await;
    // Reads the client, not its address.
    let grants = ["customers:read", "customers:view_all"].map(String::from);
    grant(&host, &t, &user, &grants).await;
    let res = order_with(&host, &user, &t, &c, json!({ "deliveryMethod": "Envío" })).await;
    res.assert_status(201);
    let stored = get_order(&host, &t, &res.id()).await;
    assert!(
        stored.body["data"].get("deliveryAddress").is_none(),
        "{}",
        stored.body
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn only_the_cancel_action_writes_the_reason_and_it_is_optional() {
    let host = acme();
    let t = admin(&host).await;
    let c = customer(&host, &t).await;
    let res = order_with(&host, &t, &t, &c, json!({ "cancelReason": "Otro" })).await;
    res.assert_problem(400, "READ_ONLY_FIELD");
    assert_eq!(res.pointers(), ["/data/cancelReason"]);

    let p = product(&host, &t, 10, 500).await;
    let id = draft(&host, &t, &[(&p, 2)]).await.id();
    let res = patch(&host, &t, &id, json!({ "cancelReason": "Otro" })).await;
    res.assert_problem(400, "READ_ONLY_FIELD");
    let reason = Some(json!({ "cancelReason": "Falta de stock" }));
    act(&host, &t, &id, "confirm", reason.clone())
        .await
        .assert_problem(400, "READ_ONLY_FIELD");
    act(&host, &t, &id, "confirm", None)
        .await
        .assert_status(200);

    let bad = Some(json!({ "cancelReason": "Porque sí" }));
    let res = act(&host, &t, &id, "cancel", bad).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(res.pointers(), ["/cancelReason"]);
    let now = get_order(&host, &t, &id).await;
    assert_eq!(now.status_field(), "confirmado");
    assert_eq!(stock_of(&p).await, Some(8), "nothing went back");

    let res = act(&host, &t, &id, "cancel", reason).await;
    res.assert_status(200);
    assert_eq!(res.body["data"]["cancelReason"], "Falta de stock");
    assert_eq!(res.status_field(), "cancelado");
    assert_eq!(stock_of(&p).await, Some(10));

    // Without a reason it cancels as before.
    let id = draft(&host, &t, &[(&p, 1)]).await.id();
    let res = act(&host, &t, &id, "cancel", None).await;
    res.assert_status(200);
    assert!(
        res.body["data"].get("cancelReason").is_none(),
        "{}",
        res.body
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_reason_needs_the_permission_to_edit_its_field() {
    let host = acme();
    let t = admin(&host).await;
    let user = new_user(&host, &t).await;
    let grants = [
        "orders:read",
        "orders:edit",
        "orders:view_all",
        "orders:modify_all",
    ];
    grant(&host, &t, &user, &grants.map(String::from)).await;
    grant_steps(&host, &t, &user).await;
    let p = product(&host, &t, 10, 500).await;
    let id = draft(&host, &t, &[(&p, 2)]).await.id();
    let reason = Some(json!({ "cancelReason": "Otro" }));
    act(&host, &user, &id, "cancel", reason)
        .await
        .assert_problem(403, "FIELD_PERMISSION");
    assert_eq!(get_order(&host, &t, &id).await.status_field(), "borrador");
    act(&host, &user, &id, "cancel", None)
        .await
        .assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn delivery_and_payment_are_edited_after_confirming_without_moving_totals_or_status() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 10, 500).await;
    let id = draft(&host, &t, &[(&p, 2)]).await.id();
    act(&host, &t, &id, "confirm", None)
        .await
        .assert_status(200);
    let data = json!({ "deliveryDate": "2027-01-15", "deliveryMethod": "Retiro",
        "paymentMethod": "Efectivo", "paymentStatus": "Parcial", "origin": "Mostrador" });
    let res = patch(&host, &t, &id, data.clone()).await;
    res.assert_status(200);
    for (key, value) in data.as_object().unwrap() {
        let got = res.body["data"][key].as_str().unwrap();
        assert!(got.starts_with(value.as_str().unwrap()), "{key}: {got}");
    }
    assert_eq!(res.status_field(), "confirmado");
    assert_eq!(res.body["totalCents"], 1000);
    assert_eq!(stock_of(&p).await, Some(8));
    patch(&host, &t, &id, json!({ "paymentStatus": "Regalado" }))
        .await
        .assert_status(400);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_draft_delivery_follows_its_new_client_unless_somebody_wrote_the_address() {
    let host = acme();
    let t = admin(&host).await;
    let (ana, beto) = (
        client(&host, &t, "Córdoba 123").await,
        client(&host, &t, "Salta 9").await,
    );
    let nobody = customer(&host, &t).await;
    let address = |res: &Res| res.body["data"]["deliveryAddress"].clone();
    let send = json!({ "deliveryMethod": "Envío" });

    let res = order_with(&host, &t, &t, &ana, send.clone()).await;
    res.assert_status(201);
    let id = res.id();
    // The web form sends the address it shows next to the new client.
    let data = json!({ "customerId": beto, "deliveryAddress": "Córdoba 123" });
    let res = patch(&host, &t, &id, data).await;
    res.assert_status(200);
    assert_eq!(address(&res), "Salta 9");
    let res = patch(&host, &t, &id, json!({ "customerId": nobody })).await;
    assert!(address(&res).is_null(), "{}", res.body);

    // Written by somebody, before or with the change: it stays.
    let res = patch(
        &host,
        &t,
        &id,
        json!({ "customerId": ana, "deliveryAddress": "Depósito" }),
    )
    .await;
    assert_eq!(address(&res), "Depósito");
    let res = patch(&host, &t, &id, json!({ "customerId": beto })).await;
    assert_eq!(address(&res), "Depósito");

    // Once confirmed the address is the order's.
    let res = order_with(&host, &t, &t, &ana, send.clone()).await;
    let id = res.id();
    act(&host, &t, &id, "confirm", None)
        .await
        .assert_status(200);
    let res = patch(&host, &t, &id, json!({ "customerId": beto })).await;
    res.assert_status(200);
    assert_eq!(address(&res), "Córdoba 123");

    // A new client's address the person may not read is not copied, and the old one goes.
    let res = order_with(&host, &t, &t, &ana, send).await;
    let id = res.id();
    let user = new_user(&host, &t).await;
    grant_on(
        &host,
        &t,
        &user,
        "orders",
        &["read", "edit", "view_all", "modify_all"],
    )
    .await;
    let grants = ["customers:read", "customers:view_all"].map(String::from);
    grant(&host, &t, &user, &grants).await;
    patch(&host, &user, &id, json!({ "customerId": beto }))
        .await
        .assert_status(200);
    let res = get_order(&host, &t, &id).await;
    assert!(address(&res).is_null(), "{}", res.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_address_does_not_stay_behind_when_the_client_changes_without_a_delivery() {
    let host = acme();
    let t = admin(&host).await;
    let (ana, beto) = (
        client(&host, &t, "Córdoba 123").await,
        client(&host, &t, "Salta 9").await,
    );
    let address = |res: &Res| res.body["data"]["deliveryAddress"].clone();
    let res = order_with(&host, &t, &t, &ana, json!({ "deliveryMethod": "Envío" })).await;
    let id = res.id();
    patch(&host, &t, &id, json!({ "deliveryMethod": "Retiro" }))
        .await
        .assert_status(200);
    let res = patch(&host, &t, &id, json!({ "customerId": beto })).await;
    assert!(address(&res).is_null(), "{}", res.body);
    let res = patch(&host, &t, &id, json!({ "deliveryMethod": "Envío" })).await;
    assert_eq!(address(&res), "Salta 9");

    // Written by hand, it stays through the same steps.
    let res = order_with(&host, &t, &t, &ana, json!({ "deliveryMethod": "Envío" })).await;
    let id = res.id();
    for data in [
        json!({ "deliveryAddress": "Depósito" }),
        json!({ "deliveryMethod": "Retiro" }),
        json!({ "customerId": beto }),
        json!({ "deliveryMethod": "Envío" }),
    ] {
        let res = patch(&host, &t, &id, data).await;
        res.assert_status(200);
        assert_eq!(address(&res), "Depósito");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_draft_left_without_address_takes_the_one_of_its_next_client() {
    let host = acme();
    let t = admin(&host).await;
    let nobody = customer(&host, &t).await;
    let ana = client(&host, &t, "Córdoba 123").await;
    let address = |res: &Res| res.body["data"]["deliveryAddress"].clone();
    let res = order_with(&host, &t, &t, &nobody, json!({ "deliveryMethod": "Envío" })).await;
    res.assert_status(201);
    assert!(address(&res).is_null(), "{}", res.body);
    let id = res.id();
    let res = patch(&host, &t, &id, json!({ "customerId": ana })).await;
    res.assert_status(200);
    assert_eq!(address(&res), "Córdoba 123");

    // An address the caller writes with the change is theirs.
    let res = order_with(&host, &t, &t, &nobody, json!({ "deliveryMethod": "Envío" })).await;
    let data = json!({ "customerId": ana, "deliveryAddress": "Salta 9" });
    let res = patch(&host, &t, &res.id(), data).await;
    assert_eq!(address(&res), "Salta 9");
}
