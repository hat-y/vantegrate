//! The tests of instructions (S52, S53): the rules of a version against today's, both with the
//! model in use.

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};

use super::instructions::{INSTRUCTIONS, mark, pointer, put, rules_of_today, version};
use super::stub;
use super::support::*;

/// The stand-in misreads the total of whoever is asked with these words.
const WORSE: &str = "- STUB-READ-BADTOTAL";

fn start_body(instructions: &str) -> Value {
    json!({ "instructionsId": instructions, "group": "reserved", "maxCostCents": 500 })
}

async fn start_with(company: &Company, instructions: &str) -> Value {
    let out = company.post(TESTS, start_body(instructions)).await;
    out.ok(201).clone()
}

/// The prompts sent about the case, oldest first.
fn prompts(case: &Case) -> Vec<String> {
    stub::requests_for(&case.file)
        .iter()
        .map(|r| r["prompt"].as_str().unwrap().to_string())
        .collect()
}

/// `(sent with the rules of today, sent with `rules`)`, checking the answer format of both.
fn sides(case: &Case, today: &str, rules: &str) -> (usize, usize) {
    let (mut current, mut tried, mut formats) = (0, 0, Vec::new());
    for prompt in prompts(case) {
        let format = if let Some(format) = prompt.strip_suffix(rules) {
            tried += 1;
            format
        } else {
            current += 1;
            prompt.strip_suffix(today).expect("neither rules")
        };
        formats.push(format.to_string());
    }
    formats.dedup();
    assert_eq!(formats.len(), 1, "one answer format for both");
    assert!(formats[0].starts_with("Sos Arconte"), "{}", formats[0]);
    assert!(formats[0].ends_with("\nReglas:\n"), "{}", formats[0]);
    (current, tried)
}

async fn use_model(company: &Company, model: &str) {
    sqlx::query("UPDATE arconte_settings SET reading_models = ARRAY[$2] WHERE tenant_id = $1")
        .bind(company.id)
        .bind(model)
        .execute(&company.pool)
        .await
        .unwrap();
}

/// S52: the instructions or the model, never both and never none.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_test_changes_the_instructions_or_the_model_never_both_nor_none() {
    let company = Company::new().await;
    let case = company.case(31).await;
    company.reserve(&[&case]).await;
    let model = company.model("read/good").await;
    let id = version(&company, "A", "- r").await;
    let deleted = version(&company, "B", "- r").await;
    mark(&company, &deleted, "delete").await.ok(200);
    let unknown = uuid::Uuid::now_v7().to_string();
    let refused = [
        (
            json!({ "instructionsId": id, "models": [model] }),
            "/instructionsId",
        ),
        (
            json!({ "instructionsId": id, "model": model }),
            "/instructionsId",
        ),
        (
            json!({ "instructionsId": id, "models": [] }),
            "/instructionsId",
        ),
        (json!({}), "/models"),
        (json!({ "instructionsId": unknown }), "/instructionsId"),
        (json!({ "instructionsId": "nope" }), "/instructionsId"),
        (json!({ "instructionsId": deleted }), "/instructionsId"),
    ];
    for path in [TESTS.to_string(), format!("{TESTS}/estimate")] {
        for (body, at) in &refused {
            // The estimate never had the field of the first version.
            if path != TESTS && body.get("model").is_some() {
                continue;
            }
            let mut body = body.clone();
            body["group"] = json!("reserved");
            body["maxCostCents"] = json!(500);
            let out = company.post(&path, body.clone()).await;
            assert_eq!(pointer(&out), *at, "{path} {body}");
        }
    }
    let tests = "SELECT count(*) FROM lab_tests WHERE tenant_id = $1";
    assert_eq!(company.count(tests).await, 0);
    assert!(prompts(&case).is_empty());

    let path = format!("{TESTS}/estimate");
    let out = company.post(&path, start_body(&id)).await;
    let out = out.ok(200);
    assert_eq!(
        (&out["cases"], &out["readings"]),
        (&json!(1), &json!(6)),
        "{out}"
    );
    let rows: Vec<(&Value, &Value)> = out["models"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| (&m["model"], &m["inUse"]))
        .collect();
    let used = json!("read/good");
    assert_eq!(rows, [(&used, &json!(true)), (&used, &json!(false))]);
}

/// S52, S53: both sides read with the model in use, each with its rules, and everything else is a
/// test like any other.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_test_of_instructions_reads_with_the_model_in_use_and_each_side_its_rules() {
    let company = Company::new().await;
    let today = rules_of_today(&company).await;
    let case = company.case(32).await;
    company.reserve(&[&case]).await;
    let id = version(&company, "Peor", WORSE).await;

    let created = start_with(&company, &id).await;
    let instructions = json!({ "id": id, "name": "Peor" });
    assert_eq!(created["instructions"], instructions);
    assert_eq!(
        (
            &created["usedModel"],
            &created["triedModel"],
            &created["readingsTotal"]
        ),
        (&json!("read/good"), &json!("read/good"), &json!(6))
    );
    assert_eq!(
        created["models"],
        json!([{ "model": "read/good", "verdict": null, "reason": null }])
    );
    let test = created["id"].as_str().unwrap();
    let done = company.ended(test).await;

    assert_eq!(sides(&case, &today, WORSE), (13, 13));
    assert_eq!(calls(&case, "read/good"), 26);
    assert_eq!(
        (&done["summary"]["verdict"], &done["summary"]["reason"]),
        (&json!("worse"), &json!("serious-failure"))
    );
    assert_eq!(done["cases"][0]["usedFailed"], json!([]));
    assert_eq!(done["cases"][0]["triedFailed"], json!(["totalAmount"]));
    assert_eq!(done["summary"]["instructions"], instructions);
    assert_eq!(
        done["instructionsRules"],
        json!({ "tried": WORSE, "current": today })
    );
    let ledger = company.ledger().await;
    assert_eq!(ledger.len(), 26);
    assert!(
        ledger
            .iter()
            .all(|r| r.3 == "read/good" && r.2 == "arconte")
    );

    let list = company.get(INSTRUCTIONS).await;
    let last = &list.ok(200)["versions"][0]["lastTest"];
    assert_eq!(
        (&last["id"], &last["status"], &last["verdict"]),
        (&json!(test), &json!("finished"), &json!("worse"))
    );
    assert!(last["createdAt"].is_string());

    // A test of models says it is one.
    let model = company.model("read/good").await;
    let plain = company.start(&model).await;
    let plain = company.ended(&plain).await;
    assert_eq!(plain["summary"]["instructions"], Value::Null);
    assert_eq!(plain["instructionsRules"], Value::Null);
}

/// S53: what is edited, deleted or deployed afterwards changes nothing: the readings still to be
/// made and what is shown come from the copies.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_test_reads_and_shows_the_rules_it_copied_when_it_started() {
    let company = Company::new().await;
    let today = rules_of_today(&company).await;
    use_model(&company, "hold/good").await;
    let case = company.case(33).await;
    company.reserve(&[&case]).await;
    let id = version(&company, "Original", "- la original").await;
    stub::release(false);
    let test = start_with(&company, &id).await["id"]
        .as_str()
        .unwrap()
        .to_string();
    asked(&case, 4).await;

    let edit = json!({ "name": "Editada", "rules": "- la editada", "revision": 0 });
    put(&company, &id, edit).await.ok(200);
    mark(&company, &id, "delete").await.ok(200);
    // As a deploy that changed the rules of today would see it: the constant is no longer what the
    // test copied.
    sqlx::query("UPDATE lab_tests SET current_rules = '- las de antes' WHERE tenant_id = $1")
        .bind(company.id)
        .execute(&company.pool)
        .await
        .unwrap();
    stub::release(true);
    let done = company.ended(&test).await;

    let sent = prompts(&case);
    let ending = |rules: &str| sent.iter().filter(|p| p.ends_with(rules)).count();
    assert_eq!(
        (
            ending(&today),
            ending("- las de antes"),
            ending("- la original")
        ),
        (2, 1, 3),
        "{sent:#?}"
    );
    assert_eq!(done["summary"]["instructions"]["name"], "Original");
    assert_eq!(
        done["instructionsRules"],
        json!({ "tried": "- la original", "current": "- las de antes" })
    );
}

/// S24, S52: a slice that is gone is not asked again in a test of instructions either.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_restart_in_the_middle_of_a_test_of_instructions_repeats_no_reading() {
    let company = Company::new().await;
    let today = rules_of_today(&company).await;
    use_model(&company, "hold/good").await;
    let case = company.case(34).await;
    company.reserve(&[&case]).await;
    let id = version(&company, "A", "- otra regla").await;
    stub::release(false);
    let test = start_with(&company, &id).await["id"]
        .as_str()
        .unwrap()
        .to_string();
    asked(&case, 4).await;
    let dead = sqlx::query(
        "UPDATE jobs SET state = 'done', locked_until = NULL \
         WHERE tenant_id = $1 AND queue = 'lab.tests' AND state IN ('running', 'pending')",
    )
    .bind(company.id)
    .execute(&company.pool)
    .await
    .unwrap();
    assert_eq!(dead.rows_affected(), 1);
    company.get(TESTS).await.ok(200);
    asked(&case, 6).await;
    stub::release(true);
    let done = company.ended(&test).await;

    assert_eq!(sides(&case, &today, "- otra regla"), (3, 3));
    assert_eq!(done["summary"]["status"], "finished");
    assert_eq!(done["summary"]["unknownCosts"], 4);
    assert_eq!(company.ledger().await.len(), 6);
    let denied = company
        .call(Method::GET, INSTRUCTIONS, None, None)
        .await
        .status;
    assert_eq!(denied, StatusCode::UNAUTHORIZED);
}

/// S50: a test starts only from a version of its own company.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_version_of_another_company_starts_no_test() {
    let (mine, other) = (Company::new().await, Company::new().await);
    let id = version(&mine, "A", "- r").await;
    let case = other.case(30).await;
    other.reserve(&[&case]).await;
    let refused = other.post(TESTS, start_body(&id)).await;
    assert_eq!(pointer(&refused), "/instructionsId");
}
