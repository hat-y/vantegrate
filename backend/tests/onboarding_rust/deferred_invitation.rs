//! Deferred invitation (login-as S1): `POST /admin/users` with `sendInvitation: false` creates the
//! user with no link and no mail; `password-link` then sends the invitation.

use super::*;

async fn create(admin: &str, who: &str, extra: Value) -> Res {
    let mut body = json!({ "name": "Ana Diferida", "email": who, "permissionSetKeys": [] });
    body.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    call(
        Method::POST,
        &acme(),
        "/api/v1/admin/users",
        Some(admin),
        Some(body),
    )
    .await
}

async fn status_of(admin: &str, id: &str) -> Res {
    let path = format!("/api/v1/admin/users/{id}/invitation");
    call(Method::GET, &acme(), &path, Some(admin), None).await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn creating_without_the_invitation_stores_the_user_and_sends_and_issues_nothing() {
    let admin = admin().await;
    let pool = sql().await;
    let who = email("deferred");
    let res = create(&admin, &who, json!({ "sendInvitation": false })).await;
    assert_eq!(res.status, 201, "{}", res.body);
    assert_eq!(res.body["invitationSent"], false, "{}", res.body);
    assert!(res.body.get("expiresAt").is_none(), "{}", res.body);
    assert_eq!(res.body["email"], who);
    let id = res.body["id"].as_str().unwrap().to_string();

    assert_mails(&who, 0).await;
    assert_eq!(tokens_of(&pool, &who).await, 0);
    let (must_change, hash): (bool, String) =
        sqlx::query_as("SELECT must_change_password, password_hash FROM users WHERE email = $1")
            .bind(&who)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(must_change && !hash.is_empty());
    // No password works: an empty one is a 400 validation error, any other a 401.
    assert_eq!(login_res(&acme(), &who, "").await.status, 400);
    for attempt in [PASSWORD, "password"] {
        assert_eq!(login_res(&acme(), &who, attempt).await.status, 401);
    }

    let created: i64 = count(
        &pool,
        "SELECT count(*) FROM setup_audit_trail WHERE action = 'user_create' AND after->>'email' = $1",
        &who,
    )
    .await;
    let invited: i64 = count(
        &pool,
        "SELECT count(*) FROM setup_audit_trail WHERE action = 'user_invite' AND after->>'email' = $1",
        &who,
    )
    .await;
    assert_eq!((created, invited), (1, 0));

    let state = status_of(&admin, &id).await;
    assert_eq!(state.status, 200, "{}", state.body);
    assert_eq!(state.body, json!({ "state": "pending" }));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn sending_later_issues_a_48_hour_invitation_that_works_and_is_audited() {
    let admin = admin().await;
    let pool = sql().await;
    let who = email("later");
    let res = create(&admin, &who, json!({ "sendInvitation": false })).await;
    assert_eq!(res.status, 201, "{}", res.body);
    let id = res.body["id"].as_str().unwrap().to_string();
    let path = format!("/api/v1/admin/users/{id}/password-link");

    let sent = call(Method::POST, &acme(), &path, Some(&admin), None).await;
    assert_eq!(sent.status, 202, "{}", sent.body);
    assert_eq!(sent.body["purpose"], "invite", "{}", sent.body);
    let expires =
        chrono::DateTime::parse_from_rfc3339(sent.body["expiresAt"].as_str().unwrap()).unwrap();
    assert!(expires.signed_duration_since(chrono::Utc::now()) > chrono::Duration::hours(47));
    let mails = mailbox::wait_for_mails(&who, 1).await;
    assert!(mails[0].subject.starts_with("Te invitaron a Vantegrate · "));
    assert_eq!(tokens_of(&pool, &who).await, 1);
    let audit = count(
        &pool,
        "SELECT count(*) FROM setup_audit_trail WHERE action = 'password_link_send' AND target_key = $1 AND after->>'purpose' = 'invite'",
        &id,
    )
    .await;
    assert_eq!(audit, 1);
    assert_eq!(
        status_of(&admin, &id).await.body,
        json!({ "state": "sent" })
    );

    let token = token_in(&mails[0]);
    assert_eq!(redeem(&acme(), &token, PASSWORD).await.status, 204);
    assert_eq!(login_res(&acme(), &who, PASSWORD).await.status, 200);
    assert_eq!(
        status_of(&admin, &id).await.body,
        json!({ "state": "accepted" })
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn the_default_and_an_explicit_true_still_send_the_invitation_as_before() {
    let admin = admin().await;
    let pool = sql().await;
    for extra in [json!({}), json!({ "sendInvitation": true })] {
        let who = email("default");
        let res = create(&admin, &who, extra).await;
        assert_eq!(res.status, 201, "{}", res.body);
        assert!(res.body.get("invitationSent").is_none(), "{}", res.body);
        assert!(res.body["expiresAt"].is_string(), "{}", res.body);
        mailbox::wait_for_mails(&who, 1).await;
        assert_eq!(tokens_of(&pool, &who).await, 1);
        let id = res.body["id"].as_str().unwrap();
        let audit = count(
            &pool,
            "SELECT count(*) FROM setup_audit_trail WHERE action = 'user_invite' AND target_key = $1",
            id,
        )
        .await;
        assert_eq!(audit, 1);
        assert_eq!(status_of(&admin, id).await.body, json!({ "state": "sent" }));
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and SMTP_SINK_DIR (run-rust.sh)"]
async fn the_invitation_status_needs_setup_manage_and_knows_only_this_tenant() {
    let admin = admin().await;
    let (plain_id, _, plain_token) = plain_user(&admin).await;
    let path = format!("/api/v1/admin/users/{plain_id}/invitation");
    let res = call(Method::GET, &acme(), &path, Some(&plain_token), None).await;
    res.assert_problem(403, "FORBIDDEN");
    let res = call(Method::GET, &acme(), &path, None, None).await;
    assert_eq!(res.status, 401);
    let missing = status_of(&admin, &Uuid::now_v7().to_string()).await;
    missing.assert_problem(404, "USER_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (run-rust.sh)"]
async fn creating_without_the_invitation_needs_no_mailer() {
    let admin = admin().await;
    let who = email("nomailer");
    let body = json!({ "name": "Sin Correo", "email": who, "permissionSetKeys": [], "sendInvitation": false });
    let res = call_limits(
        Method::POST,
        &acme(),
        "/api/v1/admin/users",
        Some(&admin),
        Some(body),
    )
    .await;
    assert_eq!(res.status, 201, "{}", res.body);
    assert_eq!(res.body["invitationSent"], false);
    let pool = sql().await;
    assert_eq!(users_with_email(&pool, &who).await, 1);
    assert_eq!(tokens_of(&pool, &who).await, 0);
}
