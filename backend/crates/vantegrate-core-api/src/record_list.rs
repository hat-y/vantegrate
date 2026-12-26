//! `GET /api/v1/objects/:apiName/records` (T10c, TS route 16): the list/query engine. Needs the
//! `read` capability of the object; EVERY row passes the record visibility predicate (S24), so
//! lists, totals and cursor pages only ever count and return what the caller may read. The query
//! rules (parameters, filters, `filterLogic`, sort, cursor) are pure code in
//! `vantegrate_core_metadata::list`; the SQL is built, with everything bound, by
//! `vantegrate_core_store::list_records`.
//!
//! Two envelopes, as TS: the default cursor page `{items, nextCursor, pageSize[, total]}` (keyset
//! on the sort keys plus `id`) and `?legacy=offset` `{items, total, page, pageSize}`.

use axum::Json;
use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_metadata::field_types::FieldKind;
use vantegrate_core_metadata::list::cursor::{self, SortField, SortSpec, SortTarget};
use vantegrate_core_metadata::list::filters::coerce;
use vantegrate_core_metadata::list::logic;
use vantegrate_core_metadata::list::{ListError, ListParams, query_pairs};
use vantegrate_core_metadata::records::{self, RecordField};
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::ObjectRow;
use vantegrate_core_store::list_records::{
    self, Counted, Leaf, ListQuery, Measure, Paging, Search, SortOrder,
};
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::grants::Action;

use crate::app::AppState;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::order_columns::{self, CREATED_AT, LINE_COUNT, PRODUCT_QTY, TOTAL};
use crate::permission_sets::internal;
use crate::records::ALWAYS_READABLE;
use crate::records::{may_read, open, readable_fields, shape};
use vantegrate_core_types::custom_objects::RecordDto;

/// The counted column `name` of an order, when it adds up its lines.
fn measure_of(name: &str, product: Option<Uuid>) -> Option<Measure> {
    match name {
        LINE_COUNT => Some(Measure::Count),
        TOTAL => Some(Measure::Total),
        PRODUCT_QTY => product.map(Measure::Quantity),
        _ => None,
    }
}

fn list_error(e: ListError) -> ApiError {
    let status = if e.unprocessable {
        StatusCode::UNPROCESSABLE_ENTITY
    } else {
        StatusCode::BAD_REQUEST
    };
    let mut err = ApiError::new(status, e.code, e.message.clone());
    if let Some(param) = e.param {
        err.errors = vec![FieldError {
            pointer: format!("/{param}"),
            detail: e.message,
        }];
    }
    err
}

fn sort_fields(fields: &[RecordField]) -> Vec<SortField> {
    fields
        .iter()
        .map(|f| SortField {
            name: f.key().to_string(),
            kind: f.kind,
        })
        .collect()
}

/// What the picklists and lookups of the sort are ordered by. A lookup orders by the name the
/// caller is shown: of a LIVE record it can read, of an active object it can read (the rule of a
/// lookup write). Anything else has no name here, so it orders as an empty value and the order
/// never tells what it is called.
async fn sort_orders(
    tx: &mut TenantTx,
    principal: &Principal,
    fields: &[RecordField],
    sort: &[SortSpec],
) -> Result<Vec<SortOrder>, ApiError> {
    let mut orders = Vec::new();
    for spec in sort {
        let SortTarget::Field { name, kind } = &spec.target else {
            continue;
        };
        let Some(field) = fields.iter().find(|f| f.key() == name) else {
            continue;
        };
        match kind {
            FieldKind::Picklist => orders.push(SortOrder::Options {
                field: name.clone(),
                values: option_values(&field.config),
            }),
            FieldKind::Lookup => {
                let Some(api_name) = field.config.get("objectApiName").and_then(Value::as_str)
                else {
                    continue;
                };
                let target = tx
                    .find_object_by_api_name(api_name)
                    .await
                    .map_err(|e| internal(&e))?;
                let Some(target) = target.filter(|t| t.is_active && may_read(principal, t)) else {
                    continue;
                };
                orders.push(SortOrder::Names {
                    field: name.clone(),
                    object_id: target.id,
                    visibility: record_visibility_predicate(
                        principal.user.id,
                        &principal.capabilities,
                        &target,
                        AccessMode::Read,
                    ),
                    order_numbers: crate::orders::is_order(&target),
                });
            }
            _ => {}
        }
    }
    Ok(orders)
}

/// The values of a picklist config (`string` or `{value, label?}` entries), in their order.
fn option_values(config: &Value) -> Vec<String> {
    config
        .get("options")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|o| o.as_str().or_else(|| o.get("value")?.as_str()))
        .map(str::to_string)
        .collect()
}

/// What a list query returns before it takes a wire form: shared by the list and the export, so
/// filters, sharing and field permissions cannot differ between the two.
pub(crate) struct Selected {
    pub tx: TenantTx,
    pub object: ObjectRow,
    pub rows: Vec<RecordDto>,
    pub total: Option<i64>,
    pub next: Option<Vec<Option<String>>>,
    pub sort: Vec<SortSpec>,
    pub params: ListParams,
}

/// How much of the matching records [`select`] reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Take {
    /// The page the query asks for.
    Page,
    /// Every matching record up to `cap` (one more is read, so the caller knows it was passed).
    All { cap: i64 },
}

/// 200 with the page, only readable fields. Order of failures (TS): query schema 400, unknown object 404, capability
/// 403, sort key 400, `fields` 422, filters and `filterLogic` 422, `cursor` + `legacy` 400,
/// cursor 400.
pub(crate) async fn list(
    State(state): State<AppState>,
    principal: Principal,
    Path(api_name): Path<String>,
    RawQuery(raw): RawQuery,
) -> Result<Json<Value>, ApiError> {
    let pairs = query_pairs(raw.as_deref().unwrap_or("")).map_err(list_error)?;
    let selected = select(&state, &principal, &api_name, &pairs, Take::Page).await?;
    let Selected {
        rows,
        total,
        next,
        sort,
        params,
        ..
    } = selected;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|dto| {
            // Never a silent `null` item: a row that cannot be serialized fails the request (T25).
            serde_json::to_value(dto).map_err(|e| ApiError::internal(&e))
        })
        .collect::<Result<_, _>>()?;
    if params.legacy {
        return Ok(Json(json!({
            "items": items,
            "total": total.unwrap_or(0),
            "page": params.page,
            "pageSize": params.page_size,
        })));
    }
    let next = next.as_deref().map(|values| cursor::encode(&sort, values));
    let mut body = json!({ "items": items, "nextCursor": next, "pageSize": params.limit });
    if let Some(total) = total {
        body["total"] = json!(total);
    }
    Ok(Json(body))
}

pub(crate) async fn select(
    state: &AppState,
    principal: &Principal,
    api_name: &str,
    pairs: &[(String, String)],
    take: Take,
) -> Result<Selected, ApiError> {
    let mut params = ListParams::parse(pairs).map_err(list_error)?;
    // Recycle Bin (`deleted=true`): the rules of the restore route (needs `delete`, the WRITE
    // visibility), always the offset envelope ordered by deletion time.
    let bin = params.deleted;
    let action = if bin { Action::Delete } else { Action::Read };
    let (mut tx, object) = open(state, principal, api_name, action).await?;
    if bin {
        if params.cursor.is_some() {
            return Err(list_error(ListError::bad(
                "INVALID_QUERY",
                "The Recycle Bin uses offset paging, not 'cursor'",
            )));
        }
        params.legacy = true;
    }
    let fields = tx
        .record_fields(object.id)
        .await
        .map_err(|e| internal(&e))?;
    // FLS (S28): a field the caller cannot read is unknown to every part of the query (sort,
    // `fields`, filters, `q`), so it answers with the unknown-field codes and never leaks.
    let fields = readable_fields(principal, &object, fields);
    let mut sortable = sort_fields(&fields);
    let product_id = match params.product_id.as_deref() {
        None => None,
        Some(raw) if crate::orders::is_order(&object) => {
            Some(Uuid::parse_str(raw).map_err(|_| {
                list_error(ListError::param(
                    "VALIDATION_ERROR",
                    "productId",
                    "productId must be a UUID",
                ))
            })?)
        }
        Some(_) => {
            return Err(list_error(ListError::param(
                "VALIDATION_ERROR",
                "productId",
                "productId is only supported on the Order object",
            )));
        }
    };

    if params.low_stock && !(object.is_system && object.api_name == "Product") {
        return Err(list_error(ListError::param(
            "VALIDATION_ERROR",
            "lowStock",
            "lowStock is only supported on the Product object",
        )));
    }

    // What the lines of an order add up to, unless a field of the tenant has that name.
    let mut measures = Vec::new();
    if crate::orders::is_order(&object) {
        let columns = [LINE_COUNT, TOTAL, PRODUCT_QTY];
        for name in columns {
            let measure = measure_of(name, product_id);
            let Some(measure) = measure.filter(|_| !sortable.iter().any(|f| f.name == name)) else {
                continue;
            };
            sortable.push(SortField {
                name: name.to_string(),
                kind: FieldKind::Number,
            });
            measures.push(SortOrder::Lines {
                field: name.to_string(),
                measure,
            });
        }
    }

    let sort: Vec<SortSpec> = cursor::resolve_sort(&params.sort, &sortable).map_err(list_error)?;
    let projection = records::projection(&fields, params.fields.as_deref())
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, e.code, e.message))?;

    let is_order = crate::orders::is_order(&object);
    // The days of the tenant: of the filter by date and of the date each order says.
    let zone = if is_order {
        Some(tx.timezone().await.map_err(|e| internal(&e))?)
    } else {
        None
    };
    let mut leaves = Vec::new();
    for f in &params.filters {
        // A field of the tenant goes before a counted column with its name.
        let leaf = if let Some(field) = fields.iter().find(|d| d.key() == f.field) {
            Leaf {
                field: field.key().to_string(),
                kind: field.kind,
                op: f.op,
                value: coerce(field.kind, f.op, &f.raw).map_err(list_error)?,
                // An order is named by its number, which its stored name need not hold.
                counted: (is_order && field.key() == ALWAYS_READABLE)
                    .then_some(Counted::ShownNumber),
            }
        } else {
            let found = zone.as_ref().and_then(|zone| {
                let kind = order_columns::kind_of(&f.field)?;
                let counted = if f.field == CREATED_AT {
                    Counted::Day(zone.clone())
                } else {
                    Counted::Lines(measure_of(&f.field, product_id)?)
                };
                Some((kind, counted))
            });
            let Some((kind, counted)) = found else {
                return Err(list_error(ListError::unprocessable(
                    "INVALID_FILTER_KEY",
                    format!("Unknown filter key: {}", f.field),
                )));
            };
            Leaf {
                field: f.field.clone(),
                kind,
                op: f.op,
                value: order_columns::value(&f.field, kind, f.op, &f.raw).map_err(list_error)?,
                counted: Some(counted),
            }
        };
        leaves.push(leaf);
    }
    let tree = logic::tree(params.filter_logic.as_deref(), leaves.len()).map_err(list_error)?;

    if params.cursor.is_some() && params.legacy {
        return Err(list_error(ListError::bad(
            "INVALID_QUERY",
            "Provide either 'cursor' or 'legacy=offset', not both",
        )));
    }
    let after = match params.cursor.as_deref() {
        None => None,
        Some(raw) => {
            let decoded = cursor::decode(raw).map_err(list_error)?;
            if decoded.outdated(&sort) {
                return Err(list_error(ListError::bad(
                    "INVALID_CURSOR",
                    "cursor is malformed",
                )));
            }
            if !decoded.matches(&sort) {
                return Err(list_error(ListError::bad(
                    "INVALID_QUERY",
                    "cursor sort does not match the request sort",
                )));
            }
            Some(decoded.values)
        }
    };

    // TS: the legacy envelope ignores `q`.
    let mut text_fields: Vec<String> = fields
        .iter()
        .filter(|f| f.kind == FieldKind::Text)
        .map(|f| f.key().to_string())
        .collect();
    // An order is found by its number, which whoever reaches it reads.
    if crate::orders::is_order(&object) {
        text_fields.push(crate::orders::ORDER_NUMBER.to_string());
    }
    let search = params
        .q
        .as_deref()
        .filter(|_| !params.legacy || bin || take != Take::Page)
        .map(|text| Search {
            text,
            fields: &text_fields,
        });
    let paging = if let Take::All { cap } = take {
        Paging::Offset {
            limit: cap + 1,
            offset: 0,
        }
    } else if params.legacy {
        Paging::Offset {
            limit: params.page_size,
            offset: (params.page - 1) * params.page_size,
        }
    } else {
        Paging::Cursor {
            limit: params.limit,
        }
    };
    let mut orders = sort_orders(&mut tx, principal, &fields, &sort).await?;
    orders.extend(measures);
    if crate::orders::is_order(&object) {
        orders.push(SortOrder::Number {
            field: ALWAYS_READABLE.to_string(),
        });
    }
    let visibility = record_visibility_predicate(
        principal.user.id,
        &principal.capabilities,
        &object,
        if bin {
            AccessMode::Write
        } else {
            AccessMode::Read
        },
    );
    let built = list_records::build(&ListQuery {
        object_id: object.id,
        visibility,
        leaves: &leaves,
        tree: &tree,
        search,
        sort: &sort,
        orders: &orders,
        after: after.as_deref(),
        paging,
        total: params.total,
        product_id,
        low_stock: params.low_stock,
        deleted: bin,
    })
    .map_err(list_error)?;
    let page = tx.list_records(&built).await.map_err(|e| {
        if e.is_data_exception() {
            list_error(ListError::unprocessable(
                "INVALID_FILTER_VALUE",
                "a filter value was rejected by the database",
            ))
        } else {
            internal(&e)
        }
    })?;

    let mut rows: Vec<RecordDto> = page
        .rows
        .iter()
        .map(|row| shape(principal, &object, row, projection.as_deref()))
        .collect();
    if take == Take::Page {
        crate::media::attach_pictures(&mut tx, principal, &object, &mut rows).await?;
    }
    if crate::orders::is_order(&object) {
        crate::orders::add_list_totals(&mut tx, &mut rows).await?;
        if let Some(zone) = &zone {
            crate::orders::add_created_days(&mut tx, &mut rows, zone).await?;
        }
        if let Some(product) = product_id {
            crate::orders::add_product_quantities(&mut tx, &mut rows, product).await?;
        }
    }
    Ok(Selected {
        tx,
        object,
        rows,
        total: page.total,
        next: page.next,
        sort,
        params,
    })
}
