//! Setup audit trail (T34, migration 0018): forced RLS with the policy pair, append-only for the
//! app role (no UPDATE, no DELETE), invisible across tenants.

use super::*;

const INSERT: &str = "INSERT INTO setup_audit_trail \
    (id, tenant_id, actor_id, action, section, target_type, target_key, before, after) \
    VALUES ($1, $2, NULL, 'create', 'navigation', 'app', $3, NULL, '{\"slug\":\"x\"}'::jsonb)";

async fn insert(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    key: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(INSERT)
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(key)
        .execute(&mut **tx)
        .await
        .map(|_| ())
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_audit_trail_forces_rls_with_the_policy_pair_and_is_append_only() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.setup_audit_trail'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'setup_audit_trail' ORDER BY policyname",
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
            "SELECT has_table_privilege(current_user, 'public.setup_audit_trail', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "setup_audit_trail: {privilege}");
    }
    let index: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pg_indexes WHERE tablename = 'setup_audit_trail' \
         AND indexdef LIKE '%(tenant_id, created_at%'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(index, 1, "index on (tenant_id, created_at)");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn an_audit_row_is_invisible_to_other_tenants_and_cannot_be_written_for_them() {
    let pool = pool(2).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut acme = tx_as(&pool, a).await;
    insert(&mut acme, a, "rls-visible").await.unwrap();
    let own: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM setup_audit_trail WHERE target_key = 'rls-visible'",
    )
    .fetch_one(&mut *acme)
    .await
    .unwrap();
    assert_eq!(own, 1);
    // A second connection of another tenant sees nothing of the uncommitted row, and nothing of
    // acme after commit either.
    acme.commit().await.unwrap();
    let mut globex = tx_as(&pool, g).await;
    let seen: i64 =
        sqlx::query_scalar("SELECT count(*) FROM setup_audit_trail WHERE tenant_id = $1")
            .bind(a)
            .fetch_one(&mut *globex)
            .await
            .unwrap();
    assert_eq!(seen, 0, "globex does not see acme's audit rows");
    let err = insert(&mut globex, a, "rls-forged").await.unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(globex);
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM setup_audit_trail")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(none, 0, "no tenant context, no rows");
    // The row is still acme's.
    let mut acme = tx_as(&pool, a).await;
    let kept: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM setup_audit_trail WHERE target_key = 'rls-visible'",
    )
    .fetch_one(&mut *acme)
    .await
    .unwrap();
    assert_eq!(kept, 1);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_can_neither_update_nor_delete_an_audit_row() {
    let pool = pool(1).await;
    let a = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, a).await;
    insert(&mut tx, a, "rls-append-only").await.unwrap();
    let update = sqlx::query("UPDATE setup_audit_trail SET action = 'update' WHERE tenant_id = $1")
        .bind(a)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&update).as_deref(), Some("42501"), "{update}");
    drop(tx);
    let mut tx = tx_as(&pool, a).await;
    insert(&mut tx, a, "rls-append-only-2").await.unwrap();
    let delete = sqlx::query("DELETE FROM setup_audit_trail WHERE tenant_id = $1")
        .bind(a)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&delete).as_deref(), Some("42501"), "{delete}");
}
