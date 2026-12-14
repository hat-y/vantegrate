//! Module licences (T35, migration 0019): `tenant_modules` forces RLS with the policy pair, is
//! read-only for the app role (a tenant cannot licence itself), stays inside its tenant, accepts
//! only the known module keys; `meta_apps` / `meta_tabs` get a `module_key` the app role can set
//! on insert but never change.

use super::*;

const ALL: [&str; 6] = [
    "arconte",
    "assistant-runtime",
    "media",
    "sellium-chat",
    "sellium-orders",
    "vantios",
];

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn tenant_modules_forces_rls_with_the_policy_pair_and_is_read_only_for_the_app() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.tenant_modules'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'tenant_modules' ORDER BY policyname",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        policies,
        [
            ("allow_all".to_string(), "PERMISSIVE".to_string()),
            ("tenant_isolation".to_string(), "RESTRICTIVE".to_string())
        ]
    );
    for (privilege, expected) in [
        ("SELECT", true),
        ("INSERT", false),
        ("UPDATE", false),
        ("DELETE", false),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_table_privilege(current_user, 'public.tenant_modules', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "tenant_modules {privilege}");
    }
    for table in ["meta_apps", "meta_tabs"] {
        for (privilege, expected) in [("INSERT", true), ("UPDATE", false)] {
            let has: bool = sqlx::query_scalar(
                "SELECT has_column_privilege(current_user, $1, 'module_key', $2)",
            )
            .bind(format!("public.{table}"))
            .bind(privilege)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(has, expected, "{table}.module_key {privilege}");
        }
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_sees_only_its_own_licences_and_none_without_a_tenant() {
    let pool = pool(1).await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    for tenant in [acme, globex] {
        let mut tx = tx_as(&pool, tenant).await;
        let rows: Vec<(Uuid, String)> =
            sqlx::query_as("SELECT tenant_id, module_key FROM tenant_modules ORDER BY module_key")
                .fetch_all(&mut *tx)
                .await
                .unwrap();
        assert_eq!(rows.len(), ALL.len());
        assert!(rows.iter().all(|(t, _)| *t == tenant), "only own rows");
        assert_eq!(
            rows.iter().map(|(_, k)| k.as_str()).collect::<Vec<_>>(),
            ALL
        );
        // Asking for the other tenant's rows by id finds nothing.
        let other = if tenant == acme { globex } else { acme };
        let n: i64 = sqlx::query_scalar("SELECT count(*) FROM tenant_modules WHERE tenant_id = $1")
            .bind(other)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert_eq!(n, 0);
    }
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM tenant_modules")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(n, 0, "no app.tenant_id, no rows");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_cannot_insert_update_or_delete_licences() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    for sql in [
        "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'media')",
        "UPDATE tenant_modules SET enabled_at = now() WHERE tenant_id = $1",
        "DELETE FROM tenant_modules WHERE tenant_id = $1",
    ] {
        let mut tx = tx_as(&pool, acme).await;
        let err = sqlx::query(sql)
            .bind(acme)
            .execute(&mut *tx)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{sql}: {err}");
    }
    let mut tx = tx_as(&pool, acme).await;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM tenant_modules")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(n, ALL.len() as i64, "untouched");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn only_the_known_module_keys_are_accepted() {
    let url = std::env::var("RLS_MIGRATOR_DATABASE_URL").expect("RLS_MIGRATOR_DATABASE_URL");
    let owner = PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let app = pool(1).await;
    let acme = tenant_id(&app, "acme").await;
    let mut tx = tx_as(&owner, acme).await;
    let err =
        sqlx::query("INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'bogus')")
            .bind(acme)
            .execute(&mut *tx)
            .await
            .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{err}");
    drop(tx);

    // The same list guards the navigation tables (the app role may insert, with a known key only).
    let mut tx = tx_as(&app, acme).await;
    let err = sqlx::query(
        "INSERT INTO meta_apps (id, tenant_id, slug, label, module_key) \
         VALUES ($1, $2, 'rls-bogus', 'X', 'bogus')",
    )
    .bind(Uuid::now_v7())
    .bind(acme)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{err}");
    drop(tx);
    let mut tx = tx_as(&app, acme).await;
    sqlx::query(
        "INSERT INTO meta_apps (id, tenant_id, slug, label, module_key) \
         VALUES ($1, $2, 'rls-licensed', 'X', 'media')",
    )
    .bind(Uuid::now_v7())
    .bind(acme)
    .execute(&mut *tx)
    .await
    .unwrap();
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_store_reads_licences_and_provisioning_is_idempotent() {
    let store = Store::connect(&url(), 1).await.unwrap();
    for slug in ["acme", "globex"] {
        let ctx = store.find_active_tenant(slug).await.unwrap().unwrap();
        let mut tx = store.begin_tenant(&ctx).await.unwrap();
        assert_eq!(tx.tenant_modules().await.unwrap(), ALL);
        assert!(tx.tenant_has_module("arconte").await.unwrap());
        assert!(!tx.tenant_has_module("bogus").await.unwrap());
    }
    // Provisioning (the owner role) twice licenses once; the module list is unchanged.
    let migrator = std::env::var("RLS_MIGRATOR_DATABASE_URL").expect("RLS_MIGRATOR_DATABASE_URL");
    let owner = Store::connect(&migrator, 1).await.unwrap();
    let ctx = owner.find_active_tenant("acme").await.unwrap().unwrap();
    let mut tx = owner.begin_tenant(&ctx).await.unwrap();
    tx.license_modules(&["media", "arconte"]).await.unwrap();
    tx.license_modules(&["media"]).await.unwrap();
    assert_eq!(tx.tenant_modules().await.unwrap(), ALL);
    // Rolled back on drop.
}
