//! The core system objects every tenant has (S27): Category, Customer, Product and Order, the
//! TS `BUILTIN_OBJECTS` dataset. They are `is_system` (cannot be disabled), their capability keys
//! are the plural `permission_resource` (`object/customers`, S21) and each carries the
//! auto-injected `Name` field. Category precedes Product (Product.familyId looks it up).
//! Order lines (product, qty, price snapshot) live in `order_items` (T56, migration 0024), not in
//! fields: the Order object keeps customer, status and notes.
//!
//! Each field also says here what it is ([`present`]); that is applied over the stored row when
//! it is read, so it needs no migration and a tenant's own field keeps its definition.

use serde_json::{Value, json};
use vantegrate_core_types::custom_objects::{FieldDefinition, FieldSection, SystemFill};

use crate::field_types::FieldKind;
use crate::names::is_builtin_field;

/// A section of the standard records: `(key, label, order)`.
type Section = (&'static str, &'static str, i32);

const GENERAL: Section = ("general", "General", 0);
const CONTACT: Section = ("contacto", "Contacto", 10);
const TAX: Section = ("datos_fiscales", "Datos fiscales", 20);
const ADDRESS: Section = ("direccion", "Dirección", 30);
const PRICE: Section = ("precio_costo", "Precio y costo", 40);
const STOCK: Section = ("stock", "Stock", 50);
const PRESENTATION: Section = ("presentacion", "Presentación", 60);

/// One explicit field of a system object (the `Name` field is added by the store).
#[derive(Debug, Clone)]
pub struct BuiltinField {
    pub api_name: &'static str,
    pub label: &'static str,
    pub kind: FieldKind,
    pub required: bool,
    pub default_value: Value,
    pub config: Value,
    pub display_order: i32,
    section: Section,
    help: Option<&'static str>,
    system_filled: Option<SystemFill>,
    ask_on_create: bool,
    /// A create needs it although the stored field does not say so: the object's own rule.
    needed: bool,
    /// Labels it was shipped with before, still stored in older tenants.
    former_labels: &'static [&'static str],
}

impl BuiltinField {
    fn in_section(self, section: Section) -> Self {
        Self { section, ..self }
    }

    fn help(self, help: &'static str) -> Self {
        Self {
            help: Some(help),
            ..self
        }
    }

    fn filled(self, when: SystemFill) -> Self {
        Self {
            system_filled: Some(when),
            ..self
        }
    }

    fn asked(self) -> Self {
        Self {
            ask_on_create: true,
            ..self
        }
    }

    fn needed(self) -> Self {
        Self {
            needed: true,
            ..self
        }
    }

    fn formerly(self, former_labels: &'static [&'static str]) -> Self {
        Self {
            former_labels,
            ..self
        }
    }
}

#[derive(Debug, Clone)]
pub struct BuiltinObject {
    pub api_name: &'static str,
    pub label: &'static str,
    pub plural_label: &'static str,
    pub description: &'static str,
    pub permission_resource: &'static str,
    pub fields: Vec<BuiltinField>,
}

fn field(
    api_name: &'static str,
    label: &'static str,
    kind: FieldKind,
    default_value: Value,
    config: Value,
    display_order: i32,
) -> BuiltinField {
    BuiltinField {
        api_name,
        label,
        kind,
        required: false,
        default_value,
        config,
        display_order,
        section: GENERAL,
        help: None,
        system_filled: None,
        ask_on_create: false,
        needed: false,
        former_labels: &[],
    }
}

fn text(api: &'static str, label: &'static str, max: u32, order: i32) -> BuiltinField {
    field(
        api,
        label,
        FieldKind::Text,
        Value::Null,
        json!({ "maxLength": max }),
        order,
    )
}

fn status(order: i32) -> BuiltinField {
    let options = json!({ "options": ["activo", "inactivo"] });
    field(
        "status",
        "Estado",
        FieldKind::Picklist,
        json!("activo"),
        options,
        order,
    )
}

fn lookup(api: &'static str, label: &'static str, target: &str, order: i32) -> BuiltinField {
    let config = json!({ "objectApiName": target });
    field(api, label, FieldKind::Lookup, Value::Null, config, order)
}

pub fn builtin_objects() -> Vec<BuiltinObject> {
    let currencies = [
        ("ARS", "ARS — Peso argentino"),
        ("USD", "USD — Dólar estadounidense"),
        ("EUR", "EUR — Euro"),
        ("BRL", "BRL — Real brasileño"),
        ("CLP", "CLP — Peso chileno"),
        ("UYU", "UYU — Peso uruguayo"),
        ("MXN", "MXN — Peso mexicano"),
    ];
    let currency_options: Vec<Value> = currencies
        .iter()
        .map(|(value, label)| json!({ "value": value, "label": label }))
        .collect();
    let category_slug = BuiltinField {
        required: true,
        ..text("slug", "Slug", 80, 1).asked()
    };
    let category = BuiltinObject {
        api_name: "Category",
        label: "Categoría",
        plural_label: "Categorías",
        description: "Categoría / familia del catálogo de productos",
        permission_resource: "categories",
        fields: vec![
            category_slug,
            text("description", "Descripción", 500, 2),
            field(
                "displayOrder",
                "Orden",
                FieldKind::Number,
                json!(0),
                json!({ "min": 0 }),
                3,
            ),
        ],
    };
    let customer = BuiltinObject {
        api_name: "Customer",
        label: "Cliente",
        plural_label: "Clientes",
        description: "Persona o empresa cliente del sistema",
        permission_resource: "customers",
        fields: vec![
            text("email", "Email", 120, 1).in_section(CONTACT).asked(),
            text("phone", "Teléfono", 40, 2).in_section(CONTACT).asked(),
            text("identificacion", "Identificación", 40, 3).in_section(TAX),
            text("direccion", "Dirección", 200, 4).in_section(ADDRESS),
            status(5),
            text("notas", "Notas", 1000, 6),
        ],
    };
    let product = BuiltinObject {
        api_name: "Product",
        label: "Producto",
        plural_label: "Productos",
        description: "Producto del catálogo",
        permission_resource: "products",
        fields: vec![
            text("sku", "SKU", 60, 1),
            // The catalog makes it from the name while nobody writes one.
            text("slug", "Slug", 80, 2).filled(SystemFill::WhenEmpty),
            lookup("familyId", "Categoría", "Category", 3)
                .formerly(&["Familia"])
                .help("Grupo del catálogo (ej. Inalámbricas).")
                .asked(),
            text("subcategory", "Tipo", 60, 4)
                .formerly(&["Subcategoría"])
                .help("Opcional. Afina dentro de la categoría (ej. Taladros)."),
            text("shortDescription", "Resumen", 200, 5)
                .formerly(&["Descripción corta"])
                .help("Una línea para listados y búsqueda.")
                .in_section(PRESENTATION),
            text("longDescription", "Detalle", 2000, 6)
                .formerly(&["Descripción larga"])
                .help("Texto completo de la ficha del producto.")
                .in_section(PRESENTATION),
            status(7),
            field(
                "priceCents",
                "Precio",
                FieldKind::Number,
                Value::Null,
                json!({ "min": 0 }),
                8,
            )
            .in_section(PRICE)
            .asked(),
            field(
                "currency",
                "Moneda",
                FieldKind::Picklist,
                json!("ARS"),
                json!({ "options": currency_options }),
                9,
            )
            .in_section(PRICE),
            field(
                "stock",
                "Stock",
                FieldKind::Number,
                json!(0),
                json!({ "min": 0 }),
                10,
            )
            .in_section(STOCK)
            .filled(SystemFill::AfterCreate)
            .asked(),
            // Stock mínimo (ui-espanol-inicio S11): low stock = available stock <= this value;
            // 0 = no minimum (the product is never reported as low stock).
            field(
                "minStock",
                "Stock mínimo",
                FieldKind::Number,
                json!(0),
                json!({ "min": 0, "integer": true }),
                11,
            )
            .in_section(STOCK),
            text("imageKeys", "Imágenes", 2000, 12)
                .in_section(PRESENTATION)
                .filled(SystemFill::Files),
        ],
    };
    let order_status = [
        "borrador",
        "confirmado",
        "enviado",
        "entregado",
        "cancelado",
    ];
    let order = BuiltinObject {
        api_name: "Order",
        label: "Pedido",
        plural_label: "Pedidos",
        description: "Pedido generado por un cliente",
        permission_resource: "orders",
        fields: vec![
            lookup("customerId", "Cliente", "Customer", 1)
                .asked()
                .needed(),
            field(
                "status",
                "Estado",
                FieldKind::Picklist,
                json!("borrador"),
                json!({ "options": order_status }),
                2,
            )
            .filled(SystemFill::Always),
            text("notes", "Notas", 1000, 3),
        ],
    };
    vec![category, customer, product, order]
}

/// The `Name` field every object gets; it is stored with the label `Name`.
fn name_field() -> BuiltinField {
    let name = field("Name", "Nombre", FieldKind::Text, Value::Null, json!({}), 0);
    name.asked()
}

/// The label of the `Name` of an object the tenant made, unless somebody changed it.
pub fn present_own(stored: &mut FieldDefinition) {
    let name = name_field();
    if is_builtin_field(&stored.api_name) && shipped_label(&name, &stored.label) {
        stored.label = name.label.to_string();
    }
}

/// Says what a field of a system object is: nothing for a field that is not the standard one of
/// that name and kind. The stored label stays unless it is still one the system wrote.
pub fn present(object_api_name: &str, stored: &mut FieldDefinition) {
    let Some(object) = builtin_objects()
        .into_iter()
        .find(|o| o.api_name == object_api_name)
    else {
        return;
    };
    let Some(spec) = object
        .fields
        .into_iter()
        .chain([name_field()])
        .find(|f| f.api_name == stored.api_name && f.kind.as_str() == stored.kind)
    else {
        return;
    };
    if shipped_label(&spec, &stored.label) {
        stored.label = spec.label.to_string();
    }
    let (key, label, order) = spec.section;
    stored.section = Some(FieldSection {
        key: key.to_string(),
        label: label.to_string(),
        order,
    });
    stored.help = spec.help.map(str::to_string);
    stored.system_filled = spec.system_filled;
    stored.ask_on_create = spec.ask_on_create.then_some(true);
    stored.required |= spec.needed;
}

/// A label nobody chose: the api name, its words (`priceCents` -> `Price Cents`, and for a
/// lookup `customerId` -> `Customer`) or a label shipped before.
fn shipped_label(spec: &BuiltinField, label: &str) -> bool {
    let mut words = String::new();
    for (i, c) in spec.api_name.chars().enumerate() {
        if i == 0 {
            words.extend(c.to_uppercase());
            continue;
        }
        if c.is_ascii_uppercase() {
            words.push(' ');
        }
        words.push(c);
    }
    label == spec.api_name
        || label == words
        || words.strip_suffix(" Id") == Some(label)
        || spec.former_labels.contains(&label)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::field_types::{validate_config, validate_value};
    use crate::names::{field_api_name, is_builtin_field};

    #[test]
    fn the_four_core_objects_exist_in_dependency_order() {
        let objects = builtin_objects();
        let names: Vec<_> = objects.iter().map(|o| o.api_name).collect();
        assert_eq!(names, ["Category", "Customer", "Product", "Order"]);
        let resources: Vec<_> = objects.iter().map(|o| o.permission_resource).collect();
        assert_eq!(resources, ["categories", "customers", "products", "orders"]);
        let total: usize = objects.iter().map(|o| o.fields.len()).sum();
        assert_eq!(total, 3 + 6 + 12 + 3);
        // Lines live in `order_items` (T56): the Order keeps no product/qty field.
        let order = objects.iter().find(|o| o.api_name == "Order").unwrap();
        let fields: Vec<_> = order.fields.iter().map(|f| f.api_name).collect();
        assert_eq!(fields, ["customerId", "status", "notes"]);
    }

    #[test]
    fn every_seeded_field_is_valid_under_its_own_strategy() {
        for object in builtin_objects() {
            for f in &object.fields {
                let stored = field_api_name(f.api_name, true).expect(f.api_name);
                assert!(!is_builtin_field(&stored), "{}", f.api_name);
                let config = validate_config(f.kind, &f.config)
                    .unwrap_or_else(|e| panic!("{}.{}: {e}", object.api_name, f.api_name));
                validate_value(f.kind, &config, false, &f.default_value)
                    .unwrap_or_else(|e| panic!("{}.{} default: {e}", object.api_name, f.api_name));
            }
        }
    }
}
