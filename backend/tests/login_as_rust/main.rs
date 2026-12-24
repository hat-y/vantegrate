//! "Ver como" (login-as T3, S2-S5): `POST /api/v1/admin/users/{id}/login-as` (grant
//! `tool.login-as:execute`), `POST /api/v1/auth/login-as/refresh` and `/exit`, and what the token it
//! returns does: acts as the viewed person (their capabilities, `actingAs` in `/me`, usable even
//! with a temporary password), records the administrator on every write (`impersonator_id`), and
//! dies when the view is exited, the person's sessions are closed or the person or the
//! administrator is deactivated / loses the grant. HTTP against the running server
//! (`TENANCY_BASE_URL`) plus superuser SQL (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query
//! filters the tenant) for fixtures and storage reads; `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` give
//! the password hash of the users and `JWT_SECRET` signs the forged tokens. Every test builds its
//! OWN tenant. Serial (`--test-threads=1`, AGENTS.md lesson 6).

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;
use vantegrate_core_auth::jwt::{self, Claims};

const ADMIN_SET: &str = "system_administrator";
const PLAIN_ADMIN_SET: &str = "plain_administrator";
const AGENT_SET: &str = "agent";
const AGENT_TOOL: &str = "tool.agent-tool:execute";

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

struct Res {
    status: StatusCode,
    content_type: String,
    body: Value,
}

impl Res {
    fn assert_status(&self, status: u16) -> &Self {
        assert_eq!(self.status.as_u16(), status, "{}", self.body);
        self
    }

    fn assert_problem(&self, status: u16, code: &str) -> &Self {
        self.assert_status(status);
        assert_eq!(self.body["code"], code, "{}", self.body);
        assert!(self.content_type.starts_with("application/problem+json"));
        self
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

fn key(prefix: &str) -> String {
    format!("{prefix}-{}", &Uuid::now_v7().simple().to_string()[20..])
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

/// A person with an open session: `(id, email, access token, refresh token)`.
struct Person {
    id: Uuid,
    email: String,
    access: String,
    refresh: String,
}

type RawAudit = (Option<Uuid>, Option<Uuid>, String, Option<String>);
type Audit = (Option<Uuid>, Option<Uuid>, String, Value);

struct Fx {
    host: String,
    pool: sqlx::PgPool,
    tid: Uuid,
}

impl Fx {
    async fn new() -> Fx {
        let pool = PgPoolOptions::new()
            .max_connections(2)
            .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
            .await
            .unwrap();
        let (tid, slug) = (Uuid::now_v7(), key("la").replace('-', ""));
        sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'login-as fixture')")
            .bind(tid)
            .bind(&slug)
            .execute(&pool)
            .await
            .unwrap();
        let fx = Fx {
            host: format!("{slug}.localhost"),
            pool,
            tid,
        };
        // Administrators: `setup:manage` + the login-as grant, and one without the grant.
        fx.set(
            ADMIN_SET,
            &[("setup", "setup", 512), ("tool", "login-as", 1024)],
        )
        .await;
        fx.set(PLAIN_ADMIN_SET, &[("setup", "setup", 512)]).await;
        fx.set(AGENT_SET, &[("tool", "agent-tool", 1024)]).await;
        fx
    }

    async fn set(&self, set_key: &str, grants: &[(&str, &str, i32)]) {
        let set_id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, $3)",
        )
        .bind(set_id)
        .bind(self.tid)
        .bind(set_key)
        .execute(&self.pool)
        .await
        .unwrap();
        for (kind, k, mask) in grants {
            sqlx::query("INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) VALUES ($1, $2, $3, $4, $5, $6)")
                .bind(Uuid::now_v7()).bind(self.tid).bind(set_id).bind(*kind).bind(*k).bind(*mask)
                .execute(&self.pool).await.unwrap();
        }
    }

    /// A user with the fixture admin's password hash (so `CONTRACT_PASSWORD` logs in), holding
    /// `set_key` when given; `(id, email)`.
    async fn insert_user(&self, name: &str, set_key: Option<&str>) -> (Uuid, String) {
        let (id, email) = (Uuid::now_v7(), format!("{}@example.test", key("u")));
        sqlx::query("INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) SELECT $1, $2, $3, password_hash, $5, true FROM users WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme') AND email = $4")
            .bind(id).bind(self.tid).bind(&email).bind(env("CONTRACT_USERNAME")).bind(name)
            .execute(&self.pool).await.unwrap();
        if let Some(set_key) = set_key {
            self.assign(id, set_key).await;
        }
        (id, email)
    }

    async fn assign(&self, user: Uuid, set_key: &str) {
        sqlx::query("INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id) SELECT $1, $2, $3, id FROM permission_sets WHERE tenant_id = $2 AND key = $4")
            .bind(Uuid::now_v7()).bind(self.tid).bind(user).bind(set_key)
            .execute(&self.pool).await.unwrap();
    }

    async fn unassign(&self, user: Uuid, set_key: &str) {
        sqlx::query("DELETE FROM user_permission_sets WHERE tenant_id = $1 AND user_id = $2 AND permission_set_id IN (SELECT id FROM permission_sets WHERE tenant_id = $1 AND key = $3)")
            .bind(self.tid).bind(user).bind(set_key)
            .execute(&self.pool).await.unwrap();
    }

    async fn login(&self, id: Uuid, email: String) -> Person {
        let body = json!({ "email": email, "password": env("CONTRACT_PASSWORD") });
        let res = call(
            Method::POST,
            &self.host,
            "/api/v1/auth/login",
            None,
            Some(body),
        )
        .await;
        res.assert_status(200);
        Person {
            id,
            email,
            access: res.body["accessToken"].as_str().unwrap().to_string(),
            refresh: res.body["refreshToken"].as_str().unwrap().to_string(),
        }
    }

    async fn person(&self, name: &str, set_key: Option<&str>) -> Person {
        let (id, email) = self.insert_user(name, set_key).await;
        self.login(id, email).await
    }

    /// An administrator who may view as others.
    async fn admin(&self) -> Person {
        self.person("Ada Admin", Some(ADMIN_SET)).await
    }

    /// A non-administrator with a capability of their own.
    async fn agent(&self) -> Person {
        self.person("Ana Agente", Some(AGENT_SET)).await
    }

    async fn get(&self, token: &str, path: &str) -> Res {
        call(Method::GET, &self.host, path, Some(token), None).await
    }

    async fn post(&self, token: &str, path: &str) -> Res {
        call(Method::POST, &self.host, path, Some(token), Some(json!({}))).await
    }

    async fn me(&self, token: &str) -> Res {
        self.get(token, "/api/v1/auth/me").await
    }

    async fn start(&self, admin: &Person, target: Uuid) -> Res {
        self.post(
            &admin.access,
            &format!("/api/v1/admin/users/{target}/login-as"),
        )
        .await
    }

    /// Starts a view that must succeed; the view access token and the session id.
    async fn view(&self, admin: &Person, target: Uuid) -> (String, Uuid) {
        let res = self.start(admin, target).await;
        res.assert_status(200);
        (
            res.body["accessToken"].as_str().unwrap().to_string(),
            res.body["sessionId"].as_str().unwrap().parse().unwrap(),
        )
    }

    async fn sessions(&self) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM login_as_sessions WHERE tenant_id = $1")
            .bind(self.tid)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    /// `(actor, target_key, after)` of the audit rows of `action`, oldest first.
    async fn audit(&self, action: &str) -> Vec<Audit> {
        let rows: Vec<RawAudit> = sqlx::query_as(
            "SELECT actor_id, impersonator_id, target_key, after::text FROM setup_audit_trail \
             WHERE tenant_id = $1 AND action = $2 ORDER BY created_at, id",
        )
        .bind(self.tid)
        .bind(action)
        .fetch_all(&self.pool)
        .await
        .unwrap();
        rows.into_iter()
            .map(|(a, i, k, af)| {
                (
                    a,
                    i,
                    k,
                    af.map_or(Value::Null, |s| serde_json::from_str(&s).unwrap()),
                )
            })
            .collect()
    }

    async fn drop_tenant(self) {
        for t in [
            "custom_object_record_audit",
            "custom_object_records",
            "field_definitions",
            "object_definitions",
            "login_as_sessions",
            "setup_audit_trail",
            "refresh_tokens",
            "password_tokens",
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

fn exit_path() -> &'static str {
    "/api/v1/auth/login-as/exit"
}

fn refresh_path() -> &'static str {
    "/api/v1/auth/login-as/refresh"
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_view_acts_as_the_person_with_their_capabilities_and_names_the_administrator() {
    let fx = Fx::new().await;
    let (a, t) = (fx.admin().await, fx.agent().await);

    let res = fx.start(&a, t.id).await;
    res.assert_status(200);
    // No normal refresh token anywhere: the view renews only through its own endpoint.
    let mut members: Vec<&str> = res
        .body
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    members.sort_unstable();
    assert_eq!(
        members,
        ["accessToken", "expiresIn", "sessionId"],
        "{}",
        res.body
    );
    assert_eq!(res.body["expiresIn"], 900);
    let token = res.body["accessToken"].as_str().unwrap();
    let session: Uuid = res.body["sessionId"].as_str().unwrap().parse().unwrap();
    let claims = jwt::verify(token, &env("JWT_SECRET"), unix_now()).unwrap();
    assert_eq!(claims.sub, t.id.to_string());
    assert_eq!(claims.act, Some(a.id.to_string()));
    assert_eq!(claims.las, Some(session.to_string()));
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM refresh_tokens WHERE tenant_id = $1 AND user_id = $2"
        )
        .bind(fx.tid)
        .bind(t.id)
        .fetch_one(&fx.pool)
        .await
        .unwrap(),
        1,
        "only the refresh token of the person's own login exists"
    );

    // The token is the person's: their capabilities (not the administrator's), their name.
    let me = fx.me(token).await;
    me.assert_status(200);
    assert_eq!(me.body["user"]["email"], t.email);
    assert_eq!(me.body["user"]["displayName"], "Ana Agente");
    let permissions = me.body["user"]["permissions"].as_array().unwrap();
    assert!(permissions.contains(&json!(AGENT_TOOL)), "{permissions:?}");
    assert!(
        !permissions.contains(&json!("setup:manage")),
        "{permissions:?}"
    );
    assert_eq!(
        me.body["actingAs"],
        json!({ "adminDisplayName": "Ada Admin", "userDisplayName": "Ana Agente" })
    );
    // An administrator's route is closed to the viewed person, so it is closed in the view.
    fx.get(token, "/api/v1/permission-sets")
        .await
        .assert_problem(403, "FORBIDDEN");
    // The administrator's own session and the person's own session are unaffected.
    let own = fx.me(&a.access).await;
    own.assert_status(200);
    assert!(own.body.get("actingAs").is_none(), "{}", own.body);
    let theirs = fx.me(&t.access).await;
    theirs.assert_status(200);
    assert!(theirs.body.get("actingAs").is_none());

    // Stored and audited: one open session; `login_as_start` by the administrator on the person.
    let row: (Uuid, Uuid, Option<chrono::DateTime<chrono::Utc>>) = sqlx::query_as("SELECT admin_id, user_id, ended_at FROM login_as_sessions WHERE id = $1 AND tenant_id = $2")
        .bind(session).bind(fx.tid).fetch_one(&fx.pool).await.unwrap();
    assert_eq!((row.0, row.1, row.2), (a.id, t.id, None));
    let audit = fx.audit("login_as_start").await;
    assert_eq!(audit.len(), 1, "{audit:?}");
    assert_eq!(audit[0].0, Some(a.id));
    assert_eq!(audit[0].1, None, "the start is the administrator's own act");
    assert_eq!(audit[0].2, t.id.to_string());
    assert_eq!(audit[0].3["sessionId"], session.to_string());
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_view_is_refused_for_administrators_self_other_tenants_inactive_people_and_without_the_grant()
 {
    let fx = Fx::new().await;
    let (a, t) = (fx.admin().await, fx.agent().await);
    let other_admin = fx.person("Otro Admin", Some(PLAIN_ADMIN_SET)).await;
    let no_grant = fx.person("Sin Grant", Some(PLAIN_ADMIN_SET)).await;
    let (inactive, _) = fx.insert_user("Inactiva", Some(AGENT_SET)).await;
    sqlx::query("UPDATE users SET is_active = false WHERE id = $1")
        .bind(inactive)
        .execute(&fx.pool)
        .await
        .unwrap();
    // A temporarily expiring administrator set still makes them an administrator.
    let (temp_admin, _) = fx.insert_user("Admin temporal", Some(AGENT_SET)).await;
    sqlx::query("INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id, expiration_date) SELECT $1, $2, $3, id, now() + interval '1 day' FROM permission_sets WHERE tenant_id = $2 AND key = $4")
        .bind(Uuid::now_v7()).bind(fx.tid).bind(temp_admin).bind(PLAIN_ADMIN_SET)
        .execute(&fx.pool).await.unwrap();

    // S4: not an administrator (409), not yourself (409), only active people (409 USER_INACTIVE).
    for target in [other_admin.id, a.id, temp_admin] {
        fx.start(&a, target).await.assert_problem(409, "CONFLICT");
    }
    fx.start(&a, inactive)
        .await
        .assert_problem(409, "USER_INACTIVE");
    // Same tenant only: a person of another tenant, an unknown id and a malformed id are 404.
    let foreign = Fx::new().await;
    let (foreign_user, _) = foreign.insert_user("Ajena", Some(AGENT_SET)).await;
    fx.start(&a, foreign_user)
        .await
        .assert_problem(404, "USER_NOT_FOUND");
    fx.start(&a, Uuid::now_v7())
        .await
        .assert_problem(404, "USER_NOT_FOUND");
    fx.post(&a.access, "/api/v1/admin/users/not-a-uuid/login-as")
        .await
        .assert_problem(404, "USER_NOT_FOUND");
    // S3: the grant is its own: `setup:manage` alone is not enough (403), the viewed person
    // cannot start one, and there is no anonymous start (401).
    fx.start(&no_grant, t.id)
        .await
        .assert_problem(403, "FORBIDDEN");
    fx.start(&t, a.id).await.assert_problem(403, "FORBIDDEN");
    let anon = call(
        Method::POST,
        &fx.host,
        &format!("/api/v1/admin/users/{}/login-as", t.id),
        None,
        Some(json!({})),
    )
    .await;
    anon.assert_problem(401, "UNAUTHORIZED");
    // A view cannot start another view (its person holds no grant).
    let (view, _) = fx.view(&a, t.id).await;
    let before = fx.sessions().await;
    assert_eq!(before, 1);
    let nested = call(
        Method::POST,
        &fx.host,
        &format!("/api/v1/admin/users/{}/login-as", other_admin.id),
        Some(&view),
        Some(json!({})),
    )
    .await;
    nested.assert_problem(403, "FORBIDDEN");
    // Nothing was written by any refusal.
    assert_eq!(fx.sessions().await, 1);
    assert_eq!(fx.audit("login_as_start").await.len(), 1);
    foreign.drop_tenant().await;
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn writes_during_a_view_record_the_administrator_and_the_persons_own_do_not() {
    let fx = Fx::new().await;
    let (a, t) = (fx.admin().await, fx.agent().await);
    // A custom object the viewed person may create records of.
    let created = call(
        Method::POST,
        &fx.host,
        "/api/v1/admin/custom-objects/objects",
        Some(&a.access),
        Some(json!({ "apiName": "Visita", "label": "Visita", "pluralLabel": "Visitas" })),
    )
    .await;
    created.assert_status(201);
    let resource = created.body["permissionResource"]
        .as_str()
        .unwrap()
        .to_string();
    let object = created.body["apiName"].as_str().unwrap().to_string();
    // Field grants are fail-closed: the person also needs the object's fields (just `Name`).
    let fields: Vec<String> = sqlx::query_scalar("SELECT f.api_name FROM field_definitions f JOIN object_definitions o ON o.id = f.object_id AND o.tenant_id = f.tenant_id WHERE o.tenant_id = $1 AND o.permission_resource = $2")
        .bind(fx.tid).bind(&resource).fetch_all(&fx.pool).await.unwrap();
    let mut grants = vec![json!(AGENT_TOOL), json!(format!("{resource}:create"))];
    for f in &fields {
        let f = f.strip_suffix("__c").unwrap_or(f);
        grants.push(json!(format!("{resource}.{f}:read")));
        grants.push(json!(format!("{resource}.{f}:edit")));
    }
    call(
        Method::PUT,
        &fx.host,
        &format!("/api/v1/permission-sets/{AGENT_SET}"),
        Some(&a.access),
        Some(json!({ "grants": grants })),
    )
    .await
    .assert_status(200);

    let (view, _) = fx.view(&a, t.id).await;
    // A record and a profile change made in the view...
    let record = call(
        Method::POST,
        &fx.host,
        &format!("/api/v1/objects/{object}/records"),
        Some(&view),
        Some(json!({ "data": { "Name": "Visita" } })),
    )
    .await;
    record.assert_status(201);
    let in_view = record.body["id"].as_str().unwrap().parse::<Uuid>().unwrap();
    call(
        Method::PUT,
        &fx.host,
        "/api/v1/me/display-name",
        Some(&view),
        Some(json!({ "displayName": "Ana desde la vista" })),
    )
    .await
    .assert_status(200);
    // The phone and job title are the person's: the view neither reads nor writes them.
    let details = Some(json!({ "jobTitle": "Encargada", "phone": "341 555-0198" }));
    let path = "/api/v1/me/details";
    let own = call(
        Method::PATCH,
        &fx.host,
        path,
        Some(&t.access),
        details.clone(),
    )
    .await;
    own.assert_status(200);
    let me = call(Method::GET, &fx.host, "/api/v1/auth/me", Some(&view), None).await;
    me.assert_status(200);
    assert!(me.body["user"]["phone"].is_null() && me.body["user"]["jobTitle"].is_null());
    call(Method::PATCH, &fx.host, path, Some(&view), details)
        .await
        .assert_problem(403, "FORBIDDEN");
    // ...and the same kind of writes made by the person themselves.
    let own = call(
        Method::POST,
        &fx.host,
        &format!("/api/v1/objects/{object}/records"),
        Some(&t.access),
        Some(json!({ "data": { "Name": "Visita" } })),
    )
    .await;
    own.assert_status(201);
    let by_self = own.body["id"].as_str().unwrap().parse::<Uuid>().unwrap();
    call(
        Method::PUT,
        &fx.host,
        "/api/v1/me/display-name",
        Some(&t.access),
        Some(json!({ "displayName": "Ana a solas" })),
    )
    .await
    .assert_status(200);

    // Record audit: actor = the viewed person, impersonator = the administrator, only in the view.
    let rows: Vec<(Uuid, Option<Uuid>, Option<Uuid>)> = sqlx::query_as(
        "SELECT record_id, actor_id, impersonator_id FROM custom_object_record_audit \
         WHERE tenant_id = $1 AND target_type = 'record' AND operation = 'create' ORDER BY created_at",
    )
    .bind(fx.tid)
    .fetch_all(&fx.pool)
    .await
    .unwrap();
    assert_eq!(
        rows,
        [
            (in_view, Some(t.id), Some(a.id)),
            (by_self, Some(t.id), None)
        ]
    );
    // Setup audit: same shape. The administrator's own definition changes carry no impersonator.
    let names = fx.audit("display_name_change").await;
    assert_eq!(names.len(), 2, "{names:?}");
    assert_eq!((names[0].0, names[0].1), (Some(t.id), Some(a.id)));
    assert_eq!((names[1].0, names[1].1), (Some(t.id), None));
    let definitions: i64 = sqlx::query_scalar("SELECT count(*) FROM custom_object_record_audit WHERE tenant_id = $1 AND target_type <> 'record' AND impersonator_id IS NOT NULL")
        .bind(fx.tid).fetch_one(&fx.pool).await.unwrap();
    assert_eq!(definitions, 0);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_view_renews_while_open_and_exit_ends_it_for_good() {
    let fx = Fx::new().await;
    let (a, t) = (fx.admin().await, fx.agent().await);
    let (view, session) = fx.view(&a, t.id).await;

    // Renewal: a new token of the same view (same person, same administrator, same session id).
    let renewed = fx.post(&view, refresh_path()).await;
    renewed.assert_status(200);
    assert!(
        renewed.body.get("refreshToken").is_none(),
        "{}",
        renewed.body
    );
    assert_eq!(renewed.body["sessionId"], session.to_string());
    assert_eq!(renewed.body["expiresIn"], 900);
    let token = renewed.body["accessToken"].as_str().unwrap();
    let claims = jwt::verify(token, &env("JWT_SECRET"), unix_now()).unwrap();
    assert_eq!(
        (claims.sub.as_str(), claims.act, claims.las),
        (
            t.id.to_string().as_str(),
            Some(a.id.to_string()),
            Some(session.to_string())
        )
    );
    fx.me(token).await.assert_status(200);

    // Exit: 200, the view is closed with a reason, audited, and nothing of it works any more.
    let out = fx.post(token, exit_path()).await;
    out.assert_status(200);
    assert_eq!(out.body, json!({ "ok": true }));
    let (ended, reason): (Option<chrono::DateTime<chrono::Utc>>, Option<String>) = sqlx::query_as(
        "SELECT ended_at, end_reason FROM login_as_sessions WHERE id = $1 AND tenant_id = $2",
    )
    .bind(session)
    .bind(fx.tid)
    .fetch_one(&fx.pool)
    .await
    .unwrap();
    assert!(ended.is_some());
    assert_eq!(reason.as_deref(), Some("exit"));
    let end_audit = fx.audit("login_as_end").await;
    assert_eq!(end_audit.len(), 1, "{end_audit:?}");
    assert_eq!(end_audit[0].0, Some(a.id));
    assert_eq!(end_audit[0].2, t.id.to_string());
    assert_eq!(end_audit[0].3["sessionId"], session.to_string());
    for stale in [token, view.as_str()] {
        fx.me(stale).await.assert_problem(401, "UNAUTHORIZED");
        fx.post(stale, refresh_path())
            .await
            .assert_problem(401, "UNAUTHORIZED");
        fx.post(stale, exit_path())
            .await
            .assert_problem(401, "UNAUTHORIZED");
    }
    assert_eq!(
        fx.audit("login_as_end").await.len(),
        1,
        "a second exit writes nothing"
    );
    // Both people are untouched, and the administrator can open a new view.
    fx.me(&a.access).await.assert_status(200);
    fx.me(&t.access).await.assert_status(200);
    let (again, second) = fx.view(&a, t.id).await;
    assert_ne!(second, session);
    fx.me(&again).await.assert_status(200);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_routes_of_the_view_need_a_view_token() {
    let fx = Fx::new().await;
    let (a, t) = (fx.admin().await, fx.agent().await);
    for token in [&a.access, &t.access] {
        fx.post(token, refresh_path())
            .await
            .assert_problem(401, "UNAUTHORIZED");
        fx.post(token, exit_path())
            .await
            .assert_problem(401, "UNAUTHORIZED");
    }
    for path in [refresh_path(), exit_path()] {
        let anon = call(Method::POST, &fx.host, path, None, Some(json!({}))).await;
        anon.assert_problem(401, "UNAUTHORIZED");
    }
    // Both sessions were left alone by the refusals.
    fx.me(&a.access).await.assert_status(200);
    fx.me(&t.access).await.assert_status(200);
    assert_eq!(fx.sessions().await, 0);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn closing_the_persons_sessions_or_deactivating_them_ends_the_view() {
    let fx = Fx::new().await;
    let a = fx.admin().await;
    for deactivate in [false, true] {
        let t = fx.agent().await;
        let (view, _) = fx.view(&a, t.id).await;
        fx.me(&view).await.assert_status(200);
        let path = if deactivate {
            format!("/api/v1/admin/users/{}/deactivate", t.id)
        } else {
            format!("/api/v1/admin/users/{}/sessions/revoke", t.id)
        };
        fx.post(&a.access, &path).await.assert_status(200);
        // Immediately: the access token and its renewal are refused (S5).
        fx.me(&view).await.assert_problem(401, "UNAUTHORIZED");
        fx.post(&view, refresh_path())
            .await
            .assert_problem(401, "UNAUTHORIZED");
        // And so is a new view of someone no longer active; a closed-sessions person can be viewed again.
        let again = fx.start(&a, t.id).await;
        if deactivate {
            again.assert_problem(409, "USER_INACTIVE");
        } else {
            again.assert_status(200);
        }
    }
    fx.me(&a.access).await.assert_status(200);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_view_dies_with_the_administrators_session_account_or_grant() {
    let fx = Fx::new().await;
    let t = fx.agent().await;
    let boss = fx.person("Jefe", Some(PLAIN_ADMIN_SET)).await;

    // The administrator closes their own sessions.
    let a = fx.admin().await;
    let (view, _) = fx.view(&a, t.id).await;
    fx.post(
        &a.access,
        &format!("/api/v1/admin/users/{}/sessions/revoke", a.id),
    )
    .await
    .assert_status(200);
    fx.me(&view).await.assert_problem(401, "UNAUTHORIZED");
    fx.post(&view, refresh_path())
        .await
        .assert_problem(401, "UNAUTHORIZED");

    // Another administrator deactivates the administrator.
    let a = fx.admin().await;
    let (view, _) = fx.view(&a, t.id).await;
    fx.post(
        &boss.access,
        &format!("/api/v1/admin/users/{}/deactivate", a.id),
    )
    .await
    .assert_status(200);
    fx.me(&view).await.assert_problem(401, "UNAUTHORIZED");
    fx.post(&view, refresh_path())
        .await
        .assert_problem(401, "UNAUTHORIZED");

    // The administrator loses the login-as grant (here: the whole administrator set).
    let a = fx.admin().await;
    let (view, _) = fx.view(&a, t.id).await;
    fx.me(&view).await.assert_status(200);
    fx.unassign(a.id, ADMIN_SET).await;
    fx.me(&view).await.assert_problem(401, "UNAUTHORIZED");
    fx.post(&view, refresh_path())
        .await
        .assert_problem(401, "UNAUTHORIZED");

    // The viewed person becomes an administrator in the middle of the view: refused from then on.
    let a = fx.admin().await;
    let (view, _) = fx.view(&a, t.id).await;
    fx.assign(t.id, PLAIN_ADMIN_SET).await;
    fx.me(&view).await.assert_problem(401, "UNAUTHORIZED");
    fx.post(&view, refresh_path())
        .await
        .assert_problem(401, "UNAUTHORIZED");
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_person_with_a_temporary_password_is_usable_in_the_view_but_cannot_change_credentials_there()
 {
    let fx = Fx::new().await;
    let (a, t) = (fx.admin().await, fx.agent().await);
    sqlx::query("UPDATE users SET must_change_password = true WHERE id = $1")
        .bind(t.id)
        .execute(&fx.pool)
        .await
        .unwrap();
    // On their own the person is locked to the password change.
    fx.get(&t.access, "/api/v1/navigation")
        .await
        .assert_problem(403, "PASSWORD_CHANGE_REQUIRED");
    // In the view the administrator can see and use what the person will have.
    let (view, _) = fx.view(&a, t.id).await;
    fx.get(&view, "/api/v1/navigation").await.assert_status(200);
    let me = fx.me(&view).await;
    me.assert_status(200);
    assert_eq!(me.body["user"]["mustChangePassword"], true);
    // But the view must not set the person's password or close their sessions.
    let body =
        json!({ "currentPassword": env("CONTRACT_PASSWORD"), "newPassword": "Another-Pass-9!x" });
    call(
        Method::POST,
        &fx.host,
        "/api/v1/auth/password",
        Some(&view),
        Some(body),
    )
    .await
    .assert_problem(403, "FORBIDDEN");
    fx.post(&view, "/api/v1/auth/logout-all")
        .await
        .assert_problem(403, "FORBIDDEN");
    let hash: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1")
        .bind(t.id)
        .fetch_one(&fx.pool)
        .await
        .unwrap();
    let before: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1")
        .bind(a.id)
        .fetch_one(&fx.pool)
        .await
        .unwrap();
    assert_eq!(hash, before, "the person's password is untouched");
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL"
        )
        .bind(t.id)
        .fetch_one(&fx.pool)
        .await
        .unwrap(),
        1
    );
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn ordinary_tokens_have_no_actor_and_a_forged_actor_claim_is_refused() {
    let fx = Fx::new().await;
    let (a, t) = (fx.admin().await, fx.agent().await);
    let secret = env("JWT_SECRET");
    // Old/ordinary tokens carry neither claim and keep working.
    let ordinary = jwt::verify(&t.access, &secret, unix_now()).unwrap();
    assert_eq!((ordinary.act.clone(), ordinary.las.clone()), (None, None));
    fx.me(&t.access).await.assert_status(200);
    let me = fx.me(&t.access).await;
    assert!(me.body.get("actingAs").is_none());

    let base = |act: Option<String>, las: Option<String>| Claims {
        sub: t.id.to_string(),
        tenant_id: fx.tid.to_string(),
        profile_id: None,
        org_slug: String::new(),
        iat: unix_now(),
        exp: unix_now() + 600,
        nbf: None,
        sg: Some(0),
        sid: None,
        act,
        las,
    };
    let (_, real_session) = fx.view(&a, t.id).await;
    let other = fx.person("Otro", Some(AGENT_SET)).await;
    let forged = [
        // An actor with no session, a session with no actor, an unknown session,
        base(Some(a.id.to_string()), None),
        base(None, Some(real_session.to_string())),
        base(Some(a.id.to_string()), Some(Uuid::now_v7().to_string())),
        // an actor that is not the session's, a subject that is not the session's person,
        base(Some(other.id.to_string()), Some(real_session.to_string())),
        // and values that are not ids.
        base(Some("x".into()), Some("y".into())),
    ];
    for claims in forged {
        let token = jwt::sign(&claims, &secret);
        fx.me(&token).await.assert_problem(401, "UNAUTHORIZED");
    }
    let mut wrong_subject = base(Some(a.id.to_string()), Some(real_session.to_string()));
    wrong_subject.sub = other.id.to_string();
    fx.me(&jwt::sign(&wrong_subject, &secret))
        .await
        .assert_problem(401, "UNAUTHORIZED");
    // The genuine claims signed by us are good (the signature is the proof of issue).
    let genuine = base(Some(a.id.to_string()), Some(real_session.to_string()));
    fx.me(&jwt::sign(&genuine, &secret))
        .await
        .assert_status(200);
    fx.drop_tenant().await;
}

/// The audit rows of `login_as_end` as `(session id, reason)`, oldest first.
fn ended(rows: &[Audit]) -> Vec<(String, String)> {
    rows.iter()
        .map(|r| {
            (
                r.3["sessionId"].as_str().unwrap().to_string(),
                r.3["reason"].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_second_view_closes_the_first_of_the_same_administrator() {
    let fx = Fx::new().await;
    let (a, t, u) = (fx.admin().await, fx.agent().await, fx.agent().await);
    let other = fx.person("Otra Admin", Some(ADMIN_SET)).await;
    let (first, first_id) = fx.view(&a, t.id).await;
    // Another administrator's view is not touched.
    let (others, _) = fx.view(&other, t.id).await;
    let (second, second_id) = fx.view(&a, u.id).await;
    assert_ne!(first_id, second_id);

    fx.me(&first).await.assert_problem(401, "UNAUTHORIZED");
    fx.post(&first, refresh_path())
        .await
        .assert_problem(401, "UNAUTHORIZED");
    fx.me(&second).await.assert_status(200);
    fx.me(&others).await.assert_status(200);

    let rows: Vec<(Uuid, Option<String>, bool)> = sqlx::query_as("SELECT id, end_reason, ended_at IS NOT NULL FROM login_as_sessions WHERE tenant_id = $1 AND admin_id = $2 ORDER BY started_at")
        .bind(fx.tid).bind(a.id).fetch_all(&fx.pool).await.unwrap();
    assert_eq!(
        rows,
        [
            (first_id, Some("replaced".to_string()), true),
            (second_id, None, false)
        ]
    );
    let end = fx.audit("login_as_end").await;
    assert_eq!(end.len(), 1, "{end:?}");
    assert_eq!((end[0].0, end[0].1), (Some(a.id), None));
    assert_eq!(end[0].2, t.id.to_string());
    assert_eq!(
        ended(&end),
        [(first_id.to_string(), "replaced".to_string())]
    );
    assert_eq!(fx.audit("login_as_start").await.len(), 3);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_administrators_logout_ends_their_view_and_any_other_logout_leaves_views_alone() {
    let fx = Fx::new().await;
    let (a, t) = (fx.admin().await, fx.agent().await);
    let other = fx.person("Otra Admin", Some(ADMIN_SET)).await;
    let (view, session) = fx.view(&a, t.id).await;
    let (other_view, _) = fx.view(&other, t.id).await;

    // The viewed person's own logout is not the administrator's.
    let logout = |p: &Person| {
        call(
            Method::POST,
            &fx.host,
            "/api/v1/auth/logout",
            None,
            Some(json!({ "refreshToken": p.refresh })),
        )
    };
    logout(&t).await.assert_status(200);
    fx.me(&view).await.assert_status(200);
    assert!(fx.audit("login_as_end").await.is_empty());

    // Normal logout of a person without a view: unchanged (200, cookies, token family revoked).
    let plain = fx.agent().await;
    logout(&plain).await.assert_status(200);
    let live: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL",
    )
    .bind(plain.id)
    .fetch_one(&fx.pool)
    .await
    .unwrap();
    assert_eq!(live, 0);
    assert!(fx.audit("login_as_end").await.is_empty());

    // The administrator's logout ends the view, audited once, and the token family is revoked.
    logout(&a).await.assert_status(200);
    fx.me(&view).await.assert_problem(401, "UNAUTHORIZED");
    fx.post(&view, refresh_path())
        .await
        .assert_problem(401, "UNAUTHORIZED");
    let end = fx.audit("login_as_end").await;
    assert_eq!(ended(&end), [(session.to_string(), "logout".to_string())]);
    assert_eq!(
        (end[0].0, end[0].2.as_str()),
        (Some(a.id), t.id.to_string().as_str())
    );
    // A repeated logout writes nothing; the other administrator's view lives.
    logout(&a).await.assert_status(200);
    assert_eq!(fx.audit("login_as_end").await.len(), 1);
    fx.me(&other_view).await.assert_status(200);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_view_cannot_use_the_administrators_routes_nor_the_refresh_endpoint_and_a_grant_given_later_ends_it()
 {
    let fx = Fx::new().await;
    let (a, t) = (fx.admin().await, fx.agent().await);
    let other = fx.agent().await;
    let (view, _) = fx.view(&a, t.id).await;

    // The normal refresh endpoint does not turn a view bearer into a session.
    let res = call(
        Method::POST,
        &fx.host,
        "/api/v1/auth/refresh",
        Some(&view),
        Some(json!({ "refreshToken": "not-a-token" })),
    )
    .await;
    res.assert_problem(401, "UNAUTHORIZED");
    let empty = call(
        Method::POST,
        &fx.host,
        "/api/v1/auth/refresh",
        Some(&view),
        None,
    )
    .await;
    assert!(
        matches!(empty.status.as_u16(), 400 | 401 | 422),
        "{}",
        empty.body
    );
    assert!(empty.body.get("accessToken").is_none(), "{}", empty.body);

    // Account-security routes of the administrator are closed inside a view.
    let email = call(
        Method::POST,
        &fx.host,
        &format!("/api/v1/admin/users/{}/email", other.id),
        Some(&view),
        Some(json!({ "email": "nuevo@example.test" })),
    )
    .await;
    assert!(matches!(email.status.as_u16(), 401 | 403), "{}", email.body);
    let revoke = fx
        .post(
            &view,
            &format!("/api/v1/admin/users/{}/sessions/revoke", other.id),
        )
        .await;
    assert!(
        matches!(revoke.status.as_u16(), 401 | 403),
        "{}",
        revoke.body
    );
    let nested = fx
        .post(&view, &format!("/api/v1/admin/users/{}/login-as", other.id))
        .await;
    assert!(
        matches!(nested.status.as_u16(), 401 | 403),
        "{}",
        nested.body
    );
    // Nothing happened: the other person's sessions are open, the view is still the only one.
    fx.me(&other.access).await.assert_status(200);
    assert_eq!(fx.sessions().await, 1);
    let email_now: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
        .bind(other.id)
        .fetch_one(&fx.pool)
        .await
        .unwrap();
    assert_eq!(email_now, other.email);

    // The viewed person is later granted `setup:manage`: the very next request is a 401.
    fx.me(&view).await.assert_status(200);
    fx.assign(t.id, PLAIN_ADMIN_SET).await;
    fx.me(&view).await.assert_problem(401, "UNAUTHORIZED");
    fx.drop_tenant().await;
}
