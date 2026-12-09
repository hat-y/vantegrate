//! Upload, list, serve and delete of product images: what is accepted, what is refused (and that a
//! refusal stores nothing, neither a row nor a bucket object), byte-for-byte serving, soft delete.

use super::*;

const FIVE_MIB: usize = 5 * 1024 * 1024;

/// Everything a refused upload must leave untouched.
struct Snapshot {
    rows: i64,
    objects: i64,
    bucket: usize,
}

async fn snapshot(host: &str, product: &str) -> Snapshot {
    let tenant = tenant_id(host).await;
    Snapshot {
        rows: media_rows(product).await,
        objects: object_rows(tenant).await,
        bucket: bucket_objects(tenant).await,
    }
}

async fn assert_unchanged(host: &str, product: &str, before: &Snapshot, what: &str) {
    let after = snapshot(host, product).await;
    assert_eq!(after.rows, before.rows, "{what}: product_media rows");
    assert_eq!(after.objects, before.objects, "{what}: stored_objects rows");
    assert_eq!(after.bucket, before.bucket, "{what}: objects in the bucket");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn jpeg_and_png_uploads_are_listed_in_order_and_served_byte_for_byte() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    assert_eq!(
        list(&host, &t, &p).await.body,
        json!([]),
        "a new product has no images"
    );
    let tenant = tenant_id(&host).await;
    let bucket_before = bucket_objects(tenant).await;

    let png_bytes = png(640, 480, 3000, 1);
    let (ct, body) = form(&[
        ("metadata", None, None, br#"{"altText":"Taladro azul"}"#),
        ("file", Some("taladro.png"), Some("image/png"), &png_bytes),
    ]);
    let first = upload_raw(&host, &t, &p, &ct, body).await;
    first.assert_status(201);
    assert!(first.content_type.starts_with("application/json"));
    assert_eq!(first.body["productId"], p);
    assert_eq!(first.body["mimeType"], "image/png");
    assert_eq!(first.body["byteLength"], png_bytes.len());
    assert_eq!(
        (first.body["width"].as_i64(), first.body["height"].as_i64()),
        (Some(640), Some(480))
    );
    assert_eq!(first.body["position"], 0);
    assert_eq!(first.body["altText"], "Taladro azul");
    let created = first.body["createdAt"].as_str().unwrap();
    assert!(
        created.parse::<chrono::DateTime<chrono::Utc>>().is_ok(),
        "{created}"
    );
    assert_eq!(Uuid::parse_str(&first.id()).unwrap().get_version_num(), 7);

    let jpeg_bytes = jpeg(320, 200, 5000, 9);
    let second = upload(&host, &t, &p, "image/jpeg", &jpeg_bytes).await;
    second.assert_status(201);
    assert_eq!(second.body["mimeType"], "image/jpeg");
    assert_eq!(
        (
            second.body["width"].as_i64(),
            second.body["height"].as_i64()
        ),
        (Some(320), Some(200))
    );
    assert_eq!(second.body["position"], 1);
    assert!(
        second.body.get("altText").is_none(),
        "no alt text was sent: {}",
        second.body
    );

    // The admin list: a bare array, first image first, exactly the documented members.
    let listed = list(&host, &t, &p).await;
    listed.assert_status(200);
    let items = listed.body.as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0], first.body);
    assert_eq!(items[1], second.body);
    let mut keys: Vec<&String> = items[0].as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(
        keys,
        [
            "altText",
            "byteLength",
            "createdAt",
            "height",
            "id",
            "mimeType",
            "position",
            "productId",
            "width"
        ]
    );

    // Served bytes equal the uploaded ones, with the stored type and the safe headers.
    for (res, bytes, mime) in [
        (&first, &png_bytes, "image/png"),
        (&second, &jpeg_bytes, "image/jpeg"),
    ] {
        let got = serve(&host, &t, &res.id()).await;
        got.assert_status(200);
        assert_eq!(
            &got.bytes, bytes,
            "served bytes differ from the uploaded ones"
        );
        assert_eq!(got.content_type, mime);
        assert_eq!(got.headers["x-content-type-options"], "nosniff");
        assert_eq!(got.headers["cache-control"], "private, max-age=300");
        assert_eq!(
            got.headers["content-length"].to_str().unwrap(),
            bytes.len().to_string()
        );
    }
    // Both images are really in the bucket, under this tenant's prefix.
    assert_eq!(bucket_objects(tenant).await, bucket_before + 2);
    assert_eq!(media_rows(&p).await, 2);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn the_type_is_decided_by_the_bytes_never_by_the_declared_header() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    // PNG bytes declared as text: accepted and stored as what they are.
    let png_bytes = png(8, 8, 100, 3);
    let res = upload(&host, &t, &p, "text/plain", &png_bytes).await;
    res.assert_status(201);
    assert_eq!(res.body["mimeType"], "image/png");
    assert_eq!(serve(&host, &t, &res.id()).await.content_type, "image/png");
    // Text declared as a PNG: refused.
    let before = snapshot(&host, &p).await;
    upload(
        &host,
        &t,
        &p,
        "image/png",
        b"<html><script>alert(1)</script></html>",
    )
    .await
    .assert_problem(415, "STORAGE_CONTENT_TYPE_NOT_ALLOWED");
    assert_eq!(media_rows(&p).await, before.rows);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn a_type_outside_the_allowlist_is_415_and_nothing_is_stored() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    let before = snapshot(&host, &p).await;
    let svg: &[u8] = b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>1</script></svg>";
    let cases: [(&str, &[u8]); 6] = [
        ("a text file", b"just some text"),
        ("an svg", svg),
        ("a pdf", b"%PDF-1.7 1 0 obj"),
        ("an empty file", b""),
        ("a bmp", b"BM\x36\x00\x00\x00"),
        ("an executable", b"MZ\x90\x00\x03\x00"),
    ];
    for (what, bytes) in cases {
        let res = upload(&host, &t, &p, "image/png", bytes).await;
        res.assert_problem(415, "STORAGE_CONTENT_TYPE_NOT_ALLOWED");
        assert_unchanged(&host, &p, &before, what).await;
    }
    // An image format that is allowed but whose header gives no size is a 422, also storing nothing.
    let truncated = &png(1, 1, 0, 0)[..20];
    let res = upload(&host, &t, &p, "image/png", truncated).await;
    res.assert_problem(422, "MEDIA_DIMENSIONS_UNREADABLE");
    assert_eq!(res.pointers(), ["/file"]);
    let zero = png(0, 10, 10, 0);
    upload(&host, &t, &p, "image/png", &zero)
        .await
        .assert_problem(422, "MEDIA_DIMENSIONS_UNREADABLE");
    assert_unchanged(&host, &p, &before, "unreadable dimensions").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn an_image_over_5_mib_is_413_and_nothing_is_stored_while_exactly_5_mib_is_accepted() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    let before = snapshot(&host, &p).await;
    let header = png(2, 2, 0, 0).len();
    let too_big = png(2, 2, FIVE_MIB + 1 - header, 5);
    assert_eq!(too_big.len(), FIVE_MIB + 1);
    let res = upload(&host, &t, &p, "image/png", &too_big).await;
    res.assert_problem(413, "STORAGE_OBJECT_TOO_LARGE");
    assert_unchanged(&host, &p, &before, "5 MiB + 1 byte").await;

    let exact = png(2, 2, FIVE_MIB - header, 6);
    assert_eq!(exact.len(), FIVE_MIB);
    let ok = upload(&host, &t, &p, "image/png", &exact).await;
    ok.assert_status(201);
    assert_eq!(ok.body["byteLength"], FIVE_MIB);
    let got = serve(&host, &t, &ok.id()).await;
    assert_eq!(got.bytes.len(), FIVE_MIB);
    assert_eq!(
        got.bytes, exact,
        "the largest accepted image comes back intact"
    );
    assert_eq!(media_rows(&p).await, before.rows + 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn malformed_uploads_are_400_with_pointers_and_nothing_is_stored() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    let before = snapshot(&host, &p).await;
    let img = png(4, 4, 10, 0);

    // Not a multipart form at all.
    let res = upload_raw(&host, &t, &p, "application/json", b"{\"file\":1}".to_vec()).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    // No part called `file`.
    let (ct, body) = form(&[("image", Some("a.png"), Some("image/png"), &img)]);
    let res = upload_raw(&host, &t, &p, &ct, body).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(res.pointers(), ["/file"]);
    // Two `file` parts.
    let (ct, body) = form(&[
        ("file", Some("a.png"), None, &img),
        ("file", Some("b.png"), None, &img),
    ]);
    upload_raw(&host, &t, &p, &ct, body)
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    // A multipart body cut before its closing boundary.
    let (ct, mut body) = form(&[("file", Some("a.png"), None, &img)]);
    body.truncate(body.len() - 12);
    upload_raw(&host, &t, &p, &ct, body)
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    // Bad metadata: not JSON, not an object, alt text too long or not a string.
    let long = format!(r#"{{"altText":"{}"}}"#, "x".repeat(201));
    for bad in ["not json", "[]", long.as_str(), r#"{"altText":5}"#] {
        let (ct, body) = form(&[
            ("metadata", None, None, bad.as_bytes()),
            ("file", Some("a.png"), None, &img),
        ]);
        let res = upload_raw(&host, &t, &p, &ct, body).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(
            res.pointers()[0].starts_with("/metadata"),
            "{bad}: {:?}",
            res.pointers()
        );
    }
    assert_unchanged(&host, &p, &before, "malformed uploads").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn a_product_that_does_not_exist_or_is_not_a_product_is_404_and_nothing_is_stored() {
    let host = acme();
    let t = admin(&host).await;
    let customer = record(&host, &t, "Customer", json!({ "Name": base("Cust ") })).await;
    customer.assert_status(201);
    let (customer_id, tenant) = (customer.id(), tenant_id(&host).await);
    let (rows_before, bucket_before) = (object_rows(tenant).await, bucket_objects(tenant).await);
    let img = png(4, 4, 10, 0);
    for id in [
        Uuid::now_v7().to_string(),
        customer_id.clone(),
        "not-a-uuid".into(),
    ] {
        upload(&host, &t, &id, "image/png", &img)
            .await
            .assert_problem(404, "RECORD_NOT_FOUND");
        list(&host, &t, &id)
            .await
            .assert_problem(404, "RECORD_NOT_FOUND");
    }
    // A soft-deleted product has no media routes either.
    let p = product(&host, &t).await;
    let path = format!("/api/v1/objects/Product/records/{p}/delete");
    call(Method::POST, &host, &path, Some(&t), Some(json!({})))
        .await
        .assert_status(204);
    upload(&host, &t, &p, "image/png", &img)
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    assert_eq!(object_rows(tenant).await, rows_before);
    assert_eq!(bucket_objects(tenant).await, bucket_before);
    // Ids that are not images: 404 `MEDIA_NOT_FOUND` on serve and delete.
    for id in [Uuid::now_v7().to_string(), "nope".into()] {
        serve(&host, &t, &id)
            .await
            .assert_problem(404, "MEDIA_NOT_FOUND");
        remove(&host, &t, &id)
            .await
            .assert_problem(404, "MEDIA_NOT_FOUND");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn soft_delete_hides_the_image_everywhere_removes_the_object_and_is_idempotent() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    let tenant = tenant_id(&host).await;
    let keep_bytes = png(5, 5, 400, 11);
    let drop_bytes = png(6, 6, 400, 12);
    let keep = upload(&host, &t, &p, "image/png", &keep_bytes).await;
    let gone = upload(&host, &t, &p, "image/png", &drop_bytes).await;
    keep.assert_status(201);
    gone.assert_status(201);
    let bucket_with_both = bucket_objects(tenant).await;
    let object: Uuid =
        sqlx::query_scalar("SELECT stored_object_id FROM product_media WHERE id = $1")
            .bind(gone.id().parse::<Uuid>().unwrap())
            .fetch_one(&sql().await)
            .await
            .unwrap();

    remove(&host, &t, &gone.id()).await.assert_status(204);
    // Gone from the list; the other image is untouched; the deleted one answers 410.
    let listed = list(&host, &t, &p).await;
    let ids: Vec<&str> = listed
        .body
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, [keep.id()]);
    serve(&host, &t, &gone.id())
        .await
        .assert_problem(410, "MEDIA_GONE");
    assert_eq!(serve(&host, &t, &keep.id()).await.bytes, keep_bytes);
    // Soft: the rows stay, marked deleted, the stored object too; the bytes left the bucket.
    let (media_deleted, object_deleted): (bool, bool) = sqlx::query_as(
        "SELECT m.deleted_at IS NOT NULL, o.deleted_at IS NOT NULL FROM product_media m \
         JOIN stored_objects o ON o.id = m.stored_object_id WHERE m.id = $1",
    )
    .bind(gone.id().parse::<Uuid>().unwrap())
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert!(
        media_deleted && object_deleted,
        "soft delete marks both rows"
    );
    assert_eq!(media_rows(&p).await, 2);
    assert_eq!(
        bucket_objects(tenant).await,
        bucket_with_both - 1,
        "the deleted image's bytes are gone"
    );
    // Deleting again changes nothing and still answers 204.
    let stamp = |id: Uuid| async move {
        sqlx::query_scalar::<_, chrono::DateTime<chrono::Utc>>(
            "SELECT deleted_at FROM stored_objects WHERE id = $1",
        )
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
    };
    let first = stamp(object).await;
    remove(&host, &t, &gone.id()).await.assert_status(204);
    assert_eq!(
        stamp(object).await,
        first,
        "the second delete did not touch the row"
    );
    // A new image after a delete goes at the end (positions are never reused).
    let third = upload(&host, &t, &p, "image/png", &png(7, 7, 10, 13)).await;
    third.assert_status(201);
    assert_eq!(third.body["position"], 2);
}

/// The database write after the upload fails (a trigger of the test rejects one marked alt text):
/// the answer is a 500, no row is left, and the object the upload already put in the bucket is
/// deleted again (the T37 orphan advisory). A control upload proves the listing sees objects.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn a_failed_database_write_after_the_upload_leaves_no_object_behind() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    let tenant = tenant_id(&host).await;
    let pool = sql().await;
    for stmt in [
        "CREATE OR REPLACE FUNCTION t45_fail_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN \
         IF NEW.alt_text LIKE 't45-fail-%' THEN RAISE EXCEPTION 't45 forced failure'; END IF; \
         RETURN NEW; END $$",
        "DROP TRIGGER IF EXISTS t45_fail_insert ON product_media",
        "CREATE TRIGGER t45_fail_insert BEFORE INSERT ON product_media \
         FOR EACH ROW EXECUTE FUNCTION t45_fail_insert()",
    ] {
        sqlx::query(stmt).execute(&pool).await.unwrap();
    }
    let outcome = tokio::spawn(async move {
        let img = png(3, 3, 64, 21);
        let before = snapshot(&host, &p).await;
        let (ct, body) = form(&[
            ("metadata", None, None, br#"{"altText":"t45-fail-1"}"#),
            ("file", Some("a.png"), None, &img),
        ]);
        let res = upload_raw(&host, &t, &p, &ct, body).await;
        res.assert_problem(500, "INTERNAL_ERROR");
        assert_unchanged(&host, &p, &before, "failed record").await;
        // Control: the same upload without the marker works and adds exactly one object.
        let ok = upload(&host, &t, &p, "image/png", &img).await;
        ok.assert_status(201);
        let after = snapshot(&host, &p).await;
        assert_eq!(
            (after.rows, after.objects, after.bucket),
            (before.rows + 1, before.objects + 1, before.bucket + 1)
        );
    })
    .await;
    sqlx::query("DROP TRIGGER IF EXISTS t45_fail_insert ON product_media")
        .execute(&pool)
        .await
        .unwrap();
    let _ = tenant;
    outcome.unwrap();
}
