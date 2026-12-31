//! `lab_tests`, `lab_test_cases` and `lab_trials` (laboratorio L5b, migration 0109): forced RLS
//! with the policy pair, minimum grants, one running test per company, a reading written once.

use super::*;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::lab_tests::{LabTrialEnd, NewLabTest};

const TABLES: [(&str, &[&str]); 3] = [
    (
        "lab_tests",
        &[
            "status",
            "stop_requested_at",
            "verdict",
            "reason",
            "result",
            "finished_at",
        ],
    ),
    ("lab_test_cases", &["fiscal_status", "fiscal_codes"]),
    (
        "lab_trials",
        &[
            "state",
            "refusals",
            "not_before",
            "passed",
            "serious",
            "silent",
            "sent_to_review",
            "failed",
            "fields",
            "lines",
            "error",
            "provider",
            "latency_ms",
            "charged",
            "cost_micro_usd",
            "file_since",
        ],
    ),
];

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_tests_of_the_laboratory_force_rls_with_minimal_grants() {
    let pool = pool(1).await;
    for (table, updatable) in TABLES {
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

static MODELS: std::sync::LazyLock<Vec<String>> =
    std::sync::LazyLock::new(|| vec!["c/d".to_string(), "e/f".to_string()]);

async fn enter(tx: &mut TenantTx, tenant: Uuid) {
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut **tx)
        .await
        .unwrap();
}

/// Nothing is committed: every transaction rolls back on drop.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_test_stays_in_its_company_and_a_reading_is_written_once() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let user: Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY id LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let object = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO stored_objects (id, tenant_id, module_key, object_key, content_type, \
           size_bytes, sha256) \
         VALUES ($1, $2, 'arconte', $2::text || '/arconte/' || $1::text, 'application/pdf', 1, \
           repeat('a', 64))",
    )
    .bind(object)
    .bind(acme.id())
    .execute(&mut *tx)
    .await
    .unwrap();
    let supplier = tx.insert_lab_supplier("reserved").await.unwrap();
    let case = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO lab_cases (id, tenant_id, object_id, file_name, content_type, size_bytes, \
           sha256, supplier_id, name_key, fields, lines, severe, origin, created_by, updated_by) \
         VALUES ($1, $2, $3, 'a.pdf', 'application/pdf', 1, repeat('e', 64), $4, '', '{}', '[]', \
           false, 'upload', $5, $5)",
    )
    .bind(case)
    .bind(acme.id())
    .bind(object)
    .bind(supplier)
    .bind(user)
    .execute(&mut *tx)
    .await
    .unwrap();
    // Whatever another suite left running in acme is out of the way inside this transaction.
    sqlx::query(
        "UPDATE lab_tests SET status = 'stopped', verdict = 'undecided', reason = 'not-finished', \
           result = '{}', finished_at = now() WHERE status = 'running'",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    let id = Uuid::now_v7();
    let new = |id| NewLabTest {
        id,
        used_model: "a/b",
        models: &MODELS,
        case_group: "reserved",
        picked: None,
        from_test: None,
        max_cost_cents: 100,
        settings: "{}",
        actor: user,
        instructions: None,
        current_rules: "- r",
    };
    tx.insert_lab_test(&new(id)).await.unwrap();
    let cases = tx.lab_selected_cases(Some("reserved"), None).await.unwrap();
    assert!(cases.iter().any(|c| c.0 == case));
    tx.copy_lab_cases(id, &[case]).await.unwrap();
    tx.insert_lab_trials(id, &[(case, false, 0)], 1..=1)
        .await
        .unwrap();
    let trial = tx.lab_trials(id, Some(case)).await.unwrap()[0].id;
    let done = LabTrialEnd {
        state: "failed",
        ..Default::default()
    };
    assert!(
        !tx.end_lab_trial(trial, &done).await.unwrap(),
        "not started"
    );
    tx.start_lab_trials(&[trial]).await.unwrap();
    assert!(tx.end_lab_trial(trial, &done).await.unwrap());
    assert!(
        !tx.end_lab_trial(trial, &done).await.unwrap(),
        "written once"
    );

    enter(&mut tx, globex.id()).await;
    let seen: i64 = sqlx::query_scalar(
        "SELECT (SELECT count(*) FROM lab_tests WHERE id = $1) \
         + (SELECT count(*) FROM lab_test_cases WHERE test_id = $1) \
         + (SELECT count(*) FROM lab_trials WHERE test_id = $1)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(seen, 0, "invisible to globex");
    enter(&mut tx, acme.id()).await;
    // One running test per company.
    let err = tx.insert_lab_test(&new(Uuid::now_v7())).await.unwrap_err();
    assert!(err.to_string().contains("lab_tests_one_running"), "{err}");
}
