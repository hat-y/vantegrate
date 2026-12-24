//! An order proposed with its products. The proposal runs the same create as the window and the
//! API (`records::create_order_in_tx`) in a transaction that is never committed, so the card shows
//! the prices, address and defaults that would be written and every refusal of that path comes out
//! before proposing. The confirmation runs it again and compares: when anything the person was
//! shown would be written differently, nothing is created and the answer says what changed.

use std::collections::BTreeMap;

use axum::extract::{Path, RawQuery, State};
use serde_json::{Map, Value, json};
use uuid::Uuid;
use vantegrate_core_metadata::records::payload_key;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::ObjectRow;
use vantegrate_core_store::orders::OrderLineProduct;
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_types::custom_objects::FieldDefinition;
use vantegrate_core_types::grants::Action;

use super::described;
use super::model_values::{self, money};
use super::tools::{DbTools, Failed, encode_query_component};
use super::write_tools::{CREATE_RECORD, Draft, MAX_SUMMARY_CHARS, card_value};
use crate::capability::Principal;
use crate::custom_objects::{load_by_api_name, object_not_found};
use crate::error::ApiError;
use crate::orders::{ORDER, ORDER_NUMBER, readable_name};
use crate::permission_sets::{begin, internal};
use crate::records::{ALWAYS_READABLE, create_order_in_tx, field_allowed};

pub(super) const STALE: &str = "AI_ACTION_STALE";
const CUSTOMER: &str = "Customer";
const PRODUCT: &str = "Product";
const CUSTOMER_FIELD: &str = "customerId";
/// Matches offered when a name fits several records.
const CHOICES: usize = 20;

pub(super) fn stale(what: &str) -> ApiError {
    ApiError::conflict(
        STALE,
        format!("{what} desde que armé la propuesta. No creé el pedido: pedímelo de nuevo."),
    )
}

/// The arguments of a create of an order with every client and product resolved to one record.
pub(super) struct OrderArgs {
    data: Map<String, Value>,
    items: Vec<(Uuid, i64)>,
}

impl DbTools {
    /// The record a person named, or its id: only one the person may read, never a guess.
    pub(super) async fn find_one(
        &self,
        api_name: &str,
        said: &str,
        one: &str,
        many: &str,
    ) -> Result<Uuid, Failed> {
        let (mut tx, object) =
            crate::records::open(&self.state, &self.principal, api_name, Action::Read).await?;
        let said = said.trim();
        let not_found = || Failed::new(&format!("No encontré el {one} «{said}»."));
        if let Ok(id) = Uuid::parse_str(said) {
            let visibility = record_visibility_predicate(
                self.principal.user.id,
                &self.principal.capabilities,
                &object,
                AccessMode::Read,
            );
            let found = tx
                .find_record(object.id, id, visibility, false, false)
                .await
                .map_err(|e| internal(&e))?;
            return found.map(|r| r.id).ok_or_else(not_found);
        }
        drop(tx);
        if !crate::vantios::catalog(&self.principal).contains(&"records.list") {
            return Err(Failed::new(
                "Para buscar por nombre falta «Consultar registros» de VantiOS (Conjuntos de permisos).",
            ));
        }
        let query = format!("limit={CHOICES}&q={}", encode_query_component(said));
        // The list of the screen: visibility and field security apply as there.
        let page = crate::record_list::list(
            State(self.state.clone()),
            self.principal.clone(),
            Path(api_name.to_string()),
            RawQuery(Some(query)),
        )
        .await?;
        let found: Vec<(Uuid, String, Option<String>)> = page
            .0
            .get("items")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|item| {
                let id = Uuid::parse_str(item.get("id")?.as_str()?).ok()?;
                let data = item.get("data")?;
                let text = |key: &str| data.get(key).and_then(Value::as_str).map(str::to_string);
                Some((id, text(ALWAYS_READABLE).unwrap_or_default(), text("sku")))
            })
            .collect();
        let same = |text: &str| text.to_lowercase() == said.to_lowercase();
        let exact: Vec<&(Uuid, String, Option<String>)> = found
            .iter()
            .filter(|(_, name, sku)| same(name) || sku.as_deref().is_some_and(same))
            .collect();
        match (exact.as_slice(), found.as_slice()) {
            ([one], _) => Ok(one.0),
            (_, [only]) => Ok(only.0),
            (_, []) => Err(not_found()),
            _ => {
                let choices: Vec<Value> = found
                    .iter()
                    .map(|(id, name, sku)| json!({"id": id, "nombre": name, "sku": sku}))
                    .collect();
                Err(Failed::with_data(
                    &format!(
                        "Hay varios {many} que coinciden con «{said}»: preguntale a la persona cuál es antes de proponer."
                    ),
                    Value::Array(choices).to_string(),
                ))
            }
        }
    }

    async fn order_args(&self, args: &Value) -> Result<OrderArgs, Failed> {
        let mut data = args
            .get("data")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let customer = data
            .get(CUSTOMER_FIELD)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let wanted = args.get("items").and_then(Value::as_array);
        let mut missing = Vec::new();
        if customer.is_none() {
            missing.push("Cliente");
        }
        if wanted.is_none_or(Vec::is_empty) {
            missing.push("los productos");
        }
        let (Some(customer), Some(wanted)) = (customer, wanted.filter(|w| !w.is_empty())) else {
            return Err(Failed::new(&format!(
                "No se puede proponer. Falta: {}.",
                missing.join(", ")
            )));
        };
        let customer = self
            .find_one(CUSTOMER, &customer, "cliente", "clientes")
            .await?;
        data.insert(CUSTOMER_FIELD.into(), json!(customer));
        let mut items = Vec::new();
        for line in wanted {
            let (product, qty) = self.named_line(line).await?;
            items.push((product, qty));
        }
        Ok(OrderArgs { data, items })
    }

    /// `{product, quantity}` of the model, resolved.
    pub(super) async fn named_line(&self, line: &Value) -> Result<(Uuid, i64), Failed> {
        let product = line
            .get("product")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| Failed::new("Cada renglón lleva `product` y `quantity`."))?;
        let qty = quantity_of(line)?;
        let product = self
            .find_one(PRODUCT, product, "producto", "productos")
            .await?;
        Ok((product, qty))
    }

    /// The proposal of a create of an order. Nothing stays written.
    pub(super) async fn draft_order_create(&self, args: &Value) -> Result<Draft, Failed> {
        let principal = &self.principal;
        let mut tx = begin(&self.state, &principal.tenant).await?;
        let object = load_order(&mut tx).await?;
        if let Some(missing) =
            described::missing_for(principal, &object, CREATE_RECORD, Action::Create)
        {
            return Err(Failed::new(&format!("No se puede proponer: {missing}")));
        }
        drop(tx);
        let OrderArgs { data, items } = self.order_args(args).await?;

        let mut tx = begin(&self.state, &principal.tenant).await?;
        let fields = described::fields_of(&mut tx, principal, &object).await?;
        let data = model_values::stored(&fields, &data).map_err(|m| Failed::new(&m))?;
        let items: Vec<Value> = items
            .into_iter()
            .map(|(product, qty)| json!({"productId": product, "qty": qty}))
            .collect();
        let items = Value::Array(items);
        let row = create_order_in_tx(&mut tx, principal, &object, &data, Some(&items), None)
            .await
            .map_err(|e| described::explain(principal, &object, &fields, Action::Create, e))?;
        let written = row.data();
        let lines = lines_of(&mut tx, principal, row.id).await?;
        let mut card = order_card(&mut tx, principal, &written, &lines).await?;
        card.extend(field_lines(&mut tx, principal, &fields, &data, &written).await?);
        let summary = card.join("\n");
        if summary.chars().count() > MAX_SUMMARY_CHARS {
            return Err(Failed::new(
                "Es un pedido demasiado largo para revisarlo acá: cargalo desde la pantalla de pedidos.",
            ));
        }
        let seen = json!({"lines": line_snapshot(&lines), "data": written_data(&data, &written)});
        // Never committed: the order, its number and its audit go away with this transaction.
        drop(tx);
        Ok(Draft {
            payload: json!({"object": ORDER, "data": data, "items": items, "seen": seen}),
            title: "Crear un pedido".into(),
            summary,
        })
    }
}

pub(super) fn quantity_of(line: &Value) -> Result<i64, Failed> {
    line.get("quantity")
        .and_then(Value::as_i64)
        .filter(|q| *q > 0 && i32::try_from(*q).is_ok())
        .ok_or_else(|| Failed::new("La cantidad tiene que ser un número entero mayor que cero."))
}

async fn load_order(tx: &mut TenantTx) -> Result<ObjectRow, ApiError> {
    let object = load_by_api_name(tx, ORDER).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    Ok(object)
}

/// The lines of an order with what of each product the person may know.
pub(super) struct Line {
    pub row: OrderLineProduct,
    pub name: String,
    price: bool,
    stock: bool,
}

pub(super) async fn lines_of(
    tx: &mut TenantTx,
    principal: &Principal,
    order: Uuid,
) -> Result<Vec<Line>, ApiError> {
    let products = crate::sellium_panel::readable(tx, principal, PRODUCT).await?;
    let found = tx
        .list_order_lines_with_products(order, products.as_ref().map(|(o, v)| (o.id, *v)))
        .await
        .map_err(|e| internal(&e))?;
    let may = |field: &str| {
        products
            .as_ref()
            .is_some_and(|(o, _)| field_allowed(&principal.capabilities, o, field, Action::Read))
    };
    let (sku, price, stock) = (may("sku"), may("priceCents"), may("stock"));
    Ok(found
        .into_iter()
        .map(|row| {
            let name = row.name.as_deref().filter(|_| row.visible);
            let mut name = model_values::one_line(name.unwrap_or("un producto"), 80);
            if let Some(code) = row
                .sku
                .as_deref()
                .filter(|s| sku && row.visible && !s.is_empty())
            {
                name = format!("{name} ({})", model_values::one_line(code, 30));
            }
            Line {
                row,
                name,
                price,
                stock,
            }
        })
        .collect())
}

/// `$ 1.250,50 c/u · $ 2.501,00`, when the person may read prices.
pub(super) fn priced(line: &Line, qty: i64) -> Option<(String, String)> {
    line.price.then(|| {
        let unit = line.row.line.unit_price_cents;
        let currency = Some(line.row.line.currency.as_str());
        (
            money(currency, unit),
            money(currency, unit.saturating_mul(qty)),
        )
    })
}

/// The total of the lines, one amount per currency; `None` without the read of prices.
pub(super) fn total(lines: &[Line]) -> Option<String> {
    if !lines.iter().all(|l| l.price) {
        return None;
    }
    let mut sums: BTreeMap<&str, i64> = BTreeMap::new();
    for l in lines {
        let line = &l.row.line;
        let cents = i64::from(line.qty).saturating_mul(line.unit_price_cents);
        let sum = sums.entry(line.currency.as_str()).or_insert(0);
        *sum = sum.saturating_add(cents);
    }
    let amounts: Vec<String> = sums.iter().map(|(c, v)| money(Some(c), *v)).collect();
    Some(amounts.join(" + "))
}

async fn order_card(
    tx: &mut TenantTx,
    principal: &Principal,
    written: &Map<String, Value>,
    lines: &[Line],
) -> Result<Vec<String>, ApiError> {
    let mut card = Vec::new();
    let customer = written
        .get(CUSTOMER_FIELD)
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok());
    if let Some(customer) = customer
        && let Some(name) = readable_name(tx, principal, CUSTOMER, customer).await?
    {
        card.push(format!("Cliente: {}", model_values::one_line(&name, 80)));
    }
    let mut asked: BTreeMap<Uuid, i64> = BTreeMap::new();
    for line in lines {
        let qty = i64::from(line.row.line.qty);
        *asked.entry(line.row.line.product_id).or_default() += qty;
        let amounts = priced(line, qty)
            .map(|(unit, sub)| format!(" · {unit} c/u · {sub}"))
            .unwrap_or_default();
        card.push(format!("{qty} × {}{amounts}", line.name));
    }
    for line in lines.iter().filter(|l| l.stock) {
        let Some(wanted) = asked.remove(&line.row.line.product_id) else {
            continue;
        };
        if wanted > i64::from(line.row.available) {
            card.push(format!(
                "Falta stock de {}: hay {} y se piden {wanted}.",
                line.name, line.row.available
            ));
        }
    }
    if let Some(total) = total(lines) {
        card.push(format!("Total: {total}"));
    }
    Ok(card)
}

/// The fields that will be written, in the words of the record, the ones the person may read.
async fn field_lines(
    tx: &mut TenantTx,
    principal: &Principal,
    fields: &[FieldDefinition],
    given: &Map<String, Value>,
    written: &Map<String, Value>,
) -> Result<Vec<String>, ApiError> {
    let mut out = Vec::new();
    for field in fields {
        let key = payload_key(&field.api_name);
        // The client heads the card; the state of a new order is always the same; its name is
        // its number unless somebody wrote one.
        let skipped = key == CUSTOMER_FIELD
            || key == "status"
            || (key == ALWAYS_READABLE && !given.contains_key(key));
        let Some(value) = written.get(key).filter(|_| !skipped) else {
            continue;
        };
        if let Some(said) = card_value(tx, principal, fields, field, value, "ARS").await? {
            out.push(format!("{}: {said}", field.label));
        }
    }
    Ok(out)
}

fn line_snapshot(lines: &[Line]) -> Value {
    lines
        .iter()
        .map(|l| {
            let line = &l.row.line;
            json!([
                line.product_id,
                line.qty,
                line.unit_price_cents,
                line.currency
            ])
        })
        .collect()
}

/// What a create writes besides the number it takes (and the name made of it).
fn written_data(given: &Map<String, Value>, written: &Map<String, Value>) -> Value {
    let mut data = written.clone();
    data.remove(ORDER_NUMBER);
    if !given.contains_key(ALWAYS_READABLE) {
        data.remove(ALWAYS_READABLE);
    }
    Value::Object(data)
}

/// The confirmed create, inside the confirming transaction. Returns the order.
pub(super) async fn create(
    tx: &mut TenantTx,
    principal: &Principal,
    payload: &Value,
    origin: &Value,
) -> Result<(ObjectRow, Uuid, String), ApiError> {
    let invalid = super::write_tools::invalid_payload;
    let data = payload
        .get("data")
        .and_then(Value::as_object)
        .ok_or_else(invalid)?;
    let seen = payload.get("seen").ok_or_else(invalid)?;
    let object = load_order(tx).await?;
    principal.require(
        vantegrate_core_types::grants::ResourceType::Object,
        &object.permission_resource,
        Action::Create,
    )?;
    let items = payload.get("items");
    let row = create_order_in_tx(tx, principal, &object, data, items, Some(origin))
        .await
        .map_err(|e| match e.code {
            "PRODUCT_NOT_FOUND" => stale("Uno de los productos dejó de estar disponible"),
            "LOOKUP_TARGET_MISSING" => {
                stale("El cliente u otro dato elegido dejó de estar disponible")
            }
            "ORDER_CURRENCY_MISMATCH" => stale("Cambió la moneda de un producto"),
            _ => e,
        })?;
    let written = row.data();
    let lines = lines_of(tx, principal, row.id).await?;
    let before = seen
        .get("lines")
        .and_then(Value::as_array)
        .ok_or_else(invalid)?;
    let now = line_snapshot(&lines);
    for (i, line) in lines.iter().enumerate() {
        if now.get(i) != before.get(i) {
            let name = if line.row.visible {
                line.name.as_str()
            } else {
                "un producto"
            };
            return Err(stale(&format!("Cambió el precio de {name}")));
        }
    }
    if before.len() != lines.len() || seen.get("data") != Some(&written_data(data, &written)) {
        return Err(stale("Cambiaron datos que se iban a escribir"));
    }
    let number = written
        .get(ORDER_NUMBER)
        .and_then(Value::as_str)
        .map_or_else(|| "sin número".to_string(), str::to_string);
    Ok((object, row.id, number))
}
