//! Laboratorio → Probar (L3): `POST /api/v1/admin/lab/arconte/read` reads a document like Arconte
//! does, with any model, and leaves nothing in Arconte. The Laboratory's cap and key apply.

use super::*;

const READ: &str = "/api/v1/admin/lab/arconte/read";
const SETTINGS: &str = "/api/v1/admin/lab/settings";
const LAB: &str = "tool.agent-lab:execute";
const RUN: &str = "tool.agent-lab-run:execute";
const SET: &str = "tool.agent-lab-settings:execute";
const LAB_KEY: &str = "sk-or-v1-laboratory-key-for-tests-0001";

fn body(file: &[u8], model: &str, compare: bool) -> Value {
    let base64 = base64::engine::general_purpose::STANDARD.encode(file);
    json!({ "base64": base64, "mime": "application/pdf", "model": model, "compare": compare })
}

async fn read(t: &str, body: Value) -> Raw {
    raw(Method::POST, ACME, READ, Some(t), Some(body)).await
}

async fn count(sql_text: &str) -> i64 {
    sqlx::query_scalar(sql_text)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// A model of the list that answers like `behavior`. Which one depends on the catalogue the server
/// has loaded, so no test names it.
async fn listed(t: &str, behavior: &str) -> String {
    let list = get(ACME, "/api/v1/admin/lab/models", t).await.ok(200);
    let id = list["models"][0]["id"].as_str().unwrap().to_string();
    stub::behaves(&id, behavior);
    id
}

/// Everything a reading of Arconte writes, for every company.
async fn arconte_rows() -> Vec<i64> {
    let mut out = Vec::new();
    for table in [
        "arconte_documents",
        "arconte_document_lines",
        "arconte_readings",
        "arconte_runs",
        "arconte_run_results",
        "stored_objects",
        "jobs",
    ] {
        out.push(count(&format!("SELECT count(*) FROM {table}")).await);
    }
    out
}

/// `(model, app, cost, cost known)` of the tests of acme, oldest first.
async fn lab_rows() -> Vec<(String, String, i64, bool)> {
    sqlx::query_as(
        "SELECT model, spend_app, cost_micro_usd, cost_known FROM ai_usage_ledger \
         WHERE source = 'lab_test' AND tenant_id = (SELECT id FROM tenants WHERE slug = 'acme') \
         ORDER BY created_at, id",
    )
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

async fn save(t: &str, cap: i64, credential: Value) {
    let body = json!({ "monthlyCapCents": cap, "warnAtPercent": 80, "credential": credential,
        "maxTestCents": 500, "marginPoints": 10 });
    raw(Method::PUT, ACME, SETTINGS, Some(t), Some(body))
        .await
        .ok(200);
}

/// A clean laboratory in acme: `read/good` in use, no tests, default settings, no key of its own.
async fn start() -> String {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    for table in ["lab_settings", "external_credentials"] {
        sqlx::query(&format!(
            "DELETE FROM {table} WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme')"
        ))
        .execute(&sql().await)
        .await
        .unwrap();
    }
    sqlx::query("DELETE FROM ai_usage_ledger WHERE source = 'lab_test'")
        .execute(&sql().await)
        .await
        .unwrap();
    user_with(ACME, &[LAB, RUN, SET]).await
}

fn value<'a>(result: &'a Value, field: &str) -> &'a Value {
    result["fields"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["field"] == field)
        .map_or(&Value::Null, |f| &f["value"])
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_document_is_read_by_both_models_and_arconte_keeps_nothing() {
    let t = start().await;
    let tried = listed(&t, "read/badtotal").await;
    let file = pdf(&token("lab-"));
    let before = arconte_rows().await;
    let out = read(&t, body(&file, &tried, true)).await.ok(200);
    assert_eq!(arconte_rows().await, before);

    let results = out["results"].as_array().unwrap();
    let who: Vec<_> = results
        .iter()
        .map(|r| (r["inUse"].clone(), r["model"].clone()))
        .collect();
    assert_eq!(
        who,
        [
            (json!(true), json!("read/good")),
            (json!(false), json!(tried))
        ]
    );
    let totals: Vec<_> = results.iter().map(|r| value(r, "totalAmount")).collect();
    assert_eq!(totals, ["1210.00", "1300.00"]);
    for r in results {
        assert_eq!(value(r, "documentType"), "Factura");
        assert_eq!(value(r, "dueDate"), &Value::Null, "not given by the model");
        assert_eq!(r["lines"].as_array().unwrap().len(), 2);
        assert_eq!(r["costMicroUsd"], 1000);
        assert_eq!(r["provider"], "Stub Provider");
        assert!(r["latencyMs"].as_i64().unwrap() >= 0);
        assert_eq!(r.get("error").unwrap_or(&Value::Null), &Value::Null);
    }
    assert_eq!(
        lab_rows().await,
        [
            ("read/good".into(), "arconte".into(), 1000, true),
            (tried.clone(), "arconte".into(), 1000, true)
        ]
    );
    // The model is asked exactly what a document of Arconte is asked.
    let (_, _, uploaded) = upload_one(&token("same-prompt-")).await;
    let asked = |file: &[u8]| stub::requests_for(file)[0].clone();
    for _ in 0..100 {
        if !stub::requests_for(&uploaded).is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(asked(&file)["prompt"], asked(&uploaded)["prompt"]);
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn one_model_is_asked_when_there_is_nothing_to_compare() {
    let t = start().await;
    let tried = listed(&t, "read/low").await;
    let file = pdf(&token("alone-"));
    for (model, compare, in_use) in [(tried.as_str(), false, false), ("read/good", true, true)] {
        let out = read(&t, body(&file, model, compare)).await.ok(200);
        let results = out["results"].as_array().unwrap();
        assert_eq!(results.len(), 1, "{out}");
        assert_eq!(results[0]["model"], model);
        assert_eq!(results[0]["inUse"], in_use);
    }
    assert_eq!(lab_rows().await.len(), 2);
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_model_that_fails_says_so_and_does_not_spoil_the_other() {
    let t = start().await;
    let tried_model = listed(&t, "fail/500").await;
    let file = pdf(&token("fails-"));
    let out = read(&t, body(&file, &tried_model, true)).await.ok(200);
    let (used, tried) = (&out["results"][0], &out["results"][1]);
    assert_eq!(value(used, "totalAmount"), "1210.00");
    assert_eq!(tried["fields"], json!([]));
    assert!(!tried["error"].as_str().unwrap().is_empty());
    assert!(!out.to_string().contains(stub::PROVIDER_TEXT));
    assert_eq!(lab_rows().await.len(), 1, "a refusal is not billed");

    // An answer that is not a reading was worked on: it is billed.
    stub::behaves(&tried_model, "fail/nodoc");
    let out = read(&t, body(&file, &tried_model, false)).await.ok(200);
    assert!(out["results"][0]["error"].is_string(), "{out}");
    assert_eq!(out["results"][0]["costMicroUsd"], 1000);
    assert_eq!(lab_rows().await.len(), 2);
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn at_the_cap_nothing_is_asked_and_the_company_goes_on() {
    let t = start().await;
    let model = listed(&t, "read/low").await;
    let file = pdf(&token("cap-"));
    // Two readings of US$ 0,001 do not reach one cent; a third would not be the last.
    save(&t, 1, Value::Null).await;
    read(&t, body(&file, &model, false)).await.ok(200);
    sqlx::query("UPDATE ai_usage_ledger SET cost_micro_usd = 10000 WHERE source = 'lab_test'")
        .execute(&sql().await)
        .await
        .unwrap();
    let asked = stub::requests_for(&file).len();
    let refused = read(&t, body(&file, &model, false)).await;
    let retry: u64 = refused.header("retry-after").parse().unwrap();
    assert!(retry > 0);
    refused.problem(429, "LAB_CAP_REACHED");
    save(&t, 0, Value::Null).await;
    sqlx::query("DELETE FROM ai_usage_ledger WHERE source = 'lab_test'")
        .execute(&sql().await)
        .await
        .unwrap();
    read(&t, body(&file, &model, false))
        .await
        .problem(429, "LAB_CAP_REACHED");
    assert_eq!(stub::requests_for(&file).len(), asked);

    let (admin_t, id, _) = upload_one(&token("goes-on-")).await;
    let doc = wait_read(ACME, &admin_t, &id).await;
    assert_eq!(doc["model"], "read/good", "{doc}");
    start().await;
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_key_of_the_settings_pays_and_no_other_takes_its_place() {
    let t = start().await;
    let model = listed(&t, "read/low").await;
    let admin_t = admin(ACME).await;
    let paid = |file: &[u8]| {
        stub::requests_for(file)
            .iter()
            .map(|r| r["authorization"].as_str().unwrap().to_string())
            .collect::<Vec<_>>()
    };
    let first = pdf(&token("company-key-"));
    read(&t, body(&first, &model, false)).await.ok(200);
    assert_eq!(paid(&first), [format!("Bearer {PLATFORM_KEY}")]);

    let path = "/api/v1/admin/external-credentials/openrouter-lab";
    let key = json!({ "secret": LAB_KEY, "label": "OpenRouter pruebas" });
    raw(Method::PUT, ACME, path, Some(&admin_t), Some(key))
        .await
        .ok(200);
    save(&t, 4000, json!("openrouter-lab")).await;
    let second = pdf(&token("lab-key-"));
    let out = read(&t, body(&second, &model, true)).await;
    assert!(!out.ok(200).to_string().contains(LAB_KEY));
    assert_eq!(paid(&second), vec![format!("Bearer {LAB_KEY}"); 2]);
    // Arconte itself still pays with the company's.
    let (_, id, uploaded) = upload_one(&token("arconte-key-")).await;
    wait_read(ACME, &admin_t, &id).await;
    assert_eq!(paid(&uploaded), [format!("Bearer {PLATFORM_KEY}")]);

    raw(Method::DELETE, ACME, path, Some(&admin_t), None)
        .await
        .ok(200);
    let third = pdf(&token("gone-key-"));
    read(&t, body(&third, &model, false))
        .await
        .problem(409, "LAB_KEY_UNAVAILABLE");
    assert!(paid(&third).is_empty(), "nobody paid");
    start().await;
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn what_was_spent_is_kept_when_the_person_leaves() {
    let t = start().await;
    let model = listed(&t, "slow/leaves").await;
    let file = pdf(&token("leaves-"));
    let left = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        read(&t, body(&file, &model, false)),
    )
    .await;
    assert!(left.is_err(), "the page was closed before the answer");
    for _ in 0..40 {
        if !lab_rows().await.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    assert_eq!(
        lab_rows().await,
        [(model, "arconte".to_string(), 1000, true)]
    );
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn it_needs_the_grant_the_licence_and_a_readable_document() {
    let t = start().await;
    let file = pdf(&token("refused-"));
    let grants = [
        "setup:manage",
        "app.arconte:visible",
        "arconte_documents:edit",
    ];
    let without = user_with(ACME, &grants).await;
    read(&without, body(&file, "read/good", false))
        .await
        .problem(403, "FORBIDDEN");
    let models = "/api/v1/admin/lab/models";
    get(ACME, models, &without).await.problem(403, "FORBIDDEN");
    let offered = get(ACME, models, &t).await.ok(200);
    assert!(!offered["models"].as_array().unwrap().is_empty());

    for (change, pointer) in [
        (json!({ "base64": "" }), "/base64"),
        (json!({ "base64": "%%%" }), "/base64"),
        (json!({ "base64": "aG9sYQ==" }), "/base64"),
        (json!({ "model": " " }), "/model"),
        (json!({ "model": "x".repeat(201) }), "/model"),
        (json!({ "model": "a\u{0}b" }), "/model"),
    ] {
        let mut wrong = body(&file, "read/good", false);
        for (k, v) in change.as_object().unwrap() {
            wrong[k] = v.clone();
        }
        let problem = read(&t, wrong).await.problem(400, "VALIDATION_ERROR");
        assert_eq!(problem["errors"][0]["pointer"], pointer, "{change}");
    }
    assert!(stub::requests_for(&file).is_empty());

    let licensed = count(
        "SELECT count(*) FROM tenant_modules m JOIN tenants t ON t.id = m.tenant_id \
         WHERE t.slug = 'globex' AND m.module_key = 'arconte'",
    )
    .await;
    credentials::globex_licence(false).await;
    let unlicensed = user_with(GLOBEX, &[LAB, RUN]).await;
    let sent = Some(body(&file, "read/good", false));
    let refused = raw(Method::POST, GLOBEX, READ, Some(&unlicensed), sent).await;
    if licensed == 1 {
        credentials::globex_licence(true).await;
    }
    refused.problem(403, "MODULE_NOT_LICENSED");
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_file_of_the_size_the_page_takes_is_read() {
    let t = start().await;
    let mut file = pdf(&token("big-"));
    file.resize(4 * 1024 * 1024, b' ');
    read(&t, body(&file, "read/good", false)).await.ok(200);
    reset_settings().await;
}

/// The provider may charge a call this server gave up on: it counts, with a cost nobody knows.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_call_without_a_usable_answer_is_stored_with_an_unknown_cost() {
    let t = start().await;
    configure(&["read/good"], "ctrl/agree", json!({ "timeoutSec": 10 })).await;
    let mut stored = Vec::new();
    for behavior in ["slow/late", "fail/garbage"] {
        let model = listed(&t, behavior).await;
        let file = pdf(&token("late-"));
        let out = read(&t, body(&file, &model, false)).await.ok(200);
        assert!(out["results"][0]["error"].is_string(), "{out}");
        assert_eq!(out["results"][0]["costMicroUsd"], Value::Null);
        stored.push((model, "arconte".to_string(), 0, false));
    }
    assert_eq!(lab_rows().await, stored);
    reset_settings().await;
}

/// Without this, tests sent together would all pass the cap before any of them is stored.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_company_tries_one_document_at_a_time() {
    let t = start().await;
    let slow = listed(&t, "slow/first").await;
    let (first, second) = (pdf(&token("first-")), pdf(&token("second-")));
    let running = tokio::spawn({
        let (t, sent) = (t.clone(), body(&first, &slow, false));
        async move { read(&t, sent).await }
    });
    for _ in 0..50 {
        if !stub::requests_for(&first).is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    read(&t, body(&second, "read/good", false))
        .await
        .problem(409, "LAB_BUSY");
    assert!(stub::requests_for(&second).is_empty());
    running.await.unwrap().ok(200);
    read(&t, body(&second, "read/good", false)).await.ok(200);
    reset_settings().await;
}
