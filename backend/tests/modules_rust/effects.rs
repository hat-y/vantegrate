//! What a licence changes: `/me`, the navigation, the admin list and the admin create routes.

use super::*;

fn find<'a>(apps: &'a Value, slug: &str) -> &'a Value {
    apps["apps"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["slug"] == slug)
        .unwrap_or_else(|| panic!("app {slug} in {apps}"))
}

fn tab<'a>(app: &'a Value, slug: &str) -> &'a Value {
    app["tabs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["slug"] == slug)
        .unwrap_or_else(|| panic!("tab {slug} in {app}"))
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn me_lists_the_modules_the_tenant_is_licensed_for() {
    // Restores the licences even if an assertion below fails or panics.
    let _licence_0 = licence_guard::LicenceGuard::new("acme", "media");
    let _licence_1 = licence_guard::LicenceGuard::new("acme", "arconte");
    reset().await;
    let t = admin().await;
    let res = call(Method::GET, ME, Some(&t), None).await;
    res.assert_status(200);
    assert_eq!(res.body["modules"], json!(MODULES), "{}", res.body);
    // The existing members are untouched.
    assert_eq!(res.body["user"]["email"], "admin@example.test");
    assert!(res.body["user"]["permissions"].is_array());

    revoke("media").await;
    revoke("arconte").await;
    let res = call(Method::GET, ME, Some(&t), None).await;
    assert_eq!(
        res.body["modules"],
        json!([
            "assistant-runtime",
            "sellium-chat",
            "sellium-orders",
            "vantios"
        ])
    );
    reset().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn navigation_hides_an_unlicensed_app_and_tab_and_shows_them_once_licensed() {
    // Restores the licences even if an assertion below fails or panics.
    let _licence_0 = licence_guard::LicenceGuard::new("acme", "arconte");
    let _licence_1 = licence_guard::LicenceGuard::new("acme", "sellium-chat");
    let _licence_2 = licence_guard::LicenceGuard::new("acme", "sellium-orders");
    reset().await;
    let t = admin().await;
    let full = nav(&t).await;
    let sellium = full.iter().find(|(a, _)| a == "sellium").unwrap();
    assert!(sellium.1.contains(&"chat-console".to_string()));
    assert!(sellium.1.contains(&"orders".to_string()));
    assert!(full.iter().any(|(a, _)| a == "arconte"));

    // An unlicensed app is invisible with all its tabs.
    revoke("arconte").await;
    let now = nav(&t).await;
    assert!(!now.iter().any(|(a, _)| a == "arconte"), "{now:?}");
    assert!(now.iter().any(|(a, _)| a == "sellium"));

    // An unlicensed tab is invisible; its siblings stay.
    revoke("sellium-chat").await;
    revoke("sellium-orders").await;
    let now = nav(&t).await;
    let sellium = now.iter().find(|(a, _)| a == "sellium").unwrap();
    assert!(!sellium.1.contains(&"chat-console".to_string()), "{now:?}");
    assert!(!sellium.1.contains(&"orders".to_string()), "{now:?}");
    for kept in ["customers", "products", "categories"] {
        assert!(sellium.1.contains(&kept.to_string()), "{kept}");
    }

    reset().await;
    assert_eq!(
        nav(&t).await,
        full,
        "licensing again restores the navigation"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_admin_list_keeps_unlicensed_entries_and_flags_them() {
    // Restores the licences even if an assertion below fails or panics.
    let _licence_0 = licence_guard::LicenceGuard::new("acme", "arconte");
    let _licence_1 = licence_guard::LicenceGuard::new("acme", "sellium-chat");
    reset().await;
    let t = admin().await;
    let list = listing(&t).await;
    assert_eq!(find(&list, "arconte")["moduleKey"], "arconte");
    assert_eq!(find(&list, "sellium")["moduleKey"], Value::Null);
    let sellium = find(&list, "sellium");
    assert_eq!(tab(sellium, "chat-console")["moduleKey"], "sellium-chat");
    assert_eq!(tab(sellium, "orders")["moduleKey"], "sellium-orders");
    assert_eq!(tab(sellium, "customers")["moduleKey"], Value::Null);
    for app in list["apps"].as_array().unwrap() {
        assert_eq!(app["licensed"], true, "{app}");
        for t in app["tabs"].as_array().unwrap() {
            assert_eq!(t["licensed"], true, "{t}");
        }
    }

    revoke("arconte").await;
    revoke("sellium-chat").await;
    let list = listing(&t).await;
    let arconte = find(&list, "arconte");
    assert_eq!(arconte["licensed"], false);
    // The tabs of an unlicensed app are unlicensed too, whatever their own key.
    assert_eq!(tab(arconte, "mesa-de-entrada")["licensed"], false);
    let sellium = find(&list, "sellium");
    assert_eq!(sellium["licensed"], true);
    assert_eq!(tab(sellium, "chat-console")["licensed"], false);
    assert_eq!(tab(sellium, "orders")["licensed"], true);
    assert_eq!(tab(sellium, "customers")["licensed"], true);
    reset().await;
}

async fn stored(pool: &sqlx::PgPool) -> (i64, i64, i64) {
    sqlx::query_as(
        "SELECT (SELECT count(*) FROM meta_apps WHERE slug LIKE 'mo-%'), \
                (SELECT count(*) FROM meta_tabs WHERE slug LIKE 'mo-%'), \
                (SELECT count(*) FROM setup_audit_trail WHERE target_key LIKE 'mo-%' \
                    OR target_key LIKE '%.mo-%')",
    )
    .fetch_one(pool)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_admin_refuses_a_module_the_tenant_lacks_and_stores_nothing() {
    // Restores the licences even if an assertion below fails or panics.
    let _licence_0 = licence_guard::LicenceGuard::new("acme", "media");
    reset().await;
    let pool = sql().await;
    let t = admin().await;
    revoke("media").await;
    let app = slug();
    let tab_slug = slug();
    let path = format!("{ADMIN}/apps");

    let res = call(
        Method::POST,
        &path,
        Some(&t),
        Some(json!({ "slug": app, "label": "Mo app", "moduleKey": "media" })),
    )
    .await;
    res.assert_problem(422, "MODULE_NOT_LICENSED");
    assert_eq!(res.pointers(), ["/moduleKey"]);
    assert_eq!(stored(&pool).await, (0, 0, 0), "nothing stored");

    // A licensed app, then a tab with a module the tenant lacks.
    let res = call(
        Method::POST,
        &path,
        Some(&t),
        Some(json!({ "slug": app, "label": "Mo app", "moduleKey": "arconte" })),
    )
    .await;
    res.assert_status(201);
    assert_eq!(res.body["moduleKey"], "arconte");
    assert_eq!(res.body["licensed"], true);
    let before = stored(&pool).await;
    let tabs = format!("{ADMIN}/apps/{app}/tabs");
    let body = json!({
        "slug": tab_slug, "label": "Mo tab", "componentKey": "MoPage", "moduleKey": "media"
    });
    let res = call(Method::POST, &tabs, Some(&t), Some(body.clone())).await;
    res.assert_problem(422, "MODULE_NOT_LICENSED");
    assert_eq!(res.pointers(), ["/moduleKey"]);
    assert_eq!(
        stored(&pool).await,
        before,
        "the tab and its audit row do not exist"
    );

    // Licensed again: the same request is accepted and carries the key.
    reset_license("media").await;
    let res = call(Method::POST, &tabs, Some(&t), Some(body)).await;
    res.assert_status(201);
    assert_eq!(res.body["moduleKey"], "media");
    assert_eq!(res.body["licensed"], true);
    reset().await;
}

async fn reset_license(key: &str) {
    let pool = sql().await;
    let tenant = tenant_id(&pool, "acme").await;
    license(&pool, tenant, key).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_unknown_or_malformed_module_key_is_a_validation_error() {
    reset().await;
    let pool = sql().await;
    let t = admin().await;
    for bad in [json!("bogus"), json!(""), json!(7), json!("ARCONTE")] {
        let body = json!({ "slug": slug(), "label": "Mo app", "moduleKey": bad });
        let res = call(Method::POST, &format!("{ADMIN}/apps"), Some(&t), Some(body)).await;
        assert_eq!(res.status.as_u16(), 400, "{bad}: {}", res.body);
        assert_eq!(res.body["code"], "VALIDATION_ERROR", "{bad}");
    }
    assert_eq!(stored(&pool).await, (0, 0, 0));
    // An app without a module key stays valid (`null` is the same as absent).
    let body = json!({ "slug": slug(), "label": "Mo app", "moduleKey": null });
    let res = call(Method::POST, &format!("{ADMIN}/apps"), Some(&t), Some(body)).await;
    res.assert_status(201);
    assert_eq!(res.body["moduleKey"], Value::Null);
    reset().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_module_key_of_an_entry_cannot_be_changed() {
    reset().await;
    let t = admin().await;
    for (path, field) in [
        (
            format!("{ADMIN}/apps/arconte"),
            json!({ "moduleKey": "media" }),
        ),
        (
            format!("{ADMIN}/apps/arconte/tabs/mesa-de-entrada"),
            json!({ "moduleKey": null }),
        ),
    ] {
        let res = call(Method::PATCH, &path, Some(&t), Some(field)).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), ["/moduleKey"], "{path}");
    }
    let list = listing(&t).await;
    assert_eq!(find(&list, "arconte")["moduleKey"], "arconte");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn me_default_app_skips_an_app_whose_module_is_not_licensed() {
    // Restores the licence even if an assertion below fails or panics.
    let _licence = licence_guard::LicenceGuard::new("acme", "arconte");
    reset().await;
    let t = admin().await;
    let tag = slug();
    let (g_first, g_second, set_key) = (format!("{tag}-a"), format!("{tag}-b"), format!("{tag}-s"));
    let email = format!("{tag}@example.test");
    let password = env("CONTRACT_PASSWORD");
    let body = json!({ "email": email, "displayName": "Licencias" });
    let reg = call(Method::POST, "/api/v1/auth/register", Some(&t), Some(body)).await;
    reg.assert_status(201);
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), HOST, &email, &password).await;

    let uid = reg.body["id"].as_str().unwrap().to_string();
    let login = json!({ "email": email, "password": password });
    let token = call(Method::POST, "/api/v1/auth/login", None, Some(login))
        .await
        .body["accessToken"]
        .as_str()
        .unwrap()
        .to_string();
    let grants = json!(["app.arconte:visible", "app.sellium:visible"]);
    let set = json!({ "key": set_key, "label": "Licencias", "grants": grants });
    call(Method::POST, "/api/v1/permission-sets", Some(&t), Some(set))
        .await
        .assert_status(201);
    // "A" (arconte) sorts before "B" (sellium).
    for (k, label, app) in [
        (&g_first, "A arconte", "arconte"),
        (&g_second, "B sellium", "sellium"),
    ] {
        let body =
            json!({ "key": k, "label": label, "defaultAppSlug": app, "initialSets": [set_key] });
        call(
            Method::POST,
            "/api/v1/permission-set-groups",
            Some(&t),
            Some(body),
        )
        .await
        .assert_status(201);
        let path = format!("/api/v1/users/{uid}/permission-set-groups/{k}");
        call(
            Method::POST,
            &path,
            Some(&t),
            Some(json!({ "expirationDate": null })),
        )
        .await
        .assert_status(204);
    }
    let default_app = || async {
        let res = call(Method::GET, ME, Some(&token), None).await;
        res.assert_status(200);
        res.body["defaultAppSlug"].clone()
    };
    assert_eq!(default_app().await, "arconte");

    revoke("arconte").await;
    assert_eq!(
        default_app().await,
        "sellium",
        "arconte is not licensed: skipped"
    );
    reset().await;
    assert_eq!(default_app().await, "arconte", "licensed again");

    for k in [&g_first, &g_second] {
        call(
            Method::DELETE,
            &format!("/api/v1/permission-set-groups/{k}"),
            Some(&t),
            None,
        )
        .await
        .assert_status(204);
    }
    call(
        Method::DELETE,
        &format!("/api/v1/permission-sets/{set_key}"),
        Some(&t),
        None,
    )
    .await
    .assert_status(204);
}

/// S19c: the administrator holds every grant, also of modules the tenant has not contracted, and
/// such a grant opens nothing.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_grant_of_an_unlicensed_module_opens_nothing() {
    let _licence = licence_guard::LicenceGuard::new("acme", "arconte");
    reset().await;
    let t = admin().await;
    let documents = "/api/v1/arconte/documents";
    call(Method::GET, documents, Some(&t), None)
        .await
        .assert_status(200);
    revoke("arconte").await;
    let me = call(Method::GET, ME, Some(&t), None).await;
    let held = me.body["user"]["permissions"].as_array().unwrap().clone();
    for grant in ["arconte_documents:read", "tool.arconte-settings:execute"] {
        assert!(held.iter().any(|p| p == grant), "{grant}: {held:?}");
    }
    let refused = call(Method::GET, documents, Some(&t), None).await;
    refused.assert_status(403);
    reset().await;
}
