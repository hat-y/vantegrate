//! Migration 0095 on people who already move orders (sellium-records S19): the three step grants
//! go wherever editing orders goes, and are muted wherever it is muted, so each person may run
//! afterwards exactly what they could before.

use super::vantios_grants::{enter_tenant, insert_set};
use super::*;
use vantegrate_core_store::TenantTx;
use vantegrate_core_types::grants::{Action, ResourceType};

const STEPS: [&str; 3] = [
    "sellium-orders-confirm",
    "sellium-orders-dispatch",
    "sellium-orders-cancel",
];
const READ: i32 = 1;
const EDIT: i32 = 4;
const DELETE: i32 = 8;

fn backfill() -> &'static str {
    include_str!("../../migrations/0095_order_step_grants.sql")
        .split("-- @backfill\n")
        .nth(1)
        .and_then(|sql| sql.split("-- @ready-backfill\n").next())
        .expect("markers in migration 0095")
}

async fn run(tx: &mut TenantTx, sql: &str, ids: &[Uuid], mask: Option<i32>) {
    let mut q = sqlx::query(sql);
    for id in ids {
        q = q.bind(*id);
    }
    if let Some(mask) = mask {
        q = q.bind(mask);
    }
    q.execute(&mut **tx).await.unwrap();
}

async fn set(tx: &mut TenantTx, tenant: Uuid, mask: i32) -> Uuid {
    let id = Uuid::now_v7();
    run(
        tx,
        "INSERT INTO permission_sets (id, tenant_id, key, label) \
         VALUES ($1, $2, 's-' || replace($1::text, '-', ''), 'T')",
        &[id, tenant],
        None,
    )
    .await;
    run(
        tx,
        "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, \
         resource_key, actions_mask) VALUES ($1, $2, $3, 'object', 'orders', $4)",
        &[Uuid::now_v7(), tenant, id],
        Some(mask),
    )
    .await;
    id
}

/// A person holding `direct` sets and, when `group` is given, a group of those sets with a muting
/// set taking `muted` away from the object.
async fn person(
    tx: &mut TenantTx,
    tenant: Uuid,
    direct: &[i32],
    group: Option<(&[i32], Option<i32>)>,
) -> Uuid {
    let user = Uuid::now_v7();
    run(
        tx,
        "INSERT INTO users (id, tenant_id, email, password_hash, display_name) \
         VALUES ($1, $2, $1::text || '@example.test', 'x', 'S')",
        &[user, tenant],
        None,
    )
    .await;
    for mask in direct {
        let set = set(tx, tenant, *mask).await;
        run(
            tx,
            "INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id) \
             VALUES ($1, $2, $3, $4)",
            &[Uuid::now_v7(), tenant, user, set],
            None,
        )
        .await;
    }
    let Some((masks, muted)) = group else {
        return user;
    };
    let group = Uuid::now_v7();
    run(
        tx,
        "INSERT INTO permission_set_groups (id, tenant_id, key, label) \
         VALUES ($1, $2, 'g-' || replace($1::text, '-', ''), 'T')",
        &[group, tenant],
        None,
    )
    .await;
    for mask in masks {
        let set = set(tx, tenant, *mask).await;
        run(
            tx,
            "INSERT INTO permission_set_group_components (id, tenant_id, \
             permission_set_group_id, permission_set_id) VALUES ($1, $2, $3, $4)",
            &[Uuid::now_v7(), tenant, group, set],
            None,
        )
        .await;
    }
    run(
        tx,
        "INSERT INTO user_permission_set_groups (id, tenant_id, user_id, \
         permission_set_group_id) VALUES ($1, $2, $3, $4)",
        &[Uuid::now_v7(), tenant, user, group],
        None,
    )
    .await;
    if let Some(mask) = muted {
        let muting = Uuid::now_v7();
        run(
            tx,
            "INSERT INTO muting_permission_sets (id, tenant_id, permission_set_group_id, key, \
             label) VALUES ($1, $2, $3, 'm-' || replace($1::text, '-', ''), 'T')",
            &[muting, tenant, group],
            None,
        )
        .await;
        run(
            tx,
            "INSERT INTO muting_permission_set_grants (id, tenant_id, muting_permission_set_id, \
             resource_type, resource_key, actions_mask) \
             VALUES ($1, $2, $3, 'object', 'orders', $4)",
            &[Uuid::now_v7(), tenant, muting],
            Some(mask),
        )
        .await;
    }
    user
}

async fn steps_of(tx: &mut TenantTx, user: Uuid) -> [bool; 3] {
    let caps = tx.effective_capabilities(user).await.unwrap();
    STEPS.map(|s| caps.allows(ResourceType::Tool, s, Action::Execute))
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0095_lets_each_person_run_the_steps_they_could_run_before() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store
        .find_active_tenant("acme")
        .await
        .unwrap()
        .expect("acme");
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let tenant: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = 'acme'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let editor: &[i32] = &[READ | EDIT];
    let people = [
        ("edits", person(&mut tx, tenant, editor, None).await),
        ("reads", person(&mut tx, tenant, &[READ], None).await),
        (
            "edits from one set of two",
            person(&mut tx, tenant, &[READ, EDIT], None).await,
        ),
        (
            "edit muted",
            person(&mut tx, tenant, &[], Some((editor, Some(EDIT)))).await,
        ),
        (
            "delete muted",
            person(&mut tx, tenant, &[], Some((editor, Some(DELETE)))).await,
        ),
        (
            "edit muted in the group, direct set",
            person(&mut tx, tenant, editor, Some((editor, Some(EDIT)))).await,
        ),
        (
            "group without muting",
            person(&mut tx, tenant, &[], Some((editor, None))).await,
        ),
    ];
    let mut before = Vec::new();
    for (name, user) in people {
        let caps = tx.effective_capabilities(user).await.unwrap();
        assert_eq!(steps_of(&mut tx, user).await, [false; 3], "{name}");
        before.push(caps.allows(ResourceType::Object, "orders", Action::Edit));
    }
    assert_eq!(before, [true, false, true, false, true, true, true]);

    let mut rows = Vec::new();
    for _ in 0..2 {
        sqlx::raw_sql(backfill()).execute(&mut *tx).await.unwrap();
        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(tenant.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        let count: (i64, i64) = sqlx::query_as(
            "SELECT (SELECT count(*) FROM permission_set_grants), \
             (SELECT count(*) FROM muting_permission_set_grants)",
        )
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        rows.push(count);
    }
    assert_eq!(rows[0], rows[1], "the second run adds nothing");
    for ((name, user), edits) in people.into_iter().zip(before) {
        assert_eq!(steps_of(&mut tx, user).await, [edits; 3], "{name}");
        let caps = tx.effective_capabilities(user).await.unwrap();
        assert_eq!(
            caps.allows(ResourceType::Object, "orders", Action::Edit),
            edits,
            "{name}: editing is untouched"
        );
    }
    // Rolled back on drop.
}

/// «Administrador del sistema» receives them through the rule of 0084, edit or no edit.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0095_gives_the_steps_to_the_system_administrator() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    // The seeded set, without the step grants and without editing orders.
    let admin: Uuid =
        sqlx::query_scalar("SELECT id FROM permission_sets WHERE key = 'system_administrator'")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    sqlx::query(
        "DELETE FROM permission_set_grants WHERE permission_set_id = $1 \
         AND (resource_key = ANY ($2) OR resource_key = 'orders')",
    )
    .bind(admin)
    .bind(STEPS.to_vec())
    .execute(&mut *tx)
    .await
    .unwrap();
    let bare = insert_set(&mut tx, acme, &[]).await;
    sqlx::raw_sql(backfill()).execute(&mut *tx).await.unwrap();
    enter_tenant(&mut tx, acme).await;
    for (set, held) in [(admin, 3i64), (bare, 0)] {
        let found: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM permission_set_grants WHERE permission_set_id = $1 \
             AND resource_type = 'tool' AND resource_key = ANY ($2) AND actions_mask = 1024",
        )
        .bind(set)
        .bind(STEPS.to_vec())
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        assert_eq!(found, held);
    }
}

/// Creating an order through VantiOS is new (S28): the upgrade gives it to «Administrador del
/// sistema» and to nobody who creates or edits orders.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0095_gives_orders_through_vantios_to_the_system_administrator_alone() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let holders = "SELECT s.key FROM permission_sets s JOIN permission_set_grants g \
         ON g.permission_set_id = s.id WHERE g.resource_type = 'tool' \
         AND g.resource_key = 'vantios-orders-write' AND s.tenant_id = $1";
    sqlx::query(
        "DELETE FROM permission_set_grants WHERE resource_key = 'vantios-orders-write' \
         AND tenant_id = $1",
    )
    .bind(acme)
    .execute(&mut *tx)
    .await
    .unwrap();
    insert_set(&mut tx, acme, &[]).await;
    sqlx::raw_sql(backfill()).execute(&mut *tx).await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let found: Vec<String> = sqlx::query_scalar(holders)
        .bind(acme)
        .fetch_all(&mut *tx)
        .await
        .unwrap();
    assert_eq!(found, ["system_administrator"]);
}

/// Summarizing gets its own grant (S20): who could do it, reading the console, still can; the
/// two ready sets do not.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0095_gives_summarizing_to_who_reads_the_console_and_mutes_it_alike() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let reads = insert_set(&mut tx, acme, &[("tool", "chat-console-read", 1024)]).await;
    let sends = insert_set(&mut tx, acme, &[("tool", "chat-console-send", 1024)]).await;
    let ready: Vec<Uuid> = sqlx::query_scalar(
        r#"SELECT id FROM permission_sets
           WHERE "key" IN ('sellium_read_only', 'arconte_read_only')"#,
    )
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(ready.len(), 2);
    let mut mutings = Vec::new();
    for tool in ["chat-console-read", "chat-console-send"] {
        let (group, muting) = (Uuid::now_v7(), Uuid::now_v7());
        sqlx::query(
            r#"INSERT INTO permission_set_groups (id, tenant_id, "key", label)
               VALUES ($1, $2, 'g-' || replace($1::text, '-', ''), 'T')"#,
        )
        .bind(group)
        .bind(acme)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            r#"INSERT INTO muting_permission_sets
               (id, tenant_id, permission_set_group_id, "key", label)
               VALUES ($1, $2, $3, 'm-' || replace($1::text, '-', ''), 'T')"#,
        )
        .bind(muting)
        .bind(acme)
        .bind(group)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO muting_permission_set_grants (id, tenant_id, muting_permission_set_id, \
             resource_type, resource_key, actions_mask) VALUES ($1, $2, $3, 'tool', $4, 1024)",
        )
        .bind(Uuid::now_v7())
        .bind(acme)
        .bind(muting)
        .bind(tool)
        .execute(&mut *tx)
        .await
        .unwrap();
        mutings.push(muting);
    }
    for _ in 0..2 {
        sqlx::raw_sql(backfill()).execute(&mut *tx).await.unwrap();
        enter_tenant(&mut tx, acme).await;
        for (table, column, id, held) in [
            ("permission_set_grants", "permission_set_id", reads, 1i64),
            ("permission_set_grants", "permission_set_id", sends, 0),
            ("permission_set_grants", "permission_set_id", ready[0], 0),
            ("permission_set_grants", "permission_set_id", ready[1], 0),
            (
                "muting_permission_set_grants",
                "muting_permission_set_id",
                mutings[0],
                1,
            ),
            (
                "muting_permission_set_grants",
                "muting_permission_set_id",
                mutings[1],
                0,
            ),
        ] {
            let found: i64 = sqlx::query_scalar(&format!(
                "SELECT count(*) FROM {table} WHERE {column} = $1 AND resource_type = 'tool' \
                 AND resource_key = 'chat-console-summarize' AND actions_mask = 1024"
            ))
            .bind(id)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
            assert_eq!(found, held, "{table} {id}");
        }
    }
    let admin: i64 = sqlx::query_scalar(
        r#"SELECT count(*) FROM permission_set_grants g JOIN permission_sets s
             ON s.id = g.permission_set_id
           WHERE s."key" = 'system_administrator' AND g.resource_key = 'chat-console-summarize'"#,
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(admin, 1);
}
