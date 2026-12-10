//! The core system objects every tenant has (S27): Category, Customer, Product and Order, the
//! TS `BUILTIN_OBJECTS` dataset. They are `is_system` (cannot be disabled), their capability keys
//! are the plural `permission_resource` (`object/customers`, S21) and each carries the
//! auto-injected `Name` field. Category precedes Product (Product.familyId looks it up).
//! Order lines (product, qty, price snapshot) live in `order_items` (T56, migration 0024), not in
//! fields: the Order object keeps customer, status and notes.

use serde_json::{Value, json};

use crate::field_types::FieldKind;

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
        ..text("slug", "Slug", 80, 1)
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
            text("email", "Email", 120, 1),
            text("phone", "Teléfono", 40, 2),
            text("identificacion", "Identificación", 40, 3),
            text("direccion", "Dirección", 200, 4),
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
            text("slug", "Slug", 80, 2),
            lookup("familyId", "Categoría", "Category", 3),
            text("subcategory", "Tipo", 60, 4),
            text("shortDescription", "Resumen", 200, 5),
            text("longDescription", "Detalle", 2000, 6),
            status(7),
            field(
                "priceCents",
                "Precio",
                FieldKind::Number,
                Value::Null,
                json!({ "min": 0 }),
                8,
            ),
            field(
                "currency",
                "Moneda",
                FieldKind::Picklist,
                json!("ARS"),
                json!({ "options": currency_options }),
                9,
            ),
            field(
                "stock",
                "Stock",
                FieldKind::Number,
                json!(0),
                json!({ "min": 0 }),
                10,
            ),
            // Stock mínimo (ui-espanol-inicio S11): low stock = available stock <= this value;
            // 0 = no minimum (the product is never reported as low stock).
            field(
                "minStock",
                "Stock mínimo",
                FieldKind::Number,
                json!(0),
                json!({ "min": 0, "integer": true }),
                11,
            ),
            text("imageKeys", "Imágenes", 2000, 12),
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
            lookup("customerId", "Cliente", "Customer", 1),
            field(
                "status",
                "Estado",
                FieldKind::Picklist,
                json!("borrador"),
                json!({ "options": order_status }),
                2,
            ),
            text("notes", "Notas", 1000, 3),
        ],
    };
    vec![category, customer, product, order]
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
