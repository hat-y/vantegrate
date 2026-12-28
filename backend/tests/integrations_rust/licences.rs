//! Channels are managed with `sellium-chat` or `arconte` (S31): a company with only Arconte gets
//! its invoices by WhatsApp. The messages of a line follow the console's rule (L19). The tests run
//! one at a time: they change the licences of `globex` and put them back.

use super::*;

/// Sets exactly `modules` for `slug` and returns the ones it had.
async fn license(slug: &str, modules: &[String]) -> Vec<String> {
    let pool = sql().await;
    let tenant = tenant_id(&pool, slug).await;
    let had =
        sqlx::query_scalar("DELETE FROM tenant_modules WHERE tenant_id = $1 RETURNING module_key")
            .bind(tenant)
            .fetch_all(&pool)
            .await
            .unwrap();
    for module in modules {
        sqlx::query("INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, $2)")
            .bind(tenant)
            .bind(module)
            .execute(&pool)
            .await
            .unwrap();
    }
    had
}

/// Every management call on the line `id`, with its answer.
async fn managed(h: &str, token: &str, id: &str) -> Vec<(String, Res)> {
    let line = format!("{BASE}/lines/{id}");
    let new = json!({ "channel": "Whatsapp", "externalLineId": phone_id(), "displayName": "L" });
    let mut calls = vec![
        (Method::GET, BASE.to_string(), None),
        (Method::POST, format!("{BASE}/lines"), Some(new)),
        (
            Method::PATCH,
            line.clone(),
            Some(json!({ "displayName": "FAKE licence" })),
        ),
    ];
    for operation in ["connect", "test", "disconnect", "manual"] {
        calls.push((Method::POST, format!("{line}/{operation}"), None));
    }
    let mut answers = Vec::new();
    for (method, path, body) in calls {
        let name = format!("{method} {path}");
        answers.push((name, call(method, h, &path, Some(token), body).await));
    }
    answers
}

/// A chat on the line `id` with one customer message `text`, with a document or without.
async fn chat(slug: &str, id: Uuid, text: &str, document: bool) {
    let pool = sql().await;
    let tenant = tenant_id(&pool, slug).await;
    let conversation = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, channel_line_id) \
         VALUES ($1, $2, 'Whatsapp', $3, $4)",
    )
    .bind(conversation)
    .bind(tenant)
    .bind(phone_id())
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, \
            sent_date, source, channel_line_id) \
         VALUES ($1, $2, $3, $4, true, clock_timestamp(), 'channel', $5)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(conversation)
    .bind(text)
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();
    if document {
        sqlx::query(
            "INSERT INTO arconte_documents (id, tenant_id, status, source, conversation_id) \
             VALUES ($1, $2, 'review', 'whatsapp', $3)",
        )
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(conversation)
        .execute(&pool)
        .await
        .unwrap();
    }
}

async fn latest(h: &str, token: &str, id: &str, query: &str) -> Res {
    let path = format!("{BASE}/lines/{id}/messages{query}");
    call(Method::GET, h, &path, Some(token), None).await
}

fn texts(res: &Res) -> Vec<&str> {
    res.assert_status(200);
    res.body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["text"].as_str().unwrap())
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn either_licence_manages_the_channels_and_none_does_not() {
    let h = host("globex");
    let t = admin(&h).await;
    let created = create_line(&h, &t, &phone_id(), "FAKE licence").await;
    created.assert_status(201);
    let id = created.body["id"].as_str().unwrap().to_string();
    let line: Uuid = id.parse().unwrap();
    chat("globex", line, "with a document", true).await;
    chat("globex", line, "plain chat", false).await;
    // A line whose documented chat is older than the newest 50 messages.
    let other = create_line(&h, &t, &phone_id(), "FAKE busy licence").await;
    other.assert_status(201);
    let busy = other.body["id"].as_str().unwrap().to_string();
    let busy_line: Uuid = busy.parse().unwrap();
    chat("globex", busy_line, "old, with a document", true).await;
    for _ in 0..50 {
        chat("globex", busy_line, "newer plain chat", false).await;
    }

    let had = license("globex", &["arconte".to_string()]).await;
    let arconte = managed(&h, &t, &id).await;
    let arconte_all = latest(&h, &t, &id, "").await;
    let arconte_one = latest(&h, &t, &id, "?limit=1").await;
    let arconte_busy = latest(&h, &t, &busy, "").await;
    license("globex", &["sellium-chat".to_string()]).await;
    let sellium = managed(&h, &t, &id).await;
    let sellium_all = latest(&h, &t, &id, "").await;
    license("globex", &[]).await;
    let none = managed(&h, &t, &id).await;
    let unread = latest(&h, &t, &id, "").await;
    license("globex", &had).await;

    for (name, res) in arconte.iter().chain(&sellium) {
        assert_ne!(res.status.as_u16(), 403, "{name}: {}", res.text);
    }
    assert_eq!(
        texts(&arconte_all),
        ["with a document"],
        "as its console shows"
    );
    assert_eq!(texts(&arconte_one), ["with a document"]);
    assert_eq!(texts(&arconte_busy), ["old, with a document"]);
    assert_eq!(texts(&sellium_all), ["plain chat", "with a document"]);
    for (_, res) in &none {
        res.assert_problem(403, "MODULE_NOT_LICENSED");
    }
    unread.assert_problem(403, "MODULE_NOT_LICENSED");
}
