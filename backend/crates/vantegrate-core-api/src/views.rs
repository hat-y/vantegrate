//! Saved list views (T10d2, TS routes 22-25, ADR-0001 D33) under `/api/v1/objects/:apiName/views`:
//! each user keeps their own views of an object (columns, filters, sort, density, page size) and
//! at most one default. Order of checks: object 404 (`OBJECT_NOT_FOUND`, also when inactive),
//! `object/<resource>:read` 403 (Salesforce: no list views without object access), view 404
//! (`VIEW_PREFERENCE_NOT_FOUND`, also another user's view or another object's), `If-Match` 412,
//! body 422. Field-level security (S28, fail-closed): a write may only name fields the caller can
//! read (others are `VIEW_FIELD_UNKNOWN`, exactly like missing ones) and every response drops the
//! columns, sort keys and filter leaves whose field the caller can no longer read, and names the
//! fields of the filter leaves it left out (`droppedFilters`), never their values.
//! `savedByPerson` (migration 0098) is set by a write that says `saved_by_person: true`; a view
//! that has it takes no other write of its content (409 `VIEW_SAVED_BY_PERSON`).
//! Optimistic concurrency: every view has a `version`, sent as the `ETag`; `If-Match` on PATCH and
//! DELETE is optional and, when present, must name the current version (412 otherwise).

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch};
use serde_json::{Map, Value, json};
use uuid::Uuid;
use vantegrate_core_metadata::list::filters::{FilterOp, MAX_FILTERS};
use vantegrate_core_metadata::records::{RecordField, payload_key};
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::ObjectRow;
use vantegrate_core_store::view_preferences::{ViewRow, ViewValues};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::grants::{Action, ResourceType};
use vantegrate_core_types::views::{ViewDto, ViewList};

use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_objects::{load_by_api_name, not_found, object_body, object_not_found, parse_id};
use crate::error::ApiError;
use crate::order_columns;
use crate::permission_sets::{begin, internal};
use crate::records::readable_fields;

/// Most columns of a view (TS `MAX_COLUMNS`).
const MAX_COLUMNS: usize = 50;
/// Most sort keys of a view (TS `MAX_SORT_KEYS`).
const MAX_SORT_KEYS: usize = 5;
/// Most saved views one user keeps of one object: bounds the unpaginated list and the rows a
/// write locks (TS had no limit).
pub const MAX_VIEWS_PER_OBJECT: i64 = 100;
const MIN_PAGE_SIZE: i64 = 10;
const MAX_PAGE_SIZE: i64 = 100;
const DENSITIES: [&str; 2] = ["comfortable", "compact"];
const MEMBERS: [&str; 7] = [
    "columns",
    "filters",
    "sort",
    "density",
    "page_size",
    "is_default",
    "saved_by_person",
];

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/{api_name}/views", get(list).post(create))
        .route("/{api_name}/views/{view_id}", patch(update).delete(remove))
}

fn view_not_found() -> ApiError {
    not_found(
        "VIEW_PREFERENCE_NOT_FOUND",
        "No se encontró la preferencia de vista",
    )
}

/// The transaction, the active object and the fields the caller may read; see the module doc for
/// the order of checks.
async fn open(
    state: &AppState,
    principal: &Principal,
    api_name: &str,
) -> Result<(TenantTx, ObjectRow, Vec<RecordField>), ApiError> {
    let mut tx = begin(state, &principal.tenant).await?;
    let object = load_by_api_name(&mut tx, api_name).await?;
    if !object.is_active {
        return Err(object_not_found());
    }
    principal.require(
        ResourceType::Object,
        &object.permission_resource,
        Action::Read,
    )?;
    let fields = tx
        .record_fields(object.id)
        .await
        .map_err(|e| internal(&e))?;
    let mut readable = readable_fields(principal, &object, fields);
    add_counted(&object, &mut readable);
    Ok((tx, object, readable))
}

/// A view of orders may also sort and filter by what their list counts.
fn add_counted(object: &ObjectRow, fields: &mut Vec<RecordField>) {
    if crate::orders::is_order(object) {
        fields.extend(order_columns::view_fields(fields));
    }
}

/// Whether a saved filter may ask `op` of `field`.
fn supports(field: &RecordField, op: FilterOp) -> bool {
    if field.config.is_null() && order_columns::kind_of(field.key()).is_some() {
        order_columns::allows(field.kind, op)
    } else {
        op.allowed_for(field.kind)
    }
}

/// The ETag of a view version (a strong validator).
fn etag(version: i32) -> HeaderValue {
    HeaderValue::from_str(&format!("\"{version}\"")).expect("digits are a valid header value")
}

/// `If-Match` (RFC 9110 13.1.1, strong comparison): absent passes, `*` passes, otherwise one of
/// the listed entity tags must be exactly the current version. Weak or malformed tags never match.
fn check_if_match(headers: &HeaderMap, version: i32) -> Result<(), ApiError> {
    let values: Vec<&HeaderValue> = headers.get_all(header::IF_MATCH).iter().collect();
    if values.is_empty() {
        return Ok(());
    }
    let current = format!("\"{version}\"");
    let matches = values.iter().any(|v| {
        v.to_str().is_ok_and(|s| {
            s.split(',')
                .map(str::trim)
                .any(|tag| tag == "*" || tag == current)
        })
    });
    if matches {
        Ok(())
    } else {
        Err(ApiError::new(
            StatusCode::PRECONDITION_FAILED,
            "PRECONDITION_FAILED",
            format!("If-Match does not match the current version {current}"),
        ))
    }
}

// ── Body validation ────────────────────────────────────────────────────────────────────────────

/// The 422 problems of one body. Every entry keeps its own code; the response carries the code of
/// the first problem and every pointer with that code (shape errors are found first, then
/// unknown fields, then unsupported operators, as in TS).
#[derive(Default)]
struct Problems(Vec<(&'static str, String, String)>);

const VALUE_INVALID: &str = "VIEW_VALUE_INVALID";
const FIELD_UNKNOWN: &str = "VIEW_FIELD_UNKNOWN";
const OPERATOR_UNSUPPORTED: &str = "VIEW_OPERATOR_UNSUPPORTED";

impl Problems {
    fn add(&mut self, code: &'static str, pointer: &str, detail: impl Into<String>) {
        self.0.push((code, pointer.to_string(), detail.into()));
    }

    fn finish(self) -> Result<(), ApiError> {
        let Some(code) = [VALUE_INVALID, FIELD_UNKNOWN, OPERATOR_UNSUPPORTED]
            .into_iter()
            .find(|c| self.0.iter().any(|(code, ..)| code == c))
        else {
            return Ok(());
        };
        let mut error = ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            code,
            "The view preference is not valid",
        );
        error.errors = self
            .0
            .into_iter()
            .filter(|(c, ..)| *c == code)
            .map(|(_, pointer, detail)| FieldError { pointer, detail })
            .collect();
        Err(error)
    }
}

/// The readable field a view names (payload key or stored name, `Rating` / `Rating__c`).
fn field<'a>(fields: &'a [RecordField], name: &str) -> Option<&'a RecordField> {
    let key = payload_key(name);
    fields.iter().find(|f| f.key() == key)
}

fn field_name<'v>(p: &mut Problems, v: Option<&'v Value>, pointer: &str) -> Option<&'v str> {
    match v.and_then(Value::as_str) {
        Some(s) if !s.is_empty() && !s.contains('\0') => Some(s),
        _ => {
            p.add(VALUE_INVALID, pointer, "must be a non-empty field name");
            None
        }
    }
}

/// Strict objects: every member outside `allowed` is an error.
fn strict<'v>(
    p: &mut Problems,
    v: &'v Value,
    pointer: &str,
    allowed: &[&str],
) -> Option<&'v Map<String, Value>> {
    let Some(map) = v.as_object() else {
        p.add(VALUE_INVALID, pointer, "must be an object");
        return None;
    };
    let mut unknown: Vec<&String> = map
        .keys()
        .filter(|k| !allowed.contains(&k.as_str()))
        .collect();
    unknown.sort();
    for key in unknown {
        let escaped = key.replace('~', "~0").replace('/', "~1");
        p.add(
            VALUE_INVALID,
            &format!("{pointer}/{escaped}"),
            "unknown member",
        );
    }
    Some(map)
}

fn columns(p: &mut Problems, v: &Value, fields: &[RecordField]) {
    let Some(items) = v.as_array() else {
        return p.add(VALUE_INVALID, "/columns", "must be an array of field names");
    };
    if items.len() > MAX_COLUMNS {
        p.add(
            VALUE_INVALID,
            "/columns",
            format!("at most {MAX_COLUMNS} columns"),
        );
    }
    let mut seen = std::collections::HashSet::new();
    for (i, item) in items.iter().enumerate() {
        let pointer = format!("/columns/{i}");
        let Some(name) = field_name(p, Some(item), &pointer) else {
            continue;
        };
        if !seen.insert(payload_key(name)) {
            p.add(VALUE_INVALID, &pointer, "duplicate column");
        } else if field(fields, name).is_none() {
            p.add(FIELD_UNKNOWN, &pointer, format!("unknown field \"{name}\""));
        }
    }
}

fn sort(p: &mut Problems, v: &Value, fields: &[RecordField]) {
    let Some(items) = v.as_array() else {
        return p.add(VALUE_INVALID, "/sort", "must be an array of sort keys");
    };
    if items.len() > MAX_SORT_KEYS {
        p.add(
            VALUE_INVALID,
            "/sort",
            format!("at most {MAX_SORT_KEYS} sort keys"),
        );
    }
    for (i, item) in items.iter().enumerate() {
        let pointer = format!("/sort/{i}");
        let Some(map) = strict(p, item, &pointer, &["field", "direction"]) else {
            continue;
        };
        if !matches!(
            map.get("direction").and_then(Value::as_str),
            Some("asc" | "desc")
        ) {
            p.add(
                VALUE_INVALID,
                &format!("{pointer}/direction"),
                "must be \"asc\" or \"desc\"",
            );
        }
        if let Some(name) = field_name(p, map.get("field"), &format!("{pointer}/field"))
            && field(fields, name).is_none()
        {
            p.add(
                FIELD_UNKNOWN,
                &format!("{pointer}/field"),
                format!("unknown field \"{name}\""),
            );
        }
    }
}

fn operator(name: &str) -> Option<FilterOp> {
    Some(match name {
        "eq" => FilterOp::Eq,
        "gt" => FilterOp::Gt,
        "lt" => FilterOp::Lt,
        "gte" => FilterOp::Gte,
        "lte" => FilterOp::Lte,
        "in" => FilterOp::In,
        "between" => FilterOp::Between,
        "like" => FilterOp::Like,
        "null" => FilterOp::Null,
        _ => return None,
    })
}

/// One `{field, operator, value}` leaf, normalized (a missing `value` is `null`).
fn leaf(p: &mut Problems, v: &Value, pointer: &str, fields: &[RecordField]) -> Value {
    let Some(map) = strict(p, v, pointer, &["field", "operator", "value"]) else {
        return Value::Null;
    };
    let value = map.get("value").cloned().unwrap_or(Value::Null);
    let op_pointer = format!("{pointer}/operator");
    let op = match map
        .get("operator")
        .and_then(Value::as_str)
        .and_then(operator)
    {
        Some(op) => Some(op),
        None => {
            p.add(
                VALUE_INVALID,
                &op_pointer,
                "must be one of eq, gt, lt, gte, lte, in, between, like, null",
            );
            None
        }
    };
    if matches!(op, Some(FilterOp::In | FilterOp::Between)) && !value.is_array() {
        p.add(
            VALUE_INVALID,
            &format!("{pointer}/value"),
            "must be an array for in and between",
        );
    }
    let field_pointer = format!("{pointer}/field");
    if let Some(name) = field_name(p, map.get("field"), &field_pointer) {
        match (field(fields, name), op) {
            (None, _) => p.add(
                FIELD_UNKNOWN,
                &field_pointer,
                format!("unknown field \"{name}\""),
            ),
            (Some(f), Some(op)) if !supports(f, op) => p.add(
                OPERATOR_UNSUPPORTED,
                &op_pointer,
                format!(
                    "operator \"{}\" is not supported for field \"{name}\"",
                    op.name()
                ),
            ),
            _ => {}
        }
    }
    json!({ "field": map.get("field"), "operator": map.get("operator"), "value": value })
}

/// `{logic, clauses}`; `nested` groups may hold only leaves (root + one level, TS `MAX_DEPTH`).
fn group(
    p: &mut Problems,
    v: &Value,
    pointer: &str,
    fields: &[RecordField],
    nested: bool,
    leaves: &mut usize,
) -> Value {
    let Some(map) = strict(p, v, pointer, &["logic", "clauses"]) else {
        return Value::Null;
    };
    let logic = map.get("logic").and_then(Value::as_str);
    if !matches!(logic, Some("and" | "or")) {
        p.add(
            VALUE_INVALID,
            &format!("{pointer}/logic"),
            "must be \"and\" or \"or\"",
        );
    }
    let Some(items) = map.get("clauses").and_then(Value::as_array) else {
        p.add(
            VALUE_INVALID,
            &format!("{pointer}/clauses"),
            "must be an array",
        );
        return Value::Null;
    };
    let clauses = clauses(
        p,
        items,
        &format!("{pointer}/clauses"),
        fields,
        nested,
        leaves,
    );
    json!({ "logic": logic, "clauses": clauses })
}

fn clauses(
    p: &mut Problems,
    items: &[Value],
    pointer: &str,
    fields: &[RecordField],
    nested: bool,
    leaves: &mut usize,
) -> Vec<Value> {
    items
        .iter()
        .enumerate()
        .map(|(i, item)| {
            let pointer = format!("{pointer}/{i}");
            if item.get("clauses").is_some() || item.get("logic").is_some() {
                if nested {
                    p.add(
                        VALUE_INVALID,
                        &pointer,
                        "filter groups nest at most one level",
                    );
                    return Value::Null;
                }
                group(p, item, &pointer, fields, true, leaves)
            } else {
                *leaves += 1;
                leaf(p, item, &pointer, fields)
            }
        })
        .collect()
}

/// Validates `filters` (a flat leaf array, read as `and`, or a tree) and returns the tree form
/// that is stored.
fn filters(p: &mut Problems, v: &Value, fields: &[RecordField]) -> Value {
    let mut leaves = 0;
    let tree = match v {
        Value::Array(items) => {
            let clauses = clauses(p, items, "/filters", fields, false, &mut leaves);
            json!({ "logic": "and", "clauses": clauses })
        }
        Value::Object(_) => group(p, v, "/filters", fields, false, &mut leaves),
        _ => {
            p.add(
                VALUE_INVALID,
                "/filters",
                "must be an array of filters or a filter group",
            );
            Value::Null
        }
    };
    if leaves > MAX_FILTERS {
        p.add(
            VALUE_INVALID,
            "/filters",
            format!("at most {MAX_FILTERS} filters"),
        );
    }
    tree
}

/// The members a body sets; `None` = not given.
#[derive(Default)]
struct Body {
    columns: Option<Value>,
    filters: Option<Value>,
    sort: Option<Value>,
    density: Option<String>,
    page_size: Option<i32>,
    is_default: Option<bool>,
    /// The write is one a person asked for.
    by_person: bool,
}

/// Parses a POST (`partial` false) or PATCH (`partial` true: at least one member) body.
fn parse_body(raw: &[u8], fields: &[RecordField], partial: bool) -> Result<Body, ApiError> {
    let map = object_body(raw)?;
    let mut p = Problems::default();
    strict(&mut p, &Value::Object(map.clone()), "", &MEMBERS);
    if partial && map.is_empty() {
        p.add(VALUE_INVALID, "", "at least one member is required");
    }
    let mut body = Body::default();
    if let Some(v) = map.get("columns") {
        columns(&mut p, v, fields);
        body.columns = Some(v.clone());
    }
    if let Some(v) = map.get("sort") {
        sort(&mut p, v, fields);
        body.sort = Some(v.clone());
    }
    if let Some(v) = map.get("filters") {
        body.filters = Some(filters(&mut p, v, fields));
    }
    if let Some(v) = map.get("density") {
        match v.as_str().filter(|d| DENSITIES.contains(d)) {
            Some(d) => body.density = Some(d.to_string()),
            None => p.add(
                VALUE_INVALID,
                "/density",
                "must be \"comfortable\" or \"compact\"",
            ),
        }
    }
    if let Some(v) = map.get("page_size") {
        match v
            .as_i64()
            .filter(|n| (MIN_PAGE_SIZE..=MAX_PAGE_SIZE).contains(n))
        {
            Some(n) => body.page_size = i32::try_from(n).ok(),
            None => p.add(
                VALUE_INVALID,
                "/page_size",
                format!("must be an integer from {MIN_PAGE_SIZE} to {MAX_PAGE_SIZE}"),
            ),
        }
    }
    if let Some(v) = map.get("is_default") {
        match v.as_bool() {
            Some(b) => body.is_default = Some(b),
            None => p.add(VALUE_INVALID, "/is_default", "must be a boolean"),
        }
    }
    if let Some(v) = map.get("saved_by_person") {
        // Only ever set: nothing takes the mark away.
        if v == &Value::Bool(true) {
            body.by_person = true;
        } else {
            p.add(VALUE_INVALID, "/saved_by_person", "must be true");
        }
    }
    p.finish()?;
    Ok(body)
}

// ── Responses (field-level security on what was stored) ───────────────────────────────────────

fn readable(fields: &[RecordField], v: Option<&Value>) -> bool {
    v.and_then(Value::as_str)
        .is_some_and(|name| field(fields, name).is_some())
}

/// Whether a stored leaf can still be asked; otherwise its field name goes to `dropped`.
fn applies(leaf: &Value, fields: &[RecordField], dropped: &mut Vec<String>) -> bool {
    let Some(name) = leaf.get("field").and_then(Value::as_str) else {
        return false;
    };
    // A row written by hand may miss the operator or the value: there is nothing to ask then.
    let Some(op) = leaf
        .get("operator")
        .and_then(Value::as_str)
        .and_then(operator)
    else {
        return false;
    };
    if op != FilterOp::Null && leaf.get("value").is_none_or(Value::is_null) {
        return false;
    }
    let applies = field(fields, name).is_some_and(|f| supports(f, op));
    if !applies && !dropped.iter().any(|d| payload_key(d) == payload_key(name)) {
        dropped.push(name.to_string());
    }
    applies
}

/// The stored tree without the leaves that no longer apply (above all, on fields the caller
/// cannot read); a group left empty goes.
fn narrow_filters(v: &Value, fields: &[RecordField], dropped: &mut Vec<String>) -> Value {
    let (logic, items) = match v {
        Value::Array(items) => (json!("and"), items.as_slice()),
        Value::Object(map) => (
            // Only the two logics the API writes; anything else (a hand-edited row) reads as and.
            match map.get("logic").and_then(Value::as_str) {
                Some("or") => json!("or"),
                _ => json!("and"),
            },
            map.get("clauses")
                .and_then(Value::as_array)
                .map_or(&[][..], Vec::as_slice),
        ),
        _ => (json!("and"), &[][..]),
    };
    let clauses: Vec<Value> = items
        .iter()
        .filter_map(|c| {
            if c.get("clauses").is_some() {
                let inner = narrow_filters(c, fields, dropped);
                let empty = inner["clauses"].as_array().is_none_or(Vec::is_empty);
                (!empty).then_some(inner)
            } else {
                applies(c, fields, dropped).then(|| c.clone())
            }
        })
        .collect();
    json!({ "logic": logic, "clauses": clauses })
}

fn dto(row: &ViewRow, object: &ObjectRow, fields: &[RecordField]) -> Result<ViewDto, ApiError> {
    let Some((columns, filters, sort)) = row.json() else {
        return Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            crate::error::code::INTERNAL_ERROR,
            "stored view preference is not valid JSON",
        ));
    };
    let keep = |items: &Value, by: fn(&Value) -> Option<&Value>| -> Value {
        Value::Array(
            items
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter(|i| readable(fields, by(i)))
                        .cloned()
                        .collect()
                })
                .unwrap_or_default(),
        )
    };
    let mut dropped = Vec::new();
    let filters = narrow_filters(&filters, fields, &mut dropped);
    let mut dto = row.dto(
        &object.api_name,
        keep(&columns, |i| Some(i)),
        filters,
        keep(&sort, |i| i.get("field")),
    );
    dto.dropped_filters = (!dropped.is_empty()).then_some(dropped);
    Ok(dto)
}

fn with_etag(status: StatusCode, dto: ViewDto) -> Response {
    let tag = etag(dto.version);
    (status, [(header::ETAG, tag)], Json(dto)).into_response()
}

fn default_conflict(e: &vantegrate_core_store::StoreError) -> ApiError {
    if e.is_unique_violation() {
        ApiError::new(
            StatusCode::CONFLICT,
            "VIEW_DEFAULT_ALREADY_EXISTS",
            "Se guardó otra vista predeterminada al mismo tiempo. Probá de nuevo.",
        )
    } else {
        internal(e)
    }
}

// ── Handlers ───────────────────────────────────────────────────────────────────────────────────

/// 200 `{items}`: the caller's views of the object, last changed first.
async fn list(
    State(state): State<AppState>,
    principal: Principal,
    Path(api_name): Path<String>,
) -> Result<Json<ViewList>, ApiError> {
    let (mut tx, object, fields) = open(&state, &principal, &api_name).await?;
    let rows = tx
        .list_views(principal.user.id, object.id)
        .await
        .map_err(|e| internal(&e))?;
    let items = rows
        .iter()
        .map(|row| dto(row, &object, &fields))
        .collect::<Result<_, _>>()?;
    Ok(Json(ViewList { items }))
}

/// 201 with the view and its `ETag`; 409 `VIEW_LIMIT_REACHED` at [`MAX_VIEWS_PER_OBJECT`]. Defaults: no columns, filters or sort, `comfortable`, 20 per
/// page, not the default. A new default demotes the previous one.
async fn create(
    State(state): State<AppState>,
    principal: Principal,
    Path(api_name): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let (mut tx, object, fields) = open(&state, &principal, &api_name).await?;
    let body = parse_body(&body, &fields, false)?;
    let empty = json!([]);
    let no_filters = json!({ "logic": "and", "clauses": [] });
    let values = ViewValues {
        columns: body.columns.as_ref().unwrap_or(&empty),
        filters: body.filters.as_ref().unwrap_or(&no_filters),
        sort: body.sort.as_ref().unwrap_or(&empty),
        density: body.density.as_deref().unwrap_or("comfortable"),
        page_size: body.page_size.unwrap_or(20),
        is_default: body.is_default.unwrap_or(false),
        is_saved_by_person: body.by_person,
    };
    // The pair lock serializes creators of one (user, object), so the count cannot be raced.
    tx.lock_views(principal.user.id, object.id)
        .await
        .map_err(|e| internal(&e))?;
    let count = tx
        .count_views(principal.user.id, object.id)
        .await
        .map_err(|e| internal(&e))?;
    if count >= MAX_VIEWS_PER_OBJECT {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "VIEW_LIMIT_REACHED",
            format!("Podés guardar hasta {MAX_VIEWS_PER_OBJECT} vistas por objeto"),
        ));
    }
    let row = tx
        .insert_view(principal.user.id, object.id, &values)
        .await
        .map_err(|e| default_conflict(&e))?;
    let dto = dto(&row, &object, &fields)?;
    tx.commit().await.map_err(|e| default_conflict(&e))?;
    Ok(with_etag(StatusCode::CREATED, dto))
}

/// The view of the path, locked, after the object, capability and `If-Match` checks.
async fn open_view(
    state: &AppState,
    principal: &Principal,
    api_name: &str,
    raw_id: &str,
    headers: &HeaderMap,
) -> Result<(TenantTx, ObjectRow, Vec<RecordField>, ViewRow), ApiError> {
    let (mut tx, object, fields) = open(state, principal, api_name).await?;
    let id: Uuid = parse_id(raw_id).ok_or_else(view_not_found)?;
    let row = tx
        .find_view_for_update(id, principal.user.id, object.id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(view_not_found)?;
    check_if_match(headers, row.version)?;
    Ok((tx, object, fields, row))
}

/// 200 with the view and its new `ETag`. Only the given members change; the others keep their
/// stored value.
async fn update(
    State(state): State<AppState>,
    principal: Principal,
    Path((api_name, view_id)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let (mut tx, object, fields, row) =
        open_view(&state, &principal, &api_name, &view_id, &headers).await?;
    let body = parse_body(&body, &fields, true)?;
    let content = body.columns.is_some()
        || body.filters.is_some()
        || body.sort.is_some()
        || body.page_size.is_some();
    // A page of before, still open, saves by itself: it does not write over a person's choice.
    if row.is_saved_by_person && content && !body.by_person {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "VIEW_SAVED_BY_PERSON",
            "Esta vista la guardaste vos. Recargá la página para cambiarla.",
        ));
    }
    let (columns, filters, sort) = row.json().ok_or_else(|| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            crate::error::code::INTERNAL_ERROR,
            "stored view preference is not valid JSON",
        )
    })?;
    let values = ViewValues {
        columns: body.columns.as_ref().unwrap_or(&columns),
        filters: body.filters.as_ref().unwrap_or(&filters),
        sort: body.sort.as_ref().unwrap_or(&sort),
        density: body.density.as_deref().unwrap_or(&row.density),
        page_size: body.page_size.unwrap_or(row.page_size),
        is_default: body.is_default.unwrap_or(row.is_default),
        is_saved_by_person: row.is_saved_by_person || body.by_person,
    };
    let updated = tx
        .update_view(&row, &values)
        .await
        .map_err(|e| default_conflict(&e))?;
    let dto = dto(&updated, &object, &fields)?;
    tx.commit().await.map_err(|e| default_conflict(&e))?;
    Ok(with_etag(StatusCode::OK, dto))
}

/// 204.
async fn remove(
    State(state): State<AppState>,
    principal: Principal,
    Path((api_name, view_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    let (mut tx, object, _, row) =
        open_view(&state, &principal, &api_name, &view_id, &headers).await?;
    let deleted = tx
        .delete_view(row.id, principal.user.id, object.id)
        .await
        .map_err(|e| internal(&e))?;
    if !deleted {
        return Err(view_not_found());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}
