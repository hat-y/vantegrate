//! What the Laboratory spends (L2, migration 0106): its rows are in the ledger like every AI
//! spend, but no query sees them except the Laboratory's own. Every write rolls back on drop.

use super::*;
use vantegrate_core_store::ai_usage::AiAppCap;
use vantegrate_core_store::lab_settings::{LabMonth, LabSettings};
use vantegrate_core_store::vantios::AiUsageEntry;
use vantegrate_core_store::{TenantContext, TenantTx};

async fn stores() -> (Store, TenantContext, TenantContext) {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    (store, acme, globex)
}

fn spend(source: &str, app: &str, user: Uuid, cost: Option<i64>) -> AiUsageEntry {
    AiUsageEntry {
        user_id: Some(user),
        run_id: None,
        source: source.into(),
        model: "vendor/m".into(),
        tokens_in: 1,
        tokens_cached: 0,
        tokens_out: 1,
        cost_micro_usd: cost.unwrap_or(0),
        app: app.into(),
        cost_known: cost.is_some(),
    }
}

async fn any_user(tx: &mut TenantTx) -> Uuid {
    sqlx::query_scalar("SELECT id FROM users ORDER BY id LIMIT 1")
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

/// Every figure the customer's pages and caps are made of.
async fn figures(tx: &mut TenantTx, user: Uuid) -> String {
    let mut out = Vec::new();
    for app in ["arconte", "sellium", "vantios"] {
        out.push(format!("{app} {}", tx.ai_app_stopped(app).await.unwrap()));
    }
    out.push(format!("{:?}", tx.ai_spend_month().await.unwrap()));
    out.push(format!(
        "{} {}",
        tx.ai_usage_month_to_date_micro_usd().await.unwrap(),
        tx.ai_usage_month_to_date_micro_usd_for_user(user)
            .await
            .unwrap()
    ));
    let raw: (i64, Option<i64>) =
        sqlx::query_as("SELECT count(*), sum(cost_micro_usd)::bigint FROM ai_usage_ledger")
            .fetch_one(&mut **tx)
            .await
            .unwrap();
    out.push(format!("{raw:?}"));
    out.join("\n")
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn what_the_laboratory_spends_moves_no_figure_and_no_cap_of_the_company() {
    let (store, acme, globex) = stores().await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let user = any_user(&mut tx).await;
    let cap = AiAppCap {
        cap_cents: 100_000,
        warn_at_percent: 80,
        on_limit: "pause".into(),
    };
    for app in ["arconte", "sellium", "vantios"] {
        tx.put_ai_app_cap(app, &cap, user).await.unwrap();
    }
    tx.insert_ai_usage(&spend("arconte_read", "arconte", user, Some(700)))
        .await
        .unwrap();
    let before = figures(&mut tx, user).await;
    let lab_before = tx.lab_month().await.unwrap();
    assert_eq!(
        figures(&mut tx, user).await,
        before,
        "asking changes nothing"
    );

    // More than every cap, under each application, with and without a cost.
    for app in ["arconte", "sellium", "vantios"] {
        tx.insert_ai_usage(&spend("lab_test", app, user, Some(5_000_000_000)))
            .await
            .unwrap();
    }
    tx.insert_ai_usage(&spend("lab_test", "arconte", user, None))
        .await
        .unwrap();
    assert_eq!(figures(&mut tx, user).await, before);
    assert_eq!(
        tx.lab_month().await.unwrap(),
        LabMonth {
            cost_micro_usd: lab_before.cost_micro_usd + 15_000_000_000,
            unknown_cost_uses: lab_before.unknown_cost_uses + 1,
        }
    );
    assert_eq!(
        figures(&mut tx, user).await,
        before,
        "hidden again afterwards"
    );
    drop(tx);

    // The control: the same money as a customer's use does stop the application.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.put_ai_app_cap("arconte", &cap, user).await.unwrap();
    tx.insert_ai_usage(&spend("arconte_read", "arconte", user, Some(5_000_000_000)))
        .await
        .unwrap();
    assert!(tx.ai_app_stopped("arconte").await.unwrap());
    drop(tx);

    let mut other = store.begin_tenant(&globex).await.unwrap();
    assert_eq!(other.lab_month().await.unwrap(), LabMonth::default());
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_settings_of_the_laboratory_stay_in_their_company() {
    let (store, acme, globex) = stores().await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let user = any_user(&mut tx).await;
    assert_eq!(tx.lab_settings().await.unwrap(), LabSettings::default());
    let mine = LabSettings {
        monthly_cap_cents: 0,
        warn_at_percent: 50,
        credential: Some("openrouter-lab".into()),
        max_test_cents: 25,
        margin_points: 3,
    };
    tx.put_lab_settings(&mine, user).await.unwrap();
    assert_eq!(tx.lab_settings().await.unwrap(), mine);
    let changed = LabSettings {
        credential: None,
        ..mine
    };
    tx.put_lab_settings(&changed, user).await.unwrap();
    assert_eq!(tx.lab_settings().await.unwrap(), changed);

    let theirs = "INSERT INTO lab_settings (tenant_id, monthly_cap_cents, warn_at_percent, updated_by) \
                  VALUES ($1, 1, 80, $2)";
    let err = sqlx::query(theirs)
        .bind(globex.id())
        .bind(user)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(
        err.as_database_error().unwrap().code().as_deref(),
        Some("42501"),
        "row-level security"
    );
    drop(tx);
    let pool = pool(1).await;
    let forced: bool = sqlx::query_scalar(
        "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class \
         WHERE oid = 'public.lab_settings'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(forced);
    for (privilege, expected) in [("SELECT", true), ("INSERT", true), ("DELETE", false)] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_table_privilege(current_user, 'public.lab_settings', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "{privilege}");
    }
}
