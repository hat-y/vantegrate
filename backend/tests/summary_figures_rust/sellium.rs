//! The chat figures of the month.

use super::*;

const READ: &str = "chat-console-read";

async fn chat_tenant() -> (Tenant, String) {
    let t = Tenant::new(&["sellium-chat"]).await;
    let (_, token) = t.user(&[READ]).await;
    (t, token)
}

/// A conversation created at `at`.
async fn conversation(t: &Tenant, channel: &str, at: DateTime<Utc>) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, created_at, \
         last_message_date) VALUES ($1, $2, $3, $4, $5, $5)",
    )
    .bind(id)
    .bind(t.id)
    .bind(channel)
    .bind(id.simple().to_string())
    .bind(at)
    .execute(&t.pool)
    .await
    .unwrap();
    id
}

/// A message: `customer` is inbound; the other sources are what the hub writes.
async fn message(t: &Tenant, conversation: Uuid, source: &str, at: DateTime<Utc>) -> Uuid {
    let id = Uuid::now_v7();
    let inbound = source == "channel";
    sqlx::query(
        "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, \
         is_agent_message, is_human_message, sent_date, source) \
         VALUES ($1, $2, $3, 'x', $4, $5, $6, $7, $8)",
    )
    .bind(id)
    .bind(t.id)
    .bind(conversation)
    .bind(inbound)
    .bind(matches!(source, "bot" | "arconte" | "system"))
    .bind(source == "human")
    .bind(at)
    .bind(source)
    .execute(&t.pool)
    .await
    .unwrap();
    id
}

async fn customer(t: &Tenant, conversation: Uuid, at: DateTime<Utc>) -> Uuid {
    message(t, conversation, "channel", at).await
}

async fn event(t: &Tenant, conversation: Uuid, kind: &str, at: DateTime<Utc>) {
    sqlx::query(
        "INSERT INTO console_events (id, tenant_id, conversation_id, event_type, source_system, \
         external_id, created_at) VALUES ($1, $2, $3, $4, 'Agent', $5, $6)",
    )
    .bind(Uuid::now_v7())
    .bind(t.id)
    .bind(conversation)
    .bind(kind)
    .bind(Uuid::now_v7().to_string())
    .bind(at)
    .execute(&t.pool)
    .await
    .unwrap();
}

async fn close(t: &Tenant, conversation: Uuid, at: DateTime<Utc>) {
    sqlx::query("UPDATE console_conversations SET is_closed = true, closed_at = $2 WHERE id = $1")
        .bind(conversation)
        .bind(at)
        .execute(&t.pool)
        .await
        .unwrap();
    event(t, conversation, "Closed", at).await;
}

async fn reopen(t: &Tenant, conversation: Uuid, at: DateTime<Utc>) {
    sqlx::query(
        "UPDATE console_conversations SET is_closed = false, closed_at = NULL WHERE id = $1",
    )
    .bind(conversation)
    .execute(&t.pool)
    .await
    .unwrap();
    event(t, conversation, "Reopened", at).await;
}

async fn delete(t: &Tenant, table: &str, id: Uuid) {
    sqlx::query(&format!(
        "UPDATE {table} SET deleted_at = now() WHERE id = $1"
    ))
    .bind(id)
    .execute(&t.pool)
    .await
    .unwrap();
}

async fn month(t: &Tenant, token: &str) -> Value {
    t.get(token, CHAT_MONTH).await.ok().clone()
}

#[tokio::test]
#[ignore]
async fn the_licence_and_the_chat_read_tool_open_the_figures_and_an_empty_month_is_null() {
    let (t, token) = chat_tenant().await;
    t.anonymous(CHAT_MONTH).await.refused(401, "UNAUTHORIZED");
    let (_, nobody) = t.user(&[]).await;
    t.get(&nobody, CHAT_MONTH).await.refused(403, "FORBIDDEN");
    let unlicensed = Tenant::new(&["sellium-orders"]).await;
    let (_, reader) = unlicensed.user(&[READ]).await;
    unlicensed
        .get(&reader, CHAT_MONTH)
        .await
        .refused(403, "MODULE_NOT_LICENSED");

    let body = month(&t, &token).await;
    assert_eq!(body["activity"], Value::Null, "{body}");
    assert_eq!(body["firstResponse"], Value::Null, "{body}");
    assert_eq!(body["closing"], Value::Null, "{body}");
    assert_eq!(body["monthStart"], date(1), "{body}");
}

#[tokio::test]
#[ignore]
async fn chats_count_once_per_month_and_once_per_day_within_the_buenos_aires_month() {
    let (t, token) = chat_tenant().await;
    // The edges of the month and of a day.
    for (channel, at) in [
        ("Web", start() - secs(1)),
        ("Whatsapp", start()),
        ("Instagram", end() - secs(1)),
        ("TikTok", end()),
    ] {
        let c = conversation(&t, channel, at).await;
        customer(&t, c, at).await;
    }
    // One that comes back another day, and writes twice the first one.
    let back = conversation(&t, "Whatsapp", noon(2)).await;
    customer(&t, back, noon(2)).await;
    customer(&t, back, noon(2) + secs(30)).await;
    customer(&t, back, noon(3)).await;
    // 23:59:59 and 00:00:00 of Buenos Aires belong to different days.
    let night = conversation(&t, "Web", noon(2)).await;
    customer(&t, night, noon(2) + secs(12 * 3600 - 1)).await;
    let midnight = conversation(&t, "Email", noon(2)).await;
    customer(&t, midnight, noon(2) + secs(12 * 3600)).await;
    // Not counted: nobody wrote to us, a deleted chat, a deleted message.
    let outbound = conversation(&t, "Web", noon(2)).await;
    message(&t, outbound, "bot", noon(2)).await;
    let gone = conversation(&t, "Web", noon(2)).await;
    customer(&t, gone, noon(2)).await;
    delete(&t, "console_conversations", gone).await;
    let erased = conversation(&t, "Web", noon(2)).await;
    let m = customer(&t, erased, noon(2)).await;
    delete(&t, "console_messages", m).await;
    // Another tenant's chats are never counted.
    let (other, _) = chat_tenant().await;
    let c = conversation(&other, "Web", noon(2)).await;
    customer(&other, c, noon(2)).await;

    let body = month(&t, &token).await;
    let activity = &body["activity"];
    assert_eq!(activity["conversations"], 5, "{body}");
    let last = (end() - secs(1) - secs(3 * 3600))
        .format("%Y-%m-%d")
        .to_string();
    assert_eq!(
        activity["byDay"],
        json!([
            { "day": date(1), "conversations": 1 },
            { "day": date(2), "conversations": 2 },
            { "day": date(3), "conversations": 2 },
            { "day": last, "conversations": 1 },
        ]),
        "{body}"
    );
    assert_eq!(
        activity["byChannel"],
        json!([
            { "channel": "Whatsapp", "conversations": 2 },
            { "channel": "Email", "conversations": 1 },
            { "channel": "Instagram", "conversations": 1 },
            { "channel": "Web", "conversations": 1 },
        ]),
        "{body}"
    );
}

#[tokio::test]
#[ignore]
async fn the_first_answer_is_a_median_of_the_chats_that_started_this_month() {
    let (t, token) = chat_tenant().await;
    let asked = noon(2);
    // Unanswered: only an internal note, which the customer never gets.
    let silent = conversation(&t, "Web", asked).await;
    customer(&t, silent, asked).await;
    message(&t, silent, "system", asked + secs(5)).await;
    let body = month(&t, &token).await;
    assert_eq!(
        body["firstResponse"],
        json!({ "medianSeconds": null, "answered": 0, "unanswered": 1 }),
        "{body}"
    );

    // Answered by the assistant only, by a person first, and by Arconte.
    let by_bot = conversation(&t, "Web", asked).await;
    customer(&t, by_bot, asked).await;
    message(&t, by_bot, "bot", asked + secs(30)).await;
    let by_person = conversation(&t, "Web", asked).await;
    customer(&t, by_person, asked).await;
    message(&t, by_person, "human", asked + secs(60)).await;
    message(&t, by_person, "bot", asked + secs(900)).await;
    let by_arconte = conversation(&t, "Whatsapp", asked).await;
    // Something sent before the customer wrote is not an answer.
    message(&t, by_arconte, "human", asked - secs(10)).await;
    customer(&t, by_arconte, asked).await;
    message(&t, by_arconte, "arconte", asked + secs(90)).await;
    // Started last month: it wrote again, but it did not start now.
    let old = conversation(&t, "Web", start() - secs(3600)).await;
    customer(&t, old, start() - secs(3600)).await;
    customer(&t, old, asked).await;
    message(&t, old, "bot", asked + secs(1)).await;

    let body = month(&t, &token).await;
    assert_eq!(
        body["firstResponse"],
        json!({ "medianSeconds": 60, "answered": 3, "unanswered": 1 }),
        "odd count: {body}"
    );
    let fourth = conversation(&t, "Web", asked).await;
    customer(&t, fourth, asked).await;
    message(&t, fourth, "bot", asked + secs(120)).await;
    let body = month(&t, &token).await;
    assert_eq!(
        body["firstResponse"]["medianSeconds"], 75,
        "even count: {body}"
    );
    assert_eq!(body["firstResponse"]["answered"], 4, "{body}");
}

/// How the delivery of an outbound message ended.
async fn delivery(t: &Tenant, conversation: Uuid, message: Uuid, status: &str) {
    sqlx::query(
        "INSERT INTO chat_outbound_messages (id, tenant_id, conversation_id, message_id, channel, \
         status) VALUES ($1, $2, $3, $4, 'Whatsapp', $5)",
    )
    .bind(Uuid::now_v7())
    .bind(t.id)
    .bind(conversation)
    .bind(message)
    .bind(status)
    .execute(&t.pool)
    .await
    .unwrap();
}

#[tokio::test]
#[ignore]
async fn what_never_reached_the_customer_is_not_an_answer() {
    let (t, token) = chat_tenant().await;
    let asked = noon(2);
    // The first try was given up; a later one arrived.
    let retried = conversation(&t, "Whatsapp", asked).await;
    customer(&t, retried, asked).await;
    let lost = message(&t, retried, "bot", asked + secs(10)).await;
    delivery(&t, retried, lost, "dead").await;
    let arrived = message(&t, retried, "human", asked + secs(300)).await;
    delivery(&t, retried, arrived, "sent").await;
    // Nothing arrived, and it was closed: neither answered nor the assistant's.
    let never = conversation(&t, "Whatsapp", asked).await;
    customer(&t, never, asked).await;
    let lost = message(&t, never, "bot", asked + secs(10)).await;
    delivery(&t, never, lost, "dead").await;
    close(&t, never, asked + secs(600)).await;
    let body = month(&t, &token).await;
    assert_eq!(
        body["firstResponse"],
        json!({ "medianSeconds": 300, "answered": 1, "unanswered": 1 }),
        "{body}"
    );
    assert_eq!(body["closing"]["timed"], 1, "{body}");
    assert_eq!(body["closing"]["withoutPerson"], 0, "{body}");
}

/// A failed receipt of the provider leaves the row `failed` and never retried: it did not arrive,
/// whoever wrote it, and neither did one given up.
#[tokio::test]
#[ignore]
async fn a_reply_that_never_arrived_is_neither_an_answer_nor_a_person() {
    let (t, token) = chat_tenant().await;
    let asked = noon(2);
    let refused = conversation(&t, "Whatsapp", asked).await;
    customer(&t, refused, asked).await;
    let lost = message(&t, refused, "bot", asked + secs(10)).await;
    delivery(&t, refused, lost, "failed").await;
    sqlx::query(
        "UPDATE chat_outbound_messages SET next_attempt_at = '9999-12-31' WHERE message_id = $1",
    )
    .bind(lost)
    .execute(&t.pool)
    .await
    .unwrap();
    close(&t, refused, asked + secs(600)).await;
    let body = month(&t, &token).await;
    assert_eq!(
        body["firstResponse"],
        json!({ "medianSeconds": null, "answered": 0, "unanswered": 1 }),
        "{body}"
    );
    assert_eq!(body["closing"]["withoutPerson"], 0, "{body}");

    // The assistant's reply arrived; the person's, waiting or given up, never did.
    for status in ["dead", "failed"] {
        let c = conversation(&t, "Whatsapp", asked).await;
        customer(&t, c, asked).await;
        let arrived = message(&t, c, "bot", asked + secs(40)).await;
        delivery(&t, c, arrived, "sent").await;
        let lost = message(&t, c, "human", asked + secs(50)).await;
        delivery(&t, c, lost, status).await;
        close(&t, c, asked + secs(600)).await;
    }
    let body = month(&t, &token).await;
    assert_eq!(
        body["firstResponse"],
        json!({ "medianSeconds": 40, "answered": 2, "unanswered": 1 }),
        "{body}"
    );
    assert_eq!(body["closing"]["timed"], 3, "{body}");
    assert_eq!(body["closing"]["withoutPerson"], 2, "{body}");
}

/// The console only receives mail: it counts as a chat, never as one nobody answered.
#[tokio::test]
#[ignore]
async fn mail_is_a_channel_but_has_no_answer_nor_closing_figures() {
    let (t, token) = chat_tenant().await;
    let mail = conversation(&t, "Email", noon(2)).await;
    customer(&t, mail, noon(2)).await;
    close(&t, mail, noon(3)).await;
    let body = month(&t, &token).await;
    assert_eq!(body["activity"]["conversations"], 1, "{body}");
    assert_eq!(body["firstResponse"], Value::Null, "{body}");
    assert_eq!(body["closing"], Value::Null, "{body}");
}

#[tokio::test]
#[ignore]
async fn closing_counts_from_when_the_customer_wrote_and_who_answered_since() {
    let (t, token) = chat_tenant().await;
    let asked = noon(3);
    // Answered by the assistant only, closed an hour later.
    let alone = conversation(&t, "Web", asked).await;
    customer(&t, alone, asked).await;
    message(&t, alone, "bot", asked + secs(10)).await;
    close(&t, alone, asked + secs(3600)).await;
    // A person answered too.
    let helped = conversation(&t, "Web", asked).await;
    customer(&t, helped, asked).await;
    message(&t, helped, "bot", asked + secs(10)).await;
    message(&t, helped, "human", asked + secs(20)).await;
    close(&t, helped, asked + secs(7200)).await;
    // Nobody answered: not the assistant's.
    let ignored = conversation(&t, "Web", asked).await;
    customer(&t, ignored, asked).await;
    close(&t, ignored, asked + secs(10800)).await;
    let body = month(&t, &token).await;
    assert_eq!(
        body["closing"],
        json!({ "timed": 3, "medianSeconds": 7200, "withoutPerson": 1 }),
        "odd count: {body}"
    );

    // Closed last month with a person, reopened, the customer came back: only since then.
    let again = conversation(&t, "Web", start() - secs(9000)).await;
    customer(&t, again, start() - secs(9000)).await;
    message(&t, again, "human", start() - secs(8000)).await;
    close(&t, again, start() - secs(7000)).await;
    customer(&t, again, noon(4)).await;
    reopen(&t, again, noon(4) + secs(100)).await;
    message(&t, again, "bot", noon(4) + secs(200)).await;
    close(&t, again, noon(4) + secs(600)).await;
    let body = month(&t, &token).await;
    assert_eq!(
        body["closing"],
        // 600, 3600, 7200, 10800.
        json!({ "timed": 4, "medianSeconds": 5400, "withoutPerson": 2 }),
        "even count, closed twice: {body}"
    );

    // Reopened and closed again by an operator, the customer never wrote again: in neither number.
    let admin_only = conversation(&t, "Web", start() - secs(9000)).await;
    customer(&t, admin_only, start() - secs(9000)).await;
    close(&t, admin_only, start() - secs(7000)).await;
    reopen(&t, admin_only, noon(5)).await;
    close(&t, admin_only, noon(5) + secs(5)).await;
    // Not counted: open again, deleted, closed outside the month.
    let reopened = conversation(&t, "Web", asked).await;
    customer(&t, reopened, asked).await;
    close(&t, reopened, asked + secs(1)).await;
    reopen(&t, reopened, asked + secs(2)).await;
    let gone = conversation(&t, "Web", asked).await;
    customer(&t, gone, asked).await;
    close(&t, gone, asked + secs(1)).await;
    delete(&t, "console_conversations", gone).await;
    for at in [start() - secs(1), end()] {
        let c = conversation(&t, "Web", at - secs(60)).await;
        customer(&t, c, at - secs(60)).await;
        close(&t, c, at).await;
    }
    let body = month(&t, &token).await;
    assert_eq!(
        body["closing"],
        json!({ "timed": 4, "medianSeconds": 5400, "withoutPerson": 2 }),
        "{body}"
    );
    // The first instant of the month is in it.
    let first = conversation(&t, "Web", start() - secs(60)).await;
    customer(&t, first, start() - secs(60)).await;
    close(&t, first, start()).await;
    let body = month(&t, &token).await;
    assert_eq!(body["closing"]["timed"], 5, "{body}");
}
