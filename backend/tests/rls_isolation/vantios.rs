//! VantiOS tables (migration 0046): RLS is forced on every one, tenant B never sees tenant A's
//! rows, and the store enforces the per-user, one-decision, versioning and CHECK rules.
//! Tests that only prove a rule roll back (drop the transaction); the few that prove
//! cross-tenant invisibility commit one row in `acme` and read it from `globex`.

use super::*;
use chrono::{Duration, Utc};
use serde_json::json;
use vantegrate_core_store::StoreError;
use vantegrate_core_store::vantios::{AiProfileContent, AiSettings, AiUsageEntry};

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
}

async fn user_by_email(tx: &mut vantegrate_core_store::TenantTx, email: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM users WHERE email = $1")
        .bind(email)
        .fetch_one(&mut **tx)
        .await
        .expect("fixture user")
}

async fn count(tx: &mut vantegrate_core_store::TenantTx, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

fn code<T: std::fmt::Debug>(r: Result<T, StoreError>) -> String {
    match r {
        Err(StoreError::Db(e)) => sqlstate(&e).unwrap_or_default(),
        other => panic!("expected a database error, got {other:?}"),
    }
}

fn profile(about: &str) -> AiProfileContent {
    AiProfileContent {
        about: about.into(),
        glossary: "OC = orden de compra".into(),
        business_rules: "Desvío máximo 5 %".into(),
        tone: "directo".into(),
        tone_note: "Frases cortas".into(),
        app_addenda: json!({"arconte": "Mostrá el período"}),
        note: "primera".into(),
    }
}

fn usage(user: Option<Uuid>, micro: i64) -> AiUsageEntry {
    AiUsageEntry {
        user_id: user,
        run_id: Some(Uuid::now_v7()),
        source: "chat_web".into(),
        model: "google/gemini-2.5-flash".into(),
        tokens_in: 1200,
        tokens_cached: 800,
        tokens_out: 150,
        cost_micro_usd: micro,
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn every_vantios_table_forces_rls_with_a_tenant_policy() {
    let pool = pool(1).await;
    for table in [
        "ai_threads",
        "ai_messages",
        "ai_run_events",
        "ai_tenant_settings",
        "ai_tenant_profiles",
        "ai_pending_actions",
        "ai_usage_ledger",
    ] {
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
    let oficio: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM information_schema.columns \
         WHERE table_name = 'tenant_settings' AND column_name LIKE 'oficio%'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(oficio, 0, "tenant_settings.oficio_* is gone");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_thread_keeps_its_app_and_bumps_updated_at_and_messages_carry_the_tool_trace() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let user = user_id(&mut tx).await;
    let thread = tx.insert_ai_thread(user).await.unwrap();
    assert_eq!(thread.get_version_num(), 7);
    let fresh = tx.find_ai_thread(thread, user).await.unwrap().unwrap();
    assert_eq!(fresh.app_slug, None);
    tx.touch_ai_thread(thread, "Hola", Some("arconte"))
        .await
        .unwrap();
    tx.touch_ai_thread(thread, "Otro", Some("sellium"))
        .await
        .unwrap();
    let touched = tx.find_ai_thread(thread, user).await.unwrap().unwrap();
    assert_eq!(touched.app_slug.as_deref(), Some("arconte"));
    assert_eq!(touched.title.as_deref(), Some("Hola"));
    assert!(touched.updated_at > fresh.updated_at);
    let trace = json!([{"callId": "tc_01", "tool": "nav.get_menu"}]);
    tx.insert_ai_message(thread, "assistant", "listo", &trace)
        .await
        .unwrap();
    let messages = tx.list_ai_messages(thread).await.unwrap();
    assert_eq!(messages[0].tool_trace, trace);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn settings_default_without_a_row_are_isolated_and_the_checks_refuse_bad_values() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();

    let mut tx = store.begin_tenant(&globex).await.unwrap();
    assert_eq!(count(&mut tx, "ai_tenant_settings").await, 0);
    assert_eq!(tx.ai_settings().await.unwrap(), AiSettings::default());
    drop(tx);

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let admin = user_id(&mut tx).await;
    let custom = AiSettings {
        monthly_budget_cents: 12_345,
        retention_days: 180,
        cap_policy: "pause".into(),
        assistant_name: "Vanti".into(),
        ..AiSettings::default()
    };
    tx.upsert_ai_settings(&custom, Some(admin)).await.unwrap();
    assert_eq!(tx.ai_settings().await.unwrap(), custom);
    let again = AiSettings {
        monthly_budget_cents: 0,
        ..custom.clone()
    };
    tx.upsert_ai_settings(&again, Some(admin)).await.unwrap();
    assert_eq!(
        count(&mut tx, "ai_tenant_settings").await,
        1,
        "one row per tenant"
    );
    assert_eq!(tx.ai_settings().await.unwrap(), again);
    tx.commit().await.unwrap();

    let mut other = store.begin_tenant(&globex).await.unwrap();
    assert_eq!(count(&mut other, "ai_tenant_settings").await, 0);
    assert_eq!(other.ai_settings().await.unwrap(), AiSettings::default());
    drop(other);

    let bad = [
        AiSettings {
            monthly_budget_cents: -1,
            ..AiSettings::default()
        },
        AiSettings {
            retention_days: 45,
            ..AiSettings::default()
        },
        AiSettings {
            alert_threshold_pct: 0,
            ..AiSettings::default()
        },
        AiSettings {
            alert_threshold_pct: 101,
            ..AiSettings::default()
        },
        AiSettings {
            cap_policy: "ignore".into(),
            ..AiSettings::default()
        },
    ];
    for settings in bad {
        let mut tx = store.begin_tenant(&globex).await.unwrap();
        assert_eq!(
            code(tx.upsert_ai_settings(&settings, None).await),
            "23514",
            "{settings:?}"
        );
    }
    let mut tx = store.begin_tenant(&globex).await.unwrap();
    assert_eq!(
        count(&mut tx, "ai_tenant_settings").await,
        0,
        "nothing stored"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn profile_versions_publish_atomically_and_published_rows_are_immutable() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let admin = user_id(&mut tx).await;
    assert!(tx.published_ai_profile().await.unwrap().is_none());
    let v1 = tx
        .insert_ai_profile_draft(&profile("Primera"), Some(admin))
        .await
        .unwrap();
    assert_eq!((v1.version, v1.status.as_str()), (1, "draft"));
    assert_eq!(v1.id.get_version_num(), 7);
    assert_eq!(v1.created_by, Some(admin));
    assert!(v1.published_at.is_none());
    tx.commit().await.unwrap();

    // A second draft is refused while one exists.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let second = tx.insert_ai_profile_draft(&profile("Otra"), None).await;
    assert!(matches!(second, Err(ref e) if e.is_unique_violation()));
    drop(tx);

    // The draft is editable; publishing is one transition.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert_eq!(
        tx.update_ai_profile_draft(&profile("Primera v2"))
            .await
            .unwrap(),
        1
    );
    assert_eq!(tx.publish_ai_profile_draft().await.unwrap(), Some(1));
    assert!(tx.draft_ai_profile().await.unwrap().is_none());
    let published = tx.published_ai_profile().await.unwrap().unwrap();
    assert_eq!(published.content.about, "Primera v2");
    assert!(published.published_at.is_some());
    assert_eq!(
        tx.update_ai_profile_draft(&profile("x")).await.unwrap(),
        0,
        "no draft left"
    );
    assert_eq!(
        tx.publish_ai_profile_draft().await.unwrap(),
        None,
        "nothing to publish"
    );
    tx.commit().await.unwrap();

    // Publishing v2 archives v1 in the same transaction: exactly one published.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let v2 = tx
        .insert_ai_profile_draft(&profile("Segunda"), None)
        .await
        .unwrap();
    assert_eq!(v2.version, 2);
    assert_eq!(tx.publish_ai_profile_draft().await.unwrap(), Some(2));
    let versions = tx.list_ai_profile_versions().await.unwrap();
    let shape: Vec<_> = versions
        .iter()
        .map(|v| (v.version, v.status.as_str()))
        .collect();
    assert_eq!(shape, [(2, "published"), (1, "archived")]);
    assert_eq!(
        tx.ai_profile_version(1)
            .await
            .unwrap()
            .unwrap()
            .content
            .about,
        "Primera v2"
    );
    assert_eq!(tx.published_ai_profile().await.unwrap().unwrap().version, 2);
    tx.commit().await.unwrap();

    // Published and archived content cannot change, and status cannot move backwards.
    for sql in [
        "UPDATE ai_tenant_profiles SET about = 'editado' WHERE status = 'published'",
        "UPDATE ai_tenant_profiles SET about = 'editado' WHERE status = 'archived'",
        "UPDATE ai_tenant_profiles SET status = 'draft', published_at = NULL WHERE status = 'archived'",
        "UPDATE ai_tenant_profiles SET status = 'published' WHERE status = 'archived'",
        "UPDATE ai_tenant_profiles SET status = 'archived', about = 'x' WHERE status = 'published'",
    ] {
        let mut tx = store.begin_tenant(&acme).await.unwrap();
        let err = sqlx::query(sql).execute(&mut *tx).await.unwrap_err();
        assert!(
            matches!(sqlstate(&err).as_deref(), Some("23514" | "23505")),
            "{sql}: {err}"
        );
    }
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert!(
        sqlx::query("DELETE FROM ai_tenant_profiles")
            .execute(&mut *tx)
            .await
            .is_err()
    );
    drop(tx);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert_eq!(
        tx.published_ai_profile()
            .await
            .unwrap()
            .unwrap()
            .content
            .about,
        "Segunda"
    );
    drop(tx);

    // Tenant B sees none of it and has its own version numbering.
    let mut other = store.begin_tenant(&globex).await.unwrap();
    assert_eq!(count(&mut other, "ai_tenant_profiles").await, 0);
    assert!(other.published_ai_profile().await.unwrap().is_none());
    assert!(other.list_ai_profile_versions().await.unwrap().is_empty());
    assert!(other.ai_profile_version(1).await.unwrap().is_none());
    assert_eq!(
        other
            .insert_ai_profile_draft(&profile("Globex"), None)
            .await
            .unwrap()
            .version,
        1
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn profile_text_limits_are_enforced_by_the_table() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    let long = |n: usize| "a".repeat(n);
    let cases = [
        AiProfileContent {
            about: long(2001),
            ..AiProfileContent::default()
        },
        AiProfileContent {
            glossary: long(2001),
            ..AiProfileContent::default()
        },
        AiProfileContent {
            business_rules: long(2001),
            ..AiProfileContent::default()
        },
        AiProfileContent {
            tone_note: long(2001),
            ..AiProfileContent::default()
        },
        AiProfileContent {
            tone: "gracioso".into(),
            ..AiProfileContent::default()
        },
        AiProfileContent {
            app_addenda: json!({"arconte": long(601)}),
            ..AiProfileContent::default()
        },
        AiProfileContent {
            app_addenda: json!({"arconte": 5}),
            ..AiProfileContent::default()
        },
        AiProfileContent {
            app_addenda: json!(["x"]),
            ..AiProfileContent::default()
        },
    ];
    for content in cases {
        let mut tx = store.begin_tenant(&globex).await.unwrap();
        assert_eq!(
            code(tx.insert_ai_profile_draft(&content, None).await),
            "23514"
        );
    }
    let mut tx = store.begin_tenant(&globex).await.unwrap();
    let edge = AiProfileContent {
        about: long(2000),
        app_addenda: json!({"arconte": long(600)}),
        ..AiProfileContent::default()
    };
    tx.insert_ai_profile_draft(&edge, None).await.unwrap();
    let over = AiProfileContent {
        about: long(2001),
        ..edge
    };
    assert_eq!(code(tx.update_ai_profile_draft(&over).await), "23514");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_profile_seed_inserts_only_when_the_tenant_has_no_profile() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let bravik = store.find_active_tenant("bravik").await.unwrap().unwrap();
    let mut tx = store.begin_tenant(&bravik).await.unwrap();
    let seeded = tx
        .published_ai_profile()
        .await
        .unwrap()
        .expect("seeded by seed-dev");
    assert_eq!(seeded.version, 1);
    assert!(
        seeded
            .content
            .about
            .starts_with("Comercial Sur Austral S.R.L. (Bravik)")
    );
    assert!(!seeded.content.glossary.is_empty() && !seeded.content.business_rules.is_empty());
    assert!(seeded.content.app_addenda["arconte"].is_string());
    let before = tx.list_ai_profile_versions().await.unwrap().len();
    assert!(
        !tx.seed_ai_profile_if_absent(&profile("Pisa"))
            .await
            .unwrap(),
        "never overwrites"
    );
    let after = tx.list_ai_profile_versions().await.unwrap();
    assert_eq!(after.len(), before);
    assert_eq!(
        tx.published_ai_profile().await.unwrap().unwrap().content,
        seeded.content
    );
    drop(tx);

    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    let mut tx = store.begin_tenant(&globex).await.unwrap();
    assert!(
        tx.seed_ai_profile_if_absent(&profile("Inicial"))
            .await
            .unwrap()
    );
    assert!(
        !tx.seed_ai_profile_if_absent(&profile("Otra"))
            .await
            .unwrap()
    );
    let only = tx.list_ai_profile_versions().await.unwrap();
    assert_eq!(
        (only.len(), only[0].version, only[0].status.as_str()),
        (1, 1, "published")
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_pending_action_is_private_decided_once_and_never_after_it_expires() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let admin = user_by_email(&mut tx, "admin@example.test").await;
    let agent = user_by_email(&mut tx, "agent@example.test").await;
    let thread = tx.insert_ai_thread(admin).await.unwrap();
    let soon = Utc::now() + Duration::hours(1);
    let payload = json!({"id": "doc-1", "to": "approved"});
    let action = tx
        .insert_ai_pending_action(
            thread,
            admin,
            "arconte.approve_doc",
            &payload,
            "Aprobar",
            "DOC-1",
            soon,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(action.get_version_num(), 7);
    let mine = tx
        .find_ai_pending_action(action, admin)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (mine.status.as_str(), mine.payload.clone()),
        ("pending", payload)
    );
    assert!(mine.decided_at.is_none());
    tx.commit().await.unwrap();

    // Another user of the same tenant neither reads nor decides it.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert!(
        tx.find_ai_pending_action(action, agent)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        tx.decide_ai_pending_action(action, agent, true)
            .await
            .unwrap(),
        0
    );
    assert_eq!(
        tx.find_ai_pending_action(action, admin)
            .await
            .unwrap()
            .unwrap()
            .status,
        "pending",
        "the refused decision changed nothing"
    );
    // Another tenant cannot see it, not even with the owner's id.
    let mut other = store.begin_tenant(&globex).await.unwrap();
    assert!(
        other
            .find_ai_pending_action(action, admin)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        other
            .decide_ai_pending_action(action, admin, true)
            .await
            .unwrap(),
        0
    );
    assert_eq!(count(&mut other, "ai_pending_actions").await, 0);
    drop(other);

    // First decision wins; the second changes nothing.
    assert_eq!(
        tx.decide_ai_pending_action(action, admin, true)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        tx.decide_ai_pending_action(action, admin, true)
            .await
            .unwrap(),
        0
    );
    assert_eq!(
        tx.decide_ai_pending_action(action, admin, false)
            .await
            .unwrap(),
        0
    );
    let done = tx
        .find_ai_pending_action(action, admin)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(done.status, "confirmed");
    assert!(done.decided_at.is_some());
    drop(tx);

    // Rejecting works from pending, and an expired action cannot be confirmed.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let thread = tx.insert_ai_thread(admin).await.unwrap();
    let a = tx
        .insert_ai_pending_action(
            thread,
            admin,
            "records.update",
            &json!({}),
            "Editar",
            "",
            soon,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        tx.decide_ai_pending_action(a, admin, false).await.unwrap(),
        1
    );
    assert_eq!(
        tx.find_ai_pending_action(a, admin)
            .await
            .unwrap()
            .unwrap()
            .status,
        "rejected"
    );
    let late = Utc::now() - Duration::minutes(1);
    let b = tx
        .insert_ai_pending_action(
            thread,
            admin,
            "records.update",
            &json!({}),
            "Editar",
            "",
            late,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        tx.decide_ai_pending_action(b, admin, true).await.unwrap(),
        0
    );
    assert_eq!(
        tx.find_ai_pending_action(b, admin)
            .await
            .unwrap()
            .unwrap()
            .status,
        "pending"
    );
    assert!(tx.expire_ai_pending_actions().await.unwrap() >= 1);
    assert_eq!(
        tx.find_ai_pending_action(b, admin)
            .await
            .unwrap()
            .unwrap()
            .status,
        "expired"
    );
    assert_eq!(
        tx.decide_ai_pending_action(b, admin, true).await.unwrap(),
        0
    );
    // The app role cannot rewrite a decided action's content or delete it.
    let err = sqlx::query("UPDATE ai_pending_actions SET payload = '{}'::jsonb WHERE id = $1")
        .bind(a)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"));
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_usage_ledger_sums_the_month_per_tenant_and_refuses_bad_rows() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let admin = user_id(&mut tx).await;
    let before = tx.ai_usage_month_to_date_micro_usd().await.unwrap();
    let id = tx
        .insert_ai_usage(&usage(Some(admin), 1_500_000))
        .await
        .unwrap();
    assert_eq!(id.get_version_num(), 7);
    tx.insert_ai_usage(&usage(None, 250_001)).await.unwrap();
    assert_eq!(
        tx.ai_usage_month_to_date_micro_usd().await.unwrap() - before,
        1_750_001,
        "integer micro-USD, no rounding"
    );
    tx.commit().await.unwrap();

    let mut other = store.begin_tenant(&globex).await.unwrap();
    assert_eq!(count(&mut other, "ai_usage_ledger").await, 0);
    assert_eq!(other.ai_usage_month_to_date_micro_usd().await.unwrap(), 0);
    for bad in [
        AiUsageEntry {
            cost_micro_usd: -1,
            ..usage(None, 0)
        },
        AiUsageEntry {
            source: "telegram".into(),
            ..usage(None, 1)
        },
        AiUsageEntry {
            tokens_in: -5,
            ..usage(None, 1)
        },
    ] {
        let mut tx = store.begin_tenant(&globex).await.unwrap();
        assert_eq!(code(tx.insert_ai_usage(&bad).await), "23514", "{bad:?}");
    }
    let mut tx = store.begin_tenant(&globex).await.unwrap();
    assert_eq!(count(&mut tx, "ai_usage_ledger").await, 0);
    let err = sqlx::query("UPDATE ai_usage_ledger SET cost_micro_usd = 0")
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("42501"),
        "the ledger is append-only"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_message_keeps_the_id_the_run_announced_and_the_role_label_is_the_roles() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let user = user_id(&mut tx).await;
    let thread = tx.insert_ai_thread(user).await.unwrap();
    let announced = Uuid::now_v7();
    tx.insert_ai_message_with_id(announced, thread, "assistant", "hola", &json!([]))
        .await
        .unwrap();
    let messages = tx.list_ai_messages(thread).await.unwrap();
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].id, announced);
    let expected: Option<String> = sqlx::query_scalar(
        "SELECT r.label FROM users u JOIN roles r ON r.id = u.role_id AND r.tenant_id = u.tenant_id \
         WHERE u.id = $1",
    )
    .bind(user)
    .fetch_optional(&mut *tx)
    .await
    .unwrap();
    assert_eq!(tx.ai_role_label(user).await.unwrap(), expected);
    let again = tx
        .insert_ai_message_with_id(announced, thread, "assistant", "otra", &json!([]))
        .await;
    assert_eq!(code(again), "23505", "an id is used once");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_draft_cannot_jump_to_archived_and_an_addendum_stops_at_600_characters() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    let long = |n: usize| "a".repeat(n);

    let mut tx = store.begin_tenant(&globex).await.unwrap();
    tx.insert_ai_profile_draft(&profile("Borrador"), None)
        .await
        .unwrap();
    let err =
        sqlx::query("UPDATE ai_tenant_profiles SET status = 'archived' WHERE status = 'draft'")
            .execute(&mut *tx)
            .await
            .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{err}");
    drop(tx);

    for (chars, accepted) in [(600, true), (601, false)] {
        let mut tx = store.begin_tenant(&globex).await.unwrap();
        let content = AiProfileContent {
            app_addenda: json!({"arconte": long(chars)}),
            ..AiProfileContent::default()
        };
        let stored = tx.insert_ai_profile_draft(&content, None).await;
        if accepted {
            stored.unwrap_or_else(|e| panic!("{chars} chars must be accepted: {e}"));
        } else {
            assert_eq!(code(stored), "23514", "{chars} chars must be refused");
        }
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_pending_action_needs_the_users_own_thread_and_only_moves_out_of_pending() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    let soon = Utc::now() + Duration::hours(1);

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let admin = user_by_email(&mut tx, "admin@example.test").await;
    let agent = user_by_email(&mut tx, "agent@example.test").await;
    let thread = tx.insert_ai_thread(admin).await.unwrap();
    tx.commit().await.unwrap();

    // Somebody else's thread (same tenant, another tenant) or an unknown one stores nothing.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    for (thread, user) in [(thread, agent), (Uuid::now_v7(), admin)] {
        let stored = tx
            .insert_ai_pending_action(
                thread,
                user,
                "arconte.approve_doc",
                &json!({}),
                "T",
                "",
                soon,
            )
            .await
            .unwrap();
        assert!(stored.is_none());
    }
    let mut other = store.begin_tenant(&globex).await.unwrap();
    assert!(
        other
            .insert_ai_pending_action(
                thread,
                admin,
                "arconte.approve_doc",
                &json!({}),
                "T",
                "",
                soon
            )
            .await
            .unwrap()
            .is_none()
    );
    drop(other);

    // pending -> confirmed is final: no way back to pending, no other decision.
    let id = tx
        .insert_ai_pending_action(
            thread,
            admin,
            "arconte.approve_doc",
            &json!({}),
            "T",
            "",
            soon,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        tx.decide_ai_pending_action(id, admin, true).await.unwrap(),
        1
    );
    tx.commit().await.unwrap();
    for sql in [
        "UPDATE ai_pending_actions SET status = 'pending', decided_at = NULL WHERE id = $1",
        "UPDATE ai_pending_actions SET status = 'rejected' WHERE id = $1",
        "UPDATE ai_pending_actions SET status = 'expired' WHERE id = $1",
    ] {
        let mut tx = store.begin_tenant(&acme).await.unwrap();
        let err = sqlx::query(sql)
            .bind(id)
            .execute(&mut *tx)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{sql}: {err}");
    }
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert_eq!(
        tx.find_ai_pending_action(id, admin)
            .await
            .unwrap()
            .unwrap()
            .status,
        "confirmed"
    );
}
