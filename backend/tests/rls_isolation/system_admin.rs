//! Migration 0084 (setup-vantegrate-look T22, S19c): the set `system_administrator` of every
//! tenant receives every grant the product defines, additively and per tenant under RLS, and the
//! grant of the retired `tab.arconte.process` goes where the tenant has no such tab.

use super::vantios_grants::{enter_tenant, insert_set};
use super::*;
use std::collections::BTreeMap;
use vantegrate_core_store::navigation::{NewApp, NewTab};
use vantegrate_core_types::arconte_documents::FIELD_KEYS;
use vantegrate_core_types::grants::all_tools;

type Tx = sqlx::Transaction<'static, sqlx::Postgres>;
/// `type/key` -> mask.
type Grants = BTreeMap<String, i32>;

fn backfill_sql() -> &'static str {
    include_str!("../../migrations/0084_system_administrator_grants.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0084")
}

fn void_sql() -> &'static str {
    include_str!("../../migrations/0088_arconte_void_system_administrator.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0088")
}

fn stock_sql() -> &'static str {
    include_str!("../../migrations/0089_single_stock.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0089")
}

fn steps_sql() -> &'static str {
    include_str!("../../migrations/0095_order_step_grants.sql")
        .split("-- @backfill\n")
        .nth(1)
        .and_then(|sql| sql.split("-- @ready-backfill\n").next())
        .expect("markers in migration 0095")
}

/// The export and import grants of Sellium (migrations 0103 and 0104) and the import through
/// VantiOS (0108).
fn excel_sql() -> [&'static str; 3] {
    [
        include_str!("../../migrations/0103_sellium_export_grant.sql"),
        include_str!("../../migrations/0104_sellium_imports.sql"),
        include_str!("../../migrations/0108_vantios_sellium_import.sql"),
    ]
    .map(|sql| {
        sql.split("-- @backfill\n")
            .nth(1)
            .expect("marker in migrations 0103, 0104 and 0108")
    })
}

/// The channels grant (migration 0113): its grants only, not its columns and indexes.
fn channels_sql() -> &'static str {
    include_str!("../../migrations/0113_sellium_channels_grant.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0113")
}

fn laboratory_sql() -> &'static str {
    include_str!("../../migrations/0100_agent_lab_grant.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0100")
}

/// The two other tools of the Laboratory (migration 0117): its grants only, not its table.
fn laboratory_tools_sql() -> &'static str {
    include_str!("../../migrations/0117_agent_lab_case_reviews.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0117")
}

/// The publishing tool of the Laboratory (migration 0119): its grants only, not its table.
fn laboratory_publish_sql() -> &'static str {
    include_str!("../../migrations/0119_agent_lab_publications.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0119")
}

/// The tests that rewrite the administrator sets take turns (they run in parallel and would lock
/// each other's rows in opposite order).
async fn one_at_a_time(tx: &mut sqlx::PgConnection) {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('test:administrator-sets', 0))")
        .execute(tx)
        .await
        .unwrap();
}

async fn grants_of(tx: &mut Tx, tenant: Uuid, set: Uuid) -> Grants {
    enter_tenant(tx, tenant).await;
    let rows: Vec<(String, i32)> = sqlx::query_as(
        "SELECT resource_type || '/' || resource_key, actions_mask FROM permission_set_grants \
         WHERE permission_set_id = $1",
    )
    .bind(set)
    .fetch_all(&mut **tx)
    .await
    .unwrap();
    rows.into_iter().collect()
}

/// The administrator set of the tenant, emptied and given `grants`.
async fn reset_admin(tx: &mut Tx, tenant: Uuid, grants: &[(&str, &str, i32)]) -> Uuid {
    enter_tenant(tx, tenant).await;
    let id: Uuid =
        sqlx::query_scalar("SELECT id FROM permission_sets WHERE key = 'system_administrator'")
            .fetch_one(&mut **tx)
            .await
            .unwrap();
    sqlx::query("DELETE FROM permission_set_grants WHERE permission_set_id = $1")
        .bind(id)
        .execute(&mut **tx)
        .await
        .unwrap();
    for (kind, key, mask) in grants {
        sqlx::query(
            "INSERT INTO permission_set_grants \
             (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
             VALUES ($1, $2, $3, $4, $5, $6)",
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

/// A custom object with a custom field, an app with a component tab and an inactive tab.
async fn insert_custom(tx: &mut Tx, tenant: Uuid, name: &str) {
    enter_tenant(tx, tenant).await;
    let (object, app) = (Uuid::now_v7(), Uuid::now_v7());
    sqlx::query(
        "INSERT INTO object_definitions (id, tenant_id, api_name, label, plural_label, \
         permission_resource) VALUES ($1, $2, $3, 'O', 'Os', $4)",
    )
    .bind(object)
    .bind(tenant)
    .bind(format!("{name}__c"))
    .bind(name.to_lowercase())
    .execute(&mut **tx)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO field_definitions (id, tenant_id, object_id, api_name, label, kind) \
         VALUES ($1, $2, $3, 'Color__c', 'Color', 'text')",
    )
    .bind(Uuid::now_v7())
    .bind(tenant)
    .bind(object)
    .execute(&mut **tx)
    .await
    .unwrap();
    sqlx::query("INSERT INTO meta_apps (id, tenant_id, slug, label) VALUES ($1, $2, $3, 'A')")
        .bind(app)
        .bind(tenant)
        .bind(name.to_lowercase())
        .execute(&mut **tx)
        .await
        .unwrap();
    for (slug, active) in [("home", true), ("off", false)] {
        sqlx::query(
            "INSERT INTO meta_tabs (id, tenant_id, app_id, slug, label, component_key, is_active) \
             VALUES ($1, $2, $3, $4, 'T', 'X', $5)",
        )
        .bind(Uuid::now_v7())
        .bind(tenant)
        .bind(app)
        .bind(slug)
        .bind(active)
        .execute(&mut **tx)
        .await
        .unwrap();
    }
}

/// Everything the product defines for this tenant, computed from its metadata.
async fn everything(tx: &mut Tx, tenant: Uuid) -> Grants {
    enter_tenant(tx, tenant).await;
    let mut want = Grants::from([("setup/setup".to_string(), 512)]);
    for tool in all_tools() {
        want.insert(format!("tool/{tool}"), 1024);
    }
    let apps: Vec<String> = sqlx::query_scalar("SELECT slug FROM meta_apps")
        .fetch_all(&mut **tx)
        .await
        .unwrap();
    for app in apps {
        want.insert(format!("app/{app}"), 128);
    }
    let tabs: Vec<String> = sqlx::query_scalar(
        "SELECT a.slug || '.' || t.slug FROM meta_tabs t JOIN meta_apps a ON a.id = t.app_id \
         WHERE t.component_key IS DISTINCT FROM 'ArconteProcessPage'",
    )
    .fetch_all(&mut **tx)
    .await
    .unwrap();
    for tab in tabs {
        want.insert(format!("tab/{tab}"), 192);
    }
    let objects: Vec<String> =
        sqlx::query_scalar("SELECT permission_resource FROM object_definitions")
            .fetch_all(&mut **tx)
            .await
            .unwrap();
    for object in objects {
        want.insert(format!("object/{object}"), 63);
    }
    let fields: Vec<(String, String)> = sqlx::query_as(
        "SELECT o.permission_resource, f.api_name FROM field_definitions f \
         JOIN object_definitions o ON o.id = f.object_id",
    )
    .fetch_all(&mut **tx)
    .await
    .unwrap();
    for (object, field) in fields {
        let field = field.strip_suffix("__c").unwrap_or(&field);
        want.insert(format!("field/{object}.{field}"), 5);
    }
    want.insert("object/arconte_documents".into(), 13);
    for field in FIELD_KEYS {
        want.insert(format!("field/arconte_documents.{field}"), 5);
    }
    want
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0084_gives_every_grant_to_the_administrator_set_of_each_tenant_once() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let globex = tenant_id(&pool, "globex").await;
    let bravik = tenant_id(&pool, "bravik").await;
    let mut tx = pool.begin().await.unwrap();
    one_at_a_time(&mut tx).await;

    insert_custom(&mut tx, acme, "Adm").await;
    // Only acme: nothing of it may reach globex.
    insert_custom(&mut tx, acme, "Solo").await;
    insert_custom(&mut tx, globex, "Adm").await;
    enter_tenant(&mut tx, globex).await;
    // globex still has the retired tab (hidden by 0041): its stored grants stay.
    sqlx::query(
        "INSERT INTO meta_tabs (id, tenant_id, app_id, slug, label, component_key, is_active) \
         SELECT $1, $2, id, 'process', 'Procesar', 'ArconteProcessPage', false FROM meta_apps \
         WHERE slug = 'arconte'",
    )
    .bind(Uuid::now_v7())
    .bind(globex)
    .execute(&mut *tx)
    .await
    .unwrap();

    // An administrator set as old data left it: partial masks and only some rows.
    let admin = reset_admin(
        &mut tx,
        acme,
        &[
            ("setup", "setup", 512),
            ("object", "customers", 1),
            ("field", "adm.Color", 1),
            ("tab", "adm.home", 64),
            ("tab", "arconte.process", 128),
        ],
    )
    .await;
    let other_admin = reset_admin(&mut tx, globex, &[("setup", "setup", 512)]).await;
    // A tenant whose set merely uses the identifier, without `setup:manage`: it stays as it is.
    let merely = reset_admin(&mut tx, bravik, &[("object", "customers", 1)]).await;
    // Other sets, one of them holding setup:manage: untouched but for the retired tab.
    enter_tenant(&mut tx, acme).await;
    let manager = insert_set(
        &mut tx,
        acme,
        &[("setup", "setup", 512), ("tab", "arconte.process", 128)],
    )
    .await;
    enter_tenant(&mut tx, globex).await;
    let keeper = insert_set(&mut tx, globex, &[("tab", "arconte.process", 128)]).await;

    for round in 0..2 {
        let [export, import, vantios_import] = excel_sql();
        for sql in [
            backfill_sql(),
            void_sql(),
            stock_sql(),
            steps_sql(),
            laboratory_sql(),
            laboratory_tools_sql(),
            laboratory_publish_sql(),
            export,
            import,
            vantios_import,
            channels_sql(),
        ] {
            sqlx::raw_sql(sql).execute(&mut *tx).await.unwrap();
        }
        let want = everything(&mut tx, acme).await;
        assert!(want.contains_key("field/adm.Color"), "{want:?}");
        assert_eq!(grants_of(&mut tx, acme, admin).await, want, "round {round}");
        assert_eq!(
            grants_of(&mut tx, globex, other_admin).await,
            everything(&mut tx, globex).await,
            "round {round}"
        );
        assert_eq!(
            grants_of(&mut tx, bravik, merely).await,
            Grants::from([("object/customers".to_string(), 1)]),
            "round {round}"
        );
        assert_eq!(
            grants_of(&mut tx, acme, manager).await,
            Grants::from([
                ("setup/setup".to_string(), 512),
                ("tool/sellium-channels".to_string(), 1024),
            ]),
            "round {round}: holding setup:manage gives only the channels of 0113; the retired tab goes"
        );
        assert_eq!(
            grants_of(&mut tx, globex, keeper).await,
            Grants::from([("tab/arconte.process".to_string(), 128)]),
            "round {round}: the tenant still has the tab"
        );
    }
    enter_tenant(&mut tx, acme).await;
    let before: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM permission_set_grants ORDER BY id")
        .fetch_all(&mut *tx)
        .await
        .unwrap();
    for sql in [
        backfill_sql(),
        void_sql(),
        stock_sql(),
        steps_sql(),
        laboratory_sql(),
        laboratory_tools_sql(),
    ] {
        sqlx::raw_sql(sql).execute(&mut *tx).await.unwrap();
    }
    enter_tenant(&mut tx, acme).await;
    let after: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM permission_set_grants ORDER BY id")
        .fetch_all(&mut *tx)
        .await
        .unwrap();
    assert_eq!(before, after, "a re-run rewrites nothing");
}

/// A database that applied 0087 before 0084: its administrator set may hold `setup:manage` and no
/// Arconte delete, so only 0088 brings it the void grant.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn migration_0088_gives_voiding_to_the_administrator_sets_and_to_no_other() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let bravik = tenant_id(&pool, "bravik").await;
    let mut tx = pool.begin().await.unwrap();
    one_at_a_time(&mut tx).await;
    let admin = reset_admin(&mut tx, acme, &[("setup", "setup", 512)]).await;
    let merely = reset_admin(&mut tx, bravik, &[("object", "customers", 1)]).await;
    enter_tenant(&mut tx, acme).await;
    let manager = insert_set(&mut tx, acme, &[("setup", "setup", 512)]).await;

    sqlx::raw_sql(void_sql()).execute(&mut *tx).await.unwrap();

    let held = grants_of(&mut tx, acme, admin).await;
    assert_eq!(held.get("tool/arconte_void"), Some(&1024), "{held:?}");
    assert_eq!(
        grants_of(&mut tx, acme, manager).await,
        Grants::from([("setup/setup".to_string(), 512)])
    );
    assert_eq!(
        grants_of(&mut tx, bravik, merely).await,
        Grants::from([("object/customers".to_string(), 1)])
    );
}

/// What is created after the seed reaches the administrator set, tabs with every bit; a set that
/// uses its identifier without `setup:manage` receives nothing. Everything rolls back on drop.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn apps_tabs_and_new_fields_reach_the_administrator_set_that_manages_setup() {
    let store = Store::connect(&url(), 1).await.unwrap();
    let tenant = store.find_active_tenant("acme").await.unwrap().unwrap();
    let mut tx = store.begin_tenant(&tenant).await.unwrap();
    one_at_a_time(&mut tx).await;
    let admin: Uuid =
        sqlx::query_scalar("SELECT id FROM permission_sets WHERE key = 'system_administrator'")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    let actor: Uuid = sqlx::query_scalar("SELECT id FROM users WHERE email = 'admin@example.test'")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "DELETE FROM permission_set_grants WHERE permission_set_id = $1 AND resource_type <> 'setup'",
    )
    .bind(admin)
    .execute(&mut *tx)
    .await
    .unwrap();
    assert!(
        tx.setup_manager_sets()
            .await
            .unwrap()
            .iter()
            .any(|(id, _)| *id == admin),
        "new objects and fields go to these sets"
    );
    let app = NewApp {
        slug: "sa-app",
        label: "A",
        icon: None,
        module_key: None,
    };
    tx.create_nav_app(&app, actor).await.unwrap();
    let config = serde_json::json!({});
    for (slug, object) in [("own", None), ("clients", Some("Customer"))] {
        let tab = NewTab {
            slug,
            label: "T",
            icon: None,
            component_key: Some("X"),
            object_api_name: object,
            module_key: None,
            config: &config,
        };
        tx.create_nav_tab("sa-app", &tab, actor).await.unwrap();
    }
    let got: Vec<(String, i32)> = sqlx::query_as(
        "SELECT resource_type || '/' || resource_key, actions_mask FROM permission_set_grants \
         WHERE permission_set_id = $1 ORDER BY resource_type, resource_key",
    )
    .bind(admin)
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        got,
        [
            ("app/sa-app".to_string(), 128),
            ("setup/setup".to_string(), 512),
            ("tab/sa-app.clients".to_string(), 192),
            ("tab/sa-app.own".to_string(), 192),
        ]
    );

    // Without `setup:manage` the identifier alone brings nothing.
    sqlx::query("DELETE FROM permission_set_grants WHERE permission_set_id = $1")
        .bind(admin)
        .execute(&mut *tx)
        .await
        .unwrap();
    let app = NewApp {
        slug: "sa-none",
        label: "B",
        icon: None,
        module_key: None,
    };
    tx.create_nav_app(&app, actor).await.unwrap();
    let tab = NewTab {
        slug: "clients",
        label: "T",
        icon: None,
        component_key: Some("X"),
        object_api_name: Some("Customer"),
        module_key: None,
        config: &config,
    };
    tx.create_nav_tab("sa-none", &tab, actor).await.unwrap();
    tx.complete_system_administrator().await.unwrap();
    let got: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM permission_set_grants WHERE permission_set_id = $1",
    )
    .bind(admin)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(got, 0);
}

/// The seed (and `provision`, the same code) leaves the administrator set of a fixture tenant with
/// everything, and no retired tab.
#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_seeded_administrator_sets_hold_every_grant() {
    let pool = pool(1).await;
    for slug in ["acme", "globex", "bravik"] {
        let tenant = tenant_id(&pool, slug).await;
        let mut tx = pool.begin().await.unwrap();
        let want = everything(&mut tx, tenant).await;
        let admin: Uuid =
            sqlx::query_scalar("SELECT id FROM permission_sets WHERE key = 'system_administrator'")
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        let held = grants_of(&mut tx, tenant, admin).await;
        let missing: Vec<_> = want
            .iter()
            .filter(|(k, m)| held.get(*k).is_none_or(|h| h & **m != **m))
            .collect();
        assert!(missing.is_empty(), "{slug}: {missing:?}");
        assert!(!held.contains_key("tab/arconte.process"), "{slug}");
        assert_eq!(held.get("tool/arconte_void"), Some(&1024), "{slug}");
        enter_tenant(&mut tx, tenant).await;
        // Outside that set, voiding only goes with deleting documents (0087).
        let others: Vec<Uuid> = sqlx::query_scalar(
            "SELECT g.permission_set_id FROM permission_set_grants g \
             WHERE g.resource_type = 'tool' AND g.resource_key = 'arconte_void' \
               AND g.permission_set_id <> $1 AND NOT EXISTS ( \
                 SELECT 1 FROM permission_set_grants d \
                 WHERE d.permission_set_id = g.permission_set_id \
                   AND d.resource_type = 'object' AND d.resource_key = 'arconte_documents' \
                   AND (d.actions_mask & 8) = 8)",
        )
        .bind(admin)
        .fetch_all(&mut *tx)
        .await
        .unwrap();
        assert!(others.is_empty(), "{slug}: {others:?}");
    }
}
