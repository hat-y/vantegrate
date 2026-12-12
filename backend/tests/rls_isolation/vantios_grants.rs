//! The VantiOS tool grants (T7, S4): the seed gives the four tools to sets that manage setup, and
//! migration 0047 gives existing tenants the same plus `vantios` to sets that already read the
//! chat console — only INSERTs, idempotent, never to a set with neither. Real Postgres as the app
//! role; everything rolls back on drop.

use super::*;
use vantegrate_core_types::vantios::VANTIOS_TOOLS;

async fn insert_set(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    grants: &[(&str, &str, i32)],
) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'T')")
        .bind(id)
        .bind(tenant)
        .bind(format!("v-{}", id.simple()))
        .execute(&mut **tx)
        .await
        .unwrap();
    for (kind, key, mask) in grants {
        sqlx::query(
            "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(id)
        .bind(*kind)
        .bind(*key)
        .bind(*mask)
        .execute(&mut **tx)
        .await
        .unwrap();
    }
    id
}

async fn vantios_tools_of(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    set: Uuid,
) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT resource_key FROM permission_set_grants WHERE permission_set_id = $1 \
         AND resource_type = 'tool' AND resource_key LIKE 'vantios%' AND actions_mask = 1024 \
         ORDER BY resource_key",
    )
    .bind(set)
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

fn all_four() -> Vec<String> {
    let mut all: Vec<String> = VANTIOS_TOOLS.iter().map(|t| (*t).to_string()).collect();
    all.sort();
    all
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_seed_gives_the_four_tools_to_setup_managers_once_and_to_nobody_else() {
    let store = Store::connect(&url(), 1).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'T')")
        .bind(id)
        .bind(acme.id())
        .bind(format!("v-{}", id.simple()))
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
         VALUES ($1, $2, $3, 'setup', 'setup', 512)",
    )
    .bind(Uuid::now_v7())
    .bind(acme.id())
    .bind(id)
    .execute(&mut *tx)
    .await
    .unwrap();
    let plain = Uuid::now_v7();
    sqlx::query("INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'T')")
        .bind(plain)
        .bind(acme.id())
        .bind(format!("v-{}", plain.simple()))
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.seed_vantios_grants().await.unwrap();
    tx.seed_vantios_grants().await.unwrap();
    let count = |set: Uuid| {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM permission_set_grants WHERE permission_set_id = $1 \
             AND resource_key LIKE 'vantios%'",
        )
        .bind(set)
    };
    assert_eq!(count(id).fetch_one(&mut *tx).await.unwrap(), 4);
    assert_eq!(count(plain).fetch_one(&mut *tx).await.unwrap(), 0);
    // Rolled back on drop.
}

fn backfill_sql() -> &'static str {
    include_str!("../../migrations/0047_vantios_grants.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0047")
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0047_grants_admins_all_four_and_console_readers_vantios_once() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(acme.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let admin = insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await;
    let reader = insert_set(&mut tx, acme, &[("tool", "chat-console-read", 1024)]).await;
    let tab_only = insert_set(&mut tx, acme, &[("tab", "sellium.orders", 128)]).await;
    let holder = insert_set(&mut tx, acme, &[("tool", "vantios", 1024)]).await;
    for round in 0..2 {
        sqlx::raw_sql(backfill_sql())
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(acme.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        assert_eq!(
            vantios_tools_of(&mut tx, admin).await,
            all_four(),
            "round {round}"
        );
        assert_eq!(
            vantios_tools_of(&mut tx, reader).await,
            ["vantios"],
            "round {round}: the console reader keeps the chat"
        );
        assert!(
            vantios_tools_of(&mut tx, tab_only).await.is_empty(),
            "round {round}: a tab grant alone never brings it"
        );
        assert_eq!(vantios_tools_of(&mut tx, holder).await, ["vantios"]);
    }
    // Rolled back on drop.
}
