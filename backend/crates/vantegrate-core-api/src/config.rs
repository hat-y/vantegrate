//! Typed, fail-fast configuration. This is the only module that reads the environment; it is
//! loaded once at startup and passed down explicitly.

use std::fmt;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use vantegrate_core_auth::webhook::{
    DEFAULT_HMAC_TOLERANCE_SECS, GateConfigError, ProviderGateConfig,
};
use vantegrate_core_auth::{ForgotLimitConfig, RateLimitConfig};
use vantegrate_core_mailer::MailerConfig;
use vantegrate_core_outbound::OutboundConfig;
use vantegrate_core_storage::StorageConfig;
use vantegrate_core_store::secrets::SecretKeys;

use crate::chat_dispatch::DispatchConfig;
use crate::web_chat_limit::WebChatLimits;

use crate::abuse_limit::AbuseLimits;
use crate::client_ip::TrustedProxies;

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

/// Per-request resource limits (T18). Defaults are deliberately conservative for a JSON API;
/// the file/body-heavy routes of later slices raise `max_body_bytes` per route, not globally.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Limits {
    /// Handler deadline; exceeding it answers 408.
    pub request_timeout: Duration,
    /// Largest accepted request body (declared `Content-Length` or streamed); exceeding it
    /// answers 413.
    pub max_body_bytes: usize,
    /// Largest accepted total size of request header names + values; exceeding it answers 431.
    /// (hyper itself bounds the header block at a much larger size and answers a bare 431;
    /// see ADR-0001 D11.)
    pub max_header_bytes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            request_timeout: Duration::from_secs(30),
            max_body_bytes: 1024 * 1024,
            max_header_bytes: 16 * 1024,
        }
    }
}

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
    pub limits: Limits,
    /// How long graceful shutdown waits for in-flight requests before giving up.
    pub shutdown_drain: Duration,
    /// Tenant lookup cache (`0` disables): entries live this long, so a deactivated tenant stops
    /// resolving at most this much later.
    pub tenant_cache_ttl: Duration,
    pub tenant_cache_max_entries: usize,
    /// Login rate limits (S18, ADR-0001 D15); the defaults are the S18 numbers.
    pub rate_limit: RateLimitConfig,
    /// Proxies whose `X-Forwarded-For` is believed (`TRUSTED_PROXIES`, comma-separated addresses
    /// or CIDR ranges). Empty: the socket peer is always the client.
    pub trusted_proxies: TrustedProxies,
    /// Outbound HTTP (OpenRouter, n8n); every part optional (ADR-0001 D42).
    pub outbound: OutboundConfig,
    /// S3-compatible object storage (T37, ADR-0001 D43); `None` = not configured.
    pub storage: Option<StorageConfig>,
    /// n8n provider gate secrets (`N8N_PROVIDER_TOKEN`, `N8N_PROVIDER_HMAC_KEY`); with no token
    /// configured the gate refuses every call.
    pub provider_gate: Arc<ProviderGateConfig>,
    /// The platform's global inbox (`EMAIL_INBOUND_ADDRESS`, `local@domain`): each mailbox has the
    /// alias `<local>+<tenant slug>.<key>@<domain>` in it. `None` = no alias is offered or
    /// resolved (own addresses still work).
    pub email_inbound_address: Option<String>,
    /// Whether this instance polls the clients' IMAP mailboxes (`EMAIL_IMAP_ENABLED`, default
    /// true): the scheduler and the `email-imap` handler run only where it is on. Every instance of
    /// a deployment shares the settings the reader needs (the master key above, the CA file below).
    pub email_imap_enabled: bool,
    /// Extra trust anchors for IMAP servers (`EMAIL_IMAP_CA_FILE`, PEM): a private CA of the
    /// operator's. The public web roots always apply; this never turns TLS off.
    pub email_imap_ca_file: Option<std::path::PathBuf>,
    /// `EMAIL_IMAP_ALLOW_PRIVATE_HOSTS` (default false): lets an IMAP host be loopback, private or
    /// link-local. **Tests and local development only** (the contract servers talk to a loopback
    /// stand-in); a deployment never sets it: the reader refuses internal addresses (SSRF).
    pub email_imap_allow_private_hosts: bool,
    /// Master key of the per-tenant channel credentials (T69, ADR-0001 D53); `None` = channel
    /// integrations are not configured (their credential routes answer 503, nothing panics).
    pub channel_keys: Option<Arc<SecretKeys>>,
    /// Debounce window of the chat bot queue (`CHAT_BATCH_WINDOW_MS`, default 1000 like the TS
    /// batcher): inbound messages of one conversation arriving within it become ONE bot call.
    pub chat_batch_window: Duration,
    /// Outbound chat dispatcher (T66, ADR-0001 D56).
    pub chat_dispatch: DispatchConfig,
    /// Abuse limits of the public web chat (T64, ADR-0001 D59).
    pub web_chat_limits: WebChatLimits,
    /// Burst limits of the webhooks and VantiOS; every budget is per instance.
    pub abuse_limits: AbuseLimits,
    /// Exact origins allowed to call the public catalog and web chat routes from a browser
    /// (`CORS_ALLOWED_ORIGINS`, ADR-0001 D69); empty = no CORS headers at all.
    pub cors_allowed_origins: Vec<String>,
    /// SMTP for the invitation and recovery emails (user-onboarding S3); credentials only from
    /// the environment, unset = not configured.
    pub mailer: MailerConfig,
    /// Where tenants' web apps live, with `{slug}` for the tenant (`PUBLIC_WEB_URL_TEMPLATE`);
    /// the base of the links in those emails.
    pub public_web_url_template: String,
    /// Budgets of `POST /auth/password/forgot` (user-onboarding S4).
    pub forgot_limits: ForgotLimitConfig,
}

/// Configuration of the owner-role admin commands (`migrate`, `seed`).
#[derive(Debug, Clone)]
pub struct AdminConfig {
    /// Connection string of the owner role that may run DDL and write `tenants`.
    pub migration_database_url: Secret,
    /// Plain password given to seeded dev users (hashed with argon2id before storing).
    pub seed_password: Option<Secret>,
    /// Directory holding `<slug>/tenant.toml` dev fixtures (`SEED_TENANTS_DIR`, default
    /// `tenants`, relative to the working directory: run `seed-dev` from the repository root).
    pub seed_tenants_dir: std::path::PathBuf,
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
        let base_domain = base_domain(&get)?;
        let database_pool_max = number(&get, "DATABASE_POOL_MAX", 10, 1)?;
        let defaults = Limits::default();
        let limits = Limits {
            request_timeout: Duration::from_millis(number(
                &get,
                "REQUEST_TIMEOUT_MS",
                defaults.request_timeout.as_millis() as u64,
                1,
            )?),
            max_body_bytes: number(&get, "MAX_BODY_BYTES", defaults.max_body_bytes, 1)?,
            max_header_bytes: number(&get, "MAX_HEADER_BYTES", defaults.max_header_bytes, 1)?,
        };
        let shutdown_drain = Duration::from_secs(number(&get, "SHUTDOWN_DRAIN_SECS", 30, 1)?);
        let tenant_cache_ttl =
            Duration::from_millis(number(&get, "TENANT_CACHE_TTL_MS", 5_000, 0)?);
        let tenant_cache_max_entries = number(&get, "TENANT_CACHE_MAX_ENTRIES", 1024, 1)?;
        let rl = RateLimitConfig::default();
        let rate_limit = RateLimitConfig {
            ip_max_attempts: number(&get, "LOGIN_RATE_IP_MAX_ATTEMPTS", rl.ip_max_attempts, 1)?,
            ip_window: Duration::from_secs(number(
                &get,
                "LOGIN_RATE_IP_WINDOW_SECS",
                rl.ip_window.as_secs(),
                1,
            )?),
            email_max_failures: number(
                &get,
                "LOGIN_RATE_EMAIL_MAX_FAILURES",
                rl.email_max_failures,
                1,
            )?,
            email_window: Duration::from_secs(number(
                &get,
                "LOGIN_RATE_EMAIL_WINDOW_SECS",
                rl.email_window.as_secs(),
                1,
            )?),
            refresh_ip_max_attempts: number(
                &get,
                "REFRESH_RATE_IP_MAX_ATTEMPTS",
                rl.refresh_ip_max_attempts,
                1,
            )?,
            refresh_ip_window: Duration::from_secs(number(
                &get,
                "REFRESH_RATE_IP_WINDOW_SECS",
                rl.refresh_ip_window.as_secs(),
                1,
            )?),
            max_entries: number(&get, "LOGIN_RATE_MAX_ENTRIES", rl.max_entries, 1)?,
        };
        let trusted_proxies = TrustedProxies::parse(&get("TRUSTED_PROXIES").unwrap_or_default())
            .map_err(|reason| ConfigError::Invalid {
                name: "TRUSTED_PROXIES",
                reason,
            })?;
        let provider_gate = ProviderGateConfig::new(
            get("N8N_PROVIDER_TOKEN")
                .filter(|v| !v.is_empty())
                .as_deref(),
            get("N8N_PROVIDER_HMAC_KEY")
                .filter(|v| !v.is_empty())
                .as_deref(),
            number(
                &get,
                "N8N_PROVIDER_HMAC_TOLERANCE_SECS",
                DEFAULT_HMAC_TOLERANCE_SECS,
                1,
            )?,
        )
        .map_err(|e| ConfigError::Invalid {
            name: match e {
                GateConfigError::TokenTooShort => "N8N_PROVIDER_TOKEN",
                GateConfigError::InvalidHmacKey => "N8N_PROVIDER_HMAC_KEY",
            },
            reason: e.to_string(),
        })?;
        let email_inbound_address = match get("EMAIL_INBOUND_ADDRESS").filter(|v| !v.is_empty()) {
            None => None,
            Some(raw) => Some(
                vantegrate_core_types::email_mailbox::normalize_address(&raw).ok_or_else(|| {
                    ConfigError::Invalid {
                        name: "EMAIL_INBOUND_ADDRESS",
                        reason: "must be a plain address like intake@mail.example.com".into(),
                    }
                })?,
            ),
        };
        let email_imap_enabled = flag(&get, "EMAIL_IMAP_ENABLED", true)?;
        let email_imap_allow_private_hosts = flag(&get, "EMAIL_IMAP_ALLOW_PRIVATE_HOSTS", false)?;
        let email_imap_ca_file = get("EMAIL_IMAP_CA_FILE")
            .filter(|v| !v.is_empty())
            .map(std::path::PathBuf::from);
        let outbound = OutboundConfig::from_lookup(&get).map_err(|e| ConfigError::Invalid {
            name: e.name,
            reason: e.reason,
        })?;
        let storage = StorageConfig::from_lookup(&get).map_err(|e| ConfigError::Invalid {
            name: e.name,
            reason: e.reason,
        })?;
        let chat_batch_window =
            Duration::from_millis(number(&get, "CHAT_BATCH_WINDOW_MS", 1000, 0)?);
        let chat_dispatch = DispatchConfig {
            enabled: flag(&get, "CHAT_DISPATCH_ENABLED", true)?,
            poll_interval: Duration::from_millis(number(&get, "CHAT_DISPATCH_POLL_MS", 1000, 50)?),
            backoff_base: Duration::from_millis(number(
                &get,
                "CHAT_DISPATCH_BACKOFF_BASE_MS",
                30_000,
                1,
            )?),
        };
        let wl = WebChatLimits::default();
        let web_chat_limits = WebChatLimits {
            window: Duration::from_secs(number(
                &get,
                "WEB_CHAT_RATE_WINDOW_SECS",
                wl.window.as_secs(),
                1,
            )?),
            send_ip_max: number(&get, "WEB_CHAT_SEND_IP_MAX", wl.send_ip_max, 1)?,
            send_session_max: number(&get, "WEB_CHAT_SEND_SESSION_MAX", wl.send_session_max, 1)?,
            read_ip_max: number(&get, "WEB_CHAT_READ_IP_MAX", wl.read_ip_max, 1)?,
            read_session_max: number(&get, "WEB_CHAT_READ_SESSION_MAX", wl.read_session_max, 1)?,
            max_entries: wl.max_entries,
        };
        let al = AbuseLimits::default();
        let abuse_limits = AbuseLimits {
            webhook_window: Duration::from_secs(number(
                &get,
                "WEBHOOK_RATE_WINDOW_SECS",
                al.webhook_window.as_secs(),
                1,
            )?),
            webhook_auth_fail_ip_max: number(
                &get,
                "WEBHOOK_AUTH_FAIL_IP_MAX",
                al.webhook_auth_fail_ip_max,
                1,
            )?,
            webhook_meta_max: number(&get, "WEBHOOK_META_MAX", al.webhook_meta_max, 1)?,
            webhook_email_max: number(&get, "WEBHOOK_EMAIL_MAX", al.webhook_email_max, 1)?,
            vantios_window: Duration::from_secs(number(
                &get,
                "VANTIOS_RATE_WINDOW_SECS",
                al.vantios_window.as_secs(),
                1,
            )?),
            vantios_runs_max: number(&get, "VANTIOS_RUNS_MAX", al.vantios_runs_max, 1)?,
            vantios_uploads_max: number(&get, "VANTIOS_UPLOADS_MAX", al.vantios_uploads_max, 1)?,
            vantios_voice_max: number(&get, "VANTIOS_VOICE_MAX", al.vantios_voice_max, 1)?,
            agent_window: Duration::from_secs(number(
                &get,
                "AGENT_LLM_RATE_WINDOW_SECS",
                al.agent_window.as_secs(),
                1,
            )?),
            agent_llm_max: number(&get, "AGENT_LLM_RATE_MAX", al.agent_llm_max, 1)?,
            agent_turn_max: al.agent_turn_max,
            max_entries: al.max_entries,
        };
        let channel_keys = SecretKeys::from_lookup(&get)
            .map_err(|e| ConfigError::Invalid {
                name: e.name,
                reason: e.reason,
            })?
            .map(Arc::new);
        let cors_allowed_origins = crate::cors::parse_origins(
            &get("CORS_ALLOWED_ORIGINS").unwrap_or_default(),
        )
        .map_err(|reason| ConfigError::Invalid {
            name: "CORS_ALLOWED_ORIGINS",
            reason,
        })?;
        let mailer = MailerConfig::from_lookup(&get).map_err(|e| ConfigError::Invalid {
            name: e.name,
            reason: e.reason,
        })?;
        let public_web_url_template = public_web_url_template(&get, &base_domain)?;
        let fl = ForgotLimitConfig::default();
        let forgot_limits = ForgotLimitConfig {
            ip_max_requests: number(
                &get,
                "PASSWORD_FORGOT_IP_MAX_REQUESTS",
                fl.ip_max_requests,
                1,
            )?,
            ip_window: Duration::from_secs(number(
                &get,
                "PASSWORD_FORGOT_IP_WINDOW_SECS",
                fl.ip_window.as_secs(),
                1,
            )?),
            email_max_requests: number(
                &get,
                "PASSWORD_FORGOT_EMAIL_MAX_REQUESTS",
                fl.email_max_requests,
                1,
            )?,
            email_window: Duration::from_secs(number(
                &get,
                "PASSWORD_FORGOT_EMAIL_WINDOW_SECS",
                fl.email_window.as_secs(),
                1,
            )?),
            max_entries: fl.max_entries,
        };
        Ok(Self {
            mailer,
            public_web_url_template,
            forgot_limits,
            cors_allowed_origins,
            outbound,
            storage,
            channel_keys,
            chat_batch_window,
            chat_dispatch,
            web_chat_limits,
            abuse_limits,
            provider_gate: Arc::new(provider_gate),
            email_inbound_address,
            email_imap_enabled,
            email_imap_ca_file,
            email_imap_allow_private_hosts,
            database_url: Secret(required(&get, "DATABASE_URL")?),
            database_pool_max,
            bind_addr,
            jwt_secret: Secret(jwt_secret),
            base_domain,
            log_filter: get("LOG_FILTER").unwrap_or_else(|| "info".into()),
            limits,
            shutdown_drain,
            tenant_cache_ttl,
            tenant_cache_max_entries,
            rate_limit,
            trusted_proxies,
        })
    }
}

/// `BASE_DOMAIN`: required, a bare lowercase domain.
fn base_domain(get: &impl Fn(&str) -> Option<String>) -> Result<String, ConfigError> {
    let base_domain = required(get, "BASE_DOMAIN")?.trim().to_ascii_lowercase();
    if base_domain.is_empty() || base_domain.contains(['/', ':']) {
        return Err(ConfigError::Invalid {
            name: "BASE_DOMAIN",
            reason: "must be a bare domain such as vantegrate.com (no scheme or port)".into(),
        });
    }
    Ok(base_domain)
}

/// What the `provision` command needs to e-mail an invitation, from the same variables the server
/// reads (`SMTP_*`, `BASE_DOMAIN`, `PUBLIC_WEB_URL_TEMPLATE`): the SMTP settings and the link
/// template with `{slug}`.
#[derive(Debug)]
pub struct InviteConfig {
    pub mailer: MailerConfig,
    pub public_web_url_template: String,
}

impl InviteConfig {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let mailer = MailerConfig::from_lookup(&get).map_err(|e| ConfigError::Invalid {
            name: e.name,
            reason: e.reason,
        })?;
        if mailer.smtp.is_none() {
            return Err(ConfigError::Invalid {
                name: "SMTP_USERNAME",
                reason: "the mailer is not configured: set SMTP_USERNAME and SMTP_PASSWORD \
                         (and SMTP_HOST, SMTP_PORT, SMTP_FROM, SMTP_SECURITY if not Gmail) so \
                         the invitations can be sent"
                    .into(),
            });
        }
        let public_web_url_template = public_web_url_template(&get, &base_domain(&get)?)?;
        Ok(Self {
            mailer,
            public_web_url_template,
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
            seed_tenants_dir: get("SEED_TENANTS_DIR")
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| "tenants".into())
                .into(),
        })
    }
}

/// Optional unsigned integer variable with a default and a lower bound.
fn number<T>(
    get: &impl Fn(&str) -> Option<String>,
    name: &'static str,
    default: T,
    min: T,
) -> Result<T, ConfigError>
where
    T: std::str::FromStr + PartialOrd + fmt::Display + Copy,
{
    let Some(v) = get(name) else {
        return Ok(default);
    };
    v.parse::<T>()
        .ok()
        .filter(|n| *n >= min)
        .ok_or_else(|| ConfigError::Invalid {
            name,
            reason: format!("'{v}' is not an integer >= {min}"),
        })
}

/// `PUBLIC_WEB_URL_TEMPLATE`: an http(s) URL containing `{slug}`. Default: `https://{slug}.<base
/// domain>`, and `http://{slug}.localhost:3000` for the `localhost` development domain.
fn public_web_url_template(
    get: &impl Fn(&str) -> Option<String>,
    base_domain: &str,
) -> Result<String, ConfigError> {
    let Some(raw) = get("PUBLIC_WEB_URL_TEMPLATE")
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
    else {
        return Ok(if base_domain == "localhost" {
            "http://{slug}.localhost:3000".into()
        } else {
            format!("https://{{slug}}.{base_domain}")
        });
    };
    let valid = (raw.starts_with("https://") || raw.starts_with("http://"))
        && raw.contains("{slug}")
        && !raw.contains(['?', '#', ' ']);
    if valid {
        Ok(raw.trim_end_matches('/').to_string())
    } else {
        Err(ConfigError::Invalid {
            name: "PUBLIC_WEB_URL_TEMPLATE",
            reason: "must be an http(s) URL with {slug}, e.g. https://{slug}.vantegrate.com".into(),
        })
    }
}

/// Optional boolean variable (`true`/`false`/`1`/`0`).
fn flag(
    get: &impl Fn(&str) -> Option<String>,
    name: &'static str,
    default: bool,
) -> Result<bool, ConfigError> {
    match get(name).as_deref() {
        None | Some("") => Ok(default),
        Some("true" | "1") => Ok(true),
        Some("false" | "0") => Ok(false),
        Some(v) => Err(ConfigError::Invalid {
            name,
            reason: format!("'{v}' is not true or false"),
        }),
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
    fn invite_config_needs_the_mailer_and_names_what_is_missing() {
        let smtp = [("SMTP_USERNAME", "u@example.test"), ("SMTP_PASSWORD", "pw")];
        let with = |extra: &[(&'static str, &'static str)]| {
            let mut v = vec![("BASE_DOMAIN", "Vantegrate.COM")];
            v.extend_from_slice(extra);
            InviteConfig::from_lookup(env(&v))
        };
        let c = with(&smtp).unwrap();
        assert_eq!(c.public_web_url_template, "https://{slug}.vantegrate.com");
        let err = with(&[]).unwrap_err().to_string();
        assert!(
            err.contains("SMTP_USERNAME") && err.contains("SMTP_PASSWORD"),
            "{err}"
        );
        let err = with(&[("SMTP_USERNAME", "u@example.test")]).unwrap_err();
        assert!(err.to_string().contains("SMTP_PASSWORD"), "{err}");
        let err = InviteConfig::from_lookup(env(&smtp)).unwrap_err();
        assert!(err.to_string().contains("BASE_DOMAIN"), "{err}");
        let err = with(&[smtp[0], smtp[1], ("PUBLIC_WEB_URL_TEMPLATE", "x")]).unwrap_err();
        assert!(err.to_string().contains("PUBLIC_WEB_URL_TEMPLATE"), "{err}");
    }

    #[test]
    fn the_mailer_is_off_without_credentials_and_links_default_to_the_tenant_domain() {
        let c = Config::from_lookup(env(&OK)).unwrap();
        assert!(c.mailer.smtp.is_none());
        assert_eq!(c.public_web_url_template, "https://{slug}.vantegrate.com");
        let mut vars = OK.to_vec();
        vars.retain(|(k, _)| *k != "BASE_DOMAIN");
        vars.push(("BASE_DOMAIN", "localhost"));
        let c = Config::from_lookup(env(&vars)).unwrap();
        assert_eq!(c.public_web_url_template, "http://{slug}.localhost:3000");
        let mut vars = OK.to_vec();
        vars.extend([
            ("SMTP_USERNAME", "equipo@gmail.com"),
            ("SMTP_PASSWORD", "app-password"),
            (
                "PUBLIC_WEB_URL_TEMPLATE",
                "https://{slug}.app.example.test/",
            ),
        ]);
        let c = Config::from_lookup(env(&vars)).unwrap();
        assert!(c.mailer.smtp.is_some());
        assert_eq!(c.public_web_url_template, "https://{slug}.app.example.test");
        assert!(!format!("{c:?}").contains("app-password"));
        // (variable named in the error, variables that provoke it)
        let cases: [(&str, &[(&str, &str)]); 4] = [
            (
                "PUBLIC_WEB_URL_TEMPLATE",
                &[("PUBLIC_WEB_URL_TEMPLATE", "https://example.test")],
            ),
            (
                "PUBLIC_WEB_URL_TEMPLATE",
                &[("PUBLIC_WEB_URL_TEMPLATE", "ftp://{slug}.example.test")],
            ),
            ("SMTP_PASSWORD", &[("SMTP_USERNAME", "equipo@gmail.com")]),
            (
                "PASSWORD_FORGOT_EMAIL_MAX_REQUESTS",
                &[("PASSWORD_FORGOT_EMAIL_MAX_REQUESTS", "0")],
            ),
        ];
        for (name, extra) in cases {
            let mut vars = OK.to_vec();
            vars.extend_from_slice(extra);
            let err = Config::from_lookup(env(&vars)).unwrap_err();
            assert!(err.to_string().contains(name), "{name}: {err}");
        }
    }

    #[test]
    fn the_chat_dispatcher_is_on_by_default_and_every_setting_is_validated() {
        let c = Config::from_lookup(env(&OK)).unwrap();
        let d = &c.chat_dispatch;
        assert_eq!(
            (d.enabled, d.poll_interval, d.backoff_base),
            (true, Duration::from_secs(1), Duration::from_secs(30))
        );
        let mut vars = OK.to_vec();
        vars.extend([
            ("CHAT_DISPATCH_ENABLED", "false"),
            ("CHAT_DISPATCH_POLL_MS", "250"),
            ("CHAT_DISPATCH_BACKOFF_BASE_MS", "500"),
        ]);
        let d = Config::from_lookup(env(&vars)).unwrap().chat_dispatch;
        assert_eq!(
            (d.enabled, d.poll_interval, d.backoff_base),
            (
                false,
                Duration::from_millis(250),
                Duration::from_millis(500)
            )
        );
        for (name, bad) in [
            ("CHAT_DISPATCH_ENABLED", "maybe"),
            ("CHAT_DISPATCH_POLL_MS", "10"),
            ("CHAT_DISPATCH_BACKOFF_BASE_MS", "0"),
        ] {
            let mut vars = OK.to_vec();
            vars.push((name, bad));
            let err = Config::from_lookup(env(&vars)).unwrap_err();
            assert!(err.to_string().contains(name), "{name}: {err}");
        }
    }

    #[test]
    fn cors_origins_default_to_none_and_are_validated_with_the_variable_name() {
        assert!(
            Config::from_lookup(env(&OK))
                .unwrap()
                .cors_allowed_origins
                .is_empty()
        );
        let mut vars = vec![("CORS_ALLOWED_ORIGINS", "")];
        vars.extend(OK);
        assert!(
            Config::from_lookup(env(&vars))
                .unwrap()
                .cors_allowed_origins
                .is_empty()
        );
        let mut vars = vec![(
            "CORS_ALLOWED_ORIGINS",
            "https://braviktools.vantegrateos.com, http://localhost:3000",
        )];
        vars.extend(OK);
        assert_eq!(
            Config::from_lookup(env(&vars))
                .unwrap()
                .cors_allowed_origins,
            vec![
                "https://braviktools.vantegrateos.com",
                "http://localhost:3000"
            ]
        );
        for bad in [
            "*",
            "example.com",
            "https://example.com/x",
            "https://ok.com,nope",
        ] {
            let mut vars = vec![("CORS_ALLOWED_ORIGINS", bad)];
            vars.extend(OK);
            assert!(
                matches!(
                    Config::from_lookup(env(&vars)),
                    Err(ConfigError::Invalid {
                        name: "CORS_ALLOWED_ORIGINS",
                        ..
                    })
                ),
                "{bad}"
            );
        }
    }

    #[test]
    fn loads_with_defaults_and_normalizes_base_domain() {
        let c = Config::from_lookup(env(&OK)).unwrap();
        assert_eq!(c.base_domain, "vantegrate.com");
        assert_eq!(c.bind_addr.to_string(), "127.0.0.1:3000");
        assert_eq!(c.database_pool_max, 10);
        assert_eq!(c.chat_batch_window, Duration::from_millis(1000));
        let mut vars = OK.to_vec();
        vars.push(("CHAT_BATCH_WINDOW_MS", "2500"));
        let c = Config::from_lookup(env(&vars)).unwrap();
        assert_eq!(c.chat_batch_window, Duration::from_millis(2500));
        let mut bad_vars = OK.to_vec();
        bad_vars.push(("CHAT_BATCH_WINDOW_MS", "soon"));
        let err = Config::from_lookup(env(&bad_vars)).unwrap_err();
        assert!(err.to_string().contains("CHAT_BATCH_WINDOW_MS"), "{err}");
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
    fn hardening_settings_have_sane_defaults_and_can_be_overridden() {
        let c = Config::from_lookup(env(&OK)).unwrap();
        assert_eq!(c.limits, Limits::default());
        assert_eq!(c.shutdown_drain, Duration::from_secs(30));
        assert_eq!(c.tenant_cache_ttl, Duration::from_secs(5));
        assert_eq!(c.tenant_cache_max_entries, 1024);

        let mut vars = OK.to_vec();
        vars.extend([
            ("REQUEST_TIMEOUT_MS", "250"),
            ("MAX_BODY_BYTES", "2048"),
            ("MAX_HEADER_BYTES", "512"),
            ("SHUTDOWN_DRAIN_SECS", "7"),
            ("TENANT_CACHE_TTL_MS", "0"),
            ("TENANT_CACHE_MAX_ENTRIES", "16"),
        ]);
        let c = Config::from_lookup(env(&vars)).unwrap();
        assert_eq!(c.limits.request_timeout, Duration::from_millis(250));
        assert_eq!(
            (c.limits.max_body_bytes, c.limits.max_header_bytes),
            (2048, 512)
        );
        assert_eq!(c.shutdown_drain, Duration::from_secs(7));
        assert_eq!(c.tenant_cache_ttl, Duration::ZERO, "0 disables the cache");
        assert_eq!(c.tenant_cache_max_entries, 16);
    }

    // Obviously fake: base64 of the bytes 0..31.
    const FAKE_CHANNEL_KEY: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";

    #[test]
    fn channel_keys_are_optional_but_never_malformed() {
        let c = Config::from_lookup(env(&OK)).unwrap();
        assert!(c.channel_keys.is_none(), "unset = not configured, no panic");

        let mut vars = OK.to_vec();
        vars.push(("CHANNEL_SECRETS_KEY", FAKE_CHANNEL_KEY));
        let c = Config::from_lookup(env(&vars)).unwrap();
        assert_eq!(c.channel_keys.unwrap().current_key_id(), "v1");

        let mut bad = OK.to_vec();
        bad.push(("CHANNEL_SECRETS_KEY", "not-a-valid-key"));
        match Config::from_lookup(env(&bad)) {
            Err(ConfigError::Invalid { name, reason }) => {
                assert_eq!(name, "CHANNEL_SECRETS_KEY");
                assert!(!reason.contains("not-a-valid-key"));
            }
            other => panic!("expected a startup error, got {other:?}"),
        }
    }

    #[test]
    fn auth_settings_default_to_s18() {
        let c = Config::from_lookup(env(&OK)).unwrap();
        assert_eq!(c.rate_limit, RateLimitConfig::default());
        assert!(c.trusted_proxies.is_empty(), "nobody is trusted by default");
    }

    #[test]
    fn auth_settings_can_be_overridden() {
        let mut vars = OK.to_vec();
        vars.extend([
            ("LOGIN_RATE_IP_MAX_ATTEMPTS", "3"),
            ("LOGIN_RATE_IP_WINDOW_SECS", "30"),
            ("LOGIN_RATE_EMAIL_MAX_FAILURES", "2"),
            ("LOGIN_RATE_EMAIL_WINDOW_SECS", "120"),
            ("REFRESH_RATE_IP_MAX_ATTEMPTS", "4"),
            ("REFRESH_RATE_IP_WINDOW_SECS", "45"),
            ("LOGIN_RATE_MAX_ENTRIES", "50"),
            ("TRUSTED_PROXIES", "10.0.0.0/8, ::1"),
        ]);
        let c = Config::from_lookup(env(&vars)).unwrap();
        assert_eq!(
            c.rate_limit,
            RateLimitConfig {
                ip_max_attempts: 3,
                ip_window: Duration::from_secs(30),
                email_max_failures: 2,
                email_window: Duration::from_secs(120),
                refresh_ip_max_attempts: 4,
                refresh_ip_window: Duration::from_secs(45),
                max_entries: 50,
            }
        );
        assert!(!c.trusted_proxies.is_empty());
    }

    #[test]
    fn abuse_limits_default_and_are_configurable() {
        let get = |extra: &[(&str, &str)]| {
            let mut vars = OK.to_vec();
            vars.extend_from_slice(extra);
            Config::from_lookup(env(&vars))
        };
        assert_eq!(get(&[]).unwrap().abuse_limits, AbuseLimits::default());
        let c = get(&[
            ("WEBHOOK_RATE_WINDOW_SECS", "30"),
            ("WEBHOOK_AUTH_FAIL_IP_MAX", "1"),
            ("WEBHOOK_META_MAX", "2"),
            ("WEBHOOK_EMAIL_MAX", "3"),
            ("VANTIOS_RATE_WINDOW_SECS", "90"),
            ("VANTIOS_RUNS_MAX", "4"),
            ("VANTIOS_UPLOADS_MAX", "5"),
            ("VANTIOS_VOICE_MAX", "6"),
            ("AGENT_LLM_RATE_WINDOW_SECS", "45"),
            ("AGENT_LLM_RATE_MAX", "7"),
        ])
        .unwrap()
        .abuse_limits;
        assert_eq!(
            c,
            AbuseLimits {
                webhook_window: Duration::from_secs(30),
                webhook_auth_fail_ip_max: 1,
                webhook_meta_max: 2,
                webhook_email_max: 3,
                vantios_window: Duration::from_secs(90),
                vantios_runs_max: 4,
                vantios_uploads_max: 5,
                vantios_voice_max: 6,
                agent_window: Duration::from_secs(45),
                agent_llm_max: 7,
                agent_turn_max: AbuseLimits::default().agent_turn_max,
                max_entries: AbuseLimits::default().max_entries,
            }
        );
        assert!(get(&[("VANTIOS_RUNS_MAX", "0")]).is_err());
    }

    #[test]
    fn web_chat_limits_default_and_are_configurable() {
        let c = Config::from_lookup(env(&OK)).unwrap();
        assert_eq!(c.web_chat_limits, WebChatLimits::default());
        let mut vars = OK.to_vec();
        vars.extend([
            ("WEB_CHAT_RATE_WINDOW_SECS", "30"),
            ("WEB_CHAT_SEND_IP_MAX", "8"),
            ("WEB_CHAT_SEND_SESSION_MAX", "3"),
            ("WEB_CHAT_READ_IP_MAX", "50"),
            ("WEB_CHAT_READ_SESSION_MAX", "20"),
        ]);
        let c = Config::from_lookup(env(&vars)).unwrap();
        assert_eq!(
            (
                c.web_chat_limits.window,
                c.web_chat_limits.send_ip_max,
                c.web_chat_limits.send_session_max,
                c.web_chat_limits.read_ip_max,
                c.web_chat_limits.read_session_max
            ),
            (Duration::from_secs(30), 8, 3, 50, 20)
        );
        let mut vars = OK.to_vec();
        vars.push(("WEB_CHAT_SEND_SESSION_MAX", "0"));
        assert!(Config::from_lookup(env(&vars)).is_err());
    }

    #[test]
    fn rejects_invalid_auth_settings() {
        for (name, bad) in [
            ("LOGIN_RATE_IP_MAX_ATTEMPTS", "0"),
            ("LOGIN_RATE_IP_WINDOW_SECS", "soon"),
            ("LOGIN_RATE_EMAIL_MAX_FAILURES", "-1"),
            ("LOGIN_RATE_EMAIL_WINDOW_SECS", "0"),
            ("REFRESH_RATE_IP_MAX_ATTEMPTS", "0"),
            ("REFRESH_RATE_IP_WINDOW_SECS", "0"),
            ("LOGIN_RATE_MAX_ENTRIES", "0"),
            ("TRUSTED_PROXIES", "10.0.0.0/99"),
        ] {
            let mut vars = OK.to_vec();
            vars.push((name, bad));
            assert!(
                matches!(Config::from_lookup(env(&vars)), Err(ConfigError::Invalid { name: n, .. }) if n == name),
                "{name}={bad}"
            );
        }
    }

    #[test]
    fn rejects_non_numeric_or_zero_hardening_values() {
        for (name, bad) in [
            ("REQUEST_TIMEOUT_MS", "0"),
            ("MAX_BODY_BYTES", "-1"),
            ("MAX_HEADER_BYTES", "big"),
            ("SHUTDOWN_DRAIN_SECS", "0"),
            ("TENANT_CACHE_MAX_ENTRIES", "0"),
            ("TENANT_CACHE_TTL_MS", "1s"),
        ] {
            let mut vars = OK.to_vec();
            vars.push((name, bad));
            assert!(
                matches!(Config::from_lookup(env(&vars)), Err(ConfigError::Invalid { name: n, .. }) if n == name),
                "{name}={bad}"
            );
        }
    }

    #[test]
    fn admin_config_defaults_the_fixture_directory_and_allows_override() {
        let admin = |pairs: &[(&str, &str)]| {
            let mut v = vec![("MIGRATION_DATABASE_URL", "postgres://o@localhost/db")];
            v.extend_from_slice(pairs);
            AdminConfig::from_lookup(env(&v)).unwrap()
        };
        assert_eq!(
            admin(&[]).seed_tenants_dir,
            std::path::PathBuf::from("tenants")
        );
        assert_eq!(
            admin(&[("SEED_TENANTS_DIR", "/x/tenants")]).seed_tenants_dir,
            std::path::PathBuf::from("/x/tenants")
        );
    }

    #[test]
    fn debug_output_never_contains_secrets() {
        let c = Config::from_lookup(env(&OK)).unwrap();
        let dbg = format!("{c:?}");
        assert!(!dbg.contains("0123456789abcdef") && !dbg.contains("app@localhost"));
    }

    #[test]
    fn storage_is_optional_validated_and_never_printed() {
        let c = Config::from_lookup(env(&OK)).unwrap();
        assert!(c.storage.is_none());
        let mut vars = OK.to_vec();
        vars.extend([
            ("STORAGE_S3_ENDPOINT", "http://127.0.0.1:9000"),
            ("STORAGE_S3_BUCKET", "vantegrate-dev"),
            ("STORAGE_S3_ACCESS_KEY_ID", "access-id-xyz"),
            ("STORAGE_S3_SECRET_ACCESS_KEY", "secret-value-xyz"),
            ("STORAGE_S3_PATH_STYLE", "true"),
        ]);
        let c = Config::from_lookup(env(&vars)).unwrap();
        assert!(c.storage.as_ref().is_some_and(|s| s.path_style));
        assert!(!format!("{c:?}").contains("secret-value-xyz"));
        let mut bad = vec![("STORAGE_S3_PATH_STYLE", "maybe")];
        bad.extend(vars.iter().filter(|(k, _)| *k != "STORAGE_S3_PATH_STYLE"));
        assert!(matches!(
            Config::from_lookup(env(&bad)),
            Err(ConfigError::Invalid {
                name: "STORAGE_S3_PATH_STYLE",
                ..
            })
        ));
    }

    #[test]
    fn outbound_and_provider_gate_are_optional_and_validated() {
        let c = Config::from_lookup(env(&OK)).unwrap();
        assert!(c.outbound.openrouter.is_none() && c.outbound.n8n.is_none());
        assert!(!c.provider_gate.is_configured() && !c.provider_gate.requires_hmac());

        let mut vars = OK.to_vec();
        vars.extend([
            ("N8N_PROVIDER_TOKEN", "provider-token-0123456789abcdef"),
            ("N8N_PROVIDER_HMAC_KEY", "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"),
            ("N8N_WEBHOOK_URL", "https://n8n.example.test/webhook/x"),
        ]);
        let c = Config::from_lookup(env(&vars)).unwrap();
        assert!(c.provider_gate.is_configured() && c.provider_gate.requires_hmac());
        assert!(c.outbound.n8n.is_some());
        let shown = format!("{c:?}");
        assert!(
            !shown.contains("provider-token") && !shown.contains("a1b2c3d4"),
            "{shown}"
        );
        assert!(!shown.contains("webhook/x"), "{shown}");

        for (name, value) in [
            ("N8N_PROVIDER_TOKEN", "short"),
            (
                "N8N_PROVIDER_HMAC_KEY",
                "nothex-nothex-nothex-nothex-nothex",
            ),
            ("N8N_PROVIDER_HMAC_TOLERANCE_SECS", "0"),
            ("N8N_WEBHOOK_URL", "nope"),
            ("N8N_TIMEOUT_MS", "5"),
        ] {
            // The first match wins in `env`, so the overriding pair goes first.
            let mut vars = vec![(name, value)];
            vars.extend(OK);
            vars.push(("N8N_WEBHOOK_URL", "https://n8n.example.test/webhook/x"));
            assert!(
                matches!(Config::from_lookup(env(&vars)), Err(ConfigError::Invalid { name: n, .. }) if n == name),
                "{name}={value}"
            );
        }
    }
}
