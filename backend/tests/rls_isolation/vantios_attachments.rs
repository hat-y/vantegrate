//! VantiOS attachments (vantios-knowledge S8, migration 0058): `ai_attachments` forces RLS with the
//! policy pair, stays inside its tenant (composite foreign keys to thread, user and stored
//! object, which must be module `vantios`), links a file to ONE message, caps the pending files
//! per conversation, lets the app role change only `message_id`, and leaves with its conversation:
//! the retention purge removes the rows, soft-deletes the stored objects and hands back their
//! bucket keys. Tests that only prove a rule roll back (the transaction is dropped).

use super::*;
use chrono::{Duration, TimeZone, Utc};
use serde_json::json;
use vantegrate_core_store::stored_objects::NewStoredObject;
use vantegrate_core_store::vantios::RETENTION_BATCH;
use vantegrate_core_store::vantios_attachments::NewAiAttachment;
use vantegrate_core_store::{TenantContext, TenantTx};

const SHA: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

async fn tenants(store: &Store) -> (TenantContext, TenantContext) {
    (
        store.find_active_tenant("acme").await.unwrap().unwrap(),
        store.find_active_tenant("globex").await.unwrap().unwrap(),
    )
}

async fn admin_user(tx: &mut TenantTx) -> Uuid {
    sqlx::query_scalar("SELECT id FROM users WHERE email = 'admin@example.test'")
        .fetch_one(&mut **tx)
        .await
        .expect("admin user")
}

/// A stored object of `module` for the tenant of `tx`; returns its id and key.
async fn object(tx: &mut TenantTx, tenant: Uuid, module: &str) -> (Uuid, String) {
    let key = format!("{tenant}/{module}/{}", Uuid::now_v7());
    let row = tx
        .record_stored_object(&NewStoredObject {
            module_key: module,
            object_key: &key,
            content_type: "image/png",
            size_bytes: 3,
            sha256: SHA,
            created_by: None,
        })
        .await
        .unwrap();
    (row.id, key)
}

fn new<'a>(thread: Uuid, user: Uuid, object: Uuid, name: &'a str) -> NewAiAttachment<'a> {
    NewAiAttachment {
        thread_id: thread,
        user_id: user,
        stored_object_id: object,
        file_name: name,
        kind: "image",
        content_type: "image/png",
        size_bytes: 3,
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn ai_attachments_forces_rls_with_a_tenant_policy_and_minimal_grants() {
    let pool = pool(1).await;
    let (on, forced): (bool, bool) = sqlx::query_as(
        "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'ai_attachments'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(on && forced, "RLS enabled and forced");
    let restrictive: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pg_policies WHERE tablename = 'ai_attachments' \
         AND policyname = 'tenant_isolation' AND permissive = 'RESTRICTIVE'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(restrictive, 1);
    let grants: Vec<String> = sqlx::query_scalar(
        "SELECT privilege_type FROM information_schema.role_table_grants \
         WHERE table_name = 'ai_attachments' AND grantee = 'vantegrate_app' ORDER BY 1",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(grants, ["DELETE", "INSERT", "SELECT"]);
    let columns: Vec<String> = sqlx::query_scalar(
        "SELECT column_name FROM information_schema.column_privileges \
         WHERE table_name = 'ai_attachments' AND grantee = 'vantegrate_app' \
           AND privilege_type = 'UPDATE' ORDER BY 1",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        columns,
        ["message_id"],
        "only the link to the message changes"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn another_tenant_sees_none_of_the_files_and_cannot_write_or_reach_into_them() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let (acme, globex) = tenants(&store).await;

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let owner = admin_user(&mut tx).await;
    let thread = tx.insert_ai_thread(owner).await.unwrap();
    let (stored, _) = object(&mut tx, acme.id(), "vantios").await;
    let file = tx
        .insert_ai_attachment(&new(thread, owner, stored, "foto.png"), 5)
        .await
        .unwrap()
        .expect("inserted");
    tx.commit().await.unwrap();

    let mut other = store.begin_tenant(&globex).await.unwrap();
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM ai_attachments WHERE id = $1")
        .bind(file.id)
        .fetch_one(&mut *other)
        .await
        .unwrap();
    assert_eq!(seen, 0, "invisible to globex");
    assert!(
        other
            .find_ai_attachment(file.id, owner)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        other
            .delete_pending_ai_attachment(file.id, owner)
            .await
            .unwrap()
            .is_none(),
        "globex cannot delete it either"
    );
    // A row naming acme from a globex transaction is refused by the policy (SQLSTATE 42501).
    let refused = sqlx::query(
        "INSERT INTO ai_attachments (id, tenant_id, thread_id, user_id, stored_object_id, \
         file_name, kind, content_type, size_bytes) \
         VALUES ($1, $2, $3, $4, $5, 'x.png', 'image', 'image/png', 3)",
    )
    .bind(Uuid::now_v7())
    .bind(acme.id())
    .bind(thread)
    .bind(owner)
    .bind(stored)
    .execute(&mut *other)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&refused).as_deref(), Some("42501"));
    drop(other);

    // Inside acme a file cannot point at a globex conversation (composite foreign key).
    let mut foreign = store.begin_tenant(&globex).await.unwrap();
    let globex_user: Uuid = sqlx::query_scalar("SELECT id FROM users LIMIT 1")
        .fetch_one(&mut *foreign)
        .await
        .unwrap();
    let globex_thread = foreign.insert_ai_thread(globex_user).await.unwrap();
    foreign.commit().await.unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (stored2, _) = object(&mut tx, acme.id(), "vantios").await;
    let err = tx
        .insert_ai_attachment(&new(globex_thread, owner, stored2, "x.png"), 5)
        .await
        .unwrap_err();
    assert!(
        err.to_string().contains("foreign key") || err.to_string().contains("violates"),
        "{err}"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_stored_object_must_be_module_vantios_and_the_app_role_changes_only_message_id() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let (acme, _) = tenants(&store).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let owner = admin_user(&mut tx).await;
    let thread = tx.insert_ai_thread(owner).await.unwrap();
    let (media, _) = object(&mut tx, acme.id(), "media").await;
    let err = sqlx::query(
        "INSERT INTO ai_attachments (id, tenant_id, thread_id, user_id, stored_object_id, \
         file_name, kind, content_type, size_bytes) \
         VALUES ($1, $2, $3, $4, $5, 'x.png', 'image', 'image/png', 3)",
    )
    .bind(Uuid::now_v7())
    .bind(acme.id())
    .bind(thread)
    .bind(owner)
    .bind(media)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23503"),
        "a chat or media object cannot be attached here: {err}"
    );
    drop(tx);

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let thread = tx.insert_ai_thread(owner).await.unwrap();
    let (stored, _) = object(&mut tx, acme.id(), "vantios").await;
    let file = tx
        .insert_ai_attachment(&new(thread, owner, stored, "foto.png"), 5)
        .await
        .unwrap()
        .unwrap();
    for set in [
        "file_name = 'otro.png'",
        "kind = 'pdf'",
        "size_bytes = 99",
        "user_id = thread_id",
    ] {
        let mut inner = store.begin_tenant(&acme).await.unwrap();
        let refused = sqlx::query(&format!("UPDATE ai_attachments SET {set}"))
            .execute(&mut *inner)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&refused).as_deref(), Some("42501"), "{set}");
    }
    // Bad kind and unknown media type are CHECK errors.
    for (kind, content_type) in [("video", "image/png"), ("image", "image/gif")] {
        let mut inner = store.begin_tenant(&acme).await.unwrap();
        let (stored, _) = object(&mut inner, acme.id(), "vantios").await;
        let refused = sqlx::query(
            "INSERT INTO ai_attachments (id, tenant_id, thread_id, user_id, stored_object_id, \
             file_name, kind, content_type, size_bytes) VALUES ($1, $2, $3, $4, $5, 'x', $6, $7, 3)",
        )
        .bind(Uuid::now_v7())
        .bind(acme.id())
        .bind(file.thread_id)
        .bind(owner)
        .bind(stored)
        .bind(kind)
        .bind(content_type)
        .execute(&mut *inner)
        .await
        .unwrap_err();
        assert_eq!(
            sqlstate(&refused).as_deref(),
            Some("23514"),
            "{kind} {content_type}"
        );
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_file_is_pending_until_one_message_takes_it_and_pending_files_are_capped() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let (acme, _) = tenants(&store).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let owner = admin_user(&mut tx).await;
    let thread = tx.insert_ai_thread(owner).await.unwrap();
    let mut ids = Vec::new();
    for i in 0..3 {
        let (stored, _) = object(&mut tx, acme.id(), "vantios").await;
        let row = tx
            .insert_ai_attachment(&new(thread, owner, stored, &format!("f{i}.png")), 3)
            .await
            .unwrap()
            .expect("under the cap");
        ids.push(row.id);
    }
    let (stored, _) = object(&mut tx, acme.id(), "vantios").await;
    assert!(
        tx.insert_ai_attachment(&new(thread, owner, stored, "f3.png"), 3)
            .await
            .unwrap()
            .is_none(),
        "the cap counts pending files of this person in this conversation"
    );
    assert_eq!(
        tx.count_pending_ai_attachments(thread, owner)
            .await
            .unwrap(),
        3
    );

    let message = tx
        .insert_ai_message(thread, "user", "mirá", &json!([]))
        .await
        .unwrap();
    assert_eq!(
        tx.link_ai_attachments(message, thread, owner, &ids[..2])
            .await
            .unwrap(),
        2
    );
    // Linked once: the same files cannot be taken by another message.
    let second = tx
        .insert_ai_message(thread, "user", "otra vez", &json!([]))
        .await
        .unwrap();
    assert_eq!(
        tx.link_ai_attachments(second, thread, owner, &ids)
            .await
            .unwrap(),
        1,
        "only the one still pending"
    );
    assert_eq!(
        tx.count_pending_ai_attachments(thread, owner)
            .await
            .unwrap(),
        0
    );
    let sent = tx.list_ai_attachments_of_thread(thread).await.unwrap();
    assert_eq!(sent.len(), 3);
    assert_eq!(
        sent.iter()
            .filter(|f| f.message_id == Some(message))
            .count(),
        2
    );
    // A sent file stays with its message.
    assert!(
        tx.delete_pending_ai_attachment(ids[0], owner)
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_retention_purge_removes_the_files_with_their_conversation_and_returns_their_keys() {
    let _settings = crate::VANTIOS_SETTINGS.lock().await;
    let store = Store::connect(&url(), 2).await.unwrap();
    let (acme, _) = tenants(&store).await;
    let now = Utc.with_ymd_and_hms(2020, 1, 1, 12, 0, 0).unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let owner = admin_user(&mut tx).await;
    let old = tx.insert_ai_thread(owner).await.unwrap();
    let fresh = tx.insert_ai_thread(owner).await.unwrap();
    for (thread, idle_days) in [(old, 91), (fresh, 89)] {
        sqlx::query("UPDATE ai_threads SET updated_at = $2, title = 'hilo' WHERE id = $1")
            .bind(thread)
            .bind(now - Duration::days(idle_days))
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    let mut old_keys = Vec::new();
    let mut fresh_key = String::new();
    for (thread, name) in [
        (old, "viejo-1.png"),
        (old, "viejo-2.png"),
        (fresh, "nuevo.png"),
    ] {
        let (stored, key) = object(&mut tx, acme.id(), "vantios").await;
        let row = tx
            .insert_ai_attachment(&new(thread, owner, stored, name), 5)
            .await
            .unwrap()
            .unwrap();
        let message = tx
            .insert_ai_message(thread, "user", "mirá", &json!([]))
            .await
            .unwrap();
        tx.link_ai_attachments(message, thread, owner, &[row.id])
            .await
            .unwrap();
        if thread == old {
            old_keys.push(key);
        } else {
            fresh_key = key;
        }
    }
    let (purged, mut keys) = tx
        .purge_ai_threads_with_objects(now, 90, RETENTION_BATCH)
        .await
        .unwrap();
    assert!(purged >= 1);
    // Other tests share this tenant: assert only about the keys this test made.
    keys.retain(|k| old_keys.contains(k) || *k == fresh_key);
    keys.sort();
    old_keys.sort();
    assert_eq!(
        keys, old_keys,
        "the keys of the purged conversation, nothing else"
    );
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM ai_attachments WHERE thread_id = $1")
        .bind(old)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(left, 0, "the rows go with the conversation");
    let gone: Vec<bool> = sqlx::query_scalar(
        "SELECT deleted_at IS NOT NULL FROM stored_objects WHERE object_key = ANY($1)",
    )
    .bind(&old_keys)
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(gone, [true, true], "their stored objects are soft-deleted");
    let kept: Vec<bool> =
        sqlx::query_scalar("SELECT deleted_at IS NULL FROM stored_objects WHERE object_key = $1")
            .bind(&fresh_key)
            .fetch_all(&mut *tx)
            .await
            .unwrap();
    assert_eq!(
        kept,
        [true],
        "the file of a conversation that stays is untouched"
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM ai_attachments WHERE thread_id = $1")
            .bind(fresh)
            .fetch_one(&mut *tx)
            .await
            .unwrap(),
        1
    );
}
