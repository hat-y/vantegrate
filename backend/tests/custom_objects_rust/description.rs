//! What a standard object is (S27): the discovery schema says each field's section, hint, who
//! fills it and whether a create form asks for it, over the stored row.

use super::builtin::{Bare, by_name};
use super::*;

async fn schema(host: &str, t: &str, api: &str) -> Vec<Value> {
    let path = format!("/api/v1/objects/{api}/schema");
    let res = call(Method::GET, host, &path, Some(t), None).await;
    res.assert_status(200).body["fields"]["items"]
        .as_array()
        .unwrap()
        .clone()
}

fn named<'a>(fields: &'a [Value], api: &str) -> &'a Value {
    fields
        .iter()
        .find(|f| f["apiName"] == api)
        .unwrap_or_else(|| panic!("no field {api}: {fields:?}"))
}

/// `(label, section key, askOnCreate, systemFilled, help)`.
fn said(f: &Value) -> (&str, Option<&str>, bool, Option<&str>, Option<&str>) {
    (
        f["label"].as_str().unwrap(),
        f["section"]["key"].as_str(),
        f["askOnCreate"] == true,
        f["systemFilled"].as_str(),
        f["help"].as_str(),
    )
}

/// No presentation member at all: absent, not `null`.
fn assert_plain(f: &Value) {
    for member in ["section", "help", "systemFilled", "askOnCreate"] {
        assert!(f.get(member).is_none(), "{member}: {f}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_schema_of_a_standard_object_says_what_each_field_is() {
    let host = host("acme");
    let t = admin(&host).await;
    let product = schema(&host, &t, "Product").await;
    let general = |label| (label, Some("general"), false, None, None);
    assert_eq!(
        said(named(&product, "Name")),
        ("Nombre", Some("general"), true, None, None)
    );
    assert_eq!(said(named(&product, "sku")), general("SKU"));
    assert_eq!(
        said(named(&product, "slug")),
        ("Slug", Some("general"), false, Some("whenEmpty"), None)
    );
    assert_eq!(
        said(named(&product, "familyId")),
        (
            "Categoría",
            Some("general"),
            true,
            None,
            Some("Grupo del catálogo (ej. Inalámbricas).")
        )
    );
    assert_eq!(
        named(&product, "shortDescription")["help"],
        "Una línea para listados y búsqueda."
    );
    assert_eq!(
        said(named(&product, "priceCents")),
        ("Precio", Some("precio_costo"), true, None, None)
    );
    assert_eq!(
        said(named(&product, "stock")),
        ("Stock", Some("stock"), true, Some("afterCreate"), None)
    );
    assert_eq!(
        said(named(&product, "imageKeys")),
        ("Imágenes", Some("presentacion"), false, Some("files"), None)
    );
    // A section says its name and its place among the others.
    let section = |f: &str| named(&product, f)["section"].clone();
    assert_eq!(section("priceCents")["label"], "Precio y costo");
    let order_of = |f: &str| section(f)["order"].as_i64().unwrap();
    assert!(order_of("Name") < order_of("priceCents"));
    assert!(order_of("priceCents") < order_of("stock"));
    assert!(order_of("stock") < order_of("imageKeys"));

    let order = schema(&host, &t, "Order").await;
    assert_eq!(
        said(named(&order, "status")),
        ("Estado", Some("general"), false, Some("always"), None)
    );
    assert_eq!(
        said(named(&order, "customerId")),
        ("Cliente", Some("general"), true, None, None)
    );
    let customer = schema(&host, &t, "Customer").await;
    assert_eq!(
        said(named(&customer, "email")),
        ("Email", Some("contacto"), true, None, None)
    );
    assert_eq!(
        named(&customer, "direccion")["section"]["label"],
        "Dirección"
    );
    let category = schema(&host, &t, "Category").await;
    assert_eq!(
        said(named(&category, "slug")),
        ("Slug", Some("general"), true, None, None)
    );
}

/// A tenant of its own with the four objects and an administrator who reads every field.
async fn seeded() -> Bare {
    let fx = Bare::new().await;
    fx.seed().await.assert_status(200);
    sqlx::query(
        "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, \
         resource_key, actions_mask) \
         SELECT gen_random_uuid(), $1, s.id, g.resource_type, g.resource_key, bit_or(g.actions_mask) \
         FROM permission_sets s, permission_set_grants g \
         JOIN tenants a ON a.id = g.tenant_id AND a.slug = 'acme' \
         WHERE s.tenant_id = $1 AND g.resource_type IN ('object', 'field') \
         GROUP BY s.id, g.resource_type, g.resource_key \
         ON CONFLICT DO NOTHING",
    )
    .bind(fx.tid)
    .execute(&fx.pool)
    .await
    .unwrap();
    fx
}

async fn relabel(fx: &Bare, object: &str, field: &str, label: &str) {
    sqlx::query(
        "UPDATE field_definitions f SET label = $4 FROM object_definitions o \
         WHERE o.id = f.object_id AND f.tenant_id = $1 AND o.api_name = $2 AND f.api_name = $3",
    )
    .bind(fx.tid)
    .bind(object)
    .bind(field)
    .bind(label)
    .execute(&fx.pool)
    .await
    .unwrap();
}

async fn add_field(fx: &Bare, object: &str, api: &str, label: &str) {
    let id = by_name(&fx.host, &fx.token, object).await.body["id"]
        .as_str()
        .unwrap()
        .to_string();
    let body = json!({ "apiName": api, "label": label, "kind": "text", "config": {},
        "fieldAccess": [{ "permissionSetKey": "adm", "read": true, "edit": true }] });
    let path = format!("{ADMIN_PATH}/objects/{id}/fields");
    call(Method::POST, &fx.host, &path, Some(&fx.token), Some(body))
        .await
        .assert_status(201);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_stored_label_wins_unless_it_is_still_the_shipped_one() {
    let fx = seeded().await;
    for (field, stored) in [
        ("priceCents", "Price Cents"),
        ("familyId", "Familia"),
        ("shortDescription", "Descripción corta"),
        ("sku", "Código interno"),
    ] {
        relabel(&fx, "Product", field, stored).await;
    }
    relabel(&fx, "Order", "customerId", "Customer").await;
    let product = schema(&fx.host, &fx.token, "Product").await;
    let label = |f: &str| named(&product, f)["label"].clone();
    assert_eq!(label("priceCents"), "Precio");
    assert_eq!(label("familyId"), "Categoría");
    assert_eq!(label("shortDescription"), "Resumen");
    assert_eq!(label("sku"), "Código interno");
    assert_eq!(named(&product, "sku")["section"]["key"], "general");
    let order = schema(&fx.host, &fx.token, "Order").await;
    assert_eq!(named(&order, "customerId")["label"], "Cliente");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_field_of_the_tenant_keeps_its_own_definition() {
    let fx = seeded().await;
    // The tenant's `stock` is a text of its own, and `brand` is nobody's standard field.
    sqlx::query("DELETE FROM field_definitions WHERE tenant_id = $1 AND api_name = 'stock'")
        .bind(fx.tid)
        .execute(&fx.pool)
        .await
        .unwrap();
    add_field(&fx, "Product", "stock", "Depósito").await;
    add_field(&fx, "Product", "brand", "brand").await;
    let product = schema(&fx.host, &fx.token, "Product").await;
    for (field, label) in [("stock", "Depósito"), ("brand", "brand")] {
        assert_eq!(named(&product, field)["label"], label);
        assert_plain(named(&product, field));
    }

    // An object the tenant made has no presentation; its name, which nobody labelled, is in Spanish.
    let name = base("Plain");
    let made = json!({ "apiName": name, "label": name, "pluralLabel": name });
    call(
        Method::POST,
        &fx.host,
        &format!("{ADMIN_PATH}/objects"),
        Some(&fx.token),
        Some(made),
    )
    .await
    .assert_status(201);
    let api_name = format!("{name}__c");
    let own = schema(&fx.host, &fx.token, &api_name).await;
    assert_eq!(own[0]["label"], "Nombre");
    assert_plain(&own[0]);
    relabel(&fx, &api_name, "Name__c", "Razón social").await;
    let own = schema(&fx.host, &fx.token, &api_name).await;
    assert_eq!(own[0]["label"], "Razón social");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_schema_says_the_currency_a_new_product_takes_and_that_an_order_needs_a_customer() {
    let fx = seeded().await;
    let order = schema(&fx.host, &fx.token, "Order").await;
    assert_eq!(named(&order, "customerId")["required"], true);
    // What is stored is untouched: the rule is the order's own, not the field's.
    let admin = by_name(&fx.host, &fx.token, "Order").await;
    let id = admin.assert_status(200).body["id"].as_str().unwrap();
    let path = format!("{ADMIN_PATH}/objects/{id}/fields");
    let stored = call(Method::GET, &fx.host, &path, Some(&fx.token), None).await;
    let items = stored.assert_status(200).body["items"].as_array().unwrap();
    assert_eq!(named(items, "customerId")["required"], false);
    let currency = |fields: &[Value]| named(fields, "currency")["defaultValue"].clone();
    assert_eq!(
        currency(&schema(&fx.host, &fx.token, "Product").await),
        "ARS"
    );
    sqlx::query(
        "INSERT INTO tenant_settings (tenant_id, default_currency) VALUES ($1, 'USD') \
         ON CONFLICT (tenant_id) DO UPDATE SET default_currency = 'USD'",
    )
    .bind(fx.tid)
    .execute(&fx.pool)
    .await
    .unwrap();
    assert_eq!(
        currency(&schema(&fx.host, &fx.token, "Product").await),
        "USD"
    );
}
