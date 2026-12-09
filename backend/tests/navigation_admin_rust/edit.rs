//! Edit, immutable fields, disable/enable and their effect on `GET /api/v1/navigation`.

use super::*;

async fn app_row(slug: &str) -> (String, Option<String>, bool) {
    sqlx::query_as("SELECT label, icon, is_active FROM meta_apps WHERE slug = $1")
        .bind(slug)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

async fn tab_row(slug: &str) -> (String, Option<String>, Value, bool) {
    let (label, component, config, active): (String, Option<String>, String, bool) =
        sqlx::query_as(
            "SELECT label, component_key, config::text, is_active FROM meta_tabs WHERE slug = $1",
        )
        .bind(slug)
        .fetch_one(&sql().await)
        .await
        .unwrap();
    (
        label,
        component,
        serde_json::from_str(&config).unwrap(),
        active,
    )
}

async fn patch(path: &str, t: &str, body: Value) -> Res {
    call(
        Method::PATCH,
        &format!("{ADMIN}{path}"),
        Some(t),
        Some(body),
    )
    .await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn slugs_and_system_flags_are_immutable_and_unknown_members_are_refused() {
    sweep().await;
    let admin = admin().await;
    let (app, tab) = (slug(), slug());
    create_app(&admin, &app).await.assert_status(201);
    create_component_tab(&admin, &app, &tab)
        .await
        .assert_status(201);
    let app_path = format!("/apps/{app}");
    let tab_path = format!("/apps/{app}/tabs/{tab}");
    for (path, body, pointer) in [
        (&app_path, json!({ "slug": "other" }), "/slug"),
        (&app_path, json!({ "label": "New", "slug": app }), "/slug"),
        (&app_path, json!({ "isSystem": true }), "/isSystem"),
        (&app_path, json!({ "sortOrder": 5 }), "/sortOrder"),
        (&app_path, json!({ "unknown": 1 }), "/unknown"),
        (&app_path, json!({}), ""),
        (&tab_path, json!({ "slug": "other" }), "/slug"),
        (&tab_path, json!({ "appSlug": "arconte" }), "/appSlug"),
        (
            &tab_path,
            json!({ "objectApiName": "Customer" }),
            "/objectApiName",
        ),
        (
            &tab_path,
            json!({ "label": "New", "isSystem": false }),
            "/isSystem",
        ),
    ] {
        let res = patch(path, &admin, body.clone()).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        if !pointer.is_empty() {
            assert!(
                res.pointers().contains(&pointer.to_string()),
                "{body}: {}",
                res.body
            );
        }
    }
    // Nothing changed, not even the label that travelled with a rejected member.
    assert_eq!(
        app_row(&app).await,
        ("Nav app".into(), Some("star".into()), true)
    );
    assert_eq!(
        tab_row(&tab).await,
        ("Nav tab".into(), Some("NavPage".into()), json!({}), true)
    );
    assert_eq!(
        listing(&admin).await.last().unwrap(),
        &(app.clone(), vec![tab.clone()])
    );
    sweep().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn label_icon_component_and_config_are_edited_and_unknown_targets_are_404() {
    sweep().await;
    let admin = admin().await;
    let (app, tab) = (slug(), slug());
    create_app(&admin, &app).await.assert_status(201);
    create_component_tab(&admin, &app, &tab)
        .await
        .assert_status(201);
    let res = patch(
        &format!("/apps/{app}"),
        &admin,
        json!({ "label": "Renamed", "icon": "bolt" }),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["label"], "Renamed");
    assert_eq!(res.body["icon"], "bolt");
    assert_eq!(res.body["tabs"][0]["slug"], tab.as_str());
    let res = patch(&format!("/apps/{app}"), &admin, json!({ "icon": null })).await;
    res.assert_status(200);
    assert_eq!(res.body["icon"], Value::Null);
    assert_eq!(app_row(&app).await, ("Renamed".into(), None, true));
    let path = format!("/apps/{app}/tabs/{tab}");
    let res = patch(
        &path,
        &admin,
        json!({ "label": "T2", "componentKey": "OtherPage", "config": { "k": [1, 2] }, "icon": "x" }),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["label"], "T2");
    assert_eq!(res.body["componentKey"], "OtherPage");
    assert_eq!(res.body["config"], json!({ "k": [1, 2] }));
    assert_eq!(res.body["icon"], "x");
    // A component tab cannot lose its component (a tab renders something).
    let res = patch(&path, &admin, json!({ "componentKey": null })).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(res.pointers(), ["/componentKey"]);
    assert_eq!(tab_row(&tab).await.1.as_deref(), Some("OtherPage"));
    // An object tab may drop its component.
    let obj = slug();
    let body = json!({ "slug": obj, "label": "C", "componentKey": "CustomerPage", "objectApiName": "Customer" });
    call(
        Method::POST,
        &format!("{ADMIN}/apps/{app}/tabs"),
        Some(&admin),
        Some(body),
    )
    .await
    .assert_status(201);
    let res = patch(
        &format!("/apps/{app}/tabs/{obj}"),
        &admin,
        json!({ "componentKey": null }),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["componentKey"], Value::Null);
    assert_eq!(res.body["objectApiName"], "Customer");
    // Unknown targets.
    patch("/apps/no-such-app", &admin, json!({ "label": "X" }))
        .await
        .assert_problem(404, "APP_NOT_FOUND");
    patch(
        &format!("/apps/{app}/tabs/no-such-tab"),
        &admin,
        json!({ "label": "X" }),
    )
    .await
    .assert_problem(404, "TAB_NOT_FOUND");
    patch(
        &format!("/apps/arconte/tabs/{tab}"),
        &admin,
        json!({ "label": "X" }),
    )
    .await
    .assert_problem(404, "TAB_NOT_FOUND");
    patch(
        &format!("/apps/no-such-app/tabs/{tab}"),
        &admin,
        json!({ "label": "X" }),
    )
    .await
    .assert_problem(404, "APP_NOT_FOUND");
    let res = patch(
        &format!("/apps/{app}"),
        &admin,
        json!({ "label": "x".repeat(81) }),
    )
    .await;
    res.assert_problem(400, "VALIDATION_ERROR");
    sweep().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_disabled_app_leaves_navigation_keeps_its_tabs_and_can_be_enabled_again() {
    sweep().await;
    let admin = admin().await;
    let (app, tab) = (slug(), slug());
    create_app(&admin, &app).await.assert_status(201);
    create_component_tab(&admin, &app, &tab)
        .await
        .assert_status(201);
    assert!(
        nav(&admin)
            .await
            .iter()
            .any(|(s, t)| *s == app && *t == [tab.clone()])
    );
    let path = format!("/apps/{app}");
    let res = patch(&path, &admin, json!({ "isActive": false })).await;
    res.assert_status(200);
    assert_eq!(res.body["isActive"], false);
    assert_eq!(
        res.body["tabs"][0]["isActive"], true,
        "its tabs are untouched"
    );
    assert!(
        tab_row(&tab).await.3,
        "the tab row stays active in the database"
    );
    assert!(!app_row(&app).await.2);
    assert!(!nav(&admin).await.iter().any(|(s, _)| *s == app));
    assert!(
        listing(&admin).await.iter().any(|(s, _)| *s == app),
        "the admin list keeps it"
    );
    let res = patch(&path, &admin, json!({ "isActive": true })).await;
    res.assert_status(200);
    assert_eq!(res.body["isActive"], true);
    assert!(tab_row(&tab).await.3, "tab rows were never touched");
    assert!(
        nav(&admin)
            .await
            .iter()
            .any(|(s, t)| *s == app && *t == [tab.clone()])
    );
    // A disabled tab leaves the navigation of an enabled app.
    let res = patch(
        &format!("{path}/tabs/{tab}"),
        &admin,
        json!({ "isActive": false }),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["isActive"], false);
    assert!(
        nav(&admin)
            .await
            .iter()
            .any(|(s, t)| *s == app && t.is_empty())
    );
    sweep().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_system_app_can_be_disabled_and_enabled_but_never_deleted() {
    sweep().await;
    let admin = admin().await;
    let res = patch("/apps/sellium", &admin, json!({ "isActive": false })).await;
    res.assert_status(200);
    assert_eq!(res.body["isSystem"], true);
    assert_eq!(res.body["isActive"], false);
    assert_eq!(res.body["tabs"].as_array().unwrap().len(), 5);
    assert!(!nav(&admin).await.iter().any(|(s, _)| s == "sellium"));
    assert!(nav(&admin).await.iter().any(|(s, _)| s == "arconte"));
    let listed = listing(&admin).await;
    assert!(
        listed
            .iter()
            .any(|(s, tabs)| s == "sellium" && tabs.len() == 5)
    );
    // There is no delete route, and the app role could not anyway.
    for path in ["/apps/sellium", "/apps/sellium/tabs/customers"] {
        let res = call(
            Method::DELETE,
            &format!("{ADMIN}{path}"),
            Some(&admin),
            None,
        )
        .await;
        assert!(
            [404, 405].contains(&res.status.as_u16()),
            "DELETE {path}: {}",
            res.status
        );
    }
    assert_eq!(app_row("sellium").await.0, "Sellium");
    let res = patch("/apps/sellium", &admin, json!({ "isActive": true })).await;
    res.assert_status(200);
    assert_eq!(res.body["isActive"], true);
    assert!(
        nav(&admin)
            .await
            .iter()
            .any(|(s, t)| s == "sellium" && t.len() == 5)
    );
    sweep().await;
}
