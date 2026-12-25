//! The server says which readings did not finish (arconte-amounts-documents S11): the screens
//! keep no copy of the limit.

use super::*;

async fn aged(status: &'static str, minutes: i32) -> (Uuid, String) {
    let mut seed = Seed::new(status);
    seed.supplier = token("Trabado ");
    let (id, _) = insert_doc(ACME, &seed).await;
    sqlx::query(
        "UPDATE arconte_documents SET updated_at = now() - make_interval(mins => $2) WHERE id = $1",
    )
    .bind(id)
    .bind(minutes)
    .execute(&sql().await)
    .await
    .unwrap();
    (id, seed.supplier)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_processing_document_past_the_limit_is_marked_stuck_in_the_list_and_the_detail() {
    let t = admin(ACME).await;
    for (status, minutes, stuck) in [
        ("processing", 11, true),
        ("processing", 9, false),
        ("review", 60, false),
        ("error", 60, false),
    ] {
        let (id, supplier) = aged(status, minutes).await;
        let expected = if stuck { json!(true) } else { Value::Null };
        let detail = get(ACME, &doc_path(id), &t).await.ok(200);
        assert_eq!(detail["processingStuck"], expected, "{status} {minutes}");
        let path = format!("{API}/documents?q={}", supplier.replace(' ', "%20"));
        let listed = get(ACME, &path, &t).await.ok(200);
        assert_eq!(listed["documents"][0]["id"], id.to_string());
        assert_eq!(
            listed["documents"][0]["processingStuck"], expected,
            "{status} {minutes}"
        );
        if stuck {
            // Read again, it is not stuck anymore.
            let again = post(ACME, &format!("{}/reprocess", doc_path(id)), &t, None)
                .await
                .ok(200);
            assert_eq!(again["status"], "processing");
            assert_eq!(again["processingStuck"], Value::Null);
        }
    }
}
