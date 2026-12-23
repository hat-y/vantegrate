//! sellium-records S14: a Product record carries the ids of its live pictures (main first), and
//! changing them asks edit on the pictures field (`imageKeys`) too.

use super::*;

/// `pictures` of the record as `t` reads it, and as the list answers it.
async fn pictures(host: &str, t: &str, product: &str) -> (Value, Value) {
    let path = format!("/api/v1/objects/Product/records/{product}");
    let one = call(Method::GET, host, &path, Some(t), None).await;
    one.assert_status(200);
    let name = one.body["data"]["Name"].as_str().unwrap();
    let list = format!(
        "/api/v1/objects/Product/records?filter%5BName%5D={}",
        name.replace(' ', "%20")
    );
    let list = call(Method::GET, host, &list, Some(t), None).await;
    list.assert_status(200);
    let row = &list.body["items"].as_array().unwrap()[0];
    assert_eq!(row["id"], product, "{}", list.text());
    (one.body["pictures"].clone(), row["pictures"].clone())
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn a_product_and_its_list_row_carry_its_live_pictures_main_first() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    assert_eq!(pictures(&host, &t, &p).await, (json!([]), json!([])));
    let first = upload(&host, &t, &p, "image/png", &png(4, 4, 10, 1))
        .await
        .id();
    let second = upload(&host, &t, &p, "image/png", &png(4, 4, 10, 2))
        .await
        .id();
    let both = json!([first, second]);
    assert_eq!(pictures(&host, &t, &p).await, (both.clone(), both));
    // Removing the main one makes the next one the main; removing the last leaves none.
    remove(&host, &t, &first).await.assert_status(204);
    let one = json!([second]);
    assert_eq!(pictures(&host, &t, &p).await, (one.clone(), one));
    remove(&host, &t, &second).await.assert_status(204);
    assert_eq!(pictures(&host, &t, &p).await, (json!([]), json!([])));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn the_pictures_field_decides_who_sees_them_and_who_changes_them() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    let m = upload(&host, &t, &p, "image/png", &png(4, 4, 10, 3))
        .await
        .id();
    // Every grant on the object, none on any field.
    let user = new_user(&host, &t).await;
    let object = ["read", "edit", "view_all", "modify_all"].map(|a| format!("products:{a}"));
    grant(&host, &t, &user, &object).await;
    let path = format!("/api/v1/objects/Product/records/{p}");
    let read = call(Method::GET, &host, &path, Some(&user), None).await;
    read.assert_status(200);
    assert!(read.body.get("pictures").is_none(), "{}", read.text());

    // Reading the field shows them, without letting anything change.
    grant(&host, &t, &user, &["products.imageKeys:read".into()]).await;
    let read = call(Method::GET, &host, &path, Some(&user), None).await;
    assert_eq!(read.body["pictures"], json!([m]), "{}", read.text());
    let rows = media_rows(&p).await;
    for res in [
        upload(&host, &user, &p, "image/png", &png(4, 4, 10, 4)).await,
        remove(&host, &user, &m).await,
    ] {
        res.assert_problem(403, "FORBIDDEN");
        assert!(
            res.text().contains("products.imageKeys:edit"),
            "{}",
            res.text()
        );
    }
    assert_eq!(media_rows(&p).await, rows);
    serve(&host, &t, &m).await.assert_status(200);

    grant(&host, &t, &user, &["products.imageKeys:edit".into()]).await;
    upload(&host, &user, &p, "image/png", &png(4, 4, 10, 5))
        .await
        .assert_status(201);
    remove(&host, &user, &m).await.assert_status(204);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn an_empty_file_and_a_renamed_file_that_is_no_image_are_refused() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    for bytes in [&b""[..], &b"%PDF-1.7 not a picture"[..]] {
        let (ct, body) = form(&[("file", Some("foto.png"), Some("image/png"), bytes)]);
        upload_raw(&host, &t, &p, &ct, body)
            .await
            .assert_problem(415, "STORAGE_CONTENT_TYPE_NOT_ALLOWED");
    }
    assert_eq!(media_rows(&p).await, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn the_chosen_main_picture_goes_first_and_the_others_keep_their_order() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t).await;
    let mut ids = Vec::new();
    for seed in 0..3 {
        ids.push(
            upload(&host, &t, &p, "image/png", &png(4, 4, 10, seed))
                .await
                .id(),
        );
    }
    let [a, b, c] = [&ids[0], &ids[1], &ids[2]];
    let main = |media: String, token: String, host: String| async move {
        let path = format!("/api/core/media/{media}/main");
        call(Method::POST, &host, &path, Some(&token), None).await
    };
    for (chosen, order) in [(c, [c, a, b]), (b, [b, c, a]), (b, [b, c, a])] {
        main(chosen.clone(), t.clone(), host.clone())
            .await
            .assert_status(204);
        assert_eq!(pictures(&host, &t, &p).await.0, json!(order));
    }
    // Someone who only reads, and another tenant, move nothing.
    let reader = new_user(&host, &t).await;
    grant_on(&host, &t, &reader, "products", &["read", "view_all"]).await;
    main(a.clone(), reader, host.clone())
        .await
        .assert_problem(403, "FORBIDDEN");
    main(a.clone(), admin(&globex()).await, globex())
        .await
        .assert_problem(404, "MEDIA_NOT_FOUND");
    remove(&host, &t, a).await.assert_status(204);
    main(a.clone(), t.clone(), host.clone())
        .await
        .assert_problem(410, "MEDIA_GONE");
    assert_eq!(pictures(&host, &t, &p).await.0, json!([b, c]));
}
