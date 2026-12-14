//! Rust-only muting permission set behavior (T9c2, ADR-0001 D27, S22, S25, S26) that has no TS
//! equivalent or goes beyond the shared contract (`api_contracts::muting`: create, 409/404/400,
//! 401/403 on route 33): the one-per-group 409, list/read/replace/delete, the `setup:manage`
//! gate on every route, tenant isolation, group-scoped effects seen through `/api/v1/auth/me`
//! (the muted members lose the permission, a direct set or another group keeps it, PUT/DELETE
//! restore it), the last-administrator guard and malformed keys/ids/bodies. HTTP against the
//! running server (`TENANCY_BASE_URL`, tenants `acme` and `globex`), superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`, every query filters the tenant), `CONTRACT_USERNAME`/
//! `CONTRACT_PASSWORD` (the fixture admin).

#[path = "../common/onboarding.rs"]
mod onboarding;

mod effects;
mod guard;

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

const AGENT: &str = "agent@example.test";
const USER_PASSWORD: &str = "Fresh-User-Pass-1!";
const MUTING: &str = "/api/v1/muting-permission-sets";
const GROUPS: &str = "/api/v1/permission-set-groups";

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

struct Res {
    status: StatusCode,
    content_type: String,
    body: Value,
}

impl Res {
    fn assert_problem(&self, status: u16, code: &str) {
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
        assert_eq!(self.body["code"], code, "{}", self.body);
        assert!(self.content_type.starts_with("application/problem+json"));
    }

    fn assert_status(&self, status: u16) {
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
    }
}

async fn call(method: Method, host: &str, path: &str, t: Option<&str>, json: Option<Value>) -> Res {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
    if let Some(t) = t {
        b = b.bearer_auth(t);
    }
    if let Some(j) = json {
        b = b.json(&j);
    }
    let res = b.send().await.expect("request");
    let status = res.status();
    let ct = res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    Res {
        status,
        content_type: ct,
        body,
    }
}

fn host(slug: &str) -> String {
    format!("{slug}.localhost")
}

async fn login(host: &str, email: &str, password: &str) -> String {
    let body = json!({ "email": email, "password": password });
    let res = call(Method::POST, host, "/api/v1/auth/login", None, Some(body)).await;
    assert_eq!(res.status, 200, "login {email}: {}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

async fn admin(host: &str) -> String {
    login(host, &env("CONTRACT_USERNAME"), &env("CONTRACT_PASSWORD")).await
}

fn key(prefix: &str) -> String {
    format!("{prefix}-{}", &Uuid::now_v7().simple().to_string()[20..])
}

/// A new user of the host's tenant without any capability: `(id, token)`.
async fn new_user(host: &str, admin: &str) -> (String, String) {
    let email = format!("{}@example.test", key("mu"));
    let body = json!({ "email": email, "displayName": "Muting User" });
    let path = "/api/v1/auth/register";
    let res = call(Method::POST, host, path, Some(admin), Some(body)).await;
    assert_eq!(res.status, 201, "{}", res.body);
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), host, &email, USER_PASSWORD).await;
    (
        res.body["id"].as_str().unwrap().to_string(),
        login(host, &email, USER_PASSWORD).await,
    )
}

/// Creates a set granting `grants`; asserts 201.
async fn set(host: &str, t: &str, set_key: &str, grants: Value) {
    let body = json!({ "key": set_key, "label": format!("Set {set_key}"), "grants": grants });
    let path = "/api/v1/permission-sets";
    call(Method::POST, host, path, Some(t), Some(body))
        .await
        .assert_status(201);
}

/// Creates a group with `initial` set keys; asserts 201.
async fn group(host: &str, t: &str, group_key: &str, initial: &[&str]) -> Value {
    let body = json!({ "key": group_key, "label": "Group", "initialSets": initial });
    let res = call(Method::POST, host, GROUPS, Some(t), Some(body)).await;
    res.assert_status(201);
    res.body
}

async fn join(host: &str, t: &str, uid: &str, group_key: &str) {
    let path = format!("/api/v1/users/{uid}/permission-set-groups/{group_key}");
    call(Method::POST, host, &path, Some(t), Some(json!({})))
        .await
        .assert_status(204);
}

/// Creates the group's muting set; the response is returned for the caller to assert on.
async fn mute(host: &str, t: &str, muting_key: &str, group_key: &str, mutes: Value) -> Res {
    let body = json!({ "key": muting_key, "label": "Muting", "permissionSetGroupKey": group_key, "mutes": mutes });
    call(Method::POST, host, MUTING, Some(t), Some(body)).await
}

async fn me(host: &str, t: &str) -> Vec<String> {
    let res = call(Method::GET, host, "/api/v1/auth/me", Some(t), None).await;
    let perms = res.body["user"]["permissions"]
        .as_array()
        .expect("permissions");
    perms
        .iter()
        .map(|p| p.as_str().unwrap().to_string())
        .collect()
}

async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_muting_set_is_created_listed_read_replaced_and_deleted_with_one_per_group() {
    let host = host("acme");
    let t = admin(&host).await;
    let (sk, gk, mk) = (key("ms"), key("mg"), key("mm"));
    set(&host, &t, &sk, json!(["customers:read", "orders:write"])).await;
    let g = group(&host, &t, &gk, &[&sk]).await;
    let one = format!("{MUTING}/{mk}");

    let body = json!({ "key": mk, "label": "Muting", "permissionSetGroupKey": gk,
        "mutes": ["orders:create", "customers:read", "orders:create"] });
    let created = call(Method::POST, &host, MUTING, Some(&t), Some(body)).await;
    created.assert_status(201);
    let m = &created.body;
    assert_eq!(m["permissionSetGroupKey"], gk.as_str(), "{m}");
    assert_eq!(m["permissionSetGroupId"], g["id"], "{m}");
    assert_eq!(
        m["mutes"],
        json!(["customers:read", "orders:create"]),
        "{m}"
    );
    assert_eq!(
        (&m["description"], &m["label"]),
        (&Value::Null, &json!("Muting"))
    );
    for member in ["createdAt", "updatedAt"] {
        assert!(m[member].as_str().is_some_and(|d| d.contains('T')), "{m}");
    }
    let shown = call(
        Method::GET,
        &host,
        &format!("{GROUPS}/{gk}"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(shown.body["mutingSetKey"], mk.as_str(), "{}", shown.body);

    // One per group (a different key still conflicts) and keys are unique; nothing is written.
    let second = mute(&host, &t, &key("mm"), &gk, json!([])).await;
    second.assert_problem(409, "GROUP_HAS_MUTING_SET");
    let other_group = key("mg");
    group(&host, &t, &other_group, &[]).await;
    let dup = mute(&host, &t, &mk, &other_group, json!([])).await;
    dup.assert_problem(409, "DUPLICATE_MUTING_SET");

    // Listing, filtered by group, and reading.
    let all = call(Method::GET, &host, MUTING, Some(&t), None).await;
    let listed = all.body.as_array().expect("array");
    assert!(
        listed.iter().any(|x| x["key"] == mk.as_str()),
        "{}",
        all.body
    );
    let filter = format!("{MUTING}?permissionSetGroupKey={gk}");
    let only = call(Method::GET, &host, &filter, Some(&t), None).await;
    assert_eq!(only.body.as_array().unwrap().len(), 1, "{}", only.body);
    let empty = format!("{MUTING}?permissionSetGroupKey={other_group}");
    let none = call(Method::GET, &host, &empty, Some(&t), None).await;
    assert_eq!(none.body, json!([]));
    let ghost = format!("{MUTING}?permissionSetGroupKey={}", key("nope"));
    call(Method::GET, &host, &ghost, Some(&t), None)
        .await
        .assert_problem(404, "GROUP_NOT_FOUND");
    let read = call(Method::GET, &host, &one, Some(&t), None).await;
    assert_eq!((read.status.as_u16(), &read.body["id"]), (200, &m["id"]));

    // PUT changes only what it names; mutes are replaced and validated against the group.
    let label = call(
        Method::PUT,
        &host,
        &one,
        Some(&t),
        Some(json!({ "label": "Renamed" })),
    )
    .await;
    label.assert_status(200);
    assert_eq!(label.body["mutes"], m["mutes"], "{}", label.body);
    let replaced = json!({ "mutes": ["customers:read"], "description": "why" });
    let res = call(Method::PUT, &host, &one, Some(&t), Some(replaced)).await;
    res.assert_status(200);
    assert_eq!(res.body["mutes"], json!(["customers:read"]), "{}", res.body);
    assert_eq!(res.body["description"], "why");
    let bad = call(
        Method::PUT,
        &host,
        &one,
        Some(&t),
        Some(json!({ "mutes": ["products:read"] })),
    )
    .await;
    bad.assert_problem(400, "MUTED_KEY_NOT_IN_GROUP");
    assert_eq!(bad.body["errors"][0]["pointer"], "/mutes/0", "{}", bad.body);
    let cleared = call(
        Method::PUT,
        &host,
        &one,
        Some(&t),
        Some(json!({ "description": null })),
    )
    .await;
    assert_eq!(cleared.body["description"], Value::Null);
    assert_eq!(
        cleared.body["mutes"],
        json!(["customers:read"]),
        "kept after the failed PUT"
    );

    // DELETE frees the group for a new muting set.
    call(Method::DELETE, &host, &one, Some(&t), None)
        .await
        .assert_status(204);
    call(Method::GET, &host, &one, Some(&t), None)
        .await
        .assert_problem(404, "MUTING_SET_NOT_FOUND");
    call(Method::DELETE, &host, &one, Some(&t), None)
        .await
        .assert_problem(404, "MUTING_SET_NOT_FOUND");
    let after = call(
        Method::GET,
        &host,
        &format!("{GROUPS}/{gk}"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(after.body["mutingSetKey"], Value::Null);
    mute(&host, &t, &key("mm"), &gk, json!([]))
        .await
        .assert_status(201);
    for g in [&gk, &other_group] {
        call(
            Method::DELETE,
            &host,
            &format!("{GROUPS}/{g}"),
            Some(&t),
            None,
        )
        .await
        .assert_status(204);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn invalid_muting_requests_are_4xx_and_write_nothing() {
    let host = host("acme");
    let t = admin(&host).await;
    let (sk, gk) = (key("ms"), key("mg"));
    set(&host, &t, &sk, json!(["customers:read"])).await;
    group(&host, &t, &gk, &[&sk]).await;
    let good = |extra: Value| {
        let mut b =
            json!({ "key": key("mm"), "label": "x", "permissionSetGroupKey": gk, "mutes": [] });
        b.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        b
    };
    for (body, pointer) in [
        (good(json!({ "key": "Bad Key" })), "/key"),
        (good(json!({ "label": "  " })), "/label"),
        (good(json!({ "description": "a\u{0}b" })), "/description"),
        (
            good(json!({ "permissionSetGroupKey": "" })),
            "/permissionSetGroupKey",
        ),
        (good(json!({ "mutes": ["customers"] })), "/mutes/0"),
        (
            good(json!({ "mutes": ["customers:read", "x y:read"] })),
            "/mutes/1",
        ),
    ] {
        let res = call(Method::POST, &host, MUTING, Some(&t), Some(body)).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.body["errors"][0]["pointer"], pointer, "{}", res.body);
    }
    let unknown = good(json!({ "mutes": ["customers:fly"] }));
    let res = call(Method::POST, &host, MUTING, Some(&t), Some(unknown)).await;
    res.assert_problem(400, "UNKNOWN_PERMISSION");
    assert_eq!(res.body["errors"][0]["pointer"], "/mutes/0");
    // A mute the group's sets do not grant, also when only one of two actions is granted.
    let outside = good(json!({ "mutes": ["customers:read", "orders:read"] }));
    let res = call(Method::POST, &host, MUTING, Some(&t), Some(outside)).await;
    res.assert_problem(400, "MUTED_KEY_NOT_IN_GROUP");
    assert_eq!(res.body["errors"][0]["pointer"], "/mutes/1", "{}", res.body);
    let partial = good(json!({ "mutes": ["customers:write"] }));
    let res = call(Method::POST, &host, MUTING, Some(&t), Some(partial)).await;
    res.assert_problem(400, "MUTED_KEY_NOT_IN_GROUP");
    // Unknown group and keys that cannot name a group are 404 GROUP_NOT_FOUND (NUL is a 400 above).
    for g in [key("nope"), "Bad Key".to_string()] {
        let body = good(json!({ "permissionSetGroupKey": g }));
        let res = call(Method::POST, &host, MUTING, Some(&t), Some(body)).await;
        res.assert_problem(404, "GROUP_NOT_FOUND");
    }
    let after = call(
        Method::GET,
        &host,
        &format!("{MUTING}?permissionSetGroupKey={gk}"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(after.body, json!([]), "nothing was written");
    call(
        Method::DELETE,
        &host,
        &format!("{GROUPS}/{gk}"),
        Some(&t),
        None,
    )
    .await
    .assert_status(204);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn malformed_keys_ids_and_bodies_are_4xx_never_500() {
    let host = host("acme");
    let t = admin(&host).await;
    let long = "a".repeat(500);
    for k in ["%00", "Bad%20Key", "%E2%82%AC", &long, "a%00b", ".."] {
        for method in [Method::GET, Method::PUT, Method::DELETE] {
            let res = call(
                method,
                &host,
                &format!("{MUTING}/{k}"),
                Some(&t),
                Some(json!({})),
            )
            .await;
            assert!(
                res.status.is_client_error(),
                "{k}: {} {}",
                res.status,
                res.body
            );
        }
    }
    let filter = format!("{MUTING}?permissionSetGroupKey=%00");
    let res = call(Method::GET, &host, &filter, Some(&t), None).await;
    res.assert_problem(404, "GROUP_NOT_FOUND");
    for body in [
        json!("x"),
        json!([]),
        json!(null),
        json!({ "mutes": "x" }),
        json!({ "mutes": [1] }),
        json!({ "key": 1 }),
        json!({ "label": null }),
        json!({ "key": "\u{0}" }),
    ] {
        let res = call(Method::POST, &host, MUTING, Some(&t), Some(body.clone())).await;
        assert!(
            res.status.is_client_error(),
            "{body}: {} {}",
            res.status,
            res.body
        );
        let put = format!("{MUTING}/no_such_muting");
        let res = call(Method::PUT, &host, &put, Some(&t), Some(body.clone())).await;
        assert!(
            res.status.is_client_error(),
            "{body}: {} {}",
            res.status,
            res.body
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_agent_cannot_use_any_muting_route_and_denied_writes_change_nothing() {
    let host = host("acme");
    let t = admin(&host).await;
    let agent = login(&host, AGENT, &env("CONTRACT_PASSWORD")).await;
    let (sk, gk, mk) = (key("ms"), key("mg"), key("mm"));
    set(&host, &t, &sk, json!(["customers:read"])).await;
    group(&host, &t, &gk, &[&sk]).await;
    mute(&host, &t, &mk, &gk, json!(["customers:read"]))
        .await
        .assert_status(201);
    let one = format!("{MUTING}/{mk}");
    let body = json!({ "key": key("mm"), "label": "x", "permissionSetGroupKey": gk, "mutes": [] });
    for (method, path) in [
        (Method::POST, MUTING.to_string()),
        (Method::GET, MUTING.to_string()),
        (Method::GET, one.clone()),
        (Method::PUT, one.clone()),
        (Method::DELETE, one.clone()),
    ] {
        let denied = call(
            method.clone(),
            &host,
            &path,
            Some(&agent),
            Some(body.clone()),
        )
        .await;
        denied.assert_problem(403, "FORBIDDEN");
        call(method, &host, &path, None, Some(body.clone()))
            .await
            .assert_problem(401, "UNAUTHORIZED");
    }
    let kept = call(Method::GET, &host, &one, Some(&t), None).await;
    assert_eq!(
        (kept.status.as_u16(), &kept.body["label"]),
        (200, &json!("Muting"))
    );
    assert_eq!(kept.body["mutes"], json!(["customers:read"]));
    call(
        Method::DELETE,
        &host,
        &format!("{GROUPS}/{gk}"),
        Some(&t),
        None,
    )
    .await
    .assert_status(204);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn one_tenant_cannot_see_or_use_the_muting_sets_of_another() {
    let (acme, globex) = (host("acme"), host("globex"));
    let (ta, tg) = (admin(&acme).await, admin(&globex).await);
    let (sk, gk, mk) = (key("ms"), key("mg"), key("mm"));
    set(&acme, &ta, &sk, json!(["customers:read"])).await;
    group(&acme, &ta, &gk, &[&sk]).await;
    mute(&acme, &ta, &mk, &gk, json!(["customers:read"]))
        .await
        .assert_status(201);
    let one = format!("{MUTING}/{mk}");
    for method in [Method::GET, Method::DELETE] {
        call(method, &globex, &one, Some(&tg), None)
            .await
            .assert_problem(404, "MUTING_SET_NOT_FOUND");
    }
    let put = Some(json!({ "label": "x", "mutes": [] }));
    call(Method::PUT, &globex, &one, Some(&tg), put)
        .await
        .assert_problem(404, "MUTING_SET_NOT_FOUND");
    let list = call(Method::GET, &globex, MUTING, Some(&tg), None).await;
    assert!(
        list.body
            .as_array()
            .unwrap()
            .iter()
            .all(|x| x["key"] != mk.as_str())
    );
    // Acme's group is not globex's; the same keys are free in globex and independent.
    mute(&globex, &tg, &key("mm"), &gk, json!([]))
        .await
        .assert_problem(404, "GROUP_NOT_FOUND");
    set(&globex, &tg, &sk, json!(["customers:read"])).await;
    group(&globex, &tg, &gk, &[&sk]).await;
    mute(&globex, &tg, &mk, &gk, json!(["customers:read"]))
        .await
        .assert_status(201);
    call(Method::DELETE, &globex, &one, Some(&tg), None)
        .await
        .assert_status(204);
    let kept = call(Method::GET, &acme, &one, Some(&ta), None).await;
    assert_eq!(
        kept.body["mutes"],
        json!(["customers:read"]),
        "{}",
        kept.body
    );
    for (h, t) in [(&acme, &ta), (&globex, &tg)] {
        call(Method::DELETE, h, &format!("{GROUPS}/{gk}"), Some(t), None)
            .await
            .assert_status(204);
    }
}
