//! The VantiOS knowledge base (S1, S2, migration 0059): a tenant reads the GLOBAL rows
//! (`tenant_id IS NULL`, synced from the repository's Markdown) and its own, never another
//! tenant's, and cannot write a global row nor another tenant's. Only the table owner (the
//! `migrate` command) writes global rows. Real Postgres; the app-role tests roll back on drop.

use super::*;
use vantegrate_core_store::vantios_knowledge::GlobalChunk;

type Tx = sqlx::Transaction<'static, sqlx::Postgres>;

/// The tests that write global rows, or read the whole set twice to compare it, cannot overlap: a
/// sync replaces the whole global set (rows not listed are deleted, a probe of another test
/// included) and the suite runs its tests in parallel.
static GLOBAL_SYNC: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn switch_to(tx: &mut Tx, tenant: Uuid) {
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut **tx)
        .await
        .unwrap();
}

async fn put(
    tx: &mut Tx,
    tenant: Option<Uuid>,
    slug: &str,
    body: &str,
) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO vantios_knowledge_chunks \
           (id, tenant_id, doc_slug, doc_title, section, position, source, body) \
         VALUES ($1, $2, $3, 'Título', 'Sección', 0, 'Fuente', $4)",
    )
    .bind(id)
    .bind(tenant)
    .bind(slug)
    .bind(body)
    .execute(&mut **tx)
    .await?;
    Ok(id)
}

async fn visible(tx: &mut Tx, slug: &str) -> Vec<Option<Uuid>> {
    sqlx::query_scalar(
        "SELECT tenant_id FROM vantios_knowledge_chunks WHERE doc_slug = $1 ORDER BY id",
    )
    .bind(slug)
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

async fn global_count(tx: &mut Tx) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM vantios_knowledge_chunks WHERE tenant_id IS NULL")
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_sees_the_global_rows_and_its_own_but_never_another_tenants() {
    let _no_sync_between_the_reads = GLOBAL_SYNC.lock().await;
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let globex = tenant_id(&pool, "globex").await;
    let mut tx = tx_as(&pool, acme).await;
    let slug = format!("rls-{}", Uuid::now_v7().simple());
    put(&mut tx, Some(acme), &slug, "de acme").await.unwrap();
    switch_to(&mut tx, globex).await;
    put(&mut tx, Some(globex), &slug, "de globex")
        .await
        .unwrap();

    assert_eq!(
        visible(&mut tx, &slug).await,
        [Some(globex)],
        "globex sees only its own"
    );
    switch_to(&mut tx, acme).await;
    assert_eq!(
        visible(&mut tx, &slug).await,
        [Some(acme)],
        "acme sees only its own"
    );

    // The global rows (synced by `migrate` from backend/knowledge) are read by both.
    let for_acme = global_count(&mut tx).await;
    switch_to(&mut tx, globex).await;
    let for_globex = global_count(&mut tx).await;
    assert!(for_acme > 0, "the migrate sync loaded the global knowledge");
    assert_eq!(for_acme, for_globex);

    // No tenant context: only the global rows, none of the clients'.
    sqlx::query("SELECT set_config('app.tenant_id', '', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    assert!(visible(&mut tx, &slug).await.is_empty());
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_session_cannot_write_a_global_row_nor_another_tenants() {
    let _no_sync_between_the_reads = GLOBAL_SYNC.lock().await;
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let globex = tenant_id(&pool, "globex").await;
    let slug = format!("rls-{}", Uuid::now_v7().simple());

    // Insert: a global row, or a row of another tenant, is refused by the policy.
    for target in [None, Some(globex)] {
        let mut tx = tx_as(&pool, acme).await;
        let err = put(&mut tx, target, &slug, "intruso").await.unwrap_err();
        assert_eq!(
            sqlstate(&err).as_deref(),
            Some("42501"),
            "{target:?}: {err}"
        );
    }

    // Update and delete of a global row touch nothing (the row is not writable, not an error).
    let mut tx = tx_as(&pool, acme).await;
    let before: Vec<String> = sqlx::query_scalar(
        "SELECT body FROM vantios_knowledge_chunks WHERE tenant_id IS NULL ORDER BY doc_slug, position",
    )
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert!(!before.is_empty());
    let moved =
        sqlx::query("UPDATE vantios_knowledge_chunks SET body = 'pwned' WHERE tenant_id IS NULL")
            .execute(&mut *tx)
            .await;
    match moved {
        Ok(done) => assert_eq!(done.rows_affected(), 0),
        Err(e) => assert_eq!(sqlstate(&e).as_deref(), Some("42501"), "{e}"),
    }
    drop(tx);
    let mut tx = tx_as(&pool, acme).await;
    let gone = sqlx::query("DELETE FROM vantios_knowledge_chunks WHERE tenant_id IS NULL")
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(gone.rows_affected(), 0);
    let after: Vec<String> = sqlx::query_scalar(
        "SELECT body FROM vantios_knowledge_chunks WHERE tenant_id IS NULL ORDER BY doc_slug, position",
    )
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(before, after, "the global rows are unchanged");

    drop(tx);

    // Moving its own row to another tenant (or to global) is refused too.
    let mut tx = tx_as(&pool, acme).await;
    let own = put(&mut tx, Some(acme), &slug, "propio").await.unwrap();
    for to in [None, Some(globex)] {
        let mut sp = sqlx::Connection::begin(&mut *tx).await.unwrap();
        let err = sqlx::query("UPDATE vantios_knowledge_chunks SET tenant_id = $2 WHERE id = $1")
            .bind(own)
            .bind(to)
            .execute(&mut *sp)
            .await
            .unwrap_err();
        assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{to:?}: {err}");
    }
    // …but it can change and delete its own.
    let edited = sqlx::query("UPDATE vantios_knowledge_chunks SET body = 'nuevo' WHERE id = $1")
        .bind(own)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(edited.rows_affected(), 1);
    let removed = sqlx::query("DELETE FROM vantios_knowledge_chunks WHERE id = $1")
        .bind(own)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(removed.rows_affected(), 1);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL"]
async fn only_the_owner_connection_syncs_global_rows_and_the_sync_is_idempotent() {
    let _one_sync_at_a_time = GLOBAL_SYNC.lock().await;
    // The app role is refused (RLS), even through the store method.
    let app = Store::connect(&url(), 1).await.unwrap();
    let probe = GlobalChunk {
        doc_slug: format!("sync-{}", Uuid::now_v7().simple()),
        doc_title: "Prueba".into(),
        section: "S".into(),
        position: 0,
        source: "Fuente".into(),
        body: "texto de prueba".into(),
    };
    assert!(
        app.sync_global_knowledge(std::slice::from_ref(&probe))
            .await
            .is_err()
    );

    // The owner keeps what is there, adds the probe, then removes it by omitting it.
    let owner = Store::connect(&migrator_url(), 1).await.unwrap();
    let rows: Vec<(String, String, String, i32, String, String)> = sqlx::query_as(
        "SELECT doc_slug, doc_title, section, position, source, body \
         FROM vantios_knowledge_chunks WHERE tenant_id IS NULL ORDER BY doc_slug, position",
    )
    .fetch_all(&migrator_pool(1).await)
    .await
    .unwrap();
    // FORCE RLS applies to the owner: without a tenant it still reads the global rows.
    assert!(!rows.is_empty());
    let current: Vec<GlobalChunk> = rows
        .into_iter()
        .map(
            |(doc_slug, doc_title, section, position, source, body)| GlobalChunk {
                doc_slug,
                doc_title,
                section,
                position,
                source,
                body,
            },
        )
        .collect();
    let mut with_probe = current.clone();
    with_probe.push(probe.clone());
    let first = owner.sync_global_knowledge(&with_probe).await.unwrap();
    assert_eq!((first.written, first.deleted), (1, 0));
    let again = owner.sync_global_knowledge(&with_probe).await.unwrap();
    assert_eq!(
        (again.written, again.deleted),
        (0, 0),
        "a second sync writes nothing"
    );
    let removed = owner.sync_global_knowledge(&current).await.unwrap();
    assert_eq!((removed.written, removed.deleted), (0, 1));
}

// ── Vector columns (S3, migration 0063) ─────────────────────────────────────────────────────────

/// A 1536-number vector as pgvector text, every component `x`.
fn flat_vector(x: f32) -> String {
    vantegrate_core_store::vantios_knowledge::vector_literal(&vec![x; 1536])
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_tenant_cannot_set_or_clear_the_embedding_of_a_global_row() {
    let _one_sync_at_a_time = GLOBAL_SYNC.lock().await;
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let slug = format!("rls-{}", Uuid::now_v7().simple());

    // The owner puts a global row (as `migrate` does) and gives it a vector; the tenant tries to
    // replace it. Plain SQL as the owner: no sync here, a sync replaces the whole global set.
    let owner = Store::connect(&migrator_url(), 1).await.unwrap();
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO vantios_knowledge_chunks \
           (id, tenant_id, doc_slug, doc_title, section, position, source, body) \
         VALUES ($1, NULL, $2, 'Prueba', 'S', 0, 'Fuente', 'texto')",
    )
    .bind(id)
    .bind(&slug)
    .execute(&migrator_pool(1).await)
    .await
    .unwrap();
    assert!(
        owner
            .set_global_embedding(id, "modelo-a", &[0.5; 1536])
            .await
            .unwrap()
    );

    for sql in [
        "UPDATE vantios_knowledge_chunks SET embedding = $2::text::vector, embedding_model = 'intruso' WHERE id = $1",
        "UPDATE vantios_knowledge_chunks SET embedding = NULL, embedding_model = NULL WHERE id = $1",
    ] {
        let mut tx = tx_as(&pool, acme).await;
        let moved = sqlx::query(sql)
            .bind(id)
            .bind(flat_vector(1.0))
            .execute(&mut *tx)
            .await;
        match moved {
            Ok(done) => assert_eq!(done.rows_affected(), 0, "{sql}"),
            Err(e) => assert_eq!(sqlstate(&e).as_deref(), Some("42501"), "{e}"),
        }
    }
    // Through the store with the app role it is refused too, and nothing changed.
    let app = Store::connect(&url(), 1).await.unwrap();
    assert!(
        !app.set_global_embedding(id, "intruso", &[1.0; 1536])
            .await
            .unwrap_or(false)
    );
    let (model, first): (String, f64) = sqlx::query_as(
        "SELECT embedding_model, (embedding::real[])[1]::float8 FROM vantios_knowledge_chunks WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&migrator_pool(1).await)
    .await
    .unwrap();
    assert_eq!((model.as_str(), first), ("modelo-a", 0.5));

    // A tenant cannot insert a global row carrying a vector either.
    let mut tx = tx_as(&pool, acme).await;
    let err = sqlx::query(
        "INSERT INTO vantios_knowledge_chunks \
           (id, tenant_id, doc_slug, doc_title, section, position, source, body, embedding, embedding_model) \
         VALUES ($1, NULL, $2, 'T', 'S', 0, 'F', 'x', $3::text::vector, 'm')",
    )
    .bind(Uuid::now_v7())
    .bind(format!("{slug}-x"))
    .bind(flat_vector(1.0))
    .execute(&mut *tx)
    .await
    .unwrap_err();
    assert_eq!(sqlstate(&err).as_deref(), Some("42501"), "{err}");
    drop(tx);

    // Its OWN row may carry a vector, but the model and the vector go together (CHECK).
    let mut tx = tx_as(&pool, acme).await;
    let own = put(&mut tx, Some(acme), &slug, "propio").await.unwrap();
    let set = sqlx::query(
        "UPDATE vantios_knowledge_chunks SET embedding = $2::text::vector, embedding_model = 'm' WHERE id = $1",
    )
    .bind(own)
    .bind(flat_vector(1.0))
    .execute(&mut *tx)
    .await
    .unwrap();
    assert_eq!(set.rows_affected(), 1);
    let mut sp = sqlx::Connection::begin(&mut *tx).await.unwrap();
    let half =
        sqlx::query("UPDATE vantios_knowledge_chunks SET embedding_model = NULL WHERE id = $1")
            .bind(own)
            .execute(&mut *sp)
            .await
            .unwrap_err();
    assert_eq!(sqlstate(&half).as_deref(), Some("23514"), "{half}");
    drop(sp);
    drop(tx);

    sqlx::query("DELETE FROM vantios_knowledge_chunks WHERE tenant_id IS NULL AND doc_slug = $1")
        .bind(&slug)
        .execute(&migrator_pool(1).await)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL"]
async fn the_sync_clears_a_vector_when_the_content_changes_and_keeps_it_when_it_does_not() {
    let _one_sync_at_a_time = GLOBAL_SYNC.lock().await;
    let owner = Store::connect(&migrator_url(), 1).await.unwrap();
    let slug = format!("vec-{}", Uuid::now_v7().simple());
    let chunk = GlobalChunk {
        doc_slug: slug.clone(),
        doc_title: "Prueba".into(),
        section: "S".into(),
        position: 0,
        source: "Fuente".into(),
        body: "texto uno".into(),
    };
    let pool = migrator_pool(1).await;
    let current: Vec<GlobalChunk> =
        sqlx::query_as::<_, (String, String, String, i32, String, String)>(
            "SELECT doc_slug, doc_title, section, position, source, body \
         FROM vantios_knowledge_chunks WHERE tenant_id IS NULL ORDER BY doc_slug, position",
        )
        .fetch_all(&pool)
        .await
        .unwrap()
        .into_iter()
        .map(
            |(doc_slug, doc_title, section, position, source, body)| GlobalChunk {
                doc_slug,
                doc_title,
                section,
                position,
                source,
                body,
            },
        )
        .collect();
    let mut with_probe = current.clone();
    with_probe.push(chunk.clone());
    owner.sync_global_knowledge(&with_probe).await.unwrap();

    let id: Uuid = sqlx::query_scalar(
        "SELECT id FROM vantios_knowledge_chunks WHERE tenant_id IS NULL AND doc_slug = $1",
    )
    .bind(&slug)
    .fetch_one(&pool)
    .await
    .unwrap();
    let pending = |model: &'static str| {
        let owner = &owner;
        async move {
            owner
                .pending_global_embeddings(model, 10_000)
                .await
                .unwrap()
                .iter()
                .any(|p| p.id == id)
        }
    };
    assert!(pending("m1").await, "a new row waits for its vector");
    owner
        .set_global_embedding(id, "m1", &[0.25; 1536])
        .await
        .unwrap();
    assert!(
        !pending("m1").await,
        "embedded by this model: nothing pending"
    );
    assert!(pending("m2").await, "another model: pending again");

    // An unchanged sync keeps the vector; a changed body drops it and the row is pending again.
    let again = owner.sync_global_knowledge(&with_probe).await.unwrap();
    assert_eq!(again.written, 0);
    assert!(!pending("m1").await);
    let mut changed = with_probe.clone();
    changed.last_mut().unwrap().body = "texto dos".into();
    let written = owner.sync_global_knowledge(&changed).await.unwrap();
    assert_eq!(written.written, 1);
    assert!(
        pending("m1").await,
        "content changed: the old vector is gone"
    );
    let cleared: (bool, bool) = sqlx::query_as(
        "SELECT embedding IS NULL, embedding_model IS NULL FROM vantios_knowledge_chunks WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(cleared, (true, true));

    // A row that does not exist (or is a client's) is not updated by the global setter.
    let done = owner
        .set_global_embedding(Uuid::now_v7(), "m1", &[0.0; 1536])
        .await
        .unwrap();
    assert!(!done);
    owner.sync_global_knowledge(&current).await.unwrap();
}
