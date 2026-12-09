//! The typed index of indexed fields (T10e1, migration 0015): forced RLS with the policy pair,
//! exact grants (no DELETE: one row per (record, field) is upserted), tenant isolation and the
//! composite foreign keys.

use super::*;

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_field_index_forces_rls_with_the_policy_pair() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.custom_object_field_index'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'custom_object_field_index' ORDER BY policyname",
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
async fn the_app_role_upserts_index_rows_and_never_deletes_them() {
    let pool = pool(1).await;
    for (privilege, expected) in [
        ("SELECT", true),
        ("INSERT", true),
        ("UPDATE", false),
        ("DELETE", false),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar("SELECT has_table_privilege(current_user, $1, $2)")
            .bind("public.custom_object_field_index")
            .bind(privilege)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(has, expected, "{privilege}");
    }
    for (column, expected) in [
        ("num_value", true),
        ("date_value", true),
        ("text_value", true),
        ("bool_value", true),
        ("deleted", true),
        ("tenant_id", false),
        ("object_id", false),
        ("field_id", false),
        ("record_id", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.custom_object_field_index', $1, 'UPDATE')",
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
async fn index_rows_stay_inside_their_tenant() {
    let pool = pool(2).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    // Any field and record of each tenant (the seed has system objects and fields).
    let pick = |t: Uuid| {
        let pool = pool.clone();
        async move {
            let mut tx = tx_as(&pool, t).await;
            let row: (Uuid, Uuid) = sqlx::query_as(
                "SELECT f.object_id, f.id FROM field_definitions f ORDER BY f.id LIMIT 1",
            )
            .fetch_one(&mut *tx)
            .await
            .unwrap();
            row
        }
    };
    let ((a_obj, a_field), (_, g_field)) = (pick(a).await, pick(g).await);
    let insert = "INSERT INTO custom_object_field_index (tenant_id, object_id, field_id, record_id) \
                  VALUES ($1, $2, $3, $4)";
    // A row of another tenant is refused, and a field of another tenant cannot be referenced.
    let mut tx = tx_as(&pool, g).await;
    let err = sqlx::query(insert)
        .bind(a)
        .bind(a_obj)
        .bind(a_field)
        .bind(Uuid::now_v7())
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx);
    let mut tx = tx_as(&pool, a).await;
    let err = sqlx::query(insert)
        .bind(a)
        .bind(a_obj)
        .bind(g_field)
        .bind(Uuid::now_v7())
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
    drop(tx);
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM custom_object_field_index")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(none, 0, "no tenant context, no rows");
}

/// Migration 0016 (L105): the back-fill runs as the migrator, which has no tenant context and is
/// subject to the forced RLS of the records and fields; it must still index every tenant's
/// records. Run inside a rolled-back transaction on rows written without the store.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (migrated + seeded)"]
async fn the_back_fill_indexes_every_tenant_when_run_as_the_migrator() {
    let owner = migrator_pool(1).await;
    let a = tenant_id(&pool(1).await, "acme").await;
    let mut tx = tx_as(&owner, a).await;
    let object: Uuid =
        sqlx::query_scalar("SELECT id FROM object_definitions WHERE api_name = 'Customer'")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    let owner_id: Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY email LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let key = format!("T10e{}", &Uuid::now_v7().simple().to_string()[20..]);
    let mut fields = Vec::new();
    for (name, kind) in [
        (format!("{key}N__c"), "number"),
        (format!("{key}T__c"), "text"),
    ] {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO field_definitions (id, tenant_id, object_id, api_name, label, kind, is_indexed) \
             VALUES ($1, $2, $3, $4, 'L', $5, true)",
        )
        .bind(id)
        .bind(a)
        .bind(object)
        .bind(&name)
        .bind(kind)
        .execute(&mut *tx)
        .await
        .unwrap();
        fields.push(id);
    }
    let long = "x".repeat(3000);
    let record = Uuid::now_v7();
    let data = serde_json::json!({ format!("{key}N"): 7, format!("{key}T"): long });
    sqlx::query(
        "INSERT INTO custom_object_records (id, tenant_id, object_id, data, owner_id, created_by, last_modified_by) \
         VALUES ($1, $2, $3, $4::text::jsonb, $5, $5, $5)",
    )
    .bind(record)
    .bind(a)
    .bind(object)
    .bind(data.to_string())
    .bind(owner_id)
    .execute(&mut *tx)
    .await
    .unwrap();
    // A migration has no tenant context.
    sqlx::query("SELECT set_config('app.tenant_id', '', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::raw_sql(include_str!(
        "../../migrations/0016_field_index_backfill.sql"
    ))
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(a.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let rows: Vec<(Uuid, Option<String>, Option<i32>)> = sqlx::query_as(
        "SELECT field_id, num_value::text, length(text_value) FROM custom_object_field_index \
         WHERE record_id = $1 ORDER BY field_id",
    )
    .bind(record)
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        rows,
        [
            (fields[0], Some("7".to_string()), None),
            (fields[1], None, Some(512)),
        ]
    );
    tx.rollback().await.unwrap();
}
