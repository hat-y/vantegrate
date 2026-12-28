//! The catalogue of VantiOS write actions (T14, S11/S12): the single source of truth for the key
//! of each action, the app it belongs to, its Spanish label and description, its group, the REST
//! capability the screen requires (as data), whether it can be undone and its risk note.
//!
//! Setup > VantiOS lists it (`GET /admin/vantios/actions`) and validates `enabledActions` against
//! it; migration 0049 repeats the keys in the `ai_actions_valid` CHECK (a test keeps both equal).
//! The run catalogue offers a write tool only when the person holds the capability AND the tenant
//! enabled the action (`vantios::catalog`, re-asked at confirm time in `actions`).

use crate::orders::{OrderAction, step_grant};
use vantegrate_core_types::chat::{
    TOOL_CLOSE, TOOL_RETURN_CONTROL, TOOL_TAKE_CONTROL, TOOL_TRANSFER,
};
use vantegrate_core_types::grants::{
    Action, CapabilitySet, Grant, ResourceType, SETUP_KEY, TOOL_SELLIUM_IMPORT,
};
use vantegrate_core_types::vantios::{
    TOOL_ARCONTE_APPROVE, TOOL_ARCONTE_EDIT_FIELDS, TOOL_ARCONTE_EXPORT, TOOL_ARCONTE_REPROCESS,
    TOOL_CONSOLE_ASSIGN, TOOL_CONSOLE_CLOSE, TOOL_CONSOLE_REOPEN, TOOL_CONSOLE_RETURN_CONTROL,
    TOOL_CONSOLE_TAKE_CONTROL, TOOL_ORDERS_CANCEL, TOOL_ORDERS_CONFIRM, TOOL_ORDERS_DELIVER,
    TOOL_ORDERS_ROLLBACK, TOOL_ORDERS_SHIP, TOOL_ORDERS_WRITE, TOOL_RECORDS_CREATE,
    TOOL_RECORDS_DELETE, TOOL_RECORDS_RESTORE, TOOL_RECORDS_UPDATE, TOOL_USERS_CREATE,
    TOOL_VANTIOS_IMPORT, VantiosActionGroup,
};

/// What the REST route of the screen asks of the person.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RequiredCapability {
    pub resource_type: ResourceType,
    /// `None` = any object (records actions work on whichever object the record belongs to).
    pub resource_key: Option<&'static str>,
    pub action: Action,
    /// An object grant the route also asks (`orders.rollback` needs its step grant AND
    /// `orders:modify_all`); `None` for every other action.
    pub also: Option<(&'static str, Action)>,
    /// Another action on the same resource that is enough too (`orders.write` creates or edits).
    pub or: Option<Action>,
}

impl RequiredCapability {
    /// `resource:action` as Setup shows it (`<objeto>` stands for any object).
    pub fn label(&self) -> String {
        let key = self.resource_key.unwrap_or("<objeto>");
        let prefix = match self.resource_type {
            ResourceType::Tool => "tool.",
            ResourceType::Tab => "tab.",
            ResourceType::App => "app.",
            ResourceType::Object | ResourceType::Field | ResourceType::Setup => "",
        };
        let mut label = format!("{prefix}{key}:{}", self.action.name());
        if let Some(or) = self.or {
            label.push_str(&format!(" o {key}:{}", or.name()));
        }
        match self.also {
            Some((object, also)) => format!("{label} + {object}:{}", also.name()),
            None => label,
        }
    }

    /// Whether a person's effective capabilities hold it (the same rule as [`Self::held_by`]).
    /// `resource_key: None` means "on at least one object": an object grant, which has neither a
    /// `tool.`/`tab.`/`app.` prefix nor a `.` (field grants are `<object>.<field>`).
    pub fn held_by_caps(&self, caps: &CapabilitySet) -> bool {
        match self.resource_key {
            Some(key) => {
                [Some(self.action), self.or]
                    .into_iter()
                    .flatten()
                    .any(|a| caps.allows(self.resource_type, key, a))
                    && self.also.is_none_or(|(object, also)| {
                        caps.allows(ResourceType::Object, object, also)
                    })
            }
            None => {
                let suffix = format!(":{}", self.action.name());
                self.resource_type == ResourceType::Object
                    && caps.permissions().iter().any(|p| {
                        p.ends_with(&suffix)
                            && !p.contains('.')
                            && p != &format!("{SETUP_KEY}{suffix}")
                    })
            }
        }
    }

    /// Whether a permission set with these grants holds the capability (for `also`, a grant of
    /// the set on that object and action as well).
    pub fn held_by(&self, grants: &[Grant]) -> bool {
        grants.iter().any(|g| {
            g.resource_type == self.resource_type
                && self.resource_key.is_none_or(|k| k == g.resource_key)
                && (g.actions.contains(self.action)
                    || self.or.is_some_and(|a| g.actions.contains(a)))
        }) && self.also.is_none_or(|(object, action)| {
            grants.iter().any(|g| {
                g.resource_type == ResourceType::Object
                    && g.resource_key == object
                    && g.actions.contains(action)
            })
        })
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ActionSpec {
    /// Tool name the model proposes.
    pub key: &'static str,
    /// The `tool.<grant>:execute` key a permission set must hold to use the action.
    pub grant: &'static str,
    pub app: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub group: VantiosActionGroup,
    pub capability: RequiredCapability,
    pub reversible: bool,
    pub risk_note: &'static str,
}

const fn cap(resource_type: ResourceType, key: &'static str, action: Action) -> RequiredCapability {
    RequiredCapability {
        resource_type,
        resource_key: Some(key),
        action,
        also: None,
        or: None,
    }
}

/// What the REST action route asks of a step: its grant, as the state machine says.
const fn step(action: OrderAction) -> RequiredCapability {
    match step_grant(action) {
        Some(grant) => cap(ResourceType::Tool, grant, Action::Execute),
        None => panic!("a change of the lines is not a step"),
    }
}

/// Going back to draft also asks `orders:modify_all`.
const ORDERS_ROLLBACK: RequiredCapability = RequiredCapability {
    also: Some(("orders", Action::ModifyAll)),
    ..step(OrderAction::Rollback)
};

const ANY_OBJECT_CREATE: RequiredCapability = RequiredCapability {
    resource_type: ResourceType::Object,
    resource_key: None,
    action: Action::Create,
    also: None,
    or: None,
};

const ANY_OBJECT_EDIT: RequiredCapability = RequiredCapability {
    resource_type: ResourceType::Object,
    resource_key: None,
    action: Action::Edit,
    also: None,
    or: None,
};

const ANY_OBJECT_DELETE: RequiredCapability = RequiredCapability {
    resource_type: ResourceType::Object,
    resource_key: None,
    action: Action::Delete,
    also: None,
    or: None,
};

const A: VantiosActionGroup = VantiosActionGroup::A;
const B: VantiosActionGroup = VantiosActionGroup::B;
const C: VantiosActionGroup = VantiosActionGroup::C;

/// Every action, in the order Setup lists them (by app).
pub(crate) const CATALOG: [ActionSpec; 21] = [
    ActionSpec {
        key: "arconte.approve_doc",
        grant: TOOL_ARCONTE_APPROVE,
        app: "arconte",
        label: "Aprobar documento",
        description: "Aprueba un documento procesado de Arconte, con la misma validación que la pantalla.",
        group: A,
        capability: cap(ResourceType::Tool, "arconte_approve", Action::Execute),
        reversible: false,
        risk_note: "Un documento aprobado queda listo para exportar y no se puede volver a editar.",
    },
    ActionSpec {
        key: "arconte.reprocess_doc",
        grant: TOOL_ARCONTE_REPROCESS,
        app: "arconte",
        label: "Reprocesar documento",
        description: "Vuelve a leer un documento de Arconte con el OCR y reemplaza los datos extraídos.",
        group: A,
        capability: cap(ResourceType::Tool, "arconte_reprocess", Action::Execute),
        reversible: true,
        risk_note: "Pisa los datos extraídos; las correcciones manuales sobre el documento se pierden.",
    },
    ActionSpec {
        key: "arconte.export_docs",
        grant: TOOL_ARCONTE_EXPORT,
        app: "arconte",
        label: "Exportar facturas aprobadas",
        description: "Genera la exportación de las facturas aprobadas de Arconte y las marca como exportadas.",
        group: C,
        capability: cap(ResourceType::Tool, "arconte_export", Action::Execute),
        reversible: false,
        risk_note: "Las facturas quedan marcadas como exportadas y el archivo puede salir de la organización.",
    },
    ActionSpec {
        key: "arconte.edit_fields",
        grant: TOOL_ARCONTE_EDIT_FIELDS,
        app: "arconte",
        label: "Corregir campos de un documento",
        description: "Propone correcciones a los campos de un documento de Arconte; se guardan solo cuando la persona las confirma, y solo en los campos que ella puede editar.",
        group: A,
        capability: cap(ResourceType::Object, "arconte_documents", Action::Edit),
        reversible: false,
        risk_note: "Pisa el valor de los campos corregidos y los marca como corregidos a mano; el valor anterior no se conserva.",
    },
    ActionSpec {
        key: "console.assign_thread",
        grant: TOOL_CONSOLE_ASSIGN,
        app: "console",
        label: "Asignar conversación",
        description: "Asigna o reasigna una conversación de la consola a una persona o a un grupo.",
        group: A,
        capability: cap(ResourceType::Tool, TOOL_TRANSFER, Action::Execute),
        reversible: true,
        risk_note: "Cambia quién ve y atiende la conversación; se puede reasignar.",
    },
    ActionSpec {
        key: "console.close_thread",
        grant: TOOL_CONSOLE_CLOSE,
        app: "console",
        label: "Cerrar conversación",
        description: "Cierra una conversación de la consola.",
        group: A,
        capability: cap(ResourceType::Tool, TOOL_CLOSE, Action::Execute),
        reversible: true,
        risk_note: "La conversación sale de la bandeja abierta; se puede reabrir.",
    },
    ActionSpec {
        key: "console.reopen_thread",
        grant: TOOL_CONSOLE_REOPEN,
        app: "console",
        label: "Reabrir conversación",
        description: "Reabre una conversación cerrada de la consola.",
        group: A,
        // Intentional: the REST reopen route is gated by chat-console-close, not a separate tool.
        capability: cap(ResourceType::Tool, TOOL_CLOSE, Action::Execute),
        reversible: true,
        risk_note: "La conversación vuelve a la bandeja abierta.",
    },
    ActionSpec {
        key: "console.take_control",
        grant: TOOL_CONSOLE_TAKE_CONTROL,
        app: "console",
        label: "Tomar el control de una conversación",
        description: "Pasa una conversación del bot a atención humana y la asigna a quien lo pide.",
        group: A,
        capability: cap(ResourceType::Tool, TOOL_TAKE_CONTROL, Action::Execute),
        reversible: true,
        risk_note: "El bot deja de responder esa conversación hasta que se le devuelva el control.",
    },
    ActionSpec {
        key: "console.return_control",
        grant: TOOL_CONSOLE_RETURN_CONTROL,
        app: "console",
        label: "Devolver el control al bot",
        description: "Devuelve una conversación en atención humana al bot.",
        group: A,
        capability: cap(ResourceType::Tool, TOOL_RETURN_CONTROL, Action::Execute),
        reversible: true,
        risk_note: "El bot vuelve a responder solo; se puede volver a tomar el control.",
    },
    ActionSpec {
        key: "records.create",
        grant: TOOL_RECORDS_CREATE,
        app: "records",
        label: "Crear registro",
        description: "Crea un registro en cualquier objeto sobre el que la persona pueda crear (excepto pedidos).",
        group: A,
        capability: ANY_OBJECT_CREATE,
        reversible: false,
        risk_note: "Crea un registro nuevo en la organización; luego se puede editar o borrar.",
    },
    ActionSpec {
        key: "records.update",
        grant: TOOL_RECORDS_UPDATE,
        app: "records",
        label: "Editar registro",
        description: "Modifica campos editables de un registro en cualquier objeto sobre el que la persona pueda editar.",
        group: A,
        capability: ANY_OBJECT_EDIT,
        reversible: true,
        risk_note: "Actualiza los valores del registro y deja registro en la auditoría.",
    },
    ActionSpec {
        key: "records.delete",
        grant: TOOL_RECORDS_DELETE,
        app: "records",
        label: "Borrar registro",
        description: "Borra un registro de cualquier objeto sobre el que la persona pueda borrar.",
        group: A,
        capability: ANY_OBJECT_DELETE,
        reversible: true,
        risk_note: "Es un borrado lógico: el registro se conserva y se puede restaurar.",
    },
    ActionSpec {
        key: "records.restore",
        grant: TOOL_RECORDS_RESTORE,
        app: "records",
        label: "Restaurar registro",
        description: "Restaura un registro borrado, con el mismo permiso que el borrado.",
        group: A,
        capability: ANY_OBJECT_DELETE,
        reversible: true,
        risk_note: "Falla si un valor único fue tomado mientras el registro estaba borrado.",
    },
    ActionSpec {
        key: "orders.confirm",
        grant: TOOL_ORDERS_CONFIRM,
        app: "orders",
        label: "Confirmar pedido",
        description: "Confirma un pedido de Sellium en borrador y reserva su stock.",
        group: B,
        capability: step(OrderAction::Confirm),
        reversible: true,
        risk_note: "Descuenta stock; se puede volver a borrador mientras no esté enviado.",
    },
    ActionSpec {
        key: "orders.cancel",
        grant: TOOL_ORDERS_CANCEL,
        app: "orders",
        label: "Cancelar pedido",
        description: "Cancela un pedido de Sellium en borrador o confirmado y devuelve su stock.",
        group: B,
        capability: step(OrderAction::Cancel),
        reversible: false,
        risk_note: "Un pedido cancelado es definitivo: no se puede volver a abrir.",
    },
    ActionSpec {
        key: "orders.rollback",
        grant: TOOL_ORDERS_ROLLBACK,
        app: "orders",
        label: "Volver pedido a borrador",
        description: "Devuelve un pedido confirmado a borrador y libera su stock.",
        group: B,
        capability: ORDERS_ROLLBACK,
        reversible: true,
        risk_note: "Libera el stock reservado; el pedido se puede confirmar de nuevo.",
    },
    ActionSpec {
        key: "orders.ship",
        grant: TOOL_ORDERS_SHIP,
        app: "orders",
        label: "Marcar pedido como enviado",
        description: "Marca un pedido confirmado de Sellium como enviado.",
        group: B,
        capability: step(OrderAction::Ship),
        reversible: false,
        risk_note: "Un pedido enviado ya no puede volver a borrador ni cancelarse.",
    },
    ActionSpec {
        key: "orders.deliver",
        grant: TOOL_ORDERS_DELIVER,
        app: "orders",
        label: "Marcar pedido como entregado",
        description: "Marca un pedido enviado de Sellium como entregado.",
        group: B,
        capability: step(OrderAction::Deliver),
        reversible: false,
        risk_note: "Un pedido entregado es un estado final y no se puede cambiar.",
    },
    ActionSpec {
        key: "orders.write",
        grant: TOOL_ORDERS_WRITE,
        app: "orders",
        label: "Crear pedidos y cambiar sus productos",
        description: "Crea un pedido de Sellium con sus productos, o agrega, cambia y quita los de un borrador.",
        group: B,
        capability: RequiredCapability {
            or: Some(Action::Edit),
            ..cap(ResourceType::Object, "orders", Action::Create)
        },
        reversible: true,
        risk_note: "El pedido queda en borrador y no descuenta stock; sus productos se pueden volver a cambiar.",
    },
    ActionSpec {
        key: "sellium.import",
        grant: TOOL_VANTIOS_IMPORT,
        app: "sellium",
        label: "Traer productos, clientes y categorías de un Excel",
        description: "Revisa un Excel o CSV adjuntado al chat y, al confirmar, lo guarda igual que la pantalla, con «Deshacer la carga». Pide además el permiso de traer registros desde un archivo y el de crear o editar.",
        group: C,
        capability: cap(ResourceType::Tool, TOOL_SELLIUM_IMPORT, Action::Execute),
        reversible: true,
        risk_note: "Crea y actualiza muchos registros de una vez; se puede deshacer desde la carga.",
    },
    ActionSpec {
        key: "users.create",
        grant: TOOL_USERS_CREATE,
        app: "users",
        label: "Crear usuario",
        description: "Crea un usuario nuevo en la organización con su rol y conjuntos de permisos.",
        group: C,
        capability: cap(ResourceType::Setup, SETUP_KEY, Action::Manage),
        reversible: false,
        risk_note: "Habilita una cuenta nueva en la organización; queda pendiente de definir contraseña.",
    },
];

impl ActionSpec {
    /// The grant as Setup and the permission sets show it: `tool.vantios-orders-confirm:execute`.
    pub fn grant_label(&self) -> String {
        format!("tool.{}:execute", self.grant)
    }

    /// Whether the person's effective capabilities hold the action's own grant (not the screen's).
    pub fn grant_held_by_caps(&self, caps: &CapabilitySet) -> bool {
        caps.allows(ResourceType::Tool, self.grant, Action::Execute)
    }

    /// Whether a permission set holds BOTH the grant and the screen capability.
    pub fn held_by_set(&self, grants: &[Grant]) -> bool {
        grants.iter().any(|g| {
            g.resource_type == ResourceType::Tool
                && g.resource_key == self.grant
                && g.actions.contains(Action::Execute)
        }) && self.capability.held_by(grants)
    }
}

pub(crate) fn find(key: &str) -> Option<&'static ActionSpec> {
    CATALOG.iter().find(|a| a.key == key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;
    use vantegrate_core_types::grants::{ActionMask, parse_permission};
    use vantegrate_core_types::vantios::VANTIOS_ACTION_TOOLS;

    fn grant(resource_type: ResourceType, key: &str, action: Action) -> Grant {
        Grant {
            resource_type,
            resource_key: key.into(),
            actions: ActionMask::of(&[action]),
        }
    }

    #[test]
    fn the_catalogue_has_all_actions_with_unique_keys_and_apps() {
        let keys: BTreeSet<&str> = CATALOG.iter().map(|a| a.key).collect();
        assert_eq!(keys.len(), 21);
        for a in &CATALOG {
            assert!(a.key.starts_with(&format!("{}.", a.app)), "{}", a.key);
            assert!(!a.label.is_empty() && !a.description.is_empty() && !a.risk_note.is_empty());
        }
        let irreversible: BTreeSet<&str> = CATALOG
            .iter()
            .filter(|a| !a.reversible)
            .map(|a| a.key)
            .collect();
        for key in [
            "orders.ship",
            "orders.deliver",
            "arconte.export_docs",
            "arconte.approve_doc",
        ] {
            assert!(irreversible.contains(key), "{key} must be irreversible");
        }
    }

    #[test]
    fn every_action_has_its_own_valid_grant_named_after_its_app() {
        let grants: Vec<&str> = CATALOG.iter().map(|a| a.grant).collect();
        assert_eq!(grants, VANTIOS_ACTION_TOOLS, "same keys, same order");
        let unique: BTreeSet<&str> = grants.iter().copied().collect();
        assert_eq!(unique.len(), 21);
        for a in &CATALOG {
            assert!(
                a.grant.starts_with(&format!("vantios-{}-", a.app)),
                "{}",
                a.grant
            );
            let parsed = parse_permission(&a.grant_label()).expect("a valid tool grant");
            assert_eq!(parsed.resource_type, ResourceType::Tool);
            assert_eq!(parsed.resource_key, a.grant);
        }
        assert_eq!(
            find("orders.confirm").unwrap().grant_label(),
            "tool.vantios-orders-confirm:execute"
        );
    }

    #[test]
    fn a_set_holds_an_action_only_with_the_grant_and_the_screen_capability() {
        let confirm = find("orders.confirm").unwrap();
        let edit = grant(
            ResourceType::Tool,
            "sellium-orders-confirm",
            Action::Execute,
        );
        let own = grant(ResourceType::Tool, TOOL_ORDERS_CONFIRM, Action::Execute);
        assert!(confirm.held_by_set(&[edit.clone(), own.clone()]));
        assert!(!confirm.held_by_set(&[edit]));
        assert!(!confirm.held_by_set(&[own]));
        // setup:manage passes neither the Arconte screen's capability nor the action's grant.
        let approve = find("arconte.approve_doc").unwrap();
        let manage = grant(ResourceType::Setup, SETUP_KEY, Action::Manage);
        let approve_grant = grant(ResourceType::Tool, TOOL_ARCONTE_APPROVE, Action::Execute);
        let screen = grant(ResourceType::Tool, "arconte_approve", Action::Execute);
        assert!(!approve.held_by_set(&[manage.clone(), approve_grant.clone()]));
        assert!(!approve.held_by_set(&[manage, screen.clone()]));
        assert!(approve.held_by_set(&[screen, approve_grant]));
    }

    #[test]
    fn a_capability_is_held_by_its_grant_and_setup_manage_passes_none() {
        // A step asks its grant: editing orders is no longer enough (sellium-records S19).
        let ship = find("orders.ship").unwrap().capability;
        let dispatch = grant(
            ResourceType::Tool,
            "sellium-orders-dispatch",
            Action::Execute,
        );
        assert!(ship.held_by(std::slice::from_ref(&dispatch)));
        assert!(!ship.held_by(&[grant(ResourceType::Object, "orders", Action::Edit)]));
        assert!(!ship.held_by(&[grant(ResourceType::Setup, SETUP_KEY, Action::Manage)]));
        let approve = find("arconte.approve_doc").unwrap().capability;
        assert!(!approve.held_by(&[grant(ResourceType::Setup, SETUP_KEY, Action::Manage)]));
        assert!(approve.held_by(&[grant(
            ResourceType::Tool,
            "arconte_approve",
            Action::Execute
        )]));
        let delete = find("records.delete").unwrap().capability;
        assert!(delete.held_by(&[grant(ResourceType::Object, "customers", Action::Delete)]));
        assert!(!delete.held_by(&[grant(ResourceType::Tool, "x", Action::Delete)]));
        assert_eq!(approve.label(), "tool.arconte_approve:execute");
        assert_eq!(ship.label(), "tool.sellium-orders-dispatch:execute");
        assert_eq!(delete.label(), "<objeto>:delete");
        // Rollback asks for the confirm grant AND modify_all (a set with only one of them does
        // not hold it).
        let rollback = find("orders.rollback").unwrap().capability;
        let confirm = grant(
            ResourceType::Tool,
            "sellium-orders-confirm",
            Action::Execute,
        );
        let modify_all = grant(ResourceType::Object, "orders", Action::ModifyAll);
        assert!(rollback.held_by(&[confirm.clone(), modify_all.clone()]));
        assert!(!rollback.held_by(&[confirm]));
        assert!(!rollback.held_by(&[modify_all]));
        assert_eq!(
            rollback.label(),
            "tool.sellium-orders-confirm:execute + orders:modify_all"
        );
        let caps = |keys: &[&str]| {
            CapabilitySet::from_grants(keys.iter().map(|k| parse_permission(k).unwrap()))
        };
        let confirm = "tool.sellium-orders-confirm:execute";
        assert!(rollback.held_by_caps(&caps(&[confirm, "orders:modify_all"])));
        assert!(!rollback.held_by_caps(&caps(&["orders:edit", "orders:modify_all"])));
        assert!(!rollback.held_by_caps(&caps(&[confirm, "orders:edit"])));
    }
}
