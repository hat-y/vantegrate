//! Delivery receipts (`statuses[]`) against the outbox rows the dispatcher (T66) fills in. The
//! rows are seeded with SQL in the state the dispatcher leaves them: `sent` with the provider's
//! message id.

use super::*;

struct Outgoing {
    conversation: Uuid,
    outbox: Uuid,
    provider_id: String,
}

async fn seed_sent(host: &str, line: &str) -> Outgoing {
    let pool = sql().await;
    let tenant = tenant_id(&pool, host).await;
    let (conversation, message, outbox) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let provider_id = unique("wamid.OUT");
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, channel_line_id) \
         VALUES ($1, $2, 'Whatsapp', $3, (SELECT id FROM channel_lines WHERE external_line_id = $4))",
    )
    .bind(conversation)
    .bind(tenant)
    .bind(wa_id())
    .bind(line)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, is_agent_message, source, sent_date) \
         VALUES ($1, $2, $3, 'respuesta', false, true, 'bot', now())",
    )
    .bind(message)
    .bind(tenant)
    .bind(conversation)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO chat_outbound_messages (id, tenant_id, conversation_id, message_id, channel, status, attempts, \
            provider_message_id) VALUES ($1, $2, $3, $4, 'Whatsapp', 'sent', 1, $5)",
    )
    .bind(outbox)
    .bind(tenant)
    .bind(conversation)
    .bind(message)
    .bind(&provider_id)
    .execute(&pool)
    .await
    .unwrap();
    Outgoing {
        conversation,
        outbox,
        provider_id,
    }
}

/// `(status, last_error, attempts, retry parked for good)`.
async fn row(outbox: Uuid) -> (String, Option<String>, i32, bool) {
    sqlx::query_as(
        "SELECT status, last_error, attempts, next_attempt_at > now() + interval '1000 years' \
         FROM chat_outbound_messages WHERE id = $1",
    )
    .bind(outbox)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

fn statuses(line: &str, list: Value) -> Value {
    envelope(line, json!([]), json!([]), list)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn progress_receipts_keep_the_row_as_it_is() {
    let line = new_line(ACME).await;
    let out = seed_sent(ACME, &line).await;
    for status in ["sent", "delivered", "read"] {
        let payload = statuses(
            &line,
            json!([{ "id": out.provider_id, "status": status,
            "timestamp": now_secs().to_string(), "recipient_id": "5491100000000" }]),
        );
        deliver(ACME, &payload).await.assert_status(200);
    }
    assert_eq!(row(out.outbox).await, ("sent".to_string(), None, 1, false));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_failed_receipt_marks_the_row_failed_with_the_meta_error_and_no_retry() {
    let line = new_line(ACME).await;
    let out = seed_sent(ACME, &line).await;
    let failed = statuses(
        &line,
        json!([{ "id": out.provider_id, "status": "failed", "timestamp": now_secs().to_string(),
                 "errors": [{ "code": 131047, "title": "Re-engagement message",
                              "message": "Re-engagement message",
                              "error_data": { "details": "Message failed to send because more than 24 hours have passed since the customer last replied to this number." } }] }]),
    );
    deliver(ACME, &failed).await.assert_status(200);
    assert_eq!(
        row(out.outbox).await,
        (
            "failed".to_string(),
            Some("131047: Re-engagement message".to_string()),
            1,
            true
        ),
        "failed, with code and title, parked so the dispatcher never claims it again"
    );
    // Meta repeats webhooks: a replay changes nothing, and a late "delivered" does not revive it
    deliver(ACME, &failed).await.assert_status(200);
    let late = statuses(
        &line,
        json!([{ "id": out.provider_id, "status": "delivered" }]),
    );
    deliver(ACME, &late).await.assert_status(200);
    assert_eq!(row(out.outbox).await.0, "failed");
    assert_eq!(count("chat_outbound_messages", out.conversation).await, 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn receipts_for_unknown_messages_or_other_tenants_change_nothing() {
    let acme_line = new_line(ACME).await;
    let globex_line = new_line(GLOBEX).await;
    let out = seed_sent(ACME, &acme_line).await;
    let failed = |id: &str| json!([{ "id": id, "status": "failed", "errors": [{ "code": 131047, "title": "Re-engagement message" }] }]);

    // an id nobody sent
    deliver(ACME, &statuses(&acme_line, failed("wamid.NOBODY")))
        .await
        .assert_status(200);
    // globex reporting acme's message id: row-level security hides it
    deliver(GLOBEX, &statuses(&globex_line, failed(&out.provider_id)))
        .await
        .assert_status(200);
    // acme's signature but another tenant's line
    deliver(ACME, &statuses(&globex_line, failed(&out.provider_id)))
        .await
        .assert_status(200);
    // a bad signature is refused before anything is looked at
    let payload = statuses(&acme_line, failed(&out.provider_id));
    let res = post_event(ACME, &payload, "not-the-secret").await;
    assert_eq!(res.status.as_u16(), 401, "{}", res.text);

    assert_eq!(row(out.outbox).await, ("sent".to_string(), None, 1, false));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_dead_row_stays_dead() {
    let line = new_line(ACME).await;
    let out = seed_sent(ACME, &line).await;
    sqlx::query(
        "UPDATE chat_outbound_messages SET status = 'dead', last_error = 'gave up' WHERE id = $1",
    )
    .bind(out.outbox)
    .execute(&sql().await)
    .await
    .unwrap();
    let failed = statuses(
        &line,
        json!([{ "id": out.provider_id, "status": "failed", "errors": [{ "code": 131047, "title": "x" }] }]),
    );
    deliver(ACME, &failed).await.assert_status(200);
    assert_eq!(
        row(out.outbox).await,
        ("dead".to_string(), Some("gave up".to_string()), 1, false)
    );
}
