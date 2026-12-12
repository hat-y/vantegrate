//! `GET /api/v1/navigation` (T11b, ADR-0001 D39): the seeded core apps filtered like Salesforce,
//! fail-closed: app `visible` and not `hidden`, object tabs by the object's `read`, other tabs by
//! `tab.<app>.<slug>` `visible` (Default On) or `available` (Default Off).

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
    // Object read opens the object tab; `available` lists a tab as Default Off.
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
            &[("chat-console", false), ("customers", true)]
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
