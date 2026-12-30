//! `lab_instructions` and the copies in `lab_tests` (laboratorio L8a, migration 0118): forced RLS
//! with the policy pair, minimum grants, one live name per company, copies all or none.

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
async fn the_versions_of_the_instructions_force_rls_with_minimal_grants() {
    let pool = pool(1).await;
    let forced: bool = sqlx::query_scalar(
        "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class \
         WHERE oid = 'public.lab_instructions'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(forced);
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'lab_instructions' ORDER BY policyname",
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
            sqlx::query_scalar("SELECT has_table_privilege(current_user, 'lab_instructions', $1)")
                .bind(privilege)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(has, expected, "{privilege}");
    }
    let may: Vec<String> = sqlx::query_scalar(
        "SELECT column_name::text FROM information_schema.columns \
         WHERE table_schema = 'public' AND table_name = 'lab_instructions' \
           AND has_column_privilege(current_user, 'lab_instructions', column_name::text, 'UPDATE') \
         ORDER BY ordinal_position",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        may,
        [
            "name",
            "rules",
            "revision",
            "updated_by",
            "updated_at",
            "deleted_by",
            "deleted_at"
        ]
    );
}

/// Nothing is committed: every transaction rolls back on drop.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_version_stays_in_its_company_and_no_test_of_another_points_to_it() {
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
    let (id, name) = (Uuid::now_v7(), format!("rls {}", Uuid::now_v7()));
    let insert = "INSERT INTO lab_instructions (id, tenant_id, name, rules, created_by, updated_by) \
                  VALUES ($1, $2, $3, '- r', $4, $4)";
    sqlx::query(insert)
        .bind(id)
        .bind(acme.id())
        .bind(&name)
        .bind(user)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("SAVEPOINT repeated")
        .execute(&mut *tx)
        .await
        .unwrap();
    let repeated = sqlx::query(insert)
        .bind(Uuid::now_v7())
        .bind(acme.id())
        .bind(name.to_uppercase())
        .bind(user)
        .execute(&mut *tx)
        .await;
    assert!(repeated.is_err(), "one live name");
    sqlx::query("ROLLBACK TO SAVEPOINT repeated")
        .execute(&mut *tx)
        .await
        .unwrap();

    enter(&mut tx, globex.id()).await;
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM lab_instructions WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 0);
    let user: Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY id LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let test = "INSERT INTO lab_tests (id, tenant_id, used_model, tried_model, case_group, \
                  max_cost_cents, settings, created_by, instructions_id, instructions_name, \
                  instructions_rules, current_rules) \
                VALUES ($1, $2, 'a', 'a', 'reserved', 100, '{}', $3, $4, $5, '- r', '- s')";
    for (points_to, named) in [(Some(id), Some("A")), (None, Some("A"))] {
        sqlx::query("SAVEPOINT refused")
            .execute(&mut *tx)
            .await
            .unwrap();
        let refused = sqlx::query(test)
            .bind(Uuid::now_v7())
            .bind(globex.id())
            .bind(user)
            .bind(points_to)
            .bind(named)
            .execute(&mut *tx)
            .await;
        let error = refused.unwrap_err().to_string();
        assert!(
            error.contains("lab_tests_instructions"),
            "{points_to:?}: {error}"
        );
        sqlx::query("ROLLBACK TO SAVEPOINT refused")
            .execute(&mut *tx)
            .await
            .unwrap();
    }
}
