//! The rows a load does not bring in, as a file with «Qué corregir» (sellium-excel S4).

use std::collections::{BTreeMap, BTreeSet};

use axum::extract::{Path, Query, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::plan::{self, Act, Context, Plan, Setup};
use super::read::Sheet;
use super::{chosen, columns, gate, invalid, load, not_found, parse_stored, planned};
use crate::app::AppState;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::permission_sets::begin;
use crate::spreadsheet::{self, Cell, FileFormat};

/// The rows not brought in, as the file had them plus their corrections.
#[derive(Debug, Default, Serialize, Deserialize)]
pub(super) struct Report {
    headers: Vec<String>,
    rows: Vec<Vec<Value>>,
}

pub(super) fn report(sheet: &Sheet, setup: &Setup, context: &Context, plan: &Plan) -> Report {
    let titles = plan::titles(sheet, setup.header_row);
    let mut headers: Vec<String> = (0..titles.len())
        .map(|i| plan::title_of(&titles, i))
        .collect();
    // A corrected field no column holds gets one of its own.
    let mapped: BTreeSet<&String> = setup.mapping.values().collect();
    let extra: BTreeSet<&String> = setup
        .corrections
        .values()
        .flat_map(BTreeMap::keys)
        .filter(|f| !mapped.contains(f))
        .collect();
    for field in &extra {
        headers.push(
            context
                .target(field)
                .map_or_else(|| (*field).clone(), |t| t.label.clone()),
        );
    }
    headers.extend(["Fila".to_string(), "Qué corregir".to_string()]);
    let cells: BTreeMap<u32, &Vec<Value>> = plan::data_rows(sheet, setup.header_row)
        .map(|r| (r.n, &r.cells))
        .collect();
    let rows = plan
        .rows
        .iter()
        .filter(|r| matches!(r.act, Act::Problem | Act::LeftOut))
        .map(|planned| {
            let mut out = cells
                .get(&planned.n)
                .map_or_else(Vec::new, |c| (*c).clone());
            out.resize(titles.len(), Value::Null);
            let corrected = setup.corrections.get(&planned.n);
            let text = |v: &Option<String>| Value::String(v.clone().unwrap_or_default());
            for (column, field) in &setup.mapping {
                if let Some(value) = corrected.and_then(|c| c.get(field))
                    && let Some(cell) = out.get_mut(*column as usize)
                {
                    *cell = text(value);
                }
            }
            for field in &extra {
                out.push(
                    corrected
                        .and_then(|c| c.get(*field))
                        .map_or(Value::Null, text),
                );
            }
            out.push(Value::from(planned.n));
            let what = if planned.problems.is_empty() {
                "La dejaste afuera.".to_string()
            } else {
                planned
                    .problems
                    .iter()
                    .map(|p| format!("{}: {}", p.column, p.message))
                    .collect::<Vec<_>>()
                    .join(" ")
            };
            out.push(Value::String(what));
            out
        })
        .collect();
    Report { headers, rows }
}

#[derive(Debug, Deserialize)]
pub(super) struct FileQuery {
    format: Option<String>,
}

/// The rows with problems, or left out, as a file with «Qué corregir».
pub(super) async fn problems(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(query): Query<FileQuery>,
) -> Result<Response, ApiError> {
    gate(&principal)?;
    let turn = super::turn_for(&state, &principal, &id).await?;
    let format = FileFormat::parse(query.format.as_deref().unwrap_or("xlsx"))
        .ok_or_else(|| invalid("El formato tiene que ser xlsx o csv."))?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let loaded = load(&mut tx, &principal, &id, false, &turn).await?;
    let report = if loaded.row.status == "draft" {
        let (context, plan) = planned(&mut tx, &principal, &loaded).await?;
        report(chosen(&loaded)?, &loaded.setup, &context, &plan)
    } else {
        #[derive(Deserialize)]
        struct Saved {
            report: Report,
        }
        let raw = loaded.row.result.as_deref().ok_or_else(not_found)?;
        parse_stored::<Saved>(raw)?.report
    };
    drop(tx);
    // Up to a million cells: off the request threads, as the export.
    let file = super::off_thread(&turn, move |_| {
        let rows: Vec<Vec<Cell>> = report
            .rows
            .iter()
            .map(|row| {
                row.iter()
                    .map(|v| match v {
                        Value::Null => Cell::Empty,
                        Value::Number(n) => Cell::Number(n.to_string()),
                        other => Cell::Text(columns::text_of(other)),
                    })
                    .collect()
            })
            .collect();
        spreadsheet::build(format, "Para corregir", &report.headers, &rows)
    })
    .await
    .map_err(|e| ApiError::internal(&e))?
    .map_err(|e| ApiError::internal(&e))?;
    Ok((
        [
            (header::CONTENT_TYPE, file.content_type.to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!(
                    "attachment; filename=\"filas-para-corregir.{}\"",
                    file.extension
                ),
            ),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        file.bytes,
    )
        .into_response())
}
