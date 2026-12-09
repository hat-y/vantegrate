//! Tenant isolation (RLS + tenant context): globex never sees or changes an acme folder or rule,
//! and the answer for a foreign id is the answer for an unknown one.

use super::*;

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn another_tenant_gets_404_on_every_id_and_changes_nothing() {
    set_licence("globex", true).await;
    let acme = admin(ACME).await;
    let globex = admin(GLOBEX).await;
    let (folder, _) = create_folder(ACME, &acme, "Acme only").await;
    let rule = post(ACME, RULES, &acme, dormant(folder, &base("iso ")))
        .await
        .assert_status(201)
        .id();
    let (own_folder, _) = create_folder(GLOBEX, &globex, "Globex own").await;

    let acme_before = counts(ACME).await;
    let globex_before = counts(GLOBEX).await;
    let folder_before = folder_row(folder).await;
    let rule_before = rule_row(rule).await;
    let audit_before = audit(ACME, folder).await.len() + audit(ACME, rule).await.len();

    // Acme's ids through globex's session: unknown, whatever the route.
    patch(
        GLOBEX,
        &format!("/api/chat/folders/{folder}"),
        &globex,
        json!({ "label": "Hijacked", "archived": true }),
    )
    .await
    .assert_problem(404, "FOLDER_NOT_FOUND");
    patch(
        GLOBEX,
        &format!("{RULES}/{rule}"),
        &globex,
        json!({ "name": "Hijacked" }),
    )
    .await
    .assert_problem(404, "FOLDER_RULE_NOT_FOUND");
    call(
        Method::DELETE,
        GLOBEX,
        &format!("{RULES}/{rule}"),
        Some(&globex),
        None,
    )
    .await
    .assert_problem(404, "FOLDER_RULE_NOT_FOUND");
    // A rule of globex cannot point at an acme folder, nor an acme rule at a globex folder.
    post(GLOBEX, RULES, &globex, dormant(folder, "Cross tenant"))
        .await
        .assert_problem(404, "FOLDER_NOT_FOUND");
    let own_rule = post(GLOBEX, RULES, &globex, dormant(own_folder, &base("own ")))
        .await
        .assert_status(201)
        .id();
    patch(
        ACME,
        &format!("{RULES}/{rule}"),
        &acme,
        json!({ "folderId": own_folder.to_string() }),
    )
    .await
    .assert_problem(404, "FOLDER_NOT_FOUND");
    patch(
        GLOBEX,
        &format!("{RULES}/{own_rule}"),
        &globex,
        json!({ "folderId": folder.to_string() }),
    )
    .await
    .assert_problem(404, "FOLDER_NOT_FOUND");
    // And globex's own ids through acme's session.
    patch(
        ACME,
        &format!("/api/chat/folders/{own_folder}"),
        &acme,
        json!({ "label": "Hijacked" }),
    )
    .await
    .assert_problem(404, "FOLDER_NOT_FOUND");
    call(
        Method::DELETE,
        ACME,
        &format!("{RULES}/{own_rule}"),
        Some(&acme),
        None,
    )
    .await
    .assert_problem(404, "FOLDER_RULE_NOT_FOUND");

    // Nothing of acme moved, and each tenant's lists show only its own rows.
    assert_eq!(counts(ACME).await, acme_before);
    assert_eq!(folder_row(folder).await, folder_before);
    assert_eq!(rule_row(rule).await, rule_before);
    assert_eq!(
        audit(ACME, folder).await.len() + audit(ACME, rule).await.len(),
        audit_before
    );
    assert_eq!(
        counts(GLOBEX).await.audit,
        globex_before.audit + 1,
        "only globex's own rule"
    );
    let acme_folders = get(ACME, FOLDERS, &acme).await;
    let globex_folders = get(GLOBEX, FOLDERS, &globex).await;
    let has = |res: &Res, id: Uuid| {
        res.body["folders"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["id"] == id.to_string())
    };
    assert!(has(&acme_folders, folder) && !has(&acme_folders, own_folder));
    assert!(has(&globex_folders, own_folder) && !has(&globex_folders, folder));
    let rules_of = |res: Res| -> Vec<String> {
        res.body
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["id"].as_str().unwrap().to_string())
            .collect()
    };
    let acme_rules = rules_of(get(ACME, RULES, &acme).await);
    let globex_rules = rules_of(get(GLOBEX, RULES, &globex).await);
    assert!(acme_rules.contains(&rule.to_string()) && !acme_rules.contains(&own_rule.to_string()));
    assert!(
        globex_rules.contains(&own_rule.to_string()) && !globex_rules.contains(&rule.to_string())
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_audit_row_belongs_to_the_tenant_of_the_change() {
    set_licence("globex", true).await;
    let globex = admin(GLOBEX).await;
    let acme_before = counts(ACME).await;
    let (id, _) = create_folder(GLOBEX, &globex, "Audited in globex").await;
    assert_eq!(counts(ACME).await, acme_before, "acme's trail did not move");
    let pool = sql().await;
    let tenant: Uuid = sqlx::query_scalar(
        "SELECT tenant_id FROM setup_audit_trail WHERE section = 'chat' AND target_key = $1",
    )
    .bind(id.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(tenant, tenant_id(&pool, GLOBEX).await);
}
