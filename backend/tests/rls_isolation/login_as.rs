//! "Ver como" storage (login-as, migrations 0067/0068): `login_as_sessions` forces RLS with the
//! policy pair and the app role can create and end a session but never rewrite or delete one;
//! `impersonator_id` on the three tables that record who acted is filled from the transaction
//! setting `app.impersonator_id` (and is NULL without it, also in the next transaction of the same
//! pooled connection); the grant backfill of 0068 is INSERT-only and idempotent.

use super::vantios_grants::{enter_tenant, insert_set};
use super::*;
use sqlx::Acquire;

async fn user(tx: &mut sqlx::PgConnection, tenant: Uuid) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO users (id, tenant_id, email, password_hash, display_name) \
         VALUES ($1, $2, $3, 'x', 'LA')",
    )
    .bind(id)
    .bind(tenant)
    .bind(format!("la-{}@example.test", id.simple()))
    .execute(&mut *tx)
    .await
    .unwrap();
    id
}

async fn session(
    tx: &mut sqlx::PgConnection,
    tenant: Uuid,
    admin: Uuid,
    target: Uuid,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO login_as_sessions (id, tenant_id, admin_id, user_id, admin_session_generation) \
         VALUES ($1, $2, $3, $4, 0)",
    )
    .bind(id)
    .bind(tenant)
    .bind(admin)
    .bind(target)
    .execute(&mut *tx)
    .await
    .map(|_| id)
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn login_as_sessions_force_rls_with_the_policy_pair_and_are_create_and_end_only() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.login_as_sessions'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'login_as_sessions' ORDER BY policyname",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        policies,
        [
            ("allow_all".to_string(), "PERMISSIVE".to_string()),
            ("tenant_isolation".to_string(), "RESTRICTIVE".to_string()),
        ]
    );
    for (privilege, expected) in [
        ("SELECT", true),
        ("INSERT", true),
        ("UPDATE", false),
        ("DELETE", false),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_table_privilege(current_user, 'public.login_as_sessions', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "login_as_sessions: {privilege}");
    }
    for (column, expected) in [
        ("ended_at", true),
        ("end_reason", true),
        ("admin_id", false),
        ("user_id", false),
        ("tenant_id", false),
        ("started_at", false),
        ("admin_session_generation", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.login_as_sessions', $1, 'UPDATE')",
        )
        .bind(column)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "login_as_sessions.{column}: UPDATE");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_neither_sees_nor_writes_another_tenants_sessions_and_nothing_shows_without_context()
 {
    let pool = pool(1).await;
    let (a, b) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let (admin, target) = (user(&mut tx, a).await, user(&mut tx, a).await);
    let id = session(&mut tx, a, admin, target).await.unwrap();
    let own: i64 = sqlx::query_scalar("SELECT count(*) FROM login_as_sessions WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(own, 1);
    // Another tenant's id under this tenant's context: RLS violation.
    let err = session(&mut tx, b, admin, target)
        .await
        .expect_err("tenant B's row under tenant A must fail");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx);

    // The row of A is invisible to B once the same transaction moves to B's context (nothing is
    // committed: the app role cannot delete the throwaway users it would leave behind).
    let mut tx = tx_as(&pool, a).await;
    let (admin, target) = (user(&mut tx, a).await, user(&mut tx, a).await);
    let id = session(&mut tx, a, admin, target).await.unwrap();
    enter_tenant(&mut tx, b).await;
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM login_as_sessions WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 0, "tenant B cannot read tenant A's session");
    let ended = sqlx::query(
        "UPDATE login_as_sessions SET ended_at = now(), end_reason = 'exit' WHERE id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await
    .unwrap()
    .rows_affected();
    assert_eq!(ended, 0, "tenant B cannot end tenant A's session");
    sqlx::query("SELECT set_config('app.tenant_id', '', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    let bare: i64 = sqlx::query_scalar("SELECT count(*) FROM login_as_sessions")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(bare, 0, "no tenant context, no rows");
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_session_ends_once_with_a_reason_and_cannot_be_rewritten_or_deleted() {
    let pool = pool(1).await;
    let a = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, a).await;
    let (admin, target) = (user(&mut tx, a).await, user(&mut tx, a).await);
    let id = session(&mut tx, a, admin, target).await.unwrap();
    // Both ends or none: a reason without a time (or the reverse) is refused, so is an unknown one.
    let mut sp = tx.begin().await.unwrap();
    let err = sqlx::query("UPDATE login_as_sessions SET end_reason = 'exit' WHERE id = $1")
        .bind(id)
        .execute(&mut *sp)
        .await
        .expect_err("reason without ended_at");
    assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{err}");
    drop(sp);
    let mut sp = tx.begin().await.unwrap();
    let err = sqlx::query(
        "UPDATE login_as_sessions SET ended_at = now(), end_reason = 'because' WHERE id = $1",
    )
    .bind(id)
    .execute(&mut *sp)
    .await
    .expect_err("unknown reason");
    assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{err}");
    drop(sp);
    // An administrator cannot open a view as himself.
    let mut sp = tx.begin().await.unwrap();
    let err = session(&mut sp, a, admin, admin)
        .await
        .expect_err("admin = user");
    assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{err}");
    drop(sp);
    let ended = sqlx::query(
        "UPDATE login_as_sessions SET ended_at = now(), end_reason = 'exit' WHERE id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await
    .unwrap()
    .rows_affected();
    assert_eq!(ended, 1);
    let mut sp = tx.begin().await.unwrap();
    let err = sqlx::query("UPDATE login_as_sessions SET admin_id = user_id WHERE id = $1")
        .bind(id)
        .execute(&mut *sp)
        .await
        .expect_err("admin_id is not updatable");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(sp);
    let mut sp = tx.begin().await.unwrap();
    let err = sqlx::query("DELETE FROM login_as_sessions WHERE id = $1")
        .bind(id)
        .execute(&mut *sp)
        .await
        .expect_err("no DELETE");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_ends_a_session_with_every_reason_and_cannot_keep_two_open_per_admin() {
    let pool = pool(1).await;
    let a = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, a).await;
    let (admin, t1, t2) = (
        user(&mut tx, a).await,
        user(&mut tx, a).await,
        user(&mut tx, a).await,
    );
    let first = session(&mut tx, a, admin, t1).await.unwrap();
    let mut sp = tx.begin().await.unwrap();
    let err = session(&mut sp, a, admin, t2)
        .await
        .expect_err("one open view per administrator");
    assert_eq!(sqlstate(&err).as_deref(), Some("23505"), "{err}");
    drop(sp);
    for reason in ["replaced", "logout"] {
        let other_admin = user(&mut tx, a).await;
        let id = session(&mut tx, a, other_admin, t2).await.unwrap();
        let ended = sqlx::query(
            "UPDATE login_as_sessions SET ended_at = now(), end_reason = $2 WHERE id = $1",
        )
        .bind(id)
        .bind(reason)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
        assert_eq!(ended, 1, "{reason}");
    }
    sqlx::query(
        "UPDATE login_as_sessions SET ended_at = now(), end_reason = 'replaced' WHERE id = $1",
    )
    .bind(first)
    .execute(&mut *tx)
    .await
    .unwrap();
    session(&mut tx, a, admin, t2).await.unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_impersonator_setting_does_not_survive_a_commit() {
    let pool = pool(1).await;
    let a = tenant_id(&pool, "acme").await;
    // Commit a transaction that set the setting (nothing is written but the setting).
    let mut tx = tx_as(&pool, a).await;
    sqlx::query("SELECT set_config('app.impersonator_id', $1, true)")
        .bind(Uuid::now_v7().to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    // The next transaction on the same connection stores NULL (rolled back, rows stay out).
    let mut tx = tx_as(&pool, a).await;
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO setup_audit_trail (id, tenant_id, actor_id, action, section, target_type, target_key) \
         VALUES ($1, $2, NULL, 'create', 'navigation', 'app', 'x')",
    )
    .bind(id)
    .bind(a)
    .execute(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        impersonators(&mut tx, &[("setup_audit_trail", id)]).await,
        [None]
    );
}

/// What the column defaults stored for the given `(table, id)` rows.
async fn impersonators(tx: &mut sqlx::PgConnection, rows: &[(&str, Uuid)]) -> Vec<Option<Uuid>> {
    let mut got = Vec::new();
    for (table, id) in rows {
        got.push(
            sqlx::query_scalar(&format!(
                "SELECT impersonator_id FROM {table} WHERE id = $1"
            ))
            .bind(id)
            .fetch_one(&mut *tx)
            .await
            .unwrap(),
        );
    }
    got
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn impersonator_id_defaults_from_the_transaction_setting_and_never_leaks_to_the_next_one() {
    let pool = pool(1).await;
    let a = tenant_id(&pool, "acme").await;
    let ledger = "INSERT INTO ai_usage_ledger (id, tenant_id, source, model, cost_micro_usd) \
                  VALUES ($1, $2, 'chat_web', 'm', 1)";
    let audit = "INSERT INTO setup_audit_trail \
                 (id, tenant_id, actor_id, action, section, target_type, target_key) \
                 VALUES ($1, $2, NULL, 'create', 'navigation', 'app', 'x')";
    // Max one connection: every transaction below reuses it, which is the leak to rule out.
    let mut tx = tx_as(&pool, a).await;
    let admin = user(&mut tx, a).await;
    sqlx::query("SELECT set_config('app.impersonator_id', $1, true)")
        .bind(admin.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let acting = [
        ("ai_usage_ledger", Uuid::now_v7()),
        ("setup_audit_trail", Uuid::now_v7()),
    ];
    for (sql, (_, id)) in [ledger, audit].into_iter().zip(acting) {
        sqlx::query(sql)
            .bind(id)
            .bind(a)
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    assert_eq!(
        impersonators(&mut tx, &acting).await,
        [Some(admin), Some(admin)],
        "the setting fills the column"
    );
    // Back to an empty setting inside the same transaction: NULL again.
    sqlx::query("SELECT set_config('app.impersonator_id', '', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    let plain = [
        ("ai_usage_ledger", Uuid::now_v7()),
        ("setup_audit_trail", Uuid::now_v7()),
    ];
    for (sql, (_, id)) in [ledger, audit].into_iter().zip(plain) {
        sqlx::query(sql)
            .bind(id)
            .bind(a)
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    assert_eq!(impersonators(&mut tx, &plain).await, [None, None]);
    drop(tx); // rolled back, the connection goes back to the pool

    // The next transaction on the same connection starts without the setting.
    let mut tx = tx_as(&pool, a).await;
    let fresh = [
        ("ai_usage_ledger", Uuid::now_v7()),
        ("setup_audit_trail", Uuid::now_v7()),
    ];
    for (sql, (_, id)) in [ledger, audit].into_iter().zip(fresh) {
        sqlx::query(sql)
            .bind(id)
            .bind(a)
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    assert_eq!(impersonators(&mut tx, &fresh).await, [None, None]);
    drop(tx);

    // The record audit has the same column and the same default (its rows need an object, so the
    // HTTP suite proves the value; here the definition).
    let defaults: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT table_name::text, column_default FROM information_schema.columns \
         WHERE table_schema = 'public' AND column_name = 'impersonator_id' ORDER BY table_name",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let names: Vec<&str> = defaults.iter().map(|(t, _)| t.as_str()).collect();
    assert_eq!(
        names,
        [
            "ai_usage_ledger",
            "custom_object_record_audit",
            "setup_audit_trail"
        ]
    );
    for (table, default) in &defaults {
        let default = default.as_deref().unwrap_or_default();
        assert!(
            default.contains("app.impersonator_id"),
            "{table}: {default}"
        );
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn an_impersonator_of_another_tenant_is_refused() {
    let pool = pool(1).await;
    let (a, b) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, b).await;
    let foreign = user(&mut tx, b).await;
    enter_tenant(&mut tx, a).await;
    sqlx::query("SELECT set_config('app.impersonator_id', $1, true)")
        .bind(foreign.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let err = sqlx::query(
        "INSERT INTO setup_audit_trail \
         (id, tenant_id, actor_id, action, section, target_type, target_key) \
         VALUES ($1, $2, NULL, 'create', 'navigation', 'app', 'x')",
    )
    .bind(Uuid::now_v7())
    .bind(a)
    .execute(&mut *tx)
    .await
    .expect_err("foreign impersonator");
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
}

fn backfill_sql() -> &'static str {
    include_str!("../../migrations/0068_login_as_grant.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0068")
}

async fn grants_of(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    set: Uuid,
) -> Vec<(String, i32)> {
    sqlx::query_as(
        "SELECT resource_key, actions_mask FROM permission_set_grants \
         WHERE permission_set_id = $1 AND resource_type = 'tool' AND resource_key = 'login-as'",
    )
    .bind(set)
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0068_gives_the_login_as_grant_to_setup_managers_only_once() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let admin = insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await;
    let reader = insert_set(&mut tx, acme, &[("tool", "chat-console-read", 1024)]).await;
    let holder = insert_set(
        &mut tx,
        acme,
        &[("setup", "setup", 512), ("tool", "login-as", 1024)],
    )
    .await;
    let mut snapshots = Vec::new();
    for round in 0..2 {
        sqlx::raw_sql(backfill_sql())
            .execute(&mut *tx)
            .await
            .unwrap();
        enter_tenant(&mut tx, acme).await;
        let want = vec![("login-as".to_string(), 1024)];
        assert_eq!(grants_of(&mut tx, admin).await, want, "round {round}");
        assert_eq!(grants_of(&mut tx, holder).await, want, "round {round}");
        assert!(
            grants_of(&mut tx, reader).await.is_empty(),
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
    // Rolled back on drop.
}
