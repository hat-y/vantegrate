//! Row-level-security isolation (ADR-0001 D4, doc 03). Connects as the app role
//! (`RLS_DATABASE_URL`, NON-superuser) to a database migrated and seeded with tenants `acme` and
//! `globex`, each with a user of the SAME email.
//!
//! Run: `scripts/contracts/run-rust.sh` (creates the database) or
//! `RLS_DATABASE_URL=... cargo test -p vantegrate-integration-tests --test rls_isolation -- --ignored`

mod ai_app_caps;
mod arconte;
mod arconte_readings;
mod arconte_void;
mod assistant_runtime;
mod audit_order;
mod channel_integrations;
mod channel_sites;
mod chat;
mod chat_assign;
mod chat_console_grants;
mod chat_store;
mod definitions;
mod email_mailboxes;
mod external_credentials;
mod field_index;
mod jobs;
mod lab_cases;
mod lab_instructions;
mod lab_publications;
mod lab_reviews;
mod lab_spend;
mod lab_tests;
mod login_as;
mod modules;
mod navigation;
mod order_steps;
mod orders;
mod orders_store;
mod password_tokens;
mod permission_sets_managed;
mod product_media;
mod ready_sets;
mod records;
mod sellium_imports;
mod session_generation;
mod settings;
mod setup_audit;
mod setup_grants;
mod sharing;
mod standard_fields;
mod stored_objects;
mod system_admin;
mod tab_in_menu;
mod user_sessions;
mod vantios;
mod vantios_actions;
mod vantios_app_models;
mod vantios_attachments;
mod vantios_conversations;
mod vantios_grants;
mod vantios_knowledge;
mod vantios_retention;
mod views;

use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Row};
use uuid::Uuid;
use vantegrate_core_auth::REFRESH_TTL_SECS;
use vantegrate_core_store::Store;

fn url() -> String {
    std::env::var("RLS_DATABASE_URL").expect("RLS_DATABASE_URL is required")
}

async fn pool(max: u32) -> PgPool {
    PgPoolOptions::new()
        .max_connections(max)
        .connect(&url())
        .await
        .expect("connect as app role")
}

async fn tenant_id(pool: &PgPool, slug: &str) -> Uuid {
    sqlx::query("SELECT id FROM tenants WHERE slug = $1")
        .bind(slug)
        .fetch_one(pool)
        .await
        .unwrap_or_else(|e| panic!("tenant {slug} must be seeded: {e}"))
        .get("id")
}

/// Opens a transaction with `app.tenant_id` set exactly like the store does.
async fn tx_as(pool: &PgPool, tenant: Uuid) -> sqlx::Transaction<'static, sqlx::Postgres> {
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    tx
}

fn sqlstate(e: &sqlx::Error) -> Option<String> {
    e.as_database_error()
        .and_then(|d| d.code())
        .map(|c| c.into_owned())
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn connection_is_not_a_superuser_and_cannot_bypass_rls() {
    let pool = pool(1).await;
    let row =
        sqlx::query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(
        !row.get::<bool, _>("rolsuper"),
        "connected as a superuser: RLS tests prove nothing"
    );
    assert!(
        !row.get::<bool, _>("rolbypassrls"),
        "role has BYPASSRLS: RLS tests prove nothing"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn tenant_sees_only_its_own_users() {
    let pool = pool(2).await;
    let (a, b) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;

    let other: i64 = sqlx::query("SELECT count(*) AS n FROM users WHERE tenant_id = $1")
        .bind(b)
        .fetch_one(&mut *tx)
        .await
        .unwrap()
        .get("n");
    assert_eq!(other, 0, "tenant A must see 0 rows of tenant B");

    let visible: Vec<Uuid> = sqlx::query("SELECT DISTINCT tenant_id FROM users")
        .fetch_all(&mut *tx)
        .await
        .unwrap()
        .iter()
        .map(|r| r.get("tenant_id"))
        .collect();
    assert_eq!(
        visible,
        vec![a],
        "tenant A sees its own users and nothing else"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn insert_for_another_tenant_is_rejected() {
    let pool = pool(2).await;
    let (a, b) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let err = sqlx::query(
        "INSERT INTO users (id, tenant_id, email, password_hash, display_name) \
         VALUES ($1, $2, 'intruder@example.test', 'x', 'Intruder')",
    )
    .bind(Uuid::now_v7())
    .bind(b)
    .execute(&mut *tx)
    .await
    .expect_err("insert with tenant B's id under tenant A must fail");
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("42501"),
        "RLS violation: {err}"
    );
    drop(tx);

    let n: i64 =
        sqlx::query("SELECT count(*) AS n FROM users WHERE email = 'intruder@example.test'")
            .fetch_one(&mut *tx_as(&pool, b).await)
            .await
            .unwrap()
            .get("n");
    assert_eq!(n, 0, "rejected insert leaves no row");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn update_and_delete_cannot_touch_another_tenant() {
    let pool = pool(2).await;
    let (a, b) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let upd = sqlx::query("UPDATE users SET display_name = 'pwned' WHERE tenant_id = $1")
        .bind(b)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(upd.rows_affected(), 0);
    let del = sqlx::query("DELETE FROM users WHERE tenant_id = $1")
        .bind(b)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(del.rows_affected(), 0);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn query_without_tenant_setting_returns_no_rows() {
    let pool = pool(1).await;
    let n: i64 = sqlx::query("SELECT count(*) AS n FROM users")
        .fetch_one(&pool)
        .await
        .unwrap()
        .get("n");
    assert_eq!(n, 0, "no app.tenant_id => no visible rows");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn same_email_exists_in_both_tenants_but_not_twice_in_one() {
    let pool = pool(2).await;
    let (a, b) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut emails = Vec::new();
    for t in [a, b] {
        let mut tx = tx_as(&pool, t).await;
        let rows = sqlx::query("SELECT email FROM users")
            .fetch_all(&mut *tx)
            .await
            .unwrap();
        // Two fixture users per tenant (admin + a non-admin agent, T9a).
        let mut got: Vec<String> = rows.iter().map(|r| r.get("email")).collect();
        got.sort();
        assert_eq!(got.len(), 2, "two seeded users per tenant");
        emails.push(got);
    }
    assert_eq!(
        emails[0], emails[1],
        "the same emails are used in both tenants"
    );
    assert_eq!(emails[0], ["admin@example.test", "agent@example.test"]);
    let first = emails[0][0].clone();

    // Unique per tenant on the canonical email (T21).
    let mut tx = tx_as(&pool, a).await;
    let err = sqlx::query(
        "INSERT INTO users (id, tenant_id, email, password_hash, display_name) \
         VALUES ($1, $2, $3, 'x', 'Dup')",
    )
    .bind(Uuid::now_v7())
    .bind(a)
    .bind(&first)
    .execute(&mut *tx)
    .await
    .expect_err("duplicate email within a tenant must fail");
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23505"),
        "unique violation: {err}"
    );

    // The database itself refuses a non-canonical email (upper case, non-ASCII, padding).
    for bad in [
        first.to_uppercase(),
        "adm\u{0130}n@x.test".into(),
        format!(" {first} "),
    ] {
        let mut tx = tx_as(&pool, a).await;
        let err = sqlx::query(
            "INSERT INTO users (id, tenant_id, email, password_hash, display_name) \
             VALUES ($1, $2, $3, 'x', 'Bad')",
        )
        .bind(Uuid::now_v7())
        .bind(a)
        .bind(&bad)
        .execute(&mut *tx)
        .await
        .expect_err("non-canonical email must fail");
        assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{bad:?}: {err}");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn store_begin_tenant_scopes_rows_and_does_not_leak_through_the_pool() {
    // One connection: the same session is reused after the tenant transaction ends.
    let raw = pool(1).await;
    let a = tenant_id(&raw, "acme").await;
    drop(raw);
    let store = Store::connect(&url(), 1).await.unwrap();
    // The only way to obtain a TenantContext is tenant resolution (private fields).
    let ctx = store
        .find_active_tenant("acme")
        .await
        .unwrap()
        .expect("acme is seeded and active");
    assert_eq!(ctx.id(), a);

    let mut tx = store.begin_tenant(&ctx).await.unwrap();
    let rows = sqlx::query("SELECT tenant_id FROM users")
        .fetch_all(&mut *tx)
        .await
        .unwrap();
    assert!(!rows.is_empty() && rows.iter().all(|r| r.get::<Uuid, _>("tenant_id") == a));
    tx.commit().await.unwrap();

    let leaked = sqlx::query("SELECT current_setting('app.tenant_id', true) AS v")
        .fetch_one(
            &PgPoolOptions::new()
                .max_connections(1)
                .connect(&url())
                .await
                .unwrap(),
        )
        .await
        .unwrap()
        .get::<Option<String>, _>("v");
    assert!(
        matches!(leaked.as_deref(), None | Some("")),
        "tenant id leaked: {leaked:?}"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn app_role_cannot_create_temp_tables() {
    // A temp table named like a real one would shadow it for the rest of the session
    // (pg_temp is searched first), turning any SQL injection into a tenant-bypass tool.
    let pool = pool(1).await;
    let err = sqlx::query("CREATE TEMP TABLE users (id uuid)")
        .execute(&pool)
        .await
        .expect_err("the app role must not be able to create temp tables");
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("42501"),
        "insufficient privilege: {err}"
    );
    let has: bool =
        sqlx::query("SELECT has_database_privilege(current_user, current_database(), 'TEMP') AS p")
            .fetch_one(&pool)
            .await
            .unwrap()
            .get("p");
    assert!(
        !has,
        "TEMP must be revoked (from PUBLIC too, which the app role inherits)"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn app_role_search_path_is_pinned() {
    let pool = pool(1).await;
    let path: String = sqlx::query("SHOW search_path")
        .fetch_one(&pool)
        .await
        .unwrap()
        .get(0);
    assert_eq!(
        path, "public",
        "search_path must not be inherited from the cluster default"
    );
}

// ---- refresh_tokens (migration 0004): same permissive-base + restrictive-guard pair as users.
// Every test works inside a transaction it never commits, so the seeded database is unchanged.

// token_hash must look like a sha256 hex digest (CHECK constraint).
const HASH_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HASH_X: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const HASH_Y: &str = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
const HASH_DUP: &str = "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";

async fn user_of(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>) -> Uuid {
    sqlx::query("SELECT id FROM users WHERE lower(email) = 'admin@example.test'")
        .fetch_one(&mut **tx)
        .await
        .unwrap()
        .get("id")
}

async fn insert_refresh(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    user: Uuid,
    hash: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO refresh_tokens (id, tenant_id, user_id, family_id, token_hash, expires_at) \
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(user)
    .bind(Uuid::now_v7())
    .bind(hash)
    .bind(REFRESH_TTL_SECS as f64)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

async fn count_refresh(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>, hash: &str) -> i64 {
    sqlx::query("SELECT count(*) AS n FROM refresh_tokens WHERE token_hash = $1")
        .bind(hash)
        .fetch_one(&mut **tx)
        .await
        .unwrap()
        .get("n")
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn refresh_tokens_are_invisible_to_other_tenants_and_without_context() {
    let pool = pool(2).await;
    let (a, b) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let user = user_of(&mut tx).await;
    insert_refresh(&mut tx, a, user, HASH_A).await.unwrap();
    assert_eq!(
        count_refresh(&mut tx, HASH_A).await,
        1,
        "owner tenant sees it"
    );

    // Same transaction, switch the tenant setting: the row disappears.
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(b.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(
        count_refresh(&mut tx, HASH_A).await,
        0,
        "other tenant sees nothing"
    );
    let touched = sqlx::query("UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1")
        .bind(HASH_A)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(touched, 0, "other tenant cannot revoke it");

    sqlx::query("SELECT set_config('app.tenant_id', '', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(
        count_refresh(&mut tx, HASH_A).await,
        0,
        "no tenant context, no rows"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn refresh_token_insert_for_another_tenant_or_with_a_foreign_user_is_rejected() {
    let pool = pool(2).await;
    let (a, b) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let user = user_of(&mut tx).await;
    let err = insert_refresh(&mut tx, b, user, HASH_X)
        .await
        .expect_err("tenant_id of another tenant must be refused");
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("42501"),
        "RLS violation: {err}"
    );
    drop(tx);

    // The user belongs to acme: a row for (globex, acme's user) violates the composite FK even
    // when written under globex's own context.
    let mut tx = tx_as(&pool, a).await;
    let acme_user = user_of(&mut tx).await;
    drop(tx);
    let mut tx = tx_as(&pool, b).await;
    let err = insert_refresh(&mut tx, b, acme_user, HASH_Y)
        .await
        .expect_err("a user of another tenant must be refused");
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23503"),
        "FK violation: {err}"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn refresh_tokens_force_rls_with_the_users_policy_pair_and_hash_is_unique() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'refresh_tokens'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("relrowsecurity") && row.get::<bool, _>("relforcerowsecurity"));
    let policies: Vec<(String, bool)> = sqlx::query(
        "SELECT policyname, permissive = 'PERMISSIVE' AS permissive FROM pg_policies \
         WHERE tablename = 'refresh_tokens' ORDER BY policyname",
    )
    .fetch_all(&pool)
    .await
    .unwrap()
    .iter()
    .map(|r| (r.get("policyname"), r.get("permissive")))
    .collect();
    assert_eq!(
        policies,
        vec![
            ("allow_all".to_string(), true),
            ("tenant_isolation".to_string(), false)
        ]
    );

    let a = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, a).await;
    let user = user_of(&mut tx).await;
    insert_refresh(&mut tx, a, user, HASH_DUP).await.unwrap();
    let err = insert_refresh(&mut tx, a, user, HASH_DUP)
        .await
        .expect_err("token_hash is unique");
    assert_eq!(sqlstate(&err).as_deref(), Some("23505"), "{err}");
}

// ---- DB role split (S19, migration + bootstrap.sql): the app role is DML-only, the migrator owns
// the schema. Needs RLS_MIGRATOR_DATABASE_URL (vantegrate_migrator, same database) for the
// migrator checks.

fn migrator_url() -> String {
    std::env::var("RLS_MIGRATOR_DATABASE_URL").expect("RLS_MIGRATOR_DATABASE_URL is required")
}

async fn migrator_pool(max: u32) -> PgPool {
    PgPoolOptions::new()
        .max_connections(max)
        .connect(&migrator_url())
        .await
        .expect("connect as migrator role")
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn app_role_attributes_are_exactly_as_specified() {
    let pool = pool(1).await;
    let r = sqlx::query(
        "SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, \
                rolinherit, rolreplication FROM pg_roles WHERE rolname = current_user",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(r.get::<String, _>("rolname"), "vantegrate_app");
    assert!(r.get::<bool, _>("rolcanlogin"));
    for attr in [
        "rolsuper",
        "rolbypassrls",
        "rolcreatedb",
        "rolcreaterole",
        "rolinherit",
        "rolreplication",
    ] {
        assert!(!r.get::<bool, _>(attr), "app role must have {attr} = false");
    }
    let members: i64 = sqlx::query("SELECT count(*) AS n FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = current_user)")
        .fetch_one(&pool)
        .await
        .unwrap()
        .get("n");
    assert_eq!(members, 0, "app role is a member of no other role");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn app_role_cannot_run_ddl() {
    let pool = pool(1).await;
    for sql in [
        "CREATE TABLE intruder (id int)",
        "ALTER TABLE users ADD COLUMN pwned text",
        "ALTER TABLE users DISABLE ROW LEVEL SECURITY",
        "DROP TABLE refresh_tokens",
        "TRUNCATE users",
        "CREATE POLICY p ON users USING (true)",
        "CREATE SCHEMA intruder",
    ] {
        let err = sqlx::query(sql)
            .execute(&pool)
            .await
            .expect_err(&format!("the app role must not run: {sql}"));
        assert_eq!(
            sqlstate(&err).as_deref(),
            Some("42501"),
            "{sql}: expected insufficient privilege, got {err}"
        );
    }
    let has_create: bool =
        sqlx::query("SELECT has_schema_privilege(current_user, 'public', 'CREATE') AS p")
            .fetch_one(&pool)
            .await
            .unwrap()
            .get("p");
    assert!(!has_create, "no CREATE on schema public");
    let owns: i64 = sqlx::query(
        "SELECT count(*) AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user",
    )
    .fetch_one(&pool)
    .await
    .unwrap()
    .get("n");
    assert_eq!(owns, 0, "the app role owns no table");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn app_role_cannot_delete_refresh_tokens_nor_write_tenants() {
    let pool = pool(2).await;
    let a = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, a).await;
    let err = sqlx::query("DELETE FROM refresh_tokens")
        .execute(&mut *tx)
        .await
        .expect_err("refresh_tokens has no DELETE grant");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx);

    for sql in [
        "INSERT INTO tenants (id, slug, name) VALUES (gen_random_uuid(), 'intruder', 'Intruder')",
        "UPDATE tenants SET name = 'pwned'",
        "DELETE FROM tenants",
    ] {
        let err = sqlx::query(sql)
            .execute(&pool)
            .await
            .expect_err(&format!("tenants is read-only for the app role: {sql}"));
        assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{sql}: {err}");
    }
    let n: i64 = sqlx::query("SELECT count(*) AS n FROM tenants")
        .fetch_one(&pool)
        .await
        .unwrap()
        .get("n");
    assert!(n >= 2, "tenants are still readable and untouched");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL"]
async fn migrator_is_not_privileged_but_owns_the_schema() {
    let pool = migrator_pool(1).await;
    let r = sqlx::query(
        "SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole \
         FROM pg_roles WHERE rolname = current_user",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(r.get::<String, _>("rolname"), "vantegrate_migrator");
    assert!(r.get::<bool, _>("rolcanlogin"));
    for attr in ["rolsuper", "rolbypassrls", "rolcreatedb", "rolcreaterole"] {
        assert!(!r.get::<bool, _>(attr), "migrator must have {attr} = false");
    }
    let owners: Vec<(String, String)> = sqlx::query(
        "SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'public' \
         AND tablename <> '_sqlx_migrations' ORDER BY tablename",
    )
    .fetch_all(&pool)
    .await
    .unwrap()
    .iter()
    .map(|r| (r.get("tablename"), r.get("tableowner")))
    .collect();
    assert_eq!(
        owners.iter().map(|o| o.0.as_str()).collect::<Vec<_>>(),
        [
            "ai_app_caps",
            "ai_app_models",
            "ai_attachments",
            "ai_message_feedback",
            "ai_messages",
            "ai_pending_actions",
            "ai_run_contexts",
            "ai_run_events",
            "ai_saved_artifacts",
            "ai_tenant_profiles",
            "ai_tenant_settings",
            "ai_threads",
            "ai_tool_calls",
            "ai_usage_ledger",
            "ai_user_prefs",
            "arconte_document_counters",
            "arconte_document_lines",
            "arconte_documents",
            "arconte_readings",
            "arconte_run_results",
            "arconte_runs",
            "arconte_settings",
            "assistant_runtime_configs",
            "channel_credentials",
            "channel_line_sites",
            "channel_lines",
            "chat_blocked_contacts",
            "chat_folder_rules",
            "chat_folders",
            "chat_outbound_messages",
            "console_conversation_reads",
            "console_conversations",
            "console_events",
            "console_messages",
            "custom_object_field_index",
            "custom_object_record_audit",
            "custom_object_records",
            "email_mailboxes",
            "email_messages",
            "external_credentials",
            "field_definitions",
            "jobs",
            "lab_case_reviews",
            "lab_case_suppliers",
            "lab_cases",
            "lab_instructions",
            "lab_publications",
            "lab_settings",
            "lab_test_cases",
            "lab_tests",
            "lab_trials",
            "login_as_sessions",
            "meta_apps",
            "meta_tabs",
            "muting_permission_set_grants",
            "muting_permission_sets",
            "object_definitions",
            "order_items",
            "order_number_counters",
            "password_tokens",
            "permission_set_grants",
            "permission_set_group_components",
            "permission_set_groups",
            "permission_sets",
            "product_media",
            "product_stock",
            "profiles",
            "ready_permission_sets",
            "record_shares",
            "refresh_tokens",
            "role_ancestors",
            "roles",
            "sellium_import_records",
            "sellium_imports",
            "setup_audit_trail",
            "sharing_rules",
            "stock_movements",
            "stored_objects",
            "tenant_brand_logos",
            "tenant_modules",
            "tenant_settings",
            "tenants",
            "user_permission_set_groups",
            "user_permission_sets",
            "user_photos",
            "user_sessions",
            "users",
            "vantios_knowledge_chunks",
            "view_preferences"
        ]
    );
    assert!(owners.iter().all(|o| o.1 == "vantegrate_migrator"));
    let schema_owner: String = sqlx::query(
        "SELECT pg_get_userbyid(nspowner) AS o FROM pg_namespace WHERE nspname = 'public'",
    )
    .fetch_one(&pool)
    .await
    .unwrap()
    .get("o");
    assert_eq!(schema_owner, "vantegrate_migrator");

    // It cannot mint roles or escalate.
    let err = sqlx::query("CREATE ROLE intruder")
        .execute(&pool)
        .await
        .expect_err("migrator has no CREATEROLE");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    let err = sqlx::query("ALTER ROLE vantegrate_migrator BYPASSRLS")
        .execute(&pool)
        .await
        .expect_err("migrator cannot grant itself BYPASSRLS");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL"]
async fn migrator_is_subject_to_force_rls_and_works_through_begin_tenant() {
    // Seed ran as the migrator with FORCE RLS on, through begin_tenant: the owner sees no user
    // without a tenant context, and exactly the tenant's rows with one.
    let pool = migrator_pool(1).await;
    let bare: i64 = sqlx::query("SELECT count(*) AS n FROM users")
        .fetch_one(&pool)
        .await
        .unwrap()
        .get("n");
    assert_eq!(bare, 0, "FORCE RLS applies to the table owner too");

    let store = Store::connect(&migrator_url(), 1).await.unwrap();
    let ctx = store
        .find_active_tenant("acme")
        .await
        .unwrap()
        .expect("acme is seeded");
    let mut tx = store.begin_tenant(&ctx).await.unwrap();
    let rows = sqlx::query("SELECT tenant_id FROM users")
        .fetch_all(&mut *tx)
        .await
        .unwrap();
    assert_eq!(rows.len(), 2, "seeded admin + agent for acme");
    assert!(
        rows.iter()
            .all(|r| r.get::<Uuid, _>("tenant_id") == ctx.id())
    );
}

// --- RBAC tables (T9a, ADR-0002) ------------------------------------------------------------------

/// Every table added by migrations 0005/0006.
const RBAC_TABLES: [&str; 11] = [
    "profiles",
    "roles",
    "role_ancestors",
    "permission_sets",
    "permission_set_grants",
    "permission_set_groups",
    "permission_set_group_components",
    "muting_permission_sets",
    "muting_permission_set_grants",
    "user_permission_sets",
    "user_permission_set_groups",
];

/// The RBAC tables the app role may read (everything but `profiles`, S24).
fn readable_rbac_tables() -> impl Iterator<Item = &'static str> {
    RBAC_TABLES.into_iter().filter(|t| *t != "profiles")
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn rbac_tables_have_tenant_id_forced_rls_and_the_policy_pair() {
    let pool = pool(1).await;
    for table in RBAC_TABLES {
        let row = sqlx::query(
            "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
             WHERE oid = ('public.' || $1)::regclass",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(
            row.get::<bool, _>("on_") && row.get::<bool, _>("forced"),
            "{table}: ENABLE+FORCE RLS"
        );

        // pg_attribute, not information_schema: the latter hides columns of tables the role has no
        // privilege on (profiles).
        let col = sqlx::query(
            "SELECT CASE WHEN attnotnull THEN 'NO' ELSE 'YES' END AS is_nullable, \
                    atttypid::regtype::text AS data_type \
             FROM pg_attribute WHERE attrelid = ('public.' || $1)::regclass AND attname = 'tenant_id'",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap_or_else(|e| panic!("{table}.tenant_id: {e}"));
        assert_eq!(
            col.get::<String, _>("is_nullable"),
            "NO",
            "{table}.tenant_id NOT NULL"
        );
        assert_eq!(col.get::<String, _>("data_type"), "uuid");

        let policies = sqlx::query(
            "SELECT policyname, permissive, qual, with_check FROM pg_policies \
             WHERE schemaname = 'public' AND tablename = $1 ORDER BY policyname",
        )
        .bind(table)
        .fetch_all(&pool)
        .await
        .unwrap();
        let names: Vec<String> = policies.iter().map(|p| p.get("policyname")).collect();
        assert_eq!(names, ["allow_all", "tenant_isolation"], "{table}");
        let permissive: Vec<String> = policies.iter().map(|p| p.get("permissive")).collect();
        assert_eq!(permissive, ["PERMISSIVE", "RESTRICTIVE"], "{table}");
        for col in ["qual", "with_check"] {
            let guard: String = policies[1].get(col);
            assert!(
                guard.contains("tenant_id") && guard.contains("app.tenant_id"),
                "{table} {col}: {guard}"
            );
        }
    }
}

/// Table-level write privileges of the app role on the RBAC tables (`UPDATE` of `permission_sets`
/// and `user_permission_sets` is column-level and checked separately in the same test).
const WRITABLE: [(&str, &str); 20] = [
    ("roles", "INSERT"),
    ("roles", "UPDATE"),
    ("roles", "DELETE"),
    ("role_ancestors", "INSERT"),
    ("role_ancestors", "DELETE"),
    ("permission_sets", "DELETE"),
    ("permission_set_grants", "INSERT"),
    ("permission_set_grants", "DELETE"),
    ("user_permission_sets", "INSERT"),
    ("user_permission_sets", "DELETE"),
    ("permission_set_groups", "INSERT"),
    ("permission_set_groups", "DELETE"),
    ("permission_set_group_components", "INSERT"),
    ("permission_set_group_components", "DELETE"),
    ("user_permission_set_groups", "INSERT"),
    ("user_permission_set_groups", "DELETE"),
    ("muting_permission_sets", "INSERT"),
    ("muting_permission_sets", "DELETE"),
    ("muting_permission_set_grants", "INSERT"),
    ("muting_permission_set_grants", "DELETE"),
];

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn app_role_has_only_the_minimum_grants_on_rbac_tables() {
    let pool = pool(1).await;
    for table in RBAC_TABLES {
        for (privilege, expected) in [
            ("SELECT", table != "profiles"),
            // T9b1 (migration 0007): the role tree; the closure is rewritten by delete + insert,
            // so it has no UPDATE. T9b2 (migration 0008): sets, their grants and assignments;
            // grants are replaced by delete + insert, so no UPDATE on `permission_set_grants`.
            // `permission_sets` INSERT is column-level (0070: every column but `managed_by_repo`,
            // checked in permission_sets_managed.rs), so it has no table-level INSERT.
            ("INSERT", WRITABLE.contains(&(table, "INSERT"))),
            ("UPDATE", WRITABLE.contains(&(table, "UPDATE"))),
            ("DELETE", WRITABLE.contains(&(table, "DELETE"))),
            ("TRUNCATE", false),
        ] {
            let has: bool = sqlx::query_scalar("SELECT has_table_privilege(current_user, $1, $2)")
                .bind(format!("public.{table}"))
                .bind(privilege)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(has, expected, "{table}: {privilege}");
        }
    }
    // Column-level UPDATE (T9b2): exactly the editable columns, nothing that moves a row to
    // another tenant, set or user.
    for (table, column, expected) in [
        ("permission_sets", "label", true),
        ("permission_sets", "description", true),
        ("permission_sets", "last_modified_by", true),
        ("permission_sets", "key", false),
        ("permission_sets", "tenant_id", false),
        ("permission_sets", "created_by", false),
        ("user_permission_sets", "expiration_date", true),
        ("user_permission_sets", "user_id", false),
        ("user_permission_sets", "permission_set_id", false),
        ("permission_set_grants", "actions_mask", false),
        // T9c1 (migration 0009): groups, components and group assignments.
        ("permission_set_groups", "label", true),
        ("permission_set_groups", "description", true),
        ("permission_set_groups", "last_modified_by", true),
        ("permission_set_groups", "key", false),
        ("permission_set_groups", "created_by", false),
        ("permission_set_groups", "tenant_id", false),
        ("user_permission_set_groups", "expiration_date", true),
        ("user_permission_set_groups", "user_id", false),
        (
            "user_permission_set_groups",
            "permission_set_group_id",
            false,
        ),
        (
            "permission_set_group_components",
            "permission_set_id",
            false,
        ),
        // T9c2 (migration 0010): a muting set edits label/description only; its group, key and
        // tenant never change, and its mutes are replaced by delete + insert (no UPDATE).
        ("muting_permission_sets", "label", true),
        ("muting_permission_sets", "description", true),
        ("muting_permission_sets", "updated_at", true),
        ("muting_permission_sets", "key", false),
        ("muting_permission_sets", "permission_set_group_id", false),
        ("muting_permission_sets", "tenant_id", false),
        ("muting_permission_set_grants", "actions_mask", false),
        (
            "muting_permission_set_grants",
            "muting_permission_set_id",
            false,
        ),
    ] {
        let has: bool =
            sqlx::query_scalar("SELECT has_column_privilege(current_user, $1, $2, 'UPDATE')")
                .bind(format!("public.{table}"))
                .bind(column)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(has, expected, "{table}.{column}: UPDATE");
    }
    // S24: no access to profiles at all, not even through RLS-visible rows.
    let a = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, a).await;
    let err = sqlx::query("SELECT id FROM profiles")
        .fetch_all(&mut *tx)
        .await
        .expect_err("profiles are not readable by the app role");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn each_tenant_sees_only_its_own_rbac_rows_and_none_without_context() {
    let pool = pool(2).await;
    for slug in ["acme", "globex"] {
        let me = tenant_id(&pool, slug).await;
        let mut tx = tx_as(&pool, me).await;
        for table in readable_rbac_tables() {
            let rows: Vec<Uuid> =
                sqlx::query_scalar(&format!("SELECT DISTINCT tenant_id FROM {table}"))
                    .fetch_all(&mut *tx)
                    .await
                    .unwrap();
            assert_eq!(
                rows,
                vec![me],
                "{slug}/{table}: seeded rows of this tenant only"
            );
        }
    }
    // No `app.tenant_id` at all: nothing, in every table.
    let mut bare = pool.begin().await.unwrap();
    for table in readable_rbac_tables() {
        let n: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
            .fetch_one(&mut *bare)
            .await
            .unwrap();
        assert_eq!(n, 0, "{table} without a tenant context");
    }
    // A tenant id that matches nothing: nothing either.
    let mut stranger = tx_as(&pool, Uuid::now_v7()).await;
    for table in readable_rbac_tables() {
        let n: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
            .fetch_one(&mut *stranger)
            .await
            .unwrap();
        assert_eq!(n, 0, "{table} for an unknown tenant");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_seeded_effective_capabilities_of_the_fixture_users_are_what_adr_0002_says() {
    let pool = pool(2).await;
    let store = Store::connect(&url(), 2).await.unwrap();
    for slug in ["acme", "globex"] {
        let tenant = store.find_active_tenant(slug).await.unwrap().unwrap();
        let mut tx = store.begin_tenant(&tenant).await.unwrap();
        let admin = tx
            .find_user_by_email("admin@example.test")
            .await
            .unwrap()
            .unwrap();
        let agent = tx
            .find_user_by_email("agent@example.test")
            .await
            .unwrap()
            .unwrap();
        let admin_caps = tx
            .effective_capabilities(admin.id)
            .await
            .unwrap()
            .permissions();
        assert!(admin_caps.contains(&"setup:manage".to_string()), "{slug}");
        assert_eq!(
            admin_caps
                .iter()
                .filter(|p| {
                    // Fields of custom objects created by other tests also go to this set (S29).
                    let resource = p.split([':', '.']).next().unwrap_or_default();
                    ["setup", "categories", "customers", "orders", "products"].contains(&resource)
                })
                .count(),
            1 + 4 * 6 + 2 * 45,
            "setup:manage + 6 actions on 4 builtin objects (T23: categories included) + field \
             read and edit on the 45 builtin fields (4 Name + 41 explicit, T10d1 fail-closed FLS)"
        );
        let agent_caps = tx
            .effective_capabilities(agent.id)
            .await
            .unwrap()
            .permissions();
        assert!(!agent_caps.contains(&"setup:manage".to_string()), "{slug}");
        assert!(agent_caps.contains(&"orders:edit".to_string()));
        assert!(
            !agent_caps.contains(&"orders:delete".to_string()),
            "muted by no_order_delete"
        );
        assert_eq!(
            tx.find_user_role_key(admin.id).await.unwrap().as_deref(),
            Some("ceo")
        );
        assert_eq!(
            tx.find_user_role_key(agent.id).await.unwrap().as_deref(),
            Some("sales_agent")
        );
    }
    drop(pool);
}

/// Ids of one tenant's seeded rows, fetched as the owner inside that tenant's context.
struct Ids {
    tenant: Uuid,
    user: Uuid,
    /// The non-admin fixture user (has no direct permission set).
    agent: Uuid,
    role: Uuid,
    role2: Uuid,
    profile: Uuid,
    set: Uuid,
    group: Uuid,
    /// A group without a muting set (a group may hold at most one muting set, S25).
    bare_group: Uuid,
    muting: Uuid,
}

async fn ids_of(owner: &PgPool, slug: &str) -> Ids {
    let tenant = tenant_id(owner, slug).await;
    let mut tx = tx_as(owner, tenant).await;
    let get = |sql: &'static str| sqlx::query_scalar::<_, Uuid>(sql);
    let user = get("SELECT id FROM users WHERE email = 'admin@example.test'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let agent = get("SELECT id FROM users WHERE email = 'agent@example.test'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let role = get("SELECT id FROM roles WHERE key = 'ceo'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let role2 = get("SELECT id FROM roles WHERE key = 'sales_agent'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let profile = get("SELECT id FROM profiles WHERE slug = 'default'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let set = get("SELECT id FROM permission_sets WHERE key = 'system_administrator'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let group = get("SELECT id FROM permission_set_groups WHERE key = 'sales_team'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let muting = get("SELECT id FROM muting_permission_sets WHERE key = 'no_order_delete'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let bare_group: Uuid = sqlx::query_scalar(
        "INSERT INTO permission_set_groups (id, tenant_id, key, label) \
         VALUES ($1, $2, 'rls_bare_group', 'RLS bare group') \
         ON CONFLICT (tenant_id, key) DO UPDATE SET label = EXCLUDED.label RETURNING id",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    Ids {
        tenant,
        user,
        agent,
        role,
        role2,
        profile,
        set,
        group,
        bare_group,
        muting,
    }
}

/// One INSERT per RBAC table. `$1` tenant_id, `$2` the new row id, `$3`/`$4` the parents the
/// row points at (see the second column). Keys are unique per call through `$2`.
const INSERTS: [(&str, &[&str], &str); 11] = [
    (
        "profiles",
        &[],
        "INSERT INTO profiles (id, tenant_id, slug, label) VALUES ($2, $1, 'p-' || $2::text, 'P')",
    ),
    (
        "roles",
        &["role"],
        "INSERT INTO roles (id, tenant_id, key, label, parent_role_id) \
         VALUES ($2, $1, 'r-' || $2::text, 'R', $3)",
    ),
    (
        "role_ancestors",
        &["role", "role2"],
        "INSERT INTO role_ancestors (tenant_id, role_id, ancestor_id, depth) VALUES ($1, $3, $4, 1)",
    ),
    (
        "permission_sets",
        &[],
        "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($2, $1, 's-' || $2::text, 'S')",
    ),
    (
        "permission_set_groups",
        &[],
        "INSERT INTO permission_set_groups (id, tenant_id, key, label) VALUES ($2, $1, 'g-' || $2::text, 'G')",
    ),
    (
        "muting_permission_sets",
        &["bare_group"],
        "INSERT INTO muting_permission_sets (id, tenant_id, permission_set_group_id, key, label) \
         VALUES ($2, $1, $3, 'm-' || $2::text, 'M')",
    ),
    (
        "permission_set_grants",
        &["set"],
        "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
         VALUES ($2, $1, $3, 'object', 'widgets', 1)",
    ),
    (
        "muting_permission_set_grants",
        &["muting"],
        "INSERT INTO muting_permission_set_grants (id, tenant_id, muting_permission_set_id, resource_type, resource_key, actions_mask) \
         VALUES ($2, $1, $3, 'object', 'widgets', 1)",
    ),
    (
        "permission_set_group_components",
        &["group", "set"],
        "INSERT INTO permission_set_group_components (id, tenant_id, permission_set_group_id, permission_set_id) \
         VALUES ($2, $1, $3, $4)",
    ),
    (
        "user_permission_sets",
        &["agent", "set"],
        "INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id) VALUES ($2, $1, $3, $4)",
    ),
    (
        "user_permission_set_groups",
        &["user", "group"],
        "INSERT INTO user_permission_set_groups (id, tenant_id, user_id, permission_set_group_id) VALUES ($2, $1, $3, $4)",
    ),
];

impl Ids {
    fn parent(&self, kind: &str) -> Uuid {
        match kind {
            "user" => self.user,
            "agent" => self.agent,
            "role" => self.role,
            "role2" => self.role2,
            "profile" => self.profile,
            "set" => self.set,
            "group" => self.group,
            "bare_group" => self.bare_group,
            "muting" => self.muting,
            other => panic!("{other}"),
        }
    }
}

/// Runs `sql` as the owner in `ctx`'s tenant context inside a transaction that is always
/// rolled back, so these probes never leave rows behind.
async fn probe(
    owner: &PgPool,
    ctx: Uuid,
    sql: &str,
    row_tenant: Uuid,
    parents: [Uuid; 2],
) -> Result<(), sqlx::Error> {
    let mut tx = tx_as(owner, ctx).await;
    let res = sqlx::query(sql)
        .bind(row_tenant)
        .bind(Uuid::now_v7())
        .bind(parents[0])
        .bind(parents[1])
        .execute(&mut *tx)
        .await
        .map(|_| ());
    tx.rollback().await.unwrap();
    res
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (migrated + seeded)"]
async fn an_rbac_row_cannot_be_written_for_another_tenant_or_point_at_one() {
    let owner = migrator_pool(2).await;
    let (a, b) = (ids_of(&owner, "acme").await, ids_of(&owner, "globex").await);
    for (table, kinds, sql) in INSERTS {
        let own = |i: usize| kinds.get(i).map_or(Uuid::nil(), |k| a.parent(k));
        let foreign = |i: usize| kinds.get(i).map_or(Uuid::nil(), |k| b.parent(k));

        // Sanity: the statement is valid for the tenant's own data (the probe is rolled back).
        probe(&owner, a.tenant, sql, a.tenant, [own(0), own(1)])
            .await
            .unwrap_or_else(|e| panic!("{table}: own-tenant insert must work: {e}"));

        // tenant_id of another tenant: the RLS WITH CHECK refuses it.
        let err = probe(&owner, a.tenant, sql, b.tenant, [own(0), own(1)])
            .await
            .expect_err(table);
        assert_eq!(
            sqlstate(&err).as_deref(),
            Some("42501"),
            "{table} cross-tenant tenant_id: {err}"
        );

        // A parent of another tenant: the composite foreign key refuses it, per parent column.
        for i in 0..kinds.len() {
            let mut parents = [own(0), own(1)];
            parents[i] = foreign(i);
            let err = probe(&owner, a.tenant, sql, a.tenant, parents)
                .await
                .expect_err(table);
            assert_eq!(
                sqlstate(&err).as_deref(),
                Some("23503"),
                "{table}: parent #{i} of another tenant: {err}"
            );
        }
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (migrated + seeded)"]
async fn a_user_can_only_get_a_role_or_profile_of_its_own_tenant() {
    let owner = migrator_pool(2).await;
    let app = pool(2).await;
    let (a, b) = (ids_of(&owner, "acme").await, ids_of(&owner, "globex").await);
    // As the APP role, which has no privilege on `profiles` but still can reference one: the
    // foreign-key check does not need it. Own-tenant references work, foreign ones do not.
    for (column, own, foreign) in [
        ("role_id", a.role, b.role),
        ("profile_id", a.profile, b.profile),
    ] {
        let sql = format!("UPDATE users SET {column} = $1 WHERE id = $2");
        let mut tx = tx_as(&app, a.tenant).await;
        sqlx::query(&sql)
            .bind(own)
            .bind(a.user)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.rollback().await.unwrap();
        let mut tx = tx_as(&app, a.tenant).await;
        let err = sqlx::query(&sql)
            .bind(foreign)
            .bind(a.user)
            .execute(&mut *tx)
            .await
            .expect_err(column);
        assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{column}: {err}");
    }
    // A role cannot have a parent of another tenant either (roles.parent_role_id).
    let err = probe(
        &owner,
        a.tenant,
        "INSERT INTO roles (id, tenant_id, key, label, parent_role_id) VALUES ($2, $1, 'x' || $2::text, 'X', $3)",
        a.tenant,
        [b.role, Uuid::nil()],
    )
    .await
    .expect_err("foreign parent role");
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_cannot_write_rbac_tables() {
    let app = pool(2).await;
    let a = tenant_id(&app, "acme").await;
    // The tables in `WRITABLE` are writable by design (roles: T9b1, see the next test; sets,
    // grants and assignments: T9b2, see the one after).
    for (table, kinds, sql) in INSERTS
        .into_iter()
        .filter(|(t, ..)| !WRITABLE.iter().any(|(w, _)| w == t))
    {
        let mut tx = tx_as(&app, a).await;
        let err = sqlx::query(sql)
            .bind(a)
            .bind(Uuid::now_v7())
            .bind(Uuid::now_v7())
            .bind(Uuid::now_v7())
            .execute(&mut *tx)
            .await
            .expect_err(table);
        assert_eq!(
            sqlstate(&err).as_deref(),
            Some("42501"),
            "{table} {kinds:?}: {err}"
        );
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_writes_roles_only_inside_its_tenant_and_never_updates_the_closure() {
    let app = pool(2).await;
    let (a, g) = (
        tenant_id(&app, "acme").await,
        tenant_id(&app, "globex").await,
    );
    let role = Uuid::now_v7();
    let insert =
        "INSERT INTO roles (id, tenant_id, key, label) VALUES ($2, $1, 'w-' || $2::text, 'W')";

    // Own tenant: insert, update, delete (and the closure row of the new role) all work.
    let mut tx = tx_as(&app, a).await;
    sqlx::query(insert)
        .bind(a)
        .bind(role)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("INSERT INTO role_ancestors (tenant_id, role_id, ancestor_id, depth) VALUES ($1, $2, $2, 0)")
        .bind(a)
        .bind(role)
        .execute(&mut *tx)
        .await
        .unwrap();
    let err = sqlx::query("UPDATE role_ancestors SET depth = depth WHERE role_id = $1")
        .bind(role)
        .execute(&mut *tx)
        .await
        .expect_err("no UPDATE on the closure");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    tx.rollback().await.unwrap();

    let mut tx = tx_as(&app, a).await;
    sqlx::query(insert)
        .bind(a)
        .bind(role)
        .execute(&mut *tx)
        .await
        .unwrap();
    let updated = sqlx::query("UPDATE roles SET label = 'W2' WHERE id = $1")
        .bind(role)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(updated.rows_affected(), 1);
    let deleted = sqlx::query("DELETE FROM roles WHERE id = $1")
        .bind(role)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(deleted.rows_affected(), 1);
    tx.rollback().await.unwrap();

    // Another tenant's id is refused by the RLS WITH CHECK, and another tenant's rows are
    // invisible to UPDATE and DELETE (0 rows) from this tenant's context.
    let mut tx = tx_as(&app, a).await;
    let err = sqlx::query(insert)
        .bind(g)
        .bind(role)
        .execute(&mut *tx)
        .await
        .expect_err("foreign tenant_id");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    tx.rollback().await.unwrap();
    let mut tx = tx_as(&app, a).await;
    for sql in [
        "UPDATE roles SET label = 'Hacked' WHERE tenant_id = $1",
        "DELETE FROM roles WHERE tenant_id = $1",
    ] {
        let res = sqlx::query(sql).bind(g).execute(&mut *tx).await.unwrap();
        assert_eq!(res.rows_affected(), 0, "{sql}");
    }
    tx.rollback().await.unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (migrated + seeded)"]
async fn the_app_role_writes_permission_sets_only_inside_its_tenant() {
    let (app, owner) = (pool(2).await, migrator_pool(2).await);
    let (a, g) = (ids_of(&owner, "acme").await, ids_of(&owner, "globex").await);
    let own = Uuid::now_v7();
    let insert = "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($2, $1, 'w-' || $2::text, 'W')";
    let grant = "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
                 VALUES ($1, $2, $3, 'object', 'probe', 1)";
    let assign = "INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id) VALUES ($1, $2, $3, $4)";

    // Own tenant: a set with a grant and an assignment, an expiration update, then delete.
    let mut tx = tx_as(&app, a.tenant).await;
    sqlx::query(insert)
        .bind(a.tenant)
        .bind(own)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(grant)
        .bind(Uuid::now_v7())
        .bind(a.tenant)
        .bind(own)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(assign)
        .bind(Uuid::now_v7())
        .bind(a.tenant)
        .bind(a.user)
        .bind(own)
        .execute(&mut *tx)
        .await
        .unwrap();
    let n = sqlx::query("UPDATE user_permission_sets SET expiration_date = now() + interval '1 day' WHERE permission_set_id = $1")
        .bind(own).execute(&mut *tx).await.unwrap().rows_affected();
    assert_eq!(n, 1);
    let n = sqlx::query("DELETE FROM permission_sets WHERE id = $1")
        .bind(own)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(n, 1);
    let left: i64 = sqlx::query_scalar("SELECT (SELECT count(*) FROM permission_set_grants WHERE permission_set_id = $1) + (SELECT count(*) FROM user_permission_sets WHERE permission_set_id = $1)")
        .bind(own).fetch_one(&mut *tx).await.unwrap();
    assert_eq!(left, 0, "the cascade removed grants and assignments");
    tx.rollback().await.unwrap();

    // A row of another tenant cannot be written (RLS 42501) and foreign rows are invisible to
    // UPDATE and DELETE; a grant cannot attach to a set of another tenant (composite FK 23503).
    let mut tx = tx_as(&app, a.tenant).await;
    let err = sqlx::query(insert)
        .bind(g.tenant)
        .bind(own)
        .execute(&mut *tx)
        .await
        .expect_err("foreign insert");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    let foreign_set = g.set;
    for sql in [
        "DELETE FROM permission_sets WHERE id = $1",
        "UPDATE permission_sets SET label = 'x' WHERE id = $1",
    ] {
        let mut tx = tx_as(&app, a.tenant).await;
        let n = sqlx::query(sql)
            .bind(foreign_set)
            .execute(&mut *tx)
            .await
            .unwrap()
            .rows_affected();
        assert_eq!(n, 0, "{sql}");
    }
    let mut tx = tx_as(&app, a.tenant).await;
    let err = sqlx::query(grant)
        .bind(Uuid::now_v7())
        .bind(a.tenant)
        .bind(foreign_set)
        .execute(&mut *tx)
        .await
        .expect_err("foreign set");
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
}

/// Tests that write VantiOS tenant settings or run retention passes share acme's and globex's
/// rows. rls_isolation runs in parallel, so those tests take this lock and run one at a time;
/// every other test stays parallel.
pub(crate) static VANTIOS_SETTINGS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
