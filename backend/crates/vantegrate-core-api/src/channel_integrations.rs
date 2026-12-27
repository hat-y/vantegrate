//! `/api/v1/admin/integrations/channels` (T69, S39, ADR-0001 D53): the provider lines of the
//! tenant and the write-only credentials of the Meta Cloud API. Every route needs the
//! `sellium-chat` or the `arconte` licence, `setup:manage` and `tool.sellium-channels:execute`
//! (401 without a session, 403 without any of them); writing a credential also needs
//! `tool.external-credentials:execute` (AGENTS.md rule 8): the values are `external_credentials`
//! rows (`meta_cloud_access_token`, `meta_cloud_app_secret`, `meta_cloud_verify_token`, migration
//! 0081), so this route is a thin wrapper over that store.
//!
//! | Route | Success | Errors |
//! |---|---|---|
//! | `GET /` | 200 `{encryptionEnabled, lines, credentials, figures}` | |
//! | `GET /lines/{id}/messages` | 200 `{messages}` (also `tool.chat-console-read:execute`; only Arconte: chats with a document) | 400, 403, 404 |
//! | `POST /lines` | 201 line | 400, 409 `DUPLICATE_CHANNEL_LINE` |
//! | `PATCH /lines/{id}` | 200 line | 400, 404 `CHANNEL_LINE_NOT_FOUND` |
//! | `PUT /credentials/{kind}` | 200 `{kind, configured, fingerprint, updatedAt}` | 400, 403, 404, 503 `INTEGRATIONS_NOT_CONFIGURED` |
//! | `POST /lines/{id}/connect`, `test`, `disconnect`, `manual` | see [`crate::channel_connection`] | |
//!
//! `kind` is `access_token`, `app_secret` or `verify_token`. A credential is write-only: no
//! response, audit row or log line ever carries its value; the API shows `configured` and the
//! last 4 characters. A line is disabled with `isActive: false` (never deleted); its channel and
//! `externalLineId` are immutable. A line may carry its `accountId` (WABA, digits) and name the
//! `bearer` external credentials it uses (`accessTokenCredential`, `appSecretCredential`; `null` =
//! the company's). A PATCH naming or clearing one, or carrying `isActive`, also needs
//! `tool.external-credentials:execute`, and so does creating a line that could receive (it names a
//! credential, or the company has an app secret: a new line is active). Only the keys are stored
//! and returned. A PATCH that changes nothing writes nothing. Without the
//! server's `CHANNEL_SECRETS_KEY` lines still work and credential writes answer 503.

use std::collections::HashMap;
use std::collections::hash_map::Entry;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{FromRequestParts, Path, Query, State};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, put};
use chrono::Utc;
use serde_json::Value;
use uuid::Uuid;
use vantegrate_core_store::channel_integrations::{
    ChannelLine, CreateLine, CredentialStatus, LineChanges, NewChannelLine, PROVIDER_META_CLOUD,
    SECRET_KINDS,
};
use vantegrate_core_store::vantios::{month_start, next_month_start};
use vantegrate_core_store::{StoreError, TenantTx};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::channel_integrations::{
    CHANNELS, ChannelCredentialStatusDto, ChannelFiguresDto, ChannelIntegrationsDto,
    ChannelLineDto, ChannelMessageDto, ChannelMessagesDto, CreateChannelLineRequest, RESPONDERS,
    UpdateChannelLineRequest,
};
use vantegrate_core_types::chat::TOOL_READ;
use vantegrate_core_types::grants::{Action, ResourceType, SETUP_KEY, TOOL_SELLIUM_CHANNELS};
use vantegrate_core_types::modules::SELLIUM_CHAT;

use crate::app::AppState;
use crate::capability::{Principal, Requirement, recheck};
use crate::error::{ApiError, code};
use crate::external_credentials::{recheck_grant, require_grant};
use crate::modules::console_licence;
use crate::navigation_admin::parse_members;
use crate::permission_sets::{begin, internal, iso};
use crate::validation::Fields;

const MAX_LINE_ID_CHARS: usize = 100;
const MAX_DISPLAY_NAME_CHARS: usize = 120;
const MAX_ACCOUNT_ID_CHARS: usize = 32;
const REFERENCE_MEMBERS: [&str; 3] = ["accountId", "accessTokenCredential", "appSecretCredential"];
const MIN_CREDENTIAL_BYTES: usize = 8;
/// Largest accepted credential; the ciphertext CHECK of migration 0027 allows exactly this + 16.
const MAX_CREDENTIAL_BYTES: usize = 4096;
const MESSAGES_DEFAULT: i64 = 20;
const MESSAGES_MAX: i64 = 50;

/// `tool.sellium-channels:execute`, besides `setup:manage`.
pub(crate) struct SelliumChannels;

impl Requirement for SelliumChannels {
    const RESOURCE_TYPE: ResourceType = ResourceType::Tool;
    const KEY: &'static str = TOOL_SELLIUM_CHANNELS;
    const ACTION: Action = Action::Execute;
}

/// Who may see and change the channels: the licence, Setup and the grant, in that order.
pub(crate) struct ChannelsAccess {
    pub principal: Principal,
}

impl FromRequestParts<AppState> for ChannelsAccess {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let principal = Principal::from_request_parts(parts, state).await?;
        // Either licence of the console: a company with only Arconte takes invoices by WhatsApp.
        if console_licence(&principal.modules).is_none() {
            return Err(ApiError::module_not_licensed(SELLIUM_CHAT));
        }
        principal.require(ResourceType::Setup, SETUP_KEY, Action::Manage)?;
        principal.require(ResourceType::Tool, TOOL_SELLIUM_CHANNELS, Action::Execute)?;
        Ok(Self { principal })
    }
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list))
        .route("/lines", axum::routing::post(create_line))
        .route("/lines/{id}", patch(update_line))
        .route("/lines/{id}/messages", get(line_messages))
        .route("/credentials/{kind}", put(put_credential))
        .merge(crate::channel_connection::routes())
}

pub(crate) fn render_line(l: ChannelLine) -> ChannelLineDto {
    let state = l.state().to_string();
    let connection_unconfirmed = l.is_active && l.connection_unconfirmed && state == "pending";
    ChannelLineDto {
        connection_unconfirmed,
        responder: l.responder,
        state,
        customer_phone: l.customer_phone,
        verified_name: l.verified_name,
        connected_at: l.connected_at.map(iso),
        key_rejected_at: l.key_rejected_at.map(iso),
        id: l.id.to_string(),
        channel: l.channel,
        provider: l.provider,
        external_line_id: l.external_line_id,
        display_name: l.display_name,
        is_active: l.is_active,
        account_id: l.account_id,
        access_token_credential: l.access_token_credential,
        app_secret_credential: l.app_secret_credential,
        created_at: iso(l.created_at),
        updated_at: iso(l.updated_at),
    }
}

fn render_status(kind: &str, stored: Option<&CredentialStatus>) -> ChannelCredentialStatusDto {
    ChannelCredentialStatusDto {
        kind: kind.to_string(),
        configured: stored.is_some(),
        fingerprint: stored.map(|s| s.fingerprint.clone()),
        updated_at: stored.map(|s| iso(s.updated_at)),
    }
}

/// The figures of every line, with two statements however many there are.
async fn figures(
    tx: &mut TenantTx,
    lines: &[ChannelLine],
) -> Result<Vec<ChannelFiguresDto>, ApiError> {
    let now = Utc::now();
    let month = tx
        .channel_line_month(month_start(now), next_month_start(now))
        .await
        .map_err(|e| internal(&e))?;
    let last = tx
        .channel_line_last_messages()
        .await
        .map_err(|e| internal(&e))?;
    let count = |n: i64| u32::try_from(n.max(0)).unwrap_or(u32::MAX);
    let month: HashMap<Uuid, _> = month.into_iter().map(|r| (r.line_id, r)).collect();
    let last: HashMap<Uuid, _> = last.into_iter().map(|r| (r.line_id, r.at)).collect();
    Ok(lines
        .iter()
        .map(|line| {
            let row = month.get(&line.id);
            let (all, person, assistant) = row.map_or((0, 0, 0), |r| {
                (r.conversations, r.by_person, r.by_assistant)
            });
            ChannelFiguresDto {
                line_id: line.id.to_string(),
                last_customer_message_at: last.get(&line.id).copied().flatten().map(iso),
                conversations_this_month: count(all),
                answered_by_assistant: count(assistant),
                answered_by_person: count(person),
                unanswered: count(all - person - assistant),
            }
        })
        .collect())
}

/// The latest customer messages of one line, for who may also read the console. The console shows
/// every chat that is not deleted to whoever holds its read tool, and so does this.
async fn line_messages(
    State(state): State<AppState>,
    access: ChannelsAccess,
    Path(id): Path<String>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Result<Json<ChannelMessagesDto>, ApiError> {
    access
        .principal
        .require(ResourceType::Tool, TOOL_READ, Action::Execute)?;
    let limit = match pairs.iter().find(|(k, _)| k == "limit") {
        None => MESSAGES_DEFAULT,
        Some((_, raw)) => raw
            .parse()
            .ok()
            .filter(|n| (1..=MESSAGES_MAX).contains(n))
            .ok_or_else(|| {
                ApiError::validation(vec![FieldError {
                    pointer: "/limit".into(),
                    detail: format!("limit must be 1-{MESSAGES_MAX}"),
                }])
            })?,
    };
    let id = Uuid::parse_str(&id).map_err(|_| not_found())?;
    let mut tx = begin(&state, &access.principal.tenant).await?;
    if tx
        .channel_line(id)
        .await
        .map_err(|e| internal(&e))?
        .is_none()
    {
        return Err(not_found());
    }
    // The console's rule (L19): only Arconte sees the chats that carry a document. Those are
    // picked from the newest the server ever gives.
    let scoped = console_licence(&access.principal.modules).is_some_and(|l| l.arconte_only);
    let mut rows = tx
        .channel_line_messages(id, if scoped { MESSAGES_MAX } else { limit })
        .await
        .map_err(|e| internal(&e))?;
    if scoped {
        let mut documented = HashMap::new();
        for row in &rows {
            if let Entry::Vacant(seen) = documented.entry(row.conversation_id) {
                let has = tx
                    .conversation_has_arconte_documents(row.conversation_id)
                    .await
                    .map_err(|e| internal(&e))?;
                seen.insert(has);
            }
        }
        rows.retain(|r| documented[&r.conversation_id]);
        rows.truncate(usize::try_from(limit).unwrap_or(usize::MAX));
    }
    Ok(Json(ChannelMessagesDto {
        messages: rows
            .into_iter()
            .map(|r| ChannelMessageDto {
                id: r.id.to_string(),
                conversation_id: r.conversation_id.to_string(),
                sender: r.sender,
                text: r.text,
                at: iso(r.sent_date),
                answered_by: r.answer_source.map(|source| {
                    let who = if source == "human" {
                        "person"
                    } else {
                        "assistant"
                    };
                    who.to_string()
                }),
            })
            .collect(),
    }))
}

async fn list(
    State(state): State<AppState>,
    access: ChannelsAccess,
) -> Result<Json<ChannelIntegrationsDto>, ApiError> {
    let mut tx = begin(&state, &access.principal.tenant).await?;
    let lines = tx.list_channel_lines().await.map_err(|e| internal(&e))?;
    let stored = tx
        .channel_credential_statuses(PROVIDER_META_CLOUD)
        .await
        .map_err(|e| internal(&e))?;
    let figures = figures(&mut tx, &lines).await?;
    Ok(Json(ChannelIntegrationsDto {
        figures,
        encryption_enabled: state.config.channel_keys.is_some(),
        lines: lines.into_iter().map(render_line).collect(),
        credentials: SECRET_KINDS
            .iter()
            .map(|k| render_status(k, stored.iter().find(|s| s.kind == *k)))
            .collect(),
    }))
}

fn valid_line_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_LINE_ID_CHARS
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

fn check_display_name(f: &mut Fields, name: &str) {
    f.required_text(name, "/displayName", "displayName")
        .max_chars(
            name.trim(),
            MAX_DISPLAY_NAME_CHARS,
            "/displayName",
            "displayName",
        );
}

fn check_account_id(f: &mut Fields, id: Option<&str>) {
    f.check(
        id.is_none_or(|id| {
            (1..=MAX_ACCOUNT_ID_CHARS).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
        }),
        "/accountId",
        "accountId must be 1-32 digits (WhatsApp Business Account id)",
    );
}

fn unusable_credential(pointer: &str) -> FieldError {
    FieldError {
        pointer: pointer.into(),
        detail:
            "No hay una credencial de tipo «bearer» con ese identificador en Credenciales externas."
                .into(),
    }
}

/// A credential deleted between the check and the write is the same error as a missing one.
fn line_write_error(e: StoreError) -> ApiError {
    let constraint = match &e {
        StoreError::Db(db) => db.as_database_error().and_then(|d| d.constraint()),
        _ => None,
    };
    let pointer = match constraint {
        Some("channel_lines_access_token_credential_fk") => "/accessTokenCredential",
        Some("channel_lines_app_secret_credential_fk") => "/appSecretCredential",
        _ => return internal(&e),
    };
    ApiError::validation(vec![unusable_credential(pointer)])
}

/// Before a write that needs the credentials grant: the grant again inside the transaction, and the lock
/// that keeps the credential's type from changing under the check.
async fn guard_reference_write(tx: &mut TenantTx, actor: Uuid) -> Result<(), ApiError> {
    recheck_grant(tx, actor).await?;
    tx.lock_channel_integrations()
        .await
        .map_err(|e| internal(&e))
}

/// Each named credential must be a `bearer` one of this tenant.
async fn check_references(
    tx: &mut TenantTx,
    token: Option<&str>,
    secret: Option<&str>,
) -> Result<(), ApiError> {
    let mut errors = Vec::new();
    for (pointer, key) in [
        ("/accessTokenCredential", token),
        ("/appSecretCredential", secret),
    ] {
        let Some(key) = key else { continue };
        if !tx
            .is_bearer_credential(key)
            .await
            .map_err(|e| internal(&e))?
        {
            errors.push(unusable_credential(pointer));
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(ApiError::validation(errors))
    }
}

async fn create_line(
    State(state): State<AppState>,
    guard: ChannelsAccess,
    body: Bytes,
) -> Result<Response, ApiError> {
    let mut members = vec!["channel", "externalLineId", "displayName"];
    members.extend(REFERENCE_MEMBERS);
    let (req, _): (CreateChannelLineRequest, _) = parse_members(&body, &members, &[])?;
    let mut f = Fields::new();
    f.check(
        CHANNELS.contains(&req.channel.as_str()),
        "/channel",
        &format!("channel must be one of {}", CHANNELS.join(", ")),
    );
    f.check(
        valid_line_id(&req.external_line_id),
        "/externalLineId",
        "externalLineId is required: 1-100 letters, digits, '.', '_' or '-' (Meta phone_number_id)",
    );
    let names_credential =
        req.access_token_credential.is_some() || req.app_secret_credential.is_some();
    if names_credential {
        require_grant(&guard.principal.capabilities)?;
    }
    check_display_name(&mut f, &req.display_name);
    check_account_id(&mut f, req.account_id.as_deref());
    f.finish()?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<SelliumChannels>(&mut tx, guard.principal.user.id).await?;
    // A new line is active: with a secret to check signatures with, it receives at once.
    let receives = names_credential
        || tx
            .channel_credential_statuses(PROVIDER_META_CLOUD)
            .await
            .map_err(|e| internal(&e))?
            .iter()
            .any(|s| s.kind == "app_secret");
    if receives {
        guard_reference_write(&mut tx, guard.principal.user.id).await?;
    }
    check_references(
        &mut tx,
        req.access_token_credential.as_deref(),
        req.app_secret_credential.as_deref(),
    )
    .await?;
    let new = NewChannelLine {
        channel: &req.channel,
        external_line_id: &req.external_line_id,
        display_name: req.display_name.trim(),
        account_id: req.account_id.as_deref(),
        access_token_credential: req.access_token_credential.as_deref(),
        app_secret_credential: req.app_secret_credential.as_deref(),
    };
    match tx
        .create_channel_line(&new, guard.principal.user.id)
        .await
        .map_err(line_write_error)?
    {
        CreateLine::Created(line) => {
            tx.commit().await.map_err(|e| internal(&e))?;
            Ok((StatusCode::CREATED, Json(render_line(line))).into_response())
        }
        CreateLine::Duplicate => Err(ApiError::conflict(
            code::DUPLICATE_CHANNEL_LINE,
            "Esa línea ya está registrada",
        )),
    }
}

async fn update_line(
    State(state): State<AppState>,
    guard: ChannelsAccess,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<ChannelLineDto>, ApiError> {
    let mut members = vec!["displayName", "isActive", "responder"];
    members.extend(REFERENCE_MEMBERS);
    let (req, map): (UpdateChannelLineRequest, _) = parse_members(
        &body,
        &members,
        &["id", "channel", "provider", "externalLineId"],
    )?;
    if map.is_empty() {
        return Err(ApiError::validation(vec![FieldError {
            pointer: String::new(),
            detail: "send at least one member to change".into(),
        }]));
    }
    let mut f = Fields::new();
    if let Some(name) = &req.display_name {
        check_display_name(&mut f, name);
    }
    f.check(
        !matches!(map.get("isActive"), Some(Value::Null)),
        "/isActive",
        "isActive must be true or false",
    );
    f.check(
        !matches!(map.get("displayName"), Some(Value::Null)),
        "/displayName",
        "displayName must be text",
    );
    f.check(
        map.get("responder").is_none()
            || req
                .responder
                .as_deref()
                .is_some_and(|r| RESPONDERS.contains(&r)),
        "/responder",
        &format!("responder must be one of {}", RESPONDERS.join(", ")),
    );
    let account = req.account_id.as_ref().map(Option::as_deref);
    let token = req.access_token_credential.as_ref().map(Option::as_deref);
    let secret = req.app_secret_credential.as_ref().map(Option::as_deref);
    check_account_id(&mut f, account.flatten());
    // What the line receives and answers with, or whether it does: clearing included.
    let touches_keys = ["accessTokenCredential", "appSecretCredential", "isActive"]
        .iter()
        .any(|member| map.contains_key(*member));
    if touches_keys {
        require_grant(&guard.principal.capabilities)?;
    }
    f.finish()?;
    let Ok(id) = Uuid::parse_str(&id) else {
        return Err(not_found());
    };
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<SelliumChannels>(&mut tx, guard.principal.user.id).await?;
    if touches_keys {
        guard_reference_write(&mut tx, guard.principal.user.id).await?;
    }
    check_references(&mut tx, token.flatten(), secret.flatten()).await?;
    // Under the lock a claim takes: an operation cannot start between this and the write.
    tx.lock_channel_integrations()
        .await
        .map_err(|e| internal(&e))?;
    let current = tx.channel_line(id).await.map_err(|e| internal(&e))?;
    if req.responder.is_some() && current.as_ref().is_some_and(|l| l.channel != "Whatsapp") {
        return Err(ApiError::validation(vec![FieldError {
            pointer: "/responder".into(),
            detail: "Por ahora solo un canal de WhatsApp elige quién contesta".into(),
        }]));
    }
    if tx.channel_line_held(id).await.map_err(|e| internal(&e))?
        && let Some(line) = current
        && (req.is_active.is_some_and(|v| v != line.is_active)
            || account.is_some_and(|v| v != line.account_id.as_deref())
            || token.is_some_and(|v| v != line.access_token_credential.as_deref())
            || secret.is_some_and(|v| v != line.app_secret_credential.as_deref()))
    {
        return Err(ApiError::conflict(
            crate::channel_connection::LINE_BUSY,
            "Ya hay una operación en curso para este canal",
        ));
    }
    let changes = LineChanges {
        display_name: req.display_name.as_deref().map(str::trim),
        is_active: req.is_active,
        account_id: account,
        access_token_credential: token,
        app_secret_credential: secret,
        responder: req.responder.as_deref(),
    };
    let Some(line) = tx
        .update_channel_line(id, &changes, guard.principal.user.id)
        .await
        .map_err(line_write_error)?
    else {
        return Err(not_found());
    };
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(render_line(line)))
}

pub(crate) fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::CHANNEL_LINE_NOT_FOUND,
        "No se encontró la línea",
    )
}

/// `{ "value": "<credential>" }` and nothing else. Every complaint is generic: nothing the
/// caller sent (a credential) is echoed back, not even inside a serde type error.
fn parse_credential(body: &Bytes) -> Result<String, ApiError> {
    let bad = |detail: &str| {
        ApiError::validation(vec![FieldError {
            pointer: "/value".into(),
            detail: detail.into(),
        }])
    };
    let Ok(Value::Object(map)) = serde_json::from_slice::<Value>(body) else {
        return Err(ApiError::validation(vec![FieldError {
            pointer: String::new(),
            detail: "request body must be a JSON object".into(),
        }]));
    };
    if map.keys().any(|k| k != "value") {
        return Err(ApiError::validation(vec![FieldError {
            pointer: String::new(),
            detail: "only the member value is accepted".into(),
        }]));
    }
    let Some(Value::String(value)) = map.get("value") else {
        return Err(bad("value is required and must be text"));
    };
    if value.len() < MIN_CREDENTIAL_BYTES || value.len() > MAX_CREDENTIAL_BYTES {
        return Err(bad(&format!(
            "value must be {MIN_CREDENTIAL_BYTES}-{MAX_CREDENTIAL_BYTES} characters"
        )));
    }
    if !value.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(bad(
            "value must be printable ASCII without spaces or control characters",
        ));
    }
    Ok(value.clone())
}

async fn put_credential(
    State(state): State<AppState>,
    guard: ChannelsAccess,
    Path(kind): Path<String>,
    body: Bytes,
) -> Result<Json<ChannelCredentialStatusDto>, ApiError> {
    let principal: &Principal = &guard.principal;
    require_grant(&principal.capabilities)?;
    let Some(kind) = SECRET_KINDS.iter().find(|k| **k == kind) else {
        return Err(ApiError::not_found());
    };
    let value = parse_credential(&body)?;
    let Some(keys) = state.config.channel_keys.clone() else {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            code::INTEGRATIONS_NOT_CONFIGURED,
            "Las integraciones de canales no están configuradas",
        ));
    };
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    recheck::<SelliumChannels>(&mut tx, guard.principal.user.id).await?;
    recheck_grant(&mut tx, guard.principal.user.id).await?;
    let status = tx
        .put_channel_credential(
            &keys,
            PROVIDER_META_CLOUD,
            kind,
            &value,
            guard.principal.user.id,
        )
        .await
        .map_err(|e| ApiError::internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(render_status(kind, Some(&status))))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(s: &str) -> Bytes {
        Bytes::from(s.to_string())
    }

    #[test]
    fn a_credential_is_one_printable_ascii_value_of_bounded_size() {
        assert_eq!(
            parse_credential(&body(r#"{"value":"fake-token-12345"}"#)).unwrap(),
            "fake-token-12345"
        );
        let long = format!(r#"{{"value":"{}"}}"#, "x".repeat(MAX_CREDENTIAL_BYTES + 1));
        for bad in [
            r#"{"value":"short"}"#,
            r#"{"value":"has a space inside"}"#,
            r#"{"value":"line\nbreak-in-it"}"#,
            r#"{"value":"nul\u0000in-the-value"}"#,
            r#"{"value":"ünicode-not-allowed"}"#,
            r#"{"value":12345678901}"#,
            r#"{"value":null}"#,
            r#"{}"#,
            r#"{"value":"fake-token-12345","other":1}"#,
            r#"[]"#,
            r#"nope"#,
            long.as_str(),
        ] {
            let err = parse_credential(&body(bad)).unwrap_err();
            assert_eq!(err.status, StatusCode::BAD_REQUEST, "{bad}");
            assert!(
                !err.detail.contains("12345678901")
                    && err.errors.iter().all(|e| !e.detail.contains("12345678901")),
                "the credential is never echoed"
            );
        }
        let max = format!(r#"{{"value":"{}"}}"#, "x".repeat(MAX_CREDENTIAL_BYTES));
        assert!(parse_credential(&body(&max)).is_ok());
    }

    #[test]
    fn line_ids_are_plain_provider_ids() {
        assert!(valid_line_id("109876543210987"));
        for bad in ["", "a b", "a/b", "x\0y", &"9".repeat(101)] {
            assert!(!valid_line_id(bad), "{bad:?}");
        }
    }
}
