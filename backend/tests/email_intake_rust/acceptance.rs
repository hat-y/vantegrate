//! The inbound webhook: A4-A12 (S2-S4, S8, S9).

use super::*;

async fn setup_acme(model: &str) -> (String, Mb) {
    stub::ensure();
    reset_settings().await;
    configure(ACME, model, true).await;
    reset_mailbox(ACME).await;
    let mb = register_own_address(ACME).await;
    (admin(ACME).await, mb)
}

fn reasons(body: &Value) -> Vec<(String, i64)> {
    body["discarded"]
        .as_array()
        .unwrap_or_else(|| panic!("no discarded list in {body}"))
        .iter()
        .map(|d| {
            (
                d["code"].as_str().unwrap().to_string(),
                d["attachmentIndex"].as_i64().unwrap(),
            )
        })
        .collect()
}

/// A4 (S3, S4, S9): a signed mail to the own address creates one Arconte document of source `email`
/// in `processing`, with the attachment's bytes, and enqueues its reading.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a4_a_signed_mail_to_the_own_address_creates_a_processing_email_document_with_its_reading_queued()
 {
    // `slow/*` keeps the reading running for 12 s: the document is still `processing` below.
    let (t, mb) = setup_acme("slow/hold").await;
    let own = mb.own.clone();
    let before = footprint(ACME).await;
    let (id, file) = (message_id(), pdf(&unique("own-")));
    let raw = mail(
        "proveedor@ferreteria.example.test",
        &own,
        &id,
        &[Attachment::pdf("FA-0004-1.pdf", file.clone())],
    );

    let res = deliver(&[&own], &raw).await;
    let body = res.ok(202);
    assert_eq!(body["ignoredReason"], Value::Null, "{body}");
    assert_eq!(body["discarded"], json!([]));
    let docs = created(&body);
    assert_eq!(docs.len(), 1, "{body}");
    assert_eq!(body["documents"][0]["fileName"], "FA-0004-1.pdf");
    assert_eq!(body["documents"][0]["attachmentIndex"], 0);

    let doc = get(ACME, &format!("{ARCONTE}/documents/{}", docs[0]), &t)
        .await
        .ok(200);
    assert_eq!(doc["source"], "email");
    assert_eq!(doc["status"], "processing", "{doc}");
    assert_eq!(doc["fileName"], "FA-0004-1.pdf");
    assert_eq!(doc["contentType"], "application/pdf");
    assert_eq!(doc["fileSize"], file.len() as i64);
    let reference = doc["sourceReference"].as_str().unwrap();
    assert!(
        reference.contains(&id) && reference.contains(&mb.id) && reference.ends_with(":0"),
        "mailbox, message-id and attachment index: {reference}"
    );
    let stored = get(ACME, &format!("{ARCONTE}/documents/{}/file", docs[0]), &t).await;
    assert_eq!(stored.status, 200);
    assert_eq!(stored.bytes, file, "the original attachment is kept");
    assert_eq!(reading_jobs(&docs[0]).await, 1, "one reading queued");

    let after = footprint(ACME).await;
    assert_eq!(after.0, before.0 + 1);
    let listed = documents(ACME, "source=email&pageSize=100").await;
    assert!(
        listed["documents"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["id"] == docs[0].as_str()),
        "listed with source=email"
    );
    reset_settings().await;
    reset_mailbox(ACME).await;
}

/// A5 (S2): the alias of the global inbox picks the tenant; the From header never does; an unknown
/// recipient is ignored and creates nothing anywhere.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a5_the_alias_of_the_global_inbox_picks_the_tenant_and_the_sender_never_does() {
    let (_t, acme_mb) = setup_acme("read/good").await;
    let globex_own = register_own_address(GLOBEX).await.own;
    configure(GLOBEX, "read/good", true).await;
    let (acme_before, globex_before) = (footprint(ACME).await, footprint(GLOBEX).await);

    // A sender that is globex's own address writes to acme's alias: it is acme's document.
    let alias = acme_mb.alias.clone();
    assert_eq!(alias, alias_of(ACME, KEY));
    let raw = mail(
        &globex_own,
        &alias,
        &message_id(),
        &[Attachment::pdf("a.pdf", pdf(&unique("alias-")))],
    );
    let docs = created(&deliver(&[&alias], &raw).await.ok(202));
    assert_eq!(docs.len(), 1);
    let acme_after = footprint(ACME).await;
    assert_eq!(acme_after.0, acme_before.0 + 1);
    assert!(acme_after.1.contains(&docs[0]));
    assert_eq!(
        footprint(GLOBEX).await,
        globex_before,
        "globex is untouched"
    );

    // Recipients that match nobody: 202, a reason, and no document in either tenant.
    for nobody in [
        "nadie@clientes.example.test".to_string(),
        alias_of("inexistente.localhost", KEY),
        alias_of(ACME, "no-existe"),
        // The old alias without a mailbox key picks nobody: the key is part of the address.
        env("EMAIL_INBOUND_ADDRESS").replacen('@', "+acme@", 1),
        env("EMAIL_INBOUND_ADDRESS"),
    ] {
        let raw = mail(
            "proveedor@ferreteria.example.test",
            &nobody,
            &message_id(),
            &[Attachment::pdf("b.pdf", pdf(&unique("nobody-")))],
        );
        let body = deliver(&[&nobody], &raw).await.ok(202);
        assert_eq!(
            body["ignoredReason"], "UNKNOWN_RECIPIENT",
            "{nobody}: {body}"
        );
        assert_eq!(body["documents"], json!([]));
    }
    assert_eq!(footprint(ACME).await, acme_after);
    assert_eq!(footprint(GLOBEX).await, globex_before);
    reset_settings().await;
    reset_mailbox(ACME).await;
    reset_mailbox(GLOBEX).await;
}

/// A6 (S3): a refused signature is 401 PROVIDER_UNAUTHORIZED (RFC 9457) and changes nothing.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a6_an_invalid_signature_is_401_and_creates_nothing() {
    let (_t, mb) = setup_acme("read/good").await;
    let own = mb.own;
    let before = footprint(ACME).await;
    let raw = mail(
        "proveedor@ferreteria.example.test",
        &own,
        &message_id(),
        &[Attachment::pdf("c.pdf", pdf(&unique("sig-")))],
    );
    let body = envelope(&[&own], &raw);
    let good = gate_headers(&body);
    let no_token: Vec<_> = good
        .iter()
        .filter(|(k, _)| *k != "authorization")
        .cloned()
        .collect();
    let wrong_token: Vec<_> = good
        .iter()
        .map(|(k, v)| match *k {
            "authorization" => (*k, "Bearer not-the-provider-token-000000000".to_string()),
            _ => (*k, v.clone()),
        })
        .collect();
    let no_signature: Vec<_> = good
        .iter()
        .filter(|(k, _)| !k.starts_with("x-webhook"))
        .cloned()
        .collect();
    let other_body = gate_headers(b"{}");
    for headers in [Vec::new(), no_token, wrong_token, no_signature, other_body] {
        let res = send(
            Method::POST,
            PLATFORM,
            INBOUND,
            &headers,
            None,
            Some(body.clone()),
        )
        .await;
        res.problem(401, "PROVIDER_UNAUTHORIZED");
    }
    // A user's session is not the provider's credential either.
    let user = admin(ACME).await;
    send(
        Method::POST,
        PLATFORM,
        INBOUND,
        &[],
        Some(&user),
        Some(body.clone()),
    )
    .await
    .problem(401, "PROVIDER_UNAUTHORIZED");
    assert_eq!(footprint(ACME).await, before);
    // The same mail, signed properly, is accepted: the refusals were about the signature.
    assert_eq!(created(&deliver(&[&own], &raw).await.ok(202)).len(), 1);
    reset_settings().await;
    reset_mailbox(ACME).await;
}

/// A7 (S4): `EmailIntake` is off by default and honoured when off; an unlicensed `arconte` module
/// ignores the mail too. Nothing is created and no reading is queued.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a7_with_email_intake_or_the_arconte_module_off_the_mail_is_ignored_and_nothing_is_created()
{
    let _licence = licence_guard::LicenceGuard::new("globex", "arconte");
    let (t, mb) = setup_acme("read/good").await;
    let own = mb.own;
    let raw = mail(
        "proveedor@ferreteria.example.test",
        &own,
        &message_id(),
        &[Attachment::pdf("d.pdf", pdf(&unique("off-")))],
    );
    let jobs_before = all_reading_jobs().await;

    // Default: no stored settings row means the feature is OFF.
    reset_settings().await;
    let defaults = get(ACME, &format!("{ARCONTE}/settings"), &t).await.ok(200);
    assert_eq!(defaults["features"]["EmailIntake"], false, "{defaults}");
    let before = footprint(ACME).await;
    let body = deliver(&[&own], &raw).await.ok(202);
    assert_eq!(body["ignoredReason"], "EMAIL_INTAKE_DISABLED", "{body}");
    assert_eq!(body["documents"], json!([]));
    assert_eq!(footprint(ACME).await, before);

    // Explicitly off.
    configure(ACME, "read/good", false).await;
    let body = deliver(&[&own], &raw).await.ok(202);
    assert_eq!(body["ignoredReason"], "EMAIL_INTAKE_DISABLED", "{body}");
    assert_eq!(footprint(ACME).await, before);

    // Module off: globex has a mailbox and the feature on, but no `arconte` licence.
    let globex_own = register_own_address(GLOBEX).await.own;
    sqlx::query("INSERT INTO tenant_modules (tenant_id, module_key) SELECT id, 'arconte' FROM tenants WHERE slug = 'globex' ON CONFLICT DO NOTHING")
        .execute(&sql().await)
        .await
        .unwrap();
    configure(GLOBEX, "read/good", true).await;
    let globex_before = footprint(GLOBEX).await;
    sqlx::query("DELETE FROM tenant_modules WHERE module_key = 'arconte' AND tenant_id = (SELECT id FROM tenants WHERE slug = 'globex')")
        .execute(&sql().await)
        .await
        .unwrap();
    let raw = mail(
        "proveedor@ferreteria.example.test",
        &globex_own,
        &message_id(),
        &[Attachment::pdf("e.pdf", pdf(&unique("nolicence-")))],
    );
    let body = deliver(&[&globex_own], &raw).await.ok(202);
    assert_eq!(body["ignoredReason"], "MODULE_NOT_LICENSED", "{body}");
    assert_eq!(body["documents"], json!([]));
    sqlx::query("INSERT INTO tenant_modules (tenant_id, module_key) SELECT id, 'arconte' FROM tenants WHERE slug = 'globex' ON CONFLICT DO NOTHING")
        .execute(&sql().await)
        .await
        .unwrap();
    assert_eq!(footprint(GLOBEX).await, globex_before);

    let jobs_after = all_reading_jobs().await;
    assert_eq!(jobs_after, jobs_before, "no reading was queued");
    reset_settings().await;
    reset_mailbox(ACME).await;
    reset_mailbox(GLOBEX).await;
}

/// A8 (S4): the same mail twice is one document per attachment (idempotent per message-id and
/// attachment index); the same file under another message-id is a new document.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a8_the_same_mail_twice_creates_one_document_per_attachment() {
    let (t, mb) = setup_acme("read/good").await;
    let own = mb.own;
    let (first, second) = (pdf(&unique("two-a-")), pdf(&unique("two-b-")));
    let id = message_id();
    let raw = mail(
        "proveedor@ferreteria.example.test",
        &own,
        &id,
        &[
            Attachment::pdf("1.pdf", first.clone()),
            Attachment::pdf("2.pdf", second),
        ],
    );
    let before = footprint(ACME).await;
    let docs = created(&deliver(&[&own], &raw).await.ok(202));
    assert_eq!(docs.len(), 2);
    assert_eq!(footprint(ACME).await.0, before.0 + 2);
    let jobs: i64 = reading_jobs(&docs[0]).await + reading_jobs(&docs[1]).await;
    assert_eq!(jobs, 2);

    // n8n retries: same answer, same documents, nothing new, no second reading.
    let again = deliver(&[&own], &raw).await.ok(202);
    let mut replayed = created(&again);
    let mut expected = docs.clone();
    replayed.sort();
    expected.sort();
    assert_eq!(replayed, expected, "{again}");
    assert_eq!(footprint(ACME).await.0, before.0 + 2);
    assert_eq!(
        reading_jobs(&docs[0]).await + reading_jobs(&docs[1]).await,
        2
    );

    // The idempotency key is the message-id, not the file: a new mail with the same file is new.
    let other = mail(
        "proveedor@ferreteria.example.test",
        &own,
        &message_id(),
        &[Attachment::pdf("1.pdf", first)],
    );
    let new = created(&deliver(&[&own], &other).await.ok(202));
    assert_eq!(new.len(), 1);
    assert!(!docs.contains(&new[0]));
    assert_eq!(footprint(ACME).await.0, before.0 + 3);
    let read = wait_read(ACME, &t, &docs[0]).await;
    assert_eq!(read["source"], "email");
    reset_settings().await;
    reset_mailbox(ACME).await;
}

/// A9 (S4, S8): unsupported and oversized attachments are discarded with their reason while the
/// valid one is kept; a mail without any valid attachment creates nothing.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a9_unsupported_and_oversized_attachments_are_discarded_and_a_mail_without_valid_ones_creates_nothing()
 {
    let (t, mb) = setup_acme("read/good").await;
    let own = mb.own;
    put_mailbox(ACME, &t, &mb.id, Some(&own), CEILING_ATTACHMENTS, 4096)
        .await
        .ok(200);
    let zip = Attachment {
        name: "factura.zip".into(),
        content_type: "application/zip",
        bytes: b"PK\x03\x04 not an invoice".to_vec(),
    };
    let mut big = pdf(&unique("big-"));
    big.resize(8192, b' ');
    let big = Attachment::pdf("grande.pdf", big);
    let ok_bytes = pdf(&unique("ok-"));
    let ok = Attachment::pdf("buena.pdf", ok_bytes.clone());
    let before = footprint(ACME).await;

    let raw = mail(
        "proveedor@ferreteria.example.test",
        &own,
        &message_id(),
        &[zip, big, ok],
    );
    let body = deliver(&[&own], &raw).await.ok(202);
    assert_eq!(body["ignoredReason"], Value::Null, "{body}");
    let docs = created(&body);
    assert_eq!(docs.len(), 1, "{body}");
    assert_eq!(body["documents"][0]["fileName"], "buena.pdf");
    assert_eq!(body["documents"][0]["attachmentIndex"], 2);
    assert_eq!(
        reasons(&body),
        vec![
            ("ARCONTE_FILE_TYPE_NOT_SUPPORTED".to_string(), 0),
            ("ARCONTE_FILE_TOO_LARGE".to_string(), 1)
        ]
    );
    assert_eq!(footprint(ACME).await.0, before.0 + 1);
    let stored = get(ACME, &format!("{ARCONTE}/documents/{}/file", docs[0]), &t).await;
    assert_eq!(stored.bytes, ok_bytes);

    // Only unusable attachments, and no attachments at all: ignored, nothing created or queued.
    let after = footprint(ACME).await;
    let jobs_before = all_reading_jobs().await;
    let only_bad = mail(
        "proveedor@ferreteria.example.test",
        &own,
        &message_id(),
        &[Attachment {
            name: "nota.txt".into(),
            content_type: "text/plain",
            bytes: b"hola".to_vec(),
        }],
    );
    let none = mail(
        "proveedor@ferreteria.example.test",
        &own,
        &message_id(),
        &[],
    );
    for raw in [only_bad, none] {
        let body = deliver(&[&own], &raw).await.ok(202);
        assert_eq!(body["ignoredReason"], "NO_VALID_ATTACHMENTS", "{body}");
        assert_eq!(body["documents"], json!([]));
    }
    assert_eq!(footprint(ACME).await, after);
    assert_eq!(all_reading_jobs().await, jobs_before);
    reset_settings().await;
    reset_mailbox(ACME).await;
}

/// A10 (S1, S2): tenant isolation. A mail to globex's address lands in globex only; each tenant
/// sees only its own mailbox and documents; another tenant's document is a 404.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a10_a_mail_lands_only_in_the_tenant_of_its_recipient_and_each_tenant_sees_only_its_own() {
    let _licence = licence_guard::LicenceGuard::new("globex", "arconte");
    let (acme_t, acme_mb) = setup_acme("read/good").await;
    let acme_own = acme_mb.own.clone();
    sqlx::query("INSERT INTO tenant_modules (tenant_id, module_key) SELECT id, 'arconte' FROM tenants WHERE slug = 'globex' ON CONFLICT DO NOTHING")
        .execute(&sql().await)
        .await
        .unwrap();
    let globex_mb = register_own_address(GLOBEX).await;
    let globex_own = globex_mb.own.clone();
    configure(GLOBEX, "read/good", true).await;
    let globex_t = admin(GLOBEX).await;
    let (acme_before, globex_before) = (footprint(ACME).await, footprint(GLOBEX).await);

    let raw = mail(
        "proveedor@ferreteria.example.test",
        &globex_own,
        &message_id(),
        &[Attachment::pdf("g.pdf", pdf(&unique("globex-")))],
    );
    let docs = created(&deliver(&[&globex_own], &raw).await.ok(202));
    assert_eq!(docs.len(), 1);
    assert_eq!(footprint(ACME).await, acme_before, "acme gets nothing");
    let globex_after = footprint(GLOBEX).await;
    assert_eq!(globex_after.0, globex_before.0 + 1);
    assert!(globex_after.1.contains(&docs[0]));
    get(ACME, &format!("{ARCONTE}/documents/{}", docs[0]), &acme_t)
        .await
        .problem(404, "ARCONTE_DOCUMENT_NOT_FOUND");
    get(
        GLOBEX,
        &format!("{ARCONTE}/documents/{}", docs[0]),
        &globex_t,
    )
    .await
    .ok(200);

    // Mailboxes: each tenant lists its own address and its own alias, never the other's, and the
    // other tenant's mailbox, by id, is a 404 for everything (read, change, delete, its mail).
    let (a, g) = (
        get(ACME, MAILBOXES, &acme_t).await.ok(200),
        get(GLOBEX, MAILBOXES, &globex_t).await.ok(200),
    );
    assert_eq!(a["mailboxes"].as_array().unwrap().len(), 1, "{a}");
    assert_eq!(g["mailboxes"].as_array().unwrap().len(), 1, "{g}");
    assert_eq!(a["mailboxes"][0]["ownAddress"], acme_own.as_str());
    assert_eq!(
        a["mailboxes"][0]["aliasAddress"],
        alias_of(ACME, KEY).as_str()
    );
    assert_eq!(g["mailboxes"][0]["ownAddress"], globex_own.as_str());
    assert_eq!(
        g["mailboxes"][0]["aliasAddress"],
        alias_of(GLOBEX, KEY).as_str()
    );
    assert!(!a.to_string().contains(&globex_own) && !g.to_string().contains(&acme_own));
    let foreign = format!("{MAILBOXES}/{}", globex_mb.id);
    get(ACME, &foreign, &acme_t)
        .await
        .problem(404, "EMAIL_MAILBOX_NOT_FOUND");
    get(ACME, &format!("{foreign}/messages"), &acme_t)
        .await
        .problem(404, "EMAIL_MAILBOX_NOT_FOUND");
    put_mailbox(ACME, &acme_t, &globex_mb.id, None, 1, 1000)
        .await
        .problem(404, "EMAIL_MAILBOX_NOT_FOUND");
    api(Method::DELETE, ACME, &foreign, Some(&acme_t), None)
        .await
        .problem(404, "EMAIL_MAILBOX_NOT_FOUND");
    let g_after = get(GLOBEX, MAILBOXES, &globex_t).await.ok(200);
    assert_eq!(g_after, g, "globex's mailbox is untouched");

    // Acme's address brings a document to acme, not to globex.
    let raw = mail(
        "proveedor@ferreteria.example.test",
        &acme_own,
        &message_id(),
        &[Attachment::pdf("a.pdf", pdf(&unique("acme-")))],
    );
    let acme_docs = created(&deliver(&[&acme_own], &raw).await.ok(202));
    assert!(footprint(ACME).await.1.contains(&acme_docs[0]));
    assert_eq!(footprint(GLOBEX).await, globex_after);
    reset_settings().await;
    reset_mailbox(ACME).await;
    reset_mailbox(GLOBEX).await;
}

/// A11 (S4): the existing reading runs on the emailed file (simulated LLM) and the document
/// leaves `processing` with its fields, source `email`, listed in the inbox filtered by source.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a11_the_emailed_attachment_is_read_by_the_existing_reading_and_shows_in_the_inbox() {
    let (t, mb) = setup_acme("read/good").await;
    let own = mb.own;
    let number = format!("{:08}", Uuid::now_v7().as_u128() % 100_000_000);
    let file = pdf(&format!(
        "{} cuit=30712345671 number={number}",
        unique("read-")
    ));
    let raw = mail(
        "proveedor@ferreteria.example.test",
        &own,
        &message_id(),
        &[Attachment::pdf("FA-0004-2.pdf", file.clone())],
    );
    let docs = created(&deliver(&[&own], &raw).await.ok(202));
    assert_eq!(docs.len(), 1);

    let doc = wait_read(ACME, &t, &docs[0]).await;
    assert!(
        doc["status"] == "validated" || doc["status"] == "review",
        "{doc}"
    );
    assert_eq!(doc["source"], "email");
    assert_eq!(doc["supplierName"], "Ferretería Sur S.A.");
    assert_eq!(doc["documentNumber"], number.as_str());
    assert_eq!(doc["model"], "read/good");
    assert_eq!(doc["errorMessage"], Value::Null);
    assert_eq!(
        stub::requests_for(&file).len(),
        1,
        "read once, on that file"
    );

    let listed = documents(ACME, "source=email&pageSize=100").await;
    let row = listed["documents"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["id"] == docs[0].as_str())
        .unwrap_or_else(|| panic!("not listed: {listed}"));
    assert_eq!(row["status"], doc["status"]);
    assert!(listed["counts"]["bySource"]["email"].as_i64().unwrap() >= 1);
    reset_settings().await;
    reset_mailbox(ACME).await;
}

/// A12 (S8): limits are per tenant and bounded by the platform ceilings; over-ceiling values are
/// refused without changing the stored ones; the attachment limit applies to the next mail.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a12_the_limits_are_set_per_tenant_below_the_platform_ceilings_and_apply_to_the_next_mail()
{
    let (t, mb) = setup_acme("read/good").await;
    let own = mb.own.clone();
    let one = format!("{MAILBOXES}/{}", mb.id);
    let saved = put_mailbox(ACME, &t, &mb.id, Some(&own), 2, 100_000)
        .await
        .ok(200);
    assert_eq!(saved["maxAttachments"], 2);
    assert_eq!(saved["maxAttachmentBytes"], 100_000);
    assert_eq!(saved["platformMaxAttachments"], CEILING_ATTACHMENTS);
    assert_eq!(saved["platformMaxAttachmentBytes"], CEILING_BYTES);

    // Above the ceiling, or not positive: 400 with the pointer; the stored limits do not move.
    for (attachments, bytes, pointer) in [
        (CEILING_ATTACHMENTS + 1, 100_000, "/maxAttachments"),
        (0, 100_000, "/maxAttachments"),
        (2, CEILING_BYTES + 1, "/maxAttachmentBytes"),
        (2, 0, "/maxAttachmentBytes"),
    ] {
        let res = put_mailbox(ACME, &t, &mb.id, Some(&own), attachments, bytes).await;
        let problem = res.problem(400, "VALIDATION_ERROR");
        let pointers: Vec<&str> = problem["errors"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["pointer"].as_str().unwrap())
            .collect();
        assert!(pointers.contains(&pointer), "{pointer} in {problem}");
        assert_eq!(get(ACME, &one, &t).await.ok(200), saved, "{pointer}");
    }
    // The same ceilings bound a new mailbox.
    let res = create_mailbox(ACME, &t, "otra", None, CEILING_ATTACHMENTS + 1, 100_000).await;
    res.problem(400, "VALIDATION_ERROR");
    let res = create_mailbox(ACME, &t, "otra", None, 2, CEILING_BYTES + 1).await;
    res.problem(400, "VALIDATION_ERROR");
    assert_eq!(
        get(ACME, MAILBOXES, &t).await.ok(200)["mailboxes"]
            .as_array()
            .unwrap()
            .len(),
        1,
        "nothing was stored"
    );

    // Three valid attachments, limit two: the first two are kept, the third is discarded.
    let atts: Vec<Attachment> = (0..3)
        .map(|i| Attachment::pdf(&format!("f{i}.pdf"), pdf(&unique("lim-"))))
        .collect();
    let before = footprint(ACME).await;
    let body = deliver(
        &[&own],
        &mail(
            "proveedor@ferreteria.example.test",
            &own,
            &message_id(),
            &atts,
        ),
    )
    .await
    .ok(202);
    assert_eq!(created(&body).len(), 2, "{body}");
    assert_eq!(
        reasons(&body),
        vec![("EMAIL_TOO_MANY_ATTACHMENTS".to_string(), 2)]
    );
    assert_eq!(footprint(ACME).await.0, before.0 + 2);

    // Raising the limit in Setup applies to the next mail.
    put_mailbox(ACME, &t, &mb.id, Some(&own), 3, 100_000)
        .await
        .ok(200);
    let atts: Vec<Attachment> = (0..3)
        .map(|i| Attachment::pdf(&format!("g{i}.pdf"), pdf(&unique("lim2-"))))
        .collect();
    let body = deliver(
        &[&own],
        &mail(
            "proveedor@ferreteria.example.test",
            &own,
            &message_id(),
            &atts,
        ),
    )
    .await
    .ok(202);
    assert_eq!(created(&body).len(), 3, "{body}");
    assert_eq!(body["discarded"], json!([]));
    reset_settings().await;
    reset_mailbox(ACME).await;
}
