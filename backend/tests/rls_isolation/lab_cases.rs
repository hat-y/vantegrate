//! `lab_case_suppliers` and `lab_cases` (laboratorio L4a, migration 0107): forced RLS with the
//! policy pair, minimum grants, and a supplier that cannot be in two groups.

use super::vantios_grants::enter_tenant;
use super::*;

async fn supplier(
    tx: &mut sqlx::PgConnection,
    tenant: Uuid,
    key: &str,
    group: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO lab_case_suppliers (tenant_id, supplier_key, name_key, case_group) \
         VALUES ($1, $2, '', $3)",
    )
    .bind(tenant)
    .bind(key)
    .bind(group)
    .execute(&mut *tx)
    .await
    .map(|_| ())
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

async fn case(
    tx: &mut sqlx::PgConnection,
    tenant: Uuid,
    object: Uuid,
    user: Uuid,
    key: &str,
    sha: &str,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO lab_cases (id, tenant_id, object_id, file_name, content_type, size_bytes, \
           sha256, supplier_key, name_key, fields, lines, severe, origin, created_by, updated_by) \
         VALUES ($1, $2, $3, 'a.pdf', 'application/pdf', 1, repeat($6, 64), $5, '', '{}', '[]', \
           false, 'upload', $4, $4)",
    )
    .bind(id)
    .bind(tenant)
    .bind(object)
    .bind(user)
    .bind(key)
    .bind(sha)
    .execute(&mut *tx)
    .await
    .map(|_| id)
}

/// The case and the supplier of the test, as this transaction sees them.
async fn seen(tx: &mut sqlx::PgConnection, id: Uuid) -> i64 {
    sqlx::query_scalar(
        "SELECT (SELECT count(*) FROM lab_cases WHERE id = $1) \
         + (SELECT count(*) FROM lab_case_suppliers WHERE supplier_key = 'name:rls')",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .unwrap()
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
async fn the_cases_force_rls_with_the_policy_pair_and_minimal_grants() {
    let pool = pool(1).await;
    for (table, updatable) in [
        ("lab_case_suppliers", &["name_key", "case_group"][..]),
        (
            "lab_cases",
            &[
                "supplier_key",
                "name_key",
                "tax_digits",
                "invoice_key",
                "fields",
                "lines",
                "severe",
                "revision",
                "updated_by",
                "updated_at",
                "deleted_by",
                "deleted_at",
            ][..],
        ),
    ] {
        let forced: bool = sqlx::query_scalar(
            "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class \
             WHERE oid = ('public.' || $1)::regclass",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(forced, "{table}");
        let policies: Vec<(String, String)> = sqlx::query_as(
            "SELECT policyname, permissive FROM pg_policies \
             WHERE schemaname = 'public' AND tablename = $1 ORDER BY policyname",
        )
        .bind(table)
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
            let has: bool = sqlx::query_scalar("SELECT has_table_privilege(current_user, $1, $2)")
                .bind(table)
                .bind(privilege)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(has, expected, "{table}: {privilege}");
        }
        let may: Vec<String> = sqlx::query_scalar(
            "SELECT column_name::text FROM information_schema.columns \
             WHERE table_schema = 'public' AND table_name = $1 \
               AND has_column_privilege(current_user, $1, column_name::text, 'UPDATE') \
             ORDER BY ordinal_position",
        )
        .bind(table)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(may, updatable, "{table}");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_supplier_has_one_group_and_its_cases_stay_in_their_company() {
    let pool = pool(1).await;
    let (a, b) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    supplier(&mut tx, a, "name:rls", "improve").await.unwrap();
    let (file, user) = (object(&mut tx, a).await, user_of(&mut tx, a).await);
    let id = case(&mut tx, a, file, user, "name:rls", "b").await.unwrap();
    assert_eq!(seen(&mut tx, id).await, 2);
    enter_tenant(&mut tx, b).await;
    assert_eq!(seen(&mut tx, id).await, 0, "invisible to globex");
    // Globex cannot hang a case on acme's supplier nor file.
    let other = user_of(&mut tx, b).await;
    let err = case(&mut tx, b, file, other, "name:rls", "c")
        .await
        .expect_err("acme's");
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
    drop(tx);

    for (sql, code) in [
        // A second group for the same supplier.
        ("supplier", "23505"),
        // The same file twice among the live cases.
        ("file", "23505"),
        // A supplier that does not exist.
        ("orphan", "23503"),
    ] {
        let mut tx = tx_as(&pool, a).await;
        supplier(&mut tx, a, "name:rls", "improve").await.unwrap();
        let (file, user) = (object(&mut tx, a).await, user_of(&mut tx, a).await);
        case(&mut tx, a, file, user, "name:rls", "b").await.unwrap();
        let err = match sql {
            "supplier" => supplier(&mut tx, a, "name:rls", "reserved")
                .await
                .unwrap_err(),
            "file" => case(&mut tx, a, file, user, "name:rls", "b")
                .await
                .unwrap_err(),
            _ => case(&mut tx, a, file, user, "name:none", "d")
                .await
                .unwrap_err(),
        };
        assert_eq!(sqlstate(&err).as_deref(), Some(code), "{sql}: {err}");
    }

    let mut tx = tx_as(&pool, a).await;
    let err = supplier(&mut tx, b, "name:rls", "improve")
        .await
        .expect_err("a row of globex under acme's context");
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
}
