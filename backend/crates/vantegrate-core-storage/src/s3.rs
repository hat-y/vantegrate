//! S3-compatible store: `rusty-s3` builds and signs (SigV4, query-string) the request URLs, the
//! shared rustls `reqwest` client sends them. Works with MinIO (path style), AWS S3 and Cloudflare
//! R2. Redirects are not followed and no error carries the endpoint, the key or a signed URL.

use std::time::Duration;

use reqwest::{Client, StatusCode, redirect};
use rusty_s3::actions::S3Action;
use rusty_s3::{Bucket, Credentials, UrlStyle};

use crate::store::{check_upload, sha256_hex};
use crate::{
    FetchedObject, MAX_PRESIGN_EXPIRY, ObjectKey, ObjectStore, PutOutcome, Scope, StorageConfig,
    StorageError, UploadPolicy,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// Lifetime of the URLs signed for our own immediate requests.
const REQUEST_SIGN_TTL: Duration = Duration::from_secs(300);

#[derive(Clone)]
pub struct S3Store {
    bucket: Bucket,
    credentials: Credentials,
    http: Client,
    max_object_bytes: usize,
}

impl std::fmt::Debug for S3Store {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("S3Store")
            .field("bucket", &self.bucket.name())
            .finish_non_exhaustive()
    }
}

impl S3Store {
    pub fn new(config: &StorageConfig) -> Result<Self, StorageError> {
        let style = if config.path_style {
            UrlStyle::Path
        } else {
            UrlStyle::VirtualHost
        };
        let bucket = Bucket::new(
            config.endpoint.clone(),
            style,
            config.bucket.clone(),
            config.region.clone(),
        )
        .map_err(|_| StorageError::Upstream("invalid storage endpoint or bucket"))?;
        let http = Client::builder()
            .timeout(config.timeout)
            .connect_timeout(CONNECT_TIMEOUT)
            .redirect(redirect::Policy::none())
            .build()
            .map_err(|_| StorageError::Upstream("cannot build the HTTP client"))?;
        Ok(Self {
            bucket,
            credentials: Credentials::new(
                config.access_key_id.clone(),
                config.secret_access_key.expose().to_owned(),
            ),
            http,
            max_object_bytes: config.max_object_bytes,
        })
    }
}

fn transport(e: reqwest::Error) -> StorageError {
    // `without_url`: the signed URL is a credential.
    let e = e.without_url();
    tracing::warn!(error = %e, "object storage request failed");
    if e.is_timeout() {
        StorageError::Upstream("provider timed out")
    } else {
        StorageError::Upstream("provider unreachable")
    }
}

fn unexpected(status: StatusCode) -> StorageError {
    tracing::warn!(
        status = status.as_u16(),
        "object storage answered unexpectedly"
    );
    StorageError::Upstream("provider answered with an error status")
}

impl ObjectStore for S3Store {
    async fn put(
        &self,
        scope: &Scope,
        policy: &UploadPolicy<'_>,
        content_type: &str,
        body: &[u8],
    ) -> Result<PutOutcome, StorageError> {
        let essence = check_upload(policy, self.max_object_bytes, content_type, body.len())?;
        let object_key = ObjectKey::generate(scope);
        let path = object_key.to_string();
        let mut action = self.bucket.put_object(Some(&self.credentials), &path);
        action.headers_mut().insert("content-type", essence.clone());
        let url = action.sign(REQUEST_SIGN_TTL);
        let res = self
            .http
            .put(url)
            .header("content-type", &essence)
            .body(body.to_vec())
            .send()
            .await
            .map_err(transport)?;
        if !res.status().is_success() {
            return Err(unexpected(res.status()));
        }
        Ok(PutOutcome {
            object_key,
            content_type: essence,
            size_bytes: body.len(),
            sha256: sha256_hex(body),
        })
    }

    async fn get(&self, scope: &Scope, key: &ObjectKey) -> Result<FetchedObject, StorageError> {
        key.ensure_in(scope)?;
        let url = self
            .bucket
            .get_object(Some(&self.credentials), &key.to_string())
            .sign(REQUEST_SIGN_TTL);
        let mut res = self.http.get(url).send().await.map_err(transport)?;
        match res.status() {
            StatusCode::NOT_FOUND => return Err(StorageError::NotFound),
            s if !s.is_success() => return Err(unexpected(s)),
            _ => {}
        }
        let too_large = StorageError::Upstream("stored object exceeds the size ceiling");
        if res
            .content_length()
            .is_some_and(|n| n > self.max_object_bytes as u64)
        {
            return Err(too_large);
        }
        let content_type = res
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(transport)? {
            if bytes.len() + chunk.len() > self.max_object_bytes {
                return Err(too_large);
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(FetchedObject {
            content_type,
            bytes,
        })
    }

    async fn delete(&self, scope: &Scope, key: &ObjectKey) -> Result<(), StorageError> {
        key.ensure_in(scope)?;
        let url = self
            .bucket
            .delete_object(Some(&self.credentials), &key.to_string())
            .sign(REQUEST_SIGN_TTL);
        let res = self.http.delete(url).send().await.map_err(transport)?;
        match res.status() {
            s if s.is_success() || s == StatusCode::NOT_FOUND => Ok(()),
            s => Err(unexpected(s)),
        }
    }

    fn presign_get(
        &self,
        scope: &Scope,
        key: &ObjectKey,
        expires: Duration,
    ) -> Result<String, StorageError> {
        key.ensure_in(scope)?;
        if expires < Duration::from_secs(1) || expires > MAX_PRESIGN_EXPIRY {
            return Err(StorageError::InvalidExpiry);
        }
        Ok(self
            .bucket
            .get_object(Some(&self.credentials), &key.to_string())
            .sign(expires)
            .to_string())
    }
}
