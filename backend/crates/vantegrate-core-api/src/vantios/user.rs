//! The caller's own side of VantiOS under `/api/v1/ai` (all behind [`VantiosUser`]):
//! `GET /threads` (history), `GET`/`PUT /prefs` (panel preferences kept on the server) and
//! `GET /suggestions?app=<slug>` (the questions of an empty chat). Every query is scoped to the
//! caller's own user id, so nobody reads or writes another person's threads or preferences.

use std::collections::HashMap;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use chrono::DateTime;
use uuid::Uuid;
use vantegrate_core_store::vantios::{AiThreadCursor, AiUserPrefs};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::vantios::{
    VantiosSuggestionsDto, VantiosThreadDto, VantiosThreadListDto, VantiosThreadRenameRequest,
    VantiosUserPrefsDto,
};

use super::VantiosUser;
use crate::app::AppState;
use crate::auth::parse_json;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

const DEFAULT_LIMIT: i64 = 20;
const MAX_LIMIT: i64 = 50;
const MAX_TITLE_CHARS: usize = 120;

fn bad(pointer: &str, detail: &str) -> ApiError {
    ApiError::validation(vec![FieldError {
        pointer: pointer.into(),
        detail: detail.into(),
    }])
}

fn encode_cursor(c: &AiThreadCursor) -> String {
    format!("{}_{}", c.updated_at.timestamp_micros(), c.id)
}

fn decode_cursor(raw: &str) -> Option<AiThreadCursor> {
    let (micros, id) = raw.split_once('_')?;
    Some(AiThreadCursor {
        updated_at: DateTime::from_timestamp_micros(micros.parse().ok()?)?,
        id: Uuid::parse_str(id).ok()?,
    })
}

pub(super) async fn list_threads(
    State(state): State<AppState>,
    guard: VantiosUser,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<VantiosThreadListDto>, ApiError> {
    let limit = match query.get("limit") {
        None => DEFAULT_LIMIT,
        Some(raw) => raw
            .parse::<i64>()
            .ok()
            .filter(|n| (1..=MAX_LIMIT).contains(n))
            .ok_or_else(|| bad("/limit", "El límite debe estar entre 1 y 50."))?,
    };
    let after = match query.get("cursor") {
        None => None,
        Some(raw) => Some(
            decode_cursor(raw)
                .ok_or_else(|| bad("/cursor", "El cursor de paginación no es válido."))?,
        ),
    };
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    // One more than shown tells whether there is a next page.
    let mut threads = tx
        .list_ai_threads(guard.principal.user.id, after, limit + 1)
        .await
        .map_err(|e| internal(&e))?;
    let more = i64::try_from(threads.len()).unwrap_or(i64::MAX) > limit;
    if more {
        threads.truncate(usize::try_from(limit).unwrap_or(0));
    }
    let can_delete_history = tx
        .ai_settings()
        .await
        .map_err(|e| internal(&e))?
        .users_can_delete_history;
    let next_cursor = threads.last().filter(|_| more).map(|t| {
        encode_cursor(&AiThreadCursor {
            updated_at: t.updated_at,
            id: t.id,
        })
    });
    Ok(Json(VantiosThreadListDto {
        items: threads.into_iter().map(thread_dto).collect(),
        next_cursor,
        can_delete_history,
    }))
}

fn thread_dto(t: vantegrate_core_store::vantios::AiThread) -> VantiosThreadDto {
    VantiosThreadDto {
        id: t.id.to_string(),
        title: t.title,
        app_slug: t.app_slug,
        created_at: t.created_at.to_rfc3339(),
        updated_at: t.updated_at.to_rfc3339(),
    }
}

/// `PATCH /threads/:id`: renames the caller's own conversation. Another person's thread, another
/// tenant's and a deleted one are all 404.
pub(super) async fn rename_thread(
    State(state): State<AppState>,
    guard: VantiosUser,
    Path(id): Path<Uuid>,
    body: Bytes,
) -> Result<Json<VantiosThreadDto>, ApiError> {
    let dto: VantiosThreadRenameRequest = parse_json(&body)?;
    let title = dto.title.trim();
    let chars = title.chars().count();
    if chars == 0 || chars > MAX_TITLE_CHARS {
        return Err(bad(
            "/title",
            "El nombre debe tener entre 1 y 120 caracteres.",
        ));
    }
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let thread = tx
        .rename_ai_thread(id, guard.principal.user.id, title)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(thread_dto(thread)))
}

/// `DELETE /threads/:id`: the caller's own conversation disappears now (soft delete); the
/// retention job removes it for good. Its pending actions stop being confirmable.
pub(super) async fn delete_thread(
    State(state): State<AppState>,
    guard: VantiosUser,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    if !tx
        .soft_delete_ai_thread(id, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::not_found());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /threads`: the caller's whole history, when the tenant allows it
/// (`users_can_delete_history`); 403 otherwise. Nobody else's conversations are touched.
pub(super) async fn delete_history(
    State(state): State<AppState>,
    guard: VantiosUser,
) -> Result<StatusCode, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    if !tx
        .ai_settings()
        .await
        .map_err(|e| internal(&e))?
        .users_can_delete_history
    {
        return Err(ApiError::forbidden(
            "Tu organización no permite borrar el historial de VantiOS.",
        ));
    }
    tx.soft_delete_ai_threads_of(guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}

fn prefs_dto(p: AiUserPrefs) -> VantiosUserPrefsDto {
    VantiosUserPrefsDto {
        show_steps: p.show_steps,
        open_with_context: p.open_with_context,
        enter_sends: p.enter_sends,
        voice_language: p.voice_language,
    }
}

/// `es`, `es-AR`, `pt-BR`: a language and an optional region of letters or digits.
fn valid_language_tag(tag: &str) -> bool {
    let mut parts = tag.split('-');
    let language = parts.next().unwrap_or_default();
    let region = parts.next();
    parts.next().is_none()
        && (2..=3).contains(&language.len())
        && language.chars().all(|c| c.is_ascii_lowercase())
        && region.is_none_or(|r| {
            (2..=8).contains(&r.len()) && r.chars().all(|c| c.is_ascii_alphanumeric())
        })
}

pub(super) async fn read_prefs(
    State(state): State<AppState>,
    guard: VantiosUser,
) -> Result<Json<VantiosUserPrefsDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let prefs = tx
        .ai_user_prefs(guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(prefs_dto(prefs)))
}

pub(super) async fn write_prefs(
    State(state): State<AppState>,
    guard: VantiosUser,
    body: Bytes,
) -> Result<Json<VantiosUserPrefsDto>, ApiError> {
    let dto: VantiosUserPrefsDto = parse_json(&body)?;
    if !valid_language_tag(&dto.voice_language) {
        return Err(bad(
            "/voiceLanguage",
            "El idioma de voz debe ser un código como es-AR o en-US.",
        ));
    }
    let prefs = AiUserPrefs {
        show_steps: dto.show_steps,
        open_with_context: dto.open_with_context,
        enter_sends: dto.enter_sends,
        voice_language: dto.voice_language,
    };
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    tx.upsert_ai_user_prefs(guard.principal.user.id, &prefs)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(prefs_dto(prefs)))
}

/// The questions shown while a chat is empty when the tenant has not written its own.
fn built_in_questions(app: &str) -> Vec<String> {
    let list: &[&str] = match app {
        "arconte" => &[
            "¿Por qué hay documentos con alertas hoy?",
            "Resumí lo que queda pendiente de aprobar",
            "¿Cuál es la tolerancia de desvío de precios?",
        ],
        "sellium" => &[
            "¿Qué conversaciones están esperando respuesta?",
            "Resumí la actividad de hoy",
            "¿Qué pedidos siguen sin despachar?",
        ],
        "" => &[
            "¿Qué apps tengo disponibles?",
            "¿Cómo empiezo con VantegrateOS?",
            "¿Qué puedo preguntarte?",
        ],
        _ => &[
            "¿Qué estoy viendo en esta pantalla?",
            "Resumí lo más importante de esta vista",
            "¿Qué puedo hacer acá?",
        ],
    };
    list.iter().map(ToString::to_string).collect()
}

pub(super) async fn suggestions(
    State(state): State<AppState>,
    guard: VantiosUser,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<VantiosSuggestionsDto>, ApiError> {
    let app = query
        .get("app")
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if app.chars().count() > 64 {
        return Err(bad("/app", "La app no es válida."));
    }
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let settings = tx.ai_settings().await.map_err(|e| internal(&e))?;
    let own = settings
        .suggested_questions
        .get(&app)
        .filter(|list| !list.is_empty());
    Ok(Json(match own {
        Some(list) => VantiosSuggestionsDto {
            app,
            questions: list.clone(),
            is_default: false,
        },
        None => VantiosSuggestionsDto {
            questions: built_in_questions(&app),
            app,
            is_default: true,
        },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cursor_round_trips_and_garbage_is_refused() {
        let c = AiThreadCursor {
            updated_at: DateTime::from_timestamp_micros(1_786_000_000_123_456).unwrap(),
            id: Uuid::now_v7(),
        };
        assert_eq!(decode_cursor(&encode_cursor(&c)), Some(c));
        for bad in ["", "x", "1_x", "x_00000000-0000-0000-0000-000000000000"] {
            assert!(decode_cursor(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn language_tags_are_a_language_and_an_optional_region() {
        for ok in ["es", "es-AR", "en-US", "pt-BR", "fil"] {
            assert!(valid_language_tag(ok), "{ok}");
        }
        for bad in ["", "E", "es_AR", "es-", "es-AR-x", "ES", "español", "es-A"] {
            assert!(!valid_language_tag(bad), "{bad}");
        }
    }
}
