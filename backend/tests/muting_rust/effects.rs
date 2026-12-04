//! Group-scoped effect of a muting set (S25) seen over HTTP through `/me`: the members of the
//! group lose the muted permission, the same permission through a direct set or another group
//! survives, PUT and DELETE give it back.

use super::*;

async fn direct(host: &str, t: &str, uid: &str, set_key: &str) {
    let path = format!("/api/v1/users/{uid}/permission-sets/{set_key}");
    let res = call(Method::POST, host, &path, Some(t), Some(json!({}))).await;
    assert!(res.status.is_success(), "{}", res.body);
}

fn has(perms: &[String], p: &str) -> bool {
    perms.iter().any(|x| x == p)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn muting_removes_the_grants_from_the_members_of_its_group_only() {
    let host = host("acme");
    let t = admin(&host).await;
    let (a, b, c) = (key("ma"), key("mb"), key("mc"));
    let (g1, g2, mk) = (key("mg"), key("mg"), key("mm"));
    set(&host, &t, &a, json!(["customers:read", "orders:read"])).await;
    set(&host, &t, &b, json!(["orders:read"])).await;
    set(&host, &t, &c, json!(["customers:read"])).await;
    group(&host, &t, &g1, &[&a]).await;
    group(&host, &t, &g2, &[&b]).await;
    // alone: g1 only; both: g1 and g2; direct: g1 plus set c; other: g2 only.
    let (alone, both, with_direct, other) = (
        new_user(&host, &t).await,
        new_user(&host, &t).await,
        new_user(&host, &t).await,
        new_user(&host, &t).await,
    );
    for (user, group_key) in [
        (&alone, &g1),
        (&both, &g1),
        (&both, &g2),
        (&with_direct, &g1),
        (&other, &g2),
    ] {
        join(&host, &t, &user.0, group_key).await;
    }
    direct(&host, &t, &with_direct.0, &c).await;
    let snapshot = |user: &(String, String)| {
        let (host, token) = (host.clone(), user.1.clone());
        async move { me(&host, &token).await }
    };
    for u in [&alone, &both, &with_direct] {
        let perms = snapshot(u).await;
        assert!(
            has(&perms, "customers:read") && has(&perms, "orders:read"),
            "{perms:?}"
        );
    }

    let created = mute(
        &host,
        &t,
        &mk,
        &g1,
        json!(["customers:read", "orders:read"]),
    )
    .await;
    created.assert_status(201);
    let perms = snapshot(&alone).await;
    assert!(
        !has(&perms, "customers:read") && !has(&perms, "orders:read"),
        "{perms:?}"
    );
    // Another group (orders:read via g2) and a direct set (customers:read) keep theirs.
    let perms = snapshot(&both).await;
    assert!(
        has(&perms, "orders:read") && !has(&perms, "customers:read"),
        "{perms:?}"
    );
    let perms = snapshot(&with_direct).await;
    assert!(
        has(&perms, "customers:read") && !has(&perms, "orders:read"),
        "{perms:?}"
    );
    // A user of the other group alone is not affected by g1's muting set.
    assert!(has(&snapshot(&other).await, "orders:read"));

    // PUT narrows the mutes: orders:read is back for the members of g1.
    let one = format!("{MUTING}/{mk}");
    let put = Some(json!({ "mutes": ["customers:read"] }));
    call(Method::PUT, &host, &one, Some(&t), put)
        .await
        .assert_status(200);
    let perms = snapshot(&alone).await;
    assert!(
        has(&perms, "orders:read") && !has(&perms, "customers:read"),
        "{perms:?}"
    );
    // DELETE restores everything.
    call(Method::DELETE, &host, &one, Some(&t), None)
        .await
        .assert_status(204);
    let perms = snapshot(&alone).await;
    assert!(
        has(&perms, "orders:read") && has(&perms, "customers:read"),
        "{perms:?}"
    );
    for g in [&g1, &g2] {
        call(
            Method::DELETE,
            &host,
            &format!("{GROUPS}/{g}"),
            Some(&t),
            None,
        )
        .await
        .assert_status(204);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn deleting_the_group_or_a_component_set_takes_the_muting_set_along() {
    let host = host("acme");
    let t = admin(&host).await;
    let (sk, gk, mk) = (key("ms"), key("mg"), key("mm"));
    set(&host, &t, &sk, json!(["customers:read"])).await;
    group(&host, &t, &gk, &[&sk]).await;
    mute(&host, &t, &mk, &gk, json!(["customers:read"]))
        .await
        .assert_status(201);
    // A muted action no component grants any more stays stored but removes nothing.
    let body = Some(json!({ "setKey": sk }));
    let path = format!("{GROUPS}/{gk}/components");
    call(Method::DELETE, &host, &path, Some(&t), body)
        .await
        .assert_status(200);
    let kept = call(
        Method::GET,
        &host,
        &format!("{MUTING}/{mk}"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(
        kept.body["mutes"],
        json!(["customers:read"]),
        "{}",
        kept.body
    );
    call(
        Method::DELETE,
        &host,
        &format!("{GROUPS}/{gk}"),
        Some(&t),
        None,
    )
    .await
    .assert_status(204);
    let gone = call(
        Method::GET,
        &host,
        &format!("{MUTING}/{mk}"),
        Some(&t),
        None,
    )
    .await;
    gone.assert_problem(404, "MUTING_SET_NOT_FOUND");
}
