//! What the model reads about an object, from the one description of `objects::describe`: its
//! fields, what the person may do with its records, and for an order its lines and steps. Also how
//! a refusal of the shared write path is told, with the words of the screens, so VantiOS says what
//! is missing or not permitted instead of proposing what will fail.

use serde_json::{Value, json};
use vantegrate_core_metadata::field_types::FieldKind;
use vantegrate_core_metadata::records::payload_key;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::ObjectRow;
use vantegrate_core_types::custom_objects::{FieldDefinition, SystemFill};
use vantegrate_core_types::grants::{Action, ResourceType};

use super::actions_catalog;
use super::model_values;
use super::tools::Failed;
use crate::capability::Principal;
use crate::custom_fields::field_list;
use crate::error::ApiError;
use crate::objects::describe;
use crate::orders::{self, OrderAction, next_status};
use crate::records::field_allowed;

const STATUSES: [&str; 5] = [
    "borrador",
    "confirmado",
    "enviado",
    "entregado",
    "cancelado",
];

/// The active fields of an object the person may read, in the order of the record's sections.
pub(super) async fn fields_of(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
) -> Result<Vec<FieldDefinition>, ApiError> {
    let mut list = field_list(tx, object, true).await?;
    describe(tx, principal, object, &mut list).await?;
    list.items
        .sort_by_key(|f| f.section.as_ref().map_or(0, |s| s.order));
    Ok(list.items)
}

/// A field as the model reads it: its description, with absent members left out.
fn described_field(fields: &[FieldDefinition], field: &FieldDefinition, kind: FieldKind) -> Value {
    let money = model_values::is_money(fields, field);
    let mut out = json!({
        "campo": model_values::model_key(fields, field),
        "tipo": if money { "Dinero en pesos".to_string() } else { format!("{kind:?}") },
        "etiqueta": field.label,
        "obligatorio": field.required,
        "editable": field.editable == Some(true),
    });
    if let Some(section) = &field.section {
        out["seccion"] = json!(section.label);
    }
    let asked = field.ask_on_create == Some(true)
        || (field.required && field.ask_on_create.is_none() && field.system_filled.is_none());
    if asked {
        out["se_pide_al_crear"] = json!(true);
    }
    if !field.default_value.is_null() {
        out["valor_por_defecto"] = field.default_value.clone();
    }
    if field.config.get("options").is_some() {
        out["opciones"] = json!(model_values::option_labels(field));
    }
    if let Some(help) = &field.help {
        out["ayuda"] = json!(help);
    }
    if let Some(fill) = field.system_filled {
        out["lo_completa_el_sistema"] = json!(match fill {
            SystemFill::Always => "siempre",
            SystemFill::AfterCreate => "solo al crear",
            SystemFill::WhenEmpty => "si queda vacío",
            SystemFill::Files => "al subir archivos",
            SystemFill::ByAction => "lo pide una acción",
        });
    }
    out
}

/// The word of the permission-set editor for an object action.
fn action_word(action: Action) -> &'static str {
    match action {
        Action::Create => "Crear",
        Action::Edit => "Editar",
        Action::Delete => "Eliminar",
        _ => "Leer",
    }
}

/// What the person lacks to have VantiOS run `tool` with `action` on the object, in the editor's
/// words; `None` when nothing.
pub(super) fn missing_for(
    principal: &Principal,
    object: &ObjectRow,
    tool: &str,
    action: Action,
) -> Option<String> {
    let mut missing = Vec::new();
    if principal
        .require(ResourceType::Object, &object.permission_resource, action)
        .is_err()
    {
        missing.push(format!(
            "«{}» en {}",
            action_word(action),
            object.dto().plural_label
        ));
    }
    if let Some(spec) = actions_catalog::find(tool)
        && !spec.grant_held_by_caps(&principal.capabilities)
    {
        missing.push(format!("«{}» de VantiOS", spec.label));
    }
    (!missing.is_empty()).then(|| format!("falta {} (Conjuntos de permisos).", missing.join(" y ")))
}

/// The editor's name of the grant of a step.
fn step_word(action: OrderAction) -> &'static str {
    match action {
        OrderAction::Confirm | OrderAction::Rollback => "Confirmar pedidos",
        OrderAction::Ship | OrderAction::Deliver => "Despachar pedidos",
        _ => "Cancelar pedidos",
    }
}

/// The steps of an order, read from its state machine; what each asks, from the catalogue.
fn steps(principal: &Principal) -> Value {
    let all = [
        (OrderAction::Confirm, "confirmar", "orders.confirm"),
        (OrderAction::Ship, "enviar", "orders.ship"),
        (OrderAction::Deliver, "entregar", "orders.deliver"),
        (OrderAction::Cancel, "cancelar", "orders.cancel"),
        (
            OrderAction::Rollback,
            "volver a borrador",
            "orders.rollback",
        ),
    ];
    let list: Vec<Value> = all
        .into_iter()
        .map(|(action, name, tool)| {
            let from: Vec<&str> = STATUSES
                .into_iter()
                .filter(|s| next_status(action, s).is_some())
                .collect();
            let held = actions_catalog::find(tool)
                .is_some_and(|a| a.capability.held_by_caps(&principal.capabilities));
            json!({
                "paso": name,
                "desde": from,
                "queda": from.first().and_then(|s| next_status(action, s)),
                "permiso": step_word(action),
                "la_persona_lo_tiene": held,
            })
        })
        .collect();
    Value::Array(list)
}

/// The whole description of an object for the model.
pub(super) fn object_description(
    principal: &Principal,
    object: &ObjectRow,
    fields: &[FieldDefinition],
) -> Value {
    let described: Vec<Value> = fields
        .iter()
        // A stored kind the code does not know cannot be written, so it is not offered.
        .filter_map(|f| FieldKind::parse(&f.kind).map(|kind| described_field(fields, f, kind)))
        .collect();
    let mut actions = serde_json::Map::new();
    for (name, tool, action) in [
        ("crear", "records.create", Action::Create),
        ("editar", "records.update", Action::Edit),
        ("borrar", "records.delete", Action::Delete),
    ] {
        let said = missing_for(principal, object, tool, action)
            .map_or_else(|| "Sí".to_string(), |m| format!("No: {m}"));
        actions.insert(name.to_string(), Value::String(said));
    }
    if orders::is_order(object) {
        // Creating an order and changing its products are their own action.
        for (name, action) in [
            ("crear", Action::Create),
            ("cambiar_productos", Action::Edit),
        ] {
            let said = missing_for(principal, object, "orders.write", action)
                .map_or_else(|| "Sí".to_string(), |m| format!("No: {m}"));
            actions.insert(name.to_string(), Value::String(said));
        }
    }
    let mut out = json!({
        "objeto": object.api_name,
        "campos": described,
        "acciones": actions,
    });
    if orders::is_order(object) {
        out["productos"] = json!(
            "Con orders.write un pedido se crea con sus productos y la cantidad de cada uno (`items`), y en borrador se pueden agregar, cambiar y quitar (`lines`)."
        );
        out["pasos"] = steps(principal);
    }
    out
}

/// The label of a field a refusal points at; `None` for one the person may not read.
fn label_at(
    principal: &Principal,
    object: &ObjectRow,
    fields: &[FieldDefinition],
    pointer: &str,
) -> Option<String> {
    let key = pointer.rsplit('/').next().unwrap_or_default();
    fields
        .iter()
        .find(|f| payload_key(&f.api_name) == key)
        .filter(|_| field_allowed(&principal.capabilities, object, key, Action::Read))
        .map(|f| format!("«{}»", f.label))
}

fn listed(mut names: Vec<String>) -> String {
    names.dedup();
    names.join(", ")
}

/// Why the shared write path refused a proposal, as the model tells it to the person.
pub(super) fn explain(
    principal: &Principal,
    object: &ObjectRow,
    fields: &[FieldDefinition],
    action: Action,
    e: ApiError,
) -> Failed {
    let label = |pointer: &str| label_at(principal, object, fields, pointer);
    let named = |pointer: &str| label(pointer).unwrap_or_else(|| "un dato".to_string());
    let first = e
        .errors
        .first()
        .map(|f| f.pointer.clone())
        .unwrap_or_default();
    let said = match e.code {
        "FIELD_PERMISSION" => format!(
            "No se puede proponer: falta el permiso «Editar» de {} (Conjuntos de permisos).",
            listed(
                e.errors
                    .iter()
                    .map(|f| label(&f.pointer)
                        .unwrap_or_else(|| "un dato que la persona no puede ver".to_string()))
                    .collect()
            )
        ),
        "FORBIDDEN" => format!(
            "No se puede proponer: falta «{}» en {} (Conjuntos de permisos).",
            action_word(action),
            object.dto().plural_label
        ),
        "VALIDATION_ERROR" => {
            let mut missing = Vec::new();
            let mut wrong = Vec::new();
            for f in &e.errors {
                let detail = f.detail.as_str();
                if detail.contains("is required")
                    || detail.contains("required to create")
                    || detail.contains("at least 1 characters")
                {
                    missing.push(named(&f.pointer));
                    continue;
                }
                let options = fields
                    .iter()
                    .find(|x| {
                        f.pointer
                            .ends_with(&format!("/{}", payload_key(&x.api_name)))
                    })
                    .map(model_values::option_labels)
                    .filter(|o| !o.is_empty() && label(&f.pointer).is_some());
                wrong.push(match options {
                    Some(o) => format!(
                        "{} tiene que ser una de: {}",
                        named(&f.pointer),
                        o.join(", ")
                    ),
                    None => format!("{} no tiene un valor válido", named(&f.pointer)),
                });
            }
            if !missing.is_empty() {
                wrong.insert(
                    0,
                    format!("Falta: {}", listed(missing).replace(['«', '»'], "")),
                );
            }
            format!("No se puede proponer. {}.", wrong.join(". "))
        }
        "DUPLICATE_VALUE" => format!("Ya hay otro registro con ese valor en {}.", named(&first)),
        "LOOKUP_TARGET_MISSING" => {
            format!("No encontré el registro elegido en {}.", named(&first))
        }
        "UNKNOWN_FIELD" => {
            "Ese objeto no tiene uno de esos campos: mirá meta.describe_object.".to_string()
        }
        "READ_ONLY_FIELD" => {
            format!("{} lo completa el sistema, no se carga.", named(&first))
        }
        "ORDER_EMPTY" => "El pedido tiene que quedar con al menos un producto.".to_string(),
        "INVALID_STATE_TRANSITION" => {
            "Los productos de un pedido se cambian solo cuando está en borrador.".to_string()
        }
        "STOCK_INSUFFICIENT" => "No hay stock suficiente para agregar esa cantidad.".to_string(),
        "ORDER_CURRENCY_MISMATCH" | "RECORD_NOT_FOUND" => e.detail,
        // The duplicate notices are written for the person.
        _ if e.status == axum::http::StatusCode::CONFLICT => e.detail,
        _ => return Failed::from(e),
    };
    Failed::new(&said)
}
