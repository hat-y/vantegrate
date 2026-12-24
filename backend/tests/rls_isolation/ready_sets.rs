//! The ready read-only sets of migration 0093 (sellium-records S20), as the owner role that runs
//! the migration and the seed: what they hold, that a deleted one stays deleted, that a set with
//! that name is left alone and that Arconte's arrives with its licence.

use super::*;
use std::collections::BTreeMap;
use vantegrate_core_types::arconte_documents::FIELD_KEYS;

type Tx = sqlx::Transaction<'static, sqlx::Postgres>;

async fn migrator() -> PgPool {
    let url =
        std::env::var("RLS_MIGRATOR_DATABASE_URL").expect("RLS_MIGRATOR_DATABASE_URL is required");
    PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .expect("connect as migrator")
}

async fn ensure(tx: &mut Tx, tenant: Uuid) {
    sqlx::query("SELECT ensure_ready_permission_sets($1, $2)")
        .bind(tenant)
        .bind(FIELD_KEYS.to_vec())
        .execute(&mut **tx)
        .await
        .unwrap();
}

/// `type/resource` -> mask of the set with this identifier; `None` when there is no such set.
async fn grants(tx: &mut Tx, set: &str) -> Option<BTreeMap<String, i32>> {
    let id: Uuid = sqlx::query_scalar(r#"SELECT id FROM permission_sets WHERE "key" = $1"#)
        .bind(set)
        .fetch_optional(&mut **tx)
        .await
        .unwrap()?;
    let rows: Vec<(String, i32)> = sqlx::query_as(
        "SELECT resource_type || '/' || resource_key, actions_mask FROM permission_set_grants \
         WHERE permission_set_id = $1",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await
    .unwrap();
    Some(rows.into_iter().collect())
}

/// Acme as if the ready sets had never been offered to it.
async fn forget(tx: &mut Tx, tenant: Uuid) {
    super::vantios_grants::enter_tenant(tx, tenant).await;
    for sql in [
        "DELETE FROM ready_permission_sets",
        r#"DELETE FROM permission_sets WHERE "key" IN ('sellium_read_only', 'arconte_read_only')"#,
    ] {
        sqlx::query(sql).execute(&mut **tx).await.unwrap();
    }
}

/// Nothing in it writes, sends, approves or configures.
fn only_reads(held: &BTreeMap<String, i32>) {
    for (grant, mask) in held {
        let allowed = match grant.split('/').next().unwrap() {
            "app" => 128,
            "tab" => 192,
            "object" => 17,
            "field" => 1,
            "tool" => {
                assert_eq!(grant, "tool/chat-console-read");
                1024
            }
            other => panic!("{other} in a read-only set: {grant}"),
        };
        assert_eq!(*mask, allowed, "{grant}");
    }
}

#[tokio::test]
#[ignore = "requires RLS_MIGRATOR_DATABASE_URL (migrated + seeded)"]
async fn the_ready_sets_only_read_hide_the_cost_and_nobody_holds_them() {
    let pool = migrator().await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    forget(&mut tx, acme).await;
    ensure(&mut tx, acme).await;
    let sellium = grants(&mut tx, "sellium_read_only").await.expect("made");
    let arconte = grants(&mut tx, "arconte_read_only").await.expect("made");
    only_reads(&sellium);
    only_reads(&arconte);
    for object in ["categories", "customers", "products", "orders"] {
        let grant = format!("object/{object}");
        assert_eq!(sellium.get(&grant), Some(&17), "{object}");
    }
    assert!(sellium.contains_key("app/sellium"));
    assert!(sellium.contains_key("tab/sellium.orders"));
    assert!(sellium.contains_key("field/products.priceCents"));
    assert!(sellium.contains_key("field/orders.cancelReason"));
    assert!(!sellium.contains_key("field/products.costCents"));
    assert!(sellium.keys().all(|g| !g.contains("arconte")));
    assert!(arconte.contains_key("app/arconte"));
    assert_eq!(arconte.get("object/arconte_documents"), Some(&17));
    for field in FIELD_KEYS {
        let grant = format!("field/arconte_documents.{field}");
        assert!(arconte.contains_key(&grant), "{grant}");
    }
    let labels: Vec<String> = sqlx::query_scalar(
        r#"SELECT label FROM permission_sets WHERE "key" LIKE '%_read_only' ORDER BY label"#,
    )
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(labels, ["Consulta de Arconte", "Consulta de Sellium"]);
    let holders: i64 = sqlx::query_scalar(
        r#"SELECT (SELECT count(*) FROM user_permission_sets u JOIN permission_sets s
             ON s.id = u.permission_set_id WHERE s."key" LIKE '%_read_only')
           + (SELECT count(*) FROM permission_set_group_components c JOIN permission_sets s
             ON s.id = c.permission_set_id WHERE s."key" LIKE '%_read_only')"#,
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(holders, 0);
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_MIGRATOR_DATABASE_URL (migrated + seeded)"]
async fn a_ready_set_is_offered_once_respects_a_namesake_and_waits_for_the_licence() {
    let pool = migrator().await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    forget(&mut tx, acme).await;
    sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'arconte'")
        .bind(acme)
        .execute(&mut *tx)
        .await
        .unwrap();
    // The tenant already has its own set of that name.
    sqlx::query(
        r#"INSERT INTO permission_sets (id, tenant_id, "key", label)
           VALUES ($1, $2, 'mine', 'consulta de sellium')"#,
    )
    .bind(Uuid::now_v7())
    .bind(acme)
    .execute(&mut *tx)
    .await
    .unwrap();
    ensure(&mut tx, acme).await;
    assert!(grants(&mut tx, "sellium_read_only").await.is_none());
    assert_eq!(grants(&mut tx, "mine").await, Some(BTreeMap::new()));
    assert!(grants(&mut tx, "arconte_read_only").await.is_none());
    // Licensed later: the next call offers it.
    sqlx::query("INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'arconte')")
        .bind(acme)
        .execute(&mut *tx)
        .await
        .unwrap();
    ensure(&mut tx, acme).await;
    assert!(grants(&mut tx, "arconte_read_only").await.is_some());
    // Deleted by the administrator, or the namesake gone: neither comes back.
    sqlx::query(r#"DELETE FROM permission_sets WHERE "key" IN ('arconte_read_only', 'mine')"#)
        .execute(&mut *tx)
        .await
        .unwrap();
    ensure(&mut tx, acme).await;
    assert!(grants(&mut tx, "arconte_read_only").await.is_none());
    assert!(grants(&mut tx, "sellium_read_only").await.is_none());
}

/// The migration spells Arconte's fields itself: they are the ones the code knows.
#[tokio::test]
#[ignore = "requires RLS_MIGRATOR_DATABASE_URL (migrated + seeded)"]
async fn the_ready_backfill_of_migration_0093_reads_every_field_of_arconte_and_no_other() {
    let backfill = include_str!("../../migrations/0093_order_step_grants.sql")
        .split("-- @ready-backfill\n")
        .nth(1)
        .expect("marker in migration 0093");
    let pool = migrator().await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    forget(&mut tx, acme).await;
    sqlx::raw_sql(backfill).execute(&mut *tx).await.unwrap();
    super::vantios_grants::enter_tenant(&mut tx, acme).await;
    let held: Vec<String> = grants(&mut tx, "arconte_read_only")
        .await
        .expect("made by the migration's own block")
        .into_keys()
        .filter_map(|g| Some(g.strip_prefix("field/arconte_documents.")?.to_string()))
        .collect();
    let mut known: Vec<&str> = FIELD_KEYS.to_vec();
    known.sort_unstable();
    assert_eq!(held, known);
    // Rolled back on drop.
}
