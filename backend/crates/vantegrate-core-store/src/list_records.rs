//! The SQL of `GET /api/v1/objects/:apiName/records` (T10c): filters, filter tree, search, sort,
//! keyset and offset paging over `custom_object_records` (JSONB `data`), always under the record
//! visibility predicate. **Nothing from the request is ever part of the SQL text**: field names
//! come from the object's active definitions and are BOUND (`r.data ->> $n`), values are bound,
//! operators and sort directions are picked from closed enums, and every bound cursor value is
//! validated against the type of its sort key first. What is concatenated is only fixed SQL.
//!
//! Plan notes (T10c, measured in ADR-0001 D31): equality / `in` use JSONB containment
//! (`data @> '{"k": v}'`, served by the GIN `jsonb_path_ops` index); ranges, `like`, search and
//! sorts on custom fields read `data ->> k` with a cast per kind (an expression index or the
//! promoted column of T10e makes them indexed); the default sort rides
//! `custom_object_records_object_created_idx`. Statements are not cached (`persistent(false)`), so
//! Postgres plans each one with the real parameter values.

use std::collections::HashMap;

use sqlx::FromRow;
use uuid::Uuid;
use vantegrate_core_metadata::field_types::FieldKind;
use vantegrate_core_metadata::list::ListError;
use vantegrate_core_metadata::list::cursor::{SortSpec, SortTarget, SortType, validate_values};
use vantegrate_core_metadata::list::filters::{FilterOp, FilterValue, Operand};
use vantegrate_core_metadata::list::logic::{Logic, Node};

use crate::records::{RECORD_COLS, RecordRow, Visibility};
use crate::{StoreError, TenantTx};

/// A filter resolved against the object's definitions: `field` is the payload name of an ACTIVE
/// field and `value` was validated for `kind` and `op` by the metadata crate.
#[derive(Debug, Clone)]
pub struct Leaf {
    pub field: String,
    pub kind: FieldKind,
    pub op: FilterOp,
    pub value: FilterValue,
    /// Set for a column no field stores; `field` then only names it.
    pub counted: Option<Counted>,
}

/// What a filter on a column the list counts, or shows its own way, reads.
#[derive(Debug, Clone)]
pub enum Counted {
    /// The number an order is shown with: its number, else the name it stores.
    ShownNumber,
    /// The day the record was created, as it is lived in this time zone.
    Day(String),
    /// What its lines add up to.
    Lines(Measure),
}

/// `q`: the text and the payload names of the text fields it searches.
#[derive(Debug, Clone)]
pub struct Search<'a> {
    pub text: &'a str,
    pub fields: &'a [String],
}

/// What a sorted picklist, lookup or order number is ordered by, instead of what it stores.
#[derive(Debug, Clone)]
pub enum SortOrder {
    /// A picklist: the position of the value among its options; other values go after them.
    Options { field: String, values: Vec<String> },
    /// A lookup: the name of the referenced record, among those `visibility` reaches. `object_id`
    /// is the referenced object; `order_numbers`: it names its records by `orderNumber` too.
    Names {
        field: String,
        object_id: Uuid,
        visibility: Visibility,
        order_numbers: bool,
    },
    /// A text field of the Order list: ordered by the order number (by year, then by its number
    /// whatever its digits); an order without one, by the field.
    Number { field: String },
    /// A column of the Order list that no field stores: what its lines add up to.
    Lines { field: String, measure: Measure },
}

#[derive(Debug, Clone, Copy)]
pub enum Measure {
    Count,
    /// Empty for an order that mixes currencies: it has no total.
    Total,
    /// How many units of this product.
    Quantity(Uuid),
}

#[derive(Debug, Clone, Copy)]
pub enum Paging {
    /// Keyset page of `limit` rows (one more is read to know whether there is a next page).
    Cursor { limit: i64 },
    /// Offset page; the total is always counted.
    Offset { limit: i64, offset: i64 },
}

pub struct ListQuery<'a> {
    pub object_id: Uuid,
    pub visibility: Visibility,
    pub leaves: &'a [Leaf],
    pub tree: &'a Node,
    pub search: Option<Search<'a>>,
    pub sort: &'a [SortSpec],
    /// One per sorted picklist or lookup; a lookup without one orders every row as empty.
    pub orders: &'a [SortOrder],
    /// The sort values of the last row of the previous page.
    pub after: Option<&'a [Option<String>]>,
    pub paging: Paging,
    /// Count the visible matching rows (offset paging always does).
    pub total: bool,
    /// Order list only: keep the orders with at least one line of this product.
    pub product_id: Option<Uuid>,
    /// Product lists only: the low-stock ones.
    pub low_stock: bool,
    /// Recycle Bin: only soft-deleted rows, newest deletion first (`sort` and keyset are ignored;
    /// offset paging only).
    pub deleted: bool,
}

/// A value bound to a placeholder.
#[derive(Debug, Clone, PartialEq)]
pub enum Bind {
    Uuid(Option<Uuid>),
    Bool(bool),
    Text(String),
    TextList(Vec<String>),
    Int(i64),
}

/// A statement and its binds, in placeholder order.
#[derive(Debug, Clone)]
pub struct Statement {
    pub sql: String,
    pub binds: Vec<Bind>,
}

#[derive(Debug, Clone)]
pub struct Built {
    pub page: Statement,
    pub count: Option<Statement>,
    pub limit: i64,
    pub keyset: bool,
}

/// Placeholders of one statement.
struct Ctx {
    binds: Vec<Bind>,
    names: HashMap<String, String>,
}

impl Ctx {
    /// The visibility predicate owns `$1..$3` (user, write, OWD), as in `find_record`.
    fn new(visibility: Visibility) -> Self {
        let (user, write, owd) = visibility.args();
        Self {
            binds: vec![
                Bind::Uuid(user),
                Bind::Bool(write),
                Bind::Text(owd.to_string()),
            ],
            names: HashMap::new(),
        }
    }

    fn bind(&mut self, b: Bind) -> String {
        self.binds.push(b);
        format!("${}", self.binds.len())
    }

    /// The placeholder holding a field name (bound once per statement).
    fn name(&mut self, field: &str) -> String {
        if let Some(p) = self.names.get(field) {
            return p.clone();
        }
        let p = self.bind(Bind::Text(field.to_string()));
        self.names.insert(field.to_string(), p.clone());
        p
    }

    /// `(r.data ->> $n)`, the text of a field.
    fn text(&mut self, field: &str) -> String {
        format!("(r.data ->> {})", self.name(field))
    }
}

/// The cast of a comparable kind: numbers and dates compare as such, the rest as text.
fn cast_of(kind: FieldKind) -> Option<&'static str> {
    match kind {
        FieldKind::Number => Some("numeric"),
        FieldKind::Date => Some("timestamptz"),
        _ => None,
    }
}

/// `expr` cast to `cast`, or NULL when the stored text is not a valid `cast` (T25): a hand-written
/// or legacy value that does not parse sorts with the NULLs and matches no comparison, instead of
/// failing the whole list (Postgres 16+ `pg_input_is_valid`). `text` needs no check.
fn safe_cast(expr: &str, cast: &str) -> String {
    if cast == "text" {
        format!("{expr}::text")
    } else {
        format!("(CASE WHEN pg_input_is_valid({expr}, '{cast}') THEN {expr}::{cast} END)")
    }
}

/// A JSON number token with no loss for integers (`f64` otherwise; the operand is finite).
fn json_number(raw: &str) -> String {
    match raw.parse::<i64>() {
        Ok(n) => n.to_string(),
        Err(_) => raw
            .parse::<f64>()
            .map_or_else(|_| "0".into(), |f| f.to_string()),
    }
}

fn operand_json(o: &Operand) -> String {
    match o {
        Operand::Text(s) | Operand::Date(s) => {
            serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
        }
        Operand::Number(raw) => json_number(raw),
        Operand::Bool(b) => b.to_string(),
    }
}

fn operand_text(o: &Operand) -> String {
    match o {
        Operand::Text(s) | Operand::Date(s) | Operand::Number(s) => s.clone(),
        Operand::Bool(b) => b.to_string(),
    }
}

/// `r.data @> '{"field": value}'` (GIN-able). The document is ONE bound text.
fn contains(ctx: &mut Ctx, field: &str, o: &Operand) -> String {
    let name = serde_json::to_string(field).unwrap_or_else(|_| "\"\"".into());
    let doc = ctx.bind(Bind::Text(format!("{{{name}:{}}}", operand_json(o))));
    format!("r.data @> {doc}::text::jsonb")
}

/// A `LIKE` pattern that never ends in a lone escape character (Postgres rejects that).
fn safe_like(pattern: &str) -> String {
    let trailing = pattern.chars().rev().take_while(|c| *c == '\\').count();
    if trailing % 2 == 1 {
        format!("{pattern}\\")
    } else {
        pattern.to_string()
    }
}

/// Escapes `\`, `%` and `_` so `q` matches literally (TS `buildSearchOrClause`).
fn escape_like(q: &str) -> String {
    q.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// Whole days of a time zone as instants, so the creation index can serve them.
fn day_sql(ctx: &mut Ctx, zone: &str, op: FilterOp, value: &FilterValue) -> String {
    let zone = ctx.bind(Bind::Text(zone.to_string()));
    // The first instant of the day `plus` days after the one given.
    let mut start = |o: &Operand, plus: u8| {
        let day = ctx.bind(Bind::Text(operand_text(o)));
        format!("(({day}::date + {plus})::timestamp AT TIME ZONE {zone})")
    };
    match (op, value) {
        (FilterOp::Eq, FilterValue::One(o)) => format!(
            "(r.created_at >= {} AND r.created_at < {})",
            start(o, 0),
            start(o, 1)
        ),
        (FilterOp::Gt, FilterValue::One(o)) => format!("(r.created_at >= {})", start(o, 1)),
        (FilterOp::Gte, FilterValue::One(o)) => format!("(r.created_at >= {})", start(o, 0)),
        (FilterOp::Lt, FilterValue::One(o)) => format!("(r.created_at < {})", start(o, 0)),
        (FilterOp::Lte, FilterValue::One(o)) => format!("(r.created_at < {})", start(o, 1)),
        (FilterOp::Between, FilterValue::Range(low, high)) => format!(
            "(r.created_at >= {} AND r.created_at < {})",
            start(low, 0),
            start(high, 1)
        ),
        _ => "FALSE".to_string(),
    }
}

fn lines_filter_sql(ctx: &mut Ctx, measure: Measure, op: FilterOp, value: &FilterValue) -> String {
    let lhs = lines_expr(ctx, measure).expr;
    let number =
        |ctx: &mut Ctx, o: &Operand| format!("{}::numeric", ctx.bind(Bind::Text(operand_text(o))));
    match (op, value) {
        (FilterOp::In, FilterValue::Many(values)) => {
            let any = ctx.bind(Bind::TextList(values.iter().map(operand_text).collect()));
            format!("({lhs} = ANY({any}::numeric[]))")
        }
        (FilterOp::Between, FilterValue::Range(low, high)) => {
            let (low, high) = (number(ctx, low), number(ctx, high));
            format!("({lhs} BETWEEN {low} AND {high})")
        }
        (op, FilterValue::One(o)) => {
            let op = match op {
                FilterOp::Eq => "=",
                FilterOp::Gt => ">",
                FilterOp::Gte => ">=",
                FilterOp::Lt => "<",
                FilterOp::Lte => "<=",
                _ => return "FALSE".to_string(),
            };
            format!("({lhs} {op} {})", number(ctx, o))
        }
        _ => "FALSE".to_string(),
    }
}

fn leaf_sql(ctx: &mut Ctx, leaf: &Leaf) -> String {
    match &leaf.counted {
        Some(Counted::ShownNumber) => return shown_number_sql(ctx, leaf.op, &leaf.value),
        Some(Counted::Day(zone)) => return day_sql(ctx, zone, leaf.op, &leaf.value),
        Some(Counted::Lines(measure)) => {
            return lines_filter_sql(ctx, *measure, leaf.op, &leaf.value);
        }
        None => {}
    }
    let field = leaf.field.as_str();
    let cast = cast_of(leaf.kind);
    let typed = |ctx: &mut Ctx, o: &Operand| {
        let p = ctx.bind(Bind::Text(operand_text(o)));
        format!("{p}::{}", cast.unwrap_or("text"))
    };
    match (&leaf.op, &leaf.value) {
        (FilterOp::Eq, FilterValue::One(o)) => contains(ctx, field, o),
        (FilterOp::In, FilterValue::Many(values)) => {
            let any: Vec<String> = values.iter().map(|o| contains(ctx, field, o)).collect();
            format!("({})", any.join(" OR "))
        }
        (FilterOp::Gt | FilterOp::Lt | FilterOp::Gte | FilterOp::Lte, FilterValue::One(o)) => {
            let op = match leaf.op {
                FilterOp::Gt => ">",
                FilterOp::Lt => "<",
                FilterOp::Gte => ">=",
                _ => "<=",
            };
            let lhs = safe_cast(&ctx.text(field), cast.unwrap_or("text"));
            format!("({lhs} {op} {})", typed(ctx, o))
        }
        (FilterOp::Between, FilterValue::Range(low, high)) => {
            let lhs = safe_cast(&ctx.text(field), cast.unwrap_or("text"));
            let (low, high) = (typed(ctx, low), typed(ctx, high));
            format!("({lhs} BETWEEN {low} AND {high})")
        }
        (FilterOp::Like, FilterValue::Pattern(p)) => {
            let p = ctx.bind(Bind::Text(safe_like(p)));
            format!("({} ILIKE {p} ESCAPE '\\')", ctx.text(field))
        }
        (FilterOp::Null, FilterValue::IsNull(is_null)) => {
            let not = if *is_null { "" } else { "NOT " };
            format!("({} IS {not}NULL)", ctx.text(field))
        }
        // The metadata crate pairs every operator with its value shape; anything else matches
        // nothing rather than guessing.
        _ => "FALSE".to_string(),
    }
}

/// The text operators over what the list of orders shows as «Número».
fn shown_number_sql(ctx: &mut Ctx, op: FilterOp, value: &FilterValue) -> String {
    const SHOWN: &str = "COALESCE(NULLIF(btrim(r.data ->> 'orderNumber'), ''), \
                         NULLIF(btrim(r.data ->> 'Name'), ''))";
    match (op, value) {
        (FilterOp::Eq, FilterValue::One(o)) => {
            format!("({SHOWN} = {})", ctx.bind(Bind::Text(operand_text(o))))
        }
        (FilterOp::In, FilterValue::Many(values)) => {
            let any = ctx.bind(Bind::TextList(values.iter().map(operand_text).collect()));
            format!("({SHOWN} = ANY({any}))")
        }
        (FilterOp::Like, FilterValue::Pattern(p)) => {
            let p = ctx.bind(Bind::Text(safe_like(p)));
            format!("({SHOWN} ILIKE {p} ESCAPE '\\')")
        }
        (FilterOp::Null, FilterValue::IsNull(is_null)) => {
            let not = if *is_null { "" } else { "NOT " };
            format!("({SHOWN} IS {not}NULL)")
        }
        _ => "FALSE".to_string(),
    }
}

fn node_sql(ctx: &mut Ctx, node: &Node, leaves: &[Leaf]) -> String {
    match node {
        Node::Leaf(n) => match n.checked_sub(1).and_then(|i| leaves.get(i)) {
            Some(leaf) => leaf_sql(ctx, leaf),
            None => "FALSE".to_string(),
        },
        Node::Group(logic, clauses) => {
            if clauses.is_empty() {
                return "TRUE".to_string();
            }
            let parts: Vec<String> = clauses.iter().map(|c| node_sql(ctx, c, leaves)).collect();
            let join = if *logic == Logic::And {
                " AND "
            } else {
                " OR "
            };
            format!("({})", parts.join(join))
        }
    }
}

fn search_sql(ctx: &mut Ctx, search: &Search<'_>) -> String {
    if search.fields.is_empty() {
        // Nothing to search in (e.g. no readable text field, S28): `q` matches nothing.
        return "FALSE".to_string();
    }
    let pattern = ctx.bind(Bind::Text(format!("%{}%", escape_like(search.text))));
    let any: Vec<String> = search
        .fields
        .iter()
        .map(|f| format!("{} ILIKE {pattern} ESCAPE '\\'", ctx.text(f)))
        .collect();
    format!("({})", any.join(" OR "))
}

const TS_FORMAT: &str = "'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'";

/// A sort expression, its text form (what a cursor stores) and the cast of a bound cursor value.
struct SortExpr {
    expr: String,
    text: String,
    cast: &'static str,
}

/// The join that names the records a lookup points to, and the name of the row's one. The
/// subquery aliases the table `r`, so the one visibility predicate applies to it as written.
fn names_join(
    ctx: &mut Ctx,
    n: usize,
    field: &str,
    object_id: Uuid,
    visibility: Visibility,
    order_numbers: bool,
) -> (String, String) {
    let id = ctx.text(field);
    let (user, write, owd) = visibility.args();
    let user = ctx.bind(Bind::Uuid(user));
    let write = ctx.bind(Bind::Bool(write));
    let owd = ctx.bind(Bind::Text(owd.to_string()));
    let visible = Visibility::sql(placeholder(&user), placeholder(&write), placeholder(&owd));
    let object = ctx.bind(Bind::Uuid(Some(object_id)));
    let number = if order_numbers {
        ", NULLIF(r.data ->> 'orderNumber', '')"
    } else {
        ""
    };
    let join = format!(
        " LEFT JOIN (SELECT r.id AS ref{n}_id, \
         COALESCE(NULLIF(r.data ->> 'Name', ''){number}) AS ref{n}_name \
         FROM custom_object_records r WHERE r.object_id = {object} AND r.deleted_at IS NULL \
         AND {visible}) ref{n} ON ref{n}.ref{n}_id = {}",
        safe_cast(&id, "uuid")
    );
    (join, format!("ref{n}.ref{n}_name"))
}

/// The number of a `$n` placeholder.
fn placeholder(p: &str) -> usize {
    p[1..].parse().unwrap_or_default()
}

/// Spanish alphabetical order: capitals and accents do not separate words, `ñ` follows `n`.
fn spanish(expr: &str) -> String {
    format!("({expr} COLLATE \"es-x-icu\")")
}

fn sort_expr(
    ctx: &mut Ctx,
    target: &SortTarget,
    orders: &[SortOrder],
    joins: &mut Vec<String>,
    chars: usize,
) -> SortExpr {
    let timestamp = |expr: String| SortExpr {
        text: format!("to_char({expr} AT TIME ZONE 'UTC', {TS_FORMAT})"),
        expr,
        cast: "timestamptz",
    };
    match target {
        SortTarget::Created => timestamp("r.created_at".into()),
        SortTarget::Updated => timestamp("r.updated_at".into()),
        SortTarget::Id => SortExpr {
            expr: "r.id".into(),
            text: "r.id::text".into(),
            cast: "uuid",
        },
        SortTarget::Field { name, kind } => {
            let measured = orders.iter().find_map(|o| match o {
                SortOrder::Lines { field, measure } if field == name => Some(*measure),
                _ => None,
            });
            if let Some(measure) = measured {
                return lines_expr(ctx, measure);
            }
            if matches!(kind, FieldKind::Lookup | FieldKind::Picklist) {
                return ordered_expr(ctx, name, *kind, orders, joins, chars);
            }
            let base = ctx.text(name);
            let typed = |cast: &'static str| {
                let expr = safe_cast(&base, cast);
                SortExpr {
                    text: format!("{expr}::text"),
                    expr,
                    cast,
                }
            };
            match target.ty() {
                SortType::Number => typed("numeric"),
                SortType::Boolean => typed("boolean"),
                SortType::Timestamp => timestamp(safe_cast(&base, "timestamptz")),
                _ if orders
                    .iter()
                    .any(|o| matches!(o, SortOrder::Number { field } if field == name)) =>
                {
                    text_expr(&order_number_or(&base), chars)
                }
                _ => text_expr(&base, chars),
            }
        }
    }
}

/// One number per order, read from its lines.
fn lines_expr(ctx: &mut Ctx, measure: Measure) -> SortExpr {
    const LINES: &str =
        "FROM order_items oi WHERE oi.order_id = r.id AND oi.tenant_id = r.tenant_id";
    let expr = match measure {
        Measure::Count => format!("(SELECT count(*)::numeric {LINES})"),
        Measure::Total => format!(
            "(SELECT CASE WHEN count(DISTINCT oi.currency) <= 1 \
             THEN COALESCE(sum(oi.qty::numeric * oi.unit_price_cents), 0) END {LINES})"
        ),
        Measure::Quantity(product) => {
            let p = ctx.bind(Bind::Uuid(Some(product)));
            format!("(SELECT sum(oi.qty)::numeric {LINES} AND oi.product_id = {p})")
        }
    };
    SortExpr {
        text: format!("{expr}::text"),
        expr,
        cast: "numeric",
    }
}

/// How much text orders a list, shared among its text keys: a cursor stores the values it pages
/// after, the whole of it is at most 4096 bytes of base64 and a character takes up to four.
const SORT_TEXT_CHARS: usize = 500;

/// How much of each text key of `sort` orders it.
fn chars_per_text_key(sort: &[SortSpec]) -> usize {
    let texts = sort.iter().filter(|s| s.target.ty() == SortType::Text);
    SORT_TEXT_CHARS / texts.count().max(1)
}

/// `ORD-<year>-<number>` with the number padded, so that it orders as a text; `else_` without one.
fn order_number_or(else_: &str) -> String {
    let part = |n: u8| format!("NULLIF(split_part(r.data ->> 'orderNumber', '-', {n}), '')");
    format!(
        "COALESCE({} || '-' || {} || '-' || lpad({}, 19, '0'), {else_})",
        part(1),
        part(2),
        part(3)
    )
}

/// An empty text is an empty value.
fn text_expr(base: &str, chars: usize) -> SortExpr {
    let text = format!("left(NULLIF({base}, ''), {chars})");
    SortExpr {
        expr: spanish(&text),
        text,
        cast: "text",
    }
}

/// A picklist or a lookup, ordered by what [`SortOrder`] says.
fn ordered_expr(
    ctx: &mut Ctx,
    name: &str,
    kind: FieldKind,
    orders: &[SortOrder],
    joins: &mut Vec<String>,
    chars: usize,
) -> SortExpr {
    let found = orders.iter().find(|o| match o {
        SortOrder::Options { field, .. } => kind == FieldKind::Picklist && field == name,
        SortOrder::Names { field, .. } => kind == FieldKind::Lookup && field == name,
        SortOrder::Number { .. } | SortOrder::Lines { .. } => false,
    });
    match found {
        Some(SortOrder::Options { values, .. }) => {
            let value = ctx.text(name);
            let options = ctx.bind(Bind::TextList(values.clone()));
            let expr = format!(
                "(CASE WHEN {value} <> '' THEN COALESCE(array_position({options}::text[], {value}), \
                 cardinality({options}::text[]) + 1)::numeric END)"
            );
            SortExpr {
                text: format!("{expr}::text"),
                expr,
                cast: "numeric",
            }
        }
        Some(SortOrder::Names {
            object_id,
            visibility,
            order_numbers,
            ..
        }) => {
            let (join, named) = names_join(
                ctx,
                joins.len(),
                name,
                *object_id,
                *visibility,
                *order_numbers,
            );
            joins.push(join);
            text_expr(&named, chars)
        }
        None | Some(SortOrder::Number { .. } | SortOrder::Lines { .. }) => {
            let cast = if kind == FieldKind::Lookup {
                "text"
            } else {
                "numeric"
            };
            SortExpr {
                expr: format!("NULL::{cast}"),
                text: "NULL::text".into(),
                cast,
            }
        }
    }
}

/// Rows strictly after `after` in the sort order. NULLs of a custom field sort LAST in both
/// directions, so "after a value" includes its NULLs and "after NULL" is only the tie on NULL.
/// Built-in keys of one direction (never NULL) use the row comparison the index serves.
fn keyset_sql(
    ctx: &mut Ctx,
    sort: &[SortSpec],
    exprs: &[SortExpr],
    after: &[Option<String>],
) -> String {
    let same_dir = sort.iter().all(|s| s.desc == sort[0].desc);
    if same_dir && sort.iter().all(|s| !s.target.nullable()) {
        let lhs: Vec<&str> = exprs.iter().map(|e| e.expr.as_str()).collect();
        let rhs: Vec<String> = exprs
            .iter()
            .zip(after)
            .map(|(e, v)| {
                format!(
                    "{}::{}",
                    ctx.bind(Bind::Text(v.clone().unwrap_or_default())),
                    e.cast
                )
            })
            .collect();
        let op = if sort[0].desc { "<" } else { ">" };
        return format!("(({}) {op} ({}))", lhs.join(", "), rhs.join(", "));
    }
    let mut disjuncts = Vec::new();
    for i in 0..sort.len() {
        let Some(value) = &after[i] else {
            continue; // nothing sorts after NULL within the same prefix
        };
        let mut terms = Vec::new();
        for j in 0..i {
            terms.push(match &after[j] {
                Some(v) => {
                    format!(
                        "{} = {}::{}",
                        exprs[j].expr,
                        ctx.bind(Bind::Text(v.clone())),
                        exprs[j].cast
                    )
                }
                None => format!("{} IS NULL", exprs[j].expr),
            });
        }
        let p = format!("{}::{}", ctx.bind(Bind::Text(value.clone())), exprs[i].cast);
        let cmp = if sort[i].desc { "<" } else { ">" };
        terms.push(if sort[i].target.nullable() {
            format!("({} {cmp} {p} OR {} IS NULL)", exprs[i].expr, exprs[i].expr)
        } else {
            format!("{} {cmp} {p}", exprs[i].expr)
        });
        disjuncts.push(format!("({})", terms.join(" AND ")));
    }
    if disjuncts.is_empty() {
        "FALSE".to_string()
    } else {
        format!("({})", disjuncts.join(" OR "))
    }
}

/// The filters of the statement: object, live rows, visibility, tree, search. `$4` is the object.
fn where_sql(q: &ListQuery<'_>, ctx: &mut Ctx) -> String {
    let object = ctx.bind(Bind::Uuid(Some(q.object_id)));
    let mut parts = vec![
        format!("r.object_id = {object}"),
        if q.deleted {
            "r.deleted_at IS NOT NULL".to_string()
        } else {
            "r.deleted_at IS NULL".to_string()
        },
        Visibility::sql(1, 2, 3),
    ];
    parts.push(node_sql(ctx, q.tree, q.leaves));
    if let Some(product) = q.product_id {
        // EXISTS, not a JOIN: an order with the product on two lines is still one row.
        let p = ctx.bind(Bind::Uuid(Some(product)));
        parts.push(format!(
            "EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = r.id \
             AND oi.tenant_id = r.tenant_id AND oi.product_id = {p})"
        ));
    }
    if q.low_stock {
        parts.push(crate::sellium_panel::low_stock_condition());
    }
    if let Some(s) = q.search.as_ref().map(|s| search_sql(ctx, s)) {
        parts.push(s);
    }
    parts.join(" AND ")
}

/// Builds the page statement (and the count when asked). `INVALID_CURSOR` when the cursor values
/// do not fit the sort.
pub fn build(q: &ListQuery<'_>) -> Result<Built, ListError> {
    if let Some(after) = q.after.filter(|_| !q.deleted) {
        validate_values(q.sort, after)?;
    }
    let mut ctx = Ctx::new(q.visibility);
    let mut where_ = where_sql(q, &mut ctx);
    let bin_sort = [];
    let sort_specs: &[SortSpec] = if q.deleted { &bin_sort } else { q.sort };
    let mut joins = Vec::new();
    let chars = chars_per_text_key(sort_specs);
    let exprs: Vec<SortExpr> = sort_specs
        .iter()
        .map(|s| sort_expr(&mut ctx, &s.target, q.orders, &mut joins, chars))
        .collect();
    if let Some(after) = q.after.filter(|_| !q.deleted) {
        where_.push_str(" AND ");
        where_.push_str(&keyset_sql(&mut ctx, q.sort, &exprs, after));
    }
    let texts: Vec<&str> = exprs.iter().map(|e| e.text.as_str()).collect();
    let mut order: Vec<String> = sort_specs
        .iter()
        .zip(&exprs)
        .map(|(s, e)| {
            let dir = if s.desc { "DESC" } else { "ASC" };
            let nulls = if s.target.nullable() {
                " NULLS LAST"
            } else {
                ""
            };
            format!("{} {dir}{nulls}", e.expr)
        })
        .collect();
    if q.deleted {
        order = vec!["r.deleted_at DESC".to_string(), "r.id DESC".to_string()];
    }
    let (limit, offset, keyset) = match q.paging {
        Paging::Cursor { limit } => (limit + 1, None, true),
        Paging::Offset { limit, offset } => (limit, Some(offset), false),
    };
    let limit_p = ctx.bind(Bind::Int(limit));
    let offset_sql = offset.map_or(String::new(), |o| {
        format!(" OFFSET {}", ctx.bind(Bind::Int(o)))
    });
    let sql = format!(
        "SELECT {RECORD_COLS}, ARRAY[{}]::text[] AS sort_vals FROM custom_object_records r{} \
         WHERE {where_} ORDER BY {} LIMIT {limit_p}{offset_sql}",
        texts.join(", "),
        joins.concat(),
        order.join(", ")
    );
    let page = Statement {
        sql,
        binds: ctx.binds,
    };
    let count = (q.total || !keyset).then(|| {
        let mut ctx = Ctx::new(q.visibility);
        let where_ = where_sql(q, &mut ctx);
        Statement {
            sql: format!("SELECT count(*) FROM custom_object_records r WHERE {where_}"),
            binds: ctx.binds,
        }
    });
    Ok(Built {
        page,
        count,
        limit: match q.paging {
            Paging::Cursor { limit } | Paging::Offset { limit, .. } => limit,
        },
        keyset,
    })
}

#[derive(FromRow)]
struct ListRow {
    #[sqlx(flatten)]
    record: RecordRow,
    sort_vals: Vec<Option<String>>,
}

/// One page.
#[derive(Debug)]
pub struct ListPage {
    pub rows: Vec<RecordRow>,
    /// Cursor mode: the sort values of the last row when more rows follow.
    pub next: Option<Vec<Option<String>>>,
    pub total: Option<i64>,
}

fn bind_all<'q, O>(
    mut q: sqlx::query::QueryAs<'q, sqlx::Postgres, O, sqlx::postgres::PgArguments>,
    binds: &'q [Bind],
) -> sqlx::query::QueryAs<'q, sqlx::Postgres, O, sqlx::postgres::PgArguments> {
    for b in binds {
        q = match b {
            Bind::Uuid(v) => q.bind(*v),
            Bind::Bool(v) => q.bind(*v),
            Bind::Text(v) => q.bind(v.as_str()),
            Bind::TextList(v) => q.bind(v.as_slice()),
            Bind::Int(v) => q.bind(*v),
        };
    }
    q
}

impl TenantTx {
    /// Runs a [`build`] result. A statement whose parameters Postgres rejects (a data exception,
    /// see [`StoreError::is_data_exception`]) is the caller's to map to a 422.
    pub async fn list_records(&mut self, built: &Built) -> Result<ListPage, StoreError> {
        // The visibility predicate makes the planner's cost estimate huge, which switches the
        // JIT on: compiling it took ~450 ms for a query that runs in ~2 ms (measured, ADR-0001
        // D31). Transaction-local, so nothing else is affected.
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        let rows: Vec<ListRow> = bind_all(
            sqlx::query_as(&built.page.sql).persistent(false),
            &built.page.binds,
        )
        .fetch_all(&mut **self)
        .await?;
        let total = match &built.count {
            Some(c) => {
                let (n,): (i64,) = bind_all(sqlx::query_as(&c.sql).persistent(false), &c.binds)
                    .fetch_one(&mut **self)
                    .await?;
                Some(n)
            }
            None => None,
        };
        let mut rows = rows;
        let mut next = None;
        if built.keyset && rows.len() as i64 > built.limit {
            rows.truncate(built.limit as usize);
            next = rows.last().map(|r| r.sort_vals.clone());
        }
        Ok(ListPage {
            rows: rows.into_iter().map(|r| r.record).collect(),
            next,
            total,
        })
    }
}

#[cfg(test)]
mod tests;
