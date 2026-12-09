//! Product media (T45, S31, ADR-0001 D62): the admin routes `POST|GET /api/admin/products/{id}/media`
//! and `GET|DELETE /api/core/media/{id}` (TS legacy paths, kept for the clients that call them)
//! and the limits the upload enforces. The bytes live in object storage; these types carry only
//! the metadata, never the bytes.

use serde::Serialize;
use typeshare::typeshare;

/// Largest image accepted, in bytes (TS `MEDIA_MAX_BYTES` and the `product_media` size CHECK).
pub const MEDIA_MAX_BYTES: usize = 5 * 1024 * 1024;

/// Multipart framing allowed on top of the image in the request body (headers, boundaries and the
/// small `metadata` part). The declared body limit of the upload route is
/// `MEDIA_MAX_BYTES + MEDIA_UPLOAD_OVERHEAD_BYTES`.
pub const MEDIA_UPLOAD_OVERHEAD_BYTES: usize = 64 * 1024;

/// The body limit of the upload route.
pub const MEDIA_UPLOAD_BODY_LIMIT: usize = MEDIA_MAX_BYTES + MEDIA_UPLOAD_OVERHEAD_BYTES;

/// Image types the upload accepts, decided from the bytes (never from the client's header):
/// the TS allowlist (`media.dimensions.ts`) plus GIF.
pub const MEDIA_CONTENT_TYPES: [&str; 5] = [
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "image/avif",
];

/// Longest alt text (TS `MediaUploadMetadataSchema`).
pub const MEDIA_ALT_TEXT_MAX_CHARS: usize = 200;

/// One product image as the admin sees it (TS `MediaResponse` plus `productId`, `position` and
/// `altText`). `GET /api/core/media/{id}` serves the bytes.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ProductMediaDto {
    pub id: String,
    #[serde(rename = "productId")]
    pub product_id: String,
    #[serde(rename = "mimeType")]
    pub mime_type: String,
    #[serde(rename = "byteLength")]
    pub byte_length: i32,
    pub width: i32,
    pub height: i32,
    pub position: i32,
    #[serde(rename = "altText", skip_serializing_if = "Option::is_none")]
    pub alt_text: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
}
