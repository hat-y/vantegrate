//! Migration 0089 on a database that already has products (sellium-records S5, S6): the ledger
//! schema is taken back to what 0088 left, the migration runs, and everything rolls back.

use super::*;

type Tx = sqlx::Transaction<'static, sqlx::Postgres>;

const BEFORE: &str = "
    DROP TRIGGER stock_movements_quantity_after ON stock_movements;
    DROP FUNCTION stock_movement_quantity_after();
    ALTER TABLE stock_movements DROP COLUMN note, DROP COLUMN quantity_after,
        DROP CONSTRAINT stock_movements_reason_check,
        ADD CONSTRAINT stock_movements_reason_check
            CHECK (reason IN ('confirm', 'cancel', 'rollback', 'adjust', 'seed')) NOT VALID;";

async fn product(tx: &mut Tx, tenant: Uuid, data: &str, ledger: &[i32], deleted: bool) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO custom_object_records (id, tenant_id, object_id, data, deleted_at) \
         SELECT $1, $2, id, $3::text::jsonb, CASE WHEN $4 THEN now() END \
         FROM object_definitions WHERE tenant_id = $2 AND api_name = 'Product'",
    )
    .bind(id)
    .bind(tenant)
    .bind(data)
    .bind(deleted)
    .execute(&mut **tx)
    .await
    .unwrap();
    if ledger.is_empty() {
        return id;
    }
    sqlx::query(
        "INSERT INTO product_stock (tenant_id, product_id, product_object_id, quantity) \
         SELECT $1, id, object_id, $3 FROM custom_object_records WHERE id = $2",
    )
    .bind(tenant)
    .bind(id)
    .bind(ledger.iter().sum::<i32>())
    .execute(&mut **tx)
    .await
    .unwrap();
    for delta in ledger {
        sqlx::query(
            "INSERT INTO stock_movements (id, tenant_id, product_id, delta, reason) \
             VALUES ($1, $2, $3, $4, 'adjust')",
        )
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(id)
        .bind(delta)
        .execute(&mut **tx)
        .await
        .unwrap();
    }
    id
}

async fn set_with(tx: &mut Tx, tenant: Uuid, mask: i32) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'T')")
        .bind(id)
        .bind(tenant)
        .bind(format!("s-{}", id.simple()))
        .execute(&mut **tx)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, \
         resource_key, actions_mask) VALUES ($1, $2, $3, 'object', 'products', $4)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(id)
    .bind(mask)
    .execute(&mut **tx)
    .await
    .unwrap();
    id
}

async fn muting_with(tx: &mut Tx, tenant: Uuid, mask: i32) -> Uuid {
    let (group, id) = (Uuid::now_v7(), Uuid::now_v7());
    sqlx::query(
        "INSERT INTO permission_set_groups (id, tenant_id, key, label) VALUES ($1, $2, $3, 'G')",
    )
    .bind(group)
    .bind(tenant)
    .bind(format!("g-{}", group.simple()))
    .execute(&mut **tx)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO muting_permission_sets (id, tenant_id, permission_set_group_id, key, label) \
         VALUES ($1, $2, $3, $4, 'M')",
    )
    .bind(id)
    .bind(tenant)
    .bind(group)
    .bind(format!("m-{}", id.simple()))
    .execute(&mut **tx)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO muting_permission_set_grants (id, tenant_id, muting_permission_set_id, \
         resource_type, resource_key, actions_mask) VALUES ($1, $2, $3, 'object', 'products', $4)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(id)
    .bind(mask)
    .execute(&mut **tx)
    .await
    .unwrap();
    id
}

#[tokio::test]
#[ignore = "requires TENANCY_ADMIN_DATABASE_URL"]
async fn migration_0089_keeps_what_each_product_could_sell_and_grants_the_editors() {
    let pool = sql().await;
    let mut tx = pool.begin().await.unwrap();
    sqlx::raw_sql(BEFORE).execute(&mut *tx).await.unwrap();
    let tenant: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = 'acme'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let matching = product(&mut tx, tenant, r#"{"stock": 7.0}"#, &[10, -3], false).await;
    let differs = product(&mut tx, tenant, r#"{"stock": 100}"#, &[25, -5], false).await;
    let binned = product(&mut tx, tenant, r#"{"stock": "4"}"#, &[2], true).await;
    let unmoved = product(&mut tx, tenant, r#"{"stock": 30}"#, &[], false).await;
    let editors = set_with(&mut tx, tenant, 1 | 4).await;
    let readers = set_with(&mut tx, tenant, 1 | 2 | 8).await;
    let mutes_edit = muting_with(&mut tx, tenant, 4).await;
    let mutes_delete = muting_with(&mut tx, tenant, 8).await;

    // The read-only query run before publishing names exactly the ones the migration rewrites.
    let listed: Vec<(Uuid, String, i32)> = sqlx::query_as(&format!(
        "SELECT product, record_stock, ledger_stock FROM ({}) q WHERE product = ANY($1) \
         ORDER BY ledger_stock",
        include_str!("../../../scripts/ops/stock-differences.sql")
            .trim_end()
            .trim_end_matches(';')
    ))
    .bind(vec![matching, differs, binned, unmoved])
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        listed,
        [
            (binned, "4".to_string(), 2),
            (differs, "100".to_string(), 20)
        ]
    );

    let migration = include_str!("../../migrations/0089_single_stock.sql");
    sqlx::raw_sql(migration).execute(&mut *tx).await.unwrap();
    let backfill = migration.split("-- @backfill\n").nth(1).expect("marker");
    sqlx::raw_sql(backfill).execute(&mut *tx).await.unwrap();

    for (id, data, available, audited) in [
        (matching, json!({ "stock": 7.0 }), Some(7), None),
        (differs, json!({ "stock": 20 }), Some(20), Some(json!(100))),
        (binned, json!({ "stock": 2 }), Some(2), Some(json!("4"))),
        (unmoved, json!({ "stock": 30 }), None, None),
    ] {
        let now: String =
            sqlx::query_scalar("SELECT data::text FROM custom_object_records WHERE id = $1")
                .bind(id)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        assert_eq!(serde_json::from_str::<Value>(&now).unwrap(), data);
        let ledger: Option<i32> =
            sqlx::query_scalar("SELECT quantity FROM product_stock WHERE product_id = $1")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await
                .unwrap();
        assert_eq!(ledger, available, "what it can sell does not change");
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT before::text, after::text FROM setup_audit_trail \
             WHERE target_key = $1 AND action = 'stock_mirror'",
        )
        .bind(id.to_string())
        .fetch_all(&mut *tx)
        .await
        .unwrap();
        let parsed: Vec<(Value, Value)> = rows
            .iter()
            .map(|(b, a)| {
                (
                    serde_json::from_str(b).unwrap(),
                    serde_json::from_str(a).unwrap(),
                )
            })
            .collect();
        match audited {
            Some(before) => assert_eq!(
                parsed,
                [(json!({ "stock": before }), json!({ "stock": available }))]
            ),
            None => assert!(parsed.is_empty(), "{parsed:?}"),
        }
    }
    let left: Vec<i32> = sqlx::query_scalar(
        "SELECT quantity_after FROM stock_movements WHERE product_id = $1 ORDER BY created_at, id",
    )
    .bind(differs)
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(left, [25, 20]);
    for (table, column, id, granted) in [
        ("permission_set_grants", "permission_set_id", editors, 1),
        ("permission_set_grants", "permission_set_id", readers, 0),
        (
            "muting_permission_set_grants",
            "muting_permission_set_id",
            mutes_edit,
            1,
        ),
        (
            "muting_permission_set_grants",
            "muting_permission_set_id",
            mutes_delete,
            0,
        ),
    ] {
        let found: i64 = sqlx::query_scalar(&format!(
            "SELECT count(*) FROM {table} WHERE {column} = $1 AND resource_type = 'tool' \
             AND resource_key = 'sellium-stock-adjust' AND actions_mask = 1024"
        ))
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        assert_eq!(found, granted, "{table} {id}");
    }
    // Rolled back on drop.
}
