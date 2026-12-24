//! Changing caps: who may, which scope exists, what is refused, what is audited, and that no cap
//! (`null`) is not a cap of 0.

use super::*;

const VIEW: &str = "tool.vantios-usage:execute";

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn one_of_the_three_licences_opens_the_routes_and_none_of_them_refuses() {
    for module in ALL_MODULES {
        let tenant = Tenant::new(&[module]).await;
        let manager = tenant.manager().await;
        tenant.get(&manager, USAGE).await.ok();
        tenant
            .put(&manager, &cap_path("general"), cap(100, 80, "pause"))
            .await
            .ok();
    }
    let tenant = Tenant::new(&["sellium-orders"]).await;
    let manager = tenant.manager().await;
    tenant
        .get(&manager, USAGE)
        .await
        .refused(403, "MODULE_NOT_LICENSED");
    tenant
        .put(&manager, &cap_path("general"), cap(100, 80, "pause"))
        .await
        .refused(403, "MODULE_NOT_LICENSED");
    tenant
        .delete(&manager, &cap_path("general"))
        .await
        .refused(403, "MODULE_NOT_LICENSED");
    assert_eq!(tenant.general_row().await, None);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_usage_tool_reads_and_only_setup_manage_changes() {
    let tenant = Tenant::new(&ALL_MODULES).await;
    let manager = tenant.manager().await;
    let viewer = tenant.user(&[VIEW]).await;
    let other = tenant.user(&["tool.vantios:execute"]).await;

    tenant
        .call(Method::GET, USAGE, None, None)
        .await
        .status(401);
    tenant.get(&other, USAGE).await.refused(403, "FORBIDDEN");
    assert_eq!(tenant.get(&viewer, USAGE).await.ok()["canChange"], false);
    assert_eq!(tenant.get(&manager, USAGE).await.ok()["canChange"], true);
    for who in [&viewer, &other] {
        for scope in ["general", "arconte"] {
            tenant
                .put(who, &cap_path(scope), cap(100, 80, "pause"))
                .await
                .refused(403, "FORBIDDEN");
            tenant
                .delete(who, &cap_path(scope))
                .await
                .refused(403, "FORBIDDEN");
        }
    }
    assert_eq!(tenant.general_row().await, None);
    assert!(tenant.app_caps().await.is_empty());
    assert!(tenant.audit().await.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_scope_of_an_app_without_its_licence_or_unknown_is_not_found() {
    let tenant = Tenant::new(&["arconte"]).await;
    let manager = tenant.manager().await;
    for scope in ["sellium", "vantios", "otra"] {
        tenant
            .get(&manager, &format!("{USAGE}?app={scope}"))
            .await
            .status(404);
        tenant
            .put(&manager, &cap_path(scope), cap(100, 80, "pause"))
            .await
            .status(404);
        tenant.delete(&manager, &cap_path(scope)).await.status(404);
    }
    tenant
        .get(&manager, &format!("{USAGE}?app=general"))
        .await
        .status(404);
    assert!(tenant.app_caps().await.is_empty());
    assert!(tenant.audit().await.is_empty());
    tenant
        .get(&manager, &format!("{USAGE}?app=arconte"))
        .await
        .ok();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_app_cap_is_saved_audited_once_and_removed_once() {
    let tenant = Tenant::new(&ALL_MODULES).await;
    let manager = tenant.manager().await;
    let path = cap_path("arconte");
    let saved = cap(2_000, 70, "warn");
    for _ in 0..2 {
        assert_eq!(
            *tenant.put(&manager, &path, saved.clone()).await.ok(),
            saved
        );
    }
    let audit = tenant.audit().await;
    assert_eq!(audit.len(), 1, "{audit:?}");
    assert_eq!(
        audit[0],
        (
            "update".into(),
            "ai-cap-arconte".into(),
            None,
            Some(saved.clone())
        )
    );
    let page = tenant.get(&manager, &format!("{USAGE}?app=arconte")).await;
    assert_eq!(page.ok()["cap"], saved);

    let stricter = cap(2_000, 70, "pause");
    tenant.put(&manager, &path, stricter.clone()).await.ok();
    assert_eq!(
        tenant.app_caps().await,
        [("arconte".to_string(), 2_000, 70, "pause".to_string())]
    );
    assert_eq!(tenant.audit().await[1].2, Some(saved));

    for _ in 0..2 {
        tenant.delete(&manager, &path).await.status(204);
    }
    assert!(tenant.app_caps().await.is_empty());
    let audit = tenant.audit().await;
    assert_eq!(audit.len(), 3, "{audit:?}");
    assert_eq!(
        audit[2],
        (
            "delete".into(),
            "ai-cap-arconte".into(),
            Some(stricter),
            None
        )
    );
    let page = tenant.get(&manager, &format!("{USAGE}?app=arconte")).await;
    assert_eq!(page.ok()["cap"], Value::Null);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn no_cap_is_not_a_cap_of_zero_and_who_never_saved_keeps_fifty_dollars() {
    let tenant = Tenant::new(&ALL_MODULES).await;
    let manager = tenant.manager().await;
    let defaults = cap(5_000, 80, "degrade");
    let page = tenant.get(&manager, USAGE).await;
    assert_eq!(page.ok()["cap"], defaults);
    assert_eq!(page.ok()["generalCap"], defaults);
    // Saving what is already in force writes nothing.
    tenant
        .put(&manager, &cap_path("general"), defaults.clone())
        .await
        .ok();
    assert_eq!(tenant.general_row().await, None);
    assert!(tenant.audit().await.is_empty());

    for _ in 0..2 {
        tenant
            .delete(&manager, &cap_path("general"))
            .await
            .status(204);
    }
    assert_eq!(
        tenant.general_row().await,
        Some((None, 80, "degrade".to_string()))
    );
    let audit = tenant.audit().await;
    assert_eq!(audit.len(), 1, "{audit:?}");
    assert_eq!(
        audit[0],
        (
            "delete".into(),
            "ai-cap-general".into(),
            Some(defaults),
            None
        )
    );
    let page = tenant.get(&manager, USAGE).await;
    assert_eq!(page.ok()["cap"], Value::Null);
    assert_eq!(page.ok()["generalCap"], Value::Null);
    let settings = tenant.get(&manager, SETTINGS).await;
    assert_eq!(settings.ok()["monthlyBudgetCents"], Value::Null);

    tenant.spend(None, "chat_web", Some(20_000)).await;
    let usage = tenant.get(&manager, VANTIOS_USAGE).await;
    let usage = usage.ok();
    assert_eq!(usage["budgetCents"], Value::Null);
    assert_eq!(usage["percent"], 0);
    assert_eq!(usage["overWarning"], false);
    assert_eq!(usage["monthToDateMicroUsd"], 20_000);

    let zero = cap(0, 80, "pause");
    tenant
        .put(&manager, &cap_path("general"), zero.clone())
        .await
        .ok();
    assert_eq!(tenant.get(&manager, USAGE).await.ok()["cap"], zero);
    let usage = tenant.get(&manager, VANTIOS_USAGE).await;
    assert_eq!(usage.ok()["budgetCents"], 0);
    assert_eq!(usage.ok()["percent"], 100);
    assert_eq!(usage.ok()["overWarning"], true);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_settings_route_needs_the_budget_present_and_takes_null_as_no_cap() {
    let tenant = Tenant::new(&ALL_MODULES).await;
    let manager = tenant.manager().await;
    let defaults = tenant.get(&manager, SETTINGS).await.ok().clone();

    let mut without = defaults.clone();
    without
        .as_object_mut()
        .unwrap()
        .remove("monthlyBudgetCents");
    let refused = tenant.put(&manager, SETTINGS, without).await;
    refused.refused(400, "VALIDATION_ERROR");
    assert_eq!(refused.pointers(), ["/monthlyBudgetCents"]);
    assert_eq!(tenant.general_row().await, None);
    assert!(tenant.audit().await.is_empty());

    let mut none = defaults;
    none["monthlyBudgetCents"] = Value::Null;
    let saved = tenant.put(&manager, SETTINGS, none).await;
    assert_eq!(saved.ok()["monthlyBudgetCents"], Value::Null);
    assert_eq!(
        tenant.general_row().await,
        Some((None, 80, "degrade".to_string()))
    );
    assert_eq!(tenant.get(&manager, USAGE).await.ok()["cap"], Value::Null);
    assert_eq!(tenant.audit().await.len(), 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_refused_cap_names_its_field_and_changes_nothing() {
    let tenant = Tenant::new(&ALL_MODULES).await;
    let manager = tenant.manager().await;
    tenant
        .put(&manager, &cap_path("arconte"), cap(500, 80, "warn"))
        .await
        .ok();
    tenant
        .put(&manager, &cap_path("general"), cap(900, 80, "pause"))
        .await
        .ok();
    let (general, apps, audit) = (
        tenant.general_row().await,
        tenant.app_caps().await,
        tenant.audit().await,
    );
    for (scope, body, pointers) in [
        ("arconte", cap(100, 80, "degrade"), vec!["/onLimit"]),
        ("general", cap(100, 80, "warn"), vec!["/onLimit"]),
        ("arconte", cap(-1, 80, "warn"), vec!["/capCents"]),
        ("general", cap(100, 0, "pause"), vec!["/warnAtPercent"]),
        (
            "sellium",
            cap(-1, 101, "degrade"),
            vec!["/capCents", "/warnAtPercent", "/onLimit"],
        ),
    ] {
        let res = tenant.put(&manager, &cap_path(scope), body.clone()).await;
        res.refused(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), pointers, "{scope} {body}");
    }
    for body in [
        json!({ "warnAtPercent": 80, "onLimit": "pause" }),
        json!({ "capCents": null, "warnAtPercent": 80, "onLimit": "pause" }),
        json!({ "capCents": 1.5, "warnAtPercent": 80, "onLimit": "pause" }),
        json!({ "capCents": 3_000_000_000_i64, "warnAtPercent": 80, "onLimit": "pause" }),
        json!({ "capCents": 100, "warnAtPercent": 80, "onLimit": "stop" }),
    ] {
        tenant
            .put(&manager, &cap_path("arconte"), body)
            .await
            .status(400);
    }
    assert_eq!(tenant.general_row().await, general);
    assert_eq!(tenant.app_caps().await, apps);
    assert_eq!(tenant.audit().await, audit);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_company_never_sees_or_changes_the_caps_and_spend_of_another() {
    let mine = Tenant::new(&ALL_MODULES).await;
    let other = Tenant::new(&ALL_MODULES).await;
    let (me, them) = (mine.manager().await, other.manager().await);
    mine.put(&me, &cap_path("sellium"), cap(300, 80, "pause"))
        .await
        .ok();
    mine.put(&me, &cap_path("general"), cap(400, 80, "pause"))
        .await
        .ok();
    mine.spend(Some("sellium"), "chat_bot", Some(1_000)).await;

    let page = other.get(&them, USAGE).await;
    let page = page.ok();
    assert_eq!(page["costMicroUsd"], 0);
    assert_eq!(page["cap"], cap(5_000, 80, "degrade"));
    assert!(
        page["byApp"]
            .as_array()
            .unwrap()
            .iter()
            .all(|a| a["cap"] == Value::Null)
    );
    other.delete(&them, &cap_path("sellium")).await.status(204);
    assert!(other.audit().await.is_empty());
    assert_eq!(mine.app_caps().await.len(), 1);
    // A token of one company is nobody at the other.
    mine.get(&them, USAGE).await.status(401);
}
