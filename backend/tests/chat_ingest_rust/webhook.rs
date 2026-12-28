//! Meta's webhook: verification, signature, parsing, idempotency, line ownership.

use super::*;

async fn verify(host: &str, query: &str) -> Res {
    let path = format!("/webhooks/meta/{}?{query}", slug(host));
    request(
        &env("TENANCY_BASE_URL"),
        Method::GET,
        host,
        &path,
        &[],
        None,
    )
    .await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn verification_echoes_the_challenge_as_text_for_the_tenants_token_only() {
    ensure_credentials().await;
    let ok = format!(
        "hub.mode=subscribe&hub.verify_token={}&hub.challenge=1158201444",
        verify_token(ACME)
    );
    let res = verify(ACME, &ok).await;
    res.assert_status(200);
    assert_eq!(res.text, "1158201444");
    assert!(
        res.content_type.starts_with("text/plain"),
        "{}",
        res.content_type
    );

    let refused = [
        "hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=7".to_string(),
        "hub.mode=subscribe&hub.challenge=7".to_string(),
        format!(
            "hub.mode=unsubscribe&hub.verify_token={}&hub.challenge=7",
            verify_token(ACME)
        ),
        format!("hub.mode=subscribe&hub.verify_token={}", verify_token(ACME)),
        // another tenant's token on this tenant's URL
        format!(
            "hub.mode=subscribe&hub.verify_token={}&hub.challenge=7",
            verify_token(GLOBEX)
        ),
        // a prefix and an extension of the real token
        format!(
            "hub.mode=subscribe&hub.verify_token={}&hub.challenge=7",
            &verify_token(ACME)[..10]
        ),
        format!(
            "hub.mode=subscribe&hub.verify_token={}x&hub.challenge=7",
            verify_token(ACME)
        ),
    ];
    for query in refused {
        let res = verify(ACME, &query).await;
        assert_eq!(res.status.as_u16(), 403, "{query}: {}", res.text);
        assert!(res.content_type.starts_with("application/problem+json"));
        assert!(!res.text.contains("1158201444"));
    }
    // an unknown tenant is the same 403 (no tenant enumeration)
    let res = request(
        &env("TENANCY_BASE_URL"),
        Method::GET,
        ACME,
        &format!("/webhooks/meta/no-such-tenant?{ok}"),
        &[],
        None,
    )
    .await;
    assert_eq!(res.status.as_u16(), 403, "{}", res.text);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (a server without CHANNEL_SECRETS_KEY)"]
async fn a_server_without_a_master_key_answers_503_to_both_methods() {
    let base = env("LIMITS_BASE_URL");
    let get = request(
        &base,
        Method::GET,
        ACME,
        "/webhooks/meta/acme?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1",
        &[],
        None,
    )
    .await;
    assert_eq!(get.status.as_u16(), 503, "{}", get.text);
    assert_eq!(get.json()["code"], "INTEGRATIONS_NOT_CONFIGURED");
    let post = request(
        &base,
        Method::POST,
        ACME,
        "/webhooks/meta/acme",
        &[],
        Some(b"{}".to_vec()),
    )
    .await;
    assert_eq!(post.status.as_u16(), 503, "{}", post.text);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_bad_signature_is_401_and_nothing_is_stored() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let payload = inbound(&line, &wa, &wamid(), "no debería guardarse", "Intruso");
    let body = serde_json::to_vec(&payload).unwrap();
    let good = signature(&app_secret(ACME), &body);

    let attempts: Vec<(&str, Option<String>)> = vec![
        ("wrong secret", Some(signature("not-the-secret", &body))),
        (
            "the other tenant's secret",
            Some(signature(&app_secret(GLOBEX), &body)),
        ),
        (
            "signature of another body",
            Some(signature(&app_secret(ACME), b"{}")),
        ),
        ("missing header", None),
        ("no sha256= prefix", Some(good[7..].to_string())),
        ("not hex", Some("sha256=zzzz".to_string())),
        ("truncated", Some(good[..good.len() - 2].to_string())),
    ];
    for (what, header) in attempts {
        let res = post_raw(ACME, body.clone(), header).await;
        assert_eq!(res.status.as_u16(), 401, "{what}: {}", res.text);
        assert!(
            res.content_type.starts_with("application/problem+json"),
            "{what}"
        );
    }
    // an unknown tenant cannot be told from a bad signature
    let res = request(
        &env("TENANCY_BASE_URL"),
        Method::POST,
        ACME,
        "/webhooks/meta/no-such-tenant",
        &[("x-hub-signature-256", good.clone())],
        Some(body.clone()),
    )
    .await;
    assert_eq!(res.status.as_u16(), 401, "{}", res.text);

    assert_eq!(conversation_count(ACME, &wa).await, 0);
    assert_eq!(conversation_count(GLOBEX, &wa).await, 0);
    // and the right signature of the same bytes works
    post_raw(ACME, body, Some(good)).await.assert_status(200);
    assert_eq!(conversation_count(ACME, &wa).await, 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_valid_signature_with_a_body_that_is_not_meta_json_is_200_and_stores_nothing() {
    ensure_credentials().await;
    for body in [
        b"this is not json".to_vec(),
        b"[1,2,3]".to_vec(),
        b"{}".to_vec(),
        Vec::new(),
    ] {
        let res = post_raw(
            ACME,
            body.clone(),
            Some(signature(&app_secret(ACME), &body)),
        )
        .await;
        assert_eq!(
            res.status.as_u16(),
            200,
            "{:?}: {}",
            String::from_utf8_lossy(&body),
            res.text
        );
    }
    // another Meta product on the same URL is acknowledged and ignored
    let line = new_line(ACME).await;
    let wa = wa_id();
    let mut payload = inbound(&line, &wa, &wamid(), "instagram", "X");
    payload["object"] = json!("instagram");
    deliver(ACME, &payload).await.assert_status(200);
    assert_eq!(conversation_count(ACME, &wa).await, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_body_over_the_limit_is_413() {
    ensure_credentials().await;
    let body = vec![b' '; 1024 * 1024 + 1];
    // Declared and not sent: the server answers from the length alone and closes, which can cut a
    // client that is still writing before it reads the answer.
    let head = format!(
        "POST /webhooks/meta/{} HTTP/1.1\r\nHost: {ACME}\r\nContent-Type: application/json\r\n\
         X-Hub-Signature-256: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        slug(ACME),
        signature(&app_secret(ACME), &body),
        body.len()
    );
    let res = raw_http::exchange(head.as_bytes()).await;
    assert_eq!(res.status, 413, "{}", res.text());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_text_message_creates_the_conversation_and_the_message() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let id = wamid();
    deliver(
        ACME,
        &inbound(&line, &wa, &id, "Hola, ¿tienen stock?", "Ana Pérez"),
    )
    .await
    .assert_status(200);

    let conv = conversation(ACME, &wa).await.expect("conversation");
    assert_eq!(conv.channel, "Whatsapp");
    assert_eq!(conv.display_name.as_deref(), Some("Ana Pérez"));
    assert_eq!(conv.preview.as_deref(), Some("Hola, ¿tienen stock?"));
    assert!(!conv.hitl && !conv.needs_human);
    assert_eq!(
        messages(conv.id).await[0],
        (
            "Hola, ¿tienen stock?".to_string(),
            true,
            "channel".to_string(),
            Some(id)
        )
    );
    // nothing leaked into the other tenant
    assert_eq!(conversation_count(GLOBEX, &wa).await, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn non_text_messages_are_stored_as_typed_placeholders() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let (image, audio, other) = (wamid(), wamid(), wamid());
    let messages_json = json!([
        { "from": wa, "id": image, "timestamp": now_secs().to_string(), "type": "image",
          "image": { "id": "m1", "caption": "este modelo", "mime_type": "image/jpeg" } },
        { "from": wa, "id": audio, "timestamp": now_secs().to_string(), "type": "audio",
          "audio": { "id": "m2", "voice": true } },
        { "from": wa, "id": other, "timestamp": now_secs().to_string(), "type": "location",
          "location": { "latitude": -34.6, "longitude": -58.4 } },
        { "from": wa, "id": wamid(), "timestamp": now_secs().to_string(), "type": "reaction",
          "reaction": { "emoji": "👍", "message_id": image } },
    ]);
    let payload = envelope(
        &line,
        json!([{ "profile": { "name": "Bea" }, "wa_id": wa }]),
        messages_json,
        json!([]),
    );
    deliver(ACME, &payload).await.assert_status(200);

    let conv = conversation(ACME, &wa).await.unwrap();
    let mut stored: Vec<String> = messages(conv.id).await.into_iter().map(|m| m.0).collect();
    stored.sort();
    assert_eq!(
        stored,
        ["[audio]", "[location]", "este modelo\n[image]"],
        "the reaction is no message"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn both_spellings_of_an_argentine_number_are_one_conversation() {
    let line = new_line(ACME).await;
    let wa = wa_id(); // 549 + 10 digits, as Meta delivers it
    deliver(ACME, &inbound(&line, &wa, &wamid(), "con nueve", "Cami"))
        .await
        .assert_status(200);
    let typed = without_nine(&wa);
    deliver(ACME, &inbound(&line, &typed, &wamid(), "sin nueve", "Cami"))
        .await
        .assert_status(200);

    assert_eq!(conversation_count(ACME, &wa).await, 1);
    assert_eq!(
        conversation_count(ACME, &typed).await,
        0,
        "the 54 form is never a key"
    );
    let conv = conversation(ACME, &wa).await.unwrap();
    let texts: Vec<String> = messages(conv.id).await.into_iter().map(|m| m.0).collect();
    assert_eq!(texts, ["con nueve", "sin nueve"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_profile_name_only_fills_a_missing_name() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "hola").await;
    assert_eq!(conv.display_name.as_deref(), Some("Cliente"));
    sqlx::query("UPDATE console_conversations SET display_name = 'Renombrada por un operador' WHERE id = $1")
        .bind(conv.id)
        .execute(&sql().await)
        .await
        .unwrap();
    deliver(
        ACME,
        &inbound(&line, &wa, &wamid(), "otra vez", "Otro Nombre"),
    )
    .await
    .assert_status(200);
    assert_eq!(
        conversation(ACME, &wa)
            .await
            .unwrap()
            .display_name
            .as_deref(),
        Some("Renombrada por un operador")
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_duplicate_wamid_is_stored_once_and_reaches_the_bot_once() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let id = wamid();
    let payload = inbound(&line, &wa, &id, "mensaje repetido", "Dani");
    for _ in 0..3 {
        deliver(ACME, &payload).await.assert_status(200);
    }
    let conv = conversation(ACME, &wa).await.unwrap();
    assert_eq!(messages(conv.id).await.len(), 1);
    wait_for_bot_message(conv.id).await;
    let calls = stub::calls_for(&conv.id.to_string());
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0]["wamids"], json!([id]));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn concurrent_duplicates_are_stored_once() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let id = wamid();
    let payload = inbound(&line, &wa, &id, "carrera", "Eli");
    let mut tasks = Vec::new();
    for _ in 0..10 {
        let payload = payload.clone();
        tasks.push(tokio::spawn(async move {
            deliver(ACME, &payload).await.status.as_u16()
        }));
    }
    for t in tasks {
        assert_eq!(t.await.unwrap(), 200);
    }
    assert_eq!(conversation_count(ACME, &wa).await, 1);
    let conv = conversation(ACME, &wa).await.unwrap();
    assert_eq!(messages(conv.id).await.len(), 1);
    wait_for_bot_message(conv.id).await;
    let calls = stub::calls_for(&conv.id.to_string());
    assert_eq!(calls.len(), 1, "one bot call");
    assert_eq!(calls[0]["wamids"], json!([id]), "carrying the message once");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_line_of_another_tenant_or_an_unknown_line_is_ignored() {
    ensure_credentials().await;
    let globex_line = new_line(GLOBEX).await;
    let wa = wa_id();
    // signed correctly by acme, but the line belongs to globex
    deliver(
        ACME,
        &inbound(&globex_line, &wa, &wamid(), "línea ajena", "Fer"),
    )
    .await
    .assert_status(200);
    // a line nobody configured
    deliver(
        ACME,
        &inbound(
            &unique("pn-unknown-"),
            &wa,
            &wamid(),
            "línea desconocida",
            "Fer",
        ),
    )
    .await
    .assert_status(200);
    // a change without metadata
    let mut no_line = inbound("x", &wa, &wamid(), "sin línea", "Fer");
    no_line["entry"][0]["changes"][0]["value"]["metadata"] = json!({});
    deliver(ACME, &no_line).await.assert_status(200);

    assert_eq!(conversation_count(ACME, &wa).await, 0);
    assert_eq!(
        conversation_count(GLOBEX, &wa).await,
        0,
        "globex's own secret was not used"
    );

    // a disabled line stops resolving
    let line = new_line(ACME).await;
    let t = admin(ACME).await;
    let lines = api(Method::GET, ACME, CHANNELS, Some(&t), None)
        .await
        .json();
    let id = lines["lines"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["externalLineId"] == line)
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    api(
        Method::PATCH,
        ACME,
        &format!("{CHANNELS}/lines/{id}"),
        Some(&t),
        Some(json!({ "isActive": false })),
    )
    .await
    .assert_status(200);
    deliver(
        ACME,
        &inbound(&line, &wa, &wamid(), "línea deshabilitada", "Fer"),
    )
    .await
    .assert_status(200);
    assert_eq!(conversation_count(ACME, &wa).await, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn several_entries_and_changes_in_one_post_are_all_applied() {
    let line_a = new_line(ACME).await;
    let line_b = new_line(ACME).await;
    let (wa1, wa2) = (wa_id(), wa_id());
    let change = |line: &str, wa: &str, text: &str| {
        json!({ "field": "messages", "value": {
            "metadata": { "phone_number_id": line },
            "contacts": [{ "profile": { "name": "Multi" }, "wa_id": wa }],
            "messages": [text_message(wa, &wamid(), text)] } })
    };
    let payload = json!({
        "object": "whatsapp_business_account",
        "entry": [
            { "id": "1", "changes": [change(&line_a, &wa1, "uno"), json!({ "field": "account_update", "value": {} })] },
            { "id": "2", "changes": [change(&line_b, &wa2, "dos")] },
        ]
    });
    deliver(ACME, &payload).await.assert_status(200);
    for (wa, text) in [(&wa1, "uno"), (&wa2, "dos")] {
        let conv = conversation(ACME, wa).await.expect("conversation");
        assert_eq!(messages(conv.id).await[0].0, text);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn folder_rules_file_the_new_conversation() {
    let line = new_line(ACME).await;
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    let (folder, rule) = (Uuid::now_v7(), Uuid::now_v7());
    sqlx::query(
        "INSERT INTO chat_folders (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Ingest')",
    )
    .bind(folder)
    .bind(tenant)
    .bind(unique("ingest-"))
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO chat_folder_rules (id, tenant_id, folder_id, name, match_channel, priority) \
         VALUES ($1, $2, $3, 'Whatsapp to Ingest', 'Whatsapp', 1000000)",
    )
    .bind(rule)
    .bind(tenant)
    .bind(folder)
    .execute(&pool)
    .await
    .unwrap();
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "archivame").await;
    // the shared tenant must not keep a rule that files everything
    sqlx::query("DELETE FROM chat_folder_rules WHERE id = $1")
        .bind(rule)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(conv.folder_id, Some(folder));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_signature_is_checked_over_the_raw_bytes_not_a_reserialized_body() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let id = wamid();
    let payload = inbound(&line, &wa, &id, "bytes exactos", "Raw");
    // pretty-printed, with the top-level keys in a different order than `serde_json` writes them
    // (it sorts them): re-serializing the parsed body cannot give these bytes back
    let entry = serde_json::to_string_pretty(&payload["entry"]).unwrap();
    let body =
        format!("{{\n  \"entry\": {entry},\n\t\"object\": \"whatsapp_business_account\"\n}}\n")
            .into_bytes();
    assert_ne!(body, serde_json::to_vec(&payload).unwrap());
    assert_eq!(
        serde_json::from_slice::<Value>(&body).unwrap(),
        payload,
        "same JSON, different bytes"
    );

    let res = post_raw(
        ACME,
        body.clone(),
        Some(signature(&app_secret(ACME), &body)),
    )
    .await;
    res.assert_status(200);
    let conv = conversation(ACME, &wa).await.expect("conversation");
    let stored = messages(conv.id).await;
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0].0, "bytes exactos");
    assert_eq!(stored[0].3.as_deref(), Some(id.as_str()));

    // a signature over the compact re-serialization does not vouch for different bytes
    let wa2 = wa_id();
    let other = inbound(&line, &wa2, &wamid(), "firma ajena", "Raw");
    let other_body = format!(" {}", serde_json::to_string(&other).unwrap()).into_bytes();
    let res = post_raw(
        ACME,
        other_body,
        Some(signature(
            &app_secret(ACME),
            &serde_json::to_vec(&other).unwrap(),
        )),
    )
    .await;
    assert_eq!(res.status.as_u16(), 401, "{}", res.text);
    assert_eq!(conversation_count(ACME, &wa2).await, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn identical_text_with_different_wamids_is_two_messages() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let (first, second) = (wamid(), wamid());
    for id in [&first, &second] {
        deliver(ACME, &inbound(&line, &wa, id, "mismo texto", "Eli"))
            .await
            .assert_status(200);
    }
    let conv = conversation(ACME, &wa).await.unwrap();
    let stored = messages(conv.id).await;
    assert_eq!(stored.len(), 2, "{stored:?}");
    assert!(stored.iter().all(|m| m.0 == "mismo texto" && m.1));
    let mut ids: Vec<_> = stored.iter().filter_map(|m| m.3.clone()).collect();
    ids.sort();
    let mut want = vec![first, second];
    want.sort();
    assert_eq!(ids, want);
}

/// Puts the tenant's Meta credential back in the shape migration 0081 leaves a legacy row: the
/// ciphertext sealed under `meta_cloud|<kind>`, with that context recorded next to it.
async fn make_legacy(host: &str, kind: &str, value: &str) {
    let keys = vantegrate_core_store::secrets::SecretKeys::from_lookup(|k| match k {
        "CHANNEL_SECRETS_KEY" => Some("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=".to_string()),
        _ => None,
    })
    .unwrap()
    .unwrap();
    let pool = sql().await;
    let tenant = tenant_id(&pool, host).await;
    let sealed = keys.seal(tenant, "meta_cloud", kind, value).unwrap();
    let updated = sqlx::query(
        "UPDATE external_credentials SET ciphertext = $3, nonce = $4, key_id = $5, \
                seal_provider = 'meta_cloud', seal_kind = $6 \
         WHERE tenant_id = $1 AND provider = $2",
    )
    .bind(tenant)
    .bind(format!("meta_cloud_{kind}"))
    .bind(&sealed.ciphertext)
    .bind(&sealed.nonce)
    .bind(&sealed.key_id)
    .bind(kind)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(updated.rows_affected(), 1);
}

async fn seal_columns(host: &str, kind: &str) -> (Option<String>, Option<String>) {
    let pool = sql().await;
    sqlx::query_as(
        "SELECT seal_provider, seal_kind FROM external_credentials \
         WHERE tenant_id = $1 AND provider = $2",
    )
    .bind(tenant_id(&pool, host).await)
    .bind(format!("meta_cloud_{kind}"))
    .fetch_one(&pool)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_credential_moved_from_the_old_table_still_verifies_and_validates_until_it_is_rotated() {
    ensure_credentials().await;
    make_legacy(ACME, "app_secret", &app_secret(ACME)).await;
    make_legacy(ACME, "verify_token", &verify_token(ACME)).await;

    let ok = format!(
        "hub.mode=subscribe&hub.verify_token={}&hub.challenge=77",
        verify_token(ACME)
    );
    let res = verify(ACME, &ok).await;
    res.assert_status(200);
    assert_eq!(res.text, "77");
    let line = new_line(ACME).await;
    let (wa, id) = (wa_id(), wamid());
    deliver(
        ACME,
        &inbound(&line, &wa, &id, "desde la tabla vieja", "Ana"),
    )
    .await
    .assert_status(200);
    assert!(conversation(ACME, &wa).await.is_some());
    let body = serde_json::to_vec(&inbound(&line, &wa_id(), &wamid(), "x", "X")).unwrap();
    post_raw(ACME, body.clone(), Some(signature("not-the-secret", &body)))
        .await
        .assert_status(401);
    assert_eq!(
        seal_columns(ACME, "app_secret").await,
        (Some("meta_cloud".into()), Some("app_secret".into()))
    );

    // Rotating re-seals under the usual context and the new value is the one that counts.
    let t = admin(ACME).await;
    let rotated = format!("fake-rotated-secret-{}", unique("r"));
    api(
        Method::PUT,
        ACME,
        &format!("{CHANNELS}/credentials/app_secret"),
        Some(&t),
        Some(json!({ "value": rotated })),
    )
    .await
    .assert_status(200);
    assert_eq!(seal_columns(ACME, "app_secret").await, (None, None));
    let (wa2, id2) = (wa_id(), wamid());
    post_event(ACME, &inbound(&line, &wa2, &id2, "rotado", "Ana"), &rotated)
        .await
        .assert_status(200);
    assert!(conversation(ACME, &wa2).await.is_some());
    let body = serde_json::to_vec(&inbound(&line, &wa_id(), &wamid(), "y", "Y")).unwrap();
    post_raw(
        ACME,
        body.clone(),
        Some(signature(&app_secret(ACME), &body)),
    )
    .await
    .assert_status(401);

    api(
        Method::PUT,
        ACME,
        &format!("{CHANNELS}/credentials/app_secret"),
        Some(&t),
        Some(json!({ "value": app_secret(ACME) })),
    )
    .await
    .assert_status(200);
}
