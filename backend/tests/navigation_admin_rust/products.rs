//! Products Vantegrate offers that the company has not contracted and that have no app yet
//! (setup-vantegrate-look T24, S19i): listed for «Apps de la empresa», and nothing else.

use super::*;

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn revio_is_listed_as_not_contracted_and_no_navigation_route_touches_it() {
    let t = admin().await;
    let want = json!([{
        "slug": "revio",
        "label": "Revio",
        "description": "Campañas salientes por WhatsApp: carritos abandonados, reactivación de clientes y cobranza.",
        "licensed": false,
    }]);
    let list = call(Method::GET, ADMIN, Some(&t), None).await;
    list.assert_status(200);
    assert_eq!(list.body["products"], want);
    let slugs = |body: &Value| -> Vec<String> {
        body["apps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a["slug"].as_str().unwrap().to_string())
            .collect()
    };
    let apps = slugs(&list.body);
    assert!(!apps.iter().any(|s| s == "revio"), "{apps:?}");

    // Not in the launcher.
    let nav = call(Method::GET, NAV, Some(&t), None).await;
    nav.assert_status(200);
    assert!(!nav.body.to_string().contains("revio"), "{}", nav.body);

    // Not renamed, activated, given tabs or reordered.
    let change = json!({ "label": "Otro", "isActive": true });
    call(
        Method::PATCH,
        &format!("{ADMIN}/apps/revio"),
        Some(&t),
        Some(change),
    )
    .await
    .assert_problem(404, "APP_NOT_FOUND");
    let tab = json!({ "slug": "inicio", "label": "Inicio", "componentKey": "X" });
    call(
        Method::POST,
        &format!("{ADMIN}/apps/revio/tabs"),
        Some(&t),
        Some(tab),
    )
    .await
    .assert_problem(404, "APP_NOT_FOUND");
    let mut order = apps.clone();
    order.push("revio".into());
    call(
        Method::PUT,
        &format!("{ADMIN}/apps/order"),
        Some(&t),
        Some(json!({ "slugs": order })),
    )
    .await
    .assert_problem(422, "INVALID_ORDER");
    // And the company cannot make an app of its own under the product's name.
    let made = call(
        Method::POST,
        &format!("{ADMIN}/apps"),
        Some(&t),
        Some(json!({ "slug": "revio", "label": "Otra" })),
    )
    .await;
    made.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(made.pointers(), ["/slug"]);
    let after = call(Method::GET, ADMIN, Some(&t), None).await;
    assert_eq!(slugs(&after.body), apps);
    assert_eq!(after.body["products"], want);
}

/// The name of an offered product cannot be taken by another app, however it is written.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn no_app_is_created_or_renamed_with_the_name_of_an_offered_product() {
    let t = admin().await;
    let apps = format!("{ADMIN}/apps");
    let slug = format!("na-{}", &uuid::Uuid::now_v7().simple().to_string()[20..]);
    for label in ["Revio", "  re VIO ", "REVIO"] {
        let body = json!({ "slug": slug, "label": label });
        let made = call(Method::POST, &apps, Some(&t), Some(body)).await;
        made.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(made.pointers(), ["/label"], "{label}");
    }
    let body = json!({ "slug": slug, "label": "Revios" });
    call(Method::POST, &apps, Some(&t), Some(body))
        .await
        .assert_status(201);
    let one = format!("{apps}/{slug}");
    for label in ["Revio", "r e v i o"] {
        let res = call(
            Method::PATCH,
            &one,
            Some(&t),
            Some(json!({ "label": label })),
        )
        .await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), ["/label"], "{label}");
    }
    // The shared tenant keeps no test app.
    let list = call(Method::GET, ADMIN, Some(&t), None).await;
    let ours = list.body["apps"].as_array().unwrap();
    let ours = ours.iter().find(|a| a["slug"] == slug.as_str()).unwrap();
    assert_eq!(ours["label"], "Revios", "a refused rename changes nothing");
    sweep().await;
}
