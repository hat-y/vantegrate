//! What the AI read (laboratorio A1, migration 0099): `GET /documents/{id}/readings` keeps every
//! reading as the model gave it, whatever a person or a later reading does to the document.

use super::*;

async fn readings(token: &str, id: &str) -> Vec<Value> {
    get(ACME, &format!("{}/readings", doc_path(id)), token)
        .await
        .ok(200)
        .as_array()
        .expect("a list")
        .clone()
}

/// The entry of `field` in a reading; `Null` when the reading has none.
fn field<'a>(reading: &'a Value, field: &str) -> &'a Value {
    reading["fields"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["field"] == field)
        .unwrap_or(&Value::Null)
}

async fn correct(token: &str, id: &str, body: Value) -> Value {
    raw(Method::PATCH, ACME, &doc_path(id), Some(token), Some(body))
        .await
        .ok(200)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and ARCONTE_STUB_ADDR"]
async fn a_correction_keeps_what_the_model_read_and_how_sure_it_was() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let marker = format!(
        "{} cuit={} number={}",
        token("kept-"),
        valid_cuit(),
        fresh_number()
    );
    let (t, id, _) = upload_one(&marker).await;
    wait_read(ACME, &t, &id).await;
    let before = readings(&t, &id).await;
    assert_eq!(before.len(), 1, "{before:?}");
    assert_eq!(before[0]["kind"], "first");
    assert_eq!(before[0]["model"], "read/good");
    assert_eq!(before[0]["promptVersion"].as_str().unwrap().len(), 16);
    assert_eq!(field(&before[0], "totalAmount")["value"], "1210.00");
    assert_eq!(field(&before[0], "totalAmount")["confidence"], 95);
    assert_eq!(field(&before[0], "documentType")["value"], "Factura");
    assert_eq!(
        field(&before[0], "documentType")["confidence"],
        Value::Null,
        "the model gives no confidence for the type"
    );
    assert_eq!(
        field(&before[0], "dueDate"),
        &Value::Null,
        "a value the model did not give is not an entry"
    );
    assert_eq!(before[0]["lines"].as_array().unwrap().len(), 2);
    // The untouched answer is stored but not served: it names every field, hidden ones included.
    assert_eq!(before[0].get("answer"), None, "{before:?}");
    let answer: String =
        sqlx::query_scalar("SELECT answer::text FROM arconte_readings WHERE document_id = $1")
            .bind(Uuid::parse_str(&id).unwrap())
            .fetch_one(&sql().await)
            .await
            .unwrap();
    let answer: Value = serde_json::from_str(&answer).unwrap();
    assert_eq!(answer["observaciones"], "Sello de recibido a mano");

    let doc = correct(
        &t,
        &id,
        json!({"totalAmount": "1310.00", "lines": [{"description": "Otro"}]}),
    )
    .await;
    assert_eq!(doc["totalAmount"], "1310.00", "{doc}");
    assert_eq!(doc["fieldConfidence"]["totalAmount"], 100);
    assert_eq!(readings(&t, &id).await, before, "the reading is untouched");
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and ARCONTE_STUB_ADDR"]
async fn both_readings_are_kept_as_given_and_a_new_reading_does_not_replace_them() {
    stub::ensure();
    configure(&["read/low"], "ctrl/agree", json!({})).await;
    let marker = format!("{} number={}", token("both-"), fresh_number());
    let (t, id, _) = upload_one(&marker).await;
    let doc = wait_read(ACME, &t, &id).await;
    let kept = readings(&t, &id).await;
    let kinds: Vec<_> = kept.iter().map(|r| (&r["kind"], &r["model"])).collect();
    assert_eq!(
        kinds,
        [
            (&json!("first"), &json!("read/low")),
            (&json!("control"), &json!("ctrl/agree"))
        ]
    );
    // The document shows the confidence the agreement gave (85); the reading, the model's own (60).
    assert_eq!(doc["fieldConfidence"]["documentNumber"], 85);
    assert_eq!(field(&kept[0], "documentNumber")["confidence"], 60);
    assert_eq!(field(&kept[0], "totalAmount")["value"], "1210.00");
    assert_eq!(field(&kept[1], "totalAmount")["value"], "1200.00");

    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let path = format!("{}/reprocess", doc_path(&id));
    raw(Method::POST, ACME, &path, Some(&t), None).await.ok(200);
    wait_read(ACME, &t, &id).await;
    let after = readings(&t, &id).await;
    assert_eq!(after.len(), 3, "{after:?}");
    assert_eq!(after[..2], kept[..], "oldest first, unchanged");
    assert_eq!(after[2]["model"], "read/good");
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and ARCONTE_STUB_ADDR"]
async fn a_failed_control_reading_keeps_only_the_first_and_a_failed_reading_keeps_none() {
    stub::ensure();
    configure(&["read/low"], "fail/http500", json!({})).await;
    let (t, id, _) = upload_one(&token("kept-ctrlfail-")).await;
    wait_read(ACME, &t, &id).await;
    let kept = readings(&t, &id).await;
    assert_eq!(kept.len(), 1, "{kept:?}");
    assert_eq!(kept[0]["kind"], "first");

    configure(&["fail/http500"], "ctrl/agree", json!({})).await;
    let (t, id, _) = upload_one(&token("kept-fail-")).await;
    let doc = wait_read(ACME, &t, &id).await;
    assert_eq!(doc["status"], "error");
    assert!(readings(&t, &id).await.is_empty());
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and ARCONTE_STUB_ADDR"]
async fn a_hidden_field_is_hidden_in_the_reading_too_and_the_gates_are_the_documents() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let marker = format!("{} number={}", token("hidden-"), fresh_number());
    let (t, id, _) = upload_one(&marker).await;
    wait_read(ACME, &t, &id).await;
    let path = format!("{}/readings", doc_path(&id));

    let clerk = user_with(
        ACME,
        &[
            "app.arconte:visible",
            "arconte_documents:read",
            "arconte_documents.documentNumber:read",
        ],
    )
    .await;
    let seen = readings(&clerk, &id).await;
    let names: Vec<_> = seen[0]["fields"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["field"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["documentNumber"]);
    assert_eq!(seen[0]["lines"], Value::Null);

    let no_read = user_with(ACME, &["app.arconte:visible"]).await;
    let refused = get(ACME, &path, &no_read).await;
    assert_eq!(refused.ok(403)["code"], "FORBIDDEN");
    let globex = admin("globex.localhost").await;
    get("globex.localhost", &path, &globex).await.ok(404);
    raw(Method::DELETE, ACME, &doc_path(&id), Some(&t), None).await;
    get(ACME, &path, &t).await.ok(404);
    reset_settings().await;
}
