//! Row-level-security isolation (ADR-0001 D4, doc 03). Connects as the app role
//! (`RLS_DATABASE_URL`, NON-superuser) to a database migrated and seeded with tenants `acme` and
//! `globex`, each with a user of the SAME email.
//!
//! Run: `scripts/contracts/run-rust.sh` (creates the database) or
//! `RLS_DATABASE_URL=... cargo test -p vantegrate-integration-tests --test rls_isolation -- --ignored`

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
        assert_eq!(rows.len(), 1, "one seeded user per tenant");
        emails.push(rows[0].get::<String, _>("email"));
    }
    assert_eq!(
        emails[0], emails[1],
        "the same email is used in both tenants"
    );

    // Unique per tenant, case-insensitively.
    let mut tx = tx_as(&pool, a).await;
    let err = sqlx::query(
        "INSERT INTO users (id, tenant_id, email, password_hash, display_name) \
         VALUES ($1, $2, upper($3), 'x', 'Dup')",
    )
    .bind(Uuid::now_v7())
    .bind(a)
    .bind(&emails[0])
    .execute(&mut *tx)
    .await
    .expect_err("duplicate email within a tenant must fail");
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23505"),
        "unique violation: {err}"
    );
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

// ---- refresh_tokens (migration 0005): same permissive-base + restrictive-guard pair as users.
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
