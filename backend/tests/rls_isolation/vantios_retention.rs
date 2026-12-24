//! VantiOS retention (S16, migration 0052) and the owner's conversation management (S17) at the
//! store, as the app role. Thresholds use a fixed instant in 2020 so the pass can only match rows
//! these tests aged themselves (other tests' threads carry real, later timestamps). Tests that
//! only prove a threshold roll back; the ones that need two transactions commit rows dated in
//! 2019 and purge them before they end.

use super::*;
use chrono::{DateTime, Duration, TimeZone, Utc};
use serde_json::json;
use vantegrate_core_store::jobs::NewJob;
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::vantios::{AiSettings, AiUsageEntry, RETENTION_BATCH, RetentionReport};
use vantegrate_core_store::{TenantContext, TenantTx};

fn now() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2020, 1, 1, 12, 0, 0).unwrap()
}

async fn user(tx: &mut TenantTx, email: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM users WHERE email = $1")
        .bind(email)
        .fetch_one(&mut **tx)
        .await
        .expect("fixture user")
}

/// A thread whose last activity was `idle` before [`now`].
async fn thread_idle(tx: &mut TenantTx, owner: Uuid, idle: Duration) -> Uuid {
    let id = tx.insert_ai_thread(owner).await.unwrap();
    sqlx::query("UPDATE ai_threads SET updated_at = $2, title = 'hilo' WHERE id = $1")
        .bind(id)
        .bind(now() - idle)
        .execute(&mut **tx)
        .await
        .unwrap();
    id
}

/// Marks `id` as deleted by its owner `ago` before [`now`].
async fn mark_deleted(tx: &mut TenantTx, id: Uuid, ago: Duration) {
    sqlx::query("UPDATE ai_threads SET deleted_at = $2 WHERE id = $1")
        .bind(id)
        .bind(now() - ago)
        .execute(&mut **tx)
        .await
        .unwrap();
}

async fn exists(tx: &mut TenantTx, id: Uuid) -> bool {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM ai_threads WHERE id = $1)")
        .bind(id)
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

async fn count_of(tx: &mut TenantTx, table: &str, thread: Uuid) -> i64 {
    sqlx::query_scalar(&format!(
        "SELECT count(*) FROM {table} WHERE thread_id = $1"
    ))
    .bind(thread)
    .fetch_one(&mut **tx)
    .await
    .unwrap()
}

async fn add_children(tx: &mut TenantTx, thread: Uuid, owner: Uuid) {
    tx.insert_ai_message(thread, "user", "hola", &json!([]))
        .await
        .unwrap();
    tx.insert_ai_run_event(thread, Uuid::now_v7(), 1, "RUN_FINISHED", &json!({}))
        .await
        .unwrap();
    tx.insert_ai_pending_action(
        thread,
        owner,
        "records.update",
        &json!({}),
        "Editar",
        "",
        Utc::now() + Duration::hours(1),
    )
    .await
    .unwrap()
    .unwrap();
}

/// One pass for `tenant`, waiting while another test's pass holds the tenant's advisory lock
/// (those tests share this database and run in parallel).
async fn run_pass(store: &Store, tenant: &TenantContext) -> RetentionReport {
    for _ in 0..100 {
        if let Some(report) = store.run_ai_retention(tenant, now()).await.unwrap() {
            return report;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    panic!("the retention lock of {} was never released", tenant.slug());
}

/// Whether the thread still exists, read in its own transaction (what other sessions see).
async fn exists_in(store: &Store, tenant: &TenantContext, id: Uuid) -> bool {
    let mut tx = store.begin_tenant(tenant).await.unwrap();
    exists(&mut tx, id).await
}

async fn tenants(store: &Store) -> (TenantContext, TenantContext) {
    (
        store.find_active_tenant("acme").await.unwrap().unwrap(),
        store.find_active_tenant("globex").await.unwrap().unwrap(),
    )
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn each_child_table_has_exactly_one_thread_foreign_key_and_it_cascades() {
    let _settings = crate::VANTIOS_SETTINGS.lock().await;
    let store = Store::connect(&url(), 2).await.unwrap();
    let (acme, _) = tenants(&store).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    for table in ["ai_messages", "ai_run_events", "ai_pending_actions"] {
        let actions: Vec<String> = sqlx::query_scalar(
            "SELECT confdeltype::text FROM pg_constraint \
             WHERE conrelid = $1::regclass AND confrelid = 'ai_threads'::regclass \
               AND contype = 'f'",
        )
        .bind(table)
        .fetch_all(&mut *tx)
        .await
        .unwrap();
        assert_eq!(
            actions,
            ["c"],
            "{table}: one FK to ai_threads, ON DELETE CASCADE"
        );
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_soft_deleted_thread_is_purged_only_after_more_than_24_hours() {
    let _settings = crate::VANTIOS_SETTINGS.lock().await;
    let store = Store::connect(&url(), 2).await.unwrap();
    let (acme, _) = tenants(&store).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let admin = user(&mut tx, "admin@example.test").await;
    let on_the_edge = thread_idle(&mut tx, admin, Duration::minutes(1)).await;
    let past_it = thread_idle(&mut tx, admin, Duration::minutes(1)).await;
    mark_deleted(&mut tx, on_the_edge, Duration::hours(24)).await;
    mark_deleted(&mut tx, past_it, Duration::hours(24) + Duration::seconds(1)).await;
    tx.purge_ai_threads(now(), 90, RETENTION_BATCH)
        .await
        .unwrap();
    assert!(exists(&mut tx, on_the_edge).await, "exactly 24 h is kept");
    assert!(!exists(&mut tx, past_it).await, "24 h + 1 s is purged");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_purge_deletes_expired_and_graced_threads_with_their_children_and_keeps_cost_and_audit()
{
    let _settings = crate::VANTIOS_SETTINGS.lock().await;
    let store = Store::connect(&url(), 2).await.unwrap();
    let (acme, _) = tenants(&store).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let admin = user(&mut tx, "admin@example.test").await;

    let expired = thread_idle(&mut tx, admin, Duration::days(91)).await;
    let on_the_edge = thread_idle(&mut tx, admin, Duration::days(90)).await;
    let fresh = thread_idle(&mut tx, admin, Duration::days(89)).await;
    let gone = thread_idle(&mut tx, admin, Duration::minutes(1)).await;
    let graced = thread_idle(&mut tx, admin, Duration::minutes(1)).await;
    for t in [expired, on_the_edge, fresh, gone, graced] {
        add_children(&mut tx, t, admin).await;
    }
    mark_deleted(&mut tx, gone, Duration::hours(25)).await;
    mark_deleted(&mut tx, graced, Duration::hours(23)).await;
    let ledger_row = tx
        .insert_ai_usage(&AiUsageEntry {
            user_id: Some(admin),
            run_id: Some(Uuid::now_v7()),
            app: "vantios".into(),
            cost_known: true,
            source: "chat_web".into(),
            model: "google/gemini-2.5-flash".into(),
            tokens_in: 1,
            tokens_cached: 0,
            tokens_out: 1,
            cost_micro_usd: 7,
        })
        .await
        .unwrap();
    let audit_key = format!("retention-test-{}", Uuid::now_v7());
    tx.insert_setup_audit(&SetupAuditEntry {
        actor: admin,
        action: "update",
        section: "vantios",
        target_type: "settings",
        target_key: &audit_key,
        before: None,
        after: None,
    })
    .await
    .unwrap();
    // Other tests commit rows in this tenant: assert only about the rows this test made.
    tx.purge_ai_threads(now(), 90, RETENTION_BATCH)
        .await
        .unwrap();
    for (t, kept) in [
        (expired, false),
        (gone, false),
        (on_the_edge, true),
        (fresh, true),
        (graced, true),
    ] {
        assert_eq!(exists(&mut tx, t).await, kept, "thread {t}");
        let children = i64::from(kept);
        for table in ["ai_messages", "ai_run_events", "ai_pending_actions"] {
            assert_eq!(
                count_of(&mut tx, table, t).await,
                children,
                "{table} of {t}"
            );
        }
    }
    let ledger_kept: i64 = sqlx::query_scalar("SELECT count(*) FROM ai_usage_ledger WHERE id = $1")
        .bind(ledger_row)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(ledger_kept, 1, "the cost history stays");
    let audit_kept: i64 =
        sqlx::query_scalar("SELECT count(*) FROM setup_audit_trail WHERE target_key = $1")
            .bind(&audit_key)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert_eq!(audit_kept, 1, "the audit trail stays");
    // A second pass changes nothing about these rows: idempotent.
    tx.purge_ai_threads(now(), 90, RETENTION_BATCH)
        .await
        .unwrap();
    for (t, kept) in [
        (expired, false),
        (gone, false),
        (fresh, true),
        (graced, true),
    ] {
        assert_eq!(
            exists(&mut tx, t).await,
            kept,
            "thread {t} after a second pass"
        );
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_purge_is_bounded_by_the_batch_size() {
    let _settings = crate::VANTIOS_SETTINGS.lock().await;
    let store = Store::connect(&url(), 2).await.unwrap();
    let (acme, _) = tenants(&store).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let admin = user(&mut tx, "admin@example.test").await;
    let ids = [
        thread_idle(&mut tx, admin, Duration::days(400)).await,
        thread_idle(&mut tx, admin, Duration::days(401)).await,
        thread_idle(&mut tx, admin, Duration::days(402)).await,
    ];
    // Other tests may have expired threads too (this tenant is shared), so the pass is bounded
    // by the batch size whatever else is there: at most 2, and exactly 2 as three are due.
    assert_eq!(tx.purge_ai_threads(now(), 90, 2).await.unwrap(), 2);
    tx.purge_ai_threads(now(), 90, RETENTION_BATCH)
        .await
        .unwrap();
    for id in ids {
        assert!(
            !exists(&mut tx, id).await,
            "later passes finish the backlog"
        );
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_can_delete_threads_and_nothing_else_of_vantios_or_the_audit() {
    let _settings = crate::VANTIOS_SETTINGS.lock().await;
    let store = Store::connect(&url(), 2).await.unwrap();
    let (acme, _) = tenants(&store).await;
    for table in [
        "ai_messages",
        "ai_run_events",
        "ai_pending_actions",
        "ai_usage_ledger",
        "setup_audit_trail",
        "ai_tenant_settings",
    ] {
        let mut tx = store.begin_tenant(&acme).await.unwrap();
        let err = sqlx::query(&format!("DELETE FROM {table}"))
            .execute(&mut *tx)
            .await
            .expect_err(table);
        assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{table}: {err}");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn each_tenant_is_purged_by_its_own_retention_days_and_never_touches_the_other() {
    let _settings = crate::VANTIOS_SETTINGS.lock().await;
    let store = Store::connect(&url(), 4).await.unwrap();
    let (acme, globex) = tenants(&store).await;
    let mut ids = Vec::new();
    // acme keeps 365 days, globex 30. A thread idle 100 days would go under the default (90) and
    // under globex's setting; one idle 45 days goes only under globex's. Each tenant has both.
    for (tenant, days) in [(&acme, 365), (&globex, 30)] {
        let mut tx = store.begin_tenant(tenant).await.unwrap();
        let owner = user(&mut tx, "admin@example.test").await;
        tx.upsert_ai_settings(
            &AiSettings {
                retention_days: days,
                ..AiSettings::default()
            },
            None,
        )
        .await
        .unwrap();
        let long = thread_idle(&mut tx, owner, Duration::days(100)).await;
        let mid = thread_idle(&mut tx, owner, Duration::days(45)).await;
        ids.push((long, mid));
        tx.commit().await.unwrap();
    }
    let ((acme_long, acme_mid), (globex_long, globex_mid)) = (ids[0], ids[1]);
    let acme_report = run_pass(&store, &acme).await;
    assert!(
        exists_in(&store, &acme, acme_long).await,
        "100 days is inside acme's 365"
    );
    assert!(exists_in(&store, &acme, acme_mid).await);
    assert!(
        exists_in(&store, &globex, globex_long).await
            && exists_in(&store, &globex, globex_mid).await,
        "acme's pass never reaches globex's expired threads"
    );
    let globex_report = run_pass(&store, &globex).await;
    assert!(!exists_in(&store, &globex, globex_long).await);
    assert!(
        !exists_in(&store, &globex, globex_mid).await,
        "45 days is over globex's 30"
    );
    assert!(
        exists_in(&store, &acme, acme_long).await,
        "globex's pass never reaches acme"
    );
    // Each report names the window of its own tenant (settings this test wrote).
    assert_eq!(
        (acme_report.retention_days, globex_report.retention_days),
        (365, 30)
    );
    // Clean up: acme's own threads go with a short window, and the defaults come back.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    tx.upsert_ai_settings(
        &AiSettings {
            retention_days: 30,
            ..AiSettings::default()
        },
        None,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    run_pass(&store, &acme).await;
    assert!(!exists_in(&store, &acme, acme_long).await);
    assert!(!exists_in(&store, &acme, acme_mid).await);
    for tenant in [&acme, &globex] {
        let mut tx = store.begin_tenant(tenant).await.unwrap();
        tx.upsert_ai_settings(&AiSettings::default(), None)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_pass_skips_when_another_holds_the_lock_and_two_concurrent_passes_delete_once() {
    let _settings = crate::VANTIOS_SETTINGS.lock().await;
    let store = Store::connect(&url(), 6).await.unwrap();
    let (_, globex) = tenants(&store).await;
    let mut tx = store.begin_tenant(&globex).await.unwrap();
    let owner = user(&mut tx, "admin@example.test").await;
    let mut ids = Vec::new();
    for days in [400, 401, 402] {
        ids.push(thread_idle(&mut tx, owner, Duration::days(days)).await);
    }
    tx.commit().await.unwrap();

    // Another instance is in the middle of its pass: this one does nothing. (Another test's pass
    // may hold the lock for a moment, so take it with a retry.)
    let mut holder = loop {
        let mut h = store.begin_tenant(&globex).await.unwrap();
        if h.try_lock_ai_retention().await.unwrap() {
            break h;
        }
        drop(h);
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    };
    assert!(
        store
            .run_ai_retention(&globex, now())
            .await
            .unwrap()
            .is_none()
    );
    for id in &ids {
        assert!(
            exists(&mut holder, *id).await,
            "a skipped pass deletes nothing"
        );
    }
    drop(holder);

    // Two passes at once: neither fails, and afterwards every thread is gone (each deleted once:
    // a second DELETE of a gone row is a no-op, and the lock keeps the passes apart).
    let (a, b) = tokio::join!(
        store.run_ai_retention(&globex, now()),
        store.run_ai_retention(&globex, now())
    );
    a.unwrap();
    b.unwrap();
    run_pass(&store, &globex).await;
    for id in ids {
        assert!(
            !exists_in(&store, &globex, id).await,
            "thread {id} was purged"
        );
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_daily_job_is_enqueued_once_even_when_two_instances_schedule_together() {
    let _settings = crate::VANTIOS_SETTINGS.lock().await;
    let store = Store::connect(&url(), 6).await.unwrap();
    let (acme, _) = tenants(&store).await;
    let queue = format!("test-once-{}", &Uuid::now_v7().simple().to_string()[12..]);
    let schedule = || async {
        let mut tx = store.begin_tenant(&acme).await.unwrap();
        let job = tx
            .enqueue_job_unless_recent(
                &NewJob {
                    queue: &queue,
                    payload: json!({}),
                    delay: std::time::Duration::ZERO,
                    max_attempts: 3,
                },
                std::time::Duration::from_secs(20 * 3600),
            )
            .await
            .unwrap();
        tx.commit().await.unwrap();
        job.is_some()
    };
    let (a, b) = tokio::join!(schedule(), schedule());
    assert_eq!(
        u8::from(a) + u8::from(b),
        1,
        "exactly one instance enqueues"
    );
    assert!(
        !schedule().await,
        "a job pending, running or recent blocks the next one"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn rename_and_delete_are_the_owners_and_a_deleted_thread_disappears_everywhere() {
    let _settings = crate::VANTIOS_SETTINGS.lock().await;
    let store = Store::connect(&url(), 2).await.unwrap();
    let (acme, _) = tenants(&store).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let admin = user(&mut tx, "admin@example.test").await;
    let agent = user(&mut tx, "agent@example.test").await;
    let thread = thread_idle(&mut tx, admin, Duration::days(1)).await;
    let before = tx.find_ai_thread(thread, admin).await.unwrap().unwrap();

    assert!(
        tx.rename_ai_thread(thread, agent, "ajeno")
            .await
            .unwrap()
            .is_none()
    );
    assert!(!tx.soft_delete_ai_thread(thread, agent).await.unwrap());
    let renamed = tx
        .rename_ai_thread(thread, admin, "Nuevo nombre")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(renamed.title.as_deref(), Some("Nuevo nombre"));
    assert_eq!(
        renamed.updated_at, before.updated_at,
        "renaming is not activity"
    );

    let action = tx
        .insert_ai_pending_action(
            thread,
            admin,
            "records.update",
            &json!({}),
            "Editar",
            "",
            Utc::now() + Duration::hours(1),
        )
        .await
        .unwrap()
        .unwrap();
    assert!(
        tx.list_open_ai_pending_actions(admin)
            .await
            .unwrap()
            .iter()
            .any(|a| a.id == action),
        "the live thread's action is listed"
    );
    assert!(tx.soft_delete_ai_thread(thread, admin).await.unwrap());
    assert!(
        !tx.soft_delete_ai_thread(thread, admin).await.unwrap(),
        "already deleted"
    );
    assert!(
        tx.rename_ai_thread(thread, admin, "otra vez")
            .await
            .unwrap()
            .is_none()
    );
    assert!(tx.find_ai_thread(thread, admin).await.unwrap().is_none());
    assert!(tx.list_ai_messages(thread).await.unwrap().is_empty());
    assert!(
        tx.list_ai_threads(admin, None, 50)
            .await
            .unwrap()
            .iter()
            .all(|t| t.id != thread)
    );
    assert!(
        tx.list_open_ai_pending_actions(admin)
            .await
            .unwrap()
            .iter()
            .all(|a| a.id != action)
    );
    assert_eq!(
        tx.decide_ai_pending_action(action, admin, true)
            .await
            .unwrap(),
        0,
        "the action of a deleted thread can no longer be confirmed"
    );
    assert_eq!(
        tx.decide_ai_pending_action(action, admin, false)
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn deleting_the_whole_history_touches_only_the_callers_threads() {
    let _settings = crate::VANTIOS_SETTINGS.lock().await;
    let store = Store::connect(&url(), 2).await.unwrap();
    let (acme, _) = tenants(&store).await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let admin = user(&mut tx, "admin@example.test").await;
    let agent = user(&mut tx, "agent@example.test").await;
    let mine = [
        thread_idle(&mut tx, admin, Duration::days(1)).await,
        thread_idle(&mut tx, admin, Duration::days(2)).await,
    ];
    let theirs = thread_idle(&mut tx, agent, Duration::days(1)).await;
    let deleted = tx.soft_delete_ai_threads_of(admin).await.unwrap();
    assert!(
        deleted >= 2,
        "at least the two this test made (others may exist)"
    );
    for t in mine {
        assert!(tx.find_ai_thread(t, admin).await.unwrap().is_none());
    }
    assert!(tx.find_ai_thread(theirs, agent).await.unwrap().is_some());
}
