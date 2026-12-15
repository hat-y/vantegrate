//! User administration (user-admin T2: S4 deactivate/reactivate, S5 close another person's
//! sessions, S7 gate/tenant/audit/errors): `POST /api/v1/admin/users/{id}/deactivate`,
//! `/reactivate` and `/sessions/revoke` behind `setup:manage`, and the immediate invalidation of
//! access tokens through `users.sessions_valid_after` (also used by `logout-all` and by a password
//! reset). HTTP against the running server (`TENANCY_BASE_URL`) plus superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters the tenant) to build fixtures
//! and read storage; `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` give the password hash of the users.
//! Every test builds its OWN tenants (the fixture tenants keep their administrators), so a 409 here
//! also proves the last-administrator guard counts only the tenant's own users. Serial
//! (`--test-threads=1`, AGENTS.md lesson 6): the login budget of an email is server memory.

#[path = "../common/onboarding.rs"]
mod onboarding;

use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;

const ADMIN_SET: &str = "system_administrator";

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

async fn call_with(
    method: Method,
    host: &str,
    path: &str,
    token: Option<&str>,
    cookie: Option<&str>,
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
    if let Some(c) = cookie {
        b = b.header("cookie", c);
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

async fn call(method: Method, host: &str, path: &str, t: Option<&str>, json: Option<Value>) -> Res {
    call_with(method, host, path, t, None, json).await
}

fn key(prefix: &str) -> String {
    format!("{prefix}-{}", &Uuid::now_v7().simple().to_string()[20..])
}

async fn sql() -> sqlx::PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&env("TENANCY_ADMIN_DATABASE_URL"))
        .await
        .unwrap()
}

/// A person with an open session: `(id, email, access token, refresh token)`.
struct Person {
    id: Uuid,
    email: String,
    access: String,
    refresh: String,
}

type AuditRow = (Option<Uuid>, String, String, String, Value, Value);
type RawAuditRow = (
    Option<Uuid>,
    String,
    String,
    String,
    Option<String>,
    Option<String>,
);

struct Fx {
    host: String,
    pool: sqlx::PgPool,
    tid: Uuid,
}

impl Fx {
    async fn new() -> Fx {
        let pool = sql().await;
        let (tid, slug) = (Uuid::now_v7(), key("ua").replace('-', ""));
        sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'user-admin fixture')")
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
        Fx {
            host: format!("{slug}.localhost"),
            pool,
            tid,
        }
    }

    /// A user with the fixture admin's password hash (so `CONTRACT_PASSWORD` logs in), without
    /// any capability; `(id, email)`.
    async fn insert_user(&self) -> (Uuid, String) {
        let (id, email) = (Uuid::now_v7(), format!("{}@example.test", key("u")));
        sqlx::query("INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) SELECT $1, $2, $3, password_hash, 'UA User', true FROM users WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme') AND email = $4")
            .bind(id).bind(self.tid).bind(&email).bind(env("CONTRACT_USERNAME"))
            .execute(&self.pool).await.unwrap();
        (id, email)
    }

    /// The user holds `setup:manage`; `exp` is a SQL expression (`NULL` = permanent).
    async fn make_admin(&self, user: Uuid, exp: &str) {
        sqlx::query(&format!("INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id, expiration_date) SELECT $1, $2, $3, id, {exp} FROM permission_sets WHERE tenant_id = $2 AND key = $4"))
            .bind(Uuid::now_v7()).bind(self.tid).bind(user).bind(ADMIN_SET)
            .execute(&self.pool).await.unwrap();
    }

    async fn login_raw(&self, email: &str) -> Res {
        let body = json!({ "email": email, "password": env("CONTRACT_PASSWORD") });
        call(
            Method::POST,
            &self.host,
            "/api/v1/auth/login",
            None,
            Some(body),
        )
        .await
    }

    async fn session(&self, id: Uuid, email: String) -> Person {
        let res = self.login_raw(&email).await;
        res.assert_status(200);
        Person {
            id,
            email,
            access: res.body["accessToken"].as_str().unwrap().to_string(),
            refresh: res.body["refreshToken"].as_str().unwrap().to_string(),
        }
    }

    async fn admin(&self, exp: &str) -> Person {
        let (id, email) = self.insert_user().await;
        self.make_admin(id, exp).await;
        self.session(id, email).await
    }

    async fn plain(&self) -> Person {
        let (id, email) = self.insert_user().await;
        self.session(id, email).await
    }

    async fn post(&self, token: &str, path: &str) -> Res {
        call(Method::POST, &self.host, path, Some(token), Some(json!({}))).await
    }

    /// The status of `GET /api/v1/auth/me` with this access token.
    async fn me(&self, token: &str) -> u16 {
        call(
            Method::GET,
            &self.host,
            "/api/v1/auth/me",
            Some(token),
            None,
        )
        .await
        .status
        .as_u16()
    }

    async fn refresh_status(&self, refresh: &str) -> u16 {
        let body = json!({ "refreshToken": refresh });
        call(
            Method::POST,
            &self.host,
            "/api/v1/auth/refresh",
            None,
            Some(body),
        )
        .await
        .status
        .as_u16()
    }

    async fn is_active(&self, user: Uuid) -> bool {
        sqlx::query_scalar("SELECT is_active FROM users WHERE id = $1 AND tenant_id = $2")
            .bind(user)
            .bind(self.tid)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    async fn live_refresh_tokens(&self, user: Uuid) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM refresh_tokens WHERE user_id = $1 AND tenant_id = $2 AND revoked_at IS NULL")
            .bind(user).bind(self.tid).fetch_one(&self.pool).await.unwrap()
    }

    /// `(actor, section, target_type, target_key, before, after)` of the audit rows of `action`.
    async fn audit(&self, action: &str) -> Vec<AuditRow> {
        let rows: Vec<RawAuditRow> = sqlx::query_as(
            "SELECT actor_id, section, target_type, target_key, before::text, after::text \
             FROM setup_audit_trail WHERE tenant_id = $1 AND action = $2 ORDER BY created_at",
        )
        .bind(self.tid)
        .bind(action)
        .fetch_all(&self.pool)
        .await
        .unwrap();
        let parse =
            |s: Option<String>| s.map_or(Value::Null, |s| serde_json::from_str(&s).unwrap());
        rows.into_iter()
            .map(|(a, s, t, k, b, af)| (a, s, t, k, parse(b), parse(af)))
            .collect()
    }

    async fn audit_total(&self) -> i64 {
        sqlx::query_scalar(
            "SELECT count(*) FROM setup_audit_trail WHERE tenant_id = $1 AND section = 'users'",
        )
        .bind(self.tid)
        .fetch_one(&self.pool)
        .await
        .unwrap()
    }

    async fn drop_tenant(self) {
        for t in [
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

fn deactivate(id: Uuid) -> String {
    format!("/api/v1/admin/users/{id}/deactivate")
}

fn reactivate(id: Uuid) -> String {
    format!("/api/v1/admin/users/{id}/reactivate")
}

fn revoke(id: Uuid) -> String {
    format!("/api/v1/admin/users/{id}/sessions/revoke")
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn deactivating_a_user_blocks_login_refresh_and_the_access_token_already_issued() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let u = fx.plain().await;
    assert_eq!(fx.me(&u.access).await, 200);

    let res = fx.post(&a.access, &deactivate(u.id)).await;
    res.assert_status(200);
    assert_eq!(
        res.body,
        json!({ "id": u.id.to_string(), "isActive": false, "changed": true })
    );

    // Immediately: the token issued before (still inside its 15 minutes), the refresh token and
    // a new login are all refused; the stored state agrees.
    assert_eq!(fx.me(&u.access).await, 401);
    assert_eq!(fx.refresh_status(&u.refresh).await, 401);
    fx.login_raw(&u.email)
        .await
        .assert_problem(401, "UNAUTHORIZED");
    assert!(!fx.is_active(u.id).await);
    assert_eq!(fx.live_refresh_tokens(u.id).await, 0);
    // The administrator who did it is untouched.
    assert_eq!(fx.me(&a.access).await, 200);

    let audit = fx.audit("user_deactivate").await;
    assert_eq!(audit.len(), 1, "{audit:?}");
    let (actor, section, target_type, target, before, after) = &audit[0];
    assert_eq!(*actor, Some(a.id));
    assert_eq!((section.as_str(), target_type.as_str()), ("users", "user"));
    assert_eq!(*target, u.id.to_string());
    assert_eq!(before["isActive"], true);
    assert_eq!(after["isActive"], false);
    assert_eq!(after["revokedSessions"], 1);
    // The audit row carries no token and no hash.
    let text = format!("{before}{after}");
    assert!(!text.contains(&u.refresh) && !text.contains("hash"));

    // Idempotent: deactivating an inactive person is a 200 that says nothing changed and writes
    // neither an audit row nor anything else.
    let again = fx.post(&a.access, &deactivate(u.id)).await;
    again.assert_status(200);
    assert_eq!(
        again.body,
        json!({ "id": u.id.to_string(), "isActive": false, "changed": false })
    );
    assert_eq!(fx.audit("user_deactivate").await.len(), 1);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn reactivating_restores_login_with_the_same_password_but_not_the_old_sessions() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let u = fx.plain().await;
    let hash_before: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1")
        .bind(u.id)
        .fetch_one(&fx.pool)
        .await
        .unwrap();
    fx.post(&a.access, &deactivate(u.id))
        .await
        .assert_status(200);

    let res = fx.post(&a.access, &reactivate(u.id)).await;
    res.assert_status(200);
    assert_eq!(
        res.body,
        json!({ "id": u.id.to_string(), "isActive": true, "changed": true })
    );
    assert!(fx.is_active(u.id).await);
    let hash_after: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1")
        .bind(u.id)
        .fetch_one(&fx.pool)
        .await
        .unwrap();
    assert_eq!(hash_before, hash_after, "the password is unchanged");

    // What was revoked stays revoked; a new login (same password) works at once, even inside
    // the same second as the deactivation.
    assert_eq!(fx.me(&u.access).await, 401);
    assert_eq!(fx.refresh_status(&u.refresh).await, 401);
    let fresh = fx.session(u.id, u.email.clone()).await;
    assert_eq!(fx.me(&fresh.access).await, 200);
    assert_eq!(fx.refresh_status(&fresh.refresh).await, 200);

    let audit = fx.audit("user_reactivate").await;
    assert_eq!(audit.len(), 1, "{audit:?}");
    let (actor, section, target_type, target, before, after) = &audit[0];
    assert_eq!(*actor, Some(a.id));
    assert_eq!((section.as_str(), target_type.as_str()), ("users", "user"));
    assert_eq!(*target, u.id.to_string());
    assert_eq!(
        (before["isActive"].clone(), after["isActive"].clone()),
        (json!(false), json!(true))
    );

    // Idempotent in both directions: reactivating an active person changes and audits nothing.
    let again = fx.post(&a.access, &reactivate(u.id)).await;
    again.assert_status(200);
    assert_eq!(again.body["changed"], false);
    assert_eq!(again.body["isActive"], true);
    assert_eq!(fx.audit("user_reactivate").await.len(), 1);
    assert_eq!(fx.me(&fresh.access).await, 200);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn nobody_can_deactivate_themselves() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let other = fx.admin("NULL").await;
    let res = fx.post(&a.access, &deactivate(a.id)).await;
    res.assert_problem(409, "CANNOT_DEACTIVATE_SELF");
    assert_eq!(res.body["detail"], "No puedes desactivar tu propia cuenta");
    assert!(fx.is_active(a.id).await);
    assert_eq!(fx.me(&a.access).await, 200);
    assert_eq!(fx.live_refresh_tokens(a.id).await, 1);
    assert_eq!(fx.audit_total().await, 0);
    // The refusal is about the caller, not about being an administrator: another administrator
    // can deactivate this one.
    fx.post(&other.access, &deactivate(a.id))
        .await
        .assert_status(200);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_last_permanent_administrator_cannot_be_deactivated() {
    let fx = Fx::new().await;
    let only = fx.admin("NULL").await;
    // Holds setup:manage but through an assignment that will lapse: not a permanent manager.
    let temp = fx.admin("now() + interval '1 day'").await;

    let res = fx.post(&temp.access, &deactivate(only.id)).await;
    res.assert_problem(409, "LAST_SETUP_MANAGER");
    assert_eq!(
        res.body["detail"],
        "Debe quedar al menos una persona administradora activa en la organización"
    );
    // Nothing happened: still active, session and refresh token intact, nothing audited.
    assert!(fx.is_active(only.id).await);
    assert_eq!(fx.me(&only.access).await, 200);
    assert_eq!(fx.refresh_status(&only.refresh).await, 200);
    assert_eq!(fx.audit_total().await, 0);

    // With a second permanent administrator the same call works.
    let second = fx.admin("NULL").await;
    fx.post(&temp.access, &deactivate(only.id))
        .await
        .assert_status(200);
    assert_eq!(fx.me(&only.access).await, 401);
    assert_eq!(fx.me(&second.access).await, 200);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn closing_the_sessions_of_another_person_kills_their_tokens_but_not_their_login() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let u = fx.plain().await;
    // A second session of the same person.
    let second = fx.session(u.id, u.email.clone()).await;
    assert_eq!(fx.live_refresh_tokens(u.id).await, 2);

    let res = fx.post(&a.access, &revoke(u.id)).await;
    res.assert_status(200);
    assert_eq!(res.body, json!({ "revoked": 2 }));
    for access in [&u.access, &second.access] {
        assert_eq!(fx.me(access).await, 401);
    }
    for refresh in [&u.refresh, &second.refresh] {
        assert_eq!(fx.refresh_status(refresh).await, 401);
    }
    assert_eq!(fx.live_refresh_tokens(u.id).await, 0);
    assert!(fx.is_active(u.id).await, "the person is not deactivated");
    assert_eq!(fx.me(&a.access).await, 200);

    // They can log in again at once (same second included) and the new session works.
    let fresh = fx.session(u.id, u.email.clone()).await;
    assert_eq!(fx.me(&fresh.access).await, 200);
    assert_eq!(fx.refresh_status(&fresh.refresh).await, 200);

    let audit = fx.audit("user_sessions_revoke").await;
    assert_eq!(audit.len(), 1, "{audit:?}");
    let (actor, section, target_type, target, _, after) = &audit[0];
    assert_eq!(*actor, Some(a.id));
    assert_eq!((section.as_str(), target_type.as_str()), ("users", "user"));
    assert_eq!(*target, u.id.to_string());
    assert_eq!(after["revokedSessions"], 2);

    // No open session: still a 200 with 0, and still audited (an administrator acted).
    let none = fx.plain().await;
    fx.post(&a.access, &revoke(none.id))
        .await
        .assert_status(200);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_administrator_can_close_their_own_sessions_and_the_next_request_is_refused() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    fx.post(&a.access, &revoke(a.id)).await.assert_status(200);
    assert_eq!(fx.me(&a.access).await, 401);
    assert_eq!(fx.post(&a.access, &revoke(a.id)).await.status, 401);
    assert_eq!(fx.refresh_status(&a.refresh).await, 401);
    // Login is still open.
    let again = fx.session(a.id, a.email.clone()).await;
    assert_eq!(fx.me(&again.access).await, 200);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn another_tenants_user_and_malformed_ids_are_not_found_and_nothing_changes() {
    let fx = Fx::new().await;
    let other = Fx::new().await;
    let a = fx.admin("NULL").await;
    let foreign = other.plain().await;

    let unknown = Uuid::now_v7();
    for id in [
        foreign.id.to_string(),
        unknown.to_string(),
        "not-a-uuid".into(),
        "0".into(),
    ] {
        for path in ["deactivate", "reactivate", "sessions/revoke"] {
            let p = format!("/api/v1/admin/users/{id}/{path}");
            let res = fx.post(&a.access, &p).await;
            res.assert_problem(404, "USER_NOT_FOUND");
            assert_eq!(res.body["detail"], "No se encontró el usuario");
        }
    }
    assert!(other.is_active(foreign.id).await);
    assert_eq!(other.me(&foreign.access).await, 200);
    assert_eq!(other.refresh_status(&foreign.refresh).await, 200);
    assert_eq!(fx.audit_total().await + other.audit_total().await, 0);
    // The token of one tenant is no use on the other's host either.
    call(
        Method::POST,
        &other.host,
        &deactivate(foreign.id),
        Some(&a.access),
        Some(json!({})),
    )
    .await
    .assert_problem(401, "UNAUTHORIZED");
    other.drop_tenant().await;
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn only_setup_manage_may_use_the_routes_and_a_refusal_changes_nothing() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let plain = fx.plain().await;
    let target = fx.plain().await;
    for path in [
        deactivate(target.id),
        reactivate(target.id),
        revoke(target.id),
    ] {
        fx.post(&plain.access, &path)
            .await
            .assert_problem(403, "FORBIDDEN");
        let res = call(Method::POST, &fx.host, &path, None, Some(json!({}))).await;
        res.assert_problem(401, "UNAUTHORIZED");
    }
    assert!(fx.is_active(target.id).await);
    assert_eq!(fx.me(&target.access).await, 200);
    assert_eq!(fx.live_refresh_tokens(target.id).await, 1);
    assert_eq!(fx.audit_total().await, 0);
    assert_eq!(fx.me(&a.access).await, 200);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_password_reset_kills_the_access_tokens_at_once_and_logout_all_is_unchanged() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;

    // logout-all is unchanged (PRESERVE): refresh tokens die, the access token lives on (the
    // shared auth contract relies on it); but a token that predates a revocation is refused.
    let u = fx.plain().await;
    let res = call(
        Method::POST,
        &fx.host,
        "/api/v1/auth/logout-all",
        Some(&u.access),
        None,
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["revoked"], 1);
    assert_eq!(fx.me(&u.access).await, 200);
    assert_eq!(fx.refresh_status(&u.refresh).await, 401);
    let again = fx.session(u.id, u.email.clone()).await;
    assert_eq!(fx.me(&again.access).await, 200);
    fx.post(&a.access, &revoke(again.id))
        .await
        .assert_status(200);
    let stale = call(
        Method::POST,
        &fx.host,
        "/api/v1/auth/logout-all",
        Some(&again.access),
        None,
    )
    .await;
    stale.assert_problem(401, "UNAUTHORIZED");
    let again = fx.session(u.id, u.email.clone()).await;

    // A password reset (the admin's recovery link, redeemed by the person).
    let link = fx
        .post(
            &a.access,
            &format!("/api/v1/admin/users/{}/password-link", again.id),
        )
        .await;
    link.assert_status(202);
    let new_password = "Zafiro-Montana-47-Cobre-Lluvia";
    onboarding::redeem_latest(
        &env("TENANCY_BASE_URL"),
        &fx.host,
        &again.email,
        new_password,
    )
    .await;
    assert_eq!(fx.me(&again.access).await, 401);
    assert_eq!(fx.refresh_status(&again.refresh).await, 401);
    let body = json!({ "email": again.email, "password": new_password });
    let login = call(
        Method::POST,
        &fx.host,
        "/api/v1/auth/login",
        None,
        Some(body),
    )
    .await;
    login.assert_status(200);
    assert_eq!(
        fx.me(login.body["accessToken"].as_str().unwrap()).await,
        200
    );
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn changing_my_own_password_keeps_the_session_that_made_the_change() {
    // Unchanged behaviour (PRESERVE): the session of the change survives, the others do not.
    let fx = Fx::new().await;
    let u = fx.plain().await;
    let other = fx.session(u.id, u.email.clone()).await;
    let cookie = format!("vantegrate_refresh={}", u.refresh);
    let body = json!({
        "currentPassword": env("CONTRACT_PASSWORD"),
        "newPassword": "Zafiro-Montana-47-Cobre-Lluvia",
    });
    let res = call_with(
        Method::POST,
        &fx.host,
        "/api/v1/auth/password",
        Some(&u.access),
        Some(&cookie),
        Some(body),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["revoked"], 1);
    assert_eq!(
        fx.me(&u.access).await,
        200,
        "the session that changed it keeps working"
    );
    assert_eq!(fx.refresh_status(&u.refresh).await, 200);
    assert_eq!(fx.refresh_status(&other.refresh).await, 401);
    fx.drop_tenant().await;
}
