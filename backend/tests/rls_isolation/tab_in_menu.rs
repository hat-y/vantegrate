//! Migration 0083 (setup-vantegrate-look T19, S17): an object tab is now in the menu only with its
//! `visible` grant, so every set that reads the object gets `available` + `visible` (192) on each
//! tab of it, and the group exceptions on those tabs (which had no effect) go. Per tenant under
//! RLS, once.

use super::vantios_grants::{enter_tenant, insert_set};
use super::*;

type Tx = sqlx::Transaction<'static, sqlx::Postgres>;

fn backfill_sql() -> &'static str {
    include_str!("../../migrations/0083_object_tab_menu_grants.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0083")
}

/// `(key, mask)` of the set's tab grants.
async fn tabs_of(tx: &mut Tx, tenant: Uuid, set: Uuid) -> Vec<(String, i32)> {
    enter_tenant(tx, tenant).await;
    sqlx::query_as(
        "SELECT resource_key, actions_mask FROM permission_set_grants \
         WHERE permission_set_id = $1 AND resource_type = 'tab' ORDER BY resource_key COLLATE \"C\"",
    )
    .bind(set)
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

/// Every grant and exception row of the tenant: proves a re-run changes nothing.
async fn snapshot(tx: &mut Tx, tenant: Uuid) -> Vec<(Uuid, Uuid, String, i32)> {
    enter_tenant(tx, tenant).await;
    sqlx::query_as(
        "SELECT id, permission_set_id, resource_type || '/' || resource_key, actions_mask \
         FROM permission_set_grants \
         UNION ALL \
         SELECT id, muting_permission_set_id, resource_type || '/' || resource_key, actions_mask \
         FROM muting_permission_set_grants ORDER BY 1",
    )
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

/// An object tab `<app>.<slug>` of an inactive object in an inactive app, itself inactive.
async fn insert_inactive_object_tab(tx: &mut Tx, tenant: Uuid) {
    let (object, app) = (Uuid::now_v7(), Uuid::now_v7());
    sqlx::query(
        "INSERT INTO object_definitions (id, tenant_id, api_name, label, plural_label, is_active, \
         permission_resource) VALUES ($1, $2, 'TimOff__c', 'Off', 'Offs', false, 'timoff')",
    )
    .bind(object)
    .bind(tenant)
    .execute(&mut **tx)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO meta_apps (id, tenant_id, slug, label, is_active) \
         VALUES ($1, $2, 'tim-off', 'Off', false)",
    )
    .bind(app)
    .bind(tenant)
    .execute(&mut **tx)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO meta_tabs (id, tenant_id, app_id, slug, label, object_id, is_active) \
         VALUES ($1, $2, $3, 'offs', 'Offs', $4, false)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(app)
    .bind(object)
    .execute(&mut **tx)
    .await
    .unwrap();
}

/// A group with a muting set holding `grants`; returns the muting set id.
async fn insert_muting(tx: &mut Tx, tenant: Uuid, grants: &[(&str, &str, i32)]) -> Uuid {
    let (group, muting) = (Uuid::now_v7(), Uuid::now_v7());
    let key = format!("t-{}", muting.simple());
    sqlx::query(
        "INSERT INTO permission_set_groups (id, tenant_id, key, label) VALUES ($1, $2, $3, 'T')",
    )
    .bind(group)
    .bind(tenant)
    .bind(&key)
    .execute(&mut **tx)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO muting_permission_sets (id, tenant_id, permission_set_group_id, key, label) \
         VALUES ($1, $2, $3, $4, 'T')",
    )
    .bind(muting)
    .bind(tenant)
    .bind(group)
    .bind(&key)
    .execute(&mut **tx)
    .await
    .unwrap();
    for (kind, resource, mask) in grants {
        sqlx::query(
            "INSERT INTO muting_permission_set_grants \
             (id, tenant_id, muting_permission_set_id, resource_type, resource_key, actions_mask) \
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(muting)
        .bind(*kind)
        .bind(*resource)
        .bind(*mask)
        .execute(&mut **tx)
        .await
        .unwrap();
    }
    muting
}

async fn muted(tx: &mut Tx, tenant: Uuid, muting: Uuid) -> Vec<(String, i32)> {
    enter_tenant(tx, tenant).await;
    sqlx::query_as(
        "SELECT resource_key, actions_mask FROM muting_permission_set_grants \
         WHERE muting_permission_set_id = $1 ORDER BY resource_key COLLATE \"C\"",
    )
    .bind(muting)
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

fn want(rows: &[(&str, i32)]) -> Vec<(String, i32)> {
    rows.iter().map(|(k, m)| (k.to_string(), *m)).collect()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0083_keeps_every_object_tab_in_the_menu_of_the_sets_that_read_its_object() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let globex = tenant_id(&pool, "globex").await;
    let mut tx = pool.begin().await.unwrap();

    enter_tenant(&mut tx, acme).await;
    insert_inactive_object_tab(&mut tx, acme).await;
    let reader = insert_set(&mut tx, acme, &[("object", "customers", 1)]).await;
    let available = insert_set(
        &mut tx,
        acme,
        &[("object", "customers", 1), ("tab", "sellium.customers", 64)],
    )
    .await;
    let view_all = insert_set(&mut tx, acme, &[("object", "products", 16)]).await;
    let modify_all = insert_set(&mut tx, acme, &[("object", "categories", 32)]).await;
    let off = insert_set(&mut tx, acme, &[("object", "timoff", 1)]).await;
    // No read action on the object: nothing changes, whatever tab grant the set already has.
    let no_read = insert_set(
        &mut tx,
        acme,
        &[("object", "customers", 14), ("tab", "sellium.products", 64)],
    )
    .await;
    // A component tab exception stays; the object tab ones go.
    let muting = insert_muting(
        &mut tx,
        acme,
        &[
            ("tab", "sellium.customers", 192),
            ("tab", "sellium.orders", 128),
            ("tab", "tim-off.offs", 64),
            ("tab", "sellium.panel", 128),
            ("object", "customers", 1),
        ],
    )
    .await;
    // Another tenant: its own sets get their own rows; the inactive tab of acme is not its own.
    enter_tenant(&mut tx, globex).await;
    let other = insert_set(
        &mut tx,
        globex,
        &[("object", "orders", 1), ("object", "timoff", 1)],
    )
    .await;
    let other_muting = insert_muting(&mut tx, globex, &[("tab", "sellium.orders", 128)]).await;

    sqlx::raw_sql(backfill_sql())
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(
        tabs_of(&mut tx, acme, reader).await,
        want(&[("sellium.customers", 192)])
    );
    assert_eq!(
        tabs_of(&mut tx, acme, available).await,
        want(&[("sellium.customers", 192)])
    );
    assert_eq!(
        tabs_of(&mut tx, acme, view_all).await,
        want(&[("sellium.products", 192)])
    );
    assert_eq!(
        tabs_of(&mut tx, acme, modify_all).await,
        want(&[("sellium.categories", 192)])
    );
    assert_eq!(
        tabs_of(&mut tx, acme, off).await,
        want(&[("tim-off.offs", 192)]),
        "inactive tabs, apps and objects count too"
    );
    assert_eq!(
        tabs_of(&mut tx, acme, no_read).await,
        want(&[("sellium.products", 64)])
    );
    assert_eq!(
        muted(&mut tx, acme, muting).await,
        want(&[("customers", 1), ("sellium.panel", 128)])
    );
    assert_eq!(
        tabs_of(&mut tx, globex, other).await,
        want(&[("sellium.orders", 192)])
    );
    assert_eq!(muted(&mut tx, globex, other_muting).await, want(&[]));
    let rows_of_other_tenant: i64 = {
        enter_tenant(&mut tx, globex).await;
        sqlx::query_scalar("SELECT count(*) FROM permission_set_grants WHERE tenant_id <> $1")
            .bind(globex)
            .fetch_one(&mut *tx)
            .await
            .unwrap()
    };
    assert_eq!(rows_of_other_tenant, 0);

    let before = (
        snapshot(&mut tx, acme).await,
        snapshot(&mut tx, globex).await,
    );
    sqlx::raw_sql(backfill_sql())
        .execute(&mut *tx)
        .await
        .unwrap();
    let after = (
        snapshot(&mut tx, acme).await,
        snapshot(&mut tx, globex).await,
    );
    assert_eq!(before, after, "a second run changes nothing");
    // Rolled back on drop.
}
