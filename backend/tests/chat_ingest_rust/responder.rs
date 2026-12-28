//! Who answers on each line (S30): the line of the customer's last message decides.

use super::*;

const PEOPLE_ONLY: &str = "CHANNEL_ATTENDED_BY_PEOPLE";

/// `(line id, phone_number_id)` of a new line.
async fn line(token: &str) -> (String, String) {
    let external = new_line(ACME).await;
    let res = api(Method::GET, ACME, CHANNELS, Some(token), None).await;
    res.assert_status(200);
    let lines = res.json()["lines"].as_array().unwrap().clone();
    let line = lines
        .iter()
        .find(|l| l["externalLineId"] == external.as_str())
        .unwrap();
    assert_eq!(line["responder"], "assistant", "the default");
    (line["id"].as_str().unwrap().to_string(), external)
}

async fn patch(token: &str, id: &str, body: Value) -> Res {
    let path = format!("{CHANNELS}/lines/{id}");
    api(Method::PATCH, ACME, &path, Some(token), Some(body)).await
}

async fn people(token: &str) -> (String, String) {
    let (id, external) = line(token).await;
    patch(token, &id, json!({ "responder": "people" }))
        .await
        .assert_status(200);
    (id, external)
}

async fn write(line: &str, wa: &str, text: &str) -> Uuid {
    deliver(ACME, &inbound(line, wa, &wamid(), text, "Cliente"))
        .await
        .assert_status(200);
    conversation(ACME, wa).await.unwrap().id
}

/// `(a person has it, it waits for one)`.
async fn flags(conversation: Uuid) -> (bool, bool) {
    sqlx::query_as(
        "SELECT is_human_in_the_loop, needs_human_intervention FROM console_conversations \
         WHERE id = $1",
    )
    .bind(conversation)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

async fn bot_texts(conversation: Uuid) -> Vec<String> {
    let all = messages(conversation).await;
    all.into_iter()
        .filter(|m| m.2 == "bot")
        .map(|m| m.0)
        .collect()
}

async fn jobs_done(conversation: Uuid) {
    wait_until("the bot jobs to finish", 30, || async move {
        bot_jobs(conversation).await.iter().all(|j| j.0 == "done")
    })
    .await;
}

async fn called(conversation: Uuid) {
    wait_until("the bot to be called", 30, || async move {
        !stub::calls_for(&conversation.to_string()).is_empty()
    })
    .await;
}

async fn console(token: &str, conversation: Uuid, method: Method, what: &str, body: Value) -> Res {
    let path = format!("/api/chat/conversations/{conversation}/{what}");
    api(method, ACME, &path, Some(token), Some(body)).await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn who_answers_is_changed_through_the_line_and_audited() {
    let t = admin(ACME).await;
    let (id, _) = line(&t).await;
    for bad in [json!("robot"), Value::Null, json!(1)] {
        patch(&t, &id, json!({ "responder": bad }))
            .await
            .assert_status(400);
    }
    let res = patch(&t, &id, json!({ "responder": "people" })).await;
    res.assert_status(200);
    assert_eq!(res.json()["responder"], "people");
    let (before, after): (String, String) = sqlx::query_as(
        "SELECT before::text, after::text FROM setup_audit_trail \
         WHERE target_key = $1 AND action = 'update'",
    )
    .bind(&id)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert!(before.contains("assistant") && after.contains("people"));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn only_a_whatsapp_line_chooses_who_answers() {
    let t = admin(ACME).await;
    // A web line from before web chats had a key: nothing is received by it.
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO channel_lines (id, tenant_id, channel, provider, external_line_id, \
            display_name) \
         SELECT $1, id, 'Web', 'meta_cloud', $2, 'Web' FROM tenants WHERE slug = 'acme'",
    )
    .bind(id)
    .bind(unique("web"))
    .execute(&sql().await)
    .await
    .unwrap();
    let id = id.to_string();
    for responder in ["people", "assistant"] {
        let res = patch(&t, &id, json!({ "responder": responder })).await;
        res.assert_status(400);
        assert_eq!(res.json()["errors"][0]["pointer"], "/responder");
    }
    let res = patch(&t, &id, json!({ "displayName": "Web 2" })).await;
    res.assert_status(200);
    assert_eq!(res.json()["responder"], "assistant");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn on_a_people_line_the_chat_waits_for_a_person_and_cannot_be_given_back() {
    let t = admin(ACME).await;
    let (_, people_line) = people(&t).await;
    let wa = wa_id();
    let conv = write(&people_line, &wa, "hola").await;
    assert_eq!(flags(conv).await, (false, true));
    assert_eq!(bot_jobs(conv).await, vec![]);
    let notes = messages(conv).await;
    assert!(
        notes.iter().any(|m| m.0.contains("solo personas")),
        "{notes:?}"
    );

    let refused = async |method, what: &str, body| {
        let res = console(&t, conv, method, what, body).await;
        res.assert_status(409);
        assert_eq!(res.json()["code"], PEOPLE_ONLY, "{}", res.text);
    };
    refused(Method::POST, "discard", json!({})).await;
    let take = json!({ "isHumanInTheLoop": true });
    console(&t, conv, Method::PUT, "human-in-the-loop", take)
        .await
        .assert_status(200);
    let back = json!({ "isHumanInTheLoop": false });
    refused(Method::PUT, "human-in-the-loop", back).await;
    assert!(flags(conv).await.0);

    // Writing to an assistant line does not take the chat from the person.
    let (_, assistant_line) = line(&t).await;
    write(&assistant_line, &wa, "sigo por acá").await;
    assert!(flags(conv).await.0);
    assert_eq!(bot_jobs(conv).await, vec![]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_assistant_answers_again_on_an_assistant_line_if_nobody_took_the_chat() {
    let t = admin(ACME).await;
    let (_, people_line) = people(&t).await;
    let (_, assistant_line) = line(&t).await;
    let wa = wa_id();
    let conv = write(&people_line, &wa, "hola").await;
    write(&assistant_line, &wa, "hola de nuevo").await;
    wait_for_bot_message(conv).await;
    assert_eq!(flags(conv).await, (false, false));

    // A chat somebody else asked a person for stays waiting.
    let other = wa_id();
    let conv = write(&assistant_line, &other, "NEEDS_HUMAN").await;
    jobs_done(conv).await;
    write(&people_line, &other, "hola").await;
    write(&assistant_line, &other, "hola").await;
    assert_eq!(flags(conv).await, (false, true));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_change_to_people_stops_a_queued_and_a_running_answer() {
    let t = admin(ACME).await;
    for running in [false, true] {
        let (id, external) = line(&t).await;
        let conv = write(&external, &wa_id(), "SLOW hola").await;
        if running {
            called(conv).await;
        }
        patch(&t, &id, json!({ "responder": "people" }))
            .await
            .assert_status(200);
        jobs_done(conv).await;
        assert_eq!(bot_texts(conv).await, Vec::<String>::new(), "{running}");
        assert_eq!(flags(conv).await, (false, true), "{running}");
        let calls = stub::calls_for(&conv.to_string()).len();
        assert_eq!(calls, usize::from(running));
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_bot_is_told_the_number_the_answer_will_leave_from() {
    let t = admin(ACME).await;
    let ((_, a), (_, b)) = (line(&t).await, line(&t).await);
    let wa = wa_id();
    let conv = write(&a, &wa, "uno").await;
    write(&b, &wa, "dos").await;
    called(conv).await;
    let calls = stub::calls_for(&conv.to_string());
    assert_eq!(calls[0]["businessPhoneNumberId"], b.as_str(), "{calls:?}");
    jobs_done(conv).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_answer_being_prepared_leaves_from_the_number_the_customer_wrote_to_meanwhile() {
    let t = admin(ACME).await;
    let ((_, a), (b_id, b)) = (line(&t).await, line(&t).await);
    let wa = wa_id();
    let conv = write(&a, &wa, "SLOW uno").await;
    called(conv).await;
    assert_eq!(bot_texts(conv).await, Vec::<String>::new());
    write(&b, &wa, "dos").await;
    wait_for_bot_message(conv).await;
    let first: String = sqlx::query_scalar(
        "SELECT o.channel_line_id::text FROM chat_outbound_messages o \
         WHERE o.conversation_id = $1 ORDER BY o.created_at LIMIT 1",
    )
    .bind(conv)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(first, b_id);
    jobs_done(conv).await;
}
