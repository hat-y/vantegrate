//! The chat store functions (T60, `vantegrate-core-store::chat`) against real Postgres:
//! race-free find-or-create, append with preview/date, inbox filters, ordering and keyset paging,
//! message polling, HITL and rating events, folders and rules, and tenant isolation. Tests share
//! the seeded tenants, so every row carries a unique tag and assertions look at that tag only.

use super::*;
use chrono::{DateTime, TimeZone, Utc};
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::chat::{
    Actor, ChatChannel, ConversationFilter, EventSource, FolderPatch, MessageSource, MoveOutcome,
    NewEvent, NewMessage, NewRule, RuleOutcome, RulePatch,
};
use vantegrate_core_store::chat_ingest::{DeliveryOutcome, DeliveryReport};
use vantegrate_core_store::chat_outbound::RetryOutcome;

async fn stores() -> (Store, TenantContext, TenantContext) {
    let store = Store::connect(&url(), 8).await.unwrap();
    let acme = store
        .find_active_tenant("acme")
        .await
        .unwrap()
        .expect("acme");
    let globex = store
        .find_active_tenant("globex")
        .await
        .unwrap()
        .expect("globex");
    (store, acme, globex)
}

fn tag() -> String {
    format!("t-{}", Uuid::now_v7().simple())
}

/// A fixed instant `secs` after a base in the past (microsecond-exact in Postgres).
fn at(secs: i64) -> DateTime<Utc> {
    Utc.timestamp_opt(1_700_000_000 + secs, 0).unwrap()
}

fn inbound(text: &str, secs: i64) -> NewMessage {
    NewMessage {
        text: text.to_string(),
        is_inbound: true,
        is_agent_message: false,
        is_human_message: false,
        display_name: None,
        sent_date: at(secs),
        source: MessageSource::Channel,
    }
}

fn outbound(text: &str, secs: i64) -> NewMessage {
    NewMessage {
        is_inbound: false,
        is_agent_message: true,
        source: MessageSource::Bot,
        ..inbound(text, secs)
    }
}

fn replay_event(conversation_id: Uuid, external_id: &str) -> NewEvent<'_> {
    NewEvent {
        conversation_id,
        related_message_id: None,
        event_type: "HumanReturn",
        event_detail: None,
        actor: None,
        rating: None,
        previous_value: None,
        new_value: None,
        source: EventSource::ManyChat,
        external_id,
    }
}

fn operator() -> Actor {
    Actor {
        user_id: None,
        name: "Operator".to_string(),
    }
}

async fn conversation(
    store: &Store,
    tenant: &TenantContext,
    channel: ChatChannel,
    session: &str,
    secs: i64,
) -> Uuid {
    let mut tx = store.begin_tenant(tenant).await.unwrap();
    let (c, _) = tx
        .find_or_create_chat_conversation(channel, session, None, None, at(secs))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    c.id
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn concurrent_find_or_create_of_one_session_yields_one_conversation() {
    let (store, acme, _) = stores().await;
    let session = tag();
    let mut tasks = Vec::new();
    for n in 0..12 {
        let (store, acme, session) = (store.clone(), acme.clone(), session.clone());
        tasks.push(tokio::spawn(async move {
            let mut tx = store.begin_tenant(&acme).await.unwrap();
            let name = format!("racer {n}");
            let (c, created) = tx
                .find_or_create_chat_conversation(
                    ChatChannel::Web,
                    &session,
                    None,
                    Some(&name),
                    at(n),
                )
                .await
                .unwrap();
            tx.commit().await.unwrap();
            (c.id, created)
        }));
    }
    let mut results = Vec::new();
    for t in tasks {
        results.push(t.await.unwrap());
    }
    let ids: std::collections::BTreeSet<Uuid> = results.iter().map(|r| r.0).collect();
    assert_eq!(ids.len(), 1, "every racer got the same conversation");
    assert_eq!(
        results.iter().filter(|r| r.1).count(),
        1,
        "exactly one created it"
    );
    let raw = pool(1).await;
    let mut tx = tx_as(&raw, acme.id()).await;
    let rows: i64 =
        sqlx::query_scalar("SELECT count(*) FROM console_conversations WHERE session_key = $1")
            .bind(&session)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(rows, 1, "one row in the table");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn find_or_create_scopes_by_channel_and_tenant_and_keeps_data_when_none_given() {
    let (store, acme, globex) = stores().await;
    let session = tag();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (first, created) = tx
        .find_or_create_chat_conversation(
            ChatChannel::Web,
            &session,
            Some("sub-1"),
            Some("Ana"),
            at(1),
        )
        .await
        .unwrap();
    assert!(created && first.id.get_version_num() == 7);
    let (again, created) = tx
        .find_or_create_chat_conversation(ChatChannel::Web, &session, None, None, at(5))
        .await
        .unwrap();
    assert!(!created);
    assert_eq!(again.id, first.id);
    assert_eq!(
        again.display_name.as_deref(),
        Some("Ana"),
        "kept: none given"
    );
    assert_eq!(again.subscriber_id.as_deref(), Some("sub-1"));
    assert_eq!(again.last_message_date, at(5), "bumped like TS");
    assert_eq!(again.created_at, first.created_at);
    let (renamed, _) = tx
        .find_or_create_chat_conversation(ChatChannel::Web, &session, None, Some("Ana B"), at(6))
        .await
        .unwrap();
    assert_eq!(renamed.display_name.as_deref(), Some("Ana B"));
    let (other_channel, created) = tx
        .find_or_create_chat_conversation(ChatChannel::Whatsapp, &session, None, None, at(7))
        .await
        .unwrap();
    assert!(
        created && other_channel.id != first.id,
        "channel is part of the key"
    );
    tx.commit().await.unwrap();
    let mut gtx = store.begin_tenant(&globex).await.unwrap();
    let (theirs, created) = gtx
        .find_or_create_chat_conversation(ChatChannel::Web, &session, None, None, at(8))
        .await
        .unwrap();
    assert!(
        created && theirs.id != first.id,
        "tenant is part of the key"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn append_updates_preview_and_last_date_only_as_documented() {
    let (store, acme, _) = stores().await;
    let id = conversation(&store, &acme, ChatChannel::Web, &tag(), 0).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let long = "é".repeat(300);
    let m1 = tx
        .append_chat_message(id, &inbound(&long, 100))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(m1.sent_date, at(100));
    assert!(m1.is_inbound && !m1.is_agent_message && m1.id.get_version_num() == 7);
    let c = tx.find_chat_conversation(id).await.unwrap().unwrap();
    assert_eq!(c.last_message_date, at(100));
    assert_eq!(
        c.last_message_preview,
        Some("é".repeat(255)),
        "255 characters, not bytes"
    );

    tx.append_chat_message(id, &outbound("agent reply", 200))
        .await
        .unwrap()
        .unwrap();
    let c = tx.find_chat_conversation(id).await.unwrap().unwrap();
    assert_eq!(c.last_message_date, at(200), "any message moves the date");
    assert_eq!(
        c.last_message_preview,
        Some("é".repeat(255)),
        "outbound keeps the contact's text"
    );

    tx.append_chat_message(id, &inbound("late", 50))
        .await
        .unwrap()
        .unwrap();
    let c = tx.find_chat_conversation(id).await.unwrap().unwrap();
    assert_eq!(
        c.last_message_date,
        at(200),
        "a late delivery never moves the date back"
    );
    assert_eq!(c.last_message_preview.as_deref(), Some("late"));
    assert_eq!(
        tx.append_chat_message(Uuid::now_v7(), &inbound("x", 1))
            .await
            .unwrap(),
        None,
        "unknown conversation: nothing written"
    );
    tx.commit().await.unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn messages_list_oldest_first_with_a_polling_cursor_and_hide_deleted() {
    let (store, acme, _) = stores().await;
    let id = conversation(&store, &acme, ChatChannel::Web, &tag(), 0).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    // Inserted out of order; two share an instant (tie broken by id = insertion order).
    let c = tx
        .append_chat_message(id, &inbound("c", 30))
        .await
        .unwrap()
        .unwrap();
    let a = tx
        .append_chat_message(id, &inbound("a", 10))
        .await
        .unwrap()
        .unwrap();
    let b1 = tx
        .append_chat_message(id, &outbound("b1", 20))
        .await
        .unwrap()
        .unwrap();
    let b2 = tx
        .append_chat_message(id, &outbound("b2", 20))
        .await
        .unwrap()
        .unwrap();
    let gone = tx
        .append_chat_message(id, &inbound("gone", 25))
        .await
        .unwrap()
        .unwrap();
    sqlx::query("UPDATE console_messages SET deleted_at = now() WHERE id = $1")
        .bind(gone.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    let all = tx.list_chat_messages(id, None, 50).await.unwrap();
    let texts: Vec<_> = all.items.iter().map(|m| m.text.as_str()).collect();
    assert_eq!(texts, ["a", "b1", "b2", "c"]);
    assert!(!all.has_more);
    let page = tx.list_chat_messages(id, None, 2).await.unwrap();
    assert_eq!(page.items.len(), 2);
    assert!(page.has_more);
    let last = page.items.last().unwrap();
    let next = tx
        .list_chat_messages(id, Some((last.sent_date, last.id)), 2)
        .await
        .unwrap();
    let texts: Vec<_> = next.items.iter().map(|m| m.text.as_str()).collect();
    assert_eq!(texts, ["b2", "c"]);
    assert!(!next.has_more);
    let polled = tx
        .list_chat_messages(id, Some((c.sent_date, c.id)), 10)
        .await
        .unwrap();
    assert!(polled.items.is_empty(), "nothing after the newest message");
    assert_eq!(
        (a.sent_date, b1.sent_date, b2.sent_date),
        (at(10), at(20), at(20))
    );
    assert!(
        tx.list_chat_messages(Uuid::now_v7(), None, 5)
            .await
            .unwrap()
            .items
            .is_empty()
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn inbox_filters_order_needs_human_first_then_newest_and_page_by_cursor() {
    let (store, acme, _) = stores().await;
    let t = tag();
    let mut ids = Vec::new();
    // (session suffix, channel, date): old and new web, a whatsapp one, a needs-human old one.
    for (name, channel, secs) in [
        ("old", ChatChannel::Web, 100),
        ("new", ChatChannel::Web, 300),
        ("wa", ChatChannel::Whatsapp, 200),
        ("urgent", ChatChannel::Web, 50),
    ] {
        ids.push(conversation(&store, &acme, channel, &format!("{t}-{name}"), secs).await);
    }
    let [old, new, wa, urgent]: [Uuid; 4] = ids.try_into().unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.mark_chat_needs_human(urgent, Some("stuck"), at(50))
        .await
        .unwrap()
        .unwrap();
    tx.set_chat_hitl(wa, true, &operator(), at(200))
        .await
        .unwrap()
        .unwrap();
    // `is_closed` has no store writer yet: seed one closed conversation directly.
    let closed = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, is_closed, \
           last_message_date) VALUES ($1, $2, 'Web', $3, true, $4)",
    )
    .bind(closed)
    .bind(acme.id())
    .bind(format!("{t}-closed"))
    .bind(at(10))
    .execute(&mut *tx)
    .await
    .unwrap();
    let list = |filter: ConversationFilter| ConversationFilter {
        search: Some(t.to_uppercase()),
        ..filter
    };
    let order = |p: &vantegrate_core_store::chat::Page<
        vantegrate_core_store::chat::ChatConversation,
    >| { p.items.iter().map(|c| c.id).collect::<Vec<_>>() };

    let all = tx
        .list_chat_conversations(&list(Default::default()), 10)
        .await
        .unwrap();
    assert_eq!(
        order(&all),
        [urgent, new, wa, old, closed],
        "needs-human first, then newest"
    );
    let r = tx
        .list_chat_conversations(
            &list(ConversationFilter {
                needs_human: Some(true),
                ..Default::default()
            }),
            10,
        )
        .await
        .unwrap();
    assert_eq!(order(&r), [urgent]);
    let r = tx
        .list_chat_conversations(
            &list(ConversationFilter {
                needs_human: Some(false),
                ..Default::default()
            }),
            10,
        )
        .await
        .unwrap();
    assert_eq!(order(&r), [new, wa, old, closed]);
    let r = tx
        .list_chat_conversations(
            &list(ConversationFilter {
                is_hitl: Some(true),
                ..Default::default()
            }),
            10,
        )
        .await
        .unwrap();
    assert_eq!(order(&r), [wa]);
    let r = tx
        .list_chat_conversations(
            &list(ConversationFilter {
                is_closed: Some(true),
                ..Default::default()
            }),
            10,
        )
        .await
        .unwrap();
    assert_eq!(order(&r), [closed]);
    let r = tx
        .list_chat_conversations(
            &list(ConversationFilter {
                channels: vec![ChatChannel::Whatsapp],
                ..Default::default()
            }),
            10,
        )
        .await
        .unwrap();
    assert_eq!(order(&r), [wa]);
    let r = tx
        .list_chat_conversations(
            &ConversationFilter {
                search: Some(format!("{t}-NEW")),
                ..Default::default()
            },
            10,
        )
        .await
        .unwrap();
    assert_eq!(
        order(&r),
        [new],
        "search is a case-insensitive substring of the session key"
    );
    tx.set_chat_display_name(old, "María Pérez").await.unwrap();
    tx.append_chat_message(wa, &inbound("quiero un presupuesto", 200))
        .await
        .unwrap();
    for (needle, expected) in [("maría", old), ("PRESUPUESTO", wa)] {
        let r = tx
            .list_chat_conversations(
                &ConversationFilter {
                    search: Some(needle.into()),
                    ..Default::default()
                },
                100,
            )
            .await
            .unwrap();
        assert!(
            order(&r).contains(&expected),
            "{needle}: display name and preview are searched"
        );
    }
    let r = tx
        .list_chat_conversations(
            &ConversationFilter {
                search: Some(format!("{t}%")),
                ..Default::default()
            },
            10,
        )
        .await
        .unwrap();
    assert!(
        r.items.is_empty(),
        "a % in the search is literal, not a wildcard"
    );
    tx.commit().await.unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn inbox_pages_by_keyset_cursor_without_gaps_or_repeats() {
    let (store, acme, _) = stores().await;
    let t = tag();
    let mut expected = Vec::new();
    for n in 0..5 {
        expected
            .push(conversation(&store, &acme, ChatChannel::Web, &format!("{t}-{n}"), n * 10).await);
    }
    expected.reverse(); // newest first
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let mut seen = Vec::new();
    let mut filter = ConversationFilter {
        search: Some(t.clone()),
        ..Default::default()
    };
    let mut pages = 0;
    loop {
        let page = tx.list_chat_conversations(&filter, 2).await.unwrap();
        assert!(page.items.len() <= 2);
        seen.extend(page.items.iter().map(|c| c.id));
        pages += 1;
        if !page.has_more {
            break;
        }
        let last = page.items.last().unwrap();
        filter.after = Some(vantegrate_core_store::chat::ConversationCursor {
            needs_human: last.needs_human_intervention,
            last_message_date: last.last_message_date,
            id: last.id,
        });
    }
    assert_eq!(seen, expected);
    assert_eq!(pages, 3);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn hitl_writes_the_flag_the_date_and_an_event_in_one_transaction() {
    let (store, acme, _) = stores().await;
    let id = conversation(&store, &acme, ChatChannel::Web, &tag(), 0).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let on = tx
        .set_chat_hitl(id, true, &operator(), at(500))
        .await
        .unwrap()
        .unwrap();
    assert!(on.is_human_in_the_loop && on.had_human_intervention);
    assert_eq!(on.last_message_date, at(500), "bubbles to the top");
    let off = tx
        .set_chat_hitl(id, false, &operator(), at(600))
        .await
        .unwrap()
        .unwrap();
    assert!(!off.is_human_in_the_loop);
    assert!(off.had_human_intervention, "never unset once true");
    let events = tx.list_chat_events(id).await.unwrap();
    let shape: Vec<_> = events
        .iter()
        .map(|e| {
            (
                e.event_type.as_str(),
                e.previous_value.as_deref(),
                e.new_value.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        shape,
        [
            ("HumanReturn", Some("true"), Some("false")),
            ("HumanEscalation", Some("false"), Some("true"))
        ]
    );
    assert!(
        events
            .iter()
            .all(|e| e.performed_by_name.as_deref() == Some("Operator")
                && e.source_system == "Agent"
                && e.rating.is_none())
    );
    assert!(
        tx.set_chat_hitl(Uuid::now_v7(), true, &operator(), at(1))
            .await
            .unwrap()
            .is_none()
    );
    tx.commit().await.unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn needs_human_display_name_rating_and_event_replay() {
    let (store, acme, _) = stores().await;
    let id = conversation(&store, &acme, ChatChannel::Web, &tag(), 0).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let flagged = tx
        .mark_chat_needs_human(id, Some("tool failed"), at(900))
        .await
        .unwrap()
        .unwrap();
    assert!(flagged.needs_human_intervention && flagged.had_error);
    assert_eq!(flagged.escalation_reason.as_deref(), Some("tool failed"));
    assert_eq!(flagged.last_message_date, at(900));
    assert!(tx.set_chat_display_name(id, "Carlos").await.unwrap());
    let renamed = tx.find_chat_conversation(id).await.unwrap().unwrap();
    assert_eq!(renamed.display_name.as_deref(), Some("Carlos"));
    assert_eq!(
        renamed.last_message_date,
        at(900),
        "renaming is not activity"
    );
    assert!(!tx.set_chat_display_name(Uuid::now_v7(), "x").await.unwrap());

    let comment = "c".repeat(400);
    let rating = tx
        .add_chat_rating(id, 4, Some(&comment), &operator())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (rating.event_type.as_str(), rating.rating),
        ("Rating", Some(4))
    );
    assert_eq!(rating.event_detail.as_deref(), Some(comment.as_str()));
    assert_eq!(rating.new_value.as_deref().map(str::len), Some(255));
    assert!(
        tx.add_chat_rating(Uuid::now_v7(), 4, None, &operator())
            .await
            .unwrap()
            .is_none()
    );

    let key = tag();
    assert!(
        tx.record_chat_event(&replay_event(id, &key))
            .await
            .unwrap()
            .is_some()
    );
    assert!(
        tx.record_chat_event(&replay_event(id, &key))
            .await
            .unwrap()
            .is_none(),
        "replay is a no-op"
    );
    let types: Vec<_> = tx
        .list_chat_events(id)
        .await
        .unwrap()
        .into_iter()
        .map(|e| e.event_type)
        .collect();
    assert_eq!(
        types,
        ["HumanReturn", "Rating", "InterventionRequest"],
        "newest first, one replay row"
    );
    tx.commit().await.unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn folders_and_rules_crud_with_archive_and_unavailable_targets() {
    let (store, acme, _) = stores().await;
    let key = tag();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let max = tx.max_chat_folder_sort_order().await.unwrap();
    let f = tx
        .create_chat_folder(&key, "Ventas", max + 1)
        .await
        .unwrap()
        .unwrap();
    assert!(f.id.get_version_num() == 7 && f.archived_at.is_none());
    assert!(
        tx.create_chat_folder(&key, "Otra", 0)
            .await
            .unwrap()
            .is_none(),
        "key taken"
    );
    let conv = conversation_in(&mut tx, &key).await;
    assert_eq!(
        tx.move_chat_conversation(conv, Some(f.id)).await.unwrap(),
        MoveOutcome::Moved
    );
    let listed = tx.list_chat_folders(false).await.unwrap();
    let mine = listed.iter().find(|x| x.id == f.id).unwrap();
    assert_eq!(
        (mine.label.as_str(), mine.conversation_count),
        ("Ventas", 1)
    );

    let renamed = tx
        .update_chat_folder(
            f.id,
            &FolderPatch {
                label: Some("Ventas 2".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (renamed.label.as_str(), renamed.sort_order),
        ("Ventas 2", max + 1)
    );

    // Rules: Instagram-only matchers so no other test's conversation can match them.
    let new_rule = |folder| NewRule {
        folder_id: folder,
        name: "ig closed".into(),
        match_channel: Some(ChatChannel::Instagram),
        match_needs_human: None,
        match_is_hitl: None,
        match_is_closed: Some(true),
        enabled: true,
        priority: 7,
    };
    let RuleOutcome::Saved(rule) = tx.create_chat_folder_rule(&new_rule(f.id)).await.unwrap()
    else {
        panic!("rule must save")
    };
    assert_eq!(
        (
            rule.priority,
            rule.match_channel.as_deref(),
            rule.match_is_closed
        ),
        (7, Some("Instagram"), Some(true))
    );
    assert_eq!(
        tx.create_chat_folder_rule(&new_rule(Uuid::now_v7()))
            .await
            .unwrap(),
        RuleOutcome::FolderUnavailable
    );
    let patched = tx
        .update_chat_folder_rule(
            rule.id,
            &RulePatch {
                name: Some("renamed".into()),
                match_channel: Some(None),
                match_is_closed: Some(Some(false)),
                priority: Some(9),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let RuleOutcome::Saved(patched) = patched else {
        panic!("patch must save")
    };
    assert_eq!(
        (
            patched.name.as_str(),
            patched.match_channel.clone(),
            patched.match_is_closed,
            patched.priority,
            patched.enabled
        ),
        ("renamed", None, Some(false), 9, true),
        "nullable matcher cleared, others replaced, untouched kept"
    );
    assert!(
        tx.list_chat_folder_rules()
            .await
            .unwrap()
            .iter()
            .any(|r| r.id == rule.id)
    );
    assert_eq!(
        tx.update_chat_folder_rule(Uuid::now_v7(), &RulePatch::default())
            .await
            .unwrap(),
        RuleOutcome::RuleNotFound
    );

    tx.update_chat_folder(
        f.id,
        &FolderPatch {
            archived: Some(true),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(
        tx.list_chat_folders(false)
            .await
            .unwrap()
            .iter()
            .all(|x| x.id != f.id)
    );
    assert!(
        tx.list_chat_folders(true)
            .await
            .unwrap()
            .iter()
            .any(|x| x.id == f.id)
    );
    assert_eq!(
        tx.move_chat_conversation(conv, Some(f.id)).await.unwrap(),
        MoveOutcome::FolderUnavailable,
        "archived folders take no new conversations"
    );
    assert_eq!(
        tx.update_chat_folder_rule(
            rule.id,
            &RulePatch {
                folder_id: Some(f.id),
                ..Default::default()
            }
        )
        .await
        .unwrap(),
        RuleOutcome::FolderUnavailable
    );
    assert_eq!(
        tx.move_chat_conversation(conv, None).await.unwrap(),
        MoveOutcome::Moved
    );
    assert_eq!(
        tx.move_chat_conversation(Uuid::now_v7(), None)
            .await
            .unwrap(),
        MoveOutcome::ConversationNotFound
    );
    assert!(tx.delete_chat_folder_rule(rule.id).await.unwrap());
    assert!(!tx.delete_chat_folder_rule(rule.id).await.unwrap());
    tx.commit().await.unwrap();
}

async fn conversation_in(tx: &mut vantegrate_core_store::TenantTx, session: &str) -> Uuid {
    tx.find_or_create_chat_conversation(ChatChannel::Web, session, None, None, at(1))
        .await
        .unwrap()
        .0
        .id
}

fn tiktok_rule(folder: Uuid, priority: i32) -> NewRule {
    NewRule {
        folder_id: folder,
        name: format!("p{priority}"),
        match_channel: Some(ChatChannel::TikTok),
        match_needs_human: None,
        match_is_hitl: None,
        match_is_closed: None,
        enabled: true,
        priority,
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn rules_pick_the_folder_by_priority_and_only_when_every_matcher_holds() {
    let (store, acme, _) = stores().await;
    // Never committed: the rules and folders vanish with the transaction, other tests are untouched.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let t = tag();
    let mut folders = Vec::new();
    for n in 0..4 {
        folders.push(
            tx.create_chat_folder(&format!("{t}-{n}"), "F", 0)
                .await
                .unwrap()
                .unwrap()
                .id,
        );
    }
    let [low, urgent, disabled, archived]: [Uuid; 4] = folders.try_into().unwrap();
    let base = 2_000_000;
    let RuleOutcome::Saved(_) = tx
        .create_chat_folder_rule(&tiktok_rule(low, base))
        .await
        .unwrap()
    else {
        panic!()
    };
    let RuleOutcome::Saved(urgent_rule) = tx
        .create_chat_folder_rule(&NewRule {
            match_needs_human: Some(true),
            ..tiktok_rule(urgent, base + 10)
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    let RuleOutcome::Saved(off) = tx
        .create_chat_folder_rule(&NewRule {
            enabled: false,
            ..tiktok_rule(disabled, base + 90)
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    let RuleOutcome::Saved(_) = tx
        .create_chat_folder_rule(&tiktok_rule(archived, base + 80))
        .await
        .unwrap()
    else {
        panic!()
    };
    tx.update_chat_folder(
        archived,
        &FolderPatch {
            archived: Some(true),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let RuleOutcome::Saved(_) = tx
        .create_chat_folder_rule(&NewRule {
            match_is_hitl: Some(true),
            ..tiktok_rule(disabled, base + 95)
        })
        .await
        .unwrap()
    else {
        panic!()
    };

    let (conv, _) = tx
        .find_or_create_chat_conversation(ChatChannel::TikTok, &t, None, None, at(1))
        .await
        .unwrap();
    let web = conversation_in(&mut tx, &format!("{t}-web")).await;
    assert_eq!(
        tx.match_chat_folder(conv.id).await.unwrap(),
        Some(low),
        "disabled, archived, hitl rules skipped"
    );
    assert_eq!(
        tx.match_chat_folder(web).await.unwrap(),
        None,
        "channel matcher"
    );
    assert_eq!(tx.apply_chat_folder_rules(web).await.unwrap(), None);
    assert_eq!(
        tx.find_chat_conversation(web)
            .await
            .unwrap()
            .unwrap()
            .folder_id,
        None
    );

    assert_eq!(
        tx.apply_chat_folder_rules(conv.id).await.unwrap(),
        Some(low)
    );
    assert_eq!(
        tx.find_chat_conversation(conv.id)
            .await
            .unwrap()
            .unwrap()
            .folder_id,
        Some(low)
    );
    assert_eq!(
        tx.apply_chat_folder_rules(conv.id).await.unwrap(),
        None,
        "already there"
    );

    tx.mark_chat_needs_human(conv.id, None, at(2))
        .await
        .unwrap();
    assert_eq!(
        tx.apply_chat_folder_rules(conv.id).await.unwrap(),
        Some(urgent),
        "higher priority wins"
    );
    tx.set_chat_hitl(conv.id, true, &operator(), at(3))
        .await
        .unwrap();
    assert_eq!(
        tx.match_chat_folder(conv.id).await.unwrap(),
        Some(disabled),
        "hitl rule now matches"
    );

    tx.delete_chat_folder_rule(urgent_rule.id).await.unwrap();
    tx.update_chat_folder_rule(
        off.id,
        &RulePatch {
            enabled: Some(true),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(
        tx.match_chat_folder(conv.id).await.unwrap(),
        Some(disabled),
        "enabling a rule makes it count"
    );
    let rules = tx.list_chat_folder_rules().await.unwrap();
    assert!(
        rules.windows(2).all(|w| w[0].priority >= w[1].priority),
        "listed by priority desc"
    );

    // Equal priority: the newer rule wins.
    let RuleOutcome::Saved(newer) = tx
        .create_chat_folder_rule(&NewRule {
            match_is_hitl: Some(true),
            ..tiktok_rule(low, base + 95)
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(
        tx.match_chat_folder(conv.id).await.unwrap(),
        Some(newer.folder_id)
    );
    for r in rules.iter().chain([&newer]) {
        tx.delete_chat_folder_rule(r.id).await.unwrap();
    }
    assert_eq!(tx.match_chat_folder(conv.id).await.unwrap(), None);
    assert_eq!(tx.apply_chat_folder_rules(conv.id).await.unwrap(), None);
    assert_eq!(
        tx.find_chat_conversation(conv.id)
            .await
            .unwrap()
            .unwrap()
            .folder_id,
        Some(urgent),
        "no match leaves the folder untouched"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn another_tenants_store_sees_and_changes_nothing_of_this_chat() {
    let (store, acme, globex) = stores().await;
    let t = tag();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let folder = tx.create_chat_folder(&t, "F", 0).await.unwrap().unwrap().id;
    let (conv, _) = tx
        .find_or_create_chat_conversation(ChatChannel::Web, &t, None, Some("Ana"), at(1))
        .await
        .unwrap();
    tx.append_chat_message(conv.id, &inbound("hola", 2))
        .await
        .unwrap()
        .unwrap();
    tx.commit().await.unwrap();

    let mut g = store.begin_tenant(&globex).await.unwrap();
    assert!(g.find_chat_conversation(conv.id).await.unwrap().is_none());
    assert!(g.find_chat_folder(folder).await.unwrap().is_none());
    assert!(
        g.list_chat_messages(conv.id, None, 10)
            .await
            .unwrap()
            .items
            .is_empty()
    );
    let filter = ConversationFilter {
        search: Some(t.clone()),
        ..Default::default()
    };
    assert!(
        g.list_chat_conversations(&filter, 10)
            .await
            .unwrap()
            .items
            .is_empty()
    );
    assert_eq!(
        g.append_chat_message(conv.id, &inbound("x", 3))
            .await
            .unwrap(),
        None
    );
    assert!(
        g.set_chat_hitl(conv.id, true, &operator(), at(4))
            .await
            .unwrap()
            .is_none()
    );
    assert!(!g.set_chat_display_name(conv.id, "Hacked").await.unwrap());
    assert!(
        g.add_chat_rating(conv.id, 1, None, &operator())
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        g.move_chat_conversation(conv.id, None).await.unwrap(),
        MoveOutcome::ConversationNotFound
    );
    assert_eq!(
        g.create_chat_folder_rule(&tiktok_rule(folder, 1))
            .await
            .unwrap(),
        RuleOutcome::FolderUnavailable,
        "a rule cannot target another tenant's folder"
    );
    assert!(
        g.create_chat_folder(&t, "same key, other tenant", 0)
            .await
            .unwrap()
            .is_some()
    );
    drop(g);

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let after = tx.find_chat_conversation(conv.id).await.unwrap().unwrap();
    assert_eq!(after.display_name.as_deref(), Some("Ana"));
    assert!(!after.is_human_in_the_loop && after.last_message_preview.as_deref() == Some("hola"));
    assert_eq!(
        tx.list_chat_messages(conv.id, None, 10)
            .await
            .unwrap()
            .items
            .len(),
        1
    );
    assert!(tx.list_chat_events(conv.id).await.unwrap().is_empty());
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn inbound_dedupes_by_external_id_never_by_text() {
    let (store, acme, _) = stores().await;
    let id = conversation(&store, &acme, ChatChannel::Whatsapp, &tag(), 0).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (first, created) = tx
        .append_inbound_idempotent(id, "wamid-1", &inbound("hola", 10))
        .await
        .unwrap()
        .unwrap();
    assert!(created);
    assert_eq!(first.external_id.as_deref(), Some("wamid-1"));
    assert_eq!(first.source, "channel");
    // The provider redelivers the same message (even with a different text or date): once.
    let (again, created) = tx
        .append_inbound_idempotent(id, "wamid-1", &inbound("hola (edited)", 99))
        .await
        .unwrap()
        .unwrap();
    assert!(!created);
    assert_eq!(again, first, "the stored message is returned untouched");
    let c = tx.find_chat_conversation(id).await.unwrap().unwrap();
    assert_eq!(
        (c.last_message_date, c.last_message_preview.as_deref()),
        (at(10), Some("hola"))
    );
    // The same text with another id is another message, twice.
    for n in 2..=3 {
        let (_, created) = tx
            .append_inbound_idempotent(id, &format!("wamid-{n}"), &inbound("hola", 10 + n))
            .await
            .unwrap()
            .unwrap();
        assert!(created, "wamid-{n}");
    }
    let texts: Vec<_> = tx
        .list_chat_messages(id, None, 10)
        .await
        .unwrap()
        .items
        .into_iter()
        .map(|m| m.text)
        .collect();
    assert_eq!(texts, ["hola", "hola", "hola"]);
    // Messages without an external id (operator replies) are never deduplicated.
    tx.append_chat_message(id, &outbound("ok", 20))
        .await
        .unwrap()
        .unwrap();
    tx.append_chat_message(id, &outbound("ok", 21))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        tx.list_chat_messages(id, None, 10)
            .await
            .unwrap()
            .items
            .len(),
        5
    );
    assert!(
        tx.append_inbound_idempotent(Uuid::now_v7(), "wamid-1", &inbound("x", 1))
            .await
            .unwrap()
            .is_none(),
        "unknown conversation"
    );
    // The key is per conversation.
    let other = conversation_in(&mut tx, &tag()).await;
    let (_, created) = tx
        .append_inbound_idempotent(other, "wamid-1", &inbound("hola", 1))
        .await
        .unwrap()
        .unwrap();
    assert!(created, "same external id in another conversation");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn concurrent_duplicate_inbound_appends_once() {
    let (store, acme, _) = stores().await;
    let id = conversation(&store, &acme, ChatChannel::Whatsapp, &tag(), 0).await;
    let mut tasks = Vec::new();
    for n in 0..10 {
        let (store, acme) = (store.clone(), acme.clone());
        tasks.push(tokio::spawn(async move {
            let mut tx = store.begin_tenant(&acme).await.unwrap();
            let (_, created) = tx
                .append_inbound_idempotent(id, "dup", &inbound("same", 5 + n))
                .await
                .unwrap()
                .unwrap();
            tx.commit().await.unwrap();
            created
        }));
    }
    let mut created = 0;
    for t in tasks {
        created += usize::from(t.await.unwrap());
    }
    assert_eq!(created, 1, "exactly one racer appended");
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert_eq!(
        tx.list_chat_messages(id, None, 50)
            .await
            .unwrap()
            .items
            .len(),
        1
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_outbox_row_is_written_in_the_messages_transaction() {
    let (store, acme, _) = stores().await;
    let id = conversation(&store, &acme, ChatChannel::Instagram, &tag(), 0).await;
    let count = |q: &'static str| {
        let store = store.clone();
        let acme = acme.clone();
        async move {
            let mut tx = store.begin_tenant(&acme).await.unwrap();
            let n: i64 = sqlx::query_scalar(q)
                .bind(id)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
            n
        }
    };
    let messages = "SELECT count(*) FROM console_messages WHERE conversation_id = $1";
    let outbox = "SELECT count(*) FROM chat_outbound_messages WHERE conversation_id = $1";

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (m, o) = tx
        .append_chat_message_for_delivery(id, &outbound("reply", 10))
        .await
        .unwrap()
        .unwrap();
    assert_eq!((o.message_id, o.conversation_id), (m.id, id));
    assert_eq!(
        (o.channel.as_str(), o.status.as_str(), o.attempts),
        ("Instagram", "pending", 0)
    );
    assert_eq!(o.next_attempt_at, at(10));
    drop(tx); // rollback
    assert_eq!(
        (count(messages).await, count(outbox).await),
        (0, 0),
        "rollback leaves neither"
    );

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (m, o) = tx
        .append_chat_message_for_delivery(id, &outbound("reply", 10))
        .await
        .unwrap()
        .unwrap();
    let again = tx
        .enqueue_chat_outbound(id, m.id, ChatChannel::Instagram, at(99))
        .await
        .unwrap();
    assert_eq!(again, o, "one outbox row per message");
    assert!(
        tx.append_chat_message_for_delivery(Uuid::now_v7(), &outbound("x", 1))
            .await
            .unwrap()
            .is_none()
    );
    tx.commit().await.unwrap();
    assert_eq!(
        (count(messages).await, count(outbox).await),
        (1, 1),
        "commit keeps both"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn claiming_is_exclusive_across_transactions() {
    let (store, acme, _) = stores().await;
    let id = conversation(&store, &acme, ChatChannel::Web, &tag(), 0).await;
    let mut setup = store.begin_tenant(&acme).await.unwrap();
    for n in 0..2 {
        setup
            .append_chat_message_for_delivery(id, &outbound(&format!("m{n}"), n))
            .await
            .unwrap()
            .unwrap();
    }
    setup.commit().await.unwrap();
    let now = at(100_000);
    let mut one = store.begin_tenant(&acme).await.unwrap();
    let mut two = store.begin_tenant(&acme).await.unwrap();
    // Bounded: a claim that waits on the first claimer's lock (no SKIP LOCKED) must fail this
    // test within seconds instead of hanging the suite.
    sqlx::query("SET LOCAL lock_timeout = '2s'")
        .execute(&mut *two)
        .await
        .unwrap();
    let a = one.claim_due_chat_outbound(now, 600, 3, 1).await.unwrap();
    let b = two
        .claim_due_chat_outbound(now, 600, 3, 1)
        .await
        .expect("the second claimer skips locked rows instead of waiting on them");
    assert_eq!((a.len(), b.len()), (1, 1), "two due rows exist, one each");
    assert_ne!(
        a[0].id, b[0].id,
        "the same row is never handed to two claimers"
    );
    assert_eq!((a[0].status.as_str(), a[0].attempts), ("sending", 1));
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn delivery_outcomes_back_off_then_die_and_stale_claims_are_retaken() {
    let (store, acme, _) = stores().await;
    let id = conversation(&store, &acme, ChatChannel::Web, &tag(), 0).await;
    // Times long before any other test's rows, so claims here never touch (or lock) theirs.
    let base = -4_000_000_000_i64;
    // Never committed: only this transaction sees (and can claim) its rows.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (_, row) = tx
        .append_chat_message_for_delivery(id, &outbound("a", base - 3))
        .await
        .unwrap()
        .unwrap();
    let (_, ok) = tx
        .append_chat_message_for_delivery(id, &outbound("b", base - 2))
        .await
        .unwrap()
        .unwrap();
    let mine = |rows: Vec<vantegrate_core_store::chat_outbound::ChatOutbound>, id| {
        rows.into_iter().find(|r| r.id == id)
    };
    let t0 = at(base);
    let claimed = tx.claim_due_chat_outbound(t0, 600, 3, 1000).await.unwrap();
    assert!(mine(claimed.clone(), row.id).is_some() && mine(claimed, ok.id).is_some());
    assert!(
        tx.mark_chat_outbound_sent(ok.id, Some("prov-1"), t0)
            .await
            .unwrap()
    );
    assert!(
        !tx.mark_chat_outbound_sent(ok.id, None, t0).await.unwrap(),
        "only a sending row"
    );

    // Attempt 1 fails: retry in 10 s; not claimable before, claimable at the due time.
    let status = tx
        .mark_chat_outbound_failed(row.id, "boom", t0, 3, 10.0)
        .await
        .unwrap();
    assert_eq!(status.as_deref(), Some("failed"));
    assert!(
        mine(
            tx.claim_due_chat_outbound(at(base + 5), 600, 3, 1000)
                .await
                .unwrap(),
            row.id
        )
        .is_none()
    );
    let due = mine(
        tx.claim_due_chat_outbound(at(base + 10), 600, 3, 1000)
            .await
            .unwrap(),
        row.id,
    )
    .unwrap();
    assert_eq!((due.attempts, due.last_error.as_deref()), (2, Some("boom")));
    // Attempt 2 fails: 20 s. Attempt 3 fails: dead, never claimed again.
    tx.mark_chat_outbound_failed(row.id, "boom 2", at(base + 10), 3, 10.0)
        .await
        .unwrap();
    let next: DateTime<Utc> =
        sqlx::query_scalar("SELECT next_attempt_at FROM chat_outbound_messages WHERE id = $1")
            .bind(row.id)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(
        next,
        at(base + 30),
        "10 s * 2^(2-1) after the second failure"
    );
    let third = mine(
        tx.claim_due_chat_outbound(at(base + 30), 600, 3, 1000)
            .await
            .unwrap(),
        row.id,
    )
    .unwrap();
    assert_eq!(third.attempts, 3);
    let status = tx
        .mark_chat_outbound_failed(row.id, "boom 3", at(base + 30), 3, 10.0)
        .await
        .unwrap();
    assert_eq!(status.as_deref(), Some("dead"));
    assert!(
        mine(
            tx.claim_due_chat_outbound(at(base + 9_000_000), 600, 3, 1000)
                .await
                .unwrap(),
            row.id
        )
        .is_none()
    );
    assert_eq!(
        tx.mark_chat_outbound_failed(row.id, "x", t0, 3, 10.0)
            .await
            .unwrap(),
        None
    );

    // A claimer that died: the `sending` row is retaken once it is stale, not before.
    let (_, lost) = tx
        .append_chat_message_for_delivery(id, &outbound("c", base - 1))
        .await
        .unwrap()
        .unwrap();
    let t1 = at(base + 2_000_000);
    assert!(
        mine(
            tx.claim_due_chat_outbound(t1, 600, 3, 1000).await.unwrap(),
            lost.id
        )
        .is_some()
    );
    assert!(
        mine(
            tx.claim_due_chat_outbound(at(base + 2_000_599), 600, 3, 1000)
                .await
                .unwrap(),
            lost.id
        )
        .is_none()
    );
    let retaken = mine(
        tx.claim_due_chat_outbound(at(base + 2_000_600), 600, 3, 1000)
            .await
            .unwrap(),
        lost.id,
    )
    .unwrap();
    assert_eq!(retaken.attempts, 2);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn find_or_create_never_moves_the_date_back_and_revives_a_deleted_conversation() {
    let (store, acme, _) = stores().await;
    let session = tag();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (first, created) = tx
        .find_or_create_chat_conversation(ChatChannel::Web, &session, None, None, at(100))
        .await
        .unwrap();
    assert!(created);
    let (late, created) = tx
        .find_or_create_chat_conversation(ChatChannel::Web, &session, None, None, at(50))
        .await
        .unwrap();
    assert!(!created && late.id == first.id);
    assert_eq!(
        late.last_message_date,
        at(100),
        "a late delivery keeps the newer date"
    );

    sqlx::query("UPDATE console_conversations SET deleted_at = clock_timestamp() WHERE id = $1")
        .bind(first.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert!(tx.find_chat_conversation(first.id).await.unwrap().is_none());
    let (revived, created) = tx
        .find_or_create_chat_conversation(ChatChannel::Web, &session, None, None, at(200))
        .await
        .unwrap();
    assert!(!created, "the original row is revived, not inserted");
    assert_eq!(
        (revived.id, revived.created_at),
        (first.id, first.created_at)
    );
    assert_eq!(revived.last_message_date, at(200));
    assert!(tx.find_chat_conversation(first.id).await.unwrap().is_some());
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_row_stuck_in_sending_dies_at_max_attempts_instead_of_being_reclaimed_forever() {
    let (store, acme, _) = stores().await;
    let id = conversation(&store, &acme, ChatChannel::Web, &tag(), 0).await;
    // Far-past times, never committed: other tests' rows are untouched.
    let base = -3_000_000_000_i64;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (_, row) = tx
        .append_chat_message_for_delivery(id, &outbound("stuck", base - 1))
        .await
        .unwrap()
        .unwrap();
    let mine = |rows: Vec<vantegrate_core_store::chat_outbound::ChatOutbound>| {
        rows.into_iter().find(|r| r.id == row.id)
    };
    for attempt in 1..=3 {
        let claimed = mine(
            tx.claim_due_chat_outbound(at(base + attempt * 1_000), 600, 3, 1000)
                .await
                .unwrap(),
        )
        .expect("below max attempts the stale row is handed out again");
        assert_eq!(
            (claimed.status.as_str(), claimed.attempts),
            ("sending", attempt as i32)
        );
    }
    assert!(
        mine(
            tx.claim_due_chat_outbound(at(base + 4_000), 600, 3, 1000)
                .await
                .unwrap()
        )
        .is_none(),
        "attempts reached the max: not handed out"
    );
    let (status, error): (String, Option<String>) =
        sqlx::query_as("SELECT status, last_error FROM chat_outbound_messages WHERE id = $1")
            .bind(row.id)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(
        (status.as_str(), error.as_deref()),
        ("dead", Some("claim lease expired"))
    );
    assert!(
        mine(
            tx.claim_due_chat_outbound(at(base + 9_000_000), 600, 3, 1000)
                .await
                .unwrap()
        )
        .is_none(),
        "dead is final"
    );
}

type ReceiptRow = (String, Option<f64>, Option<f64>, Option<String>);

/// `(status, delivered_at, read_at as epoch seconds, last_error)` of an outbox row.
async fn receipt_row(tx: &mut vantegrate_core_store::TenantTx, id: Uuid) -> ReceiptRow {
    sqlx::query_as(
        "SELECT status, extract(epoch from delivered_at)::float8, \
                extract(epoch from read_at)::float8, last_error \
         FROM chat_outbound_messages WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await
    .unwrap()
}

/// A message of a new conversation with its outbox row forced to `status` (never committed: the
/// caller drops the transaction).
async fn outbox_in_state(
    tx: &mut vantegrate_core_store::TenantTx,
    conversation: Uuid,
    status: &str,
    error: Option<&str>,
    provider_id: Option<&str>,
) -> (Uuid, Uuid) {
    let (message, row) = tx
        .append_chat_message_for_delivery(conversation, &outbound("receipts", 10))
        .await
        .unwrap()
        .unwrap();
    sqlx::query(
        "UPDATE chat_outbound_messages SET status = $2, last_error = $3, provider_message_id = $4, \
            attempts = 3 WHERE id = $1",
    )
    .bind(row.id)
    .bind(status)
    .bind(error)
    .bind(provider_id)
    .execute(&mut **tx)
    .await
    .unwrap();
    (message.id, row.id)
}

async fn new_conversation(tx: &mut vantegrate_core_store::TenantTx) -> Uuid {
    tx.find_or_create_chat_conversation(ChatChannel::Whatsapp, &tag(), None, None, at(0))
        .await
        .unwrap()
        .0
        .id
}

async fn apply(
    tx: &mut vantegrate_core_store::TenantTx,
    wamid: &str,
    report: DeliveryReport<'_>,
    secs: i64,
) -> DeliveryOutcome {
    tx.apply_chat_delivery_report(wamid, &report, at(secs))
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn delivered_and_read_receipts_set_their_timestamps_once_and_never_move_back() {
    let (store, acme, _) = stores().await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let conv = new_conversation(&mut tx).await;
    let wamid = format!("wamid.{}", Uuid::now_v7().simple());
    let (_, row) = outbox_in_state(&mut tx, conv, "sent", None, Some(&wamid)).await;
    let epoch = |s: i64| Some(1_700_000_000.0 + s as f64);

    assert_eq!(
        apply(&mut tx, &wamid, DeliveryReport::Delivered, 100).await,
        DeliveryOutcome::Recorded
    );
    assert_eq!(
        apply(&mut tx, &wamid, DeliveryReport::Delivered, 200).await,
        DeliveryOutcome::Unchanged
    );
    assert_eq!(
        apply(&mut tx, &wamid, DeliveryReport::Progress, 250).await,
        DeliveryOutcome::Unchanged
    );
    assert_eq!(
        apply(&mut tx, &wamid, DeliveryReport::Read, 300).await,
        DeliveryOutcome::Recorded
    );
    assert_eq!(
        apply(&mut tx, &wamid, DeliveryReport::Read, 400).await,
        DeliveryOutcome::Unchanged
    );
    assert_eq!(
        apply(&mut tx, &wamid, DeliveryReport::Delivered, 500).await,
        DeliveryOutcome::Unchanged
    );

    assert_eq!(
        receipt_row(&mut tx, row).await,
        ("sent".to_string(), epoch(100), epoch(300), None),
        "the first value of each timestamp stays; the delivery state is untouched"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_read_receipt_before_delivered_sets_both_and_an_unknown_id_is_not_found() {
    let (store, acme, _) = stores().await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let conv = new_conversation(&mut tx).await;
    let wamid = format!("wamid.{}", Uuid::now_v7().simple());
    let (_, row) = outbox_in_state(&mut tx, conv, "sent", None, Some(&wamid)).await;

    let read = tx
        .apply_chat_delivery_report(&wamid, &DeliveryReport::Read, at(100))
        .await
        .unwrap();
    let late = tx
        .apply_chat_delivery_report(&wamid, &DeliveryReport::Delivered, at(200))
        .await
        .unwrap();
    let unknown = tx
        .apply_chat_delivery_report("wamid.nobody", &DeliveryReport::Delivered, at(300))
        .await
        .unwrap();

    assert_eq!(
        (read, late, unknown),
        (
            DeliveryOutcome::Recorded,
            DeliveryOutcome::Unchanged,
            DeliveryOutcome::NotFound
        )
    );
    let epoch = Some(1_700_000_100.0);
    assert_eq!(
        receipt_row(&mut tx, row).await,
        ("sent".to_string(), epoch, epoch, None)
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn retry_requeues_failed_and_dead_rows_and_refuses_the_rest() {
    let (store, acme, _) = stores().await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let conv = new_conversation(&mut tx).await;
    let other = new_conversation(&mut tx).await;
    let now = at(1_000);

    let (message, row) = outbox_in_state(
        &mut tx,
        conv,
        "dead",
        Some("190: Invalid OAuth access token"),
        None,
    )
    .await;
    assert_eq!(
        tx.retry_chat_outbound(other, message, now).await.unwrap(),
        RetryOutcome::NotFound
    );
    assert_eq!(
        tx.retry_chat_outbound(conv, Uuid::now_v7(), now)
            .await
            .unwrap(),
        RetryOutcome::NotFound
    );
    assert_eq!(
        tx.retry_chat_outbound(conv, message, now).await.unwrap(),
        RetryOutcome::Requeued
    );
    let (status, attempts, error, due): (String, i32, Option<String>, DateTime<Utc>) = sqlx::query_as(
        "SELECT status, attempts, last_error, next_attempt_at FROM chat_outbound_messages WHERE id = $1",
    )
    .bind(row)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        (status.as_str(), attempts, error, due),
        ("pending", 0, None, now)
    );
    assert_eq!(
        tx.retry_chat_outbound(conv, message, now).await.unwrap(),
        RetryOutcome::NotRetryable("pending".into()),
        "a queued row is not requeued again"
    );

    let (sent, _) = outbox_in_state(&mut tx, conv, "sent", None, Some("wamid.x")).await;
    assert_eq!(
        tx.retry_chat_outbound(conv, sent, now).await.unwrap(),
        RetryOutcome::NotRetryable("sent".into())
    );

    for (status, error) in [
        ("dead", "131047: outside the 24 h window"),
        ("failed", "131047: Re-engagement message"),
    ] {
        let (message, row) = outbox_in_state(&mut tx, conv, status, Some(error), None).await;
        assert_eq!(
            tx.retry_chat_outbound(conv, message, now).await.unwrap(),
            RetryOutcome::WindowClosed
        );
        let (s, _, _, e) = receipt_row(&mut tx, row).await;
        assert_eq!(
            (s.as_str(), e.as_deref()),
            (status, Some(error)),
            "refused: untouched"
        );
    }
}
