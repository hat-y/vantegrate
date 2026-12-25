//! A grant per step of an order (sellium-records S19): confirm (and back to draft), dispatch
//! (ship, deliver) and cancel. Editing an order allows none of them, and `steps` in the order
//! says which ones the caller may run on it now.

use super::*;

pub(crate) const CONFIRM: &str = "tool.sellium-orders-confirm:execute";
pub(crate) const DISPATCH: &str = "tool.sellium-orders-dispatch:execute";
pub(crate) const CANCEL: &str = "tool.sellium-orders-cancel:execute";
const ALL: [&str; 5] = ["confirm", "ship", "deliver", "cancel", "rollback"];

/// A user holding exactly these grants.
async fn holding(host: &str, admin_token: &str, grants: &[&str]) -> String {
    let user = new_user(host, admin_token).await;
    let grants: Vec<String> = grants.iter().map(|g| (*g).to_string()).collect();
    grant(host, admin_token, &user, &grants).await;
    user
}

/// Write access to one record, given the way a person gives it: by sharing it.
async fn share(host: &str, admin_token: &str, order: &str, user: &str) {
    let path = format!("/api/v1/objects/Order/records/{order}/shares");
    let body = json!({ "userId": sub(user), "accessLevel": "edit" });
    call(Method::POST, host, &path, Some(admin_token), Some(body))
        .await
        .assert_status(201);
}

async fn steps(host: &str, user: &str, order: &str) -> Value {
    let res = get_order(host, user, order).await;
    res.assert_status(200);
    res.body.get("steps").cloned().unwrap_or_else(|| json!([]))
}

/// What a refused step must leave as it was.
async fn state(order: &str, product: &str) -> (Option<i32>, i64, i64, String) {
    let status: String =
        sqlx::query_scalar("SELECT data ->> 'status' FROM custom_object_records WHERE id = $1")
            .bind(order.parse::<Uuid>().unwrap())
            .fetch_one(&sql().await)
            .await
            .unwrap();
    (
        stock_of(product).await,
        order_movements(order).await,
        audit_rows(order).await,
        status,
    )
}

/// An order of the admin in the given status, over its own product.
async fn order_in(host: &str, admin_token: &str, path: &[&str]) -> (String, String) {
    let p = product(host, admin_token, 10, 100).await;
    let order = draft(host, admin_token, &[(&p, 2)]).await.id();
    for what in path {
        act(host, admin_token, &order, what, None)
            .await
            .assert_status(200);
    }
    (order, p)
}

fn path_to(action: &str) -> &'static [&'static str] {
    match action {
        "confirm" | "cancel" => &[],
        "ship" | "rollback" => &["confirm"],
        _ => &["confirm", "ship"],
    }
}

fn grant_of(action: &str) -> &'static str {
    match action {
        "confirm" | "rollback" => CONFIRM,
        "ship" | "deliver" => DISPATCH,
        _ => CANCEL,
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn editing_an_order_allows_no_step_and_the_refusal_names_the_grant_and_changes_nothing() {
    let host = acme();
    let admin_token = admin(&host).await;
    let editor = holding(
        &host,
        &admin_token,
        &[
            "orders:read",
            "orders:edit",
            "orders:view_all",
            "orders:modify_all",
        ],
    )
    .await;
    for action in ALL {
        let (order, p) = order_in(&host, &admin_token, path_to(action)).await;
        let before = state(&order, &p).await;
        assert_eq!(steps(&host, &editor, &order).await, json!([]), "{action}");
        let res = act(&host, &editor, &order, action, None).await;
        res.assert_problem(403, "FORBIDDEN");
        let named = grant_of(action);
        assert_eq!(
            res.body["detail"],
            format!("missing capability {named}"),
            "{action}"
        );
        assert_eq!(state(&order, &p).await, before, "{action}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn each_grant_runs_its_own_steps_and_no_other_without_editing_the_order() {
    let host = acme();
    let admin_token = admin(&host).await;
    for held in [CONFIRM, DISPATCH, CANCEL] {
        let person = holding(&host, &admin_token, &["orders:read", held]).await;
        for action in ALL.into_iter().filter(|a| *a != "rollback") {
            let (order, p) = order_in(&host, &admin_token, path_to(action)).await;
            share(&host, &admin_token, &order, &person).await;
            let before = state(&order, &p).await;
            let res = act(&host, &person, &order, action, None).await;
            if grant_of(action) == held {
                res.assert_status(200);
                assert_ne!(state(&order, &p).await.3, before.3, "{action}");
            } else {
                res.assert_problem(403, "FORBIDDEN");
                assert_eq!(state(&order, &p).await, before, "{held} {action}");
            }
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_order_says_which_steps_the_caller_may_run_now() {
    let host = acme();
    let admin_token = admin(&host).await;
    let (order, _) = order_in(&host, &admin_token, &[]).await;
    let all = holding(
        &host,
        &admin_token,
        &["orders:read", CONFIRM, DISPATCH, CANCEL],
    )
    .await;
    share(&host, &admin_token, &order, &all).await;
    assert_eq!(
        steps(&host, &all, &order).await,
        json!(["confirm", "cancel"])
    );
    let confirmed = act(&host, &all, &order, "confirm", None).await;
    confirmed.assert_status(200);
    // Back to draft also takes `modify_all`.
    assert_eq!(confirmed.body["steps"], json!(["ship", "cancel"]));
    let back = holding(
        &host,
        &admin_token,
        &["orders:read", "orders:modify_all", CONFIRM],
    )
    .await;
    assert_eq!(steps(&host, &back, &order).await, json!(["rollback"]));
    let lacking = holding(&host, &admin_token, &["orders:read", "orders:modify_all"]).await;
    let refused = act(&host, &lacking, &order, "rollback", None).await;
    refused.assert_problem(403, "FORBIDDEN");
    let rolled = act(&host, &back, &order, "rollback", None).await;
    rolled.assert_status(200);
    let after = get_order(&host, &admin_token, &order).await;
    assert_eq!(after.status_field(), "borrador");
    assert_eq!(rolled.body["steps"], json!(["confirm"]));
    // Seeing is not writing: without access to change the record there is no step to offer.
    let watcher = holding(
        &host,
        &admin_token,
        &["orders:read", "orders:view_all", CONFIRM, DISPATCH, CANCEL],
    )
    .await;
    assert_eq!(steps(&host, &watcher, &order).await, json!([]));
    act(&host, &watcher, &order, "confirm", None)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    act(&host, &admin_token, &order, "confirm", None)
        .await
        .assert_status(200);
    assert_eq!(steps(&host, &watcher, &order).await, json!(["ship"]));
    act(&host, &watcher, &order, "cancel", None)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_step_grant_without_reaching_orders_at_all_is_refused() {
    let host = acme();
    let admin_token = admin(&host).await;
    let (order, p) = order_in(&host, &admin_token, &[]).await;
    let blind = holding(&host, &admin_token, &[CONFIRM]).await;
    share(&host, &admin_token, &order, &blind).await;
    let before = state(&order, &p).await;
    let res = act(&host, &blind, &order, "confirm", None).await;
    res.assert_problem(403, "FORBIDDEN");
    assert_eq!(res.body["detail"], "missing capability orders:read");
    assert_eq!(state(&order, &p).await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn who_dispatches_moves_the_order_but_edits_nothing_of_it() {
    let host = acme();
    let admin_token = admin(&host).await;
    let (order, p) = order_in(&host, &admin_token, &["confirm"]).await;
    let dispatcher = holding(
        &host,
        &admin_token,
        &[
            "orders:read",
            "orders:view_all",
            "orders.notes:read",
            DISPATCH,
        ],
    )
    .await;
    let path = format!("/api/v1/objects/Order/records/{order}");
    let patch = json!({ "data": { "notes": "x" } });
    call(Method::PATCH, &host, &path, Some(&dispatcher), Some(patch))
        .await
        .assert_problem(403, "FORBIDDEN");
    let body = json!({ "productId": p, "qty": 1 });
    let line = act(&host, &dispatcher, &order, "add-item", Some(body)).await;
    line.assert_problem(403, "FORBIDDEN");
    assert_eq!(line.body["detail"], "missing capability orders:edit");
    for what in ["ship", "deliver"] {
        act(&host, &dispatcher, &order, what, None)
            .await
            .assert_status(200);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn who_cancels_without_editing_orders_writes_the_reason_if_the_field_allows_it() {
    let host = acme();
    let admin_token = admin(&host).await;
    let reason = json!({ "cancelReason": "Falta de stock" });
    let writer = holding(
        &host,
        &admin_token,
        &["orders:read", "orders.cancelReason:edit", CANCEL],
    )
    .await;
    let (order, _) = order_in(&host, &admin_token, &[]).await;
    share(&host, &admin_token, &order, &writer).await;
    let res = act(&host, &writer, &order, "cancel", Some(reason.clone())).await;
    res.assert_status(200);
    assert_eq!(res.body["data"]["cancelReason"], "Falta de stock");

    let without = holding(&host, &admin_token, &["orders:read", CANCEL]).await;
    let (order, p) = order_in(&host, &admin_token, &[]).await;
    share(&host, &admin_token, &order, &without).await;
    let before = state(&order, &p).await;
    act(&host, &without, &order, "cancel", Some(reason))
        .await
        .assert_problem(403, "FIELD_PERMISSION");
    assert_eq!(state(&order, &p).await, before);
    act(&host, &without, &order, "cancel", None)
        .await
        .assert_status(200);
}

/// Who sees every order and holds «Despachar pedidos» ships and delivers any of them: the record
/// is neither theirs nor shared with them.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn dispatching_follows_who_sees_the_order_and_gives_no_other_write() {
    let host = acme();
    let admin_token = admin(&host).await;
    let dispatcher = holding(
        &host,
        &admin_token,
        &["orders:read", "orders:view_all", DISPATCH],
    )
    .await;
    let (order, p) = order_in(&host, &admin_token, &["confirm"]).await;
    let (stock, movements, audit, _) = state(&order, &p).await;
    assert_eq!(steps(&host, &dispatcher, &order).await, json!(["ship"]));
    for (action, status) in [("ship", "enviado"), ("deliver", "entregado")] {
        let res = act(&host, &dispatcher, &order, action, None).await;
        res.assert_status(200);
        assert_eq!(state(&order, &p).await.3, status, "{action}");
    }
    assert_eq!(
        state(&order, &p).await,
        (stock, movements, audit + 2, "entregado".to_string())
    );
    let by: Option<Uuid> = sqlx::query_scalar(
        "SELECT actor_id FROM custom_object_record_audit WHERE record_id = $1 \
         ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .bind(order.parse::<Uuid>().unwrap())
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(by, Some(sub(&dispatcher)));

    // Confirming and cancelling are refused naming the grant, and change nothing.
    for (path, action, needed) in [
        (&[] as &[&str], "confirm", CONFIRM),
        (&[], "cancel", CANCEL),
        (&["confirm"], "rollback", CONFIRM),
    ] {
        let (order, p) = order_in(&host, &admin_token, path).await;
        let before = state(&order, &p).await;
        let res = act(&host, &dispatcher, &order, action, None).await;
        res.assert_problem(403, "FORBIDDEN");
        assert_eq!(res.body["detail"], format!("missing capability {needed}"));
        assert_eq!(state(&order, &p).await, before, "{action}");
        let at = format!("/api/v1/objects/Order/records/{order}");
        let patch = json!({ "data": { "notes": "x" } });
        call(Method::PATCH, &host, &at, Some(&dispatcher), Some(patch))
            .await
            .assert_problem(403, "FORBIDDEN");
    }
}

/// Without seeing it there is nothing to dispatch; without the grant, seeing all gives nothing.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_unseen_order_stays_missing_and_a_seller_without_the_grant_gains_nothing() {
    let host = acme();
    let admin_token = admin(&host).await;
    let (order, p) = order_in(&host, &admin_token, &["confirm"]).await;
    let before = state(&order, &p).await;
    let blind = holding(&host, &admin_token, &["orders:read", DISPATCH]).await;
    for action in ["ship", "deliver"] {
        act(&host, &blind, &order, action, None)
            .await
            .assert_problem(404, "RECORD_NOT_FOUND");
    }
    let seller = holding(
        &host,
        &admin_token,
        &[
            "orders:read",
            "orders:edit",
            "orders:view_all",
            CONFIRM,
            CANCEL,
        ],
    )
    .await;
    assert_eq!(steps(&host, &seller, &order).await, json!([]));
    act(&host, &seller, &order, "ship", None)
        .await
        .assert_problem(403, "FORBIDDEN");
    assert_eq!(state(&order, &p).await, before);
}
