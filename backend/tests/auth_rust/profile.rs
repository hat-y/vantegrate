//! Profile (user-profile S1, S2): `/me` exposes the main permission set label, a person renames
//! themselves (`PUT /api/v1/me/display-name`) and an administrator renames anybody of their
//! tenant (`PUT /api/v1/admin/users/{id}/display-name`). HTTP against the running server
//! (`TENANCY_BASE_URL`, tenants `acme` and `globex`), the fixture admin
//! (`CONTRACT_USERNAME`/`CONTRACT_PASSWORD`) and owner-role SQL (`TENANCY_ADMIN_DATABASE_URL`,
//! bypasses RLS: every query filters the tenant) to read what was stored.
//! A module of the `auth_rust` suite, run through `scripts/contracts/run-rust.sh`.

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

const USER_PASSWORD: &str = "Fresh-User-Pass-1!";

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

struct Res {
    status: StatusCode,
    content_type: String,
    body: Value,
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

fn key(prefix: &str) -> String {
    format!("{prefix}-{}", &Uuid::now_v7().simple().to_string()[20..])
}

/// A new user of the host's tenant (optionally with a role): `(id, token)`.
async fn new_user(host: &str, admin: &str, role_key: Option<&str>) -> (String, String) {
    let email = format!("{}@example.test", key("prf"));
    let mut body = json!({ "email": email, "displayName": "Original Name" });
    if let Some(role) = role_key {
        body["roleKey"] = json!(role);
    }
    let res = call(
        Method::POST,
        host,
        "/api/v1/auth/register",
        Some(admin),
        Some(body),
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), host, &email, USER_PASSWORD).await;
    (
        res.body["id"].as_str().unwrap().to_string(),
        login(host, &email, USER_PASSWORD).await,
    )
}

async fn me(host: &str, t: &str) -> Value {
    let res = call(Method::GET, host, "/api/v1/auth/me", Some(t), None).await;
    assert_eq!(res.status, 200, "{}", res.body);
    res.body
}

async fn rename_self(host: &str, t: &str, name: Value) -> Res {
    let body = json!({ "displayName": name });
    call(
        Method::PUT,
        host,
        "/api/v1/me/display-name",
        Some(t),
        Some(body),
    )
    .await
}

async fn rename_other(host: &str, t: &str, id: &str, name: Value) -> Res {
    let body = json!({ "displayName": name });
    let path = format!("/api/v1/admin/users/{id}/display-name");
    call(Method::PUT, host, &path, Some(t), Some(body)).await
}

async fn pool() -> PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .expect("connect as owner")
}

async fn tenant_id(pool: &PgPool, slug: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(slug)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn stored_name(pool: &PgPool, tenant: Uuid, id: &str) -> String {
    sqlx::query_scalar("SELECT display_name FROM users WHERE tenant_id = $1 AND id = $2")
        .bind(tenant)
        .bind(Uuid::parse_str(id).unwrap())
        .fetch_one(pool)
        .await
        .unwrap()
}

/// `(actor_id, before, after)` of the `display_name_change` audit rows about `target`, oldest first.
async fn audit_rows(
    pool: &PgPool,
    tenant: Uuid,
    target: &str,
) -> Vec<(Uuid, Option<String>, Option<String>)> {
    sqlx::query_as(
        "SELECT actor_id, before::text, after::text FROM setup_audit_trail \
         WHERE tenant_id = $1 AND action = 'display_name_change' AND section = 'users' \
           AND target_type = 'user' AND target_key = $2 ORDER BY created_at, id",
    )
    .bind(tenant)
    .bind(target)
    .fetch_all(pool)
    .await
    .unwrap()
}

fn assert_validation(res: &Res) {
    assert_eq!(res.status, 400, "{}", res.body);
    assert!(res.content_type.starts_with("application/problem+json"));
    assert_eq!(res.body["code"], "VALIDATION_ERROR", "{}", res.body);
    assert_eq!(
        res.body["errors"][0]["pointer"], "/displayName",
        "{}",
        res.body
    );
}

fn bad_names() -> Vec<Value> {
    vec![
        json!(""),
        json!("   "),
        json!("x".repeat(121)),
        json!("tab\there"),
        json!("line\nbreak"),
        json!("bell\u{7}"),
        json!("nul\u{0}byte"),
        json!(42),
        Value::Null,
    ]
}

async fn create_set(host: &str, admin: &str, label: &str, grants: Value) -> String {
    let set_key = key("prf-set");
    let res = call(
        Method::POST,
        host,
        "/api/v1/permission-sets",
        Some(admin),
        Some(json!({ "key": set_key, "label": label, "grants": grants })),
    )
    .await;
    assert!(res.status.is_success(), "{}", res.body);
    set_key
}

async fn assign_set(host: &str, admin: &str, uid: &str, set_key: &str) {
    let path = format!("/api/v1/users/{uid}/permission-sets/{set_key}");
    let res = call(Method::POST, host, &path, Some(admin), Some(json!({}))).await;
    assert_eq!(res.status, 201, "{}", res.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn me_exposes_the_main_permission_set_label_never_the_role_label() {
    let host = host("acme");
    let admin_token = admin(&host).await;

    // The fixture administrator (role «Director general») holds the setup:manage set.
    let admin_me = me(&host, &admin_token).await;
    assert_eq!(
        admin_me["user"]["permissionSetLabel"],
        "Administrador del sistema"
    );
    assert!(admin_me["user"].get("roleLabel").is_none());

    // Only an operator set: its label.
    let (uid, token) = new_user(&host, &admin_token, None).await;
    let operator = create_set(
        &host,
        &admin_token,
        "Operador",
        json!(["tool.vantios:execute"]),
    )
    .await;
    assign_set(&host, &admin_token, &uid, &operator).await;
    assert_eq!(
        me(&host, &token).await["user"]["permissionSetLabel"],
        "Operador"
    );

    // A hierarchy role AND a set: the label is the set, not the role (R3-002).
    let role = key("prf-role");
    let res = call(
        Method::POST,
        &host,
        "/api/v1/roles",
        Some(&admin_token),
        Some(json!({ "key": role, "displayName": "Jefe de planta" })),
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
    let (uid2, token2) = new_user(&host, &admin_token, Some(&role)).await;
    let with_role = me(&host, &token2).await;
    assert_eq!(with_role["user"]["role_key"], role.as_str());
    assert!(with_role["user"]["permissionSetLabel"].is_null());
    assign_set(&host, &admin_token, &uid2, &operator).await;
    assert_eq!(
        me(&host, &token2).await["user"]["permissionSetLabel"],
        "Operador"
    );

    // Without any set: null (the role does not fill in).
    let (_, token3) = new_user(&host, &admin_token, Some(&role)).await;
    assert!(me(&host, &token3).await["user"]["permissionSetLabel"].is_null());

    // Without setup:manage the first assigned set by label wins.
    let zeta = create_set(&host, &admin_token, "Zeta", json!(["tool.vantios:execute"])).await;
    let alfa = create_set(&host, &admin_token, "Alfa", json!(["tool.vantios:execute"])).await;
    assign_set(&host, &admin_token, &uid, &zeta).await;
    assign_set(&host, &admin_token, &uid, &alfa).await;
    assert_eq!(
        me(&host, &token).await["user"]["permissionSetLabel"],
        "Alfa"
    );

    // A set that grants setup:manage beats the first by label.
    let manager = create_set(&host, &admin_token, "Gestión", json!(["setup:manage"])).await;
    assign_set(&host, &admin_token, &uid, &manager).await;
    assert_eq!(
        me(&host, &token).await["user"]["permissionSetLabel"],
        "Gestión"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_setup_manage_set_reached_through_a_group_is_the_main_one() {
    let pool = pool().await;
    let acme = tenant_id(&pool, "acme").await;
    let host = host("acme");
    let admin_token = admin(&host).await;
    let (uid, token) = new_user(&host, &admin_token, None).await;
    let early = create_set(
        &host,
        &admin_token,
        "Aaa primero",
        json!(["tool.vantios:execute"]),
    )
    .await;
    let manager = create_set(&host, &admin_token, "Zzz gestión", json!(["setup:manage"])).await;
    assign_set(&host, &admin_token, &uid, &early).await;
    assert_eq!(
        me(&host, &token).await["user"]["permissionSetLabel"],
        "Aaa primero"
    );

    let gid = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO permission_set_groups (id, tenant_id, key, label) VALUES ($1, $2, $3, 'G')",
    )
    .bind(gid)
    .bind(acme)
    .bind(key("prf-grp"))
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO permission_set_group_components (id, tenant_id, permission_set_group_id, permission_set_id) \
         SELECT $1, $2, $3, id FROM permission_sets WHERE tenant_id = $2 AND key = $4",
    )
    .bind(Uuid::now_v7())
    .bind(acme)
    .bind(gid)
    .bind(&manager)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO user_permission_set_groups (id, tenant_id, user_id, permission_set_group_id) VALUES ($1, $2, $3, $4)",
    )
    .bind(Uuid::now_v7())
    .bind(acme)
    .bind(Uuid::parse_str(&uid).unwrap())
    .bind(gid)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(
        me(&host, &token).await["user"]["permissionSetLabel"],
        "Zzz gestión"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_person_renames_themselves_trimmed_and_audited() {
    let pool = pool().await;
    let acme = tenant_id(&pool, "acme").await;
    let host = host("acme");
    let admin_token = admin(&host).await;
    let (uid, token) = new_user(&host, &admin_token, None).await;

    let res = rename_self(&host, &token, json!("  Facundo Gayoso  ")).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body, json!({ "displayName": "Facundo Gayoso" }));
    assert_eq!(
        me(&host, &token).await["user"]["displayName"],
        "Facundo Gayoso"
    );
    assert_eq!(stored_name(&pool, acme, &uid).await, "Facundo Gayoso");

    let rows = audit_rows(&pool, acme, &uid).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0.to_string(), uid);
    assert!(rows[0].1.as_deref().unwrap().contains("Original Name"));
    assert!(rows[0].2.as_deref().unwrap().contains("Facundo Gayoso"));

    // Exactly 120 characters (not bytes) is accepted.
    let long = "ñ".repeat(120);
    let res = rename_self(&host, &token, json!(long)).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(stored_name(&pool, acme, &uid).await, long);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn an_invalid_own_name_is_400_and_stores_and_audits_nothing() {
    let pool = pool().await;
    let acme = tenant_id(&pool, "acme").await;
    let host = host("acme");
    let admin_token = admin(&host).await;
    let (uid, token) = new_user(&host, &admin_token, None).await;

    for bad in bad_names() {
        let res = rename_self(&host, &token, bad.clone()).await;
        if bad.is_string() {
            assert_validation(&res);
        } else {
            assert_eq!(res.status, 400, "{bad}: {}", res.body);
        }
        assert_eq!(
            stored_name(&pool, acme, &uid).await,
            "Original Name",
            "{bad}"
        );
    }
    let res = call(
        Method::PUT,
        &host,
        "/api/v1/me/display-name",
        Some(&token),
        Some(json!({})),
    )
    .await;
    assert_validation(&res);
    assert!(audit_rows(&pool, acme, &uid).await.is_empty());

    let res = call(
        Method::PUT,
        &host,
        "/api/v1/me/display-name",
        None,
        Some(json!({ "displayName": "Nadie" })),
    )
    .await;
    assert_eq!(res.status, 401, "{}", res.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn an_admin_renames_any_user_of_the_tenant_audited_with_the_admin_as_actor() {
    let pool = pool().await;
    let acme = tenant_id(&pool, "acme").await;
    let host = host("acme");
    let admin_token = admin(&host).await;
    let (uid, token) = new_user(&host, &admin_token, None).await;

    let res = rename_other(&host, &admin_token, &uid, json!(" Ana Pérez ")).await;
    assert_eq!(res.status, 200, "{}", res.body);
    assert_eq!(res.body, json!({ "displayName": "Ana Pérez" }));
    assert_eq!(me(&host, &token).await["user"]["displayName"], "Ana Pérez");

    let rows = audit_rows(&pool, acme, &uid).await;
    assert_eq!(rows.len(), 1);
    assert_ne!(rows[0].0.to_string(), uid, "the actor is the administrator");
    assert!(rows[0].1.as_deref().unwrap().contains("Original Name"));
    assert!(rows[0].2.as_deref().unwrap().contains("Ana Pérez"));

    let listed = call(
        Method::GET,
        &host,
        "/api/v1/users",
        Some(&admin_token),
        None,
    )
    .await;
    let row = listed.body["users"]
        .as_array()
        .unwrap()
        .iter()
        .find(|u| u["id"] == uid.as_str())
        .unwrap()
        .clone();
    assert_eq!(row["displayName"], "Ana Pérez");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_non_admin_cannot_rename_anybody_through_the_admin_route() {
    let pool = pool().await;
    let acme = tenant_id(&pool, "acme").await;
    let host = host("acme");
    let admin_token = admin(&host).await;
    let (victim, _) = new_user(&host, &admin_token, None).await;
    let (me_id, token) = new_user(&host, &admin_token, None).await;

    for target in [&victim, &me_id] {
        let res = rename_other(&host, &token, target, json!("Hackeado")).await;
        assert_eq!(res.status, 403, "{}", res.body);
        assert_eq!(res.body["code"], "FORBIDDEN");
        assert!(res.content_type.starts_with("application/problem+json"));
        assert_eq!(stored_name(&pool, acme, target).await, "Original Name");
        assert!(audit_rows(&pool, acme, target).await.is_empty());
    }
    let res = call(
        Method::PUT,
        &host,
        &format!("/api/v1/admin/users/{victim}/display-name"),
        None,
        Some(json!({ "displayName": "Anon" })),
    )
    .await;
    assert_eq!(res.status, 401, "{}", res.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn an_invalid_admin_rename_is_400_and_unknown_or_malformed_ids_are_404() {
    let pool = pool().await;
    let acme = tenant_id(&pool, "acme").await;
    let host = host("acme");
    let admin_token = admin(&host).await;
    let (uid, _) = new_user(&host, &admin_token, None).await;

    for bad in bad_names() {
        let res = rename_other(&host, &admin_token, &uid, bad.clone()).await;
        if bad.is_string() {
            assert_validation(&res);
        } else {
            assert_eq!(res.status, 400, "{bad}: {}", res.body);
        }
        assert_eq!(
            stored_name(&pool, acme, &uid).await,
            "Original Name",
            "{bad}"
        );
    }
    assert!(audit_rows(&pool, acme, &uid).await.is_empty());

    for id in [Uuid::now_v7().to_string(), "not-a-uuid".to_string()] {
        let res = rename_other(&host, &admin_token, &id, json!("Nombre")).await;
        assert_eq!(res.status, 404, "{id}: {}", res.body);
        assert_eq!(res.body["code"], "USER_NOT_FOUND");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn an_admin_of_one_tenant_cannot_rename_a_user_of_another() {
    let pool = pool().await;
    let globex = tenant_id(&pool, "globex").await;
    let acme_admin = admin(&host("acme")).await;
    let foreign: Uuid =
        sqlx::query_scalar("SELECT id FROM users WHERE tenant_id = $1 ORDER BY email LIMIT 1")
            .bind(globex)
            .fetch_one(&pool)
            .await
            .unwrap();
    let foreign = foreign.to_string();
    let before = stored_name(&pool, globex, &foreign).await;

    let res = rename_other(&host("acme"), &acme_admin, &foreign, json!("Intruso")).await;
    assert_eq!(res.status, 404, "{}", res.body);
    assert_eq!(res.body["code"], "USER_NOT_FOUND");
    assert_eq!(stored_name(&pool, globex, &foreign).await, before);
    assert!(audit_rows(&pool, globex, &foreign).await.is_empty());
}

fn details_body(name: &str, job_title: Value, phone: Value) -> Value {
    json!({ "displayName": name, "jobTitle": job_title, "phone": phone })
}

async fn patch_details(host: &str, t: Option<&str>, of: Option<&str>, body: Value) -> Res {
    let path = match of {
        None => "/api/v1/me/details".to_string(),
        Some(id) => format!("/api/v1/admin/users/{id}/details"),
    };
    call(Method::PATCH, host, &path, t, Some(body)).await
}

async fn listed(host: &str, admin: &str, id: &str) -> Value {
    let res = call(Method::GET, host, "/api/v1/users", Some(admin), None).await;
    let users = res.body["users"].as_array().unwrap();
    users.iter().find(|u| u["id"] == id).unwrap().clone()
}

async fn detail_audit(pool: &PgPool, tenant: Uuid, target: &str) -> Vec<(Uuid, String, String)> {
    sqlx::query_as(
        "SELECT actor_id, before::text, after::text FROM setup_audit_trail \
         WHERE tenant_id = $1 AND action = 'profile_change' AND section = 'users' \
           AND target_type = 'user' AND target_key = $2 ORDER BY created_at, id",
    )
    .bind(tenant)
    .bind(target)
    .fetch_all(pool)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_person_and_an_admin_write_the_details_and_the_audit_never_holds_the_phone() {
    let host = host("acme");
    let pool = pool().await;
    let tenant = tenant_id(&pool, "acme").await;
    let admin_token = admin(&host).await;
    let (id, token) = new_user(&host, &admin_token, None).await;
    let fresh = me(&host, &token).await;
    assert_eq!(
        (&fresh["user"]["jobTitle"], &fresh["user"]["phone"]),
        (&Value::Null, &Value::Null)
    );

    let sent = details_body(" Ana Paz ", json!(" Encargada "), json!(" 341 555-0198 "));
    let res = patch_details(&host, Some(&token), None, sent.clone()).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let stored = details_body("Ana Paz", json!("Encargada"), json!("341 555-0198"));
    assert_eq!(res.body, stored);
    for seen in [
        me(&host, &token).await["user"].clone(),
        listed(&host, &admin_token, &id).await,
    ] {
        for key in ["displayName", "jobTitle", "phone"] {
            assert_eq!(seen[key], stored[key], "{seen}");
        }
    }
    // The same again writes nothing.
    assert_eq!(
        patch_details(&host, Some(&token), None, sent).await.status,
        200
    );

    // Only what is sent changes: an old copy of the rest does not come back.
    let res = patch_details(&host, Some(&admin_token), Some(&id), json!({})).await;
    assert_eq!((res.status.as_u16(), &res.body), (200, &stored));

    // Another phone, then none: said in the audit without either number.
    let other = json!({ "phone": "+54 11 4444 5555" });
    let empty = json!({ "jobTitle": null, "phone": "  " });
    for body in [other, empty] {
        let res = patch_details(&host, Some(&admin_token), Some(&id), body).await;
        assert_eq!(res.status, 200, "{}", res.body);
    }
    let now = me(&host, &token).await;
    assert_eq!(
        (&now["user"]["jobTitle"], &now["user"]["phone"]),
        (&Value::Null, &Value::Null)
    );
    let admin_id: Uuid =
        sqlx::query_scalar("SELECT id FROM users WHERE tenant_id = $1 AND email = $2")
            .bind(tenant)
            .bind(env("CONTRACT_USERNAME"))
            .fetch_one(&pool)
            .await
            .unwrap();
    let rows = detail_audit(&pool, tenant, &id).await;
    let actors: Vec<Uuid> = rows.iter().map(|r| r.0).collect();
    assert_eq!(actors, [id.parse().unwrap(), admin_id, admin_id]);
    let changed = |i: usize| serde_json::from_str::<Value>(&rows[i].2).unwrap();
    assert_eq!(
        changed(1),
        json!({ "displayName": "Ana Paz", "jobTitle": "Encargada", "hasPhone": true, "phoneChanged": true })
    );
    assert_eq!(changed(2)["hasPhone"], false);
    for (_, before, after) in &rows {
        assert!(
            !format!("{before}{after}").contains("555"),
            "{before} {after}"
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn refused_details_store_and_audit_nothing() {
    let (acme, globex) = (host("acme"), host("globex"));
    let pool = pool().await;
    let tenant = tenant_id(&pool, "acme").await;
    let admin_token = admin(&acme).await;
    let (id, token) = new_user(&acme, &admin_token, None).await;
    let good = || details_body("Otra", json!("Jefa"), json!("341 555-0198"));

    for (body, pointer) in [
        (details_body("", Value::Null, Value::Null), "/displayName"),
        (
            details_body("Ana", json!("x".repeat(81)), Value::Null),
            "/jobTitle",
        ),
        (details_body("Ana", Value::Null, json!("llamame")), "/phone"),
    ] {
        for (t, of) in [(&token, None), (&admin_token, Some(id.as_str()))] {
            let res = patch_details(&acme, Some(t), of, body.clone()).await;
            assert_eq!(res.status, 400, "{}", res.body);
            assert_eq!(res.body["errors"][0]["pointer"], pointer, "{}", res.body);
        }
    }
    assert_eq!(patch_details(&acme, None, None, good()).await.status, 401);
    // Nobody writes another person's details without `setup:manage`, not even their own that way.
    assert_eq!(
        patch_details(&acme, Some(&token), Some(&id), good())
            .await
            .status,
        403
    );
    let foreign = admin(&globex).await;
    let res = patch_details(&globex, Some(&foreign), Some(&id), good()).await;
    assert_eq!(
        (res.status.as_u16(), &res.body["code"]),
        (404, &json!("USER_NOT_FOUND"))
    );
    let res = patch_details(&acme, Some(&admin_token), Some("nadie"), good()).await;
    assert_eq!(res.status, 404);

    assert_eq!(stored_name(&pool, tenant, &id).await, "Original Name");
    assert!(detail_audit(&pool, tenant, &id).await.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_deactivated_person_cannot_write_their_details() {
    let host = host("acme");
    let pool = pool().await;
    let tenant = tenant_id(&pool, "acme").await;
    let admin_token = admin(&host).await;
    let (id, token) = new_user(&host, &admin_token, None).await;
    let path = format!("/api/v1/admin/users/{id}/deactivate");
    let res = call(Method::POST, &host, &path, Some(&admin_token), None).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let body = details_body("Otra", json!("Jefa"), json!("341 555-0198"));
    assert_eq!(
        patch_details(&host, Some(&token), None, body).await.status,
        401
    );
    assert_eq!(stored_name(&pool, tenant, &id).await, "Original Name");
    assert!(detail_audit(&pool, tenant, &id).await.is_empty());
}
