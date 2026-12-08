//! Object and field definitions (T10a): TS routes 1-13 (`/api/admin/custom-objects/...`) and the
//! discovery routes 14-15 (`/api/objects`, `/api/objects/:apiName/schema`), the shapes that exist
//! on both targets. Expectations come from braviktools-back `src/modules/custom-objects`. The
//! differences (ADR-0001 D28: the `setup:manage` gate instead of the admin role, the additive
//! `permissionResource`/`owd` members, strict config validation, schema of an inactive object)
//! are not asserted here; `custom_objects_rust` covers them.

use crate::adapter::{Adapter, Response};
use crate::auth::{login_as_user, registered_user};
use crate::groups::{admin_token, call};
use reqwest::Method;
use serde_json::{Value, json};

const ADMIN: &str = "/api/admin/custom-objects";

fn base_name(prefix: &str) -> String {
    format!(
        "{prefix}{}",
        &uuid::Uuid::now_v7().simple().to_string()[12..]
    )
}

async fn create_object(a: &Adapter, t: &str, base: &str) -> Response {
    let body = json!({ "apiName": base, "label": "Contract", "pluralLabel": "Contracts" });
    call(a, Method::POST, &format!("{ADMIN}/objects"), t, Some(body)).await
}

async fn new_object(a: &Adapter, t: &str) -> (String, String) {
    let base = base_name("Ct");
    let res = create_object(a, t, &base).await;
    assert_eq!(res.status, 201, "{}", res.body);
    (res.body["id"].as_str().unwrap().to_string(), base)
}

async fn create_field(a: &Adapter, t: &str, object: &str, body: Value) -> Response {
    let path = format!("{ADMIN}/objects/{object}/fields");
    call(a, Method::POST, &path, t, Some(body)).await
}

fn assert_object_shape(a: &Adapter, o: &Value, stored: &str) {
    a.assert_id(o["id"].as_str().expect("id"));
    assert_eq!(o["apiName"], stored, "{o}");
    assert_eq!(o["isSystem"], false, "{o}");
    assert_eq!(o["isActive"], true, "{o}");
    assert_eq!(o["label"], "Contract", "{o}");
    assert_eq!(o["pluralLabel"], "Contracts", "{o}");
    assert!(o["description"].is_null(), "{o}");
    assert!(o["version"].as_i64().unwrap() >= 1, "{o}");
    for m in ["createdAt", "updatedAt"] {
        assert!(o[m].as_str().is_some_and(|d| d.contains('T')), "{m}: {o}");
    }
}

fn names(list: &Value) -> Vec<String> {
    list["items"]
        .as_array()
        .unwrap_or_else(|| panic!("items in {list}"))
        .iter()
        .map(|i| i["apiName"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn an_object_is_created_read_listed_patched_disabled_and_restored() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let base = base_name("Ct");
    let stored = format!("{base}__c");
    let res = create_object(&a, &t, &base).await;
    assert_eq!(res.status, 201, "{}", res.body);
    assert_object_shape(&a, &res.body, &stored);
    let id = res.body["id"].as_str().unwrap().to_string();
    let path = format!("{ADMIN}/objects/{id}");

    let by_id = call(&a, Method::GET, &path, &t, None).await;
    assert_eq!((by_id.status, &by_id.body), (200, &res.body));
    let by_name = format!("{ADMIN}/objects/by-api-name/{stored}");
    let by_name = call(&a, Method::GET, &by_name, &t, None).await;
    assert_eq!((by_name.status, &by_name.body), (200, &res.body));

    let list = call(
        &a,
        Method::GET,
        &format!("{ADMIN}/objects?pageSize=100"),
        &t,
        None,
    )
    .await;
    assert_eq!(list.status, 200, "{}", list.body);
    assert!(list.body["total"].as_i64().unwrap() >= 1);
    assert_eq!(
        (list.body["page"].as_i64(), list.body["pageSize"].as_i64()),
        (Some(1), Some(100))
    );

    let patch = json!({ "label": "Renamed", "pluralLabel": "Renamed all", "description": "d" });
    let res = call(&a, Method::PATCH, &path, &t, Some(patch)).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body["label"], "Renamed");
    assert_eq!(res.body["description"], "d");
    assert_eq!(res.body["apiName"], stored);
    let cleared = call(
        &a,
        Method::PATCH,
        &path,
        &t,
        Some(json!({ "description": null })),
    )
    .await;
    assert!(cleared.body["description"].is_null(), "{}", cleared.body);

    let disable = format!("{path}/disable");
    assert_eq!(call(&a, Method::POST, &disable, &t, None).await.status, 204);
    let again = call(&a, Method::POST, &disable, &t, None).await;
    a.assert_error(&again, 409, "OBJECT_ALREADY_DISABLED");
    assert_eq!(
        call(&a, Method::GET, &path, &t, None).await.body["isActive"],
        false
    );
    let active = call(
        &a,
        Method::GET,
        &format!("{ADMIN}/objects?pageSize=100"),
        &t,
        None,
    )
    .await;
    assert!(
        !names(&active.body).contains(&stored),
        "inactive objects are hidden by default"
    );
    let all = format!("{ADMIN}/objects?includeInactive=true&pageSize=100");
    let all = call(&a, Method::GET, &all, &t, None).await;
    assert!(names(&all.body).contains(&stored), "{}", all.body);

    let restore = format!("{path}/restore");
    assert_eq!(call(&a, Method::POST, &restore, &t, None).await.status, 204);
    a.assert_error(
        &call(&a, Method::POST, &restore, &t, None).await,
        409,
        "OBJECT_ALREADY_ACTIVE",
    );
    assert_eq!(
        call(&a, Method::GET, &path, &t, None).await.body["isActive"],
        true
    );
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn object_creation_errors_use_the_stable_codes() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let (_, base) = new_object(&a, &t).await;
    a.assert_error(
        &create_object(&a, &t, &base).await,
        409,
        "OBJECT_ALREADY_EXISTS",
    );

    let url = format!("{ADMIN}/objects");
    let post = |body: Value| call(&a, Method::POST, &url, &t, Some(body));
    let ok = json!({ "apiName": base_name("Ct"), "label": "L", "pluralLabel": "Ls" });
    let with = |k: &str, v: Value| {
        let mut b = ok.clone();
        b[k] = v;
        b
    };
    a.assert_error(
        &post(with("apiName", json!("Typed__c"))).await,
        400,
        "CUSTOM_REQUIRED_SUFFIX",
    );
    for flag in [json!(true), json!(false), json!(null)] {
        let res = post(with("isSystem", flag)).await;
        a.assert_error(&res, 400, "SYSTEM_FLAG_NOT_ALLOWED");
    }
    for bad in ["", "1abc", "has space", "a-b"] {
        a.assert_error(
            &post(with("apiName", json!(bad))).await,
            400,
            "VALIDATION_ERROR",
        );
    }
    a.assert_error(
        &post(with("label", json!(""))).await,
        400,
        "VALIDATION_ERROR",
    );
    a.assert_error(
        &post(with("pluralLabel", json!(5))).await,
        400,
        "VALIDATION_ERROR",
    );
    a.assert_error(
        &post(with("surprise", json!(1))).await,
        400,
        "VALIDATION_ERROR",
    );
    a.assert_error(
        &post(json!({ "apiName": "OnlyName" })).await,
        400,
        "VALIDATION_ERROR",
    );
    let (id, _) = new_object(&a, &t).await;
    let path = format!("{ADMIN}/objects/{id}");
    let patch = |body: Value| call(&a, Method::PATCH, &path, &t, Some(body));
    a.assert_error(&patch(json!({})).await, 400, "VALIDATION_ERROR");
    a.assert_error(
        &patch(json!({ "apiName": "X" })).await,
        400,
        "VALIDATION_ERROR",
    );
    a.assert_error(
        &patch(json!({ "label": "" })).await,
        400,
        "VALIDATION_ERROR",
    );
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn ids_that_name_nothing_are_404_never_500() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let ghost = "0190f3a8-7b1e-7c2d-8a3b-1234567890ab";
    for id in ["not-a-uuid", ghost, "12345"] {
        let o = format!("{ADMIN}/objects/{id}");
        let f = format!("{o}/fields/{ghost}");
        let label = json!({ "label": "x" });
        let field = json!({ "label": "x", "apiName": "X", "kind": "text" });
        for (method, path, body) in [
            (Method::GET, o.clone(), None),
            (Method::PATCH, o.clone(), Some(label.clone())),
            (Method::POST, format!("{o}/disable"), None),
            (Method::POST, format!("{o}/restore"), None),
            (Method::GET, format!("{o}/fields"), None),
            (Method::POST, format!("{o}/fields"), Some(field.clone())),
            (Method::PATCH, f.clone(), Some(label.clone())),
            (Method::POST, format!("{f}/disable"), None),
            (Method::POST, format!("{f}/restore"), None),
        ] {
            let res = call(&a, method, &path, &t, body).await;
            a.assert_error(&res, 404, "OBJECT_NOT_FOUND");
        }
    }
    let nope = format!("{ADMIN}/objects/by-api-name/Nope{}__c", base_name("x"));
    a.assert_error(
        &call(&a, Method::GET, &nope, &t, None).await,
        404,
        "OBJECT_NOT_FOUND",
    );
    let (id, _) = new_object(&a, &t).await;
    for bad in ["not-a-uuid", ghost] {
        let f = format!("{ADMIN}/objects/{id}/fields/{bad}");
        for (method, path) in [
            (Method::PATCH, f.clone()),
            (Method::POST, format!("{f}/disable")),
            (Method::POST, format!("{f}/restore")),
        ] {
            let res = call(&a, method, &path, &t, Some(json!({ "label": "x" }))).await;
            a.assert_error(&res, 404, "FIELD_NOT_FOUND");
        }
    }
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn fields_are_created_listed_patched_disabled_and_restored() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let (id, _) = new_object(&a, &t).await;
    let body = json!({
        "apiName": "Email", "label": "Email", "kind": "text", "required": true,
        "config": { "maxLength": 50 }, "displayOrder": 3
    });
    let res = create_field(&a, &t, &id, body).await;
    assert_eq!(res.status, 201, "{}", res.body);
    let f = &res.body;
    a.assert_id(f["id"].as_str().expect("id"));
    assert_eq!(
        (f["objectId"].as_str(), f["apiName"].as_str()),
        (Some(id.as_str()), Some("Email__c"))
    );
    assert_eq!(
        (f["kind"].as_str(), f["required"].as_bool()),
        (Some("text"), Some(true))
    );
    assert_eq!(
        (f["isUnique"].as_bool(), f["isIndexed"].as_bool()),
        (Some(false), Some(false))
    );
    assert_eq!(
        (f["isActive"].as_bool(), f["displayOrder"].as_i64()),
        (Some(true), Some(3))
    );
    assert_eq!(f["config"], json!({ "maxLength": 50 }));
    assert!(f["defaultValue"].is_null(), "{f}");
    let fid = f["id"].as_str().unwrap().to_string();

    let list = call(
        &a,
        Method::GET,
        &format!("{ADMIN}/objects/{id}/fields"),
        &t,
        None,
    )
    .await;
    assert_eq!(list.status, 200, "{}", list.body);
    assert_eq!(
        list.body["total"], 2,
        "the auto-injected Name field plus Email: {}",
        list.body
    );
    assert_eq!(names(&list.body).len(), 2);
    assert!(names(&list.body).contains(&"Email__c".to_string()));

    let path = format!("{ADMIN}/objects/{id}/fields/{fid}");
    let patch = json!({ "label": "E-mail", "displayOrder": 9, "config": { "maxLength": 80 } });
    let res = call(&a, Method::PATCH, &path, &t, Some(patch)).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body["label"], "E-mail");
    assert_eq!(
        (res.body["displayOrder"].as_i64(), &res.body["config"]),
        (Some(9), &json!({ "maxLength": 80 }))
    );
    assert_eq!(res.body["apiName"], "Email__c");

    let disable = format!("{path}/disable");
    assert_eq!(call(&a, Method::POST, &disable, &t, None).await.status, 204);
    a.assert_error(
        &call(&a, Method::POST, &disable, &t, None).await,
        409,
        "FIELD_ALREADY_DISABLED",
    );
    let restore = format!("{path}/restore");
    assert_eq!(call(&a, Method::POST, &restore, &t, None).await.status, 204);
    a.assert_error(
        &call(&a, Method::POST, &restore, &t, None).await,
        409,
        "FIELD_ALREADY_ACTIVE",
    );
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn field_creation_errors_use_the_stable_codes() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let (id, _) = new_object(&a, &t).await;
    let field = |name: &str, kind: &str, extra: Value| {
        let mut b = json!({ "apiName": name, "label": "L", "kind": kind });
        b.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        b
    };
    let mk = |b: Value| create_field(&a, &t, &id, b);
    assert_eq!(mk(field("Dup", "text", json!({}))).await.status, 201);
    a.assert_error(
        &mk(field("Dup", "number", json!({}))).await,
        409,
        "FIELD_ALREADY_EXISTS",
    );
    for name in ["Name", "Name__c"] {
        let res = mk(field(name, "text", json!({}))).await;
        a.assert_error(&res, 400, "BUILTIN_FIELD_NOT_DECLARABLE");
    }
    a.assert_error(
        &mk(field("Typed__c", "text", json!({}))).await,
        400,
        "CUSTOM_REQUIRED_SUFFIX",
    );
    a.assert_error(
        &mk(field("X", "formula", json!({}))).await,
        400,
        "VALIDATION_ERROR",
    );
    a.assert_error(
        &mk(field("X", "text", json!({ "surprise": 1 }))).await,
        400,
        "VALIDATION_ERROR",
    );
    a.assert_error(
        &mk(json!({ "apiName": "X", "kind": "text" })).await,
        400,
        "VALIDATION_ERROR",
    );
    let lookup = field(
        "Ref",
        "lookup",
        json!({ "config": { "objectApiName": "Nope__c" } }),
    );
    a.assert_error(&mk(lookup).await, 422, "LOOKUP_TARGET_NOT_FOUND");
    for config in [json!({}), json!({ "options": [] })] {
        let res = mk(field("Pick", "picklist", json!({ "config": config }))).await;
        a.assert_error(&res, 400, "VALIDATION_ERROR");
    }
    let bad_text = field("Txt", "text", json!({ "config": { "maxLength": "ten" } }));
    a.assert_error(&mk(bad_text).await, 400, "VALIDATION_ERROR");
    let ok = field(
        "Pick",
        "picklist",
        json!({ "config": { "options": ["a", "b"] } }),
    );
    assert_eq!(mk(ok).await.status, 201);
    let target = field(
        "Link",
        "lookup",
        json!({ "config": { "objectApiName": "Customer" } }),
    );
    assert_eq!(
        mk(target).await.status,
        201,
        "a lookup to a system object resolves"
    );
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn system_objects_and_their_name_fields_are_protected() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let customer = call(
        &a,
        Method::GET,
        &format!("{ADMIN}/objects/by-api-name/Customer"),
        &t,
        None,
    )
    .await;
    assert_eq!(customer.status, 200, "{}", customer.body);
    assert_eq!(
        (&customer.body["isSystem"], &customer.body["isActive"]),
        (&json!(true), &json!(true))
    );
    let id = customer.body["id"].as_str().unwrap();
    let res = call(
        &a,
        Method::POST,
        &format!("{ADMIN}/objects/{id}/disable"),
        &t,
        None,
    )
    .await;
    a.assert_error(&res, 403, "BUILTIN_OBJECT_NOT_DISABLEABLE");

    let fields = call(
        &a,
        Method::GET,
        &format!("{ADMIN}/objects/{id}/fields"),
        &t,
        None,
    )
    .await;
    let items = fields.body["items"].as_array().unwrap();
    let name = items
        .iter()
        .find(|f| f["apiName"] == "Name")
        .expect("Name field");
    assert_eq!(
        (&name["kind"], &name["required"]),
        (&json!("text"), &json!(true))
    );
    let path = format!(
        "{ADMIN}/objects/{id}/fields/{}",
        name["id"].as_str().unwrap()
    );
    let patch = call(&a, Method::PATCH, &path, &t, Some(json!({ "label": "x" }))).await;
    a.assert_error(&patch, 403, "BUILTIN_FIELD_NOT_MODIFIABLE");
    for op in ["disable", "restore"] {
        let res = call(&a, Method::POST, &format!("{path}/{op}"), &t, None).await;
        a.assert_error(&res, 403, "BUILTIN_FIELD_NOT_DELETABLE");
    }
    for api in ["Category", "Product", "Order"] {
        let res = call(
            &a,
            Method::GET,
            &format!("{ADMIN}/objects/by-api-name/{api}"),
            &t,
            None,
        )
        .await;
        assert_eq!(
            (res.status, &res.body["isSystem"]),
            (200, &json!(true)),
            "{api}"
        );
    }
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn seed_builtin_is_idempotent() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let url = format!("{ADMIN}/seed-builtin");
    let first = call(&a, Method::POST, &url, &t, None).await;
    assert_eq!(first.status, 200, "{}", first.body);
    let second = call(&a, Method::POST, &url, &t, None).await;
    assert_eq!(second.status, 200, "{}", second.body);
    for key in ["category", "customer", "product", "order"] {
        assert_eq!(second.body["seeded"][key], true, "{key}: {}", second.body);
    }
    assert_eq!(second.body["fieldsInserted"], 0, "{}", second.body);
    assert_eq!(second.body["fieldsUpgraded"], 0, "{}", second.body);
    let present = second.body["objectsAlreadyPresent"].as_array().unwrap();
    assert_eq!(present.len(), 4, "{}", second.body);
    for m in ["categoryRecordsSeeded", "productRecordsSeeded"] {
        assert!(second.body[m].is_i64(), "{m}: {}", second.body);
    }
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn discovery_lists_objects_and_schemas_for_any_authenticated_user() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let (id, base) = new_object(&a, &t).await;
    let stored = format!("{base}__c");
    create_field(
        &a,
        &t,
        &id,
        json!({ "apiName": "Note", "label": "Note", "kind": "text" }),
    )
    .await;
    let (identifier, password) = registered_user(&a, "disc").await;
    let user = login_as_user(&a, &identifier, &password).await;
    let user = user.body["accessToken"].as_str().unwrap().to_string();
    for token in [&t, &user] {
        let list = call(&a, Method::GET, "/api/objects?pageSize=100", token, None).await;
        assert_eq!(list.status, 200, "{}", list.body);
        assert!(names(&list.body).contains(&stored), "{}", list.body);
    }
    let schema_path = format!("/api/objects/{stored}/schema");
    let res = call(&a, Method::GET, &schema_path, &t, None).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body["object"]["apiName"], stored);
    a.assert_schema_fields(&res.body["fields"], &names(&res.body["fields"]), true);
    // The registered user holds no object grant: discovery lists the object, the schema differs.
    let res = call(&a, Method::GET, &schema_path, &user, None).await;
    a.assert_schema_without_object_read(&res, |body| {
        assert_eq!(body["object"]["apiName"], stored);
        a.assert_schema_fields(&body["fields"], &names(&body["fields"]), false);
    });
    let customer = call(&a, Method::GET, "/api/objects/Customer/schema", &user, None).await;
    a.assert_schema_without_object_read(&customer, |body| {
        assert_eq!(body["object"]["isSystem"], true);
    });

    let ghost = format!("/api/objects/Nope{}__c/schema", base_name("x"));
    a.assert_error(
        &call(&a, Method::GET, &ghost, &t, None).await,
        404,
        "OBJECT_NOT_FOUND",
    );
    let disable = format!("{ADMIN}/objects/{id}/disable");
    assert_eq!(call(&a, Method::POST, &disable, &t, None).await.status, 204);
    let schema = format!("/api/objects/{stored}/schema");
    a.assert_inactive_schema_without_object_read(
        &call(&a, Method::GET, &schema, &user, None).await,
    );
    // The administrator (setup:manage) still gets the inactive code on both targets.
    a.assert_error(
        &call(&a, Method::GET, &schema, &t, None).await,
        404,
        "OBJECT_INACTIVE",
    );
    let list = call(&a, Method::GET, "/api/objects?pageSize=100", &user, None).await;
    assert!(
        !names(&list.body).contains(&stored),
        "inactive objects are not discovered"
    );
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn the_admin_routes_need_the_admin_capability_and_discovery_only_a_session() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let (id, base) = new_object(&a, &t).await;
    let (identifier, password) = registered_user(&a, "plain").await;
    let user = login_as_user(&a, &identifier, &password).await;
    let user = user.body["accessToken"].as_str().unwrap().to_string();
    let o = format!("{ADMIN}/objects/{id}");
    let routes = [
        (Method::POST, format!("{ADMIN}/seed-builtin")),
        (Method::GET, format!("{ADMIN}/objects")),
        (Method::POST, format!("{ADMIN}/objects")),
        (
            Method::GET,
            format!("{ADMIN}/objects/by-api-name/{base}__c"),
        ),
        (Method::GET, o.clone()),
        (Method::PATCH, o.clone()),
        (Method::POST, format!("{o}/disable")),
        (Method::POST, format!("{o}/restore")),
        (Method::GET, format!("{o}/fields")),
        (Method::POST, format!("{o}/fields")),
        (Method::PATCH, format!("{o}/fields/{id}")),
        (Method::POST, format!("{o}/fields/{id}/disable")),
        (Method::POST, format!("{o}/fields/{id}/restore")),
    ];
    let body =
        || Some(json!({ "label": "x", "apiName": "X", "kind": "text", "pluralLabel": "Xs" }));
    for (method, path) in routes {
        let anon = a
            .send(
                method.clone(),
                &path,
                crate::adapter::Req {
                    json: body(),
                    ..Default::default()
                },
            )
            .await;
        a.assert_error(&anon, 401, "UNAUTHORIZED");
        let res = call(&a, method.clone(), &path, &user, body()).await;
        a.assert_error(&res, 403, "FORBIDDEN");
    }
    for path in [
        "/api/objects".to_string(),
        format!("/api/objects/{base}__c/schema"),
    ] {
        let anon = a.get(&path).await;
        a.assert_error(&anon, 401, "UNAUTHORIZED");
    }
    let still = call(&a, Method::GET, &o, &t, None).await;
    assert_eq!(
        still.body["label"], "Contract",
        "denied writes changed nothing"
    );
}
