//! The default applied to Products created through the records API.

use super::*;

const RECORDS: &str = "/api/v1/objects/Product/records";

/// A Category of the tenant (a Product needs one) and its id.
async fn category(host: &str, token: &str) -> String {
    let slug = unique("cur-cat-");
    let data = json!({ "Name": slug, "slug": slug, "displayOrder": 1 });
    let body = json!({ "data": data });
    let res = call(
        Method::POST,
        host,
        "/api/v1/objects/Category/records",
        Some(token),
        Some(body),
    )
    .await;
    res.assert_status(201);
    res.body["id"].as_str().unwrap().to_string()
}

fn product_data(category: &str, currency: Option<&str>) -> Value {
    let slug = unique("cur-p-");
    let mut data = json!({ "Name": slug, "slug": slug, "familyId": category, "priceCents": 1500 });
    if let Some(c) = currency {
        data["currency"] = json!(c);
    }
    data
}

async fn create(host: &str, token: &str, data: Value) -> Res {
    let body = json!({ "data": data });
    call(Method::POST, host, RECORDS, Some(token), Some(body)).await
}

async fn created_currency(
    host: &str,
    token: &str,
    category: &str,
    currency: Option<&str>,
) -> (String, Value) {
    let res = create(host, token, product_data(category, currency)).await;
    res.assert_status(201);
    let id = res.body["id"].as_str().unwrap().to_string();
    (id, res.body["data"]["currency"].clone())
}

async fn read_currency(host: &str, token: &str, id: &str) -> Value {
    let res = call(
        Method::GET,
        host,
        &format!("{RECORDS}/{id}"),
        Some(token),
        None,
    )
    .await;
    res.assert_status(200);
    res.body["data"]["currency"].clone()
}

/// The `currency` member of the stored JSON of a record (superuser SQL, bypasses the API).
async fn stored_currency(id: &str) -> Option<String> {
    let pool = sql().await;
    sqlx::query_scalar("SELECT data->>'currency' FROM custom_object_records WHERE id = $1")
        .bind(id.parse::<Uuid>().unwrap())
        .fetch_one(&pool)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_product_without_currency_takes_the_tenant_default() {
    let saved = Saved::of("acme").await;
    let h = host("acme");
    let t = admin(&h).await;
    let cat = category(&h, &t).await;
    for (default, expected) in [(None, "ARS"), (Some("ARS"), "ARS"), (Some("USD"), "USD")] {
        force("acme", default).await;
        let (id, in_response) = created_currency(&h, &t, &cat, None).await;
        assert_eq!(
            in_response,
            json!(expected),
            "default {default:?}: response"
        );
        assert_eq!(
            read_currency(&h, &t, &id).await,
            json!(expected),
            "{default:?}: GET"
        );
        assert_eq!(
            stored_currency(&id).await.as_deref(),
            Some(expected),
            "{default:?}: stored"
        );
    }
    // Changing the default through the API (not SQL) is what the next product sees.
    put_currency(&h, &t, "ARS").await.assert_status(200);
    let (_, c) = created_currency(&h, &t, &cat, None).await;
    assert_eq!(c, json!("ARS"));
    saved.restore().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn an_explicit_currency_wins_and_the_field_still_validates() {
    let saved = Saved::of("acme").await;
    let h = host("acme");
    let t = admin(&h).await;
    let cat = category(&h, &t).await;
    for (default, explicit) in [("USD", "ARS"), ("ARS", "USD")] {
        force("acme", Some(default)).await;
        let (id, c) = created_currency(&h, &t, &cat, Some(explicit)).await;
        assert_eq!(c, json!(explicit), "default {default}, explicit {explicit}");
        assert_eq!(stored_currency(&id).await.as_deref(), Some(explicit));
    }
    // The Product field is a picklist: a value outside it is still refused (400), whatever the default.
    force("acme", Some("USD")).await;
    let res = create(&h, &t, product_data(&cat, Some("XXX"))).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    saved.restore().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn existing_products_keep_their_currency_when_the_default_changes() {
    let saved = Saved::of("acme").await;
    let h = host("acme");
    let t = admin(&h).await;
    let cat = category(&h, &t).await;
    force("acme", Some("ARS")).await;
    let (old, _) = created_currency(&h, &t, &cat, None).await;
    let (old_usd, _) = created_currency(&h, &t, &cat, Some("USD")).await;

    put_currency(&h, &t, "USD").await.assert_status(200);
    assert_eq!(
        read_currency(&h, &t, &old).await,
        json!("ARS"),
        "existing product untouched"
    );
    assert_eq!(read_currency(&h, &t, &old_usd).await, json!("USD"));
    assert_eq!(stored_currency(&old).await.as_deref(), Some("ARS"));
    let (new, c) = created_currency(&h, &t, &cat, None).await;
    assert_eq!(c, json!("USD"), "new product takes the new default");

    // Editing another member of an existing product does not re-apply the default.
    let patch = json!({ "data": { "priceCents": 1600 } });
    let res = call(
        Method::PATCH,
        &h,
        &format!("{RECORDS}/{old}"),
        Some(&t),
        Some(patch),
    )
    .await;
    res.assert_status(200);
    assert_eq!(read_currency(&h, &t, &old).await, json!("ARS"));
    assert_eq!(read_currency(&h, &t, &new).await, json!("USD"));
    saved.restore().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn each_tenant_gives_its_own_default_to_its_products() {
    let (sa, sg) = (Saved::of("acme").await, Saved::of("globex").await);
    force("acme", Some("ARS")).await;
    force("globex", Some("USD")).await;
    let (ha, hg) = (host("acme"), host("globex"));
    let (ta, tg) = (admin(&ha).await, admin(&hg).await);
    let (ca, cg) = (category(&ha, &ta).await, category(&hg, &tg).await);
    assert_eq!(created_currency(&ha, &ta, &ca, None).await.1, json!("ARS"));
    assert_eq!(created_currency(&hg, &tg, &cg, None).await.1, json!("USD"));
    sa.restore().await;
    sg.restore().await;
}
