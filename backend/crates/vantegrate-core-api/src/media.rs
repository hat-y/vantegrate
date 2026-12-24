//! Product media on object storage (T45, S31, ADR-0001 D62): the TS legacy paths
//! `POST|GET /api/admin/products/{id}/media` (multipart upload, admin list) and
//! `GET|DELETE /api/core/media/{id}` (serve the bytes, soft delete), ported from braviktools-back
//! `media.routes.ts`. The bytes live in the bucket (`vantegrate-core-storage`, module `media`), the
//! rows in `stored_objects` + `product_media` (migration 0031).
//!
//! Order of answers on every route: no/invalid session 401, `media` licence 403
//! `MODULE_NOT_LICENSED`, the capability on the Product object 403 (`read` to list and serve,
//! `edit` to upload, choose the main one and delete: media belongs to the product, the TS
//! `media:*` keys are not ported; a change also asks `edit` on the `imageKeys` field, the pictures
//! field of the product), then 404 for a product or image the caller cannot see (the same record visibility as
//! the records API, WRITE mode for upload and delete; another tenant's id is a 404 through RLS).
//!
//! Upload keeps no object that has no row (the T37 orphan advisory): the key is generated before
//! the upload and the object is deleted again when the upload fails (a timeout may have stored it)
//! or the database write after it fails or finds the product gone.

use axum::Json;
use axum::Router;
use axum::body::Body;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::Value;
use std::collections::HashMap;
use uuid::Uuid;
use vantegrate_core_storage::{ObjectKey, ObjectStore, Scope, Storage, StorageError, UploadPolicy};
use vantegrate_core_store::custom_objects::ObjectRow;
use vantegrate_core_store::product_media::{NewProductMedia, ProductMediaRow};
use vantegrate_core_store::records::{AccessMode, record_visibility_predicate};
use vantegrate_core_store::stored_objects::NewStoredObject;
use vantegrate_core_store::{TenantContext, TenantTx};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::custom_objects::RecordDto;
use vantegrate_core_types::grants::Action;
use vantegrate_core_types::media::{
    MEDIA_ALT_TEXT_MAX_CHARS, MEDIA_CONTENT_TYPES, MEDIA_MAX_BYTES, MEDIA_UPLOAD_BODY_LIMIT,
    ProductMediaDto,
};
use vantegrate_core_types::modules;

use crate::app::AppState;
use crate::capability::Principal;
use crate::custom_objects::not_found;
use crate::error::ApiError;
use crate::media_image::{Sniffed, sniff};
use crate::modules::{Media, RequireModule, require_module};
use crate::multipart;
use crate::permission_sets::internal;
use crate::records::{field_allowed, open, record_id, record_not_found};

const PRODUCT: &str = "Product";
const PICTURES_FIELD: &str = "imageKeys";
/// Browser cache of a served image: private (the route needs a session), like TS' 300 s.
const SERVE_CACHE_CONTROL: &str = "private, max-age=300";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/admin/products/{id}/media",
            // The one route with a body above the global limit: `hardening` lifts the declared
            // length check for this path (`is_media_upload`) and `upload` reads at most
            // `MEDIA_UPLOAD_BODY_LIMIT` bytes itself, after its cheaper checks.
            post(upload).get(list),
        )
        .route("/api/core/media/{id}", get(serve).delete(remove))
        .route("/api/core/media/{id}/main", post(make_main))
}

/// `POST /api/admin/products/{id}/media`, the request `hardening` gives the upload body limit.
pub fn is_upload_path(path: &str) -> bool {
    path.strip_prefix("/api/admin/products/")
        .and_then(|rest| rest.strip_suffix("/media"))
        .is_some_and(|id| !id.is_empty() && !id.contains('/'))
}

fn media_not_found() -> ApiError {
    not_found("MEDIA_NOT_FOUND", "No se encontró el archivo")
}

fn media_gone() -> ApiError {
    ApiError::new(StatusCode::GONE, "MEDIA_GONE", "Media has been deleted")
}

fn media_id(raw: &str) -> Result<Uuid, ApiError> {
    crate::custom_objects::parse_id(raw).ok_or_else(media_not_found)
}

fn scope(tenant: &TenantContext) -> Result<Scope, ApiError> {
    Scope::new(tenant.id(), modules::MEDIA).map_err(ApiError::from)
}

fn dto(row: &ProductMediaRow) -> ProductMediaDto {
    ProductMediaDto {
        id: row.id.to_string(),
        product_id: row.product_id.to_string(),
        mime_type: row.content_type.clone(),
        // The table CHECK keeps the size within 5 MiB.
        byte_length: i32::try_from(row.size_bytes).unwrap_or(i32::MAX),
        width: row.width,
        height: row.height,
        position: row.position,
        alt_text: row.alt_text.clone(),
        created_at: row
            .created_at
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    }
}

fn require_pictures_edit(principal: &Principal, object: &ObjectRow) -> Result<(), ApiError> {
    if field_allowed(
        &principal.capabilities,
        object,
        PICTURES_FIELD,
        Action::Edit,
    ) {
        return Ok(());
    }
    Err(ApiError::forbidden(format!(
        "missing capability {}.{PICTURES_FIELD}:edit",
        object.permission_resource
    )))
}

/// Puts `pictures` on the records of a Product read: to who has the `media` licence and reads the
/// pictures field, in one query for the whole page.
pub(crate) async fn attach_pictures(
    tx: &mut TenantTx,
    principal: &Principal,
    object: &ObjectRow,
    records: &mut [RecordDto],
) -> Result<(), ApiError> {
    if !(object.is_system
        && object.api_name == PRODUCT
        && require_module(&principal.modules, modules::MEDIA).is_ok()
        && field_allowed(
            &principal.capabilities,
            object,
            PICTURES_FIELD,
            Action::Read,
        ))
    {
        return Ok(());
    }
    let ids: Vec<Uuid> = records.iter().filter_map(|r| r.id.parse().ok()).collect();
    let mut of: HashMap<String, Vec<String>> = HashMap::new();
    for row in tx.product_media_for(&ids).await.map_err(|e| internal(&e))? {
        of.entry(row.product_id.to_string())
            .or_default()
            .push(row.id.to_string());
    }
    for record in records {
        record.pictures = Some(of.remove(&record.id).unwrap_or_default());
    }
    Ok(())
}

/// Opens the Product object (capability `action`) and checks that the caller sees the product
/// record in `mode`; `lock` takes the record row lock. 404 `RECORD_NOT_FOUND` otherwise.
async fn product_tx(
    state: &AppState,
    principal: &Principal,
    product: Uuid,
    action: Action,
    mode: AccessMode,
    lock: bool,
) -> Result<(TenantTx, ObjectRow), ApiError> {
    let (mut tx, object) = open(state, principal, PRODUCT, action).await?;
    if action == Action::Edit {
        require_pictures_edit(principal, &object)?;
    }
    let visibility =
        record_visibility_predicate(principal.user.id, &principal.capabilities, &object, mode);
    tx.find_record(object.id, product, visibility, false, lock)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(record_not_found)?;
    Ok((tx, object))
}

/// Best effort: a failure here leaves an object without a live row (logged with its key so an
/// operator can reap it); it never changes the answer the caller gets.
async fn delete_quietly(storage: &Storage, scope: &Scope, key: &ObjectKey, why: &str) {
    if let Err(e) = storage.delete(scope, key).await {
        tracing::warn!(error = %e, object_key = %key, why, "could not delete a media object from storage");
    }
}

// ── Upload ─────────────────────────────────────────────────────────────────────────────────────

struct Upload<'a> {
    file: &'a [u8],
    alt_text: Option<String>,
}

fn field(pointer: &str, detail: &str) -> ApiError {
    ApiError::validation(vec![FieldError {
        pointer: pointer.into(),
        detail: detail.into(),
    }])
}

/// TS `MediaUploadMetadataSchema`: `{ "altText"?: string <= 200 }`; an empty alt text is none.
fn parse_metadata(raw: &[u8]) -> Result<Option<String>, ApiError> {
    let bad = |detail: &str| field("/metadata", detail);
    let text = std::str::from_utf8(raw).map_err(|_| bad("metadata must be valid JSON"))?;
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(text) else {
        return Err(bad("metadata must be a JSON object"));
    };
    match map.get("altText") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s.chars().count() <= MEDIA_ALT_TEXT_MAX_CHARS => {
            if s.contains('\0') {
                return Err(field("/metadata/altText", "altText must not contain NUL"));
            }
            Ok((!s.is_empty()).then(|| s.clone()))
        }
        Some(_) => Err(field(
            "/metadata/altText",
            &format!("altText must be a string of at most {MEDIA_ALT_TEXT_MAX_CHARS} characters"),
        )),
    }
}

fn parse_form<'a>(headers: &HeaderMap, body: &'a [u8]) -> Result<Upload<'a>, ApiError> {
    let boundary = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(multipart::boundary)
        .ok_or_else(|| field("/", "the body must be multipart/form-data with a boundary"))?;
    let parts = multipart::parse(body, &boundary).map_err(|e| field("/", e))?;
    let mut files = parts.iter().filter(|p| p.name == "file");
    let file = files
        .next()
        .ok_or_else(|| field("/file", "a single file part named `file` is required"))?;
    if files.next().is_some() {
        return Err(field(
            "/file",
            "a single file part named `file` is required",
        ));
    }
    let alt_text = match parts.iter().find(|p| p.name == "metadata") {
        Some(p) => parse_metadata(p.data)?,
        None => None,
    };
    Ok(Upload {
        file: file.data,
        alt_text,
    })
}

/// `POST /api/admin/products/{id}/media`: 201 with the image. 400 `VALIDATION_ERROR` (not a
/// multipart form, no `file`, bad `metadata`), 413 `STORAGE_OBJECT_TOO_LARGE` over 5 MiB, 415
/// `STORAGE_CONTENT_TYPE_NOT_ALLOWED` when the bytes are not a JPEG/PNG/WebP/GIF/AVIF, 422
/// `MEDIA_DIMENSIONS_UNREADABLE`, 503 `STORAGE_NOT_CONFIGURED`.
async fn upload(
    State(state): State<AppState>,
    guard: RequireModule<Media>,
    Path(raw_id): Path<String>,
    request: Request,
) -> Result<Response, ApiError> {
    let principal = guard.principal;
    let product = record_id(&raw_id)?;
    // Everything that needs no body comes first: nothing is read or stored for a caller that may
    // not upload, a product that does not exist or a server without storage.
    product_tx(
        &state,
        &principal,
        product,
        Action::Edit,
        AccessMode::Write,
        false,
    )
    .await?;
    if !state.storage.is_configured() {
        return Err(StorageError::NotConfigured.into());
    }
    let (parts, body) = request.into_parts();
    let bytes = axum::body::to_bytes(body, MEDIA_UPLOAD_BODY_LIMIT)
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                crate::error::code::PAYLOAD_TOO_LARGE,
                format!("request body exceeds {MEDIA_UPLOAD_BODY_LIMIT} bytes"),
            )
        })?;
    let form = parse_form(&parts.headers, &bytes)?;
    if form.file.len() > MEDIA_MAX_BYTES {
        return Err(StorageError::TooLarge {
            limit: MEDIA_MAX_BYTES,
        }
        .into());
    }
    let info = match sniff(form.file) {
        Sniffed::Image(info) => info,
        Sniffed::NotAnImage => return Err(StorageError::ContentTypeNotAllowed.into()),
        Sniffed::Unreadable(_) => {
            return Err(ApiError::unprocessable(
                "MEDIA_DIMENSIONS_UNREADABLE",
                "the image size could not be read",
                vec![FieldError {
                    pointer: "/file".into(),
                    detail: "the image header does not give a width and height".into(),
                }],
            ));
        }
    };
    let (Ok(width), Ok(height)) = (i32::try_from(info.width), i32::try_from(info.height)) else {
        return Err(field("/file", "the image is too large"));
    };

    let scope = scope(&principal.tenant)?;
    let key = ObjectKey::generate(&scope);
    let policy = UploadPolicy {
        max_bytes: MEDIA_MAX_BYTES,
        allowed_content_types: &MEDIA_CONTENT_TYPES,
    };
    let stored = match state
        .storage
        .put_at(&scope, &key, &policy, info.content_type, form.file)
        .await
    {
        Ok(stored) => stored,
        Err(e) => {
            // A client-side timeout can leave the object in the bucket: remove it by its key.
            if matches!(e, StorageError::Upstream(_)) {
                delete_quietly(&state.storage, &scope, &key, "upload failed").await;
            }
            return Err(e.into());
        }
    };

    let recorded = record(
        &state,
        &principal,
        product,
        &stored.object_key,
        &stored.sha256,
        stored.size_bytes,
        info.content_type,
        (width, height),
        form.alt_text.as_deref(),
    )
    .await;
    match recorded {
        Ok(row) => Ok((StatusCode::CREATED, Json(dto(&row))).into_response()),
        Err(e) => {
            delete_quietly(&state.storage, &scope, &key, "record failed").await;
            Err(e)
        }
    }
}

/// The database half of an upload, in one transaction under the product row lock (it serializes
/// the `position` of the product's images and sees a product deleted meanwhile).
#[allow(clippy::too_many_arguments)]
async fn record(
    state: &AppState,
    principal: &Principal,
    product: Uuid,
    key: &ObjectKey,
    sha256: &str,
    size: usize,
    content_type: &'static str,
    (width, height): (i32, i32),
    alt_text: Option<&str>,
) -> Result<ProductMediaRow, ApiError> {
    let (mut tx, object) = product_tx(
        state,
        principal,
        product,
        Action::Edit,
        AccessMode::Write,
        true,
    )
    .await?;
    let object_key = key.to_string();
    let size_bytes = i64::try_from(size).map_err(|_| field("/file", "the image is too large"))?;
    let object_row = tx
        .record_stored_object(&NewStoredObject {
            module_key: modules::MEDIA,
            object_key: &object_key,
            content_type,
            size_bytes,
            sha256,
            created_by: Some(principal.user.id),
        })
        .await
        .map_err(|e| internal(&e))?;
    let row = tx
        .insert_product_media(&NewProductMedia {
            product_id: product,
            product_object_id: object.id,
            stored_object_id: object_row.id,
            content_type,
            size_bytes,
            width,
            height,
            alt_text,
            created_by: principal.user.id,
        })
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(row)
}

// ── List, serve, delete ────────────────────────────────────────────────────────────────────────

/// `GET /api/admin/products/{id}/media`: 200 with the live images of the product (a bare array
/// like TS), first image first; 404 `RECORD_NOT_FOUND` when the caller cannot see the product.
async fn list(
    State(state): State<AppState>,
    guard: RequireModule<Media>,
    Path(raw_id): Path<String>,
) -> Result<Json<Vec<ProductMediaDto>>, ApiError> {
    let principal = guard.principal;
    let product = record_id(&raw_id)?;
    let (mut tx, _) = product_tx(
        &state,
        &principal,
        product,
        Action::Read,
        AccessMode::Read,
        false,
    )
    .await?;
    let rows = tx
        .list_product_media(product)
        .await
        .map_err(|e| internal(&e))?;
    Ok(Json(rows.iter().map(dto).collect()))
}

/// The image of `id` whose product the caller can see in `mode`; unknown, foreign and
/// invisible-product images answer alike (404 `MEDIA_NOT_FOUND`). With `lock` it is read again once
/// the product is locked, so a removal that was in course is seen.
async fn visible_media(
    state: &AppState,
    principal: &Principal,
    id: Uuid,
    action: Action,
    mode: AccessMode,
    lock: bool,
) -> Result<(TenantTx, ProductMediaRow), ApiError> {
    let (mut tx, object) = open(state, principal, PRODUCT, action).await?;
    if action == Action::Edit {
        require_pictures_edit(principal, &object)?;
    }
    let mut row = tx
        .find_product_media(id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(media_not_found)?;
    let visibility =
        record_visibility_predicate(principal.user.id, &principal.capabilities, &object, mode);
    tx.find_record(object.id, row.product_id, visibility, false, lock)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(media_not_found)?;
    if lock {
        row = tx
            .find_product_media(id)
            .await
            .map_err(|e| internal(&e))?
            .ok_or_else(media_not_found)?;
    }
    Ok((tx, row))
}

/// `GET /api/core/media/{id}`: 200 with the bytes (`Content-Type` of the stored image, `nosniff`,
/// private cache); 404 `MEDIA_NOT_FOUND`; 410 `MEDIA_GONE` for a deleted image (TS). The bytes are
/// read from storage after the database transaction ended. No `Range` support (not needed for
/// images up to 5 MiB; TS answered 206 for one).
async fn serve(
    State(state): State<AppState>,
    guard: RequireModule<Media>,
    Path(raw_id): Path<String>,
) -> Result<Response, ApiError> {
    let principal = guard.principal;
    let id = media_id(&raw_id)?;
    let (tx, row) = visible_media(
        &state,
        &principal,
        id,
        Action::Read,
        AccessMode::Read,
        false,
    )
    .await?;
    drop(tx);
    if row.deleted_at.is_some() {
        return Err(media_gone());
    }
    let scope = scope(&principal.tenant)?;
    let key = ObjectKey::parse(&row.object_key)?;
    let object = state.storage.get(&scope, &key).await?;
    let mut res = Response::new(Body::from(object.bytes));
    let headers = res.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&row.content_type).map_err(|e| ApiError::internal(&e))?,
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(SERVE_CACHE_CONTROL),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    Ok(res)
}

/// `DELETE /api/core/media/{id}`: 204. Soft delete: the image and its stored object are marked
/// deleted in one transaction (the image disappears from the list, the catalog and `serve`), then
/// the bytes are removed from the bucket. A failure of that last step leaves an unreachable object
/// without a live row (logged, no reaper yet) and still answers 204; deleting an already deleted
/// image answers 204 and changes nothing.
async fn remove(
    State(state): State<AppState>,
    guard: RequireModule<Media>,
    Path(raw_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let principal = guard.principal;
    let id = media_id(&raw_id)?;
    let (mut tx, row) = visible_media(
        &state,
        &principal,
        id,
        Action::Edit,
        AccessMode::Write,
        true,
    )
    .await?;
    let deleted = tx
        .soft_delete_product_media(id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    if deleted && let Ok(key) = ObjectKey::parse(&row.object_key) {
        let scope = scope(&principal.tenant)?;
        delete_quietly(&state.storage, &scope, &key, "image deleted").await;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/core/media/{id}/main`: 204. The image becomes the first of its product, the one the
/// record header and the catalog show; the others keep their order. 410 `MEDIA_GONE`
/// for a deleted one.
async fn make_main(
    State(state): State<AppState>,
    guard: RequireModule<Media>,
    Path(raw_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let principal = guard.principal;
    let id = media_id(&raw_id)?;
    let (mut tx, row) = visible_media(
        &state,
        &principal,
        id,
        Action::Edit,
        AccessMode::Write,
        true,
    )
    .await?;
    if row.deleted_at.is_some() {
        return Err(media_gone());
    }
    tx.make_product_media_main(row.product_id, id)
        .await
        .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_product_media_upload_path_gets_the_large_body() {
        let id = Uuid::now_v7();
        assert!(is_upload_path(&format!("/api/admin/products/{id}/media")));
        for other in [
            "/api/admin/products//media",
            "/api/admin/products/a/b/media",
            "/api/admin/products/x/media/extra",
            "/api/admin/products/x",
            "/api/core/media/x",
            "/api/v1/auth/login",
        ] {
            assert!(!is_upload_path(other), "{other}");
        }
    }

    #[test]
    fn metadata_takes_only_a_short_alt_text() {
        assert_eq!(
            parse_metadata(br#"{"altText":"una foto"}"#)
                .unwrap()
                .as_deref(),
            Some("una foto")
        );
        assert_eq!(parse_metadata(b"{}").unwrap(), None);
        assert_eq!(parse_metadata(br#"{"altText":""}"#).unwrap(), None);
        assert_eq!(parse_metadata(br#"{"other":1}"#).unwrap(), None);
        let long = format!(r#"{{"altText":"{}"}}"#, "x".repeat(201));
        let exact = format!(r#"{{"altText":"{}"}}"#, "ñ".repeat(200));
        assert!(parse_metadata(exact.as_bytes()).unwrap().is_some());
        for bad in [
            long.as_bytes(),
            b"[]",
            b"not json",
            br#"{"altText":5}"#,
            br#"{"altText":"a\u0000"}"#,
            b"\xFF",
        ] {
            let e = parse_metadata(bad).unwrap_err();
            assert_eq!(e.status, StatusCode::BAD_REQUEST);
            assert_eq!(e.code, "VALIDATION_ERROR");
            assert_eq!(e.errors.len(), 1);
        }
    }
}
