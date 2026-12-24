//! `GET /api/v1/sellium/panel` (ui-espanol-inicio S8, S11): the real figures of the Sellium Panel.
//!
//! Access: the tenant needs at least one Sellium licence (`sellium-chat` or `sellium-orders`),
//! else 403 `MODULE_NOT_LICENSED`. Each section is then `null` unless the caller could read the
//! same data elsewhere: chat counts need `sellium-chat` and the chat read tool; orders need
//! `sellium-orders` and `orders:read`; products and customers need `read` on their object.
//! Record counts only include the records the caller can read (OWD, role hierarchy, shares,
//! sharing rules: the same predicate as the record lists), so a hidden order is not counted.

use axum::Json;
use axum::Router;
use axum::extract::State;
use axum::routing::get;
use chrono::Utc;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::ObjectRow;
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_store::vantios::{buenos_aires_month_calendar, month_start, next_month_start};
use vantegrate_core_types::chat::{ChatViewCountsDto, TOOL_READ};
use vantegrate_core_types::grants::{Action, ResourceType};
use vantegrate_core_types::modules::{SELLIUM_CHAT, SELLIUM_ORDERS};
use vantegrate_core_types::sellium_panel::{
    ChatClosingDto, ChatFirstResponseDto, ChatMonthActivityDto, ChatMonthChannelDto,
    ChatMonthDayDto, LowStockDto, LowStockItemDto, SelliumChatMonthDto, SelliumPanelDto,
};

use crate::app::AppState;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

/// Items listed under "stock bajo".
const LOW_STOCK_ITEMS: i64 = 5;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/panel", get(panel))
        .route("/chat-month", get(chat_month))
}

/// The chat figures of the current Buenos Aires month (T15): the chat licence, then the chat read
/// tool, the same that open the conversations they are counted from.
async fn chat_month(
    State(state): State<AppState>,
    principal: Principal,
) -> Result<Json<SelliumChatMonthDto>, ApiError> {
    if !licensed(&principal, SELLIUM_CHAT) {
        return Err(ApiError::module_not_licensed(SELLIUM_CHAT));
    }
    principal.require(ResourceType::Tool, TOOL_READ, Action::Execute)?;
    let now = Utc::now();
    let (from, to) = (month_start(now), next_month_start(now));
    let (month_start, today, days_in_month) = buenos_aires_month_calendar(now);
    let mut tx = begin(&state, &principal.tenant).await?;
    let rows = tx
        .chat_month_activity(from, to)
        .await
        .map_err(|e| internal(&e))?;
    let first = tx
        .chat_month_first_response(from, to)
        .await
        .map_err(|e| internal(&e))?;
    let closing = tx
        .chat_month_closing(from, to)
        .await
        .map_err(|e| internal(&e))?;
    let mut activity = ChatMonthActivityDto {
        conversations: 0,
        by_day: Vec::new(),
        by_channel: Vec::new(),
    };
    for row in rows {
        let conversations = count(row.conversations);
        match (row.day, row.channel) {
            (Some(day), _) => activity.by_day.push(ChatMonthDayDto { day, conversations }),
            (None, Some(channel)) => activity.by_channel.push(ChatMonthChannelDto {
                channel,
                conversations,
            }),
            (None, None) => activity.conversations = conversations,
        }
    }
    Ok(Json(SelliumChatMonthDto {
        month_start,
        today,
        days_in_month,
        activity: (activity.conversations > 0).then_some(activity),
        first_response: (first.answered + first.unanswered > 0).then(|| ChatFirstResponseDto {
            median_seconds: first.median_seconds.map(seconds),
            answered: count(first.answered),
            unanswered: count(first.unanswered),
        }),
        closing: (closing.closed > 0).then(|| ChatClosingDto {
            closed: count(closing.closed),
            timed: count(closing.timed),
            median_seconds: closing.median_seconds.map(seconds),
            without_person: count(closing.without_person),
        }),
    }))
}

fn count(n: i64) -> u32 {
    u32::try_from(n.max(0)).unwrap_or(u32::MAX)
}

fn seconds(n: i64) -> u32 {
    count(n)
}

fn licensed(principal: &Principal, module: &str) -> bool {
    principal.modules.iter().any(|m| m == module)
}

/// The active object the caller may read, with the visibility its records are counted under.
pub(crate) async fn readable(
    tx: &mut TenantTx,
    principal: &Principal,
    api_name: &str,
) -> Result<Option<(ObjectRow, vantegrate_core_store::records::Visibility)>, ApiError> {
    let Some(object) = tx
        .find_object_by_api_name(api_name)
        .await
        .map_err(|e| internal(&e))?
    else {
        return Ok(None);
    };
    if !object.is_active
        || principal
            .require(
                ResourceType::Object,
                &object.permission_resource,
                Action::Read,
            )
            .is_err()
    {
        return Ok(None);
    }
    let visibility = record_visibility_predicate(
        principal.user.id,
        &principal.capabilities,
        &object,
        AccessMode::Read,
    );
    Ok(Some((object, visibility)))
}

async fn panel(
    State(state): State<AppState>,
    principal: Principal,
) -> Result<Json<SelliumPanelDto>, ApiError> {
    let mut tx = begin(&state, &principal.tenant).await?;
    Ok(Json(panel_in(&mut tx, &principal).await?))
}

/// The Panel figures for `principal`, each section `null` unless the caller could read the same
/// data elsewhere. 403 `MODULE_NOT_LICENSED` without a Sellium licence.
pub(crate) async fn panel_in(
    tx: &mut TenantTx,
    principal: &Principal,
) -> Result<SelliumPanelDto, ApiError> {
    let (chat_on, orders_on) = (
        licensed(principal, SELLIUM_CHAT),
        licensed(principal, SELLIUM_ORDERS),
    );
    if !chat_on && !orders_on {
        return Err(ApiError::module_not_licensed(SELLIUM_CHAT));
    }
    let chat = if chat_on
        && principal
            .require(ResourceType::Tool, TOOL_READ, Action::Execute)
            .is_ok()
    {
        let c = tx
            .chat_view_counts(principal.user.id)
            .await
            .map_err(|e| internal(&e))?;
        Some(ChatViewCountsDto {
            mine: c.mine,
            unassigned: c.unassigned,
            assigned: c.assigned,
            needs_human: c.needs_human,
            with_agent: c.with_agent,
            unread: c.unread,
            open: c.open,
            arconte: None,
        })
    } else {
        None
    };

    let orders_to_confirm = match orders_on {
        true => match readable(tx, principal, "Order").await? {
            Some((object, vis)) => Some(
                tx.count_orders_to_confirm(object.id, vis)
                    .await
                    .map_err(|e| internal(&e))?,
            ),
            None => None,
        },
        false => None,
    };

    let customers_total = match readable(tx, principal, "Customer").await? {
        Some((object, vis)) => Some(
            tx.count_live_records(object.id, vis)
                .await
                .map_err(|e| internal(&e))?,
        ),
        None => None,
    };

    let (products_active, low_stock_products) = match readable(tx, principal, "Product").await? {
        Some((object, vis)) => {
            let active = tx
                .count_active_products(object.id, vis)
                .await
                .map_err(|e| internal(&e))?;
            let (count, rows) = tx
                .low_stock_products(object.id, vis, LOW_STOCK_ITEMS)
                .await
                .map_err(|e| internal(&e))?;
            let items = rows
                .into_iter()
                .map(|r| LowStockItemDto {
                    id: r.id.to_string(),
                    name: r.name,
                    available: i64::from(r.available),
                    minimum: i64::from(r.minimum),
                })
                .collect();
            (Some(active), Some(LowStockDto { count, items }))
        }
        None => (None, None),
    };

    Ok(SelliumPanelDto {
        chat,
        orders_to_confirm,
        low_stock_products,
        customers_total,
        products_active,
    })
}
