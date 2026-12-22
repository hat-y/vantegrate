//! `GET /api/v1/navigation` (T11b, ADR-0001 D39): the seeded core apps filtered like Salesforce,
//! fail-closed: app `visible` and not `hidden`; object tabs are listed by the object's `read` and in
//! the menu (`defaultOn`) with `tab.<app>.<slug>:visible`; other tabs by `tab.<app>.<slug>`
//! `visible` (Default On) or `available` (Default Off).

use super::*;

const PATH: &str = "/api/v1/navigation";

/// `[(app, [(tab, defaultOn)])]` of the caller.
async fn nav(host: &str, t: &str) -> Vec<(String, Vec<(String, bool)>)> {
    let res = call(Method::GET, host, PATH, Some(t), None).await;
    res.assert_status(200);
    res.body["apps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            let tabs = a["tabs"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| {
                    (
                        t["slug"].as_str().unwrap().to_string(),
                        t["defaultOn"].as_bool().unwrap(),
                    )
                })
                .collect();
            (a["slug"].as_str().unwrap().to_string(), tabs)
        })
        .collect()
}

fn app(slug: &str, tabs: &[(&str, bool)]) -> (String, Vec<(String, bool)>) {
    (
        slug.to_string(),
        tabs.iter().map(|(s, d)| (s.to_string(), *d)).collect(),
    )
}

async fn user_with(host: &str, admin: &str, grants: &[&str]) -> String {
    let t = new_user(host, admin).await;
    if !grants.is_empty() {
        let grants: Vec<String> = grants.iter().map(|g| g.to_string()).collect();
        grant(host, admin, &t, &grants).await;
    }
    t
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_administrator_sees_the_core_apps_and_a_new_user_sees_nothing() {
    let host = host("acme");
    let admin = admin(&host).await;
    let res = call(Method::GET, &host, PATH, Some(&admin), None).await;
    res.assert_status(200);
    let sellium = &res.body["apps"][0];
    assert_eq!(sellium["label"], "Sellium");
    assert_eq!(sellium["icon"], "chat_bubble");
    let customers = &sellium["tabs"][2];
    assert_eq!(customers["objectApiName"], "Customer");
    assert_eq!(customers["componentKey"], "CustomerPage");
    assert_eq!(customers["config"], json!({}));
    assert_eq!(
        nav(&host, &admin).await,
        [
            app(
                "sellium",
                &[
                    ("panel", true),
                    ("chat-console", true),
                    ("customers", true),
                    ("products", true),
                    ("categories", true),
                    ("orders", true)
                ]
            ),
            app(
                "arconte",
                &[
                    ("estadisticas", true),
                    ("mesa-de-entrada", true),
                    ("consola", true)
                ]
            ),
        ]
    );
    let nobody = new_user(&host, &admin).await;
    assert!(nav(&host, &nobody).await.is_empty(), "fail-closed");
    call(Method::GET, &host, PATH, None, None)
        .await
        .assert_problem(401, "UNAUTHORIZED");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn apps_object_tabs_and_component_tabs_follow_their_own_grants() {
    let host = host("acme");
    let admin = admin(&host).await;
    // The app alone: listed, with no tab.
    let t = user_with(&host, &admin, &["app.sellium:visible"]).await;
    assert_eq!(nav(&host, &t).await, [app("sellium", &[])]);
    // Object read lists the object tab, out of the menu without its `visible`; `available` lists a
    // component tab as Default Off.
    let t = user_with(
        &host,
        &admin,
        &[
            "app.sellium:visible",
            "customers:read",
            "tab.sellium.chat-console:available",
            // The chat console tab also needs the console read tool (chat-console-permissions S3).
            "tool.chat-console-read:execute",
        ],
    )
    .await;
    assert_eq!(
        nav(&host, &t).await,
        [app(
            "sellium",
            &[("chat-console", false), ("customers", false)]
        )]
    );
    // Tab or object grants without the app grant show nothing.
    let t = user_with(
        &host,
        &admin,
        &["customers:read", "tab.arconte.mesa-de-entrada:visible"],
    )
    .await;
    assert!(nav(&host, &t).await.is_empty());
    // `hidden` wins over `visible`.
    let t = user_with(
        &host,
        &admin,
        &[
            "app.arconte:visible",
            "app.arconte:hidden",
            "tab.arconte.mesa-de-entrada:visible",
        ],
    )
    .await;
    assert!(nav(&host, &t).await.is_empty());
    let t = user_with(
        &host,
        &admin,
        &["app.arconte:visible", "tab.arconte.mesa-de-entrada:visible"],
    )
    .await;
    assert_eq!(
        nav(&host, &t).await,
        [app("arconte", &[("mesa-de-entrada", true)])]
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_object_tab_is_listed_by_read_and_in_the_menu_by_its_visible_grant() {
    let host = host("acme");
    let admin = admin(&host).await;
    let visible = "tab.sellium.customers:visible";
    // Every read action lists the tab; only `visible` puts it in the menu.
    for read in [
        "customers:read",
        "customers:view_all",
        "customers:modify_all",
    ] {
        let t = user_with(&host, &admin, &["app.sellium:visible", read]).await;
        assert_eq!(
            nav(&host, &t).await,
            [app("sellium", &[("customers", false)])],
            "{read}"
        );
        let t = user_with(&host, &admin, &["app.sellium:visible", read, visible]).await;
        assert_eq!(
            nav(&host, &t).await,
            [app("sellium", &[("customers", true)])],
            "{read}"
        );
    }
    // `available` alone does not put it in the menu.
    let grants = [
        "app.sellium:visible",
        "customers:read",
        "tab.sellium.customers:available",
    ];
    let t = user_with(&host, &admin, &grants).await;
    assert_eq!(
        nav(&host, &t).await,
        [app("sellium", &[("customers", false)])]
    );
    // The tab grant never stands in for reading the object.
    let t = user_with(&host, &admin, &["app.sellium:visible", visible]).await;
    assert_eq!(nav(&host, &t).await, [app("sellium", &[])]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_group_exception_on_an_object_tab_takes_it_out_of_the_menu_but_keeps_it_reachable() {
    let host = host("acme");
    let admin = admin(&host).await;
    let t = new_user(&host, &admin).await;
    let (set_key, group_key) = (base("nav-set-"), base("nav-group-"));
    let post = async |path: String, body: Value, status: u16| {
        call(Method::POST, &host, &path, Some(&admin), Some(body))
            .await
            .assert_status(status);
    };
    let grants = [
        "app.sellium:visible",
        "customers:read",
        "tab.sellium.customers:visible",
    ];
    post(
        "/api/v1/permission-sets".into(),
        json!({ "key": set_key, "label": "Nav", "grants": grants }),
        201,
    )
    .await;
    post(
        "/api/v1/permission-set-groups".into(),
        json!({ "key": group_key, "label": "Nav", "initialSets": [set_key] }),
        201,
    )
    .await;
    post(
        format!(
            "/api/v1/users/{}/permission-set-groups/{group_key}",
            sub(&t)
        ),
        json!({}),
        204,
    )
    .await;
    assert_eq!(
        nav(&host, &t).await,
        [app("sellium", &[("customers", true)])]
    );
    post(
        "/api/v1/muting-permission-sets".into(),
        json!({ "key": base("nav-mute-"), "label": "Nav", "permissionSetGroupKey": group_key,
                "mutes": ["tab.sellium.customers:visible"] }),
        201,
    )
    .await;
    assert_eq!(
        nav(&host, &t).await,
        [app("sellium", &[("customers", false)])]
    );
}
