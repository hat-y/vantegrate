//! Audit timestamps follow insert order (T55, migration 0020): `created_at` is `clock_timestamp()`,
//! not the transaction start, so a transaction that started first but commits last sorts last.

use super::*;

/// Production INSERT shapes (no `created_at`): $1 id, $2 tenant, $3 marker (object), $4 key.
const SETUP_INSERT: &str = "INSERT INTO setup_audit_trail \
    (id, tenant_id, actor_id, action, section, target_type, target_key, before, after) \
    SELECT $1, $2, NULL, 'create', 'navigation', 'app', $4::text, NULL, NULL WHERE $3::uuid IS NOT NULL";
const SETUP_READ: &str = "SELECT target_key FROM setup_audit_trail \
    WHERE target_key = ANY($1) ORDER BY created_at, id";

const RECORD_INSERT: &str = "INSERT INTO custom_object_record_audit \
    (id, tenant_id, record_id, object_id, target_type, operation, old_value, new_value, actor_id, \
     object_version) \
    VALUES ($1, $2, $4::text::uuid, $3, 'record', 'create', NULL, NULL, NULL, 1)";
const RECORD_READ: &str = "SELECT record_id::text FROM custom_object_record_audit \
    WHERE record_id::text = ANY($1) ORDER BY created_at, id";

/// A starts (and runs a statement), B inserts and commits, then A inserts and commits.
/// Returns the keys in `ORDER BY created_at, id`, as "a" / "b".
async fn overlap(insert_sql: &str, read_sql: &str) -> Vec<&'static str> {
    let pool = pool(3).await;
    let tenant = tenant_id(&pool, "acme").await;
    let (object, a_key, b_key) = (
        Uuid::now_v7(),
        Uuid::now_v7().to_string(),
        Uuid::now_v7().to_string(),
    );
    let insert = |key: String| {
        sqlx::query(insert_sql)
            .bind(Uuid::now_v7())
            .bind(tenant)
            .bind(object)
            .bind(key)
    };
    let mut a = tx_as(&pool, tenant).await;
    sqlx::query("SELECT 1").execute(&mut *a).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    let mut b = tx_as(&pool, tenant).await;
    insert(b_key.clone()).execute(&mut *b).await.unwrap();
    b.commit().await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    insert(a_key.clone()).execute(&mut *a).await.unwrap();
    a.commit().await.unwrap();

    let mut tx = tx_as(&pool, tenant).await;
    let rows: Vec<String> = sqlx::query_scalar(read_sql)
        .bind(vec![a_key.clone(), b_key])
        .fetch_all(&mut *tx)
        .await
        .unwrap();
    rows.iter()
        .map(|k| if *k == a_key { "a" } else { "b" })
        .collect()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn setup_audit_rows_sort_by_insert_time_not_transaction_start() {
    assert_eq!(overlap(SETUP_INSERT, SETUP_READ).await, ["b", "a"]);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn record_audit_rows_sort_by_insert_time_not_transaction_start() {
    assert_eq!(overlap(RECORD_INSERT, RECORD_READ).await, ["b", "a"]);
}
