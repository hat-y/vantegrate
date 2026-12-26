//! Who the chat assistant is in a company (T28b5): in whose name it loads customers and orders and
//! which published assistant attends. `GET|PUT /api/assistant-runtime-configs/chat-assistant`
//! (licence `assistant-runtime` and `setup:manage`; saving also `tool.assistant-runtime:execute`,
//! asked again inside its transaction, and audited), and what a turn of the flow reads of it.

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use uuid::Uuid;
use vantegrate_core_store::chat::ChatConversation;
use vantegrate_core_store::{TenantContext, TenantTx};
use vantegrate_core_types::assistant_runtime::{
    ChatAssistantBotDto, ChatAssistantDto, ChatAssistantPersonDto, ChatAssistantPersonOptionDto,
    UpdateChatAssistantRequest,
};

use crate::app::AppState;
use crate::auth::parse_json;
use crate::capability::{
    AssistantRuntimeWrite, Principal, RequireCapability, SetupManage, agent_principal, recheck,
};
use crate::chat_bot::flag_needs_human;
use crate::custom_objects::parse_id;
use crate::error::ApiError;
use crate::modules::{AssistantRuntime, RequireModule};
use crate::orders::ORDER;
use crate::permission_sets::{begin, internal};
use crate::records::require_create;
use crate::validation::Fields;

/// The fields the flow's routes write that permissions govern (the rest the server fills). The
/// routes and the screen's warning read these two lists, so a person the screen calls able is never
/// refused one of them.
pub(crate) const CUSTOMER_FIELDS: &[&str] = &["Name", "phone"];
pub(crate) const ORDER_FIELDS: &[&str] = &["customerId", "notes"];
const HANDOVER_REASON: &str = "El asistente no puede cargar el pedido. Elegí en Configuración, Asistente del chat, una persona activa que pueda cargar clientes y pedidos.";

/// What every turn sends the flow: who it acts as and which assistant attends.
pub(crate) struct Attendant {
    pub user_id: Option<Uuid>,
    pub bot_id: Option<String>,
}

/// The chosen assistant while it stays published, else the latest published one.
fn attending(chosen: Option<&str>, published: &[(String, String)]) -> Option<String> {
    published
        .iter()
        .find(|(id, _)| Some(id.as_str()) == chosen)
        .or_else(|| published.first())
        .map(|(id, _)| id.clone())
}

pub(crate) async fn attendant(tx: &mut TenantTx) -> Result<Attendant, ApiError> {
    let (user_id, chosen) = tx.chat_assistant().await.map_err(|e| internal(&e))?;
    let published = tx
        .published_assistant_bots()
        .await
        .map_err(|e| internal(&e))?;
    Ok(Attendant {
        user_id,
        bot_id: attending(chosen.as_deref(), &published),
    })
}

/// Whether `principal` may create `object` writing `fields`.
async fn may_create(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &str,
    fields: &[&str],
) -> Result<bool, ApiError> {
    let Some(object) = tx
        .find_object_by_api_name(object)
        .await
        .map_err(|e| internal(&e))?
        .filter(|o| o.is_active)
    else {
        return Ok(false);
    };
    match require_create(tx, principal, &object, fields).await {
        Ok(()) => Ok(true),
        Err(e) if e.status == StatusCode::FORBIDDEN => Ok(false),
        Err(e) => Err(e),
    }
}

/// The company's chosen person, when they are active and may create `object` writing `fields`.
pub(crate) async fn actor(
    tx: &mut TenantTx,
    tenant: &TenantContext,
    object: &str,
    fields: &[&str],
) -> Result<Option<Principal>, ApiError> {
    let (Some(user), _) = tx.chat_assistant().await.map_err(|e| internal(&e))? else {
        return Ok(None);
    };
    let Some(principal) = agent_principal(tx, tenant, user).await? else {
        return Ok(None);
    };
    Ok(may_create(tx, &principal, object, fields)
        .await?
        .then_some(principal))
}

/// Nobody can load it: the conversation goes to a person, and the answer of `turn` is still sent.
/// The caller commits.
pub(crate) async fn hand_to_person(
    tx: &mut TenantTx,
    conversation: &ChatConversation,
    turn: Uuid,
) -> Result<(), ApiError> {
    if conversation.needs_human_intervention {
        return Ok(());
    }
    tx.set_agent_handover_turn(conversation.id, turn)
        .await
        .map_err(|e| internal(&e))?;
    flag_needs_human(tx, conversation.id, HANDOVER_REASON).await?;
    tracing::warn!(event = "chat.assistant.handover", conversation = %conversation.id, reason = "NO_PERSON_TO_ORDER");
    Ok(())
}

/// The 409 the flow gets once the conversation was handed over.
pub(crate) fn cannot_order() -> ApiError {
    ApiError::conflict(
        "ASSISTANT_CANNOT_ORDER",
        "El pedido lo tiene que cargar una persona. Avisale al cliente que lo van a contactar.",
    )
}

async fn view(tx: &mut TenantTx, tenant: &TenantContext) -> Result<ChatAssistantDto, ApiError> {
    let (user_id, bot_id) = tx.chat_assistant().await.map_err(|e| internal(&e))?;
    let published = tx
        .published_assistant_bots()
        .await
        .map_err(|e| internal(&e))?;
    let users = tx.list_users().await.map_err(|e| internal(&e))?;
    let person = match users.iter().find(|u| Some(u.id) == user_id) {
        Some(user) => {
            let principal = agent_principal(tx, tenant, user.id).await?;
            let (mut customers, mut orders) = (false, false);
            if let Some(p) = &principal {
                customers = may_create(tx, p, "Customer", CUSTOMER_FIELDS).await?;
                orders = may_create(tx, p, ORDER, ORDER_FIELDS).await?;
            }
            Some(ChatAssistantPersonDto {
                id: user.id.to_string(),
                name: user.display_name.clone(),
                active: user.is_active,
                can_create_customers: customers,
                can_create_orders: orders,
            })
        }
        None => None,
    };
    let mut people: Vec<ChatAssistantPersonOptionDto> = users
        .into_iter()
        .filter(|u| u.is_active)
        .map(|u| ChatAssistantPersonOptionDto {
            id: u.id.to_string(),
            name: u.display_name,
        })
        .collect();
    people.sort_by_key(|p| p.name.to_lowercase());
    Ok(ChatAssistantDto {
        person,
        attending_bot_id: attending(bot_id.as_deref(), &published),
        bot_id,
        people,
        bots: published
            .into_iter()
            .map(|(bot_id, name)| ChatAssistantBotDto { bot_id, name })
            .collect(),
    })
}

pub(crate) async fn read(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<ChatAssistantDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    Ok(Json(view(&mut tx, &guard.principal.tenant).await?))
}

pub(crate) async fn write(
    State(state): State<AppState>,
    _licence: RequireModule<AssistantRuntime>,
    guard: RequireCapability<SetupManage>,
    _write: RequireCapability<AssistantRuntimeWrite>,
    body: Bytes,
) -> Result<Json<ChatAssistantDto>, ApiError> {
    let req: UpdateChatAssistantRequest = parse_json(&body)?;
    let tenant = guard.principal.tenant;
    let actor = guard.principal.user.id;
    let mut tx = begin(&state, &tenant).await?;
    recheck::<AssistantRuntimeWrite>(&mut tx, actor).await?;
    tx.lock_tenant_settings().await.map_err(|e| internal(&e))?;
    let (saved_user, saved_bot) = tx.chat_assistant().await.map_err(|e| internal(&e))?;

    let mut f = Fields::new();
    let user = req.user_id.as_deref().and_then(parse_id);
    f.check(
        req.user_id.is_none() || user.is_some(),
        "/userId",
        "userId must be a UUID",
    );
    // What is already saved may stay, even if it could not be chosen today.
    if let Some(id) = user.filter(|id| Some(*id) != saved_user) {
        let active = agent_principal(&mut tx, &tenant, id).await?.is_some();
        f.check(active, "/userId", "Elegí una persona activa de la empresa.");
    }
    if let Some(bot) = req
        .bot_id
        .as_deref()
        .filter(|b| Some(*b) != saved_bot.as_deref())
    {
        let published = tx
            .published_assistant_bots()
            .await
            .map_err(|e| internal(&e))?;
        f.check(
            published.iter().any(|(id, _)| id == bot),
            "/botId",
            "Elegí un asistente publicado.",
        );
    }
    f.finish()?;
    tx.set_chat_assistant(user, req.bot_id.as_deref(), actor)
        .await
        .map_err(|e| internal(&e))?;
    let dto = view(&mut tx, &tenant).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(dto))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_chosen_assistant_attends_while_published_else_the_latest() {
        let published = [
            ("new".to_string(), "N".to_string()),
            ("old".to_string(), "O".to_string()),
        ];
        assert_eq!(attending(Some("old"), &published).as_deref(), Some("old"));
        assert_eq!(attending(Some("gone"), &published).as_deref(), Some("new"));
        assert_eq!(attending(None, &published).as_deref(), Some("new"));
        assert_eq!(attending(Some("old"), &[]), None);
    }
}
