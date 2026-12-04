//! RBAC engine (T9a, ADR-0002, S21-S23) against a migrated database: the effective-capability
//! query as the NON-superuser app role (`RLS_DATABASE_URL`), with fixtures written as the owner
//! role (`RLS_MIGRATOR_DATABASE_URL`, FORCE RLS applies to it, so fixtures go through
//! `begin_tenant` too). Every test creates its own tenants, so tests are independent and can run
//! in parallel on the shared database.
//!
//! Run: `scripts/contracts/run-rust.sh` or
//! `RLS_DATABASE_URL=... RLS_MIGRATOR_DATABASE_URL=... cargo test -p vantegrate-integration-tests --test rbac_engine -- --ignored`

use chrono::{Duration, Utc};
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Row};
use uuid::Uuid;
use vantegrate_core_store::auth::NewUser;
use vantegrate_core_store::rbac::MoveRole;
use vantegrate_core_store::{Store, TenantContext};
use vantegrate_core_types::grants::{
    Action, ActionMask, CapabilitySet, Grant, ResourceType, parse_permission,
};

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

async fn store(var: &str) -> Store {
    Store::connect(&env(var), 4).await.expect("connect")
}

/// Fixture writer (owner role) and reader (app role) on the same database.
struct Env {
    owner: Store,
    app: Store,
}

async fn env_() -> Env {
    Env {
        owner: store("RLS_MIGRATOR_DATABASE_URL").await,
        app: store("RLS_DATABASE_URL").await,
    }
}

async fn owner_pool() -> PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("RLS_MIGRATOR_DATABASE_URL"))
        .await
        .unwrap()
}

/// A fresh tenant (the `tenants` table has no RLS; the owner creates it).
async fn new_tenant(pool: &PgPool, prefix: &str) -> TenantContext {
    let slug = format!("{prefix}-{}", &Uuid::now_v7().simple().to_string()[20..]);
    sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, $2)")
        .bind(Uuid::now_v7())
        .bind(&slug)
        .execute(pool)
        .await
        .unwrap();
    store("RLS_DATABASE_URL")
        .await
        .find_active_tenant(&slug)
        .await
        .unwrap()
        .expect("tenant resolves")
}

async fn new_user(env: &Env, tenant: &TenantContext, email: &str) -> Uuid {
    let mut tx = env.owner.begin_tenant(tenant).await.unwrap();
    let id = tx
        .insert_user(&NewUser {
            email: email.into(),
            password_hash: "x".into(),
            display_name: "U".into(),
        })
        .await
        .unwrap()
        .expect("new user")
        .id;
    tx.commit().await.unwrap();
    id
}

fn grants(strings: &[&str]) -> Vec<Grant> {
    let mut out: Vec<Grant> = Vec::new();
    for g in strings.iter().map(|s| parse_permission(s).unwrap()) {
        match out
            .iter_mut()
            .find(|o| o.resource_type == g.resource_type && o.resource_key == g.resource_key)
        {
            Some(o) => o.actions = o.actions.union(g.actions),
            None => out.push(g),
        }
    }
    out
}

async fn permission_set(env: &Env, tenant: &TenantContext, key: &str, strings: &[&str]) -> Uuid {
    let mut tx = env.owner.begin_tenant(tenant).await.unwrap();
    let id = tx.upsert_permission_set(key, key, "").await.unwrap();
    for g in grants(strings) {
        tx.upsert_permission_set_grant(id, &g).await.unwrap();
    }
    tx.commit().await.unwrap();
    id
}

/// What the app role computes for the user in its tenant.
async fn effective(env: &Env, tenant: &TenantContext, user: Uuid) -> Vec<String> {
    let mut tx = env.app.begin_tenant(tenant).await.unwrap();
    let caps: CapabilitySet = tx.effective_capabilities(user).await.unwrap();
    caps.permissions()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn a_user_without_assignments_has_no_capabilities() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-none").await;
    let u = new_user(&env, &t, "u@example.test").await;
    assert!(effective(&env, &t, u).await.is_empty());
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn a_direct_set_grants_its_actions_and_overlapping_sets_are_or_ed() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-direct").await;
    let u = new_user(&env, &t, "u@example.test").await;
    let a = permission_set(&env, &t, "a", &["orders:read", "customers.phone:read"]).await;
    let b = permission_set(
        &env,
        &t,
        "b",
        &[
            "orders:edit",
            "setup:manage",
            "tool.send_email:execute",
            "app.sellium:visible",
            "tab.sellium.orders:available",
        ],
    )
    .await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    tx.assign_permission_set(u, a, None).await.unwrap();
    tx.assign_permission_set(u, b, None).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        effective(&env, &t, u).await,
        [
            "app.sellium:visible",
            "customers.phone:read",
            "orders:edit",
            "orders:read",
            "setup:manage",
            "tab.sellium.orders:available",
            "tool.send_email:execute",
        ]
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn an_expired_direct_set_is_excluded_and_a_future_one_is_included() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-expiry").await;
    let u = new_user(&env, &t, "u@example.test").await;
    let past = permission_set(&env, &t, "past", &["orders:read"]).await;
    let future = permission_set(&env, &t, "future", &["customers:read"]).await;
    let forever = permission_set(&env, &t, "forever", &["products:read"]).await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    tx.assign_permission_set(u, past, Some(Utc::now() - Duration::minutes(1)))
        .await
        .unwrap();
    tx.assign_permission_set(u, future, Some(Utc::now() + Duration::days(1)))
        .await
        .unwrap();
    tx.assign_permission_set(u, forever, None).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        effective(&env, &t, u).await,
        ["customers:read", "products:read"]
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn sets_reached_through_a_group_are_included() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-group").await;
    let (u, other) = (
        new_user(&env, &t, "u@example.test").await,
        new_user(&env, &t, "o@example.test").await,
    );
    let s1 = permission_set(&env, &t, "s1", &["orders:read"]).await;
    let s2 = permission_set(&env, &t, "s2", &["orders:create", "products:read"]).await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    let g = tx.upsert_permission_set_group("g", "G", "").await.unwrap();
    tx.add_group_component(g, s1).await.unwrap();
    tx.add_group_component(g, s2).await.unwrap();
    tx.assign_permission_set_group(u, g).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        effective(&env, &t, u).await,
        ["orders:create", "orders:read", "products:read"]
    );
    assert!(
        effective(&env, &t, other).await.is_empty(),
        "only members get it"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn muting_sets_assigned_to_the_user_remove_actions_from_sets_and_groups() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-mute").await;
    let (u, bystander, unassigned) = (
        new_user(&env, &t, "u@example.test").await,
        new_user(&env, &t, "b@example.test").await,
        new_user(&env, &t, "n@example.test").await,
    );
    let direct = permission_set(
        &env,
        &t,
        "direct",
        &["orders:read", "orders:delete", "customers:read"],
    )
    .await;
    let viagroup = permission_set(
        &env,
        &t,
        "viagroup",
        &["orders:edit", "products:read", "setup:manage"],
    )
    .await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    let g = tx.upsert_permission_set_group("g", "G", "").await.unwrap();
    tx.add_group_component(g, viagroup).await.unwrap();
    let mute = tx
        .upsert_muting_permission_set(g, "mute", "Mute")
        .await
        .unwrap();
    // Mutes one action of `orders`, all of `products` and the admin capability.
    for gr in grants(&[
        "orders:delete",
        "orders:edit",
        "products:read",
        "setup:manage",
    ]) {
        tx.upsert_muting_grant(mute, &gr).await.unwrap();
    }
    let never_assigned = tx
        .upsert_muting_permission_set(g, "never", "Never")
        .await
        .unwrap();
    for gr in grants(&["customers:read"]) {
        tx.upsert_muting_grant(never_assigned, &gr).await.unwrap();
    }
    for user in [u, bystander, unassigned] {
        tx.assign_permission_set(user, direct, None).await.unwrap();
        tx.assign_permission_set_group(user, g).await.unwrap();
    }
    tx.assign_muting_permission_set(u, mute).await.unwrap();
    tx.commit().await.unwrap();

    assert_eq!(
        effective(&env, &t, u).await,
        ["customers:read", "orders:read"],
        "delete, edit, products and setup:manage are muted; the rest stays"
    );
    let full = [
        "customers:read",
        "orders:delete",
        "orders:edit",
        "orders:read",
        "products:read",
        "setup:manage",
    ];
    assert_eq!(
        effective(&env, &t, bystander).await,
        full,
        "muting is per assigned user"
    );
    assert_eq!(
        effective(&env, &t, unassigned).await,
        full,
        "a muting set that belongs to the user's group but is not assigned to them does nothing"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn tenants_are_isolated_even_for_the_same_user_id_and_email() {
    let (env, pool) = (env_().await, owner_pool().await);
    let (a, b) = (
        new_tenant(&pool, "rbac-iso-a").await,
        new_tenant(&pool, "rbac-iso-b").await,
    );
    let (ua, ub) = (
        new_user(&env, &a, "same@example.test").await,
        new_user(&env, &b, "same@example.test").await,
    );
    let sa = permission_set(&env, &a, "admin", &["setup:manage", "orders:read"]).await;
    permission_set(&env, &b, "admin", &["products:read"]).await; // same key, other tenant
    let mut tx = env.owner.begin_tenant(&a).await.unwrap();
    tx.assign_permission_set(ua, sa, None).await.unwrap();
    tx.commit().await.unwrap();

    assert_eq!(
        effective(&env, &a, ua).await,
        ["orders:read", "setup:manage"]
    );
    assert!(
        effective(&env, &b, ub).await.is_empty(),
        "B's user has nothing from A's set"
    );
    assert!(
        effective(&env, &b, ua).await.is_empty(),
        "A's user id evaluated in B's context sees none of A's rows"
    );
    assert!(effective(&env, &a, ub).await.is_empty());
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn roles_never_add_capabilities_and_nothing_flows_up_the_tree() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-roles").await;
    let (boss, agent, plain) = (
        new_user(&env, &t, "boss@example.test").await,
        new_user(&env, &t, "agent@example.test").await,
        new_user(&env, &t, "plain@example.test").await,
    );
    let admin = permission_set(&env, &t, "admin", &["setup:manage", "orders:modify_all"]).await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    let ceo = tx.insert_role("ceo", "CEO", None).await.unwrap().unwrap();
    let mgr = tx
        .insert_role("mgr", "Manager", Some(ceo))
        .await
        .unwrap()
        .unwrap();
    // The descendant holds the admin set; the managers above it get NOTHING (no Management Access).
    tx.set_user_role(boss, Some(ceo)).await.unwrap();
    tx.set_user_role(plain, Some(mgr)).await.unwrap();
    let leaf = tx
        .insert_role("leaf", "Leaf", Some(mgr))
        .await
        .unwrap()
        .unwrap();
    tx.set_user_role(agent, Some(leaf)).await.unwrap();
    tx.assign_permission_set(agent, admin, None).await.unwrap();
    tx.commit().await.unwrap();

    assert_eq!(
        effective(&env, &t, agent).await,
        ["orders:modify_all", "setup:manage"]
    );
    assert!(
        effective(&env, &t, boss).await.is_empty(),
        "ancestor role: no capabilities"
    );
    assert!(
        effective(&env, &t, plain).await.is_empty(),
        "middle role: no capabilities"
    );
    let mut tx = env.app.begin_tenant(&t).await.unwrap();
    assert_eq!(
        tx.find_user_role_key(boss).await.unwrap().as_deref(),
        Some("ceo")
    );
    assert_eq!(
        tx.find_user_role_key(agent).await.unwrap().as_deref(),
        Some("leaf")
    );
    drop(tx);
    // The schema has no way to attach a grant to a role: no table other than the set tables
    // carries `resource_type`.
    let n: i64 = sqlx::query(
        "SELECT count(DISTINCT table_name) AS n FROM information_schema.columns \
         WHERE table_schema = 'public' AND column_name = 'actions_mask'",
    )
    .fetch_one(&pool)
    .await
    .unwrap()
    .get("n");
    assert_eq!(
        n, 2,
        "only permission_set_grants and muting_permission_set_grants store masks"
    );
}

// --- role closure -----------------------------------------------------------------------------

/// The closure as the table has it, and as a recursive walk of `parent_role_id` says it must be.
async fn closure_matches_parents(env: &Env, t: &TenantContext) {
    let mut tx = env.owner.begin_tenant(t).await.unwrap();
    let have: Vec<(Uuid, Uuid, i32)> =
        sqlx::query_as("SELECT role_id, ancestor_id, depth FROM role_ancestors ORDER BY 1, 2")
            .fetch_all(&mut *tx)
            .await
            .unwrap();
    let want: Vec<(Uuid, Uuid, i32)> = sqlx::query_as(
        "WITH RECURSIVE walk(role_id, ancestor_id, depth) AS ( \
             SELECT id, id, 0 FROM roles \
             UNION ALL \
             SELECT w.role_id, r.parent_role_id, w.depth + 1 \
             FROM walk w JOIN roles r ON r.id = w.ancestor_id WHERE r.parent_role_id IS NOT NULL \
         ) SELECT role_id, ancestor_id, depth FROM walk ORDER BY 1, 2",
    )
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        have, want,
        "closure table equals the recursive walk of parent_role_id"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn the_role_closure_follows_inserts_and_moves_and_refuses_cycles() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-closure").await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    let ceo = tx.insert_role("ceo", "CEO", None).await.unwrap().unwrap();
    let vp = tx
        .insert_role("vp", "VP", Some(ceo))
        .await
        .unwrap()
        .unwrap();
    let mgr = tx
        .insert_role("mgr", "Mgr", Some(vp))
        .await
        .unwrap()
        .unwrap();
    let agent = tx
        .insert_role("agent", "Agent", Some(mgr))
        .await
        .unwrap()
        .unwrap();
    let other = tx
        .insert_role("other", "Other root", None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        tx.insert_role("ceo", "Dup", None).await.unwrap(),
        None,
        "duplicate key writes nothing"
    );
    tx.commit().await.unwrap();
    closure_matches_parents(&env, &t).await;

    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    let depth: i32 = sqlx::query_scalar(
        "SELECT depth FROM role_ancestors WHERE role_id = $1 AND ancestor_id = $2",
    )
    .bind(agent)
    .bind(ceo)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(depth, 3);

    // Move the mgr subtree (mgr + agent) under `other`, then to the top, then back.
    assert_eq!(
        tx.move_role(mgr, Some(other)).await.unwrap(),
        MoveRole::Moved
    );
    tx.commit().await.unwrap();
    closure_matches_parents(&env, &t).await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    assert_eq!(tx.move_role(mgr, None).await.unwrap(), MoveRole::Moved);
    tx.commit().await.unwrap();
    closure_matches_parents(&env, &t).await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    assert_eq!(tx.move_role(mgr, Some(vp)).await.unwrap(), MoveRole::Moved);
    tx.commit().await.unwrap();
    closure_matches_parents(&env, &t).await;

    // Cycles and unknown ids are refused and change nothing.
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    assert_eq!(
        tx.move_role(ceo, Some(agent)).await.unwrap(),
        MoveRole::WouldCycle
    );
    assert_eq!(
        tx.move_role(vp, Some(vp)).await.unwrap(),
        MoveRole::WouldCycle
    );
    assert_eq!(
        tx.move_role(vp, Some(Uuid::now_v7())).await.unwrap(),
        MoveRole::NotFound
    );
    assert_eq!(
        tx.move_role(Uuid::now_v7(), None).await.unwrap(),
        MoveRole::NotFound
    );
    tx.commit().await.unwrap();
    closure_matches_parents(&env, &t).await;
}

// --- the database checks match the Rust encoding ------------------------------------------------

async fn try_grant(
    env: &Env,
    t: &TenantContext,
    table: &str,
    resource_type: &str,
    key: &str,
    mask: i32,
) -> Result<(), String> {
    let mut tx = env.owner.begin_tenant(t).await.unwrap();
    let parent: Uuid = if table == "permission_set_grants" {
        tx.upsert_permission_set(&format!("s{}", Uuid::now_v7().simple()), "S", "")
            .await
            .unwrap()
    } else {
        let g = tx
            .upsert_permission_set_group(&format!("g{}", Uuid::now_v7().simple()), "G", "")
            .await
            .unwrap();
        tx.upsert_muting_permission_set(g, &format!("m{}", Uuid::now_v7().simple()), "M")
            .await
            .unwrap()
    };
    let column = if table == "permission_set_grants" {
        "permission_set_id"
    } else {
        "muting_permission_set_id"
    };
    let tenant_id: Uuid = sqlx::query_scalar("SELECT current_setting('app.tenant_id')::uuid")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    sqlx::query(&format!(
        "INSERT INTO {table} (id, tenant_id, {column}, resource_type, resource_key, actions_mask) \
         VALUES ($1, $2, $3, $4, $5, $6)"
    ))
    .bind(Uuid::now_v7())
    .bind(tenant_id)
    .bind(parent)
    .bind(resource_type)
    .bind(key)
    .bind(mask)
    .execute(&mut *tx)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn grant_table_checks_accept_exactly_what_the_rust_encoding_allows() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-checks").await;
    let sample = [
        (ResourceType::Object, "orders"),
        (ResourceType::Field, "orders.total"),
        (ResourceType::Tab, "sellium.chat_console"),
        (ResourceType::App, "sellium"),
        (ResourceType::Setup, "setup"),
        (ResourceType::Tool, "send_email"),
    ];
    for table in ["permission_set_grants", "muting_permission_set_grants"] {
        for (ty, key) in sample {
            assert!(
                is_ok(&env, &t, table, ty.as_str(), key, ty.allowed().to_db()).await,
                "{table} {ty:?} allowed mask"
            );
            for action in Action::ALL {
                let mask = ActionMask::of(&[action]);
                let allowed = mask.minus(ty.allowed()).is_empty();
                assert_eq!(
                    is_ok(&env, &t, table, ty.as_str(), key, mask.to_db()).await,
                    allowed,
                    "{table} {ty:?} {action:?}"
                );
            }
            assert!(
                !is_ok(&env, &t, table, ty.as_str(), key, 0).await,
                "empty mask"
            );
            assert!(
                !is_ok(&env, &t, table, ty.as_str(), key, 1 << 11).await,
                "unknown bit"
            );
            assert!(
                !is_ok(&env, &t, table, ty.as_str(), key, -1).await,
                "negative"
            );
        }
        // Key shapes: the same set the Rust validator accepts.
        for (ty, key) in [
            (ResourceType::Object, "orders.total"),
            (ResourceType::Object, "Orders"),
            (ResourceType::Field, "orders"),
            (ResourceType::Field, "a.b.c"),
            (ResourceType::Tab, "sellium"),
            (ResourceType::App, "a.b"),
            (ResourceType::Setup, "other"),
            (ResourceType::Tool, "a.b"),
            (ResourceType::Tool, ""),
            (ResourceType::Object, "1x"),
        ] {
            assert!(
                !vantegrate_core_types::grants::is_valid_resource_key(ty, key),
                "Rust rejects {ty:?} {key:?}"
            );
            assert!(
                !is_ok(&env, &t, table, ty.as_str(), key, ty.allowed().to_db()).await,
                "{table}: database rejects {ty:?} {key:?}"
            );
        }
        assert!(
            !is_ok(&env, &t, table, "widget", "orders", 1).await,
            "unknown resource_type"
        );
    }
}

async fn is_ok(env: &Env, t: &TenantContext, table: &str, ty: &str, key: &str, mask: i32) -> bool {
    try_grant(env, t, table, ty, key, mask).await.is_ok()
}
