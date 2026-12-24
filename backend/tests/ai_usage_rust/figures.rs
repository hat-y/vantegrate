//! The figures of the month: the company, each application and one application add up.

use super::*;

fn by_app(page: &Value) -> Vec<(String, u64, u64, i64)> {
    page["byApp"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            (
                a["app"].as_str().unwrap().to_string(),
                a["uses"].as_u64().unwrap(),
                a["unknownCostUses"].as_u64().unwrap(),
                a["costMicroUsd"].as_i64().unwrap(),
            )
        })
        .collect()
}

fn by_kind(page: &Value) -> Vec<(String, u64, u64, i64)> {
    page["byKind"]
        .as_array()
        .unwrap()
        .iter()
        .map(|k| {
            (
                k["kind"].as_str().unwrap().to_string(),
                k["uses"].as_u64().unwrap(),
                k["unknownCostUses"].as_u64().unwrap(),
                k["costMicroUsd"].as_i64().unwrap(),
            )
        })
        .collect()
}

fn row(name: &str, uses: u64, unknown: u64, cost: i64) -> (String, u64, u64, i64) {
    (name.to_string(), uses, unknown, cost)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_company_and_its_applications_add_up_with_unknown_costs_told_apart() {
    let tenant = Tenant::new(&ALL_MODULES).await;
    let manager = tenant.manager().await;
    tenant
        .spend(Some("arconte"), "arconte_read", Some(9_000))
        .await;
    tenant.spend(Some("arconte"), "arconte_read", None).await;
    tenant
        .spend(Some("arconte"), "arconte_test", Some(1_000))
        .await;
    tenant.spend(Some("sellium"), "chat_bot", None).await;
    tenant
        .spend(Some("sellium"), "chat_summary", Some(300))
        .await;
    tenant.spend(None, "voice", Some(200)).await;
    tenant.spend(None, "embedding", Some(100)).await;
    tenant.spend(None, "playground", Some(50)).await;
    // An app that is neither of the two counts as VantiOS.
    tenant.spend(Some("setup"), "chat_web", Some(40)).await;
    // Rows from before the column take the app of the run's context.
    tenant.old_run_spend(manager.id, "Arconte", 500).await;
    tenant.old_run_spend(manager.id, "Compras", 10).await;
    // Last month is not this month.
    tenant
        .spend_at(
            Some("arconte"),
            "arconte_read",
            Some(77_000),
            first_day() - Duration::days(2),
        )
        .await;

    let page = tenant.get(&manager, USAGE).await;
    let page = page.ok();
    assert_eq!(page["app"], Value::Null);
    assert_eq!(page["costMicroUsd"], 11_200);
    assert_eq!(page["companyCostMicroUsd"], 11_200);
    assert_eq!(page["uses"], 11);
    assert_eq!(page["unknownCostUses"], 2);
    assert_eq!(
        by_app(page),
        [
            row("arconte", 4, 1, 10_500),
            row("vantios", 5, 0, 400),
            row("sellium", 2, 1, 300),
        ]
    );
    assert_eq!(
        by_kind(page),
        [
            row("document_reading", 2, 1, 9_000),
            row("model_comparison", 1, 0, 1_000),
            row("vantios", 3, 0, 550),
            row("chat_summary", 1, 0, 300),
            row("voice", 1, 0, 200),
            row("search", 1, 0, 100),
            row("playground", 1, 0, 50),
            row("customer_assistant", 1, 1, 0),
        ]
    );
    let month = page["monthStart"].as_str().unwrap();
    assert_eq!(
        page["byDay"],
        json!([{ "day": month, "costMicroUsd": 11_200 }])
    );
    assert!(page["today"].as_str().unwrap() >= month);
    assert!((28..=31).contains(&page["daysInMonth"].as_u64().unwrap()));

    let mut apps_total = 0;
    for (app, uses, unknown, cost) in by_app(page) {
        let one = tenant.get(&manager, &format!("{USAGE}?app={app}")).await;
        let one = one.ok();
        assert_eq!(one["app"], app.as_str());
        assert_eq!(one["costMicroUsd"], cost);
        assert_eq!(one["uses"], uses);
        assert_eq!(one["unknownCostUses"], unknown);
        assert_eq!(one["companyCostMicroUsd"], 11_200);
        assert_eq!(one["byApp"], json!([]));
        assert_eq!(by_kind(one).iter().map(|k| k.3).sum::<i64>(), cost, "{app}");
        assert_eq!(one["cap"], Value::Null);
        assert_eq!(one["generalCap"]["capCents"], 5_000);
        apps_total += cost;
    }
    assert_eq!(apps_total, 11_200);

    // The VantiOS consumption screen keeps its shape and reads the same apps of the old rows.
    let old = tenant.get(&manager, VANTIOS_USAGE).await;
    let old = old.ok();
    assert_eq!(old["monthToDateMicroUsd"], 11_200);
    let arconte = old["byApp"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["app"] == "arconte")
        .unwrap();
    assert_eq!(arconte["costMicroUsd"], 10_500);
    assert_eq!(arconte["uses"], 4);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn licensed_applications_are_listed_without_spend_and_others_only_with_it() {
    let tenant = Tenant::new(&["arconte"]).await;
    let manager = tenant.manager().await;
    let page = tenant.get(&manager, USAGE).await;
    assert_eq!(by_app(page.ok()), [row("arconte", 0, 0, 0)]);
    assert_eq!(page.ok()["byDay"], json!([]));
    assert_eq!(page.ok()["byKind"], json!([]));

    tenant.spend(Some("sellium"), "chat_bot", None).await;
    let page = tenant.get(&manager, USAGE).await;
    assert_eq!(
        by_app(page.ok()),
        [row("arconte", 0, 0, 0), row("sellium", 1, 1, 0)]
    );
}

/// While a deploy or a rollback lasts, the previous API version runs on the migrated database. Its
/// spend by app groups by an output column called `app`, which a ledger column of that name hides.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_spend_by_app_of_the_previous_version_still_runs() {
    sqlx::query(
        "SELECT lower(btrim(COALESCE(NULLIF(btrim(c.app_label), ''), t.app_slug))) AS app, \
                COUNT(*)::bigint, SUM(l.cost_micro_usd)::bigint \
         FROM ai_usage_ledger l \
         LEFT JOIN ai_run_contexts c ON c.run_id = l.run_id AND c.tenant_id = l.tenant_id \
         LEFT JOIN ai_threads t ON t.id = c.thread_id AND t.tenant_id = c.tenant_id \
         GROUP BY app ORDER BY SUM(l.cost_micro_usd) DESC, app NULLS LAST",
    )
    .fetch_all(&Tenant::new(&ALL_MODULES).await.pool)
    .await
    .unwrap();
}
