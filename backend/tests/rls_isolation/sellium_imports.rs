//! The files brought into Sellium (sellium-excel, migration 0104): both tables force RLS, and a
//! company never sees, finds nor changes another's load.

use super::*;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::sellium_imports::ImportRecord;

async fn stores() -> (Store, TenantContext, TenantContext) {
    let store = Store::connect(&url(), 2).await.unwrap();
    let acme = store.find_active_tenant("acme").await.unwrap().unwrap();
    let globex = store.find_active_tenant("globex").await.unwrap().unwrap();
    (store, acme, globex)
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn a_load_and_its_journal_belong_to_one_company() {
    let pool = pool(1).await;
    for table in ["sellium_imports", "sellium_import_records"] {
        let forced: bool = sqlx::query_scalar(
            "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class \
             WHERE oid = ('public.' || $1)::regclass",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(forced, "{table}");
    }
    let (store, acme, globex) = stores().await;
    let mut tx = store.begin_tenant(&acme).await.unwrap();
    let user: uuid::Uuid = sqlx::query_scalar("SELECT id FROM users LIMIT 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let load = tx
        .insert_import(user, "Product", "a.csv", "[]", "{}")
        .await
        .unwrap();
    let record = ImportRecord {
        record_id: uuid::Uuid::now_v7(),
        action: "created".into(),
        row_number: 2,
        before: None,
        after: "{}".into(),
    };
    let records = [record];
    tx.insert_import_records(load.id, 1, &records)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    let mut other = store.begin_tenant(&globex).await.unwrap();
    assert!(
        other
            .find_import(load.id, user, false)
            .await
            .unwrap()
            .is_none()
    );
    assert!(other.import_records(load.id).await.unwrap().is_empty());
    // Nor can it be written into: the key to the load names the company too.
    assert!(
        other
            .insert_import_records(load.id, 2, &records)
            .await
            .is_err()
    );
    drop(other);

    let mut tx = store.begin_tenant(&acme).await.unwrap();
    assert_eq!(tx.import_records(load.id).await.unwrap().len(), 1);
    sqlx::query("DELETE FROM sellium_imports WHERE id = $1")
        .bind(load.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
}
