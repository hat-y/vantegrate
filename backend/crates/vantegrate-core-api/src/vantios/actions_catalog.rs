//! The catalogue of VantiOS write actions (T14, S11/S12): the single source of truth for the key
//! of each action, the app it belongs to, its Spanish label and description, its group, the REST
//! capability the screen requires (as data), whether it can be undone and its risk note.
//!
//! Setup > VantiOS lists it (`GET /admin/vantios/actions`) and validates `enabledActions` against
//! it; migration 0049 repeats the keys in the `ai_actions_valid` CHECK (a test keeps both equal).
//! The run catalogue offers a write tool only when the person holds the capability AND the tenant
//! enabled the action (`vantios::catalog`, re-asked at confirm time in `actions`).

use vantegrate_core_types::chat::{
    TOOL_CLOSE, TOOL_RETURN_CONTROL, TOOL_TAKE_CONTROL, TOOL_TRANSFER,
};
use vantegrate_core_types::grants::{Action, CapabilitySet, Grant, ResourceType, SETUP_KEY};
use vantegrate_core_types::vantios::{
    TOOL_ARCONTE_APPROVE, TOOL_ARCONTE_EDIT_FIELDS, TOOL_ARCONTE_EXPORT, TOOL_ARCONTE_REPROCESS,
    TOOL_CONSOLE_ASSIGN, TOOL_CONSOLE_CLOSE, TOOL_CONSOLE_REOPEN, TOOL_CONSOLE_RETURN_CONTROL,
    TOOL_CONSOLE_TAKE_CONTROL, TOOL_ORDERS_CANCEL, TOOL_ORDERS_CONFIRM, TOOL_ORDERS_DELIVER,
    TOOL_ORDERS_ROLLBACK, TOOL_ORDERS_SHIP, TOOL_RECORDS_CREATE, TOOL_RECORDS_DELETE,
    TOOL_RECORDS_RESTORE, TOOL_RECORDS_UPDATE, TOOL_USERS_CREATE, VantiosActionGroup,
};

/// What the REST route of the screen asks of the person.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RequiredCapability {
    pub resource_type: ResourceType,
    /// `None` = any object (records actions work on whichever object the record belongs to).
    pub resource_key: Option<&'static str>,
    pub action: Action,
    /// A second action on the same resource the route also asks (`orders.rollback` needs
    /// `orders:edit` AND `orders:modify_all`); `None` for every other action.
    pub also: Option<Action>,
    /// The Arconte routes let `setup:manage` through whatever the grant says.
    pub setup_manage_bypasses: bool,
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
        let label = format!("{prefix}{key}:{}", self.action.name());
        match self.also {
            Some(also) => format!("{label} + {prefix}{key}:{}", also.name()),
            None => label,
        }
    }

    /// Whether a person's effective capabilities hold it (the same rule as [`Self::held_by`]).
    /// `resource_key: None` means "on at least one object": an object grant, which has neither a
    /// `tool.`/`tab.`/`app.` prefix nor a `.` (field grants are `<object>.<field>`).
    pub fn held_by_caps(&self, caps: &CapabilitySet) -> bool {
        if self.setup_manage_bypasses && caps.allows(ResourceType::Setup, SETUP_KEY, Action::Manage)
        {
            return true;
        }
        match self.resource_key {
            Some(key) => {
                caps.allows(self.resource_type, key, self.action)
                    && self
                        .also
                        .is_none_or(|also| caps.allows(self.resource_type, key, also))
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

    /// Whether a permission set with these grants holds the capability (every action it asks,
    /// on the same resource: for `also`, a grant of the set on that action as well).
    pub fn held_by(&self, grants: &[Grant]) -> bool {
        let holds = |action: Action| {
            grants.iter().any(|g| {
                g.resource_type == self.resource_type
                    && self.resource_key.is_none_or(|k| k == g.resource_key)
                    && g.actions.contains(action)
            })
        };
        let manages = self.setup_manage_bypasses
            && grants.iter().any(|g| {
                g.resource_type == ResourceType::Setup
                    && g.resource_key == SETUP_KEY
                    && g.actions.contains(Action::Manage)
            });
        manages || (holds(self.action) && self.also.is_none_or(holds))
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
        setup_manage_bypasses: false,
    }
}

const fn arconte(
    resource_type: ResourceType,
    key: &'static str,
    action: Action,
) -> RequiredCapability {
    RequiredCapability {
        resource_type,
        resource_key: Some(key),
        action,
        also: None,
        setup_manage_bypasses: true,
    }
}

/// The REST rollback of an order: `edit` and also `modify_all` on `orders`.
const ORDERS_ROLLBACK: RequiredCapability = RequiredCapability {
    resource_type: ResourceType::Object,
    resource_key: Some("orders"),
    action: Action::Edit,
    also: Some(Action::ModifyAll),
    setup_manage_bypasses: false,
};

const ANY_OBJECT_CREATE: RequiredCapability = RequiredCapability {
    resource_type: ResourceType::Object,
    resource_key: None,
    action: Action::Create,
    also: None,
    setup_manage_bypasses: false,
};

const ANY_OBJECT_EDIT: RequiredCapability = RequiredCapability {
    resource_type: ResourceType::Object,
    resource_key: None,
    action: Action::Edit,
    also: None,
    setup_manage_bypasses: false,
};

const ANY_OBJECT_DELETE: RequiredCapability = RequiredCapability {
    resource_type: ResourceType::Object,
    resource_key: None,
    action: Action::Delete,
    also: None,
    setup_manage_bypasses: false,
};

const A: VantiosActionGroup = VantiosActionGroup::A;
const B: VantiosActionGroup = VantiosActionGroup::B;
const C: VantiosActionGroup = VantiosActionGroup::C;

/// Every action, in the order Setup lists them (by app).
pub(crate) const CATALOG: [ActionSpec; 19] = [
    ActionSpec {
        key: "arconte.approve_doc",
        grant: TOOL_ARCONTE_APPROVE,
        app: "arconte",
        label: "Aprobar documento",
        description: "Aprueba un documento procesado de Arconte, con la misma validación que la pantalla.",
        group: A,
        capability: arconte(ResourceType::Tool, "arconte_approve", Action::Execute),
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
        capability: arconte(ResourceType::Object, "arconte_documents", Action::Edit),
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
        capability: arconte(ResourceType::Tool, "arconte_export", Action::Execute),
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
        capability: arconte(ResourceType::Object, "arconte_documents", Action::Edit),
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
        capability: cap(ResourceType::Object, "orders", Action::Edit),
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
        capability: cap(ResourceType::Object, "orders", Action::Edit),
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
        capability: cap(ResourceType::Object, "orders", Action::Edit),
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
        capability: cap(ResourceType::Object, "orders", Action::Edit),
        reversible: false,
        risk_note: "Un pedido entregado es un estado final y no se puede cambiar.",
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
        assert_eq!(keys.len(), 19);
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
        assert_eq!(unique.len(), 19);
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
        let edit = grant(ResourceType::Object, "orders", Action::Edit);
        let own = grant(ResourceType::Tool, TOOL_ORDERS_CONFIRM, Action::Execute);
        assert!(confirm.held_by_set(&[edit.clone(), own.clone()]));
        assert!(!confirm.held_by_set(&[edit]));
        assert!(!confirm.held_by_set(&[own]));
        // setup:manage lets the Arconte screen through, but never grants the action itself.
        let approve = find("arconte.approve_doc").unwrap();
        let manage = grant(ResourceType::Setup, SETUP_KEY, Action::Manage);
        assert!(!approve.held_by_set(std::slice::from_ref(&manage)));
        let approve_grant = grant(ResourceType::Tool, TOOL_ARCONTE_APPROVE, Action::Execute);
        assert!(approve.held_by_set(&[manage, approve_grant]));
    }

    #[test]
    fn a_capability_is_held_by_its_grant_and_only_arconte_lets_setup_manage_through() {
        let ship = find("orders.ship").unwrap().capability;
        assert!(ship.held_by(&[grant(ResourceType::Object, "orders", Action::Edit)]));
        assert!(!ship.held_by(&[grant(ResourceType::Object, "orders", Action::Read)]));
        assert!(!ship.held_by(&[grant(ResourceType::Setup, SETUP_KEY, Action::Manage)]));
        let approve = find("arconte.approve_doc").unwrap().capability;
        assert!(approve.held_by(&[grant(ResourceType::Setup, SETUP_KEY, Action::Manage)]));
        assert!(approve.held_by(&[grant(
            ResourceType::Tool,
            "arconte_approve",
            Action::Execute
        )]));
        let delete = find("records.delete").unwrap().capability;
        assert!(delete.held_by(&[grant(ResourceType::Object, "customers", Action::Delete)]));
        assert!(!delete.held_by(&[grant(ResourceType::Tool, "x", Action::Delete)]));
        assert_eq!(approve.label(), "tool.arconte_approve:execute");
        assert_eq!(ship.label(), "orders:edit");
        assert_eq!(delete.label(), "<objeto>:delete");
        // Rollback asks for edit AND modify_all, on the same resource (a set with only one of
        // them, or with modify_all alone, does not hold it).
        let rollback = find("orders.rollback").unwrap().capability;
        let edit = grant(ResourceType::Object, "orders", Action::Edit);
        let modify_all = grant(ResourceType::Object, "orders", Action::ModifyAll);
        assert!(rollback.held_by(&[edit.clone(), modify_all.clone()]));
        assert!(!rollback.held_by(&[edit]));
        assert!(!rollback.held_by(&[modify_all]));
        assert_eq!(rollback.label(), "orders:edit + orders:modify_all");
        let caps = |keys: &[&str]| {
            CapabilitySet::from_grants(keys.iter().map(|k| parse_permission(k).unwrap()))
        };
        assert!(rollback.held_by_caps(&caps(&["orders:edit", "orders:modify_all"])));
        assert!(!rollback.held_by_caps(&caps(&["orders:modify_all"])));
        assert!(!rollback.held_by_caps(&caps(&["orders:edit"])));
    }
}
