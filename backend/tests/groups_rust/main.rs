//! Rust-only permission set group behavior (T9c1, ADR-0001 D26, S25, S26) that has no TS
//! equivalent or goes beyond the shared contract: the `setup:manage` gate, tenant isolation, `/me`
//! reflecting component and membership changes at once, membership expiration, the
//! last-administrator guard (compares permanent managers before/after, L53) and malformed
//! keys/ids. HTTP against the running server (`TENANCY_BASE_URL`, tenants `acme` and `globex`),
//! superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters the tenant),
//! `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` (the fixture admin). The shared
//! `api_contracts::groups` tests cover the routes that also exist on TS.

#[path = "../common/onboarding.rs"]
mod onboarding;

mod default_app;
mod guard;
mod members;

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

const AGENT: &str = "agent@example.test";
const USER_PASSWORD: &str = "Fresh-User-Pass-1!";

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

fn iso(offset_ms: i64) -> String {
    let at = chrono::Utc::now() + chrono::Duration::milliseconds(offset_ms);
    at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// A new user of the host's tenant without any capability: `(id, token)`.
async fn new_user(host: &str, admin: &str) -> (String, String) {
    let email = format!("{}@example.test", key("gru"));
    let body = json!({ "email": email, "displayName": "Group User" });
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
    let path = "/api/v1/permission-set-groups";
    let res = call(Method::POST, host, path, Some(t), Some(body)).await;
    res.assert_status(201);
    res.body
}

async fn join(host: &str, t: &str, uid: &str, group_key: &str, exp: Value) -> Res {
    let path = format!("/api/v1/users/{uid}/permission-set-groups/{group_key}");
    let body = json!({ "expirationDate": exp });
    call(Method::POST, host, &path, Some(t), Some(body)).await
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

fn component_keys(group: &Value) -> Vec<String> {
    let comps = group["componentSets"].as_array().expect("componentSets");
    comps
        .iter()
        .map(|c| c["key"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn groups_render_their_muting_set_key_and_creation_is_all_or_nothing() {
    let host = host("acme");
    let t = admin(&host).await;
    // The seeded group has a muting set; it is shown read-only. A new one has none.
    let list = call(
        Method::GET,
        &host,
        "/api/v1/permission-set-groups",
        Some(&t),
        None,
    )
    .await;
    list.assert_status(200);
    let seeded = list.body["groups"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["key"] == "sales_team")
        .unwrap_or_else(|| panic!("sales_team in {}", list.body));
    assert_eq!(seeded["mutingSetKey"], "no_order_delete", "{seeded}");
    let (gk, sk) = (key("gr"), key("gs"));
    set(&host, &t, &sk, json!(["orders:read"])).await;
    let created = group(&host, &t, &gk, &[&sk]).await;
    assert_eq!(created["mutingSetKey"], Value::Null, "{created}");
    assert_eq!(component_keys(&created), std::slice::from_ref(&sk));
    assert!(created["createdBy"].is_string(), "{created}");

    // An unknown initial set is a 404 and the group is not created (TS left it behind).
    let bad = key("gr");
    let body = json!({ "key": bad, "label": "x", "initialSets": [sk, key("nope")] });
    let path = "/api/v1/permission-set-groups";
    let res = call(Method::POST, &host, path, Some(&t), Some(body)).await;
    res.assert_problem(404, "SET_NOT_FOUND");
    let after = call(Method::GET, &host, &format!("{path}/{bad}"), Some(&t), None).await;
    after.assert_problem(404, "GROUP_NOT_FOUND");
    // Bad key/label/description are 400 and create nothing.
    for body in [
        json!({ "key": "Bad Key", "label": "x" }),
        json!({ "key": key("gr"), "label": "  " }),
        json!({ "key": key("gr"), "label": "x", "description": "a\u{0}b" }),
        json!({ "key": key("gr"), "label": "x", "initialSets": "no" }),
    ] {
        call(Method::POST, &host, path, Some(&t), Some(body))
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    // PUT with `description: null` clears it; the editor is recorded.
    let one = format!("{path}/{gk}");
    let res = call(
        Method::PUT,
        &host,
        &one,
        Some(&t),
        Some(json!({ "description": null })),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["description"], Value::Null);
    assert_eq!(res.body["label"], "Group");
    call(Method::DELETE, &host, &one, Some(&t), None)
        .await
        .assert_status(204);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_agent_cannot_use_any_group_route_and_denied_writes_change_nothing() {
    let host = host("acme");
    let t = admin(&host).await;
    let agent = login(&host, AGENT, &env("CONTRACT_PASSWORD")).await;
    let (gk, sk) = (key("gr"), key("gs"));
    set(&host, &t, &sk, json!(["orders:read"])).await;
    group(&host, &t, &gk, &[]).await;
    let (uid, _) = new_user(&host, &t).await;
    let g = format!("/api/v1/permission-set-groups/{gk}");
    let m = format!("/api/v1/users/{uid}/permission-set-groups/{gk}");
    let body = json!({ "key": key("gr"), "label": "x", "setKey": sk, "expirationDate": null });
    for (method, path) in [
        (Method::POST, "/api/v1/permission-set-groups".to_string()),
        (Method::GET, "/api/v1/permission-set-groups".to_string()),
        (Method::GET, g.clone()),
        (Method::PUT, g.clone()),
        (Method::DELETE, g.clone()),
        (Method::POST, format!("{g}/components")),
        (Method::DELETE, format!("{g}/components")),
        (Method::GET, format!("{g}/assignments")),
        (Method::POST, m.clone()),
        (Method::PATCH, m.clone()),
        (Method::DELETE, m.clone()),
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
        let anon = call(method, &host, &path, None, Some(body.clone())).await;
        anon.assert_problem(401, "UNAUTHORIZED");
    }
    let kept = call(Method::GET, &host, &g, Some(&t), None).await;
    assert_eq!(
        (kept.status.as_u16(), &kept.body["label"]),
        (200, &json!("Group"))
    );
    assert_eq!(component_keys(&kept.body), Vec::<String>::new());
    let rows = call(
        Method::GET,
        &host,
        &format!("{g}/assignments"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(rows.body["assignments"], json!([]));
    call(Method::DELETE, &host, &g, Some(&t), None)
        .await
        .assert_status(204);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn one_tenant_cannot_see_or_use_the_groups_sets_and_users_of_another() {
    let (acme, globex) = (host("acme"), host("globex"));
    let (ta, tg) = (admin(&acme).await, admin(&globex).await);
    let (gk, sk) = (key("gr"), key("gs"));
    set(&acme, &ta, &sk, json!(["orders:read"])).await;
    group(&acme, &ta, &gk, &[&sk]).await;
    let (uid_globex, _) = new_user(&globex, &tg).await;
    let g = format!("/api/v1/permission-set-groups/{gk}");

    for path in [g.clone(), format!("{g}/assignments")] {
        let res = call(Method::GET, &globex, &path, Some(&tg), None).await;
        res.assert_problem(404, "GROUP_NOT_FOUND");
    }
    let list = call(
        Method::GET,
        &globex,
        "/api/v1/permission-set-groups",
        Some(&tg),
        None,
    )
    .await;
    assert!(
        list.body["groups"]
            .as_array()
            .unwrap()
            .iter()
            .all(|x| x["key"] != gk.as_str())
    );
    call(
        Method::PUT,
        &globex,
        &g,
        Some(&tg),
        Some(json!({ "label": "x" })),
    )
    .await
    .assert_problem(404, "GROUP_NOT_FOUND");
    call(Method::DELETE, &globex, &g, Some(&tg), None)
        .await
        .assert_problem(404, "GROUP_NOT_FOUND");
    // Globex's group of the same key is a different group; acme's set is not globex's.
    group(&globex, &tg, &gk, &[]).await;
    let body = json!({ "setKey": sk });
    call(
        Method::POST,
        &globex,
        &format!("{g}/components"),
        Some(&tg),
        Some(body),
    )
    .await
    .assert_problem(404, "SET_NOT_FOUND");
    // A globex user cannot join an acme group, an acme user cannot join a globex one.
    join(&acme, &ta, &uid_globex, &gk, Value::Null)
        .await
        .assert_problem(404, "USER_NOT_FOUND");
    let (uid_acme, _) = new_user(&acme, &ta).await;
    join(&globex, &tg, &uid_acme, &gk, Value::Null)
        .await
        .assert_problem(404, "USER_NOT_FOUND");
    // Acme's group is untouched.
    let kept = call(Method::GET, &acme, &g, Some(&ta), None).await;
    assert_eq!(component_keys(&kept.body), [sk]);
    for (h, t) in [(&acme, &ta), (&globex, &tg)] {
        call(Method::DELETE, h, &g, Some(t), None)
            .await
            .assert_status(204);
    }
}
