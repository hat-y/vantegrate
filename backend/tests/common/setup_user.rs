//! A user holding exactly some grants, for the suites of the Setup write grants (arconte-fls-
//! followups T8): `setup:manage` alone must not write, `setup:manage` plus the grant must. The
//! sets such users hold are dropped at the end: other suites assert what every `setup:manage` set
//! holds, so none may be left behind.

// Shared by several test targets; each uses a subset of the helpers.
#![allow(dead_code)]

use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

pub struct SetupUser {
    pub token: String,
    pub id: Uuid,
}

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"))
}

async fn send(
    method: reqwest::Method,
    host: &str,
    path: &str,
    bearer: Option<&str>,
    body: Value,
) -> Value {
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut request = reqwest::Client::new()
        .request(method, url)
        .header("host", host)
        .json(&body);
    if let Some(token) = bearer {
        request = request.bearer_auth(token);
    }
    let res = request.send().await.expect("request");
    let status = res.status();
    let text = res.text().await.unwrap();
    assert!(status.is_success(), "{path}: {status} {text}");
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

/// A fresh user of `host`'s tenant whose only permission set holds exactly `grants`.
pub async fn user_with(host: &str, admin_token: &str, grants: &[&str]) -> SetupUser {
    let password = env("CONTRACT_PASSWORD");
    let tag = &Uuid::now_v7().simple().to_string()[12..];
    let email = format!("setup-user-{tag}@example.test");
    let registered = send(
        reqwest::Method::POST,
        host,
        "/api/v1/auth/register",
        Some(admin_token),
        json!({ "email": email, "displayName": "Setup user" }),
    )
    .await;
    let id: Uuid = registered["id"].as_str().unwrap().parse().unwrap();
    crate::onboarding::redeem_latest(&env("TENANCY_BASE_URL"), host, &email, &password).await;
    let login = send(
        reqwest::Method::POST,
        host,
        "/api/v1/auth/login",
        None,
        json!({ "email": email, "password": password }),
    )
    .await;
    let key = format!("setup-set-{tag}");
    send(
        reqwest::Method::POST,
        host,
        "/api/v1/permission-sets",
        Some(admin_token),
        json!({ "key": key, "label": "Setup grants", "grants": grants }),
    )
    .await;
    send(
        reqwest::Method::POST,
        host,
        &format!("/api/v1/users/{id}/permission-sets/{key}"),
        Some(admin_token),
        json!({}),
    )
    .await;
    SetupUser {
        token: login["accessToken"].as_str().unwrap().to_string(),
        id,
    }
}

/// Drops the sets assigned to these users (only theirs, so parallel tests keep their own).
pub async fn drop_sets_of(pool: &PgPool, users: &[&SetupUser]) {
    let ids: Vec<Uuid> = users.iter().map(|u| u.id).collect();
    sqlx::query(
        "DELETE FROM permission_sets WHERE id IN \
         (SELECT permission_set_id FROM user_permission_sets WHERE user_id = ANY($1))",
    )
    .bind(&ids)
    .execute(pool)
    .await
    .unwrap();
}
