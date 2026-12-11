//! What the dev seed provisions: every module for acme and globex, and the module key of the core
//! navigation entries (arconte app, Sellium chat console and orders tabs).

use super::*;

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_seed_licenses_every_module_for_the_fixture_tenants() {
    let pool = sql().await;
    for slug in ["acme", "globex"] {
        let keys: Vec<String> = sqlx::query_scalar(
            "SELECT m.module_key FROM tenant_modules m JOIN tenants t ON t.id = m.tenant_id \
             WHERE t.slug = $1 ORDER BY m.module_key",
        )
        .bind(slug)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(keys, MODULES, "{slug}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_seed_maps_the_core_apps_and_tabs_to_their_modules() {
    let pool = sql().await;
    for slug in ["acme", "globex"] {
        let apps: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT a.slug, a.module_key FROM meta_apps a JOIN tenants t ON t.id = a.tenant_id \
             WHERE t.slug = $1 AND a.is_system ORDER BY a.slug",
        )
        .bind(slug)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            apps,
            [
                ("arconte".to_string(), Some("arconte".to_string())),
                ("sellium".to_string(), None)
            ],
            "{slug}"
        );
        let tabs: Vec<(String, String)> = sqlx::query_as(
            "SELECT a.slug || '.' || x.slug, x.module_key FROM meta_tabs x \
             JOIN meta_apps a ON a.id = x.app_id JOIN tenants t ON t.id = x.tenant_id \
             WHERE t.slug = $1 AND x.module_key IS NOT NULL ORDER BY 1",
        )
        .bind(slug)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            tabs,
            [
                (
                    "arconte.chat-console".to_string(),
                    "sellium-chat".to_string()
                ),
                (
                    "sellium.chat-console".to_string(),
                    "sellium-chat".to_string()
                ),
                ("sellium.orders".to_string(), "sellium-orders".to_string()),
            ],
            "{slug}"
        );
    }
}
