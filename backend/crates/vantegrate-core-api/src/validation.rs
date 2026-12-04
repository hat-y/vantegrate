//! Request-body validation shared by the auth handlers. Every failure becomes one
//! `errors[]` entry of a 400 `VALIDATION_ERROR` problem (ADR-0001 D2/D14).

use vantegrate_core_types::FieldError;

use crate::error::ApiError;

/// Longest accepted email address (RFC 5321 path limit).
const MAX_EMAIL_LEN: usize = 254;
/// Shortest accepted password on `register` (TS `min(8)`).
pub const MIN_PASSWORD_LEN: usize = 8;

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

    /// A plausible email address: one `@` with text on both sides, no whitespace or NUL.
    pub fn email(&mut self, value: &str, pointer: &str) -> &mut Self {
        if value.is_empty() {
            self.push(pointer, "email is required".into());
        } else if value.contains('\0') {
            self.push(pointer, "email must not contain NUL characters".into());
        } else if !plausible_email(value) {
            self.push(pointer, "email must be a valid email address".into());
        }
        self
    }

    pub fn min_chars(&mut self, value: &str, min: usize, pointer: &str, name: &str) -> &mut Self {
        if !value.is_empty() && value.chars().count() < min {
            self.push(pointer, format!("{name} must be at least {min} characters"));
        }
        self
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
    fn min_chars_counts_characters_not_bytes_and_leaves_empty_to_required() {
        let mut f = Fields::new();
        f.min_chars("ñññññññ", MIN_PASSWORD_LEN, "/p", "password") // 7 chars, 14 bytes
            .min_chars("ñññññññ8", MIN_PASSWORD_LEN, "/q", "password")
            .min_chars("", MIN_PASSWORD_LEN, "/r", "password");
        assert_eq!(pointers(f), ["/p"]);
    }
}
