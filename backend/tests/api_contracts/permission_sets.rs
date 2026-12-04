//! Permission sets and user assignments (T9b2): TS routes 5-10 (`/api/permission-sets...`) and
//! 27-30 (`GET /api/users`, `/api/users/:id/permission-sets/:key`), the ones that exist on both
//! targets. Expectations come from braviktools-back `src/modules/permission-sets`; the only
//! differences (ADR-0001 D24: `username` vs `email`, role of a fresh user) are in the adapter.
//! Grants are `resource:action` strings on both targets (S21 only changes the storage).

use crate::adapter::{Adapter, Req, Response};
use crate::auth::{login, login_as_user, registered_user};
use reqwest::Method;
use serde_json::{Value, json};

async fn admin_token(a: &Adapter) -> String {
    let res = login(a).await;
    res.body["accessToken"]
        .as_str()
        .expect("accessToken")
        .to_string()
}

async fn call(
    a: &Adapter,
    method: Method,
    path: &str,
    token: &str,
    body: Option<Value>,
) -> Response {
    let req = Req {
        json: body,
        bearer: Some(token),
        ..Req::default()
    };
    a.send(method, path, req).await
}

fn fresh_key() -> String {
    format!("ps-{}", &uuid::Uuid::now_v7().simple().to_string()[16..])
}

async fn create_set(a: &Adapter, token: &str, key: &str, grants: Value) -> Response {
    let body = json!({ "key": key, "label": "Contract set", "description": "d", "grants": grants });
    call(a, Method::POST, "/api/permission-sets", token, Some(body)).await
}

fn sorted_grants(set: &Value) -> Vec<String> {
    let mut g: Vec<String> = set["grants"]
        .as_array()
        .unwrap_or_else(|| panic!("grants in {set}"))
        .iter()
        .map(|v| v.as_str().expect("grant string").to_string())
        .collect();
    g.sort();
    g
}

fn assert_set_shape(a: &Adapter, set: &Value, key: &str) {
    a.assert_id(set["id"].as_str().expect("id"));
    assert_eq!(set["key"], key, "{set}");
    for m in ["createdAt", "updatedAt"] {
        assert!(
            set[m].as_str().is_some_and(|d| d.contains('T')),
            "{m}: {set}"
        );
    }
    for m in ["createdBy", "lastModifiedBy"] {
        assert!(set[m].as_str().is_some_and(|n| !n.is_empty()), "{m}: {set}");
    }
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn a_permission_set_is_created_read_listed_updated_and_deleted() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let key = fresh_key();
    let path = format!("/api/permission-sets/{key}");

    let res = create_set(
        &a,
        &t,
        &key,
        json!(["customers:read", "customers.name:read"]),
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
    assert_set_shape(&a, &res.body, &key);
    assert_eq!(
        (&res.body["label"], &res.body["description"]),
        (&json!("Contract set"), &json!("d"))
    );
    assert_eq!(
        sorted_grants(&res.body),
        ["customers.name:read", "customers:read"]
    );

    let one = call(&a, Method::GET, &path, &t, None).await;
    assert_eq!(
        (one.status, &one.body["id"]),
        (200, &res.body["id"]),
        "{}",
        one.body
    );
    let list = call(&a, Method::GET, "/api/permission-sets", &t, None).await;
    assert_eq!(list.status, 200);
    let listed = list.body.as_array().expect("array of sets");
    assert!(listed.iter().any(|s| s["key"] == key.as_str()));

    // PUT changes only what it names: the label here, then the grants.
    let res = call(
        &a,
        Method::PUT,
        &path,
        &t,
        Some(json!({ "label": "Renamed" })),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body["label"], "Renamed");
    assert_eq!(
        sorted_grants(&res.body),
        ["customers.name:read", "customers:read"]
    );
    let res = call(
        &a,
        Method::PUT,
        &path,
        &t,
        Some(json!({ "grants": ["orders:read"] })),
    )
    .await;
    assert_eq!(sorted_grants(&res.body), ["orders:read"], "{}", res.body);
    assert_eq!(res.body["label"], "Renamed");

    let res = call(&a, Method::DELETE, &path, &t, None).await;
    assert_eq!(res.status, 204, "{}", res.body);
    a.assert_error(
        &call(&a, Method::GET, &path, &t, None).await,
        404,
        "PERMISSION_SET_NOT_FOUND",
    );
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn permission_set_errors_leave_nothing_behind() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let key = fresh_key();
    assert_eq!(
        create_set(&a, &t, &key, json!(["customers:read"]))
            .await
            .status,
        201
    );

    let dup = create_set(&a, &t, &key, json!([])).await;
    a.assert_error(&dup, 409, "DUPLICATE_PERMISSION_SET");
    let list = call(&a, Method::GET, "/api/permission-sets", &t, None).await;
    let count = list
        .body
        .as_array()
        .unwrap()
        .iter()
        .filter(|s| s["key"] == key.as_str())
        .count();
    assert_eq!(count, 1);

    // A known resource with an action it does not have is an unknown permission; a string that
    // is not `resource:action` at all fails validation. Neither creates or changes anything.
    let other = fresh_key();
    let unknown = create_set(&a, &t, &other, json!(["customers:frobnicate"])).await;
    a.assert_error(&unknown, 400, "UNKNOWN_PERMISSION");
    let malformed = create_set(&a, &t, &other, json!(["not a grant!"])).await;
    a.assert_error(&malformed, 400, "VALIDATION_ERROR");
    let blank = call(
        &a,
        Method::POST,
        "/api/permission-sets",
        &t,
        Some(json!({ "key": other })),
    )
    .await;
    a.assert_error(&blank, 400, "VALIDATION_ERROR");
    let bad_key = create_set(&a, &t, "Bad Key", json!([])).await;
    a.assert_error(&bad_key, 400, "VALIDATION_ERROR");
    a.assert_error(
        &call(
            &a,
            Method::GET,
            &format!("/api/permission-sets/{other}"),
            &t,
            None,
        )
        .await,
        404,
        "PERMISSION_SET_NOT_FOUND",
    );

    let path = format!("/api/permission-sets/{key}");
    let put_bad = call(
        &a,
        Method::PUT,
        &path,
        &t,
        Some(json!({ "grants": ["customers:frobnicate"] })),
    )
    .await;
    a.assert_error(&put_bad, 400, "UNKNOWN_PERMISSION");
    let kept = call(&a, Method::GET, &path, &t, None).await;
    assert_eq!(
        sorted_grants(&kept.body),
        ["customers:read"],
        "a refused PUT changes nothing"
    );

    let ghost = format!("/api/permission-sets/{other}");
    for (method, body) in [
        (Method::PUT, Some(json!({ "label": "x" }))),
        (Method::DELETE, None),
    ] {
        let res = call(&a, method, &ghost, &t, body).await;
        a.assert_error(&res, 404, "PERMISSION_SET_NOT_FOUND");
    }
    let res = call(&a, Method::GET, &format!("{ghost}/assignments"), &t, None).await;
    a.assert_error(&res, 404, "PERMISSION_SET_NOT_FOUND");
    call(&a, Method::DELETE, &path, &t, None).await;
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn a_set_is_assigned_with_an_expiration_listed_updated_and_revoked() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let key = fresh_key();
    create_set(&a, &t, &key, json!(["customers:read"])).await;
    let (identifier, _) = registered_user(&a, "psuser").await;
    let users = call(&a, Method::GET, "/api/users", &t, None).await;
    assert_eq!(users.status, 200, "{}", users.body);
    let row = users.body["users"]
        .as_array()
        .expect("users")
        .iter()
        .find(|u| u[a.identifier_member()] == identifier.as_str())
        .unwrap_or_else(|| panic!("{identifier} in {}", users.body))
        .clone();
    a.assert_listed_user(&row, &identifier, "Fresh User");
    let id = row["id"].as_str().unwrap();
    let grant = format!("/api/users/{id}/permission-sets/{key}");
    let assignments = format!("/api/permission-sets/{key}/assignments");

    let future = (chrono::Utc::now() + chrono::Duration::days(30))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let res = call(
        &a,
        Method::POST,
        &grant,
        &t,
        Some(json!({ "expirationDate": future })),
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
    assert_eq!(res.body, json!({ "userId": id, "permissionSetKey": key }));
    let res = call(&a, Method::GET, &assignments, &t, None).await;
    let rows = res.body["assignments"].as_array().expect("assignments");
    assert_eq!(rows.len(), 1, "{}", res.body);
    assert_eq!(
        (&rows[0]["userId"], &rows[0]["displayName"]),
        (&json!(id), &json!("Fresh User"))
    );
    assert_eq!(rows[0][a.identifier_member()], identifier.as_str());
    assert!(
        rows[0]["grantedAt"]
            .as_str()
            .is_some_and(|d| d.contains('T'))
    );
    assert_eq!(
        rows[0]["expirationDate"].as_str().map(|d| &d[..19]),
        Some(&future[..19])
    );

    // PATCH clears the expiration; a date in the past is refused on POST and PATCH alike.
    let res = call(
        &a,
        Method::PATCH,
        &grant,
        &t,
        Some(json!({ "expirationDate": null })),
    )
    .await;
    assert_eq!((res.status, &res.body), (200, &json!({ "ok": true })));
    let rows = call(&a, Method::GET, &assignments, &t, None).await;
    assert!(
        rows.body["assignments"][0]["expirationDate"].is_null(),
        "{}",
        rows.body
    );
    let past = (chrono::Utc::now() - chrono::Duration::seconds(5))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    for method in [Method::POST, Method::PATCH] {
        let res = call(
            &a,
            method,
            &grant,
            &t,
            Some(json!({ "expirationDate": past })),
        )
        .await;
        a.assert_error(&res, 400, "EXPIRATION_IN_PAST");
    }
    let rows = call(&a, Method::GET, &assignments, &t, None).await;
    assert!(
        rows.body["assignments"][0]["expirationDate"].is_null(),
        "refused PATCH changes nothing"
    );

    // Unknown set: 404 on every method; a PATCH without a grant: 404 GRANT_NOT_FOUND.
    let ghost = format!("/api/users/{id}/permission-sets/{}", fresh_key());
    for method in [Method::POST, Method::PATCH, Method::DELETE] {
        let res = call(
            &a,
            method,
            &ghost,
            &t,
            Some(json!({ "expirationDate": null })),
        )
        .await;
        a.assert_error(&res, 404, "PERMISSION_SET_NOT_FOUND");
    }
    assert_eq!(call(&a, Method::DELETE, &grant, &t, None).await.status, 204);
    let res = call(
        &a,
        Method::PATCH,
        &grant,
        &t,
        Some(json!({ "expirationDate": null })),
    )
    .await;
    a.assert_error(&res, 404, "GRANT_NOT_FOUND");
    let rows = call(&a, Method::GET, &assignments, &t, None).await;
    assert_eq!(rows.body["assignments"], json!([]));
    call(
        &a,
        Method::DELETE,
        &format!("/api/permission-sets/{key}"),
        &t,
        None,
    )
    .await;
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn the_permission_set_routes_need_authentication_and_the_admin_capability() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    let key = fresh_key();
    create_set(&a, &admin, &key, json!([])).await;
    let (identifier, password) = registered_user(&a, "psplain").await;
    let plain = login_as_user(&a, &identifier, &password).await;
    let plain = plain.body["accessToken"]
        .as_str()
        .expect("accessToken")
        .to_string();
    let uid = a.jwt_subject(&plain);
    let routes = [
        (Method::POST, "/api/permission-sets".to_string()),
        (Method::GET, "/api/permission-sets".to_string()),
        (Method::GET, format!("/api/permission-sets/{key}")),
        (Method::PUT, format!("/api/permission-sets/{key}")),
        (Method::DELETE, format!("/api/permission-sets/{key}")),
        (
            Method::GET,
            format!("/api/permission-sets/{key}/assignments"),
        ),
        (Method::GET, "/api/users".to_string()),
        (
            Method::POST,
            format!("/api/users/{uid}/permission-sets/{key}"),
        ),
        (
            Method::PATCH,
            format!("/api/users/{uid}/permission-sets/{key}"),
        ),
        (
            Method::DELETE,
            format!("/api/users/{uid}/permission-sets/{key}"),
        ),
    ];
    let body = || Some(json!({ "key": fresh_key(), "label": "x", "expirationDate": null }));
    for (method, path) in &routes {
        let anon = a
            .send(
                method.clone(),
                path,
                Req {
                    json: body(),
                    ..Req::default()
                },
            )
            .await;
        a.assert_error(&anon, 401, "UNAUTHORIZED");
        let denied = call(&a, method.clone(), path, &plain, body()).await;
        a.assert_error(&denied, 403, "FORBIDDEN");
    }
    // The denied writes changed nothing.
    let kept = call(
        &a,
        Method::GET,
        &format!("/api/permission-sets/{key}"),
        &admin,
        None,
    )
    .await;
    assert_eq!(kept.status, 200, "{}", kept.body);
    let rows = call(
        &a,
        Method::GET,
        &format!("/api/permission-sets/{key}/assignments"),
        &admin,
        None,
    )
    .await;
    assert_eq!(rows.body["assignments"], json!([]));
    call(
        &a,
        Method::DELETE,
        &format!("/api/permission-sets/{key}"),
        &admin,
        None,
    )
    .await;
}
