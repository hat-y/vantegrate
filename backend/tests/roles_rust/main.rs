//! Rust-only role hierarchy behavior (T9b1, ADR-0001 D23, ADR-0002, S23, S24) that has no TS
//! equivalent: create/rename/delete, the `setup:manage` gate, tenant isolation, closure
//! consistency after HTTP moves and the dropped routes. HTTP against the running server
//! (`TENANCY_BASE_URL`, tenants `acme` and `globex`), owner-role SQL (`TENANCY_ADMIN_DATABASE_URL`,
//! a superuser: it bypasses RLS, so every query filters the tenant) for the closure comparison,
//! and `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` (the fixture admin; the fixture agent has no
//! `setup:manage`). Every test creates roles with fresh keys, so tests are independent.
//! Run through `scripts/contracts/run-rust.sh`.

#[path = "../common/onboarding.rs"]
mod onboarding;

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

const AGENT: &str = "agent@example.test";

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
        assert!(
            self.content_type.starts_with("application/problem+json"),
            "{}",
            self.content_type
        );
    }
}

async fn call(
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    json: Option<Value>,
) -> Res {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client.request(method, url).header("host", host);
    if let Some(t) = token {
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

async fn token(host: &str, email: &str) -> String {
    token_with(host, email, &env("CONTRACT_PASSWORD")).await
}

async fn token_with(host: &str, email: &str, password: &str) -> String {
    let res = call(
        Method::POST,
        host,
        "/api/v1/auth/login",
        None,
        Some(json!({ "email": email, "password": password })),
    )
    .await;
    assert_eq!(res.status, 200, "login {email} on {host}: {}", res.body);
    res.body["accessToken"].as_str().unwrap().to_string()
}

async fn admin(host: &str) -> String {
    token(host, &env("CONTRACT_USERNAME")).await
}

fn key(prefix: &str) -> String {
    format!("{prefix}-{}", &Uuid::now_v7().simple().to_string()[20..])
}

async fn create(host: &str, t: &str, key: &str, parent: Option<&str>) -> Res {
    let mut body = json!({ "key": key, "displayName": format!("Role {key}") });
    if let Some(p) = parent {
        body["parentKey"] = json!(p);
    }
    call(Method::POST, host, "/api/v1/roles", Some(t), Some(body)).await
}

async fn move_to(host: &str, t: &str, key: &str, parent: Option<&str>) -> Res {
    call(
        Method::PUT,
        host,
        &format!("/api/v1/roles/{key}/parent"),
        Some(t),
        Some(json!({ "parentKey": parent })),
    )
    .await
}

/// `key -> (displayName, parentKey)` from the nested tree.
async fn tree(host: &str, t: &str) -> std::collections::HashMap<String, (String, Option<String>)> {
    fn walk(nodes: &Value, out: &mut std::collections::HashMap<String, (String, Option<String>)>) {
        for n in nodes.as_array().unwrap() {
            let r = &n["role"];
            out.insert(
                r["key"].as_str().unwrap().to_string(),
                (
                    r["displayName"].as_str().unwrap().to_string(),
                    r["parentKey"].as_str().map(str::to_string),
                ),
            );
            walk(&n["children"], out);
        }
    }
    let res = call(Method::GET, host, "/api/v1/roles/tree", Some(t), None).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let mut out = std::collections::HashMap::new();
    walk(&res.body["tree"], &mut out);
    out
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn create_rename_and_delete_a_role() {
    let host = host("acme");
    let t = admin(&host).await;
    let (top, kid) = (key("c-top"), key("c-kid"));

    let res = create(&host, &t, &top, None).await;
    assert_eq!(res.status, 201, "{}", res.body);
    assert_eq!(
        res.body,
        json!({ "key": top, "displayName": format!("Role {top}"), "parentKey": null })
    );
    let res = create(&host, &t, &kid, Some(&top)).await;
    assert_eq!(res.status, 201, "{}", res.body);
    assert_eq!(res.body["parentKey"], top.as_str());
    let nodes = tree(&host, &t).await;
    assert_eq!(nodes[&kid].1.as_deref(), Some(top.as_str()));

    // Duplicate key, unknown parent, invalid bodies: 409 / 404 / 400, nothing created.
    create(&host, &t, &top, None)
        .await
        .assert_problem(409, "CONFLICT");
    let ghost = key("c-ghost");
    create(&host, &t, &ghost, Some("no-such-role"))
        .await
        .assert_problem(404, "ROLE_NOT_FOUND");
    for bad in [
        json!({}),
        json!({ "key": "Bad Key", "displayName": "x" }),
        json!({ "key": ghost, "displayName": "  " }),
    ] {
        let res = call(Method::POST, &host, "/api/v1/roles", Some(&t), Some(bad)).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(res.body["errors"].as_array().is_some_and(|e| !e.is_empty()));
    }
    assert!(!tree(&host, &t).await.contains_key(&ghost));

    // Rename changes only the display name.
    let res = call(
        Method::PATCH,
        &host,
        &format!("/api/v1/roles/{kid}"),
        Some(&t),
        Some(json!({ "displayName": "Renamed" })),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(
        res.body,
        json!({ "key": kid, "displayName": "Renamed", "parentKey": top })
    );
    assert_eq!(
        tree(&host, &t).await[&kid],
        ("Renamed".into(), Some(top.clone()))
    );
    let blank = call(
        Method::PATCH,
        &host,
        &format!("/api/v1/roles/{kid}"),
        Some(&t),
        Some(json!({ "displayName": "" })),
    )
    .await;
    blank.assert_problem(400, "VALIDATION_ERROR");
    let missing = call(
        Method::PATCH,
        &host,
        "/api/v1/roles/no-such-role",
        Some(&t),
        Some(json!({ "displayName": "x" })),
    )
    .await;
    missing.assert_problem(404, "ROLE_NOT_FOUND");
    assert_eq!(tree(&host, &t).await[&kid].0, "Renamed");

    // Delete: the leaf goes (204, empty body), the parent then too; a second delete is 404.
    for k in [&kid, &top] {
        let res = call(
            Method::DELETE,
            &host,
            &format!("/api/v1/roles/{k}"),
            Some(&t),
            None,
        )
        .await;
        assert_eq!(res.status, 204, "{}", res.body);
        assert_eq!(res.body, Value::Null);
        assert!(!tree(&host, &t).await.contains_key(k));
    }
    let again = call(
        Method::DELETE,
        &host,
        &format!("/api/v1/roles/{top}"),
        Some(&t),
        None,
    )
    .await;
    again.assert_problem(404, "ROLE_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_role_with_child_roles_or_assigned_users_cannot_be_deleted() {
    let host = host("acme");
    let t = admin(&host).await;
    let (parent, child, used) = (key("d-parent"), key("d-child"), key("d-used"));
    assert_eq!(create(&host, &t, &parent, None).await.status, 201);
    assert_eq!(create(&host, &t, &child, Some(&parent)).await.status, 201);
    assert_eq!(create(&host, &t, &used, None).await.status, 201);

    let res = call(
        Method::DELETE,
        &host,
        &format!("/api/v1/roles/{parent}"),
        Some(&t),
        None,
    )
    .await;
    res.assert_problem(409, "ROLE_HAS_CHILDREN");
    let nodes = tree(&host, &t).await;
    assert_eq!(
        nodes[&child].1.as_deref(),
        Some(parent.as_str()),
        "child still attached"
    );

    let email = format!("{}@example.test", key("role-user"));
    let registered = call(
        Method::POST,
        &host,
        "/api/v1/auth/register",
        Some(&t),
        Some(json!({ "email": email, "displayName": "U", "roleKey": used })),
    )
    .await;
    assert_eq!(registered.status, 201, "{}", registered.body);
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), &host, &email, "Role-User-Pass-1!")
        .await;
    let res = call(
        Method::DELETE,
        &host,
        &format!("/api/v1/roles/{used}"),
        Some(&t),
        None,
    )
    .await;
    res.assert_problem(409, "ROLE_HAS_USERS");
    let user_token = token_with(&host, &email, "Role-User-Pass-1!").await;
    let me = call(
        Method::GET,
        &host,
        "/api/v1/auth/me",
        Some(&user_token),
        None,
    )
    .await;
    assert_eq!(
        me.body["user"]["role_key"],
        used.as_str(),
        "the user kept the role"
    );

    // Once the child is gone the parent can be deleted.
    let res = call(
        Method::DELETE,
        &host,
        &format!("/api/v1/roles/{child}"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(res.status, 204);
    let res = call(
        Method::DELETE,
        &host,
        &format!("/api/v1/roles/{parent}"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(res.status, 204);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn every_role_route_needs_a_session_and_setup_manage() {
    let host = host("acme");
    let admin_t = admin(&host).await;
    let agent_t = token(&host, AGENT).await;
    let existing = key("g-existing");
    assert_eq!(create(&host, &admin_t, &existing, None).await.status, 201);
    let attempted = key("g-attempt");

    let routes: Vec<(Method, String, Option<Value>)> = vec![
        (Method::GET, "/api/v1/roles/tree".into(), None),
        (
            Method::POST,
            "/api/v1/roles".into(),
            Some(json!({ "key": attempted, "displayName": "x" })),
        ),
        (
            Method::PATCH,
            format!("/api/v1/roles/{existing}"),
            Some(json!({ "displayName": "Hacked" })),
        ),
        (Method::DELETE, format!("/api/v1/roles/{existing}"), None),
        (
            Method::PUT,
            format!("/api/v1/roles/{existing}/parent"),
            Some(json!({ "parentKey": "ceo" })),
        ),
    ];
    for (method, path, body) in routes {
        let anonymous = call(method.clone(), &host, &path, None, body.clone()).await;
        anonymous.assert_problem(401, "UNAUTHORIZED");
        let agent = call(method.clone(), &host, &path, Some(&agent_t), body).await;
        agent.assert_problem(403, "FORBIDDEN");
        assert!(
            agent.body["detail"]
                .as_str()
                .unwrap()
                .contains("setup:manage"),
            "{}",
            agent.body
        );
        let _ = (method, path);
    }
    // None of the denied writes had an effect.
    let nodes = tree(&host, &admin_t).await;
    assert_eq!(nodes[&existing], (format!("Role {existing}"), None));
    assert!(!nodes.contains_key(&attempted));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn a_tenant_cannot_see_or_change_the_roles_of_another() {
    let (a_host, g_host) = (host("acme"), host("globex"));
    let (a, g) = (admin(&a_host).await, admin(&g_host).await);
    let (a_role, g_role, g_other) = (key("x-acme"), key("x-globex"), key("x-globex2"));
    assert_eq!(create(&a_host, &a, &a_role, None).await.status, 201);
    assert_eq!(create(&g_host, &g, &g_role, None).await.status, 201);
    assert_eq!(create(&g_host, &g, &g_other, None).await.status, 201);

    let (a_nodes, g_nodes) = (tree(&a_host, &a).await, tree(&g_host, &g).await);
    assert!(a_nodes.contains_key(&a_role) && !a_nodes.contains_key(&g_role));
    assert!(g_nodes.contains_key(&g_role) && !g_nodes.contains_key(&a_role));

    // Acme cannot address globex's role in any route, nor use it (or a globex-only key) as a parent.
    move_to(&a_host, &a, &g_role, None)
        .await
        .assert_problem(404, "ROLE_NOT_FOUND");
    move_to(&a_host, &a, &a_role, Some(&g_role))
        .await
        .assert_problem(404, "ROLE_NOT_FOUND");
    create(&a_host, &a, &key("x-child"), Some(&g_role))
        .await
        .assert_problem(404, "ROLE_NOT_FOUND");
    let rename = call(
        Method::PATCH,
        &a_host,
        &format!("/api/v1/roles/{g_role}"),
        Some(&a),
        Some(json!({ "displayName": "Hacked" })),
    )
    .await;
    rename.assert_problem(404, "ROLE_NOT_FOUND");
    let delete = call(
        Method::DELETE,
        &a_host,
        &format!("/api/v1/roles/{g_role}"),
        Some(&a),
        None,
    )
    .await;
    delete.assert_problem(404, "ROLE_NOT_FOUND");
    // Globex's role is untouched; a globex token is not valid on acme's host.
    assert_eq!(
        tree(&g_host, &g).await[&g_role],
        (format!("Role {g_role}"), None)
    );
    let wrong_host = call(Method::GET, &a_host, "/api/v1/roles/tree", Some(&g), None).await;
    wrong_host.assert_problem(401, "UNAUTHORIZED");

    // The same key may exist in both tenants, independently.
    let shared = key("x-shared");
    assert_eq!(create(&a_host, &a, &shared, None).await.status, 201);
    assert_eq!(
        create(&g_host, &g, &shared, Some(&g_role)).await.status,
        201
    );
    assert_eq!(tree(&a_host, &a).await[&shared].1, None);
    assert_eq!(
        tree(&g_host, &g).await[&shared].1.as_deref(),
        Some(g_role.as_str())
    );
}

/// The closure table as stored and as a recursive walk of `parent_role_id` says it must be, read
/// in one REPEATABLE READ snapshot (other tests keep writing roles of the same tenant).
async fn assert_closure_matches_parents(slug: &str) {
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .expect("connect as owner");
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await
        .unwrap();
    let tenant: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(slug)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let have: Vec<(Uuid, Uuid, i32)> = sqlx::query_as(
        "SELECT role_id, ancestor_id, depth FROM role_ancestors WHERE tenant_id = $1 ORDER BY 1, 2",
    )
    .bind(tenant)
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    let want: Vec<(Uuid, Uuid, i32)> = sqlx::query_as(
        "WITH RECURSIVE walk(role_id, ancestor_id, depth) AS ( \
             SELECT id, id, 0 FROM roles WHERE tenant_id = $1 \
             UNION ALL \
             SELECT w.role_id, r.parent_role_id, w.depth + 1 \
             FROM walk w JOIN roles r ON r.id = w.ancestor_id AND r.tenant_id = $1 \
             WHERE r.parent_role_id IS NOT NULL \
         ) SELECT role_id, ancestor_id, depth FROM walk ORDER BY 1, 2",
    )
    .bind(tenant)
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        have, want,
        "closure table equals the recursive walk of parent_role_id"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_closure_stays_consistent_after_creates_moves_refused_cycles_and_deletes() {
    let host = host("acme");
    let t = admin(&host).await;
    let k: Vec<String> = (0..5).map(|i| key(&format!("z{i}"))).collect();
    // k0 > k1 > k2 > k3, and k4 a separate root.
    assert_eq!(create(&host, &t, &k[0], None).await.status, 201);
    assert_eq!(create(&host, &t, &k[1], Some(&k[0])).await.status, 201);
    assert_eq!(create(&host, &t, &k[2], Some(&k[1])).await.status, 201);
    assert_eq!(create(&host, &t, &k[3], Some(&k[2])).await.status, 201);
    assert_eq!(create(&host, &t, &k[4], None).await.status, 201);
    assert_closure_matches_parents("acme").await;

    // Move the k1 subtree under k4, then a leaf up to a root, then back under k0.
    assert_eq!(move_to(&host, &t, &k[1], Some(&k[4])).await.status, 200);
    assert_closure_matches_parents("acme").await;
    assert_eq!(move_to(&host, &t, &k[3], None).await.status, 200);
    assert_closure_matches_parents("acme").await;
    assert_eq!(move_to(&host, &t, &k[3], Some(&k[0])).await.status, 200);
    assert_closure_matches_parents("acme").await;

    // Refused moves change nothing (cycle through the moved subtree, self parent, unknown parent).
    move_to(&host, &t, &k[4], Some(&k[2]))
        .await
        .assert_problem(400, "CYCLE_DETECTED");
    move_to(&host, &t, &k[1], Some(&k[1]))
        .await
        .assert_problem(400, "SELF_PARENT");
    move_to(&host, &t, &k[1], Some("no-such-role"))
        .await
        .assert_problem(404, "ROLE_NOT_FOUND");
    assert_closure_matches_parents("acme").await;
    let nodes = tree(&host, &t).await;
    assert_eq!(nodes[&k[1]].1.as_deref(), Some(k[4].as_str()));
    assert_eq!(nodes[&k[2]].1.as_deref(), Some(k[1].as_str()));
    assert_eq!(nodes[&k[3]].1.as_deref(), Some(k[0].as_str()));

    // Deleting leaves (and then a parent that became one) leaves no stale closure rows.
    for i in [3, 2, 1] {
        let res = call(
            Method::DELETE,
            &host,
            &format!("/api/v1/roles/{}", k[i]),
            Some(&t),
            None,
        )
        .await;
        assert_eq!(res.status, 204, "{}", res.body);
        assert_closure_matches_parents("acme").await;
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL"]
async fn the_ts_role_permission_and_user_muting_routes_do_not_exist() {
    let host = host("acme");
    let t = admin(&host).await;
    let uid = Uuid::now_v7();
    let dropped = [
        (
            Method::GET,
            "/api/v1/roles/sales_agent/permissions".to_string(),
        ),
        (
            Method::PUT,
            "/api/v1/roles/sales_agent/permissions".to_string(),
        ),
        (
            Method::POST,
            format!("/api/v1/users/{uid}/muting-permission-sets/x"),
        ),
        (
            Method::DELETE,
            format!("/api/v1/users/{uid}/muting-permission-sets/x"),
        ),
        // The unversioned TS path of a surviving route is not served either (D1).
        (Method::GET, "/api/roles/tree".to_string()),
    ];
    for (method, path) in dropped {
        let body = (method == Method::PUT).then(|| json!({ "grants": [] }));
        let res = call(method.clone(), &host, &path, Some(&t), body).await;
        assert_eq!(res.status, 404, "{method} {path}: {}", res.body);
        res.assert_problem(404, "NOT_FOUND");
    }
    // The role list is not a route either (only `POST /roles` and `/roles/tree` exist).
    let res = call(Method::GET, &host, "/api/v1/roles", Some(&t), None).await;
    res.assert_problem(405, "METHOD_NOT_ALLOWED");
}

/// L46 verify defect: keys that cannot name a role (here a NUL byte, which Postgres rejects as text)
/// must be answered from the API as 404 `ROLE_NOT_FOUND` (or 409 `UNKNOWN_ROLE` on register),
/// never as a 500 from the database.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL (run-rust.sh)"]
async fn keys_with_nul_bytes_are_never_a_server_error() {
    let h = host("acme");
    let t = admin(&h).await;
    let fresh = key("nulp");
    let cases: Vec<(Method, String, Option<Value>)> = vec![
        (
            Method::PUT,
            "/api/v1/roles/ceo/parent".into(),
            Some(json!({ "parentKey": "a\u{0}b" })),
        ),
        (
            Method::PUT,
            "/api/v1/roles/a%00b/parent".into(),
            Some(json!({ "parentKey": null })),
        ),
        (
            Method::PATCH,
            "/api/v1/roles/a%00b".into(),
            Some(json!({ "displayName": "x" })),
        ),
        (Method::DELETE, "/api/v1/roles/a%00b".into(), None),
        (
            Method::POST,
            "/api/v1/roles".into(),
            Some(json!({ "key": fresh, "displayName": "x", "parentKey": "a\u{0}" })),
        ),
    ];
    for (method, path, body) in cases {
        let res = call(method.clone(), &h, &path, Some(&t), body).await;
        res.assert_problem(404, "ROLE_NOT_FOUND");
    }
    let res = call(
        Method::POST,
        &h,
        "/api/v1/auth/register",
        Some(&t),
        Some(json!({
            "email": format!("{}@example.test", key("nulreg")),
            "displayName": "Nul Role",
            "roleKey": "a\u{0}b",
        })),
    )
    .await;
    res.assert_problem(409, "UNKNOWN_ROLE");
}
