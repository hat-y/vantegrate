//! User administration (user-admin T2: S4 deactivate/reactivate, S5 close another person's
//! sessions, S7 gate/tenant/audit/errors): `POST /api/v1/admin/users/{id}/deactivate`,
//! `/reactivate` and `/sessions/revoke` behind `setup:manage`, and the immediate invalidation of
//! access tokens through `users.session_generation` (also moved by a password
//! reset). HTTP against the running server (`TENANCY_BASE_URL`) plus superuser SQL
//! (`TENANCY_ADMIN_DATABASE_URL`, bypasses RLS: every query filters the tenant) to build fixtures
//! and read storage; `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` give the password hash of the users.
//! User-admin T3 (S2): the administrator changes a person's email (`POST /admin/users/{id}/email`),
//! both mailboxes are told, and the new address confirms with a public single-use link
//! (`GET /auth/email-change/token/{token}`, `POST /auth/email-change/confirm`); the mail comes from
//! the SMTP sink (`SMTP_SINK_DIR`) and `LIMITS_BASE_URL` is the server without SMTP.
//! Every test builds its OWN tenants (the fixture tenants keep their administrators), so a 409 here
//! also proves the last-administrator guard counts only the tenant's own users. Serial
//! (`--test-threads=1`, AGENTS.md lesson 6): the login budget of an email is server memory.

#[path = "../common/onboarding.rs"]
mod onboarding;

mod account;
mod photo;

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
    call_at(
        &env("TENANCY_BASE_URL"),
        method,
        host,
        path,
        token,
        cookie,
        json,
    )
    .await
}

async fn call_at(
    base: &str,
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
    let url = format!("{}{path}", base.trim_end_matches('/'));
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

// ---- T3 (S2): change a person's email with notice to both mailboxes ----

use onboarding::mailbox;

fn email_path(id: Uuid) -> String {
    format!("/api/v1/admin/users/{id}/email")
}

fn fresh_email() -> String {
    format!("{}@example.test", key("new"))
}

impl Fx {
    async fn change_email(&self, admin: &Person, user: Uuid, email: &str) -> Res {
        call(
            Method::POST,
            &self.host,
            &email_path(user),
            Some(&admin.access),
            Some(json!({ "email": email })),
        )
        .await
    }

    async fn info(&self, token: &str) -> Res {
        let path = format!("/api/v1/auth/email-change/token/{token}");
        call(Method::GET, &self.host, &path, None, None).await
    }

    async fn confirm(&self, token: &str) -> Res {
        let body = json!({ "token": token });
        call(
            Method::POST,
            &self.host,
            "/api/v1/auth/email-change/confirm",
            None,
            Some(body),
        )
        .await
    }

    async fn login_status(&self, email: &str) -> u16 {
        self.login_raw(email).await.status.as_u16()
    }

    async fn email_of(&self, user: Uuid) -> String {
        sqlx::query_scalar("SELECT email FROM users WHERE id = $1 AND tenant_id = $2")
            .bind(user)
            .bind(self.tid)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    /// `(unused, new_email)` of every email-change token of the user, oldest first.
    async fn email_tokens(&self, user: Uuid) -> Vec<(bool, Option<String>)> {
        sqlx::query_as("SELECT used_at IS NULL, new_email FROM password_tokens WHERE user_id = $1 AND tenant_id = $2 AND purpose = 'email_change' ORDER BY created_at")
            .bind(user).bind(self.tid).fetch_all(&self.pool).await.unwrap()
    }

    async fn pending_email_mails(&self, who: &str) -> Vec<mailbox::Mail> {
        mailbox::mails_to(who)
            .into_iter()
            .filter(|m| m.subject.contains("correo"))
            .collect()
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR"]
async fn the_email_changes_only_when_the_new_address_confirms_and_both_mailboxes_are_told() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let u = fx.plain().await;
    let new_email = fresh_email();

    // Upper case: stored in the canonical form of the users table (like an invitation).
    let res = fx.change_email(&a, u.id, &new_email.to_uppercase()).await;
    res.assert_status(202);
    assert_eq!(res.body["newEmail"], new_email);
    assert!(res.body["expiresAt"].as_str().is_some());
    assert!(!res.body.to_string().contains("token"), "{}", res.body);

    // Exactly one mail to each address; only the new one carries the link.
    let to_new = mailbox::wait_for_mails(&new_email, 1).await;
    let to_old = mailbox::wait_for_mails(&u.email, 1).await;
    assert_eq!((to_new.len(), to_old.len()), (1, 1));
    assert_eq!(to_new[0].to, vec![new_email.clone()]);
    assert_eq!(to_old[0].to, vec![u.email.clone()]);
    assert_eq!(to_new[0].subject, "Confirmá tu nuevo correo");
    assert_eq!(to_old[0].subject, "Pidieron cambiar tu correo");
    let slug = fx.host.trim_end_matches(".localhost");
    let link = mailbox::link_of(&to_new[0]);
    assert!(
        link.starts_with(&format!(
            "http://{slug}.localhost:3000/confirmar-email?token="
        )),
        "{link}"
    );
    for part in [&to_old[0].text, &to_old[0].html] {
        assert!(!part.contains("token=") && !part.contains("http"), "{part}");
        assert!(part.contains(&new_email), "{part}");
    }
    assert!(to_new[0].html.contains(&link));
    let token = mailbox::token_of(&to_new[0]);

    // Only the hash is stored; the address is pending.
    let stored: Vec<(String,)> = sqlx::query_as(
        "SELECT token_hash FROM password_tokens WHERE user_id = $1 AND purpose = 'email_change'",
    )
    .bind(u.id)
    .fetch_all(&fx.pool)
    .await
    .unwrap();
    assert_eq!(stored.len(), 1);
    assert_ne!(stored[0].0, token);
    assert_eq!(stored[0].0.len(), 64);
    assert_eq!(
        fx.email_tokens(u.id).await,
        [(true, Some(new_email.clone()))]
    );

    // Until it is confirmed: the old email logs in, the new one does not.
    assert_eq!(fx.email_of(u.id).await, u.email);
    assert_eq!(fx.login_status(&u.email).await, 200);
    assert_eq!(fx.login_status(&new_email).await, 401);
    assert_eq!(fx.me(&u.access).await, 200);
    let info = fx.info(&token).await;
    info.assert_status(200);
    assert_eq!(info.body["newEmail"], new_email);
    assert_eq!(info.body["displayName"], "UA User");
    assert!(!info.body.to_string().contains(&u.email), "{}", info.body);
    assert_eq!(fx.audit("user_email_change_confirm").await.len(), 0);

    // Confirming: new logs in, old does not, every earlier session is dead.
    let done = fx.confirm(&token).await;
    done.assert_status(204);
    assert_eq!(fx.email_of(u.id).await, new_email);
    assert_eq!(fx.login_status(&new_email).await, 200);
    assert_eq!(fx.login_status(&u.email).await, 401);
    assert_eq!(fx.me(&u.access).await, 401);
    assert_eq!(fx.refresh_status(&u.refresh).await, 401);
    assert_eq!(
        fx.live_refresh_tokens(u.id).await,
        1,
        "only the login above"
    );

    // One use: the same link is now invalid, for reading and for confirming.
    fx.confirm(&token).await.assert_problem(410, "LINK_INVALID");
    fx.info(&token).await.assert_problem(410, "LINK_INVALID");
    assert_eq!(fx.email_of(u.id).await, new_email);

    // Audit: the request by the admin, the confirmation by the person, never the token.
    let req = fx.audit("user_email_change_request").await;
    assert_eq!(req.len(), 1);
    assert_eq!(
        (
            req[0].0,
            req[0].1.as_str(),
            req[0].2.as_str(),
            req[0].3.as_str()
        ),
        (Some(a.id), "users", "user", u.id.to_string().as_str())
    );
    assert_eq!(req[0].4, json!({ "email": u.email }));
    assert_eq!(req[0].5, json!({ "pendingEmail": new_email }));
    let conf = fx.audit("user_email_change_confirm").await;
    assert_eq!(conf.len(), 1);
    assert_eq!(conf[0].0, Some(u.id));
    assert_eq!(conf[0].4, json!({ "email": u.email }));
    assert_eq!(conf[0].5["email"], new_email);
    for row in req.iter().chain(conf.iter()) {
        assert!(!row.4.to_string().contains(&token) && !row.5.to_string().contains(&token));
    }
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR"]
async fn an_unusable_request_is_refused_and_leaves_no_token_mail_or_audit() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let u = fx.plain().await;
    let other = fx.plain().await;
    let before = fx.audit_total().await;

    // Same address (also in another case), an address another person has, and malformed input.
    fx.change_email(&a, u.id, &u.email)
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    fx.change_email(&a, u.id, &format!(" {} ", u.email.to_uppercase()))
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    let taken = fx.change_email(&a, u.id, &other.email.to_uppercase()).await;
    taken.assert_problem(409, "EMAIL_IN_USE");
    assert!(!taken.body.to_string().contains("token"));
    for bad in ["", "not-an-email", "ñandú@example.test"] {
        fx.change_email(&a, u.id, bad)
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    // An inactive person cannot be re-addressed; an unknown or malformed id is a 404.
    let off = fx.plain().await;
    fx.post(&a.access, &deactivate(off.id))
        .await
        .assert_status(200);
    fx.change_email(&a, off.id, &fresh_email())
        .await
        .assert_problem(409, "USER_INACTIVE");
    fx.change_email(&a, Uuid::now_v7(), &fresh_email())
        .await
        .assert_problem(404, "USER_NOT_FOUND");
    call(
        Method::POST,
        &fx.host,
        "/api/v1/admin/users/not-a-uuid/email",
        Some(&a.access),
        Some(json!({ "email": fresh_email() })),
    )
    .await
    .assert_problem(404, "USER_NOT_FOUND");

    assert!(fx.email_tokens(u.id).await.is_empty());
    assert!(fx.email_tokens(off.id).await.is_empty());
    assert_eq!(fx.audit_total().await, before + 1, "only the deactivation");
    assert_eq!(fx.audit("user_email_change_request").await.len(), 0);
    assert_eq!(fx.email_of(u.id).await, u.email);
    assert!(fx.pending_email_mails(&u.email).await.is_empty());
    assert!(fx.pending_email_mails(&other.email).await.is_empty());
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR"]
async fn only_setup_manage_in_the_same_tenant_may_change_an_email() {
    let fx = Fx::new().await;
    let other = Fx::new().await;
    let a = fx.admin("NULL").await;
    let plain = fx.plain().await;
    let u = fx.plain().await;
    let foreign_admin = other.admin("NULL").await;
    let new_email = fresh_email();

    // A person without setup:manage, and no token at all.
    fx.change_email(&plain, u.id, &new_email)
        .await
        .assert_problem(403, "FORBIDDEN");
    call(
        Method::POST,
        &fx.host,
        &email_path(u.id),
        None,
        Some(json!({ "email": new_email })),
    )
    .await
    .assert_problem(401, "UNAUTHORIZED");
    // An administrator of another organization finds no such person (and the reverse).
    other
        .change_email(&foreign_admin, u.id, &new_email)
        .await
        .assert_problem(404, "USER_NOT_FOUND");
    assert!(fx.email_tokens(u.id).await.is_empty());
    assert_eq!(fx.email_of(u.id).await, u.email);
    assert_eq!(fx.audit("user_email_change_request").await.len(), 0);

    // A link of one organization is nothing on the host of another.
    fx.change_email(&a, u.id, &new_email)
        .await
        .assert_status(202);
    let token = mailbox::token_of(&mailbox::wait_for_mails(&new_email, 1).await[0]);
    other.info(&token).await.assert_problem(410, "LINK_INVALID");
    other
        .confirm(&token)
        .await
        .assert_problem(410, "LINK_INVALID");
    assert_eq!(fx.email_of(u.id).await, u.email);
    assert_eq!(fx.email_tokens(u.id).await, [(true, Some(new_email))]);
    other.drop_tenant().await;
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR"]
async fn a_newer_request_ends_the_older_link_and_forged_or_expired_links_change_nothing() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let u = fx.plain().await;
    let (first, second) = (fresh_email(), fresh_email());

    fx.change_email(&a, u.id, &first).await.assert_status(202);
    let t1 = mailbox::token_of(&mailbox::wait_for_mails(&first, 1).await[0]);
    fx.change_email(&a, u.id, &second).await.assert_status(202);
    let t2 = mailbox::token_of(&mailbox::wait_for_mails(&second, 1).await[0]);
    assert_eq!(
        fx.email_tokens(u.id).await,
        [(false, Some(first.clone())), (true, Some(second.clone()))]
    );
    fx.confirm(&t1).await.assert_problem(410, "LINK_INVALID");
    fx.info(&t1).await.assert_problem(410, "LINK_INVALID");

    // Forged, empty and oversized tokens.
    for bad in ["x".repeat(43), "AAAA".to_string(), "x".repeat(500)] {
        fx.confirm(&bad).await.assert_problem(410, "LINK_INVALID");
        fx.info(&bad).await.assert_problem(410, "LINK_INVALID");
    }
    fx.confirm("").await.assert_status(400);

    // Past its time: its own code, and nothing changes.
    sqlx::query("UPDATE password_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = $1 AND purpose = 'email_change' AND used_at IS NULL")
        .bind(u.id).execute(&fx.pool).await.unwrap();
    fx.info(&t2).await.assert_problem(410, "LINK_EXPIRED");
    fx.confirm(&t2).await.assert_problem(410, "LINK_EXPIRED");
    assert_eq!(fx.email_of(u.id).await, u.email);
    assert_eq!(fx.login_status(&u.email).await, 200);
    assert_eq!(fx.me(&u.access).await, 200);
    assert_eq!(fx.audit("user_email_change_confirm").await.len(), 0);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR"]
async fn email_change_and_password_links_cannot_stand_in_for_each_other() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let u = fx.plain().await;
    let new_email = fresh_email();
    fx.change_email(&a, u.id, &new_email)
        .await
        .assert_status(202);
    let email_token = mailbox::token_of(&mailbox::wait_for_mails(&new_email, 1).await[0]);

    // The email-change link is no password link.
    let weak = json!({ "token": email_token, "newPassword": "Zafiro-Montana-47-Cobre-Lluvia" });
    let reset = call(
        Method::POST,
        &fx.host,
        "/api/v1/auth/password/reset",
        None,
        Some(weak),
    )
    .await;
    reset.assert_problem(410, "LINK_INVALID");
    let path = format!("/api/v1/auth/password/token/{email_token}");
    call(Method::GET, &fx.host, &path, None, None)
        .await
        .assert_problem(410, "LINK_INVALID");
    assert_eq!(
        fx.login_status(&u.email).await,
        200,
        "the password is unchanged"
    );
    assert_eq!(
        fx.email_tokens(u.id).await,
        [(true, Some(new_email.clone()))]
    );

    // A password link mailed to the old address is no email-change link, and does not outlive
    // the old address once the change is confirmed.
    fx.post(
        &a.access,
        &format!("/api/v1/admin/users/{}/password-link", u.id),
    )
    .await
    .assert_status(202);
    let old_mails = mailbox::wait_for_mails(&u.email, 2).await;
    let password_token = mailbox::token_of(old_mails.last().unwrap());
    fx.confirm(&password_token)
        .await
        .assert_problem(410, "LINK_INVALID");
    fx.info(&password_token)
        .await
        .assert_problem(410, "LINK_INVALID");
    fx.confirm(&email_token).await.assert_status(204);
    let body = json!({ "token": password_token, "newPassword": "Zafiro-Montana-47-Cobre-Lluvia" });
    let late = call(
        Method::POST,
        &fx.host,
        "/api/v1/auth/password/reset",
        None,
        Some(body),
    )
    .await;
    late.assert_problem(410, "LINK_INVALID");
    assert_eq!(fx.login_status(&new_email).await, 200);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR"]
async fn an_address_taken_after_the_request_is_refused_at_confirmation_and_nothing_changes() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let u = fx.plain().await;
    let new_email = fresh_email();
    fx.change_email(&a, u.id, &new_email)
        .await
        .assert_status(202);
    let token = mailbox::token_of(&mailbox::wait_for_mails(&new_email, 1).await[0]);

    // Somebody else gets the address while the link is on its way.
    sqlx::query("INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) SELECT $1, $2, $3, password_hash, 'Squatter', true FROM users WHERE id = $4")
        .bind(Uuid::now_v7()).bind(fx.tid).bind(&new_email).bind(u.id)
        .execute(&fx.pool).await.unwrap();
    fx.confirm(&token).await.assert_problem(409, "EMAIL_IN_USE");
    assert_eq!(fx.email_of(u.id).await, u.email);
    assert_eq!(
        fx.me(&u.access).await,
        200,
        "sessions are not closed by a refused change"
    );
    assert_eq!(fx.audit("user_email_change_confirm").await.len(), 0);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR"]
async fn a_person_deactivated_after_the_request_cannot_confirm() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let u = fx.plain().await;
    let new_email = fresh_email();
    fx.change_email(&a, u.id, &new_email)
        .await
        .assert_status(202);
    let token = mailbox::token_of(&mailbox::wait_for_mails(&new_email, 1).await[0]);
    fx.post(&a.access, &deactivate(u.id))
        .await
        .assert_status(200);
    fx.info(&token).await.assert_problem(410, "LINK_INVALID");
    fx.confirm(&token).await.assert_problem(410, "LINK_INVALID");
    assert_eq!(fx.email_of(u.id).await, u.email);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, LIMITS_BASE_URL and SMTP_SINK_DIR"]
async fn when_the_mail_cannot_be_sent_the_request_says_so_and_no_link_stays_usable() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let u = fx.plain().await;
    // The limits server has no SMTP settings (same database and signing key).
    let res = call_at(
        &env("LIMITS_BASE_URL"),
        Method::POST,
        &fx.host,
        &email_path(u.id),
        Some(&a.access),
        None,
        Some(json!({ "email": fresh_email() })),
    )
    .await;
    res.assert_problem(503, "EMAIL_NOT_SENT");
    assert!(!res.body.to_string().contains("token"), "{}", res.body);
    // The change rolled back with the failed mail: no token (live or retired), no audit row.
    assert!(fx.email_tokens(u.id).await.is_empty());
    assert_eq!(fx.audit("user_email_change_request").await.len(), 0);
    assert_eq!(fx.email_of(u.id).await, u.email);
    assert_eq!(fx.login_status(&u.email).await, 200);
    fx.drop_tenant().await;
}

// ---- Session generation (user-admin follow-up): a counter, not a clock ----

/// A person whose password changes during the test (a reset) and whose email changes (a confirmed
/// change).
struct Acct {
    id: Uuid,
    email: String,
    password: String,
}

impl Fx {
    async fn generation(&self, user: Uuid) -> i64 {
        sqlx::query_scalar("SELECT session_generation FROM users WHERE id = $1 AND tenant_id = $2")
            .bind(user)
            .bind(self.tid)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    /// A new session as `acct` (its current email and password): `(access, refresh)`.
    async fn login_as(&self, acct: &Acct) -> (String, String) {
        let body = json!({ "email": acct.email, "password": acct.password });
        let res = call(
            Method::POST,
            &self.host,
            "/api/v1/auth/login",
            None,
            Some(body),
        )
        .await;
        res.assert_status(200);
        (
            res.body["accessToken"].as_str().unwrap().to_string(),
            res.body["refreshToken"].as_str().unwrap().to_string(),
        )
    }

    /// One "close the sessions" event of `kind`; `n` makes the new password / address unique.
    async fn close_sessions(&self, admin: &Person, acct: &mut Acct, kind: &str, n: u32) {
        match kind {
            "revoke" => {
                self.post(&admin.access, &revoke(acct.id))
                    .await
                    .assert_status(200);
            }
            "deactivate" => {
                self.post(&admin.access, &deactivate(acct.id))
                    .await
                    .assert_status(200);
                // Reactivating does not close anything by itself.
                self.post(&admin.access, &reactivate(acct.id))
                    .await
                    .assert_status(200);
            }
            "reset" => {
                let path = format!("/api/v1/admin/users/{}/password-link", acct.id);
                self.post(&admin.access, &path).await.assert_status(202);
                acct.password = format!("Zafiro-Montana-{}-Cobre-Lluvia", 40 + n);
                onboarding::redeem_latest(
                    &env("TENANCY_BASE_URL"),
                    &self.host,
                    &acct.email,
                    &acct.password,
                )
                .await;
            }
            "email" => {
                let new_email = fresh_email();
                self.change_email(admin, acct.id, &new_email)
                    .await
                    .assert_status(202);
                let mails = mailbox::wait_for_mails(&new_email, 1).await;
                self.confirm(&mailbox::token_of(&mails[0]))
                    .await
                    .assert_status(204);
                acct.email = new_email;
            }
            other => panic!("unknown event {other}"),
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR"]
async fn every_close_sessions_event_counts_once_and_refuses_the_old_tokens_whatever_the_timing() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    for kind in ["revoke", "deactivate", "reset", "email"] {
        let (id, email) = fx.insert_user().await;
        let mut acct = Acct {
            id,
            email,
            password: env("CONTRACT_PASSWORD"),
        };
        let start = fx.generation(id).await;
        let first = fx.login_as(&acct).await;

        // Two events with a login in between, all back to back (normally inside one second): each
        // adds exactly one to the counter, each kills what was issued before it, and the login
        // that follows an event works at once.
        let mut previous = vec![first];
        for round in 1..=2_i64 {
            fx.close_sessions(&a, &mut acct, kind, u32::try_from(round).unwrap())
                .await;
            assert_eq!(fx.generation(id).await, start + round, "{kind} #{round}");
            for (access, refresh) in &previous {
                assert_eq!(
                    fx.me(access).await,
                    401,
                    "{kind} #{round}: old access token"
                );
                assert_eq!(
                    fx.refresh_status(refresh).await,
                    401,
                    "{kind} #{round}: old refresh token"
                );
            }
            let (access, refresh) = fx.login_as(&acct).await;
            assert_eq!(fx.me(&access).await, 200, "{kind} #{round}: new login");
            previous.push((access, refresh));
        }
        // The last login is the only one alive, and it refreshes into a token that works.
        let (access, refresh) = previous.pop().unwrap();
        assert_eq!(fx.me(&access).await, 200);
        let body = json!({ "refreshToken": refresh });
        let rotated = call(
            Method::POST,
            &fx.host,
            "/api/v1/auth/refresh",
            None,
            Some(body),
        )
        .await;
        rotated.assert_status(200);
        assert_eq!(
            fx.me(rotated.body["accessToken"].as_str().unwrap()).await,
            200
        );
        assert_eq!(
            fx.generation(id).await,
            start + 2,
            "{kind}: login and refresh never count"
        );
    }
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR"]
async fn a_token_issued_after_a_revocation_cannot_outlive_the_next_one_in_the_same_second() {
    // The shape of the old clock bug: revoke, log in, revoke again inside the same second. A
    // timestamp marker let the token of the middle login survive the second revocation.
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let u = fx.plain().await;
    let mut tokens = Vec::new();
    for _ in 0..4 {
        fx.post(&a.access, &revoke(u.id)).await.assert_status(200);
        let s = fx.session(u.id, u.email.clone()).await;
        fx.post(&a.access, &revoke(u.id)).await.assert_status(200);
        // Checked at once, while the second is still the same one.
        assert_eq!(fx.me(&s.access).await, 401, "round {}", tokens.len());
        tokens.push(s);
    }
    for s in &tokens {
        assert_eq!(fx.me(&s.access).await, 401);
        assert_eq!(fx.refresh_status(&s.refresh).await, 401);
    }
    assert_eq!(fx.generation(u.id).await, 8);
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR"]
async fn a_notice_that_cannot_be_delivered_sends_no_link_and_leaves_no_token() {
    // The notice goes to the CURRENT address first. A person whose stored address the mailer
    // refuses (inserted by SQL, like any legacy row) makes the notice fail: the new address must
    // not get a link and nothing may be stored. (The confirmation-failure side and the order of
    // the two mails are covered by the unit tests of `send_email_change`: the SMTP sink has no
    // failure hook.)
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let (id, bad_email) = (Uuid::now_v7(), format!("{} broken@example.test", key("x")));
    sqlx::query("INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) VALUES ($1, $2, $3, 'x', 'Broken Address', true)")
        .bind(id).bind(fx.tid).bind(&bad_email).execute(&fx.pool).await.unwrap();
    let new_email = fresh_email();
    let res = fx.change_email(&a, id, &new_email).await;
    res.assert_problem(503, "EMAIL_NOT_SENT");
    assert!(!res.body.to_string().contains("token"), "{}", res.body);
    assert!(fx.email_tokens(id).await.is_empty());
    assert_eq!(fx.audit("user_email_change_request").await.len(), 0);
    assert_eq!(fx.email_of(id).await, bad_email);
    assert!(
        mailbox::mails_to(&new_email).is_empty(),
        "no link reached the new address"
    );
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR"]
async fn two_pending_changes_to_one_address_let_only_the_first_confirmation_win() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let (first, second) = (fx.plain().await, fx.plain().await);
    let shared = fresh_email();
    fx.change_email(&a, first.id, &shared)
        .await
        .assert_status(202);
    fx.change_email(&a, second.id, &shared)
        .await
        .assert_status(202);
    let mails: Vec<_> = mailbox::wait_for_mails(&shared, 2)
        .await
        .into_iter()
        .filter(|m| m.subject == "Confirmá tu nuevo correo")
        .collect();
    assert_eq!(mails.len(), 2);
    let (t1, t2) = (mailbox::token_of(&mails[0]), mailbox::token_of(&mails[1]));

    fx.confirm(&t1).await.assert_status(204);
    let refused = fx.confirm(&t2).await;
    refused.assert_problem(409, "EMAIL_IN_USE");
    assert_eq!(
        refused.body["detail"],
        "Ese correo ya lo usa otra persona de la organización"
    );
    // Nothing changed for the loser: address, sessions, audit, and its link is not spent.
    assert_eq!(fx.email_of(first.id).await, shared);
    assert_eq!(fx.email_of(second.id).await, second.email);
    assert_eq!(fx.me(&second.access).await, 200);
    assert_eq!(fx.refresh_status(&second.refresh).await, 200);
    assert_eq!(fx.login_status(&second.email).await, 200);
    assert_eq!(fx.audit("user_email_change_confirm").await.len(), 1);
    assert_eq!(
        fx.email_tokens(second.id).await,
        [(true, Some(shared.clone()))]
    );
    fx.drop_tenant().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR"]
async fn confirming_two_changes_to_one_address_at_the_same_time_leaves_exactly_one_owner() {
    // Both confirmations can pass the "address is free" read; the unique index decides and the
    // loser gets the same 409 with nothing changed (the unique-violation path of the store).
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    for _ in 0..3 {
        let (x, y) = (fx.plain().await, fx.plain().await);
        let shared = fresh_email();
        fx.change_email(&a, x.id, &shared).await.assert_status(202);
        fx.change_email(&a, y.id, &shared).await.assert_status(202);
        let mails = mailbox::wait_for_mails(&shared, 2).await;
        let (tx_, ty) = (mailbox::token_of(&mails[0]), mailbox::token_of(&mails[1]));
        let (rx, ry) = tokio::join!(fx.confirm(&tx_), fx.confirm(&ty));
        let mut statuses = [rx.status.as_u16(), ry.status.as_u16()];
        statuses.sort_unstable();
        assert_eq!(statuses, [204, 409], "{} / {}", rx.body, ry.body);
        let owners: i64 =
            sqlx::query_scalar("SELECT count(*) FROM users WHERE tenant_id = $1 AND email = $2")
                .bind(fx.tid)
                .bind(&shared)
                .fetch_one(&fx.pool)
                .await
                .unwrap();
        assert_eq!(owners, 1);
        let loser = if rx.status == StatusCode::NO_CONTENT {
            &y
        } else {
            &x
        };
        assert_eq!(fx.email_of(loser.id).await, loser.email);
        assert_eq!(fx.me(&loser.access).await, 200);
    }
    fx.drop_tenant().await;
}
