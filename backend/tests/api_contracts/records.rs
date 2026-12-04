//! Records CRUD (T10b): TS routes 17-21 (`/api/objects/:apiName/records[/:recordId[/delete|/restore]]`),
//! the shapes and codes that exist on both targets. Expectations come from braviktools-back
//! `custom-objects.service.ts` (create/patch/delete/restore) and its soft-delete/restore tests.
//! The tests use the system object `Customer`: on the TS baseline a CUSTOM object cannot take
//! records (its schema demands `Name__c` while the service canonicalizes the key to `Name`).
//! The differences (ADR-0001 D29: `object/<resource>` capabilities, the owner-only visibility
//! stub, unique and lookup checks, the `fields=` projection, `RECORD_NOT_FOUND` for unknown ids,
//! one audit row per operation, Order records, unknown/disabled objects) are not asserted here;
//! `records_rust` covers them.

use crate::adapter::{Adapter, Req, Response};
use crate::groups::{admin_token, call};
use reqwest::Method;
use serde_json::{Value, json};

const ADMIN: &str = "/api/admin/custom-objects";
const RECORDS: &str = "/api/objects/Customer/records";

/// The seeded `Customer` object and the token that may use its records (see
/// `Adapter::records_actor`).
pub(crate) async fn customer(a: &Adapter, admin: &str) -> (Value, String) {
    let seeded = call(
        a,
        Method::POST,
        &format!("{ADMIN}/seed-builtin"),
        admin,
        None,
    )
    .await;
    assert_eq!(seeded.status, 200, "{}", seeded.body);
    let path = format!("{ADMIN}/objects/by-api-name/Customer");
    let object = call(a, Method::GET, &path, admin, None).await;
    assert_eq!(object.status, 200, "{}", object.body);
    let actor = a.records_actor(admin, &object.body).await;
    (object.body, actor)
}

pub(crate) async fn create(a: &Adapter, t: &str, data: Value) -> Response {
    call(a, Method::POST, RECORDS, t, Some(json!({ "data": data }))).await
}

/// Every member of `expected` is in `data` with that value (defaults may add more).
fn assert_data_has(data: &Value, expected: Value) {
    for (key, value) in expected.as_object().unwrap() {
        assert_eq!(&data[key], value, "{key} in {data}");
    }
}

fn assert_record_shape(a: &Adapter, r: &Value, object_id: &str) {
    a.assert_id(r["id"].as_str().expect("id"));
    assert_eq!(r["objectId"], object_id, "{r}");
    assert!(r["data"].is_object(), "{r}");
    for member in ["createdAt", "updatedAt"] {
        assert!(
            r[member].as_str().is_some_and(|d| d.contains('T')),
            "{member}: {r}"
        );
    }
    assert!(r["deletedAt"].is_null(), "{r}");
    assert!(
        r["ownerId"].is_string() && r["lastModifiedBy"].is_string(),
        "{r}"
    );
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn a_record_is_created_read_patched_deleted_and_restored() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    let (object, t) = customer(&a, &admin).await;

    let made = create(
        &a,
        &t,
        json!({ "Name": "First", "email": "a@x.test", "phone": "1" }),
    )
    .await;
    assert_eq!(made.status, 201, "{}", made.body);
    assert_record_shape(&a, &made.body, object["id"].as_str().unwrap());
    assert_data_has(
        &made.body["data"],
        json!({ "Name": "First", "email": "a@x.test", "phone": "1" }),
    );
    assert_eq!(made.body["ownerId"], a.jwt_subject(&t));
    let id = made.body["id"].as_str().unwrap().to_string();
    let path = format!("{RECORDS}/{id}");

    let read = call(&a, Method::GET, &path, &t, None).await;
    assert_eq!((read.status, &read.body), (200, &made.body));

    // PATCH merges the named fields and answers the record.
    let patch = json!({ "data": { "email": "b@x.test", "phone": "2" } });
    let patched = call(&a, Method::PATCH, &path, &t, Some(patch.clone())).await;
    assert_eq!(patched.status, 200, "{}", patched.body);
    assert_data_has(
        &patched.body["data"],
        json!({ "Name": "First", "email": "b@x.test", "phone": "2" }),
    );
    assert_eq!(patched.body["id"], made.body["id"]);
    // Equal values are a no-op: the same record comes back.
    let again = call(&a, Method::PATCH, &path, &t, Some(patch)).await;
    assert_eq!((again.status, &again.body), (200, &patched.body));

    let delete = format!("{path}/delete");
    let restore = format!("{path}/restore");
    assert_eq!(call(&a, Method::POST, &delete, &t, None).await.status, 204);
    assert_eq!(call(&a, Method::GET, &path, &t, None).await.status, 404);
    let patch = Some(json!({ "data": { "phone": "3" } }));
    assert_eq!(call(&a, Method::PATCH, &path, &t, patch).await.status, 404);
    let twice = call(&a, Method::POST, &delete, &t, None).await;
    a.assert_error(&twice, 409, "RECORD_ALREADY_DELETED");

    assert_eq!(call(&a, Method::POST, &restore, &t, None).await.status, 204);
    let back = call(&a, Method::GET, &path, &t, None).await;
    assert_eq!(back.status, 200, "{}", back.body);
    assert_eq!(back.body["data"], patched.body["data"]);
    assert!(back.body["deletedAt"].is_null(), "{}", back.body);
    let not_deleted = call(&a, Method::POST, &restore, &t, None).await;
    a.assert_error(&not_deleted, 409, "RECORD_NOT_ACTIVE_DELETED");
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn invalid_record_bodies_get_the_stable_codes() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    let (_, t) = customer(&a, &admin).await;
    let made = create(&a, &t, json!({ "Name": "Base" })).await;
    assert_eq!(made.status, 201, "{}", made.body);
    let path = format!("{RECORDS}/{}", made.body["id"].as_str().unwrap());

    for (data, code) in [
        (json!({ "Name": "A", "Nope": 1 }), "UNKNOWN_FIELD"),
        (json!({ "Name": "A", "ownerId": "x" }), "RESERVED_FIELD"),
        (json!({ "Name": "A", "created_at": "x" }), "RESERVED_FIELD"),
        (json!({ "Name": "A", "id": "x" }), "RESERVED_FIELD"),
    ] {
        a.assert_error(&create(&a, &t, data.clone()).await, 400, code);
        let patch = Some(json!({ "data": data }));
        a.assert_error(&call(&a, Method::PATCH, &path, &t, patch).await, 400, code);
    }
    // Rule violations of the field kinds are VALIDATION_ERROR (missing Name, wrong type, bad option).
    for data in [
        json!({}),
        json!({ "Name": "" }),
        json!({ "Name": "A", "email": 5 }),
        json!({ "Name": "A", "status": "nope" }),
    ] {
        a.assert_error(&create(&a, &t, data).await, 400, "VALIDATION_ERROR");
    }
    let patch = Some(json!({ "data": { "email": 5 } }));
    a.assert_error(
        &call(&a, Method::PATCH, &path, &t, patch).await,
        400,
        "VALIDATION_ERROR",
    );
    let empty = Some(json!({ "data": {} }));
    a.assert_error(
        &call(&a, Method::PATCH, &path, &t, empty).await,
        400,
        "EMPTY_PATCH",
    );
    // Nothing above changed the record.
    let read = call(&a, Method::GET, &path, &t, None).await;
    assert_eq!(read.body["data"]["Name"], "Base");
    assert!(read.body["data"]["email"].is_null(), "{}", read.body);
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn unknown_and_malformed_record_ids_are_404() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    let (_, t) = customer(&a, &admin).await;
    let one = format!("{RECORDS}/{}", uuid::Uuid::now_v7());
    for (method, path) in [
        (Method::GET, one.clone()),
        (Method::PATCH, one.clone()),
        (Method::POST, format!("{one}/delete")),
        (Method::POST, format!("{one}/restore")),
    ] {
        let body = Some(json!({ "data": { "phone": "1" } }));
        assert_eq!(
            call(&a, method, &path, &t, body).await.status,
            404,
            "{path}"
        );
    }
    // A malformed record id is RECORD_NOT_FOUND on every route.
    for (method, suffix) in [
        (Method::GET, ""),
        (Method::PATCH, ""),
        (Method::POST, "/delete"),
        (Method::POST, "/restore"),
    ] {
        let path = format!("{RECORDS}/not-a-uuid{suffix}");
        let body = Some(json!({ "data": { "phone": "1" } }));
        a.assert_error(
            &call(&a, method, &path, &t, body).await,
            404,
            "RECORD_NOT_FOUND",
        );
    }
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn every_record_route_needs_a_session() {
    let a = Adapter::from_env();
    let id = uuid::Uuid::now_v7();
    for (method, path) in [
        (Method::POST, RECORDS.to_string()),
        (Method::GET, format!("{RECORDS}/{id}")),
        (Method::PATCH, format!("{RECORDS}/{id}")),
        (Method::POST, format!("{RECORDS}/{id}/delete")),
        (Method::POST, format!("{RECORDS}/{id}/restore")),
    ] {
        let req = Req {
            json: Some(json!({ "data": { "Name": "A" } })),
            ..Req::default()
        };
        let res = a.send(method, &path, req).await;
        assert_eq!(res.status, 401, "{path}: {}", res.body);
    }
}
