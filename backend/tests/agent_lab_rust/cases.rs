//! Laboratorio → Casos (L4a, S18): every route asks the grant and the Arconte module. What the
//! cases do is in `arconte_intake_rust::lab_cases`, which has storage and documents.

use super::*;

const CASES: &str = "/api/v1/admin/lab/cases";
const LAB_TOOL: &str = "agent-lab";

fn routes() -> Vec<(Method, String, Option<Value>)> {
    let id = Uuid::now_v7();
    let ids = json!({ "ids": [id] });
    let create = json!({ "base64": "JVBERi0=", "fileName": "a.pdf", "severe": false,
        "fields": [], "lines": [], "reading": null });
    vec![
        (Method::GET, CASES.to_string(), None),
        (Method::GET, format!("{CASES}?deleted=true"), None),
        (Method::POST, CASES.to_string(), Some(create)),
        (Method::GET, format!("{CASES}/documents"), None),
        (
            Method::POST,
            format!("{CASES}/from-documents"),
            Some(json!({ "documentIds": [id], "severe": false })),
        ),
        (
            Method::POST,
            format!("{CASES}/group"),
            Some(json!({ "ids": [id], "group": "reserved" })),
        ),
        (Method::POST, format!("{CASES}/delete"), Some(ids.clone())),
        (Method::POST, format!("{CASES}/restore"), Some(ids)),
        (Method::GET, format!("{CASES}/{id}"), None),
        (
            Method::PATCH,
            format!("{CASES}/{id}"),
            Some(json!({ "revision": 1, "severe": true })),
        ),
        (Method::GET, format!("{CASES}/{id}/file"), None),
        (Method::GET, format!("{CASES}/{id}/fiscal-code"), None),
        (
            Method::GET,
            format!("{CASES}/reviews/{id}/fiscal-code"),
            None,
        ),
    ]
}

async fn refused_everywhere(t: &Tenant, token: &str, code: &str) {
    for (method, path, body) in routes() {
        let res = t.call(method.clone(), &path, Some(token), body).await;
        assert_eq!(res.status.as_u16(), 403, "{method} {path}: {}", res.body);
        assert_eq!(res.body["code"], code, "{method} {path}: {}", res.body);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_route_of_the_cases_asks_the_grant_of_the_laboratory() {
    let t = Tenant::new(&["arconte"]).await;
    let (_, token) = t.manager(&[]).await;
    refused_everywhere(&t, &token, "FORBIDDEN").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_route_of_the_cases_asks_the_arconte_module() {
    let t = Tenant::new(&["sellium-chat"]).await;
    let (_, token) = t.user(&[LAB_TOOL]).await;
    refused_everywhere(&t, &token, "MODULE_NOT_LICENSED").await;
}
