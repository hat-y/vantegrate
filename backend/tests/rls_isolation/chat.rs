//! Chat storage (T60, migration 0026): the five tables force RLS with the policy pair, give the
//! app role only the documented grants (events append-only, messages only `deleted_at`, folders
//! never deleted), stay inside their tenant, refuse children that point at another tenant's
//! parent, and enforce the value CHECKs and the unique session key. Every test writes inside a
//! transaction that is dropped (rolled back); one at a time on the 1-connection pool.

use super::orders::Tx;
use super::*;

const TABLES: [&str; 8] = [
    "chat_folders",
    "chat_folder_rules",
    "console_conversations",
    "console_conversation_reads",
    "console_messages",
    "console_events",
    "chat_outbound_messages",
    "chat_blocked_contacts",
];

pub(crate) struct Chat {
    pub folder: Uuid,
    pub conversation: Uuid,
    pub message: Uuid,
}

pub(crate) async fn folder(tx: &mut Tx, tenant: Uuid, key: &str) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO chat_folders (id, tenant_id, key, label) VALUES ($1, $2, $3, 'L')")
        .bind(id)
        .bind(tenant)
        .bind(key)
        .execute(&mut **tx)
        .await?;
    Ok(id)
}

pub(crate) async fn conversation(
    tx: &mut Tx,
    tenant: Uuid,
    channel: &str,
    session: &str,
    folder: Option<Uuid>,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, folder_id) \
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(id)
    .bind(tenant)
    .bind(channel)
    .bind(session)
    .bind(folder)
    .execute(&mut **tx)
    .await?;
    Ok(id)
}

async fn outbox(
    tx: &mut Tx,
    tenant: Uuid,
    conversation: Uuid,
    message: Uuid,
    (channel, status, attempts): (&str, &str, i32),
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO chat_outbound_messages (id, tenant_id, conversation_id, message_id, \
           channel, status, attempts) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(conversation)
    .bind(message)
    .bind(channel)
    .bind(status)
    .bind(attempts)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

async fn message(tx: &mut Tx, tenant: Uuid, conversation: Uuid) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, sent_date, source) \
         VALUES ($1, $2, $3, 'hi', true, now(), 'channel')",
    )
    .bind(id)
    .bind(tenant)
    .bind(conversation)
    .execute(&mut **tx)
    .await?;
    Ok(id)
}

async fn raw_message(
    tx: &mut Tx,
    tenant: Uuid,
    conversation: Uuid,
    source: &str,
    external_id: Option<&str>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, \
           sent_date, source, external_id) VALUES ($1, $2, $3, 'same text', true, now(), $4, $5)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(conversation)
    .bind(source)
    .bind(external_id)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

async fn read_marker(
    tx: &mut Tx,
    tenant: Uuid,
    conversation: Uuid,
    user: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO console_conversation_reads \
           (tenant_id, conversation_id, user_id, last_read_message_date) \
         VALUES ($1, $2, $3, now())",
    )
    .bind(tenant)
    .bind(conversation)
    .bind(user)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

async fn event(
    tx: &mut Tx,
    tenant: Uuid,
    (conversation, message, user): (Uuid, Option<Uuid>, Option<Uuid>),
    (event_type, rating, source, external): (&str, Option<i16>, &str, &str),
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO console_events (id, tenant_id, conversation_id, related_message_id, \
           event_type, performed_by, rating, source_system, external_id) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(conversation)
    .bind(message)
    .bind(event_type)
    .bind(user)
    .bind(rating)
    .bind(source)
    .bind(external)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

/// A folder, a conversation in it and a message, for `tenant` (unique keys per call).
async fn seed(tx: &mut Tx, tenant: Uuid) -> Chat {
    let tag = Uuid::now_v7().to_string();
    let folder = folder(tx, tenant, &tag).await.unwrap();
    let conversation = conversation(tx, tenant, "Web", &tag, Some(folder))
        .await
        .unwrap();
    let message = message(tx, tenant, conversation).await.unwrap();
    Chat {
        folder,
        conversation,
        message,
    }
}

async fn switch(tx: &mut Tx, tenant: Uuid) {
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut **tx)
        .await
        .unwrap();
}

async fn some_user(tx: &mut Tx) -> Uuid {
    sqlx::query_scalar("SELECT id FROM users ORDER BY email LIMIT 1")
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

fn code(result: Result<impl Sized, sqlx::Error>) -> Option<String> {
    sqlstate(&result.err().expect("the statement must be refused"))
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn chat_tables_force_rls_with_the_policy_pair() {
    let pool = pool(1).await;
    for table in TABLES {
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
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn chat_grants_are_minimal_and_events_are_append_only() {
    let pool = pool(1).await;
    // (table, SELECT, INSERT, DELETE); no table is UPDATE-able as a whole.
    for (table, select, insert, delete) in [
        ("chat_folders", true, true, false),
        ("chat_folder_rules", true, true, true),
        ("console_conversations", true, true, false),
        ("console_conversation_reads", true, true, false),
        ("console_messages", true, true, false),
        ("console_events", true, true, false),
        ("chat_outbound_messages", true, true, false),
        ("chat_blocked_contacts", true, true, false),
    ] {
        for (privilege, expected) in [
            ("SELECT", select),
            ("INSERT", insert),
            ("UPDATE", false),
            ("DELETE", delete),
            ("TRUNCATE", false),
        ] {
            let has: bool = sqlx::query_scalar("SELECT has_table_privilege(current_user, $1, $2)")
                .bind(format!("public.{table}"))
                .bind(privilege)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(has, expected, "{table} {privilege}");
        }
    }
    for (table, column, expected) in [
        ("chat_folders", "label", true),
        ("chat_folders", "sort_order", true),
        ("chat_folders", "archived_at", true),
        ("chat_folders", "key", false),
        ("chat_folders", "tenant_id", false),
        ("chat_folder_rules", "priority", true),
        ("chat_folder_rules", "enabled", true),
        ("chat_folder_rules", "folder_id", true),
        ("chat_folder_rules", "tenant_id", false),
        ("console_conversations", "display_name", true),
        ("console_conversations", "folder_id", true),
        ("console_conversations", "last_message_preview", true),
        ("console_conversations", "is_human_in_the_loop", true),
        ("console_conversations", "deleted_at", true),
        ("console_conversations", "assigned_user_id", true),
        ("console_conversations", "assignment_group_key", true),
        ("console_conversations", "assigned_at", true),
        ("console_conversation_reads", "last_read_message_date", true),
        ("console_conversation_reads", "updated_at", true),
        ("console_conversation_reads", "tenant_id", false),
        ("console_conversation_reads", "conversation_id", false),
        ("console_conversation_reads", "user_id", false),
        ("console_conversations", "tenant_id", false),
        ("console_conversations", "channel", false),
        ("console_conversations", "session_key", false),
        ("console_conversations", "created_at", false),
        ("console_messages", "deleted_at", true),
        ("console_messages", "text", false),
        ("console_messages", "sent_date", false),
        ("console_messages", "conversation_id", false),
        ("console_events", "rating", false),
        ("console_events", "event_type", false),
        ("console_events", "is_active", false),
        ("console_events", "new_value", false),
        ("console_messages", "external_id", false),
        ("console_messages", "source", false),
        ("chat_outbound_messages", "status", true),
        ("chat_outbound_messages", "attempts", true),
        ("chat_outbound_messages", "next_attempt_at", true),
        ("chat_outbound_messages", "last_error", true),
        ("chat_outbound_messages", "provider_message_id", true),
        ("chat_outbound_messages", "updated_at", true),
        ("chat_outbound_messages", "delivered_at", true),
        ("chat_outbound_messages", "read_at", true),
        ("chat_outbound_messages", "channel", false),
        ("chat_outbound_messages", "message_id", false),
        ("chat_outbound_messages", "conversation_id", false),
        ("chat_outbound_messages", "tenant_id", false),
        ("chat_blocked_contacts", "unblocked_at", true),
        ("chat_blocked_contacts", "unblocked_by", true),
        ("chat_blocked_contacts", "channel", false),
        ("chat_blocked_contacts", "session_key", false),
        ("chat_blocked_contacts", "display_name", false),
        ("chat_blocked_contacts", "blocked_by", false),
        ("chat_blocked_contacts", "tenant_id", false),
    ] {
        let has: bool =
            sqlx::query_scalar("SELECT has_column_privilege(current_user, $1, $2, 'UPDATE')")
                .bind(format!("public.{table}"))
                .bind(column)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(has, expected, "{table}.{column} UPDATE");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_cannot_rewrite_events_or_messages_in_practice() {
    let pool = pool(1).await;
    let a = tenant_id(&pool, "acme").await;
    for statement in [
        "UPDATE console_events SET rating = 5",
        "DELETE FROM console_events",
        "UPDATE console_messages SET text = 'x'",
        "DELETE FROM console_messages",
        "DELETE FROM chat_folders",
        "DELETE FROM chat_outbound_messages",
        "UPDATE chat_outbound_messages SET channel = 'Web'",
        "UPDATE console_messages SET external_id = 'x'",
        "DELETE FROM console_conversations",
        "UPDATE console_conversations SET channel = 'Web'",
    ] {
        let mut tx = tx_as(&pool, a).await;
        let chat = seed(&mut tx, a).await;
        event(
            &mut tx,
            a,
            (chat.conversation, Some(chat.message), None),
            (
                "HumanEscalation",
                None,
                "Agent",
                &Uuid::now_v7().to_string(),
            ),
        )
        .await
        .unwrap();
        let refused = sqlx::query(statement).execute(&mut *tx).await;
        assert_eq!(code(refused).as_deref(), Some("42501"), "{statement}");
        drop(tx);
    }
    // The one allowed change of a message: the soft delete.
    let mut tx = tx_as(&pool, a).await;
    let chat = seed(&mut tx, a).await;
    let done = sqlx::query("UPDATE console_messages SET deleted_at = now() WHERE id = $1")
        .bind(chat.message)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(done.rows_affected(), 1);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_cannot_see_or_write_another_tenants_chat() {
    let pool = pool(1).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let chat = seed(&mut tx, a).await;
    let user = some_user(&mut tx).await;
    event(
        &mut tx,
        a,
        (chat.conversation, Some(chat.message), Some(user)),
        (
            "HumanEscalation",
            None,
            "Agent",
            &Uuid::now_v7().to_string(),
        ),
    )
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO chat_folder_rules (id, tenant_id, folder_id, name) VALUES ($1, $2, $3, 'r')",
    )
    .bind(Uuid::now_v7())
    .bind(a)
    .bind(chat.folder)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO chat_blocked_contacts (id, tenant_id, channel, session_key) VALUES ($1, $2, 'Web', 'blocked')",
    )
    .bind(Uuid::now_v7())
    .bind(a)
    .execute(&mut *tx)
    .await
    .unwrap();
    outbox(
        &mut tx,
        a,
        chat.conversation,
        chat.message,
        ("Web", "pending", 0),
    )
    .await
    .unwrap();
    read_marker(&mut tx, a, chat.conversation, user)
        .await
        .unwrap();
    for table in TABLES {
        let own: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert!(own >= 1, "{table}: acme sees its own row");
    }
    switch(&mut tx, g).await;
    for table in TABLES {
        let seen: i64 = sqlx::query_scalar(&format!(
            "SELECT count(*) FROM {table} WHERE tenant_id = $1"
        ))
        .bind(a)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        assert_eq!(seen, 0, "{table}: globex sees nothing of acme");
    }
    let moved = sqlx::query("UPDATE console_conversations SET display_name = 'x' WHERE id = $1")
        .bind(chat.conversation)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(moved.rows_affected(), 0, "globex cannot update acme's row");
    // Writing a row stamped with acme while in globex's context is refused by the policy.
    let forged = folder(&mut tx, a, &Uuid::now_v7().to_string()).await;
    assert_eq!(code(forged).as_deref(), Some("42501"));
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn composite_foreign_keys_refuse_a_parent_of_another_tenant() {
    let pool = pool(1).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    // Each check: build the acme parents, switch to globex, try to hang a globex child on them.
    for case in [
        "rule",
        "conversation",
        "message",
        "event",
        "performed_by",
        "outbox",
        "read conversation",
        "read user",
        "assignee",
    ] {
        let mut tx = tx_as(&pool, a).await;
        let chat = seed(&mut tx, a).await;
        let acme_user = some_user(&mut tx).await;
        switch(&mut tx, g).await;
        let tag = Uuid::now_v7().to_string();
        let refused = match case {
            "rule" => sqlx::query(
                "INSERT INTO chat_folder_rules (id, tenant_id, folder_id, name) \
                 VALUES ($1, $2, $3, 'r')",
            )
            .bind(Uuid::now_v7())
            .bind(g)
            .bind(chat.folder)
            .execute(&mut *tx)
            .await
            .map(|_| ()),
            "conversation" => conversation(&mut tx, g, "Web", &tag, Some(chat.folder))
                .await
                .map(|_| ()),
            "message" => message(&mut tx, g, chat.conversation).await.map(|_| ()),
            "event" => {
                event(
                    &mut tx,
                    g,
                    (chat.conversation, None, None),
                    ("HumanReturn", None, "Agent", &tag),
                )
                .await
            }
            "outbox" => {
                // Own conversation, but the message to deliver is acme's.
                let own = conversation(&mut tx, g, "Web", &tag, None).await.unwrap();
                outbox(&mut tx, g, own, chat.message, ("Web", "pending", 0)).await
            }
            "read conversation" => {
                // A globex user marking an acme conversation as read.
                let own_user = some_user(&mut tx).await;
                read_marker(&mut tx, g, chat.conversation, own_user).await
            }
            "read user" => {
                let own = conversation(&mut tx, g, "Web", &tag, None).await.unwrap();
                read_marker(&mut tx, g, own, acme_user).await
            }
            "assignee" => {
                let own = conversation(&mut tx, g, "Web", &tag, None).await.unwrap();
                sqlx::query("UPDATE console_conversations SET assigned_user_id = $2 WHERE id = $1")
                    .bind(own)
                    .bind(acme_user)
                    .execute(&mut *tx)
                    .await
                    .map(|_| ())
            }
            _ => {
                // Own conversation, but the performer is a user of acme.
                let own = conversation(&mut tx, g, "Web", &tag, None).await.unwrap();
                event(
                    &mut tx,
                    g,
                    (own, None, Some(acme_user)),
                    ("HumanReturn", None, "Agent", &tag),
                )
                .await
            }
        };
        assert_eq!(code(refused).as_deref(), Some("23503"), "{case}");
        drop(tx);
    }
    // A related message of another conversation's tenant is refused the same way.
    let mut tx = tx_as(&pool, a).await;
    let chat = seed(&mut tx, a).await;
    switch(&mut tx, g).await;
    let own = conversation(&mut tx, g, "Web", &Uuid::now_v7().to_string(), None)
        .await
        .unwrap();
    let refused = event(
        &mut tx,
        g,
        (own, Some(chat.message), None),
        ("HumanReturn", None, "Agent", &Uuid::now_v7().to_string()),
    )
    .await;
    assert_eq!(code(refused).as_deref(), Some("23503"), "related message");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn chat_checks_and_unique_keys_hold() {
    let pool = pool(1).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let ext = || Uuid::now_v7().to_string();
    // (name, expected SQLSTATE); every case runs in a fresh transaction with a seeded chat.
    let cases = [
        ("channel", "23514"),
        ("empty session", "23514"),
        ("empty folder key", "23514"),
        ("rule channel", "23514"),
        ("event type", "23514"),
        ("rating 0", "23514"),
        ("rating 6", "23514"),
        ("rating event without rating", "23514"),
        ("rating on another event", "23514"),
        ("source system", "23514"),
        ("empty external id", "23514"),
        ("duplicate session", "23505"),
        ("duplicate folder key", "23505"),
        ("duplicate external id", "23505"),
        ("display name too long", "22001"),
        ("message source", "23514"),
        ("empty message external id", "23514"),
        ("duplicate message external id", "23505"),
        ("outbox status", "23514"),
        ("outbox channel", "23514"),
        ("outbox attempts", "23514"),
        ("outbox twice for one message", "23505"),
    ];
    for (name, expected) in cases {
        let mut tx = tx_as(&pool, a).await;
        let chat = seed(&mut tx, a).await;
        let key: String =
            sqlx::query_scalar("SELECT session_key FROM console_conversations WHERE id = $1")
                .bind(chat.conversation)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        let on = (chat.conversation, None, None);
        let result: Result<(), sqlx::Error> = match name {
            "channel" => conversation(&mut tx, a, "Telegram", &ext(), None)
                .await
                .map(|_| ()),
            "empty session" => conversation(&mut tx, a, "Web", "", None).await.map(|_| ()),
            "empty folder key" => folder(&mut tx, a, "").await.map(|_| ()),
            "rule channel" => sqlx::query(
                "INSERT INTO chat_folder_rules (id, tenant_id, folder_id, name, match_channel) \
                 VALUES ($1, $2, $3, 'r', 'Telegram')",
            )
            .bind(Uuid::now_v7())
            .bind(a)
            .bind(chat.folder)
            .execute(&mut *tx)
            .await
            .map(|_| ()),
            "event type" => event(&mut tx, a, on, ("Teleported", None, "Agent", &ext())).await,
            "rating 0" => event(&mut tx, a, on, ("Rating", Some(0), "Agent", &ext())).await,
            "rating 6" => event(&mut tx, a, on, ("Rating", Some(6), "Agent", &ext())).await,
            "rating event without rating" => {
                event(&mut tx, a, on, ("Rating", None, "Agent", &ext())).await
            }
            "rating on another event" => {
                event(&mut tx, a, on, ("HumanReturn", Some(3), "Agent", &ext())).await
            }
            "source system" => {
                event(&mut tx, a, on, ("HumanReturn", None, "Salesforce", &ext())).await
            }
            "empty external id" => event(&mut tx, a, on, ("HumanReturn", None, "Agent", "")).await,
            "duplicate session" => conversation(&mut tx, a, "Web", &key, None)
                .await
                .map(|_| ()),
            "duplicate folder key" => folder(&mut tx, a, &key).await.map(|_| ()),
            "duplicate external id" => {
                let same = ext();
                event(&mut tx, a, on, ("HumanReturn", None, "Agent", &same))
                    .await
                    .unwrap();
                event(&mut tx, a, on, ("HumanEscalation", None, "Agent", &same)).await
            }
            "message source" => {
                raw_message(&mut tx, a, chat.conversation, "robot", Some("e1")).await
            }
            "empty message external id" => {
                raw_message(&mut tx, a, chat.conversation, "channel", Some("")).await
            }
            "duplicate message external id" => {
                raw_message(&mut tx, a, chat.conversation, "channel", Some("e1"))
                    .await
                    .unwrap();
                raw_message(&mut tx, a, chat.conversation, "bot", Some("e1")).await
            }
            "outbox status" => {
                outbox(
                    &mut tx,
                    a,
                    chat.conversation,
                    chat.message,
                    ("Web", "done", 0),
                )
                .await
            }
            "outbox channel" => {
                outbox(
                    &mut tx,
                    a,
                    chat.conversation,
                    chat.message,
                    ("Telegram", "pending", 0),
                )
                .await
            }
            "outbox attempts" => {
                outbox(
                    &mut tx,
                    a,
                    chat.conversation,
                    chat.message,
                    ("Web", "pending", -1),
                )
                .await
            }
            "outbox twice for one message" => {
                outbox(
                    &mut tx,
                    a,
                    chat.conversation,
                    chat.message,
                    ("Web", "pending", 0),
                )
                .await
                .unwrap();
                outbox(
                    &mut tx,
                    a,
                    chat.conversation,
                    chat.message,
                    ("Web", "pending", 0),
                )
                .await
            }
            _ => sqlx::query("UPDATE console_conversations SET display_name = $2 WHERE id = $1")
                .bind(chat.conversation)
                .bind("x".repeat(201))
                .execute(&mut *tx)
                .await
                .map(|_| ()),
        };
        assert_eq!(code(result).as_deref(), Some(expected), "{name}");
        drop(tx);
    }
    // Valid boundaries and per-tenant scope of the keys.
    let mut tx = tx_as(&pool, a).await;
    let chat = seed(&mut tx, a).await;
    let on = (chat.conversation, None, None);
    for rating in [1, 5] {
        event(&mut tx, a, on, ("Rating", Some(rating), "Web", &ext()))
            .await
            .unwrap();
    }
    for channel in ["Whatsapp", "Instagram", "TikTok", "Web"] {
        conversation(&mut tx, a, channel, "same-session", None)
            .await
            .unwrap();
    }
    // The same external id in another conversation is another message; messages without one
    // never collide.
    raw_message(&mut tx, a, chat.conversation, "channel", Some("shared"))
        .await
        .unwrap();
    let other = conversation(&mut tx, a, "Web", &ext(), None).await.unwrap();
    raw_message(&mut tx, a, other, "channel", Some("shared"))
        .await
        .unwrap();
    for _ in 0..2 {
        raw_message(&mut tx, a, other, "human", None).await.unwrap();
    }
    switch(&mut tx, g).await;
    conversation(&mut tx, g, "Web", "same-session", None)
        .await
        .expect("the same session key in another tenant is a different conversation");
}
