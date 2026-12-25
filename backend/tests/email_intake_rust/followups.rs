//! Corrections after the independent verification of T3 (odd/tasks/email-intake.md L12, L13):
//! * the Setup audit trail records every accepted mailbox change and nothing rejected (S1, S13);
//! * a tenant with a long slug (the schema allows 63 characters) receives mail on its alias (S2);
//! * an emailed document carries its sender and subject for the inbox (S4); other sources never do.

use super::*;

const SECTION: &str = "email_mailboxes";
const TARGET: &str = "email_mailbox";

type Audit = (String, Option<Value>, Option<Value>);
type AuditRow = (String, Option<String>, Option<String>, String, String);

/// The audit rows of the mailbox `key` in acme, oldest first: `(action, before, after)`.
async fn audit_of(key: &str) -> Vec<Audit> {
    let rows: Vec<AuditRow> = sqlx::query_as(
        "SELECT action, before::text, after::text, section, target_type FROM setup_audit_trail \
         WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme') AND target_key = $1 \
           AND section = $2 ORDER BY created_at, id",
    )
    .bind(key)
    .bind(SECTION)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    rows.into_iter()
        .map(|(action, before, after, section, target)| {
            assert_eq!((section.as_str(), target.as_str()), (SECTION, TARGET));
            let json = |s: Option<String>| s.map(|s| serde_json::from_str(&s).unwrap());
            (action, json(before), json(after))
        })
        .collect()
}

async fn audit_total() -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM setup_audit_trail WHERE section = $1 \
           AND tenant_id = (SELECT id FROM tenants WHERE slug = 'acme')",
    )
    .bind(SECTION)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

/// Setup > Correo audit: create, update and delete each write one row in the change's own
/// transaction, with a safe summary (no mail content); a rejected change writes none.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn mailbox_changes_are_audited_and_rejected_ones_are_not() {
    reset_mailbox(ACME).await;
    let t = admin(ACME).await;
    let key = unique("aud-");
    let own = format!("{}@clientes.example.test", unique("aud-"));

    let made = create_mailbox(ACME, &t, &key, Some(&own), 4, 1_000_000)
        .await
        .ok(201);
    let id = made["id"].as_str().unwrap().to_string();
    let rows = audit_of(&key).await;
    assert_eq!(rows.len(), 1, "{rows:?}");
    let (action, before, after) = &rows[0];
    assert_eq!(action, "create");
    assert_eq!(before, &None);
    assert_eq!(
        after,
        &Some(json!({
            "key": key, "name": format!("Casilla {key}"), "purpose": "arconte",
            "ownAddress": own, "maxAttachments": 4, "maxAttachmentBytes": 1_000_000,
        }))
    );

    // Rejected: the same key again (409) and an invalid body (400) write nothing.
    let total = audit_total().await;
    create_mailbox(ACME, &t, &key, None, 4, 1_000_000)
        .await
        .problem(409, "EMAIL_MAILBOX_KEY_TAKEN");
    create_mailbox(ACME, &t, "Bad Key", None, 4, 1_000_000)
        .await
        .problem(400, "VALIDATION_ERROR");
    assert_eq!(
        audit_total().await,
        total,
        "rejected creations are not audited"
    );

    // Update: before and after of the replaceable fields.
    put_mailbox(ACME, &t, &id, None, 2, 500_000).await.ok(200);
    let rows = audit_of(&key).await;
    assert_eq!(rows.len(), 2, "{rows:?}");
    let (action, before, after) = &rows[1];
    assert_eq!(action, "update");
    assert_eq!(before.as_ref().unwrap()["ownAddress"], own.as_str());
    assert_eq!(before.as_ref().unwrap()["maxAttachments"], 4);
    assert_eq!(after.as_ref().unwrap()["ownAddress"], Value::Null);
    assert_eq!(after.as_ref().unwrap()["maxAttachments"], 2);
    assert_eq!(after.as_ref().unwrap()["name"], "Casilla de prueba");

    // Rejected update (limit above the ceiling) and update of an unknown mailbox: nothing.
    let total = audit_total().await;
    put_mailbox(ACME, &t, &id, None, CEILING_ATTACHMENTS + 1, 500_000)
        .await
        .problem(400, "VALIDATION_ERROR");
    put_mailbox(ACME, &t, &Uuid::now_v7().to_string(), None, 2, 500_000)
        .await
        .problem(404, "EMAIL_MAILBOX_NOT_FOUND");
    assert_eq!(
        audit_total().await,
        total,
        "rejected updates are not audited"
    );

    // Delete: the last known state is kept; deleting an unknown mailbox writes nothing.
    let path = format!("{MAILBOXES}/{id}");
    assert_eq!(
        api(Method::DELETE, ACME, &path, Some(&t), None)
            .await
            .status
            .as_u16(),
        204
    );
    let rows = audit_of(&key).await;
    assert_eq!(rows.len(), 3, "{rows:?}");
    let (action, before, after) = &rows[2];
    assert_eq!(action, "delete");
    assert_eq!(before.as_ref().unwrap()["key"], key.as_str());
    assert_eq!(after, &None);
    let total = audit_total().await;
    api(Method::DELETE, ACME, &path, Some(&t), None)
        .await
        .problem(404, "EMAIL_MAILBOX_NOT_FOUND");
    assert_eq!(audit_total().await, total);
    reset_mailbox(ACME).await;
}

/// S2: the schema lets a tenant slug be 63 characters; the alias of such a tenant resolves like
/// any other (a mail to it is routed to its mailbox, not to "unknown recipient").
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn a_tenant_with_a_long_slug_receives_mail_on_its_alias() {
    let pool = sql().await;
    let slug = format!("{:x<40}", format!("long-tenant-{}", unique("s")));
    assert_eq!(slug.len(), 40);
    let (tenant, mailbox) = (Uuid::now_v7(), Uuid::now_v7());
    sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'Long slug')")
        .bind(tenant)
        .bind(&slug)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO email_mailboxes (id, tenant_id, key, name, purpose, max_attachments, \
         max_attachment_bytes) VALUES ($1, $2, 'facturas', 'Facturas', 'arconte', 10, 4194304)",
    )
    .bind(mailbox)
    .bind(tenant)
    .execute(&pool)
    .await
    .unwrap();

    let global = env("EMAIL_INBOUND_ADDRESS");
    let (local, domain) = global.split_once('@').unwrap();
    let alias = format!("{local}+{slug}.facturas@{domain}");
    let raw = mail(
        "proveedor@ferreteria.example.test",
        &alias,
        &message_id(),
        &[Attachment::pdf("FA.pdf", pdf(&unique("long-")))],
    );
    let body = deliver(&[&alias], &raw).await.ok(202);
    let listed: i64 =
        sqlx::query_scalar("SELECT count(*) FROM email_messages WHERE mailbox_id = $1")
            .bind(mailbox)
            .fetch_one(&pool)
            .await
            .unwrap();
    // The tenant has no Arconte licence: the mail is ignored for THAT reason, on its own list.
    sqlx::query("DELETE FROM email_messages WHERE mailbox_id = $1")
        .bind(mailbox)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM email_mailboxes WHERE id = $1")
        .bind(mailbox)
        .execute(&pool)
        .await
        .unwrap();
    let removed = sqlx::query("DELETE FROM tenants WHERE id = $1")
        .bind(tenant)
        .execute(&pool)
        .await;
    if removed.is_err() {
        sqlx::query("UPDATE tenants SET is_active = false WHERE id = $1")
            .bind(tenant)
            .execute(&pool)
            .await
            .unwrap();
    }
    assert_ne!(body["ignoredReason"], "UNKNOWN_RECIPIENT", "{body}");
    assert_eq!(
        listed, 1,
        "the mail is on the long-slug mailbox's list: {body}"
    );
}

/// S4 (L13): an emailed document lists and reads with its sender and subject; a document of
/// another source has neither field.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, N8N_PROVIDER_*, EMAIL_INBOUND_ADDRESS"]
async fn an_emailed_document_lists_with_its_sender_and_subject_and_other_sources_do_not() {
    stub::ensure();
    reset_settings().await;
    configure(ACME, "slow/hold", true).await;
    let mb = register_own_address(ACME).await;
    let t = admin(ACME).await;
    let subject = format!("Factura {}", unique("asunto-"));
    let id = message_id();
    let raw = String::from_utf8(mail(
        "Proveedor@Ferreteria.Example.test",
        &mb.own,
        &id,
        &[Attachment::pdf("FA-9.pdf", pdf(&unique("sender-")))],
    ))
    .unwrap()
    .replace("Subject: Factura", &format!("Subject: {subject}"))
    .into_bytes();
    let docs = created(&deliver(&[&mb.own], &raw).await.ok(202));
    assert_eq!(docs.len(), 1);

    let listed = documents(ACME, "source=email&pageSize=100").await;
    let row = listed["documents"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["id"] == docs[0].as_str())
        .unwrap_or_else(|| panic!("not listed: {listed}"));
    assert_eq!(
        row["emailFrom"], "proveedor@ferreteria.example.test",
        "{row}"
    );
    assert_eq!(row["emailSubject"], subject.as_str(), "{row}");
    let detail = get(ACME, &format!("{ARCONTE}/documents/{}", docs[0]), &t)
        .await
        .ok(200);
    assert_eq!(detail["emailFrom"], "proveedor@ferreteria.example.test");
    assert_eq!(detail["emailSubject"], subject.as_str());

    // Every other source: the fields are absent, even with a reference that names that mail.
    let reference = detail["sourceReference"].as_str().unwrap().to_string();
    let other = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO arconte_documents (id, tenant_id, status, source, source_reference) \
         SELECT $1, id, 'review', 'whatsapp', $2 FROM tenants WHERE slug = 'acme'",
    )
    .bind(other)
    .bind(&reference)
    .execute(&sql().await)
    .await
    .unwrap();
    let all = documents(ACME, "pageSize=100").await;
    let row = all["documents"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["id"] == other.to_string().as_str())
        .unwrap_or_else(|| panic!("not listed: {all}"));
    assert_eq!(row["source"], "whatsapp");
    assert!(
        row.get("emailFrom").is_none() && row.get("emailSubject").is_none(),
        "{row}"
    );
    let detail = get(ACME, &format!("{ARCONTE}/documents/{other}"), &t)
        .await
        .ok(200);
    assert!(detail.get("emailFrom").is_none() && detail.get("emailSubject").is_none());
    let _ = sqlx::query("DELETE FROM arconte_documents WHERE id = $1")
        .bind(other)
        .execute(&sql().await)
        .await;
    reset_settings().await;
    reset_mailbox(ACME).await;
}
