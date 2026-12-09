//! Full-list reorder (S30): `PUT` with exactly the current slugs, for apps and for the tabs of one
//! app; every bad list is refused and leaves the order unchanged.

use super::*;

async fn put(path: &str, t: &str, body: Value) -> Res {
    call(Method::PUT, &format!("{ADMIN}{path}"), Some(t), Some(body)).await
}

fn names(listing: &[(String, Vec<String>)]) -> Vec<String> {
    listing.iter().map(|(s, _)| s.clone()).collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn apps_are_reordered_by_the_full_list_and_the_navigation_follows() {
    sweep().await;
    let admin = admin().await;
    let (a, b) = (slug(), slug());
    create_app(&admin, &a).await.assert_status(201);
    create_app(&admin, &b).await.assert_status(201);
    // A disabled app is part of the list too.
    call(
        Method::PATCH,
        &format!("{ADMIN}/apps/{b}"),
        Some(&admin),
        Some(json!({ "isActive": false })),
    )
    .await
    .assert_status(200);
    let original = names(&listing(&admin).await);
    assert_eq!(original[original.len() - 2..], [a.clone(), b.clone()]);
    let mut reversed = original.clone();
    reversed.reverse();
    let res = put("/apps/order", &admin, json!({ "slugs": reversed })).await;
    res.assert_status(200);
    let returned: Vec<String> = res.body["apps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["slug"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(returned, reversed);
    assert_eq!(names(&listing(&admin).await), reversed);
    // The user navigation (active apps only) follows the new order.
    let seen: Vec<String> = nav(&admin).await.into_iter().map(|(s, _)| s).collect();
    let want: Vec<String> = reversed.iter().filter(|s| **s != b).cloned().collect();
    let seen_known: Vec<String> = seen.iter().filter(|s| want.contains(s)).cloned().collect();
    assert_eq!(seen_known, want);
    // Back to the original.
    put("/apps/order", &admin, json!({ "slugs": original }))
        .await
        .assert_status(200);
    assert_eq!(names(&listing(&admin).await), original);
    sweep().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_app_list_that_is_not_exactly_the_current_slugs_is_refused() {
    sweep().await;
    let admin = admin().await;
    let a = slug();
    create_app(&admin, &a).await.assert_status(201);
    let current = names(&listing(&admin).await);
    let mut reversed = current.clone();
    reversed.reverse();
    let mut missing = reversed.clone();
    missing.pop();
    let mut unknown = reversed.clone();
    unknown.push("no-such-app".into());
    let mut duplicate = reversed.clone();
    duplicate[0] = duplicate[1].clone();
    let mut extra_duplicate = reversed.clone();
    extra_duplicate.push(reversed[0].clone());
    for (label, list) in [
        ("missing", missing),
        ("unknown", unknown),
        ("duplicate", duplicate),
        ("extra duplicate", extra_duplicate),
        ("empty", vec![]),
    ] {
        let res = put("/apps/order", &admin, json!({ "slugs": list })).await;
        res.assert_problem(422, "INVALID_ORDER");
        assert!(!res.pointers().is_empty(), "{label}: {}", res.body);
        assert_eq!(names(&listing(&admin).await), current, "{label}");
    }
    for body in [
        json!({}),
        json!({ "slugs": "sellium" }),
        json!({ "slugs": [1, 2] }),
        json!({ "slugs": null }),
    ] {
        put("/apps/order", &admin, body)
            .await
            .assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(names(&listing(&admin).await), current);
    }
    sweep().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_tabs_of_one_app_are_reordered_without_touching_another_app() {
    sweep().await;
    let admin = admin().await;
    let (app, other) = (slug(), slug());
    create_app(&admin, &app).await.assert_status(201);
    create_app(&admin, &other).await.assert_status(201);
    let tabs: Vec<String> = (0..3).map(|_| slug()).collect();
    for t in &tabs {
        create_component_tab(&admin, &app, t)
            .await
            .assert_status(201);
    }
    let kept = slug();
    create_component_tab(&admin, &other, &kept)
        .await
        .assert_status(201);
    let path = format!("/apps/{app}/tabs/order");
    let order = vec![tabs[2].clone(), tabs[0].clone(), tabs[1].clone()];
    let res = put(&path, &admin, json!({ "slugs": order })).await;
    res.assert_status(200);
    assert_eq!(res.body["slug"], app.as_str());
    let in_body: Vec<&str> = res.body["tabs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["slug"].as_str().unwrap())
        .collect();
    assert_eq!(in_body, order);
    let listed = listing(&admin).await;
    assert_eq!(listed.iter().find(|(s, _)| *s == app).unwrap().1, order);
    assert_eq!(
        listed.iter().find(|(s, _)| *s == other).unwrap().1,
        std::slice::from_ref(&kept)
    );
    assert_eq!(
        nav(&admin).await.iter().find(|(s, _)| *s == app).unwrap().1,
        order
    );
    // Bad lists: missing, unknown, a tab of another app, duplicate, empty.
    for list in [
        vec![tabs[0].clone(), tabs[1].clone()],
        vec![
            tabs[0].clone(),
            tabs[1].clone(),
            tabs[2].clone(),
            "no-such".into(),
        ],
        vec![tabs[0].clone(), tabs[1].clone(), kept.clone()],
        vec![tabs[0].clone(), tabs[0].clone(), tabs[1].clone()],
        vec![],
    ] {
        put(&path, &admin, json!({ "slugs": list }))
            .await
            .assert_problem(422, "INVALID_ORDER");
        let listed = listing(&admin).await;
        assert_eq!(listed.iter().find(|(s, _)| *s == app).unwrap().1, order);
    }
    put(
        "/apps/no-such-app/tabs/order",
        &admin,
        json!({ "slugs": [] }),
    )
    .await
    .assert_problem(404, "APP_NOT_FOUND");
    sweep().await;
}
