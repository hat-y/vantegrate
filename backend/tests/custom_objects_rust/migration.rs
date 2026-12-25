//! Migration 0092 on a tenant put back as it was before it, checked by what people then get
//! through the API, and the list of who covers every earlier field only by adding sets.

use std::collections::BTreeSet;

use super::builtin::{Bare, by_name};
use super::description::seeded;
use super::*;

const MIGRATION: &str = include_str!("../../migrations/0092_standard_fields.sql");
const READERS: &str = include_str!("../../../scripts/ops/new-field-readers.sql");

const NEW: [&str; 17] = [
    "deliveryDate",
    "deliveryMethod",
    "deliveryAddress",
    "paymentMethod",
    "paymentStatus",
    "origin",
    "cancelReason",
    "customerType",
    "vatCondition",
    "city",
    "province",
    "postalCode",
    "costCents",
    "vatRate",
    "unit",
    "brand",
    "barcode",
];

/// No new field, no grant on one and nothing standard.
async fn as_before(fx: &Bare) {
    for table in ["permission_set_grants", "muting_permission_set_grants"] {
        sqlx::query(&format!(
            "DELETE FROM {table} WHERE tenant_id = $1 AND resource_type = 'field' \
             AND split_part(resource_key, '.', 2) = ANY($2)"
        ))
        .bind(fx.tid)
        .bind(NEW)
        .execute(&fx.pool)
        .await
        .unwrap();
    }
    sqlx::query("DELETE FROM field_definitions WHERE tenant_id = $1 AND api_name = ANY($2)")
        .bind(fx.tid)
        .bind(NEW)
        .execute(&fx.pool)
        .await
        .unwrap();
    sqlx::query("UPDATE field_definitions SET is_standard = false WHERE tenant_id = $1")
        .bind(fx.tid)
        .execute(&fx.pool)
        .await
        .unwrap();
}

/// The data part of the migration, as the migrator, for this tenant alone.
async fn migrate(fx: &Bare) {
    let block = MIGRATION.split("-- @backfill\n").nth(1).expect("marker");
    let every = "FOR t IN SELECT id FROM tenants LOOP";
    assert!(block.contains(every));
    let one = format!(
        "FOR t IN SELECT id FROM tenants WHERE id = '{}' LOOP",
        fx.tid
    );
    let mut tx = fx.pool.begin().await.unwrap();
    let sql = format!(
        "SET LOCAL ROLE vantegrate_migrator;\n{}",
        block.replace(every, &one)
    );
    sqlx::raw_sql(&sql).execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
}

async fn run(fx: &Bare, sql: &str, ids: &[Uuid]) {
    let mut q = sqlx::query(sql);
    for id in ids {
        q = q.bind(*id);
    }
    q.execute(&fx.pool).await.unwrap();
}

/// `(kind, key, mask)`.
type Grant<'a> = (&'a str, String, i32);

async fn grants(fx: &Bare, muting: bool, set: Uuid, list: &[Grant<'_>]) {
    let (table, column) = if muting {
        ("muting_permission_set_grants", "muting_permission_set_id")
    } else {
        ("permission_set_grants", "permission_set_id")
    };
    for (kind, key, mask) in list {
        sqlx::query(&format!(
            "INSERT INTO {table} (id, tenant_id, {column}, resource_type, resource_key, \
             actions_mask) VALUES ($1, $2, $3, $4, $5, $6)"
        ))
        .bind(Uuid::now_v7())
        .bind(fx.tid)
        .bind(set)
        .bind(*kind)
        .bind(key)
        .bind(*mask)
        .execute(&fx.pool)
        .await
        .unwrap();
    }
}

async fn set(fx: &Bare, list: &[Grant<'_>]) -> Uuid {
    let id = Uuid::now_v7();
    run(
        fx,
        "INSERT INTO permission_sets (id, tenant_id, key, label) \
         VALUES ($1, $2, 'm-' || replace($1::text, '-', ''), 'M')",
        &[id, fx.tid],
    )
    .await;
    grants(fx, false, id, list).await;
    id
}

/// A person holding `sets` directly; returns (email, token).
async fn person(fx: &Bare, sets: &[Uuid]) -> (String, String, Uuid) {
    let user = Uuid::now_v7();
    let email = format!("{}@example.test", base("mig-"));
    sqlx::query(
        "INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) \
         SELECT $1, $2, $3, password_hash, 'M', true FROM users WHERE tenant_id = $2 LIMIT 1",
    )
    .bind(user)
    .bind(fx.tid)
    .bind(&email)
    .execute(&fx.pool)
    .await
    .unwrap();
    for set in sets {
        run(
            fx,
            "INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id) \
             VALUES ($1, $2, $3, $4)",
            &[Uuid::now_v7(), fx.tid, user, *set],
        )
        .await;
    }
    let token = login(&fx.host, &email, &env("CONTRACT_PASSWORD")).await;
    (email, token, user)
}

/// A person who holds `member` through a group whose muting set takes `muted` away.
async fn muted_person(fx: &Bare, member: &[Grant<'_>], muted: &[Grant<'_>]) -> (String, String) {
    let (email, token, user) = person(fx, &[]).await;
    let member = set(fx, member).await;
    let [group, muting] = [(); 2].map(|_| Uuid::now_v7());
    run(
        fx,
        "INSERT INTO permission_set_groups (id, tenant_id, key, label) \
         VALUES ($1, $2, 'm-' || replace($1::text, '-', ''), 'M')",
        &[group, fx.tid],
    )
    .await;
    run(
        fx,
        "INSERT INTO permission_set_group_components (id, tenant_id, permission_set_group_id, \
         permission_set_id) VALUES ($1, $2, $3, $4)",
        &[Uuid::now_v7(), fx.tid, group, member],
    )
    .await;
    run(
        fx,
        "INSERT INTO user_permission_set_groups (id, tenant_id, user_id, \
         permission_set_group_id) VALUES ($1, $2, $3, $4)",
        &[Uuid::now_v7(), fx.tid, user, group],
    )
    .await;
    run(
        fx,
        "INSERT INTO muting_permission_sets (id, tenant_id, permission_set_group_id, key, label) \
         VALUES ($1, $2, $3, 'm-' || replace($1::text, '-', ''), 'M')",
        &[muting, fx.tid, group],
    )
    .await;
    grants(fx, true, muting, muted).await;
    (email, token)
}

async fn create(fx: &Bare, object: &str, data: Value) -> String {
    let path = format!("/api/v1/objects/{object}/records");
    let body = Some(json!({ "data": data }));
    let res = call(Method::POST, &fx.host, &path, Some(&fx.token), body).await;
    res.assert_status(201).body["id"]
        .as_str()
        .unwrap()
        .to_string()
}

/// The data of the record as `token` reads it.
async fn read(fx: &Bare, token: &str, object: &str, id: &str) -> Value {
    let path = format!("/api/v1/objects/{object}/records/{id}");
    let res = call(Method::GET, &fx.host, &path, Some(token), None).await;
    res.assert_status(200).body["data"].clone()
}

/// The names of `object` fields, as stored.
async fn names(fx: &Bare, object: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT f.api_name FROM field_definitions f JOIN object_definitions o \
         ON o.id = f.object_id WHERE f.tenant_id = $1 AND o.api_name = $2 ORDER BY 1",
    )
    .bind(fx.tid)
    .bind(object)
    .fetch_all(&fx.pool)
    .await
    .unwrap()
}

fn on(resource: &str, fields: &[String], mask: i32) -> Vec<Grant<'static>> {
    fields
        .iter()
        .map(|f| ("field", format!("{resource}.{f}"), mask))
        .collect()
}

fn object(resource: &str, mask: i32) -> Grant<'static> {
    ("object", resource.to_string(), mask)
}

fn field_of(key: &str, mask: i32) -> Grant<'static> {
    ("field", key.to_string(), mask)
}

/// `(person, object, what they miss)` of this tenant.
async fn listed(fx: &Bare) -> BTreeSet<(String, String, String)> {
    let slug: String = sqlx::query_scalar("SELECT slug FROM tenants WHERE id = $1")
        .bind(fx.tid)
        .fetch_one(&fx.pool)
        .await
        .unwrap();
    let rows: Vec<(String, String, String, String)> =
        sqlx::query_as(READERS).fetch_all(&fx.pool).await.unwrap();
    rows.into_iter()
        .filter(|(tenant, ..)| *tenant == slug)
        .map(|(_, person, object, misses)| (person, object, misses))
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_muting_set_hides_of_the_new_fields_what_it_hides_of_the_earlier_ones() {
    let fx = seeded().await;
    as_before(&fx).await;
    let (read_, edit) = (1, 4);
    let see = 1 | 16;
    let customer = names(&fx, "Customer").await;
    let price = |mask| {
        [
            object("products", see | edit),
            field_of("products.priceCents", mask),
        ]
    };
    let phone_muted = [field_of("customers.phone", read_)];
    let price_muted = [field_of("products.priceCents", read_)];

    let plain = set(&fx, &price(read_)).await;
    let (_, sees_both, _) = person(&fx, &[plain]).await;
    let (_, price_hidden) = muted_person(&fx, &price(read_), &price_muted).await;
    // Edit implies read: muting only the reading leaves an editor where it was.
    let (_, price_editor) = muted_person(&fx, &price(read_ | edit), &price_muted).await;
    let mut reads = on("customers", &customer, read_);
    reads.push(object("customers", see));
    let (_, phone_hidden) = muted_person(&fx, &reads, &phone_muted).await;
    let mut edits = on("customers", &customer, read_ | edit);
    edits.push(object("customers", see | edit));
    let (_, phone_editor) = muted_person(&fx, &edits, &phone_muted).await;

    migrate(&fx).await;

    let p = create(
        &fx,
        "Product",
        json!({ "Name": "P", "priceCents": 5, "costCents": 3 }),
    )
    .await;
    let c = create(
        &fx,
        "Customer",
        json!({ "Name": "C", "phone": "1", "city": "Rosario" }),
    )
    .await;
    for (token, sees) in [
        (&sees_both, true),
        (&price_hidden, false),
        (&price_editor, true),
    ] {
        let data = read(&fx, token, "Product", &p).await;
        for field in ["priceCents", "costCents"] {
            assert_eq!(data.get(field).is_some(), sees, "{field}: {data}");
        }
    }
    let data = read(&fx, &phone_hidden, "Customer", &c).await;
    for field in ["phone", "city", "province", "customerType"] {
        assert!(data.get(field).is_none(), "{field}: {data}");
    }
    let data = read(&fx, &phone_editor, "Customer", &c).await;
    assert_eq!(
        (data["phone"].as_str(), data["city"].as_str()),
        (Some("1"), Some("Rosario"))
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn who_covers_every_earlier_field_only_by_adding_sets_is_listed_and_gets_nothing() {
    let fx = seeded().await;
    as_before(&fx).await;
    let see = 1 | 16;
    let customer = names(&fx, "Customer").await;
    let (first, rest) = customer.split_at(3);
    let mut a = on("customers", first, 1);
    a.push(object("customers", see));
    let halves = [
        set(&fx, &a).await,
        set(&fx, &on("customers", rest, 1)).await,
    ];
    let split_price = [
        set(&fx, &[object("products", see | 4)]).await,
        set(&fx, &[field_of("products.priceCents", 1)]).await,
    ];
    let (split, split_token, _) = person(&fx, &halves).await;
    let (pricer, pricer_token, _) = person(&fx, &split_price).await;
    let mut all = on("customers", &customer, 1);
    all.push(object("customers", see));
    let whole = set(&fx, &all).await;
    person(&fx, &[whole, halves[0]]).await;

    let expected: BTreeSet<_> = [
        (
            split.clone(),
            "Customer".to_string(),
            "city (read), customerType (read), postalCode (read), province (read), \
             vatCondition (read)"
                .to_string(),
        ),
        (pricer.clone(), "Product".into(), "costCents (read)".into()),
    ]
    .into();
    // The same before and after the migration.
    assert_eq!(listed(&fx).await, expected);
    migrate(&fx).await;
    assert_eq!(listed(&fx).await, expected);

    let c = create(&fx, "Customer", json!({ "Name": "C", "city": "Rosario" })).await;
    let p = create(
        &fx,
        "Product",
        json!({ "Name": "P", "priceCents": 5, "costCents": 3 }),
    )
    .await;
    let data = read(&fx, &split_token, "Customer", &c).await;
    assert!(data.get("city").is_none(), "{data}");
    let data = read(&fx, &pricer_token, "Product", &p).await;
    assert_eq!(data["priceCents"], 5);
    assert!(data.get("costCents").is_none(), "{data}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_seed_leaves_a_standard_name_the_tenant_already_has_with_its_suffix() {
    let fx = seeded().await;
    sqlx::query("DELETE FROM field_definitions WHERE tenant_id = $1 AND api_name = 'brand'")
        .bind(fx.tid)
        .execute(&fx.pool)
        .await
        .unwrap();
    // The API refuses the suffix on a standard object today; older data may carry it.
    sqlx::query(
        "INSERT INTO field_definitions (id, tenant_id, object_id, api_name, label, kind) \
         SELECT $1, $2, id, 'brand__c', 'Marca propia', 'text' FROM object_definitions \
         WHERE tenant_id = $2 AND api_name = 'Product'",
    )
    .bind(Uuid::now_v7())
    .bind(fx.tid)
    .execute(&fx.pool)
    .await
    .unwrap();
    let res = fx.seed().await;
    assert_eq!(
        res.assert_status(200).body["fieldsInserted"],
        0,
        "{}",
        res.body
    );
    let id = by_name(&fx.host, &fx.token, "Product").await.body["id"]
        .as_str()
        .unwrap()
        .to_string();
    let path = format!("{ADMIN_PATH}/objects/{id}/fields");
    let fields = call(Method::GET, &fx.host, &path, Some(&fx.token), None).await;
    let named: Vec<&str> = fields.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|f| f["apiName"].as_str())
        .filter(|n| n.starts_with("brand"))
        .collect();
    assert_eq!(named, ["brand__c"]);
}
