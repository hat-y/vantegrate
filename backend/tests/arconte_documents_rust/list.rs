//! The list: filters, counts for the filter bar, summary, soft delete.

use super::*;

fn codes(list: &Value) -> Vec<String> {
    list["documents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["id"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_list_filters_and_counts_each_facet_ignoring_its_own_filter() {
    let t = admin(ACME).await;
    let token = token("Lista");
    let named = |suffix: &str| format!("{token} {suffix}");
    let (review, _) = insert_doc(ACME, &Seed::new("review").supplier(&named("uno"))).await;
    let mut alerted = Seed::new("review").supplier(&named("dos"));
    alerted.source = "whatsapp";
    alerted.alert_count = 2;
    let (alerts, _) = insert_doc(ACME, &alerted).await;
    let mut approved = Seed::new("approved").supplier(&named("tres"));
    approved.source = "email";
    let (approved, _) = insert_doc(ACME, &approved).await;
    let mut old = Seed::new("error").supplier(&named("viejo"));
    old.age_days = 40;
    let (old, old_code) = insert_doc(ACME, &old).await;

    let url = |extra: &str| format!("{API}/documents?q={token}{extra}");

    // Default period (30 days): the old one is out; counts cover the whole search.
    let all = get(ACME, &url(""), &t).await.ok(200);
    assert_eq!(all["days"], 30);
    assert_eq!(all["total"], 3);
    let ids = codes(&all);
    assert!(ids.contains(&review.to_string()) && ids.contains(&alerts.to_string()));
    assert!(ids.contains(&approved.to_string()) && !ids.contains(&old.to_string()));
    assert_eq!(
        all["counts"]["byStatus"],
        json!({
            "processing": 0, "review": 2, "validated": 0, "approved": 1, "exported": 0, "error": 0,
            "voided": 0
        })
    );
    assert_eq!(
        all["counts"]["bySource"],
        json!({"upload": 1, "whatsapp": 1, "email": 1})
    );
    // The summary is tenant-wide: at least what this test created.
    assert!(all["summary"]["toReview"].as_i64().unwrap() >= 2);
    assert!(all["summary"]["readyToExport"].as_i64().unwrap() >= 1);
    assert!((0..=100).contains(&all["summary"]["straightThroughPct"].as_i64().unwrap()));

    // A longer period brings the old one back (and found by its code).
    let wide = get(ACME, &url("&days=90"), &t).await.ok(200);
    assert_eq!(wide["total"], 4);
    assert_eq!(wide["counts"]["byStatus"]["error"], 1);
    let by_code = get(ACME, &format!("{API}/documents?q={old_code}&days=90"), &t)
        .await
        .ok(200);
    assert_eq!(codes(&by_code), [old.to_string()]);

    // Status filter: the list narrows, the status counts do not, the source counts do.
    let only = get(ACME, &url("&status=review"), &t).await.ok(200);
    assert_eq!(only["total"], 2);
    assert_eq!(only["counts"]["byStatus"]["approved"], 1);
    assert_eq!(
        only["counts"]["bySource"],
        json!({"upload": 1, "whatsapp": 1, "email": 0})
    );

    // Source filter, and both together.
    let wa = get(ACME, &url("&source=whatsapp"), &t).await.ok(200);
    assert_eq!(codes(&wa), [alerts.to_string()]);
    assert_eq!(wa["counts"]["byStatus"]["review"], 1);
    assert_eq!(wa["counts"]["byStatus"]["approved"], 0);
    assert_eq!(wa["counts"]["bySource"]["email"], 1);
    let none = get(ACME, &url("&source=email&status=review"), &t)
        .await
        .ok(200);
    assert_eq!(none["total"], 0);

    // Alerts only, and the search on the supplier, the number and `%` taken literally.
    assert_eq!(
        codes(&get(ACME, &url("&alertsOnly=true"), &t).await.ok(200)),
        [alerts.to_string()]
    );
    let tres = get(ACME, &format!("{API}/documents?q={token}%20tres"), &t)
        .await
        .ok(200);
    assert_eq!(codes(&tres), [approved.to_string()]);
    let number: String =
        sqlx::query_scalar("SELECT document_number FROM arconte_documents WHERE id = $1")
            .bind(review)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(
        codes(
            &get(ACME, &format!("{API}/documents?q={number}"), &t)
                .await
                .ok(200)
        ),
        [review.to_string()]
    );
    assert_eq!(
        get(ACME, &format!("{API}/documents?q=%25"), &t)
            .await
            .ok(200)["total"],
        0
    );

    // List items carry no lines; the detail does.
    assert!(all["documents"][0].get("lines").is_none());
    assert!(get(ACME, &doc_path(review), &t).await.ok(200)["lines"].is_array());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_list_rejects_bad_filters_with_their_pointers() {
    let t = admin(ACME).await;
    let res = get(
        ACME,
        &format!("{API}/documents?status=nope&source=fax&days=0&alertsOnly=maybe"),
        &t,
    )
    .await;
    let body = res.problem(400, "VALIDATION_ERROR", None);
    let pointers: Vec<&str> = body["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["pointer"].as_str().unwrap())
        .collect();
    assert_eq!(
        pointers,
        [
            "/query/status",
            "/query/source",
            "/query/days",
            "/query/alertsOnly"
        ]
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_deleted_document_disappears_but_stays_in_the_table() {
    let t = admin(ACME).await;
    let token = token("Borrar");
    let (id, _) = insert_doc(ACME, &Seed::new("review").supplier(&token)).await;
    let url = format!("{API}/documents?q={token}");
    let list = || get(ACME, &url, &t);
    assert_eq!(list().await.ok(200)["total"], 1);

    let res = raw(Method::DELETE, ACME, &doc_path(id), Some(&t), None).await;
    assert_eq!(res.status, 204);
    assert!(res.bytes.is_empty());

    let after = list().await.ok(200);
    assert_eq!(after["total"], 0);
    assert_eq!(after["counts"]["byStatus"]["review"], 0);
    get(ACME, &doc_path(id), &t)
        .await
        .problem(404, "ARCONTE_DOCUMENT_NOT_FOUND", None);
    patch(ACME, &doc_path(id), &t, json!({"cae": "1"}))
        .await
        .problem(404, "ARCONTE_DOCUMENT_NOT_FOUND", None);
    raw(Method::DELETE, ACME, &doc_path(id), Some(&t), None)
        .await
        .problem(404, "ARCONTE_DOCUMENT_NOT_FOUND", None);
    let kept: bool =
        sqlx::query_scalar("SELECT deleted_at IS NOT NULL FROM arconte_documents WHERE id = $1")
            .bind(id)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert!(kept);
}

/// S2: `days=all` lists and counts documents of any age; the default period does not change.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_unlimited_period_reaches_documents_older_than_a_year() {
    let t = admin(ACME).await;
    let token = token("Antiguo");
    let mut ancient = Seed::new("approved").supplier(&format!("{token} uno"));
    ancient.age_days = 800;
    let (ancient, _) = insert_doc(ACME, &ancient).await;
    let (recent, _) =
        insert_doc(ACME, &Seed::new("review").supplier(&format!("{token} dos"))).await;

    let url = |extra: &str| format!("{API}/documents?q={token}{extra}");
    for period in ["", "&days=365"] {
        let list = get(ACME, &url(period), &t).await.ok(200);
        assert_eq!(codes(&list), [recent.to_string()], "{period}");
        assert_eq!(list["total"], 1);
    }
    let all = get(ACME, &url("&days=all"), &t).await.ok(200);
    assert_eq!(all["days"], 0);
    assert_eq!(all["total"], 2);
    let ids = codes(&all);
    assert!(ids.contains(&ancient.to_string()) && ids.contains(&recent.to_string()));
    assert_eq!(all["counts"]["byStatus"]["approved"], 1);
    assert_eq!(all["counts"]["byStatus"]["review"], 1);
    assert_eq!(all["counts"]["bySource"]["upload"], 2);
    get(ACME, &url("&days=366"), &t)
        .await
        .problem(400, "VALIDATION_ERROR", None);
}
