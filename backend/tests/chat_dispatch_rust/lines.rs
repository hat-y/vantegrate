//! A reply leaves from the line the conversation came in by, with that line's token (S27).

use super::*;

async fn credential(token: &str, key: &str, body: Value) {
    let path = format!("/api/v1/admin/external-credentials/{key}");
    api(Method::PUT, ACME, &path, Some(token), Some(body))
        .await
        .assert_status(200);
}

/// Only reachable outside the API, which refuses to change the type of a credential in use.
async fn make_unusable(key: &str) {
    sqlx::query(
        "UPDATE external_credentials SET auth_type = 'basic', username = 'fake' WHERE provider = $1",
    )
    .bind(key)
    .execute(&sql().await)
    .await
    .unwrap();
}

/// A second active line with its own token; returns `(line id, phone_number_id)`.
async fn second_line(token: &str, key: &str) -> (Uuid, String) {
    let external = unique("pn");
    let body = json!({ "channel": "Whatsapp", "externalLineId": external,
        "displayName": "Second", "accessTokenCredential": key });
    let path = format!("{CHANNELS}/lines");
    let res = api(Method::POST, ACME, &path, Some(token), Some(body)).await;
    res.assert_status(201);
    (res.body["id"].as_str().unwrap().parse().unwrap(), external)
}

async fn patch_line(token: &str, id: Uuid, body: Value) {
    let path = format!("{CHANNELS}/lines/{id}");
    api(Method::PATCH, ACME, &path, Some(token), Some(body))
        .await
        .assert_status(200);
}

async fn line_id(external: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM channel_lines WHERE external_line_id = $1")
        .bind(external)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

async fn chat_on(line: Option<Uuid>) -> Uuid {
    let conversation = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
    sqlx::query("UPDATE console_conversations SET channel_line_id = $2 WHERE id = $1")
        .bind(conversation)
        .bind(line)
        .execute(&sql().await)
        .await
        .unwrap();
    conversation
}

async fn send(conversation: Uuid) -> (String, String) {
    let tag = unique("line");
    let res = reply(ACME, conversation, &tag).await;
    res.assert_status(201);
    (res.body["id"].as_str().unwrap().to_string(), tag)
}

/// Puts the next retry of a failed row an hour away, so it stays failed while it is read: here
/// the server retries after half a second, and the console says no reason while it is trying.
async fn hold_failed(conversation: Uuid) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(40);
    loop {
        let held = sqlx::query(
            "UPDATE chat_outbound_messages SET next_attempt_at = now() + interval '1 hour' \
             WHERE conversation_id = $1 AND status = 'failed'",
        )
        .bind(conversation)
        .execute(&sql().await)
        .await
        .unwrap();
        if held.rows_affected() == 1 {
            return;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "no failed row to hold in {conversation}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

/// The row failed (and will be retried), nothing reached Meta, and the console says why.
async fn assert_held(conversation: Uuid, stored: &str, told: &str) {
    let (message, tag) = send(conversation).await;
    hold_failed(conversation).await;
    let row = wait_status(conversation, &tag, "failed").await;
    assert_eq!(row.last_error.as_deref(), Some(stored));
    assert!(meta_stub::calls_with(&tag).is_empty());
    let dto = message_dto(ACME, conversation, &message).await;
    assert_eq!(dto["lastError"], told);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_reply_leaves_from_the_chats_line_with_its_token_or_not_at_all() {
    let first = fresh_line(ACME).await;
    let first_id = line_id(&first).await;
    let t = admin(ACME).await;
    let (key, own_token) = (unique("token_b_"), unique("fake-token-b-"));
    credential(&t, &key, json!({ "secret": own_token })).await;
    let (second_id, second) = second_line(&t, &key).await;

    let (on_first, on_second) = (
        chat_on(Some(first_id)).await,
        chat_on(Some(second_id)).await,
    );
    for (conversation, line, token) in [
        (on_second, &second, own_token.clone()),
        (on_first, &first, access_token(ACME)),
    ] {
        let (_, tag) = send(conversation).await;
        wait_status(conversation, &tag, "sent").await;
        let calls = meta_stub::calls_with(&tag);
        assert_eq!(calls.len(), 1);
        assert_eq!(&calls[0].line, line);
        assert_eq!(calls[0].authorization, format!("Bearer {token}"));
    }

    // No recorded line and two active ones: nobody guesses.
    assert_held(
        chat_on(None).await,
        "the conversation has no recorded WhatsApp line and several are active",
        "No se sabe desde qué línea de WhatsApp responder: hay más de una activa.",
    )
    .await;

    // A token that can no longer be used is not replaced by the company's.
    make_unusable(&key).await;
    assert_held(
        chat_on(Some(second_id)).await,
        "the stored Meta credentials cannot be opened",
        "La integración de WhatsApp no está configurada.",
    )
    .await;
    // ...and does not hold back the other line.
    let (_, tag) = send(on_first).await;
    wait_status(on_first, &tag, "sent").await;

    // A disconnected line does not send through another one.
    patch_line(&t, second_id, json!({ "isActive": false })).await;
    assert_held(
        chat_on(Some(second_id)).await,
        "the WhatsApp line of the conversation is not active",
        "La línea de WhatsApp de este chat está desactivada.",
    )
    .await;

    patch_line(&t, second_id, json!({ "accessTokenCredential": null })).await;
}

/// One customer's chat (a person has it, so no bot replies) and the two numbers they write to.
struct Customer {
    wa: String,
    conversation: Uuid,
    a: String,
    b: String,
    b_id: Uuid,
    token: String,
    admin: String,
    b_token: String,
}

async fn customer() -> Customer {
    let a = fresh_line(ACME).await;
    let t = admin(ACME).await;
    let (key, b_token) = (unique("token_two_"), unique("fake-token-two-"));
    credential(&t, &key, json!({ "secret": b_token })).await;
    let (b_id, b) = second_line(&t, &key).await;
    let wa = wa_id();
    let conversation = seed_conversation(ACME, "Whatsapp", &wa, None).await;
    Customer {
        wa,
        conversation,
        a,
        b,
        b_id,
        token: access_token(ACME),
        admin: t,
        b_token,
    }
}

impl Customer {
    /// A message of the customer to `line`, `age` seconds old.
    async fn writes(&self, line: &str, age: u64) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let message = json!([{ "from": self.wa, "id": unique("wamid.IN"), "type": "text",
            "timestamp": (now - age).to_string(), "text": { "body": "hola" } }]);
        post_event(ACME, &envelope(line, message, json!([])))
            .await
            .assert_status(200);
    }

    async fn assert_left_from(&self, tag: &str, line: &str, token: &str) -> meta_stub::Call {
        wait_status(self.conversation, tag, "sent").await;
        let calls = meta_stub::calls_with(tag);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].line, line);
        assert_eq!(calls[0].authorization, format!("Bearer {token}"));
        calls[0].clone()
    }

    async fn done(&self) {
        patch_line(
            &self.admin,
            self.b_id,
            json!({ "accessTokenCredential": null }),
        )
        .await;
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_status_of_a_reply_applies_after_the_customer_writes_to_another_number() {
    let c = customer().await;
    c.writes(&c.a, 0).await;
    let (_, tag) = send(c.conversation).await;
    let call = c.assert_left_from(&tag, &c.a, &c.token).await;
    c.writes(&c.b, 0).await;

    let status = json!([{ "id": call.wamid, "status": "failed", "errors": [{ "code": 1 }] }]);
    post_event(ACME, &envelope(&c.a, json!([]), status))
        .await
        .assert_status(200);
    assert_eq!(outbox(c.conversation, &tag).await.unwrap().status, "failed");
    c.done().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_queued_or_retried_reply_keeps_the_number_it_was_written_for() {
    let c = customer().await;
    c.writes(&c.a, 0).await;

    // The dispatcher is busy with a held request while the reply waits in the queue.
    let busy = chat_on(None).await;
    sqlx::query(
        "UPDATE console_conversations SET channel_line_id = \
         (SELECT id FROM channel_lines WHERE external_line_id = $2) WHERE id = $1",
    )
    .bind(busy)
    .bind(&c.a)
    .execute(&sql().await)
    .await
    .unwrap();
    let hold = unique("META_HOLD");
    reply(ACME, busy, &hold).await.assert_status(201);
    meta_stub::wait_held(&hold).await;
    let (message, queued) = send(c.conversation).await;
    c.writes(&c.b, 0).await;
    meta_stub::release(&hold);
    let call = c.assert_left_from(&queued, &c.a, &c.token).await;

    // A reply written now goes to the new number.
    let (_, fresh) = send(c.conversation).await;
    c.assert_left_from(&fresh, &c.b, &c.b_token).await;

    // Retrying the first one by hand still leaves from its own number.
    let status = json!([{ "id": call.wamid, "status": "failed", "errors": [{ "code": 1 }] }]);
    post_event(ACME, &envelope(&c.a, json!([]), status))
        .await
        .assert_status(200);
    let path = format!(
        "/api/chat/conversations/{}/messages/{message}/retry",
        c.conversation
    );
    api(Method::POST, ACME, &path, Some(&c.admin), None)
        .await
        .assert_status(200);
    wait_status(c.conversation, &queued, "sent").await;
    let calls = meta_stub::calls_with(&queued);
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[1].line, c.a);
    c.done().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_late_older_message_does_not_move_the_chat_back_to_its_number() {
    let c = customer().await;
    c.writes(&c.b, 0).await;
    c.writes(&c.a, 3600).await;
    let (_, tag) = send(c.conversation).await;
    c.assert_left_from(&tag, &c.b, &c.b_token).await;
    c.done().await;
}
