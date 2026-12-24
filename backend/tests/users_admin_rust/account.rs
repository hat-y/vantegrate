//! One's own account (setup-vantegrate-look T13, S13, S14): `/api/v1/me/sessions` (where the
//! account is open, closing one or all the others), the immediate end of a closed session,
//! `lastLoginAt` for administrators and `/api/v1/me/email-change`. Dates are stored, never waited.

use vantegrate_core_auth::jwt::{self, Claims};

use super::onboarding::mailbox::{mails_to, token_of, wait_for_mails};
use super::*;

const SESSIONS: &str = "/api/v1/me/sessions";
const CLOSE_OTHERS: &str = "/api/v1/me/sessions/close-others";
const EMAIL: &str = "/api/v1/me/email-change";
const RESEND: &str = "/api/v1/me/email-change/resend";
const CHROME_WINDOWS: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36";
const SAFARI_IPHONE: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const NEW_PASSWORD: &str = "Zafiro-Montana-47-Cobre-Lluvia";

struct Http {
    status: u16,
    body: Value,
    cookies: Vec<String>,
}

#[derive(Default)]
struct With<'a> {
    base: Option<&'a str>,
    bearer: Option<&'a str>,
    refresh_cookie: Option<&'a str>,
    agent: Option<&'a str>,
    ip: Option<&'a str>,
    json: Option<Value>,
}

async fn send(method: Method, host: &str, path: &str, with: With<'_>) -> Http {
    let base = with
        .base
        .map_or_else(|| env("TENANCY_BASE_URL"), str::to_string);
    let mut b = reqwest::Client::new()
        .request(method, format!("{}{path}", base.trim_end_matches('/')))
        .header("host", host);
    if let Some(t) = with.bearer {
        b = b.bearer_auth(t);
    }
    if let Some(c) = with.refresh_cookie {
        b = b.header("cookie", format!("vantegrate_refresh={c}"));
    }
    if let Some(a) = with.agent {
        b = b.header("user-agent", a);
    }
    if let Some(ip) = with.ip {
        b = b.header("x-forwarded-for", ip);
    }
    if let Some(j) = with.json {
        b = b.json(&j);
    }
    let res = b.send().await.expect("request");
    let status = res.status().as_u16();
    let cookies = res
        .headers()
        .get_all("set-cookie")
        .iter()
        .map(|v| v.to_str().unwrap().to_string())
        .collect();
    let body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    Http {
        status,
        body,
        cookies,
    }
}

/// A request of `p` from its browser: bearer and refresh cookie.
async fn as_person(fx: &Fx, p: &Person, method: Method, path: &str, json: Option<Value>) -> Http {
    send(
        method,
        &fx.host,
        path,
        With {
            bearer: Some(&p.access),
            refresh_cookie: Some(&p.refresh),
            json,
            ..With::default()
        },
    )
    .await
}

async fn login_from(fx: &Fx, id: Uuid, email: &str, agent: &str) -> Person {
    let res = send(
        Method::POST,
        &fx.host,
        "/api/v1/auth/login",
        With {
            agent: Some(agent),
            json: Some(json!({ "email": email, "password": env("CONTRACT_PASSWORD") })),
            ..With::default()
        },
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    Person {
        id,
        email: email.to_string(),
        access: res.body["accessToken"].as_str().unwrap().to_string(),
        refresh: res.body["refreshToken"].as_str().unwrap().to_string(),
    }
}

async fn sessions(fx: &Fx, p: &Person) -> Vec<Value> {
    let res = as_person(fx, p, Method::GET, SESSIONS, None).await;
    assert_eq!(res.status, 200, "{}", res.body);
    res.body["sessions"].as_array().unwrap().clone()
}

fn claim(token: &str, name: &str) -> Value {
    let secret = env("JWT_SECRET");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let claims = jwt::verify(token, &secret, now).unwrap();
    serde_json::to_value(claims).unwrap()[name].clone()
}

fn sid(p: &Person) -> Uuid {
    claim(&p.access, "sid")
        .as_str()
        .expect("sid claim")
        .parse()
        .unwrap()
}

/// `(ended, device, address)` of the session row of a family.
async fn row(fx: &Fx, family: Uuid) -> (bool, Option<String>, Option<String>) {
    sqlx::query_as(
        "SELECT ended_at IS NOT NULL, device, address FROM user_sessions \
         WHERE tenant_id = $1 AND family_id = $2",
    )
    .bind(fx.tid)
    .bind(family)
    .fetch_one(&fx.pool)
    .await
    .unwrap()
}

async fn count(fx: &Fx, sql: &str, user: Uuid) -> i64 {
    sqlx::query_scalar(sql)
        .bind(fx.tid)
        .bind(user)
        .fetch_one(&fx.pool)
        .await
        .unwrap()
}

async fn done(fx: Fx) {
    for table in ["login_as_sessions", "jobs"] {
        sqlx::query(&format!("DELETE FROM {table} WHERE tenant_id = $1"))
            .bind(fx.tid)
            .execute(&fx.pool)
            .await
            .unwrap();
    }
    fx.drop_tenant().await;
}

async fn view_of(fx: &Fx, admin: &Person, target: Uuid) -> String {
    sqlx::query("INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) SELECT $1, $2, id, 'tool', 'login-as', 1024 FROM permission_sets WHERE tenant_id = $2 AND key = $3")
        .bind(Uuid::now_v7())
        .bind(fx.tid)
        .bind(ADMIN_SET)
        .execute(&fx.pool)
        .await
        .unwrap();
    let res = fx
        .post(
            &admin.access,
            &format!("/api/v1/admin/users/{target}/login-as"),
        )
        .await;
    res.assert_status(200);
    res.body["accessToken"].as_str().unwrap().to_string()
}

/// Every route of this file, with a body where one is read.
fn own_routes(family: Uuid) -> Vec<(Method, String, Option<Value>)> {
    vec![
        (Method::GET, SESSIONS.into(), None),
        (Method::DELETE, format!("{SESSIONS}/{family}"), None),
        (Method::POST, CLOSE_OTHERS.into(), None),
        (Method::GET, EMAIL.into(), None),
        (
            Method::POST,
            EMAIL.into(),
            Some(json!({ "newEmail": "x@example.test", "password": env("CONTRACT_PASSWORD") })),
        ),
        (Method::DELETE, EMAIL.into(), None),
        (Method::POST, RESEND.into(), None),
    ]
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn the_open_sessions_are_listed_with_their_device_and_the_current_one_first() {
    let fx = Fx::new().await;
    let other_tenant = Fx::new().await;
    let (id, email) = fx.insert_user().await;
    let desk = login_from(&fx, id, &email, CHROME_WINDOWS).await;
    let phone = login_from(&fx, id, &email, SAFARI_IPHONE).await;
    let script = login_from(&fx, id, &email, "curl/8.6.0").await;
    let stranger = fx.plain().await;
    let foreign = other_tenant.plain().await;

    // The oldest is the current one: the cookie, not the date, puts it first.
    let list = sessions(&fx, &desk).await;
    let ids: Vec<&str> = list.iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(
        ids,
        [sid(&desk), sid(&script), sid(&phone)].map(|u| u.to_string()),
        "{list:?}"
    );
    assert_eq!(list[0]["current"], true);
    assert_eq!(list[1]["current"], false);
    assert_eq!(list[0]["device"], "Chrome en Windows");
    assert_eq!(list[1]["device"], Value::Null, "an unknown browser is null");
    assert_eq!(list[2]["device"], "Safari en iPhone");
    assert_eq!(list[0]["address"], "127.0.0.1");
    for s in &list {
        assert!(s["startedAt"].as_str().unwrap().contains('T'), "{s}");
        assert!(s["lastSeenAt"].as_str().unwrap().contains('T'), "{s}");
        assert_eq!(s.as_object().unwrap().len(), 6, "{s}");
    }
    assert!(!list.iter().any(|s| s["id"] == sid(&stranger).to_string()));
    assert!(!list.iter().any(|s| s["id"] == sid(&foreign).to_string()));

    // Without the cookie nothing is current and the last activity decides.
    let bare = send(
        Method::GET,
        &fx.host,
        SESSIONS,
        With {
            bearer: Some(&desk.access),
            ..With::default()
        },
    )
    .await;
    let bare = bare.body["sessions"].as_array().unwrap().clone();
    assert_eq!(bare[0]["id"], sid(&script).to_string());
    assert!(bare.iter().all(|s| s["current"] == false), "{bare:?}");

    // Expired tokens are not open.
    sqlx::query("UPDATE refresh_tokens SET expires_at = now() - interval '1 second' WHERE tenant_id = $1 AND family_id = $2")
        .bind(fx.tid)
        .bind(sid(&phone))
        .execute(&fx.pool)
        .await
        .unwrap();
    assert_eq!(sessions(&fx, &desk).await.len(), 2);

    // The raw header is stored nowhere.
    let raw: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM user_sessions WHERE tenant_id = $1 AND device LIKE '%Mozilla%'",
    )
    .bind(fx.tid)
    .fetch_one(&fx.pool)
    .await
    .unwrap();
    assert_eq!(raw, 0);

    let anonymous = send(Method::GET, &fx.host, SESSIONS, With::default()).await;
    assert_eq!(anonymous.status, 401);
    done(fx).await;
    done(other_tenant).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_refresh_moves_the_last_activity_and_the_address_and_never_forgets_the_device() {
    let fx = Fx::new().await;
    let (id, email) = fx.insert_user().await;
    // The limits server trusts this machine as a proxy, so the test picks the client address.
    let limits = env("LIMITS_BASE_URL");
    let login = send(
        Method::POST,
        &fx.host,
        "/api/v1/auth/login",
        With {
            base: Some(&limits),
            agent: Some(CHROME_WINDOWS),
            ip: Some("198.51.100.7"),
            json: Some(json!({ "email": email, "password": env("CONTRACT_PASSWORD") })),
            ..With::default()
        },
    )
    .await;
    assert_eq!(login.status, 200, "{}", login.body);
    let access = login.body["accessToken"].as_str().unwrap().to_string();
    let family: Uuid = claim(&access, "sid").as_str().unwrap().parse().unwrap();
    assert_eq!(
        row(&fx, family).await,
        (
            false,
            Some("Chrome en Windows".into()),
            Some("198.51.100.7".into())
        )
    );
    sqlx::query("UPDATE user_sessions SET started_at = now() - interval '3 days', last_seen_at = now() - interval '2 days' WHERE family_id = $1")
        .bind(family)
        .execute(&fx.pool)
        .await
        .unwrap();

    let res = send(
        Method::POST,
        &fx.host,
        "/api/v1/auth/refresh",
        With {
            base: Some(&limits),
            ip: Some("198.51.100.8"),
            json: Some(json!({ "refreshToken": login.body["refreshToken"] })),
            ..With::default()
        },
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.body);
    let next = res.body["accessToken"].as_str().unwrap();
    assert_eq!(claim(next, "sid"), family.to_string(), "same session");
    assert_eq!(
        row(&fx, family).await,
        (
            false,
            Some("Chrome en Windows".into()),
            Some("198.51.100.8".into())
        ),
        "no User-Agent keeps the known device"
    );
    let (recent, kept): (bool, bool) = sqlx::query_as(
        "SELECT last_seen_at > now() - interval '1 minute', started_at < now() - interval '2 days' \
         FROM user_sessions WHERE family_id = $1",
    )
    .bind(family)
    .fetch_one(&fx.pool)
    .await
    .unwrap();
    assert!(recent && kept);
    assert_eq!(
        count(
            &fx,
            "SELECT count(*) FROM user_sessions WHERE tenant_id = $1 AND user_id = $2",
            id
        )
        .await,
        1
    );
    done(fx).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_session_opened_before_the_migration_is_listed_and_a_token_without_sid_still_works() {
    let fx = Fx::new().await;
    let u = fx.plain().await;
    let family = sid(&u);
    // The state the previous API leaves: a refresh token and no session row.
    sqlx::query("DELETE FROM user_sessions WHERE family_id = $1")
        .bind(family)
        .execute(&fx.pool)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE refresh_tokens SET created_at = now() - interval '5 days' WHERE family_id = $1",
    )
    .bind(family)
    .execute(&fx.pool)
    .await
    .unwrap();

    let list = sessions(&fx, &u).await;
    assert_eq!(list.len(), 1, "{list:?}");
    assert_eq!(list[0]["id"], family.to_string());
    assert_eq!(list[0]["device"], Value::Null);
    assert_eq!(list[0]["address"], Value::Null);
    assert_eq!(list[0]["current"], true);

    let now = chrono::Utc::now().timestamp() as u64;
    let old = jwt::sign(
        &Claims {
            sub: u.id.to_string(),
            tenant_id: fx.tid.to_string(),
            profile_id: None,
            org_slug: fx.host.trim_end_matches(".localhost").to_string(),
            iat: now,
            exp: now + 600,
            nbf: None,
            sg: Some(0),
            sid: None,
            act: None,
            las: None,
        },
        &env("JWT_SECRET"),
    );
    assert_eq!(fx.me(&old).await, 200);

    let res = as_person(&fx, &u, Method::POST, "/api/v1/auth/refresh", None).await;
    assert_eq!(res.status, 200, "{}", res.body);
    let kept: bool = sqlx::query_scalar(
        "SELECT started_at < now() - interval '4 days' FROM user_sessions WHERE family_id = $1",
    )
    .bind(family)
    .fetch_one(&fx.pool)
    .await
    .unwrap();
    assert!(
        kept,
        "the row starts when the session did, not at this renewal"
    );
    done(fx).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn closing_one_session_ends_it_at_once_and_only_ones_own_can_be_closed() {
    let fx = Fx::new().await;
    let other_tenant = Fx::new().await;
    let (id, email) = fx.insert_user().await;
    let here = login_from(&fx, id, &email, CHROME_WINDOWS).await;
    let there = login_from(&fx, id, &email, SAFARI_IPHONE).await;
    let stranger = fx.plain().await;
    let foreign = other_tenant.plain().await;

    let mut refusals = Vec::new();
    for target in [
        sid(&stranger).to_string(),
        sid(&foreign).to_string(),
        Uuid::now_v7().to_string(),
        "not-a-uuid".to_string(),
    ] {
        let res = as_person(
            &fx,
            &here,
            Method::DELETE,
            &format!("{SESSIONS}/{target}"),
            None,
        )
        .await;
        assert_eq!(res.status, 404, "{target}: {}", res.body);
        refusals.push((res.body["code"].clone(), res.body["detail"].clone()));
    }
    assert!(refusals.windows(2).all(|w| w[0] == w[1]), "{refusals:?}");
    assert_eq!(fx.me(&stranger.access).await, 200);
    assert_eq!(other_tenant.me(&foreign.access).await, 200);
    assert!(fx.audit("session_close").await.is_empty());

    let res = as_person(
        &fx,
        &here,
        Method::DELETE,
        &format!("{SESSIONS}/{}", sid(&there)),
        None,
    )
    .await;
    assert_eq!(res.status, 204, "{}", res.body);
    assert!(
        res.cookies.is_empty(),
        "the current session keeps its cookies"
    );
    assert_eq!(fx.me(&there.access).await, 401);
    assert_eq!(fx.refresh_status(&there.refresh).await, 401);
    assert_eq!(fx.me(&here.access).await, 200);
    assert!(row(&fx, sid(&there)).await.0);
    assert_eq!(sessions(&fx, &here).await.len(), 1);

    let audit = fx.audit("session_close").await;
    assert_eq!(audit.len(), 1, "{audit:?}");
    let (actor, section, target_type, target, before, after) = &audit[0];
    assert_eq!(*actor, Some(id));
    assert_eq!(
        (section.as_str(), target_type.as_str()),
        ("account", "user")
    );
    assert_eq!(*target, id.to_string());
    assert_eq!(
        (before, after),
        (&Value::Null, &json!({ "closedSessions": 1 }))
    );

    // A closed one is no longer there to close.
    let again = as_person(
        &fx,
        &here,
        Method::DELETE,
        &format!("{SESSIONS}/{}", sid(&there)),
        None,
    )
    .await;
    assert_eq!(again.status, 404);

    // Closing the current one is a logout.
    let out = as_person(
        &fx,
        &here,
        Method::DELETE,
        &format!("{SESSIONS}/{}", sid(&here)),
        None,
    )
    .await;
    assert_eq!(out.status, 204, "{}", out.body);
    assert_eq!(out.cookies.len(), 2, "{:?}", out.cookies);
    assert!(out.cookies.iter().all(|c| c.contains("Max-Age=0")));
    assert_eq!(fx.me(&here.access).await, 401);
    assert_eq!(fx.refresh_status(&here.refresh).await, 401);
    done(fx).await;
    done(other_tenant).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn closing_the_others_keeps_the_current_one_and_needs_to_know_which_it_is() {
    let fx = Fx::new().await;
    let (id, email) = fx.insert_user().await;
    let here = login_from(&fx, id, &email, CHROME_WINDOWS).await;
    let second = login_from(&fx, id, &email, SAFARI_IPHONE).await;
    let third = login_from(&fx, id, &email, CHROME_WINDOWS).await;
    let stranger = fx.plain().await;

    for cookie in [None, Some(stranger.refresh.as_str()), Some("nonsense")] {
        let res = send(
            Method::POST,
            &fx.host,
            CLOSE_OTHERS,
            With {
                bearer: Some(&here.access),
                refresh_cookie: cookie,
                ..With::default()
            },
        )
        .await;
        assert_eq!(res.status, 409, "{}", res.body);
        assert_eq!(res.body["code"], "CONFLICT");
        assert_eq!(
            res.body["detail"],
            "No pudimos reconocer esta sesión. Volvé a ingresar para cerrar las demás."
        );
    }
    assert_eq!(sessions(&fx, &here).await.len(), 3, "nothing was closed");
    assert!(fx.audit("sessions_close_others").await.is_empty());

    let res = as_person(&fx, &here, Method::POST, CLOSE_OTHERS, None).await;
    assert_eq!((res.status, &res.body), (200, &json!({ "closed": 2 })));
    for gone in [&second, &third] {
        assert_eq!(fx.me(&gone.access).await, 401);
        assert_eq!(fx.refresh_status(&gone.refresh).await, 401);
    }
    assert_eq!(fx.me(&here.access).await, 200);
    assert_eq!(fx.me(&stranger.access).await, 200);
    assert_eq!(sessions(&fx, &here).await.len(), 1);
    let audit = fx.audit("sessions_close_others").await;
    assert_eq!(audit.len(), 1);
    assert_eq!(audit[0].5, json!({ "closedSessions": 2 }));
    assert_eq!(fx.refresh_status(&here.refresh).await, 200);
    done(fx).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn every_way_of_ending_a_session_marks_it_and_kills_its_access_token_at_once() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    // Two sessions of a fresh person.
    let pair = || async {
        let (id, email) = fx.insert_user().await;
        (
            login_from(&fx, id, &email, CHROME_WINDOWS).await,
            login_from(&fx, id, &email, SAFARI_IPHONE).await,
        )
    };
    let dead = |p: &Person| {
        let (family, access) = (sid(p), p.access.clone());
        let fx = &fx;
        async move {
            assert_eq!(fx.me(&access).await, 401);
            assert!(row(fx, family).await.0, "ended_at is set");
        }
    };
    let alive = |p: &Person| {
        let (family, access) = (sid(p), p.access.clone());
        let fx = &fx;
        async move {
            assert_eq!(fx.me(&access).await, 200);
            assert!(!row(fx, family).await.0);
        }
    };

    // Logout.
    let (one, two) = pair().await;
    let body = json!({ "refreshToken": one.refresh });
    call(
        Method::POST,
        &fx.host,
        "/api/v1/auth/logout",
        None,
        Some(body),
    )
    .await
    .assert_status(200);
    dead(&one).await;
    alive(&two).await;

    // Logout-all: the caller's own access token lives on, as before.
    let (one, two) = pair().await;
    fx.post(&one.access, "/api/v1/auth/logout-all")
        .await
        .assert_status(200);
    dead(&two).await;
    assert_eq!(fx.me(&one.access).await, 200);
    // Its revoked refresh token is not a stolen one: asking with it again ends nothing more.
    assert_eq!(fx.refresh_status(&one.refresh).await, 401);
    assert_eq!(fx.me(&one.access).await, 200);

    // Password change: the session that made it stays.
    let (one, two) = pair().await;
    let body = json!({ "currentPassword": env("CONTRACT_PASSWORD"), "newPassword": NEW_PASSWORD });
    let res = as_person(&fx, &one, Method::POST, "/api/v1/auth/password", Some(body)).await;
    assert_eq!(res.status, 200, "{}", res.body);
    alive(&one).await;
    dead(&two).await;

    // Reuse of a rotated refresh token ends the family it belongs to.
    let (one, two) = pair().await;
    let rotated = send(
        Method::POST,
        &fx.host,
        "/api/v1/auth/refresh",
        With {
            json: Some(json!({ "refreshToken": one.refresh })),
            ..With::default()
        },
    )
    .await;
    assert_eq!(rotated.status, 200);
    let next = rotated.body["accessToken"].as_str().unwrap().to_string();
    assert_eq!(fx.me(&next).await, 200);
    assert_eq!(fx.refresh_status(&one.refresh).await, 401);
    assert_eq!(fx.me(&next).await, 401);
    dead(&one).await;
    alive(&two).await;

    // The administrator closes the sessions, then deactivates.
    let (one, two) = pair().await;
    fx.post(&a.access, &revoke(one.id)).await.assert_status(200);
    dead(&one).await;
    dead(&two).await;
    let (one, two) = pair().await;
    fx.post(&a.access, &deactivate(one.id))
        .await
        .assert_status(200);
    dead(&one).await;
    dead(&two).await;

    // Password reset through the recovery link.
    let (one, two) = pair().await;
    fx.post(
        &a.access,
        &format!("/api/v1/admin/users/{}/password-link", one.id),
    )
    .await
    .assert_status(202);
    super::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), &fx.host, &one.email, NEW_PASSWORD)
        .await;
    dead(&one).await;
    dead(&two).await;

    done(fx).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_view_and_a_temporary_password_cannot_use_the_own_account_routes() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let t = fx.plain().await;
    let view = view_of(&fx, &a, t.id).await;
    let temp = fx.plain().await;
    sqlx::query("UPDATE users SET must_change_password = TRUE WHERE id = $1")
        .bind(temp.id)
        .execute(&fx.pool)
        .await
        .unwrap();

    for (method, path, body) in own_routes(sid(&t)) {
        for (who, token, code) in [
            ("view", view.as_str(), "FORBIDDEN"),
            (
                "temporary password",
                temp.access.as_str(),
                "PASSWORD_CHANGE_REQUIRED",
            ),
        ] {
            let res = send(
                method.clone(),
                &fx.host,
                &path,
                With {
                    bearer: Some(token),
                    refresh_cookie: Some(&t.refresh),
                    json: body.clone(),
                    ..With::default()
                },
            )
            .await;
            assert_eq!(res.status, 403, "{who} {method} {path}: {}", res.body);
            assert_eq!(res.body["code"], code, "{who} {method} {path}");
        }
    }
    assert_eq!(fx.me(&t.access).await, 200);
    assert!(mails_to("x@example.test").is_empty());
    assert_eq!(
        count(
            &fx,
            "SELECT count(*) FROM password_tokens WHERE tenant_id = $1 AND user_id = $2",
            t.id
        )
        .await,
        0
    );
    done(fx).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn administrators_see_the_last_sign_in_and_a_view_is_neither_one_nor_a_session() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;
    let (never, _) = fx.insert_user().await;
    let t = fx.plain().await;
    let last = |id: Uuid| {
        let (fx, a) = (&fx, &a);
        async move {
            let res = call(
                Method::GET,
                &fx.host,
                "/api/v1/users",
                Some(&a.access),
                None,
            )
            .await;
            res.assert_status(200);
            let users = res.body["users"].as_array().unwrap();
            let user = users.iter().find(|u| u["id"] == id.to_string()).unwrap();
            assert!(
                user.as_object().unwrap().contains_key("lastLoginAt"),
                "{user}"
            );
            user["lastLoginAt"].clone()
        }
    };
    assert_eq!(last(never).await, Value::Null);
    assert!(last(t.id).await.as_str().unwrap().contains('T'));

    sqlx::query("UPDATE users SET last_login_at = '2026-01-02T03:04:05Z' WHERE id = $1")
        .bind(t.id)
        .execute(&fx.pool)
        .await
        .unwrap();
    let stored = last(t.id).await;
    assert!(
        stored.as_str().unwrap().starts_with("2026-01-02T03:04:05"),
        "{stored}"
    );

    let sessions_sql = "SELECT count(*) FROM user_sessions WHERE tenant_id = $1 AND user_id = $2";
    let view = view_of(&fx, &a, t.id).await;
    assert_eq!(fx.me(&view).await, 200);
    assert_eq!(claim(&view, "sid"), Value::Null);
    assert_eq!(last(t.id).await, stored);
    assert_eq!(count(&fx, sessions_sql, t.id).await, 1);
    // A renewal is not a sign-in either.
    assert_eq!(fx.refresh_status(&t.refresh).await, 200);
    assert_eq!(last(t.id).await, stored);
    // A new sign-in moves it.
    let again = fx.session(t.id, t.email.clone()).await;
    assert_ne!(last(again.id).await, stored);
    done(fx).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn the_daily_job_purges_the_sessions_nobody_has_used_in_90_days() {
    let fx = Fx::new().await;
    let (id, email) = fx.insert_user().await;
    let old = login_from(&fx, id, &email, CHROME_WINDOWS).await;
    let recent = login_from(&fx, id, &email, SAFARI_IPHONE).await;
    for (p, days) in [(&old, 91), (&recent, 89)] {
        sqlx::query("UPDATE user_sessions SET last_seen_at = now() - make_interval(days => $2) WHERE family_id = $1")
            .bind(sid(p))
            .bind(days)
            .execute(&fx.pool)
            .await
            .unwrap();
    }
    sqlx::query("UPDATE users SET last_login_at = '2026-01-02T03:04:05Z' WHERE id = $1")
        .bind(id)
        .execute(&fx.pool)
        .await
        .unwrap();
    let job = Uuid::now_v7();
    sqlx::query("INSERT INTO jobs (id, tenant_id, queue, payload) VALUES ($1, $2, 'user-sessions-retention', '{}')")
        .bind(job)
        .bind(fx.tid)
        .execute(&fx.pool)
        .await
        .unwrap();
    // The server's own runner does the work; `done` is a final state, not a passing one.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    loop {
        let state: String = sqlx::query_scalar("SELECT state FROM jobs WHERE id = $1")
            .bind(job)
            .fetch_one(&fx.pool)
            .await
            .unwrap();
        if state == "done" {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "job still {state}");
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let left: Vec<Uuid> =
        sqlx::query_scalar("SELECT family_id FROM user_sessions WHERE tenant_id = $1")
            .bind(fx.tid)
            .fetch_all(&fx.pool)
            .await
            .unwrap();
    assert_eq!(left, [sid(&recent)]);
    let kept: bool = sqlx::query_scalar(
        "SELECT last_login_at = '2026-01-02T03:04:05Z' FROM users WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&fx.pool)
    .await
    .unwrap();
    assert!(kept, "the date of the last sign-in is not purged");
    done(fx).await;
}

// --- own email (S14) ------------------------------------------------------------------------------

fn address(prefix: &str) -> String {
    format!("{}@example.test", key(prefix))
}

async fn ask(fx: &Fx, p: &Person, new_email: &str) -> Http {
    let body = json!({ "newEmail": new_email, "password": env("CONTRACT_PASSWORD") });
    as_person(fx, p, Method::POST, EMAIL, Some(body)).await
}

async fn pending(fx: &Fx, p: &Person) -> Value {
    let res = as_person(fx, p, Method::GET, EMAIL, None).await;
    assert_eq!(res.status, 200, "{}", res.body);
    res.body
}

async fn link_status(fx: &Fx, token: &str) -> (u16, Value) {
    let path = format!("/api/v1/auth/email-change/token/{token}");
    let res = call(Method::GET, &fx.host, &path, None, None).await;
    (res.status.as_u16(), res.body["code"].clone())
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_person_asks_for_a_new_email_with_their_password_and_confirms_it_from_the_link() {
    let fx = Fx::new().await;
    let u = fx.plain().await;
    let other = fx.plain().await;
    assert_eq!(pending(&fx, &u).await, Value::Null);

    let new_email = address("own");
    let res = ask(&fx, &u, &new_email).await;
    assert_eq!(res.status, 202, "{}", res.body);
    assert_eq!(res.body["newEmail"], new_email);
    let expires: chrono::DateTime<chrono::Utc> =
        res.body["expiresAt"].as_str().unwrap().parse().unwrap();
    let ahead = (expires - chrono::Utc::now()).num_minutes();
    assert!((23 * 60..=24 * 60).contains(&ahead), "{ahead}");
    let stored = pending(&fx, &u).await;
    assert_eq!(stored["newEmail"], new_email);
    assert_eq!(stored.as_object().unwrap().len(), 2, "{stored}");
    assert_eq!(pending(&fx, &other).await, Value::Null);

    let link = wait_for_mails(&new_email, 1).await;
    wait_for_mails(&u.email, 1).await;
    let audit = fx.audit("user_email_change_request").await;
    assert_eq!(audit.len(), 1);
    assert_eq!(audit[0].0, Some(u.id));
    assert_eq!(audit[0].5, json!({ "pendingEmail": new_email }));

    let body = json!({ "token": token_of(&link[0]) });
    call(
        Method::POST,
        &fx.host,
        "/api/v1/auth/email-change/confirm",
        None,
        Some(body),
    )
    .await
    .assert_status(204);
    assert_eq!(fx.me(&u.access).await, 401);
    assert!(row(&fx, sid(&u)).await.0, "confirming ends every session");
    let now_email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
        .bind(u.id)
        .fetch_one(&fx.pool)
        .await
        .unwrap();
    assert_eq!(now_email, new_email);
    done(fx).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn the_refusals_of_an_own_email_change_store_and_send_nothing() {
    let fx = Fx::new().await;
    let other_tenant = Fx::new().await;
    let u = fx.plain().await;
    let taken = fx.plain().await;
    let elsewhere = other_tenant.plain().await;
    let new_email = address("own");

    let body = json!({ "newEmail": new_email, "password": "not the password" });
    let wrong = as_person(&fx, &u, Method::POST, EMAIL, Some(body.clone())).await;
    assert_eq!(wrong.status, 401, "{}", wrong.body);
    assert_eq!(wrong.body["code"], "UNAUTHORIZED");
    assert_eq!(wrong.body["detail"], "Invalid credentials");

    let same = ask(&fx, &u, &u.email).await;
    assert_eq!(same.status, 400, "{}", same.body);
    assert_eq!(same.body["errors"][0]["pointer"], "/newEmail");
    assert_eq!(
        same.body["errors"][0]["detail"],
        "El email tiene que ser distinto del actual"
    );
    let used = ask(&fx, &u, &taken.email).await;
    assert_eq!(used.status, 409, "{}", used.body);
    assert_eq!(used.body["code"], "EMAIL_IN_USE");
    assert_eq!(
        used.body["detail"],
        "Ese correo ya lo usa otra persona de la organización"
    );
    for body in [
        json!({}),
        json!({ "newEmail": "no-at-sign", "password": env("CONTRACT_PASSWORD") }),
        json!({ "newEmail": new_email, "password": "" }),
    ] {
        let res = as_person(&fx, &u, Method::POST, EMAIL, Some(body.clone())).await;
        assert_eq!(res.status, 400, "{body}: {}", res.body);
    }

    // A server without mail: nothing stays.
    let limits = env("LIMITS_BASE_URL");
    let unsent = send(
        Method::POST,
        &fx.host,
        EMAIL,
        With {
            base: Some(&limits),
            ip: Some("203.0.113.60"),
            bearer: Some(&u.access),
            json: Some(json!({ "newEmail": new_email, "password": env("CONTRACT_PASSWORD") })),
            ..With::default()
        },
    )
    .await;
    assert_eq!(unsent.status, 503, "{}", unsent.body);
    assert_eq!(unsent.body["code"], "EMAIL_NOT_SENT");

    assert_eq!(pending(&fx, &u).await, Value::Null);
    assert!(mails_to(&new_email).is_empty());
    assert!(fx.audit("user_email_change_request").await.is_empty());

    // Another tenant's address is free here.
    let free = ask(&fx, &u, &elsewhere.email).await;
    assert_eq!(free.status, 202, "{}", free.body);

    // Wrong passwords spend the same budget as changing the password (5 on the limits server).
    let guesser = fx.plain().await;
    let guess = |path: &'static str, body: Value| {
        let (host, token, limits) = (fx.host.clone(), guesser.access.clone(), limits.clone());
        async move {
            send(
                Method::POST,
                &host,
                path,
                With {
                    base: Some(&limits),
                    ip: Some("203.0.113.61"),
                    bearer: Some(&token),
                    json: Some(body),
                    ..With::default()
                },
            )
            .await
            .status
        }
    };
    for _ in 0..5 {
        assert_eq!(guess(EMAIL, body.clone()).await, 401);
    }
    assert_eq!(guess(EMAIL, body).await, 429);
    let change =
        json!({ "currentPassword": env("CONTRACT_PASSWORD"), "newPassword": NEW_PASSWORD });
    assert_eq!(guess("/api/v1/auth/password", change).await, 429);
    done(fx).await;
    done(other_tenant).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_pending_change_can_be_sent_again_cancelled_or_left_to_expire() {
    let fx = Fx::new().await;
    let u = fx.plain().await;
    let resend = || as_person(&fx, &u, Method::POST, RESEND, None);
    let none = resend().await;
    assert_eq!(none.status, 404, "{}", none.body);
    assert_eq!(none.body["detail"], "No hay un cambio de correo pendiente");

    let new_email = address("own");
    assert_eq!(ask(&fx, &u, &new_email).await.status, 202);
    let first = token_of(&wait_for_mails(&new_email, 1).await[0]);
    let again = resend().await;
    assert_eq!(again.status, 202, "{}", again.body);
    assert_eq!(again.body["newEmail"], new_email);
    let second = token_of(&wait_for_mails(&new_email, 2).await[1]);
    assert_ne!(first, second);
    assert_eq!(link_status(&fx, &first).await, (410, json!("LINK_INVALID")));
    assert_eq!(link_status(&fx, &second).await.0, 200);

    // Cancel: the link dies and the audit says who did it; a second cancel writes nothing.
    for _ in 0..2 {
        let res = as_person(&fx, &u, Method::DELETE, EMAIL, None).await;
        assert_eq!(res.status, 204, "{}", res.body);
    }
    assert_eq!(pending(&fx, &u).await, Value::Null);
    assert_eq!(
        link_status(&fx, &second).await,
        (410, json!("LINK_INVALID"))
    );
    let audit = fx.audit("user_email_change_cancel").await;
    assert_eq!(audit.len(), 1, "{audit:?}");
    assert_eq!(audit[0].0, Some(u.id));
    assert_eq!(audit[0].4, json!({ "pendingEmail": new_email }));
    assert_eq!(resend().await.status, 404);

    // Expired is not pending.
    assert_eq!(ask(&fx, &u, &new_email).await.status, 202);
    sqlx::query("UPDATE password_tokens SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE tenant_id = $1 AND used_at IS NULL")
        .bind(fx.tid)
        .execute(&fx.pool)
        .await
        .unwrap();
    assert_eq!(pending(&fx, &u).await, Value::Null);
    assert_eq!(resend().await.status, 404);

    // Five links an hour per person: three used above (ask, resend, ask).
    assert_eq!(ask(&fx, &u, &new_email).await.status, 202);
    assert_eq!(resend().await.status, 202);
    let limited = resend().await;
    assert_eq!(limited.status, 429, "{}", limited.body);
    assert_eq!(limited.body["code"], "RATE_LIMITED");
    assert_eq!(
        limited.body["detail"],
        "Pediste demasiados enlaces seguidos. Probá de nuevo más tarde."
    );
    assert_eq!(ask(&fx, &u, &new_email).await.status, 429);
    wait_for_mails(&new_email, 5).await;
    assert_eq!(mails_to(&new_email).len(), 5);
    done(fx).await;
}

// --- what ends a pending change, concurrency and the mail texts -----------------------------------

async fn change_password(fx: &Fx, p: &Person) {
    let body = json!({ "currentPassword": env("CONTRACT_PASSWORD"), "newPassword": NEW_PASSWORD });
    let res = as_person(fx, p, Method::POST, "/api/v1/auth/password", Some(body)).await;
    assert_eq!(res.status, 200, "{}", res.body);
}

/// Asks for a new address and returns the token mailed to it.
async fn ask_link(fx: &Fx, p: &Person) -> String {
    let new_email = address("own");
    let res = ask(fx, p, &new_email).await;
    assert_eq!(res.status, 202, "{}", res.body);
    token_of(&wait_for_mails(&new_email, 1).await[0])
}

async fn assert_retired(fx: &Fx, token: &str) {
    assert_eq!(link_status(fx, token).await, (410, json!("LINK_INVALID")));
    let body = json!({ "token": token });
    let res = call(
        Method::POST,
        &fx.host,
        "/api/v1/auth/email-change/confirm",
        None,
        Some(body),
    )
    .await;
    res.assert_problem(410, "LINK_INVALID");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn changing_the_password_retires_a_pending_email_change() {
    let fx = Fx::new().await;
    let u = fx.plain().await;
    let token = ask_link(&fx, &u).await;
    // Closing one's other sessions while waiting is not a sign of anything.
    let other = fx.session(u.id, u.email.clone()).await;
    let closed = as_person(&fx, &u, Method::POST, CLOSE_OTHERS, None).await;
    assert_eq!(closed.status, 200, "{}", closed.body);
    assert_eq!(fx.me(&other.access).await, 401);
    assert_eq!(link_status(&fx, &token).await.0, 200);

    change_password(&fx, &u).await;
    assert_eq!(pending(&fx, &u).await, Value::Null);
    assert_retired(&fx, &token).await;
    done(fx).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_reset_link_and_what_an_administrator_closes_retire_a_pending_email_change() {
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;

    // Password recovery link.
    let u = fx.plain().await;
    let token = ask_link(&fx, &u).await;
    fx.post(
        &a.access,
        &format!("/api/v1/admin/users/{}/password-link", u.id),
    )
    .await
    .assert_status(202);
    super::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), &fx.host, &u.email, NEW_PASSWORD)
        .await;
    assert_retired(&fx, &token).await;

    // The administrator closes the sessions.
    let u = fx.plain().await;
    let token = ask_link(&fx, &u).await;
    fx.post(&a.access, &revoke(u.id)).await.assert_status(200);
    assert_retired(&fx, &token).await;

    // Deactivated and back.
    let u = fx.plain().await;
    let token = ask_link(&fx, &u).await;
    for path in [deactivate(u.id), reactivate(u.id)] {
        fx.post(&a.access, &path).await.assert_status(200);
    }
    assert_retired(&fx, &token).await;
    let again = fx.session(u.id, u.email.clone()).await;
    assert_eq!(pending(&fx, &again).await, Value::Null);
    done(fx).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn a_request_whose_password_changed_while_it_waited_stores_no_link() {
    let fx = Fx::new().await;
    let u = fx.plain().await;
    let new_email = address("own");
    // Holding the person's row makes the request wait after it has checked the password.
    let mut tx = fx.pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM users WHERE id = $1 FOR UPDATE")
        .bind(u.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    let change = async {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        loop {
            let waiting: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() \
                   AND wait_event_type = 'Lock' AND query LIKE '%users%FOR UPDATE%'",
            )
            .fetch_one(&fx.pool)
            .await
            .unwrap();
            if waiting > 0 {
                break;
            }
            assert!(std::time::Instant::now() < deadline, "nothing waited");
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        sqlx::query("UPDATE users SET password_hash = password_hash || ' ' WHERE id = $1")
            .bind(u.id)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    };
    let (res, ()) = tokio::join!(ask(&fx, &u, &new_email), change);
    assert_eq!(res.status, 401, "{}", res.body);
    assert_eq!(pending(&fx, &u).await, Value::Null);
    assert!(mails_to(&new_email).is_empty());
    done(fx).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn two_sessions_closing_the_others_at_once_leave_one_open() {
    let fx = Fx::new().await;
    let (id, email) = fx.insert_user().await;
    for round in 0..3 {
        let one = fx.session(id, email.clone()).await;
        let two = fx.session(id, email.clone()).await;
        let (a, b) = tokio::join!(
            as_person(&fx, &one, Method::POST, CLOSE_OTHERS, None),
            as_person(&fx, &two, Method::POST, CLOSE_OTHERS, None),
        );
        let open = [fx.me(&one.access).await, fx.me(&two.access).await];
        assert_eq!(
            open.iter().filter(|s| **s == 200).count(),
            1,
            "round {round}: {open:?}, answers {} {}",
            a.status,
            b.status
        );
    }
    done(fx).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn the_mails_say_whether_the_person_or_an_administrator_asked() {
    const ADMIN_LINK: &str = "pidió actualizar el correo de tu cuenta en Vantegrate";
    const OWN_WARNING: &str =
        "Si no fuiste vos, cambiá tu contraseña ahora: eso también cancela el cambio.";
    let fx = Fx::new().await;
    let a = fx.admin("NULL").await;

    let u = fx.plain().await;
    let new_email = address("own");
    assert_eq!(ask(&fx, &u, &new_email).await.status, 202);
    let link = wait_for_mails(&new_email, 1).await.remove(0);
    let notice = wait_for_mails(&u.email, 1).await.remove(0);
    for body in [&link.text, &link.html] {
        assert!(body.contains("Pediste desde tu cuenta"), "{body}");
        assert!(!body.contains("equipo administrador"), "{body}");
    }
    for body in [&notice.text, &notice.html] {
        assert!(body.contains("desde tu cuenta"), "{body}");
        assert!(body.contains(OWN_WARNING), "{body}");
        assert!(body.contains("avisale al equipo administrador"), "{body}");
        assert!(body.contains(&new_email), "{body}");
        assert!(!body.contains("administradora"), "{body}");
        assert!(
            !body.contains("token=") && !body.contains("127.0.0.1"),
            "{body}"
        );
    }

    let v = fx.plain().await;
    let new_email = address("adm");
    call(
        Method::POST,
        &fx.host,
        &format!("/api/v1/admin/users/{}/email", v.id),
        Some(&a.access),
        Some(json!({ "email": new_email })),
    )
    .await
    .assert_status(202);
    let link = wait_for_mails(&new_email, 1).await.remove(0);
    let notice = wait_for_mails(&v.email, 1).await.remove(0);
    for body in [&link.text, &link.html] {
        assert!(body.contains(ADMIN_LINK), "{body}");
        assert!(body.contains("El equipo administrador de"), "{body}");
        assert!(!body.contains("Pediste"), "{body}");
    }
    for body in [&notice.text, &notice.html] {
        assert!(body.contains("una persona administradora de"), "{body}");
        assert!(!body.contains(OWN_WARNING), "{body}");
    }
    done(fx).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and friends (run-rust.sh)"]
async fn the_first_renewal_of_a_session_of_the_previous_api_fills_a_missing_sign_in() {
    let fx = Fx::new().await;
    let u = fx.plain().await;
    // Signed in through the previous API: a token, no session row, no date.
    for sql in [
        "DELETE FROM user_sessions WHERE family_id = $1",
        "UPDATE refresh_tokens SET created_at = now() - interval '5 days' WHERE family_id = $1",
    ] {
        sqlx::query(sql)
            .bind(sid(&u))
            .execute(&fx.pool)
            .await
            .unwrap();
    }
    sqlx::query("UPDATE users SET last_login_at = NULL WHERE id = $1")
        .bind(u.id)
        .execute(&fx.pool)
        .await
        .unwrap();
    assert_eq!(fx.refresh_status(&u.refresh).await, 200);
    let at_start: Option<bool> = sqlx::query_scalar(
        "SELECT last_login_at = (SELECT min(created_at) FROM refresh_tokens WHERE family_id = $2) \
         FROM users WHERE id = $1",
    )
    .bind(u.id)
    .bind(sid(&u))
    .fetch_one(&fx.pool)
    .await
    .unwrap();
    assert_eq!(at_start, Some(true));
    done(fx).await;
}
