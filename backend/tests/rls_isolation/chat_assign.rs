//! Assignment, read markers, inbox filters and view counts of the chat console (S37,
//! `vantegrate-core-store::chat_assign`) against real Postgres. Tests share the seeded tenants:
//! every conversation carries a unique tag and each test creates (and deletes) its own users, so
//! assertions look at those rows only; counts of the whole tenant are compared with the rows read
//! back, never with fixed numbers.

use super::*;
use chrono::{DateTime, TimeZone, Utc};
use std::collections::BTreeSet;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::chat::{
    Actor, ChatChannel, ChatConversation, ConversationFilter, MessageSource, NewMessage,
};
use vantegrate_core_store::chat_assign::AssignOutcome;

async fn stores() -> (Store, TenantContext) {
    let store = Store::connect(&url(), 8).await.unwrap();
    let acme = store
        .find_active_tenant("acme")
        .await
        .unwrap()
        .expect("acme");
    (store, acme)
}

fn tag() -> String {
    format!("t-{}", Uuid::now_v7().simple())
}

fn at(secs: i64) -> DateTime<Utc> {
    Utc.timestamp_opt(1_700_000_000 + secs, 0).unwrap()
}

fn message(text: &str, inbound: bool, secs: i64) -> NewMessage {
    NewMessage {
        text: text.to_string(),
        is_inbound: inbound,
        is_agent_message: !inbound,
        is_human_message: false,
        display_name: None,
        sent_date: at(secs),
        source: if inbound {
            MessageSource::Channel
        } else {
            MessageSource::Bot
        },
    }
}

async fn user(store: &Store, tenant: &TenantContext, active: bool) -> Uuid {
    let id = Uuid::now_v7();
    let mut tx = store.begin_tenant(tenant).await.unwrap();
    sqlx::query(
        "INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) \
         VALUES ($1, $2, $3, 'x', 'Assign Test', $4)",
    )
    .bind(id)
    .bind(tenant.id())
    .bind(format!("{}@example.test", tag()))
    .bind(active)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    id
}

async fn drop_users(store: &Store, tenant: &TenantContext, users: &[Uuid]) {
    let mut tx = store.begin_tenant(tenant).await.unwrap();
    sqlx::query("DELETE FROM users WHERE id = ANY($1)")
        .bind(users)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
}

fn actor(user: Uuid) -> Actor {
    Actor {
        user_id: Some(user),
        name: "Assigner".to_string(),
    }
}

async fn conversation(store: &Store, tenant: &TenantContext, session: &str) -> Uuid {
    let mut tx = store.begin_tenant(tenant).await.unwrap();
    let (c, _) = tx
        .find_or_create_chat_conversation(ChatChannel::Web, session, None, None, at(0))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    c.id
}

async fn reload(store: &Store, tenant: &TenantContext, id: Uuid) -> ChatConversation {
    let mut tx = store.begin_tenant(tenant).await.unwrap();
    tx.find_chat_conversation(id).await.unwrap().unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn assign_writes_the_columns_and_one_assignment_event() {
    let (store, acme) = stores().await;
    let (u1, u2) = (
        user(&store, &acme, true).await,
        user(&store, &acme, true).await,
    );
    let c = conversation(&store, &acme, &tag()).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let out = tx
        .assign_chat_conversation(c, Some(u1), Some("ventas"), &actor(u2), at(50))
        .await
        .unwrap();
    let AssignOutcome::Assigned(row) = out else {
        panic!("expected Assigned, got {out:?}");
    };
    assert_eq!(row.assigned_user_id, Some(u1));
    assert_eq!(row.assignment_group_key.as_deref(), Some("ventas"));
    assert_eq!(row.assigned_at, Some(at(50)));
    tx.commit().await.unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let AssignOutcome::Assigned(row) = tx
        .assign_chat_conversation(c, Some(u2), Some("ventas"), &actor(u2), at(60))
        .await
        .unwrap()
    else {
        panic!("reassigning to another user is a change");
    };
    assert_eq!(
        (row.assigned_user_id, row.assigned_at),
        (Some(u2), Some(at(60)))
    );
    let events = tx.list_chat_events(c).await.unwrap();
    tx.commit().await.unwrap();
    let assignments: Vec<_> = events
        .iter()
        .filter(|e| e.event_type == "Assignment")
        .collect();
    assert_eq!(assignments.len(), 2);
    // Newest first: u1 -> u2, then nobody -> u1.
    assert_eq!(assignments[0].previous_value, Some(u1.to_string()));
    assert_eq!(assignments[0].new_value, Some(u2.to_string()));
    assert_eq!(assignments[1].previous_value, None);
    assert_eq!(assignments[1].new_value, Some(u1.to_string()));
    assert_eq!(assignments[1].event_detail.as_deref(), Some("ventas"));
    assert_eq!(assignments[1].performed_by, Some(u2));
    assert_eq!(assignments[1].source_system, "Agent");
    drop_users(&store, &acme, &[u1, u2]).await;
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn unassign_clears_user_group_and_date_and_records_the_change() {
    let (store, acme) = stores().await;
    let u = user(&store, &acme, true).await;
    let c = conversation(&store, &acme, &tag()).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.assign_chat_conversation(c, Some(u), Some("a"), &actor(u), at(5))
        .await
        .unwrap();
    // Only the group changes: still a change, previous and new user are equal.
    let AssignOutcome::Assigned(_) = tx
        .assign_chat_conversation(c, Some(u), Some("b"), &actor(u), at(6))
        .await
        .unwrap()
    else {
        panic!("a group change is a change");
    };
    let AssignOutcome::Assigned(row) = tx
        .assign_chat_conversation(c, None, None, &actor(u), at(7))
        .await
        .unwrap()
    else {
        panic!("unassigning is a change");
    };
    assert_eq!(
        (
            row.assigned_user_id,
            row.assignment_group_key,
            row.assigned_at
        ),
        (None, None, None)
    );
    let events = tx.list_chat_events(c).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(events.len(), 3);
    assert_eq!(events[0].previous_value, Some(u.to_string()));
    assert_eq!(events[0].new_value, None);
    assert_eq!(events[1].previous_value, Some(u.to_string()));
    assert_eq!(events[1].new_value, Some(u.to_string()));
    assert_eq!(events[1].event_detail.as_deref(), Some("b"));
    drop_users(&store, &acme, &[u]).await;
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn assigning_the_same_values_or_to_nothing_writes_nothing() {
    let (store, acme) = stores().await;
    let (u, inactive) = (
        user(&store, &acme, true).await,
        user(&store, &acme, false).await,
    );
    let c = conversation(&store, &acme, &tag()).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    // Nothing assigned and nothing requested.
    let out = tx
        .assign_chat_conversation(c, None, None, &actor(u), at(1))
        .await
        .unwrap();
    assert!(matches!(out, AssignOutcome::Unchanged(_)));
    tx.assign_chat_conversation(c, Some(u), None, &actor(u), at(2))
        .await
        .unwrap();
    let AssignOutcome::Unchanged(same) = tx
        .assign_chat_conversation(c, Some(u), None, &actor(u), at(99))
        .await
        .unwrap()
    else {
        panic!("same user and group is a no-op");
    };
    assert_eq!(
        same.assigned_at,
        Some(at(2)),
        "the date of the first assignment stays"
    );
    // Refusals write nothing either.
    let before = tx.list_chat_events(c).await.unwrap().len();
    for target in [Some(Uuid::now_v7()), Some(inactive)] {
        let out = tx
            .assign_chat_conversation(c, target, None, &actor(u), at(100))
            .await
            .unwrap();
        assert_eq!(out, AssignOutcome::UserUnavailable);
    }
    let out = tx
        .assign_chat_conversation(Uuid::now_v7(), Some(u), None, &actor(u), at(100))
        .await
        .unwrap();
    assert_eq!(out, AssignOutcome::ConversationNotFound);
    assert_eq!(tx.list_chat_events(c).await.unwrap().len(), before);
    let row = tx.find_chat_conversation(c).await.unwrap().unwrap();
    assert_eq!(
        (row.assigned_user_id, row.assigned_at),
        (Some(u), Some(at(2)))
    );
    assert_eq!(before, 1, "only the real assignment left an event");
    tx.commit().await.unwrap();
    drop_users(&store, &acme, &[u, inactive]).await;
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn deleting_the_assignee_clears_only_the_user_column() {
    let (store, acme) = stores().await;
    let u = user(&store, &acme, true).await;
    let c = conversation(&store, &acme, &tag()).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.assign_chat_conversation(c, Some(u), Some("soporte"), &actor(u), at(3))
        .await
        .unwrap();
    assert!(tx.mark_chat_read(c, u, at(3)).await.unwrap());
    tx.commit().await.unwrap();
    drop_users(&store, &acme, &[u]).await;
    let row = reload(&store, &acme, c).await;
    assert_eq!(row.assigned_user_id, None);
    assert_eq!(row.assignment_group_key.as_deref(), Some("soporte"));
    assert_eq!(row.assigned_at, Some(at(3)));
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let markers: i64 =
        sqlx::query_scalar("SELECT count(*) FROM console_conversation_reads WHERE user_id = $1")
            .bind(u)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(markers, 0, "the markers of a deleted user go with it");
}

async fn marker(store: &Store, tenant: &TenantContext, c: Uuid, u: Uuid) -> Vec<DateTime<Utc>> {
    let mut tx = store.begin_tenant(tenant).await.unwrap();
    sqlx::query_scalar(
        "SELECT last_read_message_date FROM console_conversation_reads \
         WHERE conversation_id = $1 AND user_id = $2",
    )
    .bind(c)
    .bind(u)
    .fetch_all(&mut *tx)
    .await
    .unwrap()
}

async fn unread(store: &Store, tenant: &TenantContext, c: Uuid, u: Uuid) -> bool {
    let mut tx = store.begin_tenant(tenant).await.unwrap();
    !tx.unread_chat_conversations(u, &[c])
        .await
        .unwrap()
        .is_empty()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_read_marker_upserts_forward_only_and_unread_flips_on_a_newer_inbound() {
    let (store, acme) = stores().await;
    let (u1, u2) = (
        user(&store, &acme, true).await,
        user(&store, &acme, true).await,
    );
    let c = conversation(&store, &acme, &tag()).await;
    assert!(
        !unread(&store, &acme, c, u1).await,
        "no messages: nothing to read"
    );
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.append_chat_message(c, &message("hola", true, 10))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert!(
        unread(&store, &acme, c, u1).await,
        "inbound without a marker is unread"
    );
    assert!(marker(&store, &acme, c, u1).await.is_empty());

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert!(tx.mark_chat_read(c, u1, at(10)).await.unwrap());
    assert!(
        !tx.mark_chat_read(Uuid::now_v7(), u1, at(10)).await.unwrap(),
        "a missing conversation has no marker"
    );
    tx.commit().await.unwrap();
    assert_eq!(marker(&store, &acme, c, u1).await, [at(10)]);
    assert!(!unread(&store, &acme, c, u1).await);
    assert!(unread(&store, &acme, c, u2).await, "the marker is per user");

    // An older `up_to` does not move the marker back; a later one moves it (still one row).
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.mark_chat_read(c, u1, at(5)).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(marker(&store, &acme, c, u1).await, [at(10)]);

    // Our own reply (outbound) is never unread; a newer inbound is.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.append_chat_message(c, &message("respuesta", false, 30))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert!(!unread(&store, &acme, c, u1).await);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.append_chat_message(c, &message("sigo aquí", true, 40))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert!(unread(&store, &acme, c, u1).await);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.mark_chat_read(c, u1, at(40)).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(marker(&store, &acme, c, u1).await, [at(40)]);
    assert!(!unread(&store, &acme, c, u1).await);
    drop_users(&store, &acme, &[u1, u2]).await;
}

async fn rows(
    tx: &mut vantegrate_core_store::TenantTx,
    tag: &str,
    filter: ConversationFilter,
) -> BTreeSet<Uuid> {
    let filter = ConversationFilter {
        search: Some(tag.to_string()),
        ..filter
    };
    ids(&tx.list_chat_conversations(&filter, 50).await.unwrap())
}

fn ids(page: &vantegrate_core_store::chat::Page<ChatConversation>) -> BTreeSet<Uuid> {
    page.items.iter().map(|c| c.id).collect()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn inbox_filters_by_assignee_unassigned_and_unread() {
    let (store, acme) = stores().await;
    let (u1, u2) = (
        user(&store, &acme, true).await,
        user(&store, &acme, true).await,
    );
    let t = tag();
    let mut all = Vec::new();
    for name in ["a", "b", "c"] {
        all.push(conversation(&store, &acme, &format!("{t}-{name}")).await);
    }
    let (a, b, c) = (all[0], all[1], all[2]);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.assign_chat_conversation(a, Some(u1), None, &actor(u1), at(1))
        .await
        .unwrap();
    tx.assign_chat_conversation(b, Some(u2), None, &actor(u1), at(1))
        .await
        .unwrap();
    for conv in [a, b] {
        tx.append_chat_message(conv, &message("hola", true, 10))
            .await
            .unwrap();
    }
    // `c` only has our reply: never unread.
    tx.append_chat_message(c, &message("hola", false, 10))
        .await
        .unwrap();
    tx.mark_chat_read(a, u1, at(10)).await.unwrap();
    let set = |v: &[Uuid]| v.iter().copied().collect::<BTreeSet<_>>();
    assert_eq!(rows(&mut tx, &t, Default::default()).await, set(&[a, b, c]));
    let f = |assigned_to, unassigned, unread_for| ConversationFilter {
        assigned_to,
        unassigned,
        unread_for,
        ..Default::default()
    };
    assert_eq!(rows(&mut tx, &t, f(Some(u1), false, None)).await, set(&[a]));
    assert_eq!(rows(&mut tx, &t, f(Some(u2), false, None)).await, set(&[b]));
    assert_eq!(rows(&mut tx, &t, f(None, true, None)).await, set(&[c]));
    assert_eq!(rows(&mut tx, &t, f(None, false, Some(u1))).await, set(&[b]));
    assert_eq!(
        rows(&mut tx, &t, f(None, false, Some(u2))).await,
        set(&[a, b])
    );
    assert_eq!(
        rows(&mut tx, &t, f(Some(u2), false, Some(u2))).await,
        set(&[b]),
        "filters combine"
    );
    assert_eq!(rows(&mut tx, &t, f(Some(u1), true, None)).await, set(&[]));
    // The per-row unread flag agrees with the filter.
    let flagged = tx.unread_chat_conversations(u2, &[a, b, c]).await.unwrap();
    assert_eq!(flagged.into_iter().collect::<BTreeSet<_>>(), set(&[a, b]));
    tx.commit().await.unwrap();
    drop_users(&store, &acme, &[u1, u2]).await;
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn view_counts_match_the_rows_of_the_inbox() {
    let (store, acme) = stores().await;
    let (u1, u2) = (
        user(&store, &acme, true).await,
        user(&store, &acme, true).await,
    );
    let t = tag();
    let mut conv = Vec::new();
    for name in ["mine", "theirs", "free", "hitl", "human"] {
        conv.push(conversation(&store, &acme, &format!("{t}-{name}")).await);
    }
    let [mine, theirs, free, hitl, human] = conv[..] else {
        unreachable!()
    };
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    // A closed conversation (no store function closes yet; INSERT may set any column) that is
    // assigned to u1, needs a human and has unread inbound: none of it may be counted.
    let closed = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, is_closed, \
            needs_human_intervention, assigned_user_id) VALUES ($1, $2, 'Web', $3, true, true, $4)",
    )
    .bind(closed)
    .bind(acme.id())
    .bind(format!("{t}-closed"))
    .bind(u1)
    .execute(&mut *tx)
    .await
    .unwrap();
    for (conv, owner) in [(mine, u1), (theirs, u2), (hitl, u1)] {
        tx.assign_chat_conversation(conv, Some(owner), None, &actor(owner), at(1))
            .await
            .unwrap();
    }
    for conv in [mine, theirs, free, closed] {
        tx.append_chat_message(conv, &message("hola", true, 10))
            .await
            .unwrap();
    }
    tx.set_chat_hitl(hitl, true, &actor(u1), at(20))
        .await
        .unwrap();
    tx.mark_chat_needs_human(human, None, at(20)).await.unwrap();
    tx.mark_chat_read(mine, u1, at(10)).await.unwrap();
    tx.commit().await.unwrap();

    // The counts and the rows are read in separate statements: retry when another test commits
    // a conversation in between (the two reads of the counts differ).
    for attempt in 0.. {
        let mut tx = store.begin_tenant(&acme).await.unwrap();
        let first = tx.chat_view_counts(u1).await.unwrap();
        let page = tx
            .list_chat_conversations(&ConversationFilter::default(), 100_000)
            .await
            .unwrap();
        let open: Vec<&ChatConversation> = page.items.iter().filter(|c| !c.is_closed).collect();
        let open_ids: Vec<Uuid> = open.iter().map(|c| c.id).collect();
        let unread_ids = tx.unread_chat_conversations(u1, &open_ids).await.unwrap();
        let by_filter = tx
            .list_chat_conversations(
                &ConversationFilter {
                    unread_for: Some(u1),
                    is_closed: Some(false),
                    ..Default::default()
                },
                100_000,
            )
            .await
            .unwrap();
        let second = tx.chat_view_counts(u1).await.unwrap();
        if first != second && attempt < 20 {
            continue;
        }
        assert_eq!(first, second, "the tenant kept changing");
        assert_eq!(first.open, open.len() as i64);
        assert_eq!(
            first.mine,
            open.iter()
                .filter(|c| c.assigned_user_id == Some(u1))
                .count() as i64
        );
        assert_eq!(
            first.unassigned,
            open.iter().filter(|c| c.assigned_user_id.is_none()).count() as i64
        );
        assert_eq!(
            first.needs_human,
            open.iter().filter(|c| c.needs_human_intervention).count() as i64
        );
        assert_eq!(
            first.with_agent,
            open.iter().filter(|c| !c.is_human_in_the_loop).count() as i64
        );
        assert_eq!(first.unread, unread_ids.len() as i64);
        assert_eq!(first.unread, by_filter.items.len() as i64);
        assert_eq!(
            first.mine, 2,
            "u1 has `mine` and `hitl` open (the closed one is not counted)"
        );
        break;
    }

    // Exact checks on the tagged rows: `mine` of a fresh user and the effect of each change.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let before = tx.chat_view_counts(u2).await.unwrap();
    assert_eq!(before.mine, 1, "u2 only has `theirs`");
    tx.assign_chat_conversation(free, Some(u2), None, &actor(u2), at(30))
        .await
        .unwrap();
    let after = tx.chat_view_counts(u2).await.unwrap();
    assert_eq!(after.mine, 2);
    tx.commit().await.unwrap();
    drop_users(&store, &acme, &[u1, u2]).await;
}
