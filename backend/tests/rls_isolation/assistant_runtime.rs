//! Assistant runtime configs (T43, migration 0030): `assistant_runtime_configs` forces RLS with
//! the policy pair and minimal grants (never DELETE, identity columns immutable), a tenant never
//! sees or writes another's rows, at most one published row per (tenant, bot), versions are
//! unique per bot, and the store functions keep the lifecycle (next version, publish archives the
//! previous published row, no-op edits write nothing). Every bot key is unique to its test.

use super::*;
use serde_json::{Value, json};
use vantegrate_core_store::assistant_runtime::DraftEdit;

fn bot(prefix: &str) -> String {
    format!("{prefix}-{}", &Uuid::now_v7().simple().to_string()[12..])
}

fn config(name: &str) -> Value {
    json!({
        "identity": {"name": name, "role": "asesor"},
        "communication": {"language": "es-AR", "formality": "casual", "regionalStyle": "x",
            "verbosity": "breve", "technicalLevel": "básico", "emojiPolicy": "sin emojis"},
        "conversation": {"askNamePolicy": "never"},
        "commercial": {"primaryCta": "cta"},
    })
}

async fn insert(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    bot: &str,
    status: &str,
    version: i32,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO assistant_runtime_configs \
           (id, tenant_id, bot_id, status, version, template_markdown, assistant_config, published_at) \
         VALUES ($1, $2, $3, $4, $5, 'Hola', '{}'::jsonb, CASE WHEN $4 = 'draft' THEN NULL ELSE now() END)",
    )
    .bind(id)
    .bind(tenant)
    .bind(bot)
    .bind(status)
    .bind(version)
    .execute(&mut **tx)
    .await?;
    Ok(id)
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_table_forces_rls_with_the_policy_pair_and_minimal_grants() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.assistant_runtime_configs'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'assistant_runtime_configs' ORDER BY policyname",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        policies,
        [
            ("allow_all".to_string(), "PERMISSIVE".to_string()),
            ("tenant_isolation".to_string(), "RESTRICTIVE".to_string()),
        ]
    );
    for (privilege, expected) in [
        ("SELECT", true),
        ("INSERT", true),
        ("UPDATE", false),
        ("DELETE", false),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_table_privilege(current_user, 'public.assistant_runtime_configs', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "table {privilege}");
    }
    for (column, expected) in [
        ("status", true),
        ("template_markdown", true),
        ("assistant_config", true),
        ("updated_at", true),
        ("updated_by", true),
        ("published_at", true),
        ("approved_by", true),
        ("tenant_id", false),
        ("bot_id", false),
        ("version", false),
        ("created_by", false),
        ("created_at", false),
        ("id", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.assistant_runtime_configs', $1, 'UPDATE')",
        )
        .bind(column)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "{column} UPDATE");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_never_sees_or_writes_another_tenants_configs() {
    let pool = pool(1).await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let key = bot("rls-iso");
    let mut tx = tx_as(&pool, acme).await;
    let id = insert(&mut tx, acme, &key, "draft", 1).await.unwrap();
    tx.commit().await.unwrap();

    // A row stamped with another tenant is refused by the WITH CHECK.
    let mut tx = tx_as(&pool, acme).await;
    let err = insert(&mut tx, globex, &key, "draft", 1).await.unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx);

    let mut tx = tx_as(&pool, globex).await;
    let seen: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM assistant_runtime_configs WHERE id = $1 OR bot_id = $2",
    )
    .bind(id)
    .bind(&key)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(seen, 0, "globex does not see acme's row, by id or by bot");
    let changed =
        sqlx::query("UPDATE assistant_runtime_configs SET status = 'archived' WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await
            .unwrap();
    assert_eq!(
        changed.rows_affected(),
        0,
        "globex cannot update acme's row"
    );
    // The same bot key and version are free in globex: uniqueness is per tenant.
    insert(&mut tx, globex, &key, "draft", 1).await.unwrap();
    drop(tx);

    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM assistant_runtime_configs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(none, 0, "no tenant context, no rows");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn at_most_one_published_row_per_bot_unique_versions_checked_status_and_no_delete() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let key = bot("rls-one");

    let mut tx = tx_as(&pool, acme).await;
    insert(&mut tx, acme, &key, "published", 1).await.unwrap();
    insert(&mut tx, acme, &key, "archived", 2).await.unwrap();
    insert(&mut tx, acme, &key, "draft", 3).await.unwrap();
    let err = insert(&mut tx, acme, &key, "published", 4)
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23505"),
        "second published: {err}"
    );
    drop(tx);

    let mut tx = tx_as(&pool, acme).await;
    insert(&mut tx, acme, &key, "draft", 1).await.unwrap();
    let err = insert(&mut tx, acme, &key, "draft", 1).await.unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23505"),
        "same version: {err}"
    );
    drop(tx);

    for (status, version) in [("deleted", 1), ("draft", 0)] {
        let mut tx = tx_as(&pool, acme).await;
        let err = insert(&mut tx, acme, &key, status, version)
            .await
            .unwrap_err();
        assert_eq!(
            sqlstate(&err).as_deref(),
            Some("23514"),
            "{status}/{version}: {err}"
        );
    }
    let mut tx = tx_as(&pool, acme).await;
    let err = sqlx::query(
        "INSERT INTO assistant_runtime_configs \
           (id, tenant_id, bot_id, status, version, template_markdown, assistant_config) \
         VALUES ($1, $2, $3, 'published', 1, 'Hola', '{}'::jsonb)",
    )
    .bind(Uuid::now_v7())
    .bind(acme)
    .bind(&key)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("23514"),
        "published without a date: {err}"
    );
    drop(tx);

    let mut tx = tx_as(&pool, acme).await;
    let id = insert(&mut tx, acme, &key, "draft", 1).await.unwrap();
    let err = sqlx::query("DELETE FROM assistant_runtime_configs WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(
        sqlstate(&err).as_deref(),
        Some("42501"),
        "no DELETE grant: {err}"
    );
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_store_versions_drafts_publishes_atomically_and_skips_no_op_edits() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let ctx = store.find_active_tenant("acme").await.unwrap().unwrap();
    let key = bot("rls-store");
    let mut tx = store.begin_tenant(&ctx).await.unwrap();
    let actor: Uuid = sqlx::query_scalar("SELECT id FROM users WHERE tenant_id = $1 LIMIT 1")
        .bind(ctx.id())
        .fetch_one(&mut *tx)
        .await
        .unwrap();

    let first = tx
        .insert_assistant_draft(&key, "Hola uno", &config("Uno"), actor)
        .await
        .unwrap();
    let second = tx
        .insert_assistant_draft(&key, "Hola dos", &config("Dos"), actor)
        .await
        .unwrap();
    assert_eq!((first.version, second.version), (1, 2));
    assert_eq!(
        (first.status.as_str(), first.created_by),
        ("draft", Some(actor))
    );
    assert_eq!(
        first.assistant_config,
        config("Uno"),
        "the JSON round-trips"
    );

    assert_eq!(
        tx.publish_assistant_config(&first, actor).await.unwrap(),
        None
    );
    let previous = tx.publish_assistant_config(&second, actor).await.unwrap();
    assert_eq!(
        previous,
        Some(first.id),
        "the previous published row is reported"
    );
    let rows = tx.list_assistant_configs(&key).await.unwrap();
    let states: Vec<(i32, &str)> = rows
        .iter()
        .map(|r| (r.version, r.status.as_str()))
        .collect();
    assert_eq!(
        states,
        [(1, "archived"), (2, "published")],
        "exactly one published"
    );
    let live = tx
        .find_published_assistant_config(&key, false)
        .await
        .unwrap()
        .unwrap();
    assert_eq!((live.id, live.approved_by), (second.id, Some(actor)));
    assert!(live.published_at.is_some());

    // Only drafts are edited; the same values are not a write; a change is.
    assert!(matches!(
        tx.update_assistant_draft(second.id, Some("x"), None, actor)
            .await
            .unwrap(),
        DraftEdit::NotDraft
    ));
    let third = tx
        .insert_assistant_draft(&key, "Hola tres", &config("Tres"), actor)
        .await
        .unwrap();
    assert_eq!(third.version, 3);
    assert!(matches!(
        tx.update_assistant_draft(third.id, Some("Hola tres"), Some(&config("Tres")), actor)
            .await
            .unwrap(),
        DraftEdit::Unchanged(_)
    ));
    let DraftEdit::Updated(change) = tx
        .update_assistant_draft(third.id, Some("Hola 3"), None, actor)
        .await
        .unwrap()
    else {
        panic!("a changed template is an update");
    };
    let (before, after) = *change;
    assert_eq!(
        (
            before.template_markdown.as_str(),
            after.template_markdown.as_str()
        ),
        ("Hola tres", "Hola 3")
    );
    assert_eq!(
        after.assistant_config,
        config("Tres"),
        "the member not sent is kept"
    );

    // Archiving is idempotent and reports whether it changed anything.
    let (was, changed) = tx
        .archive_assistant_config(third.id, actor)
        .await
        .unwrap()
        .unwrap();
    assert_eq!((was.status.as_str(), changed), ("draft", true));
    let (_, again) = tx
        .archive_assistant_config(third.id, actor)
        .await
        .unwrap()
        .unwrap();
    assert!(!again);
    assert!(
        tx.archive_assistant_config(Uuid::now_v7(), actor)
            .await
            .unwrap()
            .is_none()
    );
    drop(tx);
}
