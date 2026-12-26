//! `POST /api/chat/send`: 202 at once, the bot reply later in GET, idempotency, HITL, licence,
//! validation.

use super::*;
use std::time::{Duration, Instant};

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn send_answers_202_at_once_and_the_bot_reply_shows_up_later_in_get() {
    stub::ensure();
    let session = session();
    // The stand-in n8n takes 2.5 s on SLOW and the batch window is 2 s: an answer that waited for
    // the bot could not come back in under 4.5 s.
    let started = Instant::now();
    let res = send(ACME, &session, "SLOW hola web", Some("key-bot-1")).await;
    let took = started.elapsed();
    res.assert_status(202);
    assert!(took < Duration::from_millis(1500), "send took {took:?}");

    let conv = web_conversation(ACME, &session)
        .await
        .expect("conversation");
    let rows = stored(conv).await;
    assert_eq!(rows.len(), 1, "only the visitor's message exists yet");
    assert_eq!(
        res.json(),
        json!({
            "conversationId": conv,
            "messageId": rows[0].0,
            "status": "queued",
            "humanInTheLoop": false,
        })
    );
    assert_eq!(
        (
            rows[0].1.as_str(),
            rows[0].2,
            rows[0].3.as_str(),
            rows[0].4.as_deref()
        ),
        ("SLOW hola web", true, "channel", Some("key-bot-1"))
    );

    // Right after the 202 the history has the visitor's own message and nothing else.
    let first = read(ACME, &session, "").await;
    first.assert_status(200);
    let messages = first.messages();
    assert_eq!(messages.len(), 1);
    let mut mine = messages[0].clone();
    let created = mine["createdAt"].as_str().expect("createdAt").to_string();
    chrono::DateTime::parse_from_rfc3339(&created).expect("RFC 3339 createdAt");
    mine["createdAt"] = Value::Null;
    assert_eq!(
        mine,
        json!({
            "id": rows[0].0, "sessionId": session, "channel": "Web", "direction": "inbound",
            "author": "client", "content": "SLOW hola web", "displayName": null,
            "createdAt": null,
        })
    );

    // The bot answers through the queue; its reply is a stored message, so it shows in GET even
    // though the dispatcher is off on this server.
    wait_until("the bot reply in GET", 30, || async {
        read(ACME, &session, "").await.messages().len() == 2
    })
    .await;
    let thread = read(ACME, &session, "").await;
    assert_eq!(thread.authors(), ["client", "bot"]);
    assert_eq!(thread.contents(), ["SLOW hola web", "echo: SLOW hola web"]);
    let reply = &thread.messages()[1];
    assert_eq!(reply["direction"], "outbound");
    assert_eq!(reply["displayName"], "AI Agent");
    assert_eq!(
        outbox_channels(conv).await,
        ["Web"],
        "the reply has its outbox row for the dispatcher, which marks Web sent without a call"
    );

    // What the bot received for a Web conversation (D59): channel Web, waId = the session id.
    let calls = stub::calls_for(&conv.to_string());
    assert_eq!(calls.len(), 1);
    let mut sent = calls[0].clone();
    let body = sent.as_object_mut().unwrap();
    assert!(body.remove("turnPass").is_some_and(|p| p.is_string()));
    assert_eq!(
        body.remove("apiUrl"),
        Some(json!("http://acme.localhost:3000"))
    );
    // The company's choice of person and assistant goes too (chat_ingest_rust says which values).
    assert!(body.remove("assistantUserId").is_some());
    assert!(body.remove("botId").is_some());
    assert_eq!(
        sent,
        json!({
            "waId": session,
            "displayName": null,
            "wamids": ["key-bot-1"],
            "userMsg": "SLOW hola web",
            "adjuntos": [],
            "businessPhoneNumberId": null,
            "channel": "Web",
            "conversationId": conv,
            "tenant": "acme",
            "entorno": "prod",
        })
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn a_replayed_idempotency_key_stores_and_calls_the_bot_once() {
    stub::ensure();
    let session = session();
    let first = send(ACME, &session, "hola idem", Some("idem-key-1")).await;
    first.assert_status(202);
    // A retry with the same key, even with other text, changes nothing and answers the same ids.
    let retry = send(ACME, &session, "otro texto", Some("idem-key-1")).await;
    retry.assert_status(202);
    assert_eq!(retry.json(), first.json());

    let conv = web_conversation(ACME, &session).await.unwrap();
    wait_for_bot_job_done(conv).await;
    let rows = stored(conv).await;
    assert_eq!(
        rows.len(),
        2,
        "one visitor message and one bot reply: {rows:?}"
    );
    assert_eq!(rows[0].1, "hola idem");
    assert_eq!(rows[0].4.as_deref(), Some("idem-key-1"));
    assert_eq!(bot_jobs(conv).await, [("done".to_string(), 1)]);
    let calls = stub::calls_for(&conv.to_string());
    assert_eq!(calls.len(), 1, "the bot was called once");
    assert_eq!(calls[0]["wamids"], json!(["idem-key-1"]));

    // The same key in ANOTHER session is another message.
    let other = super::session();
    let res = send(ACME, &other, "hola idem", Some("idem-key-1")).await;
    res.assert_status(202);
    assert_ne!(res.json()["messageId"], first.json()["messageId"]);
    let other_conv = web_conversation(ACME, &other).await.unwrap();
    assert_eq!(stored(other_conv).await.len(), 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn parallel_sends_with_one_key_store_one_message_and_without_a_key_each_is_new() {
    stub::ensure();
    let session = session();
    let key = format!("par-{}", Uuid::now_v7());
    let mut handles = Vec::new();
    for _ in 0..5 {
        let (s, k) = (session.clone(), key.clone());
        handles.push(tokio::spawn(async move {
            send(ACME, &s, "SILENT en paralelo", Some(&k)).await
        }));
    }
    let mut ids = std::collections::BTreeSet::new();
    for h in handles {
        let res = h.await.unwrap();
        res.assert_status(202);
        ids.insert(res.json()["messageId"].as_str().unwrap().to_string());
    }
    assert_eq!(ids.len(), 1, "every racer got the same message id");
    let conv = web_conversation(ACME, &session).await.unwrap();
    assert_eq!(stored(conv).await.len(), 1);
    assert_eq!(conversations(ACME, &session).await.len(), 1);

    // No header (or an empty one): the server makes up an id, so two identical texts are two
    // messages.
    let plain = super::session();
    send(ACME, &plain, "SILENT igual", None)
        .await
        .assert_status(202);
    send(ACME, &plain, "SILENT igual", Some(""))
        .await
        .assert_status(202);
    let rows = stored(web_conversation(ACME, &plain).await.unwrap()).await;
    assert_eq!(rows.len(), 2);
    let ids: Vec<&str> = rows.iter().map(|r| r.4.as_deref().unwrap()).collect();
    assert!(ids.iter().all(|i| i.starts_with("web-")) && ids[0] != ids[1]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn a_conversation_a_person_has_gets_no_bot_and_the_operator_reply_shows_in_get() {
    stub::ensure();
    let session = session();
    send(ACME, &session, "SILENT uno", None)
        .await
        .assert_status(202);
    let conv = web_conversation(ACME, &session).await.unwrap();
    wait_for_bot_job_done(conv).await;
    assert_eq!(stub::calls_for(&conv.to_string()).len(), 1);

    // An operator takes control (HITL) through the console API.
    let token = admin(ACME).await;
    let take = api(
        Method::PUT,
        ACME,
        &format!("/api/chat/conversations/{conv}/human-in-the-loop"),
        &token,
        Some(json!({ "isHumanInTheLoop": true })),
    )
    .await;
    take.assert_status(200);

    let jobs_before = bot_jobs(conv).await;
    let res = send(ACME, &session, "SILENT dos", None).await;
    res.assert_status(202);
    assert_eq!(res.json()["humanInTheLoop"], true);
    assert_eq!(res.json()["status"], "queued");
    assert_eq!(
        bot_jobs(conv).await,
        jobs_before,
        "no bot job was enqueued for a human's conversation"
    );
    // longer than the 2 s batch window: a job would have fired by now
    tokio::time::sleep(Duration::from_millis(3000)).await;
    assert_eq!(stub::calls_for(&conv.to_string()).len(), 1, "no bot call");
    assert_eq!(stored(conv).await.len(), 2, "the message was still stored");

    // The operator answers; the visitor reads it with the next poll.
    api(
        Method::POST,
        ACME,
        &format!("/api/chat/conversations/{conv}/messages"),
        &token,
        Some(json!({ "text": "Hola, soy una persona" })),
    )
    .await
    .assert_status(201);
    let thread = read(ACME, &session, "").await;
    assert_eq!(thread.authors(), ["client", "client", "human"]);
    assert_eq!(
        thread.contents(),
        ["SILENT uno", "SILENT dos", "Hola, soy una persona"]
    );
    assert_eq!(thread.messages()[2]["direction"], "outbound");

    // Needs-human has the same effect as HITL: the message is stored, no bot.
    let flagged = super::session();
    send(ACME, &flagged, "SILENT a", None)
        .await
        .assert_status(202);
    let fconv = web_conversation(ACME, &flagged).await.unwrap();
    wait_for_bot_job_done(fconv).await;
    sqlx::query("UPDATE console_conversations SET needs_human_intervention = true WHERE id = $1")
        .bind(fconv)
        .execute(&sql().await)
        .await
        .unwrap();
    let res = send(ACME, &flagged, "SILENT b", None).await;
    res.assert_status(202);
    assert_eq!(res.json()["humanInTheLoop"], true);
    assert_eq!(bot_jobs(fconv).await.len(), 1, "no second job");
    assert_eq!(stored(fconv).await.len(), 2);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn the_visitors_name_fills_a_missing_one_and_never_replaces_it() {
    stub::ensure();
    let session = session();
    let mut b = body(&session, "SILENT nombre");
    b["displayName"] = json!("Visitante Uno");
    send_to(&env("TENANCY_BASE_URL"), ACME, &b, &[])
        .await
        .assert_status(202);
    let mut b = body(&session, "SILENT otra vez");
    b["displayName"] = json!("Otro Nombre");
    send_to(&env("TENANCY_BASE_URL"), ACME, &b, &[])
        .await
        .assert_status(202);
    let conv = web_conversation(ACME, &session).await.unwrap();
    let name: Option<String> =
        sqlx::query_scalar("SELECT display_name FROM console_conversations WHERE id = $1")
            .bind(conv)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(name.as_deref(), Some("Visitante Uno"));
    let thread = read(ACME, &session, "").await;
    assert_eq!(thread.messages()[0]["displayName"], "Visitante Uno");
    assert_eq!(thread.messages()[1]["displayName"], "Otro Nombre");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn invalid_bodies_are_400_and_store_nothing() {
    let main = env("TENANCY_BASE_URL");
    let session = session();
    let cases: Vec<(&str, Value, &str)> = vec![
        ("empty text", body(&session, ""), "/chatInput"),
        ("blank text", body(&session, "  \n\t "), "/chatInput"),
        (
            "oversized text",
            body(&session, &"a".repeat(20_001)),
            "/chatInput",
        ),
        ("NUL in text", body(&session, "hola\u{0}chau"), "/chatInput"),
        ("empty session", body("", "hola"), "/sessionId"),
        (
            "oversized session",
            body(&"s".repeat(101), "hola"),
            "/sessionId",
        ),
        ("control in session", body("a\nb", "hola"), "/sessionId"),
        (
            "other channel",
            json!({ "sessionId": session, "channel": "Whatsapp", "chatInput": "hola" }),
            "/channel",
        ),
        (
            "blank name",
            json!({ "sessionId": session, "channel": "Web", "chatInput": "hola", "displayName": " " }),
            "/displayName",
        ),
    ];
    for (what, b, pointer) in cases {
        let res = send_to(&main, ACME, &b, &[]).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer], "{what}");
    }
    // not JSON / a missing member
    let res = request(
        &main,
        Method::POST,
        ACME,
        "/api/chat/send",
        &[],
        Some(b"not json".to_vec()),
    )
    .await;
    res.assert_problem(400, "VALIDATION_ERROR");
    let res = send_to(&main, ACME, &json!({ "sessionId": session }), &[]).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    // bad Idempotency-Key
    for key in ["with space".to_string(), "k".repeat(201)] {
        let res = send_to(
            &main,
            ACME,
            &body(&session, "hola"),
            &[("idempotency-key", key)],
        )
        .await;
        res.assert_problem(400, "VALIDATION_ERROR");
    }
    // the limit itself is accepted
    let edge = super::session();
    send(ACME, &edge, &format!("SILENT {}", "a".repeat(19_993)), None)
        .await
        .assert_status(202);

    assert!(
        conversations(ACME, &session).await.is_empty(),
        "no rejected request created a conversation"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_unlicensed_tenant_gets_403_and_nothing_is_stored() {
    // Restores the licence(s) even if an assertion below fails or panics.
    let _licence_0 = licence_guard::LicenceGuard::new("globex", "sellium-chat");
    let pool = sql().await;
    let tenant = tenant_id(&pool, GLOBEX).await;
    let set = |licensed: bool| {
        let pool = pool.clone();
        async move {
            let sql = if licensed {
                "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'sellium-chat') ON CONFLICT DO NOTHING"
            } else {
                "DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'sellium-chat'"
            };
            sqlx::query(sql).bind(tenant).execute(&pool).await.unwrap();
        }
    };
    let session = session();
    set(false).await;
    let sent = send(GLOBEX, &session, "hola sin licencia", None).await;
    let read_back = read(GLOBEX, &session, "").await;
    set(true).await; // restored before asserting, so a failure cannot leave globex unlicensed
    sent.assert_problem(403, "MODULE_NOT_LICENSED");
    read_back.assert_problem(403, "MODULE_NOT_LICENSED");
    assert!(conversations(GLOBEX, &session).await.is_empty());

    // Licensed again, the same call works, and acme's licence was never involved.
    send(GLOBEX, &session, "SILENT con licencia", None)
        .await
        .assert_status(202);
    assert!(web_conversation(GLOBEX, &session).await.is_some());
}
