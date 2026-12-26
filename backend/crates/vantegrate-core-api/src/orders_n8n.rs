//! The two n8n order routes (T58, S2, S33, ADR-0001 D48), port of braviktools-back
//! `modules/orders/orders.routes.ts:34-78` (`POST /api/orders/from-agent`, `/preview`) and
//! `orders.service.ts:594` (`createAgentOrderService`) / `:665` (`previewAgentOrderService`).
//! Both take a turn pass or sit behind the provider gate ([`AgentAuth`]: 401
//! `PROVIDER_UNAUTHORIZED`), mounted under `/api/v1/n8n/orders`; the tenant is the Host's, like every `/api/v1` route.
//!
//! Licence: both routes need the `sellium-orders` module (403 `MODULE_NOT_LICENSED`). The
//! `RequireModule` extractor needs a user `Principal` (a JWT), which an n8n call does not have,
//! so the handlers call the same [`require_module`] it uses, over the tenant's licence list read
//! in the route's own transaction, BEFORE the body is looked at or anything is written.
//!
//! The credential is not enough (S8): the call acts as the `X-Agent-Session-User` user, whose
//! permission sets must grant `orders:create` and edit on the fields written (403 `FORBIDDEN` /
//! `FIELD_PERMISSION`, the record API's answers, nothing written). The draft is created through
//! [`create_order`] (numbering, price snapshot, customer required, audit row), owned by that user.

use axum::extract::{Extension, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{Map, Value, json};
use uuid::Uuid;
use vantegrate_core_store::TenantContext;
use vantegrate_core_store::custom_objects::AuditEntry;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::orders::{OrderPreviewDto, OrderPreviewItemDto};

use crate::agent_auth::{AgentAuth, lock_for_load, refused_write};
use crate::app::AppState;
use crate::capability::agent_principal;
use crate::chat_assistant::{self, ORDER_FIELDS};
use crate::custom_objects::parse_id;
use crate::error::ApiError;
use crate::modules::{ModuleRequirement, SelliumOrders, require_module};
use crate::orders::{NewLine, ORDER, assemble, create_order, price_cents};
use crate::permission_sets::{begin, internal};

use crate::records::require_create;
use crate::validation::Fields;

/// Lines per call, like the Order create route.
const MAX_LINES: usize = 200;
/// Per-line quantity cap of the preview (TS `PreviewAgentOrderItemSchema`).
const PREVIEW_MAX_QTY: i64 = 999;
/// `notes` caps: the preview's TS cap, and the builtin `notes` field's `maxLength`.
const PREVIEW_MAX_NOTES: usize = 2000;
const ORDER_MAX_NOTES: usize = 1000;
const MAX_NAME_CHARS: usize = 200;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/from-agent", post(from_agent))
        .route("/preview", post(preview))
}

// ── Bodies ─────────────────────────────────────────────────────────────────────────────────────

pub(crate) struct AgentOrder {
    pub customer_id: Uuid,
    pub notes: Option<String>,
    pub items: Vec<NewLine>,
    /// `displayName` of the lines that carried one: logged, never stored (TS).
    pub display_names: Vec<String>,
    /// The channel of the chat, when the workflow says it.
    pub channel: Option<String>,
}

/// zod `z.coerce.number().int()`: a JSON integer or a string holding one (n8n expressions often
/// yield strings). Fractions, booleans, `null` and blanks are refused.
fn coerce_int(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => {
            let t = s.trim();
            (!t.is_empty() && t.bytes().all(|b| b.is_ascii_digit() || b == b'-'))
                .then(|| t.parse().ok())
                .flatten()
        }
        _ => None,
    }
}

/// One `{productId, qty, displayName?}`: qty in `1..=max`. Unknown members are ignored (zod strips
/// them: n8n adds metadata freely).
fn parse_item(v: &Value, at: &str, max: i64, f: &mut Fields) -> Option<(NewLine, Option<String>)> {
    let Some(map) = v.as_object() else {
        f.check(false, at, "must be an object {productId, qty}");
        return None;
    };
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
        .and_then(coerce_int)
        .filter(|q| (1..=max).contains(q))
        .and_then(|q| i32::try_from(q).ok());
    f.check(
        qty.is_some(),
        &format!("{at}/qty"),
        &format!("qty must be an integer between 1 and {max}"),
    );
    let name = match map.get("displayName") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if (1..=MAX_NAME_CHARS).contains(&s.chars().count()) => {
            Some(s.clone())
        }
        Some(_) => {
            let detail = format!("displayName must be 1 to {MAX_NAME_CHARS} characters");
            f.check(false, &format!("{at}/displayName"), &detail);
            None
        }
    };
    Some((
        NewLine {
            product_id: product?,
            qty: qty?,
        },
        name,
    ))
}

fn parse_items(
    body: &Map<String, Value>,
    max_qty: i64,
    f: &mut Fields,
) -> (Vec<NewLine>, Vec<String>) {
    let (mut lines, mut names) = (Vec::new(), Vec::new());
    match body.get("items") {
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
                if let Some((line, name)) = parse_item(item, &format!("/items/{i}"), max_qty, f) {
                    lines.push(line);
                    names.extend(name);
                }
            }
        }
        _ => {
            f.check(false, "/items", "items is required and must be an array");
        }
    }
    (lines, names)
}

fn json_object(auth: &AgentAuth) -> Result<Map<String, Value>, ApiError> {
    match auth.call.json::<Value>()? {
        Value::Object(map) => Ok(map),
        _ => Err(ApiError::bad_request(
            "VALIDATION_ERROR",
            "request body must be a JSON object",
        )),
    }
}

/// `notes`: trimmed text (TS `z.string().trim()`), `None` when absent, `null` or blank.
fn parse_notes(map: &Map<String, Value>, max: usize, f: &mut Fields) -> Option<String> {
    match map.get("notes") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            let t = s.trim();
            f.check(
                t.chars().count() <= max,
                "/notes",
                &format!("notes must be at most {max} characters"),
            );
            f.check(
                !t.contains('\0'),
                "/notes",
                "notes must not contain NUL characters",
            );
            (!t.is_empty()).then(|| t.to_string())
        }
        Some(_) => {
            f.check(false, "/notes", "notes must be text");
            None
        }
    }
}

/// `CreateAgentOrderSchema` (`orders.schema.ts:107`): every violation is reported at its pointer.
pub(crate) fn parse_agent_order(map: &Map<String, Value>) -> Result<AgentOrder, ApiError> {
    let mut f = Fields::new();
    let customer = map
        .get("customerId")
        .and_then(Value::as_str)
        .and_then(parse_id);
    f.check(
        customer.is_some(),
        "/customerId",
        "customerId must be a UUID",
    );
    let notes = parse_notes(map, ORDER_MAX_NOTES, &mut f);
    let (items, display_names) = parse_items(map, i64::from(i32::MAX), &mut f);
    f.finish()?;
    Ok(AgentOrder {
        customer_id: customer
            .ok_or_else(|| ApiError::bad_request("VALIDATION_ERROR", "invalid"))?,
        notes,
        items,
        display_names,
        channel: map
            .get("channel")
            .and_then(Value::as_str)
            .filter(|channel| !channel.trim().is_empty())
            .map(str::to_string),
    })
}

/// `PreviewAgentOrderSchema` (`orders.schema.ts:129`): `notes` is validated and ignored.
pub(crate) fn parse_preview(map: &Map<String, Value>) -> Result<Vec<NewLine>, ApiError> {
    let mut f = Fields::new();
    parse_notes(map, PREVIEW_MAX_NOTES, &mut f);
    let (items, _) = parse_items(map, PREVIEW_MAX_QTY, &mut f);
    f.finish()?;
    Ok(items)
}

// ── Shared guards ──────────────────────────────────────────────────────────────────────────────

/// 403 `MODULE_NOT_LICENSED` unless the tenant holds `sellium-orders` (the licence list is read
/// in the route's own transaction, before anything is written).
async fn require_orders_module(tx: &mut vantegrate_core_store::TenantTx) -> Result<(), ApiError> {
    let modules = tx.tenant_modules().await.map_err(|e| internal(&e))?;
    require_module(&modules, SelliumOrders::KEY)
}

fn pointed(status: StatusCode, code: &'static str, pointer: &str, detail: String) -> ApiError {
    let mut err = ApiError::new(status, code, detail.clone());
    err.errors = vec![FieldError {
        pointer: pointer.into(),
        detail,
    }];
    err
}

// ── POST /from-agent ───────────────────────────────────────────────────────────────────────────

/// 201 with the T57 order DTO. Order of answers: gate 401, `X-Agent-Session-User` 400, licence
/// 403, body 400, agent user not an active user of the tenant 400 (TS inserted `ownerId` blindly
/// and failed on the foreign key with a 500), the user's `orders:create` 403 / field edit 403
/// `FIELD_PERMISSION`, customer 404 `CUSTOMER_NOT_FOUND`, product 404
/// `PRODUCT_NOT_FOUND` (from [`create_order`]).
async fn from_agent(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    auth: AgentAuth,
) -> Result<Response, ApiError> {
    // With a turn pass the company's setting says who acts, never the flow.
    let header_agent = match auth.turn {
        Some(_) => None,
        None => Some(auth.call.require_agent_user()?),
    };
    let mut tx = begin(&state, &tenant).await?;
    let conversation = match &auth.turn {
        Some(pass) => Some((lock_for_load(&mut tx, pass).await?, pass.turn_id)),
        None => None,
    };
    require_orders_module(&mut tx).await?;
    let input = parse_agent_order(&json_object(&auth)?)?;
    let principal = match (&conversation, header_agent) {
        (Some((conversation, turn)), _) => {
            let Some(principal) =
                chat_assistant::actor(&mut tx, &tenant, ORDER, ORDER_FIELDS).await?
            else {
                chat_assistant::hand_to_person(&mut tx, conversation, *turn).await?;
                tx.commit().await.map_err(|e| internal(&e))?;
                return Err(chat_assistant::cannot_order());
            };
            // Only for the customer resolved in this conversation: nothing is looked up.
            let own = tx
                .agent_customer(conversation.id)
                .await
                .map_err(|e| internal(&e))?;
            if own != Some(input.customer_id) {
                refused_write("OTHER_CUSTOMER");
                return Err(ApiError::forbidden(
                    "El pedido solo puede ser para el cliente de esta conversación.",
                ));
            }
            principal
        }
        (None, Some(agent)) => match agent_principal(&mut tx, &tenant, agent).await? {
            Some(principal) => principal,
            None => {
                return Err(pointed(
                    StatusCode::BAD_REQUEST,
                    "VALIDATION_ERROR",
                    "/headers/x-agent-session-user",
                    "X-Agent-Session-User is not an active user of this tenant".into(),
                ));
            }
        },
        (None, None) => return Err(ApiError::missing_agent_user()),
    };
    let agent = principal.user.id;
    let object = tx
        .find_object_by_api_name(ORDER)
        .await
        .map_err(|e| internal(&e))?
        .filter(|o| o.is_active)
        .ok_or_else(crate::custom_objects::object_not_found)?;
    // S8: the agent acts as its user: `orders:create` and edit on the fields it writes, asked
    // before anything of the body's customer or products is looked up.
    let mut written = vec!["customerId"];
    if input.notes.is_some() {
        written.push("notes");
    }
    require_create(&mut tx, &principal, &object, &written).await?;
    let customer_channel = customer(&mut tx, input.customer_id).await?;
    let mut data = Map::new();
    data.insert("customerId".into(), json!(input.customer_id.to_string()));
    if let Some(notes) = &input.notes {
        data.insert("notes".into(), json!(notes));
    }
    if !input.display_names.is_empty() {
        // TS logs them (`orders.routes.ts:58-66`); `order_items` has no column for them.
        tracing::info!(
            event = "orders.agent.draft_display_names",
            display_names = ?input.display_names,
            customer_id = %input.customer_id,
        );
    }
    // The conversation's channel when the call says it, else the one the client wrote from.
    let channel = input.channel.as_deref().or(customer_channel.as_deref());
    let row = create_order(&mut tx, &principal, &object, data, &input.items, channel).await?;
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
    let lines = tx
        .list_order_lines(row.id)
        .await
        .map_err(|e| internal(&e))?;
    let dto = assemble(row.dto(row.data()), &lines);
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(dto)).into_response())
}

/// The `Name` of a LIVE Customer record of the tenant and the chat channel it wrote from, if the
/// chat made it (catalog-style lookup, no record visibility: the agent acts for the tenant); 404
/// `CUSTOMER_NOT_FOUND` otherwise.
async fn customer(
    tx: &mut vantegrate_core_store::TenantTx,
    id: Uuid,
) -> Result<Option<String>, ApiError> {
    use vantegrate_core_store::records::Visibility;
    let object = tx
        .find_object_by_api_name("Customer")
        .await
        .map_err(|e| internal(&e))?;
    let found = match object {
        Some(o) => tx
            .find_record(o.id, id, Visibility::All, false, false)
            .await
            .map_err(|e| internal(&e))?,
        None => None,
    };
    let row = found.ok_or_else(|| {
        pointed(
            StatusCode::NOT_FOUND,
            "CUSTOMER_NOT_FOUND",
            "/customerId",
            format!("No se encontró el cliente: {id}"),
        )
    })?;
    let data = row.data();
    let text = |key: &str| data.get(key).and_then(Value::as_str).map(str::to_string);
    Ok(text("channel"))
}

// ── POST /preview ──────────────────────────────────────────────────────────────────────────────

/// What the preview reads of a Product record.
pub(crate) struct ProductInfo {
    pub name: String,
    pub status: String,
    pub currency: String,
    pub price_cents: i64,
    /// Stock row, or what the first use would seed (see `product_availability`).
    pub stock: i32,
}

/// `formatPriceDisplay` (`co-public-catalog.ts:66`, es-AR): `.` thousands, `,` decimals (only when
/// the amount has cents), `$` + ` ARS` for ARS, `US$` + ` USD` for USD, ` <CUR>` otherwise.
pub(crate) fn price_display(cents: i64, currency: &str) -> String {
    if cents < 0 {
        return String::new();
    }
    let (major, minor) = (cents / 100, cents % 100);
    let digits = major.to_string();
    let mut grouped = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            grouped.push('.');
        }
        grouped.push(c);
    }
    if minor != 0 {
        grouped.push_str(&format!(",{minor:02}"));
    }
    let symbol = match currency {
        "ARS" => "$",
        "USD" => "US$",
        _ => "",
    };
    let suffix = if currency.is_empty() {
        String::new()
    } else {
        format!(" {currency}")
    };
    format!("{symbol}{grouped}{suffix}")
}

/// `previewAgentOrderService` over already read products (`None` = not a product of the tenant).
/// Same order as TS: quantities collapsed per product (first appearance order), missing and
/// non-active products dropped with a warning, one currency (400 otherwise, default ARS), then
/// per-line totals and stock warnings. A product always has an availability here (there is no
/// "sin stock registrado" case: an absent stock row reads as the record's `stock`).
pub(crate) fn build_preview(
    lines: &[NewLine],
    products: &std::collections::HashMap<Uuid, ProductInfo>,
) -> Result<OrderPreviewDto, ApiError> {
    let mut order: Vec<Uuid> = Vec::new();
    let mut wanted: std::collections::HashMap<Uuid, i64> = std::collections::HashMap::new();
    for l in lines {
        if !wanted.contains_key(&l.product_id) {
            order.push(l.product_id);
        }
        *wanted.entry(l.product_id).or_insert(0) += i64::from(l.qty);
    }
    let mut warnings = Vec::new();
    let mut all_ok = true;
    let mut candidates = Vec::new();
    for id in &order {
        match products.get(id) {
            None => {
                warnings.push(format!("{id}: producto no encontrado"));
                all_ok = false;
            }
            Some(p) if p.status != "active" && p.status != "activo" => {
                warnings.push(format!("{}: producto no activo", p.name));
                all_ok = false;
            }
            Some(p) => candidates.push((*id, wanted[id], p)),
        }
    }
    let mut currencies: Vec<&str> = candidates.iter().map(|c| c.2.currency.as_str()).collect();
    currencies.sort_unstable();
    currencies.dedup();
    if currencies.len() > 1 {
        return Err(pointed(
            StatusCode::BAD_REQUEST,
            "VALIDATION_ERROR",
            "/items",
            format!(
                "Items must share a single currency (got {})",
                currencies.join(", ")
            ),
        ));
    }
    let currency = currencies.first().copied().unwrap_or("ARS").to_string();
    let mut items = Vec::new();
    let mut subtotal = 0i64;
    for (id, qty, p) in candidates {
        let stock_ok = i64::from(p.stock) >= qty;
        if !stock_ok {
            all_ok = false;
            warnings.push(format!(
                "{}: stock insuficiente (disponible {}, pedido {qty})",
                p.name, p.stock
            ));
        }
        let line_total = p.price_cents.saturating_mul(qty);
        subtotal = subtotal.saturating_add(line_total);
        items.push(OrderPreviewItemDto {
            product_id: id.to_string(),
            qty: i32::try_from(qty).unwrap_or(i32::MAX),
            name: p.name.clone(),
            price_cents: p.price_cents,
            price_display: price_display(p.price_cents, &currency),
            line_total_cents: line_total,
            line_total_display: price_display(line_total, &currency),
            stock_available: p.stock,
            stock_ok,
        });
    }
    Ok(OrderPreviewDto {
        subtotal_display: price_display(subtotal, &currency),
        currency,
        items,
        subtotal_cents: subtotal,
        all_items_ok: all_ok,
        warnings,
    })
}

fn text_of(data: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|k| data.get(*k).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// 200 with the preview; reads only (the transaction is dropped, never committed). Answers like
/// `from-agent` for the gate (401), licence (403) and body (400); no agent header needed (TS).
async fn preview(
    State(state): State<AppState>,
    Extension(tenant): Extension<TenantContext>,
    auth: AgentAuth,
) -> Result<Response, ApiError> {
    use vantegrate_core_store::records::Visibility;
    let mut tx = begin(&state, &tenant).await?;
    require_orders_module(&mut tx).await?;
    let lines = parse_preview(&json_object(&auth)?)?;
    let default_currency = tx.default_currency().await.map_err(|e| internal(&e))?;
    let object = tx
        .find_object_by_api_name("Product")
        .await
        .map_err(|e| internal(&e))?;
    let ids: Vec<Uuid> = lines.iter().map(|l| l.product_id).collect();
    let stock: std::collections::HashMap<Uuid, i32> = tx
        .product_availability(&ids)
        .await
        .map_err(|e| internal(&e))?
        .into_iter()
        .collect();
    let mut products = std::collections::HashMap::new();
    for id in ids {
        let Some(object) = &object else { break };
        if products.contains_key(&id) {
            continue;
        }
        let found = tx
            .find_record(object.id, id, Visibility::All, false, false)
            .await
            .map_err(|e| internal(&e))?;
        if let Some(row) = found {
            let data = row.data();
            let info = ProductInfo {
                name: text_of(&data, &["Name", "name"]).unwrap_or_else(|| id.to_string()),
                status: text_of(&data, &["status", "Status"]).unwrap_or_else(|| "activo".into()),
                currency: text_of(&data, &["currency", "Currency"])
                    .map(|c| c.to_uppercase())
                    .unwrap_or_else(|| default_currency.clone()),
                price_cents: price_cents(&data),
                stock: stock.get(&id).copied().unwrap_or(0),
            };
            products.insert(id, info);
        }
    }
    let dto = build_preview(&lines, &products)?;
    Ok((StatusCode::OK, Json(dto)).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn product(name: &str, price: i64, stock: i32) -> ProductInfo {
        ProductInfo {
            name: name.into(),
            status: "activo".into(),
            currency: "ARS".into(),
            price_cents: price,
            stock,
        }
    }

    #[test]
    fn prices_are_formatted_like_the_ts_es_ar_helper() {
        assert_eq!(price_display(45000, "ARS"), "$450 ARS");
        assert_eq!(price_display(45050, "ARS"), "$450,50 ARS");
        assert_eq!(price_display(123456789, "ARS"), "$1.234.567,89 ARS");
        assert_eq!(price_display(3200000, "USD"), "US$32.000 USD");
        assert_eq!(price_display(500, "EUR"), "5 EUR");
        assert_eq!(price_display(0, "ARS"), "$0 ARS");
        assert_eq!(price_display(-1, "ARS"), "");
    }

    #[test]
    fn items_coerce_numeric_strings_and_refuse_fractions_zero_and_over_the_cap() {
        let id = Uuid::now_v7().to_string();
        let body = |qty: Value| json!({ "items": [{ "productId": id, "qty": qty }] });
        let ok = |v: Value| parse_preview(v.as_object().unwrap()).is_ok();
        assert!(ok(body(json!(3))));
        assert!(ok(body(json!("3"))));
        assert!(ok(body(json!(999))));
        for bad in [json!(0), json!(1000), json!(1.5), json!("x"), json!(null)] {
            assert!(!ok(body(bad.clone())), "{bad}");
        }
        let create = |v: Value| parse_agent_order(v.as_object().unwrap());
        let cid = Uuid::now_v7().to_string();
        let one = create(json!({ "customerId": cid, "notes": "  hola ",
            "items": [{ "productId": id, "qty": 5000, "displayName": "Caja" }] }))
        .unwrap();
        assert_eq!(one.notes.as_deref(), Some("hola"));
        assert_eq!(one.display_names, ["Caja"]);
        assert_eq!(one.items[0].qty, 5000, "create has no 999 cap");
        assert!(create(json!({ "customerId": "x", "items": [] })).is_err());
    }

    #[test]
    fn the_preview_collapses_duplicates_flags_stock_and_missing_products() {
        let (a, b, gone) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
        let products = [(a, product("Alfa", 1050, 5)), (b, product("Beta", 200, 1))].into();
        let line = |product_id, qty| NewLine { product_id, qty };
        let lines = [line(a, 2), line(b, 3), line(a, 1), line(gone, 1)];
        let p = build_preview(&lines, &products).unwrap();
        assert_eq!(p.currency, "ARS");
        assert_eq!(p.items.len(), 2);
        assert_eq!((p.items[0].qty, p.items[0].line_total_cents), (3, 3150));
        assert!(p.items[0].stock_ok && !p.items[1].stock_ok);
        assert_eq!(p.subtotal_cents, 3150 + 600);
        assert!(!p.all_items_ok);
        assert_eq!(
            p.warnings,
            [
                format!("{gone}: producto no encontrado"),
                "Beta: stock insuficiente (disponible 1, pedido 3)".to_string(),
            ]
        );
    }
}
