//! The chat console grant seed (S5): a permission set that lets its holders send also gets the
//! transfer tool (assigning used to be part of send), once, never for a set without
//! send. Real Postgres as the app role; everything rolls back on drop.

use super::*;
use vantegrate_core_types::chat::{TOOL_SEND, TOOL_TRANSFER};
use vantegrate_core_types::grants::{Action, ActionMask};

fn execute() -> i32 {
    ActionMask::of(&[Action::Execute]).to_db()
}

async fn set_with(tx: &mut vantegrate_core_store::TenantTx, tenant: Uuid, tools: &[&str]) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'T')")
        .bind(id)
        .bind(tenant)
        .bind(format!("s-{}", id.simple()))
        .execute(&mut **tx)
        .await
        .unwrap();
    for tool in tools {
        sqlx::query(
            "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
             VALUES ($1, $2, $3, 'tool', $4, $5)",
        )
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(id)
        .bind(*tool)
        .bind(execute())
        .execute(&mut **tx)
        .await
        .unwrap();
    }
    id
}

async fn transfer_rows(tx: &mut vantegrate_core_store::TenantTx, set: Uuid) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM permission_set_grants WHERE permission_set_id = $1 \
         AND resource_type = 'tool' AND resource_key = $2 AND actions_mask = $3",
    )
    .bind(set)
    .bind(TOOL_TRANSFER)
    .bind(execute())
    .fetch_one(&mut **tx)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_seed_gives_transfer_to_sets_that_send_once_and_only_those() {
    let store = Store::connect(&url(), 1).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let sender = set_with(&mut tx, acme.id(), &[TOOL_SEND]).await;
    let reader = set_with(&mut tx, acme.id(), &["chat-console-read"]).await;
    assert_eq!(transfer_rows(&mut tx, sender).await, 0);
    tx.seed_chat_console_grants().await.unwrap();
    tx.seed_chat_console_grants().await.unwrap();
    assert_eq!(transfer_rows(&mut tx, sender).await, 1, "once, idempotent");
    assert_eq!(
        transfer_rows(&mut tx, reader).await,
        0,
        "no send, no transfer"
    );
    // Rolled back on drop.
}

/// The data part of migration 0035 (everything after its `-- @backfill` marker; the helper above
/// the marker needs the migrator role, the app role only inserts).
fn backfill_sql() -> &'static str {
    let file = include_str!("../../migrations/0035_chat_console_transfer_grant.sql");
    file.split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0035")
}

async fn in_tenant(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>, tenant: Uuid) {
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut **tx)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0035_gives_transfer_to_senders_and_read_to_console_tab_holders_once() {
    let pool = pool(1).await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = pool.begin().await.unwrap();
    in_tenant(&mut tx, acme).await;
    let ids = {
        let mut ids = Vec::new();
        for grants in [
            vec![("tool", TOOL_SEND, 1024)],
            vec![("tool", "chat-console-read", 1024)],
            vec![("setup", "setup", 512)],
            vec![("tab", "sellium.chat-console", 128)],
            vec![("tab", "sellium.orders", 128)],
        ] {
            let id = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'T')",
            )
            .bind(id)
            .bind(acme)
            .bind(format!("m-{}", id.simple()))
            .execute(&mut *tx)
            .await
            .unwrap();
            for (kind, key, mask) in grants {
                sqlx::query(
                    "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
                     VALUES ($1, $2, $3, $4, $5, $6)",
                )
                .bind(Uuid::now_v7())
                .bind(acme)
                .bind(id)
                .bind(kind)
                .bind(key)
                .bind(mask)
                .execute(&mut *tx)
                .await
                .unwrap();
            }
            ids.push(id);
        }
        ids
    };
    for round in 0..2 {
        sqlx::raw_sql(backfill_sql())
            .execute(&mut *tx)
            .await
            .unwrap();
        in_tenant(&mut tx, acme).await;
        let mut counts = Vec::new();
        for set in &ids {
            let n: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM permission_set_grants WHERE permission_set_id = $1 \
                 AND resource_type = 'tool' AND resource_key = 'chat-console-transfer' AND actions_mask = 1024",
            )
            .bind(set)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
            counts.push(n);
        }
        assert_eq!(
            counts,
            [1, 0, 1, 0, 0],
            "round {round}: sender and setup manager get transfer, the others not"
        );
        let mut reads = Vec::new();
        for set in &ids {
            let n: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM permission_set_grants WHERE permission_set_id = $1 \
                 AND resource_type = 'tool' AND resource_key = 'chat-console-read' AND actions_mask = 1024",
            )
            .bind(set)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
            reads.push(n);
        }
        // Only the set with the console tab grant gets read (the reader set already held it: 1).
        assert_eq!(
            reads,
            [0, 1, 0, 1, 0],
            "round {round}: read follows the console tab grant"
        );
    }

    // The new row keeps its tenant and its id is a UUIDv7 of now.
    let (tenant, id): (Uuid, Uuid) = sqlx::query_as(
        "SELECT tenant_id, id FROM permission_set_grants WHERE permission_set_id = $1 AND resource_key = 'chat-console-transfer'",
    )
    .bind(ids[0])
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(tenant, acme);
    assert_ne!(tenant, globex);
    assert_eq!(id.get_version_num(), 7);
    let b = id.as_bytes();
    assert_eq!(b[8] >> 6, 0b10, "RFC 9562 variant");
    let ms = b[..6].iter().fold(0u64, |a, x| (a << 8) | u64::from(*x));
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    assert!(now.abs_diff(ms) < 60_000, "timestamp {ms} vs now {now}");
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_sql_uuid_v7_helper_makes_distinct_ordered_v7_ids() {
    let pool = pool(1).await;
    let ids: Vec<Uuid> =
        sqlx::query_scalar("SELECT public.gen_uuid_v7() FROM generate_series(1, 50)")
            .fetch_all(&pool)
            .await
            .unwrap();
    let mut unique = ids.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), 50);
    assert!(
        ids.iter()
            .all(|i| i.get_version_num() == 7 && i.as_bytes()[8] >> 6 == 0b10)
    );
}
