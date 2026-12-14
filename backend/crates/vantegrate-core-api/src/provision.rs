//! `provision --file <tenant.toml>`: production tenant provisioning (T15, L187). Reads one tenant
//! file (the fixture schema without `dev_fixture`), runs the shared seed code path as the migrator
//! role in ONE transaction and invites every user it creates by e-mail, with the same message and
//! link validity (48 h) as the Setup invitation (tenant-onboarding-automation S2).
//!
//! Design of the failure path: the invitation link is stored in the same transaction as the user,
//! the mail goes out after the commit. A mail that cannot be sent is reported (stderr, non-zero
//! exit) and its link is retired, so the user is left "invited once, no live link". The next run
//! sees that state (`has_lapsed_invitation`: never redeemed, a link existed, none is live) and
//! issues a fresh link and mails it; a user whose mail went out is left alone while the link is
//! live, and is re-invited only after it expired unredeemed. Nothing else of an existing user moves.

use std::collections::HashMap;
use std::path::PathBuf;

use vantegrate_core_mailer::{Mailer, is_deliverable_address};
use vantegrate_core_store::{Store, StoreError, TenantContext, seed};
use vantegrate_core_types::canonical_email;

use crate::config::InviteConfig;
use crate::onboarding::{invitation_mail, new_invite_token, unusable_password_hash};

/// Parses the arguments after `provision`: exactly `--file <path>`.
pub fn parse_args(args: &[String]) -> Result<PathBuf, String> {
    match args {
        [flag, path] if flag == "--file" && !path.is_empty() => Ok(PathBuf::from(path)),
        _ => Err("usage: vantegrate-core-api provision --file <tenant.toml>".into()),
    }
}

/// How invitations are delivered: the SMTP mailer and the `{slug}` template of the link.
pub struct Delivery {
    mailer: Mailer,
    url_template: String,
}

impl Delivery {
    /// From `SMTP_*`, `BASE_DOMAIN` and `PUBLIC_WEB_URL_TEMPLATE`. Fails, naming the variable,
    /// when the mailer is not configured: nobody would be able to enter the new tenant.
    pub fn from_env() -> Result<Self, String> {
        Self::from_config(InviteConfig::from_env().map_err(|e| e.to_string())?)
    }

    pub fn from_config(config: InviteConfig) -> Result<Self, String> {
        let mailer = Mailer::new(&config.mailer).map_err(|e| format!("mailer: {e}"))?;
        Ok(Self {
            mailer,
            url_template: config.public_web_url_template,
        })
    }
}

/// Who got an invitation and who did not.
#[derive(Debug, Default)]
pub struct Report {
    /// Canonical emails mailed: users created by this run, then users re-invited.
    pub invited: Vec<String>,
    /// `(email, reason)` of every invitation that could not be sent (its link was retired).
    pub failed: Vec<(String, String)>,
}

/// Provisions the tenant of `file` and mails the invitations. Errors before the first database
/// write for an invalid file or an address the mailer cannot deliver to.
pub async fn run(
    store: &Store,
    file: &std::path::Path,
    delivery: &Delivery,
) -> Result<Report, String> {
    let fixture = seed::load_tenant_file(file).map_err(|e| e.to_string())?;
    let mut display_names = HashMap::new();
    for user in &fixture.users {
        let email = canonical_email(&user.email)
            .filter(|e| is_deliverable_address(e))
            .ok_or_else(|| {
                format!(
                    "user {}: not an address that can receive mail (invitations are e-mailed)",
                    user.email
                )
            })?;
        display_names.insert(email, user.display_name.clone());
    }

    let mut tokens: HashMap<String, String> = HashMap::new();
    let provisioned = seed::provision(
        store,
        &fixture,
        &mut |_| unusable_password_hash().map_err(|e| StoreError::PasswordHash(e.to_string())),
        &mut |email| {
            let (token, link) = new_invite_token();
            tokens.insert(email.to_string(), token);
            link
        },
    )
    .await
    .map_err(|e| e.to_string())?;

    let mut report = Report::default();
    for user in provisioned.created.iter().chain(&provisioned.reinvited) {
        let (Some(token), Some(name)) = (tokens.get(&user.email), display_names.get(&user.email))
        else {
            continue;
        };
        let mail = invitation_mail(
            &delivery.url_template,
            &fixture.slug,
            &fixture.name,
            &user.email,
            name,
            token,
        );
        match delivery.mailer.send(&mail).await {
            Ok(()) => report.invited.push(user.email.clone()),
            Err(e) => {
                let mut reason = e.to_string();
                if let Err(revoke) = retire_links(store, &provisioned.tenant, user.user_id).await {
                    reason.push_str(&format!(
                        "; its link could not be retired ({revoke}) and stays valid until it expires"
                    ));
                }
                report.failed.push((user.email.clone(), reason));
            }
        }
    }
    Ok(report)
}

/// Retires the live links of a user whose mail never went out, so the next run re-invites them.
async fn retire_links(
    store: &Store,
    tenant: &TenantContext,
    user_id: uuid::Uuid,
) -> Result<(), StoreError> {
    let mut tx = store.begin_tenant(tenant).await?;
    tx.expire_password_tokens_of_user(user_id).await?;
    tx.commit().await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn only_file_flag_with_a_path_is_accepted() {
        assert_eq!(
            parse_args(&args(&["--file", "t.toml"])).unwrap(),
            PathBuf::from("t.toml")
        );
        for bad in [
            &[][..],
            &["--file"],
            &["t.toml"],
            &["--file", ""],
            &["--file", "a", "b"],
        ] {
            assert!(parse_args(&args(bad)).is_err(), "{bad:?}");
        }
    }
}
