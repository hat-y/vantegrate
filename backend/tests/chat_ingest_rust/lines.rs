//! Each line's events are accepted only with that line's app secret (S27).

use super::*;

/// A credential of `host`'s tenant with `body` (`secret`, `authType`...).
async fn credential(host: &str, token: &str, key: &str, body: Value) {
    let path = format!("/api/v1/admin/external-credentials/{key}");
    api(Method::PUT, host, &path, Some(token), Some(body))
        .await
        .assert_status(200);
}

/// `(line id, phone_number_id)` of a new line naming `secret_key` as its app secret.
async fn line_with_secret(host: &str, token: &str, secret_key: &str) -> (String, String) {
    let external = unique("pn");
    let body = json!({ "channel": "Whatsapp", "externalLineId": external, "displayName": "Own app",
        "appSecretCredential": secret_key });
    let path = format!("{CHANNELS}/lines");
    let res = api(Method::POST, host, &path, Some(token), Some(body)).await;
    res.assert_status(201);
    (res.json()["id"].as_str().unwrap().to_string(), external)
}

/// Other suites delete every credential of a tenant, so no line may keep naming one.
async fn unlink(host: &str, token: &str, id: &str) {
    let path = format!("{CHANNELS}/lines/{id}");
    let body = json!({ "appSecretCredential": null });
    api(Method::PATCH, host, &path, Some(token), Some(body))
        .await
        .assert_status(200);
}

fn change(line: &str, from: &str, statuses: Value) -> Value {
    json!({ "field": "messages", "value": {
        "metadata": { "phone_number_id": line },
        "messages": [text_message(from, &wamid(), "hola")], "statuses": statuses } })
}

/// Only reachable outside the API, which refuses to change the type of a credential in use.
async fn make_unusable(key: &str) {
    sqlx::query(
        "UPDATE external_credentials SET auth_type = 'basic', username = 'fake' WHERE provider = $1",
    )
    .bind(key)
    .execute(&sql().await)
    .await
    .unwrap();
}

/// A delivered-to-Meta reply of a chat that came in by `line` (`None`: nothing recorded).
async fn sent_row(host: &str, line: Option<&str>) -> (Uuid, String) {
    let pool = sql().await;
    let tenant = tenant_id(&pool, host).await;
    let (conversation, message, outbox) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let provider_id = unique("wamid.OUT");
    sqlx::query("INSERT INTO console_conversations (id, tenant_id, channel, session_key, channel_line_id) \
         VALUES ($1, $2, 'Whatsapp', $3, (SELECT id FROM channel_lines WHERE external_line_id = $4))")
        .bind(conversation).bind(tenant).bind(wa_id()).bind(line).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, is_agent_message, source, sent_date) \
         VALUES ($1, $2, $3, 'respuesta', false, true, 'bot', now())")
        .bind(message).bind(tenant).bind(conversation).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO chat_outbound_messages (id, tenant_id, conversation_id, message_id, channel, status, attempts, provider_message_id) \
         VALUES ($1, $2, $3, $4, 'Whatsapp', 'sent', 1, $5)")
        .bind(outbox).bind(tenant).bind(conversation).bind(message).bind(&provider_id)
        .execute(&pool).await.unwrap();
    (outbox, provider_id)
}

async fn outbox_status(outbox: Uuid) -> String {
    sqlx::query_scalar("SELECT status FROM chat_outbound_messages WHERE id = $1")
        .bind(outbox)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_lines_events_are_accepted_only_with_that_lines_secret() {
    // `plain` uses the company's secret, as every line did before; `own` names its own.
    let plain = new_line(ACME).await;
    let t = admin(ACME).await;
    let (key, secret) = (unique("app_b_"), unique("fake-app-secret-b-"));
    credential(ACME, &t, &key, json!({ "secret": secret })).await;
    let (own_id, own) = line_with_secret(ACME, &t, &key).await;
    let company = app_secret(ACME);

    // A message for one line signed with the other line's secret is dropped.
    let wa = wa_id();
    let for_own = inbound(&own, &wa, &wamid(), "intruso", "X");
    post_event(ACME, &for_own, &company)
        .await
        .assert_status(200);
    assert_eq!(conversation_count(ACME, &wa).await, 0);
    let for_plain = inbound(&plain, &wa, &wamid(), "intruso", "X");
    post_event(ACME, &for_plain, &secret)
        .await
        .assert_status(200);
    assert_eq!(conversation_count(ACME, &wa).await, 0);
    post_event(ACME, &for_own, "no-such-secret")
        .await
        .assert_status(401);

    // One body, one signature: only the lines it covers are delivered, messages and statuses.
    for (signing, covered, dropped) in [(&secret, &own, &plain), (&company, &plain, &own)] {
        let (wa_in, wa_out) = (wa_id(), wa_id());
        let (covered_row, covered_wamid) = sent_row(ACME, Some(covered)).await;
        let (dropped_row, dropped_wamid) = sent_row(ACME, Some(dropped)).await;
        let failed =
            |id: &str| json!([{ "id": id, "status": "failed", "errors": [{ "code": 1 }] }]);
        let payload = json!({ "object": "whatsapp_business_account", "entry": [{ "id": "WABA",
            "changes": [change(covered, &wa_in, failed(&covered_wamid)),
                        change(dropped, &wa_out, failed(&dropped_wamid))] }] });
        post_event(ACME, &payload, signing).await.assert_status(200);
        assert_eq!(conversation_count(ACME, &wa_in).await, 1);
        assert_eq!(conversation_count(ACME, &wa_out).await, 0);
        assert_eq!(outbox_status(covered_row).await, "failed");
        assert_eq!(outbox_status(dropped_row).await, "sent");
    }

    // A credential that can no longer be used is an error, not the company's secret.
    make_unusable(&key).await;
    let (wa_in, wa_out) = (wa_id(), wa_id());
    let payload = json!({ "object": "whatsapp_business_account", "entry": [{ "id": "WABA",
        "changes": [change(&plain, &wa_in, json!([])), change(&own, &wa_out, json!([]))] }] });
    post_event(ACME, &payload, &company)
        .await
        .assert_status(500);
    assert_eq!(
        conversation_count(ACME, &wa_in).await,
        1,
        "the other line's messages are stored"
    );
    assert_eq!(conversation_count(ACME, &wa_out).await, 0);

    unlink(ACME, &t, &own_id).await;
}

/// Posts a `failed` status for `wamid`, claiming `line` and signed with `secret`.
async fn fail(line: &str, wamid: &str, secret: &str) {
    let status = json!([{ "id": wamid, "status": "failed", "errors": [{ "code": 1 }] }]);
    let payload = envelope(line, json!([]), json!([]), status);
    post_event(ACME, &payload, secret).await.assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_status_applies_only_to_a_chat_of_the_line_that_signed_it() {
    ensure_credentials().await;
    let t = admin(ACME).await;
    let company = app_secret(ACME);
    // Start from no active line, so that `first` is the only one.
    let listing = api(Method::GET, ACME, CHANNELS, Some(&t), None).await;
    listing.assert_status(200);
    for line in listing.json()["lines"].as_array().unwrap() {
        if line["isActive"] == true {
            let path = format!("{CHANNELS}/lines/{}", line["id"].as_str().unwrap());
            let off = json!({ "isActive": false });
            api(Method::PATCH, ACME, &path, Some(&t), Some(off))
                .await
                .assert_status(200);
        }
    }
    let first = new_line(ACME).await;

    // No recorded line: the only active one could have sent it.
    let (row, id) = sent_row(ACME, None).await;
    fail(&first, &id, &company).await;
    assert_eq!(outbox_status(row).await, "failed");

    let (key, secret) = (unique("app_s_"), unique("fake-app-secret-s-"));
    credential(ACME, &t, &key, json!({ "secret": secret })).await;
    let (second_id, second) = line_with_secret(ACME, &t, &key).await;

    // A reply of the second line, signed with the first line's secret and claiming it.
    let (row, id) = sent_row(ACME, Some(&second)).await;
    fail(&first, &id, &company).await;
    assert_eq!(outbox_status(row).await, "sent");
    fail(&second, &id, &secret).await;
    assert_eq!(outbox_status(row).await, "failed");

    // No recorded line and two active ones: neither can claim it.
    let (row, id) = sent_row(ACME, None).await;
    fail(&first, &id, &company).await;
    fail(&second, &id, &secret).await;
    assert_eq!(outbox_status(row).await, "sent");

    unlink(ACME, &t, &second_id).await;
}
