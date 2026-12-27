//! WhatsApp intake and the automatic reply.

use super::*;

type DocRow = (
    Uuid,
    String,
    Option<String>,
    Option<Uuid>,
    Option<String>,
    Option<i64>,
);

/// The document created for `conversation` (polls up to 30 s, the job runner polls every second).
async fn wait_document(conversation: Uuid) -> DocRow {
    for _ in 0..60 {
        let row: Option<DocRow> = sqlx::query_as(
            "SELECT id, source, source_reference, conversation_id, file_name, file_size \
             FROM arconte_documents WHERE conversation_id = $1",
        )
        .bind(conversation)
        .fetch_optional(&sql().await)
        .await
        .unwrap();
        if let Some(row) = row {
            return row;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    panic!("no document for conversation {conversation} after 30 s");
}

async fn documents_of(conversation: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM arconte_documents WHERE conversation_id = $1")
        .bind(conversation)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// `(text, source, is_agent_message, display_name, outbox status)` of Arconte's messages.
async fn replies(conversation: Uuid) -> Vec<(String, String, bool, Option<String>, String)> {
    sqlx::query_as(
        "SELECT m.text, m.source, m.is_agent_message, m.display_name, o.status \
         FROM console_messages m JOIN chat_outbound_messages o ON o.message_id = m.id \
         WHERE m.conversation_id = $1 AND m.source = 'arconte' ORDER BY m.sent_date, m.id",
    )
    .bind(conversation)
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

async fn wait_replies(
    conversation: Uuid,
    count: usize,
) -> Vec<(String, String, bool, Option<String>, String)> {
    for _ in 0..60 {
        let found = replies(conversation).await;
        if found.len() >= count {
            return found;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    panic!("fewer than {count} Arconte replies after 30 s");
}

async fn wait_read(token: &str, id: &str) -> Value {
    for _ in 0..60 {
        let doc = get(ACME, &format!("{API}/documents/{id}"), token)
            .await
            .ok(200);
        if doc["status"] != "processing" {
            return doc;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    panic!("document {id} is still processing after 30 s");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and META_STUB_ADDR"]
async fn a_pdf_on_whatsapp_becomes_a_linked_document_that_is_read_and_answered_once() {
    configure(json!({"WhatsAppIntake": true, "WhatsAppReply": true})).await;
    let line = new_line().await;
    let (from, wamid, media) = (wa_id(), unique("wamid."), unique("media."));
    let file = pdf(&unique("wa-"));
    media_stub::register(&media, "application/pdf", file.clone());
    deliver(
        &line,
        &from,
        document_message(&from, &wamid, &media, "application/pdf", "FA-0004-1.pdf"),
    )
    .await
    .ok(200);

    let conversation = conversation_id(&from).await;
    let (id, source, reference, linked, name, size) = wait_document(conversation).await;
    assert_eq!(source, "whatsapp");
    let message: Uuid = sqlx::query_scalar(
        "SELECT id FROM console_messages WHERE conversation_id = $1 AND external_id = $2",
    )
    .bind(conversation)
    .bind(&wamid)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(
        reference.as_deref(),
        Some(format!("{conversation}:{message}").as_str())
    );
    assert_eq!(linked, Some(conversation));
    assert_eq!(name.as_deref(), Some("FA-0004-1.pdf"));
    assert_eq!(size, Some(file.len() as i64));
    // The media was fetched with the tenant's token, and the file is the one that was sent.
    let calls = media_stub::requests_for(&media);
    assert!(!calls.is_empty());
    assert!(
        calls
            .iter()
            .all(|a| *a == format!("Bearer {}", access_token(ACME))),
        "{calls:?}"
    );

    // The reading ran on that file and the document is linked in the API.
    let t = admin(ACME).await;
    let id = id.to_string();
    let doc = wait_read(&t, &id).await;
    assert_eq!(doc["source"], "whatsapp");
    assert!(
        doc["status"] == "validated" || doc["status"] == "review",
        "{doc}"
    );
    assert_eq!(stub::requests_for(&file).len(), 1);
    let linked = get(
        ACME,
        &format!("{API}/conversations/{conversation}/documents"),
        &t,
    )
    .await
    .ok(200);
    assert_eq!(linked["documents"].as_array().unwrap().len(), 1);
    assert_eq!(linked["documents"][0]["id"], id.as_str());
    assert_eq!(linked["documents"][0]["code"], doc["code"]);

    // One reply from Arconte, queued in the outbox (the dispatcher is off), without a total.
    let found = wait_replies(conversation, 1).await;
    let (text, source, agent, display, status) = &found[0];
    assert_eq!(source, "arconte");
    assert!(agent);
    assert_eq!(display.as_deref(), Some("Arconte"));
    assert_eq!(status, "pending");
    assert!(text.starts_with("Recibimos tu factura A 0004-"), "{text}");
    assert!(text.ends_with("La estamos revisando."), "{text}");
    assert!(
        !text.contains('$') && !text.contains("1210") && !text.contains("1.210"),
        "{text}"
    );

    // The thread shows it, and the console lists the conversation with the document's chip data.
    let thread = get(
        ACME,
        &format!("/api/chat/conversations/{conversation}/messages"),
        &t,
    )
    .await
    .ok(200);
    let sources: Vec<&str> = thread["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["source"].as_str().unwrap())
        .collect();
    assert!(
        sources.contains(&"arconte") && sources.contains(&"channel"),
        "{sources:?}"
    );
    let list = get(
        ACME,
        &format!("/api/chat/conversations?scope=arconte&search={from}"),
        &t,
    )
    .await
    .ok(200);
    let row = &list["conversations"][0];
    assert_eq!(row["id"], conversation.to_string());
    assert_eq!(row["latestDocument"]["id"], id.as_str());
    assert_eq!(row["latestDocument"]["code"], doc["code"]);
    assert_eq!(row["latestDocument"]["status"], doc["status"]);
    assert_eq!(row["documentCount"], 1);

    // Reading it again does not answer again; a Meta retry of the same message adds no document.
    api(
        Method::POST,
        ACME,
        &format!("{API}/documents/{id}/reprocess"),
        Some(&t),
        Some(json!({})),
    )
    .await
    .ok(200);
    wait_read(&t, &id).await;
    deliver(
        &line,
        &from,
        document_message(&from, &wamid, &media, "application/pdf", "FA-0004-1.pdf"),
    )
    .await
    .ok(200);
    tokio::time::sleep(std::time::Duration::from_secs(3)).await;
    assert_eq!(replies(conversation).await.len(), 1);
    assert_eq!(documents_of(conversation).await, 1);
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and META_STUB_ADDR"]
async fn without_the_feature_the_message_is_stored_and_nothing_else_happens() {
    reset_settings().await; // WhatsAppIntake and WhatsAppReply are off by default
    let line = new_line().await;
    let (from, media) = (wa_id(), unique("media."));
    media_stub::register(&media, "application/pdf", pdf(&unique("off-")));
    deliver(
        &line,
        &from,
        document_message(&from, &unique("wamid."), &media, "application/pdf", "a.pdf"),
    )
    .await
    .ok(200);
    let conversation = conversation_id(&from).await;
    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
    assert_eq!(documents_of(conversation).await, 0);
    assert!(
        media_stub::requests_for(&media).is_empty(),
        "the media must not be downloaded"
    );
    assert!(replies(conversation).await.is_empty());
    let stored: i64 =
        sqlx::query_scalar("SELECT count(*) FROM console_messages WHERE conversation_id = $1")
            .bind(conversation)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(stored, 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and META_STUB_ADDR"]
async fn messages_that_are_not_readable_documents_are_ignored() {
    configure(json!({"WhatsAppIntake": true, "WhatsAppReply": true})).await;
    let line = new_line().await;
    let from = wa_id();
    media_stub::register("never", "application/pdf", pdf("never"));
    let cases = [
        json!({ "from": from, "id": unique("wamid."), "timestamp": now_secs(), "type": "text",
                "text": { "body": "hola, ¿cómo va?" } }),
        json!({ "from": from, "id": unique("wamid."), "timestamp": now_secs(), "type": "audio",
                "audio": { "id": "never", "mime_type": "audio/ogg" } }),
        json!({ "from": from, "id": unique("wamid."), "timestamp": now_secs(), "type": "image",
                "image": { "id": "never", "mime_type": "image/gif" } }),
        json!({ "from": from, "id": unique("wamid."), "timestamp": now_secs(), "type": "document",
                "document": { "mime_type": "application/pdf" } }),
    ];
    for message in cases {
        deliver(&line, &from, message).await.ok(200);
    }
    let conversation = conversation_id(&from).await;
    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
    assert_eq!(documents_of(conversation).await, 0);
    assert!(media_stub::requests_for("never").is_empty());
    assert!(replies(conversation).await.is_empty());
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and META_STUB_ADDR"]
async fn a_file_that_cannot_be_used_creates_no_document_and_is_answered() {
    configure(json!({"WhatsAppIntake": true, "WhatsAppReply": true})).await;
    let line = new_line().await;
    let (from, media) = (wa_id(), unique("media."));
    // Declared as a PDF but its bytes are not one of the four types.
    media_stub::register(&media, "application/pdf", b"MZ not a document".to_vec());
    deliver(
        &line,
        &from,
        document_message(&from, &unique("wamid."), &media, "application/pdf", "x.pdf"),
    )
    .await
    .ok(200);
    let conversation = conversation_id(&from).await;
    let found = wait_replies(conversation, 1).await;
    assert!(
        found[0].0.starts_with("No pudimos leer el archivo"),
        "{}",
        found[0].0
    );
    assert_eq!(found[0].4, "pending");
    assert_eq!(documents_of(conversation).await, 0);
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and META_STUB_ADDR"]
async fn a_whatsapp_document_stopped_by_arcontes_cap_is_kept_and_handed_to_a_person() {
    configure(json!({"WhatsAppIntake": true, "WhatsAppReply": true})).await;
    let pool = sql().await;
    ai_caps::app_cap(&pool, "acme", "arconte", 0, "pause").await;
    let line = new_line().await;
    let (from, wamid, media) = (wa_id(), unique("wamid."), unique("media."));
    let file = pdf(&unique("wa-cap-"));
    media_stub::register(&media, "application/pdf", file.clone());
    deliver(
        &line,
        &from,
        document_message(&from, &wamid, &media, "application/pdf", "FA-0004-2.pdf"),
    )
    .await
    .ok(200);
    let conversation = conversation_id(&from).await;
    let (id, ..) = wait_document(conversation).await;
    let t = admin(ACME).await;
    let doc = wait_read(&t, &id.to_string()).await;
    assert_eq!(doc["status"], "error", "{doc}");
    assert!(stub::requests_for(&file).is_empty());
    let answered = wait_replies(conversation, 1).await;
    assert_eq!(
        answered[0].0,
        "No pudimos leer tu documento. Un integrante del equipo lo va a revisar."
    );
    assert_eq!(answered.len(), 1);
    ai_caps::forget(&pool, "acme").await;
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and META_STUB_ADDR"]
async fn a_line_attended_only_by_people_still_takes_invoices_and_acknowledges_them() {
    configure(json!({"WhatsAppIntake": true, "WhatsAppReply": true})).await;
    let line = new_line().await;
    let t = admin(ACME).await;
    let id: Uuid = sqlx::query_scalar("SELECT id FROM channel_lines WHERE external_line_id = $1")
        .bind(&line)
        .fetch_one(&sql().await)
        .await
        .unwrap();
    let body = json!({ "responder": "people" });
    api(
        Method::PATCH,
        ACME,
        &format!("{CHANNELS}/lines/{id}"),
        Some(&t),
        Some(body),
    )
    .await
    .ok(200);
    let (from, media) = (wa_id(), unique("media."));
    media_stub::register(&media, "application/pdf", pdf(&unique("people-")));
    let message = document_message(&from, &unique("wamid."), &media, "application/pdf", "a.pdf");
    deliver(&line, &from, message).await.ok(200);
    let conversation = conversation_id(&from).await;
    wait_document(conversation).await;
    let found = wait_replies(conversation, 1).await;
    assert!(
        found[0].0.starts_with("Recibimos tu factura"),
        "{}",
        found[0].0
    );
    let waits: bool = sqlx::query_scalar(
        "SELECT needs_human_intervention FROM console_conversations WHERE id = $1",
    )
    .bind(conversation)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert!(waits);
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and META_STUB_ADDR"]
async fn a_file_is_downloaded_with_the_token_of_the_line_it_came_in_by() {
    configure(json!({"WhatsAppIntake": true})).await;
    let line = new_line().await;
    let t = admin(ACME).await;
    let (key, own_token) = (unique("token_arconte_"), unique("fake-token-arconte-"));
    api(
        Method::PUT,
        ACME,
        &format!("/api/v1/admin/external-credentials/{key}"),
        Some(&t),
        Some(json!({ "secret": own_token })),
    )
    .await
    .ok(200);
    let id: Uuid = sqlx::query_scalar("SELECT id FROM channel_lines WHERE external_line_id = $1")
        .bind(&line)
        .fetch_one(&sql().await)
        .await
        .unwrap();
    let patch = format!("{CHANNELS}/lines/{id}");
    let body = json!({ "accessTokenCredential": key });
    api(Method::PATCH, ACME, &patch, Some(&t), Some(body))
        .await
        .ok(200);

    let (from, media) = (wa_id(), unique("media."));
    media_stub::register(&media, "application/pdf", pdf(&unique("own-")));
    let message = document_message(&from, &unique("wamid."), &media, "application/pdf", "a.pdf");
    deliver(&line, &from, message).await.ok(200);
    wait_document(conversation_id(&from).await).await;
    let calls = media_stub::requests_for(&media);
    assert!(!calls.is_empty());
    assert!(
        calls.iter().all(|a| *a == format!("Bearer {own_token}")),
        "{calls:?}"
    );

    let body = json!({ "accessTokenCredential": null });
    api(Method::PATCH, ACME, &patch, Some(&t), Some(body))
        .await
        .ok(200);
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and META_STUB_ADDR"]
async fn a_file_that_cannot_be_fetched_for_lack_of_its_credential_is_flagged_on_the_chat() {
    configure(json!({"WhatsAppIntake": true})).await;
    let line = new_line().await;
    let t = admin(ACME).await;
    let key = unique("token_broken_");
    api(
        Method::PUT,
        ACME,
        &format!("/api/v1/admin/external-credentials/{key}"),
        Some(&t),
        Some(json!({ "secret": "fake-token-broken-0001" })),
    )
    .await
    .ok(200);
    let id: Uuid = sqlx::query_scalar("SELECT id FROM channel_lines WHERE external_line_id = $1")
        .bind(&line)
        .fetch_one(&sql().await)
        .await
        .unwrap();
    let patch = format!("{CHANNELS}/lines/{id}");
    let body = json!({ "accessTokenCredential": key });
    api(Method::PATCH, ACME, &patch, Some(&t), Some(body))
        .await
        .ok(200);
    sqlx::query(
        "UPDATE external_credentials \
         SET ciphertext = set_byte(ciphertext, 0, get_byte(ciphertext, 0) # 255) \
         WHERE provider = $1",
    )
    .bind(&key)
    .execute(&sql().await)
    .await
    .unwrap();

    let (from, media) = (wa_id(), unique("media."));
    media_stub::register(&media, "application/pdf", pdf(&unique("broken-")));
    let message = document_message(&from, &unique("wamid."), &media, "application/pdf", "a.pdf");
    deliver(&line, &from, message).await.ok(200);
    let conversation = conversation_id(&from).await;

    // The first failure is retried; make the next attempt the last one, now.
    let job = "queue = 'arconte.whatsapp_media' AND payload->>'conversationId' = $1";
    for attempt in 0.. {
        let done = sqlx::query(&format!(
            "UPDATE jobs SET max_attempts = attempts + 1, run_at = now() \
             WHERE {job} AND state = 'pending' AND attempts >= 1"
        ))
        .bind(conversation.to_string())
        .execute(&sql().await)
        .await
        .unwrap();
        if done.rows_affected() == 1 {
            break;
        }
        assert!(attempt < 120, "the job never failed once");
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    let mut state = String::new();
    for _ in 0..120 {
        state = sqlx::query_scalar(&format!("SELECT state FROM jobs WHERE {job}"))
            .bind(conversation.to_string())
            .fetch_one(&sql().await)
            .await
            .unwrap();
        if state == "dead" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    assert_eq!(state, "dead");

    let thread = get(
        ACME,
        &format!("/api/chat/conversations/{conversation}/messages"),
        &t,
    )
    .await
    .ok(200);
    let notes: Vec<&str> = thread["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|m| m["text"].as_str())
        .filter(|text| text.contains("No se pudo descargar un archivo"))
        .collect();
    assert_eq!(notes.len(), 1, "{thread}");
    let flagged: bool = sqlx::query_scalar(
        "SELECT needs_human_intervention FROM console_conversations WHERE id = $1",
    )
    .bind(conversation)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert!(flagged);
    assert_eq!(documents_of(conversation).await, 0);
    assert!(media_stub::requests_for(&media).is_empty());

    let body = json!({ "accessTokenCredential": null });
    api(Method::PATCH, ACME, &patch, Some(&t), Some(body))
        .await
        .ok(200);
    reset_settings().await;
}
