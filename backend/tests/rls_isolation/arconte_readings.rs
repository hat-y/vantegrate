//! `arconte_readings` (laboratorio A1, migration 0099): forced RLS with the policy pair, and the
//! app role can only add and read a reading, never rewrite or delete it.

use super::vantios_grants::enter_tenant;
use super::*;

async fn document(tx: &mut sqlx::PgConnection, tenant: Uuid) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO arconte_documents (id, tenant_id, code, status, source) \
         VALUES ($1, $2, '', 'review', 'upload')",
    )
    .bind(id)
    .bind(tenant)
    .execute(&mut *tx)
    .await
    .unwrap();
    id
}

async fn reading(
    tx: &mut sqlx::PgConnection,
    tenant: Uuid,
    document: Uuid,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO arconte_readings (id, tenant_id, document_id, kind, model, prompt_version, \
           fields, lines, answer) \
         VALUES ($1, $2, $3, 'first', 'm', '0123456789abcdef', '[]', '[]', '{}')",
    )
    .bind(id)
    .bind(tenant)
    .bind(document)
    .execute(&mut *tx)
    .await
    .map(|_| id)
}

async fn visible(tx: &mut sqlx::PgConnection, id: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM arconte_readings WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn arconte_readings_force_rls_with_the_policy_pair_and_are_add_and_read_only() {
    let pool = pool(1).await;
    let forced: bool = sqlx::query_scalar(
        "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class \
         WHERE oid = 'public.arconte_readings'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(forced);
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'arconte_readings' ORDER BY policyname",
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
            "SELECT has_table_privilege(current_user, 'public.arconte_readings', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "arconte_readings: {privilege}");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_reading_belongs_to_the_tenant_of_its_document() {
    let pool = pool(1).await;
    let (a, b) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let doc = document(&mut tx, a).await;
    let id = reading(&mut tx, a, doc).await.unwrap();
    assert_eq!(visible(&mut tx, id).await, 1);
    enter_tenant(&mut tx, b).await;
    assert_eq!(visible(&mut tx, id).await, 0, "invisible to globex");
    // Globex cannot hang a reading of its own on acme's document.
    let err = reading(&mut tx, b, doc)
        .await
        .expect_err("the document is of another tenant");
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
    drop(tx);

    let mut tx = tx_as(&pool, a).await;
    let err = reading(&mut tx, b, doc)
        .await
        .expect_err("a row of globex under acme's context");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
}
