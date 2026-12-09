//! Job queue (T38, migration 0022): `jobs` forces RLS with the policy pair, stays inside its
//! tenant for reads, writes, updates and deletes, and gives the app role no more than the queue
//! needs (identity columns immutable). The worker has no cross-tenant path: it claims inside the
//! tenant transaction (see the `job_queue` suite).

use super::*;

async fn insert(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    extra_cols: &str,
    extra_vals: &str,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(&format!(
        "INSERT INTO jobs (id, tenant_id, queue, payload{extra_cols}) \
         VALUES ($1, $2, 'rls-test', '{{}}'::jsonb{extra_vals})"
    ))
    .bind(id)
    .bind(tenant)
    .execute(&mut **tx)
    .await?;
    Ok(id)
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn jobs_forces_rls_with_the_policy_pair_and_minimal_grants() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.jobs'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'jobs' ORDER BY policyname",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        policies,
        [
            ("allow_all".to_string(), "PERMISSIVE".to_string()),
            ("tenant_isolation".to_string(), "RESTRICTIVE".to_string())
        ]
    );
    for (privilege, expected) in [
        ("SELECT", true),
        ("INSERT", true),
        ("DELETE", true), // retention purge, still bounded by RLS
        ("UPDATE", false),
        ("TRUNCATE", false),
    ] {
        let has: bool =
            sqlx::query_scalar("SELECT has_table_privilege(current_user, 'public.jobs', $1)")
                .bind(privilege)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(has, expected, "jobs {privilege}");
    }
    let columns: Vec<String> = sqlx::query_scalar(
        "SELECT column_name FROM information_schema.columns \
         WHERE table_schema = 'public' AND table_name = 'jobs' ORDER BY ordinal_position",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let mutable = [
        "payload",
        "run_at",
        "attempts",
        "locked_until",
        "last_error",
        "state",
        "batch_open",
        "updated_at",
    ];
    for column in columns {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.jobs', $1, 'UPDATE')",
        )
        .bind(&column)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, mutable.contains(&column.as_str()), "UPDATE({column})");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_never_sees_changes_or_deletes_another_tenants_jobs() {
    let pool = pool(1).await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, acme).await;
    let err = insert(&mut tx, globex, "", "").await.unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("42501"),
        "WITH CHECK: {err}"
    );
    drop(tx);

    let mut tx = tx_as(&pool, acme).await;
    let mine = insert(&mut tx, acme, "", "").await.unwrap();
    tx.commit().await.unwrap();

    let mut tx = tx_as(&pool, globex).await;
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM jobs WHERE id = $1")
        .bind(mine)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 0);
    let touched =
        sqlx::query("UPDATE jobs SET state = 'dead', payload = '{\"x\":1}' WHERE id = $1")
            .bind(mine)
            .execute(&mut *tx)
            .await
            .unwrap()
            .rows_affected();
    assert_eq!(touched, 0);
    let deleted = sqlx::query("DELETE FROM jobs WHERE id = $1")
        .bind(mine)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(deleted, 0);
    drop(tx);

    // Without a tenant setting nothing is visible at all.
    let mut tx = pool.begin().await.unwrap();
    let all: i64 = sqlx::query_scalar("SELECT count(*) FROM jobs")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(all, 0);
    drop(tx);

    let mut tx = tx_as(&pool, acme).await;
    let (state, payload): (String, String) =
        sqlx::query_as("SELECT state, payload::text FROM jobs WHERE id = $1")
            .bind(mine)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!((state.as_str(), payload.as_str()), ("pending", "{}"));
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_identity_columns_are_immutable_and_the_table_checks_hold() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    for column in [
        "queue = 'other'",
        "dedupe_key = 'k'",
        "max_attempts = 9",
        "tenant_id = gen_random_uuid()",
        "id = gen_random_uuid()",
    ] {
        // A failed statement aborts its transaction: one transaction per column.
        let mut tx = tx_as(&pool, acme).await;
        let id = insert(&mut tx, acme, "", "").await.unwrap();
        let err = sqlx::query(&format!("UPDATE jobs SET {column} WHERE id = $1"))
            .bind(id)
            .execute(&mut *tx)
            .await
            .expect_err(column);
        assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{column}: {err}");
    }

    // The CHECK constraints refuse these rows (SQLSTATE 23514).
    for (what, sql) in [
        (
            "queue pattern",
            "INSERT INTO jobs (id, tenant_id, queue, payload) VALUES (gen_random_uuid(), $1, 'Bad Queue!', '{}')",
        ),
        (
            "keyed payload must be an array",
            "INSERT INTO jobs (id, tenant_id, queue, dedupe_key, payload) VALUES (gen_random_uuid(), $1, 'q', 'k', '{}')",
        ),
        (
            "empty key",
            "INSERT INTO jobs (id, tenant_id, queue, dedupe_key, payload) VALUES (gen_random_uuid(), $1, 'q', '', '[]')",
        ),
        (
            "max_attempts range",
            "INSERT INTO jobs (id, tenant_id, queue, payload, max_attempts) VALUES (gen_random_uuid(), $1, 'q', '{}', 0)",
        ),
        (
            "attempts <= max",
            "INSERT INTO jobs (id, tenant_id, queue, payload, attempts, max_attempts) VALUES (gen_random_uuid(), $1, 'q', '{}', 6, 5)",
        ),
        (
            "running needs a lease",
            "INSERT INTO jobs (id, tenant_id, queue, payload, state) VALUES (gen_random_uuid(), $1, 'q', '{}', 'running')",
        ),
        (
            "state set",
            "INSERT INTO jobs (id, tenant_id, queue, payload, state) VALUES (gen_random_uuid(), $1, 'q', '{}', 'weird')",
        ),
        (
            "open batch needs pending + key",
            "INSERT INTO jobs (id, tenant_id, queue, payload, batch_open) VALUES (gen_random_uuid(), $1, 'q', '{}', true)",
        ),
    ] {
        let mut tx = tx_as(&pool, acme).await;
        let err = sqlx::query(sql)
            .bind(acme)
            .execute(&mut *tx)
            .await
            .expect_err(what);
        assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{what}: {err}");
    }
}
