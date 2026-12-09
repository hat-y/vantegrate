//! The state machine (borrador -> confirmado | cancelado; confirmado -> enviado | cancelado |
//! borrador; enviado -> entregado; the rest terminal) and its audit rows.

use super::*;

const ACTIONS: [&str; 5] = ["confirm", "ship", "deliver", "cancel", "rollback"];

/// A fresh order of `host` in `state`, walked there through the real actions, and its product.
async fn order_in(host: &str, t: &str, state: &str) -> (String, String) {
    let p = product(host, t, 100, 500).await;
    let id = draft(host, t, &[(&p, 2)]).await.id();
    let path: &[&str] = match state {
        "borrador" => &[],
        "confirmado" => &["confirm"],
        "enviado" => &["confirm", "ship"],
        "entregado" => &["confirm", "ship", "deliver"],
        "cancelado" => &["cancel"],
        other => panic!("{other}"),
    };
    for what in path {
        act(host, t, &id, what, None).await.assert_status(200);
    }
    (id, p)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_valid_transition_moves_the_status_and_answers_the_order() {
    let host = acme();
    let t = admin(&host).await;
    let cases = [
        ("borrador", "confirm", "confirmado"),
        ("borrador", "cancel", "cancelado"),
        ("confirmado", "ship", "enviado"),
        ("confirmado", "cancel", "cancelado"),
        ("confirmado", "rollback", "borrador"),
        ("enviado", "deliver", "entregado"),
    ];
    for (from, what, to) in cases {
        let (id, _) = order_in(&host, &t, from).await;
        let before = audit_rows(&id).await;
        let res = act(&host, &t, &id, what, None).await;
        res.assert_status(200);
        assert_eq!(res.status_field(), to, "{from} {what}");
        assert_eq!(res.body["items"].as_array().unwrap().len(), 1);
        assert_eq!(res.body["totalCents"], 1000);
        assert!(res.number().starts_with("ORD-"));
        assert_eq!(get_order(&host, &t, &id).await.status_field(), to);
        assert_eq!(
            audit_rows(&id).await,
            before + 1,
            "{from} {what}: one audit row"
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_invalid_transition_is_409_and_changes_nothing() {
    let host = acme();
    let t = admin(&host).await;
    let valid = [
        ("borrador", "confirm"),
        ("borrador", "cancel"),
        ("confirmado", "ship"),
        ("confirmado", "cancel"),
        ("confirmado", "rollback"),
        ("enviado", "deliver"),
    ];
    for state in [
        "borrador",
        "confirmado",
        "enviado",
        "entregado",
        "cancelado",
    ] {
        let (id, p) = order_in(&host, &t, state).await;
        let (stock, rows, audit) = (stock_of(&p).await, ledger(&p).await, audit_rows(&id).await);
        for what in ACTIONS {
            if valid.contains(&(state, what)) {
                continue;
            }
            let res = act(&host, &t, &id, what, None).await;
            res.assert_problem(409, "INVALID_STATE_TRANSITION");
            assert_eq!(
                get_order(&host, &t, &id).await.status_field(),
                state,
                "{state} {what}"
            );
        }
        assert_eq!(stock_of(&p).await, stock, "{state}: stock untouched");
        assert_eq!(ledger(&p).await, rows, "{state}: ledger untouched");
        assert_eq!(audit_rows(&id).await, audit, "{state}: no audit row");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_rolled_back_order_can_be_confirmed_again_and_a_terminal_one_cannot_move() {
    let host = acme();
    let t = admin(&host).await;
    let (id, _) = order_in(&host, &t, "confirmado").await;
    let back = act(&host, &t, &id, "rollback", None).await;
    assert_eq!(back.status_field(), "borrador");
    let again = act(&host, &t, &id, "confirm", None).await;
    assert_eq!(again.status_field(), "confirmado");
    act(&host, &t, &id, "cancel", None).await.assert_status(200);
    for what in ACTIONS {
        act(&host, &t, &id, what, None)
            .await
            .assert_problem(409, "INVALID_STATE_TRANSITION");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn unknown_actions_and_other_objects_are_404_and_anonymous_is_401() {
    let host = acme();
    let t = admin(&host).await;
    let (id, _) = order_in(&host, &t, "borrador").await;
    act(&host, &t, &id, "ship-it", None)
        .await
        .assert_problem(404, "ACTION_NOT_FOUND");
    let path = format!("/api/v1/objects/Customer/records/{id}/actions/confirm");
    let json = Some(json!({}));
    call(Method::POST, &host, &path, Some(&t), json)
        .await
        .assert_problem(404, "ACTION_NOT_FOUND");
    let path = format!("/api/v1/objects/Order/records/{id}/actions/confirm");
    let anon = call(Method::POST, &host, &path, None, Some(json!({}))).await;
    assert_eq!(anon.status.as_u16(), 401);
    act(&host, &t, "not-a-uuid", "confirm", None)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    act(&host, &t, &Uuid::now_v7().to_string(), "confirm", None)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    assert_eq!(get_order(&host, &t, &id).await.status_field(), "borrador");
}
