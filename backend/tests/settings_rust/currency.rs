//! The currency routes: read, write, the `setup:manage` gate, validation, tenant isolation.

use super::*;

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_tenant_without_a_settings_row_reads_ars() {
    let saved = Saved::of("acme").await;
    force("acme", None).await;
    let h = host("acme");
    let t = admin(&h).await;
    let res = call(Method::GET, &h, PATH, Some(&t), None).await;
    res.assert_status(200);
    assert_eq!(res.body, json!({ "currency": "ARS" }));
    assert_eq!(stored("acme").await, None, "a read stores nothing");
    saved.restore().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn put_usd_then_get_usd_and_back() {
    let saved = Saved::of("acme").await;
    force("acme", None).await;
    let h = host("acme");
    let t = admin(&h).await;
    let res = put_currency(&h, &t, "USD").await;
    res.assert_status(200);
    assert_eq!(res.body, json!({ "currency": "USD" }));
    assert_eq!(get_currency(&h, &t).await, "USD");
    assert_eq!(stored("acme").await.as_deref(), Some("USD"));
    put_currency(&h, &t, "ARS").await.assert_status(200);
    assert_eq!(get_currency(&h, &t).await, "ARS");
    assert_eq!(stored("acme").await.as_deref(), Some("ARS"));
    saved.restore().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn without_setup_manage_both_routes_are_refused_and_nothing_is_stored() {
    let saved = Saved::of("acme").await;
    force("acme", Some("ARS")).await;
    let h = host("acme");
    let (a_token, audit_before) = (admin(&h).await, audit_rows("acme").await.len());
    let user = plain_user(&h, &a_token).await;
    call(Method::GET, &h, PATH, Some(&user), None)
        .await
        .assert_problem(403, "FORBIDDEN");
    put_currency(&h, &user, "USD")
        .await
        .assert_problem(403, "FORBIDDEN");
    call(Method::GET, &h, PATH, None, None)
        .await
        .assert_problem(401, "UNAUTHORIZED");
    let anon = call(
        Method::PUT,
        &h,
        PATH,
        None,
        Some(json!({ "currency": "USD" })),
    )
    .await;
    anon.assert_problem(401, "UNAUTHORIZED");
    assert_eq!(stored("acme").await.as_deref(), Some("ARS"));
    assert_eq!(audit_rows("acme").await.len(), audit_before);
    saved.restore().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn an_unknown_currency_is_a_400_and_nothing_is_stored() {
    let saved = Saved::of("acme").await;
    force("acme", Some("ARS")).await;
    let h = host("acme");
    let t = admin(&h).await;
    let audit_before = audit_rows("acme").await.len();
    for body in [
        json!({ "currency": "EUR" }),
        json!({ "currency": "usd" }),
        json!({ "currency": "" }),
        json!({ "currency": null }),
        json!({ "currency": 5 }),
        json!({}),
        json!({ "currency": "USD", "extra": true }),
        json!([]),
    ] {
        let res = call(Method::PUT, &h, PATH, Some(&t), Some(body.clone())).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(
            res.body["errors"].as_array().is_some_and(|e| !e.is_empty()),
            "{body}: {}",
            res.body
        );
    }
    let bad = put_currency(&h, &t, "EUR").await;
    assert_eq!(
        bad.body["errors"][0]["pointer"], "/currency",
        "{}",
        bad.body
    );
    assert_eq!(stored("acme").await.as_deref(), Some("ARS"));
    assert_eq!(get_currency(&h, &t).await, "ARS");
    assert_eq!(audit_rows("acme").await.len(), audit_before);
    saved.restore().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn each_tenant_has_its_own_default() {
    let (sa, sg) = (Saved::of("acme").await, Saved::of("globex").await);
    force("acme", Some("ARS")).await;
    force("globex", Some("ARS")).await;
    let (ha, hg) = (host("acme"), host("globex"));
    let (ta, tg) = (admin(&ha).await, admin(&hg).await);
    put_currency(&ha, &ta, "USD").await.assert_status(200);
    assert_eq!(get_currency(&ha, &ta).await, "USD");
    assert_eq!(
        get_currency(&hg, &tg).await,
        "ARS",
        "globex unaffected by acme"
    );
    assert_eq!(stored("globex").await.as_deref(), Some("ARS"));
    put_currency(&hg, &tg, "USD").await.assert_status(200);
    put_currency(&ha, &ta, "ARS").await.assert_status(200);
    assert_eq!(
        get_currency(&hg, &tg).await,
        "USD",
        "acme change leaves globex"
    );
    assert_eq!(get_currency(&ha, &ta).await, "ARS");
    // An acme token does not work against globex's settings.
    call(Method::GET, &hg, PATH, Some(&ta), None)
        .await
        .assert_status(401);
    sa.restore().await;
    sg.restore().await;
}
