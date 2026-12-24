//! Several mailboxes per tenant (A13, S13), the recent-mail list of a mailbox (S1, S4), the
//! forwarding-confirmation code (S10) and the mail to an alias nobody owns (S11).
//!
//! Contract fixed here (odd/tasks/email-intake.md L10, resolved by these tests):
//! * `POST /admin/email-mailboxes` body `{key, name, purpose, ownAddress?, maxAttachments?,
//!   maxAttachmentBytes?}` (limits default to the platform ceilings) answers 201; `PUT .../{id}` is
//!   a full replacement of everything but the `key`; `DELETE .../{id}` answers 204 and removes the
//!   mailbox with its mail list (the documents it created stay); an unknown or other tenant's id is
//!   404 `EMAIL_MAILBOX_NOT_FOUND`.
//! * A repeated `key` in the tenant is 409 `EMAIL_MAILBOX_KEY_TAKEN`; an `ownAddress` already used
//!   by any mailbox of any tenant (compared without regard to case) is 409 `EMAIL_ADDRESS_TAKEN`,
//!   whose detail never names the other tenant. Nothing is stored.
//! * `GET .../{id}/messages` answers `{messages: [...]}`, newest first; each is `{id, receivedAt,
//!   messageId, from, subject, result: "created" | "ignored", reason (the ignored reason or null),
//!   documentsCreated, discarded: [{code, attachmentIndex}], confirmationCode (or null)}`. Never the
//!   body of the mail. The same mail delivered again is not listed twice.
//! * A forwarding-confirmation mail (Gmail/Outlook) creates no document in any state of
//!   `EmailIntake`: it is `ignored` with reason `FORWARDING_CONFIRMATION` and carries its code.
//! * A mail to an unknown alias is ignored `UNKNOWN_RECIPIENT`, logged by the platform only.

use super::*;

/// A mail like `mail()` with the subject and the text body replaced.
fn text_mail(
    from: &str,
    to: &str,
    id: &str,
    subject: &str,
    body: &str,
    atts: &[Attachment],
) -> Vec<u8> {
    let raw = String::from_utf8(mail(from, to, id, atts)).unwrap();
    raw.replace("Subject: Factura", &format!("Subject: {subject}"))
        .replace("Adjunto la factura.", body)
        .into_bytes()
}

fn ids(list: &[Value]) -> Vec<&str> {
    list.iter()
        .map(|m| m["messageId"].as_str().unwrap())
        .collect()
}

async fn setup(model: &str, intake: bool) -> String {
    stub::ensure();
    reset_settings().await;
    configure(ACME, model, intake).await;
    reset_mailbox(ACME).await;
    admin(ACME).await
}

/// A13 (S13, S2, S8): two mailboxes of one tenant receive separately, each with its own address,
/// alias, limits and list; a repeated key or an address already taken (by this tenant or another)
/// is refused and stores nothing; deleting one leaves the other working.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a13_two_mailboxes_of_a_tenant_receive_separately_with_their_own_limits_and_lists() {
    let t = setup("read/good", true).await;
    reset_mailbox(GLOBEX).await;
    let globex_t = admin(GLOBEX).await;
    let fact_own = format!("{}@clientes.example.test", unique("facturas-"));
    let comp_own = format!("{}@clientes.example.test", unique("compras-"));
    let fact = create_mailbox(ACME, &t, "facturas", Some(&fact_own), 1, CEILING_BYTES)
        .await
        .ok(201);
    let comp = create_mailbox(ACME, &t, "compras", Some(&comp_own), 3, CEILING_BYTES)
        .await
        .ok(201);
    let (fact_id, comp_id) = (fact["id"].as_str().unwrap(), comp["id"].as_str().unwrap());
    assert_ne!(fact_id, comp_id);
    assert_eq!(fact["aliasAddress"], alias_of(ACME, "facturas").as_str());
    assert_eq!(comp["aliasAddress"], alias_of(ACME, "compras").as_str());
    let both = get(ACME, MAILBOXES, &t).await.ok(200);
    assert_eq!(both["mailboxes"].as_array().unwrap().len(), 2, "{both}");

    // Each mailbox applies its own limits: one attachment for `facturas`, three for `compras`.
    let atts = |tag: &str| -> Vec<Attachment> {
        (0..2)
            .map(|i| Attachment::pdf(&format!("{tag}{i}.pdf"), pdf(&unique(tag))))
            .collect()
    };
    let (m1, m2, m3) = (message_id(), message_id(), message_id());
    let before = footprint(ACME).await;
    let from = "proveedor@ferreteria.example.test";
    let body = deliver(&[&fact_own], &mail(from, &fact_own, &m1, &atts("f")))
        .await
        .ok(202);
    assert_eq!(created(&body).len(), 1, "{body}");
    assert_eq!(
        body["discarded"][0]["code"], "EMAIL_TOO_MANY_ATTACHMENTS",
        "{body}"
    );
    let doc = get(
        ACME,
        &format!("{ARCONTE}/documents/{}", created(&body)[0]),
        &t,
    )
    .await
    .ok(200);
    let reference = doc["sourceReference"].as_str().unwrap();
    assert!(
        reference.contains(fact_id) && reference.contains(&m1),
        "{reference}"
    );
    let comp_alias = comp["aliasAddress"].as_str().unwrap();
    let body = deliver(&[comp_alias], &mail(from, comp_alias, &m2, &atts("c")))
        .await
        .ok(202);
    assert_eq!(created(&body).len(), 2, "{body}");
    assert_eq!(body["discarded"], json!([]));

    // The same mail (same message-id) delivered to both mailboxes is one document in each.
    let shared = mail(
        from,
        &fact_own,
        &m3,
        &[Attachment::pdf("s.pdf", pdf(&unique("shared-")))],
    );
    let one = created(&deliver(&[&fact_own], &shared).await.ok(202));
    let two = created(&deliver(&[&comp_own], &shared).await.ok(202));
    assert_eq!((one.len(), two.len()), (1, 1));
    assert_ne!(one, two, "idempotency is per mailbox");
    assert_eq!(created(&deliver(&[&fact_own], &shared).await.ok(202)), one);
    assert_eq!(footprint(ACME).await.0, before.0 + 1 + 2 + 2);

    // Each list shows its own mail only.
    let f_list = messages(ACME, &t, fact_id).await;
    let c_list = messages(ACME, &t, comp_id).await;
    let (mut f_ids, mut c_ids) = (ids(&f_list), ids(&c_list));
    f_ids.sort_unstable();
    c_ids.sort_unstable();
    let (mut want_f, mut want_c) = (
        vec![m1.as_str(), m3.as_str()],
        vec![m2.as_str(), m3.as_str()],
    );
    want_f.sort_unstable();
    want_c.sort_unstable();
    assert_eq!((f_ids, c_ids), (want_f, want_c));

    // A key already in the tenant, or an address already in use, is refused; nothing changes.
    let snapshot = get(ACME, MAILBOXES, &t).await.ok(200);
    let dup = create_mailbox(ACME, &t, "facturas", None, 2, 1000).await;
    dup.problem(409, "EMAIL_MAILBOX_KEY_TAKEN");
    let same_tenant = create_mailbox(ACME, &t, "otra", Some(&comp_own), 2, 1000).await;
    same_tenant.problem(409, "EMAIL_ADDRESS_TAKEN");
    let shouting = comp_own.to_uppercase();
    create_mailbox(ACME, &t, "otra", Some(&shouting), 2, 1000)
        .await
        .problem(409, "EMAIL_ADDRESS_TAKEN");
    put_mailbox(ACME, &t, fact_id, Some(&comp_own), 1, 1000)
        .await
        .problem(409, "EMAIL_ADDRESS_TAKEN");
    assert_eq!(get(ACME, MAILBOXES, &t).await.ok(200), snapshot);
    // Another tenant cannot take acme's address, and the refusal does not name acme.
    let taken = create_mailbox(GLOBEX, &globex_t, "facturas", Some(&fact_own), 2, 1000).await;
    let problem = taken.problem(409, "EMAIL_ADDRESS_TAKEN");
    assert!(!problem.to_string().contains("acme"), "{problem}");
    assert_eq!(
        get(GLOBEX, MAILBOXES, &globex_t).await.ok(200)["mailboxes"],
        json!([]),
        "nothing stored in globex"
    );
    // The same key in another tenant is fine: the alias carries the tenant.
    let ok = create_mailbox(GLOBEX, &globex_t, "facturas", None, 2, 1000)
        .await
        .ok(201);
    assert_eq!(ok["aliasAddress"], alias_of(GLOBEX, "facturas").as_str());

    // Deleting `compras` leaves `facturas` working and its documents in place.
    let docs = footprint(ACME).await;
    let gone = api(
        Method::DELETE,
        ACME,
        &format!("{MAILBOXES}/{comp_id}"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(gone.status.as_u16(), 204);
    get(ACME, &format!("{MAILBOXES}/{comp_id}/messages"), &t)
        .await
        .problem(404, "EMAIL_MAILBOX_NOT_FOUND");
    for to in [comp_own.as_str(), comp_alias] {
        let raw = mail(
            from,
            to,
            &message_id(),
            &[Attachment::pdf("x.pdf", pdf(&unique("gone-")))],
        );
        let body = deliver(&[to], &raw).await.ok(202);
        assert_eq!(body["ignoredReason"], "UNKNOWN_RECIPIENT", "{to}: {body}");
    }
    assert_eq!(footprint(ACME).await, docs);
    let raw = mail(
        from,
        &fact_own,
        &message_id(),
        &[Attachment::pdf("y.pdf", pdf(&unique("still-")))],
    );
    assert_eq!(created(&deliver(&[&fact_own], &raw).await.ok(202)).len(), 1);
    reset_settings().await;
    reset_mailbox(ACME).await;
    reset_mailbox(GLOBEX).await;
}

/// S4/S1: the mailbox's recent mail shows every mail received with its result: created (with the
/// attachments discarded), ignored with its reason; never the body; grant-gated and tenant-isolated.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn the_mailbox_lists_each_received_mail_with_its_result_and_only_to_its_tenant() {
    let t = setup("read/good", true).await;
    let mb = register_mailbox(ACME, KEY).await;
    let from = "proveedor@ferreteria.example.test";
    let zip = Attachment {
        name: "factura.zip".into(),
        content_type: "application/zip",
        bytes: b"PK\x03\x04 not an invoice".to_vec(),
    };
    assert_eq!(
        messages(ACME, &t, &mb.id).await.len(),
        0,
        "nothing received yet"
    );

    let (ok_id, mixed_id, none_id, off_id) =
        (message_id(), message_id(), message_id(), message_id());
    let raw = text_mail(
        from,
        &mb.own,
        &ok_id,
        "Factura 1",
        "Texto privado del cuerpo",
        &[Attachment::pdf("a.pdf", pdf(&unique("ls-")))],
    );
    deliver(&[&mb.own], &raw).await.ok(202);
    let raw = mail(
        from,
        &mb.alias,
        &mixed_id,
        &[zip, Attachment::pdf("b.pdf", pdf(&unique("ls-")))],
    );
    deliver(&[&mb.alias], &raw).await.ok(202);
    let raw = mail(from, &mb.own, &none_id, &[]);
    deliver(&[&mb.own], &raw).await.ok(202);
    configure(ACME, "read/good", false).await;
    let raw = mail(
        from,
        &mb.own,
        &off_id,
        &[Attachment::pdf("c.pdf", pdf(&unique("ls-")))],
    );
    deliver(&[&mb.own], &raw).await.ok(202);
    configure(ACME, "read/good", true).await;

    let list = messages(ACME, &t, &mb.id).await;
    assert_eq!(
        ids(&list),
        [
            off_id.as_str(),
            none_id.as_str(),
            mixed_id.as_str(),
            ok_id.as_str()
        ],
        "newest first"
    );
    let by = |id: &str| list.iter().find(|m| m["messageId"] == id).unwrap();
    let ok = by(&ok_id);
    assert_eq!(
        (ok["result"].as_str(), ok["documentsCreated"].as_i64()),
        (Some("created"), Some(1))
    );
    assert_eq!(ok["reason"], Value::Null);
    assert_eq!(ok["discarded"], json!([]));
    assert_eq!(ok["confirmationCode"], Value::Null);
    assert_eq!(ok["subject"], "Factura 1");
    assert!(ok["from"].as_str().unwrap().contains(from), "{ok}");
    assert!(!ok["receivedAt"].as_str().unwrap().is_empty());
    let mixed = by(&mixed_id);
    assert_eq!(
        (mixed["result"].as_str(), mixed["documentsCreated"].as_i64()),
        (Some("created"), Some(1))
    );
    assert_eq!(
        mixed["discarded"][0]["code"],
        "ARCONTE_FILE_TYPE_NOT_SUPPORTED"
    );
    assert_eq!(mixed["discarded"][0]["attachmentIndex"], 0);
    for (id, reason) in [
        (&none_id, "NO_VALID_ATTACHMENTS"),
        (&off_id, "EMAIL_INTAKE_DISABLED"),
    ] {
        let m = by(id);
        assert_eq!(
            (m["result"].as_str(), m["reason"].as_str()),
            (Some("ignored"), Some(reason)),
            "{m}"
        );
        assert_eq!(m["documentsCreated"], 0);
    }
    assert!(
        !serde_json::to_string(&list)
            .unwrap()
            .contains("Texto privado"),
        "no body is kept"
    );

    // The same mail again is not listed twice.
    deliver(
        &[&mb.own],
        &text_mail(
            from,
            &mb.own,
            &ok_id,
            "Factura 1",
            "x",
            &[Attachment::pdf("a.pdf", pdf(&unique("ls-")))],
        ),
    )
    .await
    .ok(202);
    assert_eq!(messages(ACME, &t, &mb.id).await.len(), 4);

    // Grant-gated and tenant-isolated.
    let nobody = user_with(ACME, &["arconte_documents:read"]).await;
    get(ACME, &format!("{MAILBOXES}/{}/messages", mb.id), &nobody)
        .await
        .problem(403, "FORBIDDEN");
    let globex_t = admin(GLOBEX).await;
    get(
        GLOBEX,
        &format!("{MAILBOXES}/{}/messages", mb.id),
        &globex_t,
    )
    .await
    .problem(404, "EMAIL_MAILBOX_NOT_FOUND");
    reset_mailbox(GLOBEX).await;
    let other = register_mailbox(GLOBEX, KEY).await;
    assert_eq!(
        messages(GLOBEX, &globex_t, &other.id).await.len(),
        0,
        "globex sees none of acme's mail"
    );
    reset_mailbox(GLOBEX).await;
    reset_settings().await;
    reset_mailbox(ACME).await;
}

/// S10: a Gmail/Outlook forwarding-confirmation mail to an alias creates no document, whatever
/// `EmailIntake` says, and shows in that mailbox's list with its code.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a_forwarding_confirmation_mail_creates_no_document_and_shows_its_code() {
    let t = setup("read/good", false).await;
    let mb = register_mailbox(ACME, KEY).await;
    let other = register_mailbox(ACME, "compras").await;
    let before = footprint(ACME).await;
    let jobs = all_reading_jobs().await;
    let gmail = text_mail(
        "forwarding-noreply@google.com",
        &mb.alias,
        &message_id(),
        "(#123456) Gmail Forwarding Confirmation - Receive Mail from facturas@clientes.example.test",
        "facturas@clientes.example.test has requested to automatically forward mail to you. \
         Confirmation code: 123456",
        // Even with a readable attachment: a confirmation never reaches Arconte.
        &[Attachment::pdf("x.pdf", pdf(&unique("confirm-")))],
    );
    let body = deliver(&[&mb.alias], &gmail).await.ok(202);
    assert_eq!(body["ignoredReason"], "FORWARDING_CONFIRMATION", "{body}");
    assert_eq!(body["documents"], json!([]));

    let spanish = text_mail(
        "forwarding-noreply@google.com",
        &mb.alias,
        &message_id(),
        "Confirmación de reenvío de Gmail: recibir correo de facturas@clientes.example.test",
        "Código de confirmación: 654321",
        &[],
    );
    deliver(&[&mb.alias], &spanish).await.ok(202);
    assert_eq!(
        footprint(ACME).await,
        before,
        "no document, with the feature off"
    );
    // And with it on.
    configure(ACME, "read/good", true).await;
    let again = text_mail(
        "forwarding-noreply@google.com",
        &mb.alias,
        &message_id(),
        "(#987654) Gmail Forwarding Confirmation - Receive Mail",
        "Confirmation code: 987654",
        &[Attachment::pdf("y.pdf", pdf(&unique("confirm-")))],
    );
    let body = deliver(&[&mb.alias], &again).await.ok(202);
    assert_eq!(body["ignoredReason"], "FORWARDING_CONFIRMATION", "{body}");
    assert_eq!(footprint(ACME).await, before);
    assert_eq!(all_reading_jobs().await, jobs, "no reading queued");

    let list = messages(ACME, &t, &mb.id).await;
    let codes: Vec<&str> = list
        .iter()
        .map(|m| m["confirmationCode"].as_str().unwrap())
        .collect();
    assert_eq!(
        codes,
        ["987654", "654321", "123456"],
        "newest first: {list:?}"
    );
    for m in &list {
        assert_eq!(
            (m["result"].as_str(), m["reason"].as_str()),
            (Some("ignored"), Some("FORWARDING_CONFIRMATION"))
        );
        assert_eq!(m["documentsCreated"], 0);
    }
    assert_eq!(
        messages(ACME, &t, &other.id).await.len(),
        0,
        "only the mailbox it was sent to"
    );
    reset_settings().await;
    reset_mailbox(ACME).await;
}

/// S11: a mail to an alias nobody owns creates nothing in any tenant and shows in no tenant's
/// list (the platform's log is its only trace; it never holds bodies or codes).
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a_mail_to_an_unknown_alias_creates_nothing_and_no_tenant_sees_it() {
    let t = setup("read/good", true).await;
    let globex_t = admin(GLOBEX).await;
    let acme_mb = register_mailbox(ACME, KEY).await;
    reset_mailbox(GLOBEX).await;
    let globex_mb = register_mailbox(GLOBEX, KEY).await;
    let before = (footprint(ACME).await, footprint(GLOBEX).await);
    let lists = (
        messages(ACME, &t, &acme_mb.id).await.len(),
        messages(GLOBEX, &globex_t, &globex_mb.id).await.len(),
    );
    let jobs = all_reading_jobs().await;

    let mut sent = Vec::new();
    for to in [
        alias_of(ACME, "no-existe"),
        alias_of("inexistente.localhost", KEY),
        env("EMAIL_INBOUND_ADDRESS").replacen('@', "+acme@", 1),
        "nadie@clientes.example.test".to_string(),
    ] {
        let id = message_id();
        let subject = format!("Secreto {}", unique("subj-"));
        let raw = text_mail(
            "forwarding-noreply@google.com",
            &to,
            &id,
            &subject,
            "Confirmation code: 424242",
            &[Attachment::pdf("z.pdf", pdf(&unique("unknown-")))],
        );
        let body = deliver(&[&to], &raw).await.ok(202);
        assert_eq!(body["ignoredReason"], "UNKNOWN_RECIPIENT", "{to}: {body}");
        assert_eq!(body["documents"], json!([]));
        sent.push((id, subject));
    }
    assert_eq!((footprint(ACME).await, footprint(GLOBEX).await), before);
    assert_eq!(all_reading_jobs().await, jobs);
    let (a, g) = (
        messages(ACME, &t, &acme_mb.id).await,
        messages(GLOBEX, &globex_t, &globex_mb.id).await,
    );
    assert_eq!((a.len(), g.len()), lists, "no tenant's list grew");
    let shown = format!("{a:?}{g:?}");
    for (id, subject) in sent {
        assert!(
            !shown.contains(&id) && !shown.contains(&subject),
            "{id} leaked"
        );
    }
    assert!(
        !shown.contains("424242"),
        "an unrouted confirmation code is shown to nobody"
    );
    reset_settings().await;
    reset_mailbox(ACME).await;
    reset_mailbox(GLOBEX).await;
}
