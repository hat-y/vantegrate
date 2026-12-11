//! Who may call what: authentication (401), the licence first (403 MODULE_NOT_LICENSED, T35),
//! then `setup:manage` (403 FORBIDDEN, S29) on every route; a refusal changes nothing.

use super::*;

/// Every route with a body valid enough to pass validation, so a refusal can only come from the
/// guards; ids name a real folder and rule of the tenant.
fn routes(folder: Uuid, rule: Uuid) -> Vec<(Method, String, Option<Value>)> {
    vec![
        (Method::GET, FOLDERS.to_string(), None),
        (
            Method::POST,
            FOLDERS.to_string(),
            Some(json!({ "key": base("deny-"), "label": "Denied" })),
        ),
        (
            Method::PATCH,
            format!("/api/chat/folders/{folder}"),
            Some(json!({ "label": "Renamed by a refused call" })),
        ),
        (Method::GET, RULES.to_string(), None),
        (
            Method::POST,
            RULES.to_string(),
            Some(dormant(folder, "Denied rule")),
        ),
        (
            Method::PATCH,
            format!("{RULES}/{rule}"),
            Some(json!({ "priority": 99 })),
        ),
        (Method::DELETE, format!("{RULES}/{rule}"), None),
    ]
}

/// A folder and a dormant rule of `host`'s tenant, created by its admin.
async fn fixtures(host: &str) -> (Uuid, Uuid) {
    let t = admin(host).await;
    let (folder, _) = create_folder(host, &t, "Access").await;
    let rule = post(host, RULES, &t, dormant(folder, &base("access ")))
        .await
        .assert_status(201)
        .id();
    (folder, rule)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_route_needs_a_session() {
    set_licence("globex", true).await;
    let (folder, rule) = fixtures(ACME).await;
    let before = counts(ACME).await;
    for (method, p, body) in routes(folder, rule) {
        call(method.clone(), ACME, &p, None, body.clone())
            .await
            .assert_problem(401, "UNAUTHORIZED");
        call(method, ACME, &p, Some("not.a.token"), body)
            .await
            .assert_problem(401, "UNAUTHORIZED");
    }
    assert_eq!(counts(ACME).await, before);
    assert!(rule_row(rule).await.is_some(), "the rule survived the 401s");
    purge_rules(&[rule]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_unlicensed_tenant_gets_403_module_not_licensed_before_any_capability_error() {
    // Restores the licence(s) even if an assertion below fails or panics.
    let _licence_0 = licence_guard::LicenceGuard::new("globex", "sellium-chat");
    let _licence_1 = licence_guard::LicenceGuard::new("globex", "arconte");
    set_licence("globex", true).await;
    let admin_token = admin(GLOBEX).await; // holds setup:manage
    let no_caps = user_with(GLOBEX, &[]).await;
    let (folder, rule) = fixtures(GLOBEX).await;

    set_licence("globex", false).await;
    let before = counts(GLOBEX).await;
    let folder_before = folder_row(folder).await;
    let rule_before = rule_row(rule).await;
    for token in [&admin_token, &no_caps] {
        for (method, p, body) in routes(folder, rule) {
            let res = call(method, GLOBEX, &p, Some(token), body).await;
            res.assert_problem(403, "MODULE_NOT_LICENSED");
            assert_eq!(
                res.body["detail"],
                "El módulo 'sellium-chat' no está habilitado para esta empresa"
            );
        }
    }
    // Authentication still comes first, and nothing changed.
    call(Method::GET, GLOBEX, FOLDERS, None, None)
        .await
        .assert_problem(401, "UNAUTHORIZED");
    assert_eq!(counts(GLOBEX).await, before);
    assert_eq!(folder_row(folder).await, folder_before);
    assert_eq!(rule_row(rule).await, rule_before);

    // Acme's licence is untouched and the licence back restores the admin.
    get(ACME, FOLDERS, &admin(ACME).await)
        .await
        .assert_status(200);
    set_licence("globex", true).await;
    get(GLOBEX, FOLDERS, &admin_token).await.assert_status(200);
    purge_rules(&[rule]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_route_needs_setup_manage_and_a_refusal_changes_nothing() {
    let (folder, rule) = fixtures(ACME).await;
    // The four console tools are not enough: the folder admin is Setup (TS requireAdmin).
    let console_only = user_with(ACME, &[READ, SEND, TAKE, RETURN]).await;
    let none = user_with(ACME, &[]).await;
    let agent = login(ACME, "agent@example.test").await;

    let before = counts(ACME).await;
    let folder_before = folder_row(folder).await;
    let rule_before = rule_row(rule).await;
    for token in [&console_only, &none, &agent] {
        for (method, p, body) in routes(folder, rule) {
            let res = call(method.clone(), ACME, &p, Some(token), body).await;
            res.assert_problem(403, "FORBIDDEN");
            let detail = res.body["detail"].as_str().unwrap();
            assert!(
                detail.starts_with("missing capability") && detail.contains("setup"),
                "{method} {p}: {detail}"
            );
        }
    }
    assert_eq!(counts(ACME).await, before, "no folder, rule or audit row");
    assert_eq!(folder_row(folder).await, folder_before);
    assert_eq!(rule_row(rule).await, rule_before);

    // The administrator passes every guard on the same routes.
    let admin_token = admin(ACME).await;
    for (method, p, body) in routes(folder, rule) {
        let res = call(method.clone(), ACME, &p, Some(&admin_token), body).await;
        assert!(
            res.status.is_success(),
            "{method} {p}: {} {}",
            res.status,
            res.body
        );
    }
    purge_rules(&[rule]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_licence_check_precedes_body_and_id_validation() {
    // Restores the licence(s) even if an assertion below fails or panics.
    let _licence_0 = licence_guard::LicenceGuard::new("globex", "sellium-chat");
    let _licence_1 = licence_guard::LicenceGuard::new("globex", "arconte");
    set_licence("globex", true).await;
    let t = admin(GLOBEX).await;
    set_licence("globex", false).await;
    for (method, p) in [
        (Method::POST, FOLDERS.to_string()),
        (Method::PATCH, "/api/chat/folders/not-a-uuid".to_string()),
        (Method::POST, RULES.to_string()),
        (Method::PATCH, format!("{RULES}/not-a-uuid")),
        (Method::DELETE, format!("{RULES}/not-a-uuid")),
    ] {
        call(method, GLOBEX, &p, Some(&t), Some(json!({ "bogus": 1 })))
            .await
            .assert_problem(403, "MODULE_NOT_LICENSED");
    }
    set_licence("globex", true).await;
}
