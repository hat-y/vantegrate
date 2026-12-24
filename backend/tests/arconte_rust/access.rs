//! Who may call the three routes: licence first (T35, L127), then the app grant (S29, D45).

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

/// The three routes with requests that would also fail validation / lookup if they got that far.
async fn all_routes(host: &str, t: Option<&str>) -> Vec<Res> {
    let bad_process = call(
        Method::POST,
        host,
        &format!("{API}/process"),
        t,
        Some(json!({})),
    )
    .await;
    let bad_limit = call(Method::GET, host, &format!("{API}/runs?limit=abc"), t, None).await;
    let unknown = call(
        Method::GET,
        host,
        &format!("{API}/runs/not-a-uuid"),
        t,
        None,
    )
    .await;
    vec![bad_process, bad_limit, unknown]
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_unlicensed_tenant_gets_403_module_not_licensed_before_any_other_error() {
    // Restores the licence(s) even if an assertion below fails or panics.
    let _licence_0 = licence_guard::LicenceGuard::new("globex", "arconte");
    set_licence("globex", true).await;
    let t = admin(GLOBEX).await; // setup:manage, holds app.arconte:visible from the seed
    let no_grants = user_with(GLOBEX, &[]).await; // no capability either

    // Licensed: the same requests reach validation / lookup.
    let licensed = all_routes(GLOBEX, Some(&t)).await;
    licensed[0].assert_problem(400, "VALIDATION_ERROR");
    licensed[1].assert_problem(400, "VALIDATION_ERROR");
    licensed[2].assert_problem(404, "ARCONTE_RUN_NOT_FOUND");

    set_licence("globex", false).await;
    for token in [&t, &no_grants] {
        for res in all_routes(GLOBEX, Some(token)).await {
            res.assert_problem(403, "MODULE_NOT_LICENSED");
            assert_eq!(
                res.body["detail"],
                "El módulo 'arconte' no está habilitado para esta empresa"
            );
        }
    }
    // Authentication still comes first.
    for res in all_routes(GLOBEX, None).await {
        res.assert_problem(401, "UNAUTHORIZED");
    }
    // The licence of one tenant does not leak to another: acme is still licensed.
    let acme_admin = admin(ACME).await;
    runs(&acme_admin, "").await.assert_status(200);

    set_licence("globex", true).await;
    let again = all_routes(GLOBEX, Some(&t)).await;
    again[0].assert_problem(400, "VALIDATION_ERROR");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn without_the_app_grant_every_route_is_403_forbidden_before_validation() {
    let none = user_with(ACME, &[]).await;
    let other_app = user_with(ACME, &["app.sellium:visible", "orders:read"]).await;
    for t in [&none, &other_app] {
        for res in all_routes(ACME, Some(t)).await {
            res.assert_problem(403, "FORBIDDEN");
            assert_eq!(res.body["detail"], "missing capability app.arconte:visible");
        }
        let valid = process_body(&["ok/a"]);
        post_process(t, valid)
            .await
            .assert_problem(403, "FORBIDDEN");
    }
    // No data was created by the refused calls.
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM arconte_runs WHERE created_by = $1")
        .bind(sub(&none))
        .fetch_one(&sql().await)
        .await
        .unwrap();
    assert_eq!(n, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_visible_grant_opens_the_routes_and_hidden_closes_them_again() {
    let t = arconte_user().await;
    let res = runs(&t, "").await;
    res.assert_status(200);
    assert_eq!(res.body, json!({ "runs": [] }));
    let hidden = user_with(ACME, &["app.arconte:visible"]).await;
    // A second set with `app.arconte:hidden` wins over `visible` (the navigation rule).
    let admin_token = admin(ACME).await;
    let key = base("arc-hide-");
    let set = json!({ "key": key, "label": "Hide", "grants": ["app.arconte:hidden"] });
    let sets = "/api/v1/permission-sets";
    call(Method::POST, ACME, sets, Some(&admin_token), Some(set))
        .await
        .assert_status(201);
    let path = format!("/api/v1/users/{}/permission-sets/{key}", sub(&hidden));
    call(
        Method::POST,
        ACME,
        &path,
        Some(&admin_token),
        Some(json!({})),
    )
    .await
    .assert_status(201);
    for res in all_routes(ACME, Some(&hidden)).await {
        res.assert_problem(403, "FORBIDDEN");
        assert_eq!(res.body["detail"], "app 'arconte' is hidden for this user");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_fixture_administrator_holds_the_app_grant_through_the_seed() {
    let t = admin(ACME).await;
    let res = runs(&t, "").await;
    res.assert_status(200);
    let me = call(Method::GET, ACME, "/api/v1/auth/me", Some(&t), None).await;
    let perms = me.body["user"]["permissions"].as_array().unwrap();
    assert!(perms.contains(&json!("app.arconte:visible")), "{perms:?}");
    // The sales agent fixture has the Sellium app only.
    let body = json!({ "email": "agent@example.test", "password": env("CONTRACT_PASSWORD") });
    let login = call(Method::POST, ACME, "/api/v1/auth/login", None, Some(body)).await;
    let agent = login.body["accessToken"].as_str().unwrap().to_string();
    runs(&agent, "").await.assert_problem(403, "FORBIDDEN");
}

/// A reading is paid and stored: it asks what uploading a document asks (sellium-records S20).
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn starting_a_reading_needs_the_edit_of_documents_like_an_upload() {
    let viewer = user_with(ACME, &["app.arconte:visible", "arconte_documents:read"]).await;
    for body in [process_body(&["ok/a"]), json!({})] {
        let res = post_process(&viewer, body).await;
        res.assert_problem(403, "FORBIDDEN");
        assert_eq!(
            res.body["detail"],
            "missing capability arconte_documents:edit"
        );
    }
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM arconte_runs WHERE created_by = $1")
        .bind(sub(&viewer))
        .fetch_one(&sql().await)
        .await
        .unwrap();
    assert_eq!(n, 0);
    // Reading the history stays with seeing the app.
    runs(&viewer, "").await.assert_status(200);
}
