//! VantiOS over the same import (sellium-loads S3-S5): the outline of an attached spreadsheet, a
//! proposal that makes the screen's draft and plans it, and its confirmation, which is the
//! screen's save in the confirming transaction. No second path writes.

use axum::http::StatusCode;
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_store::TenantTx;
use vantegrate_core_types::sellium_import::{
    ImportCategoryDto, ImportConfirmRequest, ImportSummaryDto,
};
use vantegrate_core_types::vantios::{VantiosCardDto, VantiosCardFieldDto, VantiosCardLinkDto};

use super::plan::{self, Act, CATEGORY, PRODUCT, Plan, UPDATE};
use super::read::Sheet;
use super::{Turn, chosen, new_draft, planned, read_file, save, sheets_of, turn};
use crate::app::AppState;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

/// What the card names of a long list.
const SHOWN_ROWS: usize = 5;
const SHOWN_CATEGORIES: usize = 10;
const NAME_CHARS: usize = 60;
const TITLE_CHARS: usize = 60;
const SHOWN_TITLES: usize = 30;
const SUMMARY_CHARS: usize = 1900;

fn clip(text: &str, max: usize) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text,
    }
}

/// A title that reads as a value (a number, an address) is not told: a sheet without titles
/// would hand over its first row.
fn title(text: &str) -> Option<String> {
    let text = text.trim();
    let value = text.contains('@')
        || text.chars().any(|c| c.is_ascii_digit()) && !text.chars().any(char::is_alphabetic);
    (!text.is_empty() && !value).then(|| clip(text, TITLE_CHARS))
}

fn outline_of(sheets: &[Sheet]) -> String {
    sheets
        .iter()
        .map(|sheet| {
            let name = clip(&sheet.name, NAME_CHARS);
            if sheet.over {
                return format!("Hoja «{name}»: más filas o columnas de las que se traen.");
            }
            let header = plan::detect_header("", sheet, &[]);
            let titles: Vec<String> = plan::titles(sheet, header)
                .iter()
                .filter_map(|t| title(t))
                .take(SHOWN_TITLES)
                .collect();
            format!(
                "Hoja «{name}»: {} filas. Columnas: {}",
                plan::data_rows(sheet, header).count(),
                titles.join(" | ")
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The sheets of a file as the model may know them: names, rows and column titles, no cell. A
/// file that cannot be read says why.
pub(crate) async fn outline(file_name: &str, bytes: Vec<u8>) -> Result<String, ApiError> {
    let turn = turn().await?;
    Ok(match sheets_of(&turn, file_name, bytes).await {
        Ok(sheets) => outline_of(&sheets),
        Err(e) => format!("No se pudo leer esta planilla. {}", e.detail),
    })
}

/// What a proposal stores and shows.
pub(crate) struct Proposal {
    pub payload: Value,
    pub title: String,
    pub summary: String,
    pub card: VantiosCardDto,
    /// What the model hears: figures only.
    pub told: String,
}

/// Why there is nothing to propose.
pub(crate) enum Refused {
    /// Every row is there already or has a problem: figures and the platform's own words.
    Nothing(String),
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
    let (_, plan) = planned(&mut tx, principal, &loaded).await?;
    let summary = plan.summary();
    if summary.new + summary.update == 0 {
        // Dropped without a commit: no draft is left.
        let mut why = format!(
            "No hay nada para guardar: {}. No se propuso ni se guardó nada.",
            figures(&summary)
        );
        for problem in &plan.problems {
            why.push(' ');
            why.push_str(problem);
        }
        return Err(Refused::Nothing(why));
    }
    let (mut card, shown) = card_of(&plan, object, file_name);
    if loaded.sheets.len() > 1 {
        card.fields
            .insert(1, field("Hoja", clip(&sheet, NAME_CHARS)));
    }
    let id = loaded.row.id;
    card.link = Some(VantiosCardLinkDto {
        label: "Revisar en la pantalla".into(),
        href: format!("/sellium/{slug}/import?load={id}&step=review"),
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
         confirmarla y no la repitas.",
        figures(&summary)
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
    let saved = save::save_in_tx(tx, principal, &id.to_string(), &request, turn)
        .await
        .map_err(said_in_the_chat)?;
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
