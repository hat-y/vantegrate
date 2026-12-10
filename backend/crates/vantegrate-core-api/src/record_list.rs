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
use vantegrate_core_metadata::list::cursor::{self, SortField, SortSpec};
use vantegrate_core_metadata::list::filters::coerce;
use vantegrate_core_metadata::list::logic;
use vantegrate_core_metadata::list::{ListError, ListParams, query_pairs};
use vantegrate_core_metadata::records::{self, RecordField};
use vantegrate_core_store::list_records::{self, Leaf, ListQuery, Paging, Search};
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::grants::Action;

use crate::app::AppState;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::permission_sets::internal;
use crate::records::{open, readable_fields, shape};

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
            is_indexed: f.is_indexed,
        })
        .collect()
}

/// 200 with the page, only readable fields. Order of failures (TS): query schema 400, unknown object 404, capability
/// 403, sort key 400, `fields` 422, filters and `filterLogic` 422, `cursor` + `legacy` 400, sort
/// stability 422, cursor 400.
pub(crate) async fn list(
    State(state): State<AppState>,
    principal: Principal,
    Path(api_name): Path<String>,
    RawQuery(raw): RawQuery,
) -> Result<Json<Value>, ApiError> {
    let pairs = query_pairs(raw.as_deref().unwrap_or("")).map_err(list_error)?;
    let mut params = ListParams::parse(&pairs).map_err(list_error)?;
    // Recycle Bin (`deleted=true`): the rules of the restore route (needs `delete`, the WRITE
    // visibility), always the offset envelope ordered by deletion time.
    let bin = params.deleted;
    let action = if bin { Action::Delete } else { Action::Read };
    let (mut tx, object) = open(&state, &principal, &api_name, action).await?;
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
    let fields = readable_fields(&principal, &object, fields);
    let sortable = sort_fields(&fields);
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

    cursor::resolve_sort(&params.sort, &sortable, false).map_err(list_error)?;
    let projection = records::projection(&fields, params.fields.as_deref())
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, e.code, e.message))?;

    let mut leaves = Vec::new();
    for f in &params.filters {
        let Some(field) = fields.iter().find(|d| d.key() == f.field) else {
            return Err(list_error(ListError::unprocessable(
                "INVALID_FILTER_KEY",
                format!("Unknown filter key: {}", f.field),
            )));
        };
        let value = coerce(field.kind, f.op, &f.raw).map_err(list_error)?;
        leaves.push(Leaf {
            field: field.key().to_string(),
            kind: field.kind,
            op: f.op,
            value,
        });
    }
    let tree = logic::tree(params.filter_logic.as_deref(), leaves.len()).map_err(list_error)?;

    if params.cursor.is_some() && params.legacy {
        return Err(list_error(ListError::bad(
            "INVALID_QUERY",
            "Provide either 'cursor' or 'legacy=offset', not both",
        )));
    }
    let sort: Vec<SortSpec> =
        cursor::resolve_sort(&params.sort, &sortable, !params.legacy).map_err(list_error)?;
    let after = match params.cursor.as_deref() {
        None => None,
        Some(raw) => {
            let decoded = cursor::decode(raw).map_err(list_error)?;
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
    let text_fields: Vec<String> = fields
        .iter()
        .filter(|f| f.kind == FieldKind::Text)
        .map(|f| f.key().to_string())
        .collect();
    let search = params
        .q
        .as_deref()
        .filter(|_| !params.legacy || bin)
        .map(|text| Search {
            text,
            fields: &text_fields,
        });
    let paging = if params.legacy {
        Paging::Offset {
            limit: params.page_size,
            offset: (params.page - 1) * params.page_size,
        }
    } else {
        Paging::Cursor {
            limit: params.limit,
        }
    };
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
        after: after.as_deref(),
        paging,
        total: params.total,
        product_id,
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

    let items: Vec<Value> = page
        .rows
        .iter()
        .map(|row| {
            let dto = shape(&principal, &object, row, projection.as_deref());
            // Never a silent `null` item: a row that cannot be serialized fails the request (T25).
            serde_json::to_value(dto).map_err(|e| {
                ApiError::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    crate::error::code::INTERNAL_ERROR,
                    format!("record serialization failed: {e}"),
                )
            })
        })
        .collect::<Result<_, _>>()?;
    if params.legacy {
        return Ok(Json(json!({
            "items": items,
            "total": page.total.unwrap_or(0),
            "page": params.page,
            "pageSize": params.page_size,
        })));
    }
    let next = page
        .next
        .as_deref()
        .map(|values| cursor::encode(&sort, values));
    let mut body = json!({ "items": items, "nextCursor": next, "pageSize": params.limit });
    if let Some(total) = page.total {
        body["total"] = json!(total);
    }
    Ok(Json(body))
}
