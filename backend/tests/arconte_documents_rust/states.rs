//! `POST /documents/states`: how the reading of many documents goes, in one request (S3).

use super::*;

async fn states(host: &str, t: &str, ids: Value) -> Raw {
    post(
        host,
        &format!("{API}/documents/states"),
        t,
        Some(json!({ "ids": ids })),
    )
    .await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_states_of_many_documents_come_in_one_answer() {
    let t = admin(ACME).await;
    let (reading, _) = insert_doc(ACME, &Seed::new("processing")).await;
    let (failed, _) = insert_doc(ACME, &Seed::new("error")).await;
    let (stuck, _) = insert_doc(ACME, &Seed::new("processing")).await;
    let (gone, _) = insert_doc(ACME, &Seed::new("review")).await;
    let (foreign, _) = insert_doc(GLOBEX, &Seed::new("review")).await;
    let db = sql().await;
    sqlx::query("UPDATE arconte_documents SET error_message = 'Archivo dañado.' WHERE id = $1")
        .bind(failed)
        .execute(&db)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE arconte_documents SET updated_at = now() - interval '11 minutes' WHERE id = $1",
    )
    .bind(stuck)
    .execute(&db)
    .await
    .unwrap();
    sqlx::query("UPDATE arconte_documents SET deleted_at = now() WHERE id = $1")
        .bind(gone)
        .execute(&db)
        .await
        .unwrap();

    let body = states(ACME, &t, json!([reading, failed, stuck, gone, foreign]))
        .await
        .ok(200);
    let mut found: Vec<Value> = body["documents"].as_array().unwrap().clone();
    found.sort_by_key(|d| d["id"].as_str().unwrap().to_string());
    // A deleted document and one of another company are not answered.
    assert_eq!(
        Value::Array(found),
        json!([
            {"id": reading, "status": "processing"},
            {"id": failed, "status": "error", "errorMessage": "Archivo dañado."},
            {"id": stuck, "status": "processing", "processingStuck": true},
        ])
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_states_are_bounded_checked_and_need_the_read_capability() {
    let t = admin(ACME).await;
    let many: Vec<Uuid> = (0..501).map(|_| Uuid::now_v7()).collect();
    let body = states(ACME, &t, json!(many))
        .await
        .problem(400, "VALIDATION_ERROR", None);
    assert_eq!(body["errors"][0]["pointer"], "/ids");
    assert_eq!(
        body["errors"][0]["detail"],
        "Se consultan hasta 500 documentos por vez."
    );
    let body = states(ACME, &t, json!(["x"]))
        .await
        .problem(400, "VALIDATION_ERROR", None);
    assert_eq!(body["errors"][0]["pointer"], "/ids/0");
    assert_eq!(
        states(ACME, &t, json!(many[..500])).await.ok(200)["documents"],
        json!([])
    );
    let outsider = user_with(ACME, &["app.arconte:visible"]).await;
    states(ACME, &outsider, json!([])).await.ok(403);
}
