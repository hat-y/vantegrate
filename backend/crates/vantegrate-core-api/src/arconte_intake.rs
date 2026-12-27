//! Manual upload intake of Arconte (T7 of arconte-os, S4): `POST /api/v1/arconte/documents/upload`,
//! `multipart/form-data`, one or several files (every part that has a filename; at most
//! [`UPLOAD_MAX_FILES`], see `multipart.rs`). Same gates as the documents API: module licence,
//! `app.arconte:visible`, then `arconte_documents:edit`, all before the body is
//! read; 503 when OpenRouter or the object storage is not configured (nothing would read the
//! file). Each file is judged on its own: the type is decided from its bytes (PDF, JPG, PNG, WEBP;
//! never from the name) and its size (up to 4 MB); a rejected file does not stop the others.
//!
//! An accepted file goes to the bucket under `<tenant_id>/arconte/<uuidv7>` (module `arconte`), and
//! one transaction records the `stored_objects` row, the `arconte_documents` row (source `upload`,
//! status `processing`, file metadata, `created_by`) and the `arconte.read` job
//! ([`crate::arconte_reading`]). When the database write fails the object is deleted again.

use axum::Json;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use uuid::Uuid;
use vantegrate_core_storage::{ObjectKey, ObjectStore, Scope, Storage, UploadPolicy};
use vantegrate_core_store::arconte_documents::NewArconteUpload;
use vantegrate_core_store::stored_objects::NewStoredObject;
use vantegrate_core_store::{Store, TenantContext, new_id};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::arconte_documents::{
    ArconteUploadFile, ArconteUploadResponse, UPLOAD_BODY_LIMIT, UPLOAD_CONTENT_TYPES,
    UPLOAD_MAX_BYTES,
};
use vantegrate_core_types::modules;

use crate::app::AppState;
use crate::arconte::ArconteAccess;
use crate::arconte_documents::{Cap, require};
use crate::arconte_reading::enqueue_reading;
use crate::error::{ApiError, code};
use crate::multipart;

pub const FILE_TYPE_NOT_SUPPORTED: &str = "ARCONTE_FILE_TYPE_NOT_SUPPORTED";
pub const FILE_TOO_LARGE: &str = "ARCONTE_FILE_TOO_LARGE";
pub const FILE_EMPTY: &str = "ARCONTE_FILE_EMPTY";
pub const UPLOAD_FAILED: &str = "ARCONTE_UPLOAD_FAILED";

/// The content type of the bytes (magic numbers), `None` when they are none of the four.
pub(crate) fn sniff(bytes: &[u8]) -> Option<&'static str> {
    // A PDF may carry junk before the header; the spec allows it within the first 1024 bytes.
    let head = &bytes[..bytes.len().min(1024)];
    if head.windows(5).any(|w| w == b"%PDF-") {
        Some("application/pdf")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("image/png")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// The name shown for a file: no directories, no control characters, at most 200 characters.
pub(crate) fn clean_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let name: String = base
        .chars()
        .filter(|c| !c.is_control())
        .take(200)
        .collect::<String>()
        .trim()
        .to_string();
    if name.is_empty() {
        "archivo".to_string()
    } else {
        name
    }
}

/// `5,2 MB` (one decimal, comma, rounded up so a file over the limit never shows "4,0 MB").
pub(crate) fn size_label(bytes: usize) -> String {
    let tenths = (bytes as u64 * 10).div_ceil(1024 * 1024);
    format!("{},{} MB", tenths / 10, tenths % 10)
}

/// The rejection of a file, or `None` when it is acceptable; mirrors the mockup's messages.
pub(crate) fn judge(name: &str, data: &[u8]) -> Result<&'static str, (&'static str, String)> {
    if data.is_empty() {
        return Err((FILE_EMPTY, "El archivo está vacío.".to_string()));
    }
    let Some(content_type) = sniff(data) else {
        let ext = name
            .rsplit_once('.')
            .map(|(_, e)| e.to_lowercase())
            .filter(|e| !e.is_empty() && e.len() <= 10);
        let what = ext.map_or(String::new(), |e| format!(": .{e}"));
        return Err((
            FILE_TYPE_NOT_SUPPORTED,
            format!("Formato no soportado{what}. Arconte lee PDF, PNG, JPG y WEBP."),
        ));
    };
    if data.len() > UPLOAD_MAX_BYTES {
        return Err((
            FILE_TOO_LARGE,
            format!(
                "El archivo pesa más de 4 MB ({}). Subilo con menor resolución.",
                size_label(data.len())
            ),
        ));
    }
    Ok(content_type)
}

fn rejected(name: &str, code: &str, reason: String) -> ArconteUploadFile {
    ArconteUploadFile {
        file_name: name.to_string(),
        accepted: false,
        document_id: None,
        code: Some(code.to_string()),
        reason: Some(reason),
    }
}

fn validation(detail: &str) -> ApiError {
    ApiError::validation(vec![FieldError {
        pointer: "/files".into(),
        detail: detail.into(),
    }])
}

/// Best effort: an object without a row is logged with its key so an operator can reap it.
pub(crate) async fn delete_quietly(storage: &Storage, scope: &Scope, key: &ObjectKey) {
    if let Err(e) = storage.delete(scope, key).await {
        tracing::warn!(error = %e, object_key = %key, "could not delete an arconte object after a failed upload");
    }
}

/// Where a stored file came from: the columns of the document besides the file itself.
pub(crate) struct Origin<'a> {
    /// `upload`, `whatsapp` or `email`.
    pub source: &'a str,
    pub reference: Option<&'a str>,
    pub conversation: Option<Uuid>,
    pub created_by: Option<Uuid>,
}

/// Stores one accepted file and records its document (status `processing`) and the reading job in
/// one transaction; returns the document id. When the database write fails the object is deleted
/// again. Shared by the manual upload and the WhatsApp intake.
pub(crate) async fn store_document(
    store: &Store,
    storage: &Storage,
    tenant: &TenantContext,
    name: &str,
    content_type: &'static str,
    data: &[u8],
    origin: &Origin<'_>,
) -> Result<Uuid, String> {
    let scope = Scope::new(tenant.id(), modules::ARCONTE).map_err(|e| e.to_string())?;
    let key = ObjectKey::generate(&scope);
    let policy = UploadPolicy {
        max_bytes: UPLOAD_MAX_BYTES,
        allowed_content_types: &UPLOAD_CONTENT_TYPES,
    };
    let stored = match storage
        .put_at(&scope, &key, &policy, content_type, data)
        .await
    {
        Ok(s) => s,
        Err(e) => {
            // A client-side timeout can leave the object stored: remove it by its key.
            delete_quietly(storage, &scope, &key).await;
            return Err(e.to_string());
        }
    };
    let id = new_id();
    let recorded = async {
        let mut tx = store
            .begin_tenant(tenant)
            .await
            .map_err(|e| e.to_string())?;
        let object_key = stored.object_key.to_string();
        let size = i64::try_from(data.len()).map_err(|e| e.to_string())?;
        tx.record_stored_object(&NewStoredObject {
            module_key: modules::ARCONTE,
            object_key: &object_key,
            content_type,
            size_bytes: size,
            sha256: &stored.sha256,
            created_by: origin.created_by,
        })
        .await
        .map_err(|e| e.to_string())?;
        tx.insert_arconte_upload(&NewArconteUpload {
            id,
            source: origin.source,
            source_reference: origin.reference,
            conversation_id: origin.conversation,
            storage_key: &object_key,
            file_name: name,
            content_type,
            file_size: size,
            created_by: origin.created_by,
        })
        .await
        .map_err(|e| e.to_string())?;
        enqueue_reading(&mut tx, id).await.map_err(|e| e.detail)?;
        tx.commit().await.map_err(|e| e.to_string())
    }
    .await;
    match recorded {
        Ok(()) => Ok(id),
        Err(e) => {
            delete_quietly(storage, &scope, &key).await;
            Err(e)
        }
    }
}

async fn accept(
    state: &AppState,
    principal: &crate::capability::Principal,
    name: &str,
    content_type: &'static str,
    data: &[u8],
) -> Result<Uuid, String> {
    let origin = Origin {
        source: "upload",
        reference: None,
        conversation: None,
        created_by: Some(principal.user.id),
    };
    store_document(
        &state.store,
        &state.storage,
        &principal.tenant,
        name,
        content_type,
        data,
        &origin,
    )
    .await
}

/// `POST /documents/upload`: 200 `{ files: [{ fileName, accepted, documentId?, code?, reason? }] }`
/// in the order received (the request is 200 even when every file is rejected: the outcome is
/// per file); 400 `VALIDATION_ERROR` for a body that is not multipart or has no file; 413 over the
/// body limit; 503 `UPSTREAM_NOT_CONFIGURED` / `STORAGE_NOT_CONFIGURED`.
pub(crate) async fn upload(
    State(state): State<AppState>,
    ArconteAccess(principal): ArconteAccess,
    request: Request,
) -> Result<Json<ArconteUploadResponse>, ApiError> {
    require(&principal, Cap::Edit)?;
    crate::arconte::reading_available(&state.outbound)?;
    if !state.storage.is_configured() {
        return Err(vantegrate_core_storage::StorageError::NotConfigured.into());
    }
    let (parts, body) = request.into_parts();
    let bytes = axum::body::to_bytes(body, UPLOAD_BODY_LIMIT)
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                code::PAYLOAD_TOO_LARGE,
                "Los archivos superan el tamaño máximo permitido",
            )
        })?;
    let files = read_files(&parts.headers, &bytes)?;

    let mut out = Vec::with_capacity(files.len());
    for (name, data) in files {
        let content_type = match judge(&name, data) {
            Ok(t) => t,
            Err((code, reason)) => {
                out.push(rejected(&name, code, reason));
                continue;
            }
        };
        match accept(&state, &principal, &name, content_type, data).await {
            Ok(id) => out.push(ArconteUploadFile {
                file_name: name,
                accepted: true,
                document_id: Some(id.to_string()),
                code: None,
                reason: None,
            }),
            Err(e) => {
                tracing::error!(error = %e, "arconte upload failed");
                out.push(rejected(
                    &name,
                    UPLOAD_FAILED,
                    "No se pudo guardar el archivo. Probá de nuevo.".to_string(),
                ));
            }
        }
    }
    Ok(Json(ArconteUploadResponse { files: out }))
}

/// The file parts of the form (those with a filename) as `(clean name, bytes)`.
fn read_files<'a>(
    headers: &HeaderMap,
    body: &'a [u8],
) -> Result<Vec<(String, &'a [u8])>, ApiError> {
    let boundary = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(multipart::boundary)
        .ok_or_else(|| validation("El cuerpo debe ser multipart/form-data."))?;
    let parts = multipart::parse(body, &boundary).map_err(|_| {
        validation("El formulario de subida no es válido o trae demasiados archivos.")
    })?;
    let files: Vec<(String, &[u8])> = parts
        .iter()
        .filter_map(|p| Some((clean_name(p.filename.as_deref()?), p.data)))
        .collect();
    if files.is_empty() {
        return Err(validation("Adjuntá al menos un archivo."));
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0];

    #[test]
    fn the_type_comes_from_the_bytes() {
        assert_eq!(sniff(b"%PDF-1.7\n"), Some("application/pdf"));
        assert_eq!(sniff(b"\n\n junk %PDF-1.4"), Some("application/pdf"));
        assert_eq!(sniff(&[0xFF, 0xD8, 0xFF, 0xE0, 0]), Some("image/jpeg"));
        assert_eq!(sniff(PNG), Some("image/png"));
        assert_eq!(sniff(b"RIFF\x10\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(sniff(b"RIFF\x10\0\0\0WAVEfmt "), None);
        assert_eq!(sniff(b"GIF89a"), None);
        assert_eq!(sniff(b"MZ not an image"), None);
        assert_eq!(sniff(b""), None);
    }

    #[test]
    fn names_lose_directories_and_control_characters() {
        assert_eq!(clean_name("C:\\docs\\factura.pdf"), "factura.pdf");
        assert_eq!(clean_name("../../etc/passwd"), "passwd");
        assert_eq!(clean_name("a\u{0}b\nc.png"), "abc.png");
        assert_eq!(clean_name("  "), "archivo");
        assert_eq!(clean_name(&"x".repeat(300)).chars().count(), 200);
    }

    #[test]
    fn sizes_are_shown_in_megabytes_rounded_up() {
        assert_eq!(size_label(4 * 1024 * 1024 + 1), "4,1 MB");
        assert_eq!(size_label(5 * 1024 * 1024 + 300 * 1024), "5,3 MB");
    }

    #[test]
    fn each_file_is_judged_with_the_mockup_messages() {
        assert_eq!(judge("a.png", PNG), Ok("image/png"));
        let (code, reason) = judge("foto.heic", b"ftypheic").unwrap_err();
        assert_eq!(code, FILE_TYPE_NOT_SUPPORTED);
        assert_eq!(
            reason,
            "Formato no soportado: .heic. Arconte lee PDF, PNG, JPG y WEBP."
        );
        let (_, reason) = judge("sin-extension", b"text").unwrap_err();
        assert_eq!(
            reason,
            "Formato no soportado. Arconte lee PDF, PNG, JPG y WEBP."
        );
        let mut big = PNG.to_vec();
        big.resize(UPLOAD_MAX_BYTES + 1, 0);
        let (code, reason) = judge("grande.png", &big).unwrap_err();
        assert_eq!(code, FILE_TOO_LARGE);
        assert_eq!(
            reason,
            "El archivo pesa más de 4 MB (4,1 MB). Subilo con menor resolución."
        );
        big.truncate(UPLOAD_MAX_BYTES);
        assert_eq!(
            judge("justo.png", &big),
            Ok("image/png"),
            "exactly 4 MB passes"
        );
        assert_eq!(judge("v.pdf", b"").unwrap_err().0, FILE_EMPTY);
        // A fake extension does not make a file valid, nor a real one invalid.
        assert_eq!(
            judge("trampa.pdf", b"<html>").unwrap_err().0,
            FILE_TYPE_NOT_SUPPORTED
        );
        assert_eq!(judge("sin.txt", PNG), Ok("image/png"));
    }
}
