//! SMTP configuration, read through the caller's lookup (core-api's `Config` is the only reader
//! of the environment). Credentials only ever come from the environment, never from the repo.
//!
//! | Variable | Default |
//! |---|---|
//! | `SMTP_HOST` | `smtp.gmail.com` |
//! | `SMTP_PORT` | `587` |
//! | `SMTP_USERNAME`, `SMTP_PASSWORD` | unset = the mailer is **not configured** |
//! | `SMTP_FROM` (`Name <address>` or a bare address) | `Vantegrate <SMTP_USERNAME>` |
//! | `SMTP_SECURITY` | `starttls` (also `tls` = implicit TLS, usually port 465; `none` = no TLS, **loopback hosts only**, for the test simulator) |
//! | `SMTP_TIMEOUT_MS` | `10000` (1000..=60000) |
//!
//! Unset or empty username and password = not configured (never a startup failure). Only one of
//! them set, or an invalid value, is a [`MailerConfigError`] (fail fast).

use std::fmt;
use std::time::Duration;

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
pub struct MailerConfigError {
    pub name: &'static str,
    pub reason: String,
}

pub const DEFAULT_SMTP_HOST: &str = "smtp.gmail.com";
pub const DEFAULT_SMTP_PORT: u16 = 587;
pub const DEFAULT_SMTP_TIMEOUT: Duration = Duration::from_millis(10_000);

/// How the connection is protected.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Security {
    /// Plain connection upgraded with STARTTLS (587); the upgrade is required.
    StartTls,
    /// TLS from the first byte (465).
    Tls,
    /// No TLS at all. Accepted only for loopback hosts (the test simulator).
    None,
}

/// The mailbox the mail is sent from and the credentials; present only when configured.
#[derive(Clone)]
pub struct SmtpConfig {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: Secret,
    /// `Name <address>` or a bare address.
    pub from: String,
    pub security: Security,
    pub timeout: Duration,
}

impl fmt::Debug for SmtpConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SmtpConfig")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("username", &"***")
            .field("password", &self.password)
            .field("from", &self.from)
            .field("security", &self.security)
            .field("timeout", &self.timeout)
            .finish()
    }
}

/// `smtp: None` = not configured.
#[derive(Debug, Clone, Default)]
pub struct MailerConfig {
    pub smtp: Option<SmtpConfig>,
}

fn invalid(name: &'static str, reason: impl Into<String>) -> MailerConfigError {
    MailerConfigError {
        name,
        reason: reason.into(),
    }
}

fn non_empty(get: &impl Fn(&str) -> Option<String>, name: &str) -> Option<String> {
    get(name)
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn is_loopback(host: &str) -> bool {
    host == "localhost"
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

impl MailerConfig {
    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self, MailerConfigError> {
        let username = non_empty(&get, "SMTP_USERNAME");
        let password = non_empty(&get, "SMTP_PASSWORD");
        let (username, password) = match (username, password) {
            (None, None) => return Ok(Self { smtp: None }),
            (Some(u), Some(p)) => (u, p),
            (Some(_), None) => {
                return Err(invalid(
                    "SMTP_PASSWORD",
                    "required when SMTP_USERNAME is set",
                ));
            }
            (None, Some(_)) => {
                return Err(invalid(
                    "SMTP_USERNAME",
                    "required when SMTP_PASSWORD is set",
                ));
            }
        };
        let host = non_empty(&get, "SMTP_HOST")
            .unwrap_or_else(|| DEFAULT_SMTP_HOST.into())
            .to_ascii_lowercase();
        if host.contains(['/', ':', ' ']) {
            return Err(invalid("SMTP_HOST", "must be a bare host name or address"));
        }
        let port = match non_empty(&get, "SMTP_PORT") {
            None => DEFAULT_SMTP_PORT,
            Some(v) => v
                .parse::<u16>()
                .ok()
                .filter(|p| *p > 0)
                .ok_or_else(|| invalid("SMTP_PORT", "not a port number"))?,
        };
        let security = match non_empty(&get, "SMTP_SECURITY").as_deref() {
            None | Some("starttls") => Security::StartTls,
            Some("tls") => Security::Tls,
            Some("none") if is_loopback(&host) => Security::None,
            Some("none") => {
                return Err(invalid(
                    "SMTP_SECURITY",
                    "'none' is only accepted for loopback hosts",
                ));
            }
            Some(_) => {
                return Err(invalid("SMTP_SECURITY", "must be starttls, tls or none"));
            }
        };
        let timeout = match non_empty(&get, "SMTP_TIMEOUT_MS") {
            None => DEFAULT_SMTP_TIMEOUT,
            Some(v) => v
                .parse::<u64>()
                .ok()
                .filter(|ms| (1_000..=60_000).contains(ms))
                .map(Duration::from_millis)
                .ok_or_else(|| invalid("SMTP_TIMEOUT_MS", "not an integer in 1000..=60000"))?,
        };
        let from =
            non_empty(&get, "SMTP_FROM").unwrap_or_else(|| format!("Vantegrate <{username}>"));
        // The sender must parse now, not at the first send.
        from.parse::<lettre::message::Mailbox>()
            .map_err(|_| invalid("SMTP_FROM", "not a valid mailbox (Name <user@host>)"))?;
        Ok(Self {
            smtp: Some(SmtpConfig {
                host,
                port,
                username,
                password: Secret::new(password),
                from,
                security,
                timeout,
            }),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lookup<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |k| {
            pairs
                .iter()
                .find(|(n, _)| *n == k)
                .map(|(_, v)| v.to_string())
        }
    }

    #[test]
    fn no_credentials_means_not_configured() {
        assert!(
            MailerConfig::from_lookup(lookup(&[]))
                .unwrap()
                .smtp
                .is_none()
        );
        let blank = [
            ("SMTP_USERNAME", " "),
            ("SMTP_PASSWORD", ""),
            ("SMTP_HOST", "x"),
        ];
        assert!(
            MailerConfig::from_lookup(lookup(&blank))
                .unwrap()
                .smtp
                .is_none()
        );
    }

    #[test]
    fn gmail_defaults_apply_and_the_sender_defaults_to_the_account() {
        let c = MailerConfig::from_lookup(lookup(&[
            ("SMTP_USERNAME", "equipo@gmail.com"),
            ("SMTP_PASSWORD", "app password here"),
        ]))
        .unwrap()
        .smtp
        .unwrap();
        assert_eq!((c.host.as_str(), c.port), ("smtp.gmail.com", 587));
        assert_eq!(c.security, Security::StartTls);
        assert_eq!(c.from, "Vantegrate <equipo@gmail.com>");
    }

    #[test]
    fn debug_output_never_contains_the_credentials() {
        let c = MailerConfig::from_lookup(lookup(&[
            ("SMTP_USERNAME", "equipo@gmail.com"),
            ("SMTP_PASSWORD", "hunter2-app-password"),
            ("SMTP_FROM", "Vantegrate <noreply@vantegrate.test>"),
        ]))
        .unwrap();
        let shown = format!("{c:?}");
        assert!(!shown.contains("hunter2"), "{shown}");
        assert!(!shown.contains("equipo@gmail.com"), "{shown}");
    }

    #[test]
    fn bad_values_fail_with_the_variable_name() {
        let base = [("SMTP_USERNAME", "u@x.test"), ("SMTP_PASSWORD", "p")];
        let cases: [(&str, &str); 6] = [
            ("SMTP_PORT", "0"),
            ("SMTP_PORT", "smtp"),
            ("SMTP_HOST", "smtp.example.test:25"),
            ("SMTP_SECURITY", "ssl"),
            ("SMTP_SECURITY", "none"), // smtp.gmail.com is not loopback
            ("SMTP_FROM", "not a mailbox"),
        ];
        for (name, bad) in cases {
            let mut vars = base.to_vec();
            vars.push((name, bad));
            let err = MailerConfig::from_lookup(lookup(&vars)).unwrap_err();
            assert_eq!(err.name, name, "{bad}");
        }
        for only in [[("SMTP_USERNAME", "u@x.test")], [("SMTP_PASSWORD", "p")]] {
            assert!(MailerConfig::from_lookup(lookup(&only)).is_err());
        }
    }

    #[test]
    fn no_tls_is_accepted_for_loopback_only() {
        let ok = [
            ("SMTP_USERNAME", "u"),
            ("SMTP_PASSWORD", "p"),
            ("SMTP_HOST", "127.0.0.1"),
            ("SMTP_SECURITY", "none"),
            ("SMTP_FROM", "Vantegrate <noreply@vantegrate.test>"),
        ];
        let c = MailerConfig::from_lookup(lookup(&ok))
            .unwrap()
            .smtp
            .unwrap();
        assert_eq!(c.security, Security::None);
    }
}
