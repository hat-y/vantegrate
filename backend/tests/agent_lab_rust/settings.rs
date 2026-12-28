//! Laboratorio → Ajustes (L2): `GET`/`PUT /api/v1/admin/lab/settings`.

use super::*;

const SETTINGS: &str = "/api/v1/admin/lab/settings";

fn settings(cap: i64, warn: i64, credential: Value) -> Value {
    json!({ "monthlyCapCents": cap, "warnAtPercent": warn, "credential": credential,
        "maxTestCents": 500, "marginPoints": 10 })
}

impl Tenant {
    async fn save(&self, token: &str, body: Value) -> Res {
        self.call(Method::PUT, SETTINGS, Some(token), Some(body))
            .await
    }

    async fn credential(&self, by: Uuid, provider: &str, label: &str, auth: &str) {
        sqlx::query(
            "INSERT INTO external_credentials \
             (tenant_id, provider, label, auth_type, header_name, ciphertext, nonce, key_id, last4, \
              validated_at, created_by, updated_by) \
             VALUES ($1, $2, $3, $4, CASE WHEN $4 = 'header' THEN 'X-Key' END, \
                     decode(repeat('00', 32), 'hex'), decode(repeat('00', 12), 'hex'), 'k1', 'abcd', now(), $5, $5)",
        )
        .bind(self.id)
        .bind(provider)
        .bind(label)
        .bind(auth)
        .bind(by)
        .execute(&self.pool)
        .await
        .unwrap();
    }

    async fn audits(&self) -> Vec<(Option<Value>, Option<Value>)> {
        sqlx::query_as(
            "SELECT before, after FROM setup_audit_trail \
             WHERE tenant_id = $1 AND section = 'laboratory' ORDER BY created_at, id",
        )
        .bind(self.id)
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }
}

/// The defaults with one of the two limits of a test changed.
fn with(key: &str, value: i64) -> Value {
    let mut body = settings(1, 80, Value::Null);
    body[key] = json!(value);
    body
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_settings_need_the_grant_of_the_laboratory() {
    let t = Tenant::new(&["arconte"]).await;
    let (_, admin) = t.manager(&["vantios-usage"]).await;
    t.get(&admin, SETTINGS).await.refused(403, "FORBIDDEN");
    t.save(&admin, settings(1, 80, Value::Null))
        .await
        .refused(403, "FORBIDDEN");
    let stored: i64 = sqlx::query_scalar("SELECT count(*) FROM lab_settings WHERE tenant_id = $1")
        .bind(t.id)
        .fetch_one(&t.pool)
        .await
        .unwrap();
    assert_eq!(stored, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn they_start_at_forty_dollars_and_keep_what_is_saved_in_that_company() {
    let (t, other) = (Tenant::new(&[]).await, Tenant::new(&[]).await);
    let (_, token) = t.user(&[LAB, SET]).await;
    let (_, theirs) = other.user(&[LAB, SET]).await;
    let first = json!({
        "settings": settings(4000, 80, Value::Null),
        "credentials": [],
        "costMicroUsd": 0,
        "unknownCostUses": 0,
    });
    assert_eq!(t.get(&token, SETTINGS).await.ok(), &first);

    let mine = settings(0, 50, Value::Null);
    assert_eq!(t.save(&token, mine.clone()).await.ok(), &mine);
    assert_eq!(t.get(&token, SETTINGS).await.ok()["settings"], mine);
    assert_eq!(other.get(&theirs, SETTINGS).await.ok(), &first);

    // Audited once: saving the same again changes nothing.
    t.save(&token, mine.clone()).await.ok();
    assert_eq!(
        t.audits().await,
        [(Some(settings(4000, 80, Value::Null)), Some(mine.clone()))]
    );
    // The most a test may cost and the quality risked (S32), at their bounds.
    for (cents, points) in [(10, 1), (100_000, 20)] {
        let mut bounds = mine.clone();
        bounds["maxTestCents"] = json!(cents);
        bounds["marginPoints"] = json!(points);
        assert_eq!(t.save(&token, bounds.clone()).await.ok(), &bounds);
        assert_eq!(t.get(&token, SETTINGS).await.ok()["settings"], bounds);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_bad_value_is_refused_at_its_field_and_nothing_is_saved() {
    let t = Tenant::new(&[]).await;
    let (_, token) = t.user(&[LAB, SET]).await;
    for (body, pointer) in [
        (settings(-1, 80, Value::Null), "/monthlyCapCents"),
        (settings(1_000_001, 80, Value::Null), "/monthlyCapCents"),
        (settings(1, 0, Value::Null), "/warnAtPercent"),
        (settings(1, 101, Value::Null), "/warnAtPercent"),
        (settings(1, 80, json!("nobody")), "/credential"),
        (with("maxTestCents", 9), "/maxTestCents"),
        (with("maxTestCents", 100_001), "/maxTestCents"),
        (with("marginPoints", 0), "/marginPoints"),
        (with("marginPoints", 21), "/marginPoints"),
    ] {
        let res = t.save(&token, body.clone()).await;
        res.refused(400, "VALIDATION_ERROR");
        assert_eq!(res.body["errors"][0]["pointer"], pointer, "{body}");
    }
    // Left out, it would silently go back to the company's key.
    let res = t
        .save(&token, json!({ "monthlyCapCents": 1, "warnAtPercent": 80 }))
        .await;
    assert_eq!(res.status.as_u16(), 400, "{}", res.body);
    assert!(t.audits().await.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_key_is_one_of_the_external_credentials_and_never_changes_by_itself() {
    let t = Tenant::new(&[]).await;
    let (by, token) = t.user(&[LAB, SET]).await;
    t.credential(by, "openrouter-lab", "OpenRouter pruebas", "bearer")
        .await;
    t.credential(by, "openrouter", "OpenRouter", "bearer").await;
    // The key of any other service must never reach OpenRouter, whatever its type.
    let others = [
        ("erp", "header"),
        ("n8n", "bearer"),
        ("meta_cloud_access_token", "bearer"),
        ("openrouterish", "bearer"),
        ("openrouter-basic", "header"),
    ];
    for (provider, auth) in others {
        t.credential(by, provider, provider, auth).await;
    }
    // The company's own OpenRouter key is «the same the company uses».
    assert_eq!(
        t.get(&token, SETTINGS).await.ok()["credentials"],
        json!([{ "provider": "openrouter-lab", "label": "OpenRouter pruebas" }])
    );
    for no in others.map(|o| o.0).into_iter().chain(["openrouter"]) {
        t.save(&token, settings(1, 80, json!(no)))
            .await
            .refused(400, "VALIDATION_ERROR");
    }
    let mine = settings(4000, 80, json!("openrouter-lab"));
    t.save(&token, mine.clone()).await.ok();

    sqlx::query("DELETE FROM external_credentials WHERE tenant_id = $1")
        .bind(t.id)
        .execute(&t.pool)
        .await
        .unwrap();
    let after = t.get(&token, SETTINGS).await;
    assert_eq!(after.ok()["settings"], mine, "still the one chosen");
    assert_eq!(after.ok()["credentials"], json!([]));
    t.save(&token, settings(1, 80, json!("openrouter-lab")))
        .await
        .refused(400, "VALIDATION_ERROR");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn it_shows_only_what_the_tests_of_this_month_cost() {
    let t = Tenant::new(&["arconte"]).await;
    let (user, token) = t.user(&[LAB, "vantios-usage"]).await;
    for (source, cost, known, ago) in [
        ("lab_test", 1_500_000_i64, true, "0 days"),
        ("lab_test", 250_000, true, "0 days"),
        ("lab_test", 0, false, "0 days"),
        ("lab_test", 9_000_000, true, "40 days"),
        ("arconte_read", 700_000, true, "0 days"),
    ] {
        sqlx::query(
            "INSERT INTO ai_usage_ledger (id, tenant_id, user_id, source, model, cost_micro_usd, \
             cost_known, spend_app, created_at) \
             VALUES ($1, $2, $3, $4, 'm', $5, $6, 'arconte', now() - $7::interval)",
        )
        .bind(Uuid::now_v7())
        .bind(t.id)
        .bind(user)
        .bind(source)
        .bind(cost)
        .bind(known)
        .bind(ago)
        .execute(&t.pool)
        .await
        .unwrap();
    }
    let page = t.get(&token, SETTINGS).await;
    assert_eq!(page.ok()["costMicroUsd"], 1_750_000);
    assert_eq!(page.ok()["unknownCostUses"], 1);
    let company = t.get(&token, "/api/v1/admin/ai-usage").await;
    assert_eq!(company.ok()["companyCostMicroUsd"], 700_000);
}
