//! VantiOS actions as permissions (T18, S13): migration 0050 drops `ai_tenant_settings.enabled_actions`
//! and `ai_actions_valid`, and its backfill gives `tool.vantios-arconte-approve:execute` to the
//! permission sets that already hold `tool.arconte_approve:execute` in tenants licensed for
//! `vantios` (and to nobody else, no other action), only with INSERTs, once, one tenant at a time.
//! Real Postgres; everything rolls back on drop.

use super::*;

type Tx = sqlx::Transaction<'static, sqlx::Postgres>;

async fn enter_tenant(tx: &mut Tx, tenant: Uuid) {
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut **tx)
        .await
        .unwrap();
}

fn backfill_sql() -> &'static str {
    include_str!("../../migrations/0050_vantios_action_grants.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0050")
}

async fn run_backfill(tx: &mut Tx) {
    sqlx::raw_sql(backfill_sql())
        .execute(&mut **tx)
        .await
        .unwrap();
}

async fn insert_set(tx: &mut Tx, tenant: Uuid, grants: &[(&str, &str, i32)]) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'T')")
        .bind(id)
        .bind(tenant)
        .bind(format!("a-{}", id.simple()))
        .execute(&mut **tx)
        .await
        .unwrap();
    for (kind, key, mask) in grants {
        sqlx::query(
            "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, \
             resource_key, actions_mask) VALUES ($1, $2, $3, $4, $5, $6)",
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

/// The `vantios-*` grants of a set as `(key, mask)`.
async fn action_grants_of(tx: &mut Tx, set: Uuid) -> Vec<(String, i32)> {
    sqlx::query_as(
        "SELECT resource_key, actions_mask FROM permission_set_grants \
         WHERE permission_set_id = $1 AND resource_type = 'tool' \
           AND resource_key LIKE 'vantios-%-%' ORDER BY resource_key",
    )
    .bind(set)
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

fn approve_only() -> Vec<(String, i32)> {
    vec![("vantios-arconte-approve".to_string(), 1024)]
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0050_removes_the_enabled_actions_column_and_its_check_function() {
    let pool = pool(1).await;
    let columns: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM information_schema.columns \
         WHERE table_name = 'ai_tenant_settings' AND column_name = 'enabled_actions'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(columns, 0, "the column is gone");
    let functions: i64 =
        sqlx::query_scalar("SELECT count(*) FROM pg_proc WHERE proname = 'ai_actions_valid'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(functions, 0, "the CHECK function is gone");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0050_gives_approve_only_to_sets_that_hold_arconte_approve_once() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let licensed: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'vantios'",
    )
    .bind(acme)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(licensed, 1, "acme must hold the vantios licence");
    let approver = insert_set(
        &mut tx,
        acme,
        &[
            ("tool", "arconte_approve", 1024),
            ("tool", "arconte_export", 1024),
        ],
    )
    .await;
    let exporter = insert_set(&mut tx, acme, &[("tool", "arconte_export", 1024)]).await;
    let manager = insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await;
    let orders = insert_set(&mut tx, acme, &[("object", "orders", 1)]).await;
    let mut totals = Vec::new();
    for round in 0..2 {
        run_backfill(&mut tx).await;
        enter_tenant(&mut tx, acme).await;
        assert_eq!(
            action_grants_of(&mut tx, approver).await,
            approve_only(),
            "round {round}"
        );
        for (label, set) in [
            ("export only", exporter),
            ("setup:manage only", manager),
            ("orders only", orders),
        ] {
            assert!(
                action_grants_of(&mut tx, set).await.is_empty(),
                "round {round}: {label} gets no action"
            );
        }
        let total: i64 =
            sqlx::query_scalar("SELECT count(*) FROM permission_set_grants WHERE tenant_id = $1")
                .bind(acme)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        totals.push(total);
    }
    assert_eq!(totals[0], totals[1], "the second run changes nothing");
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (migrated + seeded)"]
async fn migration_0050_gives_nothing_in_a_tenant_without_the_licence_and_never_crosses_tenants() {
    let acme = tenant_id(&pool(1).await, "acme").await;
    let globex = tenant_id(&pool(1).await, "globex").await;
    let pool = migrator_pool(1).await;
    let mut tx = pool.begin().await.unwrap();
    // The app role cannot delete licences; the migrator (table owner) can, inside this transaction.
    // RLS is forced on tenant_modules, so the delete needs globex's context; without it it matches
    // no row and the test would silently keep globex licensed.
    enter_tenant(&mut tx, globex).await;
    let removed =
        sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'vantios'")
            .bind(globex)
            .execute(&mut *tx)
            .await
            .unwrap()
            .rows_affected();
    assert_eq!(removed, 1, "globex held the vantios licence and lost it");
    enter_tenant(&mut tx, acme).await;
    let licensed_set = insert_set(&mut tx, acme, &[("tool", "arconte_approve", 1024)]).await;
    enter_tenant(&mut tx, globex).await;
    let unlicensed_set = insert_set(&mut tx, globex, &[("tool", "arconte_approve", 1024)]).await;
    for round in 0..2 {
        run_backfill(&mut tx).await;
        enter_tenant(&mut tx, globex).await;
        assert!(
            action_grants_of(&mut tx, unlicensed_set).await.is_empty(),
            "round {round}: no licence, no grant"
        );
        enter_tenant(&mut tx, acme).await;
        assert_eq!(
            action_grants_of(&mut tx, licensed_set).await,
            approve_only()
        );
        // The unlicensed tenant's set is invisible from acme's context (RLS), so nothing crossed.
        assert!(action_grants_of(&mut tx, unlicensed_set).await.is_empty());
    }
    // Rolled back on drop (including the licence removal).
}
