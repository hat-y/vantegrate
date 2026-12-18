//! Setup > Correo (odd/tasks/email-intake.md, T3, S1, S2, S5, S8, S13): the tenant's mailboxes and
//! the list of the mail each one received.
//!
//! * `GET|POST /api/v1/admin/email-mailboxes`
//! * `GET|PUT|DELETE /api/v1/admin/email-mailboxes/{id}`
//! * `GET /api/v1/admin/email-mailboxes/{id}/messages`
//!
//! All of it needs the grant `tool.email-mailbox:execute` (403 `FORBIDDEN`, no `setup:manage`
//! needed) and nothing else: a tenant without the Arconte licence may still prepare its mailboxes.
//! Nothing secret is stored: the mail reaches a mailbox by forwarding to its alias. An unknown or
//! another tenant's mailbox is 404 `EMAIL_MAILBOX_NOT_FOUND`; a repeated key is 409
//! `EMAIL_MAILBOX_KEY_TAKEN`; an own address already used by any mailbox of any tenant is 409
//! `EMAIL_ADDRESS_TAKEN` (the detail never says whose).

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::get;
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_store::email_mailboxes::{
    MailboxChanges, MailboxRow, MailboxWriteError, MessageRow, NewMailbox,
};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::email_mailbox::{
    EmailDiscardedDto, EmailMailboxDto, EmailMailboxesDto, EmailMessageDto, EmailMessagesDto,
    PLATFORM_MAX_ATTACHMENT_BYTES, PLATFORM_MAX_ATTACHMENTS, PURPOSES, TOOL_EMAIL_MAILBOX,
    is_valid_key, normalize_address,
};
use vantegrate_core_types::grants::{Action, ResourceType};

use crate::app::AppState;
use crate::capability::Principal;
use crate::config::Config;
use crate::error::{ApiError, code};
use crate::permission_sets::{begin, internal, iso};

/// Lines of the recent-mail list of a mailbox.
const MESSAGES_LIMIT: i64 = 50;
const MAX_NAME_CHARS: usize = 80;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list).post(create))
        .route("/{id}", get(read).put(replace).delete(remove))
        .route("/{id}/messages", get(messages))
}

fn require(principal: &Principal) -> Result<(), ApiError> {
    principal.require(ResourceType::Tool, TOOL_EMAIL_MAILBOX, Action::Execute)
}

pub(crate) fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::EMAIL_MAILBOX_NOT_FOUND,
        "No se encontró la casilla",
    )
}

fn parse_id(raw: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(raw).map_err(|_| not_found())
}

/// `<local>+<tenant slug>.<key>@<domain>` in the platform's global inbox, when there is one.
pub(crate) fn alias_address(config: &Config, tenant_slug: &str, key: &str) -> Option<String> {
    let (local, domain) = config.email_inbound_address.as_deref()?.split_once('@')?;
    Some(format!("{local}+{tenant_slug}.{key}@{domain}"))
}

fn dto(config: &Config, tenant_slug: &str, row: MailboxRow) -> EmailMailboxDto {
    EmailMailboxDto {
        alias_address: alias_address(config, tenant_slug, &row.key),
        id: row.id.to_string(),
        key: row.key,
        name: row.name,
        purpose: row.purpose,
        own_address: row.own_address,
        max_attachments: row.max_attachments,
        max_attachment_bytes: i32::try_from(row.max_attachment_bytes)
            .unwrap_or(PLATFORM_MAX_ATTACHMENT_BYTES),
        platform_max_attachments: PLATFORM_MAX_ATTACHMENTS,
        platform_max_attachment_bytes: PLATFORM_MAX_ATTACHMENT_BYTES,
    }
}

fn message_dto(row: MessageRow) -> EmailMessageDto {
    let discarded: Vec<EmailDiscardedDto> =
        serde_json::from_value(row.discarded).unwrap_or_default();
    EmailMessageDto {
        id: row.id.to_string(),
        received_at: iso(row.received_at),
        message_id: row.message_id,
        from: row.from_address,
        subject: row.subject,
        result: row.result,
        reason: row.reason,
        documents_created: row.documents_created,
        discarded,
        confirmation_code: row.confirmation_code,
    }
}

// ---- Validation -----------------------------------------------------------------------------

fn field(pointer: &str, detail: &str) -> FieldError {
    FieldError {
        pointer: pointer.to_string(),
        detail: detail.to_string(),
    }
}

/// The fields of a write, validated.
struct Fields {
    key: Option<String>,
    name: String,
    purpose: String,
    own_address: Option<String>,
    max_attachments: i32,
    max_attachment_bytes: i64,
}

fn object(body: &Bytes) -> Result<Map<String, Value>, ApiError> {
    match serde_json::from_slice::<Value>(body) {
        Ok(Value::Object(map)) => Ok(map),
        _ => Err(ApiError::validation(vec![field(
            "",
            "El cuerpo debe ser un objeto JSON.",
        )])),
    }
}

fn text<'a>(map: &'a Map<String, Value>, name: &str) -> Option<&'a str> {
    map.get(name).and_then(Value::as_str)
}

/// A limit: absent is `default` when the write has one (creation), else an error; an integer in
/// `1..=ceiling` otherwise.
fn limit(
    map: &Map<String, Value>,
    name: &str,
    ceiling: i64,
    default: Option<i64>,
    errors: &mut Vec<FieldError>,
) -> i64 {
    let pointer = format!("/{name}");
    match map.get(name) {
        None | Some(Value::Null) => default.unwrap_or_else(|| {
            errors.push(field(&pointer, "Es obligatorio."));
            ceiling
        }),
        Some(v) => match v.as_i64() {
            Some(n) if (1..=ceiling).contains(&n) => n,
            Some(_) => {
                errors.push(field(
                    &pointer,
                    &format!("Tiene que estar entre 1 y {ceiling} (el techo de la plataforma)."),
                ));
                ceiling
            }
            None => {
                errors.push(field(&pointer, "Tiene que ser un número entero."));
                ceiling
            }
        },
    }
}

fn parse_fields(config: &Config, body: &Bytes, creating: bool) -> Result<Fields, ApiError> {
    let map = object(body)?;
    let mut errors = Vec::new();
    let key = if creating {
        match text(&map, "key") {
            Some(k) if is_valid_key(k) => Some(k.to_string()),
            _ => {
                errors.push(field(
                    "/key",
                    "Usá minúsculas, números o guiones (hasta 31 caracteres), sin puntos ni espacios.",
                ));
                None
            }
        }
    } else {
        None
    };
    let name = text(&map, "name").map(str::trim).unwrap_or_default();
    if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
        errors.push(field(
            "/name",
            "El nombre es obligatorio (hasta 80 caracteres).",
        ));
    }
    let purpose = text(&map, "purpose").unwrap_or_default();
    if !PURPOSES.contains(&purpose) {
        errors.push(field("/purpose", "El destino no es válido."));
    }
    let own_address = match map.get("ownAddress") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.trim().is_empty() => None,
        Some(Value::String(s)) => match normalize_address(s) {
            Some(a) if is_platform_inbox(config, &a) => {
                errors.push(field(
                    "/ownAddress",
                    "No puede ser una dirección de la casilla global de la plataforma.",
                ));
                None
            }
            Some(a) => Some(a),
            None => {
                errors.push(field(
                    "/ownAddress",
                    "No es una dirección de correo válida.",
                ));
                None
            }
        },
        Some(_) => {
            errors.push(field(
                "/ownAddress",
                "No es una dirección de correo válida.",
            ));
            None
        }
    };
    let (max_a, max_b) = (
        i64::from(PLATFORM_MAX_ATTACHMENTS),
        i64::from(PLATFORM_MAX_ATTACHMENT_BYTES),
    );
    let max_attachments = limit(
        &map,
        "maxAttachments",
        max_a,
        creating.then_some(max_a),
        &mut errors,
    );
    let max_attachment_bytes = limit(
        &map,
        "maxAttachmentBytes",
        max_b,
        creating.then_some(max_b),
        &mut errors,
    );
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    Ok(Fields {
        key,
        name: name.to_string(),
        purpose: purpose.to_string(),
        own_address,
        max_attachments: i32::try_from(max_attachments).unwrap_or(PLATFORM_MAX_ATTACHMENTS),
        max_attachment_bytes,
    })
}

/// The global inbox itself, with or without a `+tag`: nobody can register it as their own address
/// (the alias form would otherwise be a way to shadow another tenant's alias).
fn is_platform_inbox(config: &Config, address: &str) -> bool {
    let Some(global) = config.email_inbound_address.as_deref() else {
        return false;
    };
    let (Some((local, domain)), Some((g_local, g_domain))) =
        (address.split_once('@'), global.split_once('@'))
    else {
        return false;
    };
    domain == g_domain && local.split('+').next() == Some(g_local)
}

fn write_error(e: MailboxWriteError) -> ApiError {
    match e {
        MailboxWriteError::KeyTaken => ApiError::conflict(
            code::EMAIL_MAILBOX_KEY_TAKEN,
            "Ya hay una casilla con esa clave",
        ),
        MailboxWriteError::AddressTaken => ApiError::conflict(
            code::EMAIL_ADDRESS_TAKEN,
            "Esa dirección ya está en uso por otra casilla",
        ),
        MailboxWriteError::Store(e) => internal(&e),
    }
}

// ---- Handlers -------------------------------------------------------------------------------

async fn list(
    State(state): State<AppState>,
    principal: Principal,
) -> Result<Json<EmailMailboxesDto>, ApiError> {
    require(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let rows = tx.list_email_mailboxes().await.map_err(|e| internal(&e))?;
    let slug = principal.tenant.slug();
    Ok(Json(EmailMailboxesDto {
        mailboxes: rows
            .into_iter()
            .map(|r| dto(&state.config, slug, r))
            .collect(),
        platform_max_attachments: PLATFORM_MAX_ATTACHMENTS,
        platform_max_attachment_bytes: PLATFORM_MAX_ATTACHMENT_BYTES,
    }))
}

async fn create(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<(StatusCode, Json<EmailMailboxDto>), ApiError> {
    require(&principal)?;
    let fields = parse_fields(&state.config, &body, true)?;
    let key = fields.key.as_deref().unwrap_or_default();
    let mut tx = begin(&state, &principal.tenant).await?;
    let row = tx
        .insert_email_mailbox(&NewMailbox {
            key,
            name: &fields.name,
            purpose: &fields.purpose,
            own_address: fields.own_address.as_deref(),
            max_attachments: fields.max_attachments,
            max_attachment_bytes: fields.max_attachment_bytes,
        })
        .await
        .map_err(write_error)?;
    tx.commit().await.map_err(|e| internal(&e))?;
    let slug = principal.tenant.slug();
    Ok((StatusCode::CREATED, Json(dto(&state.config, slug, row))))
}

async fn read(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<EmailMailboxDto>, ApiError> {
    require(&principal)?;
    let id = parse_id(&id)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let row = tx
        .find_email_mailbox(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    Ok(Json(dto(&state.config, principal.tenant.slug(), row)))
}

async fn replace(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<EmailMailboxDto>, ApiError> {
    require(&principal)?;
    let id = parse_id(&id)?;
    let fields = parse_fields(&state.config, &body, false)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let row = tx
        .update_email_mailbox(
            id,
            &MailboxChanges {
                name: &fields.name,
                purpose: &fields.purpose,
                own_address: fields.own_address.as_deref(),
                max_attachments: fields.max_attachments,
                max_attachment_bytes: fields.max_attachment_bytes,
            },
        )
        .await
        .map_err(write_error)?
        .ok_or_else(not_found)?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(dto(&state.config, principal.tenant.slug(), row)))
}

async fn remove(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    require(&principal)?;
    let id = parse_id(&id)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    if !tx
        .delete_email_mailbox(id)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(not_found());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn messages(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<EmailMessagesDto>, ApiError> {
    require(&principal)?;
    let id = parse_id(&id)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    tx.find_email_mailbox(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    let rows = tx
        .list_email_messages(id, MESSAGES_LIMIT)
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(EmailMessagesDto {
        messages: rows.into_iter().map(message_dto).collect(),
    }))
}
