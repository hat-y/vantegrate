//! RBAC engine (T9a, ADR-0002, S21-S25) against a migrated database: the effective-capability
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
    tx.assign_permission_set_group(u, g, None).await.unwrap();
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

/// Group `g` = set {orders:read, orders:edit, orders:delete, products:read, setup:manage} with a
/// muting set that mutes `orders:delete`, `orders:edit`, `products:read` and `setup:manage`.
async fn muted_group(env: &Env, t: &TenantContext, key: &str) -> Uuid {
    let comp = permission_set(
        env,
        t,
        &format!("{key}-set"),
        &[
            "orders:read",
            "orders:edit",
            "orders:delete",
            "products:read",
            "setup:manage",
        ],
    )
    .await;
    let mut tx = env.owner.begin_tenant(t).await.unwrap();
    let g = tx.upsert_permission_set_group(key, key, "").await.unwrap();
    tx.add_group_component(g, comp).await.unwrap();
    let mute = tx
        .upsert_muting_permission_set(g, &format!("{key}-mute"), "Mute")
        .await
        .unwrap();
    for gr in grants(&[
        "orders:delete",
        "orders:edit",
        "products:read",
        "setup:manage",
    ]) {
        tx.upsert_muting_grant(mute, &gr).await.unwrap();
    }
    tx.commit().await.unwrap();
    g
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn a_groups_muting_set_removes_actions_for_every_member_of_that_group_only() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-mute").await;
    let (m1, m2, outsider) = (
        new_user(&env, &t, "m1@example.test").await,
        new_user(&env, &t, "m2@example.test").await,
        new_user(&env, &t, "o@example.test").await,
    );
    let g = muted_group(&env, &t, "g").await;
    // A second muting set of another group must not leak into `g`'s members.
    let other = permission_set(&env, &t, "other", &["customers:read"]).await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    let og = tx
        .upsert_permission_set_group("og", "OG", "")
        .await
        .unwrap();
    tx.add_group_component(og, other).await.unwrap();
    let om = tx
        .upsert_muting_permission_set(og, "og-mute", "M")
        .await
        .unwrap();
    for gr in grants(&["customers:read", "orders:read"]) {
        tx.upsert_muting_grant(om, &gr).await.unwrap();
    }
    for u in [m1, m2] {
        tx.assign_permission_set_group(u, g, None).await.unwrap();
    }
    tx.commit().await.unwrap();

    for member in [m1, m2] {
        assert_eq!(
            effective(&env, &t, member).await,
            ["orders:read"],
            "edit, delete, products and setup:manage are muted for every member"
        );
    }
    assert!(
        effective(&env, &t, outsider).await.is_empty(),
        "a non-member gets nothing and the muting set does nothing to them"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn a_permission_muted_in_a_group_survives_when_a_direct_set_grants_it() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-mute-direct").await;
    let (u, member_only) = (
        new_user(&env, &t, "u@example.test").await,
        new_user(&env, &t, "m@example.test").await,
    );
    let g = muted_group(&env, &t, "g").await;
    let direct = permission_set(&env, &t, "direct", &["orders:delete", "setup:manage"]).await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    for user in [u, member_only] {
        tx.assign_permission_set_group(user, g, None).await.unwrap();
    }
    tx.assign_permission_set(u, direct, None).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        effective(&env, &t, u).await,
        ["orders:delete", "orders:read", "setup:manage"],
        "what the direct set grants is not muted; the rest of the group still is"
    );
    assert_eq!(effective(&env, &t, member_only).await, ["orders:read"]);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn a_permission_muted_in_one_group_survives_when_another_group_grants_it() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-mute-group").await;
    let (u, only_a) = (
        new_user(&env, &t, "u@example.test").await,
        new_user(&env, &t, "a@example.test").await,
    );
    let a = muted_group(&env, &t, "a").await;
    let other = permission_set(&env, &t, "other", &["orders:delete", "orders:edit"]).await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    let b = tx.upsert_permission_set_group("b", "B", "").await.unwrap();
    tx.add_group_component(b, other).await.unwrap();
    tx.assign_permission_set_group(u, a, None).await.unwrap();
    tx.assign_permission_set_group(u, b, None).await.unwrap();
    tx.assign_permission_set_group(only_a, a, None)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        effective(&env, &t, u).await,
        ["orders:delete", "orders:edit", "orders:read"],
        "group B grants delete/edit; A's muting set does not reach them"
    );
    assert_eq!(effective(&env, &t, only_a).await, ["orders:read"]);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn an_expired_group_assignment_contributes_nothing_and_an_unexpired_one_does() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-group-expiry").await;
    let (u, forever) = (
        new_user(&env, &t, "u@example.test").await,
        new_user(&env, &t, "f@example.test").await,
    );
    let past = permission_set(&env, &t, "past", &["orders:read"]).await;
    let future = permission_set(&env, &t, "future", &["customers:read"]).await;
    let open = permission_set(&env, &t, "open", &["products:read"]).await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    let (gp, gf, go) = (
        tx.upsert_permission_set_group("gp", "GP", "")
            .await
            .unwrap(),
        tx.upsert_permission_set_group("gf", "GF", "")
            .await
            .unwrap(),
        tx.upsert_permission_set_group("go", "GO", "")
            .await
            .unwrap(),
    );
    tx.add_group_component(gp, past).await.unwrap();
    tx.add_group_component(gf, future).await.unwrap();
    tx.add_group_component(go, open).await.unwrap();
    tx.assign_permission_set_group(u, gp, Some(Utc::now() - Duration::minutes(1)))
        .await
        .unwrap();
    tx.assign_permission_set_group(u, gf, Some(Utc::now() + Duration::days(1)))
        .await
        .unwrap();
    tx.assign_permission_set_group(u, go, None).await.unwrap();
    // Same group, no expiry for the other user: expiry is per assignment.
    tx.assign_permission_set_group(forever, gp, None)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        effective(&env, &t, u).await,
        ["customers:read", "products:read"]
    );
    assert_eq!(effective(&env, &t, forever).await, ["orders:read"]);

    // Re-assigning with a new expiry renews it, like direct sets.
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    tx.assign_permission_set_group(u, gp, Some(Utc::now() + Duration::days(1)))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        effective(&env, &t, u).await,
        ["customers:read", "orders:read", "products:read"]
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn an_expired_group_assignment_does_not_mute_either_and_there_is_no_user_muting_table() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-expired-mute").await;
    let u = new_user(&env, &t, "u@example.test").await;
    let g = muted_group(&env, &t, "g").await;
    let direct = permission_set(&env, &t, "direct", &["orders:delete"]).await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    tx.assign_permission_set_group(u, g, Some(Utc::now() - Duration::minutes(1)))
        .await
        .unwrap();
    tx.assign_permission_set(u, direct, None).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(effective(&env, &t, u).await, ["orders:delete"]);
    let exists: Option<String> =
        sqlx::query_scalar("SELECT to_regclass('user_muting_permission_sets')::text")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(exists, None, "muting is only reachable through a group");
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

/// L41 verify defect: `insert_role` copies the parent's closure rows, so a move of that parent
/// committing while the insert is still open used to leave the child with stale ancestors. Both
/// now take the same per-tenant lock, so the move waits for the insert and then sees the child.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn a_child_inserted_while_its_parent_moves_keeps_a_consistent_closure() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-closure-race").await;
    let mut setup = env.owner.begin_tenant(&t).await.unwrap();
    let p = setup
        .insert_role("race_p", "P", None)
        .await
        .unwrap()
        .unwrap();
    let q = setup
        .insert_role("race_q", "Q", None)
        .await
        .unwrap()
        .unwrap();
    setup.commit().await.unwrap();

    let mut inserting = env.owner.begin_tenant(&t).await.unwrap();
    inserting
        .insert_role("race_c", "C", Some(p))
        .await
        .unwrap()
        .unwrap();
    let (owner, tenant) = (env.owner.clone(), t.clone());
    let mover = tokio::spawn(async move {
        let mut moving = owner.begin_tenant(&tenant).await.unwrap();
        let moved = moving.move_role(p, Some(q)).await.unwrap();
        moving.commit().await.unwrap();
        moved
    });
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(
        !mover.is_finished(),
        "the move waits for the still-open insert (same per-tenant lock)"
    );
    inserting.commit().await.unwrap();
    assert!(matches!(mover.await.unwrap(), MoveRole::Moved));
    closure_matches_parents(&env, &t).await;
}

// ---- Platform-only grant (S26, migration 0053) -----------------------------------------------
// `tool.vantios-models:execute` is written only by the owner role. The app role, whatever the
// application does, cannot insert or delete the grant row, nor assign / re-date / unassign / group
// / delete a set that holds it; every other grant and set keeps working for it.

const PLATFORM: &str = "tool.vantios-models:execute";

async fn app_error(tx: &mut vantegrate_core_store::TenantTx, sql: &str, binds: &[Uuid]) -> String {
    let mut q = sqlx::query(sql);
    for b in binds {
        q = q.bind(*b);
    }
    // A failed statement aborts the transaction: the caller opens a new one per attempt.
    let err = q.execute(&mut **tx).await.expect_err(sql);
    let db = err.as_database_error().expect("database error");
    assert_eq!(db.code().as_deref(), Some("42501"), "{sql}: {db}");
    assert!(
        db.message().starts_with("platform_only_grant"),
        "{sql}: {db}"
    );
    db.message().to_string()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn the_app_role_cannot_write_the_platform_grant_nor_touch_a_set_that_holds_it() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-platform").await;
    let user = new_user(&env, &t, "u@example.test").await;
    let team = permission_set(&env, &t, "team", &[PLATFORM, "setup:manage"]).await;
    let plain = permission_set(&env, &t, "plain", &["orders:read"]).await;

    // The owner wrote the grant and can assign the set: it takes effect.
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    tx.assign_permission_set(user, team, None).await.unwrap();
    tx.commit().await.unwrap();
    assert!(
        effective(&env, &t, user)
            .await
            .contains(&PLATFORM.to_string())
    );

    // A group to put the set in (written by the owner, an ordinary group).
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    let group = tx.upsert_permission_set_group("g", "g", "").await.unwrap();
    tx.commit().await.unwrap();
    let row_id = Uuid::now_v7();
    let insert_grant = "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
        SELECT $1, tenant_id, id, 'tool', 'vantios-models', 1024 FROM permission_sets WHERE id = $2";
    let attempts: [(&str, Vec<Uuid>); 7] = [
        // add the grant to an ordinary set
        (insert_grant, vec![row_id, plain]),
        // remove it from the set that holds it
        (
            "DELETE FROM permission_set_grants WHERE permission_set_id = $1 AND resource_key = 'vantios-models'",
            vec![team],
        ),
        // re-date or unassign the assignment the operator made
        (
            "UPDATE user_permission_sets SET expiration_date = now() WHERE permission_set_id = $1",
            vec![team],
        ),
        (
            "DELETE FROM user_permission_sets WHERE permission_set_id = $1",
            vec![team],
        ),
        // delete the set (its grants would cascade as the owner)
        ("DELETE FROM permission_sets WHERE id = $1", vec![team]),
        // assign it to someone else
        (
            "INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id) \
          SELECT $1, tenant_id, $3, id FROM permission_sets WHERE id = $2",
            vec![row_id, team, user],
        ),
        // put it in a group
        (
            "INSERT INTO permission_set_group_components (id, tenant_id, permission_set_group_id, permission_set_id) \
          SELECT $1, tenant_id, $3, id FROM permission_sets WHERE id = $2",
            vec![row_id, team, group],
        ),
    ];
    for (sql, binds) in &attempts {
        let mut tx = env.app.begin_tenant(&t).await.unwrap();
        app_error(&mut tx, sql, binds).await;
    }

    // Nothing moved: the user still holds the grant, the set still holds both grants.
    assert!(
        effective(&env, &t, user)
            .await
            .contains(&PLATFORM.to_string())
    );
    let mut tx = env.app.begin_tenant(&t).await.unwrap();
    let held: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM permission_set_grants WHERE permission_set_id = $1",
    )
    .bind(team)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(held, 2);

    // Ordinary writes of the app role are untouched: an assignment of an ordinary set, another grant
    // on it, deleting it.
    tx.assign_permission_set(user, plain, None).await.unwrap();
    sqlx::query("INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
                 SELECT $1, tenant_id, id, 'object', 'customers', 1 FROM permission_sets WHERE id = $2")
        .bind(row_id).bind(plain).execute(&mut *tx).await.unwrap();
    assert!(tx.delete_permission_set("plain").await.unwrap());
    tx.commit().await.unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (run-rust.sh)"]
async fn the_owner_role_can_still_revoke_the_platform_set() {
    let (env, pool) = (env_().await, owner_pool().await);
    let t = new_tenant(&pool, "rbac-platform-owner").await;
    let user = new_user(&env, &t, "u@example.test").await;
    let team = permission_set(&env, &t, "team", &[PLATFORM]).await;
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    tx.assign_permission_set(user, team, None).await.unwrap();
    tx.commit().await.unwrap();
    // The owner role (provision) revokes and re-grants freely.
    let mut tx = env.owner.begin_tenant(&t).await.unwrap();
    tx.revoke_permission_set(user, team).await.unwrap();
    tx.commit().await.unwrap();
    assert!(
        !effective(&env, &t, user)
            .await
            .contains(&PLATFORM.to_string())
    );
}
