//! The month queries read the month through an index, not the whole table (AGENTS.md lesson 11:
//! the property, never an index name, on a realistic spread that is never committed).

use sqlx::Row;
use vantegrate_core_store::channel_figures::{
    CHANNEL_LAST_SQL, CHANNEL_MESSAGES_SQL, CHANNEL_MONTH_SQL,
};
use vantegrate_core_store::chat_month::{
    CHAT_ACTIVITY_SQL, CHAT_CLOSING_SQL, CHAT_FIRST_RESPONSE_SQL,
};
use vantegrate_core_store::vantios_conversations::{AI_ACTIVITY_SQL, AI_CONVERSATION_SPEND_SQL};

use super::*;

/// 4000 chats and conversations spread over twenty months.
const FIXTURE: &[&str] = &[
    "INSERT INTO console_conversations (id, tenant_id, channel, session_key, is_closed, closed_at) \
     SELECT gen_random_uuid(), $1, 'Web', 'plan-' || n, true, now() - make_interval(days => n % 600) \
     FROM generate_series(1, 4000) n",
    "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, sent_date, source) \
     SELECT gen_random_uuid(), tenant_id, id, 'x', k % 2 = 1, \
            closed_at - make_interval(mins => 10 - k), \
            CASE WHEN k % 2 = 1 THEN 'channel' ELSE 'bot' END \
     FROM console_conversations, generate_series(1, 6) k WHERE tenant_id = $1",
    "INSERT INTO ai_threads (id, tenant_id, user_id, title) \
     SELECT gen_random_uuid(), $1, (SELECT id FROM users WHERE tenant_id = $1 LIMIT 1), 'plan-' || n \
     FROM generate_series(1, 4000) n",
    "INSERT INTO ai_messages (id, tenant_id, thread_id, role, content, created_at) \
     SELECT gen_random_uuid(), tenant_id, id, CASE WHEN k % 2 = 1 THEN 'user' ELSE 'assistant' END, 'x', \
            now() - make_interval(days => substr(title, 6)::int % 600) \
     FROM ai_threads, generate_series(1, 4) k WHERE tenant_id = $1",
    "INSERT INTO ai_run_events (id, tenant_id, thread_id, run_id, seq, event, payload) \
     SELECT gen_random_uuid(), tenant_id, id, id, 1, 'RUN_FINISHED', '{}' \
     FROM ai_threads WHERE tenant_id = $1",
    "INSERT INTO ai_usage_ledger (id, tenant_id, run_id, source, model, cost_micro_usd, created_at) \
     SELECT gen_random_uuid(), tenant_id, id, 'chat_web', 'm', 1, \
            now() - make_interval(days => substr(title, 6)::int % 600) \
     FROM ai_threads WHERE tenant_id = $1",
];

#[tokio::test]
#[ignore]
async fn the_month_queries_never_read_a_whole_table() {
    let t = Tenant::new(&["sellium-chat", "vantios"]).await;
    t.user(&[]).await;
    let mut tx = t.pool.begin().await.unwrap();
    for statement in FIXTURE {
        sqlx::query(statement)
            .bind(t.id)
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    for table in [
        "console_conversations",
        "console_messages",
        "console_events",
        "ai_threads",
        "ai_messages",
        "ai_run_events",
        "ai_usage_ledger",
    ] {
        sqlx::query(&format!("ANALYZE {table}"))
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    // Each query, and the month bound that must reach an index condition.
    for (name, sql, takes_zone, bound) in [
        ("activity", CHAT_ACTIVITY_SQL, true, "sent_date >="),
        (
            "first response",
            CHAT_FIRST_RESPONSE_SQL,
            false,
            "sent_date >=",
        ),
        ("closing", CHAT_CLOSING_SQL, false, "closed_at >="),
        (
            "conversations by day",
            AI_ACTIVITY_SQL,
            true,
            "created_at >=",
        ),
        (
            "conversation spend",
            AI_CONVERSATION_SPEND_SQL,
            false,
            "created_at >=",
        ),
    ] {
        let explain = format!("EXPLAIN {sql}");
        let mut query = sqlx::query(&explain).bind(t.id).bind(start()).bind(end());
        if takes_zone {
            query = query.bind("America/Argentina/Buenos_Aires");
        }
        let plan: String = query
            .fetch_all(&mut *tx)
            .await
            .unwrap()
            .iter()
            .map(|r| r.get::<String, _>(0))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            plan.lines()
                .any(|line| line.contains("Index Cond") && line.contains(bound)),
            "{name} does not look the month up in an index:\n{plan}"
        );
        // The tables that grow with every message are never read whole.
        for table in [
            "console_messages",
            "ai_messages",
            "ai_run_events",
            "ai_usage_ledger",
        ] {
            assert!(
                !plan.contains(&format!("Seq Scan on {table}")),
                "{name} reads all of {table}:\n{plan}"
            );
        }
    }
    tx.rollback().await.unwrap();
}

/// Twenty numbers and 4000 chats over twenty months; a tenth of the messages has no line of its
/// own, as those stored before lines were recorded.
const CHANNEL_FIXTURE: &[&str] = &[
    "INSERT INTO channel_lines (id, tenant_id, channel, provider, external_line_id, display_name) \
     SELECT gen_random_uuid(), $1, 'Whatsapp', 'meta_cloud', 'plan-' || $1 || '-' || n, 'Plan' \
     FROM generate_series(1, 20) n",
    "INSERT INTO console_conversations (id, tenant_id, channel, session_key, channel_line_id, \
            last_message_date) \
     SELECT gen_random_uuid(), $1, 'Whatsapp', 'plan-' || n, l.id, \
            now() - make_interval(days => n % 600) \
     FROM generate_series(1, 4000) n \
     JOIN (SELECT id, row_number() OVER (ORDER BY id) AS at FROM channel_lines WHERE tenant_id = $1) l \
       ON l.at = n % 20 + 1",
    "INSERT INTO console_messages (id, tenant_id, conversation_id, text, is_inbound, sent_date, \
            source, channel_line_id) \
     SELECT gen_random_uuid(), tenant_id, id, 'x', k % 2 = 1, \
            last_message_date - make_interval(mins => 10 - k), \
            CASE WHEN k % 2 = 1 THEN 'channel' ELSE 'bot' END, \
            CASE WHEN k % 2 = 1 AND substr(session_key, 6)::int % 10 <> 0 THEN channel_line_id END \
     FROM console_conversations, generate_series(1, 6) k WHERE tenant_id = $1",
];

#[tokio::test]
#[ignore]
async fn the_channel_figures_and_messages_never_read_all_the_messages() {
    let t = Tenant::new(&["sellium-chat"]).await;
    let mut tx = t.pool.begin().await.unwrap();
    for statement in CHANNEL_FIXTURE {
        sqlx::query(statement)
            .bind(t.id)
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    for table in ["channel_lines", "console_conversations", "console_messages"] {
        sqlx::query(&format!("ANALYZE {table}"))
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    let line: Uuid =
        sqlx::query_scalar("SELECT id FROM channel_lines WHERE tenant_id = $1 LIMIT 1")
            .bind(t.id)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    let month = format!("EXPLAIN {CHANNEL_MONTH_SQL}");
    let last = format!("EXPLAIN {CHANNEL_LAST_SQL}");
    let messages = format!("EXPLAIN {CHANNEL_MESSAGES_SQL}");
    for (name, query, bound) in [
        (
            "month",
            sqlx::query(&month).bind(t.id).bind(start()).bind(end()),
            "sent_date >=",
        ),
        ("last", sqlx::query(&last).bind(t.id), "channel_line_id ="),
        (
            "messages",
            sqlx::query(&messages)
                .bind(t.id)
                .bind(line)
                .bind(20_i64)
                .bind(false),
            "channel_line_id =",
        ),
    ] {
        let plan: String = query
            .fetch_all(&mut *tx)
            .await
            .unwrap()
            .iter()
            .map(|r| r.get::<String, _>(0))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            plan.lines()
                .any(|l| l.contains("Index Cond") && l.contains(bound)),
            "{name} does not look up through an index:\n{plan}"
        );
        assert!(
            !plan.contains("Seq Scan on console_messages"),
            "{name} reads all the messages:\n{plan}"
        );
    }
    tx.rollback().await.unwrap();
}
