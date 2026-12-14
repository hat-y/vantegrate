//! Dispatcher and retry-route rules a mutation could break unnoticed: the claim is committed
//! before Meta is called, the retry route needs the send tool, and the HTTP status alone decides
//! whether a Meta failure is retryable.

use super::receipts::seeded_outgoing;
use super::*;

/// A fresh user of `host`'s tenant holding exactly `grants` (through the admin API).
async fn user_with(host: &str, grants: &[&str]) -> String {
    let admin_token = admin(host).await;
    let email = format!("{}@example.test", unique("dispatch-user-"));
    let body = json!({ "email": email, "displayName": "Chat Op" });
    api(
        Method::POST,
        host,
        "/api/v1/auth/register",
        Some(&admin_token),
        Some(body),
    )
    .await
    .assert_status(201);
    crate::onboarding::redeem_latest(
        &env("TENANCY_BASE_URL"),
        host,
        &email,
        &env("CONTRACT_PASSWORD"),
    )
    .await;
    let login = json!({ "email": email, "password": env("CONTRACT_PASSWORD") });
    let res = api(Method::POST, host, "/api/v1/auth/login", None, Some(login)).await;
    res.assert_status(200);
    let token = res.body["accessToken"].as_str().unwrap().to_string();
    let user = sub(&token);
    let key = unique("dispatch-set-");
    let body = json!({ "key": key, "label": "Dispatch set", "grants": grants });
    api(
        Method::POST,
        host,
        "/api/v1/permission-sets",
        Some(&admin_token),
        Some(body),
    )
    .await
    .assert_status(201);
    let path = format!("/api/v1/users/{user}/permission-sets/{key}");
    api(
        Method::POST,
        host,
        &path,
        Some(&admin_token),
        Some(json!({})),
    )
    .await
    .assert_status(201);
    token
}

/// The `sub` (user id) of an access token.
fn sub(token: &str) -> Uuid {
    use base64::Engine;
    let payload = token.split('.').nth(1).unwrap();
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .unwrap();
    let claims: Value = serde_json::from_slice(&raw).unwrap();
    claims["sub"].as_str().unwrap().parse().unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn the_claim_is_committed_before_meta_is_called() {
    fresh_line(ACME).await;
    let conv = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
    let tag = unique("hold");
    let text = format!("hola {tag} META_HOLD");
    let res = reply(ACME, conv, &text).await;
    res.assert_status(201);

    // Meta has the request and does not answer yet: the dispatcher is mid-delivery
    meta_stub::wait_held(&tag).await;
    // read through a connection of this process, not the dispatcher's: only committed data shows
    let in_flight = outbox(conv, &tag).await.unwrap();
    assert_eq!(
        (in_flight.status.as_str(), in_flight.attempts),
        ("sending", 1),
        "the claim is visible (committed) while Meta is still working"
    );
    assert!(meta_stub::calls_with(&tag).is_empty(), "no answer yet");

    meta_stub::release(&tag);
    let row = wait_status(conv, &tag, "sent").await;
    let calls = meta_stub::calls_with(&tag);
    assert_eq!(calls.len(), 1);
    assert_eq!((row.attempts, row.last_error), (1, None));
    assert_eq!(row.provider_message_id, calls[0].wamid);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn the_retry_route_needs_the_send_tool_not_the_read_tool() {
    fresh_line(ACME).await;
    let conv = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
    let (message, tag) =
        seeded_outgoing(ACME, conv, "dead", "190: Invalid OAuth access token").await;
    let reader = user_with(ACME, &["tool.chat-console-read:execute"]).await;
    let none = user_with(ACME, &[]).await;
    let path = format!("/api/chat/conversations/{conv}/messages/{message}/retry");

    for token in [&reader, &none] {
        let res = api(Method::POST, ACME, &path, Some(token), None).await;
        res.assert_problem(403, "FORBIDDEN");
        assert_eq!(
            res.body["detail"],
            "missing capability tool.chat-console-send:execute"
        );
    }

    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    let row = outbox(conv, &tag).await.unwrap();
    assert_eq!(
        (row.status.as_str(), row.attempts, row.last_error.as_deref()),
        ("dead", 1, Some("190: Invalid OAuth access token")),
        "a refused retry leaves the row untouched"
    );
    assert!(meta_stub::calls_with(&tag).is_empty());

    // the send tool alone is enough
    let sender = user_with(ACME, &["tool.chat-console-send:execute"]).await;
    api(Method::POST, ACME, &path, Some(&sender), None)
        .await
        .assert_status(200);
    wait_status(conv, &tag, "sent").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_5xx_without_a_meta_error_body_is_retried_never_dead() {
    fresh_line(ACME).await;
    for (marker, status) in [("META_HTTP500_ONCE", 500), ("META_HTTP502_ONCE", 502)] {
        let conv = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
        let tag = unique("http");
        let res = reply(ACME, conv, &format!("hola {tag} {marker}")).await;
        res.assert_status(201);

        let failed = wait_status(conv, &tag, "failed").await;
        assert_eq!(failed.attempts, 1, "HTTP {status}");
        assert!(
            failed.last_error.is_some(),
            "HTTP {status}: the failure is recorded"
        );

        let row = wait_status(conv, &tag, "sent").await;
        let calls = meta_stub::calls_with(&tag);
        assert_eq!(
            calls.len(),
            2,
            "HTTP {status}: one failed request, one retry"
        );
        assert_eq!(
            (calls[0].wamid.is_none(), calls[1].wamid.is_some()),
            (true, true)
        );
        assert_eq!((row.attempts, row.last_error), (2, None), "HTTP {status}");
        assert_eq!(row.provider_message_id, calls[1].wamid);
    }
}
