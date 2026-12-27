//! What happened on each number (S31): the figures of the list and the latest messages of a line.

use chrono::{DateTime, Datelike, TimeZone, Utc};

use super::*;

/// The 1st at 00:00 of the running month in Buenos Aires (UTC-3).
fn month_start() -> DateTime<Utc> {
    let local = Utc::now() - chrono::Duration::hours(3);
    Utc.with_ymd_and_hms(local.year(), local.month(), 1, 3, 0, 0)
        .unwrap()
}

/// Only people answer on it: the stand-in assistant would answer a chat while a test counts.
async fn line(token: &str) -> (String, String) {
    let external = unique("pn");
    let body =
        json!({ "channel": "Whatsapp", "externalLineId": external, "displayName": "Figures" });
    let path = format!("{CHANNELS}/lines");
    let res = api(Method::POST, ACME, &path, Some(token), Some(body)).await;
    res.assert_status(201);
    let id = res.body["id"].as_str().unwrap().to_string();
    let people = Some(json!({ "responder": "people" }));
    api(
        Method::PATCH,
        ACME,
        &format!("{path}/{id}"),
        Some(token),
        people,
    )
    .await
    .assert_status(200);
    (id, external)
}

/// A customer's text through Meta's webhook; returns the chat.
async fn inbound(line: &str, from: &str, wamid: &str, text: &str, sent: DateTime<Utc>) -> Uuid {
    let message = json!([{ "from": from, "id": wamid, "timestamp": sent.timestamp().to_string(),
        "type": "text", "text": { "body": text } }]);
    post_event(ACME, &envelope(line, message, json!([])))
        .await
        .assert_status(200);
    sqlx::query_scalar(
        "SELECT conversation_id FROM console_messages WHERE external_id = $1 AND is_inbound",
    )
    .bind(wamid)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

/// An answer of the assistant, as its flow stores it.
async fn assistant_answer(conversation: Uuid) {
    sqlx::query(
        "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, \
            is_agent_message, sent_date, source) \
         SELECT $2, tenant_id, id, 'bot', false, true, clock_timestamp(), 'bot' \
         FROM console_conversations WHERE id = $1",
    )
    .bind(conversation)
    .bind(Uuid::now_v7())
    .execute(&sql().await)
    .await
    .unwrap();
}

/// A person's answer through the console.
async fn person_answer(conversation: Uuid) -> String {
    sqlx::query("UPDATE console_conversations SET is_human_in_the_loop = true WHERE id = $1")
        .bind(conversation)
        .execute(&sql().await)
        .await
        .unwrap();
    let tag = unique("answer");
    reply(ACME, conversation, &tag).await.assert_status(201);
    wait_status(conversation, &tag, "sent").await;
    tag
}

async fn figures(token: &str, line: &str) -> Value {
    let res = api(Method::GET, ACME, CHANNELS, Some(token), None).await;
    res.assert_status(200);
    res.body["figures"]
        .as_array()
        .unwrap_or_else(|| panic!("no figures: {}", res.body))
        .iter()
        .find(|f| f["lineId"] == line)
        .cloned()
        .unwrap_or_else(|| panic!("no figures for {line}"))
}

/// `(conversations, answeredByAssistant, answeredByPerson, unanswered)`.
fn counts(f: &Value) -> (u64, u64, u64, u64) {
    let n = |k: &str| f[k].as_u64().unwrap_or_else(|| panic!("{k}: {f}"));
    (
        n("conversationsThisMonth"),
        n("answeredByAssistant"),
        n("answeredByPerson"),
        n("unanswered"),
    )
}

fn last(f: &Value) -> Option<i64> {
    f["lastCustomerMessageAt"]
        .as_str()
        .map(|s| DateTime::parse_from_rfc3339(s).unwrap().timestamp())
}

async fn messages(token: &str, line: &str, query: &str) -> Vec<Value> {
    let path = format!("{CHANNELS}/lines/{line}/messages{query}");
    let res = api(Method::GET, ACME, &path, Some(token), None).await;
    res.assert_status(200);
    res.body["messages"].as_array().unwrap().clone()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn one_customer_on_two_numbers_counts_once_in_each_and_the_past_does_not_move() {
    ensure_setup().await;
    let t = admin(ACME).await;
    disable_lines(ACME, &t).await;
    let ((a, pa), (b, pb)) = (line(&t).await, line(&t).await);
    assert_eq!(counts(&figures(&t, &a).await), (0, 0, 0, 0));
    assert_eq!(last(&figures(&t, &a).await), None);

    let now = Utc::now();
    let from = wa_id();
    let at = |secs: i64| now - chrono::Duration::seconds(secs);
    let chat = inbound(&pa, &from, &unique("wamid.a1"), "uno", at(60)).await;
    inbound(&pa, &from, &unique("wamid.a2"), "dos", at(50)).await;
    person_answer(chat).await;
    let before = figures(&t, &a).await;
    assert_eq!(counts(&before), (1, 0, 1, 0));
    assert_eq!(last(&before), Some(at(50).timestamp()));

    // The customer moves to the other number: the first one keeps what happened on it.
    // Written after that reply: Meta's time is in whole seconds, so a second is let pass.
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    let moved = Utc::now();
    let switch = unique("wamid.b1");
    assert_eq!(inbound(&pb, &from, &switch, "tres", moved).await, chat);
    assert_eq!(figures(&t, &a).await, before);
    let on_b = figures(&t, &b).await;
    assert_eq!(counts(&on_b), (1, 0, 0, 1));
    assert_eq!(last(&on_b), Some(moved.timestamp()));

    // Meta delivering the same message again, even naming the other number, changes nothing.
    inbound(&pa, &from, &switch, "tres", moved).await;
    assert_eq!(figures(&t, &a).await, before);
    assert_eq!(figures(&t, &b).await, on_b);

    // An assistant answer now leaves from the chat's number.
    assistant_answer(chat).await;
    assert_eq!(counts(&figures(&t, &b).await), (1, 1, 0, 0));
    assert_eq!(figures(&t, &a).await, before);

    // A late old message keeps its own number although the chat does not move back.
    let late = wa_id();
    let other = inbound(&pb, &late, &unique("wamid.l1"), "hoy", now).await;
    inbound(&pa, &late, &unique("wamid.l0"), "antes", at(40)).await;
    let current: Uuid =
        sqlx::query_scalar("SELECT channel_line_id FROM console_conversations WHERE id = $1")
            .bind(other)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(current.to_string(), b);
    assert_eq!(counts(&figures(&t, &a).await), (2, 0, 1, 1));
    assert_eq!(last(&figures(&t, &a).await), Some(at(40).timestamp()));

    let seen = messages(&t, &a, "").await;
    let texts: Vec<_> = seen.iter().map(|m| m["text"].as_str().unwrap()).collect();
    assert_eq!(texts, ["antes", "dos", "uno"]);
    assert_eq!(seen[0]["answeredBy"], Value::Null);
    assert_eq!(seen[1]["answeredBy"], "person");
    // No profile name came with the message: the console shows the number, and so does this.
    assert_eq!(seen[1]["sender"], from.as_str());
    assert_eq!(seen[1]["conversationId"], chat.to_string().as_str());
    let at_of = |m: &Value| DateTime::parse_from_rfc3339(m["at"].as_str().unwrap()).unwrap();
    assert_eq!(at_of(&seen[1]).timestamp(), at(50).timestamp());
    let on_b = messages(&t, &b, "").await;
    let found = on_b.iter().find(|m| m["text"] == "tres").unwrap();
    assert_eq!(found["answeredBy"], "assistant");
    assert_eq!(messages(&t, &a, "?limit=1").await, seen[..1]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn the_month_is_the_buenos_aires_one_and_messages_without_a_line_follow_the_chat() {
    ensure_setup().await;
    let t = admin(ACME).await;
    disable_lines(ACME, &t).await;
    let (a, pa) = line(&t).await;
    let start = month_start();
    let second = chrono::Duration::seconds(1);

    let old = wa_id();
    let last_month = inbound(&pa, &old, &unique("wamid.o"), "viejo", start - second).await;
    let seen = figures(&t, &a).await;
    assert_eq!(counts(&seen), (0, 0, 0, 0));
    assert_eq!(last(&seen), Some((start - second).timestamp()));

    inbound(&pa, &wa_id(), &unique("wamid.n"), &"x".repeat(500), start).await;
    assert_eq!(counts(&figures(&t, &a).await), (1, 0, 0, 1));
    let excerpt = messages(&t, &a, "").await[0]["text"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(excerpt, "x".repeat(200));

    // Stored before lines were recorded on messages: it counts for the chat's number.
    let wamid = unique("wamid.legacy");
    inbound(&pa, &old, &wamid, "sin numero", Utc::now()).await;
    sqlx::query("UPDATE console_messages SET channel_line_id = NULL WHERE conversation_id = $1")
        .bind(last_month)
        .execute(&sql().await)
        .await
        .unwrap();
    let seen = figures(&t, &a).await;
    assert_eq!(counts(&seen), (2, 0, 0, 2));
    assert!(last(&seen) > Some(start.timestamp()));
    let texts: Vec<_> = messages(&t, &a, "")
        .await
        .iter()
        .map(|m| {
            m["text"]
                .as_str()
                .unwrap()
                .chars()
                .take(10)
                .collect::<String>()
        })
        .collect();
    assert_eq!(texts, ["sin numero", "xxxxxxxxxx", "viejo"]);

    // A reply that did not arrive is not an answer.
    person_answer(last_month).await;
    assert_eq!(counts(&figures(&t, &a).await), (2, 0, 1, 1));
    sqlx::query("UPDATE chat_outbound_messages SET status = 'dead' WHERE conversation_id = $1")
        .bind(last_month)
        .execute(&sql().await)
        .await
        .unwrap();
    assert_eq!(counts(&figures(&t, &a).await), (2, 0, 0, 2));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn an_answer_from_the_other_number_answers_the_chat_on_both() {
    ensure_setup().await;
    let t = admin(ACME).await;
    disable_lines(ACME, &t).await;
    let ((a, pa), (b, pb)) = (line(&t).await, line(&t).await);
    let from = wa_id();
    let now = Utc::now();
    let at = |secs: i64| now - chrono::Duration::seconds(secs);
    let chat = inbound(&pa, &from, &unique("wamid.x1"), "por A", at(30)).await;
    assert_eq!(
        inbound(&pb, &from, &unique("wamid.x2"), "por B", at(20)).await,
        chat
    );
    assert_eq!(counts(&figures(&t, &a).await), (1, 0, 0, 1));

    // The reply leaves from the chat's number (B): nobody is left waiting on A either.
    person_answer(chat).await;
    assert_eq!(counts(&figures(&t, &a).await), (1, 0, 1, 0));
    assert_eq!(counts(&figures(&t, &b).await), (1, 0, 1, 0));
    assert_eq!(messages(&t, &a, "").await[0]["answeredBy"], "person");
    assert_eq!(messages(&t, &b, "").await[0]["answeredBy"], "person");
}
