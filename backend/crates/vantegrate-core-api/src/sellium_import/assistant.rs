//! VantiOS over the same import (sellium-loads S3-S5): the outline of an attached spreadsheet, a
//! proposal that makes the screen's draft and plans it, and its confirmation, which is the
//! screen's save in the confirming transaction. No second path writes.

use axum::http::StatusCode;
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_types::grants::{Action, ResourceType};
use vantegrate_core_types::sellium_import::{
    ImportCategoryDto, ImportConfirmRequest, ImportSummaryDto,
};
use vantegrate_core_types::vantios::{VantiosCardDto, VantiosCardFieldDto, VantiosCardLinkDto};

use super::columns;
use super::plan::{self, Act, CATEGORY, CUSTOMER, Context, PRODUCT, Plan, UPDATE};
use super::read::Sheet;
use super::{Turn, chosen, gate, new_draft, planned, read_file, save, sheets_of, turn};
use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_objects::load_by_api_name;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

/// What the card names of a long list.
const SHOWN_ROWS: usize = 5;
/// What the model is told of them, to say them to the person.
const TOLD_ROWS: usize = 20;
const SHOWN_CATEGORIES: usize = 10;
const NAME_CHARS: usize = 60;
const SUMMARY_CHARS: usize = 1900;

fn clip(text: &str, max: usize) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text,
    }
}

/// The fields one kind of record is recognised by, for who may bring it.
pub(crate) struct Bringable {
    words: &'static str,
    context: Context,
}

/// What the person may bring from a file: nothing without the import grant.
pub(crate) async fn bringable(
    state: &AppState,
    principal: &Principal,
) -> Result<Vec<Bringable>, ApiError> {
    let mut out = Vec::new();
    if gate(principal).is_err() {
        return Ok(out);
    }
    let mut tx = begin(state, &principal.tenant).await?;
    for (object, words) in [(PRODUCT, "productos"), (CUSTOMER, "clientes")] {
        match plan::context(&mut tx, principal, object).await {
            Ok(context) => out.push(Bringable { words, context }),
            Err(e) if e.status.is_client_error() => {}
            Err(e) => return Err(e),
        }
    }
    Ok(out)
}

/// One sheet as the model may know it: its name, how many rows, and the system's own labels of
/// the fields the import recognises in it. Never a title or a cell of the file.
fn outline_sheet(sheet: &Sheet, kinds: &[Bringable]) -> String {
    let name = clip(&sheet.name, NAME_CHARS);
    if sheet.over {
        return format!("Hoja «{name}»: más filas o columnas de las que se traen.");
    }
    let rows = sheet.rows.len();
    let recognised: Vec<String> = kinds
        .iter()
        .filter_map(|kind| {
            let context = &kind.context;
            let object = context.object.api_name.as_str();
            let header = plan::detect_header(object, sheet, &context.targets);
            let titles = plan::titles(sheet, header);
            let labels: Vec<&str> = columns::recognise(object, &titles, &context.targets)
                .iter()
                .flatten()
                .filter_map(|field| context.target(field))
                .map(|target| target.label.as_str())
                .collect();
            (!labels.is_empty()).then(|| {
                format!(
                    "Como {}: campos {}. Filas debajo de los títulos: {}.",
                    kind.words,
                    labels.join(", "),
                    plan::data_rows(sheet, header).count()
                )
            })
        })
        .collect();
    if kinds.is_empty() {
        format!("Hoja «{name}»: {rows} filas con datos.")
    } else if recognised.is_empty() {
        format!(
            "Hoja «{name}»: {rows} filas con datos. No se reconoció ninguna columna como campo \
             del sistema."
        )
    } else {
        format!("Hoja «{name}»:\n{}", recognised.join("\n"))
    }
}

/// The sheets of a file for the model; a file that cannot be read says why. `None` when no
/// reading turn is free.
pub(crate) async fn outline(
    kinds: &[Bringable],
    file_name: &str,
    bytes: Vec<u8>,
) -> Option<String> {
    let turn = turn().await.ok()?;
    Some(match sheets_of(&turn, file_name, bytes).await {
        Ok(sheets) => sheets
            .iter()
            .map(|sheet| outline_sheet(sheet, kinds))
            .collect::<Vec<_>>()
            .join("\n"),
        Err(e) => format!("No se pudo leer esta planilla. {}", e.detail),
    })
}

/// What a proposal stores and shows.
pub(crate) struct Proposal {
    pub payload: Value,
    pub title: String,
    pub summary: String,
    pub card: VantiosCardDto,
    /// What the model hears: figures, and which rows are left out and why. Never a cell.
    pub told: String,
}

/// Why there is nothing to propose.
pub(crate) enum Refused {
    /// Every row is there already or has a problem: figures, and the rows as [`left_out_rows`].
    Nothing {
        why: String,
        rows: String,
    },
    Failed(ApiError),
}

impl From<ApiError> for Refused {
    fn from(e: ApiError) -> Self {
        Self::Failed(e)
    }
}

fn figures(s: &ImportSummaryDto) -> String {
    let left_out = s.problems + s.left_out;
    format!(
        "{} nuevos, {} se actualizan, {} sin cambios, {} que ya existen y se dejan como están y \
         {left_out} filas con problemas que quedan afuera",
        s.new, s.update, s.unchanged, s.skipped
    )
}

/// The rows with problems for the model: number, the system's label of the field and the reason in
/// the platform's words, without the value of the cell, and where the person corrects them.
fn left_out_rows(plan: &Plan, context: &Context, review: &str) -> String {
    let bad: Vec<_> = plan.rows.iter().filter(|r| r.act == Act::Problem).collect();
    if bad.is_empty() {
        return String::new();
    }
    let mut out = String::from("\nFilas que quedan afuera, con su motivo:");
    for row in bad.iter().take(TOLD_ROWS) {
        let reasons: Vec<String> = row
            .problems
            .iter()
            .map(|p| {
                let label = p
                    .field
                    .as_deref()
                    .and_then(|f| context.target(f))
                    .map_or("Fila", |t| t.label.as_str());
                // The only reason that repeats the cell is the one of an unknown category.
                let value = p.value.trim();
                let reason = if !value.is_empty() && p.message.contains(&format!("«{value}»")) {
                    "Ese valor no existe y la persona no lo puede crear."
                } else {
                    p.message.as_str()
                };
                format!("{label}: {reason}")
            })
            .collect();
        out.push_str(&format!("\n- Fila {}, {}", row.n, reasons.join(" ")));
    }
    if bad.len() > TOLD_ROWS {
        out.push_str(&format!("\n- Y {} filas más.", bad.len() - TOLD_ROWS));
    }
    out.push_str(&format!(
        "\nDecile a la persona cada una de esas filas con su motivo; no digas solo cuántas son. \
         Ofrecele corregirlas en [Revisar en la pantalla]({review}), donde también se guarda."
    ));
    out
}

fn field(name: &str, value: impl Into<String>) -> VantiosCardFieldDto {
    VantiosCardFieldDto {
        name: name.into(),
        before: None,
        value: value.into(),
    }
}

fn categories_line(categories: &[ImportCategoryDto]) -> String {
    let mut out = categories
        .iter()
        .take(SHOWN_CATEGORIES)
        .map(|c| clip(&c.name, NAME_CHARS))
        .collect::<Vec<_>>()
        .join(", ");
    if categories.len() > SHOWN_CATEGORIES {
        out.push_str(&format!(" y {} más", categories.len() - SHOWN_CATEGORIES));
    }
    out
}

/// The card of a plan, and the fields whose values it shows.
fn card_of(plan: &Plan, object: &str, file_name: &str) -> (VantiosCardDto, Vec<String>) {
    let summary = plan.summary();
    let mut fields = vec![
        field("Archivo", clip(file_name, 200)),
        field("Nuevos", summary.new.to_string()),
        field("Se actualizan", summary.update.to_string()),
    ];
    let left_out = summary.problems + summary.left_out;
    for (name, count) in [
        ("Sin cambios", summary.unchanged),
        ("Ya existen y se dejan", summary.skipped),
        ("Filas que quedan afuera", left_out),
    ] {
        if count > 0 {
            fields.push(field(name, count.to_string()));
        }
    }
    let mut shown = Vec::new();
    let categories = plan.new_categories();
    if !categories.is_empty() {
        fields.push(field(
            "Categorías que se crean",
            categories_line(&categories),
        ));
        shown.extend(
            plan.rows
                .iter()
                .find_map(|r| r.new_category.as_ref().map(|c| c.0.clone())),
        );
    }
    let bad: Vec<_> = plan.rows.iter().filter(|r| r.act == Act::Problem).collect();
    for row in bad.iter().take(SHOWN_ROWS) {
        let Some(problem) = row.problems.first() else {
            continue;
        };
        shown.extend(problem.field.clone());
        fields.push(field(
            &format!("Fila {}", row.n),
            format!("{}: {}", clip(&problem.column, 40), problem.message),
        ));
    }
    if bad.len() > SHOWN_ROWS {
        fields.push(field(
            "Y además",
            format!("{} filas más", bad.len() - SHOWN_ROWS),
        ));
    }
    let subject = if object == PRODUCT {
        "Productos"
    } else {
        "Clientes"
    };
    let card = VantiosCardDto {
        subject: Some(subject.into()),
        notices: plan.problems.clone(),
        fields,
        ..VantiosCardDto::default()
    };
    (card, shown)
}

/// A summary within what its column holds, line breaks kept.
fn clip_lines(text: &str) -> String {
    match text.char_indices().nth(SUMMARY_CHARS) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_string(),
    }
}

/// Reads the file, makes the draft of the screen and plans it. `slug` is the screen of the
/// object. Nothing but the draft is written, and only when there is something to save.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn propose(
    state: &AppState,
    principal: &Principal,
    object: &str,
    slug: &str,
    file_name: &str,
    bytes: Vec<u8>,
    on_existing: Option<&str>,
    turn: &Turn,
) -> Result<Proposal, Refused> {
    let sheets = read_file(state, principal, object, file_name, bytes, turn).await?;
    let mut tx = begin(state, &principal.tenant).await?;
    let on_existing = on_existing.unwrap_or(UPDATE);
    let (loaded, _) = new_draft(&mut tx, principal, object, file_name, sheets, on_existing).await?;
    let sheet = chosen(&loaded)?.name.clone();
    let (context, plan) = planned(&mut tx, principal, &loaded).await?;
    let summary = plan.summary();
    let review = format!("/sellium/{slug}/import?load={}&step=review", loaded.row.id);
    let rows = left_out_rows(&plan, &context, &review);
    if summary.new + summary.update == 0 {
        let mut why = format!(
            "No hay nada para guardar: {}. No se propuso ni se guardó nada.",
            figures(&summary)
        );
        for problem in &plan.problems {
            why.push(' ');
            why.push_str(problem);
        }
        // The draft stays only when there is something to correct in it.
        if summary.problems > 0 {
            tx.commit().await.map_err(|e| internal(&e))?;
        }
        return Err(Refused::Nothing { why, rows });
    }
    let (mut card, shown) = card_of(&plan, object, file_name);
    if loaded.sheets.len() > 1 {
        card.fields
            .insert(1, field("Hoja", clip(&sheet, NAME_CHARS)));
    }
    let id = loaded.row.id;
    card.link = Some(VantiosCardLinkDto {
        label: "Revisar en la pantalla".into(),
        href: review,
    });
    let summary_text = card
        .fields
        .iter()
        .map(|f| format!("{}: {}", f.name, f.value))
        .chain(card.notices.iter().cloned())
        .collect::<Vec<_>>()
        .join("\n");
    let categories = plan.new_categories().len();
    // Field keys are named so that whoever may not read one of them does not read the card.
    let mut payload = json!({
        "object": object,
        "loadId": id.to_string(),
        "expected": { "new": summary.new, "update": summary.update, "categories": categories },
        "fields": shown.into_iter().map(|f| (f, Value::Bool(true))).collect::<serde_json::Map<_, _>>(),
    });
    if categories > 0 {
        payload["categories"] = json!({ "object": CATEGORY });
    }
    let words = if object == PRODUCT {
        "productos"
    } else {
        "clientes"
    };
    let told = format!(
        "Revisión del archivo: {}; {categories} categorías por crear. La carga NO se guardó: \
         quedó pendiente hasta que la persona la confirme en pantalla. Avisale que tiene que \
         confirmarla y no la repitas.{}",
        figures(&summary),
        if rows.is_empty() {
            rows
        } else {
            rows + " Si no las corrige y aprueba la tarjeta, se guarda el resto y esas quedan afuera."
        }
    );
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Proposal {
        payload,
        title: format!("Traer {words} desde un Excel"),
        summary: clip_lines(&summary_text),
        card,
        told,
    })
}

/// Saves the load of a stored proposal in the confirming transaction, which holds its claim.
/// Answers what happened and whether it had been saved before.
pub(crate) async fn save_proposed(
    tx: &mut TenantTx,
    principal: &Principal,
    payload: &Value,
    turn: &Turn,
) -> Result<(String, Uuid, bool), ApiError> {
    let invalid =
        || ApiError::conflict("AI_ACTION_UNSUPPORTED", "La acción guardada no es válida.");
    let id = payload
        .get("loadId")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(invalid)?;
    let expected = |key: &str| {
        payload["expected"][key]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or_else(invalid)
    };
    let request = ImportConfirmRequest {
        expected_new: expected("new")?,
        expected_update: expected("update")?,
        create_categories: expected("categories")? > 0,
        leave_out_problems: true,
    };
    let categories = Some(expected("categories")?);
    let saved = save::save_in_tx(tx, principal, &id.to_string(), &request, categories, turn).await;
    let saved = match saved {
        Ok(saved) => saved,
        // Rows that may not be written any more change the figures: say why, not that.
        Err(e) if e.code == "IMPORT_REVIEW_CHANGED" => {
            let object = payload["object"].as_str().ok_or_else(invalid)?;
            may_still_write(tx, principal, object, &request).await?;
            return Err(said_in_the_chat(e));
        }
        Err(e) => return Err(said_in_the_chat(e)),
    };
    let summary = match (&saved.load.result, saved.earlier) {
        (_, true) => "Esa carga ya estaba guardada: no se volvió a cargar nada.".to_string(),
        (Some(r), false) => format!(
            "Carga guardada: {} nuevos y {} actualizados.",
            r.created, r.updated
        ),
        (None, false) => "Carga guardada.".to_string(),
    };
    Ok((summary, id, saved.earlier))
}

/// Refuses when the create or the edit the proposal needs was taken from the person.
async fn may_still_write(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &str,
    request: &ImportConfirmRequest,
) -> Result<(), ApiError> {
    let object = load_by_api_name(tx, object).await?;
    for (rows, action, verb) in [
        (request.expected_new, Action::Create, "crear"),
        (request.expected_update, Action::Edit, "cambiar"),
    ] {
        let may = principal
            .require(ResourceType::Object, &object.permission_resource, action)
            .is_ok();
        if rows > 0 && !may {
            return Err(ApiError::forbidden(format!(
                "Ya no tenés permiso para {verb} estos registros. No se guardó nada."
            )));
        }
    }
    Ok(())
}

/// The errors of the screen, where what they ask is done differently in the chat.
fn said_in_the_chat(e: ApiError) -> ApiError {
    if e.code == "IMPORT_REVIEW_CHANGED" {
        return ApiError::conflict(
            "IMPORT_REVIEW_CHANGED",
            "Los datos cambiaron desde que se revisaron. No se guardó nada: guardala desde la \
             revisión o pedile a VantiOS que revise el archivo de nuevo.",
        );
    }
    if e.status == StatusCode::INTERNAL_SERVER_ERROR {
        return ApiError::new(
            e.status,
            "IMPORT_NOT_SAVED",
            "No se pudo guardar por un error nuestro. No se guardó nada: probá de nuevo.",
        );
    }
    save::certain(e, save::NOT_SAVED)
}

/// Commits the confirming transaction: a commit without an answer never says nothing was saved.
pub(crate) async fn commit_save(tx: TenantTx) -> Result<(), ApiError> {
    save::commit(tx).await
}
