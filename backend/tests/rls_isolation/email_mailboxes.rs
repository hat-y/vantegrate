//! Email mailboxes (migration 0076): `email_mailboxes` and `email_messages` force RLS with the
//! policy pair, a tenant never sees or writes another tenant's rows, an own address is unique
//! across tenants, and the two SECURITY DEFINER lookups name the owner of an address or alias and
//! nothing else. Writes run through the store with unique (random) keys and are deleted at the end.

use super::*;
use vantegrate_core_store::email_mailboxes::{MailboxWriteError, NewMailbox, NewMessage};

fn new_mailbox<'a>(key: &'a str, own: Option<&'a str>) -> NewMailbox<'a> {
    NewMailbox {
        key,
        name: "FAKE mailbox",
        purpose: "arconte",
        own_address: own,
        max_attachments: 3,
        max_attachment_bytes: 1000,
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn both_tables_force_rls_with_the_policy_pair() {
    let pool = pool(1).await;
    for table in ["email_mailboxes", "email_messages"] {
        let row = sqlx::query(
            "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
             WHERE oid = ('public.' || $1)::regclass",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(
            row.get::<bool, _>("on_") && row.get::<bool, _>("forced"),
            "{table}"
        );
        let policies: Vec<(String, String)> = sqlx::query_as(
            "SELECT policyname, permissive FROM pg_policies \
             WHERE schemaname = 'public' AND tablename = $1 ORDER BY policyname",
        )
        .bind(table)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            policies,
            [
                ("allow_all".to_string(), "PERMISSIVE".to_string()),
                ("tenant_isolation".to_string(), "RESTRICTIVE".to_string()),
            ],
            "{table}"
        );
        let truncate: bool =
            sqlx::query_scalar("SELECT has_table_privilege(current_user, $1, 'TRUNCATE')")
                .bind(format!("public.{table}"))
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(!truncate, "{table} truncate");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_sees_only_its_mailboxes_and_an_address_is_unique_across_tenants() {
    let store = Store::connect(&url(), 4).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    let tag = Uuid::now_v7().simple().to_string();
    let (key, own) = (
        format!("rls-{}", &tag[20..]),
        format!("rls-{}@clientes.example.test", &tag[12..]),
    );

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let mine = tx
        .insert_email_mailbox(&new_mailbox(&key, Some(&own)))
        .await
        .unwrap();
    tx.record_email_message(&NewMessage {
        mailbox_id: mine.id,
        message_id: "rls@test",
        from_address: "a@b.test",
        subject: "FAKE",
        result: "ignored",
        reason: Some("NO_VALID_ATTACHMENTS"),
        documents_created: 0,
        discarded: &serde_json::json!([]),
        confirmation_code: None,
    })
    .await
    .unwrap();
    tx.commit().await.unwrap();

    // Globex neither lists, reads, changes, deletes nor lists the mail of acme's mailbox.
    let mut other = store.begin_tenant(&globex).await.unwrap();
    assert!(
        other
            .list_email_mailboxes()
            .await
            .unwrap()
            .iter()
            .all(|m| m.id != mine.id)
    );
    assert!(other.find_email_mailbox(mine.id).await.unwrap().is_none());
    assert!(!other.delete_email_mailbox(mine.id).await.unwrap());
    assert!(
        other
            .list_email_messages(mine.id, 10)
            .await
            .unwrap()
            .is_empty()
    );
    // The address is taken for every tenant, and the key is free to reuse in another one.
    let taken = other
        .insert_email_mailbox(&new_mailbox("rls-other", Some(&own)))
        .await;
    assert!(matches!(taken, Err(MailboxWriteError::AddressTaken)));
    drop(other);
    let mut other = store.begin_tenant(&globex).await.unwrap();
    let theirs = other
        .insert_email_mailbox(&new_mailbox(&key, None))
        .await
        .unwrap();
    assert_ne!(theirs.id, mine.id);
    other.commit().await.unwrap();

    // The lookups name the owner and nothing else; an address or alias nobody owns names no one.
    let by_address = store
        .resolve_email_mailbox_by_address(&own.to_uppercase())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (by_address.tenant_slug.as_str(), by_address.mailbox_id),
        ("acme", mine.id)
    );
    let by_alias = store
        .resolve_email_mailbox_by_alias("globex", &key)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (by_alias.tenant_slug.as_str(), by_alias.mailbox_id),
        ("globex", theirs.id)
    );
    assert!(
        store
            .resolve_email_mailbox_by_alias("acme", "no-existe")
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .resolve_email_mailbox_by_address("nadie@clientes.example.test")
            .await
            .unwrap()
            .is_none()
    );

    // Clean up: deleting the mailbox removes its mail list.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert!(tx.delete_email_mailbox(mine.id).await.unwrap());
    assert!(
        tx.list_email_messages(mine.id, 10)
            .await
            .unwrap()
            .is_empty()
    );
    tx.commit().await.unwrap();
    let mut tx = store.begin_tenant(&globex).await.unwrap();
    assert!(tx.delete_email_mailbox(theirs.id).await.unwrap());
    tx.commit().await.unwrap();
}
