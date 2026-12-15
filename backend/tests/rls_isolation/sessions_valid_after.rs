//! `users.sessions_valid_after` (user-admin S4/S5, migration 0056): the per-user marker that ends the
//! access tokens already issued. It lives on `users`, so it inherits forced RLS: one tenant can
//! neither read nor move another tenant's markers, and nothing is visible without a tenant context.

use super::*;

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_marker_is_a_nullable_utc_timestamp_that_starts_empty() {
    let pool = pool(1).await;
    let (data_type, nullable): (String, String) = sqlx::query_as(
        "SELECT data_type, is_nullable FROM information_schema.columns \
         WHERE table_schema = 'public' AND table_name = 'users' \
           AND column_name = 'sessions_valid_after'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        (data_type.as_str(), nullable.as_str()),
        ("timestamp with time zone", "YES")
    );
    let a = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, a).await;
    let marked: i64 =
        sqlx::query_scalar("SELECT count(*) FROM users WHERE sessions_valid_after IS NOT NULL")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(marked, 0, "seeded users have never been revoked");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_moves_only_its_own_markers_and_sees_no_foreign_ones() {
    let pool = pool(3).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    // Rolled back with the transactions: the seeded data is never left marked.
    let mut tx = tx_as(&pool, a).await;
    let own = sqlx::query(
        "UPDATE users SET sessions_valid_after = clock_timestamp() WHERE tenant_id = $1",
    )
    .bind(a)
    .execute(&mut *tx)
    .await
    .unwrap();
    assert!(own.rows_affected() > 0);
    let foreign = sqlx::query(
        "UPDATE users SET sessions_valid_after = clock_timestamp() WHERE tenant_id = $1",
    )
    .bind(g)
    .execute(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        foreign.rows_affected(),
        0,
        "another tenant's markers are out of reach"
    );
    let seen: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM users WHERE sessions_valid_after IS NOT NULL AND tenant_id <> $1",
    )
    .bind(a)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(seen, 0);

    // The other tenant, in its own transaction, sees none of the first one's uncommitted marks
    // and none at all without a tenant context.
    let mut other = tx_as(&pool, g).await;
    let marked: i64 =
        sqlx::query_scalar("SELECT count(*) FROM users WHERE sessions_valid_after IS NOT NULL")
            .fetch_one(&mut *other)
            .await
            .unwrap();
    assert_eq!(marked, 0);
    let mut bare = pool.begin().await.unwrap();
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM users")
        .fetch_one(&mut *bare)
        .await
        .unwrap();
    assert_eq!(none, 0, "no tenant context, no rows");
}
