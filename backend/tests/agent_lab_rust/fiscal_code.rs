//! Laboratorio → Casos (L9a, S57-S59): the fiscal QR code of the file of a case and of one to
//! review, as the values a case should keep. Its gates are in `cases`.

use super::*;
use base64::Engine;
use vantegrate_core_qr::test_util;

const CASES: &str = "/api/v1/admin/lab/cases";

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// A PDF of its own that prints a fiscal code in pesos, or a payment code when `fiscal` is false.
fn file(fiscal: bool) -> Vec<u8> {
    let data = json!({
        "ver": 1, "fecha": "2026-06-18", "cuit": 30_000_000_007_u64, "ptoVta": 4, "tipoCmp": 6,
        "nroCmp": 1234, "importe": 1210.5, "moneda": "PES", "ctz": 1, "tipoDocRec": 80,
        "nroDocRec": 30_361_517_438_u64, "tipoCodAut": "E", "codAut": 70_123_456_789_012_u64
    });
    let code = if fiscal {
        format!(
            "https://www.arca.gob.ar/fe/qr/?p={}",
            b64(data.to_string().as_bytes())
        )
    } else {
        "https://pagos.example.test/pos/1".to_string()
    };
    test_util::pdf(&key("qr-"), &[&[code.as_str()]])
}

fn expected() -> Value {
    let rows = [
        ("documentType", "Factura"),
        ("letter", "B"),
        ("supplierTaxId", "30-00000000-7"),
        ("buyerTaxId", "30-36151743-8"),
        ("pointOfSale", "4"),
        ("documentNumber", "1234"),
        ("issueDate", "2026-06-18"),
        ("currency", "ARS"),
        ("totalAmount", "1210.50"),
        ("cae", "70123456789012"),
    ];
    let fields: Vec<Value> = rows
        .iter()
        .map(|(field, value)| json!({ "field": field, "accepts": [value] }))
        .collect();
    json!({ "status": "found", "fields": fields })
}

/// A case without a currency, as the one of the pharmacy (S59).
async fn case(t: &Tenant, token: &str, bytes: &[u8]) -> String {
    let body = json!({ "base64": b64(bytes), "fileName": "factura.pdf", "severe": false,
        "fields": [{ "field": "supplierName", "value": "Farmacia" }], "lines": [],
        "reading": null });
    let res = t.call(Method::POST, CASES, Some(token), Some(body)).await;
    assert_eq!(res.status.as_u16(), 201, "{}", res.body);
    res.body["summary"]["id"].as_str().unwrap().to_string()
}

async fn count(t: &Tenant, table: &str) -> i64 {
    sqlx::query_scalar(&format!(
        "SELECT count(*) FROM {table} WHERE tenant_id = $1"
    ))
    .bind(t.id)
    .fetch_one(&t.pool)
    .await
    .unwrap()
}

/// `path` answers like its `file` for a case of another company and for one that does not exist.
async fn refused_like_the_file(t: &Tenant, token: &str, base: &str) {
    let file = t.get(token, &format!("{base}/file")).await;
    let code = t.get(token, &format!("{base}/fiscal-code")).await;
    assert_eq!(code.status.as_u16(), 404, "{base}: {}", code.body);
    assert_eq!(file.status, code.status, "{base}");
    assert_eq!(file.body["code"], code.body["code"], "{base}");
    assert_eq!(file.body["detail"], code.body["detail"], "{base}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_fiscal_code_of_a_case_is_told_and_nothing_changes() {
    let t = Tenant::new(&["arconte"]).await;
    let (_, token) = t.user(&[LAB]).await;
    let id = case(&t, &token, &file(true)).await;
    let detail = format!("{CASES}/{id}");
    let before = t.get(&token, &detail).await.ok().clone();
    let audited = count(&t, "setup_audit_trail").await;

    let res = t.get(&token, &format!("{detail}/fiscal-code")).await;
    assert_eq!(res.ok(), &expected());

    assert_eq!(t.get(&token, &detail).await.ok(), &before);
    assert_eq!(count(&t, "ai_usage_ledger").await, 0);
    assert_eq!(count(&t, "setup_audit_trail").await, audited);

    // A code of something else, and a file nobody can open as a PDF: the case stays usable.
    let broken = format!("%PDF-1.4\n{}", key("broken-")).into_bytes();
    for (bytes, status) in [(file(false), "none"), (broken, "failed")] {
        let id = case(&t, &token, &bytes).await;
        let res = t.get(&token, &format!("{CASES}/{id}/fiscal-code")).await;
        assert_eq!(res.ok(), &json!({ "status": status, "fields": [] }));
        t.get(&token, &format!("{CASES}/{id}")).await.ok();
    }

    let other = Tenant::new(&["arconte"]).await;
    let (_, theirs) = other.user(&[LAB]).await;
    refused_like_the_file(&other, &theirs, &detail).await;
    refused_like_the_file(&t, &token, &format!("{CASES}/{}", Uuid::now_v7())).await;
    refused_like_the_file(&t, &token, &format!("{CASES}/not-an-id")).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_fiscal_code_of_a_case_to_review_is_told() {
    let t = Tenant::new(&["arconte"]).await;
    let (user, token) = t.user(&[LAB, RUN]).await;
    // With a cap of 0 the reading is not made: no model is called here.
    sqlx::query(
        "INSERT INTO lab_settings (tenant_id, monthly_cap_cents, warn_at_percent, updated_by) \
         VALUES ($1, 0, 80, $2)",
    )
    .bind(t.id)
    .bind(user)
    .execute(&t.pool)
    .await
    .unwrap();
    let body = json!({ "base64": b64(&file(true)), "fileName": "factura.pdf" });
    let path = format!("{CASES}/reviews");
    let res = t.call(Method::POST, &path, Some(&token), Some(body)).await;
    assert_eq!(res.status.as_u16(), 201, "{}", res.body);
    let id = res.body["summary"]["id"].as_str().unwrap().to_string();
    let review = format!("{path}/{id}");

    let res = t.get(&token, &format!("{review}/fiscal-code")).await;
    assert_eq!(res.ok(), &expected());
    t.get(&token, &review).await.ok();
    assert_eq!(count(&t, "ai_usage_ledger").await, 0);
    assert_eq!(count(&t, "lab_cases").await, 0);

    let other = Tenant::new(&["arconte"]).await;
    let (_, theirs) = other.user(&[LAB]).await;
    refused_like_the_file(&other, &theirs, &review).await;
    refused_like_the_file(&t, &token, &format!("{path}/{}", Uuid::now_v7())).await;
}
