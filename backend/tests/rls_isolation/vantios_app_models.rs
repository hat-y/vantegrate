//! VantiOS model per app (S13 of vantios-knowledge, migration 0071): `ai_app_models` forces RLS with
//! the policy pair and minimal grants, a tenant never sees, rewrites or deletes another tenant's
//! row, only `arconte` and `sellium` are accepted, and the store replaces and removes a row. Every
//! write rolls back on drop (the store transaction is never committed).

use super::*;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::vantios::AiAppModels;

fn models(standard: &str, light: &str) -> AiAppModels {
    AiAppModels {
        standard_model: standard.into(),
        light_model: light.into(),
    }
}

async fn stores() -> (Store, TenantContext, TenantContext) {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    (store, acme, globex)
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_table_forces_rls_with_the_policy_pair_and_minimal_grants() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.ai_app_models'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'ai_app_models' ORDER BY policyname",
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
        ("DELETE", true),
        ("UPDATE", false),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_table_privilege(current_user, 'public.ai_app_models', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "table {privilege}");
    }
    for (column, expected) in [
        ("standard_model", true),
        ("light_model", true),
        ("updated_at", true),
        ("updated_by", true),
        ("tenant_id", false),
        ("app", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.ai_app_models', $1, 'UPDATE')",
        )
        .bind(column)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "{column} UPDATE");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_stores_replaces_and_removes_its_own_and_never_touches_anothers() {
    let (store, acme, globex) = stores().await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let actor: Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY id LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert!(tx.ai_app_models("arconte").await.unwrap().is_none());
    tx.put_ai_app_models("arconte", &models("a/main", "a/light"), actor)
        .await
        .unwrap();
    tx.put_ai_app_models("arconte", &models("b/main", "b/light"), actor)
        .await
        .unwrap();
    assert_eq!(
        tx.ai_app_models("arconte").await.unwrap(),
        Some(models("b/main", "b/light")),
        "the second write replaces the first"
    );
    assert!(tx.ai_app_models("sellium").await.unwrap().is_none());

    // The app is arconte or sellium; the models are 1..=200 characters.
    for (app, standard) in [
        ("otra", "x"),
        ("sellium", ""),
        ("sellium", &"x".repeat(201)[..]),
    ] {
        sqlx::query("SAVEPOINT s").execute(&mut *tx).await.unwrap();
        let refused = tx
            .put_ai_app_models(app, &models(standard, "ok"), actor)
            .await;
        assert!(refused.is_err(), "{app} {} chars", standard.len());
        sqlx::query("ROLLBACK TO SAVEPOINT s")
            .execute(&mut *tx)
            .await
            .unwrap();
    }

    // Globex: sees nothing, cannot rewrite or delete acme's row, and cannot write one naming acme.
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(globex.id().to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    assert!(tx.ai_app_models("arconte").await.unwrap().is_none());
    let updated = sqlx::query("UPDATE ai_app_models SET light_model = 'hijack'")
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(updated.rows_affected(), 0);
    assert!(!tx.delete_ai_app_models("arconte").await.unwrap());
    sqlx::query("SAVEPOINT s").execute(&mut *tx).await.unwrap();
    let err = sqlx::query(
        "INSERT INTO ai_app_models (tenant_id, app, standard_model, light_model, updated_by) \
         VALUES ($1, 'sellium', 'x', 'y', $2)",
    )
    .bind(acme.id())
    .bind(actor)
    .execute(&mut *tx)
    .await;
    assert!(err.is_err(), "a row naming another tenant is refused");
    sqlx::query("ROLLBACK TO SAVEPOINT s")
        .execute(&mut *tx)
        .await
        .unwrap();

    // Back as acme: the row is still there and DELETE removes it.
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(acme.id().to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(
        tx.ai_app_models("arconte").await.unwrap(),
        Some(models("b/main", "b/light"))
    );
    assert!(tx.delete_ai_app_models("arconte").await.unwrap());
    assert!(!tx.delete_ai_app_models("arconte").await.unwrap());
    assert!(tx.ai_app_models("arconte").await.unwrap().is_none());
}
