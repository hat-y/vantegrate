//! Muting permission sets (T9c2): TS route 33 (`POST /api/muting-permission-sets`), the only
//! muting route that exists on both targets. Expectations come from braviktools-back
//! `src/modules/muting-permission-sets`. The one difference in the request (the group is named
//! by key in `permissionSetGroupId` on TS, `permissionSetGroupKey` on Rust, ADR-0001 D27) lives
//! in the adapter; TS allows several muting sets per group and Rust one (S25), so each test
//! uses its own group. List/read/replace/delete, the one-per-group 409, group-scoped effects
//! and the last-administrator guard are Rust-only (`muting_rust`).

use crate::adapter::{Adapter, Req};
use crate::auth::{login_as_user, registered_user};
use crate::groups::{admin_token, call, create_group, create_set, fresh_key};
use reqwest::Method;
use serde_json::json;

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn a_muting_set_is_created_for_a_group_and_errors_use_the_stable_codes() {
    let a = Adapter::from_env();
    let t = admin_token(&a).await;
    let (set, group, other) = (fresh_key("ps"), fresh_key("pg"), fresh_key("pg"));
    create_set(&a, &t, &set).await;
    for g in [&group, &other] {
        let res = create_group(&a, &t, g, json!({ "initialSets": [set] })).await;
        assert_eq!(res.status, 201, "{}", res.body);
    }
    let path = "/api/muting-permission-sets";
    let key = fresh_key("pm");

    let body = a.muting_body(&key, &group, &["customers:read"]);
    let res = call(&a, Method::POST, path, &t, Some(body)).await;
    assert_eq!(res.status, 201, "{}", res.body);
    a.assert_id(res.body["id"].as_str().expect("id"));
    assert_eq!(res.body["key"], key.as_str(), "{}", res.body);
    assert_eq!(res.body["label"], "Contract muting", "{}", res.body);

    // The same key again (even for another group) is a conflict.
    let body = a.muting_body(&key, &other, &[]);
    let dup = call(&a, Method::POST, path, &t, Some(body)).await;
    a.assert_error(&dup, 409, "DUPLICATE_MUTING_SET");

    // Unknown group, mute the group does not grant, mute that is no permission at all.
    let body = a.muting_body(&fresh_key("pm"), &fresh_key("pg"), &[]);
    let ghost = call(&a, Method::POST, path, &t, Some(body)).await;
    a.assert_error(&ghost, 404, "GROUP_NOT_FOUND");
    let body = a.muting_body(&fresh_key("pm"), &other, &["orders:read"]);
    let outside = call(&a, Method::POST, path, &t, Some(body)).await;
    a.assert_error(&outside, 400, "MUTED_KEY_NOT_IN_GROUP");
    let body = a.muting_body(&fresh_key("pm"), &other, &["not a permission"]);
    let bad = call(&a, Method::POST, path, &t, Some(body)).await;
    assert_eq!(bad.status, 400, "{}", bad.body);

    for g in [&group, &other] {
        call(
            &a,
            Method::DELETE,
            &format!("/api/permission-set-groups/{g}"),
            &t,
            None,
        )
        .await;
    }
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn creating_a_muting_set_needs_authentication_and_the_admin_capability() {
    let a = Adapter::from_env();
    let admin = admin_token(&a).await;
    let (identifier, password) = registered_user(&a, "pmplain").await;
    let plain = login_as_user(&a, &identifier, &password).await;
    let plain = plain.body["accessToken"]
        .as_str()
        .expect("accessToken")
        .to_string();
    let group = fresh_key("pg");
    assert_eq!(
        create_group(&a, &admin, &group, json!({})).await.status,
        201
    );
    let body = || Some(a.muting_body(&fresh_key("pm"), &group, &[]));
    let path = "/api/muting-permission-sets";
    let req = Req {
        json: body(),
        ..Req::default()
    };
    a.assert_error(&a.send(Method::POST, path, req).await, 401, "UNAUTHORIZED");
    let denied = call(&a, Method::POST, path, &plain, body()).await;
    a.assert_error(&denied, 403, "FORBIDDEN");
    call(
        &a,
        Method::DELETE,
        &format!("/api/permission-set-groups/{group}"),
        &admin,
        None,
    )
    .await;
}
