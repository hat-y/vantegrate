//! S47: which of the three grants each route of the Laboratory asks, over every route.

use reqwest::Method;
use serde_json::{Value, json};
use uuid::Uuid;

use super::stub;
use super::support::*;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Needs {
    /// `tool.agent-lab:execute`.
    Lab,
    /// And `tool.agent-lab-run:execute`.
    Run,
    /// And `tool.agent-lab-settings:execute`.
    Settings,
}

/// Every route, with a body that neither spends nor changes anything once let through.
fn routes() -> Vec<(Method, String, Option<Value>, Needs)> {
    use Needs::{Lab, Run, Settings};
    const L: &str = "/api/v1/admin/lab";
    let id = Uuid::now_v7();
    let (get, post) = (Method::GET, Method::POST);
    let ids = json!({ "ids": [id] });
    let test = json!({ "models": ["read/good"], "group": "reserved", "maxCostCents": 100 });
    let settings = json!({ "monthlyCapCents": 1, "warnAtPercent": 0, "credential": null,
        "maxTestCents": 500, "marginPoints": 10 });
    let file = json!({ "base64": "aG9sYQ==", "fileName": "a.txt" });
    let mut create = file.clone();
    for (k, v) in [
        ("severe", json!(false)),
        ("fields", json!([])),
        ("lines", json!([])),
        ("reading", Value::Null),
    ] {
        create[k] = v;
    }
    let confirm = json!({ "severe": false, "fields": [], "lines": [] });
    let at = |path: &str| format!("{L}{path}");
    vec![
        (get.clone(), at("/agents"), None, Lab),
        (get.clone(), at("/settings"), None, Lab),
        (Method::PUT, at("/settings"), Some(settings), Settings),
        (get.clone(), at("/models"), None, Lab),
        (
            post.clone(),
            at("/arconte/read"),
            Some(json!({ "base64": "aG9sYQ==", "model": "read/good", "compare": false })),
            Run,
        ),
        (get.clone(), at("/cases"), None, Lab),
        (post.clone(), at("/cases"), Some(create), Lab),
        (get.clone(), at("/cases/documents"), None, Lab),
        (
            post.clone(),
            at("/cases/from-documents"),
            Some(json!({ "documentIds": [], "severe": false })),
            Lab,
        ),
        (
            post.clone(),
            at("/cases/group"),
            Some(json!({ "ids": [id], "group": "reserved" })),
            Lab,
        ),
        (post.clone(), at("/cases/delete"), Some(ids.clone()), Lab),
        (post.clone(), at("/cases/restore"), Some(ids.clone()), Lab),
        (get.clone(), at(&format!("/cases/{id}")), None, Lab),
        (
            Method::PATCH,
            at(&format!("/cases/{id}")),
            Some(json!({ "revision": 1 })),
            Lab,
        ),
        (get.clone(), at(&format!("/cases/{id}/file")), None, Lab),
        (get.clone(), at("/cases/reviews"), None, Lab),
        (post.clone(), at("/cases/reviews"), Some(file), Run),
        (
            post.clone(),
            at("/cases/reviews/delete"),
            Some(ids.clone()),
            Lab,
        ),
        (post.clone(), at("/cases/reviews/restore"), Some(ids), Lab),
        (get.clone(), at(&format!("/cases/reviews/{id}")), None, Lab),
        (
            get.clone(),
            at(&format!("/cases/reviews/{id}/file")),
            None,
            Lab,
        ),
        (
            post.clone(),
            at(&format!("/cases/reviews/{id}/read")),
            Some(json!({})),
            Run,
        ),
        (
            post.clone(),
            at(&format!("/cases/reviews/{id}/confirm")),
            Some(confirm),
            Lab,
        ),
        (get.clone(), at("/tests"), None, Lab),
        (post.clone(), at("/tests"), Some(test.clone()), Run),
        (post.clone(), at("/tests/estimate"), Some(test), Run),
        (get.clone(), at(&format!("/tests/{id}")), None, Lab),
        (
            post.clone(),
            at(&format!("/tests/{id}/stop")),
            Some(json!({})),
            Run,
        ),
        (
            get.clone(),
            at(&format!("/tests/{id}/cases/{id}")),
            None,
            Lab,
        ),
        (get.clone(), at("/instructions"), None, Lab),
        (
            post.clone(),
            at("/instructions"),
            Some(json!({ "name": "" })),
            Lab,
        ),
        (get, at(&format!("/instructions/{id}")), None, Lab),
        (
            Method::PUT,
            at(&format!("/instructions/{id}")),
            Some(json!({ "name": "A", "rules": "- r", "revision": 0 })),
            Lab,
        ),
        (
            post.clone(),
            at(&format!("/instructions/{id}/delete")),
            Some(json!({})),
            Lab,
        ),
        (
            post.clone(),
            at(&format!("/instructions/{id}/restore")),
            Some(json!({})),
            Lab,
        ),
        (
            post,
            at("/arconte/read"),
            Some(json!({ "base64": "aG9sYQ==", "rules": "- r", "compare": false })),
            Run,
        ),
    ]
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and MinIO"]
async fn each_route_asks_its_grants() {
    let company = Company::new().await;
    let people: [(&[&str], &[Needs]); 6] = [
        (&[], &[]),
        (&[LAB], &[Needs::Lab]),
        (&[LAB, RUN], &[Needs::Lab, Needs::Run]),
        (&[LAB, SET], &[Needs::Lab, Needs::Settings]),
        // The new ones are nothing without the first.
        (&[RUN, SET], &[]),
        (&["setup:manage"], &[]),
    ];
    let mut wrong = Vec::new();
    for (grants, may) in people {
        let token = company.user(grants).await;
        for (method, path, body, needs) in routes() {
            let res = company
                .call(method.clone(), &path, Some(&token), body)
                .await;
            let refused = res.status.as_u16() == 403 && res.body["code"] == "FORBIDDEN";
            // Bringing documents of Arconte also asks to read them, which nobody here may.
            let documents = path.ends_with("documents");
            if refused == may.contains(&needs) && !(documents && refused) {
                wrong.push(format!("{grants:?} {method} {path} -> {}", res.status));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
    for table in [
        "lab_tests",
        "lab_cases",
        "lab_case_reviews",
        "lab_settings",
        "lab_instructions",
        "jobs",
    ] {
        let sql = format!("SELECT count(*) FROM {table} WHERE tenant_id = $1");
        assert_eq!(company.count(&sql).await, 0, "{table}");
    }
    assert!(stub::requests_for(b"hola").is_empty());
}
