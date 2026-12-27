//! Progressive tool loading (toolsets) for VantiOS turns.
//!
//! When a user opens VantiOS from an app context (`context.app`), only the tools relevant to that
//! app plus core tools are sent in the initial `LlmRequest.tools` list. Tools belonging to other
//! authorized apps/modules are deferred behind [`ENABLE_TOOLS`] (`apps.enable_tools`), whose enum
//! strictly reflects the deferred toolsets the caller actually holds permission for — zero
//! permission leakage and smaller schemas per turn. Calling `apps.enable_tools` activates those
//! tool definitions mid-turn for subsequent rounds of the same turn.

use std::collections::BTreeMap;

use serde_json::json;
use vantegrate_core_outbound::LlmToolDef;

/// Meta-tool that activates a deferred app/module toolset within the active turn.
pub const ENABLE_TOOLS: &str = "apps.enable_tools";

/// When no app context is active (`context: None`), eager-load all authorized tools up to this
/// threshold; above it, load only `Core` initially and defer other toolsets.
pub const GLOBAL_DEFER_THRESHOLD: usize = 40;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ToolsetId {
    Core,
    Arconte,
    Sellium,
    Console,
    Records,
    Users,
}

impl ToolsetId {
    pub fn key(self) -> &'static str {
        match self {
            Self::Core => "core",
            Self::Arconte => "arconte",
            Self::Sellium => "sellium",
            Self::Console => "console",
            Self::Records => "records",
            Self::Users => "users",
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        match key {
            "core" => Some(Self::Core),
            "arconte" => Some(Self::Arconte),
            "sellium" => Some(Self::Sellium),
            "console" => Some(Self::Console),
            "records" => Some(Self::Records),
            "users" => Some(Self::Users),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Core => "General",
            Self::Arconte => "Arconte",
            Self::Sellium => "Sellium",
            Self::Console => "Consola de chat",
            Self::Records => "Registros",
            Self::Users => "Usuarios",
        }
    }

    pub fn summary(self) -> &'static str {
        match self {
            Self::Core => "menú, base de conocimiento y gráficos",
            Self::Arconte => "documentos, facturas, precios de compra y análisis de Arconte",
            Self::Sellium => "panel de Sellium, ventas, pedidos y traer desde un Excel",
            Self::Console => "consola de chat y conversaciones",
            Self::Records => "objetos, campos y registros de tablas personalizadas o del sistema",
            Self::Users => "consulta y alta de usuarios de la organización",
        }
    }

    /// Deterministic mapping from any VantiOS tool name to its owning toolset.
    pub fn for_tool(name: &str) -> Self {
        match name {
            "nav.get_menu" | "kb.search" | "ui.render_stats" => Self::Core,
            "meta.describe_object" => Self::Records,
            n if n.starts_with("arconte.") => Self::Arconte,
            n if n.starts_with("sellium.") || n.starts_with("orders.") => Self::Sellium,
            n if n.starts_with("console.") => Self::Console,
            n if n.starts_with("records.") => Self::Records,
            n if n.starts_with("users.") => Self::Users,
            _ => Self::Core,
        }
    }

    /// Toolsets loaded immediately in Round 0 when the user has `app_slug` open.
    pub fn active_for_app(app_slug: &str) -> &'static [Self] {
        // Arconte shares the single chat console with Sellium (AGENTS.md Lesson 10).
        match app_slug {
            "arconte" => &[Self::Core, Self::Arconte, Self::Console],
            "sellium" => &[Self::Core, Self::Sellium, Self::Console, Self::Records],
            _ => &[Self::Core, Self::Records],
        }
    }
}

/// Partitioned tool plan for a single VantiOS turn.
pub struct ToolPlan {
    pub initial_defs: Vec<LlmToolDef>,
    /// Full set of tool names authorized for execution during this turn (including `apps.enable_tools`
    /// only when at least one deferred toolset is available).
    pub authorized_catalog: Vec<String>,
    /// Deferred toolsets the caller is authorized to activate on demand.
    pub deferred: BTreeMap<ToolsetId, Vec<&'static str>>,
}

impl ToolPlan {
    pub fn build(authorized: &[&'static str], active_app: Option<&str>) -> Self {
        let mut initial_names: Vec<&'static str> = Vec::with_capacity(authorized.len());
        let mut deferred: BTreeMap<ToolsetId, Vec<&'static str>> = BTreeMap::new();

        match active_app {
            Some(slug) => {
                let active = ToolsetId::active_for_app(slug);
                for &tool in authorized {
                    let toolset = ToolsetId::for_tool(tool);
                    if active.contains(&toolset) {
                        initial_names.push(tool);
                    } else {
                        deferred.entry(toolset).or_default().push(tool);
                    }
                }
            }
            None if authorized.len() <= GLOBAL_DEFER_THRESHOLD => {
                initial_names.extend_from_slice(authorized);
            }
            None => {
                for &tool in authorized {
                    let toolset = ToolsetId::for_tool(tool);
                    if toolset == ToolsetId::Core {
                        initial_names.push(tool);
                    } else {
                        deferred.entry(toolset).or_default().push(tool);
                    }
                }
            }
        }

        let mut initial_defs = super::tools::tool_defs(&initial_names);
        let mut authorized_catalog: Vec<String> =
            authorized.iter().map(|t| (*t).to_string()).collect();

        if !deferred.is_empty() {
            initial_defs.push(enable_tools_def(&deferred));
            authorized_catalog.push(ENABLE_TOOLS.to_string());
        }

        Self {
            initial_defs,
            authorized_catalog,
            deferred,
        }
    }
}

/// Builds the JSON schema definition for `apps.enable_tools` tailored strictly to the deferred
/// toolsets authorized for the current user.
pub fn enable_tools_def(deferred: &BTreeMap<ToolsetId, Vec<&'static str>>) -> LlmToolDef {
    let keys: Vec<&'static str> = deferred.keys().map(|id| id.key()).collect();
    let choices: Vec<String> = deferred
        .keys()
        .map(|id| format!("{}: {}", id.key(), id.summary()))
        .collect();
    let description = format!(
        "Habilita en este turno las herramientas de otra app o módulo autorizado que todavía no están cargadas ({}). Llamala cuando necesites consultar o actuar sobre otro módulo antes de responder.",
        choices.join("; ")
    );
    LlmToolDef {
        name: ENABLE_TOOLS.to_string(),
        description,
        parameters: json!({
            "type": "object",
            "properties": {
                "toolset": {
                    "type": "string",
                    "enum": keys,
                    "description": "Grupo de herramientas a habilitar para el resto de este turno."
                }
            },
            "required": ["toolset"]
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vantios::write_tools::WRITE_KEYS;

    const ALL_READ_TOOLS: &[&str] = &[
        "nav.get_menu",
        "meta.describe_object",
        "records.list",
        "records.get",
        "arconte.list_docs",
        "arconte.get_doc",
        "arconte.insights",
        "arconte.purchase_prices",
        "arconte.analyze",
        "sellium.panel",
        "sellium.sales",
        "console.read_panel",
        "console.summarize_thread",
        "console.list_threads",
        "kb.search",
        "ui.render_stats",
        "users.list",
        "users.get",
    ];

    fn all_tools() -> Vec<&'static str> {
        let mut all = ALL_READ_TOOLS.to_vec();
        all.extend_from_slice(&WRITE_KEYS);
        all
    }

    #[test]
    fn every_known_read_and_write_tool_maps_to_expected_toolset() {
        assert_eq!(ToolsetId::for_tool("nav.get_menu"), ToolsetId::Core);
        assert_eq!(ToolsetId::for_tool("kb.search"), ToolsetId::Core);
        assert_eq!(ToolsetId::for_tool("ui.render_stats"), ToolsetId::Core);

        assert_eq!(
            ToolsetId::for_tool("meta.describe_object"),
            ToolsetId::Records
        );
        assert_eq!(ToolsetId::for_tool("records.list"), ToolsetId::Records);
        assert_eq!(ToolsetId::for_tool("records.get"), ToolsetId::Records);

        for name in all_tools() {
            let id = ToolsetId::for_tool(name);
            if !matches!(name, "nav.get_menu" | "kb.search" | "ui.render_stats") {
                assert_ne!(
                    id,
                    ToolsetId::Core,
                    "non-core tool {name} should belong to an app/module toolset"
                );
            }
            assert_eq!(ToolsetId::from_key(id.key()), Some(id));
        }
    }

    #[test]
    fn arconte_context_keeps_core_arconte_and_console_eager_and_defers_others() {
        let tools = all_tools();
        let plan = ToolPlan::build(&tools, Some("arconte"));

        let initial_names: Vec<&str> = plan.initial_defs.iter().map(|d| d.name.as_str()).collect();
        assert!(initial_names.contains(&"nav.get_menu"));
        assert!(initial_names.contains(&"arconte.list_docs"));
        assert!(initial_names.contains(&"arconte.approve_doc"));
        assert!(initial_names.contains(&"console.read_panel"));
        assert!(initial_names.contains(&"console.assign_thread"));
        assert!(initial_names.contains(&ENABLE_TOOLS));

        assert!(!initial_names.contains(&"sellium.panel"));
        assert!(!initial_names.contains(&"orders.confirm"));
        assert!(!initial_names.contains(&"records.list"));
        assert!(!initial_names.contains(&"users.list"));

        assert_eq!(
            plan.deferred.keys().copied().collect::<Vec<_>>(),
            vec![ToolsetId::Sellium, ToolsetId::Records, ToolsetId::Users]
        );
        let enable_def = plan
            .initial_defs
            .iter()
            .find(|d| d.name == ENABLE_TOOLS)
            .unwrap();
        assert_eq!(
            enable_def.parameters["properties"]["toolset"]["enum"],
            json!(["sellium", "records", "users"])
        );
        assert!(plan.authorized_catalog.contains(&ENABLE_TOOLS.to_string()));
    }

    #[test]
    fn sellium_context_keeps_sellium_console_and_records_eager_and_defers_arconte_and_users() {
        let tools = all_tools();
        let plan = ToolPlan::build(&tools, Some("sellium"));

        let initial_names: Vec<&str> = plan.initial_defs.iter().map(|d| d.name.as_str()).collect();
        assert!(initial_names.contains(&"nav.get_menu"));
        assert!(initial_names.contains(&"sellium.sales"));
        assert!(initial_names.contains(&"orders.confirm"));
        assert!(initial_names.contains(&"console.list_threads"));
        assert!(initial_names.contains(&"records.list"));
        assert!(initial_names.contains(&ENABLE_TOOLS));

        assert!(!initial_names.contains(&"arconte.list_docs"));
        assert!(!initial_names.contains(&"users.list"));
        assert_eq!(
            plan.deferred.keys().copied().collect::<Vec<_>>(),
            vec![ToolsetId::Arconte, ToolsetId::Users]
        );
    }

    #[test]
    fn restricted_user_without_other_toolsets_never_receives_enable_tools() {
        let tools = [
            "nav.get_menu",
            "arconte.list_docs",
            "arconte.get_doc",
            "arconte.insights",
            "ui.render_stats",
        ];
        let plan = ToolPlan::build(&tools, Some("arconte"));

        assert!(plan.deferred.is_empty());
        assert!(!plan.initial_defs.iter().any(|d| d.name == ENABLE_TOOLS));
        assert!(!plan.authorized_catalog.contains(&ENABLE_TOOLS.to_string()));
    }

    #[test]
    fn global_context_loads_eagerly_under_threshold_and_defers_over_threshold() {
        let small = all_tools();
        assert!(small.len() <= GLOBAL_DEFER_THRESHOLD);
        let eager = ToolPlan::build(&small, None);
        assert!(eager.deferred.is_empty());
        assert!(!eager.initial_defs.iter().any(|d| d.name == ENABLE_TOOLS));

        let mut large: Vec<&'static str> = vec!["nav.get_menu"];
        large.extend(std::iter::repeat_n(
            "arconte.list_docs",
            GLOBAL_DEFER_THRESHOLD,
        ));
        assert!(large.len() > GLOBAL_DEFER_THRESHOLD);
        let deferred_plan = ToolPlan::build(&large, None);
        assert!(deferred_plan.deferred.contains_key(&ToolsetId::Arconte));
        assert!(
            deferred_plan
                .initial_defs
                .iter()
                .any(|d| d.name == ENABLE_TOOLS)
        );
    }
}
