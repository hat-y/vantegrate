//! The Setup side of the IMAP reading (S5, S6): configure (`PUT .../{id}/imap`), status in the
//! mailbox DTO, "probar conexión" (`POST .../{id}/imap/test`), the grant and tenant isolation.
//!
//! Contract fixed here:
//! * `PUT /admin/email-mailboxes/{id}/imap` body `{enabled, host, port?, folder?, credential}` (port
//!   993 and folder `INBOX` by default) answers 200 with the mailbox DTO, whose `imap` is
//!   `{enabled, host, port, folder, credential, lastPolledAt, lastError}`. `credential` is the KEY of
//!   a `basic` credential of the same tenant in Credenciales externas; the secret is never returned.
//!   Enabling needs the mailbox's own address, a host and that credential (400 `VALIDATION_ERROR`
//!   with the pointer of each field). An unknown or another tenant's mailbox is 404.
//! * `POST .../{id}/imap/test` connects over TLS, logs in and examines the folder: 200 `{ok: true}`,
//!   or 502 `EMAIL_IMAP_TEST_FAILED` with a generic message (never the server's text or a secret),
//!   or 409 `EMAIL_IMAP_NOT_CONFIGURED` when there is no host and credential yet.
//! * Both need the grant `tool.email-mailbox:execute` (403 `FORBIDDEN`) and store nothing without it.

use super::*;

fn pointers(problem: &Value) -> Vec<&str> {
    problem["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["pointer"].as_str().unwrap())
        .collect()
}

async fn audit_rows(tenant: &str, key: &str) -> Vec<(String, Value, Value)> {
    let rows: Vec<(String, Option<Value>, Option<Value>)> = sqlx::query_as(
        "SELECT a.action, a.before, a.after FROM setup_audit_trail a \
         JOIN tenants t ON t.id = a.tenant_id \
         WHERE t.slug = $1 AND a.section = 'email_mailboxes' AND a.target_key = $2 \
         ORDER BY a.created_at, a.id",
    )
    .bind(tenant)
    .bind(key)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    rows.into_iter()
        .map(|(a, b, c)| (a, b.unwrap_or(Value::Null), c.unwrap_or(Value::Null)))
        .collect()
}

/// S5, S6: the admin points a mailbox at a server and a credential; the status reads back with the
/// defaults; the answer, the list and the audit row carry the credential KEY and never the password;
/// invalid input is refused with its pointer and stores nothing.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn the_admin_configures_the_reading_and_reads_its_status_without_any_secret() {
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let mb = mailbox(ACME, &t, "imap-cfg").await;
    let one = format!("{MAILBOXES}/{}", mb.id);

    // A new mailbox does not read anything.
    let start = get(ACME, &one, &t).await.ok(200);
    assert_eq!(start["imap"]["enabled"], false, "{start}");
    assert_eq!(start["imap"]["port"], 993);
    assert_eq!(start["imap"]["folder"], "INBOX");
    assert_eq!(start["imap"]["host"], Value::Null);
    assert_eq!(start["imap"]["credential"], Value::Null);
    assert_eq!(start["imap"]["lastPolledAt"], Value::Null);
    assert_eq!(start["imap"]["lastError"], Value::Null);

    // Refused, each with its pointer, and nothing is stored.
    let bad = |body: Value| put_imap(ACME, &t, &mb.id, body);
    let p = bad(json!({ "enabled": "yes" }))
        .await
        .problem(400, "VALIDATION_ERROR");
    assert_eq!(pointers(&p), ["/enabled"], "{p}");
    let p = bad(json!({ "enabled": true }))
        .await
        .problem(400, "VALIDATION_ERROR");
    assert_eq!(pointers(&p), ["/host", "/credential"], "{p}");
    let p = bad(
        json!({ "enabled": false, "host": "https://imap.example.test/", "port": 70000,
                        "folder": "", "credential": "Not A Key" }),
    )
    .await
    .problem(400, "VALIDATION_ERROR");
    assert_eq!(
        pointers(&p),
        ["/host", "/port", "/folder", "/credential"],
        "{p}"
    );
    // The credential has to exist, be `basic` and belong to this tenant.
    let p = bad(imap_body(&fake, "nobody-has-this", true))
        .await
        .problem(400, "VALIDATION_ERROR");
    assert_eq!(pointers(&p), ["/credential"], "{p}");
    let bearer = unique("imap-bearer-");
    let body = json!({ "secret": IMAP_PASS, "authType": "bearer" });
    api(
        Method::PUT,
        ACME,
        &format!("{CREDENTIALS}/{bearer}"),
        Some(&t),
        Some(body),
    )
    .await
    .ok(200);
    let p = bad(imap_body(&fake, &bearer, true))
        .await
        .problem(400, "VALIDATION_ERROR");
    assert_eq!(
        pointers(&p),
        ["/credential"],
        "a bearer credential has no user: {p}"
    );
    assert!(!cursor(&mb.id).await.enabled);
    assert_eq!(
        get(ACME, &one, &t).await.ok(200)["imap"]["host"],
        Value::Null
    );

    // Reading needs the mailbox's own address: without it, enabling is refused.
    let bare = api(
        Method::POST,
        ACME,
        MAILBOXES,
        Some(&t),
        Some(json!({ "key": "imap-bare", "name": "Sin dirección", "purpose": "arconte" })),
    )
    .await
    .ok(201);
    credential(ACME, &t, &mb.credential, IMAP_USER, IMAP_PASS).await;
    let p = put_imap(
        ACME,
        &t,
        bare["id"].as_str().unwrap(),
        imap_body(&fake, &mb.credential, true),
    )
    .await
    .problem(400, "VALIDATION_ERROR");
    assert_eq!(pointers(&p), ["/enabled"], "{p}");
    // ... and the address cannot be removed while the reading is on.
    let done = put_imap(
        ACME,
        &t,
        &mb.id,
        json!({ "enabled": true, "host": "imap.example.test", "credential": mb.credential }),
    )
    .await
    .ok(200);
    assert_eq!(done["imap"]["port"], 993, "the default port: {done}");
    assert_eq!(done["imap"]["folder"], "INBOX");
    let clear = api(
        Method::PUT,
        ACME,
        &one,
        Some(&t),
        Some(
            json!({ "name": "x", "purpose": "arconte", "maxAttachments": 1,
                     "maxAttachmentBytes": 1000 }),
        ),
    )
    .await
    .problem(400, "VALIDATION_ERROR");
    assert_eq!(pointers(&clear), ["/ownAddress"], "{clear}");
    assert_eq!(
        get(ACME, &one, &t).await.ok(200)["ownAddress"],
        mb.own.as_str()
    );

    // Configured: status, no secret anywhere.
    let done = put_imap(ACME, &t, &mb.id, imap_body(&fake, &mb.credential, true)).await;
    assert_no_password("the PUT answer", &done.text());
    let done = done.json();
    assert_eq!(done["imap"]["enabled"], true, "{done}");
    assert_eq!(done["imap"]["host"], "127.0.0.1");
    assert_eq!(done["imap"]["port"], i64::from(fake.port));
    assert_eq!(done["imap"]["credential"], mb.credential.as_str());
    let list = get(ACME, MAILBOXES, &t).await;
    assert_no_password("the list", &list.text());
    let stored = list.json()["mailboxes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == mb.id.as_str())
        .cloned()
        .unwrap();
    assert_eq!(stored["imap"], done["imap"]);

    // The audit trail records the change with the credential KEY and no secret.
    let rows = audit_rows("acme", "imap-cfg").await;
    let imap_rows: Vec<_> = rows.iter().filter(|r| r.0 == "update_imap").collect();
    assert!(imap_rows.len() >= 2, "{rows:?}");
    let last = imap_rows.last().unwrap();
    assert_eq!(last.2["imap"]["enabled"], true, "{rows:?}");
    assert_eq!(last.2["imap"]["credential"], mb.credential.as_str());
    assert_no_password("the audit trail", &format!("{rows:?}"));

    // Switched off, the settings stay and it stops reading.
    let off = put_imap(ACME, &t, &mb.id, imap_body(&fake, &mb.credential, false))
        .await
        .ok(200);
    assert_eq!(off["imap"]["enabled"], false);
    assert_eq!(off["imap"]["host"], "127.0.0.1");
    reset_mailboxes(ACME).await;
}

/// S6: without `tool.email-mailbox:execute` both routes answer 403 and nothing is stored or
/// connected to; with it (and no `setup:manage`) they work.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn the_grant_gates_the_configuration_and_the_test_and_a_refusal_stores_nothing() {
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let mb = mailbox(ACME, &t, "imap-grant").await;
    credential(ACME, &t, &mb.credential, IMAP_USER, IMAP_PASS).await;
    let body = imap_body(&fake, &mb.credential, true);

    let nobody = user_with(ACME, &["tool.external-credentials:execute"]).await;
    let before = cursor(&mb.id).await;
    put_imap(ACME, &nobody, &mb.id, body.clone())
        .await
        .problem(403, "FORBIDDEN");
    api(
        Method::POST,
        ACME,
        &format!("{MAILBOXES}/{}/imap/test", mb.id),
        Some(&nobody),
        None,
    )
    .await
    .problem(403, "FORBIDDEN");
    let after = cursor(&mb.id).await;
    assert!(!before.enabled && !after.enabled, "nothing was stored");
    assert!(
        fake.commands().is_empty(),
        "nothing connected: {:?}",
        fake.commands()
    );
    let rows = audit_rows("acme", "imap-grant").await;
    assert!(rows.iter().all(|r| r.0 != "update_imap"), "{rows:?}");

    let manager = user_with(ACME, &[GRANT]).await;
    put_imap(ACME, &manager, &mb.id, body).await.ok(200);
    api(
        Method::POST,
        ACME,
        &format!("{MAILBOXES}/{}/imap/test", mb.id),
        Some(&manager),
        None,
    )
    .await
    .ok(200);
    assert!(cursor(&mb.id).await.enabled);
    reset_mailboxes(ACME).await;
}

/// S3, S5, S6: "probar conexión" connects over TLS, logs in and examines the folder read-only and
/// answers `{ok: true}`; a wrong password, a plaintext server and a missing configuration are
/// refused with generic messages that carry neither the password nor the server's text.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn probar_conexion_reads_only_and_fails_with_generic_messages() {
    let t = setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let mb = mailbox(ACME, &t, "imap-test").await;
    let test = format!("{MAILBOXES}/{}/imap/test", mb.id);

    // Nothing configured yet.
    api(Method::POST, ACME, &test, Some(&t), None)
        .await
        .problem(409, "EMAIL_IMAP_NOT_CONFIGURED");
    assert!(fake.commands().is_empty());

    credential(ACME, &t, &mb.credential, IMAP_USER, IMAP_PASS).await;
    put_imap(ACME, &t, &mb.id, imap_body(&fake, &mb.credential, false))
        .await
        .ok(200);
    let res = api(Method::POST, ACME, &test, Some(&t), None).await;
    assert_eq!(res.ok(200), json!({ "ok": true }));
    assert_eq!(fake.commands(), ["LOGIN", r#"EXAMINE "INBOX""#, "LOGOUT"]);
    assert!(fake.seen().is_empty());

    // A wrong password: 502, generic, neither the password nor the server's words.
    credential(ACME, &t, &mb.credential, IMAP_USER, "Another-Pass-0000").await;
    let res = api(Method::POST, ACME, &test, Some(&t), None).await;
    let problem = res.problem(502, "EMAIL_IMAP_TEST_FAILED");
    let text = res.text();
    assert_no_password("the failed test", &text);
    assert!(
        !text.contains("Another-Pass-0000") && !text.contains("AUTHENTICATIONFAILED"),
        "{text}"
    );
    assert_eq!(
        problem["detail"],
        "El servidor rechazó el usuario o la contraseña."
    );
    credential(ACME, &t, &mb.credential, IMAP_USER, IMAP_PASS).await;

    // Plain text is never spoken: a server that does not do TLS gets a TLS hello and nothing else.
    let plain = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let plain_port = plain.local_addr().unwrap().port();
    let heard = tokio::spawn(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (mut tcp, _) = plain.accept().await.unwrap();
        tcp.write_all(b"* OK plaintext IMAP ready\r\n")
            .await
            .unwrap();
        let mut buf = vec![0u8; 4096];
        let n = tokio::time::timeout(std::time::Duration::from_secs(5), tcp.read(&mut buf))
            .await
            .unwrap_or(Ok(0))
            .unwrap_or(0);
        buf.truncate(n);
        buf
    });
    let body = json!({ "enabled": false, "host": "127.0.0.1", "port": plain_port,
                       "credential": mb.credential });
    put_imap(ACME, &t, &mb.id, body).await.ok(200);
    let res = api(Method::POST, ACME, &test, Some(&t), None).await;
    let problem = res.problem(502, "EMAIL_IMAP_TEST_FAILED");
    assert_eq!(
        problem["detail"],
        "No se pudo establecer la conexión segura (TLS) con el servidor."
    );
    let heard = heard.await.unwrap();
    assert!(
        !String::from_utf8_lossy(&heard).contains("LOGIN") && !heard.is_empty(),
        "only a TLS handshake reached the plaintext server: {heard:?}"
    );
    assert_eq!(heard[0], 0x16, "a TLS handshake record");
    reset_mailboxes(ACME).await;
}

/// Tenant isolation: another tenant's admin cannot configure, test or see the mailbox (404, nothing
/// stored, nothing connected to), cannot point its own mailbox at acme's credential, and its list does
/// not carry acme's reading.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn another_tenant_can_neither_configure_test_nor_borrow_the_credential() {
    let t = setup(ACME).await;
    reset_mailboxes(GLOBEX).await;
    let g = admin(GLOBEX).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let acme = mailbox(ACME, &t, "imap-iso").await;
    credential(ACME, &t, &acme.credential, IMAP_USER, IMAP_PASS).await;
    put_imap(
        ACME,
        &t,
        &acme.id,
        imap_body(&fake, &acme.credential, false),
    )
    .await
    .ok(200);

    let body = imap_body(&fake, &acme.credential, true);
    put_imap(GLOBEX, &g, &acme.id, body.clone())
        .await
        .problem(404, "EMAIL_MAILBOX_NOT_FOUND");
    api(
        Method::POST,
        GLOBEX,
        &format!("{MAILBOXES}/{}/imap/test", acme.id),
        Some(&g),
        None,
    )
    .await
    .problem(404, "EMAIL_MAILBOX_NOT_FOUND");
    assert!(
        fake.commands().is_empty(),
        "nothing connected: {:?}",
        fake.commands()
    );
    assert!(!cursor(&acme.id).await.enabled);

    // Its own mailbox cannot use acme's credential key.
    let own = mailbox(GLOBEX, &g, "imap-iso").await;
    let p = put_imap(GLOBEX, &g, &own.id, body)
        .await
        .problem(400, "VALIDATION_ERROR");
    assert_eq!(pointers(&p), ["/credential"], "{p}");
    let list = get(GLOBEX, MAILBOXES, &g).await;
    assert!(!list.text().contains(&acme.credential), "{}", list.text());
    reset_mailboxes(ACME).await;
    reset_mailboxes(GLOBEX).await;
}

/// S5 (SSRF): the backend never connects to an internal address on an admin's say-so. On a server
/// without `EMAIL_IMAP_ALLOW_PRIVATE_HOSTS` (the limits server; the main one has it for the loopback
/// stand-in): a literal internal IP is refused at configuration time (400, pointer `/host`, nothing
/// stored); a name that resolves to one (`localhost`) is stored but "probar conexión" fails with a
/// fixed generic message that names no address, and no connection reaches the server at all.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, LIMITS_BASE_URL, TENANCY_ADMIN_DATABASE_URL, IMAP_TEST_TLS_DIR, OPENROUTER_STUB_ADDR"]
async fn internal_hosts_are_refused_before_any_connection() {
    const LIMITS: &str = "LIMITS_BASE_URL";
    setup(ACME).await;
    let fake = FakeImap::start(IMAP_USER, IMAP_PASS).await;
    let login = json!({ "email": env("CONTRACT_USERNAME"), "password": env("CONTRACT_PASSWORD") });
    let t = api_on(
        LIMITS,
        Method::POST,
        ACME,
        "/api/v1/auth/login",
        None,
        Some(login),
    )
    .await
    .ok(200)["accessToken"]
        .as_str()
        .unwrap()
        .to_string();
    let own = format!("{}@clientes.example.test", unique("imap-ssrf-"));
    let made = api_on(
        LIMITS,
        Method::POST,
        ACME,
        MAILBOXES,
        Some(&t),
        Some(
            json!({ "key": "imap-ssrf", "name": "SSRF", "purpose": "arconte", "ownAddress": own }),
        ),
    )
    .await
    .ok(201);
    let id = made["id"].as_str().unwrap().to_string();
    // The limits server has no master key: store the credential row directly (only its existence,
    // type and username are looked at before the host is vetted).
    let provider = unique("imap-ssrf-cred-");
    sqlx::query(
        "INSERT INTO external_credentials (tenant_id, provider, label, auth_type, username, \
           ciphertext, nonce, key_id, last4, created_by, updated_by) \
         SELECT t.id, $1, 'SSRF', 'basic', $2, decode('00112233445566778899aabbccddeeff00', 'hex'), \
           decode('000102030405060708090a0b', 'hex'), 'v1', 'xxxx', u.id, u.id \
         FROM tenants t JOIN users u ON u.tenant_id = t.id WHERE t.slug = 'acme' LIMIT 1",
    )
    .bind(&provider)
    .bind(IMAP_USER)
    .execute(&sql().await)
    .await
    .unwrap();
    let path = format!("{MAILBOXES}/{id}/imap");
    let put = |body: Value| api_on(LIMITS, Method::PUT, ACME, &path, Some(&t), Some(body));

    for literal in [
        "127.0.0.1",
        "10.0.0.5",
        "192.168.1.20",
        "169.254.169.254",
        "100.64.0.9",
        "0.0.0.0",
    ] {
        let body = json!({ "enabled": false, "host": literal, "credential": provider });
        let p = put(body).await.problem(400, "VALIDATION_ERROR");
        assert_eq!(pointers(&p), ["/host"], "{literal}: {p}");
        assert!(
            !p.to_string().contains("169.254.169"),
            "no address is echoed: {p}"
        );
        let shown = api_on(
            LIMITS,
            Method::GET,
            ACME,
            &format!("{MAILBOXES}/{id}"),
            Some(&t),
            None,
        )
        .await
        .ok(200);
        assert_eq!(
            shown["imap"]["host"],
            Value::Null,
            "nothing stored for {literal}"
        );
    }

    // A name is vetted when it is used: `localhost` resolves to loopback.
    let body =
        json!({ "enabled": false, "host": "localhost", "port": fake.port, "credential": provider });
    put(body).await.ok(200);
    let res = api_on(
        LIMITS,
        Method::POST,
        ACME,
        &format!("{MAILBOXES}/{id}/imap/test"),
        Some(&t),
        None,
    )
    .await;
    let problem = res.problem(502, "EMAIL_IMAP_TEST_FAILED");
    assert_eq!(
        problem["detail"],
        "El servidor de correo no es una dirección permitida."
    );
    let text = res.text();
    assert!(
        !text.contains("127.0.0.1") && !text.contains("::1"),
        "{text}"
    );
    assert_eq!(fake.connections(), 0, "nothing connected to the stand-in");
    assert!(fake.commands().is_empty());

    sqlx::query("DELETE FROM external_credentials WHERE provider = $1")
        .bind(&provider)
        .execute(&sql().await)
        .await
        .unwrap();
    reset_mailboxes(ACME).await;
}
