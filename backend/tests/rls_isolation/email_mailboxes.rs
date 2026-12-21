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

/// Migration 0077 (IMAP reading): the app role may update the reading's configuration, cursor and
/// status columns and nothing about the mailbox's identity; reading needs an own address, a host and
/// a credential; another tenant neither reconfigures, leases nor sees the cursor of a mailbox; one
/// poll at a time holds the lease; a cursor is saved only while the configuration it was read with
/// still stands.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_imap_reading_is_tenant_isolated_leased_and_guarded_by_its_columns() {
    use std::time::Duration;
    use vantegrate_core_store::email_mailboxes::ImapConfig;

    let pool = pool(1).await;
    for (column, allowed) in [
        ("imap_enabled", true),
        ("imap_host", true),
        ("imap_port", true),
        ("imap_folder", true),
        ("imap_credential", true),
        ("imap_uid_validity", true),
        ("imap_last_uid", true),
        ("imap_last_polled_at", true),
        ("imap_last_error", true),
        ("imap_poll_lease_until", true),
        ("tenant_id", false),
        ("key", false),
        ("id", false),
    ] {
        let can: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.email_mailboxes', $1, 'UPDATE')",
        )
        .bind(column)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(can, allowed, "UPDATE on {column}");
    }

    let store = Store::connect(&url(), 4).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    let tag = Uuid::now_v7().simple().to_string();
    let (key, own) = (
        format!("imap-{}", &tag[20..]),
        format!("imap-{}@clientes.example.test", &tag[12..]),
    );
    let config = |enabled| ImapConfig {
        enabled,
        host: Some("imap.clientes.example.test"),
        port: 993,
        folder: "INBOX",
        credential: Some("casilla-clientes"),
    };

    // Without an own address the reading cannot be switched on; with one it can.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let bare = tx
        .insert_email_mailbox(&new_mailbox(&format!("{key}-b"), None))
        .await
        .unwrap();
    let mine = tx
        .insert_email_mailbox(&new_mailbox(&key, Some(&own)))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert!(!mine.imap_enabled && mine.imap_port == 993 && mine.imap_folder == "INBOX");
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let refused = tx
        .set_email_mailbox_imap(bare.id, &config(true), true)
        .await;
    assert!(matches!(refused, Err(MailboxWriteError::ImapIncomplete)));
    drop(tx);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let incomplete = ImapConfig {
        credential: None,
        ..config(true)
    };
    assert!(matches!(
        tx.set_email_mailbox_imap(mine.id, &incomplete, true).await,
        Err(MailboxWriteError::ImapIncomplete)
    ));
    drop(tx);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let on = tx
        .set_email_mailbox_imap(mine.id, &config(true), true)
        .await
        .unwrap()
        .unwrap();
    assert!(on.imap_enabled && on.imap_credential.as_deref() == Some("casilla-clientes"));
    tx.commit().await.unwrap();
    // The own address of a mailbox that is being read cannot be cleared.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let clear = tx
        .update_email_mailbox(
            mine.id,
            &vantegrate_core_store::email_mailboxes::MailboxChanges {
                name: "FAKE mailbox",
                purpose: "arconte",
                own_address: None,
                max_attachments: 3,
                max_attachment_bytes: 1000,
            },
        )
        .await;
    assert!(matches!(clear, Err(MailboxWriteError::ImapIncomplete)));
    drop(tx);

    // Another tenant neither reconfigures, leases nor lists it.
    let mut other = store.begin_tenant(&globex).await.unwrap();
    assert!(
        other
            .set_email_mailbox_imap(mine.id, &config(false), true)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        other
            .claim_email_imap_poll(mine.id, Duration::from_secs(60))
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        other
            .list_email_imap_targets()
            .await
            .unwrap()
            .iter()
            .all(|t| t.id != mine.id)
    );
    drop(other);

    // One poll at a time: the lease is held until the poll ends.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let target = tx
        .claim_email_imap_poll(mine.id, Duration::from_secs(60))
        .await
        .unwrap()
        .expect("the first poll takes the lease");
    assert_eq!(target.own_address, own);
    assert_eq!((target.uid_validity, target.last_uid), (None, None));
    tx.commit().await.unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert!(
        tx.claim_email_imap_poll(mine.id, Duration::from_secs(60))
            .await
            .unwrap()
            .is_none(),
        "a second poll waits"
    );
    assert!(tx.save_email_imap_cursor(&target, 1000, 7).await.unwrap());
    tx.finish_email_imap_poll(mine.id, Some("generic"))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let after = tx.find_email_mailbox(mine.id).await.unwrap().unwrap();
    assert_eq!(after.imap_last_error.as_deref(), Some("generic"));
    assert!(after.imap_last_polled_at.is_some());
    let again = tx
        .claim_email_imap_poll(mine.id, Duration::from_secs(60))
        .await
        .unwrap()
        .expect("the lease was released");
    assert_eq!((again.uid_validity, again.last_uid), (Some(1000), Some(7)));

    // The admin repoints the mailbox: the stale poll can no longer move the cursor, and the new
    // configuration starts without one.
    let moved = ImapConfig {
        folder: "Facturas",
        ..config(true)
    };
    tx.set_email_mailbox_imap(mine.id, &moved, true)
        .await
        .unwrap()
        .unwrap();
    assert!(!tx.save_email_imap_cursor(&again, 1000, 9).await.unwrap());
    let fresh = tx.list_email_imap_targets().await.unwrap();
    let fresh = fresh.iter().find(|t| t.id == mine.id).unwrap();
    assert_eq!(
        (fresh.folder.as_str(), fresh.uid_validity, fresh.last_uid),
        ("Facturas", None, None)
    );
    // Switched off, it is not a target any more and cannot be leased.
    tx.set_email_mailbox_imap(mine.id, &config(false), false)
        .await
        .unwrap()
        .unwrap();
    assert!(
        tx.list_email_imap_targets()
            .await
            .unwrap()
            .iter()
            .all(|t| t.id != mine.id)
    );
    assert!(
        tx.claim_email_imap_poll(mine.id, Duration::from_secs(60))
            .await
            .unwrap()
            .is_none()
    );
    assert!(tx.delete_email_mailbox(mine.id).await.unwrap());
    assert!(tx.delete_email_mailbox(bare.id).await.unwrap());
    tx.commit().await.unwrap();
}
