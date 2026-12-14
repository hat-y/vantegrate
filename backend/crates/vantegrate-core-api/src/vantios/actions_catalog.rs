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
use vantegrate_core_types::vantios::VantiosActionGroup;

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
    /// Tool name and the key stored in `enabled_actions`.
    pub key: &'static str,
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
pub(crate) const CATALOG: [ActionSpec; 15] = [
    ActionSpec {
        key: "arconte.approve_doc",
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
        app: "arconte",
        label: "Exportar facturas aprobadas",
        description: "Genera la exportación de las facturas aprobadas de Arconte y las marca como exportadas.",
        group: C,
        capability: arconte(ResourceType::Tool, "arconte_export", Action::Execute),
        reversible: false,
        risk_note: "Las facturas quedan marcadas como exportadas y el archivo puede salir de la organización.",
    },
    ActionSpec {
        key: "console.assign_thread",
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
        app: "console",
        label: "Devolver el control al bot",
        description: "Devuelve una conversación en atención humana al bot.",
        group: A,
        capability: cap(ResourceType::Tool, TOOL_RETURN_CONTROL, Action::Execute),
        reversible: true,
        risk_note: "El bot vuelve a responder solo; se puede volver a tomar el control.",
    },
    ActionSpec {
        key: "records.delete",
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
        app: "orders",
        label: "Marcar pedido como entregado",
        description: "Marca un pedido enviado de Sellium como entregado.",
        group: B,
        capability: cap(ResourceType::Object, "orders", Action::Edit),
        reversible: false,
        risk_note: "Un pedido entregado es un estado final y no se puede cambiar.",
    },
];

pub(crate) fn find(key: &str) -> Option<&'static ActionSpec> {
    CATALOG.iter().find(|a| a.key == key)
}

pub(crate) fn is_known(key: &str) -> bool {
    find(key).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;
    use vantegrate_core_types::grants::{ActionMask, parse_permission};

    fn grant(resource_type: ResourceType, key: &str, action: Action) -> Grant {
        Grant {
            resource_type,
            resource_key: key.into(),
            actions: ActionMask::of(&[action]),
        }
    }

    #[test]
    fn the_catalogue_has_the_fifteen_actions_with_unique_keys_and_apps() {
        let keys: BTreeSet<&str> = CATALOG.iter().map(|a| a.key).collect();
        assert_eq!(keys.len(), 15);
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
    fn the_migration_check_lists_exactly_the_catalogue_keys() {
        let sql = include_str!("../../../../migrations/0049_vantios_enabled_actions.sql");
        let list = sql
            .split("ARRAY[")
            .nth(1)
            .and_then(|rest| rest.split("]::text[]").next())
            .expect("the CHECK function lists the keys");
        let in_sql: BTreeSet<&str> = list.split('\'').skip(1).step_by(2).collect();
        let in_code: BTreeSet<&str> = CATALOG.iter().map(|a| a.key).collect();
        assert_eq!(in_sql, in_code);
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
