//! The fiscal QR code of a document (laboratorio A2, migration 0102): it is read without AI, next
//! to the reading of the model, and compared with it field by field. It never stops a reading.

use super::*;
use base64::Engine;
use vantegrate_core_qr::test_util;

const PAYMENT: &str = "https://pagos.example.test/pos/0123456789?id=servicio-0001";

/// The code ARCA prints on the invoice the stub reads (`read/good`), with `changes` over it.
fn fiscal(cuit: &str, number: &str, changes: Value) -> String {
    let mut data = json!({
        "ver": 1, "fecha": "2026-06-18", "cuit": cuit.parse::<u64>().unwrap(), "ptoVta": 4,
        "tipoCmp": 1, "nroCmp": number.parse::<u64>().unwrap(), "importe": 1210, "moneda": "PES",
        "ctz": 1, "tipoDocRec": 80, "nroDocRec": 30_361_517_438_u64, "tipoCodAut": "E",
        "codAut": 70_123_456_789_012_u64
    });
    for (key, value) in changes.as_object().unwrap() {
        data[key] = value.clone();
    }
    let data = base64::engine::general_purpose::STANDARD.encode(data.to_string());
    format!("https://www.arca.gob.ar/fe/qr/?p={data}")
}

/// Uploads a PDF that prints `codes` and waits for its reading: `(token, id, document)`.
async fn read(cuit: &str, number: &str, codes: &[&str]) -> (String, String, Value) {
    let marker = format!("{} cuit={cuit} number={number}", token("qr-"));
    let file = test_util::pdf(&marker, &[codes]);
    let t = admin(ACME).await;
    let res = upload(ACME, &t, &[("factura.pdf", &file)]).await.ok(200);
    let id = res["files"][0]["documentId"].as_str().unwrap().to_string();
    let doc = wait_read(ACME, &t, &id).await;
    (t, id, doc)
}

/// `(severity, field, message)` of every check of the QR code.
fn qr(doc: &Value) -> Vec<(String, Value, String)> {
    doc["validation"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["code"] == "QR")
        .map(|c| {
            (
                c["severity"].as_str().unwrap().to_string(),
                c["field"].clone(),
                c["message"].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

const MATCHES: &str = "El código QR fiscal coincide con los datos leídos.";
const ABSENT: &str = "No se encontró un código QR fiscal en el documento.";

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and ARCONTE_STUB_ADDR"]
async fn a_code_that_matches_verifies_the_document_even_next_to_a_payment_code() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let (cuit, number) = (valid_cuit(), fresh_number());
    let code = fiscal(&cuit, &number, json!({}));
    let (_, _, doc) = read(&cuit, &number, &[PAYMENT, &code]).await;
    assert_eq!(doc["qrStatus"], "verified", "{doc}");
    assert_eq!(doc["status"], "validated");
    assert_eq!(qr(&doc), [("OK".into(), Value::Null, MATCHES.into())]);
    assert_eq!(
        doc.get("fiscalCodes"),
        None,
        "it names every field, so it is not served"
    );
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and ARCONTE_STUB_ADDR"]
async fn a_confident_misreading_goes_to_a_person_until_it_is_corrected() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let (cuit, number) = (valid_cuit(), fresh_number());
    let code = fiscal(
        &cuit,
        &number,
        json!({"importe": 1310.5, "fecha": "2026-06-19"}),
    );
    let (t, id, doc) = read(&cuit, &number, &[&code]).await;
    assert_eq!(doc["qrStatus"], "differs", "{doc}");
    assert_eq!(doc["status"], "review", "the model was 95 % sure");
    let warn = |field: &str, message: &str| ("WARN".to_string(), json!(field), message.to_string());
    assert_eq!(
        qr(&doc),
        [
            warn(
                "issueDate",
                "Fecha de emisión: se leyó 18/06/2026 y el código QR dice 19/06/2026."
            ),
            warn(
                "totalAmount",
                "Total: se leyó $ 1.210,00 y el código QR dice $ 1.310,50."
            ),
        ]
    );
    assert_eq!(
        doc["totalAmount"], "1210.00",
        "it is compared, not replaced"
    );

    // Who may not see the total does not learn it from the comparison.
    let clerk = user_with(
        ACME,
        &[
            "app.arconte:visible",
            "arconte_documents:read",
            "arconte_documents.issueDate:read",
        ],
    )
    .await;
    let seen = get(ACME, &doc_path(&id), &clerk).await.ok(200);
    let fields: Vec<Value> = qr(&seen).into_iter().map(|c| c.1).collect();
    assert_eq!(fields, [json!("issueDate")], "{seen}");

    let fix = json!({"issueDate": "2026-06-19", "totalAmount": "1310.50", "netAmount": "1100.50"});
    let fixed = raw(Method::PATCH, ACME, &doc_path(&id), Some(&t), Some(fix))
        .await
        .ok(200);
    assert_eq!(fixed["qrStatus"], "verified", "{fixed}");
    assert_eq!(qr(&fixed), [("OK".into(), Value::Null, MATCHES.into())]);
    assert_eq!(fixed["status"], "validated", "{fixed}");
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and ARCONTE_STUB_ADDR"]
async fn a_foreign_or_broken_code_does_not_stop_the_reading() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    for (codes, status) in [
        (vec![], "not_found"),
        (vec![PAYMENT], "not_fiscal"),
        (
            vec!["https://www.arca.gob.ar/fe/qr/?p=no-es-un-dato"],
            "failed",
        ),
        (
            vec!["https://arca.gob.ar.example.test/fe/qr/?p=e30="],
            "not_fiscal",
        ),
    ] {
        let (_, _, doc) = read(&valid_cuit(), &fresh_number(), &codes).await;
        assert_eq!(doc["qrStatus"], status, "{codes:?}: {doc}");
        assert_eq!(doc["status"], "validated", "{codes:?}: {doc}");
        assert_eq!(doc["totalAmount"], "1210.00");
        let said = if status == "failed" {
            "El código QR fiscal del documento no se pudo leer."
        } else {
            ABSENT
        };
        assert_eq!(qr(&doc), [("WARN".into(), Value::Null, said.into())]);
    }

    // A file nobody can open as a PDF: the model reads it, the code reader gives up.
    let t = admin(ACME).await;
    let marker = format!("%PDF-1.4\n{} number={}", token("roto-"), fresh_number());
    let res = upload(ACME, &t, &[("rota.pdf", marker.as_bytes())]).await;
    let id = res.ok(200)["files"][0]["documentId"]
        .as_str()
        .unwrap()
        .to_string();
    let doc = wait_read(ACME, &t, &id).await;
    assert_eq!(doc["qrStatus"], "failed", "{doc}");
    assert_eq!(doc["totalAmount"], "1210.00");
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and ARCONTE_STUB_ADDR"]
async fn with_the_comparison_off_the_code_is_not_read() {
    stub::ensure();
    configure(
        &["read/good"],
        "ctrl/agree",
        json!({"features": {"FiscalCode": false}}),
    )
    .await;
    let (cuit, number) = (valid_cuit(), fresh_number());
    let code = fiscal(&cuit, &number, json!({"importe": 9}));
    let (_, _, doc) = read(&cuit, &number, &[&code]).await;
    assert_eq!(doc["qrStatus"], Value::Null, "{doc}");
    assert_eq!(doc["status"], "validated");
    assert!(qr(&doc).is_empty(), "{doc}");
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and ARCONTE_STUB_ADDR"]
async fn a_correction_with_the_comparison_off_drops_the_verified_mark() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let (cuit, number) = (valid_cuit(), fresh_number());
    let code = fiscal(&cuit, &number, json!({}));
    let (t, id, doc) = read(&cuit, &number, &[&code]).await;
    assert_eq!(doc["qrStatus"], "verified", "{doc}");
    let off = json!({"features": {"FiscalCode": false}});
    configure(&["read/good"], "ctrl/agree", off).await;
    let fix = json!({"totalAmount": "1310.50", "netAmount": "1100.50"});
    let fixed = raw(Method::PATCH, ACME, &doc_path(&id), Some(&t), Some(fix))
        .await
        .ok(200);
    assert_eq!(fixed["qrStatus"], "differs", "{fixed}");
    assert!(qr(&fixed).is_empty(), "it is off: nothing is said");
    assert_eq!(fixed["status"], "validated");
    reset_settings().await;
}
