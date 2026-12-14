//! Fixture users with a known password, created the way production creates them: the fixture admin
//! registers (invites) the user, the test reads the invitation from the mail sink and redeems the
//! link. Nobody types a password for another user any more (user-onboarding S5).

// Shared by several test targets; each uses a subset of the helpers.
#![allow(dead_code)]

use serde_json::{Value, json};

#[path = "mailbox.rs"]
pub mod mailbox;

/// Redeems the newest invitation or recovery mail of `email`, setting `password`, against the
/// server at `base_url` (a different server than the one that sent the mail is fine: they share
/// the database). `host` is the tenant's Host header.
pub async fn redeem_latest(base_url: &str, host: &str, email: &str, password: &str) {
    let mails = mailbox::wait_for_mails(email, 1).await;
    let token = mailbox::token_of(mails.last().expect("a mail"));
    let res = reqwest::Client::new()
        .post(format!(
            "{}/api/v1/auth/password/reset",
            base_url.trim_end_matches('/')
        ))
        .header("host", host)
        // Servers that trust this machine as a proxy take the client from this header: a fresh
        // address per call keeps their per-IP budgets out of the way.
        .header("x-forwarded-for", fresh_ip())
        .json(&json!({ "token": token, "newPassword": password }))
        .send()
        .await
        .expect("reset request");
    let status = res.status();
    assert_eq!(
        status,
        204,
        "redeeming the invitation of {email}: {:?}",
        res.text().await
    );
}

/// `POST /api/v1/auth/register` as the admin with the invitation body (no password), then the
/// invitation is redeemed with `password`. Returns the register response body.
pub async fn register_user(
    base_url: &str,
    host: &str,
    admin_token: &str,
    email: &str,
    display_name: &str,
    password: &str,
) -> Value {
    let res = reqwest::Client::new()
        .post(format!(
            "{}/api/v1/auth/register",
            base_url.trim_end_matches('/')
        ))
        .header("host", host)
        .header("x-forwarded-for", fresh_ip())
        .bearer_auth(admin_token)
        .json(&json!({ "email": email, "displayName": display_name }))
        .send()
        .await
        .expect("register request");
    let status = res.status();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    assert_eq!(status, 201, "register {email}: {body}");
    redeem_latest(base_url, host, email, password).await;
    body
}

fn fresh_ip() -> String {
    let n = uuid::Uuid::now_v7().as_u128();
    format!(
        "10.{}.{}.{}",
        (n >> 16) as u8,
        (n >> 8) as u8,
        (n as u8).max(1)
    )
}
