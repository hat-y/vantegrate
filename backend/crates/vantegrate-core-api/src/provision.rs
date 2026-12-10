//! `provision --file <tenant.toml>`: production tenant provisioning (T15, L187). Reads one tenant
//! file (the fixture schema without `dev_fixture`), runs the shared seed code path as the migrator
//! role in ONE transaction and gives every user it creates a random one-time password.

use std::path::PathBuf;

use vantegrate_core_auth::{hash_password, new_refresh_token};
use vantegrate_core_store::{Store, StoreError, seed};

/// Characters of a one-time password: 32 base64url characters = 192 random bits.
const PASSWORD_LEN: usize = 32;

/// Parses the arguments after `provision`: exactly `--file <path>`.
pub fn parse_args(args: &[String]) -> Result<PathBuf, String> {
    match args {
        [flag, path] if flag == "--file" && !path.is_empty() => Ok(PathBuf::from(path)),
        _ => Err("usage: vantegrate-core-api provision --file <tenant.toml>".into()),
    }
}

/// A fresh one-time password from the OS random source (the refresh-token generator).
fn one_time_password() -> String {
    new_refresh_token().chars().take(PASSWORD_LEN).collect()
}

/// Provisions the tenant of `file`; returns `(email, one-time password)` for every user created by
/// this run (none on a re-run). The passwords exist only in the returned value: nothing is stored
/// but their hashes, and nothing is returned when the transaction fails.
pub async fn run(store: &Store, file: &std::path::Path) -> Result<Vec<(String, String)>, String> {
    let fixture = seed::load_tenant_file(file).map_err(|e| e.to_string())?;
    let mut generated: Vec<(String, String)> = Vec::new();
    let created = seed::provision(store, &fixture, &mut |email| {
        let password = one_time_password();
        let hash = hash_password(&password).map_err(|e| StoreError::PasswordHash(e.to_string()))?;
        generated.push((email.to_string(), password));
        Ok(hash)
    })
    .await
    .map_err(|e| e.to_string())?;
    // A user inserted by a concurrent run keeps that run's password: drop ours.
    generated.retain(|(email, _)| created.contains(email));
    Ok(generated)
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

    #[test]
    fn one_time_passwords_are_long_and_different() {
        let (a, b) = (one_time_password(), one_time_password());
        assert_eq!(a.len(), PASSWORD_LEN);
        assert_ne!(a, b);
    }
}
