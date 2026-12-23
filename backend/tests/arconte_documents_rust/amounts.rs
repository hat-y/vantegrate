//! Amounts that add up: credit notes subtract, a missing currency is never pesos, and the VAT of
//! the lines is controlled. Figures are compared before / after, as the tenants are shared.

use super::*;

async fn set_amount(id: Uuid, document_type: &str, currency: Option<&str>, total: &str) {
    sqlx::query(
        "UPDATE arconte_documents SET document_type = $2, currency = $3, \
           total_amount = $4::text::numeric WHERE id = $1",
    )
    .bind(id)
    .bind(document_type)
    .bind(currency)
    .bind(total)
    .execute(&sql().await)
    .await
    .unwrap();
}

async fn stored_total(id: Uuid) -> String {
    sqlx::query_scalar("SELECT total_amount::text FROM arconte_documents WHERE id = $1")
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

fn cents(v: &Value) -> i128 {
    let text = v.as_str().unwrap_or("0");
    let (sign, digits) = text.strip_prefix('-').map_or((1, text), |d| (-1, d));
    let (whole, frac) = digits.split_once('.').unwrap_or((digits, ""));
    let frac = format!("{frac:0<2}");
    sign * (whole.parse::<i128>().unwrap() * 100 + frac[..2].parse::<i128>().unwrap())
}

fn total_of(v: &Value, key: &str) -> i128 {
    v["totals"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["key"] == key)
        .map_or(0, |s| cents(&s["amount"]))
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn credit_notes_subtract_and_a_missing_currency_is_kept_apart() {
    let t = admin(ACME).await;
    let path = format!("{API}/insights?days=30");
    let before = get(ACME, &path, &t).await.ok(200);

    let pesos = token("Resta ");
    let dollars = token("Dolares ");
    let unknown = token("Sin dato ");
    let approved = |supplier: &str| Seed::new("approved").supplier(supplier);
    let mut ids = Vec::new();
    for (supplier, kind, currency, total) in [
        (&pesos, "Factura", Some("ARS"), "5000000000000.00"),
        (&pesos, "NotaCredito", Some("ARS"), "1000.00"),
        // Already stored negative: it subtracts once, not twice.
        (&pesos, "NotaCredito", Some("ARS"), "-500.00"),
        (&dollars, "Factura", Some("USD"), "100.00"),
        (&dollars, "NotaCredito", Some("USD"), "30.00"),
        (&unknown, "Factura", None, "7000.00"),
        (&unknown, "NotaCredito", None, "2000.00"),
    ] {
        let (id, _) = insert_doc(ACME, &approved(supplier)).await;
        set_amount(id, kind, currency, total).await;
        ids.push(id);
    }

    let after = get(ACME, &path, &t).await.ok(200);
    let delta = |key: &str| total_of(&after, key) - total_of(&before, key);
    assert_eq!(delta("ARS"), 499_999_999_850_000);
    assert_eq!(delta("USD"), 7_000);
    assert_eq!(delta("Sin moneda"), 500_000);
    assert_eq!(after["amountCurrency"], "ARS");
    assert_eq!(
        cents(&after["amountProcessed"]) - cents(&before["amountProcessed"]),
        499_999_999_850_000
    );
    assert_eq!(
        after["totals"].as_array().unwrap().last().unwrap()["key"],
        "Sin moneda"
    );
    let top = after["topSuppliers"].as_array().unwrap();
    let ours = top
        .iter()
        .find(|s| s["key"] == pesos.as_str())
        .unwrap_or_else(|| panic!("{pesos} in {top:?}"));
    assert_eq!(ours["amount"], "4999999998500.00");
    assert_eq!(ours["total"], 3);
    assert!(top.iter().all(|s| s["key"] != unknown.as_str()), "{top:?}");

    // The stored values are untouched.
    assert_eq!(stored_total(ids[1]).await, "1000.00");
    assert_eq!(stored_total(ids[2]).await, "-500.00");
    sqlx::query("UPDATE arconte_documents SET deleted_at = now() WHERE id = ANY($1)")
        .bind(&ids)
        .execute(&sql().await)
        .await
        .unwrap();
}

fn check<'a>(doc: &'a Value, code: &str) -> Option<&'a Value> {
    doc["validation"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["code"] == code)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn correcting_the_vat_or_the_currency_clears_the_error_and_allows_approval() {
    let t = admin(ACME).await;
    let (id, _) = insert_doc(ACME, &Seed::new("review")).await;
    insert_line(id, 1, None, "Servicio", "1", None, "1000", "1000").await;
    let approve = format!("{}/approve", doc_path(id));

    let wrong = patch(
        ACME,
        &doc_path(id),
        &t,
        json!({"supplierTaxId": "30-71234567-1", "vatAmount": "100.00", "totalAmount": "1100.50"}),
    )
    .await
    .ok(200);
    let vat = check(&wrong, "VAT").unwrap_or_else(|| panic!("{wrong}"));
    assert_eq!(vat["severity"], "ERROR");
    assert_eq!(vat["field"], "vatAmount");
    assert_eq!(
        vat["message"],
        "El 21 % de $ 1.000,00 es $ 210,00 y se leyó $ 100,00."
    );
    assert_eq!(wrong["status"], "review");
    assert!(!post(ACME, &approve, &t, None).await.status.is_success());
    assert_eq!(status_of(id).await, "review");

    // The check quotes the lines: hidden from a person who cannot read them.
    let blind = user_with_exact(
        ACME,
        &[
            "app.arconte:visible",
            "arconte_documents:read",
            "arconte_documents.netAmount:read",
            "arconte_documents.vatAmount:read",
        ],
    )
    .await;
    let seen = get(ACME, &doc_path(id), &blind).await.ok(200);
    assert!(check(&seen, "VAT").is_none(), "{seen}");

    let no_currency = patch(
        ACME,
        &doc_path(id),
        &t,
        json!({"vatAmount": "210.00", "totalAmount": "1210.50", "currency": null}),
    )
    .await
    .ok(200);
    assert_eq!(check(&no_currency, "VAT").unwrap()["severity"], "OK");
    let required = check(&no_currency, "REQUIRED").unwrap();
    assert_eq!(required["severity"], "ERROR");
    assert_eq!(required["message"], "No se pudo leer: Moneda.");
    assert!(!post(ACME, &approve, &t, None).await.status.is_success());

    let fixed = patch(ACME, &doc_path(id), &t, json!({"currency": "ARS"}))
        .await
        .ok(200);
    assert!(
        fixed["validation"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["severity"] != "ERROR"),
        "{fixed}"
    );
    post(ACME, &approve, &t, None).await.ok(200);
    assert_eq!(status_of(id).await, "approved");
}
