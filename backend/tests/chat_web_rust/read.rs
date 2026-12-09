//! `GET /api/chat/messages`: ordering and cursor polling, unknown sessions, what is never shown
//! (system lines, other channels, other tenants).

use super::*;

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_unknown_session_is_an_empty_page_not_a_404() {
    let res = read(ACME, &session(), "").await;
    res.assert_status(200);
    assert_eq!(
        res.json(),
        json!({ "messages": [], "nextCursor": null, "latestCursor": null })
    );
    // a well-formed cursor of a session that does not exist is the same empty page
    let res = read(
        ACME,
        "never-used-session",
        "&since=v1.1.00000000-0000-7000-8000-000000000000",
    )
    .await;
    res.assert_status(200);
    assert!(res.messages().is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn bad_read_parameters_are_400() {
    let res = request(
        &env("TENANCY_BASE_URL"),
        Method::GET,
        ACME,
        "/api/chat/messages",
        &[],
        None,
    )
    .await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(res.pointers(), ["/sessionId"]);
    let s = session();
    let res = read(ACME, &s, "&since=garbage").await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(res.pointers(), ["/since"]);
    for limit in ["0", "201", "x"] {
        let res = read(ACME, &s, &format!("&limit={limit}")).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), ["/limit"]);
    }
    let res = read(ACME, &"s".repeat(101), "").await;
    res.assert_problem(400, "VALIDATION_ERROR");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn polling_with_the_cursor_returns_only_what_is_new_oldest_first() {
    stub::ensure();
    let s = session();
    for text in ["SILENT uno", "SILENT dos", "SILENT tres"] {
        send(ACME, &s, text, None).await.assert_status(202);
    }
    let all = read(ACME, &s, "").await;
    assert_eq!(all.contents(), ["SILENT uno", "SILENT dos", "SILENT tres"]);
    assert_eq!(all.json()["nextCursor"], Value::Null);
    let latest = all.json()["latestCursor"].as_str().unwrap().to_string();

    // paging: two, then the last one
    let page1 = read(ACME, &s, "&limit=2").await;
    assert_eq!(page1.contents(), ["SILENT uno", "SILENT dos"]);
    let next = page1.json()["nextCursor"].as_str().unwrap().to_string();
    assert_eq!(page1.json()["latestCursor"], next.as_str());
    let page2 = read(ACME, &s, &format!("&limit=2&since={next}")).await;
    assert_eq!(page2.contents(), ["SILENT tres"]);
    assert_eq!(page2.json()["nextCursor"], Value::Null);
    assert_eq!(page2.json()["latestCursor"], latest.as_str());

    // nothing new: an empty page that gives no cursor (the client keeps its own)
    let none = read(ACME, &s, &format!("&since={latest}")).await;
    assert_eq!(
        none.json(),
        json!({ "messages": [], "nextCursor": null, "latestCursor": null })
    );

    // one more message: exactly it comes back
    send(ACME, &s, "SILENT cuatro", None)
        .await
        .assert_status(202);
    let news = read(ACME, &s, &format!("&since={latest}")).await;
    assert_eq!(news.contents(), ["SILENT cuatro"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn system_lines_other_channels_and_other_tenants_are_never_returned() {
    stub::ensure();
    let s = session();
    let pool = sql().await;

    // A WhatsApp conversation of acme with the SAME session key: never read through the Web route.
    let wa_conv = Uuid::now_v7();
    let tenant = tenant_id(&pool, ACME).await;
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key) \
         VALUES ($1, $2, 'Whatsapp', $3)",
    )
    .bind(wa_conv)
    .bind(tenant)
    .bind(&s)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, sent_date, source) \
         VALUES ($1, $2, $3, 'secreto de whatsapp', true, now(), 'channel')",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(wa_conv)
    .execute(&pool)
    .await
    .unwrap();
    let res = read(ACME, &s, "").await;
    res.assert_status(200);
    assert!(
        res.messages().is_empty(),
        "the WhatsApp thread is not a web session"
    );

    // The Web conversation of the same key is separate; a needs-human bot leaves a system line.
    send(ACME, &s, "NEEDS_HUMAN quiero un asesor", None)
        .await
        .assert_status(202);
    let conv = web_conversation(ACME, &s).await.unwrap();
    assert_ne!(conv, wa_conv);
    wait_until("the bot reply", 30, || async {
        stored(conv).await.iter().any(|m| m.3 == "bot")
    })
    .await;
    let rows = stored(conv).await;
    assert!(
        rows.iter().any(|m| m.3 == "system"),
        "the needs-human note exists in the console: {rows:?}"
    );
    let thread = read(ACME, &s, "").await;
    assert_eq!(
        thread.authors(),
        ["client", "bot"],
        "system lines are not visible"
    );
    assert_eq!(
        thread.contents(),
        ["NEEDS_HUMAN quiero un asesor", "Te paso con una persona"]
    );
    assert!(!thread.text.contains("secreto"));
    assert!(!thread.text.contains("intervención humana"));

    // Another tenant with the same session id sees nothing, and keeps its own thread.
    let theirs = read(GLOBEX, &s, "").await;
    theirs.assert_status(200);
    assert!(theirs.messages().is_empty());
    send(GLOBEX, &s, "SILENT hola globex", None)
        .await
        .assert_status(202);
    assert_eq!(
        read(GLOBEX, &s, "").await.contents(),
        ["SILENT hola globex"]
    );
    let mine = read(ACME, &s, "").await;
    assert_eq!(mine.authors(), ["client", "bot"]);
    assert!(!mine.text.contains("hola globex"));
    assert_ne!(
        web_conversation(GLOBEX, &s).await.unwrap(),
        conv,
        "one conversation per tenant"
    );
}
