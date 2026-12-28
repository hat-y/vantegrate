//! Who may, what is refused, and that a company never sees the tests of another.

use reqwest::Method;
use serde_json::json;

use super::stub;
use super::support::*;

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn every_route_needs_the_grant_and_the_module() {
    let company = Company::new().await;
    let other = company.user(&["tool.vantios-models:execute"]).await;
    let manager = company.user(&["setup:manage"]).await;
    let unlicensed = Company::bare(&[]).await;
    let theirs = unlicensed.user(&[LAB, RUN]).await;
    let id = uuid::Uuid::now_v7();
    let routes = [
        (Method::GET, TESTS.to_string()),
        (Method::POST, TESTS.to_string()),
        (Method::GET, format!("{TESTS}/{id}")),
        (Method::POST, format!("{TESTS}/{id}/stop")),
        (Method::GET, format!("{TESTS}/{id}/cases/{id}")),
        (Method::POST, format!("{TESTS}/estimate")),
    ];
    let body = json!({ "model": "read/good", "models": ["read/good"], "group": "reserved",
        "maxCostCents": 100 });
    for (method, path) in routes {
        let send = (method == Method::POST).then(|| body.clone());
        for token in [&other, &manager] {
            company
                .call(method.clone(), &path, Some(token), send.clone())
                .await
                .refused(403, "FORBIDDEN");
        }
        unlicensed
            .call(method.clone(), &path, Some(&theirs), send.clone())
            .await
            .refused(403, "MODULE_NOT_LICENSED");
        let nobody = company.call(method, &path, None, send).await;
        assert_eq!(nobody.status.as_u16(), 401);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_test_that_cannot_start_leaves_nothing() {
    let company = Company::new().await;
    let tried = company.model("read/good").await;
    company
        .create(&tried, "reserved", 500)
        .await
        .refused(409, "LAB_NO_CASES");
    let case = company.case(21).await;
    // The only case is in «Para mejorar».
    company
        .create(&tried, "reserved", 500)
        .await
        .refused(409, "LAB_NO_CASES");
    company.reserve(&[&case]).await;
    for (model, max, pointer) in [
        ("", 500, "/model"),
        ("a\u{0}b", 500, "/model"),
        (tried.as_str(), 9, "/maxCostCents"),
        (tried.as_str(), 501, "/maxCostCents"),
    ] {
        let out = company.create(model, "reserved", max).await;
        let problem = out.refused(422, "VALIDATION_ERROR");
        assert_eq!(problem["errors"][0]["pointer"], pointer, "{model} {max}");
    }
    let long = "x".repeat(201);
    company
        .create(&long, "reserved", 500)
        .await
        .refused(422, "VALIDATION_ERROR");
    for table in ["lab_tests", "lab_trials", "jobs"] {
        let sql = format!("SELECT count(*) FROM {table} WHERE tenant_id = $1");
        assert_eq!(company.count(&sql).await, 0, "{table}");
    }
    assert!(stub::requests_for(&case.file).is_empty());
    // The bounds of the maximum are allowed.
    company.create(&tried, "reserved", 10).await.ok(201);
}

/// S22: one running test per company, also when two are asked together.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn two_tests_asked_together_start_one() {
    let company = Company::new().await;
    let case = company.case(22).await;
    company.reserve(&[&case]).await;
    stub::release(false);
    let tried = company.model("hold/good").await;
    // One asks as the first version did and the other as this one does.
    let body = json!({ "models": [tried], "caseIds": [case.id], "maxCostCents": 500 });
    let (one, two) = tokio::join!(
        company.create(&tried, "reserved", 500),
        company.post(TESTS, body)
    );
    let mut answers = [one, two];
    answers.sort_by_key(|r| r.status.as_u16());
    let id = answers[0].ok(201)["id"].as_str().unwrap().to_string();
    answers[1].refused(409, "LAB_TEST_RUNNING");
    assert_eq!(
        company
            .count("SELECT count(*) FROM lab_tests WHERE tenant_id = $1")
            .await,
        1
    );
    stub::release(true);
    company.ended(&id).await;
    assert_eq!(stub::requests_for(&case.file).len(), 6);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn a_test_of_one_company_does_not_exist_for_another() {
    let (a, b) = (Company::new().await, Company::new().await);
    let case = a.case(23).await;
    a.reserve(&[&case]).await;
    let id = a.start("read/good").await;
    a.ended(&id).await;

    assert_eq!(b.get(TESTS).await.ok(200), &json!({ "tests": [] }));
    for path in [
        format!("{TESTS}/{id}"),
        format!("{TESTS}/{id}/cases/{}", case.id),
        format!("{TESTS}/not-an-id"),
    ] {
        b.get(&path).await.refused(404, "NOT_FOUND");
    }
    b.post(&format!("{TESTS}/{id}/stop"), json!({}))
        .await
        .refused(404, "NOT_FOUND");
    let other = uuid::Uuid::now_v7();
    a.get(&format!("{TESTS}/{id}/cases/{other}"))
        .await
        .refused(404, "NOT_FOUND");
    // The host decides the company: a token of A is no use on B.
    let res = b.call(Method::GET, TESTS, Some(&a.token), None).await;
    res.refused(401, "UNAUTHORIZED");
}
