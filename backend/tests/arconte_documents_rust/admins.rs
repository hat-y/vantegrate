//! Administrators Salesforce style and the feature switches in two layers (arconte-fls-followups
//! T5: S5, S6): `setup:manage` passes no Arconte capability nor field check (migration 0080 gave
//! administrator sets explicit grants), the Setup surface of the switches is written with
//! `tool.arconte-settings:execute`, and the user-run Releer needs the tenant switch `Reread` AND
//! the person's `tool.arconte_reprocess:execute`. Over the public API.

use super::*;
use crate::arconte_fields::field_grants;

const ADMIN_BASE: [&str; 2] = ["setup:manage", "app.arconte:visible"];

fn settings_url() -> String {
    format!("{API}/settings")
}

async fn reset_acme_settings() {
    sqlx::query(
        "DELETE FROM arconte_settings WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme')",
    )
    .execute(&sql().await)
    .await
    .unwrap();
}

async fn put_settings(token: &str, body: Value) -> Raw {
    raw(Method::PUT, ACME, &settings_url(), Some(token), Some(body)).await
}

async fn status_of(id: Uuid) -> String {
    sqlx::query_scalar("SELECT status FROM arconte_documents WHERE id = $1")
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// Leaves no set with `setup:manage` behind (other suites assert what every such set holds): drops
/// the sets assigned to these users, only theirs, so parallel tests keep their own.
async fn drop_sets_of(tokens: &[&str]) {
    let users: Vec<Uuid> = tokens.iter().map(|t| sub(t)).collect();
    sqlx::query(
        "DELETE FROM permission_sets WHERE id IN \
         (SELECT permission_set_id FROM user_permission_sets WHERE user_id = ANY($1))",
    )
    .bind(&users)
    .execute(&sql().await)
    .await
    .unwrap();
}

/// What a set holds, as comparable `type:key:mask` lines.
async fn grants_of_set(key: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT g.resource_type || ':' || g.resource_key || ':' || g.actions_mask::text \
         FROM permission_set_grants g JOIN permission_sets s ON s.id = g.permission_set_id \
         WHERE s.key = $1 ORDER BY 1",
    )
    .bind(key)
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

/// A user whose only set is `grants` (the set key comes back too).
async fn user_and_set(grants: &[String]) -> (String, String) {
    let admin_token = admin(ACME).await;
    let user = user_with_exact(ACME, &[] as &[&str]).await;
    let key = token("arcdoc-adm-");
    let body = json!({ "key": key, "label": "Arc admin", "grants": grants });
    raw(
        Method::POST,
        ACME,
        "/api/v1/permission-sets",
        Some(&admin_token),
        Some(body),
    )
    .await
    .ok(201);
    let path = format!("/api/v1/users/{}/permission-sets/{key}", sub(&user));
    raw(
        Method::POST,
        ACME,
        &path,
        Some(&admin_token),
        Some(json!({})),
    )
    .await
    .ok(201);
    (user, key)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn setup_manage_alone_opens_no_arconte_route() {
    let (id, _) = insert_doc(ACME, &Seed::new("review")).await;
    let user = user_with_exact(ACME, &ADMIN_BASE).await;
    let doc = doc_path(id);
    let tried = [
        get(ACME, &format!("{API}/documents"), &user).await,
        get(ACME, &doc, &user).await,
        patch(ACME, &doc, &user, json!({"letter": "B"})).await,
        post(ACME, &format!("{doc}/approve"), &user, None).await,
        post(ACME, &format!("{doc}/reprocess"), &user, None).await,
        raw(Method::DELETE, ACME, &doc, Some(&user), None).await,
        post(
            ACME,
            &format!("{API}/documents/export"),
            &user,
            Some(json!({"ids": [id]})),
        )
        .await,
        get(ACME, &settings_url(), &user).await,
        put_settings(&user, json!({})).await,
    ];
    for res in tried {
        res.problem(403, "FORBIDDEN", None);
    }
    assert_eq!(status_of(id).await, "review", "nothing was touched");
    drop_sets_of(&[&user]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn revoking_a_field_grant_from_an_administrator_really_hides_it() {
    let (id, _) = insert_doc(ACME, &Seed::new("review").supplier("Oculto SA")).await;
    let mut grants: Vec<String> = ADMIN_BASE.iter().map(ToString::to_string).collect();
    grants.extend(["arconte_documents:read", "arconte_documents:edit"].map(String::from));
    let everything = [field_grants("read"), field_grants("edit")].concat();
    // The administrator set as 0080 leaves it, with the supplier name revoked.
    let mut revoked = grants.clone();
    revoked.extend(
        everything
            .iter()
            .filter(|g| !g.contains(".supplierName:"))
            .cloned(),
    );
    let (admin_user, _) = user_and_set(&revoked).await;
    let doc = get(ACME, &doc_path(id), &admin_user).await.ok(200);
    assert!(doc["supplierName"].is_null(), "{doc}");
    assert_eq!(doc["letter"], "A", "the other fields stay readable: {doc}");
    patch(
        ACME,
        &doc_path(id),
        &admin_user,
        json!({"supplierName": "Intruso SA"}),
    )
    .await
    .problem(403, "FIELD_PERMISSION", None);

    // Control: the same set with the grant sees it.
    let mut full = grants;
    full.extend(everything);
    let (whole, _) = user_and_set(&full).await;
    let doc = get(ACME, &doc_path(id), &whole).await.ok(200);
    assert_eq!(doc["supplierName"], "Oculto SA", "{doc}");
    drop_sets_of(&[&admin_user, &whole]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn migration_0080_keeps_everything_an_administrator_could_do() {
    let (id, _) = insert_doc(ACME, &Seed::new("review").supplier("Antes SA")).await;
    let (second, _) = insert_doc(ACME, &Seed::new("review").supplier("Borrar SA")).await;
    // An administrator set as it was before 0080: setup:manage and the app, nothing else.
    let (admin_user, set) = user_and_set(&ADMIN_BASE.map(String::from)).await;
    get(ACME, &doc_path(id), &admin_user)
        .await
        .problem(403, "FORBIDDEN", None);

    // Run the migration twice (it is idempotent) as the superuser, like the migrator.
    let pool = sql().await;
    let sql_text = include_str!("../../migrations/0080_admin_arconte_grants.sql");
    sqlx::raw_sql(sql_text).execute(&pool).await.unwrap();
    let once = grants_of_set(&set).await;
    sqlx::raw_sql(sql_text).execute(&pool).await.unwrap();
    assert_eq!(grants_of_set(&set).await, once, "a second run adds nothing");
    assert!(once.contains(&"setup:setup:512".to_string()), "{once:?}");
    assert!(once.contains(&"object:arconte_documents:13".to_string()));
    for tool in [
        "arconte_approve",
        "arconte_export",
        "arconte_reprocess",
        "arconte-settings",
    ] {
        assert!(
            once.contains(&format!("tool:{tool}:1024")),
            "{tool}: {once:?}"
        );
    }
    assert_eq!(once.iter().filter(|g| g.starts_with("field:")).count(), 21);

    // Everything it did through `setup:manage` it still does.
    let doc = get(ACME, &doc_path(id), &admin_user).await.ok(200);
    assert_eq!(doc["supplierName"], "Antes SA", "{doc}");
    get(ACME, &format!("{API}/documents"), &admin_user)
        .await
        .ok(200);
    patch(
        ACME,
        &doc_path(id),
        &admin_user,
        json!({"supplierName": "Despues SA", "lines": [{"description": "Item", "quantity": 1}]}),
    )
    .await
    .ok(200);
    get(ACME, &settings_url(), &admin_user).await.ok(200);
    put_settings(&admin_user, json!({"confidenceThreshold": 85}))
        .await
        .ok(200);
    let res = post(
        ACME,
        &format!("{API}/documents/export"),
        &admin_user,
        Some(json!({"ids": [id]})),
    )
    .await;
    assert_ne!(res.status, 403, "{}", res.text());
    let res = post(
        ACME,
        &format!("{}/approve", doc_path(id)),
        &admin_user,
        None,
    )
    .await;
    assert_ne!(res.status, 403, "{}", res.text());
    post(
        ACME,
        &format!("{}/reprocess", doc_path(second)),
        &admin_user,
        None,
    )
    .await
    .ok(200);
    raw(
        Method::DELETE,
        ACME,
        &doc_path(second),
        Some(&admin_user),
        None,
    )
    .await
    .ok(204);
    reset_acme_settings().await;
    drop_sets_of(&[&admin_user]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_switches_are_written_only_with_the_settings_grant() {
    reset_acme_settings().await;
    let before = get(ACME, &settings_url(), &admin(ACME).await).await.ok(200);

    // setup:manage and every other Arconte grant, but not the settings grant: refused, unchanged.
    let mut held: Vec<&str> = ALL_GRANTS.to_vec();
    held.push("setup:manage");
    let without = user_with(ACME, &held).await;
    let body =
        json!({"confidenceThreshold": 77, "features": {"WhatsAppIntake": true, "Reread": false}});
    let res = put_settings(&without, body.clone()).await;
    let problem = res.problem(403, "FORBIDDEN", None);
    assert!(
        problem["detail"]
            .as_str()
            .unwrap()
            .contains("arconte-settings"),
        "{problem}"
    );
    let after = get(ACME, &settings_url(), &without).await.ok(200);
    assert_eq!(after, before, "a refused write changes nothing");

    // The thresholds stay readable to whoever reads documents (the screens use them).
    assert_eq!(after["features"]["WhatsAppIntake"], false);

    // With the grant, and without setup:manage, it writes.
    let mut held: Vec<&str> = ALL_GRANTS.to_vec();
    held.push("tool.arconte-settings:execute");
    let with = user_with(ACME, &held).await;
    let saved = put_settings(&with, body).await.ok(200);
    assert_eq!(saved["confidenceThreshold"], 77);
    assert_eq!(saved["features"]["WhatsAppIntake"], true);
    assert_eq!(saved["features"]["Reread"], false);
    reset_acme_settings().await;
    drop_sets_of(&[&without, &with]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn releer_needs_the_tenant_switch_and_the_persons_own_grant() {
    reset_acme_settings().await;
    let base = [
        "app.arconte:visible",
        "arconte_documents:read",
        "arconte_documents:edit",
    ];
    let without = user_with(ACME, &base).await;
    let mut held = base.to_vec();
    held.push("tool.arconte_reprocess:execute");
    let with = user_with(ACME, &held).await;
    let (id, _) = insert_doc(ACME, &Seed::new("review")).await;
    let reprocess = |token: String, id: Uuid| async move {
        post(ACME, &format!("{}/reprocess", doc_path(id)), &token, None).await
    };

    // Switch on (the default) but no user grant: refused, the document is not touched.
    let res = reprocess(without.clone(), id).await;
    let problem = res.problem(403, "FORBIDDEN", None);
    assert!(
        problem["detail"]
            .as_str()
            .unwrap()
            .contains("arconte_reprocess"),
        "{problem}"
    );
    assert_eq!(status_of(id).await, "review");

    // Switch off: the feature does not exist, even for who holds the grant.
    let admin_token = admin(ACME).await;
    put_settings(&admin_token, json!({"features": {"Reread": false}}))
        .await
        .ok(200);
    let off = reprocess(with.clone(), id).await;
    off.problem(409, "ARCONTE_FEATURE_OFF", None);
    assert_eq!(status_of(id).await, "review", "nothing was queued");
    assert_eq!(
        get(ACME, &settings_url(), &with).await.ok(200)["features"]["Reread"],
        false,
        "the screens read the switch from the settings"
    );

    // Switch on again and the grant: it runs.
    put_settings(&admin_token, json!({"features": {"Reread": true}}))
        .await
        .ok(200);
    reprocess(with, id).await.ok(200);
    reset_acme_settings().await;
}
