//! The Console channel «Correo» (odd/tasks/email-console-channel.md, T1, S1-S3, S5, S6): a mail that
//! created at least one Arconte document is one inbound message of the sender's `Email`
//! conversation, as clean text; nothing else enters the Console, and it cannot be answered.
//! Public interface only: the webhook, `/api/chat/*` and `/api/v1/arconte/*`.

use super::*;

const READ: &str = "tool.chat-console-read:execute";
const SEND: &str = "tool.chat-console-send:execute";

async fn setup() -> (String, Mb) {
    stub::ensure();
    reset_settings().await;
    configure(ACME, "read/good", true).await;
    reset_mailbox(ACME).await;
    let mb = register_own_address(ACME).await;
    (admin(ACME).await, mb)
}

/// A multipart/mixed message whose first part is `content_type`/`body`, plus one PDF.
fn mail_with(
    from: &str,
    to: &str,
    subject: &str,
    id: &str,
    content_type: &str,
    body: &str,
) -> Vec<u8> {
    let file = base64::engine::general_purpose::STANDARD.encode(pdf(&unique("con-")));
    format!(
        "From: Proveedor <{from}>\r\nTo: <{to}>\r\nSubject: {subject}\r\nMessage-ID: <{id}>\r\n\
         Date: Tue, 16 Jun 2026 10:00:00 +0000\r\nMIME-Version: 1.0\r\n\
         Content-Type: multipart/mixed; boundary=\"B\"\r\n\r\n\
         --B\r\nContent-Type: {content_type}; charset=utf-8\r\n\r\n{body}\r\n\
         --B\r\nContent-Type: application/pdf; name=\"FA.pdf\"\r\n\
         Content-Disposition: attachment; filename=\"FA.pdf\"\r\n\
         Content-Transfer-Encoding: base64\r\n\r\n{file}\r\n--B--\r\n"
    )
    .into_bytes()
}

fn sender() -> String {
    format!("{}@proveedor.example.test", unique("pv-"))
}

/// The tenant's `Email` conversations of `from` (search matches name and key).
async fn conversations(host: &str, token: &str, from: &str) -> Vec<Value> {
    let path = format!("/api/chat/conversations?channel=Email&search={from}");
    get(host, &path, token).await.ok(200)["conversations"]
        .as_array()
        .unwrap()
        .clone()
}

async fn texts(host: &str, token: &str, conversation: &str) -> Vec<Value> {
    let path = format!("/api/chat/conversations/{conversation}/messages");
    get(host, &path, token).await.ok(200)["messages"]
        .as_array()
        .unwrap()
        .clone()
}

/// S2, S3, S6: an HTML-only mail becomes one clean text message headed by its subject; no markup,
/// no style, no raw HTML anywhere; the conversation is the sender's `Email` channel without a
/// reply window.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn an_html_only_mail_with_an_invoice_appears_in_the_console_as_clean_text() {
    let (t, mb) = setup().await;
    let from = sender();
    let html = "<html><head><style>p{color:red}</style></head><body>\
        <p>Hola <b>equipo</b>,</p><p>Les env&iacute;o la factura &amp; el remito.</p>\
        <script>alert('x')</script>Saludos<br>Pedro</body></html>";
    let raw = mail_with(
        &from,
        &mb.own,
        "Factura de junio",
        &message_id(),
        "text/html",
        html,
    );
    deliver(&[&mb.own], &raw).await.ok(202);

    let list = conversations(ACME, &t, &from).await;
    assert_eq!(list.len(), 1, "{list:?}");
    let c = &list[0];
    assert_eq!(c["channel"], "Email");
    assert_eq!(c["replyWindow"], Value::Null, "{c}");
    let messages = texts(ACME, &t, c["id"].as_str().unwrap()).await;
    assert_eq!(messages.len(), 1, "{messages:?}");
    let m = &messages[0];
    assert_eq!(m["source"], "channel");
    assert_eq!(m["isInbound"], true);
    let text = m["text"].as_str().unwrap();
    assert!(text.starts_with("Factura de junio\n"), "{text:?}");
    for want in [
        "Hola equipo,",
        "Les envío la factura & el remito.",
        "Saludos",
        "Pedro",
    ] {
        assert!(text.contains(want), "{want:?} missing in {text:?}");
    }
    for never in ["<", ">", "color:red", "alert(", "&amp;", "&iacute;"] {
        assert!(!text.contains(never), "{never:?} leaked into {text:?}");
    }
    assert!(!text.contains("\n\n\n"), "excess blank lines in {text:?}");
    assert_eq!(
        c["lastMessagePreview"].as_str().unwrap().lines().next(),
        Some("Factura de junio")
    );
}

/// S3: quoted replies (`>` lines, «El … escribió:», «On … wrote:») and the signature after `-- `
/// are cut; the new text stays.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a_reply_with_quotes_and_a_signature_is_trimmed_to_the_new_text() {
    let (t, mb) = setup().await;
    let from = sender();
    let body = "Adjunto la factura corregida.\r\n\r\n\r\n\r\nGracias!\r\n\r\n\
        -- \r\nJuan Pérez\r\nTel 11 5555 5555\r\n\r\n\
        El lun, 15 jun 2026 a las 10:00, Cliente <c@x.test> escribió:\r\n> la factura venia mal\r\n> avisame";
    let raw = mail_with(
        &from,
        &mb.own,
        "Re: Factura",
        &message_id(),
        "text/plain",
        body,
    );
    deliver(&[&mb.own], &raw).await.ok(202);
    let english = "Second try.\r\n> old line\r\nOn Mon, Jun 15, 2026 at 10:00 AM Bob <b@x.test> wrote:\r\n> quoted\r\nAfter the marker";
    let raw = mail_with(
        &from,
        &mb.own,
        "Re: Invoice",
        &message_id(),
        "text/plain",
        english,
    );
    deliver(&[&mb.own], &raw).await.ok(202);

    let list = conversations(ACME, &t, &from).await;
    assert_eq!(list.len(), 1, "one conversation per sender: {list:?}");
    let messages = texts(ACME, &t, list[0]["id"].as_str().unwrap()).await;
    assert_eq!(messages.len(), 2, "{messages:?}");
    assert_eq!(
        messages[0]["text"],
        "Re: Factura\nAdjunto la factura corregida.\n\nGracias!"
    );
    assert_eq!(messages[1]["text"], "Re: Invoice\nSecond try.");
}

/// S2: a mail that created no document (no attachment) never reaches the Console.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a_mail_without_an_invoice_creates_no_console_conversation() {
    let (t, mb) = setup().await;
    let from = sender();
    let raw = mail(&from, &mb.own, &message_id(), &[]);
    let body = deliver(&[&mb.own], &raw).await.ok(202);
    assert_eq!(body["ignoredReason"], "NO_VALID_ATTACHMENTS", "{body}");
    assert!(conversations(ACME, &t, &from).await.is_empty());
}

/// S2, S5: the same Message-ID delivered twice is one message and one conversation; a second mail
/// from the same address in another case joins the conversation; the documents link to it.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a_duplicate_message_id_creates_one_message_and_the_document_is_linked() {
    let (t, mb) = setup().await;
    let from = sender();
    let id = message_id();
    let raw = mail_with(&from, &mb.own, "Factura", &id, "text/plain", "Hola");
    let first = deliver(&[&mb.own], &raw).await.ok(202);
    let again = deliver(&[&mb.own], &raw).await.ok(202);
    assert_eq!(created(&first), created(&again));

    let list = conversations(ACME, &t, &from).await;
    assert_eq!(list.len(), 1, "{list:?}");
    let conversation = list[0]["id"].as_str().unwrap();
    assert_eq!(texts(ACME, &t, conversation).await.len(), 1);

    let upper = from.to_uppercase();
    let raw = mail_with(&upper, &mb.own, "Otra", &message_id(), "text/plain", "Chau");
    deliver(&[&mb.own], &raw).await.ok(202);
    assert_eq!(conversations(ACME, &t, &from).await.len(), 1);
    assert_eq!(texts(ACME, &t, conversation).await.len(), 2);

    let path = format!("{ARCONTE}/conversations/{conversation}/documents");
    let linked = get(ACME, &path, &t).await.ok(200);
    let ids: Vec<&str> = linked["documents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["id"].as_str().unwrap())
        .collect();
    let want = created(&first);
    assert!(
        want.iter().all(|w| ids.contains(&w.as_str())),
        "{ids:?} vs {want:?}"
    );

    // S5: the document links follow the same gates as the Console: another tenant gets a
    // not-found and a user without the Arconte read grant is forbidden.
    let globex = admin(GLOBEX).await;
    assert_eq!(get(GLOBEX, &path, &globex).await.status, 404);
    let unrelated = user_with(ACME, &["tool.email-mailbox:execute"]).await;
    assert_eq!(get(ACME, &path, &unrelated).await.status, 403);
}

/// S3: hostile markup in an HTML-only mail never reaches the stored text: no tag, no link target,
/// no script.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn hostile_html_is_stored_as_inert_text() {
    let (t, mb) = setup().await;
    let from = sender();
    let html =
        "<p>Hola</p><a href=\"javascript:alert(1)\">x</a><script>alert(1)</script><p>Chau</p>";
    let raw = mail_with(&from, &mb.own, "Factura", &message_id(), "text/html", html);
    deliver(&[&mb.own], &raw).await.ok(202);
    let list = conversations(ACME, &t, &from).await;
    assert_eq!(list.len(), 1, "{list:?}");
    let messages = texts(ACME, &t, list[0]["id"].as_str().unwrap()).await;
    let text = messages[0]["text"].as_str().unwrap().to_lowercase();
    for never in ["<", "href", "script", "javascript"] {
        assert!(!text.contains(never), "{never:?} leaked into {text:?}");
    }
    assert!(text.contains("hola") && text.contains("chau"), "{text:?}");
}

/// S5: the Console's own gate (`tool.chat-console-read:execute`) and tenant isolation.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn the_email_conversation_needs_the_console_grant_and_is_invisible_to_another_tenant() {
    let (t, mb) = setup().await;
    let from = sender();
    let raw = mail_with(
        &from,
        &mb.own,
        "Factura",
        &message_id(),
        "text/plain",
        "Hola",
    );
    deliver(&[&mb.own], &raw).await.ok(202);
    let id = conversations(ACME, &t, &from).await[0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let reader = user_with(ACME, &[READ]).await;
    assert_eq!(conversations(ACME, &reader, &from).await.len(), 1);
    let nobody = user_with(ACME, &["tool.email-mailbox:execute"]).await;
    let path = format!("/api/chat/conversations/{id}");
    assert_eq!(get(ACME, &path, &nobody).await.status, 403);

    let globex = admin(GLOBEX).await;
    assert!(conversations(GLOBEX, &globex, &from).await.is_empty());
    assert_eq!(get(GLOBEX, &path, &globex).await.status, 404);
    let messages = format!("{path}/messages");
    assert_eq!(get(GLOBEX, &messages, &globex).await.status, 404);
}

/// S1: the channel is receive-only: a reply is refused with a problem and stores nothing; the
/// reading of the document never queues an automatic reply into it either.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn an_email_conversation_cannot_be_answered_and_gets_no_automatic_reply() {
    let (t, mb) = setup().await;
    let body = json!({ "readingModels": ["read/good"], "controlModel": "ctrl/agree",
                       "features": { "EmailIntake": true, "WhatsAppReply": true } });
    api(
        Method::PUT,
        ACME,
        &format!("{ARCONTE}/settings"),
        Some(&t),
        Some(body),
    )
    .await
    .ok(200);
    let from = sender();
    let raw = mail_with(
        &from,
        &mb.own,
        "Factura",
        &message_id(),
        "text/plain",
        "Hola",
    );
    let delivered = deliver(&[&mb.own], &raw).await.ok(202);
    wait_read(ACME, &t, &created(&delivered)[0]).await;
    let id = conversations(ACME, &t, &from).await[0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let sender_token = user_with(ACME, &[READ, SEND]).await;
    let path = format!("/api/chat/conversations/{id}/messages");
    let refused = api(
        Method::POST,
        ACME,
        &path,
        Some(&sender_token),
        Some(json!({ "text": "Gracias" })),
    )
    .await;
    refused.problem(409, "CHANNEL_READ_ONLY");
    let messages = texts(ACME, &t, &id).await;
    assert_eq!(messages.len(), 1, "{messages:?}");
    assert_eq!(messages[0]["source"], "channel");
}
