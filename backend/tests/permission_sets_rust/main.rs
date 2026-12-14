//! Rust-only permission set behavior (T9b2, ADR-0001 D24, ADR-0002, S21, S23) that has no TS
//! equivalent: grant storage and validation, the `setup:manage` gate, tenant isolation, `/me`
//! reflecting changes at once, expiration, malformed keys/ids and what deleting a set removes.
//! HTTP against the running server (`TENANCY_BASE_URL`, tenants `acme` and `globex`), superuser
//! SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters the tenant) to inspect
//! storage and build group fixtures, `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` (the fixture admin).
//! The shared `api_contracts::permission_sets` tests cover the routes that also exist on TS.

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
    let email = format!("{}@example.test", key("psu"));
    let body = json!({ "email": email, "password": USER_PASSWORD, "displayName": "PS User" });
    let res = call(
        Method::POST,
        host,
        "/api/v1/auth/register",
        Some(admin),
        Some(body),
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
    (
        res.body["id"].as_str().unwrap().to_string(),
        login(host, &email, USER_PASSWORD).await,
    )
}

async fn set(host: &str, t: &str, key: &str, grants: Value) -> Res {
    let body = json!({ "key": key, "label": format!("Set {key}"), "grants": grants });
    call(
        Method::POST,
        host,
        "/api/v1/permission-sets",
        Some(t),
        Some(body),
    )
    .await
}

async fn assign(host: &str, t: &str, uid: &str, key: &str, exp: Value) -> Res {
    let path = format!("/api/v1/users/{uid}/permission-sets/{key}");
    call(
        Method::POST,
        host,
        &path,
        Some(t),
        Some(json!({ "expirationDate": exp })),
    )
    .await
}

async fn me(host: &str, t: &str) -> Vec<String> {
    let res = call(Method::GET, host, "/api/v1/auth/me", Some(t), None).await;
    let perms = res.body["user"]["permissions"]
        .as_array()
        .expect("permissions")
        .clone();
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

async fn tenant_id(pool: &sqlx::PgPool, slug: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(slug)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn iso(offset_ms: i64) -> String {
    let at = chrono::Utc::now() + chrono::Duration::milliseconds(offset_ms);
    at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn grants_are_stored_as_type_key_mask_and_rendered_back_sorted() {
    let (h, pool) = (host("acme"), sql().await);
    let (t, k) = (admin(&h).await, key("g"));
    let input = json!([
        "tool.summarize:execute",
        "orders:write",
        "customers:read",
        "customers:read",
        "tab.sellium.chat:available",
        "app.sellium:hidden",
        "customers.phone:edit",
        "orders:read"
    ]);
    let res = set(&h, &t, &k, input).await;
    assert_eq!(res.status, 201, "{}", res.body);
    // Duplicates and `orders:write` (= create + edit) merge per resource; the output is sorted.
    let expected = [
        "app.sellium:hidden",
        "customers.phone:edit",
        "customers:read",
        "orders:create",
        "orders:edit",
        "orders:read",
        "tab.sellium.chat:available",
        "tool.summarize:execute",
    ];
    assert_eq!(res.body["grants"], json!(expected));
    assert!(res.body["description"].is_null() && res.body["createdBy"].is_string());

    let stored = |pool: sqlx::PgPool, k: String| async move {
        let rows: Vec<(String, String, i32)> = sqlx::query_as(
            "SELECT g.resource_type, g.resource_key, g.actions_mask FROM permission_set_grants g \
             JOIN permission_sets s ON s.id = g.permission_set_id WHERE s.key = $1 ORDER BY 1, 2",
        )
        .bind(k)
        .fetch_all(&pool)
        .await
        .unwrap();
        rows
    };
    let rows = stored(pool.clone(), k.clone()).await;
    let want = [
        ("app", "sellium", 256),
        ("field", "customers.phone", 4),
        ("object", "customers", 1),
        ("object", "orders", 7),
        ("tab", "sellium.chat", 64),
        ("tool", "summarize", 1024),
    ];
    let want: Vec<_> = want
        .iter()
        .map(|(a, b, c)| (a.to_string(), b.to_string(), *c))
        .collect();
    assert_eq!(rows, want);

    // PUT: description null clears it; `grants: []` clears the grants; a blank label is refused.
    let path = format!("/api/v1/permission-sets/{k}");
    let res = call(
        Method::PUT,
        &h,
        &path,
        Some(&t),
        Some(json!({ "description": "x" })),
    )
    .await;
    assert_eq!(res.body["description"], "x");
    let res = call(
        Method::PUT,
        &h,
        &path,
        Some(&t),
        Some(json!({ "description": null, "grants": [] })),
    )
    .await;
    assert_eq!(
        (res.body["description"].is_null(), &res.body["grants"]),
        (true, &json!([])),
        "{}",
        res.body
    );
    assert!(stored(pool.clone(), k.clone()).await.is_empty());
    let blank = call(
        Method::PUT,
        &h,
        &path,
        Some(&t),
        Some(json!({ "label": "  " })),
    )
    .await;
    blank.assert_problem(400, "VALIDATION_ERROR");
    call(Method::DELETE, &h, &path, Some(&t), None).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn invalid_grants_and_text_are_client_errors_that_create_nothing() {
    let h = host("acme");
    let t = admin(&h).await;
    let many: Vec<String> = (0..501).map(|i| format!("obj{i}:read")).collect();
    let cases: Vec<(Value, &str)> = vec![
        (json!(["orders:fly"]), "UNKNOWN_PERMISSION"),
        (json!(["customers:manage"]), "UNKNOWN_PERMISSION"),
        (json!(["tab:available"]), "UNKNOWN_PERMISSION"),
        (json!(["orders"]), "VALIDATION_ERROR"),
        (json!([""]), "VALIDATION_ERROR"),
        (json!(["setup.x:manage"]), "VALIDATION_ERROR"),
        (json!(["orders:read\u{0}"]), "VALIDATION_ERROR"),
        (json!([5]), "VALIDATION_ERROR"),
        (json!("orders:read"), "VALIDATION_ERROR"),
        (json!(many), "VALIDATION_ERROR"),
    ];
    for (grants, code) in cases {
        let k = key("bad");
        let res = set(&h, &t, &k, grants.clone()).await;
        res.assert_problem(400, code);
        assert!(res.body["errors"].as_array().is_some(), "{grants}");
        let get = call(
            Method::GET,
            &h,
            &format!("/api/v1/permission-sets/{k}"),
            Some(&t),
            None,
        )
        .await;
        get.assert_problem(404, "PERMISSION_SET_NOT_FOUND");
    }
    for body in [
        json!({ "key": "a\u{0}b", "label": "x" }),
        json!({ "key": key("n"), "label": "a\u{0}b" }),
        json!({ "key": key("n"), "label": "x", "description": "a\u{0}b" }),
        json!({ "key": key("n"), "label": "x".repeat(201) }),
    ] {
        let res = call(
            Method::POST,
            &h,
            "/api/v1/permission-sets",
            Some(&t),
            Some(body),
        )
        .await;
        res.assert_problem(400, "VALIDATION_ERROR");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn an_agent_cannot_use_any_route_nor_grant_itself_setup_manage() {
    let h = host("acme");
    let (a, agent) = (
        admin(&h).await,
        login(&h, AGENT, &env("CONTRACT_PASSWORD")).await,
    );
    let agent_id = {
        let me = call(Method::GET, &h, "/api/v1/auth/me", Some(&agent), None).await;
        assert!(
            !me.body["user"]["permissions"]
                .to_string()
                .contains("setup:manage")
        );
        let users = call(Method::GET, &h, "/api/v1/users", Some(&a), None).await;
        let row = users.body["users"]
            .as_array()
            .unwrap()
            .iter()
            .find(|u| u["email"] == AGENT)
            .unwrap()
            .clone();
        row["id"].as_str().unwrap().to_string()
    };
    let (k, admin_set) = (key("own"), "system_administrator");
    let routes = [
        (
            Method::POST,
            "/api/v1/permission-sets".to_string(),
            json!({ "key": k, "label": "x", "grants": ["setup:manage"] }),
        ),
        (Method::GET, "/api/v1/permission-sets".into(), Value::Null),
        (
            Method::GET,
            format!("/api/v1/permission-sets/{admin_set}"),
            Value::Null,
        ),
        (
            Method::PUT,
            "/api/v1/permission-sets/sales_agent".to_string(),
            json!({ "grants": ["setup:manage"] }),
        ),
        (
            Method::DELETE,
            format!("/api/v1/permission-sets/{admin_set}"),
            Value::Null,
        ),
        (
            Method::GET,
            format!("/api/v1/permission-sets/{admin_set}/assignments"),
            Value::Null,
        ),
        (Method::GET, "/api/v1/users".into(), Value::Null),
        (
            Method::POST,
            format!("/api/v1/users/{agent_id}/permission-sets/{admin_set}"),
            json!({}),
        ),
        (
            Method::PATCH,
            format!("/api/v1/users/{agent_id}/permission-sets/{admin_set}"),
            json!({ "expirationDate": null }),
        ),
        (
            Method::DELETE,
            format!("/api/v1/users/{agent_id}/permission-sets/{admin_set}"),
            Value::Null,
        ),
    ];
    for (method, path, body) in routes {
        let body = (!body.is_null()).then_some(body);
        let res = call(method.clone(), &h, &path, Some(&agent), body.clone()).await;
        assert_eq!(res.status, 403, "{method} {path}: {}", res.body);
        res.assert_problem(403, "FORBIDDEN");
        assert_eq!(res.body["detail"], "missing capability setup:manage");
        call(method, &h, &path, None, body)
            .await
            .assert_problem(401, "UNAUTHORIZED");
    }
    // Nothing happened: no such set, still no capability, and the admin set is intact.
    call(
        Method::GET,
        &h,
        &format!("/api/v1/permission-sets/{k}"),
        Some(&a),
        None,
    )
    .await
    .assert_problem(404, "PERMISSION_SET_NOT_FOUND");
    assert!(!me(&h, &agent).await.contains(&"setup:manage".to_string()));
    let rows = call(
        Method::GET,
        &h,
        &format!("/api/v1/permission-sets/{admin_set}/assignments"),
        Some(&a),
        None,
    )
    .await;
    assert!(
        rows.body["assignments"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["email"] != AGENT),
        "{}",
        rows.body
    );
    let kept = call(
        Method::GET,
        &h,
        &format!("/api/v1/permission-sets/{admin_set}"),
        Some(&a),
        None,
    )
    .await;
    assert!(
        kept.body["grants"]
            .as_array()
            .unwrap()
            .contains(&json!("setup:manage"))
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn one_tenant_cannot_read_or_assign_the_sets_and_users_of_another() {
    let (acme, globex) = (host("acme"), host("globex"));
    let (ta, tg) = (admin(&acme).await, admin(&globex).await);
    let (ua, _) = new_user(&acme, &ta).await;
    let (ug, _) = new_user(&globex, &tg).await;
    let (ka, kg) = (key("iso"), key("iso"));
    assert_eq!(
        set(&acme, &ta, &ka, json!(["orders:read"])).await.status,
        201
    );
    assert_eq!(
        set(&globex, &tg, &kg, json!(["orders:read"])).await.status,
        201
    );
    assign(&acme, &ta, &ua, &ka, Value::Null).await;

    let p = |k: &str| format!("/api/v1/permission-sets/{k}");
    for (m, path, body) in [
        (Method::GET, p(&ka), None),
        (Method::PUT, p(&ka), Some(json!({ "label": "hijack" }))),
        (Method::DELETE, p(&ka), None),
        (Method::GET, format!("{}/assignments", p(&ka)), None),
    ] {
        call(m, &globex, &path, Some(&tg), body)
            .await
            .assert_problem(404, "PERMISSION_SET_NOT_FOUND");
    }
    let list = call(
        Method::GET,
        &globex,
        "/api/v1/permission-sets",
        Some(&tg),
        None,
    )
    .await;
    assert!(
        list.body
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["key"] != ka.as_str())
    );
    let users = call(Method::GET, &globex, "/api/v1/users", Some(&tg), None).await;
    assert!(
        users.body["users"]
            .as_array()
            .unwrap()
            .iter()
            .all(|u| u["id"] != ua.as_str())
    );
    // Neither a foreign user nor a foreign set can be used in an assignment.
    assign(&globex, &tg, &ua, &kg, Value::Null)
        .await
        .assert_problem(404, "USER_NOT_FOUND");
    assign(&globex, &tg, &ug, &ka, Value::Null)
        .await
        .assert_problem(404, "PERMISSION_SET_NOT_FOUND");
    let path = format!("/api/v1/users/{ua}/permission-sets/{kg}");
    call(Method::DELETE, &globex, &path, Some(&tg), None)
        .await
        .assert_problem(404, "USER_NOT_FOUND");
    call(
        Method::PATCH,
        &globex,
        &path,
        Some(&tg),
        Some(json!({ "expirationDate": null })),
    )
    .await
    .assert_problem(404, "USER_NOT_FOUND");

    // acme's set, assignment and the grant itself are untouched; the same key is free in globex.
    let ours = call(
        Method::GET,
        &acme,
        &format!("{}/assignments", p(&ka)),
        Some(&ta),
        None,
    )
    .await;
    assert_eq!(
        ours.body["assignments"].as_array().unwrap().len(),
        1,
        "{}",
        ours.body
    );
    assert_eq!(set(&globex, &tg, &ka, json!([])).await.status, 201);
    let mine = call(Method::GET, &acme, &p(&ka), Some(&ta), None).await;
    assert_eq!(mine.body["grants"], json!(["orders:read"]));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn capabilities_follow_grants_set_edits_expiration_and_revocation_immediately() {
    let h = host("acme");
    let a = admin(&h).await;
    let (uid, ut) = new_user(&h, &a).await;
    assert!(me(&h, &ut).await.is_empty());
    let k = key("live");
    set(&h, &a, &k, json!(["orders:read"])).await;

    // The same access token sees each change on its next request.
    assert_eq!(assign(&h, &a, &uid, &k, Value::Null).await.status, 201);
    assert_eq!(me(&h, &ut).await, ["orders:read"]);
    let path = format!("/api/v1/permission-sets/{k}");
    call(
        Method::PUT,
        &h,
        &path,
        Some(&a),
        Some(json!({ "grants": ["orders:write", "customers:read"] })),
    )
    .await;
    assert_eq!(
        me(&h, &ut).await,
        ["customers:read", "orders:create", "orders:edit"]
    );

    // Expiration boundary: a date 1.5 s ahead is accepted and live, then drops out by itself;
    // the assignment row stays listed (TS parity) until it is revoked.
    let res = assign(&h, &a, &uid, &k, json!(iso(1500))).await;
    assert_eq!(res.status, 201, "{}", res.body);
    assert_eq!(me(&h, &ut).await.len(), 3);
    tokio::time::sleep(std::time::Duration::from_millis(1800)).await;
    assert!(me(&h, &ut).await.is_empty());
    let rows = call(
        Method::GET,
        &h,
        &format!("{path}/assignments"),
        Some(&a),
        None,
    )
    .await;
    assert_eq!(rows.body["assignments"].as_array().unwrap().len(), 1);
    // Moving the expiration forward (PATCH) revives it; a date at or before now is refused.
    let patch = format!("/api/v1/users/{uid}/permission-sets/{k}");
    let res = call(
        Method::PATCH,
        &h,
        &patch,
        Some(&a),
        Some(json!({ "expirationDate": iso(60_000) })),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(me(&h, &ut).await.len(), 3);
    let res = call(
        Method::PATCH,
        &h,
        &patch,
        Some(&a),
        Some(json!({ "expirationDate": iso(-1) })),
    )
    .await;
    res.assert_problem(400, "EXPIRATION_IN_PAST");
    assert_eq!(me(&h, &ut).await.len(), 3);

    // Revoking and deleting the set both remove the capability at once.
    assert_eq!(
        call(Method::DELETE, &h, &patch, Some(&a), None)
            .await
            .status,
        204
    );
    assert!(me(&h, &ut).await.is_empty());
    assign(&h, &a, &uid, &k, Value::Null).await;
    assert_eq!(me(&h, &ut).await.len(), 3);
    assert_eq!(
        call(Method::DELETE, &h, &path, Some(&a), None).await.status,
        204
    );
    assert!(me(&h, &ut).await.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn malformed_keys_and_ids_are_not_found_and_never_a_server_error() {
    let h = host("acme");
    let a = admin(&h).await;
    let (uid, _) = new_user(&h, &a).await;
    let k = key("mal");
    set(&h, &a, &k, json!([])).await;
    let long = "a".repeat(5000);
    let bad_keys = [
        "%00",
        "a%00b",
        "A",
        "a.b",
        "a%20b",
        "1a",
        "%C3%A9",
        "-x",
        long.as_str(),
    ];
    let bad_ids = [
        "%00",
        "not-a-uuid",
        "0",
        "%C3%A9",
        "00000000-0000-0000-0000-000000000000",
        long.as_str(),
    ];
    let mut seen = 0;
    for bad in bad_keys {
        for (m, p) in [
            (Method::GET, format!("/api/v1/permission-sets/{bad}")),
            (Method::PUT, format!("/api/v1/permission-sets/{bad}")),
            (Method::DELETE, format!("/api/v1/permission-sets/{bad}")),
            (
                Method::GET,
                format!("/api/v1/permission-sets/{bad}/assignments"),
            ),
            (
                Method::POST,
                format!("/api/v1/users/{uid}/permission-sets/{bad}"),
            ),
            (
                Method::PATCH,
                format!("/api/v1/users/{uid}/permission-sets/{bad}"),
            ),
            (
                Method::DELETE,
                format!("/api/v1/users/{uid}/permission-sets/{bad}"),
            ),
        ] {
            let res = call(
                m.clone(),
                &h,
                &p,
                Some(&a),
                Some(json!({ "label": "x", "expirationDate": null })),
            )
            .await;
            assert_eq!(
                res.status,
                404,
                "{m} {}: {}",
                &p[..p.len().min(90)],
                res.body
            );
            res.assert_problem(404, "PERMISSION_SET_NOT_FOUND");
            seen += 1;
        }
    }
    for bad in bad_ids {
        for m in [Method::POST, Method::PATCH, Method::DELETE] {
            let p = format!("/api/v1/users/{bad}/permission-sets/{k}");
            let res = call(
                m.clone(),
                &h,
                &p,
                Some(&a),
                Some(json!({ "expirationDate": null })),
            )
            .await;
            assert_eq!(
                res.status,
                404,
                "{m} {}: {}",
                &p[..p.len().min(90)],
                res.body
            );
            res.assert_problem(404, "USER_NOT_FOUND");
            seen += 1;
        }
    }
    assert_eq!(seen, 9 * 7 + 6 * 3);
    // Malformed bodies of the user routes are 400, a missing PATCH member too.
    let p = format!("/api/v1/users/{uid}/permission-sets/{k}");
    for (m, body) in [
        (Method::POST, json!({ "expirationDate": "tomorrow" })),
        (Method::POST, json!({ "expirationDate": 5 })),
        (Method::PATCH, json!({})),
    ] {
        call(m, &h, &p, Some(&a), Some(body))
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    call(
        Method::DELETE,
        &h,
        &format!("/api/v1/permission-sets/{k}"),
        Some(&a),
        None,
    )
    .await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn deleting_a_set_removes_its_grants_assignments_and_group_components_only() {
    let (h, pool) = (host("acme"), sql().await);
    let a = admin(&h).await;
    let tenant = tenant_id(&pool, "acme").await;
    let (uid, ut) = new_user(&h, &a).await;
    let (doomed, kept, group) = (key("del"), key("keep"), key("grp"));
    set(&h, &a, &doomed, json!(["orders:read"])).await;
    set(&h, &a, &kept, json!(["customers:read"])).await;
    // Group fixture (T9c owns the group routes): the group holds both sets.
    let gid = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO permission_set_groups (id, tenant_id, key, label) VALUES ($1, $2, $3, 'G')",
    )
    .bind(gid)
    .bind(tenant)
    .bind(&group)
    .execute(&pool)
    .await
    .unwrap();
    for k in [&doomed, &kept] {
        sqlx::query(
            "INSERT INTO permission_set_group_components (id, tenant_id, permission_set_group_id, permission_set_id) \
             SELECT $1, $2, $3, id FROM permission_sets WHERE tenant_id = $2 AND key = $4",
        )
        .bind(Uuid::now_v7()).bind(tenant).bind(gid).bind(k).execute(&pool).await.unwrap();
    }
    sqlx::query("INSERT INTO user_permission_set_groups (id, tenant_id, user_id, permission_set_group_id) VALUES ($1, $2, $3, $4)")
        .bind(Uuid::now_v7()).bind(tenant).bind(Uuid::parse_str(&uid).unwrap()).bind(gid).execute(&pool).await.unwrap();
    assign(&h, &a, &uid, &doomed, Value::Null).await;
    assert_eq!(me(&h, &ut).await, ["customers:read", "orders:read"]);

    let res = call(
        Method::DELETE,
        &h,
        &format!("/api/v1/permission-sets/{doomed}"),
        Some(&a),
        None,
    )
    .await;
    assert_eq!(res.status, 204, "{}", res.body);
    // The user keeps what the group still grants through the other set, and nothing else.
    assert_eq!(me(&h, &ut).await, ["customers:read"]);
    let count = |sql: &'static str, k: String| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, i64>(sql)
                .bind(tenant)
                .bind(k)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };
    for (what, sql, want) in [
        (
            "grants of the deleted set",
            "SELECT count(*) FROM permission_set_grants g JOIN permission_sets s ON s.id = g.permission_set_id WHERE s.tenant_id = $1 AND s.key = $2",
            0,
        ),
        (
            "assignments",
            "SELECT count(*) FROM user_permission_sets u JOIN permission_sets s ON s.id = u.permission_set_id WHERE s.tenant_id = $1 AND s.key = $2",
            0,
        ),
        (
            "the group itself",
            "SELECT count(*) FROM permission_set_groups WHERE tenant_id = $1 AND key = $2",
            1,
        ),
        (
            "components of the group",
            "SELECT count(*) FROM permission_set_group_components c JOIN permission_set_groups g ON g.id = c.permission_set_group_id WHERE c.tenant_id = $1 AND g.key = $2",
            1,
        ),
    ] {
        let k = if what == "the group itself" || what.starts_with("components") {
            group.clone()
        } else {
            doomed.clone()
        };
        assert_eq!(count(sql, k).await, want, "{what}");
    }
    call(
        Method::DELETE,
        &h,
        &format!("/api/v1/permission-sets/{kept}"),
        Some(&a),
        None,
    )
    .await;
    sqlx::query("DELETE FROM permission_set_groups WHERE id = $1")
        .bind(gid)
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn the_user_catalog_lists_email_role_and_state_sorted_by_email() {
    let h = host("acme");
    let a = admin(&h).await;
    let (uid, _) = new_user(&h, &a).await;
    let res = call(Method::GET, &h, "/api/v1/users", Some(&a), None).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let users = res.body["users"].as_array().unwrap();
    let emails: Vec<&str> = users.iter().map(|u| u["email"].as_str().unwrap()).collect();
    let mut sorted = emails.clone();
    sorted.sort_unstable();
    assert_eq!(emails, sorted);
    let admin_row = users
        .iter()
        .find(|u| u["email"] == env("CONTRACT_USERNAME").as_str())
        .unwrap();
    assert_eq!(
        (&admin_row["roleKey"], &admin_row["roleLabel"]),
        (&json!("ceo"), &json!("Director general"))
    );
    let fresh = users.iter().find(|u| u["id"] == uid.as_str()).unwrap();
    assert!(
        fresh["roleKey"].is_null() && fresh["roleLabel"].is_null() && fresh["isActive"] == true,
        "{fresh}"
    );
    let mut members: Vec<&String> = fresh.as_object().unwrap().keys().collect();
    members.sort();
    assert_eq!(
        members,
        [
            "createdAt",
            "displayName",
            "email",
            "id",
            "isActive",
            "roleKey",
            "roleLabel"
        ]
    );
    assert!(fresh.get("passwordHash").is_none() && fresh.get("password_hash").is_none());
}

// ---- Last-administrator guard (T22, S26) --------------------------------------------------
// Every test works in its OWN tenant (acme and globex keep their admins, so a 409 here also proves
// the guard is tenant-scoped: other tenants' administrators do not count). Users, sets and
// assignments are built with superuser SQL; the writes under test go through HTTP.

const ADMIN_SET: &str = "system_administrator";

struct Fx {
    host: String,
    pool: sqlx::PgPool,
    tid: Uuid,
    /// `(user id, token)`; every user holds `system_administrator`.
    admins: Vec<(Uuid, String)>,
}

impl Fx {
    async fn new(n: usize) -> Fx {
        let pool = sql().await;
        let (tid, slug) = (Uuid::now_v7(), key("t22").replace('-', ""));
        sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'T22 fixture')")
            .bind(tid)
            .bind(&slug)
            .execute(&pool)
            .await
            .unwrap();
        let set_id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Admin')",
        )
        .bind(set_id)
        .bind(tid)
        .bind(ADMIN_SET)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) VALUES ($1, $2, $3, 'setup', 'setup', 512)")
            .bind(Uuid::now_v7()).bind(tid).bind(set_id).execute(&pool).await.unwrap();
        let mut fx = Fx {
            host: host(&slug),
            pool,
            tid,
            admins: vec![],
        };
        for _ in 0..n {
            let (id, email) = fx.insert_user(true).await;
            fx.hold(id, ADMIN_SET, "NULL").await;
            let token = login(&fx.host, &email, &env("CONTRACT_PASSWORD")).await;
            fx.admins.push((id, token));
        }
        fx
    }

    /// A user with the fixture admin's password hash; `(id, email)`.
    async fn insert_user(&self, active: bool) -> (Uuid, String) {
        let (id, email) = (Uuid::now_v7(), format!("{}@example.test", key("u")));
        sqlx::query("INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) SELECT $1, $2, $3, password_hash, 'T22 User', $4 FROM users WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme') AND email = $5")
            .bind(id).bind(self.tid).bind(&email).bind(active).bind(env("CONTRACT_USERNAME"))
            .execute(&self.pool).await.unwrap();
        (id, email)
    }

    /// Replaces the user's assignment of `set` with one expiring at the SQL expression `exp`.
    async fn hold(&self, user: Uuid, set: &str, exp: &str) {
        sqlx::query("DELETE FROM user_permission_sets WHERE user_id = $1 AND permission_set_id = (SELECT id FROM permission_sets WHERE tenant_id = $2 AND key = $3)")
            .bind(user).bind(self.tid).bind(set).execute(&self.pool).await.unwrap();
        sqlx::query(&format!("INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id, expiration_date) SELECT $1, $2, $3, id, {exp} FROM permission_sets WHERE tenant_id = $2 AND key = $4"))
            .bind(Uuid::now_v7()).bind(self.tid).bind(user).bind(set).execute(&self.pool).await.unwrap();
    }

    /// Active users that hold `setup:manage` directly right now (superuser view, ignores expiry
    /// only through the same predicate the guard uses: not expired).
    async fn holders(&self) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM user_permission_sets ups JOIN users u ON u.id = ups.user_id WHERE ups.tenant_id = $1 AND u.is_active AND (ups.expiration_date IS NULL OR ups.expiration_date > now()) AND ups.permission_set_id IN (SELECT permission_set_id FROM permission_set_grants WHERE tenant_id = $1 AND resource_type = 'setup')")
            .bind(self.tid).fetch_one(&self.pool).await.unwrap()
    }

    async fn call(&self, m: Method, path: &str, t: &str, body: Option<Value>) -> Res {
        call(m, &self.host, path, Some(t), body).await
    }

    async fn drop_tenant(self) {
        for t in [
            "refresh_tokens",
            "user_permission_sets",
            "permission_set_grants",
            "permission_sets",
            "users",
        ] {
            sqlx::query(&format!("DELETE FROM {t} WHERE tenant_id = $1"))
                .bind(self.tid)
                .execute(&self.pool)
                .await
                .unwrap();
        }
        sqlx::query("DELETE FROM tenants WHERE id = $1")
            .bind(self.tid)
            .execute(&self.pool)
            .await
            .unwrap();
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_only_setup_manager_cannot_be_removed_by_delete_revoke_or_grants_edit() {
    let fx = Fx::new(1).await;
    let (a, ta) = (fx.admins[0].0, fx.admins[0].1.clone());
    // Inactive holders and expired assignments do not count as managers.
    let (inactive, _) = fx.insert_user(false).await;
    fx.hold(inactive, ADMIN_SET, "NULL").await;
    let (lapsed, _) = fx.insert_user(true).await;
    fx.hold(lapsed, ADMIN_SET, "now() - interval '1 minute'")
        .await;
    let set_path = format!("/api/v1/permission-sets/{ADMIN_SET}");
    let held = format!("/api/v1/users/{a}/permission-sets/{ADMIN_SET}");
    let before = fx.call(Method::GET, &set_path, &ta, None).await.body;

    let attempts = [
        (Method::DELETE, set_path.clone(), None),
        (Method::DELETE, held.clone(), None),
        (
            Method::PUT,
            set_path.clone(),
            Some(json!({ "grants": ["orders:read"] })),
        ),
        (
            Method::PUT,
            set_path.clone(),
            Some(json!({ "label": "x", "grants": [] })),
        ),
    ];
    for (m, path, body) in attempts {
        let res = fx.call(m.clone(), &path, &ta, body).await;
        res.assert_problem(409, "LAST_SETUP_MANAGER");
        assert_eq!(res.body["status"], 409);
    }
    // Nothing changed: same set (grants, label, updated_at), same single working holder.
    assert_eq!(
        fx.call(Method::GET, &set_path, &ta, None).await.body,
        before
    );
    assert!(
        me(&fx.host, &ta)
            .await
            .contains(&"setup:manage".to_string())
    );
    let rows = fx
        .call(Method::GET, &format!("{set_path}/assignments"), &ta, None)
        .await;
    assert_eq!(rows.body["assignments"].as_array().unwrap().len(), 3);

    // Allowed: other edits. A future expiration on the last manager is the guard (see
    // `a_future_expiration_on_the_last_manager_is_refused_until_another_permanent_one_exists`);
    // an expiration in the past is the existing 400, not the guard.
    let res = fx
        .call(
            Method::PUT,
            &set_path,
            &ta,
            Some(json!({ "label": "Renamed" })),
        )
        .await;
    assert_eq!(res.status, 200, "{}", res.body);
    fx.call(
        Method::PATCH,
        &held,
        &ta,
        Some(json!({ "expirationDate": iso(-1) })),
    )
    .await
    .assert_problem(400, "EXPIRATION_IN_PAST");
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn with_another_active_manager_the_same_writes_succeed() {
    let fx = Fx::new(2).await;
    let a = fx.admins[0].0;
    let tb = fx.admins[1].1.clone();
    // B keeps setup:manage through a second set, so the admin set is no longer the only source.
    let backup = key("backup");
    assert_eq!(
        set(&fx.host, &tb, &backup, json!(["setup:manage"]))
            .await
            .status,
        201
    );
    let b = fx.admins[1].0.to_string();
    assert_eq!(
        assign(&fx.host, &tb, &b, &backup, Value::Null).await.status,
        201
    );
    let held = format!("/api/v1/users/{a}/permission-sets/{ADMIN_SET}");
    let set_path = format!("/api/v1/permission-sets/{ADMIN_SET}");

    let res = fx.call(Method::DELETE, &held, &tb, None).await;
    assert_eq!(res.status, 204, "{}", res.body);
    let res = fx
        .call(
            Method::PUT,
            &set_path,
            &tb,
            Some(json!({ "grants": ["orders:read"] })),
        )
        .await;
    assert_eq!(res.status, 200, "{}", res.body);
    let res = fx.call(Method::DELETE, &set_path, &tb, None).await;
    assert_eq!(res.status, 204, "{}", res.body);
    // Now `backup` is the last source: deleting it, or revoking its only holder, is refused.
    let own = format!("/api/v1/users/{b}/permission-sets/{backup}");
    fx.call(Method::DELETE, &own, &tb, None)
        .await
        .assert_problem(409, "LAST_SETUP_MANAGER");
    fx.call(
        Method::DELETE,
        &format!("/api/v1/permission-sets/{backup}"),
        &tb,
        None,
    )
    .await
    .assert_problem(409, "LAST_SETUP_MANAGER");
    assert!(
        me(&fx.host, &tb)
            .await
            .contains(&"setup:manage".to_string())
    );
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn two_managers_revoking_each_other_at_once_leave_exactly_one() {
    let fx = Fx::new(2).await;
    let ((a, ta), (b, tb)) = (fx.admins[0].clone(), fx.admins[1].clone());
    for round in 0..12 {
        let (pa, pb) = (
            format!("/api/v1/users/{a}/permission-sets/{ADMIN_SET}"),
            format!("/api/v1/users/{b}/permission-sets/{ADMIN_SET}"),
        );
        let (ra, rb) = tokio::join!(
            fx.call(Method::DELETE, &pb, &ta, None),
            fx.call(Method::DELETE, &pa, &tb, None)
        );
        // One revocation wins; the other is refused (409), or arrives after the loser lost its
        // capability (403). Never two successes, never zero holders.
        let mut statuses = [ra.status.as_u16(), rb.status.as_u16()];
        statuses.sort_unstable();
        assert!(
            statuses == [204, 409] || statuses == [204, 403],
            "round {round}: {statuses:?}"
        );
        assert_eq!(fx.holders().await, 1, "round {round}");
        fx.hold(a, ADMIN_SET, "NULL").await;
        fx.hold(b, ADMIN_SET, "NULL").await;
    }
    fx.drop_tenant().await;
}

/// L52 verify defect: a near-future expiration on the last manager used to pass the write-time
/// check and lock the tenant out moments later. Only non-expiring sources count now (S26).
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_future_expiration_on_the_last_manager_is_refused_until_another_permanent_one_exists() {
    let fx = Fx::new(1).await;
    let (a, ta) = (fx.admins[0].0, fx.admins[0].1.clone());
    let held = format!("/api/v1/users/{a}/permission-sets/{ADMIN_SET}");
    let soon = json!({ "expirationDate": iso(60_000) });

    let res = fx.call(Method::PATCH, &held, &ta, Some(soon.clone())).await;
    res.assert_problem(409, "LAST_SETUP_MANAGER");
    let res = fx.call(Method::POST, &held, &ta, Some(soon.clone())).await;
    res.assert_problem(409, "LAST_SETUP_MANAGER");
    let still_permanent: bool = sqlx::query_scalar(
        "SELECT expiration_date IS NULL FROM user_permission_sets WHERE user_id = $1",
    )
    .bind(a)
    .fetch_one(&fx.pool)
    .await
    .unwrap();
    assert!(still_permanent, "the refused writes changed nothing");

    // A second manager whose own assignment expires does not make it safe either.
    let (temp, _) = fx.insert_user(true).await;
    fx.hold(temp, ADMIN_SET, "now() + interval '1 day'").await;
    fx.call(Method::PATCH, &held, &ta, Some(soon.clone()))
        .await
        .assert_problem(409, "LAST_SETUP_MANAGER");

    // A permanent second manager does.
    let (perm, _) = fx.insert_user(true).await;
    fx.hold(perm, ADMIN_SET, "NULL").await;
    let res = fx.call(Method::PATCH, &held, &ta, Some(soon)).await;
    assert_eq!(res.status, 200, "{}", res.body);
    fx.drop_tenant().await;
}

/// L58: the size limit names the field it limits (pinned after a refactor shared the parser
/// with muting sets and briefly changed this message).
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL (run-rust.sh)"]
async fn too_many_grants_names_the_grants_field() {
    let h = host("acme");
    let t = admin(&h).await;
    let many: Vec<String> = (0..501).map(|i| format!("obj{i}:read")).collect();
    let res = set(&h, &t, &key("big"), json!(many)).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(res.body["errors"][0]["pointer"], "/grants", "{}", res.body);
    assert_eq!(
        res.body["errors"][0]["detail"], "at most 500 grants per request",
        "{}",
        res.body
    );
}

// ---- Platform-only grant `tool.vantios-models:execute` (S26) ---------------------------------
// A tenant administrator can neither add nor remove it, nor hand it out by assigning, deleting or
// grouping the set that holds it. Only the owner role (here: the superuser connection, standing in
// for `provision`) writes it.

const MODELS_GRANT: &str = "tool.vantios-models:execute";

/// Stored `(type, key, mask)` rows of the set, sorted.
async fn stored_grants(
    pool: &sqlx::PgPool,
    tenant: Uuid,
    set_key: &str,
) -> Vec<(String, String, i32)> {
    sqlx::query_as(
        "SELECT g.resource_type, g.resource_key, g.actions_mask FROM permission_set_grants g \
         JOIN permission_sets s ON s.id = g.permission_set_id \
         WHERE s.tenant_id = $1 AND s.key = $2 ORDER BY 1, 2",
    )
    .bind(tenant)
    .bind(set_key)
    .fetch_all(pool)
    .await
    .unwrap()
}

async fn set_exists(pool: &sqlx::PgPool, tenant: Uuid, set_key: &str) -> bool {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM permission_sets WHERE tenant_id = $1 AND key = $2)",
    )
    .bind(tenant)
    .bind(set_key)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// What the operator does: a set holding the platform grant, written as the owner (superuser here).
async fn platform_set(pool: &sqlx::PgPool, tenant: Uuid, set_key: &str) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Platform')",
    )
    .bind(id)
    .bind(tenant)
    .bind(set_key)
    .execute(pool)
    .await
    .unwrap();
    for (t, k, m) in [("tool", "vantios-models", 1024), ("setup", "setup", 512)] {
        sqlx::query(
            "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(id)
        .bind(t)
        .bind(k)
        .bind(m)
        .execute(pool)
        .await
        .unwrap();
    }
    id
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_platform_grant_cannot_be_added_through_create_or_update() {
    let (h, pool) = (host("acme"), sql().await);
    let (tenant, t) = (tenant_id(&pool, "acme").await, admin(&h).await);

    // Create with the key: 403 problem, nothing written.
    let created = key("pg");
    let res = set(&h, &t, &created, json!(["orders:read", MODELS_GRANT])).await;
    res.assert_problem(403, "PLATFORM_GRANT");
    assert_eq!(res.body["status"], 403);
    assert!(res.body["detail"].as_str().unwrap().contains("Vantegrate"));
    assert!(!set_exists(&pool, tenant, &created).await);

    // Update an ordinary set to include it: 403 and the stored grants are exactly as before.
    let plain = key("pg");
    assert_eq!(
        set(&h, &t, &plain, json!(["orders:read"])).await.status,
        201
    );
    let before = stored_grants(&pool, tenant, &plain).await;
    let path = format!("/api/v1/permission-sets/{plain}");
    let res = call(
        Method::PUT,
        &h,
        &path,
        Some(&t),
        Some(json!({ "grants": ["customers:read", MODELS_GRANT] })),
    )
    .await;
    res.assert_problem(403, "PLATFORM_GRANT");
    assert_eq!(stored_grants(&pool, tenant, &plain).await, before);

    // The refusal does not depend on being an administrator: it is the same for every caller that
    // reaches the route, and a caller without `setup:manage` never gets this far (403 FORBIDDEN).
    let (_, plain_user) = new_user(&h, &t).await;
    let res = call(
        Method::PUT,
        &h,
        &path,
        Some(&plain_user),
        Some(json!({ "grants": [MODELS_GRANT] })),
    )
    .await;
    res.assert_problem(403, "FORBIDDEN");
    assert_eq!(stored_grants(&pool, tenant, &plain).await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_platform_grant_cannot_be_removed_and_other_edits_of_that_set_keep_it() {
    let (h, pool) = (host("acme"), sql().await);
    let (tenant, t) = (tenant_id(&pool, "acme").await, admin(&h).await);
    let team = key("pt");
    platform_set(&pool, tenant, &team).await;
    let before = stored_grants(&pool, tenant, &team).await;
    assert_eq!(before.len(), 2);
    let path = format!("/api/v1/permission-sets/{team}");

    // Replacing the grants without the key is a removal: refused, nothing changes.
    let res = call(
        Method::PUT,
        &h,
        &path,
        Some(&t),
        Some(json!({ "grants": ["setup:manage"] })),
    )
    .await;
    res.assert_problem(403, "PLATFORM_GRANT");
    let res = call(
        Method::PUT,
        &h,
        &path,
        Some(&t),
        Some(json!({ "grants": [] })),
    )
    .await;
    res.assert_problem(403, "PLATFORM_GRANT");
    assert_eq!(stored_grants(&pool, tenant, &team).await, before);

    // Sending it back unchanged (what the editor does, which hides it) edits the rest and keeps it.
    let res = call(
        Method::PUT,
        &h,
        &path,
        Some(&t),
        Some(json!({ "grants": ["setup:manage", MODELS_GRANT, "orders:read"] })),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    let after = stored_grants(&pool, tenant, &team).await;
    assert!(after.contains(&("tool".into(), "vantios-models".into(), 1024)));
    assert!(after.iter().any(|(_, k, _)| k == "orders"));

    // A label edit is allowed.
    let res = call(
        Method::PUT,
        &h,
        &path,
        Some(&t),
        Some(json!({ "label": "Equipo" })),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);

    // Deleting the set would remove the grant: refused, the set and its grants stay.
    let res = call(Method::DELETE, &h, &path, Some(&t), None).await;
    res.assert_problem(403, "PLATFORM_GRANT");
    assert!(set_exists(&pool, tenant, &team).await);
    assert!(stored_grants(&pool, tenant, &team).await.contains(&(
        "tool".into(),
        "vantios-models".into(),
        1024
    )));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_set_holding_the_platform_grant_cannot_be_assigned_re_dated_revoked_or_grouped() {
    let (h, pool) = (host("acme"), sql().await);
    let (tenant, t) = (tenant_id(&pool, "acme").await, admin(&h).await);
    let team = key("pt");
    let team_id = platform_set(&pool, tenant, &team).await;
    let (uid, _) = new_user(&h, &t).await;
    let uid_uuid = Uuid::parse_str(&uid).unwrap();
    let assignments = |pool: sqlx::PgPool| async move {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM user_permission_sets WHERE permission_set_id = $1",
        )
        .bind(team_id)
        .fetch_one(&pool)
        .await
        .unwrap()
    };

    // A tenant administrator cannot give themselves (or anyone) the set.
    let res = assign(&h, &t, &uid, &team, Value::Null).await;
    res.assert_problem(403, "PLATFORM_GRANT");
    assert_eq!(assignments(pool.clone()).await, 0);

    // The operator assigned it: the tenant cannot re-date it or revoke it either.
    sqlx::query("INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id) VALUES ($1, $2, $3, $4)")
        .bind(Uuid::now_v7()).bind(tenant).bind(uid_uuid).bind(team_id)
        .execute(&pool).await.unwrap();
    let path = format!("/api/v1/users/{uid}/permission-sets/{team}");
    let res = call(
        Method::PATCH,
        &h,
        &path,
        Some(&t),
        Some(json!({ "expirationDate": iso(60_000) })),
    )
    .await;
    res.assert_problem(403, "PLATFORM_GRANT");
    let res = call(Method::DELETE, &h, &path, Some(&t), None).await;
    res.assert_problem(403, "PLATFORM_GRANT");
    let row: (i64, Option<chrono::DateTime<chrono::Utc>>) = sqlx::query_as(
        "SELECT count(*), max(expiration_date) FROM user_permission_sets WHERE permission_set_id = $1",
    )
    .bind(team_id).fetch_one(&pool).await.unwrap();
    assert_eq!(row, (1, None));

    // A group would hand the grant to its members: refused when created with it and when adding it.
    let gk = key("pgg");
    let res = call(
        Method::POST,
        &h,
        "/api/v1/permission-set-groups",
        Some(&t),
        Some(json!({ "key": gk, "label": "G", "initialSets": [team] })),
    )
    .await;
    res.assert_problem(403, "PLATFORM_GRANT");
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM permission_set_groups WHERE tenant_id = $1 AND key = $2)",
    )
    .bind(tenant)
    .bind(&gk)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(!exists, "the refused group must not exist");

    let ok = key("pgg");
    let res = call(
        Method::POST,
        &h,
        "/api/v1/permission-set-groups",
        Some(&t),
        Some(json!({ "key": ok, "label": "G" })),
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
    let res = call(
        Method::POST,
        &h,
        &format!("/api/v1/permission-set-groups/{ok}/components"),
        Some(&t),
        Some(json!({ "setKey": team })),
    )
    .await;
    res.assert_problem(403, "PLATFORM_GRANT");
    let comps: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM permission_set_group_components WHERE permission_set_id = $1",
    )
    .bind(team_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(comps, 0);
}
