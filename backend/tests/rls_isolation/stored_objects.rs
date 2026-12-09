//! Stored objects (T37, migration 0021): `stored_objects` forces RLS with the policy pair, stays
//! inside its tenant, lets the app role SELECT, INSERT and UPDATE(deleted_at) only, and refuses
//! rows whose key is not under `<tenant_id>/<module_key>/`. The store functions
//! (`record_stored_object`, `find_stored_object`, `soft_delete_stored_object`) run in the tenant
//! transaction.

use super::*;
use vantegrate_core_store::stored_objects::NewStoredObject;

const SHA: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

async fn insert(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    module: &str,
    key: &str,
) -> Result<Uuid, sqlx::Error> {
    insert_with(tx, tenant, module, key, "image/png", 3, SHA).await
}

async fn insert_with(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    tenant: Uuid,
    module: &str,
    key: &str,
    content_type: &str,
    size: i64,
    sha: &str,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO stored_objects (id, tenant_id, module_key, object_key, content_type, size_bytes, sha256) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(id)
    .bind(tenant)
    .bind(module)
    .bind(key)
    .bind(content_type)
    .bind(size)
    .bind(sha)
    .execute(&mut **tx)
    .await?;
    Ok(id)
}

fn key_of(tenant: Uuid, module: &str) -> String {
    format!("{tenant}/{module}/{}", Uuid::now_v7())
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn stored_objects_forces_rls_with_the_policy_pair_and_minimal_grants() {
    let pool = pool(1).await;
    let row = sqlx::query(
        "SELECT relrowsecurity AS on_, relforcerowsecurity AS forced FROM pg_class \
         WHERE oid = 'public.stored_objects'::regclass",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(row.get::<bool, _>("on_") && row.get::<bool, _>("forced"));
    let policies: Vec<(String, String)> = sqlx::query_as(
        "SELECT policyname, permissive FROM pg_policies \
         WHERE schemaname = 'public' AND tablename = 'stored_objects' ORDER BY policyname",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        policies,
        [
            ("allow_all".to_string(), "PERMISSIVE".to_string()),
            ("tenant_isolation".to_string(), "RESTRICTIVE".to_string())
        ]
    );
    for (privilege, expected) in [
        ("SELECT", true),
        ("INSERT", true),
        ("UPDATE", false), // table level: only the deleted_at column below
        ("DELETE", false),
        ("TRUNCATE", false),
    ] {
        let has: bool = sqlx::query_scalar(
            "SELECT has_table_privilege(current_user, 'public.stored_objects', $1)",
        )
        .bind(privilege)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, expected, "stored_objects {privilege}");
    }
    let columns: Vec<String> = sqlx::query_scalar(
        "SELECT column_name FROM information_schema.columns \
         WHERE table_schema = 'public' AND table_name = 'stored_objects' ORDER BY ordinal_position",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    for column in columns {
        let has: bool = sqlx::query_scalar(
            "SELECT has_column_privilege(current_user, 'public.stored_objects', $1, 'UPDATE')",
        )
        .bind(&column)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(has, column == "deleted_at", "UPDATE({column})");
    }
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_never_sees_or_writes_another_tenants_objects() {
    let pool = pool(1).await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let mut tx = tx_as(&pool, acme).await;
    let acme_obj = insert(&mut tx, acme, "media", &key_of(acme, "media"))
        .await
        .unwrap();
    // A row for another tenant is refused by the WITH CHECK (42501), even with a matching key.
    let err = insert(&mut tx, globex, "media", &key_of(globex, "media"))
        .await
        .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx); // the failed statement aborted it anyway

    let mut tx = tx_as(&pool, acme).await;
    let acme_obj2 = insert(&mut tx, acme, "media", &key_of(acme, "media"))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let _ = acme_obj;

    let mut tx = tx_as(&pool, globex).await;
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM stored_objects WHERE id = $1")
        .bind(acme_obj2)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 0, "globex cannot see acme's object");
    let touched = sqlx::query("UPDATE stored_objects SET deleted_at = now() WHERE id = $1")
        .bind(acme_obj2)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(touched, 0, "globex cannot soft-delete acme's object");
    let all: i64 = sqlx::query_scalar("SELECT count(*) FROM stored_objects WHERE tenant_id <> $1")
        .bind(globex)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(all, 0);
    drop(tx);

    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM stored_objects")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(n, 0, "no app.tenant_id, no rows");
    let mut tx = tx_as(&pool, acme).await;
    let still: Option<chrono::DateTime<chrono::Utc>> =
        sqlx::query_scalar("SELECT deleted_at FROM stored_objects WHERE id = $1")
            .bind(acme_obj2)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert!(still.is_none(), "untouched");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_can_only_soft_delete_never_delete_or_edit_other_columns() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let mut tx = tx_as(&pool, acme).await;
    let id = insert(&mut tx, acme, "media", &key_of(acme, "media"))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    for sql in [
        "DELETE FROM stored_objects WHERE id = $1",
        "UPDATE stored_objects SET size_bytes = 99 WHERE id = $1",
        "UPDATE stored_objects SET object_key = 'x' WHERE id = $1",
        "UPDATE stored_objects SET sha256 = repeat('0', 64) WHERE id = $1",
        "UPDATE stored_objects SET content_type = 'text/html' WHERE id = $1",
        "UPDATE stored_objects SET module_key = 'arconte' WHERE id = $1",
        "UPDATE stored_objects SET tenant_id = tenant_id WHERE id = $1",
    ] {
        let mut tx = tx_as(&pool, acme).await;
        let err = sqlx::query(sql)
            .bind(id)
            .execute(&mut *tx)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{sql}: {err}");
    }
    let mut tx = tx_as(&pool, acme).await;
    let n = sqlx::query("UPDATE stored_objects SET deleted_at = clock_timestamp() WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(n, 1);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn rows_must_name_a_known_module_a_key_under_their_tenant_and_valid_metadata() {
    let pool = pool(1).await;
    let (acme, globex) = (
        tenant_id(&pool, "acme").await,
        tenant_id(&pool, "globex").await,
    );
    let ok = key_of(acme, "media");
    for (module, key, what) in [
        ("nope", key_of(acme, "nope"), "unknown module"),
        ("media", key_of(globex, "media"), "key under another tenant"),
        ("media", key_of(acme, "arconte"), "key under another module"),
        ("media", format!("{}/../x", ok), "no uuid"),
        (
            "media",
            format!("media/{}", Uuid::now_v7()),
            "no tenant prefix",
        ),
    ] {
        let mut tx = tx_as(&pool, acme).await;
        let err = insert(&mut tx, acme, module, &key).await.unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{what}: {err}");
    }
    for (content_type, size, sha, what) in [
        ("image/png", -1_i64, SHA, "negative size"),
        ("image/png", 3, "ABC", "bad sha256"),
        ("", 3, SHA, "empty content type"),
    ] {
        let mut tx = tx_as(&pool, acme).await;
        let err = insert_with(&mut tx, acme, "media", &ok, content_type, size, sha)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("23514"), "{what}: {err}");
    }
    // The same key twice in a tenant is a unique violation (23505).
    let mut tx = tx_as(&pool, acme).await;
    insert(&mut tx, acme, "media", &ok).await.unwrap();
    let err = insert(&mut tx, acme, "media", &ok).await.unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("23505"), "{err}");
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn store_functions_record_find_and_soft_delete_inside_the_tenant() {
    let raw = pool(1).await;
    let globex = tenant_id(&raw, "globex").await;
    drop(raw);
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store
        .find_active_tenant("acme")
        .await
        .unwrap()
        .expect("acme");
    let other = store
        .find_active_tenant("globex")
        .await
        .unwrap()
        .expect("globex");
    assert_eq!(other.id(), globex);

    let key = key_of(acme.id(), "media");
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let rec = tx
        .record_stored_object(&NewStoredObject {
            module_key: "media",
            object_key: &key,
            content_type: "image/png",
            size_bytes: 3,
            sha256: SHA,
            created_by: None,
        })
        .await
        .unwrap();
    assert_eq!((rec.object_key.as_str(), rec.size_bytes), (key.as_str(), 3));
    assert_eq!(rec.id.get_version_num(), 7);
    assert!(rec.deleted_at.is_none());
    tx.commit().await.unwrap();

    // Another tenant finds nothing and cannot soft-delete it.
    let mut tx = store.begin_tenant(&other).await.unwrap();
    assert!(tx.find_stored_object(rec.id).await.unwrap().is_none());
    assert!(!tx.soft_delete_stored_object(rec.id).await.unwrap());
    tx.commit().await.unwrap();

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let found = tx.find_stored_object(rec.id).await.unwrap().expect("found");
    assert_eq!(found, rec);
    assert!(tx.soft_delete_stored_object(rec.id).await.unwrap());
    assert!(
        !tx.soft_delete_stored_object(rec.id).await.unwrap(),
        "second delete is a no-op"
    );
    assert!(
        tx.find_stored_object(rec.id).await.unwrap().is_none(),
        "soft-deleted is not found"
    );
    tx.commit().await.unwrap();

    // A rolled-back record leaves nothing.
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let rolled = tx
        .record_stored_object(&NewStoredObject {
            module_key: "media",
            object_key: &key_of(acme.id(), "media"),
            content_type: "image/png",
            size_bytes: 1,
            sha256: SHA,
            created_by: None,
        })
        .await
        .unwrap();
    drop(tx);
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert!(tx.find_stored_object(rolled.id).await.unwrap().is_none());
}
