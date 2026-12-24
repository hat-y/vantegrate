//! The saved list views table (T10d2, migration 0014): forced RLS with the policy pair, exact
//! grants of the app role, tenant isolation, composite foreign keys, the shape CHECKs and one
//! default view per (user, object).

use super::*;

async fn ids(tx: &mut sqlx::Transaction<'static, sqlx::Postgres>) -> (Uuid, Uuid) {
    let object: Uuid =
        sqlx::query_scalar("SELECT id FROM object_definitions WHERE api_name = 'Customer'")
            .fetch_one(&mut **tx)
            .await
            .unwrap();
    let user: Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY email LIMIT 1")
        .fetch_one(&mut **tx)
        .await
        .unwrap();
    (object, user)
}

async fn insert_view(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    user: Uuid,
    object: Uuid,
    is_default: bool,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO view_preferences (id, tenant_id, user_id, object_id, is_default) \
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(id)
    .bind(tenant)
    .bind(user)
    .bind(object)
    .bind(is_default)
    .execute(&mut **tx)
    .await
    .map(|_| id)
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_views_table_forces_rls_with_the_policy_pair() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.view_preferences'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'view_preferences' ORDER BY policyname",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let want = [
        ("allow_all", "PERMISSIVE"),
        ("tenant_isolation", "RESTRICTIVE"),
    ];
    assert_eq!(policies, want.map(|(a, b)| (a.to_string(), b.to_string())));
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_updates_only_the_editable_view_columns() {
    let pool = pool(1).await;
    for (privilege, expected) in [
        ("SELECT", true),
        ("INSERT", true),
        ("UPDATE", false),
        ("DELETE", true),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar("SELECT has_table_privilege(current_user, $1, $2)")
            .bind("public.view_preferences")
            .bind(privilege)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(has, expected, "{privilege}");
    }
    for (column, expected) in [
        ("columns", true),
        ("filters", true),
        ("sort", true),
        ("density", true),
        ("page_size", true),
        ("is_default", true),
        ("version", true),
        ("updated_at", true),
        // Migration 0096.
        ("is_saved_by_person", true),
        ("id", false),
        ("tenant_id", false),
        ("user_id", false),
        ("object_id", false),
        ("created_at", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.view_preferences', $1, 'UPDATE')",
        )
        .bind(column)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "{column}: UPDATE");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn each_tenant_sees_and_writes_only_its_own_views() {
    let pool = pool(3).await;
    let (a, g) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, a).await;
    let (a_object, a_user) = ids(&mut tx).await;
    let view = insert_view(&mut tx, a, a_user, a_object, false)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let mut gtx = tx_as(&pool, g).await;
    let (g_object, g_user) = ids(&mut gtx).await;
    gtx.commit().await.unwrap();

    // A row is nobody's choice until a person saves it (migration 0096).
    let mut tx = tx_as(&pool, a).await;
    let marked: bool =
        sqlx::query_scalar("SELECT is_saved_by_person FROM view_preferences WHERE id = $1")
            .bind(view)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert!(!marked);
    drop(tx);

    // Another tenant's session: the row is invisible to SELECT, UPDATE and DELETE, and a row
    // carrying the foreign tenant id is refused.
    let mut tx = tx_as(&pool, g).await;
    for sql in [
        "SELECT count(*) FROM view_preferences WHERE id = $1",
        "WITH u AS (UPDATE view_preferences SET page_size = 50 WHERE id = $1 RETURNING 1) SELECT count(*) FROM u",
        "WITH u AS (UPDATE view_preferences SET is_saved_by_person = true WHERE id = $1 RETURNING 1) SELECT count(*) FROM u",
        "WITH d AS (DELETE FROM view_preferences WHERE id = $1 RETURNING 1) SELECT count(*) FROM d",
    ] {
        let n: i64 = sqlx::query_scalar(sql)
            .bind(view)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert_eq!(n, 0, "{sql}");
    }
    let err = insert_view(&mut tx, a, a_user, a_object, false)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx);
    let none: i64 = sqlx::query_scalar("SELECT count(*) FROM view_preferences")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(none, 0, "no tenant context, no rows");

    // Composite foreign keys: the user and the object must belong to the view's tenant.
    for (user, object) in [(g_user, a_object), (a_user, g_object)] {
        let mut tx = tx_as(&pool, a).await;
        let err = insert_view(&mut tx, a, user, object, false)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("23503"), "{user} {object}");
    }
    let mut tx = tx_as(&pool, a).await;
    let n = sqlx::query("DELETE FROM view_preferences WHERE id = $1")
        .bind(view)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(n, 1);
    tx.commit().await.unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_user_has_at_most_one_default_view_per_object_and_the_shape_is_checked() {
    let pool = pool(1).await;
    let a = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, a).await;
    let (object, user) = ids(&mut tx).await;
    insert_view(&mut tx, a, user, object, true).await.unwrap();
    insert_view(&mut tx, a, user, object, false).await.unwrap();
    let err = insert_view(&mut tx, a, user, object, true)
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23505"), "{err}");
    tx.rollback().await.unwrap();

    for (column, value) in [
        ("columns", "'{}'::jsonb"),
        ("sort", "'{}'::jsonb"),
        ("filters", "'\"x\"'::jsonb"),
        ("density", "'cozy'"),
        ("page_size", "9"),
        ("page_size", "101"),
        ("version", "0"),
    ] {
        let mut tx = tx_as(&pool, a).await;
        let err = sqlx::query(&format!(
            "INSERT INTO view_preferences (id, tenant_id, user_id, object_id, {column}) \
             VALUES ($1, $2, $3, $4, {value})"
        ))
        .bind(Uuid::now_v7())
        .bind(a)
        .bind(user)
        .bind(object)
        .execute(&mut *tx)
        .await
        .unwrap_err();
        assert_eq!(
            sqlstate(&err).as_deref(),
            Some("23514"),
            "{column} = {value}: {err}"
        );
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_store_keeps_one_default_and_bumps_versions_on_every_change() {
    use serde_json::json;
    use vantegrate_core_store::view_preferences::ViewValues;

    let store = Store::connect(&url(), 1).await.unwrap();
    let ctx = store.find_active_tenant("acme").await.unwrap().unwrap();
    let mut tx = store.begin_tenant(&ctx).await.unwrap();
    let object: Uuid =
        sqlx::query_scalar("SELECT id FROM object_definitions WHERE api_name = 'Customer'")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    let user: Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY email DESC LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    // The second fixture user: the other tests of this module commit views for the first one.
    let (columns, filters, sort) = (json!(["Name"]), json!([]), json!([]));
    let values = |is_default| ViewValues {
        columns: &columns,
        filters: &filters,
        sort: &sort,
        density: "compact",
        page_size: 50,
        is_default,
        is_saved_by_person: false,
    };

    let first = tx.insert_view(user, object, &values(true)).await.unwrap();
    assert_eq!((first.version, first.is_default), (1, true));
    assert_eq!(first.json().unwrap().0, json!(["Name"]));
    let second = tx.insert_view(user, object, &values(true)).await.unwrap();
    let views = tx.list_views(user, object).await.unwrap();
    let state: Vec<(Uuid, bool, i32)> = views
        .iter()
        .map(|v| (v.id, v.is_default, v.version))
        .collect();
    // Newest change first: the demoted view was touched in the same transaction as the insert,
    // so equal timestamps fall back to the id (UUIDv7: the second view sorts first).
    assert_eq!(state, [(second.id, true, 1), (first.id, false, 2)]);

    // Making the first one the default again demotes the second; both versions move.
    let locked = tx
        .find_view_for_update(first.id, user, object)
        .await
        .unwrap()
        .unwrap();
    let updated = tx.update_view(&locked, &values(true)).await.unwrap();
    assert_eq!((updated.version, updated.is_default), (3, true));
    let views = tx.list_views(user, object).await.unwrap();
    let second_now = views.iter().find(|v| v.id == second.id).unwrap();
    assert_eq!((second_now.is_default, second_now.version), (false, 2));

    // Another user or another object never finds the view.
    let other_user: Uuid = sqlx::query_scalar("SELECT id FROM users ORDER BY email LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert!(
        tx.find_view_for_update(first.id, other_user, object)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        tx.find_view_for_update(first.id, user, Uuid::now_v7())
            .await
            .unwrap()
            .is_none()
    );
    let theirs = tx.list_views(other_user, object).await.unwrap();
    assert!(theirs.iter().all(|v| v.id != first.id && v.id != second.id));

    assert!(
        !tx.delete_view(first.id, other_user, object).await.unwrap(),
        "scoped delete"
    );
    assert!(tx.delete_view(first.id, user, object).await.unwrap());
    assert!(
        tx.find_view_for_update(first.id, user, object)
            .await
            .unwrap()
            .is_none()
    );
    // Rolled back on drop: the probe leaves no rows behind.
}
