//! Password links (migration 0054, user-onboarding S4): forced RLS with the policy pair, no DELETE
//! for the app role, rows invisible across tenants, a token cannot be pinned to another tenant's
//! user, and the token hash is unique and must be a SHA-256 hex.

use super::*;

const HASH_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

/// A well-formed (64 lowercase hex characters) hash no other test uses.
fn hash_of() -> String {
    format!("{:0>64}", Uuid::now_v7().simple().to_string())
}

async fn insert(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    user: Uuid,
    hash: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO password_tokens (id, tenant_id, user_id, purpose, token_hash, expires_at) \
         VALUES ($1, $2, $3, 'invite', $4, now() + interval '1 hour')",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(user)
    .bind(hash)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

async fn a_user(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>) -> Uuid {
    sqlx::query_scalar("SELECT id FROM users ORDER BY email LIMIT 1")
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn password_tokens_force_rls_with_the_policy_pair_and_cannot_be_deleted() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.password_tokens'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'password_tokens' ORDER BY policyname",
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
        ("UPDATE", true),
        ("DELETE", false),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_table_privilege(current_user, 'public.password_tokens', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "password_tokens: {privilege}");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_password_token_is_invisible_to_other_tenants_and_cannot_be_forged_for_them() {
    let pool = pool(2).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let hash = hash_of();
    let mut acme = tx_as(&pool, a).await;
    let acme_user = a_user(&mut acme).await;
    insert(&mut acme, a, acme_user, &hash).await.unwrap();
    acme.commit().await.unwrap();

    let mut globex = tx_as(&pool, g).await;
    let seen: i64 =
        sqlx::query_scalar("SELECT count(*) FROM password_tokens WHERE token_hash = $1")
            .bind(&hash)
            .fetch_one(&mut *globex)
            .await
            .unwrap();
    assert_eq!(seen, 0, "globex does not see acme's link");
    let globex_user = a_user(&mut globex).await;
    // Neither a row of acme written from globex, nor a globex row pinned to acme's user.
    let forged = insert(&mut globex, a, acme_user, &hash_of()).await;
    assert_eq!(sqlstate(&forged.unwrap_err()).as_deref(), Some("42501"));
    drop(globex);
    let mut globex = tx_as(&pool, g).await;
    let pinned = insert(&mut globex, g, acme_user, &hash_of()).await;
    assert_eq!(
        sqlstate(&pinned.unwrap_err()).as_deref(),
        Some("23503"),
        "composite FK"
    );
    drop(globex);
    let _ = globex_user;
    let nothing: i64 = sqlx::query_scalar("SELECT count(*) FROM password_tokens")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(nothing, 0, "no tenant context, no rows");

    // Same hash twice is refused (lookup by hash must be unambiguous); a malformed hash too.
    let mut acme = tx_as(&pool, a).await;
    let dup = insert(&mut acme, a, acme_user, &hash).await;
    assert_eq!(sqlstate(&dup.unwrap_err()).as_deref(), Some("23505"));
    drop(acme);
    let mut acme = tx_as(&pool, a).await;
    let bad = insert(&mut acme, a, acme_user, &HASH_A.to_uppercase()).await;
    assert_eq!(
        sqlstate(&bad.unwrap_err()).as_deref(),
        Some("23514"),
        "hash must be lowercase hex"
    );
    drop(acme);
    let mut acme = tx_as(&pool, a).await;
    let del = sqlx::query("DELETE FROM password_tokens WHERE tenant_id = $1")
        .bind(a)
        .execute(&mut *acme)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&del).as_deref(), Some("42501"), "{del}");
}

async fn insert_email_change(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    user: Uuid,
    purpose: &str,
    new_email: Option<&str>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO password_tokens \
           (id, tenant_id, user_id, purpose, token_hash, expires_at, new_email) \
         VALUES ($1, $2, $3, $4, $5, now() + interval '1 hour', $6)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(user)
    .bind(purpose)
    .bind(hash_of())
    .bind(new_email)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_pending_email_of_a_change_link_is_tenant_scoped_and_only_valid_for_that_purpose() {
    let pool = pool(2).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut acme = tx_as(&pool, a).await;
    let user = a_user(&mut acme).await;
    insert_email_change(
        &mut acme,
        a,
        user,
        "email_change",
        Some("nuevo@example.test"),
    )
    .await
    .unwrap();
    let own: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM password_tokens WHERE new_email = 'nuevo@example.test'",
    )
    .fetch_one(&mut *acme)
    .await
    .unwrap();
    assert_eq!(own, 1);
    acme.commit().await.unwrap();

    // Another tenant neither sees the pending address nor can write one for acme's user.
    let mut globex = tx_as(&pool, g).await;
    let seen: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM password_tokens WHERE new_email = 'nuevo@example.test'",
    )
    .fetch_one(&mut *globex)
    .await
    .unwrap();
    assert_eq!(seen, 0);
    let forged =
        insert_email_change(&mut globex, a, user, "email_change", Some("x@example.test")).await;
    assert_eq!(sqlstate(&forged.unwrap_err()).as_deref(), Some("42501"));
    drop(globex);
    let stolen = sqlx::query("UPDATE password_tokens SET new_email = 'otro@example.test'")
        .execute(&mut *tx_as(&pool, g).await)
        .await
        .unwrap();
    assert_eq!(stolen.rows_affected(), 0);

    // The address belongs to the email_change purpose, in the canonical form of users.email.
    for (purpose, email) in [
        ("email_change", None),
        ("invite", Some("nuevo@example.test")),
        ("reset", Some("nuevo@example.test")),
        ("email_change", Some("Mayus@Example.test")),
        ("email_change", Some(" espacio@example.test")),
        ("email_change", Some("ñandú@example.test")),
        ("other", None),
    ] {
        let mut tx = tx_as(&pool, a).await;
        let res = insert_email_change(&mut tx, a, user, purpose, email).await;
        assert_eq!(
            sqlstate(&res.unwrap_err()).as_deref(),
            Some("23514"),
            "{purpose} {email:?}"
        );
    }
}
