//! `GET /api/v1/objects/{apiName}/records/export` (sellium-excel S1): every record the list shows
//! with its filters, search, order and columns, as `.xlsx` or CSV. The rows come from the list's
//! own query (`record_list::select`), so filters, sharing and field permissions are the list's.
//! Takes `tool.sellium-export:execute` and `read` on the object.

use std::collections::{HashMap, HashSet};

use axum::extract::{Path, RawQuery, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, NaiveDate, Utc};
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_metadata::field_types::FieldKind;
use vantegrate_core_metadata::list::query_pairs;
use vantegrate_core_metadata::records::payload_key;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::ObjectRow;
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_types::custom_objects::{FieldDefinition, RecordDto};
use vantegrate_core_types::grants::{Action, ResourceType, TOOL_SELLIUM_EXPORT};

use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_fields::field_list;
use crate::custom_objects::load_by_api_name;
use crate::error::ApiError;
use crate::order_columns::{CREATED_AT, LINE_COUNT, PRODUCT_QTY, TOTAL};
use crate::permission_sets::internal;
use crate::record_list::{Take, select};
use crate::records::{ALWAYS_READABLE, field_allowed, may_read};
use crate::spreadsheet::{self, Cell, FileFormat};

/// Most records one file holds; more is refused before anything is built.
const MAX_RECORDS: i64 = 50_000;

/// The objects of Sellium that are exported, with the name of their files.
const OBJECTS: [(&str, &str); 3] = [
    ("Product", "productos"),
    ("Customer", "clientes"),
    ("Order", "pedidos"),
];

/// List parameters that say which page is read: the export reads all of them.
const PAGING: [&str; 7] = [
    "cursor", "limit", "page", "pageSize", "legacy", "total", "fields",
];

fn bad(code: &'static str, detail: &str) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, code, detail)
}

/// One column of the file.
struct Column {
    key: String,
    header: String,
    field: Option<FieldDefinition>,
}

pub(crate) async fn export(
    State(state): State<AppState>,
    principal: Principal,
    Path(api_name): Path<String>,
    RawQuery(raw): RawQuery,
) -> Result<Response, ApiError> {
    if principal
        .require(ResourceType::Tool, TOOL_SELLIUM_EXPORT, Action::Execute)
        .is_err()
    {
        return Err(ApiError::forbidden(
            "No tenés permiso para exportar. Pedile a quien administra los permisos «Exportar \
             registros de Sellium».",
        ));
    }
    let Some((_, file_name)) = OBJECTS.iter().find(|(name, _)| *name == api_name) else {
        return Err(bad(
            "EXPORT_UNSUPPORTED",
            "Solo se exportan productos, clientes y pedidos.",
        ));
    };
    let mut format = None;
    let mut wanted = None;
    let mut pairs = Vec::new();
    for (key, value) in query_pairs(raw.as_deref().unwrap_or(""))
        .map_err(|e| bad(e.code, "La búsqueda de la dirección no se entiende."))?
    {
        match key.as_str() {
            "format" => format = Some(value),
            "columns" => wanted = Some(value),
            "deleted" => {
                return Err(bad("INVALID_QUERY", "La papelera no se exporta."));
            }
            _ if PAGING.contains(&key.as_str()) => {}
            _ => pairs.push((key, value)),
        }
    }
    let Some(format) = FileFormat::parse(format.as_deref().unwrap_or("xlsx")) else {
        return Err(bad(
            "INVALID_FORMAT",
            "El formato tiene que ser xlsx o csv.",
        ));
    };

    let selected = select(
        &state,
        &principal,
        &api_name,
        &pairs,
        Take::All { cap: MAX_RECORDS },
    )
    .await?;
    let (mut tx, object, rows) = (selected.tx, selected.object, selected.rows);
    if rows.len() as i64 > MAX_RECORDS {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "EXPORT_TOO_LARGE",
            "Son más de 50.000 registros y no entran en un solo archivo. Filtrá la lista y \
             exportá por partes. No se generó ningún archivo.",
        ));
    }
    let zone = tx.timezone().await.map_err(|e| internal(&e))?;
    let mut columns = columns(&mut tx, &principal, &object, wanted.as_deref()).await?;
    let names = lookup_names(&mut tx, &principal, &columns, &rows).await?;
    let default_currency = tx.default_currency().await.map_err(|e| internal(&e))?;
    let today = tx.today(&zone).await.map_err(|e| internal(&e))?;
    let days = if columns.iter().any(|c| c.key == CREATED_AT) {
        let ids: Vec<Uuid> = rows.iter().filter_map(|r| r.id.parse().ok()).collect();
        tx.record_days(&ids, &zone)
            .await
            .map_err(|e| internal(&e))?
            .into_iter()
            .map(|(id, day)| (id.to_string(), day))
            .collect::<HashMap<_, _>>()
    } else {
        HashMap::new()
    };
    // The connection goes back before the file is built.
    drop(tx);

    // A currency the person does not read is not known to them: nothing is said of it. That of
    // an order is its lines', which whoever reads the order reads.
    let reads_currency = crate::orders::is_order(&object)
        || field_allowed(&principal.capabilities, &object, "currency", Action::Read);
    let default_currency = reads_currency.then_some(default_currency);
    // A CSV cannot say the currency of a number: it goes in a column of its own.
    let has_money = columns.iter().any(is_money);
    let add_currency = format == FileFormat::Csv
        && reads_currency
        && has_money
        && !columns.iter().any(|c| c.key == "currency");
    if add_currency {
        columns.push(Column {
            key: "currency".into(),
            header: "Moneda".into(),
            field: None,
        });
    }
    let title = (*file_name).to_string();
    let is_order = crate::orders::is_order(&object);
    let file = tokio::task::spawn_blocking(move || {
        let headers: Vec<String> = columns.iter().map(|c| c.header.clone()).collect();
        let table: Vec<Vec<Cell>> = rows
            .iter()
            .map(|row| {
                columns
                    .iter()
                    .map(|c| cell(c, row, is_order, &names, &days, default_currency.as_deref()))
                    .collect()
            })
            .collect();
        spreadsheet::build(format, &title, &headers, &table)
    })
    .await
    .map_err(|e| ApiError::internal(&e))?
    .map_err(|e| ApiError::internal(&e))?;
    let disposition = format!(
        "attachment; filename=\"{file_name}-{today}.{}\"",
        file.extension
    );
    Ok((
        [
            (header::CONTENT_TYPE, file.content_type.to_string()),
            (header::CONTENT_DISPOSITION, disposition),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        file.bytes,
    )
        .into_response())
}

/// The columns asked for, in that order, or every field the person reads. A column the person
/// cannot read is as unknown as one that does not exist.
async fn columns(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    wanted: Option<&str>,
) -> Result<Vec<Column>, ApiError> {
    let mut fields = field_list(tx, object, true).await?;
    crate::objects::describe(tx, principal, object, &mut fields).await?;
    fields.items.sort_by_key(|f| f.display_order);
    let is_order = crate::orders::is_order(object);
    let counted: &[(&str, &str)] = if is_order {
        &[
            (crate::orders::ORDER_NUMBER, "Pedido"),
            (CREATED_AT, "Fecha"),
            (LINE_COUNT, "Líneas"),
            (TOTAL, "Total"),
            (PRODUCT_QTY, "Unidades"),
        ]
    } else {
        &[]
    };
    let keys: Vec<String> = match wanted {
        Some(list) => list
            .split(',')
            .map(str::trim)
            .filter(|k| !k.is_empty())
            .map(str::to_string)
            .collect(),
        None => {
            let mut keys: Vec<String> = vec![ALWAYS_READABLE.into()];
            keys.extend(
                fields
                    .items
                    .iter()
                    .map(|f| payload_key(&f.api_name))
                    .filter(|k| !["Name", "imageKeys", "slug"].contains(k))
                    .map(str::to_string),
            );
            if is_order {
                keys.extend([CREATED_AT.to_string(), TOTAL.to_string()]);
            }
            keys
        }
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for key in keys {
        if !seen.insert(key.clone()) {
            continue;
        }
        let field = fields
            .items
            .iter()
            .find(|f| payload_key(&f.api_name) == key)
            .cloned();
        let header = match (&field, counted.iter().find(|(k, _)| *k == key)) {
            _ if is_order && key == ALWAYS_READABLE => "Pedido".into(),
            (Some(f), _) => f.label.clone(),
            (None, Some((_, label))) => (*label).to_string(),
            (None, None) => {
                let mut err = ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "INVALID_FIELD",
                    format!("La columna «{key}» no existe."),
                );
                err.errors = vec![vantegrate_core_types::FieldError {
                    pointer: "/columns".into(),
                    detail: format!("Unknown field: {key}"),
                }];
                return Err(err);
            }
        };
        out.push(Column { key, header, field });
    }
    if out.is_empty() {
        return Err(bad("INVALID_QUERY", "Elegí al menos una columna."));
    }
    Ok(out)
}

/// The names of the records the lookup columns point at, among those the person reads.
async fn lookup_names(
    tx: &mut TenantTx,
    principal: &Principal,
    columns: &[Column],
    rows: &[RecordDto],
) -> Result<HashMap<String, String>, ApiError> {
    let mut names = HashMap::new();
    for column in columns {
        let Some(target) = column
            .field
            .as_ref()
            .filter(|f| f.kind == "lookup")
            .and_then(|f| f.config.get("objectApiName").and_then(Value::as_str))
        else {
            continue;
        };
        let target = load_by_api_name(tx, target).await?;
        if !target.is_active || !may_read(principal, &target) {
            continue;
        }
        let ids: Vec<Uuid> = rows
            .iter()
            .filter_map(|r| r.data.get(&column.key)?.as_str()?.parse().ok())
            .collect::<HashSet<Uuid>>()
            .into_iter()
            .collect();
        let visibility = record_visibility_predicate(
            principal.user.id,
            &principal.capabilities,
            &target,
            AccessMode::Read,
        );
        let found = tx
            .record_names(target.id, &ids, visibility)
            .await
            .map_err(|e| internal(&e))?;
        names.extend(found.into_iter().map(|(id, name)| (id.to_string(), name)));
    }
    Ok(names)
}

/// The platform's money: its two product fields, and the total counted for an order. A field a
/// company made with one of those names is a number of its own.
fn is_money(column: &Column) -> bool {
    match &column.field {
        Some(field) => {
            field.is_standard && (column.key == "priceCents" || column.key == "costCents")
        }
        None => column.key == TOTAL,
    }
}

fn money_text(totals: &Value) -> String {
    totals
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| {
            let cents = t.get("totalCents")?.as_i64()?;
            let currency = t.get("currency")?.as_str()?;
            let amount = spreadsheet::decimal_of_cents(cents).replace('.', ",");
            Some(format!("{currency} {amount}"))
        })
        .collect::<Vec<_>>()
        .join(" + ")
}

/// The label of a picklist value: the option's own, else the value with a capital.
pub(crate) fn option_label(config: &Value, value: &str) -> String {
    let labelled = config
        .get("options")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|o| o.get("value").and_then(Value::as_str) == Some(value))
        .and_then(|o| o.get("label")?.as_str());
    match labelled {
        Some(label) => label.to_string(),
        None => {
            let mut chars = value.chars();
            chars.next().map_or_else(String::new, |first| {
                first.to_uppercase().chain(chars).collect()
            })
        }
    }
}

fn text_of(data: &Map<String, Value>, key: &str) -> Cell {
    match data.get(key).and_then(Value::as_str) {
        Some(s) if !s.is_empty() => Cell::Text(s.to_string()),
        _ => Cell::Empty,
    }
}

fn day_of(raw: &str) -> Cell {
    NaiveDate::parse_from_str(raw, "%Y-%m-%d")
        .ok()
        .or_else(|| {
            DateTime::parse_from_rfc3339(raw)
                .ok()
                .map(|at| at.with_timezone(&Utc).date_naive())
        })
        .map_or_else(|| Cell::Text(raw.to_string()), Cell::Date)
}

fn cell(
    column: &Column,
    row: &RecordDto,
    is_order: bool,
    names: &HashMap<String, String>,
    days: &HashMap<String, String>,
    default_currency: Option<&str>,
) -> Cell {
    let Value::Object(data) = &row.data else {
        return Cell::Empty;
    };
    let key = column.key.as_str();
    let currency = || {
        data.get("currency")
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    match key {
        ALWAYS_READABLE | crate::orders::ORDER_NUMBER if is_order => {
            match data
                .get(crate::orders::ORDER_NUMBER)
                .and_then(Value::as_str)
            {
                Some(number) => Cell::Text(number.to_string()),
                None => text_of(data, ALWAYS_READABLE),
            }
        }
        CREATED_AT => days.get(&row.id).map_or(Cell::Empty, |d| day_of(d)),
        TOTAL if is_order && column.field.is_none() => {
            match data.get("totalCents").and_then(Value::as_i64) {
                Some(cents) => Cell::Money {
                    cents,
                    currency: currency(),
                },
                // An order that mixes currencies has one total per currency.
                None => match data.get("totals").map(money_text) {
                    Some(text) if !text.is_empty() => Cell::Text(text),
                    _ => Cell::Empty,
                },
            }
        }
        // The currency of an order is its lines', never the tenant's.
        "currency" if is_order => text_of(data, "currency"),
        "currency" if column.field.as_ref().is_none_or(|f| f.is_standard) => currency()
            .or_else(|| default_currency.map(str::to_string))
            .map_or(Cell::Empty, Cell::Text),
        _ => {
            let Some(value) = data.get(key).filter(|v| !v.is_null()) else {
                return Cell::Empty;
            };
            let kind = column
                .field
                .as_ref()
                .and_then(|f| FieldKind::parse(&f.kind));
            match (kind, value) {
                (_, Value::Number(n)) if is_money(column) => Cell::Money {
                    cents: n
                        .as_i64()
                        .unwrap_or_else(|| n.as_f64().unwrap_or_default().round() as i64),
                    currency: currency().or_else(|| default_currency.map(str::to_string)),
                },
                (_, Value::Number(n)) => Cell::Number(n.to_string()),
                (_, Value::Bool(b)) => Cell::Text(if *b { "Sí" } else { "No" }.into()),
                (Some(FieldKind::Date), Value::String(s)) => day_of(s),
                (Some(FieldKind::Lookup), Value::String(s)) => {
                    names.get(s).map_or(Cell::Empty, |n| Cell::Text(n.clone()))
                }
                (Some(FieldKind::Picklist), Value::String(s)) if key != "currency" => {
                    let config = column.field.as_ref().map(|f| &f.config);
                    Cell::Text(option_label(config.unwrap_or(&Value::Null), s))
                }
                (_, Value::String(s)) => Cell::Text(s.clone()),
                (_, other) => Cell::Text(other.to_string()),
            }
        }
    }
}
