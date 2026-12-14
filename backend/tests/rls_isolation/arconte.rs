//! Arconte history (T39, migration 0023): `arconte_runs` and `arconte_run_results` force RLS with
//! the policy pair, stay inside their tenant, are append-only for the app role (SELECT and INSERT
//! only), keep results inside the run's tenant, and refuse rows that break their CHECKs. The store
//! functions (`insert_arconte_run`, `list_arconte_runs`, `find_arconte_run`) run in the tenant
//! transaction.

use super::*;
use chrono::Utc;
use vantegrate_core_store::arconte::{NewArconteResult, NewArconteRun};

type Tx = sqlx::Transaction<'static, sqlx::Postgres>;

async fn a_user(tx: &mut Tx, tenant: Uuid) -> Uuid {
    sqlx::query_scalar("SELECT id FROM users WHERE tenant_id = $1 ORDER BY email LIMIT 1")
        .bind(tenant)
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

async fn run_row(
    tx: &mut Tx,
    tenant: Uuid,
    user: Uuid,
    models: &[&str],
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    let models: Vec<String> = models.iter().map(|m| m.to_string()).collect();
    sqlx::query(
        "INSERT INTO arconte_runs (id, tenant_id, run_ts, prompt, models, created_by) \
         VALUES ($1, $2, now(), '', $3, $4)",
    )
    .bind(id)
    .bind(tenant)
    .bind(models)
    .bind(user)
    .execute(&mut **tx)
    .await?;
    Ok(id)
}

async fn result_row(
    tx: &mut Tx,
    tenant: Uuid,
    run: Uuid,
    position: i16,
    extra: &str,
) -> Result<(), sqlx::Error> {
    // `extra` is "is_error, response, latency_ms, cost_usd" as SQL literals.
    let sql = format!(
        "INSERT INTO arconte_run_results \
           (id, tenant_id, run_id, ordinal, model, is_error, response, latency_ms, cost_usd) \
         SELECT $1, $2, $3, $4, 'm/x', {extra}"
    );
    sqlx::query(&sql)
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(run)
        .bind(position)
        .execute(&mut **tx)
        .await
        .map(|_| ())
}

const OK: &str = "false, '{\"a\":1}'::jsonb, 10, 0.5";

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn arconte_tables_force_rls_with_the_policy_pair_and_append_only_grants() {
    let pool = pool(1).await;
    for table in ["arconte_runs", "arconte_run_results"] {
        let row = sqlx::query(
            "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class WHERE oid = $1::regclass",
        )
        .bind(format!("public.{table}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(
            row.get::<bool, _>("on_") && row.get::<bool, _>("forced"),
            "{table}"
        );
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
                ("tenant_isolation".to_string(), "RESTRICTIVE".to_string())
            ],
            "{table}"
        );
        for (privilege, expected) in [
            ("SELECT", true),
            ("INSERT", true),
            ("UPDATE", false),
            ("DELETE", false),
            ("TRUNCATE", false),
        ] {
            let has: bool = sqlx::query_scalar("SELECT has_table_privilege(current_user, $1, $2)")
                .bind(format!("public.{table}"))
                .bind(privilege)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(has, expected, "{table} {privilege}");
        }
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_never_sees_or_writes_another_tenants_runs_or_results() {
    let pool = pool(1).await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );

    let mut tx = tx_as(&pool, acme).await;
    let user = a_user(&mut tx, acme).await;
    let run = run_row(&mut tx, acme, user, &["m/x"]).await.unwrap();
    result_row(&mut tx, acme, run, 0, OK).await.unwrap();
    tx.commit().await.unwrap();

    // A row stamped with another tenant is refused by the WITH CHECK (42501).
    let mut tx = tx_as(&pool, acme).await;
    let err = run_row(&mut tx, globex, user, &["m/x"]).await.unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx);
    let mut tx = tx_as(&pool, acme).await;
    let err = result_row(&mut tx, globex, run, 1, OK).await.unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");

    // Globex sees nothing of acme's, also not by id.
    drop(tx);
    let mut tx = tx_as(&pool, globex).await;
    for table in ["arconte_runs", "arconte_run_results"] {
        let n: i64 = sqlx::query_scalar(&format!(
            "SELECT count(*) FROM {table} WHERE tenant_id <> $1"
        ))
        .bind(globex)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        assert_eq!(n, 0, "{table}");
    }
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM arconte_runs WHERE id = $1")
        .bind(run)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 0);
    // A globex result cannot hang from acme's run: the composite FK includes the tenant.
    let globex_user = a_user(&mut tx, globex).await;
    let _ = globex_user;
    let err = result_row(&mut tx, globex, run, 1, OK).await.unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{err}");
    drop(tx);

    // Without app.tenant_id there are no rows at all.
    for table in ["arconte_runs", "arconte_run_results"] {
        let n: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(n, 0, "{table}");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn history_is_append_only_for_the_app_role() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, acme).await;
    let user = a_user(&mut tx, acme).await;
    let run = run_row(&mut tx, acme, user, &["m/x"]).await.unwrap();
    result_row(&mut tx, acme, run, 0, OK).await.unwrap();
    tx.commit().await.unwrap();
    for sql in [
        "DELETE FROM arconte_runs WHERE id = $1",
        "UPDATE arconte_runs SET prompt = 'x' WHERE id = $1",
        "DELETE FROM arconte_run_results WHERE run_id = $1",
        "UPDATE arconte_run_results SET is_error = true WHERE run_id = $1",
    ] {
        let mut tx = tx_as(&pool, acme).await;
        let err = sqlx::query(sql)
            .bind(run)
            .execute(&mut *tx)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{sql}: {err}");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn rows_that_break_the_constraints_are_refused() {
    let pool = pool(1).await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, acme).await;
    let user = a_user(&mut tx, acme).await;
    drop(tx);
    let globex_user = {
        let mut tx = tx_as(&pool, globex).await;
        a_user(&mut tx, globex).await
    };

    // models: 1..=4 entries; a creator from another tenant is not a user of this one.
    for models in [&[][..], &["a", "b", "c", "d", "e"][..]] {
        let mut tx = tx_as(&pool, acme).await;
        let err = run_row(&mut tx, acme, user, models).await.unwrap_err();
        assert_eq!(
            sqlstate(&err).as_deref(),
            Some("23514"),
            "{models:?}: {err}"
        );
    }
    let mut tx = tx_as(&pool, acme).await;
    let err = run_row(&mut tx, acme, globex_user, &["m/x"])
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23503"),
        "foreign creator: {err}"
    );

    drop(tx);
    let mut tx = tx_as(&pool, acme).await;
    let run = run_row(&mut tx, acme, user, &["m/x", "m/y"]).await.unwrap();
    result_row(&mut tx, acme, run, 0, OK).await.unwrap();
    // Duplicate position in a run.
    let err = result_row(&mut tx, acme, run, 0, OK).await.unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23505"), "{err}");
    drop(tx);

    for (what, position, extra) in [
        ("position out of range", 4, OK),
        ("negative latency", 1, "false, '{}'::jsonb, -1, 0.5"),
        ("negative cost", 1, "false, '{}'::jsonb, 1, -0.5"),
        (
            "cost over numeric(12,8)",
            1,
            "false, '{}'::jsonb, 1, 100000",
        ),
        ("error with a response", 1, "true, '{}'::jsonb, 1, 0.5"),
        (
            "success without a response",
            1,
            "false, NULL::jsonb, 1, 0.5",
        ),
    ] {
        let mut tx = tx_as(&pool, acme).await;
        let run = run_row(&mut tx, acme, user, &["m/x"]).await.unwrap();
        let err = result_row(&mut tx, acme, run, position, extra)
            .await
            .unwrap_err();
        let state = sqlstate(&err);
        // 22003 is numeric overflow (the cost cap), the rest are CHECK violations.
        let expected = if what.starts_with("cost over") {
            "22003"
        } else {
            "23514"
        };
        assert_eq!(state.as_deref(), Some(expected), "{what}: {err}");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn costs_stay_exact_decimals_and_created_at_follows_insert_order() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, acme).await;
    let user = a_user(&mut tx, acme).await;
    let run = run_row(&mut tx, acme, user, &["m/x", "m/y"]).await.unwrap();
    result_row(&mut tx, acme, run, 0, "false, '{}'::jsonb, 1, 0.12345678")
        .await
        .unwrap();
    result_row(&mut tx, acme, run, 1, "false, '{}'::jsonb, 1, 0.1")
        .await
        .unwrap();
    let costs: Vec<String> = sqlx::query_scalar(
        "SELECT cost_usd::text FROM arconte_run_results WHERE run_id = $1 ORDER BY ordinal",
    )
    .bind(run)
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(costs, ["0.12345678", "0.10000000"]);
    // clock_timestamp(): rows of ONE transaction still get increasing created_at (now() would tie).
    let ordered: bool = sqlx::query_scalar(
        "SELECT (SELECT created_at FROM arconte_run_results WHERE run_id = $1 AND ordinal = 0) \
              < (SELECT created_at FROM arconte_run_results WHERE run_id = $1 AND ordinal = 1)",
    )
    .bind(run)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert!(ordered);
    let (run_created, now): (chrono::DateTime<Utc>, chrono::DateTime<Utc>) =
        sqlx::query_as("SELECT created_at, now() FROM arconte_runs WHERE id = $1")
            .bind(run)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert!(
        run_created > now,
        "created_at is clock_timestamp(), after the transaction start"
    );
}

fn new_run(user: Uuid, models: &[&str], results: Vec<NewArconteResult>) -> NewArconteRun {
    NewArconteRun {
        id: Uuid::now_v7(),
        run_ts: Utc::now(),
        prompt: "p".into(),
        schema_hint: Some("h".into()),
        models: models.iter().map(|m| m.to_string()).collect(),
        created_by: user,
        results,
    }
}

fn outcome(position: i16, model: &str, failed: bool) -> NewArconteResult {
    NewArconteResult {
        position,
        model: model.into(),
        response: (!failed).then(|| serde_json::json!({"total": 1})),
        error: failed.then(|| "boom".to_string()),
        latency_ms: Some(5),
        prompt_tokens: Some(1),
        completion_tokens: Some(2),
        cost_usd: (!failed).then(|| "0.00120000".to_string()),
        is_error: failed,
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn store_functions_insert_list_and_find_inside_the_tenant_for_the_creator_only() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store
        .find_active_tenant("acme")
        .await
        .unwrap()
        .expect("acme");
    let globex = store
        .find_active_tenant("globex")
        .await
        .unwrap()
        .expect("globex");
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let users: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM users ORDER BY email LIMIT 2")
        .fetch_all(&mut *tx)
        .await
        .unwrap();
    drop(tx);
    let (me, other) = (users[0], users[1]);

    let first = new_run(
        me,
        &["a/1", "b/2"],
        vec![outcome(0, "a/1", false), outcome(1, "b/2", true)],
    );
    let second = new_run(me, &["c/3"], vec![outcome(0, "c/3", false)]);
    let theirs = new_run(other, &["d/4"], vec![outcome(0, "d/4", false)]);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    for run in [&first, &second, &theirs] {
        tx.insert_arconte_run(run).await.unwrap();
    }
    tx.commit().await.unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    // Newest first, only the creator's, capped.
    let listed = tx.list_arconte_runs(me, 50).await.unwrap();
    let ids: Vec<Uuid> = listed.iter().map(|r| r.id).collect();
    // Other tests in this file insert runs for the same user in parallel, so only the relative
    // order of this test's own runs is pinned.
    let mine: Vec<Uuid> = ids
        .iter()
        .copied()
        .filter(|id| *id == first.id || *id == second.id)
        .collect();
    assert_eq!(mine, vec![second.id, first.id], "{ids:?}");
    assert!(!ids.contains(&theirs.id));
    let capped = tx.list_arconte_runs(me, 1).await.unwrap();
    assert_eq!(capped.len(), 1);
    assert_eq!(capped[0].created_by, me);

    let (run, results) = tx
        .find_arconte_run(first.id, me)
        .await
        .unwrap()
        .expect("found");
    assert_eq!(
        (run.prompt.as_str(), run.schema_hint.as_deref()),
        ("p", Some("h"))
    );
    assert_eq!(run.models, ["a/1", "b/2"]);
    assert_eq!(run.created_by, me);
    assert_eq!(
        results.iter().map(|r| r.model.as_str()).collect::<Vec<_>>(),
        ["a/1", "b/2"]
    );
    assert_eq!(results[0].cost_usd.as_deref(), Some("0.00120000"));
    assert_eq!(
        results[0].response.as_deref().map(|r| r.replace(' ', "")),
        Some("{\"total\":1}".to_string())
    );
    assert_eq!(
        (
            results[1].is_error,
            results[1].error.as_deref(),
            &results[1].response
        ),
        (true, Some("boom"), &None)
    );
    // Not the creator: not found (indistinguishable from unknown).
    assert!(
        tx.find_arconte_run(first.id, other)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        tx.find_arconte_run(Uuid::now_v7(), me)
            .await
            .unwrap()
            .is_none()
    );
    drop(tx);

    // Another tenant finds nothing, whoever it asks as.
    let mut tx = store.begin_tenant(&globex).await.unwrap();
    for who in [me, other] {
        assert!(tx.find_arconte_run(first.id, who).await.unwrap().is_none());
        assert!(tx.list_arconte_runs(who, 50).await.unwrap().is_empty());
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_run_whose_results_fail_to_insert_leaves_no_header_behind() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store
        .find_active_tenant("acme")
        .await
        .unwrap()
        .expect("acme");
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let me: Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY email LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    // Two results at the same position: the second insert fails, the caller drops the transaction.
    let broken = new_run(
        me,
        &["a/1", "b/2"],
        vec![outcome(0, "a/1", false), outcome(0, "b/2", false)],
    );
    assert!(tx.insert_arconte_run(&broken).await.is_err());
    drop(tx);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert!(tx.find_arconte_run(broken.id, me).await.unwrap().is_none());
}
