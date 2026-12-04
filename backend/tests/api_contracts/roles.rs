//! Role hierarchy contract (T9b1): `GET /api/roles/tree` and `PUT /api/roles/:key/parent`, the
//! routes that exist on both targets. Expectations come from braviktools-back
//! `src/modules/roles/routes.ts`; the differences (no `ADMIN_HAS_NO_PARENT`, 404 for an unknown
//! role in the path) are in the adapter (ADR-0001 D23). `POST/PATCH/DELETE` have no TS
//! equivalent and are covered by `roles_rust`.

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

async fn tree(a: &Adapter, token: &str) -> Response {
    a.send(
        Method::GET,
        "/api/roles/tree",
        Req {
            bearer: Some(token),
            ..Req::default()
        },
    )
    .await
}

async fn put_parent(a: &Adapter, token: &str, key: &str, body: Value) -> Response {
    a.send(
        Method::PUT,
        &format!("/api/roles/{key}/parent"),
        Req {
            json: Some(body),
            bearer: Some(token),
            ..Req::default()
        },
    )
    .await
}

/// `(role, parentKey)` of every node, walking the nested tree, and the nesting itself checked:
/// each child's `parentKey` is its parent's key and roots have none.
fn flatten(body: &Value) -> Vec<(String, Option<String>)> {
    fn walk(nodes: &Value, parent: Option<&str>, out: &mut Vec<(String, Option<String>)>) {
        for node in nodes.as_array().expect("array of nodes") {
            let role = &node["role"];
            let key = role["key"].as_str().expect("role.key");
            assert!(
                role["displayName"].as_str().is_some_and(|d| !d.is_empty()),
                "displayName: {node}"
            );
            assert_eq!(role["parentKey"].as_str(), parent, "parentKey of {key}");
            out.push((key.to_string(), parent.map(str::to_string)));
            walk(&node["children"], Some(key), out);
        }
    }
    let mut out = Vec::new();
    walk(&body["tree"], None, &mut out);
    out
}

fn parent_of(flat: &[(String, Option<String>)], key: &str) -> Option<String> {
    flat.iter()
        .find(|(k, _)| k == key)
        .unwrap_or_else(|| panic!("role {key} is in the tree"))
        .1
        .clone()
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn the_tree_nests_every_role_with_key_display_name_and_parent_key() {
    let a = Adapter::from_env();
    let token = admin_token(&a).await;
    let res = tree(&a, &token).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert!(
        res.content_type.starts_with("application/json"),
        "{}",
        res.content_type
    );
    let flat = flatten(&res.body);
    let (upper, lower) = a.movable_roles();
    for key in [upper, lower] {
        assert!(flat.iter().any(|(k, _)| k == key), "{key} in {flat:?}");
    }
    let mut keys: Vec<_> = flat.iter().map(|(k, _)| k).collect();
    keys.sort();
    keys.dedup();
    assert_eq!(keys.len(), flat.len(), "each role appears once");
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn a_parent_move_is_reflected_in_the_tree_and_refuses_self_cycles_and_unknown_roles() {
    let a = Adapter::from_env();
    let token = admin_token(&a).await;
    let (upper, lower) = a.movable_roles();
    let before = flatten(&tree(&a, &token).await.body);
    let (upper_before, lower_before) = (parent_of(&before, upper), parent_of(&before, lower));

    // Both become roots, then `lower` goes under `upper`.
    for key in [upper, lower] {
        let res = put_parent(&a, &token, key, json!({ "parentKey": null })).await;
        assert_eq!(res.status, 200, "{}", res.body);
        assert_eq!(res.body, json!({ "key": key, "parentKey": null }));
    }
    let res = put_parent(&a, &token, lower, json!({ "parentKey": upper })).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body, json!({ "key": lower, "parentKey": upper }));
    let flat = flatten(&tree(&a, &token).await.body);
    assert_eq!(parent_of(&flat, upper), None);
    assert_eq!(parent_of(&flat, lower).as_deref(), Some(upper));

    // Errors, each leaving the tree as it was.
    let cycle = put_parent(&a, &token, upper, json!({ "parentKey": lower })).await;
    a.assert_error(&cycle, 400, "CYCLE_DETECTED");
    let own = put_parent(&a, &token, upper, json!({ "parentKey": upper })).await;
    a.assert_error(&own, 400, "SELF_PARENT");
    let unknown_parent =
        put_parent(&a, &token, lower, json!({ "parentKey": "no-such-role" })).await;
    a.assert_error(&unknown_parent, 404, "ROLE_NOT_FOUND");
    let unknown_role = put_parent(&a, &token, "no-such-role", json!({ "parentKey": null })).await;
    a.assert_unknown_role_in_path(&unknown_role);
    for body in [json!({}), json!({ "parentKey": 5 })] {
        let res = put_parent(&a, &token, lower, body).await;
        a.assert_error(&res, 400, "VALIDATION_ERROR");
    }
    let after = flatten(&tree(&a, &token).await.body);
    assert_eq!(parent_of(&after, upper), None);
    assert_eq!(parent_of(&after, lower).as_deref(), Some(upper));

    // Restore the seeded hierarchy (upper first: its old parent cannot be below it).
    for (key, parent) in [(upper, upper_before), (lower, lower_before)] {
        let res = put_parent(&a, &token, key, json!({ "parentKey": parent })).await;
        assert_eq!(res.status, 200, "{}", res.body);
    }
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn the_role_routes_need_authentication_and_the_admin_capability() {
    let a = Adapter::from_env();
    let (upper, lower) = a.movable_roles();
    let move_body = json!({ "parentKey": null });

    let anonymous_tree = a.get("/api/roles/tree").await;
    a.assert_error(&anonymous_tree, 401, "UNAUTHORIZED");
    let anonymous_move = a
        .send(
            Method::PUT,
            &format!("/api/roles/{lower}/parent"),
            Req {
                json: Some(move_body.clone()),
                ..Req::default()
            },
        )
        .await;
    a.assert_error(&anonymous_move, 401, "UNAUTHORIZED");

    let (id, pw) = registered_user(&a, "norole").await;
    let plain = login_as_user(&a, &id, &pw).await;
    let token = plain.body["accessToken"].as_str().expect("accessToken");
    a.assert_error(&tree(&a, token).await, 403, "FORBIDDEN");
    a.assert_error(
        &put_parent(&a, token, lower, move_body).await,
        403,
        "FORBIDDEN",
    );
    // The denied move changed nothing.
    let admin = admin_token(&a).await;
    let flat = flatten(&tree(&a, &admin).await.body);
    assert!(flat.iter().any(|(k, _)| k == upper) && flat.iter().any(|(k, _)| k == lower));
}
