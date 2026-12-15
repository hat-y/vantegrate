//! The conversation-diagnosis tables of migration 0055 (S27, S28): `ai_run_contexts`,
//! `ai_tool_calls` and `ai_message_feedback`. RLS is forced on each, tenant B never sees tenant
//! A's rows nor writes into them, the CHECKs refuse bad feedback, the feedback is one row per
//! (answer, person) that the store replaces and removes, and the rows leave with their thread
//! (ON DELETE CASCADE, the retention job relies on it). Tests that only prove a rule roll back.

use super::*;
use serde_json::json;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::vantios_conversations::{RunContextRow, ToolCallRow};

const TABLES: [&str; 3] = ["ai_run_contexts", "ai_tool_calls", "ai_message_feedback"];

async fn admin_user(tx: &mut TenantTx) -> Uuid {
    sqlx::query_scalar("SELECT id FROM users WHERE email = 'admin@example.test'")
        .fetch_one(&mut **tx)
        .await
        .expect("admin user")
}

/// A thread with a question, an answer, a run context, a tool call and a mark on the answer.
async fn conversation(tx: &mut TenantTx) -> (Uuid, Uuid, Uuid, Uuid) {
    let user = admin_user(tx).await;
    let thread = tx.insert_ai_thread(user).await.unwrap();
    tx.insert_ai_message(thread, "user", "hola", &json!([]))
        .await
        .unwrap();
    let answer = tx
        .insert_ai_message(thread, "assistant", "buenas", &json!([]))
        .await
        .unwrap();
    let run = Uuid::now_v7();
    tx.insert_ai_run_context(
        run,
        thread,
        &RunContextRow {
            run_id: run,
            app_label: Some("Arconte".into()),
            tab_label: Some("Facturas".into()),
            record_id: None,
            core_version: "1.4".into(),
            profile_version: Some(2),
        },
    )
    .await
    .unwrap();
    tx.insert_ai_tool_call(
        thread,
        &ToolCallRow {
            run_id: run,
            call_id: "tc_1".into(),
            tool: "nav.get_menu".into(),
            arguments: json!({"a": 1}),
            result: "ok".into(),
            result_truncated: false,
        },
    )
    .await
    .unwrap();
    tx.upsert_ai_feedback(
        thread,
        answer,
        user,
        "down",
        Some("wrong_data"),
        Some("mal"),
    )
    .await
    .unwrap();
    (thread, answer, run, user)
}

async fn count(tx: &mut TenantTx, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_diagnosis_tables_force_rls_with_a_tenant_policy() {
    let pool = pool(1).await;
    for table in TABLES {
        let (on, forced): (bool, bool) = sqlx::query_as(
            "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(on && forced, "{table}: RLS enabled and forced");
        let restrictive: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM pg_policies WHERE tablename = $1 \
             AND policyname = 'tenant_isolation' AND permissive = 'RESTRICTIVE'",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(restrictive, 1, "{table}: restrictive tenant policy");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn another_tenant_sees_none_of_the_rows_and_cannot_write_into_them() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (thread, answer, _run, user) = conversation(&mut tx).await;
    tx.commit().await.unwrap();

    let mut other = store.begin_tenant(&globex).await.unwrap();
    for table in TABLES {
        assert_eq!(
            count(&mut other, table).await,
            0,
            "{table}: invisible to globex"
        );
    }
    assert!(
        other
            .find_ai_feedback_target(answer, user)
            .await
            .unwrap()
            .is_none(),
        "globex cannot even find the answer"
    );
    assert!(
        other
            .ai_conversation_bundle(thread)
            .await
            .unwrap()
            .is_none()
    );
    // A row naming acme from a globex transaction is refused by the policy (SQLSTATE 42501).
    let refused = sqlx::query(
        "INSERT INTO ai_run_contexts (run_id, tenant_id, thread_id, core_version) \
         VALUES ($1, $2, $3, '1.4')",
    )
    .bind(Uuid::now_v7())
    .bind(acme.id())
    .bind(thread)
    .execute(&mut *other)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&refused).as_deref(), Some("42501"));
    drop(other);

    let mut own = store.begin_tenant(&acme).await.unwrap();
    assert!(count(&mut own, "ai_message_feedback").await >= 1);
    sqlx::query("DELETE FROM ai_threads WHERE id = $1")
        .bind(thread)
        .execute(&mut *own)
        .await
        .unwrap();
    own.commit().await.unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_store_replaces_one_mark_per_answer_and_person_and_removes_it() {
    let store = Store::connect(&url(), 1).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (thread, answer, _run, user) = conversation(&mut tx).await;

    // Same (answer, person): one row, replaced in place (a thumb up carries no reason).
    let up = tx
        .upsert_ai_feedback(thread, answer, user, "up", None, None)
        .await
        .unwrap();
    assert_eq!(
        (up.rating.as_str(), up.reason, up.comment),
        ("up", None, None)
    );
    let marks: i64 =
        sqlx::query_scalar("SELECT count(*) FROM ai_message_feedback WHERE message_id = $1")
            .bind(answer)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(marks, 1);
    let own = tx.list_ai_feedback_of(thread, user).await.unwrap();
    assert_eq!(own.len(), 1);
    assert_eq!(own[0].rating, "up");
    assert!(tx.delete_ai_feedback(answer, user).await.unwrap());
    assert!(
        !tx.delete_ai_feedback(answer, user).await.unwrap(),
        "nothing left to remove"
    );
    // Rolled back on drop.
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_feedback_checks_refuse_bad_values() {
    let store = Store::connect(&url(), 1).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    // A refused statement aborts its transaction, so each probe has its own (rolled back on drop).
    for (set, label) in [
        ("rating = 'meh'", "a rating that is neither up nor down"),
        ("rating = 'up'", "a reason kept on a thumb up"),
        ("reason = 'slow'", "a reason outside the fixed set"),
        ("comment = ''", "an empty comment"),
        (
            "comment = repeat('a', 501)",
            "a comment over 500 characters",
        ),
    ] {
        let mut tx = store.begin_tenant(&acme).await.unwrap();
        conversation(&mut tx).await;
        let refused = sqlx::query(&format!("UPDATE ai_message_feedback SET {set}"))
            .execute(&mut *tx)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&refused).as_deref(), Some("23514"), "{label}");
    }
    // 500 characters is fine.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    conversation(&mut tx).await;
    sqlx::query("UPDATE ai_message_feedback SET comment = repeat('a', 500)")
        .execute(&mut *tx)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn deleting_a_thread_removes_its_diagnosis_rows_and_a_tool_call_is_stored_once() {
    let store = Store::connect(&url(), 1).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let (thread, _answer, run, _user) = conversation(&mut tx).await;
    // The same (run, call) again keeps the first copy.
    tx.insert_ai_tool_call(
        thread,
        &ToolCallRow {
            run_id: run,
            call_id: "tc_1".into(),
            tool: "other.tool".into(),
            arguments: json!({}),
            result: "second".into(),
            result_truncated: true,
        },
    )
    .await
    .unwrap();
    let kept: (String, String) = sqlx::query_as(
        "SELECT tool, result FROM ai_tool_calls WHERE run_id = $1 AND call_id = 'tc_1'",
    )
    .bind(run)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(kept, ("nav.get_menu".to_string(), "ok".to_string()));
    sqlx::query("DELETE FROM ai_threads WHERE id = $1")
        .bind(thread)
        .execute(&mut *tx)
        .await
        .unwrap();
    for table in TABLES {
        let left: i64 = sqlx::query_scalar(&format!(
            "SELECT count(*) FROM {table} WHERE thread_id = $1"
        ))
        .bind(thread)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        assert_eq!(left, 0, "{table}: removed with the thread");
    }
    // Rolled back on drop.
}
