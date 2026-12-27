//! A line shows that Meta refused its key only when Meta says so, and stops when it works (S29).

use super::*;

async fn line(external: &str) -> Value {
    let t = admin(ACME).await;
    let res = api(Method::GET, ACME, CHANNELS, Some(&t), None).await;
    res.assert_status(200);
    let lines = res.body["lines"].as_array().unwrap().clone();
    lines
        .into_iter()
        .find(|l| l["externalLineId"] == external)
        .unwrap()
}

/// Sends a reply containing `marker` and waits for its row to reach `status`.
async fn send(conversation: Uuid, marker: &str, status: &str) {
    let tag = unique("key");
    reply(ACME, conversation, &format!("{tag} {marker}"))
        .await
        .assert_status(201);
    wait_status(conversation, &tag, status).await;
}

/// The key state is written just after the row's outcome.
async fn assert_becomes(external: &str, rejected: bool) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while line(external).await["keyRejectedAt"].is_string() != rejected {
        assert!(std::time::Instant::now() < deadline, "rejected: {rejected}");
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_refused_key_marks_the_line_until_it_works_again() {
    let external = fresh_line(ACME).await;
    let conversation = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;

    send(conversation, "META_131047", "dead").await;
    assert_eq!(line(&external).await["keyRejectedAt"], Value::Null);
    send(conversation, "META_190", "dead").await;
    assert_becomes(&external, true).await;
    send(conversation, "", "sent").await;
    assert_becomes(&external, false).await;

    // A new key clears it without a send.
    send(conversation, "META_190", "dead").await;
    assert_becomes(&external, true).await;
    put_credential(ACME, "access_token", &access_token(ACME)).await;
    assert_eq!(line(&external).await["keyRejectedAt"], Value::Null);

    // A line that was working is not shown so with a new key until a reply leaves with it.
    sqlx::query("UPDATE channel_lines SET predates_connect = true WHERE external_line_id = $1")
        .bind(&external)
        .execute(&sql().await)
        .await
        .unwrap();
    assert_eq!(line(&external).await["state"], "pending");
    send(conversation, "", "sent").await;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while line(&external).await["state"] != "working" {
        assert!(std::time::Instant::now() < deadline, "never proven");
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }

    // A refusal of the old key that arrives after the change does not mark the new one.
    let tag = unique("late");
    reply(ACME, conversation, &format!("{tag} META_HOLD META_190"))
        .await
        .assert_status(201);
    meta_stub::wait_held(&tag).await;
    put_credential(ACME, "access_token", &access_token(ACME)).await;
    meta_stub::release(&tag);
    wait_status(conversation, &tag, "dead").await;
    // Sent after it, so the refusal has been handled by now.
    let other = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
    send(other, "META_131047", "dead").await;
    assert_eq!(line(&external).await["keyRejectedAt"], Value::Null);
}
