//! `lab_case_reviews` (laboratorio L7a, migration 0117): forced RLS with the policy pair, minimum
//! grants, never out of its company.

use super::vantios_grants::enter_tenant;
use super::*;

async fn review(
    tx: &mut sqlx::PgConnection,
    tenant: Uuid,
    object: Uuid,
    user: Uuid,
    sha: &str,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO lab_case_reviews (id, tenant_id, object_id, file_name, content_type, \
           size_bytes, sha256, created_by, read_by) \
         VALUES ($1, $2, $3, 'a.pdf', 'application/pdf', 1, repeat($5, 64), $4, $4)",
    )
    .bind(id)
    .bind(tenant)
    .bind(object)
    .bind(user)
    .bind(sha)
    .execute(&mut *tx)
    .await
    .map(|_| id)
}

async fn object(tx: &mut sqlx::PgConnection, tenant: Uuid) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO stored_objects (id, tenant_id, module_key, object_key, content_type, \
           size_bytes, sha256) \
         VALUES ($1, $2, 'arconte', $2::text || '/arconte/' || $1::text, 'application/pdf', 1, \
           repeat('a', 64))",
    )
    .bind(id)
    .bind(tenant)
    .execute(&mut *tx)
    .await
    .unwrap();
    id
}

async fn user_of(tx: &mut sqlx::PgConnection, tenant: Uuid) -> Uuid {
    sqlx::query_scalar("SELECT id FROM users WHERE tenant_id = $1 ORDER BY id LIMIT 1")
        .bind(tenant)
        .fetch_one(&mut *tx)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_reviews_force_rls_with_the_policy_pair_and_minimal_grants() {
    let pool = pool(1).await;
    let forced: bool = sqlx::query_scalar(
        "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class \
         WHERE oid = 'public.lab_case_reviews'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(forced);
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'lab_case_reviews' ORDER BY policyname",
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
        let has: bool =
            sqlx::query_scalar("SELECT has_table_privilege(current_user, 'lab_case_reviews', $1)")
                .bind(privilege)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(has, expected, "{privilege}");
    }
    let may: Vec<String> = sqlx::query_scalar(
        "SELECT column_name::text FROM information_schema.columns \
         WHERE table_schema = 'public' AND table_name = 'lab_case_reviews' \
           AND has_column_privilege(current_user, 'lab_case_reviews', column_name::text, 'UPDATE') \
         ORDER BY ordinal_position",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        may,
        [
            "state",
            "no_reading",
            "model",
            "read_fields",
            "read_lines",
            "refusals",
            "not_before",
            "file_since",
            "read_by",
            "deleted_by",
            "deleted_at",
            "case_id",
            "confirmed_by",
            "confirmed_at",
        ]
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_review_stays_in_its_company() {
    let pool = pool(1).await;
    let (a, b) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let (file, user) = (object(&mut tx, a).await, user_of(&mut tx, a).await);
    let id = review(&mut tx, a, file, user, "b").await.unwrap();
    let count = "SELECT count(*) FROM lab_case_reviews WHERE id = $1";
    let seen: i64 = sqlx::query_scalar(count)
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 1);
    enter_tenant(&mut tx, b).await;
    let seen: i64 = sqlx::query_scalar(count)
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 0, "invisible to globex");
    // Globex cannot hang a review on acme's file.
    let other = user_of(&mut tx, b).await;
    let err = review(&mut tx, b, file, other, "c")
        .await
        .expect_err("acme's");
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
    drop(tx);

    // The same file twice among the waiting ones.
    let mut tx = tx_as(&pool, a).await;
    let (file, user) = (object(&mut tx, a).await, user_of(&mut tx, a).await);
    review(&mut tx, a, file, user, "b").await.unwrap();
    let err = review(&mut tx, a, file, user, "b").await.unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23505"), "{err}");
}
