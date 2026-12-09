//! Object storage (T37, ADR-0001 D43): the [`ObjectStore`] contract, an S3-compatible
//! implementation ([`S3Store`]: MinIO, AWS S3, Cloudflare R2, any provider) and [`Storage`], the
//! handle the API keeps in its state (not configured -> every call answers
//! `StorageError::NotConfigured`). The rows that describe stored objects live in core-store
//! (`stored_objects`, migration 0021); this crate only moves bytes.

mod config;
mod error;
mod key;
mod s3;
mod store;

use std::time::Duration;

pub use config::{
    DEFAULT_MAX_OBJECT_BYTES, DEFAULT_REGION, DEFAULT_TIMEOUT, Secret, StorageConfig,
    StorageConfigError,
};
pub use error::{
    STORAGE_CONTENT_TYPE_NOT_ALLOWED, STORAGE_ERROR, STORAGE_INVALID_EXPIRY, STORAGE_INVALID_KEY,
    STORAGE_NOT_CONFIGURED, STORAGE_OBJECT_NOT_FOUND, STORAGE_OBJECT_TOO_LARGE, StorageError,
};
pub use key::{ObjectKey, Scope};
pub use s3::S3Store;
pub use store::{FetchedObject, MAX_PRESIGN_EXPIRY, ObjectStore, PutOutcome, UploadPolicy};

/// The configured store, or nothing. Cloning is cheap.
#[derive(Clone, Debug)]
pub enum Storage {
    NotConfigured,
    S3(Box<S3Store>),
}

impl Storage {
    pub fn new(config: Option<&StorageConfig>) -> Result<Self, StorageError> {
        match config {
            None => Ok(Self::NotConfigured),
            Some(c) => Ok(Self::S3(Box::new(S3Store::new(c)?))),
        }
    }

    pub fn is_configured(&self) -> bool {
        matches!(self, Self::S3(_))
    }
}

impl ObjectStore for Storage {
    async fn put(
        &self,
        scope: &Scope,
        policy: &UploadPolicy<'_>,
        content_type: &str,
        body: &[u8],
    ) -> Result<PutOutcome, StorageError> {
        match self {
            Self::NotConfigured => Err(StorageError::NotConfigured),
            Self::S3(s) => s.put(scope, policy, content_type, body).await,
        }
    }

    async fn put_at(
        &self,
        scope: &Scope,
        key: &ObjectKey,
        policy: &UploadPolicy<'_>,
        content_type: &str,
        body: &[u8],
    ) -> Result<PutOutcome, StorageError> {
        match self {
            Self::NotConfigured => Err(StorageError::NotConfigured),
            Self::S3(s) => s.put_at(scope, key, policy, content_type, body).await,
        }
    }

    async fn get(&self, scope: &Scope, key: &ObjectKey) -> Result<FetchedObject, StorageError> {
        match self {
            Self::NotConfigured => Err(StorageError::NotConfigured),
            Self::S3(s) => s.get(scope, key).await,
        }
    }

    async fn delete(&self, scope: &Scope, key: &ObjectKey) -> Result<(), StorageError> {
        match self {
            Self::NotConfigured => Err(StorageError::NotConfigured),
            Self::S3(s) => s.delete(scope, key).await,
        }
    }

    fn presign_get(
        &self,
        scope: &Scope,
        key: &ObjectKey,
        expires: Duration,
    ) -> Result<String, StorageError> {
        match self {
            Self::NotConfigured => Err(StorageError::NotConfigured),
            Self::S3(s) => s.presign_get(scope, key, expires),
        }
    }
}
