//! `POST /api/customers/from-agent` (T44, S2, S31, ADR-0001 D49): the n8n workflow calls it
//! (`workflow-sellium.json:770`, `BRAVIK_BACKEND_URL` = `https://<host>/api`) to guarantee a
//! Customer before it drafts an order. Port of braviktools-back `customers.routes.ts:78-110`,
//! `UpsertAgentCustomerSchema` (`customers.schema.ts:60-71`) and `upsertCustomerForAgent`
//! (`catalog/co-customers.ts:176-250`). Behind a turn pass or the provider gate ([`AgentAuth`]); the tenant is the Host's.
//!
//! The match key is the exact `phone` among the tenant's live Customer records. A match is
//! returned untouched (200, `created: false`: TS never updated it); otherwise a record is created
//! (201) owned by the `X-Agent-Session-User` user (TS: optional header, now required). Same-phone
//! calls are serialized with the record-unique advisory lock, so two concurrent first calls make
//! one customer. No module licence: Customer is a core builtin object.
//!
//! The credential is not enough (S8): the call acts as the `X-Agent-Session-User` user, which is
//! required (400 without it) and must hold `customers:create` and edit on the fields it writes
//! (`Name`, `phone`), through its permission sets: 403 `FORBIDDEN` / `FIELD_PERMISSION`, the
//! record API's answers, nothing written.

use axum::extract::{Extension, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{Map, Value, json};
use uuid::Uuid;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::custom_objects::AuditEntry;
use vantegrate_core_types::catalog::AgentCustomerDto;

use crate::agent_auth::{AgentAuth, conversation_of, other_conversation};
use crate::app::AppState;
use crate::capability::agent_principal;
use crate::custom_objects::parse_id;
use crate::error::{ApiError, code};
use crate::meta_webhook::normalize_wa_id;
use crate::permission_sets::{begin, internal};

use crate::records::require_create;
use crate::validation::Fields;

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/customers/from-agent", post(from_agent))
}

struct AgentCustomer {
    session_id: Option<String>,
    channel: String,
    display_name: String,
    phone: String,
    id: Option<Uuid>,
}

/// A required, trimmed text member of 1..=`max` characters (zod `.trim().min(1).max(n)`).
fn text(map: &Map<String, Value>, key: &str, max: usize, f: &mut Fields) -> String {
    let at = format!("/{key}");
    match map.get(key) {
        Some(Value::String(s)) => {
            let t = s.trim();
            f.check(!t.is_empty(), &at, &format!("{key} is required"));
            f.check(
                t.chars().count() <= max,
                &at,
                &format!("{key} must be at most {max} characters"),
            );
            f.check(
                !t.contains('\0'),
                &at,
                &format!("{key} must not contain NUL characters"),
            );
            t.to_string()
        }
        _ => {
            f.check(false, &at, &format!("{key} is required and must be text"));
            String::new()
        }
    }
}

fn parse(map: &Map<String, Value>) -> Result<AgentCustomer, ApiError> {
    let mut f = Fields::new();
    let display_name = text(map, "displayName", 200, &mut f);
    let channel = text(map, "channel", 50, &mut f);
    let phone = text(map, "phone", 50, &mut f);
    let session_id = match map.get("sessionId") {
        None => None,
        Some(Value::String(_)) => Some(text(map, "sessionId", usize::MAX, &mut f)),
        Some(_) => {
            f.check(false, "/sessionId", "sessionId must be text");
            None
        }
    };
    let id = match map.get("id") {
        None => None,
        Some(v) => {
            let id = v.as_str().and_then(parse_id);
            f.check(id.is_some(), "/id", "id must be a UUID");
            id
        }
    };
    f.finish()?;
    Ok(AgentCustomer {
        session_id,
        channel,
        display_name,
        phone,
        id,
    })
}

/// Whether the body names no conversation but the one of `channel` and `session`. On WhatsApp the
/// phone is the conversation; elsewhere it is whatever the visitor says.
fn names_only(input: &AgentCustomer, channel: &str, session: &str) -> bool {
    let number = |raw: &str| normalize_wa_id(raw).unwrap_or_else(|| raw.to_string());
    input.channel.eq_ignore_ascii_case(channel)
        && input
            .session_id
            .as_ref()
            .is_none_or(|s| s.is_empty() || number(s) == number(session))
        && (!channel.eq_ignore_ascii_case("whatsapp") || number(&input.phone) == number(session))
}

/// 201 `{id, name, created: true}` for a new customer, 200 `{.., created: false}` for an existing
/// one. Order of answers: gate 401, `X-Agent-Session-User` 400 (required), body 400 `VALIDATION_ERROR`,
/// Customer object missing 404 `CUSTOMER_OBJECT_NOT_FOUND` (TS), agent user not an active user of
/// the tenant 400 (TS failed on the foreign key with a 500), the user's `customers:create` 403 /
/// field edit 403 `FIELD_PERMISSION`, pinned `id` taken 409 `CONFLICT`
/// (TS: 500).
async fn from_agent(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    auth: AgentAuth,
) -> Result<Response, ApiError> {
    let agent = auth.call.require_agent_user()?;
    let Value::Object(map) = auth.call.json::<Value>()? else {
        return Err(ApiError::bad_request(
            code::VALIDATION_ERROR,
            "request body must be a JSON object",
        ));
    };
    let input = parse(&map)?;
    let mut tx = begin(&state, &tenant).await?;
    if let Some(pass) = &auth.turn {
        let (channel, session) = conversation_of(&mut tx, pass).await?;
        if !names_only(&input, &channel, &session) {
            return Err(other_conversation());
        }
    }
    let object = tx
        .find_object_by_api_name("Customer")
        .await
        .map_err(|e| internal(&e))?
        .filter(|o| o.is_active)
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "CUSTOMER_OBJECT_NOT_FOUND",
                "Customer object is not defined in this environment",
            )
        })?;
    let Some(principal) = agent_principal(&mut tx, &tenant, agent).await? else {
        let mut err = ApiError::bad_request(
            code::VALIDATION_ERROR,
            "X-Agent-Session-User is not an active user of this tenant",
        );
        err.errors = vec![vantegrate_core_types::FieldError {
            pointer: "/headers/x-agent-session-user".into(),
            detail: err.detail.clone(),
        }];
        return Err(err);
    };
    // S8: the agent acts as its user, for finding a customer as much as for creating one (a
    // match must not tell a user without the grant which phones are customers). `status`,
    // `channel` and `sessionId` are filled by the system, not written by the caller.
    require_create(&mut tx, &principal, &object, &["Name", "phone"]).await?;
    tx.lock_unique_value(object.id, "phone", &json!(input.phone))
        .await
        .map_err(|e| internal(&e))?;
    if let Some(row) = tx
        .find_record_by_phone(object.id, &input.phone)
        .await
        .map_err(|e| internal(&e))?
    {
        let data = row.data();
        let name = match data.get("Name").or_else(|| data.get("name")) {
            Some(Value::String(s)) if !s.trim().is_empty() => s.trim().to_string(),
            _ => "Cliente".to_string(),
        };
        let dto = AgentCustomerDto {
            id: row.id.to_string(),
            name,
            created: false,
        };
        return Ok(Json(dto).into_response());
    }
    let mut data = Map::new();
    data.insert("Name".into(), json!(input.display_name));
    data.insert("status".into(), json!("activo"));
    if let Some(s) = input.session_id.as_ref().filter(|s| !s.is_empty()) {
        data.insert("sessionId".into(), json!(s));
    }
    data.insert("channel".into(), json!(input.channel));
    data.insert("phone".into(), json!(input.phone));
    let row = match tx
        .insert_agent_record(object.id, input.id, &data, Some(agent))
        .await
    {
        Ok(row) => row,
        Err(e) if e.is_unique_violation() => {
            return Err(ApiError::conflict(code::CONFLICT, "id is already in use"));
        }
        Err(e) => return Err(internal(&e)),
    };
    let entry = AuditEntry {
        record_id: row.id,
        object_id: object.id,
        target_type: "record",
        operation: "create",
        old_value: None,
        new_value: Some(Value::Object(row.data())),
        actor: Some(agent),
        object_version: object.version,
    };
    tx.insert_audit(&entry).await.map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    tracing::info!(
        event = "customers.agent.upsert",
        customer_id = %row.id,
        channel = %input.channel,
        created = true,
    );
    let dto = AgentCustomerDto {
        id: row.id.to_string(),
        name: input.display_name,
        created: true,
    };
    Ok((StatusCode::CREATED, Json(dto)).into_response())
}
