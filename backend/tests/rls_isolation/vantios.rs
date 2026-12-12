//! VantiOS threads (migration 0046): RLS is forced, a thread of tenant A is invisible to tenant B,
//! and replaying a run does not insert messages.

use super::*;
use vantegrate_core_store::vantios::oficio_prompt;

async fn user_id(tx: &mut vantegrate_core_store::TenantTx) -> Uuid {
    sqlx::query_scalar("SELECT id FROM users WHERE email = 'admin@example.test'")
        .fetch_one(&mut **tx)
        .await
        .expect("admin user")
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_thread_of_another_tenant_is_invisible_and_replay_does_not_write() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let user = user_id(&mut tx).await;
    let thread = tx.insert_ai_thread(user).await.unwrap();
    tx.insert_ai_message(thread, "user", "hola", &serde_json::json!([]))
        .await
        .unwrap();
    let run = Uuid::now_v7();
    tx.insert_ai_run_event(
        thread,
        run,
        1,
        "RUN_FINISHED",
        &serde_json::json!({"ok": true}),
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let mut other = store.begin_tenant(&globex).await.unwrap();
    assert!(
        other.find_ai_thread(thread, user).await.unwrap().is_none(),
        "tenant B does not see tenant A's thread"
    );
    assert!(other.list_ai_messages(thread).await.unwrap().is_empty());
    assert!(
        other
            .ai_run_events_after(thread, run, 0)
            .await
            .unwrap()
            .is_empty()
    );

    let mut own = store.begin_tenant(&acme).await.unwrap();
    let before = own.list_ai_messages(thread).await.unwrap().len();
    let replayed = own.ai_run_events_after(thread, run, 0).await.unwrap();
    assert_eq!(replayed.len(), 1);
    assert_eq!(own.list_ai_messages(thread).await.unwrap().len(), before);
    let later = own.ai_run_events_after(thread, run, 1).await.unwrap();
    assert!(later.is_empty(), "Last-Event-ID skips events already seen");
    sqlx::query("UPDATE ai_threads SET deleted_at = clock_timestamp() WHERE id = $1")
        .bind(thread)
        .execute(&mut *own)
        .await
        .unwrap();
    own.commit().await.unwrap();
    assert!(oficio_prompt(&vantegrate_core_store::vantios::Oficio::default()).is_empty());
}
