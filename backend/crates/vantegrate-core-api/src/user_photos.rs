//! The photo of a person (setup-vantegrate-look T14, S13, S19f).
//!
//! * `PUT|DELETE /api/v1/me/photo`: the signed-in person, no grant. In "Ver como" it follows the
//!   other `/me` writes (the display name): it changes the viewed person, audited with the
//!   administrator as impersonator.
//! * `PUT|DELETE /api/v1/admin/users/{id}/photo`: `setup:manage` AND `tool.user-photos:execute`.
//! * `GET /api/v1/users/{id}/photo`: any signed-in person of the tenant.
//!
//! Stored and validated like the company logo: the type comes from the bytes (never SVG), and the
//! metadata is removed before storing ([`crate::photo_clean`]).

use axum::Json;
use axum::Router;
use axum::body::Body;
use axum::extract::{Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::Response;
use axum::routing::{get, put};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use vantegrate_core_store::user_photos::NewUserPhoto;
use vantegrate_core_types::FieldError;
use vantegrate_core_types::grants::{Action, ResourceType, TOOL_USER_PHOTOS};
use vantegrate_core_types::users::{
    USER_PHOTO_BODY_LIMIT, USER_PHOTO_CONTENT_TYPES, USER_PHOTO_MAX_BYTES,
    USER_PHOTO_MAX_DIMENSION, UserPhotoResponse, user_photo_url,
};

use crate::app::AppState;
use crate::capability::{Principal, RequireCapability, SessionPrincipal, SetupManage};
use crate::error::{ApiError, code};
use crate::media_image::{Sniffed, sniff};
use crate::multipart;
use crate::permission_sets::{begin, internal};
use crate::photo_clean;

/// Merged into `/me`.
pub fn me_routes() -> Router<AppState> {
    Router::new().route("/photo", put(upload_own).delete(delete_own))
}

/// Merged into `/admin/users`.
pub fn admin_routes() -> Router<AppState> {
    Router::new().route("/{id}/photo", put(upload_other).delete(delete_other))
}

/// Merged into `/users`.
pub fn user_routes() -> Router<AppState> {
    Router::new().route("/{id}/photo", get(serve))
}

fn file_error(detail: &str) -> ApiError {
    ApiError::validation(vec![FieldError {
        pointer: "/file".into(),
        detail: detail.into(),
    }])
}

fn too_large() -> ApiError {
    ApiError::new(
        StatusCode::PAYLOAD_TOO_LARGE,
        code::PAYLOAD_TOO_LARGE,
        "La foto no puede superar los 5 MB",
    )
}

fn unreadable() -> ApiError {
    ApiError::unprocessable(
        "MEDIA_DIMENSIONS_UNREADABLE",
        "No pudimos leer la imagen",
        vec![FieldError {
            pointer: "/file".into(),
            detail: "El archivo de imagen está dañado o incompleto".into(),
        }],
    )
}

/// The `file` part of the form, checked by its bytes and without metadata.
async fn read_photo(request: Request) -> Result<NewUserPhoto, ApiError> {
    let (parts, body) = request.into_parts();
    let bytes = axum::body::to_bytes(body, USER_PHOTO_BODY_LIMIT)
        .await
        .map_err(|_| too_large())?;
    let boundary = parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(multipart::boundary)
        .ok_or_else(|| file_error("El cuerpo debe enviarse como multipart/form-data"))?;
    let form = multipart::parse(&bytes, &boundary)
        .map_err(|_| file_error("No se pudo leer el archivo"))?;
    let file = form
        .into_iter()
        .find(|p| p.name == "file")
        .ok_or_else(|| file_error("Seleccioná una imagen para subir"))?;
    if file.data.is_empty() {
        return Err(file_error("El archivo está vacío"));
    }
    if file.data.len() > USER_PHOTO_MAX_BYTES {
        return Err(too_large());
    }
    let info = match sniff(file.data) {
        Sniffed::Image(info) if USER_PHOTO_CONTENT_TYPES.contains(&info.content_type) => info,
        Sniffed::Image(_) | Sniffed::NotAnImage => {
            return Err(ApiError::new(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "USER_PHOTO_TYPE_NOT_ALLOWED",
                "La foto debe estar en formato PNG, JPG o WebP",
            ));
        }
        Sniffed::Unreadable(_) => return Err(unreadable()),
    };
    if info.width > USER_PHOTO_MAX_DIMENSION || info.height > USER_PHOTO_MAX_DIMENSION {
        return Err(file_error("La foto no puede superar 4096×4096 px"));
    }
    let clean = photo_clean::clean(info.content_type, file.data).ok_or_else(unreadable)?;
    Ok(NewUserPhoto {
        content_type: info.content_type.to_string(),
        sha256: format!("{:x}", Sha256::digest(&clean)),
        width: info.width as i32,
        height: info.height as i32,
        bytes: clean,
    })
}

async fn store(
    state: &AppState,
    principal: &Principal,
    user_id: Uuid,
    photo: NewUserPhoto,
) -> Result<Json<UserPhotoResponse>, ApiError> {
    let mut tx = begin(state, &principal.tenant).await?;
    if !tx
        .set_user_photo(principal.user.id, user_id, &photo)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::user_not_found());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(UserPhotoResponse {
        photo_url: Some(user_photo_url(&user_id.to_string(), &photo.sha256)),
    }))
}

async fn remove(
    state: &AppState,
    principal: &Principal,
    user_id: Uuid,
) -> Result<Json<UserPhotoResponse>, ApiError> {
    let mut tx = begin(state, &principal.tenant).await?;
    if !tx
        .delete_user_photo(principal.user.id, user_id)
        .await
        .map_err(|e| internal(&e))?
    {
        return Err(ApiError::user_not_found());
    }
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(UserPhotoResponse { photo_url: None }))
}

async fn upload_own(
    State(state): State<AppState>,
    SessionPrincipal(principal): SessionPrincipal,
    request: Request,
) -> Result<Json<UserPhotoResponse>, ApiError> {
    let photo = read_photo(request).await?;
    store(&state, &principal, principal.user.id, photo).await
}

async fn delete_own(
    State(state): State<AppState>,
    SessionPrincipal(principal): SessionPrincipal,
) -> Result<Json<UserPhotoResponse>, ApiError> {
    remove(&state, &principal, principal.user.id).await
}

/// `setup:manage` is the extractor; the photo grant is asked before the body is read.
fn other_person(principal: &Principal, id: &str) -> Result<Uuid, ApiError> {
    principal.require(ResourceType::Tool, TOOL_USER_PHOTOS, Action::Execute)?;
    Uuid::parse_str(id).map_err(|_| ApiError::user_not_found())
}

async fn upload_other(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
    request: Request,
) -> Result<Json<UserPhotoResponse>, ApiError> {
    let user_id = other_person(&guard.principal, &id)?;
    let photo = read_photo(request).await?;
    store(&state, &guard.principal, user_id, photo).await
}

async fn delete_other(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(id): Path<String>,
) -> Result<Json<UserPhotoResponse>, ApiError> {
    let user_id = other_person(&guard.principal, &id)?;
    remove(&state, &guard.principal, user_id).await
}

#[derive(serde::Deserialize)]
struct Version {
    v: Option<String>,
}

/// The bytes with their SHA-256 as `ETag`. The URL of the current version (`?v=`) may be kept for
/// good; any other is revalidated.
async fn serve(
    State(state): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(version): Query<Version>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user_id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let mut tx = begin(&state, &principal.tenant).await?;
    let photo = tx
        .user_photo(user_id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(ApiError::not_found)?;
    let etag = format!("\"{}\"", photo.sha256);
    let cache = if version.v.as_deref() == Some(photo.sha256.as_str()) {
        "private, max-age=31536000, immutable"
    } else {
        "private, no-cache"
    };
    let unchanged = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| crate::settings::etag_matches(v, &etag));
    let mut response = Response::builder()
        .header(header::ETAG, &etag)
        .header(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    let body = if unchanged {
        response = response.status(StatusCode::NOT_MODIFIED);
        Body::empty()
    } else {
        response = response
            .header(header::CONTENT_TYPE, &photo.content_type)
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
        Body::from(photo.bytes)
    };
    response.body(body).map_err(|e| ApiError::internal(&e))
}
