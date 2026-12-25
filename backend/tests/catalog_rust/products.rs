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
    let mut want: Vec<&str> = ITEM_KEYS.to_vec();
    want.push("stock");
    assert_eq!(keys(item), set(&want), "nothing else");
    assert_eq!(item["stock"], 7);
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
    assert_eq!(res.body["stock"], 7, "the stock it was created with");
    assert_eq!(res.body["priceCents"], 125050);

    // An inventory row wins over the record's stock, in the detail and (only then) in the list.
    sqlx::query("UPDATE product_stock SET quantity = 3 WHERE product_id = $1")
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

fn search_path(prefix: &str) -> String {
    format!(
        "/api/products?search={}&pageSize=48",
        prefix.replace(' ', "%20")
    )
}

/// Money is integer arithmetic end to end: an f64 anywhere would turn the 2^53+1 price into
/// 9007199254740992 and could turn 1.15 into 114 or 1.14999.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn prices_are_exact_integers_and_displayed_es_ar_in_list_and_detail() {
    let f = fixture(&acme()).await;
    let prefix = base("Precio ");
    // The largest integer the Product record accepts: 2^53+1 first (not representable in f64).
    let big_candidates: [(i64, &str); 3] = [
        (9_007_199_254_740_993, "$90.071.992.547.409,93 ARS"),
        (9_007_199_254_740_992, "$90.071.992.547.409,92 ARS"),
        (9_007_199_254_740_991, "$90.071.992.547.409,91 ARS"),
    ];
    let mut cases: Vec<(i64, &str)> = vec![
        (115, "$1,15 ARS"),
        (1999, "$19,99 ARS"),
        (5, "$0,05 ARS"),
        (100, "$1 ARS"),
    ];
    let mut big = None;
    for (cents, display) in big_candidates {
        let mut data = product_data(&format!("{prefix} big"), &base("big-"), &f.category);
        data["priceCents"] = json!(cents);
        let res = post_json(
            &f.host,
            "/api/v1/objects/Product/records",
            &f.token,
            json!({ "data": data }),
        )
        .await;
        if res.status.as_u16() == 201 {
            big = Some((cents, display, res.body["id"].as_str().unwrap().to_string()));
            break;
        }
    }
    let (big_cents, big_display, _) =
        big.expect("the Product record accepts some integer >= 2^53-1");
    cases.push((big_cents, big_display));

    let mut slugs = Vec::new();
    for (cents, _) in &cases[..4] {
        let slug = base("pr-");
        add_product(
            &f,
            &format!("{prefix} {cents}"),
            json!({ "priceCents": cents, "slug": slug }),
        )
        .await;
        slugs.push(slug);
    }
    // The big one was created by the probe loop under the name `{prefix} big`.
    let list = public_get(&f.host, &search_path(&prefix)).await;
    list.assert_status(200);
    assert_eq!(list.body["total"], 5);
    let items = list.body["items"].as_array().unwrap();
    for (cents, display) in &cases[..4] {
        let item = items
            .iter()
            .find(|i| i["name"] == format!("{prefix} {cents}"))
            .unwrap_or_else(|| panic!("{cents} not listed"));
        assert_eq!(item["priceCents"], json!(cents), "list {cents}");
        assert_eq!(item["priceDisplay"], *display, "list {cents}");
    }
    let item = items
        .iter()
        .find(|i| i["name"] == format!("{prefix} big"))
        .expect("big listed");
    assert_eq!(item["priceCents"], json!(big_cents), "list big");
    assert_eq!(item["priceDisplay"], big_display, "list big");
    // Exact integer on the wire, not a float rendering.
    assert!(
        !item["priceCents"].is_f64(),
        "priceCents is an integer: {item}"
    );

    for ((cents, display), slug) in cases[..4].iter().zip(&slugs) {
        let d = public_get(&f.host, &format!("/api/products/{slug}")).await;
        d.assert_status(200);
        assert_eq!(d.body["priceCents"], json!(cents), "detail {cents}");
        assert_eq!(d.body["priceDisplay"], *display, "detail {cents}");
    }
    let big_slug = item["slug"].as_str().unwrap();
    let d = public_get(&f.host, &format!("/api/products/{big_slug}")).await;
    d.assert_status(200);
    assert_eq!(d.body["priceCents"], json!(big_cents), "detail big");
    assert_eq!(d.body["priceDisplay"], big_display, "detail big");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_product_whose_family_is_not_a_live_category_is_excluded_not_a_500() {
    let f = fixture(&acme()).await;
    let prefix = base("Huerfano ");
    let visible = add_product(&f, &format!("{prefix} visible"), json!({})).await;

    // Family deleted after the product was created.
    let (dead_cat, _) = category(&f.host, &f.token, 6).await;
    let dead_slug = base("dead-");
    create(
        &f.host,
        &f.token,
        "Product",
        product_data(&format!("{prefix} borrada"), &dead_slug, &dead_cat),
    )
    .await;
    soft_delete(&f.host, &f.token, "Category", &dead_cat).await;

    // Family naming no record at all (set in SQL: the records API validates lookups).
    let ghost_slug = base("ghost-");
    let ghost = add_product(
        &f,
        &format!("{prefix} fantasma"),
        json!({ "slug": ghost_slug }),
    )
    .await;
    sqlx::query(
        "UPDATE custom_object_records SET data = jsonb_set(data, '{familyId}', to_jsonb($2::text)) \
        WHERE id = $1",
    )
    .bind(ghost.parse::<Uuid>().unwrap())
    .bind(Uuid::now_v7().to_string())
    .execute(&sql().await)
    .await
    .unwrap();

    let list = public_get(&f.host, &search_path(&prefix)).await;
    list.assert_status(200);
    assert_eq!(names(&list), [format!("{prefix} visible")]);
    assert_eq!(list.body["total"], 1, "total agrees with the page");
    assert_eq!(list.body["items"][0]["id"], visible);
    for slug in [&dead_slug, &ghost_slug] {
        public_get(&f.host, &format!("/api/products/{slug}"))
            .await
            .assert_problem(404, "NOT_FOUND");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn query_limits_are_400_validation_errors_with_pointers() {
    let host = acme();
    let long = "a".repeat(201);
    let cases: Vec<(String, &str)> = vec![
        ("page=100001".into(), "/query/page"),
        (format!("category={long}"), "/query/category"),
        (format!("search={long}"), "/query/search"),
        ("category=ab%00cd".into(), "/query/category"),
        ("search=ab%00cd".into(), "/query/search"),
        // Characters, not bytes: 201 two-byte characters are too long.
        (format!("search={}", "%C3%A9".repeat(201)), "/query/search"),
    ];
    for (query, pointer) in cases {
        let res = public_get(&host, &format!("/api/products?{query}")).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        let pointers: Vec<&str> = res.body["errors"]
            .as_array()
            .unwrap_or_else(|| panic!("{query}: no errors[]: {}", res.body))
            .iter()
            .map(|e| e["pointer"].as_str().unwrap())
            .collect();
        assert_eq!(pointers, [pointer], "{query}");
    }
    // The limits are inclusive: exactly 200 characters and page 100000 are valid.
    let max = "a".repeat(200);
    for ok in [
        "page=100000".to_string(),
        format!("category={max}"),
        format!("search={max}"),
        format!("search={}", "%C3%A9".repeat(200)),
    ] {
        public_get(&host, &format!("/api/products?{ok}"))
            .await
            .assert_status(200);
    }
}

/// D49: the category filter compares the STORED slug only (SQL `c.data ->> 'slug'`), while the
/// list/categories DTOs show a derived slug (`slugify(name)`) for a category without one. So
/// filtering by the derived slug finds nothing today; this pins that documented-by-code behavior
/// (the front only filters by slugs it received from stored ones in practice).
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn d49_category_without_stored_slug_shows_a_derived_slug_but_filtering_by_it_matches_nothing()
{
    let f = fixture(&acme()).await;
    let name = base("sinslug");
    let cat = create(
        &f.host,
        &f.token,
        "Category",
        json!({ "Name": name, "slug": "temporal", "displayOrder": 8 }),
    )
    .await;
    sqlx::query("UPDATE custom_object_records SET data = data - 'slug' WHERE id = $1")
        .bind(cat.parse::<Uuid>().unwrap())
        .execute(&sql().await)
        .await
        .unwrap();
    let pname = base("Prod sinslug ");
    create(
        &f.host,
        &f.token,
        "Product",
        product_data(&pname, &base("ps-"), &cat),
    )
    .await;

    let list = public_get(&f.host, &search_path(&pname)).await;
    list.assert_status(200);
    assert_eq!(list.body["total"], 1);
    assert_eq!(
        list.body["items"][0]["category"],
        json!({ "id": cat, "name": name, "slug": name }),
        "the derived slug is slugify(name)"
    );
    let by_derived = public_get(&f.host, &format!("/api/products?category={name}")).await;
    by_derived.assert_status(200);
    assert_eq!(
        (by_derived.body["total"].as_i64(), &by_derived.body["items"]),
        (Some(0), &json!([])),
        "D49: the filter matches the stored slug only"
    );
}

/// The cost of a product is nobody's business on the public side (S17).
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_public_catalog_never_says_what_a_product_costs() {
    let fx = fixture(&acme()).await;
    let cost = 918_273_645_i64;
    let path = format!("/api/v1/objects/Product/records/{}", fx.product);
    let body = serde_json::to_vec(&json!({ "data": { "costCents": cost } })).unwrap();
    let auth = [("authorization", format!("Bearer {}", fx.token))];
    let saved = send(Method::PATCH, &fx.host, &path, &auth, Some(body)).await;
    saved.assert_status(200);
    assert_eq!(saved.body["data"]["costCents"], cost);
    for path in [
        format!("/api/products?category={}", fx.category_slug),
        format!("/api/products/{}", fx.slug),
        "/api/categories".to_string(),
    ] {
        let res = public_get(&fx.host, &path).await;
        res.assert_status(200);
        let body = res.body.to_string();
        assert!(!body.contains(&cost.to_string()), "{path}: {body}");
        assert!(!body.to_lowercase().contains("cost"), "{path}: {body}");
    }
}
