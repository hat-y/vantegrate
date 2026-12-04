//! Password hashing: argon2id with library defaults, stored as PHC strings.

use std::sync::OnceLock;

use argon2::password_hash::{PasswordHasher, SaltString, rand_core::OsRng};
use argon2::{Argon2, PasswordHash, PasswordVerifier};

#[derive(Debug, thiserror::Error)]
#[error("password hashing failed: {0}")]
pub struct HashError(String);

/// Hashes a password with argon2id (library defaults) into a PHC string.
pub fn hash_password(password: &str) -> Result<String, HashError> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| HashError(e.to_string()))
}

/// `true` only when `password` matches the PHC `hash`; a malformed hash is `false`.
pub fn verify_password(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash)
        .map(|parsed| {
            Argon2::default()
                .verify_password(password.as_bytes(), &parsed)
                .is_ok()
        })
        .unwrap_or(false)
}

/// Spends the same work as a real verification and always returns `false`. Login calls it when
/// the email is unknown, so response time does not reveal whether an account exists.
pub fn verify_dummy_password(password: &str) -> bool {
    static DUMMY: OnceLock<String> = OnceLock::new();
    let hash = DUMMY.get_or_init(|| {
        hash_password("dummy-password-never-matches").expect("argon2 hashing with defaults")
    });
    let _ = verify_password(password, hash);
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_is_argon2id_phc_and_verifies_only_the_right_password() {
        let h = hash_password("Contract-Pass-1!").unwrap();
        assert!(h.starts_with("$argon2id$"), "{h}");
        assert!(verify_password("Contract-Pass-1!", &h));
        assert!(!verify_password("wrong", &h));
        assert!(!verify_password("x", "not-a-phc-string"));
    }

    #[test]
    fn dummy_verification_never_succeeds_even_for_the_dummy_secret() {
        assert!(!verify_dummy_password("anything"));
        assert!(!verify_dummy_password("dummy-password-never-matches"));
    }
}
