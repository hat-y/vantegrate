//! sellium-records S23: the columns the list of orders counts (date, lines, total and, of one
//! product, the units) filter in the server, with the grammar and the errors of the others.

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

async fn created_at(order: &str, instant: &str) {
    sqlx::query("UPDATE custom_object_records SET created_at = $2::timestamptz WHERE id = $1")
        .bind(order.parse::<Uuid>().unwrap())
        .bind(instant)
        .execute(&sql().await)
        .await
        .unwrap();
}

/// Three orders of one product: `a` 9 units in 1 line, 900; `b` 1 unit in 2 lines, 1100; `c` 5
/// units in 3 lines, 2500. In Buenos Aires they are of the 9th, the 10th and the 11th.
async fn three(host: &str, t: &str) -> (String, [String; 3]) {
    let p = product(host, t, 500, 100).await;
    let dear = product(host, t, 500, 1000).await;
    let a = draft(host, t, &[(&p, 9)]).await.id();
    let b = draft(host, t, &[(&p, 1), (&dear, 1)]).await.id();
    let c = draft(host, t, &[(&p, 2), (&p, 3), (&dear, 2)]).await.id();
    created_at(&a, "2026-03-10T02:59:59Z").await;
    created_at(&b, "2026-03-10T03:00:00Z").await;
    created_at(&c, "2026-03-12T02:00:00Z").await;
    (p, [a, b, c])
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn counted_columns_filter_by_the_grammar_of_the_others() {
    let host = acme();
    let t = admin(&host).await;
    let (p, orders) = three(&host, &t).await;
    let [a, b, c] = orders.each_ref().map(String::as_str);
    let found = |filter: &str| {
        let query = format!("productId={p}&legacy=offset&sort=createdAt&{filter}");
        let (host, t) = (host.clone(), t.clone());
        async move {
            let res = list(&host, &t, &query).await;
            res.assert_status(200);
            assert_eq!(res.body["total"], ids(&res).len(), "{query}");
            ids(&res)
        }
    };
    for (filter, want) in [
        // The day is the one lived where the tenant is, not the one of the clock in Greenwich.
        ("filter[createdAt]=2026-03-09", vec![a]),
        ("filter[createdAt]=2026-03-10", vec![b]),
        ("filter[createdAt__gt]=2026-03-09", vec![b, c]),
        ("filter[createdAt__gte]=2026-03-10", vec![b, c]),
        ("filter[createdAt__lt]=2026-03-10", vec![a]),
        ("filter[createdAt__lte]=2026-03-10", vec![a, b]),
        (
            "filter[createdAt__between]=2026-03-10,2026-03-11",
            vec![b, c],
        ),
        ("filter[lineCount]=2", vec![b]),
        ("filter[lineCount__gt]=1", vec![b, c]),
        ("filter[lineCount__in]=1,3", vec![a, c]),
        ("filter[total]=1100", vec![b]),
        ("filter[total__lt]=1100", vec![a]),
        ("filter[total__gte]=1100", vec![b, c]),
        ("filter[total__between]=900,1100", vec![a, b]),
        ("filter[productQty]=9", vec![a]),
        ("filter[productQty__lte]=5", vec![b, c]),
        // Together with each other, with a field and with a filter logic.
        ("filter[total__gt]=900&filter[productQty__gt]=1", vec![c]),
        ("filter[status]=borrador&filter[lineCount]=1", vec![a]),
        (
            "filter[total]=900&filter[lineCount]=3&filterLogic=OR(1,2)",
            vec![a, c],
        ),
    ] {
        assert_eq!(found(filter).await, want, "{filter}");
    }
    // What the list says of each row is the day it was filtered by.
    let res = list(
        &host,
        &t,
        &format!("productId={p}&legacy=offset&sort=createdAt"),
    )
    .await;
    let days: Vec<&str> = res.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["data"]["createdDay"].as_str().unwrap())
        .collect();
    assert_eq!(days, ["2026-03-09", "2026-03-10", "2026-03-11"]);
    // Cursor pages, with the sort and the filter on counted columns.
    let q = format!("productId={p}&sort=-total&filter[total__gt]=900&limit=1&total=true");
    let first = list(&host, &t, &q).await;
    first.assert_status(200);
    assert_eq!(first.body["total"], 2);
    let cursor = first.body["nextCursor"].as_str().unwrap().to_string();
    let second = list(&host, &t, &format!("{q}&cursor={cursor}")).await;
    assert_eq!([ids(&first), ids(&second)].concat(), [c, b]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn counted_columns_refuse_as_the_others_do() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 5, 100).await;
    for (query, code) in [
        ("filter[total]=mucho", "INVALID_FILTER_VALUE"),
        ("filter[lineCount__gt]=", "INVALID_FILTER_VALUE"),
        ("filter[createdAt]=ayer", "INVALID_FILTER_VALUE"),
        ("filter[createdAt__gt]=2026-13-01", "INVALID_FILTER_VALUE"),
        (
            "filter[createdAt]=2026-03-10T10:00:00Z",
            "INVALID_FILTER_VALUE",
        ),
        (
            "filter[createdAt__between]=2026-03-10",
            "INVALID_FILTER_VALUE",
        ),
        ("filter[total__like]=1", "INVALID_FILTER_OPERATOR_FOR_KIND"),
        (
            "filter[total__null]=true",
            "INVALID_FILTER_OPERATOR_FOR_KIND",
        ),
        (
            "filter[createdAt__null]=false",
            "INVALID_FILTER_OPERATOR_FOR_KIND",
        ),
        (
            "filter[createdAt__in]=2026-03-10",
            "INVALID_FILTER_OPERATOR_FOR_KIND",
        ),
        // Without a product there are no units to speak of.
        ("filter[productQty]=1", "INVALID_FILTER_KEY"),
    ] {
        list(&host, &t, query).await.assert_problem(422, code);
    }
    // Only orders count these.
    for key in ["total", "lineCount", "createdAt", "productQty"] {
        let path = format!("/api/v1/objects/Product/records?filter[{key}]=1");
        call(Method::GET, &host, &path, Some(&t), None)
            .await
            .assert_problem(422, "INVALID_FILTER_KEY");
    }
    let none = list(
        &host,
        &t,
        &format!("productId={p}&filter[total__gte]=0&total=true"),
    )
    .await;
    assert_eq!(none.body["total"], 0);
}

/// Lines and their prices are part of the order for whoever reads it, product permission or not:
/// the filters say the same as the detail, and never anything of an order the person cannot see.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn counted_columns_show_nothing_the_order_does_not() {
    let host = acme();
    let t = admin(&host).await;
    let (p, orders) = three(&host, &t).await;
    let clerk = new_user(&host, &t).await;
    grant_on(&host, &t, &clerk, "orders", &["read", "view_all"]).await;
    let detail = get_order(&host, &clerk, &orders[2]).await;
    assert_eq!(detail.body["totalCents"], 2500);
    let q = format!("productId={p}&filter[total]=2500&legacy=offset");
    let res = list(&host, &clerk, &q).await;
    res.assert_status(200);
    assert_eq!(ids(&res), [orders[2].clone()]);
    assert_eq!(res.body["items"][0]["data"]["totalCents"], 2500);

    let stranger = new_user(&host, &t).await;
    grant_on(&host, &t, &stranger, "orders", &["read"]).await;
    for q in [
        format!("productId={p}&filter[total__gt]=0&legacy=offset"),
        format!("productId={p}&filter[createdAt__gte]=2000-01-01&total=true&sort=total"),
        format!("productId={p}&filter[productQty__gt]=0&legacy=offset&sort=-lineCount"),
    ] {
        let res = list(&host, &stranger, &q).await;
        res.assert_status(200);
        assert_eq!(
            (res.body["total"].as_i64(), ids(&res).len()),
            (Some(0), 0),
            "{q}"
        );
    }
}

/// A saved view keeps the counted columns it sorts and filters by; one saved before them works.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_saved_view_of_orders_keeps_counted_columns() {
    let host = acme();
    let t = admin(&host).await;
    let user = new_user(&host, &t).await;
    grant_on(&host, &t, &user, "orders", &["read"]).await;
    let views = "/api/v1/objects/Order/views";
    let old = json!({
        "columns": ["Name"],
        "filters": [{ "field": "status", "operator": "eq", "value": "borrador" }],
        "sort": [{ "field": "status", "direction": "asc" }]
    });
    let made = call(Method::POST, &host, views, Some(&user), Some(old.clone())).await;
    made.assert_status(201);
    let view = made.body["id"].as_str().unwrap().to_string();
    let counted = json!({
        "filters": [
            { "field": "createdAt", "operator": "between", "value": ["2026-01-01", "2026-12-31"] },
            { "field": "total", "operator": "gt", "value": "100" },
            { "field": "lineCount", "operator": "lte", "value": "3" }
        ],
        "sort": [{ "field": "total", "direction": "desc" }, { "field": "createdAt", "direction": "asc" }]
    });
    let path = format!("{views}/{view}");
    let patched = call(
        Method::PATCH,
        &host,
        &path,
        Some(&user),
        Some(counted.clone()),
    )
    .await;
    patched.assert_status(200);
    let listed = call(Method::GET, &host, views, Some(&user), None).await;
    let kept = &listed.body["items"][0];
    assert_eq!(kept["sort"], counted["sort"]);
    assert_eq!(kept["filters"]["clauses"], counted["filters"]);
    // Nothing of this exists on another object, nor do units without a product.
    let bad = json!({ "sort": [{ "field": "productQty", "direction": "asc" }] });
    call(Method::PATCH, &host, &path, Some(&user), Some(bad))
        .await
        .assert_problem(422, "VIEW_FIELD_UNKNOWN");
    let other = json!({ "sort": [{ "field": "total", "direction": "asc" }] });
    grant_on(&host, &t, &user, "customers", &["read"]).await;
    call(
        Method::POST,
        &host,
        "/api/v1/objects/Customer/views",
        Some(&user),
        Some(other),
    )
    .await
    .assert_problem(422, "VIEW_FIELD_UNKNOWN");
}

/// Where the tenant's day is not the one of Buenos Aires, its filters and its dates follow it.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_day_is_the_one_of_the_tenant_zone() {
    let host = "globex.localhost".to_string();
    let t = admin(&host).await;
    let set_zone = |zone: &'static str| async move {
        sqlx::query(
            "INSERT INTO tenant_settings (tenant_id, timezone) \
             SELECT id, $1 FROM tenants WHERE slug = 'globex' \
             ON CONFLICT (tenant_id) DO UPDATE SET timezone = EXCLUDED.timezone",
        )
        .bind(zone)
        .execute(&sql().await)
        .await
        .unwrap();
    };
    let p = product(&host, &t, 5, 100).await;
    let order = draft(&host, &t, &[(&p, 1)]).await.id();
    created_at(&order, "2026-03-10T12:00:00Z").await;
    // The movements of the product are filtered by the same day.
    sqlx::query(
        "UPDATE stock_movements SET created_at = '2026-03-10T12:00:00Z' WHERE product_id = $1",
    )
    .bind(p.parse::<Uuid>().unwrap())
    .execute(&sql().await)
    .await
    .unwrap();
    let moved =
        |day: &str| format!("/api/v1/sellium/products/{p}/stock-movements?from={day}&to={day}");
    // Thirteen hours ahead of Greenwich in March: already the 11th there.
    set_zone("Pacific/Auckland").await;
    let moved_there = call(Method::GET, &host, &moved("2026-03-11"), Some(&t), None).await;
    let moved_not_here = call(Method::GET, &host, &moved("2026-03-10"), Some(&t), None).await;
    let on = |day: &str| format!("productId={p}&legacy=offset&filter[createdAt]={day}");
    let there = list(&host, &t, &on("2026-03-11")).await;
    let not_here = list(&host, &t, &on("2026-03-10")).await;
    set_zone("America/Argentina/Buenos_Aires").await;
    moved_there.assert_status(200);
    // The screen writes the times in the zone the days were filtered by.
    assert_eq!(moved_there.body["timeZone"], "Pacific/Auckland");
    assert_eq!(moved_there.body["items"].as_array().unwrap().len(), 1);
    assert_eq!(moved_not_here.body["items"], json!([]));
    there.assert_status(200);
    assert_eq!(ids(&there), [order]);
    assert_eq!(there.body["items"][0]["data"]["createdDay"], "2026-03-11");
    assert!(ids(&not_here).is_empty());
}

/// «Número» is filtered by what the list shows: the number, else the stored name.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_number_column_filters_what_it_shows() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 500, 100).await;
    let numbered = draft(&host, &t, &[(&p, 1)]).await;
    let number = numbered.number();
    let numbered = numbered.id();
    let old = draft(&host, &t, &[(&p, 1)]).await.id();
    let pool = sql().await;
    // One order stores a name that says nothing of its number; another, from before numbers,
    // has only its name.
    for (id, data) in [
        (&numbered, json!({ "Name": "Encargo de Lucía" })),
        (&old, json!({ "Name": "Pedido viejo", "orderNumber": "" })),
    ] {
        sqlx::query("UPDATE custom_object_records SET data = data || $2 WHERE id = $1")
            .bind(id.parse::<Uuid>().unwrap())
            .bind(data)
            .execute(&pool)
            .await
            .unwrap();
    }
    let tail = &number[number.len() - 3..];
    let shown = |filter: String| {
        let (host, t, p) = (host.clone(), t.clone(), p.clone());
        async move {
            let q = format!("productId={p}&legacy=offset&sort=createdAt&{filter}");
            let res = list(&host, &t, &q).await;
            res.assert_status(200);
            assert_eq!(res.body["total"], ids(&res).len(), "{q}");
            ids(&res)
        }
    };
    let both = vec![numbered.clone(), old.clone()];
    for (filter, want) in [
        (format!("filter[Name]={number}"), vec![numbered.clone()]),
        (
            format!("filter[Name__like]=%25{tail}"),
            vec![numbered.clone()],
        ),
        (
            format!("filter[Name__in]={number},Pedido%20viejo"),
            both.clone(),
        ),
        ("filter[Name__like]=%25viejo%25".into(), vec![old.clone()]),
        // What the list does not show does not find it.
        ("filter[Name__like]=%25Luc%25".into(), vec![]),
        ("filter[Name__null]=false".into(), both.clone()),
        ("filter[Name__null]=true".into(), vec![]),
    ] {
        assert_eq!(shown(filter.clone()).await, want, "{filter}");
    }
    // Searching and ordering are as they were.
    let found = list(&host, &t, &format!("productId={p}&q={number}")).await;
    assert_eq!(ids(&found), std::slice::from_ref(&numbered));
    let ordered = list(&host, &t, &format!("productId={p}&legacy=offset&sort=Name")).await;
    assert_eq!(ids(&ordered), both);
}

/// The total of a list filtered by a counted column counts only what the person reaches.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_total_of_a_counted_filter_counts_only_what_the_person_reaches() {
    let host = acme();
    let t = admin(&host).await;
    let p = product(&host, &t, 500, 100).await;
    let seller = new_user(&host, &t).await;
    grant_on(&host, &t, &seller, "orders", &["read", "create"]).await;
    grant_on(&host, &t, &seller, "customers", &["read", "create"]).await;
    grant_on(&host, &t, &seller, "products", &["read"]).await;
    let theirs = draft(&host, &t, &[(&p, 2)]).await.id();
    let own = draft(&host, &seller, &[(&p, 2)]).await.id();
    for (token, want) in [
        (&seller, vec![own.clone()]),
        (&t, vec![theirs, own.clone()]),
    ] {
        for filter in [
            "filter[total]=200",
            "filter[lineCount]=1",
            "filter[productQty]=2",
        ] {
            let q = format!("productId={p}&{filter}&legacy=offset&pageSize=1&sort=createdAt");
            let res = list(&host, token, &q).await;
            res.assert_status(200);
            assert_eq!(res.body["total"], want.len(), "{q}");
            let cursor = format!("productId={p}&{filter}&total=true&limit=1");
            let res = list(&host, token, &cursor).await;
            assert_eq!(res.body["total"], want.len(), "{cursor}");
        }
    }
}
