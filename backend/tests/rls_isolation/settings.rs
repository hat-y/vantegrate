//! Tenant settings (T59, migration 0025): `tenant_settings` forces RLS with the policy pair, the
//! app role can read, insert and change only the currency and timestamp (never `tenant_id`, never
//! delete), only ARS/USD are storable, one row per tenant, and a tenant never sees another's row.
//! Writes happen in transactions that roll back (the app role cannot delete).

use super::*;

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn tenant_settings_forces_rls_with_the_policy_pair_and_minimal_grants() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.tenant_settings'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'tenant_settings' ORDER BY policyname",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        policies,
        [
            ("allow_all".to_string(), "PERMISSIVE".to_string()),
            ("tenant_isolation".to_string(), "RESTRICTIVE".to_string()),
        ]
    );
    for (privilege, expected) in [
        ("SELECT", true),
        ("INSERT", true),
        ("UPDATE", false),
        ("DELETE", false),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_table_privilege(current_user, 'public.tenant_settings', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "tenant_settings table {privilege}");
    }
    for (column, expected) in [
        ("default_currency", true),
        ("bot_environment", true),
        ("display_name", true),
        ("legal_name", true),
        ("tax_id", true),
        ("support_email", true),
        ("website", true),
        ("timezone", true),
        ("updated_at", true),
        ("tenant_id", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.tenant_settings', $1, 'UPDATE')",
        )
        .bind(column)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "tenant_settings.{column} UPDATE");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn tenant_brand_logos_forces_rls_and_isolates_tenants() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.tenant_brand_logos'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    for (privilege, expected) in [
        ("SELECT", true),
        ("INSERT", true),
        ("UPDATE", false),
        ("DELETE", true),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_table_privilege(current_user, 'public.tenant_brand_logos', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "tenant_brand_logos table {privilege}");
    }
    for (column, expected) in [
        ("content_type", true),
        ("bytes", true),
        ("sha256", true),
        ("width", true),
        ("height", true),
        ("updated_at", true),
        ("tenant_id", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.tenant_brand_logos', $1, 'UPDATE')",
        )
        .bind(column)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "tenant_brand_logos.{column} UPDATE");
    }

    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let hash = "a".repeat(64);
    sqlx::query(
        "INSERT INTO tenant_brand_logos (tenant_id, content_type, bytes, sha256, width, height) \
         VALUES ($1, 'image/png', $2, $3, 64, 64) \
         ON CONFLICT (tenant_id) DO UPDATE \
         SET content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes, sha256 = EXCLUDED.sha256, \
             width = EXCLUDED.width, height = EXCLUDED.height, updated_at = now()",
    )
    .bind(a)
    .bind(&[0x89u8, b'P', b'N', b'G'][..])
    .bind(&hash)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(g.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let seen: i64 =
        sqlx::query_scalar("SELECT count(*) FROM tenant_brand_logos WHERE tenant_id = $1")
            .bind(a)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(seen, 0, "globex does not see acme's brand logo");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_cannot_see_or_write_another_tenants_settings() {
    let pool = pool(1).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    // Upsert like the store does: the row may already exist (shared database).
    sqlx::query(
        "INSERT INTO tenant_settings (tenant_id, default_currency) VALUES ($1, 'USD') \
         ON CONFLICT (tenant_id) DO UPDATE SET default_currency = 'USD', updated_at = now()",
    )
    .bind(a)
    .execute(&mut *tx)
    .await
    .unwrap();
    let own: i64 = sqlx::query_scalar("SELECT count(*) FROM tenant_settings WHERE tenant_id = $1")
        .bind(a)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(own, 1);
    // The same transaction switched to globex's context sees no acme row, whatever the filter.
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(g.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM tenant_settings WHERE tenant_id = $1")
        .bind(a)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 0, "globex does not see acme's settings");
    let updated =
        sqlx::query("UPDATE tenant_settings SET default_currency = 'ARS' WHERE tenant_id = $1")
            .bind(a)
            .execute(&mut *tx)
            .await
            .unwrap();
    assert_eq!(
        updated.rows_affected(),
        0,
        "globex cannot update acme's row"
    );
    drop(tx);

    let mut globex = tx_as(&pool, g).await;
    let err =
        sqlx::query("INSERT INTO tenant_settings (tenant_id, default_currency) VALUES ($1, 'USD')")
            .bind(a)
            .execute(&mut *globex)
            .await
            .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(globex);
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM tenant_settings")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(none, 0, "no tenant context, no rows");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn only_ars_and_usd_are_storable_and_the_row_is_unique_and_not_deletable() {
    let pool = pool(1).await;
    let a = tenant_id(&pool, "acme").await;
    for bad in ["EUR", "usd", ""] {
        let mut tx = tx_as(&pool, a).await;
        let err = sqlx::query(
            "INSERT INTO tenant_settings (tenant_id, default_currency) VALUES ($1, $2) \
             ON CONFLICT (tenant_id) DO UPDATE SET default_currency = EXCLUDED.default_currency",
        )
        .bind(a)
        .bind(bad)
        .execute(&mut *tx)
        .await
        .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{bad:?}: {err}");
    }
    let mut tx = tx_as(&pool, a).await;
    sqlx::query(
        "INSERT INTO tenant_settings (tenant_id, default_currency) VALUES ($1, 'ARS') \
         ON CONFLICT (tenant_id) DO NOTHING",
    )
    .bind(a)
    .execute(&mut *tx)
    .await
    .unwrap();
    let err =
        sqlx::query("INSERT INTO tenant_settings (tenant_id, default_currency) VALUES ($1, 'ARS')")
            .bind(a)
            .execute(&mut *tx)
            .await
            .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23505"),
        "one row per tenant: {err}"
    );
    drop(tx);
    let mut tx = tx_as(&pool, a).await;
    let err = sqlx::query("DELETE FROM tenant_settings WHERE tenant_id = $1")
        .bind(a)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("42501"),
        "no DELETE grant: {err}"
    );
}
