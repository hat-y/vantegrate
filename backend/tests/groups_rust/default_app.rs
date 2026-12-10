//! The default app of a group (ui-espanol-inicio S10): stored on the group (create, partial PUT,
//! validation against the tenant's own apps) and resolved by `/me` as `defaultAppSlug`: the first
//! group by label (case-insensitive, then key) whose app the user can see.

use super::*;

const GROUPS: &str = "/api/v1/permission-set-groups";

/// Creates a group with a label and default app; asserts 201.
async fn make_group(host: &str, t: &str, group_key: &str, label: &str, app: Value) {
    let body = json!({ "key": group_key, "label": label, "defaultAppSlug": app });
    call(Method::POST, host, GROUPS, Some(t), Some(body))
        .await
        .assert_status(201);
}

async fn default_app_of_me(host: &str, t: &str) -> Value {
    let res = call(Method::GET, host, "/api/v1/auth/me", Some(t), None).await;
    res.assert_status(200);
    res.body["defaultAppSlug"].clone()
}

/// Creates a set with `grants` and adds it to the group.
async fn grant_group(host: &str, t: &str, group_key: &str, grants: Value) {
    let set_key = key("gs");
    set(host, t, &set_key, grants).await;
    let path = format!("{GROUPS}/{group_key}/components");
    call(
        Method::POST,
        host,
        &path,
        Some(t),
        Some(json!({ "setKey": set_key })),
    )
    .await
    .assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_group_default_app_is_set_read_kept_cleared_and_validated() {
    let host = host("acme");
    let t = admin(&host).await;
    let (gk, other) = (key("gr"), key("gr"));

    // Without it the group renders `null`; a bad create writes nothing.
    let plain = group(&host, &t, &other, &[]).await;
    assert_eq!(plain["defaultAppSlug"], Value::Null, "{plain}");
    let bad = key("gr");
    let body = json!({ "key": bad, "label": "x", "defaultAppSlug": "no-existe-nunca" });
    let res = call(Method::POST, &host, GROUPS, Some(&t), Some(body)).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(res.body["errors"][0]["pointer"], "/defaultAppSlug");
    assert_eq!(
        res.body["errors"][0]["detail"],
        "La aplicación «no-existe-nunca» no existe en esta empresa",
        "{}",
        res.body
    );
    call(
        Method::GET,
        &host,
        &format!("{GROUPS}/{bad}"),
        Some(&t),
        None,
    )
    .await
    .assert_problem(404, "GROUP_NOT_FOUND");

    // Create with an app of the tenant.
    make_group(&host, &t, &gk, "Ventas", json!("sellium")).await;
    let one = format!("{GROUPS}/{gk}");
    let read = call(Method::GET, &host, &one, Some(&t), None).await;
    assert_eq!(read.body["defaultAppSlug"], "sellium", "{}", read.body);
    let list = call(Method::GET, &host, GROUPS, Some(&t), None).await;
    let listed = list.body["groups"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["key"] == gk.as_str())
        .unwrap();
    assert_eq!(listed["defaultAppSlug"], "sellium");

    // Absent = unchanged.
    let res = call(
        Method::PUT,
        &host,
        &one,
        Some(&t),
        Some(json!({ "label": "Ventas 2" })),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["defaultAppSlug"], "sellium", "{}", res.body);
    assert_eq!(res.body["label"], "Ventas 2");

    // An unknown or malformed slug is 400 and changes nothing (the label too).
    for slug in [
        json!("no-existe-nunca"),
        json!("Bad Slug"),
        json!("a\u{0}b"),
    ] {
        let res = call(
            Method::PUT,
            &host,
            &one,
            Some(&t),
            Some(json!({ "label": "Cambiado", "defaultAppSlug": slug })),
        )
        .await;
        res.assert_problem(400, "VALIDATION_ERROR");
    }
    let kept = call(Method::GET, &host, &one, Some(&t), None).await;
    assert_eq!(kept.body["defaultAppSlug"], "sellium");
    assert_eq!(kept.body["label"], "Ventas 2");

    // Another app of the tenant replaces it; null clears it.
    let res = call(
        Method::PUT,
        &host,
        &one,
        Some(&t),
        Some(json!({ "defaultAppSlug": "arconte" })),
    )
    .await;
    assert_eq!(res.body["defaultAppSlug"], "arconte", "{}", res.body);
    let res = call(
        Method::PUT,
        &host,
        &one,
        Some(&t),
        Some(json!({ "defaultAppSlug": null })),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["defaultAppSlug"], Value::Null, "{}", res.body);
    assert_eq!(res.body["label"], "Ventas 2");
    for k in [&gk, &other] {
        call(
            Method::DELETE,
            &host,
            &format!("{GROUPS}/{k}"),
            Some(&t),
            None,
        )
        .await
        .assert_status(204);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_default_app_must_be_an_app_of_the_same_tenant() {
    let (acme, globex) = (host("acme"), host("globex"));
    let (ta, tg) = (admin(&acme).await, admin(&globex).await);
    // An app only globex has.
    let slug = key("da");
    let pool = sql().await;
    sqlx::query(
        "INSERT INTO meta_apps (id, tenant_id, slug, label) \
         SELECT $1, id, $2, 'Solo globex' FROM tenants WHERE slug = 'globex'",
    )
    .bind(Uuid::now_v7())
    .bind(&slug)
    .execute(&pool)
    .await
    .unwrap();
    let (gk, gg) = (key("gr"), key("gr"));
    let body = json!({ "key": gk, "label": "x", "defaultAppSlug": slug });
    call(Method::POST, &acme, GROUPS, Some(&ta), Some(body.clone()))
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    let body = json!({ "key": gg, "label": "x", "defaultAppSlug": slug });
    let res = call(Method::POST, &globex, GROUPS, Some(&tg), Some(body)).await;
    res.assert_status(201);
    assert_eq!(res.body["defaultAppSlug"], slug.as_str());
    // acme's group of another key cannot point at it either.
    group(&acme, &ta, &gk, &[]).await;
    call(
        Method::PUT,
        &acme,
        &format!("{GROUPS}/{gk}"),
        Some(&ta),
        Some(json!({ "defaultAppSlug": slug })),
    )
    .await
    .assert_problem(400, "VALIDATION_ERROR");
    call(
        Method::DELETE,
        &acme,
        &format!("{GROUPS}/{gk}"),
        Some(&ta),
        None,
    )
    .await
    .assert_status(204);
    call(
        Method::DELETE,
        &globex,
        &format!("{GROUPS}/{gg}"),
        Some(&tg),
        None,
    )
    .await
    .assert_status(204);
    sqlx::query("DELETE FROM meta_apps WHERE slug = $1")
        .bind(&slug)
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn me_default_app_is_null_without_groups_and_the_first_group_by_label_otherwise() {
    let host = host("acme");
    let t = admin(&host).await;
    let (uid, token) = new_user(&host, &t).await;
    assert_eq!(default_app_of_me(&host, &token).await, Value::Null);

    // The keys sort the other way round: only the label decides ("alfa" < "Beta", case-blind).
    let (g_beta, g_alfa, g_none) = (key("aa"), key("zz"), key("mm"));
    let visible = json!(["app.sellium:visible", "app.arconte:visible"]);
    make_group(&host, &t, &g_beta, "Beta", json!("sellium")).await;
    make_group(&host, &t, &g_alfa, "alfa", json!("arconte")).await;
    group(&host, &t, &g_none, &[]).await;
    for g in [&g_beta, &g_alfa, &g_none] {
        grant_group(&host, &t, g, visible.clone()).await;
    }
    join(&host, &t, &uid, &g_beta, Value::Null)
        .await
        .assert_status(204);
    assert_eq!(default_app_of_me(&host, &token).await, "sellium");
    // A group without a default app does not count even if it sorts first.
    join(&host, &t, &uid, &g_none, Value::Null)
        .await
        .assert_status(204);
    assert_eq!(default_app_of_me(&host, &token).await, "sellium");
    join(&host, &t, &uid, &g_alfa, Value::Null)
        .await
        .assert_status(204);
    assert_eq!(default_app_of_me(&host, &token).await, "arconte");

    // Editing the group's app and leaving the group are reflected at once.
    let path = format!("{GROUPS}/{g_alfa}");
    call(
        Method::PUT,
        &host,
        &path,
        Some(&t),
        Some(json!({ "defaultAppSlug": null })),
    )
    .await
    .assert_status(200);
    assert_eq!(default_app_of_me(&host, &token).await, "sellium");
    let m = format!("/api/v1/users/{uid}/permission-set-groups/{g_beta}");
    call(Method::DELETE, &host, &m, Some(&t), None)
        .await
        .assert_status(204);
    assert_eq!(default_app_of_me(&host, &token).await, Value::Null);
    for g in [&g_beta, &g_alfa, &g_none] {
        call(
            Method::DELETE,
            &host,
            &format!("{GROUPS}/{g}"),
            Some(&t),
            None,
        )
        .await
        .assert_status(204);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn me_default_app_skips_the_apps_the_user_cannot_see() {
    let host = host("acme");
    let t = admin(&host).await;
    let (uid, token) = new_user(&host, &t).await;
    let (g_first, g_second) = (key("gr"), key("gr"));
    // "A" sorts first but its app (arconte) is not granted to the user; "B" is sellium.
    make_group(&host, &t, &g_first, "A primero", json!("arconte")).await;
    make_group(&host, &t, &g_second, "B segundo", json!("sellium")).await;
    grant_group(&host, &t, &g_second, json!(["app.sellium:visible"])).await;
    for g in [&g_first, &g_second] {
        join(&host, &t, &uid, g, Value::Null)
            .await
            .assert_status(204);
    }
    assert_eq!(default_app_of_me(&host, &token).await, "sellium");

    // Visible but explicitly hidden by another group's set: skipped as well.
    grant_group(
        &host,
        &t,
        &g_first,
        json!(["app.arconte:visible", "app.sellium:hidden"]),
    )
    .await;
    assert_eq!(
        default_app_of_me(&host, &token).await,
        "arconte",
        "arconte is now visible and first; sellium is hidden"
    );
    grant_group(&host, &t, &g_first, json!(["app.arconte:hidden"])).await;
    assert_eq!(default_app_of_me(&host, &token).await, Value::Null);
    for g in [&g_first, &g_second] {
        call(
            Method::DELETE,
            &host,
            &format!("{GROUPS}/{g}"),
            Some(&t),
            None,
        )
        .await
        .assert_status(204);
    }
}
