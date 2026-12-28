//! `/api/v1/sellium/imports` (sellium-excel S2-S6): products, customers and categories from a
//! person's own file. Upload reads it and recognises its columns; the review says what each row would do;
//! rows are corrected or left out; `confirm` saves everything or nothing; `undo` takes a saved
//! load back. Every route takes `tool.sellium-import:execute` and, per row and field, the
//! permissions of the form. A load is its creator's only.

mod assistant;
pub(crate) mod columns;
mod plan;
mod problems;
mod read;
mod save;

pub(crate) use assistant::{
    Asked, Assign, Change, Latest, Proposal, Refused, Screen, TOOL, Wanted, bringable, commit_save,
    correct as correct_load, latest, outline, propose, resolve_field, save_proposed,
};
pub(crate) use read::{OLD_FORMAT, is_csv, is_old_excel};

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use serde::{Deserialize, Serialize};
use tokio::sync::{Semaphore, SemaphorePermit};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_store::sellium_imports::ImportRow;
use vantegrate_core_types::grants::{Action, ResourceType, TOOL_SELLIUM_IMPORT};
use vantegrate_core_types::sellium_import::{
    ImportColumnDto, ImportDto, ImportListDto, ImportListItemDto, ImportResultDto, ImportReviewDto,
    ImportRowRequest, ImportSetupRequest, ImportSheetDto, ImportTargetDto, ImportUndoDto,
};

use self::columns::TargetKind;
use self::plan::{CATEGORY, CUSTOMER, Context, PRODUCT, Plan, SKIP, Setup, UPDATE};
use self::read::{MAX_FILE_BYTES, MAX_ROWS, Sheet};
use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_objects::load_by_api_name;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

/// The file plus the multipart framing.
pub(crate) const UPLOAD_BODY_LIMIT: usize = MAX_FILE_BYTES + 64 * 1024;
const PAGE_SIZE: u32 = 50;
/// Drafts a person keeps: a new file beyond that removes the oldest.
const MAX_DRAFTS: i64 = 5;
const MAX_PAGE_SIZE: u32 = 200;
const MAX_CORRECTION_CHARS: usize = 5_000;

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/imports",
            post(create)
                .layer(DefaultBodyLimit::max(UPLOAD_BODY_LIMIT))
                .get(list),
        )
        .route("/imports/{id}", get(read_one).patch(set_up))
        .route("/imports/{id}/review", get(review))
        .route("/imports/{id}/rows/{row}", patch(correct))
        .route("/imports/{id}/problems", get(problems::problems))
        .route("/imports/{id}/confirm", post(save::confirm))
        .route("/imports/{id}/undo", post(save::undo))
}

/// Imports worked on at once: each holds a whole file in memory, and there is one CPU.
static READING: Semaphore = Semaphore::const_new(2);
const TURN_WAIT: Duration = Duration::from_secs(5);

/// One of the places of [`READING`], shared by whoever is still working on the file.
pub(crate) type Turn = Arc<SemaphorePermit<'static>>;

/// A turn to work on a file, taken before the database so a waiter holds no connection.
pub(crate) async fn turn() -> Result<Turn, ApiError> {
    match tokio::time::timeout(TURN_WAIT, READING.acquire()).await {
        Ok(Ok(permit)) => Ok(Arc::new(permit)),
        _ => Err(refused(
            StatusCode::SERVICE_UNAVAILABLE,
            crate::error::code::BUSY,
            "Se están leyendo otros archivos en este momento. Probá de nuevo en unos segundos.",
        )),
    }
}

/// Set when whoever waits for some blocking work is dropped.
struct Waiter(Arc<AtomicBool>);

impl Drop for Waiter {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// Runs blocking work that keeps the turn until it ends, whatever becomes of its request, and
/// is told when nobody waits for it any more.
async fn off_thread<T: Send + 'static>(
    turn: &Turn,
    work: impl FnOnce(&AtomicBool) -> T + Send + 'static,
) -> Result<T, tokio::task::JoinError> {
    let (turn, gone) = (turn.clone(), Arc::new(AtomicBool::new(false)));
    let _waiter = Waiter(gone.clone());
    tokio::task::spawn_blocking(move || {
        let _turn = turn;
        work(&gone)
    })
    .await
}

/// How long a second request to save or undo a load waits for the first one to end.
const CLAIM_WAIT: Duration = Duration::from_secs(3);
const CLAIM_PAUSE: Duration = Duration::from_millis(150);

/// What is said of a load that is being written: never whether it was or will be saved.
fn in_progress() -> ApiError {
    ApiError::conflict(
        "IMPORT_IN_PROGRESS",
        "Esta carga todavía se está guardando o deshaciendo. Esperá unos segundos y volvé a \
         abrirla para ver cómo terminó.",
    )
}

fn load_id(raw: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(raw).map_err(|_| not_found())
}

/// Is the person's load being saved or undone right now?
async fn being_saved(state: &AppState, principal: &Principal, id: Uuid) -> Result<bool, ApiError> {
    let mut tx = begin(state, &principal.tenant).await?;
    let db = |e| internal(&e);
    Ok(tx.owns_import(id, principal.user.id).await.map_err(db)?
        && tx.import_claimed(id).await.map_err(db)?)
}

/// [`turn`] for a request about one load: one being written says so, and nothing else.
async fn turn_for(state: &AppState, principal: &Principal, raw_id: &str) -> Result<Turn, ApiError> {
    let id = load_id(raw_id)?;
    if being_saved(state, principal, id).await? {
        return Err(in_progress());
    }
    match turn().await {
        Err(_) if being_saved(state, principal, id).await? => Err(in_progress()),
        other => other,
    }
}

/// The transaction that will save or undo a load, alone on it until it ends. A second request
/// waits a little, holding no connection meanwhile.
pub(crate) async fn claim(
    state: &AppState,
    principal: &Principal,
    raw_id: &str,
) -> Result<(TenantTx, Turn), ApiError> {
    let id = load_id(raw_id)?;
    let until = Instant::now() + CLAIM_WAIT;
    loop {
        if !being_saved(state, principal, id).await? {
            let permit = turn_for(state, principal, raw_id).await?;
            let mut tx = begin(state, &principal.tenant).await?;
            if tx.try_claim_import(id).await.map_err(|e| internal(&e))? {
                return Ok((tx, permit));
            }
        }
        if Instant::now() >= until {
            return Err(in_progress());
        }
        tokio::time::sleep(CLAIM_PAUSE).await;
    }
}

/// The row of a draft, locked. A save that started a moment ago holds it.
async fn draft_to_change(
    state: &AppState,
    tx: &mut TenantTx,
    principal: &Principal,
    id: &str,
    turn: &Turn,
) -> Result<Loaded, ApiError> {
    match load(tx, principal, id, true, turn).await {
        Err(e) if e.code == crate::error::code::BUSY => {
            if being_saved(state, principal, load_id(id)?).await? {
                Err(in_progress())
            } else {
                Err(e)
            }
        }
        other => other,
    }
}

fn refused(status: StatusCode, code: &'static str, detail: impl Into<String>) -> ApiError {
    ApiError::new(status, code, detail)
}

fn invalid(detail: impl Into<String>) -> ApiError {
    refused(StatusCode::BAD_REQUEST, "VALIDATION_ERROR", detail)
}

/// The grant, before anything else is looked at.
fn gate(principal: &Principal) -> Result<(), ApiError> {
    principal
        .require(ResourceType::Tool, TOOL_SELLIUM_IMPORT, Action::Execute)
        .map_err(|_| {
            ApiError::forbidden(
                "No tenés permiso para traer registros desde un archivo. Pedile a quien \
                 administra los permisos «Traer registros desde un archivo». No se guardó nada.",
            )
        })
}

/// The object a request names, among those a file can bring.
fn importable(object: Option<&str>) -> Result<&str, ApiError> {
    object
        .filter(|o| [PRODUCT, CUSTOMER, CATEGORY].contains(o))
        .ok_or_else(|| invalid("Solo se traen productos, clientes y categorías."))
}

fn not_found() -> ApiError {
    refused(
        StatusCode::NOT_FOUND,
        "IMPORT_NOT_FOUND",
        "No encontré esa carga: puede haber vencido. Volvé a subir el archivo.",
    )
}

/// A load as stored.
struct Loaded {
    row: ImportRow,
    sheets: Vec<Sheet>,
    setup: Setup,
}

fn parse_stored<T: serde::de::DeserializeOwned>(raw: &str) -> Result<T, ApiError> {
    serde_json::from_str(raw).map_err(|e| ApiError::internal(&e))
}

fn stored<T: Serialize>(value: &T) -> Result<String, ApiError> {
    serde_json::to_string(value).map_err(|e| ApiError::internal(&e))
}

async fn load(
    tx: &mut TenantTx,
    principal: &Principal,
    raw_id: &str,
    lock: bool,
    turn: &Turn,
) -> Result<Loaded, ApiError> {
    let id = Uuid::parse_str(raw_id).map_err(|_| not_found())?;
    let row = tx
        .find_import(id, principal.user.id, lock)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    // Up to tens of megabytes: off the request threads.
    let raw = row.sheets.clone();
    let sheets = off_thread(turn, move |_| serde_json::from_str::<Vec<Sheet>>(&raw))
        .await
        .map_err(|e| ApiError::internal(&e))?
        .map_err(|e| ApiError::internal(&e))?;
    Ok(Loaded {
        sheets,
        setup: parse_stored(&row.setup)?,
        row,
    })
}

fn require_draft(loaded: &Loaded) -> Result<(), ApiError> {
    match loaded.row.status.as_str() {
        "draft" => Ok(()),
        "saved" => Err(ApiError::conflict(
            "IMPORT_ALREADY_SAVED",
            "Esta carga ya se guardó. Para traer otra cosa, subí el archivo de nuevo.",
        )),
        _ => Err(ApiError::conflict(
            "IMPORT_UNDONE",
            "Esta carga ya se deshizo. Para volver a traerla, subí el archivo de nuevo.",
        )),
    }
}

fn too_long(sheet: &Sheet, header_row: u32) -> bool {
    sheet.over || plan::data_rows(sheet, header_row).count() > MAX_ROWS
}

/// The chosen sheet, if it can be taken.
fn chosen(loaded: &Loaded) -> Result<&Sheet, ApiError> {
    let sheet = loaded
        .sheets
        .get(loaded.setup.sheet)
        .ok_or_else(not_found)?;
    if too_long(sheet, loaded.setup.header_row) {
        return Err(refused(
            StatusCode::UNPROCESSABLE_ENTITY,
            "SHEET_TOO_LARGE",
            format!(
                "La hoja «{}» tiene más de 10.000 filas o más de 100 columnas. Partila en varios \
                 archivos y subilos de a uno. No se guardó nada.",
                columns::visible(&sheet.name)
                    .chars()
                    .take(60)
                    .collect::<String>()
            ),
        ));
    }
    if plan::data_rows(sheet, loaded.setup.header_row)
        .next()
        .is_none()
    {
        return Err(refused(
            StatusCode::UNPROCESSABLE_ENTITY,
            "SHEET_EMPTY",
            "No hay filas debajo de los títulos. Elegí otra hoja u otra fila de títulos. No se \
             guardó nada.",
        ));
    }
    Ok(sheet)
}

/// Titles and columns as recognised for a sheet.
fn recognised(context: &Context, sheets: &[Sheet], index: usize, header_row: Option<u32>) -> Setup {
    let object = context.object.api_name.as_str();
    let sheet = &sheets[index];
    let header_row =
        header_row.unwrap_or_else(|| plan::detect_header(object, sheet, &context.targets));
    let titles = plan::titles(sheet, header_row);
    let mapping = columns::recognise(object, &titles, &context.targets)
        .into_iter()
        .enumerate()
        .filter_map(|(i, field)| Some((i as u32, field?)))
        .collect();
    Setup {
        sheet: index,
        header_row,
        mapping,
        on_existing: UPDATE.into(),
        ..Setup::default()
    }
}

fn kind_name(kind: TargetKind) -> &'static str {
    match kind {
        TargetKind::Text => "text",
        TargetKind::Count | TargetKind::Number => "number",
        TargetKind::Money => "money",
        TargetKind::Date => "date",
        TargetKind::Boolean => "boolean",
        TargetKind::Picklist => "picklist",
        TargetKind::Category => "category",
    }
}

fn samples(sheet: &Sheet, header_row: u32, column: usize) -> Vec<String> {
    plan::data_rows(sheet, header_row)
        .filter_map(|r| r.cells.get(column))
        .map(columns::text_of)
        .filter(|t| !t.is_empty())
        .take(3)
        .map(|t| t.chars().take(80).collect())
        .collect()
}

/// Whether some product row may come without a code.
fn may_match_by_name(loaded: &Loaded) -> bool {
    let setup = &loaded.setup;
    let Some(sheet) = loaded.sheets.get(setup.sheet) else {
        return false;
    };
    if loaded.row.object != PRODUCT {
        return false;
    }
    let code = setup.mapping.iter().find(|(_, field)| *field == "sku");
    setup.match_by_name
        || plan::data_rows(sheet, setup.header_row).any(|row| {
            code.and_then(|(column, _)| row.cells.get(*column as usize))
                .is_none_or(|cell| columns::text_of(cell).trim().is_empty())
        })
}

/// The mapping those choices make: a column of the sheet, a field the person writes, and each
/// field in one column.
fn mapping_of(
    context: &Context,
    width: usize,
    wanted: impl IntoIterator<Item = (String, Option<String>)>,
) -> Result<BTreeMap<u32, String>, ApiError> {
    let mut out = BTreeMap::new();
    let mut used = BTreeSet::new();
    for (column, field) in wanted {
        let column: u32 = column
            .parse()
            .ok()
            .filter(|c| (*c as usize) < width)
            .ok_or_else(|| invalid("Esa columna no está en la hoja."))?;
        let Some(field) = field else {
            continue;
        };
        if context.target(&field).is_none() {
            return Err(invalid(format!(
                "El campo «{field}» no existe o no podés escribirlo."
            )));
        }
        if !used.insert(field.clone()) {
            return Err(invalid(
                "Dos columnas no pueden ser el mismo campo: dejá una sola.",
            ));
        }
        out.insert(column, field);
    }
    Ok(out)
}

/// The result and undo a saved load keeps.
fn dto(loaded: &Loaded, context: Option<&Context>) -> Result<ImportDto, ApiError> {
    let row = &loaded.row;
    let setup = &loaded.setup;
    let sheets = loaded
        .sheets
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let header = if i == setup.sheet {
                setup.header_row
            } else {
                s.rows.first().map_or(0, |r| r.n)
            };
            ImportSheetDto {
                name: s.name.clone(),
                rows: plan::data_rows(s, header).count() as u32,
                too_large: too_long(s, header),
            }
        })
        .collect();
    let mut columns = Vec::new();
    if let Some(sheet) = loaded.sheets.get(setup.sheet) {
        let titles = plan::titles(sheet, setup.header_row);
        for index in 0..titles.len() {
            let samples = samples(sheet, setup.header_row, index);
            if titles[index].is_empty() && samples.is_empty() {
                continue;
            }
            columns.push(ImportColumnDto {
                index: index as u32,
                header: plan::title_of(&titles, index),
                samples,
                field: setup.mapping.get(&(index as u32)).cloned(),
            });
        }
    }
    let matches = plan::matches_by(&row.object);
    let targets = context.map_or_else(Vec::new, |context| {
        context
            .targets
            .iter()
            .map(|t| ImportTargetDto {
                key: t.key.clone(),
                label: t.label.clone(),
                kind: kind_name(t.kind).into(),
                required: t.required,
                options: t.options.iter().map(|(_, label)| label.clone()).collect(),
                matches: matches.contains(&t.key.as_str()),
            })
            .collect()
    });
    Ok(ImportDto {
        id: row.id.to_string(),
        object: row.object.clone(),
        file_name: row.file_name.clone(),
        status: row.status.clone(),
        expires_at: row.expires_at.to_rfc3339(),
        sheets,
        sheet: setup.sheet as u32,
        header_row: setup.header_row,
        columns,
        targets,
        on_existing: setup.on_existing.clone(),
        match_by_name: setup.match_by_name.then_some(true),
        match_by_name_applies: may_match_by_name(loaded).then_some(true),
        result: row
            .result
            .as_deref()
            .map(parse_stored::<ImportResultDto>)
            .transpose()?,
        undo: row
            .undo_result
            .as_deref()
            .map(parse_stored::<ImportUndoDto>)
            .transpose()?,
    })
}

fn file_name_of(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let name: String = base.chars().filter(|c| !c.is_control()).take(200).collect();
    if name.is_empty() {
        "archivo".into()
    } else {
        name
    }
}

/// `multipart/form-data` with `object` (`Product`, `Customer` or `Category`) and `file`. 201 with the load.
async fn create(
    State(state): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    gate(&principal)?;
    let turn = turn().await?;
    let boundary = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(crate::multipart::boundary)
        .ok_or_else(|| invalid("El archivo no llegó bien. Volvé a subirlo."))?;
    let parts = crate::multipart::parse(&body, &boundary)
        .map_err(|_| invalid("El archivo no llegó entero. Volvé a subirlo. No se guardó nada."))?;
    let object = parts
        .iter()
        .find(|p| p.name == "object")
        .and_then(|p| std::str::from_utf8(p.data).ok());
    let object = importable(object)?.to_string();
    let file = parts
        .iter()
        .find(|p| p.name == "file")
        .ok_or_else(|| invalid("Falta el archivo. No se guardó nada."))?;
    let file_name = file_name_of(file.filename.as_deref().unwrap_or_default());

    let sheets = read_file(
        &state,
        &principal,
        &object,
        &file_name,
        file.data.to_vec(),
        &turn,
    )
    .await?;

    let mut tx = begin(&state, &principal.tenant).await?;
    let as_screen = (default_sheet(&sheets), UPDATE, false, None);
    let (loaded, context) =
        new_draft(&mut tx, &principal, &object, &file_name, sheets, as_screen).await?;
    let body = dto(&loaded, Some(&context))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(body)).into_response())
}

/// The sheets of a file, read within `turn`, with why it cannot be read said to the person.
async fn sheets_of(turn: &Turn, name: &str, bytes: Vec<u8>) -> Result<Vec<Sheet>, ApiError> {
    let name = name.to_string();
    off_thread(turn, move |gone| read::read_while(&name, &bytes, gone))
        .await
        // A reader that gives up on a broken file is that file's problem.
        .map_err(|_| {
            refused(
                StatusCode::UNPROCESSABLE_ENTITY,
                "FILE_UNREADABLE",
                "No pude leer el archivo: parece dañado. Abrilo, guardalo de nuevo como .xlsx y \
                 volvé a subirlo. No se guardó nada.",
            )
        })?
        .map_err(|e| {
            let status = match e.code {
                "FILE_TOO_LARGE" => StatusCode::PAYLOAD_TOO_LARGE,
                _ => StatusCode::UNPROCESSABLE_ENTITY,
            };
            refused(status, e.code, e.message)
        })
}

/// [`sheets_of`] after the permissions of the object: the connection is not held while the file
/// is read.
async fn read_file(
    state: &AppState,
    principal: &Principal,
    object: &str,
    name: &str,
    bytes: Vec<u8>,
    turn: &Turn,
) -> Result<Vec<Sheet>, ApiError> {
    let mut tx = begin(state, &principal.tenant).await?;
    plan::context(&mut tx, principal, object).await?;
    drop(tx);
    sheets_of(turn, name, bytes).await
}

/// The sheet taken when nobody says which: the first one with more than a line.
fn default_sheet(sheets: &[Sheet]) -> usize {
    sheets
        .iter()
        .position(|s| s.rows.len() > 1)
        .or_else(|| sheets.iter().position(|s| !s.rows.is_empty()))
        .unwrap_or(0)
}

/// A new draft of the person with its columns recognised, in the caller's transaction.
async fn new_draft(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &str,
    file_name: &str,
    sheets: Vec<Sheet>,
    (index, on_existing, match_by_name, of_chat): (usize, &str, bool, Option<(Uuid, Uuid)>),
) -> Result<(Loaded, Context), ApiError> {
    let context = plan::context(tx, principal, object).await?;
    let mut setup = recognised(&context, &sheets, index, None);
    setup.on_existing = on_existing.into();
    setup.match_by_name = match_by_name;
    (setup.thread, setup.attachment) = of_chat.unzip();
    tx.purge_expired_imports().await.map_err(|e| internal(&e))?;
    let row = tx
        .insert_import(
            principal.user.id,
            object,
            file_name,
            &stored(&sheets)?,
            &stored(&setup)?,
        )
        .await
        .map_err(|e| internal(&e))?;
    tx.prune_import_drafts(principal.user.id, MAX_DRAFTS)
        .await
        .map_err(|e| internal(&e))?;
    Ok((Loaded { row, sheets, setup }, context))
}

#[derive(Debug, Deserialize)]
struct ListQuery {
    object: Option<String>,
}

/// The person's finished loads of an object. No file is read: no turn is taken.
async fn list(
    State(state): State<AppState>,
    principal: Principal,
    Query(query): Query<ListQuery>,
) -> Result<Json<ImportListDto>, ApiError> {
    gate(&principal)?;
    let object = importable(query.object.as_deref())?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let found = load_by_api_name(&mut tx, object).await?;
    if !found.is_active || !crate::records::may_read(&principal, &found) {
        return Err(ApiError::forbidden(
            "Para ver estas cargas necesitás ver este objeto.",
        ));
    }
    let rows = tx
        .finished_imports(principal.user.id, object)
        .await
        .map_err(|e| internal(&e))?;
    let items = rows
        .into_iter()
        .map(|row| {
            let result: ImportResultDto = parse_stored(&row.result)?;
            Ok(ImportListItemDto {
                id: row.id.to_string(),
                file_name: row.file_name,
                status: row.status,
                saved_at: result.saved_at,
                expires_at: row.expires_at.to_rfc3339(),
                created: result.created,
                updated: result.updated,
            })
        })
        .collect::<Result<_, ApiError>>()?;
    Ok(Json(ImportListDto { items }))
}

async fn read_one(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<ImportDto>, ApiError> {
    gate(&principal)?;
    let turn = turn_for(&state, &principal, &id).await?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let loaded = load(&mut tx, &principal, &id, false, &turn).await?;
    let context = plan::context(&mut tx, &principal, &loaded.row.object).await?;
    Ok(Json(dto(&loaded, Some(&context))?))
}

/// Sheet, header row, mapping and what to do with the existing ones.
async fn set_up(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<ImportDto>, ApiError> {
    gate(&principal)?;
    let turn = turn_for(&state, &principal, &id).await?;
    let request: ImportSetupRequest = crate::auth::parse_json(&body)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let mut loaded = draft_to_change(&state, &mut tx, &principal, &id, &turn).await?;
    require_draft(&loaded)?;
    let context = plan::context(&mut tx, &principal, &loaded.row.object).await?;
    let index = request.sheet.map_or(loaded.setup.sheet, |s| s as usize);
    let sheet = loaded
        .sheets
        .get(index)
        .ok_or_else(|| invalid("Esa hoja no está en el archivo."))?;
    let header_row = request.header_row;
    if header_row.is_some_and(|h| !sheet.rows.iter().any(|r| r.n == h)) {
        return Err(invalid("Esa fila está vacía: elegí la de los títulos."));
    }
    let moved =
        index != loaded.setup.sheet || header_row.is_some_and(|h| h != loaded.setup.header_row);
    if moved {
        let on_existing = loaded.setup.on_existing.clone();
        let match_by_name = loaded.setup.match_by_name;
        // The rows the chat could change were those of the sheet as it was: none now.
        let (thread, attachment) = (loaded.setup.thread, loaded.setup.attachment);
        loaded.setup = recognised(&context, &loaded.sheets, index, header_row);
        loaded.setup.on_existing = on_existing;
        loaded.setup.match_by_name = match_by_name;
        (loaded.setup.thread, loaded.setup.attachment) = (thread, attachment);
    }
    if let Some(mapping) = request.mapping {
        let width = plan::titles(&loaded.sheets[index], loaded.setup.header_row).len();
        loaded.setup.mapping = mapping_of(&context, width, mapping)?;
    }
    if let Some(match_by_name) = request.match_by_name {
        if match_by_name && loaded.row.object != PRODUCT {
            return Err(invalid("Buscar por nombre es solo para productos."));
        }
        loaded.setup.match_by_name = match_by_name;
    }
    if let Some(on_existing) = request.on_existing {
        if on_existing != UPDATE && on_existing != SKIP {
            return Err(invalid("Con los que ya existen: actualizarlos o dejarlos."));
        }
        loaded.setup.on_existing = on_existing;
    }
    tx.set_import_setup(loaded.row.id, &stored(&loaded.setup)?)
        .await
        .map_err(|e| internal(&e))?;
    let out = dto(&loaded, Some(&context))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(out))
}

async fn planned(
    tx: &mut TenantTx,
    principal: &Principal,
    loaded: &Loaded,
) -> Result<(Context, Plan), ApiError> {
    let sheet = chosen(loaded)?;
    let context = plan::context(tx, principal, &loaded.row.object).await?;
    let plan = plan::build(tx, principal, &context, sheet, &loaded.setup).await?;
    Ok((context, plan))
}

#[derive(Debug, Deserialize)]
struct ReviewQuery {
    page: Option<u32>,
    #[serde(rename = "pageSize")]
    page_size: Option<u32>,
    filter: Option<String>,
}

fn review_dto(
    plan: &Plan,
    page: u32,
    page_size: u32,
    keep: impl Fn(&plan::Planned) -> bool,
) -> ImportReviewDto {
    let matching: Vec<&plan::Planned> = plan.rows.iter().filter(|r| keep(r)).collect();
    let skip = (page as usize - 1).saturating_mul(page_size as usize);
    ImportReviewDto {
        summary: plan.summary(),
        new_categories: plan.new_categories(),
        rows: matching
            .iter()
            .skip(skip)
            .take(page_size as usize)
            .map(|r| r.dto())
            .collect(),
        page,
        page_size,
        total_rows: matching.len() as u32,
        problems: plan.problems.clone(),
        without_code: Some(plan.without_code).filter(|n| *n > 0),
    }
}

async fn review(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(query): Query<ReviewQuery>,
) -> Result<Json<ImportReviewDto>, ApiError> {
    gate(&principal)?;
    let turn = turn_for(&state, &principal, &id).await?;
    let filter = match query.filter.as_deref() {
        None | Some("all") => None,
        Some("problems") => Some("problem"),
        Some("warnings") => Some("warnings"),
        Some(other @ ("new" | "update" | "unchanged" | "skip" | "leftOut")) => Some(other),
        Some(_) => return Err(invalid("Ese filtro no existe.")),
    };
    let mut tx = begin(&state, &principal.tenant).await?;
    let loaded = load(&mut tx, &principal, &id, false, &turn).await?;
    require_draft(&loaded)?;
    let (_, plan) = planned(&mut tx, &principal, &loaded).await?;
    let page = query.page.unwrap_or(1).max(1);
    let size = query.page_size.unwrap_or(PAGE_SIZE).clamp(1, MAX_PAGE_SIZE);
    Ok(Json(review_dto(&plan, page, size, |r| {
        filter.is_none_or(|f| match f {
            "warnings" => r.warned(),
            _ => r.act.as_str() == f,
        })
    })))
}

/// The correction of a row: values by field, and whether it is left out.
fn change_row(
    setup: &mut Setup,
    context: &Context,
    n: u32,
    values: BTreeMap<String, Option<String>>,
    left_out: Option<bool>,
) -> Result<(), ApiError> {
    for (field, value) in values {
        if context.target(&field).is_none() {
            return Err(invalid(format!(
                "El campo «{field}» no existe o no podés escribirlo."
            )));
        }
        if value
            .as_ref()
            .is_some_and(|v| v.chars().count() > MAX_CORRECTION_CHARS || v.contains('\0'))
        {
            return Err(invalid("Ese texto es demasiado largo."));
        }
        setup
            .recent
            .retain(|(row, known)| (*row, known) != (n, &field));
        setup.recent.push((n, field.clone()));
        setup.corrections.entry(n).or_default().insert(field, value);
    }
    match left_out {
        Some(true) => {
            setup.left_out.insert(n);
        }
        Some(false) => {
            setup.left_out.remove(&n);
        }
        None => {}
    }
    Ok(())
}

/// Corrects one row or leaves it out; answers that row and the new figures.
async fn correct(
    State(state): State<AppState>,
    principal: Principal,
    Path((id, row)): Path<(String, String)>,
    body: Bytes,
) -> Result<Json<ImportReviewDto>, ApiError> {
    gate(&principal)?;
    let turn = turn_for(&state, &principal, &id).await?;
    let request: ImportRowRequest = crate::auth::parse_json(&body)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let mut loaded = draft_to_change(&state, &mut tx, &principal, &id, &turn).await?;
    require_draft(&loaded)?;
    let sheet = chosen(&loaded)?;
    let n = row
        .parse::<u32>()
        .ok()
        .filter(|n| plan::data_rows(sheet, loaded.setup.header_row).any(|r| r.n == *n))
        .ok_or_else(|| {
            refused(
                StatusCode::NOT_FOUND,
                "IMPORT_ROW_NOT_FOUND",
                "Esa fila no está en la hoja.",
            )
        })?;
    let context = plan::context(&mut tx, &principal, &loaded.row.object).await?;
    change_row(
        &mut loaded.setup,
        &context,
        n,
        request.values.unwrap_or_default(),
        request.left_out,
    )?;
    tx.set_import_setup(loaded.row.id, &stored(&loaded.setup)?)
        .await
        .map_err(|e| internal(&e))?;
    let (_, plan) = planned(&mut tx, &principal, &loaded).await?;
    let out = review_dto(&plan, 1, 1, |r| r.n == n);
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(out))
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicUsize;

    use super::*;

    /// Eight readings whose requests go away: two run at a time at most, and they end.
    #[tokio::test]
    async fn an_abandoned_reading_keeps_its_turn_until_it_ends() {
        let running = Arc::new(AtomicUsize::new(0));
        let most = Arc::new(AtomicUsize::new(0));
        let requests: Vec<_> = (0..8)
            .map(|_| {
                let (running, most) = (running.clone(), most.clone());
                tokio::spawn(async move {
                    let turn = turn().await.unwrap();
                    off_thread(&turn, move |gone| {
                        most.fetch_max(
                            running.fetch_add(1, Ordering::SeqCst) + 1,
                            Ordering::SeqCst,
                        );
                        // A parser takes a moment to notice that nobody waits.
                        while !gone.load(Ordering::SeqCst) {
                            std::thread::sleep(Duration::from_millis(5));
                        }
                        std::thread::sleep(Duration::from_millis(100));
                        running.fetch_sub(1, Ordering::SeqCst);
                    })
                    .await
                })
            })
            .collect();
        for _ in 0..5 {
            tokio::time::sleep(Duration::from_millis(60)).await;
            requests.iter().for_each(tokio::task::JoinHandle::abort);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(
            most.load(Ordering::SeqCst) <= 2,
            "{most:?} readings at once"
        );
        assert_eq!(running.load(Ordering::SeqCst), 0, "they end");
        assert_eq!(READING.available_permits(), 2);
    }
}
