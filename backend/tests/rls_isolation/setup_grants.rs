//! Migration 0082 (arconte-fls-followups T8, S9): every permission set that holds `setup:manage`
//! gets `tool.chat-folders`, `tool.bot-environment` and `tool.assistant-runtime` (execute), per
//! tenant under RLS, INSERT-only and once.

use super::vantios_grants::{enter_tenant, insert_set};
use super::*;

const TOOLS: [&str; 3] = ["chat-folders", "bot-environment", "assistant-runtime"];

fn backfill_sql() -> &'static str {
    include_str!("../../migrations/0082_setup_capability_grants.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0082")
}

async fn tools_of(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    set: Uuid,
) -> Vec<(String, i32, Uuid)> {
    enter_tenant(tx, tenant).await;
    sqlx::query_as(
        "SELECT resource_key, actions_mask, tenant_id FROM permission_set_grants \
         WHERE permission_set_id = $1 AND resource_type = 'tool' ORDER BY resource_key",
    )
    .bind(set)
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

fn all_three(tenant: Uuid) -> Vec<(String, i32, Uuid)> {
    let mut want: Vec<_> = TOOLS
        .iter()
        .map(|k| (k.to_string(), 1024, tenant))
        .collect();
    want.sort();
    want
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0082_gives_the_three_setup_grants_to_setup_managers_of_each_tenant_once() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let globex = tenant_id(&pool, "globex").await;
    let mut tx = pool.begin().await.unwrap();

    enter_tenant(&mut tx, acme).await;
    let admin = insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await;
    let reader = insert_set(&mut tx, acme, &[("tool", "chat-console-read", 1024)]).await;
    // Already holds one of them: it is kept as is (no duplicate row), the rest is added.
    let partial = insert_set(
        &mut tx,
        acme,
        &[("setup", "setup", 512), ("tool", "chat-folders", 1024)],
    )
    .await;
    enter_tenant(&mut tx, globex).await;
    let other_admin = insert_set(&mut tx, globex, &[("setup", "setup", 512)]).await;
    let other_reader = insert_set(&mut tx, globex, &[("object", "orders", 1)]).await;

    for round in 0..2 {
        sqlx::raw_sql(backfill_sql())
            .execute(&mut *tx)
            .await
            .unwrap();
        assert_eq!(
            tools_of(&mut tx, acme, admin).await,
            all_three(acme),
            "round {round}"
        );
        assert!(
            tools_of(&mut tx, acme, reader)
                .await
                .iter()
                .all(|(k, _, _)| k == "chat-console-read"),
            "round {round}: only setup managers get them"
        );
        assert_eq!(
            tools_of(&mut tx, acme, partial).await,
            all_three(acme),
            "round {round}: an existing grant is kept, the rest is added"
        );
        assert_eq!(
            tools_of(&mut tx, globex, other_admin).await,
            all_three(globex),
            "round {round}: each tenant's own set, under its own tenant id"
        );
        assert!(
            tools_of(&mut tx, globex, other_reader).await.is_empty(),
            "round {round}"
        );
    }
    // Rolled back on drop.
}
