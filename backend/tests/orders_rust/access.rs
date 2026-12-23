//! Who may run the actions: the grant of each step (`orders:edit` for the lines, and
//! `orders:modify_all` too for rollback), record
//! visibility in write mode on every action (a hidden order is a 404), field-level security on
//! the order's `data` with `orderNumber` always readable.

use super::*;

/// A user with `orders` read/create/edit and `customers` read/create (field grants included):
/// it can make orders of its own and, owning them, run actions on them.
async fn seller(host: &str, admin_token: &str) -> String {
    let u = new_user(host, admin_token).await;
    grant_on(host, admin_token, &u, "customers", &["read", "create"]).await;
    grant_on(host, admin_token, &u, "orders", &["read", "create", "edit"]).await;
    grant_steps(host, admin_token, &u).await;
    u
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_order_the_caller_cannot_see_is_404_on_every_action() {
    let host = acme();
    let admin_token = admin(&host).await;
    let owner = seller(&host, &admin_token).await;
    let stranger = new_user(&host, &admin_token).await;
    grant_on(&host, &admin_token, &stranger, "orders", &["read", "edit"]).await;
    grant_steps(&host, &admin_token, &stranger).await;
    let p = product(&host, &admin_token, 10, 100).await;
    let c = customer(&host, &owner).await;
    let order = make_order(&host, &owner, &c, &[(&p, 2)]).await;
    order.assert_status(201);
    let id = order.id();
    let item = order.body["items"][0]["id"].as_str().unwrap().to_string();
    get_order(&host, &stranger, &id)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    let bodies = [
        ("confirm", json!({})),
        ("ship", json!({})),
        ("deliver", json!({})),
        ("cancel", json!({})),
        ("add-item", json!({ "productId": p, "qty": 1 })),
        ("remove-item", json!({ "itemId": item })),
    ];
    for (what, body) in bodies {
        act(&host, &stranger, &id, what, Some(body))
            .await
            .assert_problem(404, "RECORD_NOT_FOUND");
    }
    // Nothing happened: still a draft with its line, no stock moved.
    let after = get_order(&host, &owner, &id).await;
    assert_eq!(after.status_field(), "borrador");
    assert_eq!(after.body["items"].as_array().unwrap().len(), 1);
    assert_eq!(order_movements(&id).await, 0);
    assert_eq!(stock_of(&p).await, Some(10));
    // The owner runs the whole flow with `edit` and the step grants.
    for what in ["confirm", "ship", "deliver"] {
        act(&host, &owner, &id, what, None).await.assert_status(200);
    }
    assert_eq!(
        get_order(&host, &owner, &id).await.status_field(),
        "entregado"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_action_needs_its_grant_and_rollback_needs_modify_all() {
    let host = acme();
    let admin_token = admin(&host).await;
    let p = product(&host, &admin_token, 10, 100).await;
    let reader = new_user(&host, &admin_token).await;
    grant_on(
        &host,
        &admin_token,
        &reader,
        "customers",
        &["read", "create"],
    )
    .await;
    grant_on(&host, &admin_token, &reader, "orders", &["read", "create"]).await;
    let c = customer(&host, &reader).await;
    let mine = make_order(&host, &reader, &c, &[(&p, 1)]).await;
    mine.assert_status(201);
    let item = mine.body["items"][0]["id"].as_str().unwrap().to_string();
    let bodies = [
        ("confirm", json!({})),
        ("ship", json!({})),
        ("deliver", json!({})),
        ("cancel", json!({})),
        ("rollback", json!({})),
        ("add-item", json!({ "productId": p, "qty": 1 })),
        ("remove-item", json!({ "itemId": item })),
    ];
    for (what, body) in bodies {
        let res = act(&host, &reader, &mine.id(), what, Some(body)).await;
        res.assert_problem(403, "FORBIDDEN");
        let needed = match what {
            "confirm" | "rollback" => steps::CONFIRM,
            "ship" | "deliver" => steps::DISPATCH,
            "cancel" => steps::CANCEL,
            _ => "orders:edit",
        };
        assert_eq!(
            res.body["detail"],
            format!("missing capability {needed}"),
            "{what}"
        );
    }
    // 403 is answered before the record is looked up.
    let nobody = new_user(&host, &admin_token).await;
    act(&host, &nobody, &Uuid::now_v7().to_string(), "confirm", None)
        .await
        .assert_problem(403, "FORBIDDEN");
    assert_eq!(
        get_order(&host, &reader, &mine.id()).await.status_field(),
        "borrador"
    );
    // The confirm grant runs confirm but not rollback; the order stays confirmed.
    let editor = seller(&host, &admin_token).await;
    let ec = customer(&host, &editor).await;
    let order = make_order(&host, &editor, &ec, &[(&p, 1)]).await;
    order.assert_status(201);
    act(&host, &editor, &order.id(), "confirm", None)
        .await
        .assert_status(200);
    let denied = act(&host, &editor, &order.id(), "rollback", None).await;
    denied.assert_problem(403, "FORBIDDEN");
    assert!(
        denied.body["detail"]
            .as_str()
            .unwrap()
            .contains("orders:modify_all")
    );
    // `setup:manage` is not an order capability (Salesforce: admin by grants, not by name).
    let setup = new_user(&host, &admin_token).await;
    grant(&host, &admin_token, &setup, &["setup:manage".to_string()]).await;
    act(&host, &setup, &order.id(), "rollback", None)
        .await
        .assert_problem(403, "FORBIDDEN");
    assert_eq!(
        get_order(&host, &editor, &order.id()).await.status_field(),
        "confirmado"
    );
    // `modify_all` (with the confirm grant) rolls back an order it does not own, and gives the stock back.
    let manager = new_user(&host, &admin_token).await;
    grant_on(
        &host,
        &admin_token,
        &manager,
        "orders",
        &["read", "edit", "modify_all"],
    )
    .await;
    grant_steps(&host, &admin_token, &manager).await;
    let back = act(&host, &manager, &order.id(), "rollback", None).await;
    back.assert_status(200);
    assert_eq!(back.status_field(), "borrador");
    assert_eq!(stock_of(&p).await, Some(10));
    let reasons: Vec<String> = ledger(&p).await.into_iter().map(|(_, r)| r).collect();
    assert_eq!(reasons.last().map(String::as_str), Some("rollback"));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_order_data_follows_field_security_but_order_number_is_always_readable() {
    let host = acme();
    let admin_token = admin(&host).await;
    let p = product(&host, &admin_token, 10, 100).await;
    let order = draft(&host, &admin_token, &[(&p, 2)]).await;
    let viewer = new_user(&host, &admin_token).await;
    let grants = ["orders:read", "orders:view_all", "orders.Name:read"].map(String::from);
    grant(&host, &admin_token, &viewer, &grants).await;
    let seen = get_order(&host, &viewer, &order.id()).await;
    seen.assert_status(200);
    let mut keys: Vec<&String> = seen.body["data"].as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(keys, ["Name", "orderNumber"]);
    assert_eq!(seen.number(), order.number());
    assert_eq!(seen.body["items"].as_array().unwrap().len(), 1);
    assert_eq!(seen.body["totalCents"], 200);
}
