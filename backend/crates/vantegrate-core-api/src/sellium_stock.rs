//! The stock of a Product (sellium-records S2, S4, S5): `POST …/stock-adjustments` moves the
//! ledger with a reason and `GET …/stock-movements` pages it. Adjusting takes
//! `tool.sellium-stock-adjust:execute` plus what editing the number takes (`products:edit`, the
//! `stock` field and write visibility of the record); reading takes `products:read` and the field.
//! A record write that changes the number asks that grant too ([`require_for_write`]).

use std::collections::HashMap;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use chrono::NaiveDate;
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::ObjectRow;

use vantegrate_core_store::orders::StockError;
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_store::stock::{Adjustment, MovementQuery, MovementSort};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::grants::{Action, ResourceType, TOOL_SELLIUM_STOCK_ADJUST};
use vantegrate_core_types::sellium_stock::{
    StockAdjustmentDto, StockMovementDto, StockMovementPageDto,
};

use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_objects::{load_by_api_name, object_not_found};
use crate::error::ApiError;
use crate::orders::ORDER;
use crate::permission_sets::{begin, internal};
use crate::records::{field_allowed, record_id, record_not_found};

const PRODUCT: &str = "Product";
const REASONS: [&str; 8] = [
    "seed", "confirm", "cancel", "rollback", "adjust", "count", "received", "lost",
];
const STOCK: &str = "stock";
const MAX_NOTE_CHARS: usize = 500;
const PAGE: i64 = 20;
const MAX_PAGE: i64 = 100;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/products/{id}/stock-adjustments", post(adjust))
        .route("/products/{id}/stock-movements", get(movements))
}

/// The code of a record write that changes `stock` without «Ajustar stock»; VantiOS passes its
/// detail on to the person.
pub(crate) const ADJUST_REQUIRED: &str = "STOCK_ADJUST_REQUIRED";

/// The whole units a `stock` value stands for, as the store counts them.
fn units(value: Option<&Value>) -> Option<i32> {
    value
        .and_then(Value::as_f64)
        .map(|n| n.trunc().clamp(0.0, f64::from(i32::MAX)) as i32)
}

/// The gate of a change of an existing product's record from `before` to `after`: another number
/// of units is an adjustment. The same number, clearing the field (the ledger keeps its number)
/// and the initial number of a new product are not.
pub(crate) fn require_for_write(
    principal: &Principal,
    object: &ObjectRow,
    before: &Map<String, Value>,
    after: &Map<String, Value>,
) -> Result<(), ApiError> {
    if !(object.is_system && object.api_name == PRODUCT) {
        return Ok(());
    }
    let changes =
        units(after.get(STOCK)).is_some_and(|new| new != units(before.get(STOCK)).unwrap_or(0));
    if !changes
        || principal
            .require(
                ResourceType::Tool,
                TOOL_SELLIUM_STOCK_ADJUST,
                Action::Execute,
            )
            .is_ok()
    {
        return Ok(());
    }
    let detail = "Para cambiar el stock hace falta el permiso «Ajustar stock». No se guardó nada.";
    let mut err = ApiError::new(StatusCode::FORBIDDEN, ADJUST_REQUIRED, detail);
    err.errors = vec![FieldError {
        pointer: format!("/data/{STOCK}"),
        detail: detail.into(),
    }];
    Err(err)
}

fn forbidden() -> ApiError {
    ApiError::forbidden("No tenés permiso para ver el stock de este producto.")
}

/// The live product the caller reaches with `mode`, after the object and field capabilities.
async fn product(
    tx: &mut TenantTx,
    principal: &Principal,
    id: Uuid,
    mode: AccessMode,
) -> Result<(), ApiError> {
    let object = load_by_api_name(tx, PRODUCT).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    let action = match mode {
        AccessMode::Read => Action::Read,
        AccessMode::Write => Action::Edit,
    };
    principal.require(ResourceType::Object, &object.permission_resource, action)?;
    if mode == AccessMode::Write {
        principal.require(
            ResourceType::Tool,
            TOOL_SELLIUM_STOCK_ADJUST,
            Action::Execute,
        )?;
    }
    if !field_allowed(&principal.capabilities, &object, STOCK, action) {
        return Err(forbidden());
    }
    let visibility =
        record_visibility_predicate(principal.user.id, &principal.capabilities, &object, mode);
    tx.find_record(object.id, id, visibility, false, mode == AccessMode::Write)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(record_not_found)?;
    Ok(())
}

fn invalid(member: &str, detail: &str) -> ApiError {
    let mut err = ApiError::bad_request("VALIDATION_ERROR", detail);
    err.errors = vec![FieldError {
        pointer: format!("/{member}"),
        detail: detail.into(),
    }];
    err
}

fn parse(body: &[u8]) -> Result<(Adjustment, Option<String>), ApiError> {
    let body: Value = serde_json::from_slice(body)
        .ok()
        .filter(Value::is_object)
        .ok_or_else(|| invalid("", "El cuerpo debe ser un objeto JSON."))?;
    let kind: fn(i32) -> Adjustment = match body.get("reason").and_then(Value::as_str) {
        Some("count") => Adjustment::Count,
        Some("received") => Adjustment::Received,
        Some("lost") => Adjustment::Lost,
        _ => return Err(invalid("reason", "El motivo no es válido.")),
    };
    let least = i64::from(body["reason"] != "count");
    let quantity = body
        .get("quantity")
        .and_then(Value::as_i64)
        .filter(|n| *n >= least)
        .and_then(|n| i32::try_from(n).ok())
        .ok_or_else(|| {
            invalid(
                "quantity",
                "La cantidad debe ser un número entero de unidades, sin signo.",
            )
        })?;
    let note = match body.get("note") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.trim().to_string()).filter(|s| !s.is_empty()),
        Some(_) => return Err(invalid("note", "La nota debe ser texto.")),
    };
    if note
        .as_ref()
        .is_some_and(|n| n.chars().count() > MAX_NOTE_CHARS || n.contains('\0'))
    {
        return Err(invalid("note", "La nota admite hasta 500 caracteres."));
    }
    Ok((kind(quantity), note))
}

async fn adjust(
    State(state): State<AppState>,
    principal: Principal,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Json<StockAdjustmentDto>, ApiError> {
    let id = record_id(&raw_id)?;
    let (adjustment, note) = parse(&body)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    product(&mut tx, &principal, id, AccessMode::Write).await?;
    let left = tx
        .adjust_stock(id, adjustment, note.as_deref(), principal.user.id)
        .await
        .map_err(|e| match e {
            StockError::Insufficient { available, .. } => ApiError::conflict(
                "STOCK_INSUFFICIENT",
                format!("Solo hay {available} disponibles."),
            ),
            StockError::Overflow(_) => {
                ApiError::conflict("STOCK_OVERFLOW", "La cantidad supera el máximo admitido.")
            }
            other => ApiError::internal(&other),
        })?
        .ok_or_else(|| {
            ApiError::conflict(
                "STOCK_UNCHANGED",
                "Esa es la cantidad que ya hay registrada.",
            )
        })?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(StockAdjustmentDto { quantity: left }))
}

/// `sort` (`what`, `when`, `change`, `left`; `-` descending), `reason`, `from` and `to`.
fn movement_query(query: &HashMap<String, String>) -> Result<MovementQuery, ApiError> {
    let mut wanted = MovementQuery::default();
    if let Some(raw) = query.get("sort") {
        let (ascending, name) = raw
            .strip_prefix('-')
            .map_or((true, raw.as_str()), |n| (false, n));
        wanted.sort = match name {
            "what" => MovementSort::What,
            "when" => MovementSort::When,
            "change" => MovementSort::Change,
            "left" => MovementSort::Left,
            _ => return Err(invalid("sort", "No se puede ordenar por esa columna.")),
        };
        wanted.ascending = ascending;
    }
    if let Some(reason) = query.get("reason") {
        if !REASONS.contains(&reason.as_str()) {
            return Err(invalid("reason", "Ese motivo no existe."));
        }
        wanted.reason = Some(reason.clone());
    }
    let day = |member: &str| {
        query
            .get(member)
            .map(|raw| {
                NaiveDate::parse_from_str(raw, "%Y-%m-%d")
                    .map_err(|_| invalid(member, "La fecha no es válida."))
            })
            .transpose()
    };
    wanted.from = day("from")?;
    wanted.to = day("to")?;
    Ok(wanted)
}

async fn movements(
    State(state): State<AppState>,
    principal: Principal,
    Path(raw_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<StockMovementPageDto>, ApiError> {
    let id = record_id(&raw_id)?;
    let limit = match query.get("limit") {
        None => PAGE,
        Some(raw) => raw
            .parse()
            .ok()
            .filter(|n| (1..=MAX_PAGE).contains(n))
            .ok_or_else(|| invalid("limit", "El límite va de 1 a 100."))?,
    };
    let cursor = query
        .get("cursor")
        .map(|raw| Uuid::parse_str(raw).map_err(|_| invalid("cursor", "El cursor no es válido.")))
        .transpose()?;
    let wanted = movement_query(&query)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    product(&mut tx, &principal, id, AccessMode::Read).await?;
    let mut rows = tx
        .product_movements_page(id, cursor, limit + 1, &wanted)
        .await
        .map_err(|e| internal(&e))?;
    let more = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    let orders = order_numbers(&mut tx, &principal, rows.iter().filter_map(|m| m.order_id)).await?;
    let next_cursor = rows.last().filter(|_| more).map(|m| m.id.to_string());
    let items = rows
        .into_iter()
        .map(|m| {
            let number = m.order_id.and_then(|o| orders.get(&o));
            StockMovementDto {
                id: m.id.to_string(),
                reason: m.reason,
                change: m.delta,
                quantity: m.quantity_after,
                note: m.note,
                actor_name: m.actor_name,
                order_id: m
                    .order_id
                    .filter(|_| number.is_some())
                    .map(|o| o.to_string()),
                order_number: number.cloned(),
                created_at: m
                    .created_at
                    .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            }
        })
        .collect();
    Ok(Json(StockMovementPageDto { items, next_cursor }))
}

/// The numbers of the orders among `ids` the caller could open.
async fn order_numbers(
    tx: &mut TenantTx,
    principal: &Principal,
    ids: impl Iterator<Item = Uuid>,
) -> Result<HashMap<Uuid, String>, ApiError> {
    let ids: Vec<Uuid> = ids.collect();
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let Some((object, visibility)) = crate::sellium_panel::readable(tx, principal, ORDER).await?
    else {
        return Ok(HashMap::new());
    };
    Ok(tx
        .visible_order_numbers(object.id, &ids, visibility)
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .collect())
}
