//! A server started without object storage (`LIMITS_BASE_URL`): uploads answer 503
//! `STORAGE_NOT_CONFIGURED` and store nothing, while the public catalog keeps serving.

use super::*;

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL, TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn without_storage_an_upload_is_503_and_stores_nothing_and_the_catalog_still_answers() {
    let limits = env("LIMITS_BASE_URL");
    let host = acme();
    let t = admin(&host).await; // the shared database: the same user and product
    let tl = login_at(
        &limits,
        &host,
        &env("CONTRACT_USERNAME"),
        &env("CONTRACT_PASSWORD"),
    )
    .await;
    let p = product(&host, &t).await;
    let tenant = tenant_id(&host).await;
    let (rows, objects, bucket) = (
        media_rows(&p).await,
        object_rows(tenant).await,
        bucket_objects(tenant).await,
    );
    let (ct, body) = form(&[("file", Some("a.png"), Some("image/png"), &png(4, 4, 10, 61))]);
    let res = upload_at(&limits, &host, &tl, &p, &ct, body).await;
    res.assert_problem(503, "STORAGE_NOT_CONFIGURED");
    // The refusal comes after the checks that need no body: an unknown product is still a 404.
    let ghost = Uuid::now_v7().to_string();
    let (ct, body) = form(&[("file", Some("a.png"), None, &png(4, 4, 10, 62))]);
    upload_at(&limits, &host, &tl, &ghost, &ct, body)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    assert_eq!(
        (
            media_rows(&p).await,
            object_rows(tenant).await,
            bucket_objects(tenant).await
        ),
        (rows, objects, bucket)
    );
    // An image uploaded through the configured server is not listed by the public catalog of the
    // server without storage (no URL can be signed), which still answers 200 with `media: []`.
    let bytes = png(9, 9, 60, 63);
    let up = upload(&host, &t, &p, "image/png", &bytes).await;
    up.assert_status(201);
    let slug: String =
        sqlx::query_scalar("SELECT data ->> 'slug' FROM custom_object_records WHERE id = $1")
            .bind(p.parse::<Uuid>().unwrap())
            .fetch_one(&sql().await)
            .await
            .unwrap();
    let category = record(
        &host,
        &t,
        "Category",
        json!({ "Name": base("Cat "), "slug": base("c-") }),
    )
    .await;
    category.assert_status(201);
    call(
        Method::PATCH,
        &host,
        &format!("/api/v1/objects/Product/records/{p}"),
        Some(&t),
        Some(json!({ "data": { "familyId": category.id(), "status": "activo" } })),
    )
    .await
    .assert_status(200);
    let on_limits = request(
        &limits,
        Method::GET,
        &host,
        &format!("/api/products/{slug}"),
        None,
        None,
        None,
    )
    .await;
    on_limits.assert_status(200);
    assert_eq!(on_limits.body["media"], json!([]));
    let on_main = call(
        Method::GET,
        &host,
        &format!("/api/products/{slug}"),
        None,
        None,
    )
    .await;
    assert_eq!(
        on_main.body["media"].as_array().unwrap().len(),
        1,
        "the configured server lists it"
    );
}
