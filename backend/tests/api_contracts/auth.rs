//! Auth contract (T8 scope): login, me, refresh rotation, logout.
//! Login, me and logout run on Rust since T8a; refresh/logout-all/register arrive with T8b.
//!
//! Expectations come from braviktools-back `src/modules/auth/*` and
//! `tests/unit/auth/{cookie-session,refresh}.test.ts`.

use crate::adapter::{Adapter, Req, Response};
use reqwest::Method;
use serde_json::json;

const SESSION: &str = "vantegrate_session";
const REFRESH: &str = "vantegrate_refresh";

async fn login(a: &Adapter) -> Response {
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
    assert_eq!(res.body["expiresIn"], 900);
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
    assert_eq!(session.max_age(), Some(900));
    assert_eq!(refresh_cookie.decoded(), refresh);
    assert!(
        refresh_cookie.max_age().is_some_and(|m| m > 900),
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
    assert_eq!(res.body["expiresIn"], 900);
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
    assert_eq!(session.max_age(), Some(900));
    assert_eq!(refresh_cookie.decoded(), new_refresh);

    // The new session authenticates.
    let me = me_with_session(&a, new_access).await;
    assert_eq!(me.status, 200, "body: {}", me.body);
    a.assert_me_user(&me.body["user"]);

    // Reusing the rotated-out token is rejected...
    let reuse = refresh_with_cookie(&a, &old_refresh).await;
    a.assert_error(&reuse, 401, "UNAUTHORIZED");
    assert!(reuse.set_cookies.is_empty(), "no cookies on failed refresh");

    // NOT asserted: family revocation on reuse. The TS service revokes the family
    // inside the transaction that then throws, so the revocation rolls back and the
    // rotated-in token keeps working (TS bug; see backend/tests/README.md). Rust
    // should revoke the family (ADR-0001: rotation by family); pin it in a Rust-only
    // test once T8 lands.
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
