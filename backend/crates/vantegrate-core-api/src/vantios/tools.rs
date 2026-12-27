//! The read tools of VantiOS: what the model is offered and what runs when it calls one.
//!
//! Every tool runs as the caller: the same capability checks, record visibility and field-level
//! security as the REST routes (the records tools call the same list/shape code). What a tool
//! returns to the model passes through [`wrap_untrusted`] so stored text cannot pose as
//! instructions. A write tool never runs here: it stores an `ai_pending_action` and asks the person
//! to confirm it ([`super::actions`] executes it after the owner says yes).

use std::collections::BTreeMap;

use axum::extract::{Path, RawQuery, State};
use chrono::NaiveDate;
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_outbound::LlmToolDef;
use vantegrate_core_store::arconte_documents::{
    ArconteAnalyzeFilter, ArconteAnalyzeGroup, ArconteAnalyzeStatus, ArconteDocumentFilter,
};
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_store::sellium_panel::SalesGroup;
use vantegrate_core_store::vantios_knowledge::QueryVector;
use vantegrate_core_types::arconte_documents::{COUNTED_STATUSES, STATUSES};
use vantegrate_core_types::canonical_email;
use vantegrate_core_types::chat::{TOOL_READ, TOOL_SUMMARIZE};
use vantegrate_core_types::custom_objects::FieldDefinition;
use vantegrate_core_types::grants::{Action, CapabilitySet, ResourceType, SETUP_KEY};
use vantegrate_core_types::navigation::NavigationDto;
use vantegrate_core_types::vantios::{TOOL_USERS_READ, VantiosToolStatus};

use super::toolsets::{ENABLE_TOOLS, ToolsetId};
use super::turn::{ToolExecutor, ToolOutput};
use super::{described, model_values};
use crate::app::AppState;
use crate::arconte_documents::{
    Cap, INSIGHT_PERIODS, PURCHASE_PRICE_LIMIT, field_allowed, finding_visible, hidden_fields,
    insights_in, purchase_prices_for, readable_all, redact_insights, redact_prices, require,
};
use crate::capability::Principal;
use crate::chat_console::{ensure_in_scope, list_for_assistant};
use crate::chat_summary::build_prompt;
use crate::custom_objects::load_by_api_name;
use crate::error::ApiError;
use crate::modules::console_licence;
use crate::permission_sets::begin;
use crate::records::shape;
use crate::vantios::ResolvedChip;
use crate::vantios_prompt::wrap_untrusted;

const MAX_TOOL_CONTENT_CHARS: usize = 12_000;
const MAX_LIST_ITEMS: u32 = 20;
const MAX_LIST_OFFSET: i64 = 1_000;
const MAX_CURSOR_CHARS: usize = 512;
const MAX_ARG_CHARS: usize = 200;
/// Most price lines handed to the model; the result says how many there were.
const MAX_PRICE_LINES: usize = 50;
/// Budget of JSON for the price lines, under the clip of every tool result.
const MAX_PRICE_BYTES: usize = 11_000;
const MAX_DOC_LINES: usize = 80;
const MAX_ANALYZE_LIMIT: i64 = 50;
const MAX_SALES_MONTHS: i64 = 12;
const MAX_CONVERSATION_MESSAGES: i64 = 40;
/// How long a proposed write waits for its owner.
pub const PENDING_TTL_MINUTES: i64 = 15;
/// The write tool of Arconte: approve one document.
pub const APPROVE_DOC: &str = "arconte.approve_doc";
/// The read tool that finds the conversation ids the console actions need.
pub const LIST_THREADS: &str = "console.list_threads";
/// The read tool over the knowledge base (S1, S2): Vantegrate's own and the client's.
pub const KB_SEARCH: &str = "kb.search";
/// Declarative interactive statistics visualization (`ui.render_stats`, Fase 3).
pub const RENDER_STATS: &str = "ui.render_stats";
/// Read tools over tenant users (gated by `tool.vantios-users-read:execute` and `setup:manage`).
pub const USERS_LIST: &str = "users.list";
pub const USERS_GET: &str = "users.get";
/// Chunks `kb.search` hands to the model.
const KB_RESULTS: i64 = 5;

pub fn tool_label(tool: &str) -> &'static str {
    match tool {
        "nav.get_menu" => "Mirando tus aplicaciones...",
        "meta.describe_object" => "Leyendo los campos...",
        "records.list" => "Buscando registros...",
        "records.get" => "Abriendo el registro...",
        "arconte.list_docs" => "Revisando documentos de Arconte...",
        "arconte.get_doc" => "Abriendo el documento...",
        "console.read_panel" => "Mirando la consola de chat...",
        "console.summarize_thread" => "Leyendo la conversación...",
        LIST_THREADS => "Buscando conversaciones...",
        "arconte.insights" => "Calculando estadísticas de Arconte...",
        "arconte.purchase_prices" => "Revisando precios de compra...",
        "arconte.analyze" => "Analizando documentos de Arconte...",
        "sellium.panel" => "Mirando el panel de Sellium...",
        "sellium.sales" => "Calculando ventas de Sellium...",
        KB_SEARCH => "Buscando en la base de conocimiento...",
        RENDER_STATS => "Generando visualización de datos...",
        USERS_LIST => "Buscando usuarios...",
        USERS_GET => "Consultando el usuario...",
        ENABLE_TOOLS => "Activando herramientas de la app...",
        APPROVE_DOC => "Preparando la aprobación...",
        other => super::write_tools::label(other).unwrap_or("Usando una herramienta..."),
    }
}

/// Definitions of the catalog tools the caller may use, in catalog order.
pub fn tool_defs(catalog: &[&str]) -> Vec<LlmToolDef> {
    catalog.iter().filter_map(|name| tool_def(name)).collect()
}

fn tool_def(name: &str) -> Option<LlmToolDef> {
    let object = json!({"type": "string", "description": "Nombre técnico del objeto, como figura en nav.get_menu."});
    let (description, parameters) = match name {
        "nav.get_menu" => (
            "Qué apps y pantallas puede usar esta persona (lo que el cliente tiene contratado y ella puede ver), con el objeto de cada pestaña.",
            json!({"type": "object", "properties": {}}),
        ),
        "meta.describe_object" => (
            "Describe un objeto: sus campos legibles (sección, si es obligatorio, si se pide al crear, opciones, quién lo completa, si la persona puede editarlo), qué puede hacer la persona y, en pedidos, sus productos y pasos. Llamala antes de proponer una escritura.",
            json!({"type": "object", "properties": {"object": object}, "required": ["object"]}),
        ),
        "records.list" => (
            "Lista registros de un objeto (paginado de hasta 20 por página; no sirve para contar ni para totales). Sirve para buscar con `search` y avanzar páginas pasando `cursor` con el valor de `next_cursor`.",
            json!({"type": "object", "properties": {
                "object": object,
                "limit": {"type": "integer", "minimum": 1, "maximum": MAX_LIST_ITEMS},
                "search": {"type": "string", "maxLength": MAX_ARG_CHARS, "description": "Texto a buscar en los campos de texto del objeto (nombre, email, código, etc.)."},
                "cursor": {"type": "string", "maxLength": MAX_CURSOR_CHARS, "description": "Cursor devuelto en next_cursor para traer la página siguiente."},
            }, "required": ["object"]}),
        ),
        "records.get" => (
            "Lee un registro por su id.",
            json!({"type": "object", "properties": {
                "object": object,
                "id": {"type": "string", "description": "UUID del registro."},
            }, "required": ["object", "id"]}),
        ),
        "arconte.list_docs" => (
            "Lista documentos de Arconte, los más recientes primero (hasta 20 por página con `offset`; no sirve para contar: para totales usá arconte.insights o arconte.analyze). Cada documento trae código, estado, tipo, proveedor, número, fecha, moneda y total (negativo en una nota de crédito). Si `hay_mas` es true, pedí `offset` = `siguiente_offset`.",
            json!({"type": "object", "properties": {
                "limit": {"type": "integer", "minimum": 1, "maximum": MAX_LIST_ITEMS},
                "offset": {"type": "integer", "minimum": 0, "maximum": MAX_LIST_OFFSET, "description": "Desde qué posición traer documentos (por defecto 0). Usá siguiente_offset para ver la página siguiente."},
                "status": {"type": "string", "enum": STATUSES, "description": "Estado del documento para filtrar: processing = procesando, review = en revisión, validated = validado, approved = aprobado, exported = exportado, error = con error, voided = anulado."},
                "search": {"type": "string", "description": "Texto a buscar (proveedor, código, número)."},
                "alerts_only": {"type": "boolean"},
            }}),
        ),
        "arconte.get_doc" => (
            "Lee un documento completo de Arconte: estado, importes, datos fiscales (letra, punto de venta, CAE, IVA, percepciones, condición de pago), comprador y proveedor, alertas, validación, confianza y líneas de ítems.",
            json!({"type": "object", "properties": {
                "id": {"type": "string", "description": "UUID del documento."},
            }, "required": ["id"]}),
        ),
        "console.read_panel" => (
            "Cuenta las conversaciones de la consola de chat por vista (mías, sin asignar, necesitan persona...).",
            json!({"type": "object", "properties": {}}),
        ),
        "console.summarize_thread" => (
            "Trae los mensajes de una conversación de la consola para resumirla.",
            json!({"type": "object", "properties": {
                "conversation_id": {"type": "string", "description": "UUID de la conversación."},
            }, "required": ["conversation_id"]}),
        ),
        LIST_THREADS => (
            "Busca conversaciones de la consola de chat (las más recientes primero, hasta 20 por página): devuelve id, nombre del contacto, canal, estado y fecha del último mensaje, sin el texto de los mensajes. No sirve para contar (para cantidades usá console.read_panel). Si `hay_mas` es true, pasá `cursor` = `next_cursor`.",
            json!({"type": "object", "properties": {
                "status": {"type": "string", "enum": ["open", "closed", "needs_human", "human"], "description": "open = abiertas, closed = cerradas, needs_human = piden una persona, human = atendidas por una persona."},
                "search": {"type": "string", "description": "Texto a buscar en el nombre, el teléfono o el último mensaje."},
                "limit": {"type": "integer", "minimum": 1, "maximum": MAX_LIST_ITEMS},
                "cursor": {"type": "string", "maxLength": MAX_CURSOR_CHARS, "description": "Cursor devuelto en next_cursor para traer la página siguiente."},
            }}),
        ),
        "arconte.insights" => (
            "Para «cuántos» y «cuánto» de Arconte y para «qué estadísticas/indicadores hay»: documentos recibidos, leídos, aprobadas (aprobados o exportados), sin tocar, pendientes, con error o alertas, importes por moneda, horas ahorradas y proveedores principales. Pedí los últimos 30, 60, 90 o 365 días, o un mes calendario (\"este mes\", \"noviembre\") con `mes`. Los números ya vienen calculados: no los sumes ni los recalcules.",
            json!({"type": "object", "properties": {
                "days": {"type": "integer", "enum": INSIGHT_PERIODS, "description": "Período en días. Si falta, el del cliente. No se combina con mes."},
                "mes": {"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])$", "description": "Mes calendario AAAA-MM (hora de Buenos Aires), por ejemplo 2026-11. Reemplaza a days."},
            }}),
        ),
        "arconte.purchase_prices" => (
            "Precios de compra por línea de los documentos aprobados de Arconte en los últimos 30, 60, 90 o 365 días (los más nuevos primero; se devuelven como mucho 50 líneas y se avisa el total).",
            json!({"type": "object", "properties": {
                "days": {"type": "integer", "enum": INSIGHT_PERIODS, "description": "Período en días. Si falta, el del cliente."},
                "supplier": {"type": "string", "description": "Texto del nombre o CUIT del proveedor para filtrar."},
            }}),
        ),
        "arconte.analyze" => (
            "Analiza y agrupa documentos y líneas de Arconte en SQL exacto: totales, cantidad de documentos, promedios y rankings por proveedor, mes, día, estado, tipo de comprobante, moneda o ítem comprado. Soporta filtrar por período (days o from/to), proveedor, estado y moneda. Los números ya vienen calculados: no los recalcules.",
            json!({"type": "object", "properties": {
                "group_by": {"type": "string", "enum": ["supplier", "month", "day", "status", "document_type", "currency", "item"], "description": "Dimensión para agrupar los datos."},
                "days": {"type": "integer", "enum": INSIGHT_PERIODS, "description": "Últimos días (por defecto 90 si no se indica from/to). No se combina con from ni to."},
                "from": {"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$", "description": "Fecha inicial AAAA-MM-DD (inclusiva)."},
                "to": {"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$", "description": "Fecha final AAAA-MM-DD (inclusiva)."},
                "status": {"type": "string", "enum": ["all", "approved_or_exported", "processing", "review", "validated", "approved", "exported", "error"], "description": "Por defecto all si group_by es status; approved_or_exported en el resto."},
                "supplier": {"type": "string", "maxLength": MAX_ARG_CHARS, "description": "Nombre o CUIT del proveedor para filtrar."},
                "currency": {"type": "string", "maxLength": 10, "description": "Moneda (ej. ARS, USD)."},
                "limit": {"type": "integer", "minimum": 1, "maximum": MAX_ANALYZE_LIMIT, "description": "Cantidad máxima de filas (por defecto 20, hasta 50)."},
            }, "required": ["group_by"]}),
        ),
        "sellium.panel" => (
            "Cifras del panel de Sellium: conversaciones por vista, pedidos por confirmar, productos con stock bajo, clientes y productos activos. Una sección en null no está disponible para este usuario.",
            json!({"type": "object", "properties": {}}),
        ),
        "sellium.sales" => (
            "Ventas de Sellium: cantidad de pedidos y suma de sus importes por mes calendario o día (hora de Buenos Aires, sin cancelados), por estado, por cliente o por producto. Acepta months o rango exacto from/to (AAAA-MM-DD). Solo cuenta lo que el usuario puede ver. Los números ya vienen calculados: no los sumes.",
            json!({"type": "object", "properties": {
                "months": {"type": "integer", "minimum": 1, "maximum": MAX_SALES_MONTHS, "description": "Meses hacia atrás, el actual incluido (por defecto 6). No se combina con from/to."},
                "from": {"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$", "description": "Fecha inicial AAAA-MM-DD (inclusiva)."},
                "to": {"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$", "description": "Fecha final AAAA-MM-DD (inclusiva)."},
                "group_by": {"type": "string", "enum": ["month", "day", "status", "customer", "product"], "description": "Agrupar por mes, día, estado, cliente o producto. Por defecto month."},
                "limit": {"type": "integer", "minimum": 1, "maximum": MAX_ANALYZE_LIMIT, "description": "Máximo de filas al agrupar por customer o product. Por defecto 20."},
            }}),
        ),
        KB_SEARCH => (
            "Solo para preguntas sobre Vantegrate como empresa o qué es un producto en general. No sirve para datos ni estadísticas del cliente ni para saber qué tiene contratado: para eso usá las herramientas de datos y nav.get_menu. Busca en la base de conocimiento (productos Sellium, Revio, Commerce, Arconte, Metrix, Trazzo, seguridad, implementación). Devuelve hasta 5 fragmentos con título, sección, fuente y texto; respondé solo con lo que dicen y citá la fuente. Si no hay resultados, decilo: no inventes.",
            json!({"type": "object", "properties": {
                "query": {"type": "string", "maxLength": MAX_ARG_CHARS, "description": "Qué buscar, con las palabras de la pregunta."},
            }, "required": ["query"]}),
        ),
        APPROVE_DOC => (
            "Propone aprobar un documento de Arconte. No lo aprueba: la persona tiene que confirmarlo en pantalla.",
            json!({"type": "object", "properties": {
                "id": {"type": "string", "description": "UUID del documento."},
            }, "required": ["id"]}),
        ),
        RENDER_STATS => (
            "Genera un gráfico o reporte visual interactivo en pantalla usando datos exactos de PostgreSQL (nunca pases números ni HTML). Llamala SOLO si la persona pidió un gráfico o confirmó tu propuesta.",
            json!({"type": "object", "properties": {
                "source": {"type": "string", "enum": ["arconte", "sellium"], "description": "Aplicación origen de los datos."},
                "group_by": {"type": "string", "enum": ["supplier", "month", "day", "status", "document_type", "currency", "item", "customer", "product"], "description": "Dimensión del desglose (Arconte: supplier, status, document_type, currency, item, month, day; Sellium: customer, product, status, month, day)."},
                "title": {"type": "string", "maxLength": 160, "description": "Título breve del gráfico en español."},
                "days": {"type": "integer", "enum": INSIGHT_PERIODS, "description": "Solo Arconte sin from/to: últimos 30, 60, 90 o 365 días."},
                "months": {"type": "integer", "minimum": 1, "maximum": MAX_SALES_MONTHS, "description": "Solo Sellium sin from/to: meses hacia atrás (1 a 12)."},
                "from": {"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$", "description": "Arconte y Sellium: fecha inicial AAAA-MM-DD (inclusiva)."},
                "to": {"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$", "description": "Arconte y Sellium: fecha final AAAA-MM-DD (inclusiva). Si el rango es <= 31 días agrupa por día."},
                "status": {"type": "string", "description": "Solo Arconte: estado del documento."},
                "supplier": {"type": "string", "maxLength": 120, "description": "Solo Arconte: filtro por proveedor."},
                "currency": {"type": "string", "maxLength": 10, "description": "Moneda (ej. ARS, USD)."},
                "chart_type": {"type": "string", "enum": ["bar_line", "bar", "donut", "line"], "description": "donut para proporciones/estados, bar para rankings, line para evolución diaria/mensual, bar_line para combinado."},
                "view_mode": {"type": "string", "enum": ["single_chart", "full_report"], "description": "single_chart muestra solo ese gráfico focalizado sin KPIs extra; full_report muestra tablero completo con KPIs y desglose."},
                "limit": {"type": "integer", "minimum": 1, "maximum": MAX_ANALYZE_LIMIT, "description": "Cantidad máxima de categorías (hasta 50)."},
            }, "required": ["source", "group_by"]}),
        ),
        USERS_LIST => (
            "Lista usuarios de la organización (hasta 20 por página): devuelve id, nombre, email, estado activo, rol y url. Permite filtrar por texto en nombre/email/rol, solo activos y paginar con `offset`.",
            json!({"type": "object", "properties": {
                "search": {"type": "string", "maxLength": MAX_ARG_CHARS, "description": "Texto para filtrar por nombre, email o rol."},
                "active_only": {"type": "boolean", "description": "Si es true, devuelve solo usuarios activos."},
                "limit": {"type": "integer", "minimum": 1, "maximum": MAX_LIST_ITEMS},
                "offset": {"type": "integer", "minimum": 0, "maximum": MAX_LIST_OFFSET, "description": "Desde qué posición traer usuarios (por defecto 0). Usá siguiente_offset para la página siguiente."},
            }}),
        ),
        USERS_GET => (
            "Consulta un usuario de la organización por su UUID (id) o por su correo electrónico (email).",
            json!({"type": "object", "properties": {
                "id": {"type": "string", "description": "UUID del usuario."},
                "email": {"type": "string", "maxLength": MAX_ARG_CHARS, "description": "Correo electrónico del usuario."},
            }}),
        ),
        other => super::write_tools::definition(other)?,
    };
    Some(LlmToolDef {
        name: name.to_string(),
        description: description.to_string(),
        parameters,
    })
}

/// Runs the catalog tools for one caller. One instance per run.
pub struct DbTools {
    pub state: AppState,
    pub principal: Principal,
    pub nav: NavigationDto,
    pub chip: Option<ResolvedChip>,
    /// The per-run delimiter of [`wrap_untrusted`].
    pub delimiter: String,
    /// The thread the run belongs to (pending actions hang from it).
    pub thread_id: Uuid,
    /// Deferred toolsets the caller may activate mid-turn via `apps.enable_tools`.
    pub deferred_toolsets: BTreeMap<ToolsetId, Vec<&'static str>>,
}

impl ToolExecutor for DbTools {
    /// Names the permission the order action is missing, before anything is proposed.
    fn refusal(&self, tool: &str) -> Option<String> {
        (tool == super::write_tools::WRITE_ORDER)
            .then(|| super::write_tools::order_door(&self.principal))
    }

    async fn stored_arguments(&mut self, tool: &str, args: &Value) -> Value {
        if tool == super::write_tools::IMPORT_FILE {
            self.keyed_corrections(args).await
        } else {
            args.clone()
        }
    }

    async fn execute(&mut self, tool: &str, args: &Value) -> ToolOutput {
        if tool == ENABLE_TOOLS {
            return match self.enable_toolset(args) {
                Ok(output) => output,
                Err(failed) => failed.output(),
            };
        }
        // Defense in depth: the catalog already filtered what the model was offered, and the
        // executor asks the same question again with the caller's current capabilities.
        if !crate::vantios::catalog(&self.principal).contains(&tool) {
            return Failed::new("No tenés acceso a esa herramienta.").output();
        }
        if super::write_tools::is_write(tool) {
            return match self.propose_write(tool, args).await {
                Ok(output) => output,
                Err(failed) => failed.output_fenced(&self.delimiter, tool),
            };
        }
        if tool == KB_SEARCH {
            return match self.kb_search(args).await {
                Ok((found, sources)) => {
                    let mut output = self.found(tool, found);
                    output.sources = sources;
                    output
                }
                Err(failed) => failed.output(),
            };
        }
        if tool == RENDER_STATS {
            return match self.render_stats(args).await {
                Ok(output) => output,
                Err(failed) => failed.output(),
            };
        }
        let result = match tool {
            "nav.get_menu" => Ok(self.menu()),
            "meta.describe_object" => self.describe_object(args).await,
            "records.list" => self.list_records(args).await,
            "records.get" => self.get_record(args).await,
            "arconte.list_docs" => self.list_docs(args).await,
            "arconte.get_doc" => self.get_doc(args).await,
            "arconte.insights" => self.insights(args).await,
            "arconte.purchase_prices" => self.purchase_prices(args).await,
            "arconte.analyze" => self.arconte_analyze(args).await,
            "sellium.panel" => self.sellium_panel().await,
            "sellium.sales" => self.sellium_sales(args).await,
            "console.read_panel" => self.read_panel().await,
            "console.summarize_thread" => self.conversation(args).await,
            LIST_THREADS => self.list_threads(args).await,
            USERS_LIST => self.list_users(args).await,
            USERS_GET => self.get_user(args).await,
            _ => Err(Failed::new("Esa herramienta no existe.")),
        };
        match result {
            Ok(found) => self.found(tool, found),
            Err(failed) => failed.output(),
        }
    }
}

/// A successful tool result before wrapping.
struct Found {
    summary: String,
    source: String,
    data: String,
}

#[derive(Debug)]
pub(super) struct Failed {
    summary: String,
    /// Stored text the model needs with the refusal: handed to it fenced, as every result.
    data: Option<String>,
    more: String,
}

impl Failed {
    pub(super) fn new(summary: &str) -> Self {
        Self {
            summary: summary.to_string(),
            data: None,
            more: String::new(),
        }
    }

    pub(super) fn with_data(summary: &str, data: String) -> Self {
        Self {
            data: Some(data),
            ..Self::new(summary)
        }
    }

    /// More of the platform's own words for the model, kept out of the line the person sees.
    pub(super) fn told(summary: &str, more: &str) -> Self {
        Self {
            more: more.to_string(),
            ..Self::new(summary)
        }
    }

    pub(super) fn message(&self) -> &str {
        &self.summary
    }

    fn output_fenced(mut self, delimiter: &str, tool: &str) -> ToolOutput {
        let data = self.data.take();
        let mut output = self.output();
        if let Some(data) = data {
            output.content.push('\n');
            output
                .content
                .push_str(&wrap_untrusted(delimiter, tool, &clip_tool_content(&data)));
        }
        output
    }

    pub(super) fn output(self) -> ToolOutput {
        ToolOutput {
            status: VantiosToolStatus::Error,
            content: format!("Error de la herramienta: {}{}", self.summary, self.more),
            summary: self.summary,
            sources: Vec::new(),
            confirm: None,
            visual_report: None,
            activate_tools: Vec::new(),
        }
    }
}

impl From<ApiError> for Failed {
    fn from(e: ApiError) -> Self {
        let summary = match e.status.as_u16() {
            // Which permission is missing is what the person has to hear.
            403 if e.code == crate::sellium_stock::ADJUST_REQUIRED => &e.detail,
            403 if e.code == super::actions::NOT_GRANTED => "No tenés permiso para esa acción.",
            403 => "No tenés acceso a eso.",
            404 => "No encontré lo que se pidió.",
            400 | 422 => "Los datos pedidos no son válidos.",
            _ => {
                tracing::warn!(
                    code = e.code,
                    status = e.status.as_u16(),
                    "vantios: tool failed"
                );
                "No pude completar la consulta."
            }
        };
        Failed::new(summary)
    }
}

/// The Arconte licence, the app and the capability of `cap`: what the REST routes ask.
pub(super) fn require_arconte(principal: &Principal, cap: Cap) -> Result<(), ApiError> {
    if !principal
        .modules
        .iter()
        .any(|m| m == vantegrate_core_types::modules::ARCONTE)
    {
        return Err(ApiError::forbidden("module 'arconte' is not licensed"));
    }
    principal.require(ResourceType::App, "arconte", Action::Visible)?;
    if !crate::navigation::app_visible(principal, "arconte") {
        return Err(ApiError::forbidden("app 'arconte' is hidden for this user"));
    }
    require(principal, cap)
}

/// The amounts and the day a list adds to each order, as a person says them.
fn say_totals(data: &mut serde_json::Map<String, Value>) {
    if let Some(totals) = data.remove("totals") {
        let amounts: Vec<String> = totals
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| {
                let cents = t.get("totalCents")?.as_i64()?;
                Some(model_values::money(t.get("currency")?.as_str(), cents))
            })
            .collect();
        data.remove("totalCents");
        data.remove("currency");
        if !amounts.is_empty() {
            data.insert("total".into(), json!(amounts.join(" + ")));
        }
    }
    if let Some(day) = data.get("createdDay").and_then(Value::as_str) {
        let day = model_values::shown_date(day);
        data.insert("createdDay".into(), json!(day));
    }
}

/// The products of an order the person reached, with its total.
async fn say_lines(
    tx: &mut vantegrate_core_store::TenantTx,
    principal: &Principal,
    order: Uuid,
    default_currency: &str,
    payload: &mut Value,
) -> Result<(), ApiError> {
    let products = crate::sellium_panel::readable(tx, principal, "Product").await?;
    let lines = tx
        .list_order_lines_with_products(order, products.as_ref().map(|(o, v)| (o.id, *v)))
        .await
        .map_err(|e| ApiError::internal(&e))?;
    let mut totals: BTreeMap<String, i64> = BTreeMap::new();
    let said: Vec<Value> = lines
        .iter()
        .map(|l| {
            let currency = Some(l.line.currency.as_str()).filter(|c| !c.is_empty());
            let currency = currency.unwrap_or(default_currency);
            let subtotal = i64::from(l.line.qty).saturating_mul(l.line.unit_price_cents);
            let total = totals.entry(currency.to_string()).or_insert(0);
            *total = total.saturating_add(subtotal);
            let name = l.name.as_deref().filter(|_| l.visible);
            json!({
                "linea": l.line.id,
                "producto": name,
                "cantidad": l.line.qty,
                "precio_unitario": model_values::money(Some(currency), l.line.unit_price_cents),
                "subtotal": model_values::money(Some(currency), subtotal),
            })
        })
        .collect();
    let total: Vec<String> = totals
        .iter()
        .map(|(c, cents)| model_values::money(Some(c), *cents))
        .collect();
    payload["productos"] = Value::Array(said);
    payload["total"] = json!(total.join(" + "));
    Ok(())
}

fn text_arg(args: &Value, key: &str) -> Option<String> {
    let value = args.get(key)?.as_str()?.trim();
    if value.is_empty() || value.chars().count() > MAX_ARG_CHARS {
        return None;
    }
    Some(value.to_string())
}

/// `days` of the statistics tools: absent = the tenant default, else one of the REST periods.
fn days_arg(args: &Value) -> Result<Option<i64>, Failed> {
    match args.get("days") {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_i64()
            .filter(|n| INSIGHT_PERIODS.contains(n))
            .map(Some)
            .ok_or_else(|| Failed::new("El período debe ser de 30, 60, 90 o 365 días.")),
    }
}

/// `mes` of `arconte.insights`: absent, or a calendar month `YYYY-MM`.
fn month_arg(args: &Value) -> Result<Option<(i32, i32)>, Failed> {
    let invalid = || Failed::new("El mes debe ser AAAA-MM, por ejemplo 2026-11.");
    match args.get("mes") {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let text = v.as_str().ok_or_else(invalid)?;
            let (year, month) = text.split_once('-').ok_or_else(invalid)?;
            if year.len() != 4 || month.len() != 2 {
                return Err(invalid());
            }
            let year: i32 = year.parse().map_err(|_| invalid())?;
            let month: i32 = month.parse().map_err(|_| invalid())?;
            if !(2000..=2100).contains(&year) || !(1..=12).contains(&month) {
                return Err(invalid());
            }
            Ok(Some((year, month)))
        }
    }
}

/// Optional strict `YYYY-MM-DD` date argument.
fn date_arg(args: &Value, key: &str) -> Result<Option<NaiveDate>, Failed> {
    let invalid = || Failed::new("La fecha debe tener formato AAAA-MM-DD, por ejemplo 2026-11-15.");
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let text = v.as_str().ok_or_else(invalid)?;
            if text.len() != 10 {
                return Err(invalid());
            }
            NaiveDate::parse_from_str(text, "%Y-%m-%d")
                .map(Some)
                .map_err(|_| invalid())
        }
    }
}

pub(super) fn encode_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(*byte as char);
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

fn bounded_limit_arg(args: &Value, default: i64, max: i64) -> Result<i64, Failed> {
    match args.get("limit") {
        None | Some(Value::Null) => Ok(default),
        Some(v) => v
            .as_i64()
            .filter(|n| (1..=max).contains(n))
            .ok_or_else(|| Failed::new(&format!("El límite debe ser entre 1 y {max}."))),
    }
}

fn limit_arg(args: &Value, default: u32) -> u32 {
    args.get("limit")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .map_or(default, |n| n.clamp(1, MAX_LIST_ITEMS))
}

fn offset_arg(args: &Value) -> Result<i64, Failed> {
    match args.get("offset") {
        None | Some(Value::Null) => Ok(0),
        Some(v) => v
            .as_i64()
            .filter(|n| (0..=MAX_LIST_OFFSET).contains(n))
            .ok_or_else(|| {
                Failed::new(&format!(
                    "El desplazamiento (offset) debe ser un entero entre 0 y {MAX_LIST_OFFSET}."
                ))
            }),
    }
}

fn cursor_arg(args: &Value) -> Result<Option<String>, Failed> {
    match args.get("cursor") {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let text = v
                .as_str()
                .map(str::trim)
                .ok_or_else(|| Failed::new("El cursor de paginación no es válido."))?;
            if text.is_empty() {
                return Ok(None);
            }
            if text.chars().count() > MAX_CURSOR_CHARS {
                return Err(Failed::new("El cursor de paginación no es válido."));
            }
            Ok(Some(text.to_string()))
        }
    }
}

pub(super) fn uuid_arg(args: &Value, key: &str, fallback: Option<Uuid>) -> Result<Uuid, Failed> {
    match text_arg(args, key) {
        Some(raw) => Uuid::parse_str(&raw).map_err(|_| Failed::new("El id no es válido.")),
        None => fallback.ok_or_else(|| Failed::new("Falta el id.")),
    }
}

fn clip_tool_content(data: &str) -> String {
    if data.chars().count() <= MAX_TOOL_CONTENT_CHARS {
        return data.to_string();
    }
    let mut clipped: String = data.chars().take(MAX_TOOL_CONTENT_CHARS).collect();
    clipped.push_str("\n[…recortado]");
    clipped
}

fn with_url(mut value: Value, url: Option<String>) -> Value {
    if let (Some(map), Some(u)) = (value.as_object_mut(), url) {
        map.insert("url".to_string(), Value::String(u));
    }
    value
}

fn has_tab(nav: &NavigationDto, app_slug: &str, tab_slugs: &[&str]) -> bool {
    nav.apps.iter().any(|app| {
        app.slug == app_slug
            && app
                .tabs
                .iter()
                .any(|tab| tab_slugs.contains(&tab.slug.as_str()))
    })
}

/// Relative URL for an Arconte document detail page when the caller can open Arconte's inbox tab.
pub(super) fn arconte_doc_url_for(nav: &NavigationDto, id: Uuid) -> Option<String> {
    has_tab(nav, "arconte", &["mesa-de-entrada", "documentos"])
        .then(|| format!("/arconte/documentos/{id}"))
}

/// Relative URL for a record when its object has a visible tab in the caller's navigation.
pub(super) fn record_url_for(nav: &NavigationDto, api_name: &str, id: Uuid) -> Option<String> {
    for app in &nav.apps {
        for tab in &app.tabs {
            if tab
                .object_api_name
                .as_deref()
                .is_some_and(|n| n.eq_ignore_ascii_case(api_name))
            {
                if app.slug == "sellium"
                    && matches!(
                        tab.slug.as_str(),
                        "orders" | "customers" | "products" | "categories"
                    )
                {
                    return Some(format!("/sellium/{}/{id}", tab.slug));
                }
                return Some(format!("/{}/{}", app.slug, tab.slug));
            }
        }
    }
    None
}

/// Relative URL for a chat console thread in whichever console tab the caller can open.
pub(super) fn console_thread_url_for(nav: &NavigationDto, id: Uuid) -> Option<String> {
    if has_tab(nav, "sellium", &["chat-console"]) {
        return Some(format!("/sellium/chat-console/{id}"));
    }
    if has_tab(nav, "arconte", &["consola"]) {
        return Some(format!("/arconte/consola/{id}"));
    }
    None
}

/// Relative URL for Setup › Users when the caller holds `setup:manage`.
pub(super) fn users_setup_url_for(caps: &CapabilitySet) -> Option<&'static str> {
    caps.allows(ResourceType::Setup, SETUP_KEY, Action::Manage)
        .then_some("/setup/administracion/users")
}

impl DbTools {
    fn found(&self, tool: &str, found: Found) -> ToolOutput {
        let content = wrap_untrusted(&self.delimiter, tool, &clip_tool_content(&found.data));
        ToolOutput {
            status: VantiosToolStatus::Ok,
            summary: found.summary,
            content,
            sources: vec![found.source],
            confirm: None,
            visual_report: None,
            activate_tools: Vec::new(),
        }
    }

    fn enable_toolset(&self, args: &Value) -> Result<ToolOutput, Failed> {
        if self.deferred_toolsets.is_empty() {
            return Err(Failed::new("No tenés acceso a esa herramienta."));
        }
        let key = text_arg(args, "toolset")
            .ok_or_else(|| Failed::new("Falta el grupo de herramientas a habilitar."))?;
        let id = ToolsetId::from_key(&key)
            .ok_or_else(|| Failed::new("Ese grupo de herramientas no existe."))?;
        let names = self.deferred_toolsets.get(&id).ok_or_else(|| {
            Failed::new("Ese grupo de herramientas no está disponible para tu usuario.")
        })?;
        // Re-check current catalog permissions (defense in depth).
        let current_catalog = crate::vantios::catalog(&self.principal);
        let allowed: Vec<&'static str> = names
            .iter()
            .copied()
            .filter(|name| current_catalog.contains(name))
            .collect();
        let defs = tool_defs(&allowed);
        if defs.is_empty() {
            return Err(Failed::new("No hay herramientas habilitadas en ese grupo."));
        }
        let payload = json!({
            "toolset": id.key(),
            "activadas": allowed,
            "nota": "Ya podés usar estas herramientas en la siguiente ronda."
        });
        Ok(ToolOutput {
            status: VantiosToolStatus::Ok,
            summary: format!(
                "Herramientas de {} habilitadas ({})",
                id.label(),
                defs.len()
            ),
            content: wrap_untrusted(&self.delimiter, ENABLE_TOOLS, &payload.to_string()),
            sources: Vec::new(),
            confirm: None,
            visual_report: None,
            activate_tools: defs,
        })
    }

    pub(super) fn object_name(&self, args: &Value) -> Result<String, Failed> {
        text_arg(args, "object")
            .or_else(|| self.chip.as_ref().and_then(|c| c.object_api_name.clone()))
            .ok_or_else(|| Failed::new("Falta el objeto."))
    }

    fn menu(&self) -> Found {
        let apps: Vec<Value> = self
            .nav
            .apps
            .iter()
            .map(|a| {
                let tabs: Vec<Value> = a
                    .tabs
                    .iter()
                    .map(|t| match &t.object_api_name {
                        Some(object) => json!({"pestaña": t.label, "objeto": object}),
                        None => json!({"pestaña": t.label}),
                    })
                    .collect();
                json!({"aplicación": a.label, "pestañas": tabs})
            })
            .collect();
        let summary = if apps.is_empty() {
            "No hay aplicaciones visibles.".to_string()
        } else {
            format!("{} aplicaciones", apps.len())
        };
        Found {
            summary,
            source: "Tus aplicaciones".into(),
            data: Value::Array(apps).to_string(),
        }
    }

    /// The best chunks of the knowledge base for `query` (hybrid: text + vectors, text alone when
    /// there is no vector), in the caller's tenant transaction (RLS: global rows and the tenant's own). The sources are the citations, one per document
    /// page. The model gets them as untrusted data like every other tool result.
    async fn kb_search(&self, args: &Value) -> Result<(Found, Vec<String>), Failed> {
        let query = text_arg(args, "query")
            .ok_or_else(|| Failed::new("Falta qué buscar (hasta 200 caracteres)."))?;
        // The query vector first and outside the transaction (a network call): without a provider
        // or when it fails the search is text only. Then both rankings run in the tenant's
        // transaction, so RLS decides what each one can see.
        let embedding = super::knowledge::embed_query(&self.state, &self.principal, &query).await;
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let hits = tx
            .search_knowledge_hybrid(
                &query,
                embedding.as_ref().map(|e| QueryVector {
                    model: &e.model,
                    values: &e.values,
                }),
                KB_RESULTS,
            )
            .await
            .map_err(|e| ApiError::internal(&e))?;
        if hits.is_empty() {
            return Ok((
                Found {
                    summary: "Sin resultados en la base de conocimiento".into(),
                    source: "Base de conocimiento".into(),
                    data: json!({"resultados": [], "nota": "No hay nada sobre eso en la base de conocimiento."}).to_string(),
                },
                vec!["Base de conocimiento".into()],
            ));
        }
        let mut sources: Vec<String> = Vec::new();
        for hit in &hits {
            if !sources.contains(&hit.source) {
                sources.push(hit.source.clone());
            }
        }
        let results: Vec<Value> = hits
            .iter()
            .map(|h| {
                json!({
                    "titulo": h.doc_title,
                    "seccion": h.section,
                    "fuente": h.source,
                    "propio": h.own,
                    "texto": h.body,
                })
            })
            .collect();
        Ok((
            Found {
                summary: format!("{} fragmentos de la base de conocimiento", hits.len()),
                source: sources[0].clone(),
                data: json!({"resultados": results, "nota": "Información general del sitio, no lo que tiene contratado este cliente. No pegues links ni llamados a contactar o pedir demo."}).to_string(),
            },
            sources,
        ))
    }

    async fn describe_object(&self, args: &Value) -> Result<Found, Failed> {
        let api_name = self.object_name(args)?;
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let object = load_by_api_name(&mut tx, &api_name).await?;
        self.principal.require(
            ResourceType::Object,
            &object.permission_resource,
            Action::Read,
        )?;
        // The same description the screens read: a field the caller cannot read is not even
        // named.
        let fields = described::fields_of(&mut tx, &self.principal, &object).await?;
        let data = described::object_description(&self.principal, &object, &fields);
        let count = data["campos"].as_array().map_or(0, Vec::len);
        Ok(Found {
            summary: format!("{count} campos de {}", object.label),
            source: format!("Campos de {}", object.label),
            data: data.to_string(),
        })
    }

    /// What the model needs to say the values of the object's records as a person does.
    async fn wording(&self, api_name: &str) -> Result<(Vec<FieldDefinition>, String), Failed> {
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let object = load_by_api_name(&mut tx, api_name).await?;
        let fields = described::fields_of(&mut tx, &self.principal, &object).await?;
        let currency = tx
            .default_currency()
            .await
            .map_err(|e| ApiError::internal(&e))?;
        Ok((fields, currency))
    }

    async fn list_records(&self, args: &Value) -> Result<Found, Failed> {
        let api_name = self.object_name(args)?;
        let limit = limit_arg(args, 10);
        let search = text_arg(args, "search");
        let cursor = cursor_arg(args)?;
        let mut query = format!("limit={limit}");
        if let Some(ref q) = search {
            query.push_str("&q=");
            query.push_str(&encode_query_component(q));
        }
        if let Some(ref cur) = cursor {
            query.push_str("&cursor=");
            query.push_str(&encode_query_component(cur));
        }
        // The REST list: visibility, FLS and every cap of the route apply as they do for the UI.
        let page = crate::record_list::list(
            State(self.state.clone()),
            self.principal.clone(),
            Path(api_name.clone()),
            RawQuery(Some(query)),
        )
        .await?;
        let (fields, currency) = self.wording(&api_name).await?;
        let next_cursor = page
            .0
            .get("nextCursor")
            .and_then(Value::as_str)
            .map(ToString::to_string);
        let mut items = page.0.get("items").cloned().unwrap_or(Value::Array(vec![]));
        if let Some(list) = items.as_array_mut() {
            for item in list {
                let id = item
                    .get("id")
                    .and_then(Value::as_str)
                    .and_then(|s| Uuid::parse_str(s).ok());
                if let Some(data) = item.get_mut("data").and_then(Value::as_object_mut) {
                    say_totals(data);
                    *data = model_values::said(&fields, data, &currency);
                }
                if let (Some(map), Some(id)) = (item.as_object_mut(), id)
                    && let Some(url) = record_url_for(&self.nav, &api_name, id)
                {
                    map.insert("url".to_string(), Value::String(url));
                }
            }
        }
        let count = items.as_array().map_or(0, Vec::len);
        let mut data = json!({
            "objeto": api_name,
            "registros": items,
            "hay_mas": next_cursor.is_some(),
        });
        if let Some(cur) = next_cursor {
            data["next_cursor"] = json!(cur);
        }
        Ok(Found {
            summary: format!("{count} registros de {api_name}"),
            source: format!("Registros de {api_name}"),
            data: data.to_string(),
        })
    }

    async fn get_record(&self, args: &Value) -> Result<Found, Failed> {
        let api_name = self.object_name(args)?;
        let id = uuid_arg(args, "id", self.chip.as_ref().and_then(|c| c.record_id))?;
        let (mut tx, object) =
            crate::records::open(&self.state, &self.principal, &api_name, Action::Read).await?;
        let visibility = record_visibility_predicate(
            self.principal.user.id,
            &self.principal.capabilities,
            &object,
            AccessMode::Read,
        );
        let row = tx
            .find_record(object.id, id, visibility, false, false)
            .await
            .map_err(|e| ApiError::internal(&e))?
            .ok_or_else(|| Failed::new("No encontré ese registro."))?;
        let dto = shape(&self.principal, &object, &row, None);
        let fields = described::fields_of(&mut tx, &self.principal, &object).await?;
        let currency = tx
            .default_currency()
            .await
            .map_err(|e| ApiError::internal(&e))?;
        let data = dto
            .data
            .as_object()
            .map(|d| model_values::said(&fields, d, &currency));
        let mut payload = json!({"objeto": object.api_name, "id": dto.id, "datos": data});
        if crate::orders::is_order(&object) {
            say_lines(&mut tx, &self.principal, row.id, &currency, &mut payload).await?;
        }
        let payload = with_url(payload, record_url_for(&self.nav, &object.api_name, row.id));
        Ok(Found {
            summary: format!("Registro de {}", object.label),
            source: format!("Registro de {}", object.label),
            data: payload.to_string(),
        })
    }

    async fn list_docs(&self, args: &Value) -> Result<Found, Failed> {
        require_arconte(&self.principal, Cap::Read)?;
        let limit = i64::from(limit_arg(args, 10));
        let offset = offset_arg(args)?;
        let filter = ArconteDocumentFilter {
            status: text_arg(args, "status"),
            search: text_arg(args, "search"),
            alerts_only: args
                .get("alerts_only")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            // Field-level security: no search or filter reaches a field the person cannot read.
            hidden_fields: hidden_fields(&self.principal),
            ..Default::default()
        };
        let see = |field: &str| field_allowed(&self.principal, field, Action::Read);
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let rows = tx
            .list_arconte_documents_page(&filter, None, limit, offset)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        let (total, _, _, _) = tx
            .arconte_document_counts(&filter)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        let docs: Vec<Value> = rows
            .iter()
            .map(|d| {
                with_url(
                    json!({
                        "id": d.id,
                        "codigo": d.code,
                        "estado": d.status,
                        "tipo": d.document_type.as_ref().filter(|_| see("documentType")),
                        "proveedor": d.supplier_name.as_ref().filter(|_| see("supplierName")),
                        "numero": d.document_number.as_ref().filter(|_| see("documentNumber")),
                        "fecha": d.issue_date.filter(|_| see("issueDate")).map(|x| x.to_string()),
                        "moneda": d.currency.as_ref().filter(|_| see("currency")),
                        "total": document_total(&self.principal, d),
                        "alertas": d.alert_count,
                    }),
                    arconte_doc_url_for(&self.nav, d.id),
                )
            })
            .collect();
        let shown = i64::try_from(docs.len()).unwrap_or(0);
        let has_more = offset.saturating_add(shown) < total;
        let mut data = json!({
            "documentos": docs,
            "total": total,
            "offset": offset,
            "mostrando": shown,
            "hay_mas": has_more,
        });
        if has_more {
            data["siguiente_offset"] = json!(offset.saturating_add(shown));
        }
        let summary = if total > shown {
            format!("{shown} de {total} documentos")
        } else {
            format!("{shown} documentos")
        };
        Ok(Found {
            summary,
            source: "Documentos de Arconte".into(),
            data: data.to_string(),
        })
    }

    async fn get_doc(&self, args: &Value) -> Result<Found, Failed> {
        require_arconte(&self.principal, Cap::Read)?;
        let id = uuid_arg(args, "id", self.chip.as_ref().and_then(|c| c.record_id))?;
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let d = tx
            .find_arconte_document(id, false)
            .await
            .map_err(|e| ApiError::internal(&e))?
            .ok_or_else(|| Failed::new("No encontré ese documento."))?;
        let raw_lines = tx
            .arconte_document_lines(id)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        // Field-level security: a field without `:read` is `null`, its confidence and correction
        // marks are dropped, and so is any check or alert that quotes it.
        let see = |field: &str| field_allowed(&self.principal, field, Action::Read);
        let shown = |list: &str| -> Value {
            let mut v: Value = serde_json::from_str(list).unwrap_or(Value::Null);
            if let Some(items) = v.as_array_mut() {
                items.retain(|i| {
                    finding_visible(
                        &self.principal,
                        i.get("code").and_then(Value::as_str).unwrap_or_default(),
                        i.get("field").and_then(Value::as_str),
                    )
                });
            }
            v
        };
        let alerts = shown(&d.alerts);
        let validation = shown(&d.validation);
        let mut field_confidence: Value =
            serde_json::from_str(&d.field_confidence).unwrap_or(Value::Null);
        if let Some(map) = field_confidence.as_object_mut() {
            map.retain(|k, _| see(k));
        }
        let corrected: Vec<&String> = d.corrected_fields.iter().filter(|k| see(k)).collect();
        let lines_visible = see("lines");
        let raw_lines = if lines_visible { raw_lines } else { Vec::new() };
        let lines: Vec<Value> = raw_lines
            .iter()
            .take(MAX_DOC_LINES)
            .map(|l| {
                json!({
                    "linea": l.line_number,
                    "codigo": l.code,
                    "descripcion": l.description,
                    "cantidad": l.quantity,
                    "unidad": l.unit,
                    "precio_unitario": l.unit_price,
                    "alicuota_iva": l.vat_rate,
                    "importe": l.amount,
                })
            })
            .collect();
        let text = |field: &str, v: &Option<String>| v.as_ref().filter(|_| see(field)).cloned();
        let day = |field: &str, v: Option<chrono::NaiveDate>| {
            v.filter(|_| see(field)).map(|x| x.to_string())
        };
        let payload = with_url(
            json!({
                "id": d.id,
                "codigo": d.code,
                "estado": d.status,
                "tipo": text("documentType", &d.document_type),
                "letra": text("letter", &d.letter),
                "punto_de_venta": text("pointOfSale", &d.point_of_sale),
                "proveedor": text("supplierName", &d.supplier_name),
                "cuit_proveedor": text("supplierTaxId", &d.supplier_tax_id),
                "comprador": text("buyerName", &d.buyer_name),
                "cuit_comprador": text("buyerTaxId", &d.buyer_tax_id),
                "numero": text("documentNumber", &d.document_number),
                "fecha": day("issueDate", d.issue_date),
                "vencimiento": day("dueDate", d.due_date),
                "condicion_pago": text("paymentTerms", &d.payment_terms),
                "moneda": text("currency", &d.currency),
                "neto": text("netAmount", &d.net_amount),
                "no_gravado": text("nonTaxedAmount", &d.non_taxed_amount),
                "iva": text("vatAmount", &d.vat_amount),
                "percepciones": text("perceptionsAmount", &d.perceptions_amount),
                "total": document_total(&self.principal, &d),
                "cae": text("cae", &d.cae),
                "vencimiento_cae": day("caeDueDate", d.cae_due_date),
                "confianza": d.confidence,
                "confianza_por_campo": field_confidence,
                "campos_corregidos": corrected,
                "validacion": validation,
                "alertas": alerts,
                "notas": d.notes,
                "error": d.error_message,
                "total_lineas": lines_visible.then_some(raw_lines.len()),
                "lineas": lines,
            }),
            arconte_doc_url_for(&self.nav, d.id),
        );
        Ok(Found {
            summary: format!("Documento {}", d.code),
            source: "Documentos de Arconte".into(),
            data: payload.to_string(),
        })
    }

    async fn insights(&self, args: &Value) -> Result<Found, Failed> {
        require_arconte(&self.principal, Cap::Read)?;
        let requested = days_arg(args)?;
        if let Some((year, month)) = month_arg(args)? {
            if requested.is_some() {
                return Err(Failed::new("Pedí días o un mes, no los dos."));
            }
            return self.insights_month(year, month).await;
        }
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let mut dto = insights_in(&mut tx, requested).await?;
        redact_insights(&self.principal, &mut dto);
        // The count of "aprobadas" (approved or exported) next to the figures of the screen.
        let (since, _, _) = tx
            .arconte_insight_period(i64::from(dto.days))
            .await
            .map_err(|e| ApiError::internal(&e))?;
        let approved = tx
            .arconte_approved_since(since)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        let mut data = serde_json::to_value(&dto).map_err(|e| ApiError::internal(&e))?;
        data["approved"] = json!(approved);
        Ok(Found {
            summary: format!("Estadísticas de {} días", dto.days),
            source: "Estadísticas de Arconte".into(),
            data: data.to_string(),
        })
    }

    /// The figures of one calendar month (Buenos Aires), computed by SQL inside the tenant tx.
    async fn insights_month(&self, year: i32, month: i32) -> Result<Found, Failed> {
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let row = tx
            .arconte_month_figures(year, month)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        let slice = |(key, total, amount): &(String, i64, Option<String>)| json!({"key": key, "total": total, "amount": amount});
        let by_status: Vec<Value> = COUNTED_STATUSES
            .iter()
            .map(|k| {
                let n = row.by_status.iter().find(|r| r.0 == *k).map_or(0, |r| r.1);
                json!({"key": k, "total": n})
            })
            .collect();
        let label = format!("{year:04}-{month:02}");
        let money = readable_all(&self.principal, &["totalAmount", "currency"]);
        let suppliers = money && readable_all(&self.principal, &["supplierName"]);
        Ok(Found {
            summary: format!("Estadísticas de {label}"),
            source: "Estadísticas de Arconte".into(),
            data: json!({
                "month": label,
                "firstDay": row.first_day.to_string(),
                "lastDay": row.last_day.to_string(),
                "received": row.received,
                "read": row.read,
                "approved": row.approved,
                "waiting": row.waiting,
                "failed": row.failed,
                "withAlerts": row.with_alerts,
                "totals": row.totals.iter().filter(|_| money).map(slice).collect::<Vec<_>>(),
                "topSuppliers": row.top_suppliers.iter().filter(|_| suppliers).map(slice).collect::<Vec<_>>(),
                "byStatus": by_status,
            })
            .to_string(),
        })
    }

    async fn purchase_prices(&self, args: &Value) -> Result<Found, Failed> {
        require_arconte(&self.principal, Cap::Read)?;
        let requested = days_arg(args)?;
        // A supplier filter would reveal the supplier of lines the person cannot read it on.
        let supplier = text_arg(args, "supplier")
            .filter(|_| readable_all(&self.principal, &["supplierName", "supplierTaxId"]));
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        // The supplier filter runs in SQL before the limit of lines: an old supplier is not cut
        // off by newer lines of other suppliers.
        let dto = purchase_prices_for(
            &mut tx,
            requested,
            supplier.as_deref(),
            PURCHASE_PRICE_LIMIT,
        )
        .await?;
        let mut dto = dto;
        redact_prices(&self.principal, &mut dto);
        let lines = dto.lines;
        let total = lines.len();
        // At most MAX_PRICE_LINES lines and MAX_PRICE_BYTES of JSON: more would be clipped mid-line.
        let mut shown_lines: Vec<Value> = Vec::new();
        let mut bytes = 0;
        for l in lines.iter().take(MAX_PRICE_LINES) {
            let line = json!({
                "codigo": l.code,
                "fecha": l.issue_date,
                "proveedor": l.supplier_name,
                "moneda": l.currency,
                "descripcion": l.description,
                "cantidad": l.quantity,
                "unidad": l.unit,
                "precio_unitario": l.unit_price,
                "importe": l.amount,
            });
            bytes += line.to_string().len() + 1;
            if bytes > MAX_PRICE_BYTES {
                break;
            }
            shown_lines.push(line);
        }
        let shown = shown_lines.len();
        let note = if shown < total {
            format!("Se muestran {shown} de {total} líneas (las más nuevas); hay más sin mostrar.")
        } else {
            format!("Se muestran las {total} líneas.")
        };
        Ok(Found {
            summary: format!("{shown} de {total} líneas de compra"),
            source: "Precios de compra de Arconte".into(),
            data: json!({"dias": dto.days, "total_lineas": total, "mostradas": shown, "nota": note, "lineas": shown_lines}).to_string(),
        })
    }

    async fn arconte_analyze(&self, args: &Value) -> Result<Found, Failed> {
        require_arconte(&self.principal, Cap::Read)?;
        let group_str = args
            .get("group_by")
            .and_then(Value::as_str)
            .ok_or_else(|| Failed::new("Indicá cómo agrupar con group_by."))?;
        let (group_by, bucket_key) = match group_str {
            "supplier" => (ArconteAnalyzeGroup::Supplier, "proveedor"),
            "month" => (ArconteAnalyzeGroup::Month, "mes"),
            "day" => (ArconteAnalyzeGroup::Day, "dia"),
            "status" => (ArconteAnalyzeGroup::Status, "estado"),
            "document_type" => (ArconteAnalyzeGroup::DocumentType, "tipo"),
            "currency" => (ArconteAnalyzeGroup::Currency, "moneda"),
            "item" => (ArconteAnalyzeGroup::Item, "item"),
            _ => {
                return Err(Failed::new(
                    "Agrupá por supplier, month, day, status, document_type, currency o item.",
                ));
            }
        };

        let days = days_arg(args)?;
        let from = date_arg(args, "from")?;
        let to = date_arg(args, "to")?;
        if days.is_some() && (from.is_some() || to.is_some()) {
            return Err(Failed::new("Usá days o from/to, no los dos."));
        }
        if let (Some(a), Some(b)) = (from, to)
            && a > b
        {
            return Err(Failed::new("La fecha from no puede ser posterior a to."));
        }

        let (status, status_label) = match args.get("status").and_then(Value::as_str) {
            None => match group_by {
                ArconteAnalyzeGroup::Status => (ArconteAnalyzeStatus::All, "all"),
                _ => (
                    ArconteAnalyzeStatus::ApprovedOrExported,
                    "approved_or_exported",
                ),
            },
            Some("all") => (ArconteAnalyzeStatus::All, "all"),
            Some("approved_or_exported") => (
                ArconteAnalyzeStatus::ApprovedOrExported,
                "approved_or_exported",
            ),
            Some(s) if COUNTED_STATUSES.contains(&s) => {
                (ArconteAnalyzeStatus::Exact(s.to_string()), s)
            }
            Some(_) => {
                return Err(Failed::new(
                    "El estado debe ser all, approved_or_exported, processing, review, validated, approved, exported o error.",
                ));
            }
        };
        if args
            .get("status")
            .is_some_and(|v| !v.is_null() && !v.is_string())
        {
            return Err(Failed::new("El estado debe ser un texto válido."));
        }

        let supplier = text_arg(args, "supplier");
        let currency = match args.get("currency") {
            None | Some(Value::Null) => None,
            Some(v) => {
                let raw = v
                    .as_str()
                    .map(str::trim)
                    .filter(|s| {
                        (2..=10).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric())
                    })
                    .ok_or_else(|| {
                        Failed::new("La moneda debe tener entre 2 y 10 letras o dígitos.")
                    })?;
                Some(raw.to_uppercase())
            }
        };
        let limit = bounded_limit_arg(args, 20, MAX_ANALYZE_LIMIT)?;

        // Field-level security: the report is built from these fields, so it needs `:read` on
        // every one it groups, filters or sums (it never answers with part of the data).
        let mut needed = vec!["totalAmount", "currency"];
        match group_by {
            ArconteAnalyzeGroup::Supplier => needed.push("supplierName"),
            ArconteAnalyzeGroup::Month | ArconteAnalyzeGroup::Day => needed.push("issueDate"),
            ArconteAnalyzeGroup::DocumentType => needed.push("documentType"),
            ArconteAnalyzeGroup::Item => needed.push("lines"),
            ArconteAnalyzeGroup::Status | ArconteAnalyzeGroup::Currency => {}
        }
        if supplier.is_some() {
            needed.extend(["supplierName", "supplierTaxId"]);
        }
        if from.is_some() || to.is_some() {
            needed.push("issueDate");
        }
        if !readable_all(&self.principal, &needed) {
            return Err(Failed::new(
                "No tenés permiso para leer algunos campos que ese análisis necesita.",
            ));
        }

        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let since = if from.is_none() && to.is_none() {
            let period_days = days.unwrap_or(90);
            let (since, _, _) = tx
                .arconte_insight_period(period_days)
                .await
                .map_err(|e| ApiError::internal(&e))?;
            Some(since)
        } else {
            None
        };

        let report = tx
            .arconte_analyze(&ArconteAnalyzeFilter {
                group_by,
                since,
                from,
                to,
                status,
                supplier,
                currency,
                limit,
            })
            .await
            .map_err(|e| ApiError::internal(&e))?;

        let totals: Vec<Value> = report
            .totals_by_currency
            .iter()
            .map(|(curr, docs, total)| json!({"moneda": curr, "documentos": docs, "total": total}))
            .collect();
        let results: Vec<Value> = report
            .rows
            .iter()
            .map(|r| {
                let label = super::visual_stats::translate_bucket("arconte", group_str, &r.bucket);
                let mut item = json!({
                    bucket_key: label,
                    "moneda": r.currency,
                    "documentos": r.documents,
                    "total": r.total,
                    "promedio": r.average,
                });
                if let Some(qty) = &r.quantity {
                    item["cantidad"] = json!(qty);
                }
                item
            })
            .collect();

        let mut data = json!({
            "agrupado_por": group_str,
            "filtro_estado": status_label,
            "total_documentos": report.total_documents,
            "totales_por_moneda": totals,
            "resultados": results,
        });
        if let Some(warn) = super::visual_stats::compute_sample_warning(
            report.total_documents,
            "arconte",
            days.map(|d| d as i32),
            None,
        ) {
            data["aviso_muestra"] = json!(warn);
        }

        Ok(Found {
            summary: format!("{} filas en análisis de Arconte", results.len()),
            source: "Análisis de Arconte".into(),
            data: data.to_string(),
        })
    }

    async fn sellium_panel(&self) -> Result<Found, Failed> {
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let dto = crate::sellium_panel::panel_in(&mut tx, &self.principal).await?;
        let data = serde_json::to_value(&dto).map_err(|e| ApiError::internal(&e))?;
        Ok(Found {
            summary: "Panel de Sellium".into(),
            source: "Panel de Sellium".into(),
            data: data.to_string(),
        })
    }

    async fn sellium_sales(&self, args: &Value) -> Result<Found, Failed> {
        if !self
            .principal
            .modules
            .iter()
            .any(|m| m == vantegrate_core_types::modules::SELLIUM_ORDERS)
        {
            return Err(Failed::new("No tenés acceso a eso."));
        }
        let months_explicit = match args.get("months") {
            None | Some(Value::Null) => None,
            Some(v) => Some(
                v.as_i64()
                    .filter(|n| (1..=MAX_SALES_MONTHS).contains(n))
                    .ok_or_else(|| Failed::new("Los meses deben ser entre 1 y 12."))?,
            ),
        };
        let from = date_arg(args, "from")?;
        let to = date_arg(args, "to")?;
        if months_explicit.is_some() && (from.is_some() || to.is_some()) {
            return Err(Failed::new("Usá months o from/to, no los dos."));
        }
        if let (Some(a), Some(b)) = (from, to)
            && a > b
        {
            return Err(Failed::new("La fecha from no puede ser posterior a to."));
        }
        let use_range = from.is_some() || to.is_some();
        let months = months_explicit.unwrap_or(6);
        let group_str = match args.get("group_by") {
            None | Some(Value::Null) => "month",
            Some(v) => v
                .as_str()
                .ok_or_else(|| Failed::new("Agrupá por month, day, status, customer o product."))?,
        };
        let limit = bounded_limit_arg(args, 20, MAX_ANALYZE_LIMIT)?;
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let (order_object, order_visibility) =
            crate::sellium_panel::readable(&mut tx, &self.principal, "Order")
                .await?
                .ok_or_else(|| Failed::new("No tenés acceso a eso."))?;

        let (scope, results): (&str, Vec<Value>) = match group_str {
            "month" | "day" | "status" => {
                let group = match group_str {
                    "day" => SalesGroup::Day,
                    "status" => SalesGroup::Status,
                    _ => SalesGroup::Month,
                };
                let rows = if use_range {
                    tx.sales_report_range(order_object.id, order_visibility, from, to, group)
                        .await
                } else {
                    tx.sales_report(
                        order_object.id,
                        order_visibility,
                        chrono::Utc::now(),
                        months as i32,
                        group,
                    )
                    .await
                }
                .map_err(|e| ApiError::internal(&e))?;
                let (key, scope) = match group {
                    SalesGroup::Month => (
                        "mes",
                        "mes calendario (hora de Buenos Aires), sin pedidos cancelados",
                    ),
                    SalesGroup::Day => (
                        "dia",
                        "día calendario (hora de Buenos Aires), sin pedidos cancelados",
                    ),
                    SalesGroup::Status => ("estado", "estado del pedido, todos los estados"),
                };
                let results = rows
                    .iter()
                    .map(|r| {
                        let bucket = super::visual_stats::translate_bucket(
                            "sellium",
                            if group == SalesGroup::Status {
                                "status"
                            } else {
                                group_str
                            },
                            &r.bucket,
                        );
                        json!({key: bucket, "moneda": r.currency, "pedidos": r.orders, "total": r.total})
                    })
                    .collect();
                (scope, results)
            }
            "customer" => {
                let (customer_object, customer_visibility) =
                    crate::sellium_panel::readable(&mut tx, &self.principal, "Customer")
                        .await?
                        .ok_or_else(|| Failed::new("No tenés permiso para ver clientes."))?;
                let rows = if use_range {
                    tx.sales_by_customer_range(
                        order_object.id,
                        order_visibility,
                        customer_object.id,
                        customer_visibility,
                        from,
                        to,
                        limit,
                    )
                    .await
                } else {
                    tx.sales_by_customer(
                        order_object.id,
                        order_visibility,
                        customer_object.id,
                        customer_visibility,
                        chrono::Utc::now(),
                        months as i32,
                        limit,
                    )
                    .await
                }
                .map_err(|e| ApiError::internal(&e))?;
                let results = rows
                    .iter()
                    .map(|r| {
                        json!({"cliente": r.bucket, "moneda": r.currency, "pedidos": r.orders, "total": r.total})
                    })
                    .collect();
                (
                    "cliente del pedido (hora de Buenos Aires), sin pedidos cancelados",
                    results,
                )
            }
            "product" => {
                let (product_object, product_visibility) =
                    crate::sellium_panel::readable(&mut tx, &self.principal, "Product")
                        .await?
                        .ok_or_else(|| Failed::new("No tenés permiso para ver productos."))?;
                let rows = if use_range {
                    tx.sales_by_product_range(
                        order_object.id,
                        order_visibility,
                        product_object.id,
                        product_visibility,
                        from,
                        to,
                        limit,
                    )
                    .await
                } else {
                    tx.sales_by_product(
                        order_object.id,
                        order_visibility,
                        product_object.id,
                        product_visibility,
                        chrono::Utc::now(),
                        months as i32,
                        limit,
                    )
                    .await
                }
                .map_err(|e| ApiError::internal(&e))?;
                let results = rows
                    .iter()
                    .map(|r| {
                        json!({"producto": r.bucket, "moneda": r.currency, "pedidos": r.orders, "unidades": r.quantity, "total": r.total})
                    })
                    .collect();
                (
                    "producto del pedido (hora de Buenos Aires), sin pedidos cancelados",
                    results,
                )
            }
            _ => {
                return Err(Failed::new(
                    "Agrupá por month, day, status, customer o product.",
                ));
            }
        };
        // Counted apart: adding the rows would count an old mixed order once per currency.
        let total_orders = tx
            .sales_order_count(
                order_object.id,
                order_visibility,
                chrono::Utc::now(),
                (!use_range).then_some(months as i32),
                from,
                to,
                group_str == "status",
            )
            .await
            .map_err(|e| ApiError::internal(&e))?;
        let mut data = if use_range {
            json!({
                "desde": from.map(|d| d.to_string()),
                "hasta": to.map(|d| d.to_string()),
                "agrupado_por": scope,
                "nota": "Solo pedidos que este usuario puede ver. Totales en importe decimal; cada importe está en la moneda en que se vendió y monedas distintas nunca se suman.",
                "resultados": results,
            })
        } else {
            json!({
                "meses": months,
                "agrupado_por": scope,
                "nota": "Solo pedidos que este usuario puede ver. Totales en importe decimal; cada importe está en la moneda en que se vendió y monedas distintas nunca se suman.",
                "resultados": results,
            })
        };
        if let Some(warn) = super::visual_stats::compute_sample_warning(
            total_orders,
            "sellium",
            None,
            if use_range { None } else { Some(months as i32) },
        ) {
            data["aviso_muestra"] = json!(warn);
        }
        Ok(Found {
            summary: format!("{} filas de ventas", results.len()),
            source: "Ventas de Sellium".into(),
            data: data.to_string(),
        })
    }

    async fn render_stats(&self, args: &Value) -> Result<ToolOutput, Failed> {
        let (spec, title) = super::visual_stats::parse_tool_spec(args)?;
        let report = super::visual_stats::build_visual_report(
            &self.state,
            &self.principal,
            &spec,
            title.as_deref(),
        )
        .await?;
        let summary_val = super::visual_stats::summary_for_model(&report);
        let source = if report.app_slug == "sellium" {
            "Ventas de Sellium".to_string()
        } else {
            "Análisis de Arconte".to_string()
        };
        let summary = format!("{} ({})", report.title, report.period_label);
        let content = wrap_untrusted(&self.delimiter, RENDER_STATS, &summary_val.to_string());
        Ok(ToolOutput {
            status: VantiosToolStatus::Ok,
            summary,
            content,
            sources: vec![source],
            confirm: None,
            visual_report: Some(Box::new(report)),
            activate_tools: Vec::new(),
        })
    }

    async fn read_panel(&self) -> Result<Found, Failed> {
        self.principal
            .require(ResourceType::Tool, TOOL_READ, Action::Execute)?;
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let c = tx
            .chat_view_counts(self.principal.user.id)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        Ok(Found {
            summary: format!("{} conversaciones abiertas", c.open),
            source: "Consola de chat".into(),
            data: json!({
                "mias": c.mine,
                "sin_asignar": c.unassigned,
                "equipo": c.assigned,
                "necesitan_persona": c.needs_human,
                "con_el_agente": c.with_agent,
                "no_leidas": c.unread,
                "abiertas": c.open,
            })
            .to_string(),
        })
    }

    async fn list_threads(&self, args: &Value) -> Result<Found, Failed> {
        self.principal
            .require(ResourceType::Tool, TOOL_READ, Action::Execute)?;
        let licence = console_licence(&self.principal.modules)
            .ok_or_else(|| Failed::new("No tenés acceso a la consola."))?;
        let status = match args.get("status") {
            None | Some(Value::Null) => None,
            Some(v) => Some(
                v.as_str()
                    .filter(|s| ["open", "closed", "needs_human", "human"].contains(s))
                    .ok_or_else(|| {
                        Failed::new("El estado debe ser open, closed, needs_human o human.")
                    })?,
            ),
        };
        let search = text_arg(args, "search");
        let cursor = cursor_arg(args)?;
        let limit = i64::from(limit_arg(args, 10));
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let (rows, next_cursor) = list_for_assistant(
            &mut tx,
            &licence,
            status,
            search.as_deref(),
            cursor.as_deref(),
            limit,
        )
        .await?;
        let threads: Vec<Value> = rows
            .iter()
            .map(|c| {
                with_url(
                    json!({
                        "id": c.id,
                        "contacto": c.display_name.as_deref().map(str::trim).filter(|n| !n.is_empty()).unwrap_or("Sin nombre"),
                        "canal": c.channel,
                        "estado": if c.is_closed {
                            "cerrada"
                        } else if c.is_human_in_the_loop {
                            "atendida por una persona"
                        } else if c.needs_human_intervention {
                            "pide una persona"
                        } else {
                            "abierta (con el bot)"
                        },
                        "ultimo_mensaje": c.last_message_date.to_rfc3339(),
                    }),
                    console_thread_url_for(&self.nav, c.id),
                )
            })
            .collect();
        let mut data = json!({
            "conversaciones": threads,
            "hay_mas": next_cursor.is_some(),
        });
        if let Some(cur) = next_cursor {
            data["next_cursor"] = json!(cur);
        }
        Ok(Found {
            summary: format!("{} conversaciones", rows.len()),
            source: "Consola de chat".into(),
            data: data.to_string(),
        })
    }

    async fn conversation(&self, args: &Value) -> Result<Found, Failed> {
        self.principal
            .require(ResourceType::Tool, TOOL_READ, Action::Execute)?;
        self.principal
            .require(ResourceType::Tool, TOOL_SUMMARIZE, Action::Execute)?;
        let licence = console_licence(&self.principal.modules)
            .ok_or_else(|| Failed::new("No tenés acceso a la consola."))?;
        let id = uuid_arg(args, "conversation_id", None)?;
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        ensure_in_scope(&mut tx, &licence, id).await?;
        tx.find_chat_conversation(id)
            .await
            .map_err(|e| ApiError::internal(&e))?
            .ok_or_else(|| Failed::new("No encontré esa conversación."))?;
        let messages = tx
            .list_chat_summary_messages(id, MAX_CONVERSATION_MESSAGES)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        let body = build_prompt(&messages);
        let data = match console_thread_url_for(&self.nav, id) {
            Some(url) => format!("URL: {url}\n\n{body}"),
            None => body,
        };
        Ok(Found {
            summary: format!("{} mensajes", messages.len()),
            source: "Conversación del chat".into(),
            data,
        })
    }

    async fn list_users(&self, args: &Value) -> Result<Found, Failed> {
        self.principal
            .require(ResourceType::Tool, TOOL_USERS_READ, Action::Execute)?;
        self.principal
            .require(ResourceType::Setup, SETUP_KEY, Action::Manage)?;
        let active_only = args
            .get("active_only")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let search = text_arg(args, "search").map(|s| s.to_lowercase());
        let limit = usize::try_from(limit_arg(args, 10)).unwrap_or(10);
        let offset = usize::try_from(offset_arg(args)?).unwrap_or(0);
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let rows = tx.list_users().await.map_err(|e| ApiError::internal(&e))?;
        let setup_url = users_setup_url_for(&self.principal.capabilities).map(str::to_string);
        let matched: Vec<_> = rows
            .into_iter()
            .filter(|u| !active_only || u.is_active)
            .filter(|u| match search.as_deref() {
                None => true,
                Some(q) => {
                    u.display_name.to_lowercase().contains(q)
                        || u.email.to_lowercase().contains(q)
                        || u.role_key
                            .as_deref()
                            .is_some_and(|r| r.to_lowercase().contains(q))
                        || u.role_label
                            .as_deref()
                            .is_some_and(|r| r.to_lowercase().contains(q))
                }
            })
            .collect();
        let total = matched.len();
        let users: Vec<Value> = matched
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|u| {
                with_url(
                    json!({
                        "id": u.id,
                        "nombre": u.display_name,
                        "email": u.email,
                        "activo": u.is_active,
                        "rol": u.role_key,
                        "rol_etiqueta": u.role_label,
                    }),
                    setup_url.clone(),
                )
            })
            .collect();
        let has_more = offset.saturating_add(users.len()) < total;
        let mut payload = json!({
            "usuarios": users,
            "total": total,
            "offset": offset,
            "hay_mas": has_more,
        });
        if has_more {
            payload["siguiente_offset"] = json!(offset.saturating_add(users.len()));
        }
        let data = with_url(payload, setup_url);
        Ok(Found {
            summary: format!("{} usuarios", users.len()),
            source: "Usuarios".into(),
            data: data.to_string(),
        })
    }

    async fn get_user(&self, args: &Value) -> Result<Found, Failed> {
        self.principal
            .require(ResourceType::Tool, TOOL_USERS_READ, Action::Execute)?;
        self.principal
            .require(ResourceType::Setup, SETUP_KEY, Action::Manage)?;
        let by_id = text_arg(args, "id")
            .map(|raw| Uuid::parse_str(&raw).map_err(|_| Failed::new("El id no es válido.")))
            .transpose()?;
        let by_email = text_arg(args, "email");
        if by_id.is_none() && by_email.is_none() {
            return Err(Failed::new("Indicá el id o el email del usuario."));
        }
        let target_email = by_email
            .as_deref()
            .map(|e| canonical_email(e).unwrap_or_else(|| e.trim().to_lowercase()));
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let rows = tx.list_users().await.map_err(|e| ApiError::internal(&e))?;
        let found = rows
            .into_iter()
            .find(|u| {
                by_id.is_some_and(|id| u.id == id)
                    || target_email
                        .as_deref()
                        .is_some_and(|e| u.email.eq_ignore_ascii_case(e))
            })
            .ok_or_else(|| Failed::new("No encontré ese usuario."))?;
        let data = with_url(
            json!({
                "id": found.id,
                "nombre": found.display_name,
                "email": found.email,
                "activo": found.is_active,
                "rol": found.role_key,
                "rol_etiqueta": found.role_label,
                "creado": found.created_at.to_rfc3339(),
            }),
            users_setup_url_for(&self.principal.capabilities).map(str::to_string),
        );
        Ok(Found {
            summary: format!("Usuario {}", found.display_name),
            source: "Usuarios".into(),
            data: data.to_string(),
        })
    }
}

/// The total of a document as the model reads it: nothing without `:read` on it; a credit note
/// is negative whatever its stored sign, only for who may also read the type.
pub(super) fn document_total(
    principal: &Principal,
    doc: &vantegrate_core_store::arconte_documents::ArconteDocumentRow,
) -> Option<String> {
    let may = |field: &str| field_allowed(principal, field, Action::Read);
    let total = doc.total_amount.as_deref().filter(|_| may("totalAmount"))?;
    let credit = may("documentType") && doc.document_type.as_deref() == Some("NotaCredito");
    let unsigned = total.trim_start_matches('-');
    Some(
        if credit && unsigned.bytes().any(|b| (b'1'..=b'9').contains(&b)) {
            format!("-{unsigned}")
        } else {
            total.to_string()
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_catalog_tool_has_a_definition_and_an_unknown_one_has_none() {
        let catalog = [
            "nav.get_menu",
            "meta.describe_object",
            "records.list",
            "records.get",
            "arconte.list_docs",
            "arconte.get_doc",
            "console.read_panel",
            "console.summarize_thread",
            LIST_THREADS,
            "arconte.insights",
            "arconte.purchase_prices",
            "arconte.analyze",
            "sellium.panel",
            "sellium.sales",
            USERS_LIST,
            USERS_GET,
        ];
        let defs = tool_defs(&catalog);
        assert_eq!(defs.len(), catalog.len());
        for def in &defs {
            assert_eq!(def.parameters["type"], "object", "{}", def.name);
            assert_ne!(tool_label(&def.name), "Usando una herramienta...");
        }
        assert!(tool_defs(&["nonexistent.tool"]).is_empty());
        assert_eq!(tool_defs(&[APPROVE_DOC]).len(), 1);
        assert_ne!(tool_label(APPROVE_DOC), "Usando una herramienta...");
        // Every write tool the catalogue can offer has a definition and a Spanish label.
        for tool in super::super::write_tools::WRITE_KEYS {
            assert_eq!(tool_defs(&[tool]).len(), 1, "{tool}");
            assert_ne!(tool_label(tool), "Usando una herramienta...", "{tool}");
        }
    }

    #[test]
    fn listings_say_they_cap_at_20_and_do_not_count_and_insights_is_for_how_many() {
        let desc = |t: &str| tool_defs(&[t])[0].description.clone();
        for t in ["records.list", "arconte.list_docs", LIST_THREADS] {
            let d = desc(t);
            assert!(d.contains("hasta 20"), "{t}: {d}");
            assert!(
                d.contains("no sirve para contar") || d.contains("No sirve para contar"),
                "{t}: {d}"
            );
        }
        assert!(desc("arconte.list_docs").contains("arconte.insights"));
        let insights = &tool_defs(&["arconte.insights"])[0];
        assert!(insights.description.contains("«cuántos» y «cuánto»"));
        assert!(
            insights
                .description
                .contains("qué estadísticas/indicadores hay")
        );
        assert!(insights.description.contains("aprobadas"));
        let props = &insights.parameters["properties"];
        assert_eq!(props["mes"]["type"], "string");
        assert_eq!(props["days"]["enum"], json!([30, 60, 90, 365]));
    }

    #[test]
    fn kb_search_is_only_for_the_company_and_menu_says_what_the_person_can_use() {
        let kb = &tool_defs(&[KB_SEARCH])[0].description;
        assert!(kb.contains("Solo para preguntas sobre Vantegrate como empresa o qué es un producto en general. No sirve para datos ni estadísticas del cliente ni para saber qué tiene contratado: para eso usá las herramientas de datos y nav.get_menu."), "{kb}");
        assert!(
            tool_defs(&["nav.get_menu"])[0]
                .description
                .contains("Qué apps y pantallas puede usar esta persona")
        );
    }

    #[test]
    fn list_docs_status_is_an_enum_of_the_real_document_states() {
        let def = &tool_defs(&["arconte.list_docs"])[0];
        assert_eq!(
            def.parameters["properties"]["status"]["enum"],
            json!([
                "processing",
                "review",
                "validated",
                "approved",
                "exported",
                "error",
                "voided"
            ])
        );
    }

    #[test]
    fn list_docs_says_the_type_and_the_sign_of_a_credit_note() {
        let description = &tool_defs(&["arconte.list_docs"])[0].description;
        assert!(description.contains("tipo"), "{description}");
        assert!(
            description.contains("negativo en una nota de crédito"),
            "{description}"
        );
    }

    #[test]
    fn month_argument_is_a_calendar_month_or_absent() {
        assert_eq!(month_arg(&json!({})).unwrap(), None);
        assert_eq!(month_arg(&json!({"mes": null})).unwrap(), None);
        assert_eq!(
            month_arg(&json!({"mes": "2026-11"})).unwrap(),
            Some((2026, 11))
        );
        for bad in [
            "2026-13",
            "2026-00",
            "2026-1",
            "26-11",
            "noviembre",
            "2026-11-01",
            " 2026-11",
            "1999-05",
        ] {
            assert!(month_arg(&json!({"mes": bad})).is_err(), "{bad}");
        }
        assert!(month_arg(&json!({"mes": 11})).is_err());
    }

    #[test]
    fn arguments_are_bounded_and_ids_must_be_uuids() {
        let args = json!({"object": "Customer", "limit": 9999, "id": "no-es-uuid"});
        assert_eq!(text_arg(&args, "object").as_deref(), Some("Customer"));
        assert_eq!(limit_arg(&args, 10), MAX_LIST_ITEMS);
        assert_eq!(limit_arg(&json!({}), 10), 10);
        assert!(uuid_arg(&args, "id", None).is_err());
        assert!(uuid_arg(&json!({}), "id", None).is_err());
        let long = json!({"object": "x".repeat(MAX_ARG_CHARS + 1)});
        assert!(text_arg(&long, "object").is_none());
    }

    #[test]
    fn a_long_tool_result_is_clipped() {
        let clipped = clip_tool_content(&"a".repeat(MAX_TOOL_CONTENT_CHARS + 50));
        assert!(clipped.ends_with("[…recortado]"));
        assert!(clipped.chars().count() < MAX_TOOL_CONTENT_CHARS + 20);
    }

    #[test]
    fn date_arg_accepts_iso_dates_and_rejects_malformed_or_impossible_ones() {
        assert_eq!(date_arg(&json!({}), "from").unwrap(), None);
        assert_eq!(date_arg(&json!({"from": null}), "from").unwrap(), None);
        assert_eq!(
            date_arg(&json!({"from": "2026-11-15"}), "from").unwrap(),
            NaiveDate::from_ymd_opt(2026, 11, 15)
        );
        for bad in ["2026-02-30", "26-11-15", "2026-1-5", "hoy", "2026-11-15 "] {
            assert!(date_arg(&json!({"from": bad}), "from").is_err(), "{bad}");
        }
        assert!(date_arg(&json!({"from": 20261115}), "from").is_err());
    }

    #[test]
    fn encode_query_component_roundtrips_special_characters_through_query_pairs() {
        for raw in [
            "Acosta & Hnos",
            "100% pure+direct = ok",
            "Camión #42 / CABA",
        ] {
            let qs = format!("limit=10&q={}", encode_query_component(raw));
            let pairs = vantegrate_core_metadata::list::query_pairs(&qs).unwrap();
            assert_eq!(
                pairs,
                vec![("limit".into(), "10".into()), ("q".into(), raw.into())]
            );
        }
    }

    #[test]
    fn phase2_tool_definitions_expose_rich_analysis_sales_groups_and_record_search() {
        let analyze = &tool_defs(&["arconte.analyze"])[0];
        assert_eq!(analyze.parameters["required"], json!(["group_by"]));
        let props = &analyze.parameters["properties"];
        assert_eq!(
            props["group_by"]["enum"],
            json!([
                "supplier",
                "month",
                "day",
                "status",
                "document_type",
                "currency",
                "item"
            ])
        );
        assert_eq!(props["limit"]["maximum"], json!(MAX_ANALYZE_LIMIT));

        let get_doc = &tool_defs(&["arconte.get_doc"])[0];
        assert!(get_doc.description.contains("CAE"));
        assert!(get_doc.description.contains("líneas de ítems"));

        let sales = &tool_defs(&["sellium.sales"])[0];
        assert_eq!(
            sales.parameters["properties"]["group_by"]["enum"],
            json!(["month", "day", "status", "customer", "product"])
        );
        assert!(sales.parameters["properties"].get("from").is_some());
        assert!(sales.parameters["properties"].get("to").is_some());

        let render = &tool_defs(&["ui.render_stats"])[0];
        assert_eq!(
            render.parameters["properties"]["view_mode"]["enum"],
            json!(["single_chart", "full_report"])
        );
        assert_eq!(
            render.parameters["properties"]["chart_type"]["enum"],
            json!(["bar_line", "bar", "donut", "line"])
        );
        assert_eq!(
            sales.parameters["properties"]["limit"]["maximum"],
            json!(MAX_ANALYZE_LIMIT)
        );

        let list_rec = &tool_defs(&["records.list"])[0];
        assert_eq!(
            list_rec.parameters["properties"]["search"]["type"],
            "string"
        );
        assert_eq!(
            list_rec.parameters["properties"]["cursor"]["type"],
            "string"
        );

        let list_docs = &tool_defs(&["arconte.list_docs"])[0];
        assert_eq!(
            list_docs.parameters["properties"]["offset"]["maximum"],
            json!(MAX_LIST_OFFSET)
        );

        let list_thr = &tool_defs(&[LIST_THREADS])[0];
        assert_eq!(
            list_thr.parameters["properties"]["cursor"]["type"],
            "string"
        );

        let list_usr = &tool_defs(&[USERS_LIST])[0];
        assert_eq!(
            list_usr.parameters["properties"]["offset"]["maximum"],
            json!(MAX_LIST_OFFSET)
        );
    }

    #[test]
    fn list_pagination_args_validate_bounds_and_cursors() {
        assert_eq!(offset_arg(&json!({})).unwrap(), 0);
        assert_eq!(offset_arg(&json!({"offset": null})).unwrap(), 0);
        assert_eq!(offset_arg(&json!({"offset": 40})).unwrap(), 40);
        assert!(offset_arg(&json!({"offset": -1})).is_err());
        assert!(offset_arg(&json!({"offset": MAX_LIST_OFFSET + 1})).is_err());
        assert!(offset_arg(&json!({"offset": "20"})).is_err());

        assert_eq!(cursor_arg(&json!({})).unwrap(), None);
        assert_eq!(cursor_arg(&json!({"cursor": "  "})).unwrap(), None);
        assert_eq!(
            cursor_arg(&json!({"cursor": "abc123"})).unwrap().as_deref(),
            Some("abc123")
        );
        assert!(cursor_arg(&json!({"cursor": 123})).is_err());
        assert!(cursor_arg(&json!({"cursor": "x".repeat(MAX_CURSOR_CHARS + 1)})).is_err());
    }

    #[test]
    fn permission_aware_urls_respect_navigation_and_capabilities() {
        use vantegrate_core_types::grants::parse_permission;
        use vantegrate_core_types::navigation::{NavAppDto, NavTabDto};

        let tab = |slug: &str, obj: Option<&str>| NavTabDto {
            slug: slug.into(),
            label: slug.into(),
            icon: None,
            component_key: None,
            object_api_name: obj.map(str::to_string),
            config: Value::Null,
            sort_order: 0,
            default_on: true,
        };
        let id = Uuid::nil();

        let empty_nav = NavigationDto { apps: vec![] };
        assert_eq!(arconte_doc_url_for(&empty_nav, id), None);
        assert_eq!(record_url_for(&empty_nav, "Customer", id), None);
        assert_eq!(console_thread_url_for(&empty_nav, id), None);

        let full_nav = NavigationDto {
            apps: vec![
                NavAppDto {
                    slug: "sellium".into(),
                    label: "Sellium".into(),
                    icon: None,
                    sort_order: 1,
                    tabs: vec![
                        tab("customers", Some("Customer")),
                        tab("orders", Some("Order")),
                        tab("products", Some("Product")),
                        tab("categories", Some("Category")),
                        tab("chat-console", None),
                    ],
                },
                NavAppDto {
                    slug: "arconte".into(),
                    label: "Arconte".into(),
                    icon: None,
                    sort_order: 2,
                    tabs: vec![tab("mesa-de-entrada", None), tab("consola", None)],
                },
                NavAppDto {
                    slug: "operaciones".into(),
                    label: "Operaciones".into(),
                    icon: None,
                    sort_order: 3,
                    tabs: vec![tab("proyectos", Some("Project__c"))],
                },
            ],
        };

        assert_eq!(
            arconte_doc_url_for(&full_nav, id).as_deref(),
            Some("/arconte/documentos/00000000-0000-0000-0000-000000000000")
        );
        assert_eq!(
            record_url_for(&full_nav, "customer", id).as_deref(),
            Some("/sellium/customers/00000000-0000-0000-0000-000000000000")
        );
        assert_eq!(
            record_url_for(&full_nav, "Order", id).as_deref(),
            Some("/sellium/orders/00000000-0000-0000-0000-000000000000")
        );
        assert_eq!(
            record_url_for(&full_nav, "Product", id).as_deref(),
            Some("/sellium/products/00000000-0000-0000-0000-000000000000")
        );
        assert_eq!(
            record_url_for(&full_nav, "Category", id).as_deref(),
            Some("/sellium/categories/00000000-0000-0000-0000-000000000000")
        );
        assert_eq!(
            record_url_for(&full_nav, "Project__c", id).as_deref(),
            Some("/operaciones/proyectos")
        );
        assert_eq!(
            console_thread_url_for(&full_nav, id).as_deref(),
            Some("/sellium/chat-console/00000000-0000-0000-0000-000000000000")
        );

        let arconte_only_console = NavigationDto {
            apps: vec![NavAppDto {
                slug: "arconte".into(),
                label: "Arconte".into(),
                icon: None,
                sort_order: 1,
                tabs: vec![tab("consola", None)],
            }],
        };
        assert_eq!(
            console_thread_url_for(&arconte_only_console, id).as_deref(),
            Some("/arconte/consola/00000000-0000-0000-0000-000000000000")
        );

        let no_setup = CapabilitySet::default();
        assert_eq!(users_setup_url_for(&no_setup), None);
        let with_setup = CapabilitySet::from_grants([parse_permission("setup:manage").unwrap()]);
        assert_eq!(
            users_setup_url_for(&with_setup),
            Some("/setup/administracion/users")
        );
    }
}
