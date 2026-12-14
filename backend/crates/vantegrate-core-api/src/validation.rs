//! Request-body validation shared by the auth handlers. Every failure becomes one
//! `errors[]` entry of a 400 `VALIDATION_ERROR` problem (ADR-0001 D2/D14).

use vantegrate_core_types::FieldError;

use crate::error::ApiError;

/// Longest accepted email address, in bytes (RFC 5321 path limit). ADR-0001 D18.
pub const MAX_EMAIL_LEN: usize = 254;
/// Longest accepted password, in bytes (bounds argon2 work and memory). ADR-0001 D18.
pub const MAX_PASSWORD_LEN: usize = 1024;
/// Longest accepted display name, in characters. ADR-0001 D18.
pub const MAX_DISPLAY_NAME_CHARS: usize = 200;
/// Shortest accepted NEW password (`POST /auth/password` and the link redeem), in characters; the
/// strength rule («Media» or better) sits on top of it (user-onboarding S6).
pub const MIN_NEW_PASSWORD_LEN: usize = vantegrate_core_auth::password_strength::MIN_LENGTH;
/// Shortest accepted password on `register` (TS `min(8)`).
pub const MIN_PASSWORD_LEN: usize = 8;

/// The strength half of the new-password rule: level «Media» or better, judged against the
/// person's email name and the client's slug. Call it after the length checks of [`Fields`] so a
/// too-short password stays a `VALIDATION_ERROR`; a failure is a 400 `PASSWORD_TOO_WEAK`.
pub fn require_strong_password(password: &str, email: &str, tenant: &str) -> Result<(), ApiError> {
    let ctx = vantegrate_core_auth::PasswordContext { email, tenant };
    let strength = vantegrate_core_auth::estimate_password_strength(password, &ctx);
    if strength.is_acceptable() {
        Ok(())
    } else {
        Err(ApiError::password_too_weak(&strength))
    }
}

/// Collects the problems of one request body.
#[derive(Debug, Default)]
pub struct Fields {
    errors: Vec<FieldError>,
}

impl Fields {
    pub fn new() -> Self {
        Self::default()
    }

    fn push(&mut self, pointer: &str, detail: String) {
        self.errors.push(FieldError {
            pointer: pointer.to_string(),
            detail,
        });
    }

    /// Records a custom rule violation at `pointer`.
    pub fn reject(&mut self, pointer: &str, detail: impl Into<String>) -> &mut Self {
        self.push(pointer, detail.into());
        self
    }

    /// Non-empty text without NUL (Postgres text cannot hold `\0`: it must be a 400, not a 500).
    pub fn required(&mut self, value: &str, pointer: &str, name: &str) -> &mut Self {
        if value.is_empty() {
            self.push(pointer, format!("{name} is required"));
        } else {
            self.no_nul(value, pointer, name);
        }
        self
    }

    /// Like [`Self::required`] but whitespace-only text counts as empty.
    pub fn required_text(&mut self, value: &str, pointer: &str, name: &str) -> &mut Self {
        if value.trim().is_empty() {
            self.push(pointer, format!("{name} is required"));
        } else {
            self.no_nul(value, pointer, name);
        }
        self
    }

    fn no_nul(&mut self, value: &str, pointer: &str, name: &str) {
        if value.contains('\0') {
            self.push(pointer, format!("{name} must not contain NUL characters"));
        }
    }

    /// The email must have a canonical form (printable ASCII, ADR-0001 D6/D18). Non-ASCII is
    /// rejected, never case-folded, so Rust and Postgres cannot disagree about identity.
    pub fn canonical_email(&mut self, value: &str, pointer: &str) -> &mut Self {
        if !value.is_empty()
            && !value.contains('\0')
            && vantegrate_core_types::canonical_email(value).is_none()
        {
            self.push(
                pointer,
                "email must contain only printable ASCII characters".into(),
            );
        }
        self
    }

    /// A plausible email address: one `@` with text on both sides, no whitespace or NUL.
    pub fn email(&mut self, value: &str, pointer: &str) -> &mut Self {
        if value.is_empty() {
            self.push(pointer, "email is required".into());
        } else if value.contains('\0') {
            self.push(pointer, "email must not contain NUL characters".into());
        } else if !plausible_email(value) {
            self.push(pointer, "email must be a valid email address".into());
        } else {
            self.canonical_email(value, pointer);
        }
        self
    }

    pub fn min_chars(&mut self, value: &str, min: usize, pointer: &str, name: &str) -> &mut Self {
        if !value.is_empty() && value.chars().count() < min {
            self.push(pointer, format!("{name} must be at least {min} characters"));
        }
        self
    }

    /// At most `max` bytes.
    pub fn max_bytes(&mut self, value: &str, max: usize, pointer: &str, name: &str) -> &mut Self {
        if value.len() > max {
            self.push(pointer, format!("{name} must be at most {max} bytes"));
        }
        self
    }

    /// At most `max` characters.
    pub fn max_chars(&mut self, value: &str, max: usize, pointer: &str, name: &str) -> &mut Self {
        if value.chars().count() > max {
            self.push(pointer, format!("{name} must be at most {max} characters"));
        }
        self
    }

    /// A rule the other helpers do not cover: records `detail` at `pointer` when `ok` is false.
    pub fn check(&mut self, ok: bool, pointer: &str, detail: &str) -> &mut Self {
        if !ok {
            self.push(pointer, detail.to_string());
        }
        self
    }

    /// No problem recorded yet.
    pub fn is_empty(&self) -> bool {
        self.errors.is_empty()
    }

    pub fn finish(self) -> Result<(), ApiError> {
        if self.errors.is_empty() {
            Ok(())
        } else {
            Err(ApiError::validation(self.errors))
        }
    }
}

fn plausible_email(value: &str) -> bool {
    if value.len() > MAX_EMAIL_LEN || value.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    match value.split_once('@') {
        Some((local, domain)) => !local.is_empty() && !domain.is_empty() && !domain.contains('@'),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pointers(f: Fields) -> Vec<String> {
        match f.finish() {
            Ok(()) => Vec::new(),
            Err(e) => e.errors.into_iter().map(|x| x.pointer).collect(),
        }
    }

    #[test]
    fn required_rejects_empty_and_nul_but_keeps_spaces_in_passwords() {
        let mut f = Fields::new();
        f.required("", "/a", "a")
            .required("x\0y", "/b", "b")
            .required("  ", "/c", "c")
            .required_text("  ", "/d", "d")
            .required_text("ok", "/e", "e");
        assert_eq!(pointers(f), ["/a", "/b", "/d"]);
    }

    #[test]
    fn email_needs_one_at_with_text_on_both_sides() {
        for ok in ["a@x.test", "A.B+tag@sub.example.com"] {
            assert!(
                pointers({
                    let mut f = Fields::new();
                    f.email(ok, "/email");
                    f
                })
                .is_empty(),
                "{ok}"
            );
        }
        for bad in [
            "",
            "plain",
            "@x.test",
            "a@",
            "a@@x.test",
            "a b@x.test",
            "a\0@x.test",
            "adm\u{0130}n@x.test",
            "a@exämple.test",
            &format!("{}@x.test", "a".repeat(250)),
        ] {
            assert_eq!(
                pointers({
                    let mut f = Fields::new();
                    f.email(bad, "/email");
                    f
                }),
                ["/email"],
                "{bad:?}"
            );
        }
    }

    #[test]
    fn max_bytes_and_max_chars_enforce_their_unit() {
        let mut f = Fields::new();
        f.max_bytes(&"a".repeat(1024), MAX_PASSWORD_LEN, "/a", "a")
            .max_bytes(&"a".repeat(1025), MAX_PASSWORD_LEN, "/b", "b")
            .max_bytes(&"ñ".repeat(513), MAX_PASSWORD_LEN, "/c", "c") // 1026 bytes
            .max_chars(&"ñ".repeat(200), MAX_DISPLAY_NAME_CHARS, "/d", "d")
            .max_chars(&"ñ".repeat(201), MAX_DISPLAY_NAME_CHARS, "/e", "e");
        assert_eq!(pointers(f), ["/b", "/c", "/e"]);
    }

    #[test]
    fn min_chars_counts_characters_not_bytes_and_leaves_empty_to_required() {
        let mut f = Fields::new();
        f.min_chars("ñññññññ", MIN_PASSWORD_LEN, "/p", "password") // 7 chars, 14 bytes
            .min_chars("ñññññññ8", MIN_PASSWORD_LEN, "/q", "password")
            .min_chars("", MIN_PASSWORD_LEN, "/r", "password");
        assert_eq!(pointers(f), ["/p"]);
    }
}
