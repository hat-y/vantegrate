//! The monthly cap of one application (T26, migration 0097): `ai_app_caps` forces RLS with the
//! policy pair and minimal grants, and a tenant never sees, rewrites or deletes another tenant's
//! row. Every write rolls back on drop (the store transaction is never committed).

use super::*;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::ai_usage::AiAppCap;

fn cap(cents: i32, on_limit: &str) -> AiAppCap {
    AiAppCap {
        cap_cents: cents,
        warn_at_percent: 80,
        on_limit: on_limit.into(),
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
async fn the_caps_table_forces_rls_with_the_policy_pair_and_minimal_grants() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.ai_app_caps'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'ai_app_caps' ORDER BY policyname",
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
            "SELECT has_table_privilege(current_user, 'public.ai_app_caps', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "table {privilege}");
    }
    for (column, expected) in [
        ("cap_cents", true),
        ("on_limit", true),
        ("tenant_id", false),
        ("app", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.ai_app_caps', $1, 'UPDATE')",
        )
        .bind(column)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "column {column}");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_only_sees_and_changes_its_own_caps() {
    let (store, acme, globex) = stores().await;
    for (mine, theirs) in [(&acme, &globex), (&globex, &acme)] {
        let mut tx = store.begin_tenant(mine).await.unwrap();
        let actor: uuid::Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY id LIMIT 1")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        tx.put_ai_app_cap("arconte", &cap(100, "warn"), actor)
            .await
            .unwrap();
        tx.put_ai_app_cap("arconte", &cap(200, "pause"), actor)
            .await
            .unwrap();
        assert_eq!(
            tx.ai_app_caps().await.unwrap(),
            [("arconte".to_string(), cap(200, "pause"))]
        );
        tx.commit().await.unwrap();

        let mut other = store.begin_tenant(theirs).await.unwrap();
        assert!(other.ai_app_caps().await.unwrap().is_empty());
        assert!(!other.delete_ai_app_cap("arconte").await.unwrap());
        let updated = sqlx::query("UPDATE ai_app_caps SET cap_cents = 1")
            .execute(&mut *other)
            .await
            .unwrap();
        assert_eq!(updated.rows_affected(), 0);
        let refused = sqlx::query(
            "INSERT INTO ai_app_caps (tenant_id, app, cap_cents, warn_at_percent, on_limit, updated_by) \
             SELECT tenant_id, 'sellium', 1, 80, 'pause', id FROM users WHERE id = $1 \
             UNION ALL SELECT $2, 'sellium', 1, 80, 'pause', $1",
        )
        .bind(actor)
        .bind(mine.id())
        .execute(&mut *other)
        .await;
        assert!(refused.is_err(), "a row for another tenant is refused");
        drop(other);

        let mut tx = store.begin_tenant(mine).await.unwrap();
        assert_eq!(tx.ai_app_caps().await.unwrap().len(), 1);
        assert!(tx.delete_ai_app_cap("arconte").await.unwrap());
        tx.commit().await.unwrap();
    }
}
