//! Stock under the actions: confirm takes it (all or nothing, ledger rows), cancel from
//! confirmado and rollback give it back, nothing else moves it, concurrent confirms never
//! oversell.

use super::*;

fn ledger_of(rows: &[(i32, &str)]) -> Vec<(i32, String)> {
    rows.iter().map(|(d, r)| (*d, r.to_string())).collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn confirm_takes_the_stock_and_writes_ledger_rows() {
    let host = acme();
    let t = admin(&host).await;
    let (p1, p2) = (
        product(&host, &t, 10, 100).await,
        product(&host, &t, 7, 100).await,
    );
    // The same product on two lines counts once, with the sum of both.
    let order = draft(&host, &t, &[(&p1, 3), (&p2, 2), (&p1, 1)]).await;
    assert_eq!(
        stock_of(&p1).await,
        Some(10),
        "creating an order reserves nothing"
    );
    let res = act(&host, &t, &order.id(), "confirm", None).await;
    res.assert_status(200);
    assert_eq!(res.status_field(), "confirmado");
    assert_eq!(stock_of(&p1).await, Some(6));
    assert_eq!(stock_of(&p2).await, Some(5));
    assert_eq!(
        ledger(&p1).await,
        ledger_of(&[(10, "seed"), (-4, "confirm")])
    );
    assert_eq!(
        ledger(&p2).await,
        ledger_of(&[(7, "seed"), (-2, "confirm")])
    );
    assert_eq!(order_movements(&order.id()).await, 2);
    let actor: Uuid = sqlx::query_scalar(
        "SELECT actor_id FROM stock_movements WHERE order_id = $1 AND product_id = $2",
    )
    .bind(order.id().parse::<Uuid>().unwrap())
    .bind(p1.parse::<Uuid>().unwrap())
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(actor, sub(&t));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_shortage_is_409_names_the_products_and_changes_nothing() {
    let host = acme();
    let t = admin(&host).await;
    let (ok, short) = (
        product(&host, &t, 5, 100).await,
        product(&host, &t, 1, 100).await,
    );
    let order = draft(&host, &t, &[(&ok, 2), (&short, 3)]).await;
    let res = act(&host, &t, &order.id(), "confirm", None).await;
    res.assert_problem(409, "STOCK_INSUFFICIENT");
    assert_eq!(res.pointers(), [format!("/products/{short}")]);
    assert!(
        res.body["errors"][0]["detail"]
            .as_str()
            .unwrap()
            .contains("available 1, requested 3")
    );
    assert_eq!(
        get_order(&host, &t, &order.id()).await.status_field(),
        "borrador"
    );
    assert_eq!(order_movements(&order.id()).await, 0);
    // The healthy product was not decremented (nothing, not even its seed, survived).
    assert!(matches!(stock_of(&ok).await, None | Some(5)));
    assert!(ledger(&ok).await.iter().all(|(_, reason)| reason == "seed"));
    assert_eq!(audit_rows(&order.id()).await, 1, "only the create row");
    // Once the shortage is fixed the same order confirms.
    let path = format!("/api/v1/objects/Product/records/{short}");
    let body = Some(json!({ "data": { "stock": 3 } }));
    call(Method::PATCH, &host, &path, Some(&t), body)
        .await
        .assert_status(200);
    act(&host, &t, &order.id(), "confirm", None)
        .await
        .assert_status(200);
    assert_eq!(stock_of(&ok).await, Some(3));
    assert_eq!(stock_of(&short).await, Some(0));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn cancel_from_confirmado_and_rollback_give_the_stock_back() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 10, 100).await;
    let cancelled = draft(&host, &t, &[(&p, 4)]).await.id();
    act(&host, &t, &cancelled, "confirm", None)
        .await
        .assert_status(200);
    assert_eq!(stock_of(&p).await, Some(6));
    act(&host, &t, &cancelled, "cancel", None)
        .await
        .assert_status(200);
    assert_eq!(stock_of(&p).await, Some(10));
    let back = draft(&host, &t, &[(&p, 3)]).await.id();
    act(&host, &t, &back, "confirm", None)
        .await
        .assert_status(200);
    assert_eq!(stock_of(&p).await, Some(7));
    act(&host, &t, &back, "rollback", None)
        .await
        .assert_status(200);
    assert_eq!(stock_of(&p).await, Some(10));
    // A rolled back draft confirms again and takes the stock again.
    act(&host, &t, &back, "confirm", None)
        .await
        .assert_status(200);
    assert_eq!(stock_of(&p).await, Some(7));
    let reasons: Vec<String> = ledger(&p).await.into_iter().map(|(_, r)| r).collect();
    assert_eq!(
        reasons,
        [
            "seed", "confirm", "cancel", "confirm", "rollback", "confirm"
        ]
    );
    let deltas: Vec<i32> = ledger(&p).await.into_iter().map(|(d, _)| d).collect();
    assert_eq!(deltas, [10, -4, 4, -3, 3, -3]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn cancel_from_borrador_ship_and_deliver_never_touch_the_stock() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 10, 100).await;
    let draft_order = draft(&host, &t, &[(&p, 4)]).await.id();
    act(&host, &t, &draft_order, "cancel", None)
        .await
        .assert_status(200);
    assert_eq!(stock_of(&p).await, Some(10));
    assert_eq!(ledger(&p).await, [(10, "seed".to_string())]);
    assert_eq!(order_movements(&draft_order).await, 0);
    let flow = draft(&host, &t, &[(&p, 2)]).await.id();
    act(&host, &t, &flow, "confirm", None)
        .await
        .assert_status(200);
    let after_confirm = ledger(&p).await;
    for what in ["ship", "deliver"] {
        act(&host, &t, &flow, what, None).await.assert_status(200);
    }
    assert_eq!(stock_of(&p).await, Some(8));
    assert_eq!(ledger(&p).await, after_confirm);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn concurrent_confirms_sharing_a_product_never_oversell() {
    let host = acme();
    let t = admin(&host).await;
    let (shared, other) = (
        product(&host, &t, 5, 100).await,
        product(&host, &t, 100, 100).await,
    );
    // Six orders want 2 of the shared product: only two can have it. Lines in opposite order
    // exercise the ordered row locks (no deadlock).
    let mut orders = Vec::new();
    for i in 0..6 {
        let items = if i % 2 == 0 {
            vec![(shared.as_str(), 2), (other.as_str(), 1)]
        } else {
            vec![(other.as_str(), 1), (shared.as_str(), 2)]
        };
        orders.push(draft(&host, &t, &items).await.id());
    }
    let mut tasks = Vec::new();
    for id in orders.clone() {
        let (host, t) = (host.clone(), t.clone());
        tasks.push(tokio::spawn(async move {
            act(&host, &t, &id, "confirm", None).await
        }));
    }
    let mut won = 0;
    for task in tasks {
        let res = task.await.unwrap();
        match res.status.as_u16() {
            200 => won += 1,
            409 => {
                res.assert_problem(409, "STOCK_INSUFFICIENT");
            }
            other => panic!("{other}: {}", res.body),
        }
    }
    assert_eq!(won, 2);
    assert_eq!(stock_of(&shared).await, Some(1));
    assert_eq!(stock_of(&other).await, Some(98));
    let sum: i64 = ledger(&shared)
        .await
        .iter()
        .map(|(d, _)| i64::from(*d))
        .sum();
    assert_eq!(sum, 1, "seed 5 minus two confirms of 2");
    let mut confirmed = 0;
    for id in orders {
        if get_order(&host, &t, &id).await.status_field() == "confirmado" {
            confirmed += 1;
        }
    }
    assert_eq!(confirmed, 2);
}
