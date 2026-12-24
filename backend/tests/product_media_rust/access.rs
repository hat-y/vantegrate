//! Who may use the media routes: session (401), `media` licence (403 `MODULE_NOT_LICENSED`, before
//! any capability), the Product capability (403 `FORBIDDEN`: `read` to list/serve, `edit` to
//! upload/choose the main one/delete), record visibility (404) and tenant isolation. Every refusal leaves the stored
//! data unchanged.

use super::*;

const MODULE: &str = "media";

/// The five routes with real ids; returns (status, code) of each call made with `token` (`None` =
/// no session) in the order upload, list, serve, main, delete. Delete goes last on purpose.
async fn five_calls(
    host: &str,
    token: Option<&str>,
    product: &str,
    media: &str,
) -> Vec<(u16, String)> {
    let img = png(4, 4, 10, 0);
    let (ct, body) = form(&[("file", Some("a.png"), Some("image/png"), &img)]);
    let path = format!("/api/admin/products/{product}/media");
    let base = env("TENANCY_BASE_URL");
    let upload = request(
        &base,
        Method::POST,
        host,
        &path,
        token,
        Some(&ct),
        Some(body),
    )
    .await;
    let listed = request(&base, Method::GET, host, &path, token, None, None).await;
    let media_path = format!("/api/core/media/{media}");
    let served = request(&base, Method::GET, host, &media_path, token, None, None).await;
    let main_path = format!("{media_path}/main");
    let chosen = request(&base, Method::POST, host, &main_path, token, None, None).await;
    let removed = request(&base, Method::DELETE, host, &media_path, token, None, None).await;
    [upload, listed, served, chosen, removed]
        .iter()
        .map(|r| {
            (
                r.status.as_u16(),
                r.body["code"].as_str().unwrap_or("").to_string(),
            )
        })
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn without_a_session_every_route_is_401() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    let m = upload(&host, &t, &p, "image/png", &png(4, 4, 10, 1))
        .await
        .id();
    let rows = media_rows(&p).await;
    for (status, code) in five_calls(&host, None, &p, &m).await {
        assert_eq!((status, code.as_str()), (401, "UNAUTHORIZED"));
    }
    assert_eq!(media_rows(&p).await, rows);
    assert_eq!(
        serve(&host, &t, &m).await.status,
        200,
        "the image is still there"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn a_tenant_without_the_media_licence_gets_403_before_anything_else_and_nothing_changes() {
    let host = globex();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    let m = upload(&host, &t, &p, "image/png", &png(4, 4, 10, 2))
        .await
        .id();
    let tenant = tenant_id(&host).await;
    let (rows, objects, bucket) = (
        media_rows(&p).await,
        object_rows(tenant).await,
        bucket_objects(tenant).await,
    );
    let pool = sql().await;
    sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = $2")
        .bind(tenant)
        .bind(MODULE)
        .execute(&pool)
        .await
        .unwrap();
    let (h, tk, pp, mm) = (host.clone(), t.clone(), p.clone(), m.clone());
    let outcome = tokio::spawn(async move {
        let (host, t, p, m) = (h, tk, pp, mm);
        // The administrator holds every capability, so only the licence can be the reason; a
        // product id that does not exist answers the same 403 (the licence is checked first).
        for (status, code) in five_calls(&host, Some(&t), &p, &m).await {
            assert_eq!((status, code.as_str()), (403, "MODULE_NOT_LICENSED"));
        }
        let ghost = Uuid::now_v7().to_string();
        for (status, code) in five_calls(&host, Some(&t), &ghost, &ghost).await {
            assert_eq!((status, code.as_str()), (403, "MODULE_NOT_LICENSED"));
        }
        // Acme still has the licence.
        let a = admin(&acme()).await;
        let ap = product(&acme(), &a).await;
        upload(&acme(), &a, &ap, "image/png", &png(4, 4, 10, 3))
            .await
            .assert_status(201);
    })
    .await;
    sqlx::query(
        "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    )
    .bind(tenant)
    .bind(MODULE)
    .execute(&pool)
    .await
    .unwrap();
    outcome.unwrap();
    assert_eq!(
        (
            media_rows(&p).await,
            object_rows(tenant).await,
            bucket_objects(tenant).await
        ),
        (rows, objects, bucket),
        "the refused calls stored and deleted nothing"
    );
    // With the licence back the image is served again.
    serve(&host, &t, &m).await.assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn the_product_capability_decides_read_versus_edit_and_record_visibility_applies() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    let bytes = png(4, 4, 200, 4);
    let m = upload(&host, &t, &p, "image/png", &bytes).await.id();
    let tenant = tenant_id(&host).await;
    let (rows, objects, bucket) = (
        media_rows(&p).await,
        object_rows(tenant).await,
        bucket_objects(tenant).await,
    );

    // No grants at all: 403 naming the missing capability, on all five routes.
    let nobody = new_user(&host, &t).await;
    let calls = five_calls(&host, Some(&nobody), &p, &m).await;
    for (status, code) in &calls {
        assert_eq!((*status, code.as_str()), (403, "FORBIDDEN"));
    }
    let res = upload(&host, &nobody, &p, "image/png", &bytes).await;
    assert!(
        res.body["detail"]
            .as_str()
            .unwrap()
            .contains("products:edit"),
        "{}",
        res.text()
    );
    assert!(
        list(&host, &nobody, &p).await.body["detail"]
            .as_str()
            .unwrap()
            .contains("products:read")
    );

    // `read` + `view_all` lists and serves the admin's product but may not change anything.
    let reader = new_user(&host, &t).await;
    grant_on(&host, &t, &reader, "products", &["read", "view_all"]).await;
    list(&host, &reader, &p).await.assert_status(200);
    assert_eq!(serve(&host, &reader, &m).await.bytes, bytes);
    for res in [
        upload(&host, &reader, &p, "image/png", &bytes).await,
        remove(&host, &reader, &m).await,
        make_main(&host, &reader, &m).await,
    ] {
        res.assert_problem(403, "FORBIDDEN");
        assert!(
            res.body["detail"]
                .as_str()
                .unwrap()
                .contains("products:edit")
        );
    }
    // `read` without `view_all` does not see a product owned by someone else: 404, like the records API.
    let blind = new_user(&host, &t).await;
    grant_on(&host, &t, &blind, "products", &["read"]).await;
    list(&host, &blind, &p)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    serve(&host, &blind, &m)
        .await
        .assert_problem(404, "MEDIA_NOT_FOUND");

    // `edit` without `modify_all` cannot write to a product it does not own (404), but owns and
    // manages the images of its own product.
    let editor = new_user(&host, &t).await;
    grant_on(
        &host,
        &t,
        &editor,
        "products",
        &["read", "create", "edit", "view_all"],
    )
    .await;
    upload(&host, &editor, &p, "image/png", &bytes)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    remove(&host, &editor, &m)
        .await
        .assert_problem(404, "MEDIA_NOT_FOUND");
    make_main(&host, &editor, &m)
        .await
        .assert_problem(404, "MEDIA_NOT_FOUND");
    assert_eq!(
        (
            media_rows(&p).await,
            object_rows(tenant).await,
            bucket_objects(tenant).await
        ),
        (rows, objects, bucket),
        "every refusal left the data unchanged"
    );
    let own = product(&host, &editor).await;
    let mine = upload(&host, &editor, &own, "image/png", &bytes).await;
    mine.assert_status(201);
    remove(&host, &editor, &mine.id()).await.assert_status(204);
    // `modify_all` reaches other people's products.
    let manager = new_user(&host, &t).await;
    grant_on(
        &host,
        &t,
        &manager,
        "products",
        &["read", "edit", "modify_all"],
    )
    .await;
    let theirs = upload(&host, &manager, &p, "image/png", &png(5, 5, 20, 5)).await;
    theirs.assert_status(201);
    remove(&host, &manager, &theirs.id())
        .await
        .assert_status(204);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn another_tenant_cannot_see_serve_list_upload_to_or_delete_an_image() {
    let (acme_host, globex_host) = (acme(), globex());
    let a = admin(&acme_host).await;
    let g = admin(&globex_host).await;
    let p = product(&acme_host, &a).await;
    let bytes = png(9, 9, 300, 7);
    let m = upload(&acme_host, &a, &p, "image/png", &bytes).await.id();
    let acme_tenant = tenant_id(&acme_host).await;
    let (rows, objects, bucket) = (
        media_rows(&p).await,
        object_rows(acme_tenant).await,
        bucket_objects(acme_tenant).await,
    );

    // The globex administrator holds every capability: only tenancy can be the reason.
    serve(&globex_host, &g, &m)
        .await
        .assert_problem(404, "MEDIA_NOT_FOUND");
    remove(&globex_host, &g, &m)
        .await
        .assert_problem(404, "MEDIA_NOT_FOUND");
    list(&globex_host, &g, &p)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    upload(&globex_host, &g, &p, "image/png", &bytes)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    // An acme token presented on globex's host is not a session there at all.
    serve(&globex_host, &a, &m)
        .await
        .assert_problem(401, "UNAUTHORIZED");
    // Nothing moved, and acme still serves and lists its image.
    assert_eq!(
        (
            media_rows(&p).await,
            object_rows(acme_tenant).await,
            bucket_objects(acme_tenant).await
        ),
        (rows, objects, bucket)
    );
    assert_eq!(serve(&acme_host, &a, &m).await.bytes, bytes);
    assert_eq!(
        list(&acme_host, &a, &p)
            .await
            .body
            .as_array()
            .unwrap()
            .len(),
        1
    );
    // The object lives under the tenant's own prefix.
    let key: String = sqlx::query_scalar(
        "SELECT o.object_key FROM product_media m JOIN stored_objects o ON o.id = m.stored_object_id WHERE m.id = $1",
    )
    .bind(m.parse::<Uuid>().unwrap())
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert!(key.starts_with(&format!("{acme_tenant}/media/")), "{key}");
}
