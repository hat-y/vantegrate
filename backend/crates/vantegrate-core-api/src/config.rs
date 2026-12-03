//! Typed, fail-fast configuration. This is the only module that reads the environment; it is
//! loaded once at startup and passed down explicitly.

use std::fmt;
use std::net::SocketAddr;

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("missing required environment variable {0}")]
    Missing(&'static str),
    #[error("invalid {name}: {reason}")]
    Invalid { name: &'static str, reason: String },
}

/// A value that must never reach logs.
#[derive(Clone)]
pub struct Secret(String);

impl Secret {
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

const MIN_JWT_SECRET_LEN: usize = 32;

/// Configuration of the HTTP server.
#[derive(Debug, Clone)]
pub struct Config {
    /// Connection string of the NON-superuser app role (`vantegrate_app`).
    pub database_url: Secret,
    pub database_pool_max: u32,
    pub bind_addr: SocketAddr,
    pub jwt_secret: Secret,
    /// Tenants live at `<slug>.<base_domain>` (e.g. `vantegrate.com`, `localhost` in dev).
    pub base_domain: String,
    /// `tracing` env-filter directive.
    pub log_filter: String,
}

/// Configuration of the owner-role admin commands (`migrate`, `seed`).
#[derive(Debug, Clone)]
pub struct AdminConfig {
    /// Connection string of the owner role that may run DDL and write `tenants`.
    pub migration_database_url: Secret,
    /// Plain password given to seeded dev users (hashed with argon2id before storing).
    pub seed_password: Option<Secret>,
}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let bind = get("BIND_ADDR").unwrap_or_else(|| "127.0.0.1:3000".into());
        let bind_addr = bind.parse().map_err(|e| ConfigError::Invalid {
            name: "BIND_ADDR",
            reason: format!("{e}"),
        })?;
        let jwt_secret = required(&get, "JWT_SECRET")?;
        if jwt_secret.len() < MIN_JWT_SECRET_LEN {
            return Err(ConfigError::Invalid {
                name: "JWT_SECRET",
                reason: format!("must be at least {MIN_JWT_SECRET_LEN} characters"),
            });
        }
        let base_domain = required(&get, "BASE_DOMAIN")?.trim().to_ascii_lowercase();
        if base_domain.is_empty() || base_domain.contains(['/', ':']) {
            return Err(ConfigError::Invalid {
                name: "BASE_DOMAIN",
                reason: "must be a bare domain such as vantegrate.com (no scheme or port)".into(),
            });
        }
        let database_pool_max = match get("DATABASE_POOL_MAX") {
            None => 10,
            Some(v) => v
                .parse()
                .ok()
                .filter(|n| *n > 0)
                .ok_or_else(|| ConfigError::Invalid {
                    name: "DATABASE_POOL_MAX",
                    reason: format!("'{v}' is not a positive integer"),
                })?,
        };
        Ok(Self {
            database_url: Secret(required(&get, "DATABASE_URL")?),
            database_pool_max,
            bind_addr,
            jwt_secret: Secret(jwt_secret),
            base_domain,
            log_filter: get("LOG_FILTER").unwrap_or_else(|| "info".into()),
        })
    }
}

impl AdminConfig {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        Ok(Self {
            migration_database_url: Secret(required(&get, "MIGRATION_DATABASE_URL")?),
            seed_password: get("SEED_PASSWORD").map(Secret),
        })
    }
}

fn required(
    get: &impl Fn(&str) -> Option<String>,
    name: &'static str,
) -> Result<String, ConfigError> {
    get(name)
        .filter(|v| !v.is_empty())
        .ok_or(ConfigError::Missing(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |k| {
            pairs
                .iter()
                .find(|(n, _)| *n == k)
                .map(|(_, v)| v.to_string())
        }
    }

    const OK: [(&str, &str); 3] = [
        ("DATABASE_URL", "postgres://app@localhost/db"),
        ("JWT_SECRET", "0123456789abcdef0123456789abcdef"),
        ("BASE_DOMAIN", "Vantegrate.COM"),
    ];

    #[test]
    fn loads_with_defaults_and_normalizes_base_domain() {
        let c = Config::from_lookup(env(&OK)).unwrap();
        assert_eq!(c.base_domain, "vantegrate.com");
        assert_eq!(c.bind_addr.to_string(), "127.0.0.1:3000");
        assert_eq!(c.database_pool_max, 10);
    }

    #[test]
    fn fails_fast_on_missing_short_or_malformed_values() {
        let without = |name: &str| -> Vec<(&str, &str)> {
            OK.iter().copied().filter(|(k, _)| *k != name).collect()
        };
        assert!(matches!(
            Config::from_lookup(env(&without("DATABASE_URL"))),
            Err(ConfigError::Missing("DATABASE_URL"))
        ));
        let mut short = without("JWT_SECRET");
        short.push(("JWT_SECRET", "too-short"));
        assert!(matches!(
            Config::from_lookup(env(&short)),
            Err(ConfigError::Invalid {
                name: "JWT_SECRET",
                ..
            })
        ));
        let mut port = without("BASE_DOMAIN");
        port.push(("BASE_DOMAIN", "localhost:3000"));
        assert!(matches!(
            Config::from_lookup(env(&port)),
            Err(ConfigError::Invalid {
                name: "BASE_DOMAIN",
                ..
            })
        ));
    }

    #[test]
    fn debug_output_never_contains_secrets() {
        let c = Config::from_lookup(env(&OK)).unwrap();
        let dbg = format!("{c:?}");
        assert!(!dbg.contains("0123456789abcdef") && !dbg.contains("app@localhost"));
    }
}
