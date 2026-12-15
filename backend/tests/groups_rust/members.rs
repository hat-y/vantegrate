//! `/me` reflection, membership expiration/unassign and malformed keys/ids (T9c1, S25).

use super::*;

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn me_of_a_member_follows_component_changes_and_membership_at_once() {
    let host = host("acme");
    let t = admin(&host).await;
    let (g, s1, s2) = (key("gr"), key("gs"), key("gs"));
    set(&host, &t, &s1, json!(["orders:read"])).await;
    set(&host, &t, &s2, json!(["products:read"])).await;
    group(&host, &t, &g, &[&s1]).await;
    let (uid, token) = new_user(&host, &t).await;
    assert!(!me(&host, &token).await.contains(&"orders:read".to_string()));

    join(&host, &t, &uid, &g, Value::Null)
        .await
        .assert_status(204);
    let perms = me(&host, &token).await;
    assert!(perms.contains(&"orders:read".to_string()), "{perms:?}");
    assert!(!perms.contains(&"products:read".to_string()), "{perms:?}");

    let comps = format!("/api/v1/permission-set-groups/{g}/components");
    let add = call(
        Method::POST,
        &host,
        &comps,
        Some(&t),
        Some(json!({ "setKey": s2 })),
    )
    .await;
    add.assert_status(200);
    assert!(
        me(&host, &token)
            .await
            .contains(&"products:read".to_string())
    );
    let rm = call(
        Method::DELETE,
        &host,
        &comps,
        Some(&t),
        Some(json!({ "setKey": s1 })),
    )
    .await;
    rm.assert_status(200);
    let perms = me(&host, &token).await;
    assert!(!perms.contains(&"orders:read".to_string()), "{perms:?}");
    assert!(perms.contains(&"products:read".to_string()), "{perms:?}");

    // Deleting the group drops the membership with it.
    let path = format!("/api/v1/permission-set-groups/{g}");
    call(Method::DELETE, &host, &path, Some(&t), None)
        .await
        .assert_status(204);
    assert!(
        !me(&host, &token)
            .await
            .contains(&"products:read".to_string())
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_membership_expires_changes_its_expiration_and_is_unassigned() {
    let host = host("acme");
    let t = admin(&host).await;
    let (g, s) = (key("gr"), key("gs"));
    set(&host, &t, &s, json!(["orders:read"])).await;
    group(&host, &t, &g, &[&s]).await;
    let (uid, token) = new_user(&host, &t).await;
    let m = format!("/api/v1/users/{uid}/permission-set-groups/{g}");
    let rows = format!("/api/v1/permission-set-groups/{g}/assignments");
    let has = || async { me(&host, &token).await.contains(&"orders:read".to_string()) };

    // Past or malformed dates are 400 and change nothing; a short future one lapses on its own.
    for method in [Method::POST, Method::PATCH] {
        let body = json!({ "expirationDate": iso(-1000) });
        call(method.clone(), &host, &m, Some(&t), Some(body))
            .await
            .assert_problem(400, "EXPIRATION_IN_PAST");
        let body = json!({ "expirationDate": "tomorrow" });
        call(method, &host, &m, Some(&t), Some(body))
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    assert_eq!(
        call(Method::GET, &host, &rows, Some(&t), None).await.body["assignments"],
        json!([])
    );
    let soon = iso(1500);
    join(&host, &t, &uid, &g, json!(soon))
        .await
        .assert_status(204);
    assert!(has().await);
    let list = call(Method::GET, &host, &rows, Some(&t), None).await;
    let first = &list.body["assignments"][0];
    assert!(first["email"].as_str().is_some(), "{first}");
    assert_eq!(
        first["expirationDate"].as_str().map(|d| &d[..19]),
        Some(&soon[..19])
    );
    tokio::time::sleep(std::time::Duration::from_millis(1800)).await;
    assert!(!has().await, "an expired membership grants nothing");
    // The expired row is still listed; PATCH moves it to the future (and clears it).
    let list = call(Method::GET, &host, &rows, Some(&t), None).await;
    assert_eq!(list.body["assignments"].as_array().unwrap().len(), 1);
    let far = json!({ "expirationDate": iso(3_600_000) });
    let res = call(Method::PATCH, &host, &m, Some(&t), Some(far)).await;
    assert_eq!(
        (res.status.as_u16(), &res.body),
        (200, &json!({ "ok": true }))
    );
    assert!(has().await);
    let clear = json!({ "expirationDate": null });
    call(Method::PATCH, &host, &m, Some(&t), Some(clear))
        .await
        .assert_status(200);
    let list = call(Method::GET, &host, &rows, Some(&t), None).await;
    assert!(
        list.body["assignments"][0]["expirationDate"].is_null(),
        "{}",
        list.body
    );

    // Unassign: the capability goes, a repeat is still 204, a PATCH of a non-member is 404.
    for _ in 0..2 {
        call(Method::DELETE, &host, &m, Some(&t), None)
            .await
            .assert_status(204);
    }
    assert!(!has().await);
    let res = call(
        Method::PATCH,
        &host,
        &m,
        Some(&t),
        Some(json!({ "expirationDate": null })),
    )
    .await;
    res.assert_problem(404, "GRANT_NOT_FOUND");
    // A PATCH without the member is a 400.
    call(Method::PATCH, &host, &m, Some(&t), Some(json!({})))
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    let path = format!("/api/v1/permission-set-groups/{g}");
    call(Method::DELETE, &host, &path, Some(&t), None)
        .await
        .assert_status(204);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn malformed_keys_and_ids_are_client_errors_and_never_a_server_error() {
    let host = host("acme");
    let t = admin(&host).await;
    let (g, s) = (key("gr"), key("gs"));
    set(&host, &t, &s, json!(["orders:read"])).await;
    group(&host, &t, &g, &[&s]).await;
    let (uid, _) = new_user(&host, &t).await;
    let long = "a".repeat(5000);
    let bad_keys = [
        "Bad%20Key",
        "%00",
        "a%00b",
        "UPPER",
        "-lead",
        "%F0%9F%98%80",
        "..%2f..",
        &long,
    ];
    for bad in bad_keys {
        for (method, path, body) in [
            (
                Method::GET,
                format!("/api/v1/permission-set-groups/{bad}"),
                None,
            ),
            (
                Method::PUT,
                format!("/api/v1/permission-set-groups/{bad}"),
                Some(json!({ "label": "x" })),
            ),
            (
                Method::DELETE,
                format!("/api/v1/permission-set-groups/{bad}"),
                None,
            ),
            (
                Method::GET,
                format!("/api/v1/permission-set-groups/{bad}/assignments"),
                None,
            ),
            (
                Method::POST,
                format!("/api/v1/permission-set-groups/{bad}/components"),
                Some(json!({ "setKey": s })),
            ),
            (
                Method::POST,
                format!("/api/v1/users/{uid}/permission-set-groups/{bad}"),
                None,
            ),
            (
                Method::PATCH,
                format!("/api/v1/users/{uid}/permission-set-groups/{bad}"),
                Some(json!({ "expirationDate": null })),
            ),
            (
                Method::DELETE,
                format!("/api/v1/users/{uid}/permission-set-groups/{bad}"),
                None,
            ),
        ] {
            let res = call(method.clone(), &host, &path, Some(&t), body).await;
            assert!(
                res.status.is_client_error(),
                "{method} {path}: {} {}",
                res.status,
                res.body
            );
            assert!(
                res.body["code"] == "GROUP_NOT_FOUND" || res.status.as_u16() == 404,
                "{path}: {}",
                res.body
            );
        }
        // A bad component key is SET_NOT_FOUND, never a 500.
        let path = format!("/api/v1/permission-set-groups/{g}/components");
        for method in [Method::POST, Method::DELETE] {
            let body = json!({ "setKey": bad.replace("%00", "\u{0}").replace("%20", " ") });
            let res = call(method, &host, &path, Some(&t), Some(body)).await;
            res.assert_problem(404, "SET_NOT_FOUND");
        }
    }
    // Bad user ids and bodies.
    for id in ["not-a-uuid", "00000000-0000-0000-0000-000000000000", "%00"] {
        let path = format!("/api/v1/users/{id}/permission-set-groups/{g}");
        for method in [Method::POST, Method::DELETE] {
            call(method, &host, &path, Some(&t), None)
                .await
                .assert_problem(404, "USER_NOT_FOUND");
        }
    }
    let path = format!("/api/v1/permission-set-groups/{g}/components");
    for body in [json!({}), json!({ "setKey": 5 }), json!([]), Value::Null] {
        let res = call(Method::POST, &host, &path, Some(&t), Some(body)).await;
        assert!(res.status.is_client_error(), "{}", res.body);
    }
    let kept = call(
        Method::GET,
        &host,
        &format!("/api/v1/permission-set-groups/{g}"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(component_keys(&kept.body), [s]);
    let path = format!("/api/v1/permission-set-groups/{g}");
    call(Method::DELETE, &host, &path, Some(&t), None)
        .await
        .assert_status(204);
}

/// User-admin T4 (S6): the group list carries the people assigned, counting only active users
/// and non-expired memberships, and never those of another tenant's group with the same key.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_list_counts_the_people_assigned_to_each_group() {
    let (h, gh, pool) = (host("acme"), host("globex"), sql().await);
    let (t, gt) = (admin(&h).await, admin(&gh).await);
    let k = key("cg");
    group(&h, &t, &k, &[]).await;
    group(&gh, &gt, &k, &[]).await;
    let count = |host: String, t: String, k: String| async move {
        let res = call(
            Method::GET,
            &host,
            "/api/v1/permission-set-groups",
            Some(&t),
            None,
        )
        .await;
        res.assert_status(200);
        let g = res.body["groups"]
            .as_array()
            .unwrap()
            .iter()
            .find(|g| g["key"] == k.as_str())
            .unwrap()
            .clone();
        g["peopleAssigned"].clone()
    };
    assert_eq!(count(h.clone(), t.clone(), k.clone()).await, json!(0));

    let (active, inactive, expired, permanent) = (
        new_user(&h, &t).await.0,
        new_user(&h, &t).await.0,
        new_user(&h, &t).await.0,
        new_user(&h, &t).await.0,
    );
    join(&h, &t, &active, &k, Value::Null)
        .await
        .assert_status(204);
    join(&h, &t, &permanent, &k, json!(iso(3_600_000)))
        .await
        .assert_status(204);
    join(&h, &t, &inactive, &k, Value::Null)
        .await
        .assert_status(204);
    join(&h, &t, &expired, &k, json!(iso(3_600_000)))
        .await
        .assert_status(204);
    let tenant: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = 'acme'")
        .fetch_one(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE users SET is_active = false WHERE tenant_id = $1 AND id = $2")
        .bind(tenant)
        .bind(Uuid::parse_str(&inactive).unwrap())
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE user_permission_set_groups SET expiration_date = now() - interval '1 hour' \
         WHERE tenant_id = $1 AND user_id = $2",
    )
    .bind(tenant)
    .bind(Uuid::parse_str(&expired).unwrap())
    .execute(&pool)
    .await
    .unwrap();
    let other = new_user(&gh, &gt).await.0;
    join(&gh, &gt, &other, &k, Value::Null)
        .await
        .assert_status(204);

    assert_eq!(count(h.clone(), t.clone(), k.clone()).await, json!(2));
    assert_eq!(count(gh, gt, k).await, json!(1));
}
