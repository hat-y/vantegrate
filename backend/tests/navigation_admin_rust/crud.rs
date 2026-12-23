//! Create, edit, disable and enable apps and tabs; the gate; grants for setup managers; immutable
//! slugs; duplicates; object tabs.

use super::*;
use vantegrate_core_types::grants::{Action, ActionMask};

/// `(sets holding setup:manage, of those with `visible` on the resource, grants of any set)`.
/// `(set key, mask)` of every grant on the tab `key`.
async fn tab_holders(key: &str) -> Vec<(String, i32)> {
    let pool = sql().await;
    sqlx::query_as(
        "SELECT s.key, g.actions_mask FROM permission_set_grants g \
         JOIN permission_sets s ON s.id = g.permission_set_id \
         WHERE g.tenant_id = $1 AND g.resource_type = 'tab' AND g.resource_key = $2",
    )
    .bind(tenant_id(&pool).await)
    .bind(key)
    .fetch_all(&pool)
    .await
    .unwrap()
}

async fn grants_on(kind: &str, key: &str) -> (i64, i64, i64) {
    let pool = sql().await;
    let tenant = tenant_id(&pool).await;
    let manage = ActionMask::of(&[Action::Manage]).to_db();
    let visible = ActionMask::of(&[Action::Visible]).to_db();
    let managers: Vec<Uuid> = sqlx::query_scalar(
        "SELECT permission_set_id FROM permission_set_grants WHERE tenant_id = $1 \
         AND resource_type = 'setup' AND resource_key = 'setup' AND (actions_mask & $2) <> 0",
    )
    .bind(tenant)
    .bind(manage)
    .fetch_all(&pool)
    .await
    .unwrap();
    let rows: Vec<(Uuid, i32)> = sqlx::query_as(
        "SELECT permission_set_id, actions_mask FROM permission_set_grants \
         WHERE tenant_id = $1 AND resource_type = $2 AND resource_key = $3",
    )
    .bind(tenant)
    .bind(kind)
    .bind(key)
    .fetch_all(&pool)
    .await
    .unwrap();
    let granted = managers
        .iter()
        .filter(|m| {
            rows.iter()
                .any(|(s, mask)| s == *m && mask & visible == visible)
        })
        .count() as i64;
    (managers.len() as i64, granted, rows.len() as i64)
}

async fn count(table: &str, slug: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT count(*) FROM {table} WHERE slug = $1"))
        .bind(slug)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_route_needs_setup_manage_and_a_rejected_call_writes_nothing() {
    sweep().await;
    let admin = admin().await;
    let nobody = new_user(&admin).await;
    let app = slug();
    let routes: [(Method, String, Value); 7] = [
        (Method::GET, ADMIN.into(), json!(null)),
        (
            Method::POST,
            format!("{ADMIN}/apps"),
            json!({ "slug": app, "label": "X" }),
        ),
        (
            Method::PATCH,
            format!("{ADMIN}/apps/sellium"),
            json!({ "label": "Hacked" }),
        ),
        (
            Method::PUT,
            format!("{ADMIN}/apps/order"),
            json!({ "slugs": ["arconte", "sellium"] }),
        ),
        (
            Method::POST,
            format!("{ADMIN}/apps/sellium/tabs"),
            json!({ "slug": app, "label": "X", "componentKey": "XPage" }),
        ),
        (
            Method::PATCH,
            format!("{ADMIN}/apps/sellium/tabs/customers"),
            json!({ "label": "Hacked" }),
        ),
        (
            Method::PUT,
            format!("{ADMIN}/apps/sellium/tabs/order"),
            json!({ "slugs": [] }),
        ),
    ];
    let before = listing(&admin).await;
    let audit_before: i64 =
        sqlx::query_scalar("SELECT count(*) FROM setup_audit_trail WHERE section = 'navigation'")
            .fetch_one(&sql().await)
            .await
            .unwrap();
    for (method, path, body) in routes {
        let body = (!body.is_null()).then_some(body);
        call(method.clone(), &path, None, body.clone())
            .await
            .assert_problem(401, "UNAUTHORIZED");
        call(method.clone(), &path, Some(&nobody), body.clone())
            .await
            .assert_problem(403, "FORBIDDEN");
        // A user with another capability is still refused.
        let other = new_user(&admin).await;
        grant(&admin, &other, &["app.sellium:visible", "customers:read"]).await;
        call(method, &path, Some(&other), body)
            .await
            .assert_problem(403, "FORBIDDEN");
    }
    assert_eq!(listing(&admin).await, before);
    assert_eq!(count("meta_apps", &app).await, 0);
    let audit_after: i64 =
        sqlx::query_scalar("SELECT count(*) FROM setup_audit_trail WHERE section = 'navigation'")
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(audit_after, audit_before, "no audit row for a refused call");
    sweep().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_app_is_created_granted_to_every_setup_manager_and_shown_only_to_them() {
    sweep().await;
    let admin = admin().await;
    let before = listing(&admin).await;
    let app = slug();
    let res = create_app(&admin, &app).await;
    res.assert_status(201);
    let a = &res.body;
    assert_eq!(a["slug"], app.as_str());
    assert_eq!(a["label"], "Nav app");
    assert_eq!(a["icon"], "star");
    assert_eq!(a["isActive"], true);
    assert_eq!(a["isSystem"], false);
    assert_eq!(a["tabs"], json!([]));
    assert!(a["createdAt"].as_str().unwrap().ends_with('Z'));
    assert!(Uuid::parse_str(&sql_app_id(&app).await).is_ok());
    // Appended after the existing apps.
    let mut want = before.clone();
    want.push((app.clone(), vec![]));
    assert_eq!(listing(&admin).await, want);
    let (managers, granted, any) = grants_on("app", &app).await;
    assert!(managers >= 1);
    assert_eq!(granted, managers, "every setup:manage set gets `visible`");
    assert_eq!(any, managers, "and nobody else");
    // The administrator sees it in the user navigation; a user without the grant does not.
    assert!(nav(&admin).await.iter().any(|(s, _)| *s == app));
    let user = new_user(&admin).await;
    grant(&admin, &user, &["app.sellium:visible", "customers:read"]).await;
    assert!(!nav(&user).await.iter().any(|(s, _)| *s == app));
    // No back-fill: a setup:manage set created afterwards has no grant on the app.
    let late = slug();
    call(
        Method::POST,
        "/api/v1/permission-sets",
        Some(&admin),
        Some(json!({ "key": late, "label": "Late", "grants": ["setup:manage"] })),
    )
    .await
    .assert_status(201);
    let (_, granted_now, any_now) = grants_on("app", &app).await;
    assert_eq!((granted_now, any_now), (granted, any));
    call(
        Method::DELETE,
        &format!("/api/v1/permission-sets/{late}"),
        Some(&admin),
        None,
    )
    .await
    .assert_status(204);
    sweep().await;
}

async fn sql_app_id(slug: &str) -> String {
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM meta_apps WHERE slug = $1")
        .bind(slug)
        .fetch_one(&sql().await)
        .await
        .unwrap()
        .to_string()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_component_tab_goes_to_setup_managers_and_an_object_tab_to_the_readers_of_its_object() {
    sweep().await;
    let admin = admin().await;
    let app = slug();
    create_app(&admin, &app).await.assert_status(201);
    let (c, o) = (slug(), slug());
    let res = create_component_tab(&admin, &app, &c).await;
    res.assert_status(201);
    assert_eq!(res.body["slug"], c.as_str());
    assert_eq!(res.body["componentKey"], "NavPage");
    assert_eq!(res.body["objectApiName"], Value::Null);
    assert_eq!(res.body["config"], json!({}));
    assert_eq!(res.body["isActive"], true);
    assert_eq!(res.body["isSystem"], false);
    let key = format!("{app}.{c}");
    let (managers, granted, any) = grants_on("tab", &key).await;
    assert_eq!((granted, any), (managers, managers));
    // Every way of reading the object counts; a set that reads another object gets nothing.
    let readers = new_user(&admin).await;
    let mut reading = Vec::new();
    for grant_of in [
        "customers:read",
        "customers:view_all",
        "customers:modify_all",
    ] {
        reading.push(grant(&admin, &readers, &[grant_of]).await);
    }
    let other = grant(&admin, &readers, &["products:read"]).await;
    let body = json!({ "slug": o, "label": "Clientes", "objectApiName": "Customer",
                       "config": { "columns": 3 } });
    let res = call(
        Method::POST,
        &format!("{ADMIN}/apps/{app}/tabs"),
        Some(&admin),
        Some(body),
    )
    .await;
    res.assert_status(201);
    assert_eq!(res.body["objectApiName"], "Customer");
    assert_eq!(res.body["componentKey"], Value::Null);
    assert_eq!(res.body["config"], json!({ "columns": 3 }));
    let holders = tab_holders(&format!("{app}.{o}")).await;
    let visible = ActionMask::of(&[Action::Visible]).to_db();
    for set in &reading {
        assert!(
            holders.contains(&(set.clone(), visible)),
            "{set} {holders:?}"
        );
    }
    assert!(!holders.iter().any(|(k, _)| *k == other), "{holders:?}");
    // Nobody gets it without reading the object.
    let pool = sql().await;
    let without_read: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM permission_set_grants g WHERE g.tenant_id = $1 \
         AND g.resource_type = 'tab' AND g.resource_key = $2 AND NOT EXISTS ( \
           SELECT 1 FROM permission_set_grants r WHERE r.permission_set_id = g.permission_set_id \
             AND r.resource_type = 'object' AND r.resource_key = 'customers' \
             AND (r.actions_mask & 49) <> 0)",
    )
    .bind(tenant_id(&pool).await)
    .bind(format!("{app}.{o}"))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(without_read, 0);
    // Tabs are appended in creation order and the administrator sees both.
    assert_eq!(
        listing(&admin).await.last().unwrap(),
        &(app.clone(), vec![c.clone(), o.clone()])
    );
    let seen = nav(&admin).await;
    assert_eq!(
        seen.iter().find(|(s, _)| *s == app).unwrap().1,
        [c.clone(), o.clone()]
    );
    // A user with only the app grant sees the app without these tabs.
    let user = new_user(&admin).await;
    grant(&admin, &user, &[&format!("app.{app}:visible")]).await;
    assert_eq!(
        nav(&user).await,
        [(app.clone(), Vec::<String>::new())],
        "no tab without a grant"
    );
    sweep().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn duplicates_and_invalid_bodies_are_rejected_and_write_nothing() {
    sweep().await;
    let admin = admin().await;
    let app = slug();
    create_app(&admin, &app).await.assert_status(201);
    create_app(&admin, &app)
        .await
        .assert_problem(409, "DUPLICATE_APP");
    create_app(&admin, "sellium")
        .await
        .assert_problem(409, "DUPLICATE_APP");
    assert_eq!(count("meta_apps", &app).await, 1);
    let tab = slug();
    create_component_tab(&admin, &app, &tab)
        .await
        .assert_status(201);
    create_component_tab(&admin, &app, &tab)
        .await
        .assert_problem(409, "DUPLICATE_TAB");
    assert_eq!(count("meta_tabs", &tab).await, 1);
    // The same tab slug under another app is fine.
    let other = slug();
    create_app(&admin, &other).await.assert_status(201);
    create_component_tab(&admin, &other, &tab)
        .await
        .assert_status(201);
    create_component_tab(&admin, "no-such-app", &slug())
        .await
        .assert_problem(404, "APP_NOT_FOUND");
    let apps = format!("{ADMIN}/apps");
    let tabs = format!("{ADMIN}/apps/{app}/tabs");
    let cases = [
        (&apps, json!({ "slug": "Bad Slug", "label": "X" }), "/slug"),
        (&apps, json!({ "slug": slug(), "label": "  " }), "/label"),
        (&apps, json!({ "slug": slug() }), "/label"),
        (&apps, json!({ "slug": "order", "label": "X" }), "/slug"),
        (
            &apps,
            json!({ "slug": slug(), "label": "X\u{0}" }),
            "/label",
        ),
        (
            &apps,
            json!({ "slug": slug(), "label": "X", "icon": "" }),
            "/icon",
        ),
        (
            &apps,
            json!({ "slug": slug(), "label": "X", "isSystem": true }),
            "/isSystem",
        ),
        (
            &tabs,
            json!({ "slug": slug(), "label": "X" }),
            "/componentKey",
        ),
        (
            &tabs,
            json!({ "slug": slug(), "label": "X", "componentKey": "1bad" }),
            "/componentKey",
        ),
        (
            &tabs,
            json!({ "slug": slug(), "label": "X", "componentKey": "P", "config": [1] }),
            "/config",
        ),
        (
            &tabs,
            json!({ "slug": slug(), "label": "X", "componentKey": "P", "config": { "a": "x\u{0}" } }),
            "/config",
        ),
        (
            &tabs,
            json!({ "slug": "order", "label": "X", "componentKey": "P" }),
            "/slug",
        ),
    ];
    let before = listing(&admin).await;
    for (path, body, pointer) in cases {
        let res = call(Method::POST, path, Some(&admin), Some(body.clone())).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(
            res.pointers().contains(&pointer.to_string()),
            "{body}: {}",
            res.body
        );
    }
    assert_eq!(listing(&admin).await, before);
    sweep().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn object_tabs_need_an_existing_active_object() {
    sweep().await;
    let admin = admin().await;
    let app = slug();
    create_app(&admin, &app).await.assert_status(201);
    let pool = sql().await;
    sqlx::query(
        "INSERT INTO object_definitions (id, tenant_id, api_name, label, plural_label, is_active, \
         permission_resource) VALUES ($1, $2, 'NaObjOff__c', 'Off', 'Offs', false, 'naobjoff')",
    )
    .bind(Uuid::now_v7())
    .bind(tenant_id(&pool).await)
    .execute(&pool)
    .await
    .unwrap();
    for object in ["NaObjOff__c", "NoSuchObject", "customer", ""] {
        let body = json!({ "slug": slug(), "label": "X", "objectApiName": object });
        let res = call(
            Method::POST,
            &format!("{ADMIN}/apps/{app}/tabs"),
            Some(&admin),
            Some(body),
        )
        .await;
        res.assert_problem(422, "INVALID_OBJECT");
        assert_eq!(res.pointers(), ["/objectApiName"], "{object}");
    }
    assert_eq!(
        listing(&admin).await.last().unwrap().1,
        Vec::<String>::new()
    );
    sweep().await;
}
