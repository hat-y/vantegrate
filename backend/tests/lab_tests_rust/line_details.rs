//! What of the lines failed, per version (S65), told by the detail of a test.

use serde_json::{Value, json};

use super::instructions::version;
use super::support::*;

/// What `read/good` reads, but the first line says 11 of another thing.
fn other_lines() -> Value {
    json!([
        { "lineNumber": 1, "code": "T-10", "description": "Clavos", "quantity": "11",
          "unit": "u", "unitPrice": "50", "vatRate": "21", "amount": "500" },
        { "lineNumber": 2, "code": "F-01", "description": "Flete", "quantity": "1",
          "unit": "sv", "unitPrice": "500", "vatRate": "21", "amount": "500" },
    ])
}

fn shown<'a>(detail: &'a Value, case: &Case) -> &'a Value {
    detail["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == case.id.as_str())
        .expect("the case is shown")
}

/// `(of the one in use, of each model tried by its id)`.
fn lines_of(case: &Value) -> (Value, Vec<(String, Value)>) {
    let mut models: Vec<(String, Value)> = case["models"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| (m["model"].as_str().unwrap().to_string(), m["lines"].clone()))
        .collect();
    models.sort_by(|a, b| a.0.cmp(&b.0));
    (case["usedLines"].clone(), models)
}

fn sorted(mut models: Vec<(String, Value)>) -> Vec<(String, Value)> {
    models.sort_by(|a, b| a.0.cmp(&b.0));
    models
}

/// S65: each version says its own, in the detail of the test and of the case.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn each_version_of_a_case_says_what_of_the_lines_it_failed() {
    let company = Company::new().await;
    let plain = company.case(41).await;
    let other = company.case_posted(42, false, &[], "", other_lines()).await;
    company.reserve(&[&plain, &other]).await;
    let models = company.models(&["read/good", "fail/nodoc"]).await;
    let test = company.start_many(&models).await;
    let done = company.ended(&test).await;

    let none = json!([]);
    let both = json!(["quantity", "description"]);
    let missing = json!(["missing"]);
    for (case, used, good) in [(&plain, &none, &none), (&other, &both, &both)] {
        let expected = (
            used.clone(),
            sorted(vec![
                (models[0].clone(), good.clone()),
                (models[1].clone(), missing.clone()),
            ]),
        );
        assert_eq!(lines_of(shown(&done, case)), expected);
        let detail = company.trials_of(&test, case).await;
        assert_eq!(lines_of(&detail["summary"]), expected);
    }
}

/// S65: both sides of a test of instructions have the same model and each says its own, out of
/// the first three readings, computed from what was already stored.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_test_of_instructions_tells_the_lines_of_each_side_from_its_first_three_readings() {
    let company = Company::new().await;
    let case = company.case_posted(43, false, &[], "", other_lines()).await;
    company.reserve(&[&case]).await;
    // A total read wrong, so it is also confirmed ten times.
    let id = version(&company, "Peor", "- STUB-READ-BADTOTAL").await;
    let body = json!({ "instructionsId": id, "group": "reserved", "maxCostCents": 500 });
    let created = company.post(TESTS, body).await;
    let test = created.ok(201)["id"].as_str().unwrap().to_string();
    let done = company.ended(&test).await;
    assert_eq!(done["summary"]["readingsTotal"], 26);
    let both = json!(["quantity", "description"]);
    let same = (both.clone(), vec![("read/good".to_string(), both.clone())]);
    assert_eq!(lines_of(shown(&done, &case)), same);

    // Other readings of the version tried, as if it had read them so when the test ran: the price
    // in one of the first three, the rate only in the confirmations.
    for (number, path, value) in [
        ("r.number = 2", "{0,unitPrice}", "\"1\""),
        ("r.number > 3", "{0,vatRate}", "\"10.5\""),
    ] {
        let sql = format!(
            "UPDATE lab_trials r SET lines = jsonb_set(r.lines, '{path}', '{value}') \
             WHERE r.tenant_id = $1 AND r.tried AND {number}"
        );
        let changed = sqlx::query(&sql)
            .bind(company.id)
            .execute(&company.pool)
            .await
            .unwrap();
        assert!(changed.rows_affected() > 0);
    }
    let done = company.test(&test).await;
    let tried = json!(["quantity", "unitPrice", "description"]);
    let expected = (both, vec![("read/good".to_string(), tried)]);
    assert_eq!(lines_of(shown(&done, &case)), expected);
    let detail = company.trials_of(&test, &case).await;
    assert_eq!(lines_of(&detail["summary"]), expected);
}
