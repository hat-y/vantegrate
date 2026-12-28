//! What a load would do, row by row: the review's answer and, computed again inside the saving
//! transaction, what is written. Values are checked by the record rules of the form
//! (`records::prepare_create` / `prepare_patch`, the e-mail and «Ajustar stock» rules); the save
//! then writes through the record create and update themselves.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;
use vantegrate_core_metadata::field_types::FieldKind;
use vantegrate_core_metadata::records::{self, RecordError, RecordField, payload_key};
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::custom_objects::ObjectRow;
use vantegrate_core_store::records::{AccessMode, Visibility, record_visibility_predicate};
use vantegrate_core_store::sellium_imports::{MatchKey, Matched, name_key, similar_name_key};
use vantegrate_core_types::grants::{Action, ResourceType};
use vantegrate_core_types::sellium_import::{
    ImportCategoryDto, ImportProblemDto, ImportRowDto, ImportSummaryDto,
};

use super::columns::{self, Decimals, Target, TargetKind};
use super::read::{HEADER_WINDOW, Row, Sheet};
use crate::capability::Principal;
use crate::custom_fields::field_list;
use crate::custom_objects::load_by_api_name;
use crate::error::ApiError;
use crate::permission_sets::internal;
use crate::records::field_allowed;
use crate::sellium_export::option_label;

pub(crate) const PRODUCT: &str = "Product";
pub(crate) const CUSTOMER: &str = "Customer";
pub(crate) const CATEGORY: &str = "Category";
pub(crate) const UPDATE: &str = "update";
pub(crate) const SKIP: &str = "skip";
const SKU: &str = "sku";
const EMAIL: &str = "email";
const IDENTIFICATION: &str = "identificacion";
const CURRENCY: &str = "currency";
const NAME: &str = "Name";

/// What the person chose and corrected, kept with the draft.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct Setup {
    pub sheet: usize,
    /// Row number (from 1) of the titles.
    pub header_row: u32,
    /// Column index (from 0) -> field.
    pub mapping: BTreeMap<u32, String>,
    pub on_existing: String,
    /// Products without a code are the existing one of the same name.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub match_by_name: bool,
    /// Row number -> field -> the corrected text (`None`: emptied).
    #[serde(default)]
    pub corrections: BTreeMap<u32, BTreeMap<String, Option<String>>>,
    #[serde(default)]
    pub left_out: BTreeSet<u32>,
    /// The conversation of VantiOS that made the draft, and the file it came from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachment: Option<Uuid>,
    /// The rows with a problem in the file as it came: the ones the chat may change.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub open: BTreeSet<u32>,
    /// The columns and the name matching `open` was worked out with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_for: Option<(BTreeMap<u32, String>, bool)>,
    /// Required fields that had a column and were left without: meanwhile the chat neither
    /// opens nor tells any row.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub lost: BTreeSet<String>,
    /// Rows with a problem only since a change of the chat: what they say is not told.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub untold: BTreeSet<u32>,
    /// The corrected cells, the last one changed at the end.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recent: Vec<(u32, String)>,
}

/// What the person may do with the object, and what its fields are to them.
pub(crate) struct Context {
    pub object: ObjectRow,
    pub fields: Vec<RecordField>,
    pub targets: Vec<Target>,
    pub can_create: bool,
    pub can_edit: bool,
    pub can_create_categories: bool,
    /// Normalized name -> id of the categories the person reads; `None` without `read` on them.
    categories: Option<HashMap<String, Uuid>>,
}

impl Context {
    pub fn target(&self, name: &str) -> Option<&Target> {
        self.targets.iter().find(|t| t.key == name)
    }
}

fn kind_of(name: &str, standard: bool, kind: &str, config: &Value) -> Option<TargetKind> {
    Some(match FieldKind::parse(kind)? {
        // Only the platform's amounts: a company's «…Cents» field is a plain number.
        FieldKind::Number if standard && name.ends_with("Cents") => TargetKind::Money,
        FieldKind::Number if name == "stock" || name == "minStock" => TargetKind::Count,
        FieldKind::Number => TargetKind::Number,
        FieldKind::Date => TargetKind::Date,
        FieldKind::Boolean => TargetKind::Boolean,
        FieldKind::Picklist => TargetKind::Picklist,
        FieldKind::Lookup if config.get("objectApiName")?.as_str()? == CATEGORY => {
            TargetKind::Category
        }
        FieldKind::Text | FieldKind::Link => TargetKind::Text,
        FieldKind::Lookup | FieldKind::Image => return None,
    })
}

pub(crate) async fn context(
    tx: &mut TenantTx,
    principal: &Principal,
    api_name: &str,
) -> Result<Context, ApiError> {
    let object = load_by_api_name(tx, api_name).await?;
    let can = |action| {
        principal
            .require(ResourceType::Object, &object.permission_resource, action)
            .is_ok()
    };
    if !object.is_active || !can(Action::Read) || !(can(Action::Create) || can(Action::Edit)) {
        return Err(ApiError::forbidden(
            "Para traer registros necesitás ver y además crear o editar este objeto. No se guardó \
             nada.",
        ));
    }
    let (can_create, can_edit) = (can(Action::Create), can(Action::Edit));
    let mut described = field_list(tx, &object, true).await?;
    crate::objects::describe(tx, principal, &object, &mut described).await?;
    described.items.sort_by_key(|f| f.display_order);
    let targets: Vec<Target> = described
        .items
        .iter()
        .filter(|f| f.editable == Some(true))
        .filter_map(|f| {
            let name = payload_key(&f.api_name);
            if name == "slug" || name == "imageKeys" {
                return None;
            }
            let kind = kind_of(name, f.is_standard, &f.kind, &f.config)?;
            let options = f
                .config
                .get("options")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|o| o.as_str().or_else(|| o.get("value")?.as_str()))
                .map(|v| (v.to_string(), option_label(&f.config, v)))
                .collect();
            Some(Target {
                key: name.to_string(),
                label: f.label.clone(),
                kind,
                required: f.required && f.default_value.is_null(),
                options,
            })
        })
        .collect();
    let mut fields = tx
        .record_fields(object.id)
        .await
        .map_err(|e| internal(&e))?;
    crate::records::apply_tenant_currency(tx, &object, &mut fields).await?;
    // The slug of a category is the server's to write, as in the form: nobody is asked for it.
    crate::records::server_written(&object, &mut fields);
    let mut categories = None;
    let mut can_create_categories = false;
    if targets.iter().any(|t| t.kind == TargetKind::Category) {
        let category = load_by_api_name(tx, CATEGORY).await?;
        if category.is_active && crate::records::may_read(principal, &category) {
            let visibility = record_visibility_predicate(
                principal.user.id,
                &principal.capabilities,
                &category,
                AccessMode::Read,
            );
            let names = tx
                .all_record_names(category.id, visibility)
                .await
                .map_err(|e| internal(&e))?;
            let mut map = HashMap::new();
            for (id, name) in names {
                map.entry(columns::normalize(&name)).or_insert(id);
            }
            categories = Some(map);
            can_create_categories = principal
                .require(
                    ResourceType::Object,
                    &category.permission_resource,
                    Action::Create,
                )
                .is_ok()
                && field_allowed(&principal.capabilities, &category, NAME, Action::Edit);
        }
    }
    Ok(Context {
        object,
        fields,
        targets,
        can_create,
        can_edit,
        can_create_categories,
        categories,
    })
}

/// The rows under the titles.
pub(crate) fn data_rows(sheet: &Sheet, header_row: u32) -> impl Iterator<Item = &Row> {
    sheet.rows.iter().filter(move |r| r.n > header_row)
}

/// The row of the titles: among the first ones, the one that names most fields.
pub(crate) fn detect_header(object: &str, sheet: &Sheet, targets: &[Target]) -> u32 {
    let window = sheet.rows.iter().take(HEADER_WINDOW);
    let score = |row: &Row| {
        let titles: Vec<String> = row.cells.iter().map(columns::text_of).collect();
        columns::recognise(object, &titles, targets)
            .iter()
            .flatten()
            .count()
    };
    let mut best: Option<(usize, u32)> = None;
    for row in window.clone() {
        let found = score(row);
        if found > best.map_or(0, |b| b.0) {
            best = Some((found, row.n));
        }
    }
    best.map(|b| b.1)
        .or_else(|| {
            window
                .clone()
                .find(|r| r.cells.iter().filter(|c| c.is_string()).count() > 1)
                .map(|r| r.n)
        })
        .or_else(|| sheet.rows.first().map(|r| r.n))
        .unwrap_or(1)
}

/// The titles of the chosen row, one per column that has a title or data.
pub(crate) fn titles(sheet: &Sheet, header_row: u32) -> Vec<String> {
    let header = sheet.rows.iter().find(|r| r.n == header_row);
    let width = sheet
        .rows
        .iter()
        .filter(|r| r.n >= header_row)
        .map(|r| r.cells.len())
        .max()
        .unwrap_or(0);
    (0..width)
        .map(|i| {
            header
                .and_then(|r| r.cells.get(i))
                .map(columns::text_of)
                .unwrap_or_default()
        })
        .collect()
}

/// «Columna C» for one without a title.
pub(crate) fn title_of(titles: &[String], index: usize) -> String {
    match titles.get(index).filter(|t| !t.is_empty()) {
        Some(title) => title.clone(),
        None => {
            let mut n = index;
            let mut letters = String::new();
            loop {
                letters.insert(0, char::from(b'A' + (n % 26) as u8));
                if n < 26 {
                    break;
                }
                n = n / 26 - 1;
            }
            format!("Columna {letters}")
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Act {
    New,
    Update,
    Unchanged,
    Skip,
    Problem,
    LeftOut,
}

impl Act {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::New => "new",
            Self::Update => "update",
            Self::Unchanged => "unchanged",
            Self::Skip => SKIP,
            Self::Problem => "problem",
            Self::LeftOut => "leftOut",
        }
    }
}

pub(crate) struct Planned {
    pub n: u32,
    pub act: Act,
    pub texts: BTreeMap<String, String>,
    pub problems: Vec<ImportProblemDto>,
    pub warnings: Vec<ImportProblemDto>,
    /// The record it updates.
    pub record: Option<Uuid>,
    /// The `data` of the create or the update.
    pub input: Map<String, Value>,
    /// The category to create for it, and the field it goes in.
    pub new_category: Option<(String, String)>,
    /// The rows it is the same product as, when looked up by name.
    pub clashes: Vec<u32>,
}

impl Planned {
    /// Something of it will be saved and is for the person to look at.
    pub fn warned(&self) -> bool {
        !self.warnings.is_empty() && matches!(self.act, Act::New | Act::Update)
    }

    pub fn dto(&self) -> ImportRowDto {
        ImportRowDto {
            row: self.n,
            action: self.act.as_str().to_string(),
            values: self.texts.clone(),
            problems: self.problems.clone(),
            warnings: (!self.warnings.is_empty()).then(|| self.warnings.clone()),
        }
    }
}

pub(crate) struct Plan {
    pub rows: Vec<Planned>,
    /// What concerns the whole file.
    pub problems: Vec<String>,
    /// Rows to save that no code, identification or e-mail tells apart.
    pub without_code: u32,
}

impl Plan {
    pub fn summary(&self) -> ImportSummaryDto {
        let count = |act| self.rows.iter().filter(|r| r.act == act).count() as u32;
        ImportSummaryDto {
            total: self.rows.len() as u32,
            new: count(Act::New),
            update: count(Act::Update),
            unchanged: count(Act::Unchanged),
            skipped: count(Act::Skip),
            problems: count(Act::Problem),
            left_out: count(Act::LeftOut),
            warnings: Some(self.rows.iter().filter(|r| r.warned()).count() as u32)
                .filter(|n| *n > 0),
        }
    }

    pub fn new_categories(&self) -> Vec<ImportCategoryDto> {
        let mut out: Vec<ImportCategoryDto> = Vec::new();
        let mut at = HashMap::new();
        for row in &self.rows {
            if !matches!(row.act, Act::New | Act::Update) {
                continue;
            }
            let Some((_, name)) = &row.new_category else {
                continue;
            };
            let i = *at.entry(columns::normalize(name)).or_insert_with(|| {
                out.push(ImportCategoryDto {
                    name: name.clone(),
                    rows: 0,
                });
                out.len() - 1
            });
            out[i].rows += 1;
        }
        out
    }
}

/// A value as two rows are compared for being the same record (migration 0090).
pub(super) fn comparable(field: &str, raw: &str) -> Option<String> {
    let out = if field == IDENTIFICATION {
        let out: String = raw
            .to_lowercase()
            .chars()
            .filter(|c| c.is_alphanumeric())
            .collect();
        if out.chars().all(|c| c == '0') || out == "sn" || out == "na" {
            return None;
        }
        out
    } else {
        raw.trim().to_lowercase()
    };
    (!out.is_empty()).then_some(out)
}

fn of_value(field: &str, value: Option<&Value>) -> Option<String> {
    comparable(field, value?.as_str()?)
}

fn match_fields(object: &str) -> &'static [(&'static str, MatchKey)] {
    match object {
        PRODUCT => &[(SKU, MatchKey::Sku)],
        // No code: a category is found by its name (see `by_name`).
        CATEGORY => &[],
        _ => &[
            (IDENTIFICATION, MatchKey::Identification),
            (EMAIL, MatchKey::Email),
        ],
    }
}

/// The fields existing records are found by.
pub(crate) fn matches_by(object: &str) -> Vec<&'static str> {
    if object == CATEGORY {
        return vec![NAME];
    }
    match_fields(object).iter().map(|(f, _)| *f).collect()
}

/// A row read into values, before it is known what it does.
struct ReadRow {
    n: u32,
    texts: BTreeMap<String, String>,
    input: Map<String, Value>,
    problems: Vec<ImportProblemDto>,
    /// Saved as said, but for the person to look at.
    warnings: Vec<ImportProblemDto>,
    /// Its name does not tell which product it is: not being able to create is not why.
    unsure: bool,
    /// See [`Planned::clashes`].
    clashes: Vec<u32>,
}

struct Titles<'a> {
    context: &'a Context,
    by_field: HashMap<&'a str, String>,
}

impl Titles<'_> {
    fn column(&self, field: &str) -> String {
        self.by_field.get(field).cloned().unwrap_or_else(|| {
            self.context
                .target(field)
                .map_or_else(|| field.to_string(), |t| t.label.clone())
        })
    }

    fn problem(
        &self,
        texts: &BTreeMap<String, String>,
        field: &str,
        message: impl Into<String>,
    ) -> ImportProblemDto {
        ImportProblemDto {
            field: Some(field.to_string()),
            column: self.column(field),
            value: texts.get(field).cloned().unwrap_or_default(),
            message: message.into(),
        }
    }

    fn record_error(
        &self,
        texts: &BTreeMap<String, String>,
        e: RecordError,
    ) -> Vec<ImportProblemDto> {
        e.issues
            .into_iter()
            .map(|issue| {
                let field = issue.pointer.trim_start_matches("/data/");
                self.problem(texts, field, columns::spanish(&issue.message))
            })
            .collect()
    }
}

fn read_rows(titles: &Titles<'_>, sheet: &Sheet, setup: &Setup) -> Vec<ReadRow> {
    let context = titles.context;
    let rows: Vec<&Row> = data_rows(sheet, setup.header_row).collect();
    let styles: HashMap<u32, Decimals> = setup
        .mapping
        .keys()
        .map(|c| {
            let cells = rows.iter().filter_map(|r| r.cells.get(*c as usize));
            (*c, columns::decimals_of(cells))
        })
        .collect();
    let empty = BTreeMap::new();
    rows.iter()
        .map(|row| {
            // Field -> (text, the style of its column).
            let mut cells: BTreeMap<String, (String, Decimals)> = BTreeMap::new();
            // Fields whose value is a number cell of the workbook.
            let mut numbers: BTreeSet<&str> = BTreeSet::new();
            for (column, field) in &setup.mapping {
                let cell = row.cells.get(*column as usize).unwrap_or(&Value::Null);
                // A number of a workbook is written with a point whatever its column says.
                if cell.is_number() {
                    numbers.insert(field);
                }
                let style = if cell.is_number() {
                    Decimals::Point
                } else {
                    styles.get(column).copied().unwrap_or(Decimals::Comma)
                };
                cells.insert(field.clone(), (columns::text_of(cell), style));
            }
            for (field, value) in setup.corrections.get(&row.n).unwrap_or(&empty) {
                // A corrected text is written the Argentine way unless it says otherwise.
                let value = value.clone().unwrap_or_default();
                let style = columns::decimals_of([Value::String(value.clone())].iter());
                numbers.remove(field.as_str());
                cells.insert(field.clone(), (value, style));
            }
            let mut out = ReadRow {
                n: row.n,
                texts: cells
                    .iter()
                    .filter(|(_, (text, _))| !text.trim().is_empty())
                    .map(|(field, (text, _))| (field.clone(), text.trim().to_string()))
                    .collect(),
                input: Map::new(),
                problems: Vec::new(),
                warnings: Vec::new(),
                unsure: false,
                clashes: Vec::new(),
            };
            let mut currency = None;
            for (field, (text, style)) in &cells {
                if text.trim().is_empty() {
                    continue;
                }
                let Some(target) = context.target(field) else {
                    continue;
                };
                let stored = numbers.contains(field.as_str());
                match columns::parse(target, text, *style, stored) {
                    Ok(parsed) => {
                        if !stored
                            && matches!(target.kind, TargetKind::Money | TargetKind::Number)
                            && columns::reads_two_ways(text, *style)
                        {
                            let message = columns::two_ways(target.kind, &parsed.value, text);
                            out.warnings
                                .push(titles.problem(&out.texts, field, message));
                        }
                        currency = currency.or(parsed.currency);
                        out.input.insert(field.clone(), parsed.value);
                    }
                    Err(message) => out
                        .problems
                        .push(titles.problem(&out.texts, field, message)),
                }
            }
            // A price written with its symbol says its currency.
            if let Some(code) = currency
                && context.target(CURRENCY).is_some()
                && !out.input.contains_key(CURRENCY)
            {
                out.input
                    .insert(CURRENCY.into(), Value::String(code.into()));
            }
            out
        })
        .collect()
}

type Found = HashMap<&'static str, HashMap<usize, Vec<Matched>>>;

/// Whether some rows of this load are found by their name: categories always.
fn names_count(context: &Context, setup: &Setup) -> bool {
    context.object.api_name == CATEGORY
        || (setup.match_by_name && context.object.api_name == PRODUCT)
}

/// A row that is found by its name.
fn by_name(context: &Context, setup: &Setup, row: &ReadRow) -> bool {
    names_count(context, setup) && !row.input.contains_key(SKU)
}

/// The live records each identifying value of the file names.
async fn look_up(
    tx: &mut TenantTx,
    principal: &Principal,
    context: &Context,
    setup: &Setup,
    rows: &[ReadRow],
) -> Result<Found, ApiError> {
    let visibility = |mode| -> Visibility {
        record_visibility_predicate(
            principal.user.id,
            &principal.capabilities,
            &context.object,
            mode,
        )
    };
    let mut out = Found::new();
    for (field, by) in match_fields(&context.object.api_name) {
        let (at, values): (Vec<usize>, Vec<String>) = rows
            .iter()
            .enumerate()
            .filter_map(|(i, r)| Some((i, r.input.get(*field)?.as_str()?.to_string())))
            .unzip();
        let mut found: HashMap<usize, Vec<Matched>> = HashMap::new();
        if !values.is_empty() {
            let matched = tx
                .match_records(
                    context.object.id,
                    *by,
                    &values,
                    visibility(AccessMode::Read),
                    visibility(AccessMode::Write),
                )
                .await
                .map_err(|e| internal(&e))?;
            for m in matched {
                found.entry(at[m.at as usize]).or_default().push(m);
            }
        }
        out.insert(*field, found);
    }
    // Each name is asked once, however many rows say it.
    let mut names: Vec<String> = Vec::new();
    let mut rows_of: Vec<Vec<usize>> = Vec::new();
    let mut known: HashMap<String, usize> = HashMap::new();
    for (i, row) in rows.iter().enumerate() {
        let name = row.input.get(NAME).and_then(Value::as_str);
        let Some(name) = name.filter(|_| by_name(context, setup, row)) else {
            continue;
        };
        let at = *known.entry(name_key(name)).or_insert_with(|| {
            names.push(name.to_string());
            rows_of.push(Vec::new());
            names.len() - 1
        });
        rows_of[at].push(i);
    }
    if !names.is_empty() {
        let mut found: HashMap<usize, Vec<Matched>> = HashMap::new();
        for m in tx
            .match_names(
                context.object.id,
                &names,
                visibility(AccessMode::Read),
                visibility(AccessMode::Write),
            )
            .await
            .map_err(|e| internal(&e))?
        {
            for row in &rows_of[m.at as usize] {
                found.entry(*row).or_default().push(m.clone());
            }
        }
        out.insert(NAME, found);
    }
    Ok(out)
}

fn data_of(raw: &str) -> Map<String, Value> {
    serde_json::from_str(raw).unwrap_or_default()
}

/// A category named similarly, by its name only for who may read it.
fn similar_category(found: &Matched, may_read_name: bool) -> Cow<'static, str> {
    match named_like(found, may_read_name) {
        Some(name) => format!(
            "Hay una categoría con un nombre parecido («{name}»), con ñ donde este tiene n o al \
             revés: no sé si es la misma. Escribilo igual si es esa o dejá la fila afuera."
        )
        .into(),
        None => "Hay una categoría con un nombre parecido que no podés ver: cambiá el nombre o \
                 dejá la fila afuera."
            .into(),
    }
}

/// The name of a record found, clipped, for who may read it.
fn named_like(found: &Matched, may_read_name: bool) -> Option<String> {
    let name = data_of(&found.data)
        .get(NAME)
        .and_then(Value::as_str)
        .map(|n| n.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|_| found.readable && may_read_name)?;
    Some(columns::visible(&name).chars().take(60).collect())
}

type Match<'a> = Result<Option<&'a Matched>, (&'static str, Cow<'static, str>)>;

/// A product named similarly, by its name only for who may read it.
fn similar_product(found: &Matched, may_read_name: bool) -> Cow<'static, str> {
    match named_like(found, may_read_name) {
        Some(name) => format!(
            "Hay un producto con un nombre parecido («{name}»), con ñ donde este tiene n o al \
                 revés: no sé si es el mismo. Escribilo igual si es ese, poné su código o dejá la \
                 fila afuera."
        )
        .into(),
        None => "Hay un producto con un nombre parecido que no podés ver: cambiá el nombre o poné \
                 un código."
            .into(),
    }
}

/// The record a row names, or why it cannot be told.
fn existing<'a>(
    context: &Context,
    row: &ReadRow,
    at: usize,
    found: &'a Found,
    may_read_name: bool,
) -> Match<'a> {
    let of = |field| {
        found
            .get(field)
            .and_then(|f: &HashMap<usize, Vec<Matched>>| f.get(&at))
            .map(Vec::as_slice)
            .unwrap_or_default()
    };
    if context.object.api_name == CATEGORY {
        let (same, similar): (Vec<&Matched>, Vec<&Matched>) =
            of(NAME).iter().partition(|m| m.exact);
        return match same[..] {
            [] => match similar.first() {
                None => Ok(None),
                Some(one) => Err((NAME, similar_category(one, may_read_name))),
            },
            [one] if one.readable => Ok(Some(one)),
            [_] => Err((
                NAME,
                "Ya hay una categoría con ese nombre que no podés ver: cambiá el nombre o dejá la \
                 fila afuera."
                    .into(),
            )),
            _ => Err((
                NAME,
                "Hay varias categorías con ese nombre: no sé cuál es. Dejá la fila afuera.".into(),
            )),
        };
    }
    if context.object.api_name == PRODUCT {
        // Only asked of rows without a code: see `look_up`.
        if !row.input.contains_key(SKU) {
            let (same, similar): (Vec<&Matched>, Vec<&Matched>) =
                of(NAME).iter().partition(|m| m.exact);
            return match same[..] {
                [] => match similar.first() {
                    None => Ok(None),
                    Some(one) => Err((NAME, similar_product(one, may_read_name))),
                },
                [one] if one.readable => Ok(Some(one)),
                [_] => Err((
                    NAME,
                    "Ya hay un producto con ese nombre que no podés ver: cambiá el nombre o poné un código."
                        .into(),
                )),
                _ => Err((
                    NAME,
                    "Hay varios productos con ese nombre: no sé cuál es. Poné su código o dejá la fila afuera."
                        .into(),
                )),
            };
        }
        return match of(SKU) {
            [] => Ok(None),
            [one] if one.readable => Ok(Some(one)),
            [_] => Err((
                SKU,
                "Ese código ya lo tiene un producto que no podés ver: usá otro.".into(),
            )),
            _ => Err((
                SKU,
                "Hay varios productos con ese código: corregí antes el repetido en la lista."
                    .into(),
            )),
        };
    }
    // Customers: by identification, else by e-mail. One the person does not see is nobody's.
    let readable = |field| of(field).iter().filter(|m| m.readable).collect::<Vec<_>>();
    let by_identification = readable(IDENTIFICATION);
    let (field, matched) = if by_identification.is_empty() {
        let mut by_email = readable(EMAIL);
        // Another identification is another customer, whatever the address.
        if row.input.contains_key(IDENTIFICATION) {
            by_email.retain(|m| {
                of_value(IDENTIFICATION, data_of(&m.data).get(IDENTIFICATION)).is_none()
            });
        }
        (EMAIL, by_email)
    } else {
        (IDENTIFICATION, by_identification)
    };
    match matched.as_slice() {
        [] => Ok(None),
        [one] => Ok(Some(*one)),
        _ => Err((
            field,
            "Hay varios clientes con ese dato: no sé cuál actualizar. Dejá la fila afuera o \
             corregila."
                .into(),
        )),
    }
}

pub(crate) async fn build(
    tx: &mut TenantTx,
    principal: &Principal,
    context: &Context,
    sheet: &Sheet,
    setup: &Setup,
) -> Result<Plan, ApiError> {
    let header = titles(sheet, setup.header_row);
    let named = Titles {
        context,
        by_field: setup
            .mapping
            .iter()
            .map(|(c, f)| (f.as_str(), title_of(&header, *c as usize)))
            .collect(),
    };
    let read = read_rows(&named, sheet, setup);
    let found = look_up(tx, principal, context, setup, &read).await?;
    let may_read_name = field_allowed(&principal.capabilities, &context.object, NAME, Action::Read);
    // The rows of each name and of those alike, with the name as compared, and the products
    // other rows already are by their code.
    let mut named_rows: HashMap<String, Vec<(u32, String)>> = HashMap::new();
    let mut taken: HashMap<Uuid, Vec<u32>> = HashMap::new();
    let categories = context.object.api_name == CATEGORY;
    if names_count(context, setup) {
        for (at, row) in read.iter().enumerate() {
            if setup.left_out.contains(&row.n) {
                continue;
            }
            if let Some(name) = row.input.get(NAME).and_then(Value::as_str) {
                named_rows
                    .entry(similar_name_key(name))
                    .or_default()
                    .push((row.n, name_key(name)));
            }
            if row.input.contains_key(SKU)
                && let Ok(Some(matched)) = existing(context, row, at, &found, may_read_name)
            {
                taken.entry(matched.id).or_default().push(row.n);
            }
        }
    }
    // The first row of each identifying value: a second one is the same record twice.
    let mut seen: HashMap<(&str, String), u32> = HashMap::new();
    let mut rows = Vec::with_capacity(read.len());
    for (at, mut row) in read.into_iter().enumerate() {
        if !setup.left_out.contains(&row.n) {
            for (field, _) in match_fields(&context.object.api_name) {
                let Some(value) = of_value(field, row.input.get(*field)) else {
                    continue;
                };
                match seen.get(&(*field, value.clone())) {
                    Some(first) => {
                        let message = format!(
                            "Está repetido: ya aparece en la fila {first}. Corregilo o dejá una \
                             sola de las dos."
                        );
                        row.problems.push(named.problem(&row.texts, field, message));
                        break;
                    }
                    None => {
                        seen.insert((*field, value), row.n);
                    }
                }
            }
        }
        let mut matched = existing(context, &row, at, &found, may_read_name);
        let named_by = by_name(context, setup, &row);
        if named_by && !setup.left_out.contains(&row.n) {
            let name = row.input.get(NAME).and_then(Value::as_str);
            let (same_name, similar_name): (Vec<_>, Vec<_>) = name
                .and_then(|name| named_rows.get(&similar_name_key(name)))
                .into_iter()
                .flatten()
                // Of two categories of one name, the first is taken and the second is said.
                .filter(|(n, _)| if categories { *n < row.n } else { *n != row.n })
                .partition(|(_, other)| name.is_some_and(|name| name_key(name) == *other));
            let same_code: &[u32] = match &matched {
                Ok(Some(m)) => taken.get(&m.id).map_or(&[], Vec::as_slice),
                _ => &[],
            };
            let other = same_name.first();
            let by_code = same_code.first();
            let alike = similar_name.first();
            row.clashes = same_name
                .iter()
                .chain(&similar_name)
                .map(|(n, _)| *n)
                .chain(same_code.iter().copied())
                .collect();
            let said = match (other, by_code, alike) {
                (Some((n, _)), ..) if categories => Some(format!(
                    "Está repetido: ya aparece en la fila {n}. Corregilo o dejá una sola de las dos."
                )),
                (None, _, Some((n, _))) if categories => Some(format!(
                    "La fila {n} tiene un nombre parecido, con ñ donde este tiene n o al revés: no \
                     sé si es la misma. Dejá una sola."
                )),
                (Some((n, _)), ..) => Some(format!(
                    "La fila {n} tiene el mismo nombre: no sé cuál es. Dejá una sola o poné sus códigos."
                )),
                (None, Some(n), _) => Some(format!(
                    "Ese producto ya está en la fila {n}, por su código. Dejá una sola de las dos."
                )),
                (None, None, Some((n, _))) => Some(format!(
                    "La fila {n} tiene un nombre parecido, con ñ donde este tiene n o al revés: no \
                     sé si es el mismo. Dejá una sola o poné sus códigos."
                )),
                _ => None,
            };
            if let Some(said) = said {
                row.problems.push(named.problem(&row.texts, NAME, said));
                matched = Ok(None);
            }
            row.unsure = matched.is_err() || !row.clashes.is_empty();
        }
        // The same name written another way is not a change.
        if named_by && matches!(matched, Ok(Some(_))) {
            row.input.remove(NAME);
        }
        rows.push(plan_row(principal, context, &named, setup, row, matched));
    }
    repeated_values(tx, context, &named, &mut rows).await?;
    let mut problems = Vec::new();
    let mapped: BTreeSet<&str> = setup.mapping.values().map(String::as_str).collect();
    if rows.iter().any(|r| r.act == Act::Problem) {
        for target in context.targets.iter().filter(|t| t.required) {
            if !mapped.contains(target.key.as_str()) {
                problems.push(format!(
                    "Ninguna columna es «{}», que es obligatorio para lo nuevo: elegí cuál es.",
                    target.label
                ));
            }
        }
    }
    // Categories have no code, so there is nothing to warn of.
    let without_code = rows
        .iter()
        .filter(|_| !match_fields(&context.object.api_name).is_empty())
        .filter(|r| matches!(r.act, Act::New | Act::Update))
        .filter(|r| {
            match_fields(&context.object.api_name)
                .iter()
                .all(|(f, _)| r.texts.get(*f).and_then(|v| comparable(f, v)).is_none())
        })
        .count() as u32;
    Ok(Plan {
        rows,
        problems,
        without_code,
    })
}

/// A value of a unique field that another record holds, or that the file says twice.
async fn repeated_values(
    tx: &mut TenantTx,
    context: &Context,
    named: &Titles<'_>,
    rows: &mut [Planned],
) -> Result<(), ApiError> {
    for field in context.fields.iter().filter(|f| f.is_unique) {
        let name = field.key();
        let (at, values): (Vec<usize>, Vec<String>) = rows
            .iter()
            .enumerate()
            .filter(|(_, r)| matches!(r.act, Act::New | Act::Update | Act::Problem))
            .filter_map(|(i, r)| Some((i, r.input.get(name).filter(|v| !v.is_null())?)))
            .map(|(i, v)| (i, v.to_string()))
            .unzip();
        if values.is_empty() {
            continue;
        }
        let mut holders: HashMap<usize, Vec<Uuid>> = HashMap::new();
        for (n, holder) in tx
            .value_holders(context.object.id, name, &values)
            .await
            .map_err(|e| internal(&e))?
        {
            holders.entry(at[n as usize]).or_default().push(holder);
        }
        let mut seen: HashMap<String, u32> = HashMap::new();
        for (i, value) in at.into_iter().zip(values) {
            let row = &mut rows[i];
            let taken = holders
                .get(&i)
                .is_some_and(|h| row.record.is_none_or(|own| !h.contains(&own)));
            let message = match seen.get(&value) {
                Some(first) => format!(
                    "Está repetido: ya aparece en la fila {first}. Corregilo o dejá una sola de \
                     las dos."
                ),
                None if taken => {
                    "Otro registro ya tiene ese valor: escribí otro o dejá la fila afuera.".into()
                }
                None => {
                    seen.insert(value, row.n);
                    continue;
                }
            };
            row.problems.push(named.problem(&row.texts, name, message));
            row.act = Act::Problem;
        }
    }
    Ok(())
}

/// Puts the id of each category in place of its name. A new one is checked as some id and left
/// for the save to create.
fn resolve_categories(
    context: &Context,
    named: &Titles<'_>,
    texts: &BTreeMap<String, String>,
    input: &mut Map<String, Value>,
    problems: &mut Vec<ImportProblemDto>,
) -> Option<(String, String)> {
    let mut new_category = None;
    for target in context
        .targets
        .iter()
        .filter(|t| t.kind == TargetKind::Category)
    {
        let Some(name) = input.get(&target.key).and_then(Value::as_str) else {
            continue;
        };
        let name = name.to_string();
        let found = context
            .categories
            .as_ref()
            .map(|known| known.get(&columns::normalize(&name)).copied());
        let resolved = match found {
            None => Err("No tenés permiso para ver las categorías: vaciá la celda.".to_string()),
            Some(Some(id)) => Ok(id),
            Some(None) if context.can_create_categories => {
                new_category = Some((target.key.clone(), name));
                Ok(Uuid::nil())
            }
            Some(None) => Err(format!(
                "La categoría «{name}» no existe y no tenés permiso para crearla: escribí una que \
                 exista o vaciá la celda."
            )),
        };
        match resolved {
            Ok(id) => {
                input.insert(target.key.clone(), Value::String(id.to_string()));
            }
            Err(message) => {
                problems.push(named.problem(texts, &target.key, message));
                input.remove(&target.key);
            }
        }
    }
    new_category
}

/// Checks what an update of `found` would change; `Unchanged` when nothing.
fn plan_update(
    principal: &Principal,
    context: &Context,
    named: &Titles<'_>,
    texts: &BTreeMap<String, String>,
    input: &mut Map<String, Value>,
    found: &Matched,
    problems: &mut Vec<ImportProblemDto>,
) -> Act {
    let before = data_of(&found.data);
    // The same code, address or CUIT written another way is not a change.
    for (field, _) in match_fields(&context.object.api_name) {
        let new = of_value(field, input.get(*field));
        if new.is_some() && new == of_value(field, before.get(*field)) {
            input.remove(*field);
        }
    }
    if input.is_empty() {
        return Act::Unchanged;
    }
    let patch = match records::prepare_patch(&context.fields, input) {
        Ok(patch) => patch,
        Err(e) => {
            problems.extend(named.record_error(texts, e));
            return Act::Update;
        }
    };
    let (after, changed) = records::apply_patch(&before, &patch);
    if changed.is_empty() {
        return Act::Unchanged;
    }
    if !(context.can_edit && found.writable) {
        problems.push(named.problem(
            texts,
            NAME,
            "Ya existe y no tenés permiso para cambiarlo: dejá la fila afuera.",
        ));
    }
    if crate::sellium_stock::require_for_write(principal, &context.object, &before, &after).is_err()
    {
        problems.push(named.problem(
            texts,
            "stock",
            "Cambiar el stock de un producto necesita el permiso «Ajustar stock»: vaciá la celda.",
        ));
    }
    Act::Update
}

fn plan_row(
    principal: &Principal,
    context: &Context,
    named: &Titles<'_>,
    setup: &Setup,
    row: ReadRow,
    matched: Match<'_>,
) -> Planned {
    let ReadRow {
        n,
        texts,
        mut input,
        mut problems,
        warnings,
        unsure,
        clashes,
    } = row;
    let mut out = Planned {
        n,
        act: Act::LeftOut,
        texts,
        problems: Vec::new(),
        warnings,
        record: None,
        input: Map::new(),
        new_category: None,
        clashes,
    };
    if setup.left_out.contains(&n) {
        out.problems = problems;
        return out;
    }
    let matched = match matched {
        Ok(matched) => matched,
        Err((field, message)) => {
            problems.push(named.problem(&out.texts, field, message));
            None
        }
    };
    out.record = matched.map(|m| m.id);
    if matched.is_some() && setup.on_existing == SKIP {
        out.act = Act::Skip;
        return out;
    }
    out.new_category = resolve_categories(context, named, &out.texts, &mut input, &mut problems);
    out.act = match matched {
        Some(found) => plan_update(
            principal,
            context,
            named,
            &out.texts,
            &mut input,
            found,
            &mut problems,
        ),
        None => {
            if !context.can_create {
                if !unsure {
                    problems.push(named.problem(
                        &out.texts,
                        NAME,
                        "No existe y no tenés permiso para crear: dejá la fila afuera.",
                    ));
                }
            } else if let Err(e) = records::prepare_create(&context.fields, &input) {
                // A value already refused says why better than «obligatorio».
                let refused: BTreeSet<Option<String>> =
                    problems.iter().map(|p| p.field.clone()).collect();
                problems.extend(
                    named
                        .record_error(&out.texts, e)
                        .into_iter()
                        .filter(|p| !refused.contains(&p.field)),
                );
            }
            Act::New
        }
    };
    if context.object.api_name == CUSTOMER
        && out.act != Act::Unchanged
        && input
            .get(EMAIL)
            .and_then(Value::as_str)
            .is_some_and(|e| !crate::duplicates::looks_like_email(e.trim()))
    {
        problems.push(named.problem(&out.texts, EMAIL, columns::EMAIL_REASON));
    }
    if !problems.is_empty() {
        out.act = Act::Problem;
    }
    out.input = input;
    out.problems = problems;
    out
}
