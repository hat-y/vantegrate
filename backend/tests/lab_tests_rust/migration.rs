//! Migration 0116 over a database that already holds a test of the first version in each state.

use std::borrow::Cow;

use sqlx::{Connection, PgConnection};

use super::support::env;

const OLD_TEST: &str = "INSERT INTO lab_tests (id, tenant_id, used_model, tried_model, \
    case_group, max_cost_cents, settings, created_by) \
    VALUES ($1, $2, 'a/used', 'b/tried', 'reserved', 500, '{}', $3)";

/// A throwaway database migrated up to 0109, filled with the statements of the first version, then
/// migrated: what was there stays, and those statements still work.
#[tokio::test]
#[ignore = "requires TENANCY_ADMIN_DATABASE_URL (superuser)"]
async fn the_stored_tests_survive_the_migration_and_the_first_version_still_writes() {
    let admin = env("TENANCY_ADMIN_DATABASE_URL");
    let mut server = PgConnection::connect(&admin).await.unwrap();
    let name = format!("lab_mig_{}", uuid::Uuid::now_v7().simple());
    sqlx::query(&format!("CREATE DATABASE {name}"))
        .execute(&mut server)
        .await
        .unwrap();
    let base = admin.rsplit_once('/').unwrap().0;
    let mut db = PgConnection::connect(&format!("{base}/{name}"))
        .await
        .unwrap();
    // What `db/harden_database.sql` creates and a migration asks for.
    sqlx::query("CREATE EXTENSION vector WITH SCHEMA public")
        .execute(&mut db)
        .await
        .unwrap();
    let all = sqlx::migrate!("../migrations");
    let mut before = sqlx::migrate!("../migrations");
    before.migrations = Cow::Owned(
        all.migrations
            .iter()
            .filter(|m| m.version < 110)
            .cloned()
            .collect(),
    );
    before.run(&mut db).await.unwrap();

    let id = || uuid::Uuid::now_v7();
    let (tenant, user, object, supplier, case) = (id(), id(), id(), id(), id());
    for (sql, binds) in [
        (
            "INSERT INTO tenants (id, slug, name) VALUES ($1, 'mig', 'mig')",
            vec![tenant],
        ),
        (
            "INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) \
             VALUES ($1, $2, 'mig@example.test', 'x', 'Mig', true)",
            vec![user, tenant],
        ),
        (
            "INSERT INTO stored_objects (id, tenant_id, module_key, object_key, content_type, \
               size_bytes, sha256) VALUES ($1, $2, 'arconte', $2::text || '/arconte/' || $1::text, \
               'application/pdf', 1, repeat('a', 64))",
            vec![object, tenant],
        ),
        (
            "INSERT INTO lab_case_suppliers (id, tenant_id, case_group) \
             VALUES ($1, $2, 'reserved')",
            vec![supplier, tenant],
        ),
        (
            "INSERT INTO lab_cases (id, tenant_id, object_id, file_name, content_type, \
               size_bytes, sha256, supplier_id, name_key, fields, lines, severe, origin, \
               created_by, updated_by) VALUES ($1, $2, $3, 'a.pdf', 'application/pdf', 1, \
               repeat('e', 64), $4, '', '{}', '[]', false, 'upload', $5, $5)",
            vec![case, tenant, object, supplier, user],
        ),
    ] {
        let mut query = sqlx::query(sql);
        for bind in binds {
            query = query.bind(bind);
        }
        query.execute(&mut db).await.unwrap();
    }
    let old = async |db: &mut PgConnection, status: &str| {
        let test = id();
        sqlx::query(OLD_TEST)
            .bind(test)
            .bind(tenant)
            .bind(user)
            .execute(&mut *db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO lab_test_cases (tenant_id, test_id, case_id, position, invoice, severe, \
               fields, lines, object_id, file_name, content_type) \
             VALUES ($1, $2, $3, 1, 'i', false, '{}', '[]', $4, 'a.pdf', 'application/pdf')",
        )
        .bind(tenant)
        .bind(test)
        .bind(case)
        .bind(object)
        .execute(&mut *db)
        .await
        .unwrap();
        for tried in [false, true] {
            sqlx::query(
                "INSERT INTO lab_trials (id, tenant_id, test_id, case_id, tried, number) \
                 VALUES ($1, $2, $3, $4, $5, 1)",
            )
            .bind(id())
            .bind(tenant)
            .bind(test)
            .bind(case)
            .bind(tried)
            .execute(&mut *db)
            .await
            .unwrap();
        }
        if status != "running" {
            sqlx::query(
                "UPDATE lab_tests SET status = $2, verdict = 'undecided', \
                   reason = 'few-invoices', result = '{\"comparable\": 1}', finished_at = now() \
                 WHERE id = $1",
            )
            .bind(test)
            .bind(status)
            .execute(&mut *db)
            .await
            .unwrap();
        }
    };
    for status in ["finished", "stopped", "running"] {
        old(&mut db, status).await;
    }

    all.run(&mut db).await.unwrap();

    let kept: Vec<(String, String, i64, bool, i64, Option<String>)> = sqlx::query_as(
        "SELECT t.status, t.tried_model, cardinality(t.more_models)::int8, \
           t.picked IS NULL AND t.from_test IS NULL, \
           (SELECT count(*) FROM lab_trials r WHERE r.test_id = t.id AND r.candidate = 0 \
              AND r.file_since IS NULL), t.result->>'comparable' \
         FROM lab_tests t ORDER BY t.created_at",
    )
    .fetch_all(&mut db)
    .await
    .unwrap();
    let row = |status: &str, result: Option<&str>| {
        let result = result.map(str::to_string);
        (
            status.to_string(),
            "b/tried".to_string(),
            0,
            true,
            2,
            result,
        )
    };
    assert_eq!(
        kept,
        [
            row("finished", Some("1")),
            row("stopped", Some("1")),
            row("running", None),
        ]
    );
    // The first version still writes while the deploy lasts (one running test per company).
    sqlx::query(
        "UPDATE lab_tests SET status = 'stopped', verdict = 'undecided', \
           reason = 'not-finished', result = '{}', finished_at = now() WHERE status = 'running'",
    )
    .execute(&mut db)
    .await
    .unwrap();
    old(&mut db, "finished").await;

    db.close().await.unwrap();
    sqlx::query(&format!("DROP DATABASE {name} WITH (FORCE)"))
        .execute(&mut server)
        .await
        .unwrap();
}
