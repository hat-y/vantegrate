//! `tool.sellium-channels:execute` (S31): on top of `setup:manage` and a channels licence.

use super::*;

const CHANNELS_GRANT: &str = "tool.sellium-channels:execute";
const CREDENTIAL: &str = "tool.external-credentials:execute";
const CONSOLE: &str = "tool.chat-console-read:execute";

/// Every channel endpoint but the messages one, called on `id`.
async fn refused(h: &str, token: &str, id: &str) {
    let line = format!("{BASE}/lines/{id}");
    let mut calls = vec![
        (Method::GET, BASE.to_string(), None),
        (
            Method::POST,
            format!("{BASE}/lines"),
            Some(
                json!({ "channel": "Whatsapp", "externalLineId": phone_id(), "displayName": "F" }),
            ),
        ),
        (
            Method::PATCH,
            line.clone(),
            Some(json!({ "displayName": "Changed" })),
        ),
        (
            Method::PUT,
            format!("{BASE}/credentials/app_secret"),
            Some(json!({ "value": "FAKE-denied-value-1234" })),
        ),
        (Method::GET, format!("{line}/messages"), None),
    ];
    for operation in ["connect", "test", "disconnect", "manual"] {
        calls.push((Method::POST, format!("{line}/{operation}"), None));
    }
    for (method, path, body) in calls {
        call(method, h, &path, Some(token), body)
            .await
            .assert_problem(403, "FORBIDDEN");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn managing_channels_needs_setup_and_its_own_grant_and_messages_the_console_one() {
    let (h, hg) = (host("acme"), host("globex"));
    let (t, tg) = (admin(&h).await, admin(&hg).await);
    let created = create_line(&h, &t, &phone_id(), "FAKE grant line").await;
    created.assert_status(201);
    let id = created.body["id"].as_str().unwrap().to_string();
    let before = list(&h, &t).await["lines"].clone();

    // Each of the two alone is not enough, with every other grant.
    for grants in [
        vec!["setup:manage", CREDENTIAL, CONSOLE],
        vec![CHANNELS_GRANT, CREDENTIAL, CONSOLE],
    ] {
        let user = credentials::user_with(&h, &t, &grants).await;
        refused(&h, &user, &id).await;
    }
    assert_eq!(list(&h, &t).await["lines"], before, "nothing changed");

    let messages = format!("{BASE}/lines/{id}/messages");
    let manager = credentials::user_with(&h, &t, &["setup:manage", CHANNELS_GRANT]).await;
    let listing = call(Method::GET, &h, BASE, Some(&manager), None).await;
    listing.assert_status(200);
    let figures = listing.body["figures"].as_array().expect("figures");
    let mine = figures.iter().find(|f| f["lineId"] == id.as_str()).unwrap();
    let mut members: Vec<_> = mine.as_object().unwrap().keys().cloned().collect();
    members.sort();
    assert_eq!(
        members,
        [
            "answeredByAssistant",
            "answeredByPerson",
            "conversationsThisMonth",
            "lastCustomerMessageAt",
            "lineId",
            "unanswered"
        ],
        "counts and a time: no name and no text"
    );
    let rename = json!({ "displayName": "FAKE by manager" });
    let path = format!("{BASE}/lines/{id}");
    call(Method::PATCH, &h, &path, Some(&manager), Some(rename))
        .await
        .assert_status(200);
    let res = call(Method::GET, &h, &messages, Some(&manager), None).await;
    res.assert_problem(403, "FORBIDDEN");
    assert!(res.body.get("messages").is_none());

    let reader = credentials::user_with(&h, &t, &["setup:manage", CHANNELS_GRANT, CONSOLE]).await;
    let res = call(Method::GET, &h, &messages, Some(&reader), None).await;
    res.assert_status(200);
    assert_eq!(res.body, json!({ "messages": [] }));
    call(Method::GET, &h, &messages, None, None)
        .await
        .assert_problem(401, "UNAUTHORIZED");

    // Another company neither sees the line nor its figures.
    call(Method::GET, &hg, &messages, Some(&tg), None)
        .await
        .assert_problem(404, "CHANNEL_LINE_NOT_FOUND");
    let other = list(&hg, &tg).await;
    assert!(
        other["figures"]
            .as_array()
            .unwrap()
            .iter()
            .all(|f| f["lineId"] != id.as_str())
    );
    for bad in ["?limit=0", "?limit=51", "?limit=x"] {
        call(
            Method::GET,
            &h,
            &format!("{messages}{bad}"),
            Some(&reader),
            None,
        )
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    }
}

/// A new line is active: with the company's app secret stored it receives from that moment on.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn creating_a_line_that_could_receive_needs_the_credentials_tool() {
    let h = host("globex");
    let t = admin(&h).await;
    let manager = credentials::user_with(&h, &t, &["setup:manage", CHANNELS_GRANT]).await;
    let pool = sql().await;
    sqlx::query(
        "DELETE FROM external_credentials \
         WHERE tenant_id = $1 AND provider = 'meta_cloud_app_secret'",
    )
    .bind(tenant_id(&pool, "globex").await)
    .execute(&pool)
    .await
    .unwrap();
    // No secret to check a signature with: it cannot receive.
    create_line(&h, &manager, &phone_id(), "FAKE cannot receive")
        .await
        .assert_status(201);

    let body = json!({ "value": "FAKE-company-secret-1234" });
    let path = format!("{BASE}/credentials/app_secret");
    call(Method::PUT, &h, &path, Some(&t), Some(body))
        .await
        .assert_status(200);
    let (before, audits) = (list(&h, &t).await["lines"].clone(), audit("globex").await);
    create_line(&h, &manager, &phone_id(), "FAKE would receive")
        .await
        .assert_problem(403, "FORBIDDEN");
    assert_eq!(list(&h, &t).await["lines"], before, "nothing written");
    assert_eq!(audit("globex").await, audits, "nothing audited");
    let keeper =
        credentials::user_with(&h, &t, &["setup:manage", CHANNELS_GRANT, CREDENTIAL]).await;
    create_line(&h, &keeper, &phone_id(), "FAKE by keeper")
        .await
        .assert_status(201);
}
