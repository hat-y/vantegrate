//! Per-action enablement of VantiOS (T14, S12): `ai_tenant_settings.enabled_actions` is empty for
//! a tenant that never enabled anything, only the known keys pass the CHECK, and the 0049
//! backfill keeps `arconte.approve_doc` (which worked in phase 1) for tenants holding the
//! `vantios` licence and for nobody else. Real Postgres as the app role; everything rolls back.

use super::*;
use sqlx::Acquire;

async fn enter_tenant(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>, tenant: Uuid) {
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut **tx)
        .await
        .unwrap();
}

fn backfill_sql() -> &'static str {
    include_str!("../../migrations/0049_vantios_enabled_actions.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0049")
}

async fn run_backfill(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>, tenant: Uuid) {
    sqlx::raw_sql(backfill_sql())
        .execute(&mut **tx)
        .await
        .unwrap();
    // The migration clears the tenant context at the end; restore it to read back.
    enter_tenant(tx, tenant).await;
}

/// The settings row of the tenant in context: `(row count, enabled_actions)`.
async fn settings_of(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
) -> Option<Vec<String>> {
    sqlx::query_scalar("SELECT enabled_actions FROM ai_tenant_settings WHERE tenant_id = $1")
        .bind(tenant)
        .fetch_optional(&mut **tx)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (migrated + seeded)"]
async fn a_new_settings_row_has_no_enabled_actions_and_the_check_only_takes_known_keys() {
    let acme = tenant_id(&pool(1).await, "acme").await;
    // The migrator (table owner) can start from "no row": the app role cannot delete.
    let pool = migrator_pool(1).await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    sqlx::query("DELETE FROM ai_tenant_settings WHERE tenant_id = $1")
        .bind(acme)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(settings_of(&mut tx, acme).await, None);
    sqlx::query("INSERT INTO ai_tenant_settings (tenant_id) VALUES ($1)")
        .bind(acme)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(settings_of(&mut tx, acme).await, Some(Vec::new()));
    for (label, keys) in [
        ("unknown key", vec!["orders.fly"]),
        ("repeated key", vec!["orders.ship", "orders.ship"]),
        ("empty key", vec![""]),
    ] {
        let mut attempt = tx.begin().await.unwrap();
        let err = sqlx::query("UPDATE ai_tenant_settings SET enabled_actions = $1")
            .bind(keys)
            .execute(&mut *attempt)
            .await
            .expect_err(label);
        assert_eq!(
            err.as_database_error().and_then(|e| e.code()).as_deref(),
            Some("23514"),
            "{label}"
        );
    }
    sqlx::query("UPDATE ai_tenant_settings SET enabled_actions = $1")
        .bind(vec!["orders.ship", "arconte.approve_doc"])
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(
        settings_of(&mut tx, acme).await,
        Some(vec![
            "orders.ship".to_string(),
            "arconte.approve_doc".to_string()
        ])
    );
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0049_gives_approve_doc_to_a_licensed_tenant_once_whether_or_not_it_had_settings()
{
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let licensed: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'vantios'",
    )
    .bind(acme)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(licensed, 1, "acme must hold the vantios licence");

    // Whatever acme has now, put it in the two starting points of a real database: no row...
    // (the app role cannot delete, so the "no row" start is the first run only when absent).
    let had_row = settings_of(&mut tx, acme).await.is_some();
    if !had_row {
        run_backfill(&mut tx, acme).await;
        assert_eq!(
            settings_of(&mut tx, acme).await,
            Some(vec!["arconte.approve_doc".to_string()]),
            "a licensed tenant without settings gets a row with approve_doc"
        );
        let (enabled, budget): (bool, i64) = sqlx::query_as(
            "SELECT enabled, monthly_budget_cents FROM ai_tenant_settings WHERE tenant_id = $1",
        )
        .bind(acme)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        assert_eq!(
            (enabled, budget),
            (true, 5000),
            "the row carries the store defaults"
        );
    }
    // ...and an existing row with other keys, or with none.
    sqlx::query("UPDATE ai_tenant_settings SET enabled_actions = '{}'")
        .execute(&mut *tx)
        .await
        .unwrap();
    for round in 0..2 {
        run_backfill(&mut tx, acme).await;
        assert_eq!(
            settings_of(&mut tx, acme).await,
            Some(vec!["arconte.approve_doc".to_string()]),
            "round {round}: added once, never repeated"
        );
    }
    sqlx::query("UPDATE ai_tenant_settings SET enabled_actions = ARRAY['orders.ship']")
        .execute(&mut *tx)
        .await
        .unwrap();
    run_backfill(&mut tx, acme).await;
    assert_eq!(
        settings_of(&mut tx, acme).await,
        Some(vec![
            "orders.ship".to_string(),
            "arconte.approve_doc".to_string()
        ]),
        "an existing choice is kept and approve_doc is added"
    );
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (migrated + seeded)"]
async fn migration_0049_gives_nothing_to_a_tenant_without_the_vantios_licence() {
    let acme = tenant_id(&pool(1).await, "acme").await;
    let pool = migrator_pool(1).await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    // The app role cannot delete licences; the migrator (table owner) can, inside this transaction.
    sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'vantios'")
        .bind(acme)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("DELETE FROM ai_tenant_settings WHERE tenant_id = $1")
        .bind(acme)
        .execute(&mut *tx)
        .await
        .unwrap();
    for round in 0..2 {
        run_backfill(&mut tx, acme).await;
        assert_eq!(
            settings_of(&mut tx, acme).await,
            None,
            "round {round}: no licence, no settings row and no actions"
        );
    }
    // A row that exists without the licence is not touched either.
    sqlx::query("INSERT INTO ai_tenant_settings (tenant_id) VALUES ($1)")
        .bind(acme)
        .execute(&mut *tx)
        .await
        .unwrap();
    run_backfill(&mut tx, acme).await;
    assert_eq!(settings_of(&mut tx, acme).await, Some(Vec::new()));
    // Rolled back on drop (including the licence removal).
}
