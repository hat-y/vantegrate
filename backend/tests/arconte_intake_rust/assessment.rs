//! Validations and alerts of read documents (T8): what a reading stores, what an edit recomputes,
//! the status rule, the approval gate, duplicates, history-based alerts and the reading job that
//! runs out of attempts.

use super::*;

fn checks(doc: &Value) -> Vec<Value> {
    doc["validation"].as_array().unwrap().clone()
}

fn check(doc: &Value, code: &str) -> Value {
    checks(doc)
        .into_iter()
        .find(|c| c["code"] == code)
        .unwrap_or_else(|| panic!("no {code} in {}", doc["validation"]))
}

fn alert_codes(doc: &Value) -> Vec<String> {
    doc["alerts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["code"].as_str().unwrap().to_string())
        .collect()
}

async fn patch(token: &str, id: &str, body: Value) -> Raw {
    raw(Method::PATCH, ACME, &doc_path(id), Some(token), Some(body)).await
}

async fn approve(token: &str, id: &str) -> Raw {
    raw(
        Method::POST,
        ACME,
        &format!("{}/approve", doc_path(id)),
        Some(token),
        None,
    )
    .await
}

/// Codes of the alerts that count (`warn`): the informative ones depend on today's date.
fn warn_codes(doc: &Value) -> Vec<String> {
    doc["alerts"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|a| a["level"] == "warn")
        .map(|a| a["code"].as_str().unwrap().to_string())
        .collect()
}

/// Uploads one file of `read/*` for the supplier `cuit` with a fresh number and waits for it.
async fn read_one(cuit: &str, number: &str, extra: &str) -> (String, String, Value) {
    let marker = format!("{} cuit={cuit} number={number}", token(extra));
    let (t, id, _) = upload_one(&marker).await;
    let doc = wait_read(ACME, &t, &id).await;
    (t, id, doc)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_reading_stores_its_validations_and_alerts_and_validates_a_clean_document() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let (_, _, doc) = read_one(&valid_cuit(), &fresh_number(), "assess-clean-").await;
    assert_eq!(doc["status"], "validated", "{doc}");
    let codes: Vec<String> = checks(&doc)
        .iter()
        .map(|c| c["code"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(
        codes,
        [
            "REQUIRED",
            "SUPPLIER_TAX_ID",
            "BUYER_TAX_ID",
            "TOTALS",
            "LINES",
            "VAT",
            "CAE",
            "DUPLICATE",
            "CONFIDENCE",
            "QR"
        ]
    );
    for c in checks(&doc) {
        // Every check is typed and none blocks; the QR one only warns (nothing decodes it yet).
        let expected = if c["code"] == "QR" { "WARN" } else { "OK" };
        assert_eq!(c["severity"], expected, "{c}");
        assert!(!c["message"].as_str().unwrap().is_empty(), "{c}");
    }
    assert_eq!(
        check(&doc, "TOTALS")["message"],
        "Subtotal + impuestos = total: $ 1.000,00 + $ 210,00 = $ 1.210,00."
    );
    assert_eq!(check(&doc, "TOTALS")["field"], "totalAmount");
    assert_eq!(
        check(&doc, "QR")["message"],
        "No se encontró un código QR fiscal en el documento."
    );
    // A supplier never seen before: informative, not counted.
    assert!(
        alert_codes(&doc).contains(&"NEW_SUPPLIER".to_string()),
        "{doc}"
    );
    let new = doc["alerts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["code"] == "NEW_SUPPLIER")
        .unwrap();
    assert_eq!(new["level"], "info");
    assert_eq!(new["message"], "Es el primer documento de este proveedor.");
    assert_eq!(doc["alertCount"], 0);
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_total_that_does_not_add_up_blocks_the_approval_until_the_edit_fixes_it() {
    stub::ensure();
    configure(&["read/badtotal"], "ctrl/agree", json!({})).await;
    let (t, id, doc) = read_one(&valid_cuit(), &fresh_number(), "assess-total-").await;
    assert_eq!(doc["status"], "review", "{doc}");
    let totals = check(&doc, "TOTALS");
    assert_eq!(totals["severity"], "ERROR");
    assert_eq!(
        totals["message"],
        "Subtotal + impuestos = total: calculado $ 1.210,00, leído $ 1.300,00, diferencia $ 90,00."
    );
    assert_eq!(totals["field"], "totalAmount");
    approve(&t, &id)
        .await
        .problem(409, "ARCONTE_VALIDATION_ERRORS");

    // A rejected edit changes nothing (the checks are not recomputed from garbage).
    patch(&t, &id, json!({"totalAmount": "abc"})).await.ok(400);
    let still = get(ACME, &doc_path(&id), &t).await.ok(200);
    assert_eq!(check(&still, "TOTALS")["severity"], "ERROR");

    // The total set to the computed sum: the error is gone and the document is validated.
    let fixed = patch(&t, &id, json!({"totalAmount": "1210.00"}))
        .await
        .ok(200);
    assert_eq!(check(&fixed, "TOTALS")["severity"], "OK", "{fixed}");
    assert_eq!(fixed["status"], "validated", "{fixed}");
    assert_eq!(fixed["humanTouched"], true);
    let stored = get(ACME, &doc_path(&id), &t).await.ok(200);
    assert_eq!(stored["status"], "validated");
    assert_eq!(check(&stored, "TOTALS")["severity"], "OK");
    assert_eq!(approve(&t, &id).await.ok(200)["status"], "approved");

    // An approved document is no longer edited, so nothing is recomputed.
    patch(&t, &id, json!({"totalAmount": "1.00"}))
        .await
        .problem(409, "ARCONTE_INVALID_STATE");
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn every_edit_recomputes_the_checks_the_alerts_and_the_status() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let cuit = valid_cuit();
    let (t, id, doc) = read_one(&cuit, &fresh_number(), "assess-edit-").await;
    assert_eq!(doc["status"], "validated", "{doc}");

    // A wrong CUIT check digit is an error and sends the document to review.
    let bad = patch(&t, &id, json!({"supplierTaxId": "30-71234567-8"}))
        .await
        .ok(200);
    let cuit_check = check(&bad, "SUPPLIER_TAX_ID");
    assert_eq!(cuit_check["severity"], "ERROR");
    assert_eq!(
        cuit_check["message"],
        "El CUIT 30-71234567-8 no es válido: con esos primeros 10 dígitos el dígito verificador debería ser 1, no 8. Revisá que esté bien leído; si en la factura figura así, el CUIT impreso es incorrecto y conviene pedirle al proveedor que la corrija."
    );
    assert_eq!(bad["status"], "review");
    approve(&t, &id)
        .await
        .problem(409, "ARCONTE_VALIDATION_ERRORS");
    let good = patch(&t, &id, json!({"supplierTaxId": dashed(&cuit)}))
        .await
        .ok(200);
    assert_eq!(check(&good, "SUPPLIER_TAX_ID")["severity"], "OK");
    assert_eq!(good["status"], "validated");

    // A CAE with 13 digits only warns: the document stays validated and can be approved.
    let cae = patch(&t, &id, json!({"cae": "7012345678901"}))
        .await
        .ok(200);
    let cae_check = check(&cae, "CAE");
    assert_eq!(cae_check["severity"], "WARN");
    assert_eq!(
        cae_check["message"],
        "El CAE debería tener 14 dígitos y se leyeron 13."
    );
    assert_eq!(cae["status"], "validated");

    // Lines that add up to nothing known: a warning that names the sums.
    let lines = patch(
        &t,
        &id,
        json!({"lines": [{"description": "Suelto", "unitPrice": "10.00", "amount": "10.00"}]}),
    )
    .await
    .ok(200);
    assert_eq!(check(&lines, "LINES")["severity"], "WARN");
    assert_eq!(
        check(&lines, "LINES")["message"],
        "1 renglón suma $ 10,00 y no coincide con el subtotal ($ 1.000,00) ni con el total ($ 1.210,00)."
    );
    assert_eq!(lines["status"], "validated");

    // A date in the future raises an alert that counts; the alerts follow the setting.
    let future = patch(&t, &id, json!({"issueDate": "2999-01-01"}))
        .await
        .ok(200);
    assert!(
        alert_codes(&future).contains(&"FUTURE_DATE".to_string()),
        "{future}"
    );
    assert_eq!(future["alertCount"], 1);
    let future_alert = future["alerts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["code"] == "FUTURE_DATE")
        .unwrap();
    assert_eq!(future_alert["level"], "warn");
    configure(
        &["read/good"],
        "ctrl/agree",
        json!({"features": {"Alerts": false}}),
    )
    .await;
    let off = patch(&t, &id, json!({"paymentTerms": "30 días"}))
        .await
        .ok(200);
    assert_eq!(off["alerts"], json!([]));
    assert_eq!(off["alertCount"], 0);
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_second_document_with_the_same_key_is_a_duplicate_error() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let (cuit, number) = (valid_cuit(), fresh_number());
    let (t, first_id, first) = read_one(&cuit, &number, "assess-dup-a-").await;
    assert_eq!(first["status"], "validated", "{first}");
    assert_eq!(check(&first, "DUPLICATE")["severity"], "OK");

    let (_, second_id, second) = read_one(&cuit, &number, "assess-dup-b-").await;
    assert_eq!(second["status"], "review", "{second}");
    let dup = check(&second, "DUPLICATE");
    assert_eq!(dup["severity"], "ERROR");
    assert_eq!(
        dup["message"],
        format!(
            "{} ya existe con el mismo CUIT, tipo, punto de venta y número.",
            first["code"].as_str().unwrap()
        )
    );
    approve(&t, &second_id)
        .await
        .problem(409, "ARCONTE_VALIDATION_ERRORS");

    // A different number is no longer a duplicate: validated again.
    let fixed = patch(&t, &second_id, json!({"documentNumber": fresh_number()}))
        .await
        .ok(200);
    assert_eq!(check(&fixed, "DUPLICATE")["severity"], "OK", "{fixed}");
    assert_eq!(fixed["status"], "validated");

    // A deleted document is not a twin; with the feature off no one is checked.
    raw(Method::DELETE, ACME, &doc_path(&first_id), Some(&t), None)
        .await
        .ok(204);
    let back = patch(&t, &second_id, json!({"documentNumber": number}))
        .await
        .ok(200);
    assert_eq!(check(&back, "DUPLICATE")["severity"], "OK", "{back}");
    let (_, other_id, other) = read_one(&cuit, &number, "assess-dup-c-").await;
    assert_eq!(check(&other, "DUPLICATE")["severity"], "ERROR");
    configure(
        &["read/good"],
        "ctrl/agree",
        json!({"features": {"Duplicates": false}}),
    )
    .await;
    let skipped = patch(&t, &other_id, json!({"paymentTerms": "Contado 30"}))
        .await
        .ok(200);
    assert!(
        checks(&skipped).iter().all(|c| c["code"] != "DUPLICATE"),
        "{skipped}"
    );
    assert_eq!(skipped["status"], "validated");
    reset_settings().await;
}

/// Inserts a finished document of the supplier into acme (superuser SQL) and returns its id.
async fn seed_history(cuit: &str, issued: &str, total: &str) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO arconte_documents (id, tenant_id, status, source, document_type, letter, \
           point_of_sale, document_number, supplier_name, supplier_tax_id, issue_date, \
           total_amount, currency) \
         SELECT $1, t.id, 'approved', 'upload', 'Factura', 'A', '0004', $2, 'Ferretería Sur S.A.', \
           $3, $4::text::date, $5::text::numeric, 'ARS' FROM tenants t WHERE t.slug = 'acme'",
    )
    .bind(id)
    .bind(fresh_number())
    .bind(dashed(cuit))
    .bind(issued)
    .bind(total)
    .execute(&sql().await)
    .await
    .unwrap();
    id
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn alerts_compare_the_document_with_the_history_of_its_supplier() {
    stub::ensure();
    configure(
        &["read/good"],
        "ctrl/agree",
        json!({"amountPercent": 20, "pricePercent": 20}),
    )
    .await;
    let cuit = valid_cuit();
    seed_history(&cuit, "2026-03-10", "1000.00").await;
    let with_price = seed_history(&cuit, "2026-04-14", "1000.00").await;
    sqlx::query(
        "INSERT INTO arconte_document_lines (id, tenant_id, document_id, line_number, code, \
           description, quantity, unit_price, amount) \
         SELECT $1, tenant_id, id, 1, 'T-10', 'Tornillos 10 mm', 10, 40, 400 \
         FROM arconte_documents WHERE id = $2",
    )
    .bind(Uuid::now_v7())
    .bind(with_price)
    .execute(&sql().await)
    .await
    .unwrap();

    // 1210 is 21 % above the 1000 average (threshold 20); 50 is 25 % above the 40 billed before.
    let (t, id, doc) = read_one(&cuit, &fresh_number(), "assess-hist-").await;
    let codes = alert_codes(&doc);
    assert_eq!(warn_codes(&doc), ["AMOUNT", "PRICE"], "{doc}");
    assert_eq!(doc["alertCount"], 2);
    let alert = |code: &str| {
        doc["alerts"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["code"] == code)
            .unwrap()
            .clone()
    };
    assert_eq!(alert("AMOUNT")["level"], "warn");
    assert_eq!(
        alert("AMOUNT")["message"],
        "El total está 21% por encima del promedio de los 2 documentos anteriores de este proveedor ($ 1.000,00)."
    );
    assert_eq!(
        alert("PRICE")["message"],
        "«Tornillos 10 mm»: subió 25% desde el 14/04/2026 ($ 40,00 → $ 50,00)."
    );
    assert!(!codes.contains(&"NEW_SUPPLIER".to_string()));
    // Alerts inform: the document is validated and can be approved.
    assert_eq!(doc["status"], "validated");

    // The percentages are the tenant's: raised above both, the alerts go away on the next edit.
    configure(
        &["read/good"],
        "ctrl/agree",
        json!({"amountPercent": 22, "pricePercent": 26}),
    )
    .await;
    let calm = patch(&t, &id, json!({"paymentTerms": "Contado 15"}))
        .await
        .ok(200);
    assert!(warn_codes(&calm).is_empty(), "{calm}");
    assert_eq!(calm["alertCount"], 0);
    assert_eq!(approve(&t, &id).await.ok(200)["status"], "approved");
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_job_that_runs_out_of_attempts_leaves_the_document_in_error_not_processing() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let pool = sql().await;
    // A trigger that makes the store fail every time a `boom-*` document is stored as read: the
    // job fails (a store error is retried) on each of its attempts.
    for statement in [
        "DROP TRIGGER IF EXISTS arconte_test_boom ON arconte_documents",
        "CREATE OR REPLACE FUNCTION arconte_test_boom() RETURNS trigger LANGUAGE plpgsql AS $$ \
         BEGIN \
           IF NEW.file_name LIKE 'boom-%' AND NEW.status IN ('review', 'validated') THEN \
             RAISE EXCEPTION 'boom'; \
           END IF; \
           RETURN NEW; \
         END $$",
        "CREATE TRIGGER arconte_test_boom BEFORE UPDATE ON arconte_documents \
         FOR EACH ROW EXECUTE FUNCTION arconte_test_boom()",
    ] {
        sqlx::query(statement).execute(&pool).await.unwrap();
    }
    let t = admin(ACME).await;
    let file = pdf(&token("boom-"));
    let name = format!("boom-{}.pdf", &token("")[..6]);
    let res = upload(ACME, &t, &[(name.as_str(), file.as_slice())])
        .await
        .ok(200);
    let id = res["files"][0]["documentId"].as_str().unwrap().to_string();

    // Three attempts with backoff (about 2.5-5 s, then 5-10 s): wait up to 90 s.
    let mut doc = Value::Null;
    for _ in 0..180 {
        doc = get(ACME, &doc_path(&id), &t).await.ok(200);
        if doc["status"] != "processing" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    let attempts: i32 = sqlx::query_scalar(
        "SELECT attempts FROM jobs WHERE queue = 'arconte.read' AND payload->>'documentId' = $1",
    )
    .bind(&id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let state: String = sqlx::query_scalar(
        "SELECT state FROM jobs WHERE queue = 'arconte.read' AND payload->>'documentId' = $1",
    )
    .bind(&id)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query("DROP TRIGGER IF EXISTS arconte_test_boom ON arconte_documents")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(doc["status"], "error", "{doc}");
    assert_eq!(
        doc["errorMessage"],
        "No se pudo leer el documento; probá Releer"
    );
    assert_eq!((attempts, state.as_str()), (3, "dead"));

    // The person presses "Releer" and, the store being healthy again, the document is read.
    raw(
        Method::POST,
        ACME,
        &format!("{}/reprocess", doc_path(&id)),
        Some(&t),
        None,
    )
    .await
    .ok(200);
    let read = wait_read(ACME, &t, &id).await;
    assert!(
        matches!(read["status"].as_str(), Some("review" | "validated")),
        "{read}"
    );
    assert_eq!(read["errorMessage"], Value::Null);
    reset_settings().await;
}
