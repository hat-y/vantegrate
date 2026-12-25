//! The reader itself (S3, S4, S5): what a poll does with a stand-in IMAP server over TLS.
//!
//! Contract fixed here (odd/tasks/email-imap-reader.md, T1):
//! * The first poll after enabling records the folder's highest UID and reads nothing; later polls
//!   read only UIDs above the cursor, hand each mail to the same intake as the n8n webhook (an
//!   Arconte document of source `email` per usable attachment, a line in the mailbox's mail list),
//!   and move the cursor past a mail only after its delivery succeeded.
//! * The client's mailbox is never modified: the only commands are `LOGIN`, `EXAMINE`,
//!   `UID SEARCH UID n:*`, `UID FETCH ... BODY.PEEK[]` and `LOGOUT`; nothing gets `\Seen`.
//! * A changed UIDVALIDITY resets the cursor to the folder's highest UID (no re-reading) and leaves a
//!   notice in `lastError`; a failing delivery stops the batch and is retried; at most 25 mails per
//!   poll; a mail above the raw-size ceiling is skipped without being downloaded.
//! * `lastError` is one of a few generic messages: never the password nor the server's text.

use super::*;

/// The commands the reader may send, and the ones it must never send.
fn assert_read_only(fake: &FakeImap) {
    let commands = fake.commands();
    for c in &commands {
        let allowed = c == "LOGIN"
            || c == "LOGOUT"
            || c == r#"EXAMINE "INBOX""#
            || c.starts_with("UID SEARCH UID ")
            || (c.starts_with("UID FETCH ") && !c.contains("BODY["));
        assert!(allowed, "the reader sent {c:?}; all: {commands:?}");
        for forbidden in [
            "STORE", "MOVE", "COPY", "EXPUNGE", "DELETE", "APPEND", "SELECT", "CLOSE",
        ] {
            assert!(!c.contains(forbidden), "{forbidden} sent: {c:?}");
        }
    }
    assert!(
        fake.seen().is_empty(),
        "a mail was marked read: {:?}",
        fake.seen()
    );
}

/// S3, S4: new mail is ingested (once), already-read UIDs are not read again, the mailbox is only
/// read, the same Message-ID under a new UID creates nothing twice, and the status says so.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn new_mail_is_ingested_once_and_the_mailbox_is_only_read() {
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let mb = mailbox(ACME, &t, "imap-read").await;
    // Mail that was already there when the reading was switched on.
    for _ in 0..2 {
        fake.add_mail(pdf_mail(&mb.own, &message_id(), "Vieja"));
    }
    credential(ACME, &t, &mb.credential, IMAP_USER, IMAP_PASS).await;
    put_imap(ACME, &t, &mb.id, imap_body(&fake, &mb.credential, true))
        .await
        .ok(200);
    let c = cursor(&mb.id).await;
    assert!(c.enabled && c.uid_validity.is_none() && c.last_uid.is_none() && !c.polled);

    // First poll: only records where the folder is. Nothing is read, nothing is created.
    poll(&fake, "acme").await;
    let c = cursor(&mb.id).await;
    assert_eq!((c.uid_validity, c.last_uid), (Some(1000), Some(2)));
    assert!(c.polled && c.error.is_none(), "{:?}", c.error);
    assert!(fake.downloads().is_empty(), "the old mail is not read");
    assert_eq!(documents_of(&mb.id).await, 0);
    assert_eq!(fake.commands(), ["LOGIN", r#"EXAMINE "INBOX""#, "LOGOUT"]);

    // New mail: a PDF (a document) and a text one (listed, ignored).
    let (pdf_id, text_id) = (message_id(), message_id());
    let pdf_uid = fake.add_mail(pdf_mail(&mb.own, &pdf_id, "Factura"));
    let text_uid = fake.add_mail(plain_mail(&mb.own, &text_id, "Hola"));
    fake.clear_commands();
    poll(&fake, "acme").await;
    assert_eq!(fake.downloads(), [pdf_uid, text_uid]);
    assert_read_only(&fake);
    assert!(
        fake.commands()
            .contains(&format!("UID FETCH {pdf_uid} (UID BODY.PEEK[]<0.1048576>)")),
        "{:?}",
        fake.commands()
    );
    assert_eq!(documents_of(&mb.id).await, 1);
    assert_eq!(
        listed_mail(ACME, &t, &mb.id).await,
        [pdf_id.clone(), text_id.clone()]
    );
    let c = cursor(&mb.id).await;
    assert_eq!(c.last_uid, Some(i64::from(text_uid)));
    assert!(c.error.is_none());
    let docs = get(
        ACME,
        &format!("{ARCONTE}/documents?days=365&source=email&pageSize=100"),
        &t,
    )
    .await
    .ok(200);
    assert!(docs["total"].as_i64().unwrap() >= 1, "{docs}");

    // Nothing new: the search is for the next UID only and no mail is downloaded again.
    fake.clear_commands();
    poll(&fake, "acme").await;
    assert!(fake.downloads().is_empty(), "{:?}", fake.downloads());
    assert_eq!(
        fake.commands(),
        [
            "LOGIN".to_string(),
            r#"EXAMINE "INBOX""#.to_string(),
            format!("UID SEARCH UID {}:*", text_uid + 1),
            "LOGOUT".to_string(),
        ]
    );
    assert_eq!(documents_of(&mb.id).await, 1);

    // The same mail under a new UID (a copy the client made): delivered again, created once.
    fake.add_mail(pdf_mail(&mb.own, &pdf_id, "Factura"));
    fake.clear_commands();
    poll(&fake, "acme").await;
    assert_eq!(fake.downloads().len(), 1);
    assert_eq!(documents_of(&mb.id).await, 1, "idempotent by message-id");
    assert_eq!(listed_mail(ACME, &t, &mb.id).await.len(), 2);
    assert_read_only(&fake);

    // The status the admin sees.
    let status = get(ACME, &format!("{MAILBOXES}/{}", mb.id), &t).await;
    assert_no_password("the mailbox", &status.text());
    let status = status.json();
    assert!(status["imap"]["lastPolledAt"].is_string(), "{status}");
    assert_eq!(status["imap"]["lastError"], Value::Null);
    reset_mailboxes(ACME).await;
}

/// S3: a changed UIDVALIDITY resets the cursor to the folder's highest UID: the renumbered folder is
/// not read again, the reset is recorded, and the mail that arrives afterwards is read.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn a_changed_uidvalidity_resets_the_cursor_without_reading_the_folder_again() {
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let mb = enabled_mailbox(ACME, &t, &fake, "imap-validity").await;
    poll(&fake, "acme").await;
    fake.add_mail(pdf_mail(&mb.own, &message_id(), "Antes"));
    poll(&fake, "acme").await;
    assert_eq!(documents_of(&mb.id).await, 1);
    assert_eq!(cursor(&mb.id).await.last_uid, Some(1));

    // The server renumbers the folder: new UIDVALIDITY, mail with UIDs 1 to 3 that the cursor
    // would otherwise treat as read or new at random.
    fake.renumber(
        2000,
        vec![
            pdf_mail(&mb.own, &message_id(), "Renumerada 1"),
            pdf_mail(&mb.own, &message_id(), "Renumerada 2"),
            pdf_mail(&mb.own, &message_id(), "Renumerada 3"),
        ],
    );
    fake.clear_commands();
    poll(&fake, "acme").await;
    let c = cursor(&mb.id).await;
    assert_eq!((c.uid_validity, c.last_uid), (Some(2000), Some(3)));
    assert!(fake.downloads().is_empty(), "the folder is not read again");
    assert_eq!(documents_of(&mb.id).await, 1);
    let notice = c.error.expect("the reset is recorded");
    assert!(notice.contains("UIDVALIDITY"), "{notice}");
    let shown = get(ACME, &format!("{MAILBOXES}/{}", mb.id), &t)
        .await
        .ok(200);
    assert_eq!(shown["imap"]["lastError"], notice.as_str());

    // What arrives afterwards is read, and the notice goes away.
    fake.add_mail(pdf_mail(&mb.own, &message_id(), "Después"));
    poll(&fake, "acme").await;
    assert_eq!(documents_of(&mb.id).await, 2);
    let c = cursor(&mb.id).await;
    assert_eq!(
        (c.uid_validity, c.last_uid, c.error),
        (Some(2000), Some(4), None)
    );
    reset_mailboxes(ACME).await;
}

/// Makes the delivery of a mail whose subject is `FALLA-IMAP` fail at its last step (the list line),
/// after its document was created, until `remove_failing_delivery` runs.
async fn install_failing_delivery() {
    remove_failing_delivery().await;
    sqlx::raw_sql(
        "CREATE FUNCTION imap_test_fail() RETURNS trigger LANGUAGE plpgsql AS \
         $$ BEGIN RAISE EXCEPTION 'imap test failure'; END $$; \
         CREATE TRIGGER imap_test_fail BEFORE INSERT OR UPDATE ON email_messages \
         FOR EACH ROW WHEN (NEW.subject = 'FALLA-IMAP') EXECUTE FUNCTION imap_test_fail()",
    )
    .execute(&sql().await)
    .await
    .unwrap();
}

async fn remove_failing_delivery() {
    sqlx::raw_sql(
        "DROP TRIGGER IF EXISTS imap_test_fail ON email_messages; \
         DROP FUNCTION IF EXISTS imap_test_fail()",
    )
    .execute(&sql().await)
    .await
    .unwrap();
}

/// S3: a mail whose delivery fails stops the batch and the cursor stays before it; the next poll
/// retries it (its document already exists, nothing is created twice) and goes on.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn a_failing_delivery_stops_the_batch_keeps_the_cursor_and_is_retried() {
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let mb = enabled_mailbox(ACME, &t, &fake, "imap-retry").await;
    poll(&fake, "acme").await;
    let ids = [message_id(), message_id(), message_id()];
    let first = fake.add_mail(pdf_mail(&mb.own, &ids[0], "Primera"));
    let second = fake.add_mail(pdf_mail(&mb.own, &ids[1], "FALLA-IMAP"));
    let third = fake.add_mail(pdf_mail(&mb.own, &ids[2], "Tercera"));

    install_failing_delivery().await;
    fake.clear_commands();
    poll(&fake, "acme").await;
    let c = cursor(&mb.id).await;
    assert_eq!(
        c.last_uid,
        Some(i64::from(first)),
        "the cursor stops before the failing mail"
    );
    assert_eq!(
        fake.downloads(),
        [first, second],
        "the batch stopped: the third was not read"
    );
    assert_eq!(
        c.error.as_deref(),
        Some("No se pudo entregar un correo; se reintentará en la próxima revisión.")
    );
    assert_eq!(listed_mail(ACME, &t, &mb.id).await, [ids[0].clone()]);

    remove_failing_delivery().await;
    fake.clear_commands();
    poll(&fake, "acme").await;
    let c = cursor(&mb.id).await;
    assert_eq!((c.last_uid, c.error), (Some(i64::from(third)), None));
    assert_eq!(fake.downloads(), [second, third]);
    assert_eq!(
        documents_of(&mb.id).await,
        3,
        "the retried mail created no second document"
    );
    assert_eq!(listed_mail(ACME, &t, &mb.id).await, ids);
    assert_read_only(&fake);
    reset_mailboxes(ACME).await;
}

/// S5: a refused login is stored as one generic message; neither the password nor the server's words
/// reach the status or the answers; nothing is read and the cursor does not move; the reading
/// recovers when the credential is fixed; a credential that disappears is a generic error too.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn a_refused_login_is_recorded_generically_and_the_reading_recovers() {
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let mb = enabled_mailbox(ACME, &t, &fake, "imap-login").await;
    poll(&fake, "acme").await;
    let uid = fake.add_mail(pdf_mail(&mb.own, &message_id(), "Factura"));

    let wrong = "Wrong-Pass-123456";
    credential(ACME, &t, &mb.credential, IMAP_USER, wrong).await;
    poll(&fake, "acme").await;
    let c = cursor(&mb.id).await;
    let refused = "El servidor rechazó el usuario o la contraseña.";
    assert_eq!(c.error.as_deref(), Some(refused));
    assert_eq!(c.last_uid, Some(0), "the cursor did not move");
    assert_eq!(documents_of(&mb.id).await, 0);
    let shown = get(ACME, &format!("{MAILBOXES}/{}", mb.id), &t).await;
    let text = shown.text();
    assert_no_password("the status", &text);
    assert!(
        !text.contains(wrong) && !text.contains("AUTHENTICATIONFAILED"),
        "{text}"
    );
    assert_eq!(shown.ok(200)["imap"]["lastError"], refused);

    credential(ACME, &t, &mb.credential, IMAP_USER, IMAP_PASS).await;
    poll(&fake, "acme").await;
    let c = cursor(&mb.id).await;
    assert_eq!((c.last_uid, c.error), (Some(i64::from(uid)), None));
    assert_eq!(documents_of(&mb.id).await, 1);

    api(
        Method::DELETE,
        ACME,
        &format!("{CREDENTIALS}/{}", mb.credential),
        Some(&t),
        None,
    )
    .await
    .ok(200);
    fake.add_mail(plain_mail(&mb.own, &message_id(), "Otra"));
    poll_without_session("acme").await;
    let c = cursor(&mb.id).await;
    assert_eq!(
        c.error.as_deref(),
        Some(
            "La credencial no existe o no es de tipo «basic» con usuario en Credenciales externas."
        )
    );
    reset_mailboxes(ACME).await;
}

/// S3: one poll takes at most 25 mails (the rest wait for the next one), and a mail above the raw
/// size ceiling is skipped without being downloaded.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn a_poll_takes_at_most_25_mails_and_skips_one_above_the_size_ceiling() {
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let mb = enabled_mailbox(ACME, &t, &fake, "imap-cap").await;
    poll(&fake, "acme").await;
    let mut ids = Vec::new();
    let mut huge = 0;
    for n in 1..=28 {
        let id = message_id();
        if n == 3 {
            // 40 MiB announced: above the 36 MiB the webhook accepts.
            huge = fake.add_huge_mail(plain_mail(&mb.own, &id, "Enorme"), 40 * 1024 * 1024);
        } else {
            fake.add_mail(plain_mail(&mb.own, &id, "Mensaje"));
            ids.push(id);
        }
    }
    fake.clear_commands();
    poll(&fake, "acme").await;
    let c = cursor(&mb.id).await;
    assert_eq!(c.last_uid, Some(25), "25 mails taken");
    assert_eq!(fake.downloads().len(), 24, "25 minus the huge one");
    assert!(
        !fake.downloads().contains(&huge),
        "the huge mail was not downloaded"
    );
    assert_eq!(
        c.error.as_deref(),
        Some("Se omitió un correo que supera el tamaño máximo.")
    );
    assert_eq!(listed_mail(ACME, &t, &mb.id).await.len(), 24);

    fake.clear_commands();
    poll(&fake, "acme").await;
    let c = cursor(&mb.id).await;
    assert_eq!((c.last_uid, c.error), (Some(28), None));
    assert_eq!(listed_mail(ACME, &t, &mb.id).await, ids);
    reset_mailboxes(ACME).await;
}

/// S3: switching the reading off stops it (no connection), and switching it on again starts from the
/// folder's current state: the mail that arrived meanwhile is not read.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn switching_off_stops_the_reading_and_switching_on_starts_from_the_current_mail() {
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let mb = enabled_mailbox(ACME, &t, &fake, "imap-onoff").await;
    poll(&fake, "acme").await;
    assert_eq!(cursor(&mb.id).await.last_uid, Some(0));

    put_imap(ACME, &t, &mb.id, imap_body(&fake, &mb.credential, false))
        .await
        .ok(200);
    fake.add_mail(pdf_mail(&mb.own, &message_id(), "Mientras estaba apagada"));
    fake.clear_commands();
    poll_without_session("acme").await;
    assert!(
        fake.commands().is_empty(),
        "no connection while off: {:?}",
        fake.commands()
    );

    put_imap(ACME, &t, &mb.id, imap_body(&fake, &mb.credential, true))
        .await
        .ok(200);
    let c = cursor(&mb.id).await;
    assert_eq!(
        (c.uid_validity, c.last_uid),
        (None, None),
        "enabling forgets the cursor"
    );
    poll(&fake, "acme").await;
    assert_eq!(cursor(&mb.id).await.last_uid, Some(1));
    assert!(fake.downloads().is_empty());
    assert_eq!(
        documents_of(&mb.id).await,
        0,
        "only mail arriving after connecting is read"
    );
    reset_mailboxes(ACME).await;
}

/// S3: the download is bounded by the reader, not by what the server announces: a server that leaves
/// `RFC822.SIZE` out (or lies) cannot make the reader take more than the raw-size ceiling; the mail is
/// skipped with the size notice, the cursor goes past it (it can never be delivered) and the mailbox
/// is still only read.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn a_server_that_hides_the_size_cannot_make_the_reader_download_past_the_ceiling() {
    let ceiling = vantegrate_core_types::email_mailbox::INBOUND_EMAIL_BODY_LIMIT / 4 * 3;
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let mb = enabled_mailbox(ACME, &t, &fake, "imap-nosize").await;
    poll(&fake, "acme").await;
    fake.hide_sizes();
    let mut huge = plain_mail(&mb.own, &message_id(), "Enorme");
    huge.extend(std::iter::repeat_n(b'a', ceiling + 1000));
    let small_id = message_id();
    let huge_uid = fake.add_mail(huge);
    let small_uid = fake.add_mail(plain_mail(&mb.own, &small_id, "Chico"));
    fake.clear_commands();
    poll(&fake, "acme").await;
    let c = cursor(&mb.id).await;
    assert_eq!(
        c.last_uid,
        Some(i64::from(small_uid)),
        "the cursor goes past the huge mail"
    );
    assert_eq!(fake.downloads(), [huge_uid, small_uid]);
    assert!(
        fake.max_sent() <= ceiling + 1,
        "at most the ceiling (+1 to tell it is over) was downloaded: {}",
        fake.max_sent()
    );
    assert_eq!(
        c.error.as_deref(),
        Some("Se omitió un correo que supera el tamaño máximo.")
    );
    assert_eq!(listed_mail(ACME, &t, &mb.id).await, [small_id]);
    assert_read_only(&fake);
    reset_mailboxes(ACME).await;
}

/// S3: a genuinely empty message is delivered like any other, but an answer with no body at all is not
/// an empty message: the cursor stays before it, the batch stops (nothing after it is read) and the
/// next poll retries.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn an_empty_message_is_delivered_but_a_missing_body_stops_the_batch_and_is_retried() {
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let mb = enabled_mailbox(ACME, &t, &fake, "imap-nobody").await;
    poll(&fake, "acme").await;
    let (second_id, third_id) = (message_id(), message_id());
    let empty = fake.add_mail(Vec::new());
    let second = fake.add_mail(plain_mail(&mb.own, &second_id, "Sin cuerpo"));
    let third = fake.add_mail(plain_mail(&mb.own, &third_id, "Tercero"));
    fake.omit_body(second, true);
    fake.clear_commands();
    poll(&fake, "acme").await;
    let c = cursor(&mb.id).await;
    assert_eq!(
        c.last_uid,
        Some(i64::from(empty)),
        "the empty message was delivered, the missing body was not skipped"
    );
    assert_eq!(
        fake.downloads(),
        [empty, second],
        "the batch stopped: {third} was not read"
    );
    assert_eq!(
        c.error.as_deref(),
        Some("El servidor de correo respondió algo inesperado.")
    );
    assert_eq!(
        listed_mail(ACME, &t, &mb.id).await.len(),
        1,
        "the empty message is listed"
    );

    fake.omit_body(second, false);
    fake.clear_commands();
    poll(&fake, "acme").await;
    let c = cursor(&mb.id).await;
    assert_eq!((c.last_uid, c.error), (Some(i64::from(third)), None));
    let listed = listed_mail(ACME, &t, &mb.id).await;
    assert_eq!(listed.len(), 3, "{listed:?}");
    assert!(listed.contains(&second_id) && listed.contains(&third_id));
    assert_read_only(&fake);
    reset_mailboxes(ACME).await;
}

/// A database error in one mailbox of the tenant (its lease cannot be taken) must not stop the others
/// of the same job; the mailbox that failed catches up once it works again.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn a_database_error_in_one_mailbox_does_not_stop_the_tenants_other_mailboxes() {
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    // Mailboxes are polled in key order: the failing one goes first.
    let a = enabled_mailbox(ACME, &t, &fake, "imap-iso-a").await;
    let b = enabled_mailbox(ACME, &t, &fake, "imap-iso-b").await;
    poll(&fake, "acme").await;
    let id = message_id();
    let uid = fake.add_mail(plain_mail("cualquiera@example.test", &id, "Para las dos"));

    sqlx::raw_sql(
        "DROP TRIGGER IF EXISTS imap_test_lease_fail ON email_mailboxes; \
         DROP FUNCTION IF EXISTS imap_test_lease_fail(); \
         CREATE FUNCTION imap_test_lease_fail() RETURNS trigger LANGUAGE plpgsql AS \
         $$ BEGIN RAISE EXCEPTION 'imap test failure'; END $$; \
         CREATE TRIGGER imap_test_lease_fail BEFORE UPDATE OF imap_poll_lease_until \
         ON email_mailboxes FOR EACH ROW WHEN (NEW.key = 'imap-iso-a') \
         EXECUTE FUNCTION imap_test_lease_fail()",
    )
    .execute(&sql().await)
    .await
    .unwrap();
    poll(&fake, "acme").await;
    let (ca, cb) = (cursor(&a.id).await, cursor(&b.id).await);
    assert_eq!(
        cb.last_uid,
        Some(i64::from(uid)),
        "the second mailbox was read"
    );
    assert_eq!(
        listed_mail(ACME, &t, &b.id).await,
        std::slice::from_ref(&id)
    );
    assert_eq!(ca.last_uid, Some(0), "the first one could not be polled");

    sqlx::raw_sql(
        "DROP TRIGGER IF EXISTS imap_test_lease_fail ON email_mailboxes; \
         DROP FUNCTION IF EXISTS imap_test_lease_fail()",
    )
    .execute(&sql().await)
    .await
    .unwrap();
    poll(&fake, "acme").await;
    assert_eq!(cursor(&a.id).await.last_uid, Some(i64::from(uid)));
    assert_eq!(listed_mail(ACME, &t, &a.id).await, [id]);
    reset_mailboxes(ACME).await;
}

/// S4: nobody queues anything here: the scheduler enqueues the job of a tenant with an enabled
/// mailbox on its own and the mailbox gets polled (its first poll records where the folder is). Runs
/// last (the name) because the scheduler leaves 100 s between two jobs of a tenant and the tests
/// above queued theirs by hand.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn z_the_scheduler_polls_an_enabled_mailbox_by_itself() {
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    fake.add_mail(pdf_mail(
        "someone@clientes.example.test",
        &message_id(),
        "Ya estaba",
    ));
    let mb = enabled_mailbox(ACME, &t, &fake, "imap-sched").await;
    let mut polled = false;
    for _ in 0..200 {
        if cursor(&mb.id).await.polled {
            polled = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    assert!(
        polled,
        "the scheduler never polled the mailbox (within 200 s)"
    );
    let c = cursor(&mb.id).await;
    assert_eq!(
        (c.uid_validity, c.last_uid, c.error),
        (Some(1000), Some(1), None)
    );
    assert_eq!(documents_of(&mb.id).await, 0);
    reset_mailboxes(ACME).await;
}
