//! The ONE canonical form of an email address (ADR-0001 D6/D18).
//!
//! Login, register, the per-account rate-limit key, the stored value and the store lookup all use
//! [`canonical_email`]; the database only compares the stored value for equality (and a CHECK
//! constraint pins it to this form). Postgres `lower()` and Rust `to_lowercase` disagree on
//! non-ASCII input (`U+0130`, `U+212A`), so non-ASCII is not folded: it is rejected.

/// Trims surrounding whitespace and lowercases ASCII. `None` when the result is empty or holds
/// anything but printable ASCII (`0x20..=0x7E`).
pub fn canonical_email(raw: &str) -> Option<String> {
    let t = raw.trim();
    if t.is_empty() || !t.bytes().all(|b| (0x20..=0x7e).contains(&b)) {
        return None;
    }
    Some(t.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::canonical_email;

    #[test]
    fn trims_and_lowercases_ascii() {
        assert_eq!(
            canonical_email("  Admin@Example.TEST ").as_deref(),
            Some("admin@example.test")
        );
        assert_eq!(
            canonical_email("a+Tag@x.test").as_deref(),
            Some("a+tag@x.test")
        );
    }

    #[test]
    fn rejects_empty_non_ascii_and_control_characters() {
        for bad in [
            "",
            "   ",
            "adm\u{0130}n@example.test",
            "admin\u{212A}@example.test",
            "admin@exämple.test",
            "a\0@x.test",
            "a\t@x.test\tb",
            "a\u{7f}@x.test",
        ] {
            assert_eq!(canonical_email(bad), None, "{bad:?}");
        }
    }
}
