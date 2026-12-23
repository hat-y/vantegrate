//! Rust-only object/field definition behavior (T10a, ADR-0001 D28, S23, S27) that has no TS
//! equivalent or goes beyond the shared contract: the `setup:manage` gate (the fixture agent is
//! 403 on every admin route but may discover), tenant isolation, the system objects seeded in every
//! tenant, every validation rule answered before the database, the audit of definition changes and
//! malformed ids/keys/bodies. HTTP against the running server (`TENANCY_BASE_URL`, tenants `acme`
//! and `globex`), superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters
//! the tenant) and `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` (the fixture admin). The shared
//! `api_contracts::custom_objects` tests cover the routes that also exist on TS.

mod builtin;
mod description;
mod field_access;
mod migration;
mod rules;

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

const AGENT: &str = "agent@example.test";
const ADMIN_PATH: &str = "/api/v1/admin/custom-objects";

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

    fn assert_status(&self, status: u16) -> &Self {
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
        self
    }

    /// The `errors[].pointer` values of a 400 problem.
    fn pointers(&self) -> Vec<String> {
        let errors = self.body["errors"].as_array().expect("errors");
        errors
            .iter()
            .map(|e| e["pointer"].as_str().unwrap().to_string())
            .collect()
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
    let content_type = res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    Res {
        status,
        content_type,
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

async fn agent(host: &str) -> String {
    login(host, AGENT, &env("CONTRACT_PASSWORD")).await
}

fn base(prefix: &str) -> String {
    format!("{prefix}{}", &Uuid::now_v7().simple().to_string()[12..])
}

async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

/// Creates an object (asserts 201) and returns its JSON.
async fn object(host: &str, t: &str, base_name: &str) -> Value {
    let body = json!({ "apiName": base_name, "label": "Rust", "pluralLabel": "Rusts" });
    let res = call(
        Method::POST,
        host,
        &format!("{ADMIN_PATH}/objects"),
        Some(t),
        Some(body),
    )
    .await;
    res.assert_status(201);
    res.body
}

async fn field(host: &str, t: &str, object_id: &str, body: Value) -> Res {
    let path = format!("{ADMIN_PATH}/objects/{object_id}/fields");
    call(Method::POST, host, &path, Some(t), Some(body)).await
}

fn api_names(list: &Value) -> Vec<String> {
    list["items"]
        .as_array()
        .unwrap_or_else(|| panic!("items in {list}"))
        .iter()
        .map(|i| i["apiName"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_agent_is_denied_every_admin_route_but_may_discover() {
    let host = host("acme");
    let (t, agent) = (admin(&host).await, agent(&host).await);
    let obj = object(&host, &t, &base("Gate")).await;
    let id = obj["id"].as_str().unwrap();
    let o = format!("{ADMIN_PATH}/objects/{id}");
    let stored = obj["apiName"].as_str().unwrap();
    let before = call(Method::GET, &host, &o, Some(&t), None).await.body;
    let body = json!({ "label": "x", "apiName": "X", "kind": "text", "pluralLabel": "Xs" });
    for (method, path) in [
        (Method::POST, format!("{ADMIN_PATH}/seed-builtin")),
        (Method::GET, format!("{ADMIN_PATH}/objects")),
        (Method::POST, format!("{ADMIN_PATH}/objects")),
        (
            Method::GET,
            format!("{ADMIN_PATH}/objects/by-api-name/{stored}"),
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
        assert!(
            denied.body["detail"]
                .as_str()
                .unwrap()
                .contains("setup:manage"),
            "{}",
            denied.body
        );
        call(method, &host, &path, None, Some(body.clone()))
            .await
            .assert_problem(401, "UNAUTHORIZED");
    }
    assert_eq!(
        call(Method::GET, &host, &o, Some(&t), None).await.body,
        before,
        "nothing changed"
    );

    // Discovery lists the object for any session; its schema needs `read` on the object (T26).
    let schema = format!("/api/v1/objects/{stored}/schema");
    call(
        Method::GET,
        &host,
        "/api/v1/objects?pageSize=100",
        Some(&agent),
        None,
    )
    .await
    .assert_status(200);
    call(Method::GET, &host, &schema, Some(&agent), None)
        .await
        .assert_problem(403, "FORBIDDEN");
    for path in ["/api/v1/objects?pageSize=100".to_string(), schema] {
        call(Method::GET, &host, &path, None, None)
            .await
            .assert_problem(401, "UNAUTHORIZED");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn tenants_never_see_or_touch_each_others_definitions() {
    let (acme, globex) = (host("acme"), host("globex"));
    let (ta, tg) = (admin(&acme).await, admin(&globex).await);
    let name = base("Iso");
    let obj = object(&acme, &ta, &name).await;
    let (id, stored) = (
        obj["id"].as_str().unwrap(),
        obj["apiName"].as_str().unwrap(),
    );
    let fid = field(
        &acme,
        &ta,
        id,
        json!({ "apiName": "F", "label": "F", "kind": "text" }),
    )
    .await;
    let fid = fid.assert_status(201).body["id"]
        .as_str()
        .unwrap()
        .to_string();

    let o = format!("{ADMIN_PATH}/objects/{id}");
    for (method, path, body) in [
        (Method::GET, o.clone(), None),
        (
            Method::GET,
            format!("{ADMIN_PATH}/objects/by-api-name/{stored}"),
            None,
        ),
        (Method::PATCH, o.clone(), Some(json!({ "label": "stolen" }))),
        (Method::POST, format!("{o}/disable"), None),
        (Method::POST, format!("{o}/restore"), None),
        (Method::GET, format!("{o}/fields"), None),
        (
            Method::POST,
            format!("{o}/fields"),
            Some(json!({ "apiName": "G", "label": "G", "kind": "text" })),
        ),
        (
            Method::PATCH,
            format!("{o}/fields/{fid}"),
            Some(json!({ "label": "stolen" })),
        ),
        (Method::POST, format!("{o}/fields/{fid}/disable"), None),
        (Method::POST, format!("{o}/fields/{fid}/restore"), None),
        (
            Method::GET,
            format!("/api/v1/objects/{stored}/schema"),
            None,
        ),
    ] {
        let res = call(method, &globex, &path, Some(&tg), body).await;
        res.assert_problem(404, "OBJECT_NOT_FOUND");
    }
    let list = call(
        Method::GET,
        &globex,
        &format!("{ADMIN_PATH}/objects?includeInactive=true&pageSize=100"),
        Some(&tg),
        None,
    )
    .await;
    assert!(
        !api_names(&list.body).contains(&stored.to_string()),
        "{}",
        list.body
    );
    let list = call(
        Method::GET,
        &globex,
        "/api/v1/objects?pageSize=100",
        Some(&tg),
        None,
    )
    .await;
    assert!(!api_names(&list.body).contains(&stored.to_string()));
    let own = call(Method::GET, &acme, &o, Some(&ta), None).await;
    assert_eq!(
        (own.body["label"].as_str(), own.body["isActive"].as_bool()),
        (Some("Rust"), Some(true))
    );

    // The same name is free in the other tenant and the two objects are independent.
    let twin = object(&globex, &tg, &name).await;
    assert_ne!(twin["id"], obj["id"]);
    call(
        Method::POST,
        &globex,
        &format!(
            "{ADMIN_PATH}/objects/{}/disable",
            twin["id"].as_str().unwrap()
        ),
        Some(&tg),
        None,
    )
    .await
    .assert_status(204);
    assert_eq!(
        call(Method::GET, &acme, &o, Some(&ta), None).await.body["isActive"],
        true
    );
    // A token of one tenant is useless on the other host.
    call(
        Method::GET,
        &globex,
        &format!("{ADMIN_PATH}/objects"),
        Some(&ta),
        None,
    )
    .await
    .assert_problem(401, "UNAUTHORIZED");
}
