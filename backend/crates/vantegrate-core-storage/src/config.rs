//! Storage configuration, read through the caller's lookup (core-api's `Config` is the only reader
//! of the environment; ADR-0001 D43):
//!
//! | Variable | Meaning | Default |
//! |---|---|---|
//! | `STORAGE_S3_ENDPOINT` | S3 API base URL (MinIO `http://127.0.0.1:9000`, `https://s3.<region>.amazonaws.com`, R2 `https://<account>.r2.cloudflarestorage.com`) | not configured |
//! | `STORAGE_S3_BUCKET` | bucket name | not configured |
//! | `STORAGE_S3_ACCESS_KEY_ID` / `STORAGE_S3_SECRET_ACCESS_KEY` | credentials | not configured |
//! | `STORAGE_S3_REGION` | signing region (`auto` for R2) | `us-east-1` |
//! | `STORAGE_S3_PATH_STYLE` | `true` for MinIO and most self-hosted; `false` = virtual-hosted (AWS) | `false` |
//! | `STORAGE_TIMEOUT_MS` | total timeout of one provider call (1000..=300000) | 30000 |
//! | `STORAGE_MAX_OBJECT_BYTES` | hard ceiling for any put or get | 10485760 |
//!
//! Endpoint, bucket and both credentials must all be present and non-empty, otherwise storage is
//! "not configured" (a call answers `NotConfigured`, never a startup failure). A value that is
//! present but invalid is a [`StorageConfigError`] (fail fast, doc 05).

use std::fmt;
use std::time::Duration;

use reqwest::Url;

/// A value that must never reach logs.
#[derive(Clone)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
#[error("invalid {name}: {reason}")]
pub struct StorageConfigError {
    pub name: &'static str,
    pub reason: String,
}

pub const DEFAULT_REGION: &str = "us-east-1";
pub const DEFAULT_TIMEOUT: Duration = Duration::from_millis(30_000);
pub const DEFAULT_MAX_OBJECT_BYTES: usize = 10 * 1024 * 1024;

#[derive(Clone, Debug)]
pub struct StorageConfig {
    pub endpoint: Url,
    pub bucket: String,
    pub region: String,
    pub access_key_id: String,
    pub secret_access_key: Secret,
    pub path_style: bool,
    pub timeout: Duration,
    pub max_object_bytes: usize,
}

fn invalid(name: &'static str, reason: impl Into<String>) -> StorageConfigError {
    StorageConfigError {
        name,
        reason: reason.into(),
    }
}

impl StorageConfig {
    /// `Ok(None)` when storage is not (fully) configured.
    pub fn from_lookup(
        get: &dyn Fn(&str) -> Option<String>,
    ) -> Result<Option<Self>, StorageConfigError> {
        let text = |name: &str| get(name).filter(|v| !v.trim().is_empty());
        let (endpoint, bucket, key, secret) = (
            text("STORAGE_S3_ENDPOINT"),
            text("STORAGE_S3_BUCKET"),
            text("STORAGE_S3_ACCESS_KEY_ID"),
            text("STORAGE_S3_SECRET_ACCESS_KEY"),
        );
        let (Some(endpoint), Some(bucket), Some(access_key_id), Some(secret)) =
            (endpoint, bucket, key, secret)
        else {
            return Ok(None);
        };
        let endpoint = Url::parse(endpoint.trim())
            .map_err(|_| invalid("STORAGE_S3_ENDPOINT", "not a valid URL"))?;
        if !matches!(endpoint.scheme(), "http" | "https")
            || endpoint.host_str().is_none()
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
        {
            return Err(invalid(
                "STORAGE_S3_ENDPOINT",
                "must be an http(s) URL without credentials, query or fragment",
            ));
        }
        Ok(Some(Self {
            endpoint,
            bucket: bucket.trim().to_owned(),
            region: text("STORAGE_S3_REGION").unwrap_or_else(|| DEFAULT_REGION.into()),
            access_key_id,
            secret_access_key: Secret::new(secret),
            path_style: match text("STORAGE_S3_PATH_STYLE").as_deref() {
                None | Some("false") => false,
                Some("true") => true,
                Some(_) => return Err(invalid("STORAGE_S3_PATH_STYLE", "must be true or false")),
            },
            timeout: Duration::from_millis(number(
                &text,
                "STORAGE_TIMEOUT_MS",
                DEFAULT_TIMEOUT.as_millis() as u64,
                1_000,
                300_000,
            )?),
            max_object_bytes: number(
                &text,
                "STORAGE_MAX_OBJECT_BYTES",
                DEFAULT_MAX_OBJECT_BYTES as u64,
                1,
                1 << 32,
            )? as usize,
        }))
    }
}

fn number(
    text: &dyn Fn(&str) -> Option<String>,
    name: &'static str,
    default: u64,
    min: u64,
    max: u64,
) -> Result<u64, StorageConfigError> {
    let Some(raw) = text(name) else {
        return Ok(default);
    };
    match raw.trim().parse::<u64>() {
        Ok(n) if (min..=max).contains(&n) => Ok(n),
        _ => Err(invalid(
            name,
            format!("must be an integer in {min}..={max}"),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lookup(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let owned: Vec<(String, String)> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        move |name| {
            owned
                .iter()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.clone())
        }
    }

    const FULL: [(&str, &str); 4] = [
        ("STORAGE_S3_ENDPOINT", "http://127.0.0.1:9000"),
        ("STORAGE_S3_BUCKET", "b"),
        ("STORAGE_S3_ACCESS_KEY_ID", "k"),
        ("STORAGE_S3_SECRET_ACCESS_KEY", "s"),
    ];

    #[test]
    fn any_missing_required_variable_means_not_configured() {
        assert!(StorageConfig::from_lookup(&lookup(&[])).unwrap().is_none());
        for skip in 0..4 {
            let partial: Vec<_> = FULL
                .iter()
                .enumerate()
                .filter(|(i, _)| *i != skip)
                .map(|(_, p)| *p)
                .collect();
            assert!(
                StorageConfig::from_lookup(&lookup(&partial))
                    .unwrap()
                    .is_none()
            );
        }
        let mut blank = FULL.to_vec();
        blank[1] = ("STORAGE_S3_BUCKET", "  ");
        assert!(
            StorageConfig::from_lookup(&lookup(&blank))
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn defaults_and_overrides() {
        let c = StorageConfig::from_lookup(&lookup(&FULL)).unwrap().unwrap();
        assert_eq!(c.region, "us-east-1");
        assert!(!c.path_style);
        assert_eq!(c.timeout, DEFAULT_TIMEOUT);
        assert_eq!(c.max_object_bytes, DEFAULT_MAX_OBJECT_BYTES);
        let mut set = FULL.to_vec();
        set.extend([
            ("STORAGE_S3_REGION", "auto"),
            ("STORAGE_S3_PATH_STYLE", "true"),
            ("STORAGE_MAX_OBJECT_BYTES", "1024"),
        ]);
        let c = StorageConfig::from_lookup(&lookup(&set)).unwrap().unwrap();
        assert_eq!(
            (c.region.as_str(), c.path_style, c.max_object_bytes),
            ("auto", true, 1024)
        );
        assert_eq!(format!("{:?}", c.secret_access_key), "Secret(***)");
    }

    #[test]
    fn present_but_invalid_values_fail_fast() {
        for (name, value) in [
            ("STORAGE_S3_ENDPOINT", "ftp://x"),
            ("STORAGE_S3_ENDPOINT", "http://u:p@host"),
            ("STORAGE_S3_ENDPOINT", "nonsense"),
            ("STORAGE_S3_PATH_STYLE", "yes"),
            ("STORAGE_TIMEOUT_MS", "10"),
            ("STORAGE_MAX_OBJECT_BYTES", "0"),
        ] {
            let mut set = FULL.to_vec();
            set.retain(|(k, _)| *k != name);
            set.push((name, value));
            let err = StorageConfig::from_lookup(&lookup(&set)).unwrap_err();
            assert_eq!(err.name, name, "{value}");
        }
    }
}
