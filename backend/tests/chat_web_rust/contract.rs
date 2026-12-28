//! The contract of the chat without a channel key (Bravik's widget, S32: «Dejarlo como está»),
//! pinned answer by answer. It passed before the web channels existed and must keep passing.

use super::*;

fn keys(value: &Value) -> Vec<String> {
    let mut keys: Vec<String> = value.as_object().unwrap().keys().cloned().collect();
    keys.sort();
    keys
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn a_request_without_a_channel_key_keeps_the_contract_it_had() {
    stub::ensure();
    // Any session id the widget sends, without a name, unknown members ignored.
    let s = format!("legacy-{}", &session()[..8]);
    let body = json!({ "sessionId": s, "chatInput": "  SILENT hola  ", "somethingElse": 1 });
    let res = send_to(&env("TENANCY_BASE_URL"), ACME, &body, &[]).await;
    res.assert_status(202);
    let conv = web_conversation(ACME, &s).await.expect("conversation");
    let rows = stored(conv).await;
    assert_eq!(rows[0].1, "SILENT hola");
    assert_eq!(
        res.json(),
        json!({ "conversationId": conv, "messageId": rows[0].0, "status": "queued",
                "humanInTheLoop": false })
    );
    let line: Option<Uuid> =
        sqlx::query_scalar("SELECT channel_line_id FROM console_conversations WHERE id = $1")
            .bind(conv)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(line, None, "no channel line is recorded");

    let page = read(ACME, &s, "").await;
    page.assert_status(200);
    assert_eq!(
        keys(&page.json()),
        ["latestCursor", "messages", "nextCursor"]
    );
    let message = &page.messages()[0];
    assert_eq!(
        keys(message),
        [
            "author",
            "channel",
            "content",
            "createdAt",
            "direction",
            "displayName",
            "id",
            "sessionId"
        ]
    );
    assert_eq!(message["displayName"], Value::Null);

    read(ACME, &session(), "").await.assert_status(200);
    let empty = read(ACME, "never-written", "").await;
    assert_eq!(
        empty.json(),
        json!({ "messages": [], "nextCursor": null, "latestCursor": null })
    );
    send_to(
        &env("TENANCY_BASE_URL"),
        ACME,
        &json!({ "sessionId": s, "chatInput": " " }),
        &[],
    )
    .await
    .assert_problem(400, "VALIDATION_ERROR");
}
