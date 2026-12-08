//! Saved list views (T10d2, T27): TS routes 22-25 (`/api/objects/:apiName/views`), the shapes and
//! codes both targets share. Expectations come from braviktools-back
//! `custom-objects/view-preferences.{routes,service,schema}.ts`. The differences (ADR-0001 D33:
//! object `read` capability, views scoped to (caller, object), ETag/If-Match, field-level
//! security, the per-pair limit) are not asserted here; `records_rust::views` covers them. The
//! tests use the system object `Customer` (see `records`).

use crate::adapter::Adapter;
use crate::groups::{admin_token, call};
use crate::records::customer;
use reqwest::Method;
use serde_json::{Value, json};

const VIEWS: &str = "/api/objects/Customer/views";

fn ids(listed: &Value) -> Vec<String> {
    listed["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|v| v["id"].as_str().expect("id").to_string())
        .collect()
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn a_view_is_created_listed_patched_and_deleted() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    let (_, actor) = customer(&a, &admin).await;

    let body = json!({ "columns": ["Name"], "page_size": 30 });
    let made = call(&a, Method::POST, VIEWS, &actor, Some(body)).await;
    assert_eq!(made.status, 201, "{}", made.body);
    let v = &made.body;
    let id = v["id"].as_str().expect("id").to_string();
    a.assert_id(&id);
    assert_eq!(v["objectApiName"], "Customer", "{v}");
    assert_eq!(v["columns"], json!(["Name"]), "{v}");
    assert_eq!(
        v["filters"],
        json!({ "logic": "and", "clauses": [] }),
        "{v}"
    );
    assert_eq!(v["sort"], json!([]), "{v}");
    assert_eq!(
        (&v["density"], &v["pageSize"]),
        (&json!("comfortable"), &json!(30)),
        "{v}"
    );
    assert_eq!(v["isDefault"], false, "{v}");

    let listed = call(&a, Method::GET, VIEWS, &actor, None).await;
    assert_eq!(listed.status, 200, "{}", listed.body);
    assert!(ids(&listed.body).contains(&id), "{}", listed.body);

    let path = format!("{VIEWS}/{id}");
    let patched = call(
        &a,
        Method::PATCH,
        &path,
        &actor,
        Some(json!({ "is_default": true })),
    )
    .await;
    assert_eq!(patched.status, 200, "{}", patched.body);
    assert_eq!(patched.body["isDefault"], true, "{}", patched.body);
    assert_eq!(patched.body["pageSize"], 30, "{}", patched.body);

    let gone = call(&a, Method::DELETE, &path, &actor, None).await;
    assert_eq!(gone.status, 204, "{}", gone.body);
    let listed = call(&a, Method::GET, VIEWS, &actor, None).await;
    assert!(!ids(&listed.body).contains(&id), "{}", listed.body);
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn invalid_views_and_missing_ones_have_the_ts_codes() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    let (_, actor) = customer(&a, &admin).await;
    for (body, code) in [
        (json!({ "page_size": 5 }), "VIEW_VALUE_INVALID"),
        (json!({ "density": "cozy" }), "VIEW_VALUE_INVALID"),
        (json!({ "columns": ["Nope__c"] }), "VIEW_FIELD_UNKNOWN"),
        (
            json!({ "filters": [{ "field": "Name", "operator": "gt", "value": "a" }] }),
            "VIEW_OPERATOR_UNSUPPORTED",
        ),
    ] {
        let res = call(&a, Method::POST, VIEWS, &actor, Some(body.clone())).await;
        a.assert_error(&res, 422, code);
    }
    // Other tests may store views for the same actor concurrently (TS): look for the rejected
    // values instead of comparing whole lists.
    let listed = call(&a, Method::GET, VIEWS, &actor, None).await;
    let items = listed.body["items"].as_array().expect("items");
    assert!(
        !items.iter().any(|v| v["pageSize"] == 5
            || v["density"] == "cozy"
            || v["columns"].to_string().contains("Nope")
            || v["filters"].to_string().contains("\"gt\"")),
        "nothing stored: {}",
        listed.body
    );

    let ghost = format!("{VIEWS}/{}", uuid::Uuid::now_v7());
    let res = call(
        &a,
        Method::PATCH,
        &ghost,
        &actor,
        Some(json!({ "page_size": 20 })),
    )
    .await;
    a.assert_error(&res, 404, "VIEW_PREFERENCE_NOT_FOUND");
    let res = call(&a, Method::DELETE, &ghost, &actor, None).await;
    a.assert_error(&res, 404, "VIEW_PREFERENCE_NOT_FOUND");
    let res = call(&a, Method::GET, "/api/objects/Nope__c/views", &actor, None).await;
    a.assert_error(&res, 404, "OBJECT_NOT_FOUND");
}
