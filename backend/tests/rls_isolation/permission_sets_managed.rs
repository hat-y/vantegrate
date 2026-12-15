//! `permission_sets.managed_by_repo` (migration 0070, tenant-permissions-sync S3) is written only
//! by `provision` (the migrator role): the app role can neither insert a row with it nor update it,
//! while the editable columns and a plain insert keep working.

use super::vantios_grants::insert_set;
use super::*;

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_cannot_write_managed_by_repo_but_keeps_its_other_columns() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    for (column, privilege, expected) in [
        ("managed_by_repo", "INSERT", false),
        ("managed_by_repo", "UPDATE", false),
        ("key", "INSERT", true),
        ("label", "INSERT", true),
        ("last_modified_by", "INSERT", true),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.permission_sets', $1, $2)",
        )
        .bind(column)
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "{column} {privilege}");
    }
    let mut tx = tx_as(&pool, acme).await;
    let id = insert_set(&mut tx, acme, &[]).await;
    let ok = sqlx::query("UPDATE permission_sets SET label = 'L2' WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(ok.rows_affected(), 1, "the editable columns still work");
    tx.rollback().await.unwrap();

    // UPDATE is refused outright (42501 insufficient_privilege), in its own transaction.
    let mut tx = tx_as(&pool, acme).await;
    let id = insert_set(&mut tx, acme, &[]).await;
    let err = sqlx::query("UPDATE permission_sets SET managed_by_repo = true WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx);

    // So is an INSERT that names the column.
    let mut tx = tx_as(&pool, acme).await;
    let key = format!("m-{}", Uuid::now_v7().simple());
    let err = sqlx::query(
        "INSERT INTO permission_sets (id, tenant_id, key, label, managed_by_repo) \
         VALUES ($1, $2, $3, 'T', true)",
    )
    .bind(Uuid::now_v7())
    .bind(acme)
    .bind(key)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
}
