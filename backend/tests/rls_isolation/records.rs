//! The records table (T10b, migration 0012): forced RLS with the policy pair, exact grants of the
//! app role (no DELETE, column-level UPDATE), tenant isolation and the composite foreign keys.

use super::*;

async fn object_of(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>) -> Uuid {
    sqlx::query_scalar("SELECT id FROM object_definitions WHERE api_name = 'Customer'")
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

async fn user_of(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>) -> Uuid {
    sqlx::query_scalar("SELECT id FROM users ORDER BY email LIMIT 1")
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

async fn insert_record(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    object: Uuid,
    owner: Option<Uuid>,
    data: &str,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO custom_object_records (id, tenant_id, object_id, data, owner_id, created_by, last_modified_by) \
         VALUES ($1, $2, $3, $4::text::jsonb, $5, $5, $5)",
    )
    .bind(id)
    .bind(tenant)
    .bind(object)
    .bind(data)
    .bind(owner)
    .execute(&mut **tx)
    .await
    .map(|_| id)
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_records_table_forces_rls_with_the_policy_pair() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.custom_object_records'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let not_null: bool = sqlx::query_scalar(
        "SELECT attnotnull FROM pg_attribute \
         WHERE attrelid = 'public.custom_object_records'::regclass AND attname = 'tenant_id'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(not_null);
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'custom_object_records' ORDER BY policyname",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let want = [
        ("allow_all", "PERMISSIVE"),
        ("tenant_isolation", "RESTRICTIVE"),
    ];
    assert_eq!(policies, want.map(|(a, b)| (a.to_string(), b.to_string())));
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_never_deletes_records_and_updates_only_their_data_columns() {
    let pool = pool(1).await;
    for (privilege, expected) in [
        ("SELECT", true),
        ("INSERT", true),
        ("UPDATE", false),
        ("DELETE", false),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar("SELECT has_table_privilege(current_user, $1, $2)")
            .bind("public.custom_object_records")
            .bind(privilege)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(has, expected, "{privilege}");
    }
    for (column, expected) in [
        ("data", true),
        ("last_modified_by", true),
        ("updated_at", true),
        ("deleted_at", true),
        ("id", false),
        ("tenant_id", false),
        ("object_id", false),
        ("owner_id", false),
        ("created_by", false),
        ("created_at", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.custom_object_records', $1, 'UPDATE')",
        )
        .bind(column)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "{column}: UPDATE");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn each_tenant_sees_and_writes_only_its_own_records() {
    let pool = pool(3).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let (a_object, a_user) = (object_of(&mut tx).await, user_of(&mut tx).await);
    let record = insert_record(&mut tx, a, a_object, Some(a_user), r#"{"Name":"A"}"#)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let mut gtx = tx_as(&pool, g).await;
    let (g_object, g_user) = (object_of(&mut gtx).await, user_of(&mut gtx).await);
    gtx.commit().await.unwrap();

    // Another tenant's session: no rows, no update, no write with the foreign tenant id.
    let mut tx = tx_as(&pool, g).await;
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM custom_object_records WHERE id = $1")
        .bind(record)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 0);
    let touched = sqlx::query("UPDATE custom_object_records SET deleted_at = now() WHERE id = $1")
        .bind(record)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(touched.rows_affected(), 0);
    let err = insert_record(&mut tx, a, a_object, Some(a_user), "{}")
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("42501"),
        "WITH CHECK refuses another tenant"
    );
    drop(tx);
    // No tenant context at all: nothing visible.
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM custom_object_records")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(none, 0);

    // Composite foreign keys: the object and every user must belong to the record's tenant.
    for (object, owner) in [(g_object, a_user), (a_object, g_user)] {
        let mut tx = tx_as(&pool, a).await;
        let err = insert_record(&mut tx, a, object, Some(owner), "{}")
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{object} {owner}");
    }
    // The data column is always a JSON object; deleting is not granted.
    let mut tx = tx_as(&pool, a).await;
    for data in ["[]", "\"x\"", "null"] {
        let err = insert_record(&mut tx, a, a_object, Some(a_user), data)
            .await
            .unwrap_err();
        assert!(
            matches!(sqlstate(&err).as_deref(), Some("23514" | "23502")),
            "{data}"
        );
        tx = tx_as(&pool, a).await;
    }
    let err = sqlx::query("DELETE FROM custom_object_records WHERE id = $1")
        .bind(record)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"));
}
