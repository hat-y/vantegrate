//! `GET /api/v1/objects/Order/records?productId=` (D64): the orders with a line of that product,
//! combined with the other filters, visibility unchanged, no duplicates across pages.

use super::*;

fn ids(res: &Res) -> Vec<String> {
    res.body["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|r| r["id"].as_str().unwrap().to_string())
        .collect()
}

async fn list(host: &str, t: &str, query: &str) -> Res {
    let path = format!("/api/v1/objects/Order/records?{query}");
    call(Method::GET, host, &path, Some(t), None).await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn product_filter_returns_exactly_the_orders_with_the_product() {
    let host = acme();
    let t = admin(&host).await;
    let (p, other) = (
        product(&host, &t, 50, 100).await,
        product(&host, &t, 50, 100).await,
    );
    let before = list(&host, &t, &format!("productId={p}&total=true")).await;
    before.assert_status(200);
    assert_eq!(before.body["total"], 0, "a fresh product has no orders");
    assert!(ids(&before).is_empty());
    let a = draft(&host, &t, &[(&p, 1)]).await.id();
    let b = draft(&host, &t, &[(&other, 1), (&p, 2)]).await.id();
    let c = draft(&host, &t, &[(&other, 1)]).await.id();
    let after = list(&host, &t, &format!("productId={p}&total=true")).await;
    after.assert_status(200);
    assert_eq!(after.body["total"], 2);
    let got = ids(&after);
    assert_eq!(got.len(), 2);
    assert!(got.contains(&a) && got.contains(&b) && !got.contains(&c));
    // Plain records, like the unfiltered list.
    for r in after.body["items"].as_array().unwrap() {
        assert!(r.get("items").is_none() && r["data"].get("orderNumber").is_some());
    }
    // ANDed with another filter: only `b` is shown with this number.
    let name = get_order(&host, &t, &b).await.body["data"]["orderNumber"]
        .as_str()
        .unwrap()
        .to_string();
    let q = format!("productId={p}&filter[Name]={name}");
    assert_eq!(ids(&list(&host, &t, &q).await), std::slice::from_ref(&b));
    let q = format!("productId={other}&filter[Name]={name}&total=true");
    assert_eq!(ids(&list(&host, &t, &q).await), std::slice::from_ref(&b));
    // Unknown product: empty, not an error.
    let ghost = Uuid::now_v7();
    let none = list(&host, &t, &format!("productId={ghost}&total=true")).await;
    none.assert_status(200);
    assert_eq!(none.body["total"], 0);
    // Without the filter the unrelated order is still listed (behavior preserved).
    let all = list(&host, &t, "limit=100&sort=-created_at").await;
    all.assert_status(200);
    assert!(ids(&all).contains(&c));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn product_filter_never_duplicates_an_order_across_pages() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 100, 100).await;
    // Two lines of the same product in the same order (3 such orders + 2 single-line ones).
    let mut expected = Vec::new();
    for lines in [
        vec![(&p, 1), (&p, 2)],
        vec![(&p, 1)],
        vec![(&p, 1), (&p, 1)],
        vec![(&p, 3)],
        vec![(&p, 1), (&p, 4)],
    ] {
        let items: Vec<(&str, i64)> = lines.iter().map(|(p, q)| (p.as_str(), *q)).collect();
        expected.push(draft(&host, &t, &items).await.id());
    }
    // Cursor paging.
    let mut seen = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..10 {
        let mut q = format!("productId={p}&limit=2&total=true");
        if let Some(c) = &cursor {
            q.push_str(&format!("&cursor={c}"));
        }
        let page = list(&host, &t, &q).await;
        page.assert_status(200);
        assert_eq!(page.body["total"], 5);
        seen.extend(ids(&page));
        match page.body["nextCursor"].as_str() {
            Some(c) => cursor = Some(c.to_string()),
            None => break,
        }
    }
    let mut cursor_seen = seen.clone();
    cursor_seen.sort();
    let mut want = expected.clone();
    want.sort();
    assert_eq!(cursor_seen, want, "every order once, none twice");
    // Legacy offset paging.
    let mut offset_seen = Vec::new();
    for page in 1..=3 {
        let q = format!("productId={p}&legacy=offset&pageSize=2&page={page}");
        let res = list(&host, &t, &q).await;
        res.assert_status(200);
        assert_eq!(res.body["total"], 5);
        offset_seen.extend(ids(&res));
    }
    offset_seen.sort();
    assert_eq!(offset_seen, want);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn product_filter_respects_visibility() {
    let host = acme();
    let admin_token = admin(&host).await;
    let owner = new_user(&host, &admin_token).await;
    grant_on(
        &host,
        &admin_token,
        &owner,
        "customers",
        &["read", "create"],
    )
    .await;
    grant_on(&host, &admin_token, &owner, "orders", &["read", "create"]).await;
    let stranger = new_user(&host, &admin_token).await;
    grant_on(&host, &admin_token, &stranger, "orders", &["read"]).await;
    let p = product(&host, &admin_token, 10, 100).await;
    let c = customer(&host, &owner).await;
    let mine = make_order(&host, &owner, &c, &[(&p, 1)]).await;
    mine.assert_status(201);
    let theirs = draft(&host, &admin_token, &[(&p, 1)]).await.id();
    let q = format!("productId={p}&total=true");
    let seen = list(&host, &owner, &q).await;
    seen.assert_status(200);
    assert_eq!(ids(&seen), [mine.id()], "the owner sees only its own order");
    assert_eq!(seen.body["total"], 1);
    let none = list(&host, &stranger, &q).await;
    none.assert_status(200);
    assert!(ids(&none).is_empty(), "{}", none.body);
    assert_eq!(none.body["total"], 0);
    let all = ids(&list(&host, &admin_token, &q).await);
    assert!(all.contains(&mine.id()) && all.contains(&theirs));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn product_filter_is_tenant_isolated_and_validated() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 10, 100).await;
    let order = draft(&host, &t, &[(&p, 1)]).await.id();
    let g_host = "globex.localhost".to_string();
    let g = admin(&g_host).await;
    let res = list(&g_host, &g, &format!("productId={p}&total=true")).await;
    res.assert_status(200);
    assert!(ids(&res).is_empty());
    assert_eq!(res.body["total"], 0);
    assert!(ids(&list(&host, &t, &format!("productId={p}")).await).contains(&order));
    // Other object: 400 with the pointer.
    let path = format!("/api/v1/objects/Customer/records?productId={p}");
    let res = call(Method::GET, &host, &path, Some(&t), None).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(res.pointers(), ["/productId"]);
    // Malformed and repeated values.
    for q in [
        "productId=nope",
        "productId=",
        &format!("productId={p}&productId={p}"),
    ] {
        let res = list(&host, &t, q).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), ["/productId"], "{q}");
    }
}

/// The columns a related list of orders shows are ordered by the server, over every order.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_orders_of_a_product_say_its_quantity_and_sort_by_their_computed_columns() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 500, 100).await;
    let dear = product(&host, &t, 500, 1000).await;
    // (quantity of `p`, other lines): totals 900, 1100 and 2500; lines 1, 2 and 3.
    let a = draft(&host, &t, &[(&p, 9)]).await.id();
    let b = draft(&host, &t, &[(&p, 1), (&dear, 1)]).await.id();
    let c = draft(&host, &t, &[(&p, 2), (&p, 3), (&dear, 2)]).await.id();
    let q = |sort: &str| format!("productId={p}&legacy=offset&sort={sort}");

    let res = list(&host, &t, &q("productQty")).await;
    res.assert_status(200);
    assert_eq!(ids(&res), [b.clone(), c.clone(), a.clone()]);
    let quantities: Vec<i64> = res.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["data"]["productQty"].as_i64().unwrap())
        .collect();
    assert_eq!(quantities, [1, 5, 9]);
    for (sort, want) in [
        ("-productQty", [&a, &c, &b]),
        ("lineCount", [&a, &b, &c]),
        ("-lineCount", [&c, &b, &a]),
        ("total", [&a, &b, &c]),
        ("-total", [&c, &b, &a]),
    ] {
        let res = list(&host, &t, &q(sort)).await;
        res.assert_status(200);
        assert_eq!(
            ids(&res),
            [want[0].clone(), want[1].clone(), want[2].clone()],
            "{sort}"
        );
    }
    // Keyset pages follow the same order, none repeated nor skipped.
    let first = list(
        &host,
        &t,
        &format!("productId={p}&sort=total&limit=2&total=true"),
    )
    .await;
    first.assert_status(200);
    let cursor = first.body["nextCursor"].as_str().unwrap().to_string();
    let rest = list(
        &host,
        &t,
        &format!("productId={p}&sort=total&limit=2&cursor={cursor}"),
    )
    .await;
    rest.assert_status(200);
    assert_eq!([ids(&first), ids(&rest)].concat(), [a, b, c]);
    // Without a product there is no quantity to say nor to order by.
    let plain = list(&host, &t, "legacy=offset&sort=total&pageSize=1").await;
    plain.assert_status(200);
    assert!(plain.body["items"][0]["data"].get("productQty").is_none());
    list(&host, &t, "sort=productQty")
        .await
        .assert_problem(400, "INVALID_SORT_KEY");
}
