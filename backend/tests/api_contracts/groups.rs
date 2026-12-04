//! Permission set groups and user group membership (T9c1): TS routes 11-18
//! (`/api/permission-set-groups...`) and 31-32 (`/api/users/:id/permission-set-groups/:key`), the
//! ones that exist on both targets. Expectations come from braviktools-back
//! `src/modules/permission-set-groups`; the only differences (ADR-0001 D26: `username` vs `email`,
//! the extra Rust members `mutingSetKey` and `expirationDate`) are not asserted here or live in
//! the adapter. The PATCH expiration of a membership and the muting key are Rust-only
//! (`groups_rust`).

use crate::adapter::{Adapter, Req, Response};
use crate::auth::{login, login_as_user, registered_user};
use reqwest::Method;
use serde_json::{Value, json};

pub(crate) async fn admin_token(a: &Adapter) -> String {
    let res = login(a).await;
    res.body["accessToken"]
        .as_str()
        .expect("accessToken")
        .to_string()
}

pub(crate) async fn call(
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

pub(crate) fn fresh_key(prefix: &str) -> String {
    format!(
        "{prefix}-{}",
        &uuid::Uuid::now_v7().simple().to_string()[16..]
    )
}

pub(crate) async fn create_set(a: &Adapter, t: &str, key: &str) {
    let body = json!({ "key": key, "label": "Group component", "grants": ["customers:read"] });
    let res = call(a, Method::POST, "/api/permission-sets", t, Some(body)).await;
    assert_eq!(res.status, 201, "{}", res.body);
}

pub(crate) async fn create_group(a: &Adapter, t: &str, key: &str, extra: Value) -> Response {
    let mut body = json!({ "key": key, "label": "Contract group", "description": "d" });
    body.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    call(a, Method::POST, "/api/permission-set-groups", t, Some(body)).await
}

fn component_keys(group: &Value) -> Vec<String> {
    group["componentSets"]
        .as_array()
        .unwrap_or_else(|| panic!("componentSets in {group}"))
        .iter()
        .map(|c| c["key"].as_str().expect("component key").to_string())
        .collect()
}

fn assert_group_shape(a: &Adapter, group: &Value, key: &str) {
    a.assert_id(group["id"].as_str().expect("id"));
    assert_eq!(group["key"], key, "{group}");
    for m in ["createdAt", "updatedAt"] {
        assert!(
            group[m].as_str().is_some_and(|d| d.contains('T')),
            "{m} in {group}"
        );
    }
    for c in group["componentSets"].as_array().expect("componentSets") {
        a.assert_id(c["id"].as_str().expect("component id"));
        assert!(c["label"].is_string(), "{c}");
    }
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn a_group_is_created_read_listed_updated_with_components_and_deleted() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let (key, s1, s2) = (fresh_key("pg"), fresh_key("ps"), fresh_key("ps"));
    create_set(&a, &t, &s1).await;
    create_set(&a, &t, &s2).await;
    let path = format!("/api/permission-set-groups/{key}");

    let res = create_group(&a, &t, &key, json!({ "initialSets": [s1] })).await;
    assert_eq!(res.status, 201, "{}", res.body);
    assert_group_shape(&a, &res.body, &key);
    assert_eq!(
        (&res.body["label"], &res.body["description"]),
        (&json!("Contract group"), &json!("d"))
    );
    assert_eq!(component_keys(&res.body), std::slice::from_ref(&s1));

    let one = call(&a, Method::GET, &path, &t, None).await;
    assert_eq!((one.status, &one.body["id"]), (200, &res.body["id"]));
    let list = call(&a, Method::GET, "/api/permission-set-groups", &t, None).await;
    assert_eq!(list.status, 200, "{}", list.body);
    let listed = list.body["groups"].as_array().expect("groups");
    assert!(listed.iter().any(|g| g["key"] == key.as_str()));

    // PUT changes only what it names.
    let res = call(
        &a,
        Method::PUT,
        &path,
        &t,
        Some(json!({ "label": "Renamed" })),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(
        (&res.body["label"], &res.body["description"]),
        (&json!("Renamed"), &json!("d"))
    );

    // Components: add (twice changes nothing), remove (also a non-member), both answer the group.
    let components = format!("{path}/components");
    for _ in 0..2 {
        let res = call(
            &a,
            Method::POST,
            &components,
            &t,
            Some(json!({ "setKey": s2 })),
        )
        .await;
        assert_eq!(res.status, 200, "{}", res.body);
        let mut keys = component_keys(&res.body);
        keys.sort();
        let mut want = vec![s1.clone(), s2.clone()];
        want.sort();
        assert_eq!(keys, want);
    }
    for _ in 0..2 {
        let res = call(
            &a,
            Method::DELETE,
            &components,
            &t,
            Some(json!({ "setKey": s1 })),
        )
        .await;
        assert_eq!(res.status, 200, "{}", res.body);
        assert_eq!(component_keys(&res.body), std::slice::from_ref(&s2));
    }

    let res = call(&a, Method::DELETE, &path, &t, None).await;
    assert_eq!(res.status, 204, "{}", res.body);
    a.assert_error(
        &call(&a, Method::GET, &path, &t, None).await,
        404,
        "GROUP_NOT_FOUND",
    );
    for s in [s1, s2] {
        call(
            &a,
            Method::DELETE,
            &format!("/api/permission-sets/{s}"),
            &t,
            None,
        )
        .await;
    }
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn group_errors_use_the_stable_codes() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let (key, set) = (fresh_key("pg"), fresh_key("ps"));
    create_set(&a, &t, &set).await;
    assert_eq!(create_group(&a, &t, &key, json!({})).await.status, 201);

    a.assert_error(
        &create_group(&a, &t, &key, json!({})).await,
        409,
        "DUPLICATE_GROUP",
    );
    let blank = call(
        &a,
        Method::POST,
        "/api/permission-set-groups",
        &t,
        Some(json!({ "key": fresh_key("pg") })),
    )
    .await;
    a.assert_error(&blank, 400, "VALIDATION_ERROR");

    let ghost = fresh_key("pg");
    let ghost_path = format!("/api/permission-set-groups/{ghost}");
    for (method, path, body) in [
        (Method::GET, ghost_path.clone(), None),
        (
            Method::PUT,
            ghost_path.clone(),
            Some(json!({ "label": "x" })),
        ),
        (Method::DELETE, ghost_path.clone(), None),
        (Method::GET, format!("{ghost_path}/assignments"), None),
        (
            Method::POST,
            format!("{ghost_path}/components"),
            Some(json!({ "setKey": set })),
        ),
        (
            Method::DELETE,
            format!("{ghost_path}/components"),
            Some(json!({ "setKey": set })),
        ),
    ] {
        let res = call(&a, method, &path, &t, body).await;
        a.assert_error(&res, 404, "GROUP_NOT_FOUND");
    }

    // An unknown set: 404 SET_NOT_FOUND on add and remove; on create nothing is left in the
    // group's components (TS keeps the group, Rust creates nothing: ADR D26, not asserted).
    let path = format!("/api/permission-set-groups/{key}/components");
    let missing = json!({ "setKey": fresh_key("ps") });
    for method in [Method::POST, Method::DELETE] {
        let res = call(&a, method, &path, &t, Some(missing.clone())).await;
        a.assert_error(&res, 404, "SET_NOT_FOUND");
    }
    let one = call(
        &a,
        Method::GET,
        &format!("/api/permission-set-groups/{key}"),
        &t,
        None,
    )
    .await;
    assert_eq!(component_keys(&one.body), Vec::<String>::new());
    let res = create_group(
        &a,
        &t,
        &fresh_key("pg"),
        json!({ "initialSets": [fresh_key("ps")] }),
    )
    .await;
    a.assert_error(&res, 404, "SET_NOT_FOUND");

    call(
        &a,
        Method::DELETE,
        &format!("/api/permission-set-groups/{key}"),
        &t,
        None,
    )
    .await;
    call(
        &a,
        Method::DELETE,
        &format!("/api/permission-sets/{set}"),
        &t,
        None,
    )
    .await;
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn a_user_joins_and_leaves_a_group_and_the_assignments_list_shows_it() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let key = fresh_key("pg");
    assert_eq!(create_group(&a, &t, &key, json!({})).await.status, 201);
    let (identifier, password) = registered_user(&a, "pguser").await;
    let plain = login_as_user(&a, &identifier, &password).await;
    let id = a.jwt_subject(plain.body["accessToken"].as_str().expect("accessToken"));
    let member = format!("/api/users/{id}/permission-set-groups/{key}");
    let assignments = format!("/api/permission-set-groups/{key}/assignments");

    let res = call(&a, Method::POST, &member, &t, None).await;
    assert_eq!(res.status, 204, "{}", res.body);
    // Joining twice is not an error.
    assert_eq!(call(&a, Method::POST, &member, &t, None).await.status, 204);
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

    // Leaving is idempotent.
    for _ in 0..2 {
        assert_eq!(
            call(&a, Method::DELETE, &member, &t, None).await.status,
            204
        );
    }
    let res = call(&a, Method::GET, &assignments, &t, None).await;
    assert_eq!(res.body["assignments"], json!([]));

    let ghost = format!("/api/users/{id}/permission-set-groups/{}", fresh_key("pg"));
    for method in [Method::POST, Method::DELETE] {
        let res = call(&a, method, &ghost, &t, None).await;
        a.assert_error(&res, 404, "GROUP_NOT_FOUND");
    }
    call(
        &a,
        Method::DELETE,
        &format!("/api/permission-set-groups/{key}"),
        &t,
        None,
    )
    .await;
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn the_group_routes_need_authentication_and_the_admin_capability() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    let key = fresh_key("pg");
    assert_eq!(create_group(&a, &admin, &key, json!({})).await.status, 201);
    let (identifier, password) = registered_user(&a, "pgplain").await;
    let plain = login_as_user(&a, &identifier, &password).await;
    let plain = plain.body["accessToken"]
        .as_str()
        .expect("accessToken")
        .to_string();
    let uid = a.jwt_subject(&plain);
    let base = format!("/api/permission-set-groups/{key}");
    let member = format!("/api/users/{uid}/permission-set-groups/{key}");
    let routes = [
        (Method::POST, "/api/permission-set-groups".to_string()),
        (Method::GET, "/api/permission-set-groups".to_string()),
        (Method::GET, base.clone()),
        (Method::PUT, base.clone()),
        (Method::DELETE, base.clone()),
        (Method::POST, format!("{base}/components")),
        (Method::DELETE, format!("{base}/components")),
        (Method::GET, format!("{base}/assignments")),
        (Method::POST, member.clone()),
        (Method::DELETE, member.clone()),
    ];
    let body = || Some(json!({ "key": fresh_key("pg"), "label": "x", "setKey": "x" }));
    for (method, path) in &routes {
        let req = Req {
            json: body(),
            ..Req::default()
        };
        a.assert_error(
            &a.send(method.clone(), path, req).await,
            401,
            "UNAUTHORIZED",
        );
        let denied = call(&a, method.clone(), path, &plain, body()).await;
        a.assert_error(&denied, 403, "FORBIDDEN");
    }
    // The denied writes changed nothing.
    let kept = call(&a, Method::GET, &base, &admin, None).await;
    assert_eq!(kept.status, 200, "{}", kept.body);
    assert_eq!(kept.body["label"], "Contract group");
    let rows = call(
        &a,
        Method::GET,
        &format!("{base}/assignments"),
        &admin,
        None,
    )
    .await;
    assert_eq!(rows.body["assignments"], json!([]));
    call(&a, Method::DELETE, &base, &admin, None).await;
}
