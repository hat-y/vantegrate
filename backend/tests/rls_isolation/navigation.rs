//! Navigation metadata (T11a, migration 0017): `meta_apps` and `meta_tabs` force RLS with the
//! policy pair, grant the app role no DELETE (apps and tabs are deactivated), stay inside their
//! tenant, and the core apps are seeded in every fixture tenant.

use super::*;

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_navigation_tables_force_rls_with_the_policy_pair_and_no_delete() {
    let pool = pool(1).await;
    for table in ["meta_apps", "meta_tabs"] {
        let row = sqlx::query(
            "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
             WHERE oid = ('public.' || $1)::regclass",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(
            row.get::<bool, _>("on_") && row.get::<bool, _>("forced"),
            "{table}"
        );
        let policies: Vec<(String, String)> = sqlx::query_as(
            "SELECT policyname, permissive FROM pg_policies \
             WHERE schemaname = 'public' AND tablename = $1 ORDER BY policyname",
        )
        .bind(table)
        .fetch_all(&pool)
        .await
        .unwrap();
        let want = [
            ("allow_all", "PERMISSIVE"),
            ("tenant_isolation", "RESTRICTIVE"),
        ];
        assert_eq!(
            policies,
            want.map(|(a, b)| (a.to_string(), b.to_string())),
            "{table}"
        );
        for (privilege, expected) in [
            ("SELECT", true),
            ("INSERT", true),
            ("UPDATE", false),
            ("DELETE", false),
            ("TRUNCATE", false),
        ] {
            let has: bool = sqlx::query_scalar("SELECT has_table_privilege(current_user, $1, $2)")
                .bind(format!("public.{table}"))
                .bind(privilege)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(has, expected, "{table} {privilege}");
        }
        for (column, expected) in [
            ("label", true),
            ("icon", true),
            ("sort_order", true),
            ("is_active", true),
            ("updated_at", true),
            ("id", false),
            ("tenant_id", false),
            ("slug", false),
            ("is_system", false),
        ] {
            let has: bool = sqlx::query_scalar(
                "SELECT has_column_privilege(current_user, ('public.' || $1), $2, 'UPDATE')",
            )
            .bind(table)
            .bind(column)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(has, expected, "{table}.{column}: UPDATE");
        }
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn every_tenant_has_the_core_apps_and_sees_only_its_own() {
    let pool = pool(2).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    for t in [a, g] {
        let mut tx = tx_as(&pool, t).await;
        let tabs: Vec<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT a.slug, tb.slug, tb.component_key, o.api_name FROM meta_tabs tb \
             JOIN meta_apps a ON a.id = tb.app_id \
             LEFT JOIN object_definitions o ON o.id = tb.object_id \
             ORDER BY a.sort_order, tb.sort_order",
        )
        .fetch_all(&mut *tx)
        .await
        .unwrap();
        let s = |v: &str| v.to_string();
        let o = |v: &str| Some(v.to_string());
        assert_eq!(
            tabs,
            [
                (s("sellium"), s("panel"), o("SelliumPanelPage"), None),
                (
                    s("sellium"),
                    s("chat-console"),
                    o("SelliumChatConsolePage"),
                    None
                ),
                (
                    s("sellium"),
                    s("customers"),
                    o("CustomerPage"),
                    o("Customer")
                ),
                (s("sellium"), s("products"), o("ProductPage"), o("Product")),
                (
                    s("sellium"),
                    s("categories"),
                    o("CategoryPage"),
                    o("Category")
                ),
                (s("sellium"), s("orders"), o("OrderPage"), o("Order")),
                (s("arconte"), s("estadisticas"), o("ArconteStatsPage"), None),
                (
                    s("arconte"),
                    s("mesa-de-entrada"),
                    o("ArconteInboxPage"),
                    None
                ),
                (s("arconte"), s("consola"), o("ArconteConsolePage"), None),
            ]
        );
        let foreign: i64 =
            sqlx::query_scalar("SELECT count(*) FROM meta_apps WHERE tenant_id <> $1")
                .bind(t)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        assert_eq!(foreign, 0);
    }
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM meta_tabs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(none, 0, "no tenant context, no rows");
}

/// The seed (T11a) is idempotent and gives the administrator sets the core apps and component
/// tabs once: an access an administrator removed is not granted back by the next seed.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_seed_grants_administrators_once_and_never_duplicates() {
    let store = Store::connect(&url(), 1).await.unwrap();
    let ctx = store.find_active_tenant("acme").await.unwrap().unwrap();
    let mut tx = store.begin_tenant(&ctx).await.unwrap();
    let grants = "SELECT count(*) FROM permission_set_grants g \
                  WHERE g.resource_type = $1 AND g.resource_key = $2 AND (g.actions_mask & 128) <> 0 \
                  AND EXISTS (SELECT 1 FROM permission_set_grants s WHERE s.permission_set_id = g.permission_set_id \
                              AND s.resource_type = 'setup' AND s.resource_key = 'setup')";
    for (kind, key) in [
        ("app", "sellium"),
        ("app", "arconte"),
        ("tab", "sellium.chat-console"),
        ("tab", "arconte.mesa-de-entrada"),
    ] {
        let n: i64 = sqlx::query_scalar(grants)
            .bind(kind)
            .bind(key)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert!(n >= 1, "an administrator set sees {kind} {key}");
    }
    sqlx::query("DELETE FROM permission_set_grants WHERE resource_type = 'app' AND resource_key = 'sellium'")
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.seed_core_navigation().await.unwrap();
    tx.seed_core_navigation().await.unwrap();
    let back: i64 = sqlx::query_scalar(grants)
        .bind("app")
        .bind("sellium")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(back, 0, "a removed access is not granted back");
    let counts: (i64, i64) =
        sqlx::query_as("SELECT (SELECT count(*) FROM meta_apps), (SELECT count(*) FROM meta_tabs)")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(counts, (2, 9));
    // Rolled back on drop.
}

/// Migration 0041 hides the leftover Procesar pilot tab and does not touch Mesa de entrada.
/// The SQL runs twice: the second time the tab is already hidden.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0041_hides_the_procesar_tab_and_leaves_mesa_de_entrada() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, acme).await;
    let app_id: uuid::Uuid = sqlx::query_scalar("SELECT id FROM meta_apps WHERE slug = 'arconte'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO meta_tabs (id, tenant_id, app_id, slug, label, component_key, is_system) \
         VALUES ($1, $2, $3, 'process', 'Procesar', 'ArconteProcessPage', true)",
    )
    .bind(uuid::Uuid::now_v7())
    .bind(acme)
    .bind(app_id)
    .execute(&mut *tx)
    .await
    .unwrap();
    let file = include_str!("../../migrations/0041_retire_arconte_process_tab.sql");
    let sql = file
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0041");
    sqlx::query(sql).execute(&mut *tx).await.unwrap();
    sqlx::query(sql).execute(&mut *tx).await.unwrap();
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(acme.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let active: bool = sqlx::query_scalar(
        "SELECT is_active FROM meta_tabs WHERE slug = 'process' AND app_id = $1",
    )
    .bind(app_id)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert!(!active, "Procesar stays hidden");
    let inbox: bool = sqlx::query_scalar(
        "SELECT is_active FROM meta_tabs WHERE slug = 'mesa-de-entrada' AND app_id = $1",
    )
    .bind(app_id)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert!(inbox, "Mesa de entrada stays");
}

/// Migration 0045 turns Arconte's Consola back on. 0044 had hidden it. The SQL runs twice: the
/// second time the tab is already active. Sellium's console tab is left alone.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0045_restores_the_arconte_console_and_leaves_sellium() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, acme).await;
    let app_id: uuid::Uuid = sqlx::query_scalar("SELECT id FROM meta_apps WHERE slug = 'arconte'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE meta_tabs SET is_active = false \
         WHERE app_id = $1 AND slug = 'consola' AND component_key = 'ArconteConsolePage'",
    )
    .bind(app_id)
    .execute(&mut *tx)
    .await
    .unwrap();
    let file = include_str!("../../migrations/0045_restore_arconte_console_tab.sql");
    let sql = file
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0045");
    sqlx::query(sql).execute(&mut *tx).await.unwrap();
    sqlx::query(sql).execute(&mut *tx).await.unwrap();
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(acme.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let active: bool = sqlx::query_scalar(
        "SELECT is_active FROM meta_tabs WHERE slug = 'consola' AND app_id = $1",
    )
    .bind(app_id)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert!(active, "Arconte's Consola is visible again");
    let sellium: bool = sqlx::query_scalar(
        "SELECT tb.is_active FROM meta_tabs tb \
         JOIN meta_apps a ON a.id = tb.app_id \
         WHERE a.slug = 'sellium' AND tb.slug = 'chat-console'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert!(sellium, "Sellium's console stays");
}
