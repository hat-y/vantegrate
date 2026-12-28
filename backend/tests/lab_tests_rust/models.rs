//! Several models in one test, which cases it reads, what it would cost, and what goes wrong on
//! the way (S35-S42).

use reqwest::Method;
use serde_json::{Value, json};

use super::stub;
use super::support::*;

fn verdicts(of: &Value) -> Vec<(String, String, String)> {
    of.as_array()
        .unwrap()
        .iter()
        .map(|m| {
            let text = |k: &str| m[k].as_str().unwrap_or_default().to_string();
            (text("model"), text("verdict"), text("reason"))
        })
        .collect()
}

fn said(model: &str, verdict: &str, reason: &str) -> (String, String, String) {
    (model.into(), verdict.into(), reason.into())
}

fn trials_by<'a>(detail: &'a Value, model: &str, tried: bool) -> Vec<&'a Value> {
    detail["trials"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| t["model"] == model && t["tried"] == tried)
        .collect()
}

/// S36: three models read each case three times each, and the one in use three times in all.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn three_models_share_the_readings_of_the_one_in_use() {
    let company = Company::new().await;
    let cases = [company.case(101).await, company.case(102).await];
    company.reserve(&[&cases[0], &cases[1]]).await;
    let models = company
        .models(&["read/good", "read/good", "read/good"])
        .await;
    let body = json!({ "models": models, "group": "reserved", "maxCostCents": 500 });
    let created = company.post(TESTS, body).await;
    let created = created.ok(201);
    assert_eq!(created["readingsTotal"], 24);
    assert_eq!(created["triedModel"], models[0].as_str());
    assert_eq!(created["usedModel"], "read/good");
    assert_eq!(
        (&created["casesFrom"], &created["group"]),
        (&json!("group"), &json!("reserved"))
    );
    assert_eq!(
        verdicts(&created["models"]),
        models.iter().map(|m| said(m, "", "")).collect::<Vec<_>>()
    );
    let id = created["id"].as_str().unwrap();
    let done = company.ended(id).await;

    for case in &cases {
        assert_eq!(calls(case, "read/good"), 3);
        for model in &models {
            assert_eq!(calls(case, model), 3, "{model}");
        }
    }
    assert_eq!(company.ledger().await.len(), 24);
    assert_eq!(done["summary"]["readingsDone"], 24);
    let results = done["results"].as_array().unwrap();
    assert_eq!(results.len(), 3);
    for result in results {
        assert_eq!(
            (&result["verdict"], &result["reason"], &result["comparable"]),
            (&json!("undecided"), &json!("few-invoices"), &json!(2))
        );
        assert_eq!(result["used"]["model"], "read/good");
        assert_eq!(
            (&result["used"]["readings"], &result["tried"]["readings"]),
            (&json!(6), &json!(6))
        );
        assert_eq!(result["tried"]["model"], result["model"]);
    }
    // The fields of a web that knows one model speak of the first.
    assert_eq!(done["tried"]["model"], models[0].as_str());
    assert_eq!(done["used"], results[0]["used"]);

    let detail = company.trials_of(id, &cases[0]).await;
    assert_eq!(detail["trials"].as_array().unwrap().len(), 12);
    assert_eq!(trials_by(&detail, "read/good", false).len(), 3);
    for model in &models {
        assert_eq!(trials_by(&detail, model, true).len(), 3, "{model}");
    }
    assert_eq!(detail["summary"]["models"].as_array().unwrap().len(), 3);
}

/// S36, S28: the one in use reads a case ten more times once, however many models are suspected
/// there, and a model that is not suspected reads no more.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn the_confirmations_of_the_one_in_use_are_shared() {
    let company = Company::new().await;
    let case = company.case(103).await;
    company.reserve(&[&case]).await;
    let models = company
        .models(&["read/badtotal", "read/good", "read/badtotal"])
        .await;
    let id = company.start_many(&models).await;
    let done = company.ended(&id).await;

    assert_eq!(calls(&case, "read/good"), 13);
    assert_eq!(calls(&case, &models[0]), 13);
    assert_eq!(calls(&case, &models[1]), 3);
    assert_eq!(calls(&case, &models[2]), 13);
    assert_eq!(done["summary"]["readingsTotal"], 42);
    assert_eq!(company.ledger().await.len(), 42);
    // The one that passes the invoice comes first.
    assert_eq!(
        verdicts(&done["results"]),
        [
            said(&models[1], "undecided", "few-invoices"),
            said(&models[0], "worse", "serious-failure"),
            said(&models[2], "worse", "serious-failure"),
        ]
    );
    let suspected: Vec<&Value> = done["cases"][0]["models"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| &m["seriousConfirmed"])
        .collect();
    assert_eq!(suspected, [&Value::Null, &json!(true), &json!(true)]);
    assert_eq!(done["cases"][0]["seriousConfirmed"], true);
}

/// S37, S38: each model has its own result against the one in use, and the better ones come first.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn one_model_is_better_and_another_worse_in_the_same_test() {
    let company = Company::new().await;
    let mut cases = Vec::new();
    for i in 0..30 {
        // In eight the paper says 1300: the one in use reads 1210 and gets them wrong.
        let case = if i < 8 {
            let change = [("totalAmount", "1300")];
            company.case_of(200 + i, false, &change, "total=1300").await
        } else {
            company.case(200 + i).await
        };
        cases.push(case);
    }
    company.reserve(&cases.iter().collect::<Vec<_>>()).await;
    let models = company.models(&["read/minor", "read/marked"]).await;
    let id = company.start_many(&models).await;
    let done = company.ended(&id).await;

    for case in &cases {
        for model in ["read/good", &models[0], &models[1]] {
            assert_eq!(calls(case, model), 3, "{model}");
        }
    }
    // The second asked is the better one.
    let expected = [
        said(&models[1], "better", "wins-more"),
        said(&models[0], "worse", "loses-more"),
    ];
    assert_eq!(verdicts(&done["results"]), expected);
    assert_eq!(verdicts(&done["summary"]["models"]), expected);
    let (better, worse) = (&done["results"][0], &done["results"][1]);
    assert_eq!((&better["won"], &better["lost"]), (&json!(8), &json!(0)));
    assert_eq!((&worse["won"], &worse["lost"]), (&json!(0), &json!(22)));
    // The row of the test keeps the first model asked.
    let summary = &done["summary"];
    assert_eq!(
        (&summary["triedModel"], &summary["verdict"]),
        (&json!(models[0]), &json!("worse"))
    );
    assert_eq!(done["lost"], 22);
    assert_eq!(done["cases"].as_array().unwrap().len(), 30);
    assert_eq!(done["cases"][0]["models"][0]["model"], models[1].as_str());
}

/// S39: the cases picked by hand are never a recommendation, and a confirmed serious failure is
/// still said. Unknown and deleted ids are not counted.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn picked_cases_recommend_nothing_and_still_say_a_serious_failure() {
    let company = Company::new().await;
    // One in each group.
    let (kept, other, gone) = (
        company.case(104).await,
        company.case(105).await,
        company.case(106).await,
    );
    company.reserve(&[&kept]).await;
    company
        .post(&format!("{CASES}/delete"), json!({ "ids": [gone.id] }))
        .await
        .ok(200);
    let models = company.models(&["read/badtotal", "read/good"]).await;
    let unknown = uuid::Uuid::now_v7().to_string();
    let ids = [&kept.id, &other.id, &gone.id, &unknown, &"nonsense".into()];
    let body = json!({ "models": models, "caseIds": ids, "maxCostCents": 500 });
    let created = company.post(TESTS, body).await;
    let created = created.ok(201);
    assert_eq!(
        (&created["cases"], &created["casesFrom"], &created["group"]),
        (&json!(2), &json!("chosen"), &Value::Null)
    );
    let done = company.ended(created["id"].as_str().unwrap()).await;
    assert_eq!(
        verdicts(&done["results"]),
        [
            said(&models[1], "undecided", "picked-cases"),
            said(&models[0], "worse", "serious-failure"),
        ]
    );
    assert_eq!(stub::requests_for(&gone.file).len(), 0);

    let none = json!({ "models": models, "caseIds": [gone.id, unknown], "maxCostCents": 500 });
    company.post(TESTS, none).await.refused(409, "LAB_NO_CASES");
    let many: Vec<String> = (0..501).map(|_| unknown.clone()).collect();
    for (body, pointer) in [
        (json!({ "models": models, "caseIds": many }), "/caseIds"),
        (json!({ "models": models }), "/group"),
        (
            json!({ "models": models, "group": "reserved", "caseIds": [kept.id] }),
            "/group",
        ),
        (json!({ "models": [], "group": "reserved" }), "/models"),
        (
            json!({ "models": [models[0], models[0]], "group": "reserved" }),
            "/models",
        ),
        (
            json!({ "models": ["a", "b", "c", "d"], "group": "reserved" }),
            "/models",
        ),
    ] {
        let mut body = body;
        body["maxCostCents"] = json!(500);
        let out = company.post(TESTS, body).await;
        let problem = out.refused(422, "VALIDATION_ERROR");
        assert_eq!(problem["errors"][0]["pointer"], pointer, "{problem}");
    }
    let tests = "SELECT count(*) FROM lab_tests WHERE tenant_id = $1";
    assert_eq!(company.count(tests).await, 1);
}

/// S39: the cases that failed something in an ended test, of the ones that still exist.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn the_cases_that_failed_in_a_test_are_read_again() {
    let company = Company::new().await;
    let good = company.case(107).await;
    let bad = company
        .case_with(108, false, &[("documentNumber", "99999")])
        .await;
    let minor = company.case(109).await;
    company.reserve(&[&good, &bad, &minor]).await;
    // Only the model tried fails the third one.
    let tried = company.model("read/minor").await;
    stub::release(false);
    let held = company.model("hold/good").await;
    let first = company.start(&held).await;
    let from = |id: &str| json!({ "models": [tried], "fromTestId": id, "maxCostCents": 500 });
    stub::behaves(&tried, "read/good");
    let running = company.post(TESTS, from(&first)).await;
    running.refused(409, "LAB_TEST_RUNNING");
    let estimate = format!("{TESTS}/estimate");
    let refused = company.post(&estimate, from(&first)).await;
    let problem = refused.refused(422, "VALIDATION_ERROR");
    assert_eq!(problem["errors"][0]["pointer"], "/fromTestId");
    stub::release(true);
    company.ended(&first).await;

    let again = company.post(TESTS, from(&first)).await;
    let again = again.ok(201);
    assert_eq!(
        (&again["casesFrom"], &again["fromTestId"], &again["cases"]),
        (&json!("failed"), &json!(first), &json!(1))
    );
    let done = company.ended(again["id"].as_str().unwrap()).await;
    assert_eq!(done["cases"][0]["id"], bad.id.as_str());
    assert_eq!(
        verdicts(&done["results"]),
        [said(&tried, "undecided", "picked-cases")]
    );

    company
        .post(&format!("{CASES}/delete"), json!({ "ids": [bad.id] }))
        .await
        .ok(200);
    company
        .post(TESTS, from(&first))
        .await
        .refused(409, "LAB_NO_CASES");
    let other = Company::new().await;
    let refused = other.post(&estimate, from(&first)).await;
    let problem = refused.refused(422, "VALIDATION_ERROR");
    assert_eq!(problem["errors"][0]["pointer"], "/fromTestId");
}

/// S40: the readings, the likely cost, where each figure comes from and which limit it passes.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn the_estimate_says_what_it_knows_and_from_where() {
    let company = Company::new().await;
    let cases = [company.case(110).await, company.case(111).await];
    company.reserve(&[&cases[0], &cases[1]]).await;
    let models = company
        .models(&["read/good", "read/good", "read/good"])
        .await;
    let path = format!("{TESTS}/estimate");
    let ask = async |models: &[&str], max: i32| {
        let body = json!({ "models": models, "group": "reserved", "maxCostCents": max });
        company.post(&path, body).await.ok(200).clone()
    };
    let row = |e: &Value, i: usize| {
        let m = &e["models"][i];
        (m["costPerReadingMicroUsd"].clone(), m["source"].clone())
    };
    let none = (Value::Null, Value::Null);

    // Nothing was ever read: nobody knows, not even with the price of the catalogue.
    let first = ask(&[&models[0]], 500).await;
    assert_eq!(
        (&first["cases"], &first["invoices"], &first["readings"]),
        (&json!(2), &json!(2), &json!(12))
    );
    assert_eq!(
        (&first["models"][0]["inUse"], &first["models"][0]["model"]),
        (&json!(true), &json!("read/good"))
    );
    assert_eq!(
        (
            &first["models"][1]["inUse"],
            &first["models"][1]["readings"]
        ),
        (&json!(false), &json!(6))
    );
    assert_eq!(
        (row(&first, 0), row(&first, 1)),
        (none.clone(), none.clone())
    );
    assert_eq!(
        (
            &first["costMicroUsd"],
            &first["overMaximum"],
            &first["overMonth"],
            &first["monthLeftMicroUsd"],
            &first["invoicesForCheaper"]
        ),
        (
            &Value::Null,
            &json!(false),
            &json!(false),
            &json!(40_000_000),
            &json!(30)
        )
    );
    for table in ["lab_tests", "jobs", "lab_trials"] {
        let sql = format!("SELECT count(*) FROM {table} WHERE tenant_id = $1");
        assert_eq!(company.count(&sql).await, 0, "{table}");
    }
    assert!(company.ledger().await.is_empty());

    let id = company.start(&models[0]).await;
    company.ended(&id).await;
    let list = company.get("/api/v1/admin/lab/models").await;
    let price = list.ok(200)["models"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == models[1].as_str())
        .unwrap()
        .clone();
    // 100 tokens in and 50 out, rounded up.
    let priced = (price["inputMicroUsdPerMtok"].as_i64().unwrap() * 100
        + price["outputMicroUsdPerMtok"].as_i64().unwrap() * 50
        + 999_999)
        / 1_000_000;
    let history = (json!(1000), json!("history"));
    let second = ask(&[&models[0], &models[1], &models[2]], 1).await;
    assert_eq!(row(&second, 0), history, "the one in use");
    assert_eq!(row(&second, 1), history);
    assert_eq!(row(&second, 2), (json!(priced), json!("catalog")));
    assert_eq!(second["invoicesForCheaper"], 39);
    assert_eq!(second["readings"], 24);

    // A model in use that no list knows and nobody has tried: no figure, and no total.
    let in_use = async |model: &str| {
        sqlx::query("UPDATE arconte_settings SET reading_models = ARRAY[$2] WHERE tenant_id = $1")
            .bind(company.id)
            .bind(model)
            .execute(&company.pool)
            .await
            .unwrap();
    };
    in_use("nobody/knows-it").await;
    let unknown = ask(&[&models[0]], 1).await;
    assert_eq!((row(&unknown, 0), row(&unknown, 1)), (none, history));
    assert_eq!(
        (&unknown["costMicroUsd"], &unknown["overMaximum"]),
        (&Value::Null, &json!(false))
    );
    in_use("read/good").await;

    let third = ask(&[&models[0], &models[1]], 1).await;
    let cost = 12_000 + 6 * priced;
    assert_eq!(third["costMicroUsd"], cost);
    assert_eq!(third["overMaximum"], cost > 10_000);
    assert_eq!(third["overMaximum"], true);
    assert_eq!(third["overMonth"], false);
    // 12,000 spent of 20,000: the 8,000 left are not enough for 12,000 more.
    let cap = json!({ "monthlyCapCents": 2, "warnAtPercent": 80, "credential": null,
        "maxTestCents": 500, "marginPoints": 10 });
    company
        .call(Method::PUT, SETTINGS, Some(&company.token), Some(cap))
        .await
        .ok(200);
    let fourth = ask(&[&models[0]], 500).await;
    assert_eq!(
        (&fourth["overMonth"], &fourth["monthLeftMicroUsd"]),
        (&json!(true), &json!(20_000 - 12_000))
    );
}

/// S42: a key that stops working ends the test and says so; nothing is retried with it.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_key_the_provider_refuses_ends_the_test() {
    let company = Company::new().await;
    let cases = [company.case(112).await, company.case(113).await];
    company.reserve(&[&cases[0], &cases[1]]).await;
    let tried = company.model("fail/401").await;
    let id = company.start(&tried).await;
    let done = company.ended(&id).await;

    let summary = &done["summary"];
    assert_eq!(
        (&summary["status"], &summary["verdict"], &summary["reason"]),
        (
            &json!("stopped"),
            &json!("undecided"),
            &json!("key-unavailable")
        )
    );
    assert_eq!(summary["readingsDone"], 2);
    assert_eq!(calls(&cases[0], &tried) + calls(&cases[1], &tried), 2);
    assert_eq!(company.ledger().await.len(), 2);
    let spent = "SELECT COALESCE(sum(refusals), 0)::bigint FROM lab_trials WHERE tenant_id = $1";
    assert_eq!(company.count(spent).await, 0);
    let jobs = "SELECT count(*) FROM jobs WHERE tenant_id = $1 AND queue = 'lab.tests' \
                AND state IN ('pending', 'running')";
    company.until(jobs, 0).await;
}

/// S42: the chosen key is removed while the test runs.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_key_removed_in_the_middle_ends_the_test() {
    let company = Company::new().await;
    let cases = [company.case(114).await, company.case(115).await];
    company.reserve(&[&cases[0], &cases[1]]).await;
    stub::release(false);
    let tried = company.model("hold/good").await;
    let id = company.start(&tried).await;
    asked(&cases[0], 4).await;
    // As Ajustes is left when the credential it named is deleted.
    sqlx::query(
        "INSERT INTO lab_settings (tenant_id, monthly_cap_cents, warn_at_percent, credential, \
           updated_by) \
         SELECT $1, 4000, 80, 'openrouter-gone', id FROM users WHERE tenant_id = $1 LIMIT 1",
    )
    .bind(company.id)
    .execute(&company.pool)
    .await
    .unwrap();
    stub::release(true);
    let done = company.ended(&id).await;

    assert_eq!(
        (&done["summary"]["status"], &done["summary"]["reason"]),
        (&json!("stopped"), &json!("key-unavailable"))
    );
    assert_eq!(done["results"][0]["reason"], "key-unavailable");
    assert_eq!(done["summary"]["readingsDone"], 4);
    assert_eq!(stub::requests_for(&cases[1].file).len(), 0);
    assert_eq!(company.ledger().await.len(), 4);
}

/// The files of the company cannot be got while `lost`.
async fn lose_files(company: &Company, lost: bool) {
    sqlx::query(
        "UPDATE stored_objects SET deleted_at = CASE WHEN $2 THEN now() END WHERE tenant_id = $1",
    )
    .bind(company.id)
    .bind(lost)
    .execute(&company.pool)
    .await
    .unwrap();
}

/// S42: while the storage does not give a file, its readings wait without spending their tries,
/// for about five minutes. The time gone by is written into the readings instead of waited.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_cut_of_the_storage_is_waited_out_for_five_minutes() {
    let company = Company::new().await;
    let case = company.case(116).await;
    company.reserve(&[&case]).await;
    lose_files(&company, true).await;
    let id = company.start("read/good").await;
    let waiting = "SELECT count(*) FROM lab_trials WHERE tenant_id = $1 AND state = 'pending' \
                   AND file_since IS NOT NULL AND not_before > now() + interval '1 second'";
    let jobs = "SELECT count(*) FROM jobs WHERE tenant_id = $1 AND queue = 'lab.tests' \
                AND state = 'running'";
    let spent = "SELECT COALESCE(sum(refusals), 0)::bigint FROM lab_trials WHERE tenant_id = $1";
    let since = |ago: &'static str| {
        let sql = format!(
            "UPDATE lab_trials SET file_since = now() - interval '{ago}' WHERE tenant_id = $1"
        );
        let company = &company;
        async move {
            sqlx::query(&sql)
                .bind(company.id)
                .execute(&company.pool)
                .await
                .unwrap();
        }
    };
    company.until(waiting, 6).await;
    // Far past the three tries and the 15 seconds they took before.
    for ago in ["20 seconds", "1 minute", "3 minutes", "4 minutes"] {
        company.until(jobs, 0).await;
        since(ago).await;
        company.due_now().await;
        company.until(waiting, 6).await;
        assert_eq!(company.count(spent).await, 0, "{ago}");
    }
    assert!(stub::requests_for(&case.file).is_empty());
    assert_eq!(company.test(&id).await["summary"]["status"], "running");
    lose_files(&company, false).await;
    company.until(jobs, 0).await;
    company.due_now().await;
    let done = company.ended(&id).await;
    assert_eq!(done["summary"]["status"], "finished");
    // A file got ends the outage: the next one is waited for again.
    let marked = "SELECT count(*) FROM lab_trials WHERE tenant_id = $1 AND file_since IS NOT NULL";
    assert_eq!(company.count(marked).await, 0);
    assert_eq!(calls(&case, "read/good"), 6);
    assert_eq!(done["results"][0]["tried"]["connectionErrors"], 0);
    assert_eq!(company.ledger().await.len(), 6);

    // Past the five minutes its tries are spent.
    lose_files(&company, true).await;
    let id = company.start("read/good").await;
    company.until(waiting, 6).await;
    company.until(jobs, 0).await;
    since("6 minutes").await;
    for _ in 0..3 {
        company.due_now().await;
        let running = company.test(&id).await["summary"]["status"] == "running";
        if !running {
            break;
        }
        for _ in 0..100 {
            let due = "SELECT count(*) FROM lab_trials WHERE tenant_id = $1 \
                       AND state = 'pending' AND not_before <= now()";
            if company.count(due).await == 0 && company.count(jobs).await == 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }
    let done = company.ended(&id).await;
    assert_eq!(done["results"][0]["tried"]["connectionErrors"], 3);
    assert_eq!(done["results"][0]["reason"], "connection-errors");
    assert_eq!(calls(&case, "read/good"), 6, "no model was called again");
    let detail = company.trials_of(&id, &case).await;
    assert_eq!(
        detail["trials"][0]["error"],
        "No se pudo abrir el archivo de esta factura."
    );
}

/// S41: a test stored by the first version, one model and no new column, reads the same; a running
/// one is ended by the engine of this one.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_test_of_the_first_version_reads_the_same() {
    let company = Company::new().await;
    let case = company
        .case_with(117, false, &[("documentNumber", "99999")])
        .await;
    company.reserve(&[&case]).await;
    let tried = company.model("read/good").await;
    let version = |model: &str| {
        json!({ "model": model, "passed": 0, "readings": 3, "connectionErrors": 0,
            "sentToReview": 0, "silentErrors": 3, "silentInvoices": 1,
            "silentUpperPerMille": 1000, "medianCostMicroUsd": 1000, "medianLatencyMs": 5,
            "slowLatencyMs": 9 })
    };
    let fields = json!([{ "field": "documentNumber", "used": 3, "tried": 3, "serious": true,
        "onlyInforms": false }]);
    let tally = json!({ "passed": 0, "read": 3, "failed": ["documentNumber"] });
    let result = json!({ "comparable": 1, "won": 0, "lost": 0, "used": version("read/good"),
        "tried": version(&tried), "fields": fields,
        "cases": [{ "id": case.id, "used": tally, "tried": tally, "seriousConfirmed": false }] });
    let user: uuid::Uuid = sqlx::query_scalar("SELECT id FROM users WHERE tenant_id = $1 LIMIT 1")
        .bind(company.id)
        .fetch_one(&company.pool)
        .await
        .unwrap();
    let settings = json!({ "confidenceThreshold": 80, "features": "{}", "timeoutSec": 60,
        "marginPoints": 10 });
    // The statements of the first version: none of the columns added since.
    let insert = async |status: &str, result: Option<&Value>| {
        let id = uuid::Uuid::now_v7();
        sqlx::query(
            "INSERT INTO lab_tests (id, tenant_id, used_model, tried_model, case_group, \
               max_cost_cents, settings, created_by, status, verdict, reason, result, \
               finished_at) \
             VALUES ($1, $2, 'read/good', $3, 'reserved', 500, $4, $5, $6, \
               CASE WHEN $7::jsonb IS NOT NULL THEN 'undecided' END, \
               CASE WHEN $7::jsonb IS NOT NULL THEN 'few-invoices' END, $7, \
               CASE WHEN $7::jsonb IS NOT NULL THEN now() END)",
        )
        .bind(id)
        .bind(company.id)
        .bind(&tried)
        .bind(&settings)
        .bind(user)
        .bind(status)
        .bind(result)
        .execute(&company.pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO lab_test_cases (tenant_id, test_id, case_id, position, invoice, \
               severe, fields, lines, object_id, file_name, content_type) \
             SELECT tenant_id, $2, id, 1, id::text, severe, fields, lines, object_id, \
               file_name, content_type FROM lab_cases WHERE tenant_id = $1",
        )
        .bind(company.id)
        .bind(id)
        .execute(&company.pool)
        .await
        .unwrap();
        for tried in [false, true] {
            for number in 1..=3 {
                sqlx::query(
                    "INSERT INTO lab_trials (id, tenant_id, test_id, case_id, tried, number) \
                     SELECT $1, $2, $3, id, $4, $5 FROM lab_cases WHERE tenant_id = $2",
                )
                .bind(uuid::Uuid::now_v7())
                .bind(company.id)
                .bind(id)
                .bind(tried)
                .bind(number)
                .execute(&company.pool)
                .await
                .unwrap();
            }
        }
        id.to_string()
    };

    for status in ["finished", "stopped", "cap-reached"] {
        let id = insert(status, Some(&result)).await;
        let detail = company.test(&id).await;
        let summary = &detail["summary"];
        assert_eq!(
            (
                &summary["triedModel"],
                &summary["group"],
                &summary["status"],
                &summary["verdict"],
                &summary["reason"]
            ),
            (
                &json!(tried),
                &json!("reserved"),
                &json!(status),
                &json!("undecided"),
                &json!("few-invoices")
            )
        );
        assert_eq!(
            (&detail["comparable"], &detail["won"], &detail["lost"]),
            (&json!(1), &json!(0), &json!(0))
        );
        assert_eq!(detail["used"], version("read/good"));
        assert_eq!(detail["tried"], version(&tried));
        assert_eq!(detail["fields"], fields);
        let shown = &detail["cases"][0];
        assert_eq!(
            (
                &shown["usedPassed"],
                &shown["triedRead"],
                &shown["triedFailed"],
                &shown["seriousConfirmed"]
            ),
            (
                &json!(0),
                &json!(3),
                &json!(["documentNumber"]),
                &json!(false)
            )
        );
        assert_eq!(
            verdicts(&detail["results"]),
            [said(&tried, "undecided", "few-invoices")]
        );
    }

    let id = insert("running", None).await;
    // Opening it is enough to put it in the queue.
    company.test(&id).await;
    let done = company.ended(&id).await;
    assert_eq!(done["summary"]["status"], "finished");
    assert_eq!((calls(&case, "read/good"), calls(&case, &tried)), (3, 3));
    assert_eq!(
        verdicts(&done["results"]),
        [said(&tried, "undecided", "few-invoices")]
    );
}

/// S42: the wait is of the test, not of each reading: what had not been asked when the storage
/// stopped does not get five more minutes of its own.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn one_outage_is_waited_for_once_by_the_whole_test() {
    let company = Company::new().await;
    let case = company.case(141).await;
    company.reserve(&[&case]).await;
    lose_files(&company, true).await;
    let id = company.start("read/good").await;
    let waiting = "SELECT count(*) FROM lab_trials WHERE tenant_id = $1 AND state = 'pending' \
                   AND file_since IS NOT NULL AND not_before > now() + interval '1 second'";
    let jobs = "SELECT count(*) FROM jobs WHERE tenant_id = $1 AND queue = 'lab.tests' \
                AND state = 'running'";
    company.until(waiting, 6).await;
    company.until(jobs, 0).await;
    // Only one reading saw the outage start, six minutes ago.
    sqlx::query(
        "UPDATE lab_trials SET file_since = CASE WHEN id = (SELECT id FROM lab_trials \
           WHERE tenant_id = $1 ORDER BY id LIMIT 1) THEN now() - interval '6 minutes' END \
         WHERE tenant_id = $1",
    )
    .bind(company.id)
    .execute(&company.pool)
    .await
    .unwrap();
    let refused = "SELECT count(*) FROM lab_trials WHERE tenant_id = $1 AND refusals > 0";
    company.due_now().await;
    company.until(refused, 6).await;
    for _ in 0..2 {
        company.until(jobs, 0).await;
        company.due_now().await;
    }
    let done = company.ended(&id).await;
    assert_eq!(done["summary"]["status"], "finished");
    assert_eq!(done["results"][0]["tried"]["connectionErrors"], 3);
    assert!(stub::requests_for(&case.file).is_empty());
}

/// S42: a file that never comes keeps nothing else from being read, and stopping does not wait
/// for it.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_file_missing_for_ever_holds_up_no_other() {
    let company = Company::new().await;
    let cases = [company.case(118).await, company.case(119).await];
    company.reserve(&[&cases[0], &cases[1]]).await;
    sqlx::query(
        "UPDATE stored_objects SET deleted_at = now() \
         WHERE id = (SELECT object_id FROM lab_cases WHERE id = $1::uuid)",
    )
    .bind(&cases[0].id)
    .execute(&company.pool)
    .await
    .unwrap();
    let id = company.start("read/good").await;
    asked(&cases[1], 6).await;
    let read = "SELECT count(*) FROM lab_trials WHERE tenant_id = $1 AND state = 'done'";
    company.until(read, 6).await;
    assert_eq!(company.test(&id).await["summary"]["status"], "running");

    let out = company.post(&format!("{TESTS}/{id}/stop"), json!({})).await;
    out.ok(200);
    let done = company.ended(&id).await;
    assert_eq!(done["summary"]["status"], "stopped");
    assert_eq!(done["summary"]["readingsDone"], 6);
    assert_eq!(done["results"][0]["tried"]["connectionErrors"], 0);
    assert!(stub::requests_for(&cases[0].file).is_empty());
}
