//! Delivery receipts on the outbox rows the dispatcher filled in, and the retry route.

use super::*;

fn statuses(line: &str, wamid: &str, status: &str) -> Value {
    envelope(
        line,
        json!([]),
        json!([{ "id": wamid, "status": status, "timestamp": "1700000000" }]),
    )
}

/// Sends an operator reply on a fresh Whatsapp conversation and waits until it is `sent`.
async fn sent_message(line_host: &str) -> (Uuid, String, Outbox) {
    let conv = seed_conversation(line_host, "Whatsapp", &wa_id(), None).await;
    let tag = unique("rc");
    let res = reply(line_host, conv, &format!("hola {tag}")).await;
    res.assert_status(201);
    let row = wait_status(conv, &tag, "sent").await;
    (conv, tag, row)
}

async fn eventually_read(conv: Uuid, tag: &str, want_delivered: bool, want_read: bool) -> Outbox {
    for _ in 0..40 {
        let row = outbox(conv, tag).await.unwrap();
        if row.delivered_at.is_some() == want_delivered && row.read_at.is_some() == want_read {
            return row;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    panic!("receipt not applied: delivered={want_delivered} read={want_read}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn delivered_then_read_receipts_set_their_timestamps_once_and_show_in_the_console() {
    let line = fresh_line(ACME).await;
    let (conv, tag, row) = sent_message(ACME).await;
    let wamid = row.provider_message_id.clone().unwrap();
    assert_eq!((row.delivered_at, row.read_at), (None, None));

    post_event(ACME, &statuses(&line, &wamid, "delivered"))
        .await
        .assert_status(200);
    let delivered = eventually_read(conv, &tag, true, false).await;
    assert_eq!(
        delivered.status, "sent",
        "a receipt never changes the delivery state"
    );
    let dto = message_dto(ACME, conv, &row.message_id.to_string()).await;
    assert!(
        dto["deliveredAt"].is_string() && dto["readAt"].is_null(),
        "{dto}"
    );

    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    post_event(ACME, &statuses(&line, &wamid, "read"))
        .await
        .assert_status(200);
    let read = eventually_read(conv, &tag, true, true).await;
    assert_eq!(
        read.delivered_at, delivered.delivered_at,
        "delivered_at never moves"
    );
    assert!(read.read_at.unwrap() > delivered.delivered_at.unwrap());
    let dto = message_dto(ACME, conv, &row.message_id.to_string()).await;
    assert!(
        dto["deliveredAt"].is_string() && dto["readAt"].is_string(),
        "{dto}"
    );

    // replays change nothing
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    for status in ["delivered", "read", "sent"] {
        post_event(ACME, &statuses(&line, &wamid, status))
            .await
            .assert_status(200);
    }
    let replay = outbox(conv, &tag).await.unwrap();
    assert_eq!(
        (replay.delivered_at, replay.read_at),
        (read.delivered_at, read.read_at)
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_read_receipt_first_also_marks_it_delivered_and_a_late_delivered_does_not_move_it() {
    let line = fresh_line(ACME).await;
    let (conv, tag, row) = sent_message(ACME).await;
    let wamid = row.provider_message_id.clone().unwrap();

    post_event(ACME, &statuses(&line, &wamid, "read"))
        .await
        .assert_status(200);
    let read = eventually_read(conv, &tag, true, true).await;
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    post_event(ACME, &statuses(&line, &wamid, "delivered"))
        .await
        .assert_status(200);

    let after = outbox(conv, &tag).await.unwrap();
    assert_eq!(
        (after.delivered_at, after.read_at),
        (read.delivered_at, read.read_at)
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_receipt_for_an_unknown_provider_id_is_a_no_op() {
    let line = fresh_line(ACME).await;
    let (conv, tag, before) = sent_message(ACME).await;

    let unknown = unique("wamid.NOBODY");
    post_event(ACME, &statuses(&line, &unknown, "delivered"))
        .await
        .assert_status(200);
    post_event(ACME, &statuses(&line, &unknown, "read"))
        .await
        .assert_status(200);

    let after = outbox(conv, &tag).await.unwrap();
    assert_eq!(
        (after.delivered_at, after.read_at, after.status.as_str()),
        (None, None, "sent")
    );
    assert_eq!(after.provider_message_id, before.provider_message_id);
}

// ---- Retry route -------------------------------------------------------------------------------

/// A message of `conversation` with an outbox row in the given state, as the dispatcher leaves it.
pub(crate) async fn seeded_outgoing(
    host: &str,
    conversation: Uuid,
    status: &str,
    last_error: &str,
) -> (Uuid, String) {
    let pool = sql().await;
    let tenant = tenant_id(&pool, host).await;
    let (message, tag) = (Uuid::now_v7(), unique("seed"));
    sqlx::query(
        "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, \
            is_agent_message, is_human_message, source, sent_date) \
         VALUES ($1, $2, $3, $4, false, false, true, 'human', now())",
    )
    .bind(message)
    .bind(tenant)
    .bind(conversation)
    .bind(format!("reintento {tag}"))
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO chat_outbound_messages (id, tenant_id, conversation_id, message_id, channel, \
            status, attempts, last_error, next_attempt_at) \
         VALUES ($1, $2, $3, $4, 'Whatsapp', $5, 1, $6, now() + interval '1000 years')",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(conversation)
    .bind(message)
    .bind(status)
    .bind(last_error)
    .execute(&pool)
    .await
    .unwrap();
    (message, tag)
}

async fn retry(host: &str, conversation: Uuid, message: &str, token: Option<&str>) -> Res {
    let owned;
    let token = match token {
        Some(t) => Some(t),
        None => {
            owned = admin(host).await;
            Some(owned.as_str())
        }
    };
    let path = format!("/api/chat/conversations/{conversation}/messages/{message}/retry");
    api(Method::POST, host, &path, token, None).await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn retrying_a_dead_message_queues_it_again_and_the_dispatcher_delivers_it() {
    let line = fresh_line(ACME).await;
    let original = wa_id();
    let conv = seed_conversation(ACME, "Whatsapp", &wa_id(), Some(&original)).await;
    let (message, tag) =
        seeded_outgoing(ACME, conv, "dead", "190: Invalid OAuth access token").await;
    assert!(meta_stub::calls_with(&tag).is_empty());

    let res = retry(ACME, conv, &message.to_string(), None).await;

    res.assert_status(200);
    assert_eq!(res.body["id"], message.to_string());
    assert_eq!(res.body["deliveryStatus"], "pending");
    assert_eq!(
        res.body["lastError"],
        Value::Null,
        "the old error is cleared"
    );
    let row = wait_status(conv, &tag, "sent").await;
    let calls = meta_stub::calls_with(&tag);
    assert_eq!(calls.len(), 1);
    assert_eq!(
        (calls[0].line.as_str(), calls[0].to()),
        (line.as_str(), original.as_str())
    );
    assert_eq!(row.provider_message_id, calls[0].wamid);
    assert_eq!(row.attempts, 1, "a fresh attempt budget");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_failed_message_can_be_retried_too() {
    fresh_line(ACME).await;
    let conv = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
    let (message, tag) = seeded_outgoing(ACME, conv, "failed", "Meta answered HTTP 500").await;

    retry(ACME, conv, &message.to_string(), None)
        .await
        .assert_status(200);

    wait_status(conv, &tag, "sent").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_message_outside_the_24h_window_cannot_be_retried() {
    fresh_line(ACME).await;
    let conv = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
    // by the dispatcher, and by Meta's failed-status receipt (its own title after the code)
    for (status, error) in [
        ("dead", WINDOW_ERROR),
        ("failed", "131047: Re-engagement message"),
    ] {
        let (message, tag) = seeded_outgoing(ACME, conv, status, error).await;

        let res = retry(ACME, conv, &message.to_string(), None).await;

        res.assert_problem(409, "OUTSIDE_MESSAGING_WINDOW");
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        let row = outbox(conv, &tag).await.unwrap();
        assert_eq!(
            (row.status.as_str(), row.attempts),
            (status, 1),
            "the row is untouched"
        );
        assert_eq!(row.last_error.as_deref(), Some(error));
        assert!(meta_stub::calls_with(&tag).is_empty());
    }
}

const WINDOW_ERROR: &str = "131047: outside the 24 h window";

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn only_failed_or_dead_messages_can_be_retried() {
    fresh_line(ACME).await;
    let (conv, tag, row) = sent_message(ACME).await;

    let res = retry(ACME, conv, &row.message_id.to_string(), None).await;

    res.assert_problem(409, "MESSAGE_NOT_RETRYABLE");
    assert_eq!(
        meta_stub::calls_with(&tag).len(),
        1,
        "a sent message is not sent twice"
    );
    let (message, _) = seeded_outgoing(ACME, conv, "pending", "").await;
    retry(ACME, conv, &message.to_string(), None)
        .await
        .assert_problem(409, "MESSAGE_NOT_RETRYABLE");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn the_retry_route_answers_404_for_unknown_ids_and_other_tenants_and_401_without_a_token() {
    fresh_line(ACME).await;
    let conv = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
    let other = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
    let (message, _) = seeded_outgoing(ACME, conv, "dead", "190: Invalid OAuth access token").await;
    let unknown = Uuid::now_v7();

    retry(ACME, conv, &unknown.to_string(), None)
        .await
        .assert_problem(404, "MESSAGE_NOT_FOUND");
    retry(ACME, conv, "not-a-uuid", None)
        .await
        .assert_problem(404, "MESSAGE_NOT_FOUND");
    // a message of another conversation
    retry(ACME, other, &message.to_string(), None)
        .await
        .assert_problem(404, "MESSAGE_NOT_FOUND");
    retry(ACME, unknown, &message.to_string(), None)
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");
    // another tenant's admin does not see this conversation
    let globex = admin(GLOBEX).await;
    retry(GLOBEX, conv, &message.to_string(), Some(&globex))
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");
    let path = format!("/api/chat/conversations/{conv}/messages/{message}/retry");
    api(Method::POST, ACME, &path, None, None)
        .await
        .assert_status(401);

    // none of it touched the row
    let status: String =
        sqlx::query_scalar("SELECT status FROM chat_outbound_messages WHERE message_id = $1")
            .bind(message)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(status, "dead");
}
