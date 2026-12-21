//! Setup > Correo (odd/tasks/email-intake.md, T3, S1, S2, S5, S8, S13): the tenant's mailboxes and
//! the list of the mail each one received.
//!
//! * `GET|POST /api/v1/admin/email-mailboxes`
//! * `GET|PUT|DELETE /api/v1/admin/email-mailboxes/{id}`
//! * `GET /api/v1/admin/email-mailboxes/{id}/messages`
//!
//! * `PUT /api/v1/admin/email-mailboxes/{id}/imap` (turns direct IMAP reading of the client's own
//!   mailbox on or off; see [`crate::email_imap`]) and `POST .../{id}/imap/test` ("probar
//!   conexión": connects, logs in and opens the folder read-only; 200 `{ok: true}` or 502
//!   `EMAIL_IMAP_TEST_FAILED` with a generic message). The mailbox DTO carries the reading's status
//!   (`imap`: enabled, host, port, folder, credential key, last poll, last error); the secret is
//!   the one of Setup > Credenciales externas and is never returned.
//!
//! All of it needs the grant `tool.email-mailbox:execute` (403 `FORBIDDEN`, no `setup:manage`
//! needed) and nothing else: a tenant without the Arconte licence may still prepare its mailboxes.
//! Nothing secret is stored: the mail reaches a mailbox by forwarding to its alias. An unknown or
//! another tenant's mailbox is 404 `EMAIL_MAILBOX_NOT_FOUND`; a repeated key is 409
//! `EMAIL_MAILBOX_KEY_TAKEN`; an own address already used by any mailbox of any tenant is 409
//! `EMAIL_ADDRESS_TAKEN` (the detail never says whose). Every accepted create, update and delete
//! writes a `setup_audit_trail` row (section `email_mailboxes`) in its own transaction; a key whose
//! alias would pass the 64 octets of an address's local part is 400 `VALIDATION_ERROR` (`/key`).

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::email_mailboxes::{
    ImapConfig, MailboxChanges, MailboxRow, MailboxWriteError, MessageRow, NewMailbox,
};
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::email_mailbox::{
    EmailDiscardedDto, EmailImapStatusDto, EmailImapTestDto, EmailMailboxDto, EmailMailboxesDto,
    EmailMessageDto, EmailMessagesDto, IMAP_DEFAULT_FOLDER, IMAP_DEFAULT_PORT, MAX_LOCAL_PART,
    PLATFORM_MAX_ATTACHMENT_BYTES, PLATFORM_MAX_ATTACHMENTS, PURPOSES, TOOL_EMAIL_MAILBOX,
    is_internal_ip, is_valid_imap_host, is_valid_key, normalize_address,
};
use vantegrate_core_types::external_credentials::{AUTH_TYPE_BASIC, is_valid_credential_key};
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
        .route("/{id}/imap", put(imap_update))
        .route("/{id}/imap/test", post(imap_test))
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

/// Whether `<local>+<slug>.<key>` fits the 64 octets an address's local part may have (RFC 5321);
/// always true without a global inbox (there is no alias then).
fn alias_fits(global: Option<&str>, tenant_slug: &str, key: &str) -> bool {
    let Some((local, _)) = global.and_then(|g| g.split_once('@')) else {
        return true;
    };
    local.len() + 1 + tenant_slug.len() + 1 + key.len() <= MAX_LOCAL_PART
}

/// The fields of a mailbox an audit row keeps: names, purpose, limits and its own address, never
/// any mail content.
fn audit_summary(row: &MailboxRow) -> Value {
    serde_json::json!({
        "key": row.key,
        "name": row.name,
        "purpose": row.purpose,
        "ownAddress": row.own_address,
        "maxAttachments": row.max_attachments,
        "maxAttachmentBytes": row.max_attachment_bytes,
    })
}

/// The IMAP reading of a mailbox as its audit row keeps it: where and with which credential KEY,
/// never a secret.
fn imap_summary(row: &MailboxRow) -> Value {
    serde_json::json!({
        "key": row.key,
        "imap": {
            "enabled": row.imap_enabled,
            "host": row.imap_host,
            "port": row.imap_port,
            "folder": row.imap_folder,
            "credential": row.imap_credential,
        },
    })
}

const AUDIT_SECTION: &str = "email_mailboxes";
const AUDIT_TARGET: &str = "email_mailbox";

fn dto(config: &Config, tenant_slug: &str, row: MailboxRow) -> EmailMailboxDto {
    let imap = EmailImapStatusDto {
        enabled: row.imap_enabled,
        host: row.imap_host.clone(),
        port: row.imap_port,
        folder: row.imap_folder.clone(),
        credential: row.imap_credential.clone(),
        last_polled_at: row.imap_last_polled_at.map(iso),
        last_error: row.imap_last_error.clone(),
    };
    EmailMailboxDto {
        imap: Some(imap),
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

fn parse_fields(
    config: &Config,
    tenant_slug: &str,
    body: &Bytes,
    creating: bool,
) -> Result<Fields, ApiError> {
    let map = object(body)?;
    let mut errors = Vec::new();
    let key = if creating {
        match text(&map, "key") {
            Some(k)
                if is_valid_key(k)
                    && !alias_fits(config.email_inbound_address.as_deref(), tenant_slug, k) =>
            {
                errors.push(field(
                    "/key",
                    "La dirección de esta casilla superaría los 64 caracteres que admite el correo antes de la @: usá una clave más corta.",
                ));
                None
            }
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
        MailboxWriteError::ImapIncomplete => ApiError::validation(vec![field(
            "/ownAddress",
            "No se puede quitar la dirección propia mientras la lectura IMAP está activa: desactivala primero.",
        )]),
        MailboxWriteError::Store(e) => internal(&e),
    }
}

/// One `setup_audit_trail` row, in the change's own transaction.
async fn audit(
    tx: &mut TenantTx,
    principal: &Principal,
    action: &str,
    key: &str,
    before: Option<&MailboxRow>,
    after: Option<&MailboxRow>,
) -> Result<(), ApiError> {
    let summary = if action == "update_imap" {
        imap_summary
    } else {
        audit_summary
    };
    let (before, after) = (before.map(summary), after.map(summary));
    tx.insert_setup_audit(&SetupAuditEntry {
        actor: principal.user.id,
        action,
        section: AUDIT_SECTION,
        target_type: AUDIT_TARGET,
        target_key: key,
        before: before.as_ref(),
        after: after.as_ref(),
    })
    .await
    .map_err(|e| internal(&e))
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
    let fields = parse_fields(&state.config, principal.tenant.slug(), &body, true)?;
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
    audit(&mut tx, &principal, "create", &row.key, None, Some(&row)).await?;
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
    let fields = parse_fields(&state.config, principal.tenant.slug(), &body, false)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let before = tx
        .find_email_mailbox(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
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
    audit(
        &mut tx,
        &principal,
        "update",
        &row.key,
        Some(&before),
        Some(&row),
    )
    .await?;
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
    let before = tx
        .find_email_mailbox(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    if !tx
        .delete_email_mailbox(id)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(not_found());
    }
    audit(
        &mut tx,
        &principal,
        "delete",
        &before.key,
        Some(&before),
        None,
    )
    .await?;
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

// ---- Direct IMAP reading --------------------------------------------------------------------

/// The IMAP reading configuration of a write, validated.
struct ImapFields {
    enabled: bool,
    host: Option<String>,
    port: i32,
    folder: String,
    credential: Option<String>,
}

fn parse_imap(body: &Bytes, allow_private_hosts: bool) -> Result<ImapFields, ApiError> {
    let map = object(body)?;
    let mut errors = Vec::new();
    let enabled = match map.get("enabled") {
        Some(Value::Bool(b)) => *b,
        _ => {
            errors.push(field("/enabled", "Tiene que ser verdadero o falso."));
            false
        }
    };
    let host = match map.get("host") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.trim().is_empty() => None,
        Some(Value::String(s)) if is_valid_imap_host(&s.trim().to_lowercase()) => {
            let host = s.trim().to_lowercase();
            // A literal address is judged now; a name is judged (resolved) when it is used.
            let internal = host.parse::<std::net::IpAddr>().is_ok_and(is_internal_ip);
            if internal && !allow_private_hosts {
                errors.push(field(
                    "/host",
                    "Ese servidor no es una dirección pública: usá el nombre o la IP pública del servidor de correo.",
                ));
                None
            } else {
                Some(host)
            }
        }
        Some(_) => {
            errors.push(field(
                "/host",
                "No es un servidor válido: usá solo el nombre (por ejemplo imap.gmail.com), sin puerto ni https://.",
            ));
            None
        }
    };
    let port = match map.get("port") {
        None | Some(Value::Null) => IMAP_DEFAULT_PORT,
        Some(v) => match v.as_i64().and_then(|n| i32::try_from(n).ok()) {
            Some(n) if (1..=65535).contains(&n) => n,
            _ => {
                errors.push(field("/port", "Tiene que ser un número entre 1 y 65535."));
                IMAP_DEFAULT_PORT
            }
        },
    };
    let folder = match map.get("folder") {
        None | Some(Value::Null) => IMAP_DEFAULT_FOLDER.to_string(),
        Some(Value::String(s))
            if (1..=255).contains(&s.chars().count()) && !s.chars().any(char::is_control) =>
        {
            s.clone()
        }
        Some(_) => {
            errors.push(field(
                "/folder",
                "La carpeta es obligatoria (hasta 255 caracteres, sin saltos de línea).",
            ));
            IMAP_DEFAULT_FOLDER.to_string()
        }
    };
    let credential = match map.get("credential") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.trim().is_empty() => None,
        Some(Value::String(s)) if is_valid_credential_key(s.trim()) => Some(s.trim().to_string()),
        Some(_) => {
            errors.push(field(
                "/credential",
                "El identificador solo admite minúsculas, números, '_' o '-' (1 a 48 caracteres).",
            ));
            None
        }
    };
    if enabled && errors.iter().all(|e| e.pointer != "/host") && host.is_none() {
        errors.push(field(
            "/host",
            "El servidor es obligatorio para activar la lectura.",
        ));
    }
    if enabled && errors.iter().all(|e| e.pointer != "/credential") && credential.is_none() {
        errors.push(field(
            "/credential",
            "La credencial es obligatoria para activar la lectura.",
        ));
    }
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    Ok(ImapFields {
        enabled,
        host,
        port,
        folder,
        credential,
    })
}

/// `PUT /{id}/imap`: turns direct IMAP reading on or off and points it at a server, a folder and a
/// `basic` credential of Setup > Credenciales externas (checked to exist, never read here).
/// Enabling needs the mailbox's own address. Starting it, or pointing it at another server, folder
/// or credential, forgets the cursor: only mail that arrives afterwards is read.
async fn imap_update(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<EmailMailboxDto>, ApiError> {
    require(&principal)?;
    let id = parse_id(&id)?;
    let fields = parse_imap(&body, state.config.email_imap_allow_private_hosts)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let before = tx
        .find_email_mailbox(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    let mut errors = Vec::new();
    if fields.enabled && before.own_address.is_none() {
        errors.push(field(
            "/enabled",
            "La lectura IMAP necesita la dirección propia de la casilla: cargala primero.",
        ));
    }
    if let Some(credential) = fields.credential.as_deref() {
        let stored = tx
            .external_credential_statuses()
            .await
            .map_err(|e| internal(&e))?;
        let usable = stored.iter().any(|s| {
            s.provider == credential && s.auth_type == AUTH_TYPE_BASIC && s.username.is_some()
        });
        if !usable {
            errors.push(field(
                "/credential",
                "No hay una credencial de tipo «basic» con usuario con ese identificador en Credenciales externas.",
            ));
        }
    }
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    let moved = !before.imap_enabled
        || before.imap_host != fields.host
        || before.imap_port != fields.port
        || before.imap_folder != fields.folder
        || before.imap_credential != fields.credential;
    let row = tx
        .set_email_mailbox_imap(
            id,
            &ImapConfig {
                enabled: fields.enabled,
                host: fields.host.as_deref(),
                port: fields.port,
                folder: &fields.folder,
                credential: fields.credential.as_deref(),
            },
            fields.enabled && moved,
        )
        .await
        .map_err(write_error)?
        .ok_or_else(not_found)?;
    audit(
        &mut tx,
        &principal,
        "update_imap",
        &row.key,
        Some(&before),
        Some(&row),
    )
    .await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(dto(&state.config, principal.tenant.slug(), row)))
}

/// `POST /{id}/imap/test`: "probar conexión" with the saved configuration. Reads nothing and
/// changes nothing in the client's mailbox; the failure is one generic message.
async fn imap_test(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<EmailImapTestDto>, ApiError> {
    require(&principal)?;
    let id = parse_id(&id)?;
    let row = {
        let mut tx = begin(&state, &principal.tenant).await?;
        tx.find_email_mailbox(id)
            .await
            .map_err(|e| internal(&e))?
            .ok_or_else(not_found)?
    };
    let (Some(host), Some(credential)) = (row.imap_host.as_deref(), row.imap_credential.as_deref())
    else {
        return Err(ApiError::conflict(
            code::EMAIL_IMAP_NOT_CONFIGURED,
            "Primero configurá el servidor y la credencial de la lectura IMAP",
        ));
    };
    let endpoint = crate::email_imap::Endpoint {
        host,
        port: u16::try_from(row.imap_port).unwrap_or(993),
        folder: &row.imap_folder,
    };
    crate::email_imap::check_connection(&state, &principal.tenant, &endpoint, credential)
        .await
        .map_err(|failure| {
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                code::EMAIL_IMAP_TEST_FAILED,
                failure.message(),
            )
        })?;
    Ok(Json(EmailImapTestDto { ok: true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_alias_must_fit_the_64_octets_of_a_local_part() {
        let global = Some("intake@mail.example.test");
        let slug = "s".repeat(40);
        // "intake" (6) + "+" + 40 + "." + key = 48 + key.
        assert!(alias_fits(global, &slug, &"k".repeat(16)), "exactly 64");
        assert!(!alias_fits(global, &slug, &"k".repeat(17)), "65");
        assert!(alias_fits(global, "acme", &"k".repeat(31)));
        assert!(
            !alias_fits(global, &"s".repeat(63), "k"),
            "72 with a 6-letter inbox"
        );
        // No global inbox, no alias, no limit.
        assert!(alias_fits(None, &slug, &"k".repeat(31)));
    }
}
