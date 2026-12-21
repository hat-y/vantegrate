//! Who may call the routes (licence, app gate, one capability per action) and tenant isolation.

use super::*;

async fn set_licence(tenant: &str, licensed: bool) {
    let pool = sql().await;
    let id: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(tenant)
        .fetch_one(&pool)
        .await
        .unwrap();
    let sql = if licensed {
        "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'arconte') ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'arconte'"
    };
    sqlx::query(sql).bind(id).execute(&pool).await.unwrap();
}

/// Every route with a request that would also be refused later (unknown id, empty body).
async fn all_routes(host: &str, t: Option<&str>) -> Vec<Raw> {
    let id = Uuid::now_v7();
    let doc = doc_path(id);
    vec![
        raw(Method::GET, host, &format!("{API}/documents"), t, None).await,
        raw(Method::GET, host, &doc, t, None).await,
        raw(Method::PATCH, host, &doc, t, Some(json!({}))).await,
        raw(Method::POST, host, &format!("{doc}/approve"), t, None).await,
        raw(Method::POST, host, &format!("{doc}/reprocess"), t, None).await,
        raw(Method::DELETE, host, &doc, t, None).await,
        raw(
            Method::POST,
            host,
            &format!("{API}/documents/export"),
            t,
            Some(json!({})),
        )
        .await,
        raw(Method::GET, host, &format!("{API}/settings"), t, None).await,
        raw(
            Method::PUT,
            host,
            &format!("{API}/settings"),
            t,
            Some(json!({})),
        )
        .await,
    ]
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_unlicensed_tenant_gets_403_module_not_licensed_on_every_route() {
    let _licence = licence_guard::LicenceGuard::new("globex", "arconte");
    set_licence("globex", true).await;
    let t = admin(GLOBEX).await;
    set_licence("globex", false).await;
    for res in all_routes(GLOBEX, Some(&t)).await {
        res.problem(
            403,
            "MODULE_NOT_LICENSED",
            Some("El módulo 'arconte' no está habilitado para esta empresa"),
        );
    }
    for res in all_routes(GLOBEX, None).await {
        res.problem(401, "UNAUTHORIZED", None);
    }
    set_licence("globex", true).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_app_grant_comes_before_the_capabilities_and_each_action_needs_its_own() {
    // No app grant: 403 on every route, even with the action grants.
    let no_app = user_with(
        ACME,
        &["arconte_documents:read", "tool.arconte_export:execute"],
    )
    .await;
    for res in all_routes(ACME, Some(&no_app)).await {
        assert_eq!(res.status, 403, "{}", res.text());
        assert!(
            res.json()["detail"]
                .as_str()
                .unwrap()
                .contains("app.arconte:visible")
        );
    }

    // App grant only: reaches the module but holds no action.
    let app_only = user_with(ACME, &["app.arconte:visible"]).await;
    let (id, _) = insert_doc(ACME, &Seed::new("review")).await;
    let body = get(ACME, &doc_path(id), &app_only)
        .await
        .problem(403, "FORBIDDEN", None);
    assert!(
        body["detail"]
            .as_str()
            .unwrap()
            .contains("arconte_documents:read")
    );

    // One grant at a time: only its own action opens.
    let cases = [
        ("arconte_documents:read", "GET"),
        ("arconte_documents:edit", "PATCH"),
        ("arconte_documents:delete", "DELETE"),
        ("tool.arconte_approve:execute", "APPROVE"),
        ("tool.arconte_export:execute", "EXPORT"),
    ];
    for (grant, own) in cases {
        // The export file carries every field: its tool opens the route together with `:read` on
        // them (a missing one is the field-level 403 of `fls.rs`, not this gate).
        let mut held = vec!["app.arconte:visible".to_string(), grant.to_string()];
        if grant == "tool.arconte_export:execute" {
            held.extend(crate::arconte_fields::field_grants("read"));
        }
        let user = user_with_exact(ACME, &held).await;
        let doc = doc_path(id);
        let tried = [
            ("GET", get(ACME, &doc, &user).await),
            ("PATCH", patch(ACME, &doc, &user, json!({})).await),
            (
                "DELETE",
                raw(
                    Method::DELETE,
                    ACME,
                    &format!("{API}/documents/{}", Uuid::now_v7()),
                    Some(&user),
                    None,
                )
                .await,
            ),
            (
                "APPROVE",
                post(ACME, &format!("{doc}/approve"), &user, None).await,
            ),
            (
                "EXPORT",
                post(
                    ACME,
                    &format!("{API}/documents/export"),
                    &user,
                    Some(json!({"ids": [id]})),
                )
                .await,
            ),
        ];
        for (action, res) in tried {
            if action == own {
                assert_ne!(
                    res.status,
                    403,
                    "{grant} should open {action}: {}",
                    res.text()
                );
            } else {
                res.problem(403, "FORBIDDEN", None);
            }
        }
    }

    // Settings: readable with the read grant, writable only with tool.arconte-settings:execute.
    let full = user_with(ACME, &ALL_GRANTS).await;
    get(ACME, &format!("{API}/settings"), &full).await.ok(200);
    let put = raw(
        Method::PUT,
        ACME,
        &format!("{API}/settings"),
        Some(&full),
        Some(json!({})),
    )
    .await;
    let body = put.problem(403, "FORBIDDEN", None);
    assert!(
        body["detail"]
            .as_str()
            .unwrap()
            .contains("tool.arconte-settings:execute")
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn another_tenant_never_sees_or_changes_a_document() {
    let _licence = licence_guard::LicenceGuard::new("globex", "arconte");
    set_licence("globex", true).await;
    let acme = admin(ACME).await;
    let globex = admin(GLOBEX).await;
    let name = token("Aislado ");
    let (id, code) = insert_doc(GLOBEX, &Seed::new("review").supplier(&name)).await;
    let doc = doc_path(id);

    // The owner sees it, in the list and in the detail.
    let q = format!("{API}/documents?q={}", name.replace(' ', "%20"));
    let own = get(GLOBEX, &q, &globex).await.ok(200);
    assert_eq!(own["total"], 1);
    assert_eq!(own["documents"][0]["code"], code);
    get(GLOBEX, &doc, &globex).await.ok(200);

    // Another tenant: absent from the list and the same 404 on every route (no leak).
    let other = get(ACME, &q, &acme).await.ok(200);
    assert_eq!(other["total"], 0);
    assert_eq!(other["documents"], json!([]));
    let gone = |res: Raw| {
        res.problem(
            404,
            "ARCONTE_DOCUMENT_NOT_FOUND",
            Some("El documento no existe."),
        );
    };
    gone(get(ACME, &doc, &acme).await);
    gone(patch(ACME, &doc, &acme, json!({"supplierName": "Hackeado"})).await);
    gone(post(ACME, &format!("{doc}/approve"), &acme, None).await);
    gone(post(ACME, &format!("{doc}/reprocess"), &acme, None).await);
    gone(raw(Method::DELETE, ACME, &doc, Some(&acme), None).await);
    let export = post(
        ACME,
        &format!("{API}/documents/export"),
        &acme,
        Some(json!({"ids": [id]})),
    )
    .await;
    export.problem(
        409,
        "ARCONTE_NOTHING_TO_EXPORT",
        Some("No hay documentos aprobados para exportar."),
    );

    // Untouched.
    let after = get(GLOBEX, &doc, &globex).await.ok(200);
    assert_eq!(after["supplierName"], name);
    assert_eq!(after["status"], "review");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn codes_are_numbered_per_tenant_without_gaps() {
    let _licence = licence_guard::LicenceGuard::new("globex", "arconte");
    set_licence("globex", true).await;
    let (_, a1) = insert_doc(ACME, &Seed::new("review")).await;
    let (_, g1) = insert_doc(GLOBEX, &Seed::new("review")).await;
    let (_, a2) = insert_doc(ACME, &Seed::new("review")).await;
    let (_, g2) = insert_doc(GLOBEX, &Seed::new("review")).await;
    // A document of the other tenant in between does not consume a number.
    assert_eq!(code_number(&a2), code_number(&a1) + 1);
    assert_eq!(code_number(&g2), code_number(&g1) + 1);
    // The API shows the code as stored.
    let t = admin(ACME).await;
    let (id, code) = insert_doc(ACME, &Seed::new("review")).await;
    assert_eq!(code_number(&code), code_number(&a2) + 1);
    assert_eq!(get(ACME, &doc_path(id), &t).await.ok(200)["code"], code);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_approved_document_of_one_tenant_never_leaves_through_another_tenants_export() {
    let _licence = licence_guard::LicenceGuard::new("globex", "arconte");
    set_licence("globex", true).await;
    let acme = admin(ACME).await;
    let globex = admin(GLOBEX).await;
    let name = token("Exportable ");
    let (id, _) = insert_doc(GLOBEX, &Seed::new("approved").supplier(&name)).await;
    let export_url = format!("{API}/documents/export");

    // By id: acme cannot export it, and it stays approved.
    post(ACME, &export_url, &acme, Some(json!({"ids": [id]})))
        .await
        .problem(409, "ARCONTE_NOTHING_TO_EXPORT", None);
    assert_eq!(status_of(id).await, "approved");

    // Without ids: acme exports only its own approved documents (or has nothing to export).
    let all = post(ACME, &export_url, &acme, Some(json!({"format": "csv"}))).await;
    assert!(matches!(all.status.as_u16(), 200 | 409), "{}", all.text());
    assert!(!all.text().contains(&name));
    assert_eq!(status_of(id).await, "approved");

    // Its own tenant still lists and exports it.
    let q = format!("{API}/documents?q={}", name.replace(' ', "%20"));
    assert_eq!(get(GLOBEX, &q, &globex).await.ok(200)["total"], 1);
    let own = post(
        GLOBEX,
        &export_url,
        &globex,
        Some(json!({"ids": [id], "format": "csv"})),
    )
    .await;
    assert_eq!(own.status, 200, "{}", own.text());
    assert!(own.text().contains(&name));
}
