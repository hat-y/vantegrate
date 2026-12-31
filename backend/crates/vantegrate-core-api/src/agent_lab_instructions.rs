//! Laboratorio → Instrucciones (L8a, S49-S51): `/api/v1/admin/lab/instructions`. A company's
//! versions of the reading rules, to try them next to the ones in use. Nothing here changes what
//! Arconte reads with: that is `agent_lab_publications`.
//!
//! Gate: `tool.agent-lab:execute` and the Arconte module. Every write takes the company's lock and
//! reads the grant again. The audit names the version and what changed, never the rules.

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_store::lab_instructions::{LabInstructionsRow, LabInstructionsTestRow};
use vantegrate_core_store::lab_publications::LabPublicationRow;
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::{TenantTx, new_id};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::agent_lab::{
    LabInstructionsCreateRequest, LabInstructionsDto, LabInstructionsListDto,
    LabInstructionsTestDto, LabInstructionsUpdateRequest, LabPublishedDto,
    MAX_LAB_INSTRUCTIONS_NAME, MAX_LAB_INSTRUCTIONS_RULES,
};

use crate::agent_lab_cases::{gate, is_hidden, writing};
use crate::agent_lab_publications::current_instructions;
use crate::app::AppState;
use crate::arconte::iso;
use crate::arconte_reading::rules_in_force;
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::{ApiError, code};
use crate::lab_engine::word;
use crate::permission_sets::{begin, internal};

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/instructions", get(list).post(create))
        .route("/instructions/{id}", get(read).put(update))
        .route("/instructions/{id}/delete", post(delete))
        .route("/instructions/{id}/restore", post(restore))
}

/// Why these cannot be reading rules, for the person.
pub(crate) fn rules_problem(rules: &str) -> Option<&'static str> {
    let fits = !rules.trim().is_empty()
        && rules.chars().count() <= MAX_LAB_INSTRUCTIONS_RULES
        && !rules.contains('\0');
    (!fits).then_some("Escribí las reglas, hasta 20.000 caracteres.")
}

/// What the list calls the rules in use: no version may pass for them.
const IN_USE: &str = "las de hoy";

/// The name as it is seen, so that two that look the same are the same.
fn visible_name(raw: &str) -> String {
    let seen: String = raw.chars().filter(|c| !is_hidden(*c)).collect();
    seen.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The name as it is kept, once both are fine.
fn checked(name: &str, rules: &str) -> Result<String, ApiError> {
    let name = visible_name(name);
    let mut errors = Vec::new();
    let mut refuse = |pointer: &str, detail: &str| {
        errors.push(FieldError {
            pointer: pointer.into(),
            detail: detail.into(),
        });
    };
    if name.is_empty()
        || name.chars().count() > MAX_LAB_INSTRUCTIONS_NAME
        || name.chars().any(char::is_control)
    {
        refuse("/name", "Poné un nombre de hasta 80 caracteres.");
    }
    if let Some(problem) = rules_problem(rules) {
        refuse("/rules", problem);
    }
    if errors.is_empty() {
        return Ok(name);
    }
    let mut e = ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        code::VALIDATION_ERROR,
        "Revisá los datos ingresados",
    );
    e.errors = errors;
    Err(e)
}

fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        code::NOT_FOUND,
        "La versión no existe.",
    )
}

/// [`writing`], refused in the words of this page.
async fn editing(tx: &mut TenantTx, principal: &Principal) -> Result<(), ApiError> {
    writing(tx, principal).await.map_err(|e| {
        if e.status == StatusCode::FORBIDDEN {
            ApiError::forbidden("No tenés permiso para cambiar las instrucciones del Laboratorio")
        } else {
            e
        }
    })
}

async fn ensure_free(tx: &mut TenantTx, name: &str, except: Uuid) -> Result<(), ApiError> {
    if name.to_lowercase() == IN_USE
        || tx
            .lab_instructions_name_taken(name, except)
            .await
            .map_err(|e| internal(&e))?
    {
        return Err(ApiError::conflict(
            code::LAB_INSTRUCTIONS_NAME_TAKEN,
            "Ya hay una versión con ese nombre.",
        ));
    }
    Ok(())
}

async fn find(tx: &mut TenantTx, id: &str) -> Result<LabInstructionsRow, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| not_found())?;
    tx.lab_instructions(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)
}

fn last_test(row: &LabInstructionsTestRow) -> Result<LabInstructionsTestDto, ApiError> {
    let read = |e| ApiError::internal(&e);
    Ok(LabInstructionsTestDto {
        id: row.id.to_string(),
        status: word(&row.status).map_err(read)?,
        verdict: row.verdict.as_deref().map(word).transpose().map_err(read)?,
        created_at: iso(row.created_at),
    })
}

/// What the versions of a company are shown with.
struct Beside {
    tests: Vec<LabInstructionsTestRow>,
    publications: Vec<LabPublicationRow>,
    /// The version Arconte reads with.
    in_use: Option<Uuid>,
}

async fn beside(tx: &mut TenantTx) -> Result<Beside, ApiError> {
    Ok(Beside {
        tests: tx
            .lab_instructions_last_tests()
            .await
            .map_err(|e| internal(&e))?,
        publications: tx.lab_last_publications().await.map_err(|e| internal(&e))?,
        in_use: tx
            .lab_publication_in_force()
            .await
            .map_err(|e| internal(&e))?
            .and_then(|p| p.instructions_id),
    })
}

/// `None` for a return to the originals.
fn published(row: &LabPublicationRow, edited_since: bool) -> Option<LabPublishedDto> {
    let (name, rules) = (row.name.clone()?, row.rules.clone()?);
    Some(LabPublishedDto {
        publication_id: row.id.to_string(),
        edited_since,
        name,
        rules,
        published_at: iso(row.published_at),
        published_by: row.published_by.clone(),
    })
}

fn dto(row: LabInstructionsRow, beside: &Beside) -> Result<LabInstructionsDto, ApiError> {
    let tests = &beside.tests;
    let publication = beside
        .publications
        .iter()
        .find(|p| p.instructions_id == Some(row.id))
        .and_then(|p| published(p, p.rules.as_ref() != Some(&row.rules)));
    let tried = tests.iter().find(|t| t.instructions_id == row.id);
    Ok(LabInstructionsDto {
        in_use: beside.in_use == Some(row.id),
        published: publication,
        current: None,
        id: row.id.to_string(),
        name: row.name,
        rules: row.rules,
        revision: row.revision,
        created_at: iso(row.created_at),
        updated_at: iso(row.updated_at),
        deleted_at: row.deleted_at.map(iso),
        last_test: tried.map(last_test).transpose()?,
    })
}

/// The version as it is now.
async fn current(tx: &mut TenantTx, id: Uuid) -> Result<LabInstructionsDto, ApiError> {
    let row = tx
        .lab_instructions(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(not_found)?;
    let mut out = dto(row, &beside(tx).await?)?;
    out.current = Some(current_instructions(tx).await?);
    Ok(out)
}

async fn audit(
    tx: &mut TenantTx,
    actor: Uuid,
    action: &str,
    id: Uuid,
    after: &Value,
) -> Result<(), ApiError> {
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action,
        section: "laboratory",
        target_type: "instructions",
        target_key: &id.to_string(),
        before: None,
        after: Some(after),
    })
    .await
    .map_err(|e| internal(&e))
}

#[derive(Deserialize)]
struct ListQuery {
    #[serde(default)]
    deleted: bool,
}

async fn list(
    State(state): State<AppState>,
    principal: Principal,
    Query(query): Query<ListQuery>,
) -> Result<Json<LabInstructionsListDto>, ApiError> {
    gate(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let rows = tx
        .lab_instructions_list(query.deleted)
        .await
        .map_err(|e| internal(&e))?;
    let beside = beside(&mut tx).await?;
    let earlier = if query.deleted {
        Vec::new()
    } else {
        tx.lab_earlier_publications()
            .await
            .map_err(|e| internal(&e))?
    };
    Ok(Json(LabInstructionsListDto {
        earlier: earlier
            .iter()
            .filter_map(|r| published(&r.publication, r.edited_since))
            .collect(),
        current: current_instructions(&mut tx).await?,
        versions: rows
            .into_iter()
            .map(|row| dto(row, &beside))
            .collect::<Result<_, _>>()?,
    }))
}

async fn read(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<LabInstructionsDto>, ApiError> {
    gate(&principal)?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let id = find(&mut tx, &id).await?.id;
    Ok(Json(current(&mut tx, id).await?))
}

async fn create(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<(StatusCode, Json<LabInstructionsDto>), ApiError> {
    gate(&principal)?;
    let req: LabInstructionsCreateRequest = parse_json(&body)?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    editing(&mut tx, &principal).await?;
    // Without rules of its own it starts from the ones in use, read under the company's turn.
    let rules = match req.rules {
        Some(rules) => rules,
        None => rules_in_force(&mut tx).await.map_err(|e| internal(&e))?,
    };
    let rules = rules.as_str();
    let name = checked(&req.name, rules)?;
    let id = new_id();
    ensure_free(&mut tx, &name, id).await?;
    tx.insert_lab_instructions(id, &name, rules, actor)
        .await
        .map_err(|e| internal(&e))?;
    audit(&mut tx, actor, "create", id, &json!({ "name": name })).await?;
    let out = current(&mut tx, id).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(out)))
}

async fn update(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<LabInstructionsDto>, ApiError> {
    gate(&principal)?;
    let req: LabInstructionsUpdateRequest = parse_json(&body)?;
    let name = checked(&req.name, &req.rules)?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    editing(&mut tx, &principal).await?;
    let row = find(&mut tx, &id).await?;
    if row.deleted_at.is_some() {
        return Err(not_found());
    }
    if row.revision != req.revision {
        return Err(ApiError::conflict(
            code::LAB_INSTRUCTIONS_CHANGED,
            "Alguien cambió esta versión mientras la mirabas. Volvé a abrirla.",
        ));
    }
    let changed: Vec<&str> = [
        ("name", row.name != name),
        ("rules", row.rules != req.rules),
    ]
    .into_iter()
    .filter_map(|(field, differs)| differs.then_some(field))
    .collect();
    if !changed.is_empty() {
        ensure_free(&mut tx, &name, row.id).await?;
        tx.update_lab_instructions(row.id, &name, &req.rules, actor)
            .await
            .map_err(|e| internal(&e))?;
        let after = json!({ "name": name, "changed": changed });
        audit(&mut tx, actor, "update", row.id, &after).await?;
    }
    let out = current(&mut tx, row.id).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(out))
}

/// Deletes or takes back; asking for what already is changes nothing.
async fn mark(
    state: &AppState,
    principal: &Principal,
    id: &str,
    deleted: bool,
) -> Result<Json<LabInstructionsDto>, ApiError> {
    gate(principal)?;
    let actor = principal.user.id;
    let mut tx = begin(state, &principal.tenant).await?;
    editing(&mut tx, principal).await?;
    let row = find(&mut tx, id).await?;
    if row.deleted_at.is_some() != deleted {
        let in_use = tx
            .lab_publication_in_force()
            .await
            .map_err(|e| internal(&e))?
            .and_then(|p| p.instructions_id);
        if deleted && in_use == Some(row.id) {
            return Err(ApiError::conflict(
                code::LAB_INSTRUCTIONS_IN_USE,
                "Arconte lee con esta versión. Publicá otra o volvé a las originales antes de \
                 eliminarla.",
            ));
        }
        if !deleted {
            ensure_free(&mut tx, &row.name, row.id).await?;
        }
        tx.set_lab_instructions_deleted(row.id, deleted, actor)
            .await
            .map_err(|e| internal(&e))?;
        let action = if deleted { "delete" } else { "restore" };
        audit(&mut tx, actor, action, row.id, &json!({ "name": row.name })).await?;
    }
    let out = current(&mut tx, row.id).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(out))
}

async fn delete(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<LabInstructionsDto>, ApiError> {
    mark(&state, &principal, &id, true).await
}

async fn restore(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<LabInstructionsDto>, ApiError> {
    mark(&state, &principal, &id, false).await
}

#[cfg(test)]
mod tests {
    use super::visible_name;

    #[test]
    fn two_names_that_look_the_same_are_the_same() {
        for raw in [
            "Moneda en pesos",
            "  Moneda\u{a0}en \n pesos\t",
            "Moneda\u{200b} en pesos\u{feff}",
            "\u{202e}Moneda en pesos\u{2069}",
        ] {
            assert_eq!(visible_name(raw), "Moneda en pesos", "{raw:?}");
        }
        assert_eq!(visible_name("\u{200b} \u{2060}"), "");
    }
}
