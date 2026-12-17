//! The VantiOS tool grants (T7, S4, S26): the seed gives the four tools and `tool.vantios-models:execute`
//! to sets that manage setup, migration 0053 gives that last one to existing sets (like any other
//! grant: only INSERTs, idempotent, setup managers only), and migration 0047 gives existing licensed tenants the same, to setup managers only (L18) — only
//! INSERTs, idempotent, never to a console reader or an unlicensed tenant. Real Postgres as the app
//! role; everything rolls back on drop.

use super::*;
use vantegrate_core_types::vantios::{
    TOOL_ARCONTE_READ, TOOL_CONSOLE_READ, TOOL_CONVERSATIONS, TOOL_KNOWLEDGE, TOOL_MODELS,
    TOOL_RECORDS_READ, TOOL_SELLIUM_READ, TOOL_USERS_READ, TOOL_VISUAL_STATS, VANTIOS_TOOLS,
};

/// The four read grants of migration 0060 (S6).
const READ_GRANTS: [&str; 4] = [
    TOOL_ARCONTE_READ,
    TOOL_CONSOLE_READ,
    TOOL_RECORDS_READ,
    TOOL_SELLIUM_READ,
];

pub(super) async fn insert_set(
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

/// The four tools of migration 0047 (the models grant came later, with 0053, and the
/// conversations one with 0055, the knowledge one with 0059, the read ones with 0060).
fn all_four() -> Vec<String> {
    let mut all: Vec<String> = VANTIOS_TOOLS
        .iter()
        .filter(|t| {
            **t != TOOL_MODELS
                && **t != TOOL_CONVERSATIONS
                && **t != TOOL_KNOWLEDGE
                && **t != TOOL_VISUAL_STATS
                && **t != TOOL_USERS_READ
                && !READ_GRANTS.contains(t)
        })
        .map(|t| (*t).to_string())
        .collect();
    all.sort();
    all
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_seed_gives_the_vantios_tools_models_and_conversations_grants_to_setup_managers_once_and_to_nobody_else()
 {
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
    tx.seed_credential_grants().await.unwrap();
    tx.seed_credential_grants().await.unwrap();
    let count = |set: Uuid| {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM permission_set_grants WHERE permission_set_id = $1 \
             AND resource_key LIKE 'vantios%'",
        )
        .bind(set)
    };
    assert_eq!(
        count(id).fetch_one(&mut *tx).await.unwrap(),
        i64::try_from(VANTIOS_TOOLS.len()).unwrap()
    );
    let reads: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM permission_set_grants WHERE permission_set_id = $1 \
         AND resource_type = 'tool' AND resource_key = ANY($2) AND actions_mask = 1024",
    )
    .bind(id)
    .bind(READ_GRANTS.map(String::from).to_vec())
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        reads, 4,
        "setup managers get the four read grants from the seed"
    );
    let conversations: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM permission_set_grants WHERE permission_set_id = $1 \
         AND resource_type = 'tool' AND resource_key = 'vantios-conversations' AND actions_mask = 1024",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        conversations, 1,
        "setup managers get the conversations grant from the seed"
    );
    let provider_key: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM permission_set_grants WHERE permission_set_id = $1 \
         AND resource_type = 'tool' AND resource_key = 'external-credentials' AND actions_mask = 1024",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        provider_key, 1,
        "setup managers get the provider key grant from the seed"
    );
    assert_eq!(count(plain).fetch_one(&mut *tx).await.unwrap(), 0);
    // Rolled back on drop.
}

fn backfill_sql() -> &'static str {
    include_str!("../../migrations/0047_vantios_grants.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0047")
}

async fn run_backfill(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>, tenant: Uuid) {
    sqlx::raw_sql(backfill_sql())
        .execute(&mut **tx)
        .await
        .unwrap();
    // The migration clears the tenant context at the end; restore it to read back.
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut **tx)
        .await
        .unwrap();
}

pub(super) async fn enter_tenant(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
) {
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut **tx)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0047_grants_only_setup_sets_in_a_licensed_tenant_all_four_once() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let admin = insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await;
    let reader = insert_set(&mut tx, acme, &[("tool", "chat-console-read", 1024)]).await;
    let tab_only = insert_set(&mut tx, acme, &[("tab", "sellium.orders", 128)]).await;
    let holder = insert_set(&mut tx, acme, &[("tool", "vantios", 1024)]).await;
    let licensed: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'vantios'",
    )
    .bind(acme)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(licensed, 1, "acme must hold the vantios licence");
    let mut snapshots = Vec::new();
    for round in 0..2 {
        run_backfill(&mut tx, acme).await;
        assert_eq!(
            vantios_tools_of(&mut tx, admin).await,
            all_four(),
            "round {round}"
        );
        assert!(
            vantios_tools_of(&mut tx, reader).await.is_empty(),
            "round {round}: reading the console never brings the assistant"
        );
        assert!(
            vantios_tools_of(&mut tx, tab_only).await.is_empty(),
            "round {round}: a tab grant alone never brings it"
        );
        assert_eq!(vantios_tools_of(&mut tx, holder).await, ["vantios"]);
        let total: i64 =
            sqlx::query_scalar("SELECT count(*) FROM permission_set_grants WHERE tenant_id = $1")
                .bind(acme)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        snapshots.push(total);
    }
    assert_eq!(snapshots[0], snapshots[1], "the second run changes nothing");
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (migrated + seeded)"]
async fn migration_0047_gives_nothing_to_an_admin_set_in_a_tenant_without_the_licence() {
    let acme = tenant_id(&pool(1).await, "acme").await;
    let pool = migrator_pool(1).await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    // The app role cannot delete licences; the migrator (table owner) can, inside this transaction.
    let removed =
        sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'vantios'")
            .bind(acme)
            .execute(&mut *tx)
            .await
            .unwrap()
            .rows_affected();
    assert_eq!(removed, 1, "acme held the vantios licence and lost it");
    let admin = insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await;
    let reader = insert_set(&mut tx, acme, &[("tool", "chat-console-read", 1024)]).await;
    for round in 0..2 {
        run_backfill(&mut tx, acme).await;
        assert!(
            vantios_tools_of(&mut tx, admin).await.is_empty(),
            "round {round}: no licence, no grants"
        );
        assert!(vantios_tools_of(&mut tx, reader).await.is_empty());
    }
    // Rolled back on drop (including the licence removal).
}

fn models_backfill_sql() -> &'static str {
    include_str!("../../migrations/0053_vantios_models_grant.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0053")
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0053_gives_the_models_grant_to_setup_managers_only_once() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let admin = insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await;
    let reader = insert_set(&mut tx, acme, &[("tool", "chat-console-read", 1024)]).await;
    let holder = insert_set(
        &mut tx,
        acme,
        &[("setup", "setup", 512), ("tool", "vantios-models", 1024)],
    )
    .await;
    let mut snapshots = Vec::new();
    for round in 0..2 {
        sqlx::raw_sql(models_backfill_sql())
            .execute(&mut *tx)
            .await
            .unwrap();
        enter_tenant(&mut tx, acme).await;
        assert_eq!(
            vantios_tools_of(&mut tx, admin).await,
            ["vantios-models"],
            "round {round}"
        );
        assert_eq!(vantios_tools_of(&mut tx, holder).await, ["vantios-models"]);
        assert!(
            vantios_tools_of(&mut tx, reader).await.is_empty(),
            "round {round}: only setup managers get it"
        );
        let total: i64 =
            sqlx::query_scalar("SELECT count(*) FROM permission_set_grants WHERE tenant_id = $1")
                .bind(acme)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        snapshots.push(total);
    }
    assert_eq!(snapshots[0], snapshots[1], "the second run changes nothing");
    // No trigger or function of the old platform-only guard remains.
    let leftovers: i64 = sqlx::query_scalar(
        "SELECT (SELECT count(*) FROM pg_trigger WHERE tgname = 'platform_only_grant_guard') \
              + (SELECT count(*) FROM pg_proc WHERE proname = 'platform_only_grant_guard')",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(leftovers, 0);
    // Rolled back on drop.
}

fn conversations_backfill_sql() -> &'static str {
    include_str!("../../migrations/0055_vantios_conversations.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0055")
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0055_gives_the_conversations_grant_to_setup_managers_only_once() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let admin = insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await;
    let reader = insert_set(&mut tx, acme, &[("tool", "chat-console-read", 1024)]).await;
    let chat_user = insert_set(&mut tx, acme, &[("tool", "vantios", 1024)]).await;
    let holder = insert_set(
        &mut tx,
        acme,
        &[
            ("setup", "setup", 512),
            ("tool", "vantios-conversations", 1024),
        ],
    )
    .await;
    let mut snapshots = Vec::new();
    for round in 0..2 {
        sqlx::raw_sql(conversations_backfill_sql())
            .execute(&mut *tx)
            .await
            .unwrap();
        enter_tenant(&mut tx, acme).await;
        assert_eq!(
            vantios_tools_of(&mut tx, admin).await,
            ["vantios-conversations"],
            "round {round}"
        );
        assert_eq!(
            vantios_tools_of(&mut tx, holder).await,
            ["vantios-conversations"]
        );
        assert!(
            vantios_tools_of(&mut tx, reader).await.is_empty(),
            "round {round}: only setup managers get it"
        );
        assert_eq!(
            vantios_tools_of(&mut tx, chat_user).await,
            ["vantios"],
            "round {round}: using the chat never brings the right to read other people's chats"
        );
        let total: i64 =
            sqlx::query_scalar("SELECT count(*) FROM permission_set_grants WHERE tenant_id = $1")
                .bind(acme)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        snapshots.push(total);
    }
    assert_eq!(snapshots[0], snapshots[1], "the second run changes nothing");
    // Rolled back on drop.
}

fn knowledge_backfill_sql() -> &'static str {
    include_str!("../../migrations/0059_vantios_knowledge.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0059")
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0059_gives_the_knowledge_grant_to_every_set_that_can_use_vantios_once() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let chat_user = insert_set(&mut tx, acme, &[("tool", "vantios", 1024)]).await;
    let admin_only = insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await;
    let reader = insert_set(&mut tx, acme, &[("tool", "chat-console-read", 1024)]).await;
    let holder = insert_set(
        &mut tx,
        acme,
        &[
            ("tool", "vantios", 1024),
            ("tool", "vantios-knowledge", 1024),
        ],
    )
    .await;
    let mut snapshots = Vec::new();
    for round in 0..2 {
        sqlx::raw_sql(knowledge_backfill_sql())
            .execute(&mut *tx)
            .await
            .unwrap();
        enter_tenant(&mut tx, acme).await;
        let expected = ["vantios", "vantios-knowledge"];
        assert_eq!(
            vantios_tools_of(&mut tx, chat_user).await,
            expected,
            "round {round}"
        );
        assert_eq!(vantios_tools_of(&mut tx, holder).await, expected);
        assert!(
            vantios_tools_of(&mut tx, admin_only).await.is_empty(),
            "round {round}: setup:manage alone does not hold vantios"
        );
        assert!(vantios_tools_of(&mut tx, reader).await.is_empty());
        let total: i64 =
            sqlx::query_scalar("SELECT count(*) FROM permission_set_grants WHERE tenant_id = $1")
                .bind(acme)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        snapshots.push(total);
    }
    assert_eq!(snapshots[0], snapshots[1], "the second run changes nothing");
    // Rolled back on drop.
}

fn read_grants_backfill_sql() -> &'static str {
    include_str!("../../migrations/0060_vantios_read_grants.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0060")
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0060_gives_the_four_read_grants_to_every_set_that_can_use_vantios_once() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let chat_user = insert_set(&mut tx, acme, &[("tool", "vantios", 1024)]).await;
    let admin_only = insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await;
    let reader = insert_set(&mut tx, acme, &[("tool", "chat-console-read", 1024)]).await;
    // Holds one of the four already: it gets the other three, the existing one is kept.
    let partial = insert_set(
        &mut tx,
        acme,
        &[
            ("tool", "vantios", 1024),
            ("tool", "vantios-arconte-read", 1024),
        ],
    )
    .await;
    let mut expected: Vec<&str> = vec!["vantios"];
    expected.extend(READ_GRANTS);
    expected.sort_unstable();
    let mut snapshots = Vec::new();
    for round in 0..2 {
        sqlx::raw_sql(read_grants_backfill_sql())
            .execute(&mut *tx)
            .await
            .unwrap();
        enter_tenant(&mut tx, acme).await;
        assert_eq!(
            vantios_tools_of(&mut tx, chat_user).await,
            expected,
            "round {round}"
        );
        assert_eq!(
            vantios_tools_of(&mut tx, partial).await,
            expected,
            "round {round}"
        );
        assert!(
            vantios_tools_of(&mut tx, admin_only).await.is_empty(),
            "round {round}: setup:manage alone does not hold vantios"
        );
        assert!(vantios_tools_of(&mut tx, reader).await.is_empty());
        let total: i64 =
            sqlx::query_scalar("SELECT count(*) FROM permission_set_grants WHERE tenant_id = $1")
                .bind(acme)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        snapshots.push(total);
    }
    assert_eq!(snapshots[0], snapshots[1], "the second run changes nothing");
    // Rolled back on drop.
}

fn provider_key_backfill_sql() -> &'static str {
    include_str!("../../migrations/0069_external_credentials.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0069")
}

/// The external credentials grant of a set (not `vantios%`: the credentials belong to the tenant).
async fn ai_tools_of(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    set: Uuid,
) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT resource_key FROM permission_set_grants WHERE permission_set_id = $1 \
         AND resource_type = 'tool' AND resource_key LIKE 'external-%' AND actions_mask = 1024 \
         ORDER BY resource_key",
    )
    .bind(set)
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0069_gives_the_provider_key_grant_to_setup_managers_only_once() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let admin = insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await;
    let reader = insert_set(&mut tx, acme, &[("tool", "chat-console-read", 1024)]).await;
    let chat_user = insert_set(&mut tx, acme, &[("tool", "vantios", 1024)]).await;
    let models_only = insert_set(&mut tx, acme, &[("tool", "vantios-models", 1024)]).await;
    let holder = insert_set(
        &mut tx,
        acme,
        &[
            ("setup", "setup", 512),
            ("tool", "external-credentials", 1024),
        ],
    )
    .await;
    let mut snapshots = Vec::new();
    for round in 0..2 {
        sqlx::raw_sql(provider_key_backfill_sql())
            .execute(&mut *tx)
            .await
            .unwrap();
        enter_tenant(&mut tx, acme).await;
        assert_eq!(
            ai_tools_of(&mut tx, admin).await,
            ["external-credentials"],
            "round {round}"
        );
        assert_eq!(ai_tools_of(&mut tx, holder).await, ["external-credentials"]);
        assert!(
            ai_tools_of(&mut tx, reader).await.is_empty(),
            "round {round}: only setup managers get it"
        );
        assert_eq!(vantios_tools_of(&mut tx, chat_user).await, ["vantios"]);
        assert_eq!(
            vantios_tools_of(&mut tx, models_only).await,
            ["vantios-models"],
            "round {round}: choosing models never brings the right to set the key"
        );
        let total: i64 =
            sqlx::query_scalar("SELECT count(*) FROM permission_set_grants WHERE tenant_id = $1")
                .bind(acme)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        snapshots.push(total);
    }
    assert_eq!(snapshots[0], snapshots[1], "the second run changes nothing");
    // Rolled back on drop.
}
