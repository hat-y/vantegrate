//! Record shares and sharing rules (T9d): TS routes 19-26 (`/api/objects/:apiName/records/:id/shares`
//! and `/api/objects/:apiName/sharing-rules`), the shapes and codes that exist on both targets.
//! Expectations come from braviktools-back `record-sharing/{routes,sharingService}.ts`. The
//! differences (ADR-0001 D30: criteria as a list, 400 for an unknown share user, role targets by key and
//! `role_and_subordinates`, ids scoped to the object, a real 404 for a missing rule, the
//! visibility effects) are not asserted here: the adapter hides the shapes and `records_rust`
//! covers the rest. The tests use the system object `Customer` (see `records`).

use crate::adapter::{Adapter, Req};
use crate::groups::{admin_token, call};
use crate::records::{create, customer};
use reqwest::Method;
use serde_json::json;

const RECORDS: &str = "/api/objects/Customer/records";
const RULES: &str = "/api/objects/Customer/sharing-rules";

/// A freshly registered user of the target and its id.
async fn new_user(a: &Adapter, admin: &str) -> String {
    let identifier = a.unique_identifier("shr");
    let body = a.register_body(&identifier, "Sharing-Pass-1!", "Share target");
    let res = call(a, Method::POST, "/api/auth/register", admin, Some(body)).await;
    assert_eq!(res.status, 201, "{}", res.body);
    res.body["id"].as_str().expect("id").to_string()
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn a_record_is_shared_listed_and_unshared() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    let (_, actor) = customer(&a, &admin).await;
    let target = new_user(&a, &admin).await;
    let made = create(&a, &actor, json!({ "Name": "Shared" })).await;
    assert_eq!(made.status, 201, "{}", made.body);
    let id = made.body["id"].as_str().unwrap().to_string();
    let path = format!("{RECORDS}/{id}/shares");

    let body = json!({ "userId": target, "accessLevel": "read" });
    let shared = call(&a, Method::POST, &path, &actor, Some(body.clone())).await;
    assert_eq!(shared.status, 201, "{}", shared.body);
    let s = &shared.body["share"];
    a.assert_id(s["id"].as_str().expect("id"));
    assert_eq!((&s["recordId"], &s["userId"]), (&json!(id), &json!(target)));
    assert_eq!(s["accessLevel"], "read", "{s}");
    assert!(
        s["sharedAt"].as_str().is_some_and(|d| d.contains('T')),
        "{s}"
    );

    let dup = call(&a, Method::POST, &path, &actor, Some(body)).await;
    a.assert_error(&dup, 409, "SHARE_ALREADY_EXISTS");
    let ghost = json!({ "userId": uuid::Uuid::now_v7().to_string(), "accessLevel": "read" });
    let unknown = call(&a, Method::POST, &path, &actor, Some(ghost)).await;
    a.assert_unknown_share_target(&unknown);

    let listed = call(&a, Method::GET, &path, &actor, None).await;
    assert_eq!(listed.status, 200, "{}", listed.body);
    let rows = listed.body["shares"].as_array().expect("shares");
    assert_eq!(rows.len(), 1, "{}", listed.body);
    assert_eq!(rows[0]["userId"], json!(target));
    assert_eq!(rows[0]["accessLevel"], "read");
    assert_eq!(rows[0]["user"]["displayName"], "Share target");

    let one = format!("{path}/{target}");
    assert_eq!(
        call(&a, Method::DELETE, &one, &actor, None).await.status,
        204
    );
    let again = call(&a, Method::DELETE, &one, &actor, None).await;
    a.assert_error(&again, 404, "SHARE_NOT_FOUND");
    let listed = call(&a, Method::GET, &path, &actor, None).await;
    assert_eq!(listed.body["shares"], json!([]));

    // No session: 401 on all three routes.
    for (method, p) in [
        (Method::POST, path.clone()),
        (Method::GET, path.clone()),
        (Method::DELETE, one.clone()),
    ] {
        let req = Req {
            json: Some(json!({ "userId": target, "accessLevel": "read" })),
            ..Req::default()
        };
        let res = a.send(method, &p, req).await;
        a.assert_error(&res, 401, "UNAUTHORIZED");
    }
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn a_sharing_rule_is_created_read_updated_and_deleted() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    customer(&a, &admin).await;
    let target = new_user(&a, &admin).await;
    let body = a.rule_body("VIP to target", "Name", "VIP", &target);

    let made = call(&a, Method::POST, RULES, &admin, Some(body.clone())).await;
    assert_eq!(made.status, 201, "{}", made.body);
    let rule = &made.body["rule"];
    let id = rule["id"].as_str().expect("id").to_string();
    a.assert_id(&id);
    assert_eq!(rule["name"], "VIP to target");
    assert_eq!(rule["sharedWithType"], "user", "{rule}");
    assert_eq!(rule["sharedWithId"], json!(target), "{rule}");
    assert_eq!(rule["accessLevel"], "read");
    assert_eq!(rule["active"], true);

    let ghost = a.rule_body("ghost", "Name", "VIP", &uuid::Uuid::now_v7().to_string());
    let unknown = call(&a, Method::POST, RULES, &admin, Some(ghost)).await;
    a.assert_error(&unknown, 400, "UNKNOWN_TARGET");

    let listed = call(&a, Method::GET, RULES, &admin, None).await;
    assert_eq!(listed.status, 200, "{}", listed.body);
    let rules = listed.body["rules"].as_array().expect("rules");
    assert!(
        rules.iter().any(|r| r["id"] == json!(id)),
        "{}",
        listed.body
    );

    let path = format!("{RULES}/{id}");
    let got = call(&a, Method::GET, &path, &admin, None).await;
    assert_eq!(got.status, 200, "{}", got.body);
    assert_eq!(got.body["rule"]["id"], json!(id));

    let patch = json!({ "accessLevel": "edit" });
    let put = call(&a, Method::PUT, &path, &admin, Some(patch)).await;
    assert_eq!(put.status, 200, "{}", put.body);
    assert_eq!(put.body["rule"]["accessLevel"], "edit");
    assert_eq!(
        put.body["rule"]["name"], "VIP to target",
        "absent members stay"
    );

    assert_eq!(
        call(&a, Method::DELETE, &path, &admin, None).await.status,
        204
    );
    let again = call(&a, Method::DELETE, &path, &admin, None).await;
    a.assert_error(&again, 404, "RULE_NOT_FOUND");
    let patch = json!({ "accessLevel": "read" });
    let put = call(&a, Method::PUT, &path, &admin, Some(patch)).await;
    a.assert_error(&put, 404, "RULE_NOT_FOUND");
    a.assert_rule_missing(&call(&a, Method::GET, &path, &admin, None).await);

    // No session: 401 on all five routes.
    for (method, p) in [
        (Method::POST, RULES.to_string()),
        (Method::GET, RULES.to_string()),
        (Method::GET, path.clone()),
        (Method::PUT, path.clone()),
        (Method::DELETE, path.clone()),
    ] {
        let req = Req {
            json: Some(body.clone()),
            ..Req::default()
        };
        let res = a.send(method, &p, req).await;
        a.assert_error(&res, 401, "UNAUTHORIZED");
    }
}
