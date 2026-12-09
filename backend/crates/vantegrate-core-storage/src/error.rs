//! One typed error for every storage call. The messages never carry endpoints, keys, signed URLs
//! or provider response bodies (a presigned URL is a credential); core-api maps the variants to
//! problem+json with [`StorageError::code`] and [`StorageError::http_status`].

pub const STORAGE_NOT_CONFIGURED: &str = "STORAGE_NOT_CONFIGURED";
pub const STORAGE_ERROR: &str = "STORAGE_ERROR";
pub const STORAGE_OBJECT_TOO_LARGE: &str = "STORAGE_OBJECT_TOO_LARGE";
pub const STORAGE_CONTENT_TYPE_NOT_ALLOWED: &str = "STORAGE_CONTENT_TYPE_NOT_ALLOWED";
pub const STORAGE_OBJECT_NOT_FOUND: &str = "STORAGE_OBJECT_NOT_FOUND";
pub const STORAGE_INVALID_KEY: &str = "STORAGE_INVALID_KEY";
pub const STORAGE_INVALID_EXPIRY: &str = "STORAGE_INVALID_EXPIRY";

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum StorageError {
    /// No bucket/endpoint/credentials configured: 503.
    #[error("object storage is not configured")]
    NotConfigured,
    /// The body is larger than the caller's limit (checked before any upload): 413.
    #[error("object is larger than the {limit} byte limit")]
    TooLarge { limit: usize },
    /// The content type is malformed or outside the caller's allowlist: 415.
    #[error("content type is not allowed")]
    ContentTypeNotAllowed,
    /// The key is not `<tenant>/<module>/<uuid>`, or belongs to another tenant or module: 400.
    #[error("invalid object key")]
    InvalidKey,
    /// A presigned URL lifetime outside 1 s ..= 7 days: 400.
    #[error("presign expiry must be between 1 second and 7 days")]
    InvalidExpiry,
    /// The provider has no such object: 404.
    #[error("object not found")]
    NotFound,
    /// Unreachable provider, timeout, non-2xx answer, oversized answer: 502.
    #[error("object storage failed: {0}")]
    Upstream(&'static str),
}

impl StorageError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotConfigured => STORAGE_NOT_CONFIGURED,
            Self::TooLarge { .. } => STORAGE_OBJECT_TOO_LARGE,
            Self::ContentTypeNotAllowed => STORAGE_CONTENT_TYPE_NOT_ALLOWED,
            Self::InvalidKey => STORAGE_INVALID_KEY,
            Self::InvalidExpiry => STORAGE_INVALID_EXPIRY,
            Self::NotFound => STORAGE_OBJECT_NOT_FOUND,
            Self::Upstream(_) => STORAGE_ERROR,
        }
    }

    pub fn http_status(&self) -> u16 {
        match self {
            Self::NotConfigured => 503,
            Self::TooLarge { .. } => 413,
            Self::ContentTypeNotAllowed => 415,
            Self::InvalidKey | Self::InvalidExpiry => 400,
            Self::NotFound => 404,
            Self::Upstream(_) => 502,
        }
    }
}
