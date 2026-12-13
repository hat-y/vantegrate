//! The write tools of groups A and C (T15, S11/S12) besides `arconte.approve_doc`: what the model
//! may propose and what runs when the owner confirms.
//!
//! A proposal never changes data. It checks the same gate as the catalogue (`actions::write_allowed`:
//! capability AND the action enabled for the organization), reads the real record, stores an
//! `ai_pending_action` with only ids and validated arguments, and builds the title and summary in
//! Spanish from that record. The confirmation reads the record again and runs the `*_in_tx`
//! function the REST route of the screen also runs (same checks, state rules and audit), in the
//! confirming transaction, tagged with where it came from.

use serde_json::{Map, Value, json};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::chat::ChatConversation;
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_store::vantios::AiPendingAction;
use vantegrate_core_types::arconte_documents::EXPORT_FORMATS;
use vantegrate_core_types::chat::MAX_GROUP_CHARS;
use vantegrate_core_types::grants::{Action, ResourceType};
use vantegrate_core_types::vantios::VantiosToolStatus;

use super::actions::{WriteDone, format_money, write_allowed};
use super::actions_catalog;
use super::tools::{APPROVE_DOC, DbTools, Failed, PENDING_TTL_MINUTES, uuid_arg};
use super::turn::{ConfirmRequest, ToolOutput};
use crate::arconte_documents::{export_in_tx, reprocess_in_tx, reprocessable};
use crate::capability::Principal;
use crate::chat_console::{
    AssignInput, assign_in_tx, ensure_in_scope, hitl_in_tx, is_live, set_closed_in_tx,
};
use crate::custom_objects::{load_by_api_name, object_not_found};
use crate::error::ApiError;
use crate::modules::console_licence;
use crate::permission_sets::begin;
use crate::records::soft_delete_or_restore_in_tx;

pub const REPROCESS_DOC: &str = "arconte.reprocess_doc";
pub const EXPORT_DOCS: &str = "arconte.export_docs";
pub const ASSIGN_THREAD: &str = "console.assign_thread";
pub const CLOSE_THREAD: &str = "console.close_thread";
pub const REOPEN_THREAD: &str = "console.reopen_thread";
pub const TAKE_CONTROL: &str = "console.take_control";
pub const RETURN_CONTROL: &str = "console.return_control";
pub const DELETE_RECORD: &str = "records.delete";
pub const RESTORE_RECORD: &str = "records.restore";

/// Every write tool VantiOS can propose today, in the order the catalogue offers them.
pub(super) const WRITE_KEYS: [&str; 10] = [
    APPROVE_DOC,
    REPROCESS_DOC,
    EXPORT_DOCS,
    ASSIGN_THREAD,
    CLOSE_THREAD,
    REOPEN_THREAD,
    TAKE_CONTROL,
    RETURN_CONTROL,
    DELETE_RECORD,
    RESTORE_RECORD,
];

/// Most documents one export proposal may name.
const MAX_EXPORT_IDS: usize = 100;
const MAX_NAME_CHARS: usize = 60;

pub(super) fn is_write(tool: &str) -> bool {
    WRITE_KEYS.contains(&tool)
}

pub fn label(tool: &str) -> Option<&'static str> {
    Some(match tool {
        REPROCESS_DOC => "Preparando el reprocesamiento del documento...",
        EXPORT_DOCS => "Preparando la exportación de facturas...",
        ASSIGN_THREAD => "Preparando la asignación de la conversación...",
        CLOSE_THREAD => "Preparando el cierre de la conversación...",
        REOPEN_THREAD => "Preparando la reapertura de la conversación...",
        TAKE_CONTROL => "Preparando la toma de control de la conversación...",
        RETURN_CONTROL => "Preparando la devolución de la conversación al bot...",
        DELETE_RECORD => "Preparando el borrado del registro...",
        RESTORE_RECORD => "Preparando la restauración del registro...",
        _ => return None,
    })
}

/// Name, description and JSON schema of a write tool of this module.
pub(super) fn definition(tool: &str) -> Option<(&'static str, Value)> {
    let thread = json!({"type": "string", "description": "UUID de la conversación de la consola."});
    let object = json!({"type": "string", "description": "Nombre técnico del objeto, como figura en nav.get_menu."});
    Some(match tool {
        REPROCESS_DOC => (
            "Propone volver a leer un documento de Arconte con el OCR. No lo reprocesa: la persona tiene que confirmarlo en pantalla.",
            json!({"type": "object", "properties": {
                "id": {"type": "string", "description": "UUID del documento."},
            }, "required": ["id"]}),
        ),
        EXPORT_DOCS => (
            "Propone exportar facturas de Arconte y marcarlas como exportadas. Sin ids, todas las aprobadas. No exporta: la persona tiene que confirmarlo en pantalla.",
            json!({"type": "object", "properties": {
                "ids": {"type": "array", "maxItems": MAX_EXPORT_IDS, "items": {"type": "string"}, "description": "UUID de los documentos; si falta, todos los aprobados."},
                "format": {"type": "string", "enum": EXPORT_FORMATS, "description": "Formato del archivo; si falta, el del cliente."},
            }}),
        ),
        ASSIGN_THREAD => (
            "Propone asignar una conversación de la consola a una persona y/o a un grupo (sin user_id queda sin persona). No asigna: la persona tiene que confirmarlo en pantalla.",
            json!({"type": "object", "properties": {
                "conversation_id": thread,
                "user_id": {"type": "string", "description": "UUID de la persona a cargo."},
                "group": {"type": "string", "description": "Clave del grupo de asignación."},
            }, "required": ["conversation_id"]}),
        ),
        CLOSE_THREAD => (
            "Propone cerrar una conversación de la consola. No la cierra: la persona tiene que confirmarlo en pantalla.",
            json!({"type": "object", "properties": {"conversation_id": thread}, "required": ["conversation_id"]}),
        ),
        REOPEN_THREAD => (
            "Propone reabrir una conversación cerrada de la consola. No la reabre: la persona tiene que confirmarlo en pantalla.",
            json!({"type": "object", "properties": {"conversation_id": thread}, "required": ["conversation_id"]}),
        ),
        TAKE_CONTROL => (
            "Propone tomar el control de una conversación (el bot deja de responder y queda asignada a la persona). No lo toma: la persona tiene que confirmarlo en pantalla.",
            json!({"type": "object", "properties": {"conversation_id": thread}, "required": ["conversation_id"]}),
        ),
        RETURN_CONTROL => (
            "Propone devolver una conversación al bot. No la devuelve: la persona tiene que confirmarlo en pantalla.",
            json!({"type": "object", "properties": {
                "conversation_id": thread,
                "unassign": {"type": "boolean", "description": "Dejarla también sin persona asignada."},
            }, "required": ["conversation_id"]}),
        ),
        DELETE_RECORD => (
            "Propone borrar un registro (borrado lógico, se puede restaurar). No lo borra: la persona tiene que confirmarlo en pantalla.",
            json!({"type": "object", "properties": {
                "object": object,
                "id": {"type": "string", "description": "UUID del registro."},
            }, "required": ["object", "id"]}),
        ),
        RESTORE_RECORD => (
            "Propone restaurar un registro borrado. No lo restaura: la persona tiene que confirmarlo en pantalla.",
            json!({"type": "object", "properties": {
                "object": object,
                "id": {"type": "string", "description": "UUID del registro."},
            }, "required": ["object", "id"]}),
        ),
        _ => return None,
    })
}

/// What a proposal stores and shows.
struct Draft {
    payload: Value,
    title: String,
    summary: String,
}

fn clip_name(name: &str) -> String {
    name.chars().take(MAX_NAME_CHARS).collect()
}

fn contact(conv: &ChatConversation) -> String {
    conv.display_name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map_or_else(|| "un contacto sin nombre".to_string(), clip_name)
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// The where-from member every audit row of a confirmed action carries.
pub(super) fn origin_of(action: &AiPendingAction) -> Value {
    json!({
        "initiatedFrom": "vantios",
        "pendingActionId": action.id.to_string(),
        "threadId": action.thread_id.to_string(),
    })
}

pub(super) fn invalid_payload() -> ApiError {
    ApiError::conflict(
        super::actions::UNKNOWN_ACTION,
        "La acción guardada no es válida.",
    )
}

fn payload_uuid(payload: &Value, key: &str) -> Result<Uuid, ApiError> {
    payload
        .get(key)
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(invalid_payload)
}

/// `user_id` / `group` of an assignment, from the model's arguments or the stored payload.
fn assignment_from(args: &Value) -> Result<AssignInput, String> {
    let user = match args.get("user_id") {
        None | Some(Value::Null) => None,
        Some(v) => Some(
            v.as_str()
                .and_then(|s| Uuid::parse_str(s.trim()).ok())
                .ok_or("El id de la persona no es válido.")?,
        ),
    };
    let group = match args.get("group") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => {
            let g = s.trim();
            if g.is_empty() || g.contains('\0') || g.chars().count() > MAX_GROUP_CHARS {
                return Err(format!(
                    "El grupo debe tener entre 1 y {MAX_GROUP_CHARS} caracteres."
                ));
            }
            Some(Some(g.to_string()))
        }
        Some(_) => return Err("El grupo debe ser un texto.".into()),
    };
    if user.is_none() && group.is_none() {
        return Err("Indicá una persona (user_id) o un grupo (group) para asignar.".into());
    }
    Ok(AssignInput { user, group })
}

impl DbTools {
    /// Stores the proposal of one write tool as a pending action. Nothing changes here.
    pub(super) async fn propose_write(
        &self,
        tool: &str,
        args: &Value,
    ) -> Result<ToolOutput, Failed> {
        let spec =
            actions_catalog::find(tool).ok_or_else(|| Failed::new("Esa herramienta no existe."))?;
        let mut tx = begin(&self.state, &self.principal.tenant).await?;
        // The settings as they are now, not as they were when the run started.
        let enabled = tx
            .ai_settings()
            .await
            .map_err(|e| ApiError::internal(&e))?
            .enabled_actions;
        write_allowed(&self.principal, &enabled, tool)?;
        let draft = match tool {
            APPROVE_DOC => self.draft_approval(&mut tx, args).await?,
            REPROCESS_DOC => self.draft_reprocess(&mut tx, args).await?,
            EXPORT_DOCS => self.draft_export(&mut tx, args).await?,
            ASSIGN_THREAD => self.draft_assign(&mut tx, args).await?,
            CLOSE_THREAD | REOPEN_THREAD => self.draft_close(&mut tx, args, tool).await?,
            TAKE_CONTROL | RETURN_CONTROL => self.draft_control(&mut tx, args, tool).await?,
            DELETE_RECORD | RESTORE_RECORD => {
                self.draft_record(&mut tx, args, tool == DELETE_RECORD)
                    .await?
            }
            _ => return Err(Failed::new("Esa herramienta no existe.")),
        };
        let expires_at = chrono::Utc::now() + chrono::Duration::minutes(PENDING_TTL_MINUTES);
        let pending_action_id = tx
            .insert_ai_pending_action(
                self.thread_id,
                self.principal.user.id,
                tool,
                &draft.payload,
                &draft.title,
                &draft.summary,
                expires_at,
            )
            .await
            .map_err(|e| ApiError::internal(&e))?
            .ok_or_else(|| Failed::new("No pude preparar la acción."))?;
        tx.commit().await.map_err(|e| ApiError::internal(&e))?;
        // The model hears what was prepared, not the names or amounts of the records.
        let shown = if tool == APPROVE_DOC {
            draft.title.as_str()
        } else {
            spec.label
        };
        Ok(ToolOutput {
            status: VantiosToolStatus::Ok,
            summary: "Esperando tu confirmación".into(),
            content: format!(
                "La acción «{shown}» NO se ejecutó: quedó pendiente hasta que el usuario la confirme en pantalla. Avisale que tiene que confirmarla y no la repitas."
            ),
            sources: Vec::new(),
            confirm: Some(Box::new(ConfirmRequest {
                pending_action_id: pending_action_id.to_string(),
                tool: tool.to_string(),
                title: draft.title,
                summary: draft.summary,
            })),
        })
    }

    async fn draft_approval(&self, tx: &mut TenantTx, args: &Value) -> Result<Draft, Failed> {
        let id = uuid_arg(args, "id", self.chip.as_ref().and_then(|c| c.record_id))?;
        let doc = tx
            .find_arconte_document(id, false)
            .await
            .map_err(|e| ApiError::internal(&e))?
            .ok_or_else(|| Failed::new("No encontré ese documento."))?;
        crate::arconte_documents::approvable(&doc)
            .map_err(|_| Failed::new("Ese documento no se puede aprobar ahora."))?;
        Ok(Draft {
            payload: json!({"id": doc.id.to_string()}),
            title: format!("Aprobar {}", doc.code),
            summary: document_summary(&doc),
        })
    }

    async fn draft_reprocess(&self, tx: &mut TenantTx, args: &Value) -> Result<Draft, Failed> {
        let id = uuid_arg(args, "id", self.chip.as_ref().and_then(|c| c.record_id))?;
        let doc = tx
            .find_arconte_document(id, false)
            .await
            .map_err(|e| ApiError::internal(&e))?
            .ok_or_else(|| Failed::new("No encontré ese documento."))?;
        reprocessable(&doc)
            .map_err(|_| Failed::new("Ese documento no se puede reprocesar ahora."))?;
        Ok(Draft {
            payload: json!({"id": doc.id.to_string()}),
            title: format!("Reprocesar {}", doc.code),
            summary: document_summary(&doc),
        })
    }

    async fn draft_export(&self, tx: &mut TenantTx, args: &Value) -> Result<Draft, Failed> {
        let mut ids = Vec::new();
        match args.get("ids") {
            None | Some(Value::Null) => {}
            Some(Value::Array(list)) if list.len() <= MAX_EXPORT_IDS => {
                for raw in list {
                    let id = raw
                        .as_str()
                        .and_then(|s| Uuid::parse_str(s.trim()).ok())
                        .ok_or_else(|| Failed::new("Uno de los ids no es válido."))?;
                    ids.push(id);
                }
            }
            Some(_) => return Err(Failed::new("Los ids deben ser una lista de hasta 100.")),
        }
        let format = match args.get("format") {
            None | Some(Value::Null) => None,
            Some(v) => Some(
                v.as_str()
                    .map(str::trim)
                    .filter(|f| EXPORT_FORMATS.contains(f))
                    .ok_or_else(|| Failed::new("El formato de exportación no es válido."))?
                    .to_string(),
            ),
        };
        let (found, sums) = tx
            .arconte_export_preview(&ids)
            .await
            .map_err(|e| ApiError::internal(&e))?;
        if found.is_empty() {
            return Err(Failed::new("No hay facturas aprobadas para exportar."));
        }
        if !ids.is_empty() && found.len() != ids.len() {
            return Err(Failed::new(
                "Alguna de esas facturas no existe o no se puede exportar.",
            ));
        }
        let title = format!(
            "Exportar {}{}",
            plural(found.len(), "factura", "facturas"),
            if ids.is_empty() {
                if found.len() == 1 {
                    " aprobada"
                } else {
                    " aprobadas"
                }
            } else {
                ""
            }
        );
        let mut summary = sums
            .iter()
            .map(|(currency, _, total)| format_money(currency.as_deref(), total))
            .collect::<Vec<_>>()
            .join(" + ");
        if let Some(f) = &format {
            summary.push_str(&format!(" · {}", f.to_uppercase()));
        }
        Ok(Draft {
            payload: json!({
                "ids": found.iter().map(ToString::to_string).collect::<Vec<_>>(),
                "format": format,
            }),
            title,
            summary,
        })
    }

    /// The conversation of a console proposal, after the licence and the Arconte scope.
    async fn console_conversation(
        &self,
        tx: &mut TenantTx,
        args: &Value,
    ) -> Result<ChatConversation, Failed> {
        let licence = console_licence(&self.principal.modules)
            .ok_or_else(|| Failed::new("No tenés acceso a la consola."))?;
        let id = uuid_arg(args, "conversation_id", None)?;
        ensure_in_scope(tx, &licence, id).await?;
        tx.find_chat_conversation(id)
            .await
            .map_err(|e| ApiError::internal(&e))?
            .ok_or_else(|| Failed::new("No encontré esa conversación."))
    }

    async fn draft_assign(&self, tx: &mut TenantTx, args: &Value) -> Result<Draft, Failed> {
        let conv = self.console_conversation(tx, args).await?;
        let input = assignment_from(args).map_err(|m| Failed::new(&m))?;
        let who = match input.user {
            Some(user) => {
                let names = tx
                    .chat_user_names(&[user])
                    .await
                    .map_err(|e| ApiError::internal(&e))?;
                let name = names
                    .get(&user)
                    .ok_or_else(|| Failed::new("No encontré a esa persona."))?;
                format!("A {}", clip_name(name))
            }
            None => "Sin persona asignada".to_string(),
        };
        let summary = match &input.group {
            Some(Some(g)) => format!("{who} · grupo {g}"),
            Some(None) => format!("{who} · sin grupo"),
            None => who,
        };
        let mut payload = Map::new();
        payload.insert("conversation_id".into(), json!(conv.id.to_string()));
        payload.insert("user_id".into(), json!(input.user.map(|u| u.to_string())));
        if let Some(group) = &input.group {
            payload.insert("group".into(), json!(group));
        }
        Ok(Draft {
            payload: Value::Object(payload),
            title: format!("Asignar la conversación con {}", contact(&conv)),
            summary,
        })
    }

    async fn draft_close(
        &self,
        tx: &mut TenantTx,
        args: &Value,
        tool: &str,
    ) -> Result<Draft, Failed> {
        let conv = self.console_conversation(tx, args).await?;
        let closing = tool == CLOSE_THREAD;
        if conv.is_closed == closing {
            return Err(Failed::new(if closing {
                "Esa conversación ya está cerrada."
            } else {
                "Esa conversación no está cerrada."
            }));
        }
        Ok(Draft {
            payload: json!({"conversation_id": conv.id.to_string()}),
            title: format!(
                "{} la conversación con {}",
                if closing { "Cerrar" } else { "Reabrir" },
                contact(&conv)
            ),
            summary: preview(&conv),
        })
    }

    async fn draft_control(
        &self,
        tx: &mut TenantTx,
        args: &Value,
        tool: &str,
    ) -> Result<Draft, Failed> {
        let conv = self.console_conversation(tx, args).await?;
        if tool == TAKE_CONTROL {
            if conv.is_human_in_the_loop {
                return Err(Failed::new(
                    "Ya hay una persona al mando de esa conversación.",
                ));
            }
            if conv.is_closed {
                return Err(Failed::new("Esa conversación está cerrada."));
            }
            if !is_live(&conv, chrono::Utc::now()) {
                return Err(Failed::new(
                    "Esa conversación lleva más de 24 horas sin actividad.",
                ));
            }
            return Ok(Draft {
                payload: json!({"conversation_id": conv.id.to_string()}),
                title: format!("Tomar el control de la conversación con {}", contact(&conv)),
                summary: "El bot deja de responder y la conversación queda asignada a vos.".into(),
            });
        }
        if !conv.is_human_in_the_loop {
            return Err(Failed::new(
                "El bot ya tiene el control de esa conversación.",
            ));
        }
        let unassign = args
            .get("unassign")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        Ok(Draft {
            payload: json!({"conversation_id": conv.id.to_string(), "unassign": unassign}),
            title: format!("Devolver al bot la conversación con {}", contact(&conv)),
            summary: if unassign {
                "El bot vuelve a responder y la conversación queda sin persona asignada.".into()
            } else {
                "El bot vuelve a responder; sigue asignada a la misma persona.".into()
            },
        })
    }

    async fn draft_record(
        &self,
        tx: &mut TenantTx,
        args: &Value,
        deleting: bool,
    ) -> Result<Draft, Failed> {
        let api_name = self.object_name(args)?;
        let id = uuid_arg(args, "id", self.chip.as_ref().and_then(|c| c.record_id))?;
        let object = load_by_api_name(tx, &api_name).await?;
        if !object.is_active {
            return Err(object_not_found().into());
        }
        self.principal.require(
            ResourceType::Object,
            &object.permission_resource,
            Action::Delete,
        )?;
        let visibility = record_visibility_predicate(
            self.principal.user.id,
            &self.principal.capabilities,
            &object,
            AccessMode::Write,
        );
        let row = tx
            .find_record(object.id, id, visibility, true, false)
            .await
            .map_err(|e| ApiError::internal(&e))?
            .ok_or_else(|| Failed::new("No encontré ese registro."))?;
        let is_deleted = row.deleted_at.is_some();
        if deleting && is_deleted {
            return Err(Failed::new("Ese registro ya está borrado."));
        }
        if !deleting && !is_deleted {
            return Err(Failed::new("Ese registro no está borrado."));
        }
        // Only `Name`, which every caller who reaches a record may read.
        let name = row
            .data()
            .get(crate::records::ALWAYS_READABLE)
            .and_then(Value::as_str)
            .map(clip_name);
        let what = name.map_or_else(
            || format!("un registro de {}", object.label),
            |n| format!("el registro «{n}»"),
        );
        Ok(Draft {
            payload: json!({"object": object.api_name, "id": row.id.to_string()}),
            title: format!("{} {what}", if deleting { "Borrar" } else { "Restaurar" }),
            summary: if deleting {
                format!("{} · Se puede restaurar.", object.label)
            } else {
                object.label.clone()
            },
        })
    }
}

fn document_summary(doc: &vantegrate_core_store::arconte_documents::ArconteDocumentRow) -> String {
    [
        doc.supplier_name.clone(),
        doc.total_amount
            .as_deref()
            .map(|t| format_money(doc.currency.as_deref(), t)),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" · ")
}

fn preview(conv: &ChatConversation) -> String {
    conv.last_message_preview
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map_or_else(
            || "Sin mensajes".to_string(),
            |p| p.chars().take(80).collect(),
        )
}

/// Runs a confirmed write of this module as the caller, inside the confirming transaction. The
/// stored payload is read again and every check of the REST route runs again.
pub(super) async fn execute(
    tx: &mut TenantTx,
    principal: &Principal,
    action: &AiPendingAction,
) -> Result<WriteDone, ApiError> {
    let origin = origin_of(action);
    let payload = &action.payload;
    let actor = principal.user.id;
    let console = || {
        console_licence(&principal.modules).ok_or_else(|| {
            ApiError::module_not_licensed(vantegrate_core_types::modules::SELLIUM_CHAT)
        })
    };
    let summary = match action.tool_name.as_str() {
        REPROCESS_DOC => {
            let row =
                reprocess_in_tx(tx, actor, payload_uuid(payload, "id")?, Some(origin)).await?;
            format!("Documento {} enviado a procesar de nuevo.", row.code)
        }
        EXPORT_DOCS => {
            let ids = payload
                .get("ids")
                .and_then(Value::as_array)
                .ok_or_else(invalid_payload)?
                .iter()
                .map(|v| {
                    v.as_str()
                        .and_then(|s| Uuid::parse_str(s).ok())
                        .ok_or_else(invalid_payload)
                })
                .collect::<Result<Vec<_>, _>>()?;
            if ids.is_empty() {
                return Err(invalid_payload());
            }
            let format = payload.get("format").and_then(Value::as_str);
            // The file is built (and validated) by the same code as the REST export; here the
            // documents are marked exported and the person downloads the file from Arconte.
            let (_, format, exported) =
                export_in_tx(tx, actor, &ids, format, true, Some(origin)).await?;
            format!(
                "Se exportaron {} en formato {}. Descargá el archivo desde Arconte, eligiendo esas facturas.",
                plural(exported.len(), "factura", "facturas"),
                format.to_uppercase()
            )
        }
        ASSIGN_THREAD => {
            let input = assignment_from(payload).map_err(|_| invalid_payload())?;
            let id = payload_uuid(payload, "conversation_id")?;
            assign_in_tx(tx, &console()?, principal, id, &input, Some(&origin)).await?;
            "Conversación asignada.".to_string()
        }
        CLOSE_THREAD | REOPEN_THREAD => {
            let id = payload_uuid(payload, "conversation_id")?;
            let close = action.tool_name == CLOSE_THREAD;
            set_closed_in_tx(tx, &console()?, principal, id, close, Some(&origin)).await?;
            if close {
                "Conversación cerrada.".to_string()
            } else {
                "Conversación reabierta.".to_string()
            }
        }
        TAKE_CONTROL | RETURN_CONTROL => {
            let id = payload_uuid(payload, "conversation_id")?;
            let take = action.tool_name == TAKE_CONTROL;
            let unassign = payload
                .get("unassign")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            hitl_in_tx(
                tx,
                &console()?,
                principal,
                id,
                take,
                unassign,
                Some(&origin),
            )
            .await?;
            if take {
                "Tomaste el control de la conversación.".to_string()
            } else {
                "La conversación volvió al bot.".to_string()
            }
        }
        DELETE_RECORD | RESTORE_RECORD => {
            let id = payload_uuid(payload, "id")?;
            let object = payload
                .get("object")
                .and_then(Value::as_str)
                .ok_or_else(invalid_payload)?;
            let deleting = action.tool_name == DELETE_RECORD;
            let done =
                soft_delete_or_restore_in_tx(tx, principal, object, id, deleting, Some(&origin))
                    .await?;
            let what = done.name.map_or_else(
                || "Registro".to_string(),
                |n| format!("Registro «{}»", clip_name(&n)),
            );
            format!(
                "{what} {}.",
                if deleting { "borrado" } else { "restaurado" }
            )
        }
        _ => {
            return Err(ApiError::conflict(
                super::actions::UNKNOWN_ACTION,
                "Esta acción ya no se puede ejecutar.",
            ));
        }
    };
    Ok(WriteDone { summary })
}
