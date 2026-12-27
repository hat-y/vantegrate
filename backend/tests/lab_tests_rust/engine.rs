//! What a test reads, spends and concludes.

use reqwest::Method;
use serde_json::{Value, json};

use super::stub;
use super::support::*;

fn trial_numbers(detail: &Value, tried: bool) -> Vec<(i64, Value)> {
    detail["trials"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| t["tried"] == tried)
        .map(|t| (t["number"].as_i64().unwrap(), t["passed"].clone()))
        .collect()
}

fn readings(detail: &Value) -> (i64, i64) {
    let summary = &detail["summary"];
    (
        summary["readingsDone"].as_i64().unwrap(),
        summary["readingsTotal"].as_i64().unwrap(),
    )
}

/// S22, S23, S31, S8: each version reads each case three times, the money is the Laboratory's.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn both_versions_read_every_case_three_times_and_the_customer_spends_nothing() {
    let company = Company::new().await;
    let manager = company.user(&["setup:manage"]).await;
    let spend = async || {
        let path = "/api/v1/admin/ai-usage";
        let res = company.call(Method::GET, path, Some(&manager), None).await;
        res.ok(200).clone()
    };
    let before = spend().await;
    let (a, b) = (company.case(1).await, company.case(2).await);
    company.reserve(&[&a, &b]).await;
    let tried = company.model("read/good").await;

    let created = company.create(&tried, "reserved", 500).await;
    let created = created.ok(201);
    assert_eq!(created["usedModel"], "read/good");
    assert_eq!(created["triedModel"], tried.as_str());
    assert_eq!(
        (&created["status"], &created["verdict"]),
        (&json!("running"), &Value::Null)
    );
    assert_eq!(
        (
            &created["cases"],
            &created["invoices"],
            &created["readingsTotal"]
        ),
        (&json!(2), &json!(2), &json!(12))
    );
    let id = created["id"].as_str().unwrap();
    let done = company.ended(id).await;

    for case in [&a, &b] {
        assert_eq!((calls(case, "read/good"), calls(case, &tried)), (3, 3));
    }
    let summary = &done["summary"];
    assert_eq!(summary["status"], "finished");
    assert_eq!(readings(&done), (12, 12));
    assert_eq!(
        (&summary["costMicroUsd"], &summary["unknownCosts"]),
        (&json!(12_000), &json!(0))
    );
    assert_eq!(
        (&summary["verdict"], &summary["reason"]),
        (&json!("undecided"), &json!("few-invoices"))
    );
    assert!(summary["finishedAt"].is_string());
    assert_eq!(
        (&done["comparable"], &done["won"], &done["lost"]),
        (&json!(2), &json!(0), &json!(0))
    );
    assert_eq!(done["marginPoints"], 10);
    for side in ["used", "tried"] {
        let v = &done[side];
        assert_eq!(
            (&v["passed"], &v["readings"], &v["connectionErrors"]),
            (&json!(2), &json!(6), &json!(0))
        );
        assert_eq!(
            (&v["silentErrors"], &v["silentInvoices"]),
            (&json!(0), &json!(0))
        );
        // 0 of 2 is still up to 78 %.
        assert_eq!(v["silentUpperPerMille"], 776);
        assert_eq!(v["medianCostMicroUsd"], 1000);
        assert!(v["medianLatencyMs"].as_i64().unwrap() >= 0);
        assert!(v["slowLatencyMs"].as_i64().unwrap() >= 0);
    }
    assert_eq!((&done["fields"], &done["cases"]), (&json!([]), &json!([])));

    let detail = company.trials_of(id, &a).await;
    assert_eq!(detail["summary"]["id"], a.id.as_str());
    assert_eq!(
        (
            &detail["summary"]["usedPassed"],
            &detail["summary"]["triedRead"]
        ),
        (&json!(3), &json!(3))
    );
    assert!(
        detail["expected"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["field"] == "totalAmount" && f["value"] == "1210")
    );
    assert_eq!(detail["expectedLines"].as_array().unwrap().len(), 2);
    let three = vec![(1, json!(true)), (2, json!(true)), (3, json!(true))];
    assert_eq!(trial_numbers(&detail, false), three);
    assert_eq!(trial_numbers(&detail, true), three);
    let trial = &detail["trials"][0];
    assert_eq!(
        (&trial["provider"], &trial["failed"]),
        (&json!("Stub Provider"), &json!([]))
    );

    let ledger = company.ledger().await;
    assert_eq!(ledger.len(), 12);
    assert!(
        ledger
            .iter()
            .all(|r| (r.0, r.1, r.2.as_str()) == (1000, true, "arconte"))
    );
    assert_eq!(spend().await, before, "the company spent nothing");
}

/// S22 (control), S31: the same model twice is never told apart, and an error nobody would review
/// is told as silent.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn an_identical_pair_ends_without_a_wrong_verdict_and_tells_the_silent_errors() {
    let company = Company::new().await;
    // The case says another number than the paper: both read it "wrong", and it passes review.
    let case = company
        .case_with(5, false, &[("documentNumber", "99999")])
        .await;
    company.reserve(&[&case]).await;
    let id = company.start("read/good").await;
    let done = company.ended(&id).await;

    assert_eq!(calls(&case, "read/good"), 6);
    assert_eq!(
        (&done["summary"]["verdict"], &done["summary"]["reason"]),
        (&json!("undecided"), &json!("few-invoices"))
    );
    for side in ["used", "tried"] {
        let v = &done[side];
        assert_eq!(
            (
                &v["passed"],
                &v["silentErrors"],
                &v["silentInvoices"],
                &v["sentToReview"]
            ),
            (&json!(0), &json!(3), &json!(1), &json!(0))
        );
    }
    assert_eq!(
        done["fields"],
        json!([{ "field": "documentNumber", "used": 3, "tried": 3, "serious": true,
            "onlyInforms": false }])
    );
    let shown = &done["cases"][0];
    assert_eq!(shown["id"], case.id.as_str());
    assert_eq!(shown["usedFailed"], json!(["documentNumber"]));
    assert_eq!(
        shown["seriousConfirmed"],
        Value::Null,
        "the one in use failed too"
    );
}

/// S28, S29: a serious failure is read ten more times by both, and confirmed.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_serious_failure_is_read_ten_more_times_by_both_and_confirmed() {
    let company = Company::new().await;
    let case = company.case(7).await;
    company.reserve(&[&case]).await;
    let tried = company.model("read/badtotal").await;
    let id = company.start(&tried).await;
    let done = company.ended(&id).await;

    assert_eq!((calls(&case, "read/good"), calls(&case, &tried)), (13, 13));
    assert_eq!(readings(&done), (26, 26));
    assert_eq!(
        (&done["summary"]["verdict"], &done["summary"]["reason"]),
        (&json!("worse"), &json!("serious-failure"))
    );
    assert_eq!((&done["comparable"], &done["lost"]), (&json!(1), &json!(1)));
    // The figures are of the three rounds; the total does not add up, so a person would see it.
    let v = &done["tried"];
    assert_eq!(
        (&v["readings"], &v["sentToReview"], &v["silentErrors"]),
        (&json!(3), &json!(3), &json!(0))
    );
    assert_eq!(done["cases"][0]["seriousConfirmed"], true);
    let detail = company.trials_of(&id, &case).await;
    assert_eq!(detail["summary"]["seriousConfirmed"], true);
    assert_eq!(trial_numbers(&detail, true).len(), 13);
    assert_eq!(detail["trials"][1]["failed"], json!(["totalAmount"]));
}

/// S24, S26: an answer charged and not understood is read, all wrong; a refusal that was not
/// charged is asked three times and no more.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_refusal_is_asked_three_times_and_a_charged_nonsense_is_all_wrong() {
    let company = Company::new().await;
    let case = company.case(8).await;
    company.reserve(&[&case]).await;

    let tried = company.model("fail/500").await;
    let id = company.start(&tried).await;
    let done = company.ended(&id).await;
    assert_eq!((calls(&case, "read/good"), calls(&case, &tried)), (3, 9));
    assert_eq!(
        (&done["summary"]["verdict"], &done["summary"]["reason"]),
        (&json!("undecided"), &json!("connection-errors"))
    );
    assert_eq!(done["tried"]["connectionErrors"], 3);
    assert_eq!(done["comparable"], 0);
    assert_eq!(company.ledger().await.len(), 3, "only the ones charged");
    let detail = company.trials_of(&id, &case).await;
    let lost = &detail["trials"][1];
    assert_eq!(lost["passed"], Value::Null);
    assert!(lost["error"].as_str().unwrap().contains("conexión"));
    assert!(!detail.to_string().contains(stub::PROVIDER_TEXT));

    stub::behaves(&tried, "fail/nodoc");
    let id = company.start(&tried).await;
    let done = company.ended(&id).await;
    let v = &done["tried"];
    assert_eq!(
        (&v["readings"], &v["passed"], &v["sentToReview"]),
        (&json!(3), &json!(0), &json!(3))
    );
    assert!(done["fields"].as_array().unwrap().len() > 10);
}

/// What the 429 of the cap adds when readings without a cost count in it.
const ASSUMED: &str = "US$ 0,05 cada una";

/// S25, S29: the maximum of the test stops it, and what was not read is not a failure.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn at_the_maximum_it_stops_and_what_was_not_read_is_not_a_failure() {
    let company = Company::new().await;
    let cases = [company.case(11).await, company.case(12).await];
    company.reserve(&[&cases[0], &cases[1]]).await;
    let tried = company.model("dear/good").await;
    // One slice costs US$ 0,102 of the US$ 0,10 allowed.
    let out = company.create(&tried, "reserved", 10).await;
    let id = out.ok(201)["id"].as_str().unwrap().to_string();
    let done = company.ended(&id).await;

    assert_eq!(done["summary"]["status"], "cap-reached");
    assert_eq!(readings(&done), (4, 12));
    assert_eq!(
        (&done["summary"]["verdict"], &done["summary"]["reason"]),
        (&json!("undecided"), &json!("not-finished"))
    );
    assert_eq!(calls(&cases[0], &tried) + calls(&cases[1], &tried), 2);
    assert_eq!(company.ledger().await.len(), 4);
    assert_eq!(
        (&done["tried"]["connectionErrors"], &done["comparable"]),
        (&json!(0), &json!(0))
    );
    assert_eq!(done["cases"], json!([]));

    // The cap of the month (S12): with nothing left, no test starts.
    let cap = json!({ "monthlyCapCents": 10, "warnAtPercent": 80, "credential": null,
        "maxTestCents": 500, "marginPoints": 10 });
    company
        .call(Method::PUT, SETTINGS, Some(&company.token), Some(cap))
        .await
        .ok(200);
    let refused = company.create(&tried, "reserved", 500).await;
    let detail = refused.refused(429, "LAB_CAP_REACHED")["detail"].clone();
    assert!(!detail.as_str().unwrap().contains(ASSUMED), "{detail}");
}

/// S22, S25: a person stops it; what was being read is kept and nothing new starts.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn stopping_keeps_what_was_being_read_and_starts_nothing_else() {
    let company = Company::new().await;
    let case = company.case(13).await;
    company.reserve(&[&case]).await;
    stub::release(false);
    let tried = company.model("hold/good").await;
    let id = company.start(&tried).await;
    asked(&case, 4).await;

    let stop = format!("{TESTS}/{id}/stop");
    for _ in 0..2 {
        let out = company.post(&stop, json!({})).await;
        assert_eq!(
            out.ok(200)["status"],
            "running",
            "the held calls are not over"
        );
    }
    company
        .create(&tried, "reserved", 500)
        .await
        .refused(409, "LAB_TEST_RUNNING");
    stub::release(true);
    let done = company.ended(&id).await;

    assert_eq!(done["summary"]["status"], "stopped");
    assert_eq!(readings(&done), (4, 6));
    assert_eq!(
        (&done["summary"]["verdict"], &done["summary"]["reason"]),
        (&json!("undecided"), &json!("not-finished"))
    );
    assert_eq!(stub::requests_for(&case.file).len(), 4);
    assert_eq!(company.ledger().await.len(), 4);
    assert_eq!(done["tried"]["readings"], 2);
    let out = company.post(&stop, json!({})).await;
    assert_eq!(out.ok(200)["status"], "stopped");
    let audited = company
        .count(
            "SELECT count(*) FROM setup_audit_trail \
             WHERE tenant_id = $1 AND target_type = 'test' AND action = 'stop'",
        )
        .await;
    assert_eq!(audited, 1);
}

/// S24: a slice that is gone leaves readings `running`. They are written off with an unknown cost
/// and never asked again, and the test ends. Its job is marked done here while the stand-in holds
/// its calls: to the queue it is gone, and its late answers must write nothing.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_slice_that_died_is_never_asked_again_and_its_cost_is_unknown() {
    let company = Company::new().await;
    let case = company.case(14).await;
    company.reserve(&[&case]).await;
    stub::release(false);
    let tried = company.model("hold/good").await;
    let id = company.start(&tried).await;
    asked(&case, 4).await;
    // The two the one in use answered are written.
    for _ in 0..100 {
        if company.ledger().await.len() == 2 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let dead = sqlx::query(
        "UPDATE jobs SET state = 'done', locked_until = NULL \
         WHERE tenant_id = $1 AND queue = 'lab.tests' AND state IN ('running', 'pending')",
    )
    .bind(company.id)
    .execute(&company.pool)
    .await
    .unwrap();
    assert_eq!(dead.rows_affected(), 1);

    // Asked together, the list puts one job back.
    let (one, two) = tokio::join!(company.get(TESTS), company.get(TESTS));
    one.ok(200);
    two.ok(200);
    let jobs = "SELECT count(*) FROM jobs WHERE tenant_id = $1 AND queue = 'lab.tests' \
                AND state IN ('pending', 'running')";
    assert_eq!(company.count(jobs).await, 1);
    // The new slice buries the two and holds its own call of the third round.
    asked(&case, 6).await;
    stub::release(true);
    let done = company.ended(&id).await;

    assert_eq!(done["summary"]["status"], "finished");
    assert_eq!((calls(&case, "read/good"), calls(&case, &tried)), (3, 3));
    assert_eq!(readings(&done), (6, 6));
    assert_eq!(done["summary"]["unknownCosts"], 2);
    assert_eq!(done["tried"]["connectionErrors"], 2);
    assert_eq!(done["tried"]["medianCostMicroUsd"], Value::Null);
    let ledger = company.ledger().await;
    assert_eq!(ledger.len(), 6, "one row each, the late answers added none");
    let unknown: Vec<_> = ledger.iter().filter(|r| !r.1).collect();
    assert_eq!(unknown.len(), 2);
    assert!(unknown.iter().all(|r| r.0 == 0 && r.3 == tried));
    let detail = company.trials_of(&id, &case).await;
    assert_eq!(
        trial_numbers(&detail, true),
        [(1, Value::Null), (2, Value::Null), (3, json!(true))]
    );
}

/// S22: the test has its own copy of the models, the cases and the settings.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn what_changes_while_it_runs_changes_nothing_in_it() {
    let company = Company::new().await;
    let case = company.case(15).await;
    company.reserve(&[&case]).await;
    // The stand-in is 95 sure: it starts under 99, so every reading goes to a person.
    let threshold = "UPDATE arconte_settings SET confidence_threshold = $2 WHERE tenant_id = $1";
    let set = async |value: i32| {
        sqlx::query(threshold)
            .bind(company.id)
            .bind(value)
            .execute(&company.pool)
            .await
            .unwrap();
    };
    set(99).await;
    stub::release(false);
    let tried = company.model("hold/good").await;
    let id = company.start(&tried).await;
    asked(&case, 4).await;
    set(50).await;

    let path = format!("{CASES}/{}", case.id);
    let revision = company.get(&path).await.ok(200)["revision"].clone();
    let patch = json!({ "revision": revision,
        "fields": [{ "field": "totalAmount", "value": "5" }] });
    company
        .call(Method::PATCH, &path, Some(&company.token), Some(patch))
        .await
        .ok(200);
    company
        .post(&format!("{CASES}/delete"), json!({ "ids": [case.id] }))
        .await
        .ok(200);
    let settings = json!({ "monthlyCapCents": 4000, "warnAtPercent": 80, "credential": null,
        "maxTestCents": 500, "marginPoints": 20 });
    company
        .call(Method::PUT, SETTINGS, Some(&company.token), Some(settings))
        .await
        .ok(200);
    sqlx::query(
        "UPDATE arconte_settings SET reading_models = ARRAY['fail/500'] WHERE tenant_id = $1",
    )
    .bind(company.id)
    .execute(&company.pool)
    .await
    .unwrap();
    stub::release(true);
    let done = company.ended(&id).await;

    assert_eq!(done["summary"]["usedModel"], "read/good");
    assert_eq!(calls(&case, "read/good"), 3);
    assert_eq!(done["marginPoints"], 10);
    // The stand-in is 95 sure: under 99 every reading would go to a person.
    assert_eq!(
        done["tried"]["sentToReview"], 3,
        "the threshold it started with"
    );
    assert_eq!(
        (&done["used"]["passed"], &done["tried"]["passed"]),
        (&json!(1), &json!(1))
    );
    let detail = company.trials_of(&id, &case).await;
    assert!(
        detail["expected"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["field"] == "totalAmount" && f["value"] == "1210"),
        "a deleted case stays readable inside its test"
    );
}

/// S27: the copies of an invoice count as one, and it passes only if all of them do.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn copies_of_an_invoice_count_as_one() {
    let company = Company::new().await;
    let good = company.case(16).await;
    let off = company
        .case_with(16, false, &[("buyerTaxId", "30361517430")])
        .await;
    company.reserve(&[&good, &off]).await;
    let id = company.start("read/good").await;
    let done = company.ended(&id).await;
    assert_eq!(
        (&done["summary"]["cases"], &done["summary"]["invoices"]),
        (&json!(2), &json!(1))
    );
    assert_eq!(done["comparable"], 1);
    assert_eq!(done["used"]["passed"], 0, "one copy fails the invoice");
}

/// With nothing being read (only refusals waiting to be asked again), stopping ends it at once.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn stopping_with_nothing_being_read_ends_it_at_once() {
    let company = Company::new().await;
    let case = company.case(17).await;
    company.reserve(&[&case]).await;
    let tried = company.model("fail/429").await;
    let id = company.start(&tried).await;
    asked(&case, 6).await;
    let running = "SELECT count(*) FROM lab_trials WHERE tenant_id = $1 AND state = 'running'";
    for _ in 0..30 {
        if company.count(running).await == 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let out = company.post(&format!("{TESTS}/{id}/stop"), json!({})).await;
    let out = out.ok(200);
    assert_eq!(
        (&out["status"], &out["verdict"], &out["reason"]),
        (
            &json!("stopped"),
            &json!("undecided"),
            &json!("not-finished")
        )
    );
    assert_eq!(stub::requests_for(&case.file).len(), 6);
}

async fn month_cap(company: &Company, cents: i32) {
    let body = json!({ "monthlyCapCents": cents, "warnAtPercent": 80, "credential": null,
        "maxTestCents": 500, "marginPoints": 10 });
    company
        .call(Method::PUT, SETTINGS, Some(&company.token), Some(body))
        .await
        .ok(200);
}

/// S25: for the two limits a reading without a cost counts as US$ 0,05; it is still shown unknown.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_model_that_never_says_its_cost_is_stopped_by_the_maximum() {
    let company = Company::new().await;
    let cases = [company.case(31).await, company.case(32).await];
    company.reserve(&[&cases[0], &cases[1]]).await;
    let tried = company.model("nocost/good").await;
    let out = company.create(&tried, "reserved", 10).await;
    let id = out.ok(201)["id"].as_str().unwrap().to_string();
    let done = company.ended(&id).await;

    assert_eq!(done["summary"]["status"], "cap-reached");
    assert_eq!(readings(&done), (4, 12));
    assert_eq!(
        (
            &done["summary"]["costMicroUsd"],
            &done["summary"]["unknownCosts"]
        ),
        (&json!(2000), &json!(2))
    );
    assert_eq!(done["tried"]["medianCostMicroUsd"], Value::Null);

    // The month counts them too, when a test starts: 2 known thousandths and 2 assumed five cents.
    month_cap(&company, 10).await;
    let refused = company.create(&tried, "reserved", 500).await;
    let detail = refused.refused(429, "LAB_CAP_REACHED")["detail"].clone();
    assert!(detail.as_str().unwrap().contains(ASSUMED), "{detail}");
    // Trying one document is as before: only what was said counts.
    let body = json!({ "base64": "JVBERi0xLjQK", "mime": "application/pdf",
        "model": "read/good", "compare": false });
    company
        .post("/api/v1/admin/lab/arconte/read", body)
        .await
        .ok(200);
}

/// S25: the cap of the month stops a running test before its next slice.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn the_cap_of_the_month_stops_a_running_test() {
    let company = Company::new().await;
    let cases = [company.case(33).await, company.case(34).await];
    company.reserve(&[&cases[0], &cases[1]]).await;
    month_cap(&company, 10).await;
    let tried = company.model("dear/good").await;
    let id = company.start(&tried).await;
    let done = company.ended(&id).await;
    assert_eq!(done["summary"]["status"], "cap-reached");
    assert_eq!(readings(&done), (4, 12));
}

/// S24: opening the detail is enough to resume a test whose job died.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn opening_the_detail_resumes_a_test_whose_job_died() {
    let company = Company::new().await;
    let case = company.case(35).await;
    company.reserve(&[&case]).await;
    let tried = company.model("fail/429").await;
    let id = company.start(&tried).await;
    // Only the refusals are left, waiting for their delayed job.
    let waiting = "SELECT count(*) FROM jobs WHERE tenant_id = $1 AND queue = 'lab.tests' \
                   AND state = 'pending' AND run_at > now() + interval '1 second'";
    let running = "SELECT count(*) FROM jobs WHERE tenant_id = $1 AND queue = 'lab.tests' \
                   AND state = 'running'";
    asked(&case, 6).await;
    for _ in 0..50 {
        if company.count(waiting).await == 1 && company.count(running).await == 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let dead = sqlx::query(
        "UPDATE jobs SET state = 'done' \
         WHERE tenant_id = $1 AND queue = 'lab.tests' AND state = 'pending'",
    )
    .bind(company.id)
    .execute(&company.pool)
    .await
    .unwrap();
    assert_eq!(dead.rows_affected(), 1);
    let done = company.ended(&id).await;
    assert_eq!(done["summary"]["status"], "finished");
    assert_eq!(calls(&case, &tried), 9);
}

/// S24: what fails before the model is called is retried a few times and costs nothing.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_fiscal_code_that_cannot_be_kept_spends_nothing() {
    let company = Company::new().await;
    let case = company.case(36).await;
    company.reserve(&[&case]).await;
    let name = format!("lab_code_fails_{}", company.id.simple());
    for sql in [
        format!(
            "CREATE FUNCTION {name}() RETURNS trigger LANGUAGE plpgsql AS \
             $$ BEGIN RAISE EXCEPTION 'no room for the code'; END $$"
        ),
        format!(
            "CREATE TRIGGER {name} BEFORE UPDATE ON lab_test_cases FOR EACH ROW \
             WHEN (NEW.tenant_id = '{}') EXECUTE FUNCTION {name}()",
            company.id
        ),
    ] {
        sqlx::query(&sql).execute(&company.pool).await.unwrap();
    }
    let id = company.start("read/good").await;
    let done = company.ended(&id).await;
    for sql in [
        format!("DROP TRIGGER {name} ON lab_test_cases"),
        format!("DROP FUNCTION {name}()"),
    ] {
        sqlx::query(&sql).execute(&company.pool).await.unwrap();
    }

    assert_eq!(stub::requests_for(&case.file).len(), 0);
    assert!(company.ledger().await.is_empty());
    assert_eq!(readings(&done), (6, 6));
    assert_eq!(done["summary"]["unknownCosts"], 0);
    assert_eq!(done["tried"]["connectionErrors"], 3);
    let detail = company.trials_of(&id, &case).await;
    assert_eq!(
        detail["trials"][0]["error"],
        "No se pudo abrir el archivo de esta factura."
    );
    let refusals = "SELECT sum(refusals)::bigint FROM lab_trials WHERE tenant_id = $1";
    assert_eq!(company.count(refusals).await, 18, "three tries each");
}

/// A NUL from the provider cannot be stored; what the call cost still is.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_nul_in_the_names_of_the_provider_does_not_lose_the_cost() {
    let company = Company::new().await;
    let case = company.case(37).await;
    company.reserve(&[&case]).await;
    let tried = company.model("nul/good").await;
    let id = company.start(&tried).await;
    let done = company.ended(&id).await;

    assert_eq!(
        (
            &done["summary"]["costMicroUsd"],
            &done["summary"]["unknownCosts"]
        ),
        (&json!(6000), &json!(0))
    );
    let ledger = company.ledger().await;
    assert_eq!(ledger.len(), 6);
    assert!(ledger.iter().all(|r| (r.0, r.1) == (1000, true)));
    let detail = company.trials_of(&id, &case).await;
    assert_eq!(detail["trials"][1]["provider"], "StubProvider");
}

/// S25: a reading without a cost counts in the cap of the month also while a test runs.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_running_test_counts_what_has_no_cost_in_the_cap_of_the_month() {
    let company = Company::new().await;
    let cases = [company.case(38).await, company.case(39).await];
    company.reserve(&[&cases[0], &cases[1]]).await;
    month_cap(&company, 10).await;
    let tried = company.model("nocost/good").await;
    let id = company.start(&tried).await;
    let done = company.ended(&id).await;
    assert_eq!(done["summary"]["status"], "cap-reached");
    assert_eq!(readings(&done), (4, 12));
}

/// S25: stopped while a slice gets its files ready, no model is called. The slice is held where it
/// saves the fiscal code, by a lock this test takes.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn stopping_while_the_files_are_got_ready_calls_no_model() {
    let company = Company::new().await;
    let case = company.case(40).await;
    company.reserve(&[&case]).await;
    let name = format!("lab_hold_{}", company.id.simple());
    let key = i32::from_be_bytes(company.id.as_bytes()[12..].try_into().unwrap()) & i32::MAX;
    let mut holder = company.pool.acquire().await.unwrap();
    sqlx::query("SELECT pg_advisory_lock(4242, $1)")
        .bind(key)
        .execute(&mut *holder)
        .await
        .unwrap();
    for sql in [
        format!(
            "CREATE FUNCTION {name}() RETURNS trigger LANGUAGE plpgsql AS \
             $$ BEGIN PERFORM pg_advisory_xact_lock(4242, {key}); RETURN NEW; END $$"
        ),
        format!(
            "CREATE TRIGGER {name} BEFORE UPDATE ON lab_test_cases FOR EACH ROW \
             WHEN (NEW.tenant_id = '{}') EXECUTE FUNCTION {name}()",
            company.id
        ),
    ] {
        sqlx::query(&sql).execute(&company.pool).await.unwrap();
    }
    let id = company.start("read/good").await;
    let held = "SELECT count(*) FROM pg_locks \
                WHERE locktype = 'advisory' AND classid = 4242 AND objid::int = $1 AND NOT granted";
    let waiting = async || -> i64 {
        sqlx::query_scalar(held)
            .bind(key)
            .fetch_one(&company.pool)
            .await
            .unwrap()
    };
    for _ in 0..200 {
        if waiting().await == 1 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(waiting().await, 1, "the slice is getting its files ready");
    let out = company.post(&format!("{TESTS}/{id}/stop"), json!({})).await;
    assert_eq!(out.ok(200)["status"], "stopped");
    sqlx::query("SELECT pg_advisory_unlock(4242, $1)")
        .bind(key)
        .execute(&mut *holder)
        .await
        .unwrap();
    // The slice is over once its job is.
    let jobs = "SELECT count(*) FROM jobs WHERE tenant_id = $1 AND queue = 'lab.tests' \
                AND state IN ('pending', 'running')";
    for _ in 0..200 {
        if company.count(jobs).await == 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(company.count(jobs).await, 0);
    for sql in [
        format!("DROP TRIGGER {name} ON lab_test_cases"),
        format!("DROP FUNCTION {name}()"),
    ] {
        sqlx::query(&sql).execute(&company.pool).await.unwrap();
    }

    assert_eq!(stub::requests_for(&case.file).len(), 0);
    assert!(company.ledger().await.is_empty());
    let running = "SELECT count(*) FROM lab_trials WHERE tenant_id = $1 AND state = 'running'";
    assert_eq!(company.count(running).await, 0);
}
