//! SMTP mailer for the onboarding emails (invitation, password recovery). Configuration comes
//! from the environment only ([`MailerConfig`]); with no credentials the mailer is *not
//! configured* and [`Mailer::send`] answers [`MailError::NotConfigured`] without touching the
//! network. Nothing here logs or returns the credentials, the recipient or the body: errors carry
//! a short kind only.

mod config;
#[cfg(feature = "test-util")]
mod simulator;
pub mod templates;

use lettre::message::header::ContentType;
use lettre::message::{Attachment, Mailbox, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

pub use config::{
    DEFAULT_SMTP_HOST, DEFAULT_SMTP_PORT, DEFAULT_SMTP_TIMEOUT, MailerConfig, MailerConfigError,
    Secret, Security, SmtpConfig,
};
#[cfg(feature = "test-util")]
pub use simulator::{ReceivedMail, SmtpSimulator};
pub use templates::{InlineImage, MailContent, TenantLogo};

/// Whether `address` is a mailbox the mailer can send to (RFC 5321 shape: at most 64 characters
/// before the `@`, valid domain labels). Checked before anything is stored so a user is never
/// created with an invitation that cannot be delivered.
pub fn is_deliverable_address(address: &str) -> bool {
    address.parse::<lettre::Address>().is_ok()
}

/// One message to one recipient.
#[derive(Debug, Clone)]
pub struct Mail {
    /// Recipient address (the canonical email of the user).
    pub to: String,
    /// Recipient display name.
    pub to_name: String,
    pub content: MailContent,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum MailError {
    /// No SMTP credentials are configured: nothing was sent.
    #[error("the mailer is not configured")]
    NotConfigured,
    /// The recipient or the sender is not a valid mailbox: nothing was sent.
    #[error("invalid mail address")]
    InvalidAddress,
    /// The SMTP server refused the message or could not be reached.
    #[error("the SMTP server did not accept the message")]
    Transport,
}

#[derive(Clone)]
pub struct Mailer {
    smtp: Option<Smtp>,
}

#[derive(Clone)]
struct Smtp {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    from: Mailbox,
}

impl std::fmt::Debug for Mailer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Mailer")
            .field("configured", &self.smtp.is_some())
            .finish()
    }
}

impl Mailer {
    /// A mailer that sends nothing (`is_configured() == false`).
    pub fn disabled() -> Self {
        Self { smtp: None }
    }

    /// Builds the transport (no connection is opened here). Fails only when the TLS parameters or
    /// the sender cannot be built.
    pub fn new(config: &MailerConfig) -> Result<Self, MailerConfigError> {
        let Some(c) = &config.smtp else {
            return Ok(Self::disabled());
        };
        let bad = |name: &'static str| MailerConfigError {
            name,
            reason: "cannot be used to build the SMTP transport".into(),
        };
        let from: Mailbox = c.from.parse().map_err(|_| bad("SMTP_FROM"))?;
        let tls = || TlsParameters::new(c.host.clone()).map_err(|_| bad("SMTP_HOST"));
        let builder = match c.security {
            Security::StartTls => AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&c.host)
                .tls(Tls::Required(tls()?)),
            Security::Tls => AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&c.host)
                .tls(Tls::Wrapper(tls()?)),
            Security::None => {
                AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&c.host).tls(Tls::None)
            }
        };
        let transport = builder
            .port(c.port)
            .timeout(Some(c.timeout))
            .credentials(Credentials::new(
                c.username.clone(),
                c.password.expose().to_string(),
            ))
            .build();
        Ok(Self {
            smtp: Some(Smtp { transport, from }),
        })
    }

    pub fn is_configured(&self) -> bool {
        self.smtp.is_some()
    }

    /// Sends one multipart (text + HTML) message. One attempt, no retry.
    pub async fn send(&self, mail: &Mail) -> Result<(), MailError> {
        let smtp = self.smtp.as_ref().ok_or(MailError::NotConfigured)?;
        let to = Mailbox::new(
            Some(mail.to_name.clone()).filter(|n| !n.trim().is_empty()),
            mail.to.parse().map_err(|_| MailError::InvalidAddress)?,
        );
        let body = if mail.content.inline_images.is_empty() {
            MultiPart::alternative_plain_html(mail.content.text.clone(), mail.content.html.clone())
        } else {
            let mut related =
                MultiPart::related().singlepart(SinglePart::html(mail.content.html.clone()));
            for image in &mail.content.inline_images {
                let content_type = ContentType::parse(&image.content_type).unwrap_or_else(|_| {
                    ContentType::parse("application/octet-stream").expect("valid fallback mime")
                });
                related = related.singlepart(
                    Attachment::new_inline(image.content_id.clone())
                        .body(image.bytes.clone(), content_type),
                );
            }
            MultiPart::alternative()
                .singlepart(SinglePart::plain(mail.content.text.clone()))
                .multipart(related)
        };
        let message = Message::builder()
            .from(smtp.from.clone())
            .to(to)
            .subject(mail.content.subject.clone())
            .multipart(body)
            .map_err(|_| MailError::InvalidAddress)?;
        match smtp.transport.send(message).await {
            Ok(_) => Ok(()),
            Err(e) => {
                // Kind only: the error text can carry the server's reply (and the recipient).
                tracing::warn!(
                    permanent = e.is_permanent(),
                    transient = e.is_transient(),
                    timeout = e.is_timeout(),
                    "smtp send failed"
                );
                Err(MailError::Transport)
            }
        }
    }
}

#[cfg(all(test, feature = "test-util"))]
mod tests {
    use super::*;

    fn config(port: u16) -> MailerConfig {
        let vars = [
            ("SMTP_USERNAME", "sender"),
            ("SMTP_PASSWORD", "sender-password-for-tests"),
            ("SMTP_HOST", "127.0.0.1"),
            ("SMTP_SECURITY", "none"),
            ("SMTP_FROM", "Vantegrate <noreply@vantegrate.test>"),
        ];
        let port = port.to_string();
        MailerConfig::from_lookup(|k| {
            if k == "SMTP_PORT" {
                return Some(port.clone());
            }
            vars.iter()
                .find(|(n, _)| *n == k)
                .map(|(_, v)| v.to_string())
        })
        .unwrap()
    }

    fn mail(to: &str) -> Mail {
        Mail {
            to: to.into(),
            to_name: "Ana Pérez".into(),
            content: templates::invitation(
                "Acme",
                "Ana Pérez",
                "https://acme.vantegrate.test/restablecer-contrasena?token=tok_123-abc",
                48,
            ),
        }
    }

    #[test]
    fn deliverable_addresses_follow_the_rfc_limits() {
        assert!(is_deliverable_address("ana.perez+tag@sub.example.test"));
        assert!(!is_deliverable_address(&format!(
            "{}@example.test",
            "a".repeat(65)
        )));
        for bad in ["", "plain", "a@", "@x.test", "a b@x.test", "a@@x.test"] {
            assert!(!is_deliverable_address(bad), "{bad:?}");
        }
    }

    #[tokio::test]
    async fn an_unconfigured_mailer_refuses_without_connecting() {
        let mailer = Mailer::new(&MailerConfig::default()).unwrap();
        assert!(!mailer.is_configured());
        assert_eq!(
            mailer.send(&mail("a@x.test")).await,
            Err(MailError::NotConfigured)
        );
    }

    #[tokio::test]
    async fn a_configured_mailer_delivers_subject_recipient_and_both_bodies() {
        let sim = SmtpSimulator::start().await;
        let mailer = Mailer::new(&config(sim.port())).unwrap();
        assert!(mailer.is_configured());
        mailer.send(&mail("ana@example.test")).await.unwrap();
        let got = sim.received();
        assert_eq!(got.len(), 1);
        let m = &got[0];
        assert_eq!(m.to, ["ana@example.test"]);
        assert_eq!(m.from, "noreply@vantegrate.test");
        assert_eq!(m.subject, "Te invitaron a Vantegrate · Acme");
        assert!(m.text.contains("token=tok_123-abc"), "{}", m.text);
        assert!(m.html.contains("token=tok_123-abc"), "{}", m.html);
        assert!(
            m.inline_content_ids
                .contains(&"vantegrate-logo".to_string()),
            "{:?}",
            m.inline_content_ids
        );
        assert_eq!(sim.auth_attempts(), 1, "the credentials were presented");
    }

    #[tokio::test]
    async fn a_configured_mailer_delivers_inline_tenant_logo_cid_when_present() {
        let sim = SmtpSimulator::start().await;
        let mailer = Mailer::new(&config(sim.port())).unwrap();
        let tenant_logo = TenantLogo {
            content_type: "image/png".into(),
            bytes: vec![137, 80, 78, 71, 13, 10, 26, 10],
        };
        let msg = Mail {
            to: "ana@example.test".into(),
            to_name: "Ana Pérez".into(),
            content: templates::recovery_with_logo(
                "Bravik",
                "Ana Pérez",
                "https://bravik.vantegrate.test/restablecer-contrasena?token=tok_123",
                1,
                Some(&tenant_logo),
            ),
        };
        mailer.send(&msg).await.unwrap();
        let got = sim.received();
        assert_eq!(got.len(), 1);
        let ids = &got[0].inline_content_ids;
        assert!(ids.contains(&"vantegrate-logo".to_string()), "{ids:?}");
        assert!(ids.contains(&"tenant-logo".to_string()), "{ids:?}");
    }

    #[tokio::test]
    async fn an_unreachable_server_is_a_transport_error_without_details() {
        // Port 9 on loopback: nothing listens.
        let mailer = Mailer::new(&config(9)).unwrap();
        let err = mailer.send(&mail("ana@example.test")).await.unwrap_err();
        assert_eq!(err, MailError::Transport);
        assert!(!format!("{err} {err:?}").contains("sender-password"));
    }

    #[tokio::test]
    async fn an_invalid_recipient_is_refused_before_connecting() {
        let sim = SmtpSimulator::start().await;
        let mailer = Mailer::new(&config(sim.port())).unwrap();
        assert_eq!(
            mailer.send(&mail("not an address")).await,
            Err(MailError::InvalidAddress)
        );
        assert!(sim.received().is_empty());
    }

    #[tokio::test]
    async fn crlf_in_name_subject_does_not_inject_headers() {
        let sim = SmtpSimulator::start().await;
        let mailer = Mailer::new(&config(sim.port())).unwrap();
        let mut m = mail("ana@example.test");
        m.to_name = "Ana\r\nBcc: victim@evil.test".into();
        m.content.subject = "Hola\r\nBcc: victim@evil.test\r\nX-Injected: 1".into();
        // Either refused outright or sent with the CRLF neutralised; never with a new header.
        let sent = mailer.send(&m).await;
        let got = sim.received();
        match sent {
            Ok(()) => {
                assert_eq!(got.len(), 1);
                assert_eq!(got[0].to, ["ana@example.test"]);
                let names = &got[0].header_names;
                assert!(
                    !names.iter().any(|n| n == "bcc" || n == "x-injected"),
                    "{names:?}"
                );
                assert_eq!(
                    names.iter().filter(|n| *n == "subject").count(),
                    1,
                    "{names:?}"
                );
                assert_eq!(names.iter().filter(|n| *n == "to").count(), 1, "{names:?}");
                // The CRLF survives only as encoded text of the one Subject header.
                assert!(got[0].subject.starts_with("Hola"), "{:?}", got[0].subject);
            }
            Err(e) => {
                assert_eq!(e, MailError::InvalidAddress);
                assert!(got.is_empty());
            }
        }
    }

    #[tokio::test]
    async fn a_recipient_with_crlf_is_invalid_and_nothing_is_sent() {
        let sim = SmtpSimulator::start().await;
        let mailer = Mailer::new(&config(sim.port())).unwrap();
        for to in [
            "ana@example.test\r\nBcc: victim@evil.test",
            "ana@example.test\nRCPT TO:<victim@evil.test>",
            "ana\r\n@example.test",
        ] {
            assert_eq!(
                mailer.send(&mail(to)).await,
                Err(MailError::InvalidAddress),
                "{to:?}"
            );
        }
        assert!(sim.received().is_empty());
    }
}
