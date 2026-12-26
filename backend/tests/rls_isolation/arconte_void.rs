//! Migration 0087: a voided document is final for every writer of the store, and the backfill
//! gives `tool.arconte_void:execute` to exactly the sets that hold `arconte_documents:delete`, once,
//! one tenant at a time. Real Postgres; everything rolls back on drop.

use super::*;
use vantegrate_core_store::arconte_documents::{NewArconteUpload, PatchValue};
use vantegrate_core_types::grants::{Action, ResourceType};

type Tx = sqlx::Transaction<'static, sqlx::Postgres>;

async fn enter_tenant(tx: &mut Tx, tenant: Uuid) {
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut **tx)
        .await
        .unwrap();
}

async fn run_backfill(tx: &mut Tx) {
    let sql = include_str!("../../migrations/0087_arconte_void.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0087");
    sqlx::raw_sql(sql).execute(&mut **tx).await.unwrap();
}

async fn insert_set(tx: &mut Tx, tenant: Uuid, grants: &[(&str, &str, i32)]) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, $3, 'T')")
        .bind(id)
        .bind(tenant)
        .bind(format!("v-{}", id.simple()))
        .execute(&mut **tx)
        .await
        .unwrap();
    for (kind, key, mask) in grants {
        sqlx::query(
            "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, \
             resource_key, actions_mask) VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(id)
        .bind(*kind)
        .bind(*key)
        .bind(*mask)
        .execute(&mut **tx)
        .await
        .unwrap();
    }
    id
}

async fn void_grants_of(tx: &mut Tx, set: Uuid) -> Vec<i32> {
    sqlx::query_scalar(
        "SELECT actions_mask FROM permission_set_grants WHERE permission_set_id = $1 \
           AND resource_type = 'tool' AND resource_key = 'arconte_void'",
    )
    .bind(set)
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0087_gives_void_to_exactly_the_sets_that_delete_documents_once() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let globex = tenant_id(&pool, "globex").await;
    let mut tx = pool.begin().await.unwrap();
    enter_tenant(&mut tx, acme).await;
    let object = "arconte_documents";
    let deleter = insert_set(&mut tx, acme, &[("object", object, 1 | 8)]).await;
    let others = [
        insert_set(&mut tx, acme, &[("object", object, 1 | 2 | 4)]).await,
        insert_set(&mut tx, acme, &[("object", "orders", 1 | 8)]).await,
        insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await,
        insert_set(&mut tx, acme, &[("tool", "arconte_export", 1024)]).await,
    ];
    enter_tenant(&mut tx, globex).await;
    let foreign = insert_set(&mut tx, globex, &[("object", object, 8)]).await;
    let mut totals = Vec::new();
    for round in 0..2 {
        run_backfill(&mut tx).await;
        enter_tenant(&mut tx, acme).await;
        assert_eq!(void_grants_of(&mut tx, deleter).await, [1024], "{round}");
        for set in others {
            assert!(void_grants_of(&mut tx, set).await.is_empty(), "{round}");
        }
        assert!(void_grants_of(&mut tx, foreign).await.is_empty(), "RLS");
        totals.push(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM permission_set_grants")
                .fetch_one(&mut *tx)
                .await
                .unwrap(),
        );
        enter_tenant(&mut tx, globex).await;
        assert_eq!(void_grants_of(&mut tx, foreign).await, [1024], "{round}");
    }
    assert_eq!(totals[0], totals[1], "the second run adds nothing");
}

async fn insert_row(tx: &mut vantegrate_core_store::TenantTx, sql: &str, ids: &[Uuid]) {
    let mut q = sqlx::query(sql);
    for id in ids {
        q = q.bind(*id);
    }
    q.execute(&mut **tx).await.unwrap();
}

/// A muting set that takes the delete away from a group keeps void away from it too.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0087_mutes_void_where_delete_is_muted() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store
        .find_active_tenant("acme")
        .await
        .unwrap()
        .expect("acme");
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let tenant: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = 'acme'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let mut users = Vec::new();
    let mut mutings = Vec::new();
    // Per group: what its muting set takes away (no muting set, delete, edit only).
    for muted in [None, Some(8), Some(4)] {
        let [set, group, user, muting] = [(); 4].map(|_| Uuid::now_v7());
        insert_row(
            &mut tx,
            "INSERT INTO users (id, tenant_id, email, password_hash, display_name) \
             VALUES ($1, $2, $1::text || '@example.test', 'x', 'V')",
            &[user, tenant],
        )
        .await;
        insert_row(
            &mut tx,
            "INSERT INTO permission_sets (id, tenant_id, key, label) \
             VALUES ($1, $2, 'v-' || replace($1::text, '-', ''), 'T')",
            &[set, tenant],
        )
        .await;
        insert_row(
            &mut tx,
            "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, \
               resource_key, actions_mask) VALUES ($1, $2, $3, 'object', 'arconte_documents', 13)",
            &[Uuid::now_v7(), tenant, set],
        )
        .await;
        insert_row(
            &mut tx,
            "INSERT INTO permission_set_groups (id, tenant_id, key, label) \
             VALUES ($1, $2, 'v-' || replace($1::text, '-', ''), 'T')",
            &[group, tenant],
        )
        .await;
        insert_row(
            &mut tx,
            "INSERT INTO permission_set_group_components (id, tenant_id, permission_set_group_id, \
               permission_set_id) VALUES ($1, $2, $3, $4)",
            &[Uuid::now_v7(), tenant, group, set],
        )
        .await;
        insert_row(
            &mut tx,
            "INSERT INTO user_permission_set_groups (id, tenant_id, user_id, \
               permission_set_group_id) VALUES ($1, $2, $3, $4)",
            &[Uuid::now_v7(), tenant, user, group],
        )
        .await;
        if let Some(mask) = muted {
            insert_row(
                &mut tx,
                "INSERT INTO muting_permission_sets (id, tenant_id, permission_set_group_id, key, \
                   label) VALUES ($1, $2, $3, 'v-' || replace($1::text, '-', ''), 'T')",
                &[muting, tenant, group],
            )
            .await;
            insert_row(
                &mut tx,
                &format!(
                    "INSERT INTO muting_permission_set_grants (id, tenant_id, \
                       muting_permission_set_id, resource_type, resource_key, actions_mask) \
                     VALUES ($1, $2, $3, 'object', 'arconte_documents', {mask})"
                ),
                &[Uuid::now_v7(), tenant, muting],
            )
            .await;
        }
        users.push(user);
        mutings.push(muting);
    }
    let backfill = include_str!("../../migrations/0087_arconte_void.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0087");
    let mut muted_rows = Vec::new();
    for _ in 0..2 {
        sqlx::raw_sql(backfill).execute(&mut *tx).await.unwrap();
        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(tenant.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        muted_rows.push(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM muting_permission_set_grants")
                .fetch_one(&mut *tx)
                .await
                .unwrap(),
        );
    }
    assert_eq!(muted_rows[0], muted_rows[1], "the second run adds nothing");
    let mut voids = Vec::new();
    for user in users {
        let capabilities = tx.effective_capabilities(user).await.unwrap();
        voids.push(capabilities.allows(ResourceType::Tool, "arconte_void", Action::Execute));
    }
    assert_eq!(
        voids,
        [true, false, true],
        "no muting, delete muted, edit muted"
    );
    let void_of_edit_muting: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM muting_permission_set_grants \
         WHERE muting_permission_set_id = $1 AND resource_key = 'arconte_void'",
    )
    .bind(mutings[2])
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(void_of_edit_muting, 0);
    // Rolled back on drop.
}

/// A reading job that arrives late, like any other writer, changes nothing of a voided document.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn no_writer_of_the_store_changes_a_voided_document() {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store
        .find_active_tenant("acme")
        .await
        .unwrap()
        .expect("acme");
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let id = Uuid::now_v7();
    tx.insert_arconte_upload(&NewArconteUpload {
        id,
        source: "upload",
        source_reference: None,
        conversation_id: None,
        storage_key: "k",
        file_name: "f.pdf",
        content_type: "application/pdf",
        file_size: 1,
        created_by: None,
    })
    .await
    .unwrap();
    sqlx::query(
        "UPDATE arconte_documents SET status = 'voided', voided_at = now(), \
           voided_by = (SELECT id FROM users LIMIT 1), void_reason = 'x' WHERE id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await
    .unwrap();
    let before = tx.find_arconte_document(id, false).await.unwrap().unwrap();
    let user = Uuid::now_v7();
    assert!(
        !tx.complete_arconte_reading(id, "review", &[], "{}", "[]", &[])
            .await
            .unwrap()
    );
    assert!(!tx.fail_arconte_reading(id, "tarde").await.unwrap());
    assert!(
        !tx.save_arconte_assessment(id, "validated", "[]", "[]", 0, None)
            .await
            .unwrap()
    );
    let edit = [("supplier_name", PatchValue::Text(Some("Otro".into())))];
    assert!(
        !tx.update_arconte_document(id, &edit, &[], "{}")
            .await
            .unwrap()
    );
    assert!(!tx.replace_arconte_lines(id, &[]).await.unwrap());
    assert!(!tx.approve_arconte_document(id, user).await.unwrap());
    assert!(!tx.reprocess_arconte_document(id).await.unwrap());
    assert!(!tx.soft_delete_arconte_document(id).await.unwrap());
    assert_eq!(tx.mark_arconte_exported(&[id]).await.unwrap(), 0);
    assert!(
        tx.arconte_documents_for_export(&[id])
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        tx.find_arconte_document(id, false).await.unwrap().unwrap(),
        before
    );
}
