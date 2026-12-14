//! Auth contract (T8 scope): login, me, refresh rotation, logout, logout-all, register.
//!
//! The tests that change server state for a whole user (logout-all) or that need to be a
//! different user (register's 403) create their own user through `register`, so they never
//! interfere with the other tests, which share the seeded contract user and run in parallel.
//!
//! Expectations come from braviktools-back `src/modules/auth/*` and
//! `tests/unit/auth/{cookie-session,refresh}.test.ts`.

use crate::adapter::{Adapter, Req, Response};
use reqwest::Method;
use serde_json::json;
use vantegrate_core_auth::ACCESS_TTL_SECS;

const SESSION: &str = "vantegrate_session";
const REFRESH: &str = "vantegrate_refresh";

pub(crate) async fn login(a: &Adapter) -> Response {
    let res = a
        .send(
            Method::POST,
            "/api/auth/login",
            Req {
                json: Some(a.login_body(a.password())),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(res.status, 200, "login failed: {}", res.body);
    res
}

async fn refresh_with_cookie(a: &Adapter, token: &str) -> Response {
    a.send(
        Method::POST,
        "/api/auth/refresh",
        Req {
            cookies: vec![(REFRESH, token)],
            ..Req::default()
        },
    )
    .await
}

async fn me_with_session(a: &Adapter, jwt: &str) -> Response {
    a.send(
        Method::GET,
        "/api/auth/me",
        Req {
            cookies: vec![(SESSION, jwt)],
            ..Req::default()
        },
    )
    .await
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn login_success_returns_tokens_and_sets_both_cookies() {
    let a = Adapter::from_env();
    let res = login(&a).await;

    let access = res.body["accessToken"].as_str().expect("accessToken");
    let refresh = res.body["refreshToken"].as_str().expect("refreshToken");
    assert_eq!(
        res.body["token"], access,
        "legacy token alias mirrors accessToken"
    );
    assert_eq!(res.body["expiresIn"], ACCESS_TTL_SECS);
    assert_eq!(access.split('.').count(), 3, "access token is a JWT");
    assert!(
        !refresh.contains('.') && refresh.len() > 40,
        "refresh token is opaque"
    );
    a.assert_id(&a.jwt_subject(access));

    let session = res.cookie(SESSION).expect("vantegrate_session cookie");
    let refresh_cookie = res.cookie(REFRESH).expect("vantegrate_refresh cookie");
    session.assert_auth_flags();
    refresh_cookie.assert_auth_flags();
    assert_eq!(session.decoded(), access);
    assert_eq!(session.max_age(), Some(ACCESS_TTL_SECS as _));
    assert_eq!(refresh_cookie.decoded(), refresh);
    assert!(
        refresh_cookie
            .max_age()
            .is_some_and(|m| m > ACCESS_TTL_SECS as _),
        "refresh Max-Age > access: {refresh_cookie:?}"
    );
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn login_wrong_password_is_401_unauthorized_without_cookies() {
    let a = Adapter::from_env();
    let res = a
        .send(
            Method::POST,
            "/api/auth/login",
            Req {
                json: Some(a.login_body("definitely-not-the-password")),
                ..Req::default()
            },
        )
        .await;
    a.assert_error(&res, 401, "UNAUTHORIZED");
    assert!(
        res.set_cookies.is_empty(),
        "no cookies on failed login: {:?}",
        res.set_cookies
    );
    assert!(res.body.get("accessToken").is_none() && res.body.get("refreshToken").is_none());
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn login_unknown_user_is_indistinguishable_from_wrong_password() {
    let a = Adapter::from_env();
    let mut body = a.login_body("whatever");
    let key = if body.get("email").is_some() {
        "email"
    } else {
        "username"
    };
    body[key] = json!("nobody-by-this-name@example.invalid");
    let res = a
        .send(
            Method::POST,
            "/api/auth/login",
            Req {
                json: Some(body),
                ..Req::default()
            },
        )
        .await;
    a.assert_error(&res, 401, "UNAUTHORIZED");
    assert!(res.set_cookies.is_empty());
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn login_missing_password_is_400_validation_error() {
    let a = Adapter::from_env();
    let mut body = a.login_body("x");
    body.as_object_mut().expect("object").remove("password");
    let res = a
        .send(
            Method::POST,
            "/api/auth/login",
            Req {
                json: Some(body),
                ..Req::default()
            },
        )
        .await;
    a.assert_error(&res, 400, "VALIDATION_ERROR");
    assert!(res.set_cookies.is_empty());
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn me_with_session_cookie_returns_user_and_permissions() {
    let a = Adapter::from_env();
    let login = login(&a).await;
    let jwt = login.body["accessToken"].as_str().expect("accessToken");

    let res = me_with_session(&a, jwt).await;
    assert_eq!(res.status, 200, "body: {}", res.body);
    a.assert_me_user(&res.body["user"]);
    assert!(res.set_cookies.is_empty(), "/me must not touch cookies");
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn me_with_bearer_token_returns_same_user() {
    let a = Adapter::from_env();
    let login = login(&a).await;
    let jwt = login.body["accessToken"].as_str().expect("accessToken");
    let res = a
        .send(
            Method::GET,
            "/api/auth/me",
            Req {
                bearer: Some(jwt),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(res.status, 200, "body: {}", res.body);
    a.assert_me_user(&res.body["user"]);
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn me_without_session_is_401_unauthorized() {
    let a = Adapter::from_env();
    let res = a.get("/api/auth/me").await;
    a.assert_error(&res, 401, "UNAUTHORIZED");
    assert!(res.body.get("user").is_none());
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn me_with_invalid_session_or_bearer_is_401_unauthorized() {
    let a = Adapter::from_env();
    let res = me_with_session(&a, "not.a.jwt").await;
    a.assert_error(&res, 401, "UNAUTHORIZED");
    let res = a
        .send(
            Method::GET,
            "/api/auth/me",
            Req {
                bearer: Some("not.a.jwt"),
                ..Req::default()
            },
        )
        .await;
    a.assert_error(&res, 401, "UNAUTHORIZED");
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn refresh_rotates_tokens_and_reuse_of_old_token_fails() {
    let a = Adapter::from_env();
    let first = login(&a).await;
    let old_refresh = first.body["refreshToken"]
        .as_str()
        .expect("refreshToken")
        .to_string();

    // Rotation driven only by the refresh cookie (no body).
    let res = refresh_with_cookie(&a, &old_refresh).await;
    assert_eq!(res.status, 200, "body: {}", res.body);
    let new_access = res.body["accessToken"].as_str().expect("accessToken");
    let new_refresh = res.body["refreshToken"].as_str().expect("refreshToken");
    assert_ne!(new_refresh, old_refresh, "refresh token is rotated");
    assert_eq!(res.body["expiresIn"], ACCESS_TTL_SECS);
    assert!(
        res.body.get("token").is_none(),
        "refresh has no legacy token alias"
    );

    // Both cookies are re-emitted with the rotated values.
    let session = res.cookie(SESSION).expect("session cookie");
    let refresh_cookie = res.cookie(REFRESH).expect("refresh cookie");
    session.assert_auth_flags();
    refresh_cookie.assert_auth_flags();
    assert_eq!(session.decoded(), new_access);
    assert_eq!(session.max_age(), Some(ACCESS_TTL_SECS as _));
    assert_eq!(refresh_cookie.decoded(), new_refresh);

    // The new session authenticates.
    let me = me_with_session(&a, new_access).await;
    assert_eq!(me.status, 200, "body: {}", me.body);
    a.assert_me_user(&me.body["user"]);

    // Reusing the rotated-out token is rejected...
    let reuse = refresh_with_cookie(&a, &old_refresh).await;
    a.assert_error(&reuse, 401, "UNAUTHORIZED");
    assert!(reuse.set_cookies.is_empty(), "no cookies on failed refresh");

    // NOT asserted here: family revocation on reuse. The TS service revokes the family
    // inside the transaction that then throws, so the revocation rolls back and the
    // rotated-in token keeps working (TS bug, ADR-0001 D10). The Rust-only `auth_rust`
    // tests assert that the newest token is rejected after a reuse.
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn refresh_accepts_token_in_body_when_no_cookie_is_sent() {
    let a = Adapter::from_env();
    let first = login(&a).await;
    let old = first.body["refreshToken"].as_str().expect("refreshToken");
    let res = a
        .send(
            Method::POST,
            "/api/auth/refresh",
            Req {
                json: Some(json!({ "refreshToken": old })),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(res.status, 200, "body: {}", res.body);
    assert_ne!(res.body["refreshToken"], old);
    assert!(res.body["accessToken"].is_string());
    assert!(res.cookie(SESSION).is_some() && res.cookie(REFRESH).is_some());
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn refresh_with_unknown_token_is_401_and_without_token_is_400() {
    let a = Adapter::from_env();
    let res = refresh_with_cookie(&a, "unknown-refresh-token-that-was-never-issued").await;
    a.assert_error(&res, 401, "UNAUTHORIZED");
    assert!(res.set_cookies.is_empty());

    let res = a
        .send(Method::POST, "/api/auth/refresh", Req::default())
        .await;
    a.assert_error(&res, 400, "VALIDATION_ERROR");
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn logout_revokes_refresh_token_and_clears_both_cookies() {
    let a = Adapter::from_env();
    let first = login(&a).await;
    let refresh = first.body["refreshToken"].as_str().expect("refreshToken");

    let res = a
        .send(
            Method::POST,
            "/api/auth/logout",
            Req {
                json: Some(json!({ "refreshToken": refresh })),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(res.status, 200, "body: {}", res.body);
    assert_eq!(res.body, json!({ "ok": true }));
    for name in [SESSION, REFRESH] {
        let c = res.cookie(name).unwrap_or_else(|| panic!("{name} cleared"));
        c.assert_auth_flags();
        assert_eq!(c.value, "", "{name} value is emptied");
        assert_eq!(c.max_age(), Some(0), "{name} expires immediately");
    }
}

// Split from the logout test above so that the logout contract does not depend on the
// refresh endpoint (T8b) when it runs against Rust.
#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn refresh_after_logout_is_rejected() {
    let a = Adapter::from_env();
    let first = login(&a).await;
    let refresh = first.body["refreshToken"].as_str().expect("refreshToken");
    let out = a
        .send(
            Method::POST,
            "/api/auth/logout",
            Req {
                json: Some(json!({ "refreshToken": refresh })),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(out.status, 200, "body: {}", out.body);

    let after = refresh_with_cookie(&a, refresh).await;
    a.assert_error(&after, 401, "UNAUTHORIZED");
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn logout_with_unknown_token_still_succeeds_and_without_token_is_400() {
    let a = Adapter::from_env();
    let res = a
        .send(
            Method::POST,
            "/api/auth/logout",
            Req {
                json: Some(json!({ "refreshToken": "never-issued-token" })),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(res.status, 200, "body: {}", res.body);
    assert_eq!(res.body, json!({ "ok": true }));
    assert!(res.cookie(SESSION).is_some_and(|c| c.max_age() == Some(0)));

    let res = a
        .send(
            Method::POST,
            "/api/auth/logout",
            Req {
                json: Some(json!({})),
                ..Req::default()
            },
        )
        .await;
    a.assert_error(&res, 400, "VALIDATION_ERROR");
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn refresh_cookie_wins_over_the_body_token() {
    let a = Adapter::from_env();
    let x = login(&a).await.body["refreshToken"]
        .as_str()
        .expect("refreshToken")
        .to_string();
    let y = login(&a).await.body["refreshToken"]
        .as_str()
        .expect("refreshToken")
        .to_string();

    // Cookie names X, body names Y: X is rotated, Y is left alone.
    let res = a
        .send(
            Method::POST,
            "/api/auth/refresh",
            Req {
                cookies: vec![(REFRESH, &x)],
                json: Some(json!({ "refreshToken": y })),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(res.status, 200, "body: {}", res.body);
    assert_ne!(res.body["refreshToken"], x);
    assert_ne!(res.body["refreshToken"], y);

    let again_x = refresh_with_cookie(&a, &x).await;
    a.assert_error(&again_x, 401, "UNAUTHORIZED");
    let body_y = a
        .send(
            Method::POST,
            "/api/auth/refresh",
            Req {
                json: Some(json!({ "refreshToken": y })),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(body_y.status, 200, "Y was untouched: {}", body_y.body);
}

/// Registers a fresh user through the contract admin and returns `(identifier, password)`.
pub(crate) async fn registered_user(a: &Adapter, prefix: &str) -> (String, String) {
    let admin = login(a).await;
    let token = admin.body["accessToken"].as_str().expect("accessToken");
    let identifier = a.unique_identifier(prefix);
    let password = "Fresh-User-Pass-1!";
    let res = a
        .send(
            Method::POST,
            "/api/auth/register",
            Req {
                json: Some(a.register_body(&identifier, password, "Fresh User")),
                bearer: Some(token),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(res.status, 201, "register failed: {}", res.body);
    a.activate(&identifier, password).await;
    (identifier, password.to_string())
}

pub(crate) async fn login_as_user(a: &Adapter, identifier: &str, password: &str) -> Response {
    let res = a
        .send(
            Method::POST,
            "/api/auth/login",
            Req {
                json: Some(a.login_body_for(identifier, password)),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(
        res.status, 200,
        "login of {identifier} failed: {}",
        res.body
    );
    res
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn logout_all_revokes_every_session_of_the_user_and_clears_cookies() {
    let a = Adapter::from_env();
    let (id, pw) = registered_user(&a, "logoutall").await;
    let first = login_as_user(&a, &id, &pw).await;
    let second = login_as_user(&a, &id, &pw).await;
    let (r1, r2) = (
        first.body["refreshToken"].as_str().expect("refreshToken"),
        second.body["refreshToken"].as_str().expect("refreshToken"),
    );
    let access = first.body["accessToken"].as_str().expect("accessToken");

    let res = a
        .send(
            Method::POST,
            "/api/auth/logout-all",
            Req {
                bearer: Some(access),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(res.status, 200, "body: {}", res.body);
    assert_eq!(
        res.body["revoked"], 2,
        "one live token per login: {}",
        res.body
    );
    for name in [SESSION, REFRESH] {
        let c = res.cookie(name).unwrap_or_else(|| panic!("{name} cleared"));
        c.assert_auth_flags();
        assert_eq!(c.value, "", "{name} value is emptied");
        assert_eq!(c.max_age(), Some(0), "{name} expires immediately");
    }
    for token in [r1, r2] {
        let after = refresh_with_cookie(&a, token).await;
        a.assert_error(&after, 401, "UNAUTHORIZED");
    }

    // Nothing is left to revoke the second time.
    let again = a
        .send(
            Method::POST,
            "/api/auth/logout-all",
            Req {
                bearer: Some(access),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(again.status, 200, "body: {}", again.body);
    assert_eq!(again.body["revoked"], 0);
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn logout_all_works_with_the_session_cookie_and_requires_authentication() {
    let a = Adapter::from_env();
    let (id, pw) = registered_user(&a, "logoutall-cookie").await;
    let session = login_as_user(&a, &id, &pw).await;
    let access = session.body["accessToken"].as_str().expect("accessToken");
    let res = a
        .send(
            Method::POST,
            "/api/auth/logout-all",
            Req {
                cookies: vec![(SESSION, access)],
                ..Req::default()
            },
        )
        .await;
    assert_eq!(res.status, 200, "body: {}", res.body);
    assert_eq!(res.body["revoked"], 1);

    let anonymous = a
        .send(Method::POST, "/api/auth/logout-all", Req::default())
        .await;
    a.assert_error(&anonymous, 401, "UNAUTHORIZED");
    assert!(anonymous.set_cookies.is_empty());
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn register_creates_a_user_who_can_log_in() {
    let a = Adapter::from_env();
    let admin = login(&a).await;
    let token = admin.body["accessToken"].as_str().expect("accessToken");
    let identifier = a.unique_identifier("newuser");
    let res = a
        .send(
            Method::POST,
            "/api/auth/register",
            Req {
                json: Some(a.register_body(&identifier, "Brand-New-Pass-1!", "New User")),
                bearer: Some(token),
                ..Req::default()
            },
        )
        .await;
    assert_eq!(res.status, 201, "body: {}", res.body);
    a.assert_registered(&res.body, &identifier, "New User");
    a.activate(&identifier, "Brand-New-Pass-1!").await;

    let session = login_as_user(&a, &identifier, "Brand-New-Pass-1!").await;
    let me = me_with_session(
        &a,
        session.body["accessToken"].as_str().expect("accessToken"),
    )
    .await;
    assert_eq!(me.status, 200, "body: {}", me.body);
    assert_eq!(me.body["user"]["displayName"], "New User");
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn register_requires_authentication_and_an_admin() {
    let a = Adapter::from_env();
    let identifier = a.unique_identifier("denied");
    let body = a.register_body(&identifier, "Whatever-Pass-1!", "Denied");

    let anonymous = a
        .send(
            Method::POST,
            "/api/auth/register",
            Req {
                json: Some(body.clone()),
                ..Req::default()
            },
        )
        .await;
    a.assert_error(&anonymous, 401, "UNAUTHORIZED");

    let (id, pw) = registered_user(&a, "plain").await;
    let plain = login_as_user(&a, &id, &pw).await;
    let token = plain.body["accessToken"].as_str().expect("accessToken");
    let forbidden = a
        .send(
            Method::POST,
            "/api/auth/register",
            Req {
                json: Some(body),
                bearer: Some(token),
                ..Req::default()
            },
        )
        .await;
    a.assert_error(&forbidden, 403, "FORBIDDEN");
    // The denied user was not created.
    let attempt = a
        .send(
            Method::POST,
            "/api/auth/login",
            Req {
                json: Some(a.login_body_for(&identifier, "Whatever-Pass-1!")),
                ..Req::default()
            },
        )
        .await;
    a.assert_error(&attempt, 401, "UNAUTHORIZED");
}

#[tokio::test]
#[ignore = "requires CONTRACT_BASE_URL"]
async fn register_rejects_duplicates_short_passwords_and_unknown_roles() {
    let a = Adapter::from_env();
    let admin = login(&a).await;
    let token = admin.body["accessToken"].as_str().expect("accessToken");
    let post = |body: serde_json::Value| {
        a.send(
            Method::POST,
            "/api/auth/register",
            Req {
                json: Some(body),
                bearer: Some(token),
                ..Req::default()
            },
        )
    };

    let identifier = a.unique_identifier("dup");
    let first = post(a.register_body(&identifier, "First-Pass-1!", "First")).await;
    assert_eq!(first.status, 201, "body: {}", first.body);
    a.activate(&identifier, "First-Pass-1!").await;
    let second = post(a.register_body(&identifier, "Second-Pass-1!", "Second")).await;
    a.assert_duplicate_identifier(&second);
    // The first registration is intact: its password still works, the second one's does not.
    login_as_user(&a, &identifier, "First-Pass-1!").await;

    let short = post(a.register_body_unacceptable_password(&a.unique_identifier("short"))).await;
    a.assert_error(&short, 400, "VALIDATION_ERROR");

    let unknown =
        post(a.register_body_unknown_role(&a.unique_identifier("norole"), "Role-Pass-1!")).await;
    a.assert_error(&unknown, 409, "UNKNOWN_ROLE");
}
