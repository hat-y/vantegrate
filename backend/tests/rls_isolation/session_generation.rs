//! `users.session_generation` and `refresh_tokens.session_generation` (user-admin follow-up,
//! migration 0058): the per-user counter that ends the tokens already issued. Both live on tables
//! with forced RLS, so one tenant can neither read nor move another tenant's counters, and nothing
//! is visible without a tenant context. The timestamp marker of 0056 is gone.

use super::*;

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_counters_are_non_null_bigints_that_start_at_zero_and_the_old_marker_is_gone() {
    let pool = pool(1).await;
    for table in ["users", "refresh_tokens"] {
        let (data_type, nullable, default): (String, String, Option<String>) = sqlx::query_as(
            "SELECT data_type, is_nullable, column_default FROM information_schema.columns \
             WHERE table_schema = 'public' AND table_name = $1 \
               AND column_name = 'session_generation'",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            (data_type.as_str(), nullable.as_str(), default.as_deref()),
            ("bigint", "NO", Some("0")),
            "{table}"
        );
    }
    let old: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM information_schema.columns \
         WHERE table_schema = 'public' AND column_name = 'sessions_valid_after'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(old, 0, "the clock marker no longer exists");
    let a = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, a).await;
    let moved: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE session_generation <> 0")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(
        moved, 0,
        "seeded users have never had their sessions closed"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_moves_only_its_own_counters_and_sees_no_foreign_ones() {
    let pool = pool(3).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    // Rolled back with the transactions: the seeded data is never left moved.
    let mut tx = tx_as(&pool, a).await;
    let own = sqlx::query(
        "UPDATE users SET session_generation = session_generation + 1 WHERE tenant_id = $1",
    )
    .bind(a)
    .execute(&mut *tx)
    .await
    .unwrap();
    assert!(own.rows_affected() > 0);
    let foreign = sqlx::query(
        "UPDATE users SET session_generation = session_generation + 1 WHERE tenant_id = $1",
    )
    .bind(g)
    .execute(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        foreign.rows_affected(),
        0,
        "another tenant's counters are out of reach"
    );
    let foreign_refresh = sqlx::query(
        "UPDATE refresh_tokens SET session_generation = session_generation + 1 \
         WHERE tenant_id = $1",
    )
    .bind(g)
    .execute(&mut *tx)
    .await
    .unwrap();
    assert_eq!(foreign_refresh.rows_affected(), 0);
    let seen: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM users WHERE session_generation <> 0 AND tenant_id <> $1",
    )
    .bind(a)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(seen, 0);

    // The other tenant, in its own transaction, sees none of the first one's uncommitted moves
    // and none at all without a tenant context.
    let mut other = tx_as(&pool, g).await;
    let moved: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE session_generation <> 0")
        .fetch_one(&mut *other)
        .await
        .unwrap();
    assert_eq!(moved, 0);
    let mut bare = pool.begin().await.unwrap();
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM users")
        .fetch_one(&mut *bare)
        .await
        .unwrap();
    assert_eq!(none, 0, "no tenant context, no rows");
}
