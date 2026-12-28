//! The cases to review (L7a, S44-S46): uploaded one by one, read once in the background by the
//! model in use, confirmed by a person.

use std::time::Duration;

use base64::Engine;
use reqwest::Method;
use serde_json::{Value, json};
use uuid::Uuid;

use super::stub;
use super::support::*;

const QUEUED: &str = "SELECT count(*) FROM jobs WHERE tenant_id = $1 AND queue = 'lab.reviews' \
                      AND state IN ('pending', 'running')";

fn pdf(markers: &str) -> Vec<u8> {
    let unique = Uuid::now_v7().simple();
    vantegrate_core_qr::test_util::pdf(&format!("{markers} f={unique}"), &[])
}

fn upload_body(file: &[u8]) -> Value {
    json!({ "base64": base64::engine::general_purpose::STANDARD.encode(file),
        "fileName": "factura.pdf" })
}

fn calls_for(file: &[u8]) -> usize {
    stub::requests_for(file).len()
}

async fn asked_for(file: &[u8]) {
    for _ in 0..300 {
        if calls_for(file) > 0 {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("the model was never asked");
}

/// What the model in use answers from now on.
async fn in_use(company: &Company, model: &str) {
    sqlx::query("UPDATE arconte_settings SET reading_models = ARRAY[$2] WHERE tenant_id = $1")
        .bind(company.id)
        .bind(model)
        .execute(&company.pool)
        .await
        .unwrap();
}

async fn upload(company: &Company, file: &[u8]) -> String {
    let out = company.post(REVIEWS, upload_body(file)).await;
    out.ok(201)["summary"]["id"].as_str().unwrap().to_string()
}

async fn detail(company: &Company, id: &str) -> Value {
    company
        .get(&format!("{REVIEWS}/{id}"))
        .await
        .ok(200)
        .clone()
}

/// The detail once it is no longer being read.
async fn read_done(company: &Company, id: &str) -> Value {
    for _ in 0..600 {
        let out = detail(company, id).await;
        if out["summary"]["state"] == "to-review" {
            return out;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("never read: {}", detail(company, id).await);
}

fn confirm_body(name: &str, cuit: &str, number: &str) -> Value {
    let fields = [
        ("documentType", "Factura"),
        ("letter", "A"),
        ("supplierName", name),
        ("supplierTaxId", cuit),
        ("pointOfSale", "0004"),
        ("documentNumber", number),
        ("totalAmount", "1210"),
    ];
    json!({ "severe": false, "lines": [],
        "fields": fields.map(|(f, v)| json!({ "field": f, "value": v })) })
}

async fn confirm(company: &Company, id: &str, body: Value) -> Res {
    company.post(&format!("{REVIEWS}/{id}/confirm"), body).await
}

async fn cap(company: &Company, cents: i32) {
    let body = json!({ "monthlyCapCents": cents, "warnAtPercent": 80, "credential": null,
        "maxTestCents": 500, "marginPoints": 10 });
    company
        .call(Method::PUT, SETTINGS, Some(&company.token), Some(body))
        .await
        .ok(200);
}

/// Rows the company holds: files, reviews and ledger.
async fn held(company: &Company) -> (i64, i64, usize) {
    let of = |table: &str| format!("SELECT count(*) FROM {table} WHERE tenant_id = $1");
    (
        company.count(&of("stored_objects")).await,
        company.count(&of("lab_case_reviews")).await,
        company.ledger().await.len(),
    )
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn an_upload_answers_at_once_and_is_read_once_by_the_model_in_use() {
    let company = Company::new().await;
    stub::release(false);
    in_use(&company, "hold/good").await;
    let file = pdf("number=00000101");
    let out = company.post(REVIEWS, upload_body(&file)).await;
    let out = out.ok(201);
    assert_eq!(out["summary"]["state"], "reading");
    assert_eq!(out["summary"]["noReading"], Value::Null);
    assert_eq!(out["readModel"], Value::Null);
    let id = out["summary"]["id"].as_str().unwrap().to_string();
    let list = company.get(REVIEWS).await;
    assert_eq!(
        (&list.ok(200)["reading"], &list.body["toReview"]),
        (&json!(1), &json!(0))
    );
    // It cannot be confirmed while it is read.
    confirm(&company, &id, confirm_body("Uno", CUIT, "00000101"))
        .await
        .refused(409, "LAB_REVIEW_READING");
    asked_for(&file).await;
    stub::release(true);

    let read = read_done(&company, &id).await;
    assert_eq!(read["readModel"], "hold/good");
    assert_eq!(read["summary"]["supplierName"], "Ferretería Sur S.A.");
    assert_eq!(read["summary"]["documentNumber"], "00000101");
    assert_eq!(read["lines"].as_array().unwrap().len(), 2);
    let total = read["fields"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["field"] == "totalAmount")
        .unwrap();
    assert_eq!(total["value"], total["read"]);
    assert!(total["value"].is_string(), "{total}");
    assert_eq!(calls_for(&file), 1);
    assert_eq!(
        company.ledger().await,
        [(1000, true, "arconte".to_string(), "hold/good".to_string())]
    );
    // The Laboratory's money, and nobody else's.
    let settings = company.get(SETTINGS).await;
    assert_eq!(settings.ok(200)["costMicroUsd"], 1000);

    let filtered = company.get(&format!("{REVIEWS}?state=reading")).await;
    assert_eq!(filtered.ok(200)["reviews"], json!([]));
    let filtered = company.get(&format!("{REVIEWS}?state=to-review")).await;
    assert_eq!(filtered.ok(200)["reviews"][0]["id"], id.as_str());
    company
        .get(&format!("{REVIEWS}?state=other"))
        .await
        .refused(422, "VALIDATION_ERROR");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_repeated_wrong_or_too_big_file_leaves_nothing_and_the_largest_is_taken() {
    let company = Company::new().await;
    let file = pdf("");
    let id = upload(&company, &file).await;
    read_done(&company, &id).await;
    let case = company.case(102).await;
    let before = held(&company).await;

    for repeated in [&file, &case.file] {
        company
            .post(REVIEWS, upload_body(repeated))
            .await
            .refused(409, "LAB_CASE_DUPLICATE");
    }
    // Nor can it be a case while it waits to be reviewed.
    let mut create = upload_body(&file);
    create["severe"] = json!(false);
    create["fields"] = json!([{ "field": "supplierName", "value": "Uno" }]);
    create["lines"] = json!([]);
    create["reading"] = Value::Null;
    company
        .post(CASES, create)
        .await
        .refused(409, "LAB_CASE_DUPLICATE");
    let mut big = pdf("");
    big.resize(4 * 1024 * 1024 + 1, b' ');
    for bad in [b"just text".to_vec(), big.clone()] {
        let out = company.post(REVIEWS, upload_body(&bad)).await;
        let problem = out.refused(422, "VALIDATION_ERROR");
        assert_eq!(problem["errors"][0]["pointer"], "/base64");
    }
    assert_eq!(held(&company).await, before);
    assert_eq!(calls_for(&file), 1);

    big.pop();
    let id = upload(&company, &big).await;
    read_done(&company, &id).await;
    assert_eq!(calls_for(&big), 1);
}

/// S45: every place a case shows up, one by one.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_case_to_review_is_in_no_list_test_total_or_group() {
    let company = Company::new().await;
    let file = pdf("");
    let id = upload(&company, &file).await;
    read_done(&company, &id).await;

    let list = company.get(CASES).await;
    assert_eq!(
        list.ok(200),
        &json!({ "cases": [], "improveInvoices": 0, "reservedInvoices": 0,
            "reading": 0, "toReview": 1 })
    );
    let deleted = company.get(&format!("{CASES}?deleted=true")).await;
    assert_eq!(deleted.ok(200)["cases"], json!([]));
    company
        .get(&format!("{CASES}/{id}"))
        .await
        .refused(404, "NOT_FOUND");
    company
        .get(&format!("{CASES}/{id}/file"))
        .await
        .refused(404, "NOT_FOUND");
    company
        .call(
            Method::PATCH,
            &format!("{CASES}/{id}"),
            Some(&company.token),
            Some(json!({ "revision": 1, "severe": true })),
        )
        .await
        .refused(404, "NOT_FOUND");
    for (action, body) in [
        ("group", json!({ "ids": [id], "group": "reserved" })),
        ("delete", json!({ "ids": [id] })),
        ("restore", json!({ "ids": [id] })),
    ] {
        let out = company.post(&format!("{CASES}/{action}"), body).await;
        assert_eq!(out.ok(200)["changed"], 0, "{action}");
    }
    let tried = company.model("read/good").await;
    for group in ["improve", "reserved"] {
        company
            .create(&tried, group, 100)
            .await
            .refused(409, "LAB_NO_CASES");
        let estimate = company
            .post(
                &format!("{TESTS}/estimate"),
                json!({ "models": [tried], "group": group }),
            )
            .await;
        let estimate = estimate.ok(200);
        assert_eq!(
            (&estimate["cases"], &estimate["invoices"]),
            (&json!(0), &json!(0))
        );
    }
    let picked = json!({ "models": [tried], "caseIds": [id], "maxCostCents": 100 });
    company
        .post(TESTS, picked)
        .await
        .refused(409, "LAB_NO_CASES");

    // It takes no place in the 2 to 3 of the groups: the first supplier still goes to improve.
    let case = company.case(103).await;
    let first = company.get(&format!("{CASES}/{}", case.id)).await;
    assert_eq!(first.ok(200)["summary"]["group"], "improve");
    // Nor among the ones that failed in a test.
    let test = company.create(&tried, "improve", 100).await;
    let test = test.ok(201)["id"].as_str().unwrap().to_string();
    let ended = company.ended(&test).await;
    assert_eq!(ended["summary"]["cases"], 1);
    let again = json!({ "models": [tried], "fromTestId": test });
    let estimate = company.post(&format!("{TESTS}/estimate"), again).await;
    assert_eq!(estimate.ok(200)["cases"], 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn confirming_follows_the_rules_of_a_new_case_and_gives_the_next_one() {
    let company = Company::new().await;
    let (a, b, c) = (pdf(""), pdf(""), pdf(""));
    let mut ids = Vec::new();
    for file in [&a, &b, &c] {
        let id = upload(&company, file).await;
        read_done(&company, &id).await;
        ids.push(id);
    }
    // Without a supplier nothing is saved.
    let empty = json!({ "severe": false, "fields": [], "lines": [] });
    let out = confirm(&company, &ids[1], empty).await;
    let problem = out.refused(422, "VALIDATION_ERROR");
    assert_eq!(problem["errors"][0]["pointer"], "/fields/supplierName");
    assert_eq!(company.get(CASES).await.ok(200)["cases"], json!([]));

    let out = confirm(
        &company,
        &ids[1],
        confirm_body("Uno", "30-11111111-8", "00000001"),
    )
    .await;
    let out = out.ok(201);
    assert_eq!(out["case"]["summary"]["group"], "improve");
    assert_eq!(out["case"]["summary"]["origin"], "upload");
    assert_eq!(out["case"]["readModel"], "read/good");
    assert!(out["case"]["summary"]["corrected"].as_i64().unwrap() > 0);
    assert_eq!(out["nextId"], ids[2].as_str(), "the one uploaded after it");
    assert_eq!((&out["toReview"], &out["reading"]), (&json!(2), &json!(0)));
    let case = out["case"]["summary"]["id"].as_str().unwrap().to_string();
    let file = company.get(&format!("{CASES}/{case}/file")).await;
    assert_eq!(file.status.as_u16(), 200);
    for gone in [
        format!("{REVIEWS}/{}", ids[1]),
        format!("{REVIEWS}/{}/file", ids[1]),
    ] {
        company.get(&gone).await.refused(409, "LAB_REVIEW_DONE");
    }
    let out = confirm(
        &company,
        &ids[2],
        confirm_body("Dos", "30-22222222-3", "00000002"),
    )
    .await;
    assert_eq!(out.ok(201)["case"]["summary"]["group"], "reserved");
    assert_eq!(out.body["nextId"], ids[0].as_str(), "back to the first one");

    // The last one has the name of one supplier and the CUIT of the other: both become one.
    let out = confirm(
        &company,
        &ids[0],
        confirm_body("Uno", "30-22222222-3", "00000003"),
    )
    .await;
    let out = out.ok(201);
    assert_eq!(out["case"]["summary"]["group"], "improve");
    assert_eq!(out["case"]["alsoMoved"], 1);
    assert_eq!(out["nextId"], Value::Null);
    let list = company.get(CASES).await;
    let list = list.ok(200);
    assert_eq!(
        (&list["improveInvoices"], &list["reservedInvoices"]),
        (&json!(3), &json!(0))
    );
    assert_eq!(company.ledger().await.len(), 3, "confirming spends nothing");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn two_people_confirming_the_same_one_make_one_case() {
    let company = Company::new().await;
    let id = upload(&company, &pdf("")).await;
    read_done(&company, &id).await;
    let other = company.user(&[LAB]).await;
    let path = format!("{REVIEWS}/{id}/confirm");
    let body = confirm_body("Uno", CUIT, "00000001");
    let (one, two) = tokio::join!(
        company.post(&path, body.clone()),
        company.call(Method::POST, &path, Some(&other), Some(body))
    );
    let mut answers = [one, two];
    answers.sort_by_key(|r| r.status.as_u16());
    answers[0].ok(201);
    answers[1].refused(409, "LAB_REVIEW_DONE");
    let sql = "SELECT count(*) FROM lab_cases WHERE tenant_id = $1";
    assert_eq!(company.count(sql).await, 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_reading_that_fails_says_why_and_its_cost() {
    let company = Company::new().await;
    // `(model, why, calls, ledger rows added, whether their cost is known)`.
    for (model, why, calls, rows) in [
        ("fail/429", "failed", 3, None),
        ("fail/401", "key-unavailable", 1, None),
        ("fail/garbage", "failed", 1, Some(false)),
        ("fail/prose", "not-understood", 1, Some(true)),
    ] {
        in_use(&company, model).await;
        let before = company.ledger().await.len();
        let file = pdf("");
        let id = upload(&company, &file).await;
        for _ in 0..300 {
            // The refusals wait before being asked again.
            for sql in [
                "UPDATE lab_case_reviews SET not_before = now() \
                 WHERE tenant_id = $1 AND state = 'pending'",
                "UPDATE jobs SET run_at = now() \
                 WHERE tenant_id = $1 AND queue = 'lab.reviews' AND state = 'pending'",
            ] {
                sqlx::query(sql)
                    .bind(company.id)
                    .execute(&company.pool)
                    .await
                    .unwrap();
            }
            if detail(&company, &id).await["summary"]["state"] == "to-review" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let out = detail(&company, &id).await;
        assert_eq!(out["summary"]["noReading"], why, "{model}");
        assert_eq!(out["readModel"], Value::Null, "{model}");
        assert_eq!(out["lines"], json!([]), "{model}");
        assert_eq!(calls_for(&file), calls, "{model}");
        let added = company.ledger().await.len() - before;
        assert_eq!(added, usize::from(rows.is_some()), "{model}");
        if let Some(known) = rows {
            let row = company.ledger().await;
            let row = row.iter().find(|r| r.3 == model).unwrap().clone();
            assert_eq!(row.1, known, "{model}");
        }
        // Filled in by hand.
        let number = format!("{:08}", before + calls);
        confirm(&company, &id, confirm_body(model, CUIT, &number))
            .await
            .ok(201);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_key_refused_gives_up_the_ones_waiting_without_calling() {
    let company = Company::new().await;
    stub::release(false);
    in_use(&company, "hold/good").await;
    let (first, second, third) = (pdf(""), pdf(""), pdf(""));
    let one = upload(&company, &first).await;
    asked_for(&first).await;
    let two = upload(&company, &second).await;
    let three = upload(&company, &third).await;
    in_use(&company, "fail/401").await;
    stub::release(true);
    for id in [&two, &three] {
        let out = read_done(&company, id).await;
        assert_eq!(out["summary"]["noReading"], "key-unavailable");
    }
    assert_eq!(
        read_done(&company, &one).await["readModel"],
        "hold/good",
        "the one already asked is kept"
    );
    assert_eq!(
        (calls_for(&first), calls_for(&second), calls_for(&third)),
        (1, 1, 0)
    );
    assert_eq!(company.ledger().await.len(), 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_key_of_the_settings_that_is_gone_calls_no_model() {
    let company = Company::new().await;
    sqlx::query(
        "INSERT INTO lab_settings (tenant_id, monthly_cap_cents, warn_at_percent, credential, \
         updated_by) SELECT $1, 4000, 80, 'openrouter-gone', id FROM users \
         WHERE tenant_id = $1 LIMIT 1",
    )
    .bind(company.id)
    .execute(&company.pool)
    .await
    .unwrap();
    let file = pdf("");
    let id = upload(&company, &file).await;
    let out = read_done(&company, &id).await;
    assert_eq!(out["summary"]["noReading"], "key-unavailable");
    assert_eq!(calls_for(&file), 0);
    assert!(company.ledger().await.is_empty());
}

/// S46: the cap is looked at before each reading, and a cost nobody reported counts against it.
/// «Leer de nuevo» asks once, and never for what was read.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn the_cap_stops_the_next_reading_and_it_can_be_asked_again() {
    let company = Company::new().await;
    cap(&company, 1).await;
    stub::release(false);
    in_use(&company, "hold/good").await;
    let (first, second) = (pdf(""), pdf(""));
    let one = upload(&company, &first).await;
    asked_for(&first).await;
    let two = upload(&company, &second).await;
    // A use without a cost counts as US$ 0,05: past the cap of US$ 0,01.
    sqlx::query(
        "INSERT INTO ai_usage_ledger (id, tenant_id, source, model, cost_micro_usd, cost_known, \
         spend_app) VALUES ($2, $1, 'lab_test', 'm', 0, false, 'arconte')",
    )
    .bind(company.id)
    .bind(Uuid::now_v7())
    .execute(&company.pool)
    .await
    .unwrap();
    stub::release(true);
    read_done(&company, &one).await;
    let out = read_done(&company, &two).await;
    assert_eq!(out["summary"]["noReading"], "cap-reached");
    assert_eq!(calls_for(&second), 0);
    // The one already read cannot be paid again.
    company
        .post(&format!("{REVIEWS}/{one}/read"), json!({}))
        .await
        .refused(409, "LAB_REVIEW_READ");

    cap(&company, 4000).await;
    stub::release(false);
    in_use(&company, "hold/good").await;
    let again = format!("{REVIEWS}/{two}/read");
    let (x, y) = tokio::join!(
        company.post(&again, json!({})),
        company.post(&again, json!({}))
    );
    assert_eq!(x.ok(200)["summary"]["state"], "reading");
    y.ok(200);
    asked_for(&second).await;
    stub::release(true);
    let out = read_done(&company, &two).await;
    assert_eq!(out["readModel"], "hold/good");
    assert_eq!((calls_for(&first), calls_for(&second)), (1, 1));
}

/// S46: the job dies with a reading in the air. It is not asked again, its cost is unknown, and the
/// late answer writes nothing.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_reading_cut_in_the_middle_is_never_asked_again() {
    let company = Company::new().await;
    stub::release(false);
    in_use(&company, "hold/good").await;
    let file = pdf("");
    let id = upload(&company, &file).await;
    asked_for(&file).await;
    let dead = sqlx::query(
        "UPDATE jobs SET state = 'done', locked_until = NULL \
         WHERE tenant_id = $1 AND queue = 'lab.reviews' AND state IN ('running', 'pending')",
    )
    .bind(company.id)
    .execute(&company.pool)
    .await
    .unwrap();
    assert_eq!(dead.rows_affected(), 1);
    // Asked together, the list puts one job back.
    let (x, y) = tokio::join!(company.get(REVIEWS), company.get(REVIEWS));
    x.ok(200);
    y.ok(200);
    let out = read_done(&company, &id).await;
    assert_eq!(out["summary"]["noReading"], "cut");
    stub::release(true);
    company.until(QUEUED, 0).await;
    assert_eq!(detail(&company, &id).await["summary"]["noReading"], "cut");
    assert_eq!(calls_for(&file), 1);
    assert_eq!(
        company.ledger().await,
        [(0, false, "arconte".to_string(), "hold/good".to_string())]
    );
}

/// S46: one file of a company is read at a time, on a queue of its own.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn readings_go_one_at_a_time_and_do_not_wait_for_a_running_test() {
    let company = Company::new().await;
    let case = company.case(104).await;
    company.reserve(&[&case]).await;
    stub::release(false);
    let tried = company.model("hold/good").await;
    let test = company.start(&tried).await;
    asked(&case, 4).await;
    // The test is stuck in its calls; an upload is read all the same.
    let free = upload(&company, &pdf("")).await;
    read_done(&company, &free).await;
    assert_eq!(company.test(&test).await["summary"]["status"], "running");

    in_use(&company, "hold/good").await;
    let files = [pdf(""), pdf(""), pdf("")];
    let mut ids = Vec::new();
    for file in &files {
        ids.push(upload(&company, file).await);
    }
    asked_for(&files[0]).await;
    let states = "SELECT count(*) FROM lab_case_reviews WHERE tenant_id = $1 AND state = 'running'";
    assert_eq!(company.count(states).await, 1);
    assert_eq!(calls_for(&files[1]) + calls_for(&files[2]), 0);
    stub::release(true);
    for (id, file) in ids.iter().zip(&files) {
        read_done(&company, id).await;
        assert_eq!(calls_for(file), 1);
    }
    company.ended(&test).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_file_that_cannot_be_opened_is_given_up_without_a_call() {
    let company = Company::new().await;
    stub::release(false);
    in_use(&company, "hold/good").await;
    let (first, second) = (pdf(""), pdf(""));
    let one = upload(&company, &first).await;
    asked_for(&first).await;
    let two = upload(&company, &second).await;
    sqlx::query(
        "UPDATE stored_objects SET object_key = tenant_id::text || '/arconte/' || $2::text \
         WHERE id = (SELECT object_id FROM lab_case_reviews WHERE id = $1)",
    )
    .bind(Uuid::parse_str(&two).unwrap())
    .bind(Uuid::now_v7())
    .execute(&company.pool)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE lab_case_reviews SET file_since = now() - interval '6 minutes' WHERE id = $1",
    )
    .bind(Uuid::parse_str(&two).unwrap())
    .execute(&company.pool)
    .await
    .unwrap();
    stub::release(true);
    read_done(&company, &one).await;
    let out = read_done(&company, &two).await;
    assert_eq!(out["summary"]["noReading"], "file-unavailable");
    assert_eq!(calls_for(&second), 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn deleting_and_restoring_one_never_calls_a_model() {
    let company = Company::new().await;
    stub::release(false);
    in_use(&company, "hold/good").await;
    let (first, second) = (pdf(""), pdf(""));
    let one = upload(&company, &first).await;
    asked_for(&first).await;
    let two = upload(&company, &second).await;
    let both = json!({ "ids": [one, two] });
    let out = company
        .post(&format!("{REVIEWS}/delete"), both.clone())
        .await;
    assert_eq!(out.ok(200)["changed"], 2);
    let list = company.get(REVIEWS).await;
    assert_eq!(
        list.ok(200),
        &json!({ "reviews": [], "reading": 0, "toReview": 0 })
    );
    company
        .get(&format!("{REVIEWS}/{two}"))
        .await
        .refused(404, "NOT_FOUND");
    stub::release(true);
    company.until(QUEUED, 0).await;
    let deleted = company.get(&format!("{REVIEWS}?deleted=true")).await;
    // The last one uploaded first: the list is cut at 500.
    let listed = deleted.ok(200)["reviews"].as_array().unwrap();
    let ids: Vec<&Value> = listed.iter().map(|r| &r["id"]).collect();
    assert_eq!(ids, [&json!(two), &json!(one)]);

    let out = company.post(&format!("{REVIEWS}/restore"), both).await;
    assert_eq!(out.ok(200)["changed"], 2);
    company.until(QUEUED, 0).await;
    // What was being read was kept; what was waiting is not read by itself.
    assert_eq!(detail(&company, &one).await["readModel"], "hold/good");
    let out = detail(&company, &two).await;
    assert_eq!(out["summary"]["noReading"], "cancelled");
    assert_eq!((calls_for(&first), calls_for(&second)), (1, 0));

    // Its file became a case meanwhile: it stays deleted.
    let out = company
        .post(&format!("{REVIEWS}/delete"), json!({ "ids": [two] }))
        .await;
    assert_eq!(out.ok(200)["changed"], 1);
    let mut create = upload_body(&second);
    create["severe"] = json!(false);
    create["fields"] = json!([{ "field": "supplierName", "value": "Uno" }]);
    create["lines"] = json!([]);
    create["reading"] = Value::Null;
    company.post(CASES, create).await.ok(201);
    company
        .post(&format!("{REVIEWS}/restore"), json!({ "ids": [two] }))
        .await
        .refused(409, "LAB_CASE_DUPLICATE");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_case_to_review_counts_for_the_500() {
    let company = Company::new().await;
    let id = upload(&company, &pdf("")).await;
    read_done(&company, &id).await;
    sqlx::query(
        "INSERT INTO lab_case_reviews (id, tenant_id, object_id, file_name, content_type, \
           size_bytes, sha256, state, no_reading, created_by, read_by) \
         SELECT gen_random_uuid(), tenant_id, object_id, file_name, content_type, size_bytes, \
           encode(sha256(n::text::bytea), 'hex'), 'unread', 'cancelled', created_by, read_by \
         FROM lab_case_reviews, generate_series(1, 498) n WHERE tenant_id = $1",
    )
    .bind(company.id)
    .execute(&company.pool)
    .await
    .unwrap();
    upload(&company, &pdf("")).await;
    company.until(QUEUED, 0).await;
    let file = pdf("");
    company
        .post(REVIEWS, upload_body(&file))
        .await
        .refused(409, "LAB_CASES_FULL");
    let mut create = upload_body(&file);
    create["severe"] = json!(false);
    create["fields"] = json!([{ "field": "supplierName", "value": "Uno" }]);
    create["lines"] = json!([]);
    create["reading"] = Value::Null;
    company
        .post(CASES, create)
        .await
        .refused(409, "LAB_CASES_FULL");
    assert_eq!(calls_for(&file), 0);
    // Confirming one adds none.
    confirm(&company, &id, confirm_body("Uno", CUIT, "00000001"))
        .await
        .ok(201);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_case_to_review_does_not_exist_for_another_company() {
    let (a, b) = (Company::new().await, Company::new().await);
    let file = pdf("");
    let id = upload(&a, &file).await;
    read_done(&a, &id).await;
    let list = b.get(REVIEWS).await;
    assert_eq!(
        list.ok(200),
        &json!({ "reviews": [], "reading": 0, "toReview": 0 })
    );
    for path in [format!("{REVIEWS}/{id}"), format!("{REVIEWS}/{id}/file")] {
        b.get(&path).await.refused(404, "NOT_FOUND");
    }
    confirm(&b, &id, confirm_body("Uno", CUIT, "00000001"))
        .await
        .refused(404, "NOT_FOUND");
    b.post(&format!("{REVIEWS}/{id}/read"), json!({}))
        .await
        .refused(404, "NOT_FOUND");
    let out = b
        .post(&format!("{REVIEWS}/delete"), json!({ "ids": [id] }))
        .await;
    assert_eq!(out.ok(200)["changed"], 0);
    assert_eq!(a.get(REVIEWS).await.ok(200)["toReview"], 1);
    // The same file is another company's own.
    upload(&b, &file).await;
}

/// One deleted while it is read, and then refused without a charge, is not asked again.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn one_deleted_while_read_and_refused_is_cancelled_and_costs_nothing() {
    let company = Company::new().await;
    stub::release(false);
    in_use(&company, "hold/429").await;
    let file = pdf("");
    let id = upload(&company, &file).await;
    asked_for(&file).await;
    let ids = json!({ "ids": [id] });
    company
        .post(&format!("{REVIEWS}/delete"), ids.clone())
        .await
        .ok(200);
    stub::release(true);
    company.until(QUEUED, 0).await;
    company
        .post(&format!("{REVIEWS}/restore"), ids)
        .await
        .ok(200);
    assert_eq!(
        detail(&company, &id).await["summary"]["noReading"],
        "cancelled"
    );
    assert_eq!(calls_for(&file), 1);
    assert!(company.ledger().await.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_file_name_is_stored_without_characters_that_hide_or_reorder_text() {
    let company = Company::new().await;
    let dirty = "\u{202e}fac\u{200b}tu\u{2066}ra\u{2069}\u{feff}\u{7}.pdf";

    let mut body = upload_body(&pdf(""));
    body["fileName"] = json!(dirty);
    let out = company.post(REVIEWS, body).await;
    let id = out.ok(201)["summary"]["id"].as_str().unwrap().to_string();
    assert_eq!(out.body["summary"]["fileName"], "factura.pdf");
    read_done(&company, &id).await;

    let mut body = upload_body(&pdf(""));
    body["fileName"] = json!(dirty);
    body["severe"] = json!(false);
    body["fields"] = json!([{ "field": "supplierName", "value": "Uno" }]);
    body["lines"] = json!([]);
    body["reading"] = Value::Null;
    let out = company.post(CASES, body).await;
    assert_eq!(out.ok(201)["summary"]["fileName"], "factura.pdf");
}
