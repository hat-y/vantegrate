//! The read tools of VantiOS: what the model is offered and what runs when it calls one.
//!
//! Every tool runs as the caller: the same capability checks, record visibility and field-level
//! security as the REST routes (the records tools call the same list/shape code). What a tool
//! returns to the model passes through [`wrap_untrusted`] so stored text cannot pose as
//! instructions. A write tool never runs here: it stores an `ai_pending_action` and asks the person
//! to confirm it ([`super::actions`] executes it after the owner says yes).

use axum::extract::{Path, RawQuery, State};
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_outbound::LlmToolDef;
use vantegrate_core_store::arconte_documents::ArconteDocumentFilter;
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_store::sellium_panel::SalesGroup;
use vantegrate_core_types::chat::TOOL_READ;
use vantegrate_core_types::grants::{Action, ResourceType};
use vantegrate_core_types::navigation::NavigationDto;
use vantegrate_core_types::vantios::VantiosToolStatus;

use super::turn::{ToolExecutor, ToolOutput};
use crate::app::AppState;
use crate::arconte_documents::{
    Cap, INSIGHT_PERIODS, PURCHASE_PRICE_LIMIT, insights_in, purchase_prices_for, require,
};
use crate::capability::Principal;
use crate::chat_console::{ensure_in_scope, list_for_assistant};
use crate::chat_summary::build_prompt;
use crate::custom_objects::load_by_api_name;
use crate::error::ApiError;
use crate::modules::console_licence;
use crate::permission_sets::begin;
use crate::records::{readable_fields, shape};
use crate::vantios::ResolvedChip;
use crate::vantios_prompt::wrap_untrusted;

const MAX_TOOL_CONTENT_CHARS: usize = 12_000;
const MAX_LIST_ITEMS: u32 = 20;
const MAX_ARG_CHARS: usize = 200;
/// Most price lines handed to the model; the result says how many there were.
const MAX_PRICE_LINES: usize = 50;
/// Budget of JSON for the price lines, under the clip of every tool result.
const MAX_PRICE_BYTES: usize = 11_000;
const MAX_SALES_MONTHS: i64 = 12;
const MAX_CONVERSATION_MESSAGES: i64 = 40;
/// How long a proposed write waits for its owner.
pub const PENDING_TTL_MINUTES: i64 = 15;
/// The write tool of Arconte: approve one document.
pub const APPROVE_DOC: &str = "arconte.approve_doc";
/// The read tool that finds the conversation ids the console actions need.
pub const LIST_THREADS: &str = "console.list_threads";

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
        "sellium.panel" => "Mirando el panel de Sellium...",
        "sellium.sales" => "Calculando ventas de Sellium...",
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
            "Lista las aplicaciones y pestañas que el usuario puede ver, con el objeto de cada pestaña.",
            json!({"type": "object", "properties": {}}),
        ),
        "meta.describe_object" => (
            "Describe los campos de un objeto que el usuario puede leer.",
            json!({"type": "object", "properties": {"object": object}, "required": ["object"]}),
        ),
        "records.list" => (
            "Lista registros de un objeto (los primeros, hasta 20).",
            json!({"type": "object", "properties": {
                "object": object,
                "limit": {"type": "integer", "minimum": 1, "maximum": MAX_LIST_ITEMS},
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
            "Lista documentos de Arconte (los más recientes primero).",
            json!({"type": "object", "properties": {
                "limit": {"type": "integer", "minimum": 1, "maximum": MAX_LIST_ITEMS},
                "status": {"type": "string", "description": "Estado del documento para filtrar."},
                "search": {"type": "string", "description": "Texto a buscar (proveedor, código, número)."},
                "alerts_only": {"type": "boolean"},
            }}),
        ),
        "arconte.get_doc" => (
            "Lee un documento de Arconte: estado, importes, proveedor y alertas.",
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
            "Busca conversaciones de la consola de chat (las más recientes primero, hasta 20): devuelve id, nombre del contacto, canal, estado y fecha del último mensaje, sin el texto de los mensajes. Sirve para obtener el id que piden las acciones de conversaciones.",
            json!({"type": "object", "properties": {
                "status": {"type": "string", "enum": ["open", "closed", "needs_human", "human"], "description": "open = abiertas, closed = cerradas, needs_human = piden una persona, human = atendidas por una persona."},
                "search": {"type": "string", "description": "Texto a buscar en el nombre, el teléfono o el último mensaje."},
                "limit": {"type": "integer", "minimum": 1, "maximum": MAX_LIST_ITEMS},
            }}),
        ),
        "arconte.insights" => (
            "Estadísticas de Arconte de los últimos 30, 60, 90 o 365 días: documentos recibidos, leídos, sin tocar, con alertas, importes por moneda, horas ahorradas, proveedores principales. Los números ya vienen calculados: no los sumes ni los recalcules.",
            json!({"type": "object", "properties": {
                "days": {"type": "integer", "enum": INSIGHT_PERIODS, "description": "Período en días. Si falta, el del cliente."},
            }}),
        ),
        "arconte.purchase_prices" => (
            "Precios de compra por línea de los documentos aprobados de Arconte en los últimos 30, 60, 90 o 365 días (los más nuevos primero; se devuelven como mucho 50 líneas y se avisa el total).",
            json!({"type": "object", "properties": {
                "days": {"type": "integer", "enum": INSIGHT_PERIODS, "description": "Período en días. Si falta, el del cliente."},
                "supplier": {"type": "string", "description": "Texto del nombre o CUIT del proveedor para filtrar."},
            }}),
        ),
        "sellium.panel" => (
            "Cifras del panel de Sellium: conversaciones por vista, pedidos por confirmar, productos con stock bajo, clientes y productos activos. Una sección en null no está disponible para este usuario.",
            json!({"type": "object", "properties": {}}),
        ),
        "sellium.sales" => (
            "Ventas de Sellium: cantidad de pedidos y suma de sus importes por mes calendario (hora de Buenos Aires, sin cancelados) o por estado, de los últimos meses. Solo cuenta los pedidos que el usuario puede ver. Los números ya vienen calculados: no los sumes.",
            json!({"type": "object", "properties": {
                "months": {"type": "integer", "minimum": 1, "maximum": MAX_SALES_MONTHS, "description": "Meses hacia atrás, el actual incluido. Por defecto 6."},
                "group_by": {"type": "string", "enum": ["month", "status"], "description": "Agrupar por mes o por estado. Por defecto month."},
            }}),
        ),
        APPROVE_DOC => (
            "Propone aprobar un documento de Arconte. No lo aprueba: la persona tiene que confirmarlo en pantalla.",
            json!({"type": "object", "properties": {
                "id": {"type": "string", "description": "UUID del documento."},
            }, "required": ["id"]}),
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
    /// The write actions the organization had enabled when the run started (a proposal reads
    /// them again before storing anything).
    pub enabled_actions: Vec<String>,
}

impl ToolExecutor for DbTools {
    async fn execute(&mut self, tool: &str, args: &Value) -> ToolOutput {
        // Defense in depth: the catalog already filtered what the model was offered, and the
        // executor asks the same question again with the caller's current capabilities.
        if !crate::vantios::catalog(&self.principal, &self.enabled_actions).contains(&tool) {
            return Failed::new("No tenés acceso a esa herramienta.").output();
        }
        if super::write_tools::is_write(tool) {
            return match self.propose_write(tool, args).await {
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
            "sellium.panel" => self.sellium_panel().await,
            "sellium.sales" => self.sellium_sales(args).await,
            "console.read_panel" => self.read_panel().await,
            "console.summarize_thread" => self.conversation(args).await,
            LIST_THREADS => self.list_threads(args).await,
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

pub(super) struct Failed {
    summary: String,
}

impl Failed {
    pub(super) fn new(summary: &str) -> Self {
        Self {
            summary: summary.to_string(),
        }
    }

    pub(super) fn output(self) -> ToolOutput {
        ToolOutput {
            status: VantiosToolStatus::Error,
            content: format!("Error de la herramienta: {}", self.summary),
            summary: self.summary,
            sources: Vec::new(),
            confirm: None,
        }
    }
}

impl From<ApiError> for Failed {
    fn from(e: ApiError) -> Self {
        let summary = match e.status.as_u16() {
            403 if e.code == "AI_ACTION_DISABLED" => {
                "Esa acción no está habilitada para tu organización."
            }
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

fn limit_arg(args: &Value, default: u32) -> u32 {
    args.get("limit")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .map_or(default, |n| n.clamp(1, MAX_LIST_ITEMS))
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

impl DbTools {
    fn found(&self, tool: &str, found: Found) -> ToolOutput {
        let content = wrap_untrusted(&self.delimiter, tool, &clip_tool_content(&found.data));
        ToolOutput {
            status: VantiosToolStatus::Ok,
            summary: found.summary,
            content,
            sources: vec![found.source],
            confirm: None,
        }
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

    async fn describe_object(&self, args: &Value) -> Result<Found, Failed> {
        let api_name = self.object_name(args)?;
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let object = load_by_api_name(&mut tx, &api_name).await?;
        self.principal.require(
            ResourceType::Object,
            &object.permission_resource,
            Action::Read,
        )?;
        let fields = tx
            .record_fields(object.id)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        // FLS: a field the caller cannot read is not even named.
        let readable = readable_fields(&self.principal, &object, fields);
        let described: Vec<Value> = readable
            .iter()
            .map(|f| json!({"campo": f.key(), "tipo": format!("{:?}", f.kind)}))
            .collect();
        Ok(Found {
            summary: format!("{} campos de {}", described.len(), object.label),
            source: format!("Campos de {}", object.label),
            data: json!({"objeto": object.api_name, "campos": described}).to_string(),
        })
    }

    async fn list_records(&self, args: &Value) -> Result<Found, Failed> {
        let api_name = self.object_name(args)?;
        let limit = limit_arg(args, 10);
        // The REST list: visibility, FLS and every cap of the route apply as they do for the UI.
        let page = crate::record_list::list(
            State(self.state.clone()),
            self.principal.clone(),
            Path(api_name.clone()),
            RawQuery(Some(format!("pageSize={limit}"))),
        )
        .await?;
        let items = page.0.get("items").cloned().unwrap_or(Value::Array(vec![]));
        let count = items.as_array().map_or(0, Vec::len);
        Ok(Found {
            summary: format!("{count} registros de {api_name}"),
            source: format!("Registros de {api_name}"),
            data: json!({"objeto": api_name, "registros": items}).to_string(),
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
        Ok(Found {
            summary: format!("Registro de {}", object.label),
            source: format!("Registro de {}", object.label),
            data: json!({"objeto": object.api_name, "id": dto.id, "datos": dto.data}).to_string(),
        })
    }

    async fn list_docs(&self, args: &Value) -> Result<Found, Failed> {
        require_arconte(&self.principal, Cap::Read)?;
        let limit = i64::from(limit_arg(args, 10));
        let filter = ArconteDocumentFilter {
            status: text_arg(args, "status"),
            source: None,
            since: None,
            search: text_arg(args, "search"),
            alerts_only: args
                .get("alerts_only")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        };
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let rows = tx
            .list_arconte_documents(&filter, limit)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        let docs: Vec<Value> = rows
            .iter()
            .map(|d| {
                json!({
                    "id": d.id,
                    "codigo": d.code,
                    "estado": d.status,
                    "proveedor": d.supplier_name,
                    "numero": d.document_number,
                    "fecha": d.issue_date.map(|x| x.to_string()),
                    "moneda": d.currency,
                    "total": d.total_amount,
                    "alertas": d.alert_count,
                })
            })
            .collect();
        Ok(Found {
            summary: format!("{} documentos", docs.len()),
            source: "Documentos de Arconte".into(),
            data: Value::Array(docs).to_string(),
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
        let alerts: Value = serde_json::from_str(&d.alerts).unwrap_or(Value::Null);
        Ok(Found {
            summary: format!("Documento {}", d.code),
            source: "Documentos de Arconte".into(),
            data: json!({
                "id": d.id,
                "codigo": d.code,
                "estado": d.status,
                "tipo": d.document_type,
                "proveedor": d.supplier_name,
                "cuit_proveedor": d.supplier_tax_id,
                "numero": d.document_number,
                "fecha": d.issue_date.map(|x| x.to_string()),
                "vencimiento": d.due_date.map(|x| x.to_string()),
                "moneda": d.currency,
                "neto": d.net_amount,
                "iva": d.vat_amount,
                "total": d.total_amount,
                "alertas": alerts,
                "error": d.error_message,
            })
            .to_string(),
        })
    }

    async fn insights(&self, args: &Value) -> Result<Found, Failed> {
        require_arconte(&self.principal, Cap::Read)?;
        let requested = days_arg(args)?;
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let dto = insights_in(&mut tx, requested).await?;
        let data = serde_json::to_value(&dto).map_err(|e| ApiError::internal(&e))?;
        Ok(Found {
            summary: format!("Estadísticas de {} días", dto.days),
            source: "Estadísticas de Arconte".into(),
            data: data.to_string(),
        })
    }

    async fn purchase_prices(&self, args: &Value) -> Result<Found, Failed> {
        require_arconte(&self.principal, Cap::Read)?;
        let requested = days_arg(args)?;
        let supplier = text_arg(args, "supplier");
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
        let months = match args.get("months") {
            None | Some(Value::Null) => 6,
            Some(v) => v
                .as_i64()
                .filter(|n| (1..=MAX_SALES_MONTHS).contains(n))
                .ok_or_else(|| Failed::new("Los meses deben ser entre 1 y 12."))?,
        };
        let group = match args.get("group_by").and_then(Value::as_str) {
            None | Some("month") => SalesGroup::Month,
            Some("status") => SalesGroup::Status,
            Some(_) => return Err(Failed::new("Agrupá por month o por status.")),
        };
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let (object, visibility) =
            crate::sellium_panel::readable(&mut tx, &self.principal, "Order")
                .await?
                .ok_or_else(|| Failed::new("No tenés acceso a eso."))?;
        let rows = tx
            .sales_report(
                object.id,
                visibility,
                chrono::Utc::now(),
                months as i32,
                group,
            )
            .await
            .map_err(|e| ApiError::internal(&e))?;
        let (key, scope) = match group {
            SalesGroup::Month => (
                "mes",
                "mes calendario (hora de Buenos Aires), sin pedidos cancelados",
            ),
            SalesGroup::Status => ("estado", "estado del pedido, todos los estados"),
        };
        let results: Vec<Value> = rows
            .iter()
            .map(|r| {
                json!({key: r.bucket, "moneda": r.currency, "pedidos": r.orders, "total": r.total})
            })
            .collect();
        Ok(Found {
            summary: format!("{} filas de ventas", results.len()),
            source: "Ventas de Sellium".into(),
            data: json!({
                "meses": months,
                "agrupado_por": scope,
                "nota": "Solo pedidos que este usuario puede ver. Totales en importe decimal; un pedido sin moneda se cuenta en la moneda por defecto del cliente (Setup › Moneda).",
                "resultados": results,
            })
            .to_string(),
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
        let limit = i64::from(limit_arg(args, 10));
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        let rows = list_for_assistant(&mut tx, &licence, status, search.as_deref(), limit).await?;
        let threads: Vec<Value> = rows
            .iter()
            .map(|c| {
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
                })
            })
            .collect();
        Ok(Found {
            summary: format!("{} conversaciones", threads.len()),
            source: "Consola de chat".into(),
            data: Value::Array(threads).to_string(),
        })
    }

    async fn conversation(&self, args: &Value) -> Result<Found, Failed> {
        self.principal
            .require(ResourceType::Tool, TOOL_READ, Action::Execute)?;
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
        Ok(Found {
            summary: format!("{} mensajes", messages.len()),
            source: "Conversación del chat".into(),
            data: build_prompt(&messages),
        })
    }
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
            "sellium.panel",
            "sellium.sales",
        ];
        let defs = tool_defs(&catalog);
        assert_eq!(defs.len(), catalog.len());
        for def in &defs {
            assert_eq!(def.parameters["type"], "object", "{}", def.name);
            assert_ne!(tool_label(&def.name), "Usando una herramienta...");
        }
        assert!(tool_defs(&["records.create"]).is_empty());
        assert_eq!(tool_defs(&[APPROVE_DOC]).len(), 1);
        assert_ne!(tool_label(APPROVE_DOC), "Usando una herramienta...");
        // Every write tool the catalogue can offer has a definition and a Spanish label.
        for tool in super::super::write_tools::WRITE_KEYS {
            assert_eq!(tool_defs(&[tool]).len(), 1, "{tool}");
            assert_ne!(tool_label(tool), "Usando una herramienta...", "{tool}");
        }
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
}
