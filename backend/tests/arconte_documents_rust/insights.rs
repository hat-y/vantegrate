//! `GET /api/v1/arconte/insights`: the figures of the period, the period filter, tenant isolation
//! and the gate. The tenants are shared with the other tests, so the figures are compared as the
//! change caused by the seeded documents (before / after), never as absolutes.

use super::*;

fn n(v: &Value, key: &str) -> i64 {
    v[key].as_i64().unwrap_or_else(|| panic!("{key} in {v}"))
}

fn slice_total(v: &Value, list: &str, key: &str) -> i64 {
    v[list]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["key"] == key)
        .unwrap_or_else(|| panic!("{key} in {list}"))["total"]
        .as_i64()
        .unwrap()
}

async fn set_total(id: Uuid, total: &str) {
    sqlx::query("UPDATE arconte_documents SET total_amount = $2::text::numeric WHERE id = $1")
        .bind(id)
        .bind(total)
        .execute(&sql().await)
        .await
        .unwrap();
}

async fn set_ms(id: Uuid, ms: i32) {
    sqlx::query("UPDATE arconte_documents SET processing_ms = $2 WHERE id = $1")
        .bind(id)
        .bind(ms)
        .execute(&sql().await)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_figures_follow_the_seeded_documents_and_the_period() {
    let t = admin(ACME).await;
    let path = format!("{API}/insights?days=30");
    let before = get(ACME, &path, &t).await.ok(200);
    assert_eq!(before["days"], 30);
    assert_eq!(before["granularity"], "day");
    assert_eq!(before["series"].as_array().unwrap().len(), 31);
    assert_eq!(
        before["byStatus"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["key"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [
            "processing",
            "review",
            "validated",
            "approved",
            "exported",
            "error"
        ]
    );
    assert_eq!(
        before["bySource"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["key"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["upload", "whatsapp", "email"]
    );
    let minutes = n(&before, "manualMinutes");

    let supplier = token("Insights ");
    let named = |status: &'static str| Seed::new(status).supplier(&supplier);
    // Approved, never touched: 2 (one by WhatsApp, one exported); approved and touched: 1.
    let (a1, _) = insert_doc(ACME, &named("approved")).await;
    let mut wa = named("exported");
    wa.source = "whatsapp";
    let (a2, _) = insert_doc(ACME, &wa).await;
    let mut touched = named("approved");
    touched.touched = true;
    let (a3, _) = insert_doc(ACME, &touched).await;
    // Waiting: review with alerts and validated; failed: error; processing.
    let mut review = named("review");
    review.alert_count = 2;
    let (r1, _) = insert_doc(ACME, &review).await;
    insert_doc(ACME, &named("validated")).await;
    insert_doc(ACME, &named("error")).await;
    insert_doc(ACME, &named("processing")).await;
    // Outside the 30 days, inside the 60.
    let mut old = named("approved");
    old.age_days = 40;
    insert_doc(ACME, &old).await;
    // The top of the ranking: a huge total, so it is first whatever else the tenant holds.
    set_total(a1, "9999999999999.00").await;
    set_total(a2, "1000.00").await;
    set_total(a3, "500.00").await;
    set_ms(a1, 2000).await;
    set_ms(r1, 4000).await;

    let after = get(ACME, &path, &t).await.ok(200);
    let delta = |key: &str| n(&after, key) - n(&before, key);
    assert_eq!(delta("received"), 7);
    assert_eq!(delta("read"), 5); // approved x2, exported, review, validated
    assert_eq!(delta("untouched"), 2);
    assert_eq!(delta("waiting"), 2);
    assert_eq!(delta("failed"), 1);
    assert_eq!(delta("withAlerts"), 1);
    assert_eq!(after["manualMinutes"], minutes);
    let hours = after["hoursSaved"].as_str().unwrap();
    let expected = (n(&after, "untouched") * minutes * 10 + 30) / 60;
    assert_eq!(hours, format!("{}.{}", expected / 10, expected % 10));
    assert!(after["averageSeconds"].as_str().unwrap().contains('.'));
    for (list, key, more) in [
        ("byStatus", "approved", 2),
        ("byStatus", "exported", 1),
        ("byStatus", "review", 1),
        ("byStatus", "error", 1),
        ("bySource", "whatsapp", 1),
        ("bySource", "upload", 6),
    ] {
        assert_eq!(
            slice_total(&after, list, key) - slice_total(&before, list, key),
            more,
            "{list}.{key}"
        );
    }
    // Series: today's bucket holds at least the 7 new ones.
    let today = after["series"].as_array().unwrap().last().unwrap().clone();
    assert!(today["total"].as_i64().unwrap() >= 7, "{today}");
    // Amounts: ARS, a decimal string, and the supplier leads the ranking with its approved sum.
    assert_eq!(after["amountCurrency"], "ARS");
    assert!(after["amountProcessed"].as_str().unwrap().contains('.'));
    let top = after["topSuppliers"].as_array().unwrap();
    assert!(top.len() <= 6);
    assert_eq!(top[0]["key"], supplier.as_str());
    assert_eq!(top[0]["total"], 3);
    assert_eq!(top[0]["amount"], "10000000001499.00");
    assert_eq!(top[0]["currency"], "ARS");
    // The deleted tail aside, the unused 40-day-old document appears only in a longer period.
    let wide = get(ACME, &format!("{API}/insights?days=60"), &t)
        .await
        .ok(200);
    assert!(n(&wide, "received") > n(&after, "received"));
    assert_eq!(wide["series"].as_array().unwrap().len(), 61);
}

fn series_total(v: &Value, key: &str) -> i64 {
    v["series"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["key"] == key)
        .map_or(0, |s| s["total"].as_i64().unwrap())
}

/// The days are Buenos Aires days: a document created at 02:30 UTC (23:30 the day before in
/// Buenos Aires, UTC-3) counts on the previous day, not on its UTC date.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_series_buckets_by_buenos_aires_day() {
    let t = admin(ACME).await;
    let path = format!("{API}/insights?days=30");
    let before = get(ACME, &path, &t).await.ok(200);
    let utc_day = chrono::Utc::now().date_naive() - chrono::Duration::days(5);
    let ba_day = utc_day - chrono::Duration::days(1);
    let (utc_key, ba_key) = (utc_day.to_string(), ba_day.to_string());
    let (id, _) = insert_doc(ACME, &Seed::new("review")).await;
    sqlx::query("UPDATE arconte_documents SET created_at = $2::timestamptz WHERE id = $1")
        .bind(id)
        .bind(format!("{utc_key} 02:30:00+00"))
        .execute(&sql().await)
        .await
        .unwrap();
    let after = get(ACME, &path, &t).await.ok(200);
    assert_eq!(
        series_total(&after, &ba_key) - series_total(&before, &ba_key),
        1,
        "{ba_key}"
    );
    assert_eq!(
        series_total(&after, &utc_key),
        series_total(&before, &utc_key),
        "{utc_key}"
    );
    assert_eq!(n(&after, "received") - n(&before, "received"), 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_year_is_weekly_and_the_period_is_validated() {
    let t = admin(ACME).await;
    let year = get(ACME, &format!("{API}/insights?days=365"), &t)
        .await
        .ok(200);
    assert_eq!(year["days"], 365);
    assert_eq!(year["granularity"], "week");
    let weeks = year["series"].as_array().unwrap();
    assert!((52..=54).contains(&weeks.len()), "{}", weeks.len());
    for w in weeks {
        let d = chrono::NaiveDate::parse_from_str(w["key"].as_str().unwrap(), "%Y-%m-%d").unwrap();
        assert_eq!(chrono::Datelike::weekday(&d), chrono::Weekday::Mon);
    }
    let default = get(ACME, &format!("{API}/insights"), &t).await.ok(200);
    assert!(default["days"].as_i64().unwrap() >= 30);

    for bad in ["0", "45", "abc", "-30", "366"] {
        let body = get(ACME, &format!("{API}/insights?days={bad}"), &t)
            .await
            .problem(400, "VALIDATION_ERROR", None);
        assert!(body.to_string().contains("/query/days"), "{body}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_figures_never_cross_tenants() {
    let acme = admin(ACME).await;
    let globex = admin(GLOBEX).await;
    let path = format!("{API}/insights?days=30");
    let before = get(GLOBEX, &path, &globex).await.ok(200);
    let supplier = token("Aislado ");
    let (id, _) = insert_doc(ACME, &Seed::new("approved").supplier(&supplier)).await;
    set_total(id, "9999999999999.00").await;
    let theirs = get(GLOBEX, &path, &globex).await.ok(200);
    assert_eq!(theirs["received"], before["received"]);
    assert_eq!(theirs["untouched"], before["untouched"]);
    assert!(
        !theirs["topSuppliers"]
            .to_string()
            .contains(supplier.as_str())
    );
    let ours = get(ACME, &path, &acme).await.ok(200);
    assert!(ours["topSuppliers"].to_string().contains(supplier.as_str()));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn insights_need_the_app_and_the_read_capability() {
    let path = format!("{API}/insights");
    raw(Method::GET, ACME, &path, None, None)
        .await
        .problem(401, "UNAUTHORIZED", None);
    let no_app = user_with(ACME, &["arconte_documents:read"]).await;
    let res = get(ACME, &path, &no_app).await;
    assert_eq!(res.status, 403, "{}", res.text());
    assert!(
        res.json()["detail"]
            .as_str()
            .unwrap()
            .contains("app.arconte:visible")
    );
    let app_only = user_with(ACME, &["app.arconte:visible"]).await;
    let body = get(ACME, &path, &app_only)
        .await
        .problem(403, "FORBIDDEN", None);
    assert!(
        body["detail"]
            .as_str()
            .unwrap()
            .contains("arconte_documents:read")
    );
    // Export-only users cannot read either; read alone opens it (no setup:manage).
    let reader = user_with(ACME, &["app.arconte:visible", "arconte_documents:read"]).await;
    get(ACME, &path, &reader).await.ok(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn purchase_prices_are_the_priced_lines_of_approved_documents() {
    let t = admin(ACME).await;
    let article = token("Corte ");
    let (approved, code) = insert_doc(ACME, &Seed::new("approved")).await;
    insert_line(
        approved,
        1,
        None,
        &article,
        "10",
        Some("kg"),
        "1500.50",
        "15005.00",
    )
    .await;
    let (review, _) = insert_doc(ACME, &Seed::new("review")).await;
    let hidden = token("Oculto ");
    insert_line(review, 1, None, &hidden, "1", None, "10", "10").await;

    let year = get(ACME, &format!("{API}/purchase-prices?days=365"), &t)
        .await
        .ok(200);
    assert_eq!(year["days"], 365);
    let lines = year["lines"].as_array().unwrap();
    let row = lines
        .iter()
        .find(|line| line["description"] == article)
        .unwrap_or_else(|| panic!("{article} missing in {lines:?}"));
    assert_eq!(row["code"], code);
    assert!(
        row["unitPrice"].as_str().unwrap().starts_with("1500.5"),
        "{}",
        row["unitPrice"]
    );
    assert_eq!(row["issueDate"], "2026-06-18");
    assert!(
        !lines.iter().any(|line| line["description"] == hidden),
        "a document in review is not a purchase price"
    );

    let month = get(ACME, &format!("{API}/purchase-prices?days=30"), &t)
        .await
        .ok(200);
    assert!(
        !month["lines"]
            .as_array()
            .unwrap()
            .iter()
            .any(|line| line["description"] == article),
        "the June invoice is outside the last 30 days"
    );
}
