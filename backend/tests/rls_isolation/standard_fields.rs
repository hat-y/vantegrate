//! Migration 0092: `is_standard` is the platform's to write, and the backfill gives every tenant the
//! new standard fields once, keeping a same-named field of its own and granting them only to who
//! may already do as much. Real Postgres; everything rolls back on drop.

use super::*;
use std::collections::BTreeMap;

type Tx = sqlx::Transaction<'static, sqlx::Postgres>;

const NEW: [(&str, &[&str]); 3] = [
    (
        "Order",
        &[
            "deliveryDate",
            "deliveryMethod",
            "deliveryAddress",
            "paymentMethod",
            "paymentStatus",
            "origin",
            "cancelReason",
        ],
    ),
    (
        "Customer",
        &[
            "customerType",
            "vatCondition",
            "city",
            "province",
            "postalCode",
        ],
    ),
    (
        "Product",
        &["costCents", "vatRate", "unit", "brand", "barcode"],
    ),
];

async fn enter(tx: &mut Tx, tenant: Uuid) {
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut **tx)
        .await
        .unwrap();
}

async fn backfill(tx: &mut Tx) {
    let sql = include_str!("../../migrations/0092_standard_fields.sql")
        .split("-- @backfill\n")
        .nth(1)
        .expect("marker in migration 0092");
    sqlx::raw_sql(sql).execute(&mut **tx).await.unwrap();
}

/// Every standard field of the tenant as it is stored.
async fn standard(tx: &mut Tx) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT concat_ws('|', o.api_name, f.api_name, f.label, f.kind, f.required::text, \
           f.is_unique::text, f.is_indexed::text, f.is_active::text, \
           coalesce(f.default_value::text, '-'), f.config::text, f.display_order::text) \
         FROM field_definitions f JOIN object_definitions o ON o.id = f.object_id \
         WHERE f.is_standard ORDER BY 1",
    )
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

/// Puts the tenant back as it was before 0092: no new field, no grant on one, nothing standard.
async fn as_before(tx: &mut Tx) {
    for (object, names) in NEW {
        let resource = format!("{}s", object.to_lowercase());
        let keys: Vec<String> = names.iter().map(|n| format!("{resource}.{n}")).collect();
        for table in ["permission_set_grants", "muting_permission_set_grants"] {
            sqlx::query(&format!(
                "DELETE FROM {table} WHERE resource_type = 'field' AND resource_key = ANY($1)"
            ))
            .bind(&keys)
            .execute(&mut **tx)
            .await
            .unwrap();
        }
        sqlx::query(
            "DELETE FROM field_definitions f USING object_definitions o \
             WHERE o.id = f.object_id AND o.api_name = $1 AND f.api_name = ANY($2)",
        )
        .bind(object)
        .bind(names)
        .execute(&mut **tx)
        .await
        .unwrap();
    }
    sqlx::query("UPDATE field_definitions SET is_standard = false")
        .execute(&mut **tx)
        .await
        .unwrap();
}

async fn old_fields(tx: &mut Tx, resource: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT f.api_name FROM field_definitions f JOIN object_definitions o ON o.id = f.object_id \
         WHERE o.permission_resource = $1 AND f.is_active ORDER BY 1",
    )
    .bind(resource)
    .fetch_all(&mut **tx)
    .await
    .unwrap()
}

async fn row(tx: &mut Tx, sql: &str, ids: &[Uuid]) {
    let mut q = sqlx::query(sql);
    for id in ids {
        q = q.bind(*id);
    }
    q.execute(&mut **tx).await.unwrap();
}

async fn grant(tx: &mut Tx, muting: bool, set: Uuid, kind: &str, key: &str, mask: i32) {
    let (table, column) = if muting {
        ("muting_permission_set_grants", "muting_permission_set_id")
    } else {
        ("permission_set_grants", "permission_set_id")
    };
    sqlx::query(&format!(
        "INSERT INTO {table} (id, tenant_id, {column}, resource_type, resource_key, actions_mask) \
         VALUES ($1, current_setting('app.tenant_id')::uuid, $2, $3, $4, $5)"
    ))
    .bind(Uuid::now_v7())
    .bind(set)
    .bind(kind)
    .bind(key)
    .bind(mask)
    .execute(&mut **tx)
    .await
    .unwrap();
}

async fn set(tx: &mut Tx, tenant: Uuid, grants: &[(&str, String, i32)]) -> Uuid {
    let id = Uuid::now_v7();
    row(
        tx,
        "INSERT INTO permission_sets (id, tenant_id, key, label) \
         VALUES ($1, $2, 'sf-' || replace($1::text, '-', ''), 'T')",
        &[id, tenant],
    )
    .await;
    for (kind, key, mask) in grants {
        grant(tx, false, id, kind, key, *mask).await;
    }
    id
}

/// A group of `member` with a muting set taking `muted` away.
async fn muting(tx: &mut Tx, tenant: Uuid, member: Uuid, muted: &[(&str, &str, i32)]) -> Uuid {
    let [group, muting] = [(); 2].map(|_| Uuid::now_v7());
    row(
        tx,
        "INSERT INTO permission_set_groups (id, tenant_id, key, label) \
         VALUES ($1, $2, 'sf-' || replace($1::text, '-', ''), 'T')",
        &[group, tenant],
    )
    .await;
    row(
        tx,
        "INSERT INTO permission_set_group_components (id, tenant_id, permission_set_group_id, \
           permission_set_id) VALUES ($1, $2, $3, $4)",
        &[Uuid::now_v7(), tenant, group, member],
    )
    .await;
    row(
        tx,
        "INSERT INTO muting_permission_sets (id, tenant_id, permission_set_group_id, key, label) \
         VALUES ($1, $2, $3, 'sf-' || replace($1::text, '-', ''), 'T')",
        &[muting, tenant, group],
    )
    .await;
    for (kind, key, mask) in muted {
        grant(tx, true, muting, kind, key, *mask).await;
    }
    muting
}

/// `resource.field` -> mask, over the new fields only.
async fn new_grants(tx: &mut Tx, muting: bool, id: Uuid) -> BTreeMap<String, i32> {
    let (table, column) = if muting {
        ("muting_permission_set_grants", "muting_permission_set_id")
    } else {
        ("permission_set_grants", "permission_set_id")
    };
    let keys: Vec<String> = NEW
        .iter()
        .flat_map(|(o, names)| {
            names
                .iter()
                .map(move |n| format!("{}s.{n}", o.to_lowercase()))
        })
        .collect();
    let rows: Vec<(String, i32)> = sqlx::query_as(&format!(
        "SELECT resource_key, actions_mask FROM {table} \
         WHERE {column} = $1 AND resource_type = 'field' AND resource_key = ANY($2)"
    ))
    .bind(id)
    .bind(keys)
    .fetch_all(&mut **tx)
    .await
    .unwrap();
    rows.into_iter().collect()
}

fn each(resource: &str, names: &[&str], mask: i32) -> BTreeMap<String, i32> {
    names
        .iter()
        .map(|n| (format!("{resource}.{n}"), mask))
        .collect()
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL and RLS_MIGRATOR_DATABASE_URL (migrated + seeded)"]
async fn migration_0092_leaves_an_old_tenant_like_a_new_one_and_grants_only_as_much_as_before() {
    let app = pool(1).await;
    let acme = tenant_id(&app, "acme").await;
    let globex = tenant_id(&app, "globex").await;
    let pool = migrator_pool(1).await;
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('test:administrator-sets', 0))")
        .execute(&mut *tx)
        .await
        .unwrap();
    enter(&mut tx, acme).await;
    let seeded_acme = standard(&mut tx).await;
    enter(&mut tx, globex).await;
    let seeded_globex = standard(&mut tx).await;
    for tenant in sqlx::query_scalar::<_, Uuid>("SELECT id FROM tenants")
        .fetch_all(&mut *tx)
        .await
        .unwrap()
    {
        enter(&mut tx, tenant).await;
        as_before(&mut tx).await;
    }
    enter(&mut tx, globex).await;
    // globex has a `brand` of its own, under its own name and kind.
    sqlx::query(
        "INSERT INTO field_definitions (id, tenant_id, object_id, api_name, label, kind) \
         SELECT $1, $2, id, 'brand', 'Marca propia', 'number' FROM object_definitions \
         WHERE api_name = 'Product'",
    )
    .bind(Uuid::now_v7())
    .bind(globex)
    .execute(&mut *tx)
    .await
    .unwrap();

    enter(&mut tx, acme).await;
    let all = |resource: &str, fields: &[String], mask: i32| -> Vec<(&str, String, i32)> {
        fields
            .iter()
            .map(|f| ("field", format!("{resource}.{f}"), mask))
            .collect()
    };
    let customers = old_fields(&mut tx, "customers").await;
    let orders = old_fields(&mut tx, "orders").await;
    let products = old_fields(&mut tx, "products").await;
    let without = |fields: &[String], name: &str| -> Vec<String> {
        fields.iter().filter(|f| *f != name).cloned().collect()
    };
    let full = set(&mut tx, acme, &all("customers", &customers, 5)).await;
    // Name is readable by everyone, so reading does not need its grant; editing does.
    let reader = set(&mut tx, acme, &all("orders", &without(&orders, "Name"), 1)).await;
    let partial = set(
        &mut tx,
        acme,
        &all("customers", &without(&customers, "phone"), 5),
    )
    .await;
    let edits_no_name = set(&mut tx, acme, &all("orders", &without(&orders, "Name"), 5)).await;
    let object = |mask| ("object", "products".to_string(), mask);
    let price = |mask| ("field", "products.priceCents".to_string(), mask);
    let editor = set(&mut tx, acme, &[object(1 | 4), price(5)]).await;
    let sees_price = set(&mut tx, acme, &[object(4), price(1)]).await;
    let no_price = set(&mut tx, acme, &[object(4)]).await;
    let mut grants = all("products", &products, 5);
    grants.push(object(1));
    let not_editor = set(&mut tx, acme, &grants).await;
    let mut grants = all("products", &products, 5);
    grants.push(object(1 | 4));
    let muted_edit = set(&mut tx, acme, &grants).await;
    let muted_edit = muting(&mut tx, acme, muted_edit, &[("object", "products", 4)]).await;
    let member = set(&mut tx, acme, &all("customers", &customers, 5)).await;
    let muted_field = muting(&mut tx, acme, member, &[("field", "customers.phone", 5)]).await;
    let muted_write = muting(&mut tx, acme, member, &[("field", "customers.email", 4)]).await;
    let muted_read = muting(&mut tx, acme, member, &[("field", "customers.phone", 1)]).await;
    let price_unread = muting(
        &mut tx,
        acme,
        editor,
        &[("field", "products.priceCents", 1)],
    )
    .await;
    let price_muted = muting(
        &mut tx,
        acme,
        editor,
        &[("field", "products.priceCents", 4)],
    )
    .await;

    backfill(&mut tx).await;

    enter(&mut tx, acme).await;
    assert_eq!(standard(&mut tx).await, seeded_acme);
    let customer = NEW[1].1;
    assert_eq!(
        new_grants(&mut tx, false, full).await,
        each("customers", customer, 5)
    );
    assert_eq!(
        new_grants(&mut tx, false, reader).await,
        each("orders", NEW[0].1, 1)
    );
    assert_eq!(new_grants(&mut tx, false, partial).await, BTreeMap::new());
    assert_eq!(
        new_grants(&mut tx, false, edits_no_name).await,
        each("orders", NEW[0].1, 1)
    );
    let cost = |mask| each("products", &["costCents"], mask);
    assert_eq!(new_grants(&mut tx, false, editor).await, cost(5));
    assert_eq!(new_grants(&mut tx, false, sees_price).await, cost(1));
    assert_eq!(new_grants(&mut tx, false, no_price).await, BTreeMap::new());
    assert_eq!(
        new_grants(&mut tx, false, not_editor).await,
        each("products", &["vatRate", "unit", "brand", "barcode"], 5)
    );
    assert_eq!(new_grants(&mut tx, true, muted_edit).await, cost(5));
    assert_eq!(
        new_grants(&mut tx, true, muted_field).await,
        each("customers", customer, 5)
    );
    assert_eq!(
        new_grants(&mut tx, true, muted_write).await,
        each("customers", customer, 4)
    );
    assert_eq!(
        new_grants(&mut tx, true, price_muted).await,
        each("products", NEW[2].1, 4)
    );
    // Bit by bit: a muted read is only the read, on the new fields as on the earlier one.
    assert_eq!(
        new_grants(&mut tx, true, muted_read).await,
        each("customers", customer, 1)
    );
    assert_eq!(
        new_grants(&mut tx, true, price_unread).await,
        each("products", NEW[2].1, 1)
    );
    let admin: Uuid =
        sqlx::query_scalar("SELECT id FROM permission_sets WHERE key = 'system_administrator'")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    let mut every = BTreeMap::new();
    for (object, names) in NEW {
        every.extend(each(&format!("{}s", object.to_lowercase()), names, 5));
    }
    assert_eq!(new_grants(&mut tx, false, admin).await, every);
    let audited: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM custom_object_record_audit a JOIN field_definitions f \
           ON f.id = a.record_id WHERE a.target_type = 'field' AND a.operation = 'create' \
           AND f.api_name = ANY($1)",
    )
    .bind(
        NEW.iter()
            .flat_map(|(_, names)| names.iter().map(ToString::to_string))
            .collect::<Vec<String>>(),
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(audited, 17);

    // The tenant's own `brand` stays what it was; everything else it gets.
    enter(&mut tx, globex).await;
    let own: (String, String, bool) = sqlx::query_as(
        "SELECT label, kind, is_standard FROM field_definitions WHERE api_name = 'brand'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(own, ("Marca propia".into(), "number".into(), false));
    let want: Vec<String> = seeded_globex
        .iter()
        .filter(|f| !f.starts_with("Product|brand|"))
        .cloned()
        .collect();
    assert_eq!(standard(&mut tx).await, want);

    // A second run adds nothing.
    let count = "SELECT (SELECT count(*) FROM field_definitions) \
         + (SELECT count(*) FROM permission_set_grants) \
         + (SELECT count(*) FROM muting_permission_set_grants) \
         + (SELECT count(*) FROM custom_object_record_audit)";
    enter(&mut tx, acme).await;
    let before: i64 = sqlx::query_scalar(count).fetch_one(&mut *tx).await.unwrap();
    backfill(&mut tx).await;
    enter(&mut tx, acme).await;
    let after: i64 = sqlx::query_scalar(count).fetch_one(&mut *tx).await.unwrap();
    assert_eq!(before, after);
}

#[tokio::test]
#[ignore = "requires RLS_DATABASE_URL (app role, migrated + seeded)"]
async fn the_app_role_cannot_say_a_field_is_standard_beyond_what_it_creates_itself() {
    let pool = pool(1).await;
    let acme = tenant_id(&pool, "acme").await;
    let insert = "INSERT INTO field_definitions \
         (id, tenant_id, object_id, api_name, label, kind, is_standard, created_at) \
         SELECT $1, $2, id, $3, 'L', 'text', $4, now() - $5 * interval '1 day' \
         FROM object_definitions WHERE api_name = 'Product'";
    let mut tx = tx_as(&pool, acme).await;
    let refused = sqlx::query(insert)
        .bind(Uuid::now_v7())
        .bind(acme)
        .bind("sfClaimed")
        .bind(true)
        .bind(0_i32)
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused).as_deref(), Some("42501"), "{refused}");
    drop(tx);

    let mut tx = tx_as(&pool, acme).await;
    let refused = sqlx::query("UPDATE field_definitions SET is_standard = false")
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused).as_deref(), Some("42501"), "{refused}");
    drop(tx);

    // The seed marks what it has just inserted; an older field cannot be marked.
    let mut tx = tx_as(&pool, acme).await;
    for (name, age, standard) in [("sfNew", 0_i32, true), ("sfOld", 1, false)] {
        let id = Uuid::now_v7();
        sqlx::query(insert)
            .bind(id)
            .bind(acme)
            .bind(name)
            .bind(false)
            .bind(age)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("SELECT mark_field_standard($1)")
            .bind(id)
            .execute(&mut *tx)
            .await
            .unwrap();
        let marked: bool =
            sqlx::query_scalar("SELECT is_standard FROM field_definitions WHERE id = $1")
                .bind(id)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        assert_eq!(marked, standard, "{name}");
    }
}

fn code_of(e: &sqlx::Error) -> Option<String> {
    e.as_database_error()
        .and_then(|d| d.code())
        .map(|c| c.into_owned())
}
