//! `lab_publications` (laboratorio L10a, migration 0119): forced RLS with the policy pair,
//! append-only for the app, one numbering per company.

use super::*;

async fn enter(tx: &mut sqlx::Transaction<'_, sqlx::Postgres>, tenant: Uuid) {
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut **tx)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_publications_force_rls_and_are_only_added_to() {
    let pool = pool(1).await;
    let forced: bool = sqlx::query_scalar(
        "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class \
         WHERE oid = 'public.lab_publications'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(forced);
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'lab_publications' ORDER BY policyname",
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
        let has: bool =
            sqlx::query_scalar("SELECT has_table_privilege(current_user, 'lab_publications', $1)")
                .bind(privilege)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(has, expected, "{privilege}");
    }
    let may: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM information_schema.columns \
         WHERE table_schema = 'public' AND table_name = 'lab_publications' \
           AND has_column_privilege(current_user, 'lab_publications', column_name::text, 'UPDATE')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(may, 0);
}

/// Nothing is committed: every transaction rolls back on drop.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_publication_stays_in_its_company() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    let pool = pool(1).await;
    let mut tx = pool.begin().await.unwrap();
    enter(&mut tx, acme.id()).await;
    let user: Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY id LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let id = Uuid::now_v7();
    let insert = "INSERT INTO lab_publications (id, tenant_id, number, published_by) \
                  VALUES ($1, $2, $3, $4)";
    // Far from any number another suite used.
    sqlx::query(insert)
        .bind(id)
        .bind(acme.id())
        .bind(1_000_000)
        .bind(user)
        .execute(&mut *tx)
        .await
        .unwrap();
    for (tenant, number, why) in [
        (acme.id(), 1_000_000, "one row per number"),
        (globex.id(), 1, "not written for another company"),
    ] {
        sqlx::query("SAVEPOINT refused")
            .execute(&mut *tx)
            .await
            .unwrap();
        let refused = sqlx::query(insert)
            .bind(Uuid::now_v7())
            .bind(tenant)
            .bind(number)
            .bind(user)
            .execute(&mut *tx)
            .await;
        assert!(refused.is_err(), "{why}");
        sqlx::query("ROLLBACK TO SAVEPOINT refused")
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    enter(&mut tx, globex.id()).await;
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM lab_publications WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 0);
}
