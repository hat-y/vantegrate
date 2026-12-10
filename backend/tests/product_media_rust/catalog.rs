//! The public catalog (`GET /api/products`, `/api/products/{slug}`) with product images: what
//! braviktools-front reads stays as it was (`imageKeys` untouched, every old member present), and
//! `media` lists the live images of ACTIVE public products with a working presigned URL.

use std::collections::BTreeSet;

use super::*;

async fn public_get(host: &str, path: &str) -> Res {
    request(
        &env("TENANCY_BASE_URL"),
        Method::GET,
        host,
        path,
        None,
        None,
        None,
    )
    .await
}

fn keys(v: &Value) -> BTreeSet<String> {
    v.as_object().unwrap().keys().cloned().collect()
}

fn set(names: &[&str]) -> BTreeSet<String> {
    names.iter().map(|s| (*s).to_string()).collect()
}

struct Catalog {
    host: String,
    token: String,
    category_slug: String,
    slug: String,
    product: String,
}

/// A category and an active, public product in it (with `imageKeys` the front reads).
async fn catalog_product(host: &str) -> Catalog {
    let token = admin(host).await;
    let category_slug = base("cat-");
    let category = record(
        host,
        &token,
        "Category",
        json!({ "Name": format!("Cat {category_slug}"), "slug": category_slug, "displayOrder": 3 }),
    )
    .await;
    category.assert_status(201);
    let slug = base("taladro-");
    let data = json!({
        "Name": base("Taladro "), "slug": slug, "familyId": category.id(), "sku": format!("SKU-{slug}"),
        "shortDescription": "Resumen", "longDescription": "Detalle", "status": "activo",
        "priceCents": 125050, "currency": "ARS", "imageKeys": "img-a.jpg, img-b.jpg"
    });
    let product = record(host, &token, "Product", data).await;
    product.assert_status(201);
    Catalog {
        host: host.into(),
        token,
        category_slug,
        slug,
        product: product.id(),
    }
}

fn list_path(c: &Catalog) -> String {
    format!("/api/products?category={}&pageSize=6", c.category_slug)
}

const MEDIA_KEYS: &[&str] = &[
    "id",
    "mimeType",
    "byteLength",
    "width",
    "height",
    "createdAt",
    "url",
    "altText",
];

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn an_active_product_lists_its_live_images_with_presigned_urls_and_keeps_every_other_member()
{
    let c = catalog_product(&acme()).await;
    let before = public_get(&c.host, &list_path(&c)).await;
    before.assert_status(200);
    assert_eq!(before.body["items"][0]["media"], json!([]), "no images yet");
    let old_item = before.body["items"][0].clone();

    let first_bytes = png(120, 80, 500, 31);
    let second_bytes = jpeg(60, 40, 700, 32);
    let (ct, body) = form(&[
        ("metadata", None, None, br#"{"altText":"Vista frontal"}"#),
        ("file", Some("a.png"), None, &first_bytes),
    ]);
    let first = upload_raw(&c.host, &c.token, &c.product, &ct, body).await;
    first.assert_status(201);
    let second = upload(&c.host, &c.token, &c.product, "image/jpeg", &second_bytes).await;
    second.assert_status(201);

    // The list: `media` has the two images in upload order; nothing else changed.
    let list_res = public_get(&c.host, &list_path(&c)).await;
    list_res.assert_status(200);
    assert_eq!(list_res.body["total"], 1);
    let item = &list_res.body["items"][0];
    let media = item["media"].as_array().unwrap();
    assert_eq!(media.len(), 2);
    assert_eq!(keys(&media[0]), set(MEDIA_KEYS));
    assert_eq!(
        keys(&media[1]),
        set(&MEDIA_KEYS[..7]),
        "no altText key when there is none"
    );
    assert_eq!(media[0]["id"], first.id());
    assert_eq!(media[1]["id"], second.id());
    assert_eq!(media[0]["mimeType"], "image/png");
    assert_eq!(media[0]["byteLength"], first_bytes.len());
    assert_eq!(
        (media[0]["width"].as_i64(), media[0]["height"].as_i64()),
        (Some(120), Some(80))
    );
    assert_eq!(media[0]["altText"], "Vista frontal");
    assert_eq!(media[0]["createdAt"], first.body["createdAt"]);
    let mut without_media = item.clone();
    without_media["media"] = json!([]);
    assert_eq!(
        without_media, old_item,
        "every member the front reads is exactly as before"
    );
    assert_eq!(
        item["imageKeys"],
        json!(["img-a.jpg", "img-b.jpg"]),
        "imageKeys come from the record only"
    );

    // The URL is the credential: it serves the uploaded bytes without any header of ours.
    for (m, bytes) in [(&media[0], &first_bytes), (&media[1], &second_bytes)] {
        let (status, got) = fetch_url(m["url"].as_str().unwrap()).await;
        assert_eq!(status.as_u16(), 200);
        assert_eq!(&got, bytes, "the presigned URL serves the uploaded bytes");
    }
    // A URL for another object is not obtainable by editing this one.
    let tampered = media[0]["url"]
        .as_str()
        .unwrap()
        .replace("X-Amz-Signature=", "X-Amz-Signature=00");
    assert_ne!(fetch_url(&tampered).await.0.as_u16(), 200);

    // The detail route carries the same images.
    let detail = public_get(&c.host, &format!("/api/products/{}", c.slug)).await;
    detail.assert_status(200);
    let dm = detail.body["media"].as_array().unwrap();
    assert_eq!(
        dm.iter().map(|m| m["id"].clone()).collect::<Vec<_>>(),
        [first.body["id"].clone(), second.body["id"].clone()]
    );
    assert_eq!(detail.body["imageKeys"], json!(["img-a.jpg", "img-b.jpg"]));

    // Soft-deleting the first image removes it from the list and the detail; the second stays.
    remove(&c.host, &c.token, &first.id())
        .await
        .assert_status(204);
    let after = public_get(&c.host, &list_path(&c)).await;
    let ids: Vec<&str> = after.body["items"][0]["media"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, [second.id()]);
    let detail = public_get(&c.host, &format!("/api/products/{}", c.slug)).await;
    assert_eq!(detail.body["media"].as_array().unwrap().len(), 1);
    remove(&c.host, &c.token, &second.id())
        .await
        .assert_status(204);
    let empty = public_get(&c.host, &list_path(&c)).await;
    assert_eq!(empty.body["items"][0]["media"], json!([]));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn images_never_make_a_product_public_and_a_page_gives_each_product_only_its_own() {
    let c = catalog_product(&acme()).await;
    // A second product of the same category, and an inactive third one with an image.
    let other = record(
        &c.host,
        &c.token,
        "Product",
        json!({ "Name": base("Otro "), "slug": base("otro-"), "familyId": category_id(&c).await,
                "status": "activo", "priceCents": 100 }),
    )
    .await;
    other.assert_status(201);
    let hidden_slug = base("oculto-");
    let hidden = record(
        &c.host,
        &c.token,
        "Product",
        json!({ "Name": base("Oculto "), "slug": hidden_slug, "familyId": category_id(&c).await,
                "status": "inactivo", "priceCents": 100 }),
    )
    .await;
    hidden.assert_status(201);
    let mine = upload(
        &c.host,
        &c.token,
        &c.product,
        "image/png",
        &png(10, 10, 50, 41),
    )
    .await;
    let theirs = upload(
        &c.host,
        &c.token,
        &other.id(),
        "image/png",
        &png(11, 11, 50, 42),
    )
    .await;
    let secret = upload(
        &c.host,
        &c.token,
        &hidden.id(),
        "image/png",
        &png(12, 12, 50, 43),
    )
    .await;
    for r in [&mine, &theirs, &secret] {
        r.assert_status(201);
    }
    let res = public_get(&c.host, &list_path(&c)).await;
    res.assert_status(200);
    assert_eq!(
        res.body["total"], 2,
        "the inactive product is still not public"
    );
    let mut by_product = std::collections::BTreeMap::new();
    for item in res.body["items"].as_array().unwrap() {
        let ids: Vec<String> = item["media"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["id"].as_str().unwrap().into())
            .collect();
        by_product.insert(item["id"].as_str().unwrap().to_string(), ids);
    }
    assert_eq!(by_product[&c.product], [mine.id()]);
    assert_eq!(by_product[&other.id()], [theirs.id()]);
    let everything = serde_json::to_string(&res.body).unwrap();
    assert!(
        !everything.contains(&secret.id()),
        "an inactive product's image is not exposed"
    );
    public_get(&c.host, &format!("/api/products/{hidden_slug}"))
        .await
        .assert_problem(404, "NOT_FOUND");
}

async fn category_id(c: &Catalog) -> String {
    let path = format!("/api/products/{}", c.slug);
    public_get(&c.host, &path).await.body["category"]["id"]
        .as_str()
        .unwrap()
        .to_string()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn another_tenants_catalog_never_shows_an_image() {
    let c = catalog_product(&acme()).await;
    let m = upload(
        &c.host,
        &c.token,
        &c.product,
        "image/png",
        &png(10, 10, 50, 51),
    )
    .await;
    m.assert_status(201);
    let g = globex();
    let res = public_get(&g, &format!("/api/products?pageSize=48&search={}", c.slug)).await;
    res.assert_status(200);
    assert!(!serde_json::to_string(&res.body).unwrap().contains(&m.id()));
    public_get(&g, &format!("/api/products/{}", c.slug))
        .await
        .assert_problem(404, "NOT_FOUND");
}

/// A database failure of the media projection (the app role loses SELECT on `product_media` for
/// the duration of the test) must not take the public page down: the products are still served
/// with `media: []`, on the list and on the detail, and the images come back with the grant.
/// The grant is restored whether or not the assertions pass.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, STORAGE_S3_*"]
async fn a_database_failure_in_the_media_projection_degrades_to_no_images_not_a_500() {
    let c = catalog_product(&acme()).await;
    upload(
        &c.host,
        &c.token,
        &c.product,
        "image/png",
        &png(30, 20, 300, 41),
    )
    .await
    .assert_status(201);
    let with_image = public_get(&c.host, &list_path(&c)).await;
    with_image.assert_status(200);
    assert_eq!(
        with_image.body["items"][0]["media"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let mut expected = with_image.body["items"][0].clone();
    expected["media"] = json!([]);

    let pool = sql().await;
    sqlx::query("REVOKE SELECT ON product_media FROM vantegrate_app")
        .execute(&pool)
        .await
        .unwrap();
    let host = c.host.clone();
    let (list_path, slug) = (list_path(&c), c.slug.clone());
    let outcome = tokio::spawn(async move {
        let list = public_get(&host, &list_path).await;
        list.assert_status(200);
        assert_eq!(list.body["total"], 1);
        assert_eq!(
            list.body["items"][0], expected,
            "the page is whole, only media is empty"
        );
        let detail = public_get(&host, &format!("/api/products/{slug}")).await;
        detail.assert_status(200);
        assert_eq!(detail.body["media"], json!([]));
        assert_eq!(detail.body["imageKeys"], json!(["img-a.jpg", "img-b.jpg"]));
    })
    .await;
    sqlx::query("GRANT SELECT ON product_media TO vantegrate_app")
        .execute(&pool)
        .await
        .unwrap();
    outcome.unwrap();

    // The grant is back: the image is listed again.
    let back = public_get(&c.host, &format!("/api/products/{}", c.slug)).await;
    back.assert_status(200);
    assert_eq!(back.body["media"].as_array().unwrap().len(), 1);
}
