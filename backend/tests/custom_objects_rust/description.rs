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
        ("Imágenes", Some("stock"), false, Some("files"), None)
    );
    // A section says its name and its place among the others.
    let section = |f: &str| named(&product, f)["section"].clone();
    assert_eq!(section("priceCents")["label"], "Precio y costo");
    let order_of = |f: &str| section(f)["order"].as_i64().unwrap();
    assert!(order_of("Name") < order_of("priceCents"));
    assert!(order_of("priceCents") < order_of("stock"));
    assert_eq!(order_of("stock"), order_of("imageKeys"));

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
        ("Correo", Some("contacto"), true, None, None)
    );
    assert_eq!(
        named(&customer, "direccion")["section"]["label"],
        "Dirección"
    );
    let category = schema(&host, &t, "Category").await;
    // The server makes it from the name (S26).
    assert_eq!(
        said(named(&category, "slug")),
        ("Slug", Some("general"), false, Some("whenEmpty"), None)
    );
}

/// A tenant of its own with the four objects and an administrator who reads every field.
pub(super) async fn seeded() -> Bare {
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
    add_field(&fx, "Product", "warranty", "warranty").await;
    // A standard name is the tenant's own when the tenant made the field.
    sqlx::query("DELETE FROM field_definitions WHERE tenant_id = $1 AND api_name = 'brand'")
        .bind(fx.tid)
        .execute(&fx.pool)
        .await
        .unwrap();
    add_field(&fx, "Product", "brand", "Marca propia").await;
    let product = schema(&fx.host, &fx.token, "Product").await;
    for (field, label) in [
        ("stock", "Depósito"),
        ("warranty", "warranty"),
        ("brand", "Marca propia"),
    ] {
        assert_eq!(named(&product, field)["label"], label);
        assert_plain(named(&product, field));
    }

    // Nobody says through the API that a field is the platform's.
    let id = by_name(&fx.host, &fx.token, "Product").await.body["id"]
        .as_str()
        .unwrap()
        .to_string();
    let body = json!({ "apiName": "claimed", "label": "C", "kind": "text", "isStandard": true });
    let path = format!("{ADMIN_PATH}/objects/{id}/fields");
    let res = call(Method::POST, &fx.host, &path, Some(&fx.token), Some(body)).await;
    res.assert_status(400);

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

/// `(label, kind, section label, options, default, askOnCreate, systemFilled)`.
fn standard(
    f: &Value,
) -> (
    &str,
    &str,
    &str,
    Vec<String>,
    Option<&str>,
    bool,
    Option<&str>,
) {
    (
        f["label"].as_str().unwrap(),
        f["kind"].as_str().unwrap(),
        f["section"]["label"]
            .as_str()
            .unwrap_or_else(|| panic!("no section: {f}")),
        f["config"]["options"]
            .as_array()
            .map(|o| {
                let text = |v: &Value| {
                    v.as_str()
                        .or_else(|| v["label"].as_str())
                        .map(str::to_owned)
                };
                o.iter().map(|v| text(v).unwrap()).collect()
            })
            .unwrap_or_default(),
        f["defaultValue"].as_str(),
        f["askOnCreate"] == true,
        f["systemFilled"].as_str(),
    )
}

const PROVINCES: [&str; 24] = [
    "Buenos Aires",
    "Catamarca",
    "Chaco",
    "Chubut",
    "Ciudad Autónoma de Buenos Aires",
    "Córdoba",
    "Corrientes",
    "Entre Ríos",
    "Formosa",
    "Jujuy",
    "La Pampa",
    "La Rioja",
    "Mendoza",
    "Misiones",
    "Neuquén",
    "Río Negro",
    "Salta",
    "San Juan",
    "San Luis",
    "Santa Cruz",
    "Santa Fe",
    "Santiago del Estero",
    "Tierra del Fuego",
    "Tucumán",
];

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_new_tenant_has_the_standard_fields_of_orders_clients_and_products() {
    let fx = seeded().await;
    let order = schema(&fx.host, &fx.token, "Order").await;
    let is = |fields: &[Value],
              api: &str,
              want: (&str, &str, &str, &[&str], Option<&str>, bool, Option<&str>)| {
        let got = standard(named(fields, api));
        let want = (
            want.0,
            want.1,
            want.2,
            want.3
                .iter()
                .map(|o| o.to_string())
                .collect::<Vec<String>>(),
            want.4,
            want.5,
            want.6,
        );
        assert_eq!(got, want, "{api}");
    };
    is(
        &order,
        "deliveryDate",
        (
            "Fecha de entrega",
            "date",
            "Entrega",
            &[],
            None,
            false,
            None,
        ),
    );
    is(
        &order,
        "deliveryMethod",
        (
            "Forma de entrega",
            "picklist",
            "Entrega",
            &["Retiro", "Envío"],
            None,
            false,
            None,
        ),
    );
    is(
        &order,
        "deliveryAddress",
        (
            "Dirección de entrega",
            "text",
            "Entrega",
            &[],
            None,
            false,
            Some("whenEmpty"),
        ),
    );
    let ways = [
        "Efectivo",
        "Transferencia",
        "Tarjeta de débito",
        "Tarjeta de crédito",
        "Mercado Pago",
        "Cheque",
        "Cuenta corriente",
    ];
    is(
        &order,
        "paymentMethod",
        (
            "Forma de pago",
            "picklist",
            "Pago",
            &ways,
            None,
            false,
            None,
        ),
    );
    is(
        &order,
        "paymentStatus",
        (
            "Estado del pago",
            "picklist",
            "Pago",
            &["Pendiente", "Parcial", "Pagado"],
            Some("Pendiente"),
            false,
            None,
        ),
    );
    let origins = [
        "WhatsApp",
        "Instagram",
        "Web",
        "Mostrador",
        "Teléfono",
        "Correo",
        "Otro",
    ];
    is(
        &order,
        "origin",
        ("Origen", "picklist", "General", &origins, None, false, None),
    );
    let reasons = [
        "El cliente se arrepintió",
        "Falta de stock",
        "Error de carga",
        "Otro",
    ];
    is(
        &order,
        "cancelReason",
        (
            "Motivo de cancelación",
            "picklist",
            "General",
            &reasons,
            None,
            false,
            Some("byAction"),
        ),
    );

    let customer = schema(&fx.host, &fx.token, "Customer").await;
    is(
        &customer,
        "customerType",
        (
            "Tipo",
            "picklist",
            "Datos fiscales",
            &["Persona", "Empresa"],
            None,
            true,
            None,
        ),
    );
    let vat = [
        "Consumidor final",
        "Responsable inscripto",
        "Monotributista",
        "Exento",
    ];
    is(
        &customer,
        "vatCondition",
        (
            "Condición frente al IVA",
            "picklist",
            "Datos fiscales",
            &vat,
            None,
            false,
            None,
        ),
    );
    is(
        &customer,
        "city",
        ("Localidad", "text", "Dirección", &[], None, false, None),
    );
    is(
        &customer,
        "province",
        (
            "Provincia",
            "picklist",
            "Dirección",
            &PROVINCES,
            None,
            false,
            None,
        ),
    );
    is(
        &customer,
        "postalCode",
        ("Código postal", "text", "Dirección", &[], None, false, None),
    );

    let product = schema(&fx.host, &fx.token, "Product").await;
    is(
        &product,
        "costCents",
        ("Costo", "number", "Precio y costo", &[], None, false, None),
    );
    let rates = ["21 %", "10,5 %", "27 %", "0 %"];
    is(
        &product,
        "vatRate",
        (
            "Alícuota de IVA",
            "picklist",
            "Precio y costo",
            &rates,
            None,
            false,
            None,
        ),
    );
    let units = ["Unidad", "Kilogramo", "Metro", "Litro", "Caja", "Pack"];
    is(
        &product,
        "unit",
        (
            "Unidad de medida",
            "picklist",
            "Stock y presentación",
            &units,
            None,
            false,
            None,
        ),
    );
    is(
        &product,
        "brand",
        ("Marca", "text", "General", &[], None, false, None),
    );
    is(
        &product,
        "barcode",
        (
            "Código de barras",
            "text",
            "Stock y presentación",
            &[],
            None,
            false,
            None,
        ),
    );
    // Fields of one section follow each other in the order the record shows them.
    let at = |f: &str| named(&order, f)["section"]["order"].as_i64().unwrap();
    assert!(at("Name") < at("deliveryDate") && at("deliveryDate") < at("paymentMethod"));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_field_of_the_tenant_is_not_filled_by_the_rules_of_orders() {
    let fx = seeded().await;
    sqlx::query(
        "DELETE FROM field_definitions WHERE tenant_id = $1 \
         AND api_name IN ('paymentStatus', 'cancelReason')",
    )
    .bind(fx.tid)
    .execute(&fx.pool)
    .await
    .unwrap();
    add_field(&fx, "Order", "paymentStatus", "Cobro").await;
    add_field(&fx, "Order", "cancelReason", "Comentario de baja").await;
    let records = |object: &str| format!("/api/v1/objects/{object}/records");
    let post = |object: &'static str, body: Value| {
        let path = records(object);
        let (host, token) = (fx.host.clone(), fx.token.clone());
        async move {
            let res = call(Method::POST, &host, &path, Some(&token), Some(body)).await;
            res.assert_status(201).body.clone()
        }
    };
    let customer = post("Customer", json!({ "data": { "Name": "C" } })).await;
    let product = post("Product", json!({ "data": { "Name": "P" } })).await;
    let order = post(
        "Order",
        json!({ "data": { "Name": "O", "customerId": customer["id"], "cancelReason": "mía" },
            "items": [{ "productId": product["id"], "qty": 1 }] }),
    )
    .await;
    assert_eq!(order["data"]["cancelReason"], "mía");
    assert!(order["data"].get("paymentStatus").is_none(), "{order}");
    let path = format!(
        "{}/{}/actions/cancel",
        records("Order"),
        order["id"].as_str().unwrap()
    );
    // Cancelling asks its own grant (sellium-records S19).
    sqlx::query(
        "INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, \
         resource_key, actions_mask) \
         SELECT gen_random_uuid(), tenant_id, id, 'tool', 'sellium-orders-cancel', 1024 \
         FROM permission_sets WHERE tenant_id = $1 ON CONFLICT DO NOTHING",
    )
    .bind(fx.tid)
    .execute(&fx.pool)
    .await
    .unwrap();
    let body = Some(json!({ "cancelReason": "Otro" }));
    let res = call(Method::POST, &fx.host, &path, Some(&fx.token), body).await;
    res.assert_problem(400, "VALIDATION_ERROR");
}

/// `(askOnCreate, formOrder, formSpan)`.
fn laid(f: &Value) -> (Option<bool>, Option<i64>, Option<i64>) {
    (
        f["askOnCreate"].as_bool(),
        f["formOrder"].as_i64(),
        f["formSpan"].as_i64(),
    )
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_schema_says_how_a_form_lays_a_standard_record() {
    let fx = seeded().await;
    let order = schema(&fx.host, &fx.token, "Order").await;
    // The system names an order with its number and moves its state: no window asks for them.
    for field in ["Name", "status"] {
        let f = named(&order, field);
        assert_eq!(f["systemFilled"], "always", "{f}");
        assert_eq!(f["askOnCreate"], false, "{f}");
    }
    assert_eq!(named(&order, "Name")["required"], false);
    assert_eq!(
        laid(named(&order, "deliveryMethod")),
        (None, Some(4), Some(6))
    );
    assert_eq!(
        laid(named(&order, "deliveryDate")),
        (None, Some(5), Some(6))
    );
    assert_eq!(laid(named(&order, "paymentMethod")).0, None);
    assert_eq!(
        laid(named(&order, "customerId")),
        (Some(true), None, Some(12))
    );

    let customer = schema(&fx.host, &fx.token, "Customer").await;
    assert_eq!(
        laid(named(&customer, "customerType")),
        (Some(true), Some(-1), Some(12))
    );
    assert_eq!(
        laid(named(&customer, "phone")),
        (Some(true), Some(1), Some(6))
    );
    assert_eq!(
        laid(named(&customer, "email")),
        (Some(true), Some(2), Some(6))
    );
    assert_eq!(named(&customer, "email")["label"], "Correo");
    assert_eq!(named(&customer, "direccion")["label"], "Calle y número");
    assert_eq!(named(&customer, "status")["askOnCreate"], false);
    for (field, span) in [("city", 5), ("province", 4), ("postalCode", 3)] {
        assert_eq!(named(&customer, field)["formSpan"], span, "{field}");
    }

    let product = schema(&fx.host, &fx.token, "Product").await;
    let slug = named(&product, "slug");
    assert_eq!(slug["systemFilled"], "whenEmpty");
    assert_eq!(slug["askOnCreate"], false);
    assert_eq!(named(&product, "status")["askOnCreate"], false);
    assert_eq!(
        laid(named(&product, "priceCents")),
        (Some(true), Some(1), Some(3))
    );
    assert_eq!(named(&product, "brand")["section"]["key"], "general");
    for field in ["stock", "unit", "shortDescription"] {
        let section = &named(&product, field)["section"];
        assert_eq!(section["label"], "Stock y presentación", "{field}");
    }
    let category = schema(&fx.host, &fx.token, "Category").await;
    let slug = named(&category, "slug");
    assert_eq!(slug["required"], false);
    assert_eq!(slug["systemFilled"], "whenEmpty");
    assert_eq!(slug["askOnCreate"], false);
}

/// S26: nobody writes the slug of a category; an existing one stays.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_category_without_slug_gets_one_from_its_name() {
    let fx = seeded().await;
    let path = "/api/v1/objects/Category/records";
    let post = |data: Value| {
        call(
            Method::POST,
            &fx.host,
            path,
            Some(&fx.token),
            Some(json!({ "data": data })),
        )
    };
    let made = post(json!({ "Name": "Herramientas Eléctricas" })).await;
    made.assert_status(201);
    assert_eq!(made.body["data"]["slug"], "herramientas-electricas");
    let given = post(json!({ "Name": "Otra", "slug": "propia" })).await;
    assert_eq!(given.assert_status(201).body["data"]["slug"], "propia");
    let patch = format!("{path}/{}", made.body["id"].as_str().unwrap());
    let body = Some(json!({ "data": { "Name": "Cambiada" } }));
    let res = call(Method::PATCH, &fx.host, &patch, Some(&fx.token), body).await;
    assert_eq!(
        res.assert_status(200).body["data"]["slug"],
        "herramientas-electricas"
    );
}
