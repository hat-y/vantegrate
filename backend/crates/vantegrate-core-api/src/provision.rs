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

/// Arguments of `provision`.
#[derive(Debug, PartialEq, Eq)]
pub struct Args {
    pub file: PathBuf,
    /// Print the plan and write nothing (no tenant, no invitation, no audit row).
    pub dry_run: bool,
}

/// Parses the arguments after `provision`: `--file <path>` and optionally `--dry-run`.
pub fn parse_args(args: &[String]) -> Result<Args, String> {
    let usage =
        || "usage: vantegrate-core-api provision --file <tenant.toml> [--dry-run]".to_string();
    let (file, dry_run) = match args {
        [flag, path] if flag == "--file" => (path, false),
        [flag, path, dry] | [dry, flag, path] if flag == "--file" && dry == "--dry-run" => {
            (path, true)
        }
        _ => return Err(usage()),
    };
    if file.is_empty() {
        return Err(usage());
    }
    Ok(Args {
        file: PathBuf::from(file),
        dry_run,
    })
}

/// The plan of the permission sets, one block per changed set, in the words of the log:
/// `permission set <key> [new] [managed]` followed by `+ grant` / `- grant` lines.
pub fn render_plan(slug: &str, dry_run: bool, plan: &[seed::SetPlan]) -> String {
    let mut out = if dry_run {
        format!("dry-run plan for {slug} (nothing is written):\n")
    } else {
        format!("applied plan for {slug}:\n")
    };
    if plan.is_empty() {
        out.push_str("  no permission set changes\n");
    }
    for set in plan {
        let mut flags = String::new();
        if set.created {
            flags.push_str(" [new]");
        }
        if set.managed {
            flags.push_str(" [managed]");
        }
        if set.managed_changed {
            flags.push_str(if set.managed {
                " [now managed by the repository]"
            } else {
                " [no longer managed]"
            });
        }
        out.push_str(&format!("  permission set {}{flags}\n", set.key));
        for g in &set.added {
            out.push_str(&format!("    + {g}\n"));
        }
        for g in &set.removed {
            out.push_str(&format!("    - {g}\n"));
        }
        for g in &set.skipped {
            out.push_str(&format!(
                "    ! {g} not added: the set already exists (give it in Setup, or `managed`)\n"
            ));
        }
    }
    out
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

/// Dry run: validates the file like [`run`] and prints the plan to stderr; writes nothing and
/// sends nothing (no mailer needed).
pub async fn dry_run(store: &Store, file: &std::path::Path) -> Result<(), String> {
    let fixture = seed::load_tenant_file(file).map_err(|e| e.to_string())?;
    check_addresses(&fixture)?;
    let plan = seed::provision_dry_run(store, &fixture)
        .await
        .map_err(|e| e.to_string())?;
    eprint!("{}", render_plan(&fixture.slug, true, &plan));
    Ok(())
}

fn check_addresses(fixture: &seed::TenantFixture) -> Result<HashMap<String, String>, String> {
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
    Ok(display_names)
}

/// Provisions the tenant of `file` and mails the invitations. Errors before the first database
/// write for an invalid file or an address the mailer cannot deliver to. The applied plan of the
/// permission sets goes to stderr (stdout is only `invited<TAB><email>` lines).
pub async fn run(
    store: &Store,
    file: &std::path::Path,
    delivery: &Delivery,
) -> Result<Report, String> {
    let fixture = seed::load_tenant_file(file).map_err(|e| e.to_string())?;
    let display_names = check_addresses(&fixture)?;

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
    eprint!("{}", render_plan(&fixture.slug, false, &provisioned.plan));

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
        let plain = Args {
            file: PathBuf::from("t.toml"),
            dry_run: false,
        };
        assert_eq!(parse_args(&args(&["--file", "t.toml"])).unwrap(), plain);
        let dry = Args {
            dry_run: true,
            ..plain
        };
        assert_eq!(
            parse_args(&args(&["--file", "t.toml", "--dry-run"])).unwrap(),
            dry
        );
        assert_eq!(
            parse_args(&args(&["--dry-run", "--file", "t.toml"])).unwrap(),
            dry
        );
        for bad in [
            &[][..],
            &["--file"],
            &["t.toml"],
            &["--file", ""],
            &["--file", "a", "b"],
            &["--dry-run"],
            &["--file", "a", "--dry"],
            &["--file", "a", "--dry-run", "x"],
        ] {
            assert!(parse_args(&args(bad)).is_err(), "{bad:?}");
        }
    }
}
