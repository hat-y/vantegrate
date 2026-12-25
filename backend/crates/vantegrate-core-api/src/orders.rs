//! Orders on the generic records API (T57, ADR-0001 D47, S27, S33). An Order is a record of the
//! builtin `Order` object; this module holds what is specific to it: the lines accepted on
//! create, the read-only members (`orderNumber`, `status`), the response with `items` and
//! `totalCents`, and the actions `POST /api/v1/objects/Order/records/:id/actions/:action`
//! (`confirm`, `ship`, `deliver`, `cancel`, `rollback`, `add-item`, `remove-item`, `set-qty`).
//!
//! Locking: every action first locks the order record row (`FOR UPDATE`), which serializes line
//! edits and transitions of one order; stock rows are locked after it, in product-id order
//! (`lock_product_stock`), so two orders sharing products queue instead of deadlocking.
//! Authorization: a change of the lines is editing the order (`orders:edit`); a change of status
//! asks the grant of its step ([`step_grant`]) and reaching orders at all, plus
//! `orders:modify_all` for `rollback`. Which orders an action reaches is [`order_visibility`]:
//! dispatching reaches every order the caller sees, every other action the ones it may change;
//! the rest is the same 404 as a missing one.

use std::collections::{BTreeMap, HashMap};

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::{Datelike, Utc};
use serde_json::{Map, Value, json};
use uuid::Uuid;
use vantegrate_core_metadata::records::RecordField;
use vantegrate_core_store::custom_objects::{AuditEntry, ObjectRow};
use vantegrate_core_store::orders::{
    OrderLine, OrderLineProduct, StockChange, StockError, StockReason,
};
use vantegrate_core_store::records::record_visibility_predicate;
use vantegrate_core_store::records::{AccessMode, RecordRow, Visibility};
use vantegrate_core_store::{StoreError, TenantTx};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::custom_objects::RecordDto;
use vantegrate_core_types::grants::{
    Action, ResourceType, TOOL_SELLIUM_ORDERS_CANCEL, TOOL_SELLIUM_ORDERS_CONFIRM,
    TOOL_SELLIUM_ORDERS_DISPATCH,
};
use vantegrate_core_types::orders::{OrderCurrencyTotalDto, OrderDto, OrderLineDto};

use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_objects::{
    load_by_api_name, object_body, object_not_found, parse_id, reject_unknown,
};
use crate::error::ApiError;
use crate::order_rules::{self, CANCEL_REASON};
use crate::permission_sets::{begin, internal};
use crate::records::{field_allowed, may_read, record_id, record_not_found, shape};
use crate::validation::Fields;

pub(crate) const ORDER: &str = "Order";
/// Stored in the record data, never writable and readable by whoever reaches the order.
pub(crate) const ORDER_NUMBER: &str = "orderNumber";
const STATUS: &str = "status";
const PRODUCT: &str = "Product";
/// Lines per order accepted on create (bounds the lock footprint of one confirm).
const MAX_LINES: usize = 200;

pub(crate) fn is_order(object: &ObjectRow) -> bool {
    object.is_system && object.api_name == ORDER
}

/// Money in cents from a Product record: `priceCents` or `price` (TS `coercePriceCents`): a
/// non-negative number truncated, 0 otherwise.
pub(crate) fn price_cents(data: &Map<String, Value>) -> i64 {
    let raw = data.get("priceCents").or_else(|| data.get("price"));
    match raw {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| {
                n.as_f64()
                    .filter(|f| f.is_finite())
                    .map(|f| f.trunc() as i64)
            })
            .filter(|c| *c >= 0)
            .unwrap_or(0),
        _ => 0,
    }
}

// ── Bodies ─────────────────────────────────────────────────────────────────────────────────────

pub(crate) struct NewLine {
    pub product_id: Uuid,
    pub qty: i32,
}

fn parse_line(v: &Value, at: &str, f: &mut Fields) -> Option<NewLine> {
    let Some(map) = v.as_object() else {
        f.check(false, at, "must be an object {productId, qty}");
        return None;
    };
    reject_unknown_at(f, map, &["productId", "qty"], at);
    let product = map
        .get("productId")
        .and_then(Value::as_str)
        .and_then(parse_id);
    f.check(
        product.is_some(),
        &format!("{at}/productId"),
        "productId must be a UUID",
    );
    let qty = map
        .get("qty")
        .and_then(Value::as_i64)
        .and_then(|q| i32::try_from(q).ok())
        .filter(|q| *q > 0);
    f.check(
        qty.is_some(),
        &format!("{at}/qty"),
        "qty must be a positive integer",
    );
    Some(NewLine {
        product_id: product?,
        qty: qty?,
    })
}

fn reject_unknown_at(f: &mut Fields, map: &Map<String, Value>, allowed: &[&str], at: &str) {
    let mut unknown: Vec<&String> = map
        .keys()
        .filter(|k| !allowed.contains(&k.as_str()))
        .collect();
    unknown.sort();
    for key in unknown {
        f.check(false, &format!("{at}/{key}"), "unknown member");
    }
}

/// The `items` member of an Order create body: 1..=200 lines.
pub(crate) fn parse_items(value: Option<&Value>) -> Result<Vec<NewLine>, ApiError> {
    let mut f = Fields::new();
    let mut lines = Vec::new();
    match value {
        Some(Value::Array(items)) => {
            f.check(
                !items.is_empty(),
                "/items",
                "the order needs at least one item",
            );
            f.check(
                items.len() <= MAX_LINES,
                "/items",
                "an order takes at most 200 items",
            );
            for (i, item) in items.iter().enumerate().take(MAX_LINES) {
                lines.extend(parse_line(item, &format!("/items/{i}"), &mut f));
            }
        }
        _ => {
            f.check(false, "/items", "items is required and must be an array");
        }
    }
    f.finish()?;
    Ok(lines)
}

/// `{productId, qty}` strictly (the `add-item` body).
fn add_item_body(body: &[u8]) -> Result<NewLine, ApiError> {
    let map = object_body(body)?;
    let mut f = Fields::new();
    let line = parse_line(&Value::Object(map), "", &mut f);
    f.finish()?;
    line.ok_or_else(|| ApiError::bad_request("VALIDATION_ERROR", "invalid item"))
}

/// `{itemId, qty}` strictly (the `set-qty` body).
fn set_qty_body(body: &[u8]) -> Result<(Uuid, i32), ApiError> {
    let map = object_body(body)?;
    let mut f = Fields::new();
    reject_unknown(&mut f, &map, &["itemId", "qty"]);
    let id = map.get("itemId").and_then(Value::as_str).and_then(parse_id);
    f.check(id.is_some(), "/itemId", "itemId must be a UUID");
    let qty = map
        .get("qty")
        .and_then(Value::as_i64)
        .and_then(|q| i32::try_from(q).ok())
        .filter(|q| *q > 0);
    f.check(qty.is_some(), "/qty", "qty must be a positive integer");
    f.finish()?;
    id.zip(qty)
        .ok_or_else(|| ApiError::bad_request("VALIDATION_ERROR", "invalid item"))
}

/// `{itemId}` strictly (the `remove-item` body).
fn remove_item_body(body: &[u8]) -> Result<Uuid, ApiError> {
    let map = object_body(body)?;
    let mut f = Fields::new();
    reject_unknown(&mut f, &map, &["itemId"]);
    let id = map.get("itemId").and_then(Value::as_str).and_then(parse_id);
    f.check(id.is_some(), "/itemId", "itemId must be a UUID");
    f.finish()?;
    id.ok_or_else(|| ApiError::bad_request("VALIDATION_ERROR", "invalid itemId"))
}

/// 400 `READ_ONLY_FIELD` naming `/data/orderNumber`, `/data/status` and `/data/cancelReason` when
/// a create or PATCH body writes them (the number is allocated by the server, the status and the
/// reason are written by the actions).
pub(crate) fn reject_read_only(
    fields: &[RecordField],
    data: &Map<String, Value>,
) -> Result<(), ApiError> {
    let mut errors = Vec::new();
    for key in [ORDER_NUMBER, STATUS, CANCEL_REASON] {
        if key == CANCEL_REASON && order_rules::standard(fields, key).is_none() {
            continue;
        }
        if data.contains_key(key) || data.contains_key(&format!("{key}__c")) {
            let detail = match key {
                STATUS => {
                    "status is read-only: it moves through the order actions (confirm, ship, \
                     deliver, cancel, rollback)"
                }
                CANCEL_REASON => "cancelReason is read-only: the cancel action writes it",
                _ => "orderNumber is read-only: the server allocates it",
            };
            errors.push(FieldError {
                pointer: format!("/data/{key}"),
                detail: detail.into(),
            });
        }
    }
    if errors.is_empty() {
        return Ok(());
    }
    let mut err = ApiError::bad_request("READ_ONLY_FIELD", errors[0].detail.clone());
    err.errors = errors;
    Err(err)
}

// ── Responses ──────────────────────────────────────────────────────────────────────────────────

fn line_dto(l: &OrderLine) -> OrderLineDto {
    OrderLineDto {
        id: l.id.to_string(),
        product_id: l.product_id.to_string(),
        qty: l.qty,
        unit_price_cents: l.unit_price_cents,
        line_total_cents: i64::from(l.qty).saturating_mul(l.unit_price_cents),
        currency: l.currency.clone(),
        product_name: None,
        product_sku: None,
        product_deleted: None,
        available: None,
    }
}

/// The sum of the lines of each currency, sorted by currency: the only way order money is added.
fn currency_totals(lines: &[OrderLine]) -> Vec<OrderCurrencyTotalDto> {
    let mut sums: BTreeMap<&str, i64> = BTreeMap::new();
    for l in lines {
        let cents = i64::from(l.qty).saturating_mul(l.unit_price_cents);
        let sum = sums.entry(l.currency.as_str()).or_insert(0);
        *sum = sum.saturating_add(cents);
    }
    sums.into_iter()
        .map(|(currency, total_cents)| OrderCurrencyTotalDto {
            currency: currency.to_string(),
            total_cents,
        })
        .collect()
}

/// The order DTO from an already shaped record (FLS applied by the caller) and its lines.
pub(crate) fn assemble(record: RecordDto, lines: &[OrderLine]) -> OrderDto {
    let items: Vec<OrderLineDto> = lines.iter().map(line_dto).collect();
    let totals = currency_totals(lines);
    let (currency, total_cents) = one_total(&totals);
    OrderDto {
        id: record.id,
        object_id: record.object_id,
        data: record.data,
        created_at: record.created_at,
        updated_at: record.updated_at,
        deleted_at: record.deleted_at,
        owner_id: record.owner_id,
        last_modified_by: record.last_modified_by,
        items,
        currency,
        totals,
        total_cents,
        stock_short: None,
        steps: Vec::new(),
    }
}

pub(crate) async fn respond(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    row: &RecordRow,
    projection: Option<&[String]>,
    status: StatusCode,
) -> Result<Response, ApiError> {
    let products = crate::sellium_panel::readable(tx, principal, PRODUCT).await?;
    let lines = tx
        .list_order_lines_with_products(row.id, products.as_ref().map(|(o, v)| (o.id, *v)))
        .await
        .map_err(|e| internal(&e))?;
    let plain: Vec<OrderLine> = lines.iter().map(|l| l.line.clone()).collect();
    let mut dto = assemble(shape(principal, object, row, projection), &plain);
    let readable = |field: &str| {
        products
            .as_ref()
            .is_some_and(|(o, _)| field_allowed(&principal.capabilities, o, field, Action::Read))
    };
    let (sku, stock) = (readable("sku"), readable("stock"));
    for (item, found) in dto.items.iter_mut().zip(&lines).filter(|(_, l)| l.visible) {
        item.product_name.clone_from(&found.name);
        item.product_sku = found.sku.clone().filter(|_| sku);
        item.product_deleted = found.deleted.then_some(true);
        item.available = stock.then_some(found.available);
    }
    dto.stock_short = (status_of(row) == "borrador" && is_short(&lines)).then_some(true);
    dto.steps = steps_of(tx, principal, object, row).await?;
    Ok((status, Json(dto)).into_response())
}

/// The status actions `principal` may run on this order now: the ones its status allows, that
/// the person holds, on an order they reach for it.
async fn steps_of(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    row: &RecordRow,
) -> Result<Vec<String>, ApiError> {
    let from = status_of(row);
    let held = OrderAction::STATUS
        .into_iter()
        .filter(|a| next_status(*a, &from).is_some())
        .filter(|a| require_action(principal, object, *a).is_ok())
        .filter(|a| require_modify_all(principal, object, *a).is_ok());
    let mut steps = Vec::new();
    let mut reached: Vec<(Visibility, bool)> = Vec::new();
    for action in held {
        let visibility = order_visibility(principal, object, action);
        let reaches = match reached.iter().find(|(v, _)| *v == visibility) {
            Some((_, reaches)) => *reaches,
            None => {
                let found = tx
                    .find_record(object.id, row.id, visibility, false, false)
                    .await
                    .map_err(|e| internal(&e))?
                    .is_some();
                reached.push((visibility, found));
                found
            }
        };
        if reaches {
            steps.push(action.name().to_string());
        }
    }
    Ok(steps)
}

/// Some product is asked for, over all its lines, beyond what there is.
fn is_short(lines: &[OrderLineProduct]) -> bool {
    let mut asked: HashMap<Uuid, i64> = HashMap::new();
    lines.iter().any(|l| {
        let sum = asked.entry(l.line.product_id).or_insert(0);
        *sum += i64::from(l.line.qty);
        *sum > i64::from(l.available)
    })
}

/// What the list of orders adds to the data of each row: `lineCount`, `totals` and, when the
/// order holds one currency, `totalCents` and `currency`.
pub(crate) async fn add_list_totals(
    tx: &mut TenantTx,
    rows: &mut [RecordDto],
) -> Result<(), ApiError> {
    let ids: Vec<Uuid> = rows.iter().filter_map(|r| parse_id(&r.id)).collect();
    let sums = tx
        .order_currency_sums(&ids)
        .await
        .map_err(|e| internal(&e))?;
    let mut by_order: HashMap<Uuid, (i64, Vec<OrderCurrencyTotalDto>)> = HashMap::new();
    for sum in sums {
        let (lines, totals) = by_order.entry(sum.order_id).or_default();
        *lines += sum.lines;
        totals.push(OrderCurrencyTotalDto {
            currency: sum.currency,
            total_cents: sum.cents,
        });
    }
    for row in rows {
        let (lines, totals) = parse_id(&row.id)
            .and_then(|id| by_order.remove(&id))
            .unwrap_or_default();
        let (currency, total_cents) = one_total(&totals);
        if let Value::Object(data) = &mut row.data {
            data.insert("lineCount".into(), json!(lines));
            data.insert("totals".into(), json!(totals));
            data.insert("totalCents".into(), json!(total_cents));
            data.insert("currency".into(), json!(currency));
        }
    }
    Ok(())
}

/// `createdDay`: the day of each listed order in the tenant's zone, the one its filters use.
pub(crate) async fn add_created_days(
    tx: &mut TenantTx,
    rows: &mut [RecordDto],
    zone: &str,
) -> Result<(), ApiError> {
    let ids: Vec<Uuid> = rows.iter().filter_map(|r| parse_id(&r.id)).collect();
    let mut days: HashMap<Uuid, String> = tx
        .record_days(&ids, zone)
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .collect();
    for row in rows {
        let day = parse_id(&row.id).and_then(|id| days.remove(&id));
        if let Value::Object(data) = &mut row.data {
            data.insert("createdDay".into(), json!(day));
        }
    }
    Ok(())
}

/// `productQty`: how many units of `product` each listed order holds, over all its lines.
pub(crate) async fn add_product_quantities(
    tx: &mut TenantTx,
    rows: &mut [RecordDto],
    product: Uuid,
) -> Result<(), ApiError> {
    let ids: Vec<Uuid> = rows.iter().filter_map(|r| parse_id(&r.id)).collect();
    let found: HashMap<Uuid, i64> = tx
        .order_product_quantities(&ids, product)
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .collect();
    for row in rows {
        let quantity = parse_id(&row.id).and_then(|id| found.get(&id).copied());
        if let Value::Object(data) = &mut row.data {
            data.insert(crate::order_columns::PRODUCT_QTY.into(), json!(quantity));
        }
    }
    Ok(())
}

/// The currency and total of an order; neither for one that mixes currencies.
fn one_total(totals: &[OrderCurrencyTotalDto]) -> (Option<String>, Option<i64>) {
    match totals {
        [] => (None, Some(0)),
        [one] => (Some(one.currency.clone()), Some(one.total_cents)),
        _ => (None, None),
    }
}

// ── Products and stock ─────────────────────────────────────────────────────────────────────────

fn product_not_found(id: Uuid, pointer: &str) -> ApiError {
    let detail = format!("No se encontró el producto: {id}");
    let mut err = ApiError::new(StatusCode::NOT_FOUND, "PRODUCT_NOT_FOUND", detail.clone());
    err.errors = vec![FieldError {
        pointer: pointer.into(),
        detail,
    }];
    err
}

/// The unit price (cents) of every product named, each a LIVE record of the Product object of
/// this tenant (404 `PRODUCT_NOT_FOUND` otherwise). Products are catalog data: no record
/// visibility applies, like TS.
async fn product_prices(
    tx: &mut TenantTx,
    wanted: &[(Uuid, String)],
) -> Result<HashMap<Uuid, i64>, ApiError> {
    let product = tx
        .find_object_by_api_name(PRODUCT)
        .await
        .map_err(|e| internal(&e))?;
    let mut prices = HashMap::new();
    for (id, pointer) in wanted {
        if prices.contains_key(id) {
            continue;
        }
        let found = match &product {
            Some(p) => tx
                .find_record(p.id, *id, Visibility::All, false, false)
                .await
                .map_err(|e| internal(&e))?,
            None => None,
        };
        let row = found.ok_or_else(|| product_not_found(*id, pointer))?;
        prices.insert(*id, price_cents(&row.data()));
    }
    Ok(prices)
}

fn stock_error(e: StockError) -> ApiError {
    match e {
        StockError::Insufficient {
            product_id,
            available,
            requested,
        } => shortage(&[(product_id, i64::from(available), i64::from(requested))]),
        StockError::Overflow(id) => ApiError::conflict(
            "STOCK_OVERFLOW",
            format!("The stock of product {id} would exceed the supported range"),
        ),
        StockError::OrderNotFound(_) => record_not_found(),
        StockError::NoStockRow(id) => product_not_found(id, "/items"),
        StockError::ZeroDelta => ApiError::bad_request("VALIDATION_ERROR", "qty must be positive"),
        StockError::Store(e) => internal(&e),
    }
}

/// 409 `STOCK_INSUFFICIENT`; every short product is an `errors[]` entry at
/// `/products/<productId>` (the problem's extension: which products, how many available).
fn shortage(short: &[(Uuid, i64, i64)]) -> ApiError {
    let mut err = ApiError::conflict(
        "STOCK_INSUFFICIENT",
        format!("Insufficient stock for {} product(s)", short.len()),
    );
    err.errors = short
        .iter()
        .map(|(id, available, requested)| FieldError {
            pointer: format!("/products/{id}"),
            detail: format!("available {available}, requested {requested}"),
        })
        .collect();
    err
}

/// Quantity per product over all the lines (a product may appear on several lines), in
/// product-id order.
fn totals(lines: &[OrderLine]) -> BTreeMap<Uuid, i64> {
    let mut out = BTreeMap::new();
    for l in lines {
        *out.entry(l.product_id).or_insert(0i64) += i64::from(l.qty);
    }
    out
}

/// Moves the stock of every line of the order: `confirm` takes it (all or nothing: a shortage
/// answers 409 before any write), `cancel`/`rollback` give it back. Seeds missing stock rows,
/// locks all the rows in product-id order, then applies one ledger-backed delta per product.
async fn move_stock(
    tx: &mut TenantTx,
    order_id: Uuid,
    actor: Uuid,
    lines: &[OrderLine],
    reason: StockReason,
) -> Result<(), ApiError> {
    let per_product = totals(lines);
    for id in per_product.keys() {
        let seeded = tx
            .ensure_product_stock(*id)
            .await
            .map_err(|e| internal(&e))?;
        if seeded.is_none() {
            return Err(product_not_found(*id, "/items"));
        }
    }
    let ids: Vec<Uuid> = per_product.keys().copied().collect();
    let locked = tx
        .lock_product_stock(&ids)
        .await
        .map_err(|e| internal(&e))?;
    let taking = reason == StockReason::Confirm;
    if taking {
        let available: HashMap<Uuid, i32> =
            locked.iter().map(|s| (s.product_id, s.quantity)).collect();
        let short: Vec<(Uuid, i64, i64)> = per_product
            .iter()
            .filter_map(|(id, qty)| {
                let have = i64::from(available.get(id).copied().unwrap_or(0));
                (have < *qty).then_some((*id, have, *qty))
            })
            .collect();
        if !short.is_empty() {
            return Err(shortage(&short));
        }
    }
    for (product_id, qty) in per_product {
        let qty = i32::try_from(qty).map_err(|_| {
            ApiError::conflict("STOCK_OVERFLOW", "La cantidad supera el máximo admitido")
        })?;
        let change = StockChange {
            product_id,
            delta: if taking { -qty } else { qty },
            reason: reason.clone(),
            order_id: Some(order_id),
            actor_id: Some(actor),
        };
        tx.apply_stock_delta(&change).await.map_err(stock_error)?;
    }
    Ok(())
}

// ── Create ─────────────────────────────────────────────────────────────────────────────────────

/// The Order-specific tail of a create, in the caller's transaction after every generic check:
/// products resolved and priced (404 `PRODUCT_NOT_FOUND`), the record stored with status
/// `borrador`, its lines, and only then the `ORD-YYYY-NNN` number (the counter row lock is held
/// from allocation to commit, so it is taken as late as possible). Returns the stored record
/// (with the number in `data`).
pub(crate) async fn create_order(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    mut data: Map<String, Value>,
    items: &[NewLine],
    channel: Option<&str>,
) -> Result<RecordRow, ApiError> {
    let user = principal.user.id;
    // TS CreateOrderSchema requires the customer; the builtin field itself is optional, so the
    // order rule lives here, before anything is written.
    let has_customer = data
        .get("customerId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    if !has_customer {
        let detail = "customerId is required to create an order";
        let mut err = ApiError::bad_request("VALIDATION_ERROR", detail);
        err.errors = vec![FieldError {
            pointer: "/data/customerId".into(),
            detail: detail.into(),
        }];
        return Err(err);
    }
    let wanted: Vec<(Uuid, String)> = items
        .iter()
        .enumerate()
        .map(|(i, l)| (l.product_id, format!("/items/{i}/productId")))
        .collect();
    let prices = product_prices(tx, &wanted).await?;
    let fields = tx
        .record_fields(object.id)
        .await
        .map_err(|e| internal(&e))?;
    order_rules::on_create(tx, principal, &fields, &mut data, channel).await?;
    data.insert(STATUS.into(), json!("borrador"));
    let row = tx
        .insert_record(object.id, &data, user)
        .await
        .map_err(|e| internal(&e))?;
    for (i, line) in items.iter().enumerate() {
        let price = prices.get(&line.product_id).copied().unwrap_or(0);
        insert_line(tx, row.id, line, price, &format!("/items/{i}/productId")).await?;
    }
    let number = tx
        .next_order_number(Utc::now().year())
        .await
        .map_err(|e| internal(&e))?;
    data.insert(ORDER_NUMBER.into(), json!(number.to_string()));
    // Every door: an order nobody named is named with its number (S26).
    let name = crate::records::ALWAYS_READABLE;
    let unnamed = data
        .get(name)
        .and_then(Value::as_str)
        .is_none_or(|given| given.trim().is_empty());
    if unnamed {
        data.insert(name.into(), json!(number.to_string()));
    }
    tx.update_record_data(row.id, &data, user)
        .await
        .map_err(|e| internal(&e))
}

/// 409 `ORDER_CURRENCY_MISMATCH`, pointing at the line that does not fit.
fn currency_mismatch(order: &[String], line: &str, pointer: &str) -> ApiError {
    let detail = match order {
        [one] => format!(
            "El pedido está en {one} y este producto en {line}: un pedido lleva una sola moneda"
        ),
        // Stored before the rule existed.
        many => format!(
            "El pedido mezcla {}: no admite líneas nuevas mientras tenga más de una moneda",
            many.join(" y ")
        ),
    };
    let mut err = ApiError::conflict("ORDER_CURRENCY_MISMATCH", detail.clone());
    err.errors = vec![FieldError {
        pointer: pointer.into(),
        detail,
    }];
    err
}

async fn insert_line(
    tx: &mut TenantTx,
    order_id: Uuid,
    line: &NewLine,
    price: i64,
    pointer: &str,
) -> Result<(), ApiError> {
    match tx
        .insert_order_line(order_id, line.product_id, line.qty, price)
        .await
    {
        Ok(Some(_)) => Ok(()),
        Ok(None) => Err(product_not_found(line.product_id, pointer)),
        Err(StoreError::OrderCurrencyMismatch { order, line }) => {
            Err(currency_mismatch(&order, &line, pointer))
        }
        Err(e) if e.is_foreign_key_violation() => Err(product_not_found(line.product_id, pointer)),
        Err(e) => Err(internal(&e)),
    }
}

// ── Actions ────────────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OrderAction {
    Confirm,
    Ship,
    Deliver,
    Cancel,
    Rollback,
    AddItem,
    RemoveItem,
    SetQty,
}

impl OrderAction {
    /// The actions that change the status, in the order the screens show them.
    const STATUS: [Self; 5] = [
        Self::Confirm,
        Self::Ship,
        Self::Deliver,
        Self::Cancel,
        Self::Rollback,
    ];

    pub(crate) fn parse(raw: &str) -> Option<Self> {
        Some(match raw {
            "confirm" => Self::Confirm,
            "ship" => Self::Ship,
            "deliver" => Self::Deliver,
            "cancel" => Self::Cancel,
            "rollback" => Self::Rollback,
            "add-item" => Self::AddItem,
            "remove-item" => Self::RemoveItem,
            "set-qty" => Self::SetQty,
            _ => return None,
        })
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Confirm => "confirm",
            Self::Ship => "ship",
            Self::Deliver => "deliver",
            Self::Cancel => "cancel",
            Self::Rollback => "rollback",
            Self::AddItem => "add-item",
            Self::RemoveItem => "remove-item",
            Self::SetQty => "set-qty",
        }
    }
}

/// The TS state machine (`TRANSITIONS`, braviktools-back orders.service.ts:352): borrador ->
/// confirmado | cancelado; confirmado -> enviado | cancelado | borrador (rollback); enviado ->
/// entregado; entregado and cancelado are terminal. `None` = not allowed (409).
pub(crate) fn next_status(action: OrderAction, from: &str) -> Option<&'static str> {
    match (action, from) {
        (OrderAction::Confirm, "borrador") => Some("confirmado"),
        (OrderAction::Cancel, "borrador" | "confirmado") => Some("cancelado"),
        (OrderAction::Ship, "confirmado") => Some("enviado"),
        (OrderAction::Rollback, "confirmado") => Some("borrador"),
        (OrderAction::Deliver, "enviado") => Some("entregado"),
        _ => None,
    }
}

/// The `tool.<key>:execute` grant each status action asks (sellium-records S19), the only place
/// that says it; `None` for a change of the lines, which is editing the order.
pub(crate) const fn step_grant(action: OrderAction) -> Option<&'static str> {
    match action {
        OrderAction::Confirm | OrderAction::Rollback => Some(TOOL_SELLIUM_ORDERS_CONFIRM),
        OrderAction::Ship | OrderAction::Deliver => Some(TOOL_SELLIUM_ORDERS_DISPATCH),
        OrderAction::Cancel => Some(TOOL_SELLIUM_ORDERS_CANCEL),
        OrderAction::AddItem | OrderAction::RemoveItem | OrderAction::SetQty => None,
    }
}

/// Which orders `action` reaches, the only place that says it: shipping and delivering follow
/// who can see the order (record visibility in READ mode, for who reads orders); every other
/// action follows who may change it (WRITE mode).
fn order_visibility(principal: &Principal, object: &ObjectRow, action: OrderAction) -> Visibility {
    let sees =
        matches!(action, OrderAction::Ship | OrderAction::Deliver) && may_read(principal, object);
    let mode = if sees {
        AccessMode::Read
    } else {
        AccessMode::Write
    };
    record_visibility_predicate(principal.user.id, &principal.capabilities, object, mode)
}

/// What the person must hold for `action`, before the order is looked up: the grant of the step
/// and reaching orders (read, or the edit that was enough before the steps had grants); for the
/// lines, `orders:edit`.
fn require_action(
    principal: &Principal,
    object: &ObjectRow,
    action: OrderAction,
) -> Result<(), ApiError> {
    let resource = &object.permission_resource;
    let Some(grant) = step_grant(action) else {
        return principal.require(ResourceType::Object, resource, Action::Edit);
    };
    principal.require(ResourceType::Tool, grant, Action::Execute)?;
    if may_read(principal, object)
        || principal
            .require(ResourceType::Object, resource, Action::Edit)
            .is_ok()
    {
        return Ok(());
    }
    principal.require(ResourceType::Object, resource, Action::Read)
}

/// Going back to draft also asks `orders:modify_all`.
fn require_modify_all(
    principal: &Principal,
    object: &ObjectRow,
    action: OrderAction,
) -> Result<(), ApiError> {
    if action != OrderAction::Rollback {
        return Ok(());
    }
    principal.require(
        ResourceType::Object,
        &object.permission_resource,
        Action::ModifyAll,
    )
}

/// The active `Order` object, for who may run `action`: 404, then 403.
async fn open_order(
    tx: &mut TenantTx,
    principal: &Principal,
    action: OrderAction,
) -> Result<ObjectRow, ApiError> {
    let object = load_by_api_name(tx, ORDER).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    require_action(principal, &object, action)?;
    Ok(object)
}

/// Stock given back when the order leaves `confirmado` for `cancelado` / `borrador` (TS
/// STOCK_HOLDING -> NON_STOCK_HOLDING; `enviado` and `entregado` have no way out to those).
fn restore_reason(action: OrderAction, from: &str) -> Option<StockReason> {
    match (action, from) {
        (OrderAction::Cancel, "confirmado") => Some(StockReason::Cancel),
        (OrderAction::Rollback, "confirmado") => Some(StockReason::Rollback),
        _ => None,
    }
}

fn invalid_transition(action: OrderAction, from: &str) -> ApiError {
    ApiError::conflict(
        "INVALID_STATE_TRANSITION",
        format!(
            "The order in state '{from}' cannot be changed by '{}'",
            action.name()
        ),
    )
}

fn action_not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "ACTION_NOT_FOUND",
        "Unknown order action",
    )
}

fn lines_snapshot(lines: &[OrderLine]) -> Value {
    let items: Vec<Value> = lines
        .iter()
        .map(|l| {
            json!({ "id": l.id, "productId": l.product_id, "qty": l.qty,
                    "unitPriceCents": l.unit_price_cents, "currency": l.currency })
        })
        .collect();
    json!({ "items": items })
}

fn audit_entry<'a>(
    object: &ObjectRow,
    record_id: Uuid,
    old: Value,
    new: Value,
    actor: Uuid,
) -> AuditEntry<'a> {
    AuditEntry {
        record_id,
        object_id: object.id,
        target_type: "record",
        operation: "update",
        old_value: Some(old),
        new_value: Some(new),
        actor: Some(actor),
        object_version: object.version,
    }
}

pub(crate) fn status_of(row: &RecordRow) -> String {
    match row.data().get(STATUS) {
        Some(Value::String(s)) => s.clone(),
        _ => "borrador".into(),
    }
}

/// `POST /api/v1/objects/:apiName/records/:id/actions/:action` (200 with the order). Order of
/// answers: unknown action or an object other than `Order` 404 `ACTION_NOT_FOUND`, body 400,
/// object 404, the step's grant (or `orders:edit` for the lines) 403, `orders:modify_all` for
/// `rollback` 403, order 404 (missing, deleted or not changeable by the caller), state 409, then
/// the action's own rules.
pub(crate) async fn action(
    State(state): State<AppState>,
    principal: Principal,
    Path((api_name, raw_id, raw_action)): Path<(String, String, String)>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let action = OrderAction::parse(&raw_action)
        .filter(|_| api_name == ORDER)
        .ok_or_else(action_not_found)?;
    let id = record_id(&raw_id)?;
    let add = match action {
        OrderAction::AddItem => Some(add_item_body(&body)?),
        _ => None,
    };
    let remove = match action {
        OrderAction::RemoveItem => Some(remove_item_body(&body)?),
        _ => None,
    };
    let set = match action {
        OrderAction::SetQty => Some(set_qty_body(&body)?),
        _ => None,
    };
    let reason = cancel_reason(&body);
    if reason.is_some() && action != OrderAction::Cancel {
        return Err(reason_elsewhere());
    }
    let mut tx = begin(&state, &principal.tenant).await?;
    let object = open_order(&mut tx, &principal, action).await?;
    let user = principal.user.id;
    let updated = match (add, remove) {
        (Some(line), _) => {
            let row = lock_order(&mut tx, &principal, &object, id, action).await?;
            add_item(&mut tx, &object, &row, &status_of(&row), &line, user).await?
        }
        (_, Some(item)) => {
            let row = lock_order(&mut tx, &principal, &object, id, action).await?;
            remove_item(&mut tx, &object, &row, &status_of(&row), item, user).await?
        }
        _ => match set {
            Some((item, qty)) => {
                let row = lock_order(&mut tx, &principal, &object, id, action).await?;
                set_qty(&mut tx, &object, &row, &status_of(&row), item, qty, user).await?
            }
            None => {
                let asked = Asked {
                    reason,
                    ..Asked::default()
                };
                transition_locked(&mut tx, &principal, &object, id, action, asked).await?
            }
        },
    };
    let res = respond(&mut tx, &principal, &object, &updated, None, StatusCode::OK).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(res)
}

/// One change of the lines of a draft.
pub(crate) enum LineChange {
    Add(NewLine),
    Set { item: Uuid, qty: i32 },
    Remove { item: Uuid },
}

/// The changes of the lines of one draft inside the caller's transaction, each one the same as
/// its REST action (`orders:edit`, the order reached to change it, draft only, stock checked on
/// add, one line at least). With an `origin` a `setup_audit_trail` row is written too.
pub(crate) async fn change_lines_in_tx(
    tx: &mut TenantTx,
    principal: &Principal,
    id: Uuid,
    changes: &[LineChange],
    origin: Option<&Value>,
) -> Result<(ObjectRow, RecordRow), ApiError> {
    let action = OrderAction::AddItem;
    let object = open_order(tx, principal, action).await?;
    let mut row = lock_order(tx, principal, &object, id, action).await?;
    let user = principal.user.id;
    for change in changes {
        let from = status_of(&row);
        row = match change {
            LineChange::Add(line) => add_item(tx, &object, &row, &from, line, user).await?,
            LineChange::Set { item, qty } => {
                set_qty(tx, &object, &row, &from, *item, *qty, user).await?
            }
            LineChange::Remove { item } => {
                remove_item(tx, &object, &row, &from, *item, user).await?
            }
        };
    }
    if let Some(origin) = origin {
        let mut after = json!({ "object": object.api_name, "changes": changes.len() });
        if let (Value::Object(extra), Some(members)) = (origin, after.as_object_mut()) {
            members.extend(extra.clone());
        }
        tx.insert_setup_audit(&vantegrate_core_store::setup_audit::SetupAuditEntry {
            actor: user,
            action: "edit_order_items",
            section: "orders",
            target_type: "record",
            target_key: &id.to_string(),
            before: None,
            after: Some(&after),
        })
        .await
        .map_err(|e| internal(&e))?;
    }
    Ok((object, row))
}

/// The order row of an action, locked (`FOR UPDATE`): `orders:modify_all` first for `rollback`,
/// then [`order_visibility`] (an order the action does not reach is the same 404 as a missing
/// one). The order row lock comes first, for every action.
async fn lock_order(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    id: Uuid,
    action: OrderAction,
) -> Result<RecordRow, ApiError> {
    require_modify_all(principal, object, action)?;
    let visibility = order_visibility(principal, object, action);
    tx.find_record(object.id, id, visibility, false, true)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(record_not_found)
}

/// The `cancelReason` member of an action body; `null`, a body that is not an object or one
/// without it are all "no reason", which every action takes as before.
fn cancel_reason(body: &[u8]) -> Option<Value> {
    let body: Value = serde_json::from_slice(body).ok()?;
    body.get(CANCEL_REASON).filter(|v| !v.is_null()).cloned()
}

fn reason_elsewhere() -> ApiError {
    let detail = "cancelReason is read-only: the cancel action writes it";
    let mut err = ApiError::bad_request("READ_ONLY_FIELD", detail);
    err.errors = vec![FieldError {
        pointer: format!("/{CANCEL_REASON}"),
        detail: detail.into(),
    }];
    err
}

/// What one caller of a transition brings besides the action.
#[derive(Default)]
struct Asked<'a> {
    /// The status the proposal saw.
    expect_from: Option<&'a str>,
    origin: Option<&'a Value>,
    reason: Option<Value>,
}

/// Lock, state check and transition of one order, in the caller's transaction: what the REST
/// action route and VantiOS' confirmation both run. `expect_from` is the status the proposal saw:
/// when the order moved since (read under the lock) the answer is 409 `ORDER_CHANGED` and nothing
/// is written. With an `origin` (VantiOS) a `setup_audit_trail` row tagged with it is written
/// besides the record audit row.
async fn transition_locked(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    id: Uuid,
    action: OrderAction,
    asked: Asked<'_>,
) -> Result<RecordRow, ApiError> {
    let Asked {
        expect_from,
        origin,
        reason,
    } = asked;
    let row = lock_order(tx, principal, object, id, action).await?;
    let from = status_of(&row);
    if let Some(expected) = expect_from.filter(|e| *e != from) {
        return Err(ApiError::conflict(
            "ORDER_CHANGED",
            format!("The order was '{expected}' when the action was proposed and is '{from}' now"),
        ));
    }
    let user = principal.user.id;
    if let Some(reason) = &reason
        && next_status(action, &from).is_some()
    {
        let fields = tx
            .record_fields(object.id)
            .await
            .map_err(|e| internal(&e))?;
        order_rules::check_reason(principal, object, &fields, reason)?;
    }
    let updated = transition(tx, object, &row, action, &from, user, reason).await?;
    if let Some(origin) = origin {
        let mut after = json!({
            "object": object.api_name,
            "action": action.name(),
            "from": from,
            "status": status_of(&updated),
        });
        if let (Value::Object(extra), Some(members)) = (origin, after.as_object_mut()) {
            members.extend(extra.clone());
        }
        tx.insert_setup_audit(&vantegrate_core_store::setup_audit::SetupAuditEntry {
            actor: user,
            action: match action {
                OrderAction::Confirm => "confirm_order",
                OrderAction::Ship => "ship_order",
                OrderAction::Deliver => "deliver_order",
                OrderAction::Cancel => "cancel_order",
                OrderAction::Rollback => "rollback_order",
                OrderAction::AddItem | OrderAction::RemoveItem | OrderAction::SetQty => {
                    "edit_order_items"
                }
            },
            section: "orders",
            target_type: "record",
            target_key: &id.to_string(),
            before: None,
            after: Some(&after),
        })
        .await
        .map_err(|e| internal(&e))?;
    }
    Ok(updated)
}

/// A confirmed VantiOS order action inside the confirming transaction: the active `Order` object,
/// the grant of the step, then exactly what the REST route runs ([`transition_locked`]) with the
/// status the proposal saw. Returns the order record after the change.
pub(crate) async fn transition_in_tx(
    tx: &mut TenantTx,
    principal: &Principal,
    id: Uuid,
    action: OrderAction,
    expect_from: &str,
    reason: Option<Value>,
    origin: &Value,
) -> Result<RecordRow, ApiError> {
    let object = open_order(tx, principal, action).await?;
    let asked = Asked {
        expect_from: Some(expect_from),
        origin: Some(origin),
        reason,
    };
    transition_locked(tx, principal, &object, id, action, asked).await
}

/// What a proposal reads of an order: nothing is locked or written.
pub(crate) struct OrderPreview {
    pub status: String,
    pub number: Option<String>,
    pub customer_id: Option<Uuid>,
    /// `data.currency` when the order carries one: what an order without lines is shown in.
    pub currency: Option<String>,
    pub lines: usize,
    /// Units asked over all the lines.
    pub units: i64,
    /// One total per currency of the lines.
    pub totals: Vec<OrderCurrencyTotalDto>,
}

/// The order a proposal is about, checked like the action itself: the active `Order` object,
/// the grant of the step (`orders:modify_all` too for a rollback) and [`order_visibility`].
pub(crate) async fn preview_action(
    tx: &mut TenantTx,
    principal: &Principal,
    id: Uuid,
    action: OrderAction,
) -> Result<OrderPreview, ApiError> {
    let object = open_order(tx, principal, action).await?;
    require_modify_all(principal, &object, action)?;
    let visibility = order_visibility(principal, &object, action);
    let row = tx
        .find_record(object.id, id, visibility, false, false)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(record_not_found)?;
    let lines = tx
        .list_order_lines(row.id)
        .await
        .map_err(|e| internal(&e))?;
    let data = row.data();
    let text = |key: &str| {
        data.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    Ok(OrderPreview {
        status: status_of(&row),
        number: text(ORDER_NUMBER),
        customer_id: text("customerId").and_then(|c| Uuid::parse_str(&c).ok()),
        currency: text("currency").map(|c| c.to_uppercase()),
        lines: lines.len(),
        units: lines.iter().map(|l| i64::from(l.qty)).sum(),
        totals: currency_totals(&lines),
    })
}

/// The `Name` of a record (the customer of an order, a looked-up record), only when the caller
/// may read it: the object, its read capability and the record's read visibility.
pub(crate) async fn readable_name(
    tx: &mut TenantTx,
    principal: &Principal,
    object_api_name: &str,
    record: Uuid,
) -> Result<Option<String>, ApiError> {
    let Some(object) = tx
        .find_object_by_api_name(object_api_name)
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
    let row = tx
        .find_record(object.id, record, visibility, false, false)
        .await
        .map_err(|e| internal(&e))?;
    Ok(row.and_then(|r| {
        r.data()
            .get(crate::records::ALWAYS_READABLE)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .map(str::to_string)
    }))
}

async fn transition(
    tx: &mut TenantTx,
    object: &ObjectRow,
    row: &RecordRow,
    action: OrderAction,
    from: &str,
    user: Uuid,
    reason: Option<Value>,
) -> Result<RecordRow, ApiError> {
    let next = next_status(action, from).ok_or_else(|| invalid_transition(action, from))?;
    let lines = tx
        .list_order_lines(row.id)
        .await
        .map_err(|e| internal(&e))?;
    if action == OrderAction::Confirm {
        if lines.is_empty() {
            return Err(ApiError::bad_request(
                "ORDER_EMPTY",
                "The order has no items",
            ));
        }
        move_stock(tx, row.id, user, &lines, StockReason::Confirm).await?;
    } else if let Some(reason) = restore_reason(action, from) {
        move_stock(tx, row.id, user, &lines, reason).await?;
    }
    let before = row.data();
    let mut after = before.clone();
    after.insert(STATUS.into(), json!(next));
    if let Some(reason) = reason {
        after.insert(CANCEL_REASON.into(), reason);
    }
    let updated = tx
        .update_record_data(row.id, &after, user)
        .await
        .map_err(|e| internal(&e))?;
    let entry = audit_entry(
        object,
        row.id,
        Value::Object(before),
        Value::Object(after),
        user,
    );
    tx.insert_audit(&entry).await.map_err(|e| internal(&e))?;
    Ok(updated)
}

fn only_in_draft(from: &str, what: &str) -> Result<(), ApiError> {
    if from == "borrador" {
        return Ok(());
    }
    Err(ApiError::conflict(
        "INVALID_STATE_TRANSITION",
        format!("Items can only be {what} while the order is in 'borrador' (now '{from}')"),
    ))
}

/// Adds a line in `borrador`. Like TS the stock is CHECKED against `qty` (409
/// `STOCK_INSUFFICIENT`) but nothing is reserved: the stock moves on confirm.
async fn add_item(
    tx: &mut TenantTx,
    object: &ObjectRow,
    row: &RecordRow,
    from: &str,
    line: &NewLine,
    user: Uuid,
) -> Result<RecordRow, ApiError> {
    only_in_draft(from, "added")?;
    let wanted = [(line.product_id, "/productId".to_string())];
    let prices = product_prices(tx, &wanted).await?;
    let stock = tx
        .ensure_product_stock(line.product_id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| product_not_found(line.product_id, "/productId"))?
        .0;
    if stock.quantity < line.qty {
        return Err(shortage(&[(
            line.product_id,
            i64::from(stock.quantity),
            i64::from(line.qty),
        )]));
    }
    let before = tx
        .list_order_lines(row.id)
        .await
        .map_err(|e| internal(&e))?;
    let price = prices.get(&line.product_id).copied().unwrap_or(0);
    insert_line(tx, row.id, line, price, "/productId").await?;
    finish_line_edit(tx, object, row, &before, user).await
}

/// Removes a line in `borrador`, keeping at least one (400 `ORDER_EMPTY`, checked before the
/// line is looked up like TS); 404 `ORDER_ITEM_NOT_FOUND`.
async fn remove_item(
    tx: &mut TenantTx,
    object: &ObjectRow,
    row: &RecordRow,
    from: &str,
    item: Uuid,
    user: Uuid,
) -> Result<RecordRow, ApiError> {
    only_in_draft(from, "removed")?;
    let before = tx
        .list_order_lines(row.id)
        .await
        .map_err(|e| internal(&e))?;
    if before.len() <= 1 {
        return Err(ApiError::bad_request(
            "ORDER_EMPTY",
            "The order must keep at least one item",
        ));
    }
    let removed = tx
        .delete_order_line(row.id, item)
        .await
        .map_err(|e: StoreError| internal(&e))?;
    if !removed {
        return Err(item_not_found());
    }
    finish_line_edit(tx, object, row, &before, user).await
}

fn item_not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "ORDER_ITEM_NOT_FOUND",
        "Order item not found",
    )
}

/// Changes the quantity of a line in `borrador`; the same number writes nothing. The stock is not
/// asked: a draft reserves nothing and `confirm` checks it.
async fn set_qty(
    tx: &mut TenantTx,
    object: &ObjectRow,
    row: &RecordRow,
    from: &str,
    item: Uuid,
    qty: i32,
    user: Uuid,
) -> Result<RecordRow, ApiError> {
    only_in_draft(from, "changed")?;
    let before = tx
        .list_order_lines(row.id)
        .await
        .map_err(|e| internal(&e))?;
    let line = before
        .iter()
        .find(|l| l.id == item)
        .ok_or_else(item_not_found)?;
    if line.qty == qty {
        return Ok(row.clone());
    }
    tx.set_order_line_qty(line, qty)
        .await
        .map_err(|e| internal(&e))?;
    finish_line_edit(tx, object, row, &before, user).await
}

/// Touches the record (`updatedAt`, last editor) and audits the change of the lines.
async fn finish_line_edit(
    tx: &mut TenantTx,
    object: &ObjectRow,
    row: &RecordRow,
    before: &[OrderLine],
    user: Uuid,
) -> Result<RecordRow, ApiError> {
    let after = tx
        .list_order_lines(row.id)
        .await
        .map_err(|e| internal(&e))?;
    let updated = tx
        .update_record_data(row.id, &row.data(), user)
        .await
        .map_err(|e| internal(&e))?;
    let entry = audit_entry(
        object,
        row.id,
        lines_snapshot(before),
        lines_snapshot(&after),
        user,
    );
    tx.insert_audit(&entry).await.map_err(|e| internal(&e))?;
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;

    const STATES: [&str; 5] = [
        "borrador",
        "confirmado",
        "enviado",
        "entregado",
        "cancelado",
    ];
    const ACTIONS: [OrderAction; 5] = [
        OrderAction::Confirm,
        OrderAction::Ship,
        OrderAction::Deliver,
        OrderAction::Cancel,
        OrderAction::Rollback,
    ];

    #[test]
    fn the_state_machine_allows_exactly_the_ts_transitions() {
        let mut allowed = Vec::new();
        for from in STATES {
            for action in ACTIONS {
                if let Some(to) = next_status(action, from) {
                    allowed.push((from, action.name(), to));
                }
            }
        }
        assert_eq!(
            allowed,
            [
                ("borrador", "confirm", "confirmado"),
                ("borrador", "cancel", "cancelado"),
                ("confirmado", "ship", "enviado"),
                ("confirmado", "cancel", "cancelado"),
                ("confirmado", "rollback", "borrador"),
                ("enviado", "deliver", "entregado"),
            ]
        );
    }

    #[test]
    fn stock_is_restored_only_when_leaving_confirmado_for_cancelado_or_borrador() {
        for from in STATES {
            for action in ACTIONS {
                let restores = restore_reason(action, from).is_some();
                let leaves = from == "confirmado"
                    && matches!(next_status(action, from), Some("cancelado" | "borrador"));
                assert_eq!(restores, leaves, "{from} {}", action.name());
            }
        }
    }

    #[test]
    fn price_comes_from_price_cents_then_price_and_is_never_negative() {
        let of = |v: Value| price_cents(v.as_object().unwrap());
        assert_eq!(of(json!({ "priceCents": 1250 })), 1250);
        assert_eq!(of(json!({ "price": 99 })), 99);
        assert_eq!(of(json!({ "priceCents": 10, "price": 99 })), 10);
        assert_eq!(of(json!({ "priceCents": 12.9 })), 12);
        assert_eq!(of(json!({ "priceCents": -5 })), 0);
        assert_eq!(of(json!({ "priceCents": "7" })), 0);
        assert_eq!(of(json!({})), 0);
    }

    #[test]
    fn items_need_one_to_two_hundred_valid_lines() {
        let id = Uuid::now_v7().to_string();
        assert!(parse_items(Some(&json!([{ "productId": id, "qty": 2 }]))).is_ok());
        for bad in [
            json!([]),
            json!([{ "productId": id, "qty": 0 }]),
            json!([{ "productId": id, "qty": 1.5 }]),
            json!([{ "productId": "x", "qty": 1 }]),
            json!([{ "productId": id, "qty": 1, "extra": 1 }]),
            json!("no"),
        ] {
            assert!(parse_items(Some(&bad)).is_err(), "{bad}");
        }
        assert!(parse_items(None).is_err());
        let many: Vec<Value> = (0..201)
            .map(|_| json!({ "productId": id, "qty": 1 }))
            .collect();
        assert!(parse_items(Some(&Value::Array(many))).is_err());
    }
}
