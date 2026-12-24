//! `user_sessions` and `users.last_login_at` (setup-vantegrate-look T13, migration 0093): forced
//! RLS with the policy pair, the composite key to users, least privileges, the backfill of the last
//! sign-in and the 90-day purge (stored dates, never a wait).

use chrono::Utc;
use vantegrate_core_store::Store;

use super::*;

/// A user of `tenant` inside `tx` (rolled back with it).
async fn a_user(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>, tenant: Uuid) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO users (id, tenant_id, email, password_hash, display_name) \
         VALUES ($1, $2, $3, 'x', 'S')",
    )
    .bind(id)
    .bind(tenant)
    .bind(format!("{}@sessions.test", id.simple()))
    .execute(&mut **tx)
    .await
    .unwrap();
    id
}

async fn a_session(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    user: Uuid,
) -> Result<Uuid, sqlx::Error> {
    let family = Uuid::now_v7();
    sqlx::query("INSERT INTO user_sessions (family_id, tenant_id, user_id) VALUES ($1, $2, $3)")
        .bind(family)
        .bind(tenant)
        .bind(user)
        .execute(&mut **tx)
        .await?;
    Ok(family)
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn user_sessions_force_rls_with_the_policy_pair_and_least_privileges() {
    let pool = pool(1).await;
    let forced: (bool, bool) = sqlx::query_as(
        "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'user_sessions'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(forced, (true, true));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname::text, permissive::text FROM pg_policies \
         WHERE tablename = 'user_sessions' ORDER BY policyname",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        policies,
        [
            ("allow_all".into(), "PERMISSIVE".into()),
            ("tenant_isolation".into(), "RESTRICTIVE".into())
        ]
    );
    let table: Vec<String> = sqlx::query_scalar(
        "SELECT privilege_type::text FROM information_schema.role_table_grants \
         WHERE table_name = 'user_sessions' AND grantee = current_user ORDER BY 1",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(table, ["DELETE", "INSERT", "SELECT"]);
    let updatable: Vec<String> = sqlx::query_scalar(
        "SELECT column_name::text FROM information_schema.column_privileges \
         WHERE table_name = 'user_sessions' AND grantee = current_user \
           AND privilege_type = 'UPDATE' ORDER BY 1",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(updatable, ["address", "device", "ended_at", "last_seen_at"]);
    let indexes: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pg_indexes WHERE tablename = 'user_sessions' \
           AND indexname IN ('user_sessions_open_idx', 'user_sessions_purge_idx')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(indexes, 2);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_sees_and_touches_only_its_own_sessions() {
    let pool = pool(2).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let user = a_user(&mut tx, a).await;
    let family = a_session(&mut tx, a, user).await.unwrap();

    // Switched to the other tenant inside the same transaction, the row does not exist.
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(g.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    for sql in [
        "SELECT family_id FROM user_sessions WHERE family_id = $1",
        "UPDATE user_sessions SET ended_at = now() WHERE family_id = $1 RETURNING family_id",
        "DELETE FROM user_sessions WHERE family_id = $1 RETURNING family_id",
    ] {
        let seen: Option<Uuid> = sqlx::query_scalar(sql)
            .bind(family)
            .fetch_optional(&mut *tx)
            .await
            .unwrap();
        assert_eq!(seen, None, "{sql}");
    }
    sqlx::query("SELECT set_config('app.tenant_id', '', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM user_sessions")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(none, 0, "no tenant context, no rows");
    drop(tx);

    // A row of one tenant cannot be written for another, nor point at another tenant's user.
    let mut tx = tx_as(&pool, a).await;
    let user = a_user(&mut tx, a).await;
    let err = a_session(&mut tx, g, user).await.unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx);
    let mut tx = tx_as(&pool, a).await;
    let user = a_user(&mut tx, a).await;
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(g.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let err = a_session(&mut tx, g, user).await.unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL"]
async fn migration_0093_fills_the_last_sign_in_from_the_newest_family_of_each_person() {
    let backfill = include_str!("../../migrations/0093_user_sessions.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0093");
    let raw = pool(1).await;
    let (a, g) = (
        tenant_id(&raw, "acme").await,
        tenant_id(&raw, "globex").await,
    );
    let owner = PgPoolOptions::new()
        .max_connections(1)
        .connect(&std::env::var("RLS_MIGRATOR_DATABASE_URL").unwrap())
        .await
        .unwrap();
    let mut tx = owner.begin().await.unwrap();
    let mut people = Vec::new();
    for tenant in [a, g] {
        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(tenant.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        let (signed, never) = (a_user(&mut tx, tenant).await, a_user(&mut tx, tenant).await);
        let (older, newer) = (Uuid::now_v7(), Uuid::now_v7());
        // The older family was renewed yesterday; the newer one started 3 days ago.
        for (family, days) in [(older, 10), (older, 1), (newer, 3), (newer, 2)] {
            sqlx::query(
                "INSERT INTO refresh_tokens \
                   (id, tenant_id, user_id, family_id, token_hash, expires_at, created_at) \
                 VALUES ($1, $2, $3, $4, $5, now(), date_trunc('day', now()) - make_interval(days => $6))",
            )
            .bind(Uuid::now_v7())
            .bind(tenant)
            .bind(signed)
            .bind(family)
            .bind(format!("{:0>64}", Uuid::now_v7().simple().to_string()))
            .bind(days)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        people.push((tenant, signed, never));
    }
    for round in 0..2 {
        sqlx::raw_sql(backfill).execute(&mut *tx).await.unwrap();
        for (tenant, signed, never) in &people {
            sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
                .bind(tenant.to_string())
                .execute(&mut *tx)
                .await
                .unwrap();
            let right: bool = sqlx::query_scalar(
                "SELECT last_login_at = date_trunc('day', now()) - interval '3 days' \
                 FROM users WHERE id = $1",
            )
            .bind(signed)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
            assert!(right, "round {round}");
            let none: bool =
                sqlx::query_scalar("SELECT last_login_at IS NULL FROM users WHERE id = $1")
                    .bind(never)
                    .fetch_one(&mut *tx)
                    .await
                    .unwrap();
            assert!(none, "no family, never signed in");
        }
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_purge_removes_what_nobody_has_used_for_90_days_in_its_tenant_only() {
    let pool = pool(2).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let now = Utc::now();
    let mut rows = Vec::new();
    for tenant in [a, g] {
        // A seeded user: the app role cannot delete the ones it would add.
        let mut tx = tx_as(&pool, tenant).await;
        let user: Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY email LIMIT 1")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        for days in [89, 91] {
            let family = a_session(&mut tx, tenant, user).await.unwrap();
            sqlx::query("UPDATE user_sessions SET last_seen_at = $2 WHERE family_id = $1")
                .bind(family)
                .bind(now - chrono::Duration::days(days))
                .execute(&mut *tx)
                .await
                .unwrap();
            rows.push((tenant, family, days));
        }
        tx.commit().await.unwrap();
    }
    let store = Store::connect(&url(), 1).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    assert!(store.purge_user_sessions(&acme, now).await.unwrap() >= 1);
    for (tenant, family, days) in &rows {
        let mut tx = tx_as(&pool, *tenant).await;
        let left: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM user_sessions WHERE family_id = $1)")
                .bind(family)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        assert_eq!(left, *days == 89 || *tenant == g, "{days} days");
        sqlx::query("DELETE FROM user_sessions WHERE family_id = $1")
            .bind(family)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    }
}
