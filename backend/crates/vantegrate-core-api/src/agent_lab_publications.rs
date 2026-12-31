//! Laboratorio → publicar en Arconte (L10a, S66-S70): `POST /api/v1/admin/lab/publications` makes
//! Arconte read with the rules a test found better, or goes back to the originals or to rules
//! published before. Every publication is one more row; the last is in force
//! ([`rules_in_force`](crate::arconte_reading::rules_in_force)).
//!
//! Gate: `tool.agent-lab:execute`, `tool.agent-lab-publish:execute` and the Arconte module. It takes
//! the company's lock of the Laboratory and reads the grants and every condition again inside the
//! transaction that writes. The audit names what was published, never the rules.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_store::lab_publications::{LabPublicationRow, NewLabPublication};
use vantegrate_core_store::lab_tests::LabTestRow;
use vantegrate_core_store::setup_audit::SetupAuditEntry;
use vantegrate_core_store::{TenantTx, new_id};
use vantegrate_core_types::agent_lab::{
    LabCurrentInstructionsDto, LabPublishBlock, LabPublishRequest, LabTestPublishDto,
};
use vantegrate_core_types::grants::{Action, ResourceType, TOOL_AGENT_LAB, TOOL_AGENT_LAB_PUBLISH};

use crate::agent_lab_cases::{gate, refuse};
use crate::agent_lab_tests::model_in_use;
use crate::app::AppState;
use crate::arconte::iso;
use crate::arconte_reading::{original_rules, rules_in_force, rules_of};
use crate::auth::parse_json;
use crate::capability::Principal;
use crate::error::{ApiError, code};
use crate::permission_sets::{begin, internal};

pub(crate) fn routes() -> Router<AppState> {
    Router::new().route("/publications", post(publish))
}

/// What is in force and where it came from (S72): the Laboratory shows it to whoever may enter.
pub(crate) async fn current_instructions(
    tx: &mut TenantTx,
) -> Result<LabCurrentInstructionsDto, ApiError> {
    let row = tx
        .lab_publication_in_force()
        .await
        .map_err(|e| internal(&e))?;
    // From the same row: another publication cannot land between the two.
    let rules = rules_of(row.as_ref().and_then(|p| p.rules.clone()));
    let version = match row.as_ref().and_then(|p| p.instructions_id) {
        Some(id) => tx.lab_instructions(id).await.map_err(|e| internal(&e))?,
        None => None,
    };
    let edited_since = version.is_some_and(|v| v.rules != rules);
    Ok(LabCurrentInstructionsDto {
        originals: row.as_ref().is_none_or(|p| p.instructions_id.is_none()),
        original_rules: original_rules().to_string(),
        publication_id: row.as_ref().map(|p| p.id.to_string()),
        instructions_id: row
            .as_ref()
            .and_then(|p| p.instructions_id)
            .map(|id| id.to_string()),
        name: row.as_ref().and_then(|p| p.name.clone()),
        since: row.as_ref().map(|p| iso(p.published_at)),
        published_by: row.map(|p| p.published_by),
        edited_since,
        rules,
    })
}

/// Why a test does not allow publishing what it tried (S67), or `None` when it does. The detail of
/// the test says it and [`publish`] asks it again.
async fn block(tx: &mut TenantTx, test: &LabTestRow) -> Result<Option<LabPublishBlock>, ApiError> {
    use LabPublishBlock as Why;
    let in_force = tx
        .lab_publication_in_force()
        .await
        .map_err(|e| internal(&e))?;
    let Some(version) = test.instructions_id else {
        return Ok(Some(if test.status == "finished" {
            Why::ModelsTest
        } else {
            Why::NotFinished
        }));
    };
    if in_force
        .is_some_and(|p| p.instructions_id == Some(version) && p.rules == test.instructions_rules)
    {
        return Ok(Some(Why::InUse));
    }
    if test.status != "finished" {
        return Ok(Some(Why::NotFinished));
    }
    if test.picked.is_some() || test.case_group != "reserved" {
        return Ok(Some(Why::NotReserved));
    }
    if test.verdict.as_deref() != Some("better") {
        return Ok(Some(Why::NotBetter));
    }
    let version = tx
        .lab_instructions(version)
        .await
        .map_err(|e| internal(&e))?;
    let Some(version) = version.filter(|v| v.deleted_at.is_none()) else {
        return Ok(Some(Why::VersionDeleted));
    };
    if Some(&version.rules) != test.instructions_rules.as_ref() {
        return Ok(Some(Why::VersionChanged));
    }
    let rules = rules_in_force(tx).await.map_err(|e| internal(&e))?;
    if Some(&rules) != test.current_rules.as_ref() {
        return Ok(Some(Why::RulesChanged));
    }
    if model_in_use(tx).await? != test.used_model {
        return Ok(Some(Why::ModelChanged));
    }
    Ok(None)
}

pub(crate) async fn publishable(
    tx: &mut TenantTx,
    test: &LabTestRow,
) -> Result<LabTestPublishDto, ApiError> {
    let reason = block(tx, test).await?;
    Ok(LabTestPublishDto {
        can_publish: reason.is_none(),
        reason,
    })
}

fn refused(why: LabPublishBlock) -> ApiError {
    use LabPublishBlock as Why;
    let (code, detail) = match why {
        Why::NotFinished => (
            code::LAB_PUBLISH_NOT_FINISHED,
            "Solo se publica desde una prueba que terminó de leer todo.",
        ),
        Why::ModelsTest => (
            code::LAB_PUBLISH_MODELS_TEST,
            "Esta prueba compara modelos. Para publicar, probá unas instrucciones.",
        ),
        Why::NotReserved => (
            code::LAB_PUBLISH_NOT_RESERVED,
            "La prueba tiene que usar todas las facturas «Para decidir».",
        ),
        Why::NotBetter => (
            code::LAB_PUBLISH_NOT_BETTER,
            "Solo se publica si la prueba dice «Conviene».",
        ),
        Why::VersionDeleted => (
            code::LAB_PUBLISH_VERSION_DELETED,
            "La versión que se probó está eliminada.",
        ),
        Why::VersionChanged => (
            code::LAB_PUBLISH_VERSION_CHANGED,
            "La versión cambió después de la prueba. Probala de nuevo.",
        ),
        Why::RulesChanged => (
            code::LAB_PUBLISH_RULES_CHANGED,
            "Las instrucciones en uso ya no son las de la prueba. Probá de nuevo.",
        ),
        Why::ModelChanged => (
            code::LAB_PUBLISH_MODEL_CHANGED,
            "El modelo en uso ya no es el de la prueba. Probá de nuevo.",
        ),
        // Answered 200 before getting here.
        Why::InUse => (code::CONFLICT, "Eso ya está en uso."),
    };
    ApiError::conflict(code, detail)
}

/// Exactly one of the three.
enum Asked {
    Test(String),
    Again(String),
    Originals,
}

fn asked(req: LabPublishRequest) -> Result<Asked, ApiError> {
    match (req.test_id, req.publication_id, req.originals == Some(true)) {
        (Some(test), None, false) => Ok(Asked::Test(test)),
        (None, Some(publication), false) => Ok(Asked::Again(publication)),
        (None, None, true) => Ok(Asked::Originals),
        _ => Err(refuse(
            "/testId",
            "Elegí qué publicar: una prueba, una publicada antes o las originales.",
        )),
    }
}

fn missing(detail: &str) -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, code::NOT_FOUND, detail)
}

async fn stored_publication(tx: &mut TenantTx, id: &str) -> Result<LabPublicationRow, ApiError> {
    let found = match Uuid::parse_str(id) {
        Ok(id) => tx.lab_publication(id).await.map_err(|e| internal(&e))?,
        Err(_) => None,
    };
    found.ok_or_else(|| missing("Esa publicación no existe."))
}

async fn write(
    tx: &mut TenantTx,
    actor: Uuid,
    version: Option<(Uuid, &str, &str)>,
    test_id: Option<Uuid>,
    after: &Value,
) -> Result<(), ApiError> {
    let id = new_id();
    tx.insert_lab_publication(&NewLabPublication {
        id,
        version,
        test_id,
        actor,
    })
    .await
    .map_err(|e| internal(&e))?;
    tx.insert_setup_audit(&SetupAuditEntry {
        actor,
        action: "publish",
        section: "laboratory",
        target_type: "publication",
        target_key: &id.to_string(),
        before: None,
        after: Some(after),
    })
    .await
    .map_err(|e| internal(&e))
}

/// 201 with what is now in force; 200, with no new row, when that was in force already.
async fn publish(
    State(state): State<AppState>,
    principal: Principal,
    body: Bytes,
) -> Result<(StatusCode, Json<LabCurrentInstructionsDto>), ApiError> {
    gate(&principal)?;
    principal.require(ResourceType::Tool, TOOL_AGENT_LAB_PUBLISH, Action::Execute)?;
    let asked = asked(parse_json(&body)?)?;
    let actor = principal.user.id;
    let mut tx = begin(&state, &principal.tenant).await?;
    // The turn first, in its own statement: what is read next is current (AGENTS.md lesson 14).
    tx.lock_lab_cases().await.map_err(|e| internal(&e))?;
    let held = tx
        .effective_capabilities(actor)
        .await
        .map_err(|e| internal(&e))?;
    if !held.allows(ResourceType::Tool, TOOL_AGENT_LAB, Action::Execute)
        || !held.allows(ResourceType::Tool, TOOL_AGENT_LAB_PUBLISH, Action::Execute)
    {
        return Err(ApiError::forbidden(
            "No tenés permiso para publicar instrucciones en Arconte",
        ));
    }
    let in_force = tx
        .lab_publication_in_force()
        .await
        .map_err(|e| internal(&e))?;
    let written = match asked {
        Asked::Test(id) => {
            let test = match Uuid::parse_str(&id) {
                Ok(id) => tx.lab_test(id).await.map_err(|e| internal(&e))?,
                Err(_) => None,
            };
            let test = test.ok_or_else(|| missing("La prueba no existe."))?;
            match block(&mut tx, &test).await? {
                Some(LabPublishBlock::InUse) => false,
                Some(why) => return Err(refused(why)),
                None => {
                    let version = match test.instructions_id {
                        Some(id) => tx.lab_instructions(id).await.map_err(|e| internal(&e))?,
                        None => None,
                    };
                    let version = version.ok_or_else(|| refused(LabPublishBlock::ModelsTest))?;
                    let copy = (version.id, version.name.as_str(), version.rules.as_str());
                    let after = json!({ "name": version.name, "testId": test.id });
                    write(&mut tx, actor, Some(copy), Some(test.id), &after).await?;
                    true
                }
            }
        }
        Asked::Again(id) => {
            let old = stored_publication(&mut tx, &id).await?;
            let copy = match (old.instructions_id, &old.name, &old.rules) {
                (Some(version), Some(name), Some(rules)) => {
                    Some((version, name.as_str(), rules.as_str()))
                }
                _ => None,
            };
            let same = match &in_force {
                Some(p) => p.instructions_id == old.instructions_id && p.rules == old.rules,
                None => copy.is_none(),
            };
            if !same {
                let after = json!({ "name": old.name, "publicationId": old.id });
                write(&mut tx, actor, copy, None, &after).await?;
            }
            !same
        }
        Asked::Originals => {
            let published = in_force.is_some_and(|p| p.instructions_id.is_some());
            if published {
                write(&mut tx, actor, None, None, &json!({ "originals": true })).await?;
            }
            published
        }
    };
    let out = current_instructions(&mut tx).await?;
    tx.commit().await.map_err(|e| internal(&e))?;
    let status = if written {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((status, Json(out)))
}
