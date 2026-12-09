//! The public catalog: exact response shapes (the members braviktools-front reads), visibility
//! rules, slug lookup, categories, tenant from Host. No credentials are sent anywhere here.

use std::collections::BTreeSet;

use super::*;

fn keys(v: &Value) -> BTreeSet<String> {
    v.as_object().unwrap().keys().cloned().collect()
}

fn set(names: &[&str]) -> BTreeSet<String> {
    names.iter().map(|s| (*s).to_string()).collect()
}

/// A category and a product in it, with every catalog field set.
struct Fixture {
    host: String,
    token: String,
    category: String,
    category_slug: String,
    name: String,
    slug: String,
    product: String,
}

fn product_data(name: &str, slug: &str, category: &str) -> Value {
    json!({
        "Name": name, "slug": slug, "familyId": category, "sku": format!("SKU-{slug}"),
        "shortDescription": "Resumen del producto", "longDescription": "Detalle largo del producto",
        "status": "activo", "priceCents": 125050, "currency": "ARS", "stock": 7,
        "imageKeys": "img-a.jpg, img-b.jpg"
    })
}

async fn category(host: &str, t: &str, order: i64) -> (String, String) {
    let slug = base("cat-");
    let data = json!({ "Name": format!("Cat {slug}"), "slug": slug, "displayOrder": order,
        "description": "  una familia  " });
    (create(host, t, "Category", data).await, slug)
}

async fn fixture(host: &str) -> Fixture {
    let token = admin(host).await;
    let (category, category_slug) = category(host, &token, 5).await;
    let name = base("Taladro ");
    let slug = base("taladro-");
    let product = create(
        host,
        &token,
        "Product",
        product_data(&name, &slug, &category),
    )
    .await;
    Fixture {
        host: host.into(),
        token,
        category,
        category_slug,
        name,
        slug,
        product,
    }
}

async fn add_product(f: &Fixture, name: &str, extra: Value) -> String {
    let mut data = product_data(name, &base("p-"), &f.category);
    data.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    create(&f.host, &f.token, "Product", data).await
}

fn names(res: &Res) -> Vec<String> {
    res.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["name"].as_str().unwrap().into())
        .collect()
}

const ITEM_KEYS: &[&str] = &[
    "id",
    "sku",
    "name",
    "slug",
    "category",
    "shortDescription",
    "priceCents",
    "priceDisplay",
    "currency",
    "imageKeys",
    "media",
];

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn the_list_has_exactly_the_members_the_front_reads_and_needs_no_credentials() {
    let f = fixture(&acme()).await;
    let path = format!("/api/products?category={}&pageSize=6", f.category_slug);
    let res = public_get(&f.host, &path).await;
    res.assert_status(200);
    assert!(res.content_type.starts_with("application/json"));
    assert_eq!(
        keys(&res.body),
        set(&["items", "total", "page", "pageSize"])
    );
    assert_eq!(
        (
            res.body["total"].as_i64(),
            res.body["page"].as_i64(),
            res.body["pageSize"].as_i64()
        ),
        (Some(1), Some(1), Some(6))
    );
    let item = &res.body["items"][0];
    assert_eq!(
        keys(item),
        set(ITEM_KEYS),
        "no stock key without an inventory row, nothing else"
    );
    assert_eq!(item["id"], f.product);
    assert_eq!(item["name"], f.name);
    assert_eq!(item["slug"], f.slug);
    assert_eq!(item["sku"], format!("SKU-{}", f.slug));
    assert_eq!(item["shortDescription"], "Resumen del producto");
    assert_eq!(item["priceCents"], 125050);
    assert_eq!(item["priceDisplay"], "$1.250,50 ARS");
    assert_eq!(item["currency"], "ARS");
    assert_eq!(item["imageKeys"], json!(["img-a.jpg", "img-b.jpg"]));
    assert_eq!(item["media"], json!([]));
    assert_eq!(
        item["category"],
        json!({ "id": f.category, "name": format!("Cat {}", f.category_slug),
        "slug": f.category_slug })
    );
    // Garbage credentials do not matter either: the route is public.
    let with_junk = send(
        Method::GET,
        &f.host,
        &path,
        &[("authorization", "Bearer junk".into())],
        None,
    )
    .await;
    with_junk.assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn inactive_deleted_and_category_less_products_are_not_public() {
    let f = fixture(&acme()).await;
    let prefix = base("Oculto ");
    let visible = add_product(&f, &format!("{prefix} visible"), json!({})).await;
    let inactive = add_product(
        &f,
        &format!("{prefix} inactivo"),
        json!({ "status": "inactivo" }),
    )
    .await;
    let deleted = add_product(&f, &format!("{prefix} borrado"), json!({})).await;
    soft_delete(&f.host, &f.token, "Product", &deleted).await;
    let orphan = format!("{prefix} sin familia");
    create(
        &f.host,
        &f.token,
        "Product",
        json!({ "Name": orphan, "slug": base("o-"), "status": "activo" }),
    )
    .await;
    let (dead_cat, _) = category(&f.host, &f.token, 6).await;
    let in_dead = format!("{prefix} categoria borrada");
    let dead_product = create(
        &f.host,
        &f.token,
        "Product",
        product_data(&in_dead, &base("d-"), &dead_cat),
    )
    .await;
    soft_delete(&f.host, &f.token, "Category", &dead_cat).await;
    let blank = add_product(&f, &format!("{prefix} sin estado"), json!({})).await;
    // A record without any `status` member counts as activo (TS `COALESCE(NULLIF(status, ''), 'activo')`).
    sqlx::query("UPDATE custom_object_records SET data = data - 'status' WHERE id = $1")
        .bind(blank.parse::<Uuid>().unwrap())
        .execute(&sql().await)
        .await
        .unwrap();

    let res = public_get(
        &f.host,
        &format!(
            "/api/products?search={}&pageSize=48",
            prefix.replace(' ', "%20")
        ),
    )
    .await;
    res.assert_status(200);
    let mut got: Vec<&str> = res.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_str().unwrap())
        .collect();
    got.sort_unstable();
    let mut want = vec![visible.as_str(), blank.as_str()];
    want.sort_unstable();
    assert_eq!(
        got, want,
        "only live, active products of a live category (no status = activo)"
    );
    assert_eq!(res.body["total"], 2);
    for hidden in [&inactive, &deleted, &dead_product] {
        assert!(!res.body.to_string().contains(hidden.as_str()));
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn the_slug_route_returns_the_detail_or_404() {
    let f = fixture(&acme()).await;
    let res = public_get(&f.host, &format!("/api/products/{}", f.slug)).await;
    res.assert_status(200);
    let mut want: Vec<&str> = ITEM_KEYS.to_vec();
    want.extend(["longDescription", "status", "stock"]);
    assert_eq!(keys(&res.body), set(&want));
    assert_eq!(res.body["id"], f.product);
    assert_eq!(res.body["longDescription"], "Detalle largo del producto");
    assert_eq!(res.body["status"], "active");
    assert_eq!(res.body["stock"], 7, "no inventory row: the record's stock");
    assert_eq!(res.body["priceCents"], 125050);

    // An inventory row wins over the record's stock, in the detail and (only then) in the list.
    sqlx::query(
        "INSERT INTO product_stock (tenant_id, product_id, product_object_id, quantity) \
        SELECT tenant_id, id, object_id, 3 FROM custom_object_records WHERE id = $1",
    )
    .bind(f.product.parse::<Uuid>().unwrap())
    .execute(&sql().await)
    .await
    .unwrap();
    let again = public_get(&f.host, &format!("/api/products/{}", f.slug)).await;
    assert_eq!(again.body["stock"], 3);
    let list = public_get(
        &f.host,
        &format!("/api/products?category={}", f.category_slug),
    )
    .await;
    assert_eq!(list.body["items"][0]["stock"], 3);

    let missing = public_get(&f.host, "/api/products/no-existe-nunca-44").await;
    missing.assert_problem(404, "NOT_FOUND");
    let off_slug = base("off-");
    add_product(
        &f,
        &base("Off "),
        json!({ "slug": off_slug, "status": "inactivo" }),
    )
    .await;
    let gone_slug = base("gone-");
    let gone = add_product(&f, &base("Gone "), json!({ "slug": gone_slug })).await;
    soft_delete(&f.host, &f.token, "Product", &gone).await;
    for slug in [off_slug, gone_slug] {
        public_get(&f.host, &format!("/api/products/{slug}"))
            .await
            .assert_problem(404, "NOT_FOUND");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn paging_search_and_category_filters() {
    let f = fixture(&acme()).await;
    let prefix = base("Pag ");
    for tail in ["b", "c", "a"] {
        add_product(
            &f,
            &format!("{prefix} {tail}"),
            json!({ "shortDescription": "Con Tilde Único" }),
        )
        .await;
    }
    let q = |extra: &str| format!("/api/products?category={}&{extra}", f.category_slug);
    let p1 = public_get(&f.host, &q("pageSize=2&page=1")).await;
    let p2 = public_get(&f.host, &q("pageSize=2&page=2")).await;
    assert_eq!(
        (
            p1.body["total"].as_i64(),
            p1.body["items"].as_array().unwrap().len()
        ),
        (Some(4), 2)
    );
    assert_eq!(p2.body["items"].as_array().unwrap().len(), 2);
    assert_eq!(p2.body["page"], 2);
    let (first, second) = (names(&p1), names(&p2));
    assert!(
        first.iter().all(|n| !second.contains(n)),
        "pages do not overlap"
    );
    let ordered = public_get(
        &f.host,
        &format!(
            "/api/products?search={}&pageSize=48",
            prefix.replace(' ', "%20")
        ),
    )
    .await;
    assert_eq!(
        names(&ordered),
        [
            format!("{prefix} a"),
            format!("{prefix} b"),
            format!("{prefix} c")
        ]
    );
    assert_eq!(
        public_get(&f.host, &q("pageSize=2&page=3")).await.body["items"],
        json!([])
    );
    // Case-insensitive substring in the short description; wildcards are literal characters.
    let hit = public_get(&f.host, &q("search=tilde%20%C3%9Anico")).await;
    assert_eq!(hit.body["total"], 3);
    for wild in ["%25", "_", "%25%25"] {
        assert_eq!(
            public_get(&f.host, &q(&format!("search={wild}")))
                .await
                .body["total"],
            0,
            "{wild}"
        );
    }
    let unknown = public_get(&f.host, "/api/products?category=no-such-category-44").await;
    assert_eq!(
        (unknown.status.as_u16(), unknown.body["total"].as_i64()),
        (200, Some(0))
    );
    // Defaults and the zod-style validation.
    let default = public_get(&f.host, &q("")).await;
    assert_eq!(
        (
            default.body["page"].as_i64(),
            default.body["pageSize"].as_i64()
        ),
        (Some(1), Some(12))
    );
    for bad in [
        "page=0",
        "page=1.5",
        "page=abc",
        "pageSize=49",
        "pageSize=0",
        "page=-2",
    ] {
        public_get(&f.host, &q(bad))
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    public_get(&f.host, &q("pageSize=48"))
        .await
        .assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn categories_are_a_bare_array_ordered_with_active_counts() {
    let f = fixture(&acme()).await;
    add_product(&f, &base("Inact "), json!({ "status": "inactivo" })).await;
    let (first, first_slug) = category(&f.host, &f.token, 1).await;
    let (late, _) = category(&f.host, &f.token, 999_999).await;
    let (gone, _) = category(&f.host, &f.token, 7).await;
    soft_delete(&f.host, &f.token, "Category", &gone).await;
    let res = public_get(&f.host, "/api/categories").await;
    res.assert_status(200);
    let all = res
        .body
        .as_array()
        .expect("a bare array, like the TS backend");
    let at = |id: &str| all.iter().position(|c| c["id"] == id);
    let mine = &all[at(&f.category).unwrap()];
    assert_eq!(
        keys(mine),
        set(&[
            "id",
            "name",
            "slug",
            "description",
            "displayOrder",
            "productCount"
        ])
    );
    assert_eq!(
        mine["productCount"], 1,
        "the inactive product is not counted"
    );
    assert_eq!(mine["displayOrder"], 5);
    assert_eq!(mine["description"], "una familia");
    assert_eq!(mine["slug"], f.category_slug);
    assert!(
        at(&first).unwrap() < at(&f.category).unwrap(),
        "{first_slug}: displayOrder 1 before 5"
    );
    assert!(at(&f.category).unwrap() < at(&late).unwrap());
    assert!(at(&gone).is_none(), "a deleted category is not listed");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn the_tenant_comes_from_the_host() {
    let a = fixture(&acme()).await;
    let g = fixture(&globex()).await;
    let list = |f: &Fixture| format!("/api/products?search={}", f.name.replace(' ', "%20"));
    assert_eq!(public_get(&a.host, &list(&a)).await.body["total"], 1);
    assert_eq!(
        public_get(&g.host, &list(&a)).await.body["total"],
        0,
        "globex never sees acme's product"
    );
    assert_eq!(public_get(&a.host, &list(&g)).await.body["total"], 0);
    public_get(&g.host, &format!("/api/products/{}", a.slug))
        .await
        .assert_problem(404, "NOT_FOUND");
    let cats = public_get(&g.host, "/api/categories").await;
    assert!(!cats.body.to_string().contains(&a.category));
    assert!(cats.body.to_string().contains(&g.category));
    for path in ["/api/products", "/api/categories", "/api/products/x"] {
        public_get("nobody.localhost", path)
            .await
            .assert_problem(404, "TENANT_NOT_FOUND");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn the_public_routes_are_read_only() {
    for path in ["/api/products", "/api/products/x", "/api/categories"] {
        let res = send(Method::POST, &acme(), path, &[], Some(b"{}".to_vec())).await;
        assert!(
            matches!(res.status.as_u16(), 404 | 405),
            "{path}: {}",
            res.status
        );
    }
}
