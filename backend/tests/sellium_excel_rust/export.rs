//! S1 (export) and the export half of S6 (permissions).

use calamine::Data;
use serde_json::json;

use crate::{Res, admin, create, get, setup_user, sheet, tag, texts};

async fn export(token: &str, object: &str, query: &str) -> Res {
    get(
        &format!("/api/v1/objects/{object}/records/export?{query}"),
        token,
    )
    .await
}

pub(crate) fn lines(res: &Res) -> Vec<String> {
    let text = String::from_utf8(res.bytes.clone()).unwrap();
    text.strip_prefix('\u{feff}')
        .expect("a BOM")
        .lines()
        .map(str::to_string)
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn every_record_of_the_list_is_exported_with_its_search_filters_order_and_columns() {
    let token = admin().await;
    let tag = tag();
    for (i, price) in [(1, 150_050), (2, 200), (3, 99_900)] {
        let data = json!({ "Name": format!("{tag} {i}"), "sku": format!("{tag}-{i}"),
            "priceCents": price, "currency": "ARS", "stock": i });
        create(&token, "Product", data).await;
    }
    // One row per page: the export is not the page.
    let res = export(
        &token,
        "Product",
        &format!("format=xlsx&q={tag}&limit=1&sort=-priceCents&columns=sku,Name,priceCents,stock"),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert!(
        res.content_type.contains("spreadsheetml"),
        "{}",
        res.content_type
    );
    assert!(
        res.disposition.contains("productos-"),
        "{}",
        res.disposition
    );
    let rows = sheet(&res.bytes);
    assert_eq!(texts(&rows[0]), ["SKU", "Nombre", "Precio", "Stock"]);
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[1][0], Data::String(format!("{tag}-1")));
    // Money and stock are numbers, not texts.
    assert_eq!(rows[1][2], Data::Float(1500.5));
    assert_eq!(rows[2][2], Data::Float(999.0));
    assert_eq!(rows[3][3], Data::Float(2.0));

    let res = export(
        &token,
        "Product",
        &format!("format=csv&q={tag}&filter%5BpriceCents__gt%5D=1000&columns=sku,priceCents&sort=priceCents"),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(
        lines(&res),
        [
            "SKU;Precio;Moneda".to_string(),
            format!("{tag}-3;999,00;ARS"),
            format!("{tag}-1;1500,50;ARS"),
        ]
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_text_that_looks_like_a_formula_never_runs_as_one() {
    let token = admin().await;
    let tag = tag();
    let name = format!("=HYPERLINK(\"http://x\") {tag}");
    create(
        &token,
        "Customer",
        json!({ "Name": name, "phone": "+54 11 1" }),
    )
    .await;
    let csv = export(
        &token,
        "Customer",
        &format!("format=csv&q={tag}&columns=Name,phone"),
    )
    .await;
    assert_eq!(
        lines(&csv)[1],
        format!("\"'=HYPERLINK(\"\"http://x\"\") {tag}\";'+54 11 1")
    );
    let xlsx = export(&token, "Customer", &format!("q={tag}&columns=Name")).await;
    // A string cell, so nothing is evaluated.
    assert_eq!(sheet(&xlsx.bytes)[1][0], Data::String(name));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn an_order_is_exported_with_its_number_customer_date_and_total() {
    let token = admin().await;
    let tag = tag();
    let customer = create(
        &token,
        "Customer",
        json!({ "Name": format!("Cliente {tag}") }),
    )
    .await;
    let product = create(
        &token,
        "Product",
        json!({ "Name": format!("P {tag}"), "priceCents": 1250, "currency": "ARS" }),
    )
    .await;
    let body = json!({ "data": { "customerId": customer },
        "items": [{ "productId": product, "qty": 2 }] });
    let res = crate::send(
        reqwest::Method::POST,
        "/api/v1/objects/Order/records",
        &token,
        body,
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
    let query =
        format!("filter%5BcustomerId%5D={customer}&columns=Name,customerId,createdAt,total");
    let res = export(&token, "Order", &query).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let rows = sheet(&res.bytes);
    assert_eq!(texts(&rows[0])[0], "Pedido");
    assert!(rows[1][0].to_string().starts_with("ORD-"), "{:?}", rows[1]);
    assert_eq!(rows[1][1], Data::String(format!("Cliente {tag}")));
    assert!(matches!(rows[1][2], Data::DateTime(_)), "{:?}", rows[1]);
    assert_eq!(rows[1][3], Data::Float(25.0));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn the_export_needs_its_grant_and_shows_only_what_the_person_may_see() {
    let token = admin().await;
    let tag = tag();
    create(
        &token,
        "Customer",
        json!({ "Name": format!("Ajeno {tag}"), "email": "a@b.co" }),
    )
    .await;
    let read = [
        "customers:read",
        "customers:create",
        "customers.Name:edit",
        "customers.email:edit",
    ];
    let without = setup_user::user_with(crate::HOST, &token, &read).await;
    let res = export(&without.token, "Customer", &format!("q={tag}")).await;
    assert_eq!(res.status, 403, "{}", res.body);
    assert!(res.content_type.starts_with("application/problem+json"));
    assert!(res.body["detail"].as_str().unwrap().contains("exportar"));

    let mut grants = vec![
        "tool.sellium-export:execute",
        "customers:read",
        "customers:create",
    ];
    grants.push("customers.Name:edit");
    let with = setup_user::user_with(crate::HOST, &token, &grants).await;
    create(
        &with.token,
        "Customer",
        json!({ "Name": format!("Propio {tag}") }),
    )
    .await;
    // Sharing: only their own record. Field permissions: no e-mail column, and it cannot be asked.
    let res = export(&with.token, "Customer", &format!("format=csv&q={tag}")).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let out = lines(&res);
    assert_eq!(out.len(), 2, "{out:?}");
    assert!(out[1].starts_with(&format!("Propio {tag}")), "{out:?}");
    assert!(!out[0].contains("Correo"), "{out:?}");
    let res = export(&with.token, "Customer", "columns=Name,email").await;
    assert_eq!(
        (res.status, res.body["code"].as_str()),
        (422, Some("INVALID_FIELD"))
    );
    let res = export(&token, "Category", "").await;
    assert_eq!(
        (res.status, res.body["code"].as_str()),
        (400, Some("EXPORT_UNSUPPORTED"))
    );
}
