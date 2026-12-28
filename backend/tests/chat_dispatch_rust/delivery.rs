//! What the dispatcher does with each outbox row: delivery per channel, Meta's refusals, retries,
//! missing configuration, bubbles and tenant isolation.

use super::*;

const WINDOW: &str = "131047: outside the 24 h window";

/// A message sent through the console; returns `(message id, text, tag)`.
async fn operator_reply(host: &str, conversation: Uuid, extra: &str) -> (String, String, String) {
    let tag = unique("op");
    // Meta receives the text without edge whitespace (bubbles are trimmed), so build none.
    let text = format!("hola {tag} {extra}").trim_end().to_string();
    let res = reply(host, conversation, &text).await;
    res.assert_status(201);
    assert_eq!(
        res.body["deliveryStatus"], "pending",
        "queued, not yet delivered"
    );
    (res.body["id"].as_str().unwrap().to_string(), text, tag)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn an_operator_reply_is_sent_to_the_original_meta_number_with_the_tenants_token() {
    let line = fresh_line(ACME).await;
    // the session key is the normalized number; Meta is addressed with the number it reported
    let (session, original) = (wa_id(), wa_id());
    let conv = seed_conversation(ACME, "Whatsapp", &session, Some(&original)).await;

    let (message_id, text, tag) = operator_reply(ACME, conv, "").await;
    let row = wait_status(conv, &tag, "sent").await;

    let calls = meta_stub::calls_with(&tag);
    assert_eq!(calls.len(), 1, "exactly one request to Meta");
    assert_eq!(calls[0].line, line, "the tenant's active line");
    assert_eq!(
        calls[0].authorization,
        format!("Bearer {}", access_token(ACME))
    );
    assert_eq!(calls[0].to(), original);
    assert_eq!(calls[0].text(), text);
    assert_eq!(
        row.provider_message_id, calls[0].wamid,
        "the wamid is the provider id"
    );
    assert_eq!((row.attempts, row.last_error), (1, None));
    let dto = message_dto(ACME, conv, &message_id).await;
    assert_eq!(dto["deliveryStatus"], "sent");
    assert_eq!(dto["lastError"], Value::Null);

    // without a recorded Meta number the session key is used
    let bare = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
    let (_, _, tag) = operator_reply(ACME, bare, "").await;
    wait_status(bare, &tag, "sent").await;
    let to: String =
        sqlx::query_scalar("SELECT session_key FROM console_conversations WHERE id = $1")
            .bind(bare)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(meta_stub::calls_with(&tag)[0].to(), to);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_bot_reply_is_delivered_after_the_inbound_message_through_the_webhook() {
    let line = fresh_line(ACME).await;
    let wa = wa_id();
    let tag = unique("bot");
    let inbound = json!([{ "from": wa, "id": unique("wamid.IN"), "type": "text",
        "timestamp": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .unwrap().as_secs().to_string(), "text": { "body": format!("hola {tag}") } }]);
    post_event(ACME, &envelope(&line, inbound, json!([])))
        .await
        .assert_status(200);
    let conv: Uuid = sqlx::query_scalar(
        "SELECT id FROM console_conversations WHERE session_key = $1 AND tenant_id = $2",
    )
    .bind(&wa)
    .bind(tenant_id(&sql().await, ACME).await)
    .fetch_one(&sql().await)
    .await
    .unwrap();

    // n8n's stand-in answers `echo: <text>`; the hub stores it and the dispatcher sends it
    let row = wait_status(conv, &format!("echo: hola {tag}"), "sent").await;

    let calls = meta_stub::calls_with(&tag);
    assert_eq!(
        calls.len(),
        1,
        "the customer's own message is never sent back"
    );
    assert_eq!(calls[0].text(), format!("echo: hola {tag}"));
    assert_eq!(
        (calls[0].line.as_str(), calls[0].to()),
        (line.as_str(), wa.as_str())
    );
    assert_eq!(row.provider_message_id, calls[0].wamid);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_web_message_is_marked_sent_without_any_call() {
    fresh_line(ACME).await;
    let conv = seed_conversation(ACME, "Web", &unique("widget"), None).await;

    let (_, _, tag) = operator_reply(ACME, conv, "").await;
    let row = wait_status(conv, &tag, "sent").await;

    assert_eq!(
        row.provider_message_id, None,
        "the widget reads the history, no provider id"
    );
    assert!(
        meta_stub::calls_with(&tag).is_empty(),
        "nothing reaches Meta"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_disconnected_web_channel_takes_no_reply_and_delivers_none() {
    const DISCONNECTED: &str = "El chat web está desconectado: la persona no puede ver la \
        respuesta. Volvé a conectar el canal para responder.";
    let token = admin(ACME).await;
    let body = json!({ "channel": "Web", "displayName": "FAKE web chat" });
    let lines = format!("{CHANNELS}/lines");
    let res = api(Method::POST, ACME, &lines, Some(&token), Some(body)).await;
    res.assert_status(201);
    let line: Uuid = res.body["id"].as_str().unwrap().parse().unwrap();
    let path = format!("{lines}/{line}");
    let conv = seed_conversation(ACME, "Web", &unique("widget"), None).await;
    let pool = sql().await;
    sqlx::query("UPDATE console_conversations SET channel_line_id = $2 WHERE id = $1")
        .bind(conv)
        .bind(line)
        .execute(&pool)
        .await
        .unwrap();
    let (_, _, tag) = operator_reply(ACME, conv, "").await;
    wait_status(conv, &tag, "sent").await;

    let off = json!({ "isActive": false });
    api(Method::PATCH, ACME, &path, Some(&token), Some(off))
        .await
        .assert_status(200);
    let count = || async {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM console_messages WHERE conversation_id = $1",
        )
        .bind(conv)
        .fetch_one(&sql().await)
        .await
        .unwrap()
    };
    let before = count().await;
    let res = reply(ACME, conv, "no llega").await;
    res.assert_problem(409, "CHANNEL_DISCONNECTED");
    assert_eq!(res.body["detail"], DISCONNECTED);
    assert_eq!(count().await, before, "not stored");

    // A reply queued before the channel was disconnected and not delivered yet.
    let (message, tag) = (Uuid::now_v7(), unique("queued"));
    let tenant = tenant_id(&pool, ACME).await;
    sqlx::query(
        "WITH m AS (INSERT INTO console_messages (id, tenant_id, conversation_id, text, \
            is_inbound, is_human_message, sent_date, source) \
            VALUES ($1, $2, $3, $4, false, true, now(), 'human') RETURNING id) \
         INSERT INTO chat_outbound_messages (id, tenant_id, conversation_id, message_id, \
            channel, next_attempt_at, created_at, updated_at) \
         SELECT $5, $2, $3, m.id, 'Web', now(), now(), now() FROM m",
    )
    .bind(message)
    .bind(tenant)
    .bind(conv)
    .bind(&tag)
    .bind(Uuid::now_v7())
    .execute(&pool)
    .await
    .unwrap();
    let row = wait_status(conv, &tag, "dead").await;
    assert_eq!(
        row.last_error.as_deref(),
        Some("the web chat channel is disconnected")
    );
    let id = message.to_string();
    let dto = message_dto(ACME, conv, &id).await;
    assert_eq!(dto["deliveryStatus"], "dead");
    assert_eq!(dto["lastError"], "El chat web está desconectado.");
    let retry = format!("/api/chat/conversations/{conv}/messages/{id}/retry");
    api(Method::POST, ACME, &retry, Some(&token), None)
        .await
        .assert_problem(409, "CHANNEL_DISCONNECTED");

    let on = json!({ "isActive": true });
    api(Method::PATCH, ACME, &path, Some(&token), Some(on))
        .await
        .assert_status(200);
    api(Method::POST, ACME, &retry, Some(&token), None)
        .await
        .assert_status(200);
    wait_status(conv, &tag, "sent").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn instagram_and_tiktok_are_dead_as_not_supported() {
    fresh_line(ACME).await;
    for channel in ["Instagram", "TikTok"] {
        let conv = seed_conversation(ACME, channel, &unique("ig"), None).await;
        let (id, _, tag) = operator_reply(ACME, conv, "").await;

        let row = wait_status(conv, &tag, "dead").await;

        assert_eq!(
            row.last_error.as_deref(),
            Some("channel not supported"),
            "{channel}"
        );
        assert!(meta_stub::calls_with(&tag).is_empty());
        let dto = message_dto(ACME, conv, &id).await;
        assert_eq!(dto["deliveryStatus"], "dead");
        assert_eq!(dto["lastError"], "Este canal no admite envíos.");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn outside_the_24h_window_is_dead_with_the_reason_and_is_never_resent() {
    fresh_line(ACME).await;
    let conv = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;

    let (id, _, tag) = operator_reply(ACME, conv, "META_131047").await;
    let row = wait_status(conv, &tag, "dead").await;

    assert_eq!(row.last_error.as_deref(), Some(WINDOW));
    assert_eq!(row.attempts, 1);
    // well past several poll intervals and the 500 ms backoff: still one request, same row
    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
    assert_eq!(
        meta_stub::calls_with(&tag).len(),
        1,
        "no template resend, no retry"
    );
    let after = outbox(conv, &tag).await.unwrap();
    assert_eq!((after.status.as_str(), after.attempts), ("dead", 1));
    let dto = message_dto(ACME, conv, &id).await;
    assert_eq!(
        (dto["deliveryStatus"].as_str(), dto["lastError"].as_str()),
        (
            Some("dead"),
            Some(
                "Pasaron más de 24 horas desde el último mensaje de la persona: tiene que volver a escribir."
            )
        )
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_permanent_meta_error_is_dead_at_once_with_its_code_and_never_leaks_the_token() {
    fresh_line(ACME).await;
    let conv = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;

    let (_, _, tag) = operator_reply(ACME, conv, "META_190").await;
    let row = wait_status(conv, &tag, "dead").await;

    assert_eq!(
        row.last_error.as_deref(),
        Some("190: Invalid OAuth access token")
    );
    assert_eq!(row.attempts, 1);
    assert_eq!(meta_stub::calls_with(&tag).len(), 1);
    assert!(!row.last_error.unwrap().contains(&access_token(ACME)));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_500_from_meta_is_retried_with_backoff_and_then_sent() {
    fresh_line(ACME).await;
    let conv = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;

    let (_, _, tag) = operator_reply(ACME, conv, "META_500_ONCE").await;
    let row = wait_status(conv, &tag, "sent").await;

    let calls = meta_stub::calls_with(&tag);
    assert_eq!(calls.len(), 2, "one failed request, one retry");
    assert_eq!(
        (calls[0].wamid.is_none(), calls[1].wamid.is_some()),
        (true, true)
    );
    assert_eq!(row.attempts, 2);
    assert_eq!(row.last_error, None, "a delivered message carries no error");
    assert_eq!(row.provider_message_id, calls[1].wamid);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn without_an_active_line_the_row_fails_with_a_clear_error_and_recovers_when_one_exists() {
    ensure_setup().await;
    let t = admin(GLOBEX).await;
    disable_lines(GLOBEX, &t).await;
    let conv = seed_conversation(GLOBEX, "Whatsapp", &wa_id(), None).await;

    let (_, _, tag) = operator_reply(GLOBEX, conv, "").await;
    let failed = wait_status(conv, &tag, "failed").await;

    assert_eq!(
        failed.last_error.as_deref(),
        Some("no active WhatsApp line is configured")
    );
    assert!(meta_stub::calls_with(&tag).is_empty());

    // an admin fixes the configuration: the next retry delivers
    let line = fresh_line(GLOBEX).await;
    let row = wait_status(conv, &tag, "sent").await;
    assert_eq!(meta_stub::calls_with(&tag)[0].line, line);
    assert_eq!(row.last_error, None);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn without_an_access_token_the_row_fails_with_a_clear_error_and_recovers_when_it_is_set() {
    fresh_line(GLOBEX).await;
    let pool = sql().await;
    sqlx::query(
        "DELETE FROM external_credentials WHERE tenant_id = $1 AND provider = 'meta_cloud_access_token'",
    )
    .bind(tenant_id(&pool, GLOBEX).await)
    .execute(&pool)
    .await
    .unwrap();
    let conv = seed_conversation(GLOBEX, "Whatsapp", &wa_id(), None).await;

    let (_, _, tag) = operator_reply(GLOBEX, conv, "").await;
    let failed = wait_status(conv, &tag, "failed").await;
    put_credential(GLOBEX, "access_token", &access_token(GLOBEX)).await;

    assert_eq!(
        failed.last_error.as_deref(),
        Some("no Meta access token is configured")
    );
    assert!(meta_stub::calls_with(&tag).is_empty());
    wait_status(conv, &tag, "sent").await;
    assert_eq!(
        meta_stub::calls_with(&tag)[0].authorization,
        format!("Bearer {}", access_token(GLOBEX))
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn an_access_token_moved_from_the_old_table_still_dispatches_and_a_rotation_takes_over() {
    fresh_line(ACME).await;
    put_credential(ACME, "access_token", &access_token(ACME)).await;
    let keys = vantegrate_core_store::secrets::SecretKeys::from_lookup(|k| match k {
        "CHANNEL_SECRETS_KEY" => Some("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=".to_string()),
        _ => None,
    })
    .unwrap()
    .unwrap();
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    let sealed = keys
        .seal(tenant, "meta_cloud", "access_token", &access_token(ACME))
        .unwrap();
    let moved = sqlx::query(
        "UPDATE external_credentials SET ciphertext = $2, nonce = $3, key_id = $4, \
                seal_provider = 'meta_cloud', seal_kind = 'access_token' \
         WHERE tenant_id = $1 AND provider = 'meta_cloud_access_token'",
    )
    .bind(tenant)
    .bind(&sealed.ciphertext)
    .bind(&sealed.nonce)
    .bind(&sealed.key_id)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(moved.rows_affected(), 1);

    let conv = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
    let (_, _, tag) = operator_reply(ACME, conv, "").await;
    wait_status(conv, &tag, "sent").await;
    assert_eq!(
        meta_stub::calls_with(&tag)[0].authorization,
        format!("Bearer {}", access_token(ACME))
    );

    let rotated = format!("fake-rotated-token-{}", unique("r"));
    put_credential(ACME, "access_token", &rotated).await;
    let (_, _, tag) = operator_reply(ACME, conv, "").await;
    wait_status(conv, &tag, "sent").await;
    assert_eq!(
        meta_stub::calls_with(&tag)[0].authorization,
        format!("Bearer {rotated}")
    );
    put_credential(ACME, "access_token", &access_token(ACME)).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn a_long_text_is_sent_as_ordered_bubbles_and_the_last_wamid_is_kept() {
    fresh_line(ACME).await;
    let conv = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
    let tag = unique("long");
    let words: Vec<String> = (0..1500).map(|i| format!("palabra{i}")).collect();
    let text = format!("{tag} {}", words.join(" "));
    assert!(text.chars().count() > 4096 * 2);
    let res = reply(ACME, conv, &text).await;
    res.assert_status(201);

    let row = wait_status(conv, &tag, "sent").await;

    // every bubble of this test has words `palabraN`; only the first one carries the tag
    let bubbles = meta_stub::calls_with("palabra");
    assert!(
        bubbles.len() >= 3,
        "8k+ characters need at least three bubbles"
    );
    assert!(bubbles.iter().all(|c| c.text().chars().count() <= 4096));
    let joined: Vec<&str> = bubbles
        .iter()
        .flat_map(|c| c.text().split_whitespace())
        .collect();
    let sent: Vec<&str> = std::iter::once(tag.as_str())
        .chain(words.iter().map(String::as_str))
        .collect();
    assert_eq!(joined, sent, "nothing lost, duplicated or reordered");
    assert_eq!(row.provider_message_id, bubbles.last().unwrap().wamid);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, META_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn each_tenants_rows_go_out_only_through_its_own_line_and_token() {
    let acme_line = fresh_line(ACME).await;
    let globex_line = fresh_line(GLOBEX).await;
    let a = seed_conversation(ACME, "Whatsapp", &wa_id(), None).await;
    let g = seed_conversation(GLOBEX, "Whatsapp", &wa_id(), None).await;

    let (_, _, tag_a) = operator_reply(ACME, a, "").await;
    let (_, _, tag_g) = operator_reply(GLOBEX, g, "").await;
    wait_status(a, &tag_a, "sent").await;
    wait_status(g, &tag_g, "sent").await;

    let (ca, cg) = (meta_stub::calls_with(&tag_a), meta_stub::calls_with(&tag_g));
    assert_eq!((ca.len(), cg.len()), (1, 1));
    assert_eq!(ca[0].line, acme_line);
    assert_eq!(
        ca[0].authorization,
        format!("Bearer {}", access_token(ACME))
    );
    assert_eq!(cg[0].line, globex_line);
    assert_eq!(
        cg[0].authorization,
        format!("Bearer {}", access_token(GLOBEX))
    );
    assert_ne!(ca[0].authorization, cg[0].authorization);
}
