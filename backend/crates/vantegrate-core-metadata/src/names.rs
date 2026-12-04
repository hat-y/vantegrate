//! API-name rules (TS `resolveStoredApiName` / `resolveStoredFieldApiName`, `custom-objects.service`).
//!
//! A custom object is stored as `<Base>__c`; a system object (S27) and the fields of a system
//! object use the bare name. A custom object's fields are stored as `<Base>__c` too. Every rule
//! fails with a stable code and a message, so the API can answer 400 before touching the database
//! (the TS service relied on DB CHECKs for some of them and answered 500).

use vantegrate_core_types::grants::{ResourceType, is_valid_resource_key};

/// Longest base name of a custom object (stored length <= 80 with the `__c` suffix).
pub const MAX_OBJECT_BASE_LEN: usize = 77;
/// Longest stored field api name (the DB CHECK).
pub const MAX_FIELD_API_NAME_LEN: usize = 40;
/// The suffix every custom object and every field of a custom object carries.
pub const CUSTOM_SUFFIX: &str = "__c";
/// First segments of a capability key that can never name an object (`core-types::grants`).
const RESERVED_RESOURCES: [&str; 4] = ["tab", "app", "tool", "setup"];

/// An api-name rule that failed: the TS error `code` and a human message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NameError {
    pub code: &'static str,
    pub message: String,
}

fn err(code: &'static str, message: impl Into<String>) -> NameError {
    NameError {
        code,
        message: message.into(),
    }
}

/// `^[A-Za-z][A-Za-z0-9_]*$`
pub fn is_identifier(s: &str) -> bool {
    let mut chars = s.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// The stored api name of a custom object created from the caller's `raw` input (trimmed).
/// The caller never types the suffix: `CUSTOM_REQUIRED_SUFFIX` when it does.
pub fn custom_object_api_name(raw: &str) -> Result<String, NameError> {
    let base = raw.trim();
    if base.ends_with(CUSTOM_SUFFIX) {
        return Err(err(
            "CUSTOM_REQUIRED_SUFFIX",
            "apiName must not include the __c suffix; the service adds it automatically",
        ));
    }
    if !is_identifier(base) {
        return Err(err(
            "VALIDATION_ERROR",
            "apiName must start with a letter and contain only letters, digits, and underscores",
        ));
    }
    if base.len() > MAX_OBJECT_BASE_LEN {
        return Err(err(
            "VALIDATION_ERROR",
            format!(
                "apiName base must not exceed {MAX_OBJECT_BASE_LEN} characters (total stored length <= 80)"
            ),
        ));
    }
    Ok(format!("{base}{CUSTOM_SUFFIX}"))
}

/// The capability resource of a custom object: its lowercase base name (TS fallback `project` for
/// `Project__c`), valid as an `object` resource key and not one of the reserved first segments.
pub fn custom_permission_resource(stored_api_name: &str) -> Result<String, NameError> {
    let base = stored_api_name
        .strip_suffix(CUSTOM_SUFFIX)
        .unwrap_or(stored_api_name)
        .to_ascii_lowercase();
    if RESERVED_RESOURCES.contains(&base.as_str()) {
        return Err(err(
            "INVALID_API_NAME",
            format!("apiName \"{base}\" is reserved and cannot name an object"),
        ));
    }
    if !is_valid_resource_key(ResourceType::Object, &base) {
        return Err(err(
            "INVALID_API_NAME",
            format!("apiName produces invalid resource key \"{base}\""),
        ));
    }
    Ok(base)
}

/// The stored api name of a new field of an object (`parent_is_system`: S27 object).
/// The `Name` field is auto-injected and cannot be declared (`BUILTIN_FIELD_NOT_DECLARABLE`).
pub fn field_api_name(raw: &str, parent_is_system: bool) -> Result<String, NameError> {
    let name = raw.trim();
    if name == "Name" || name == "Name__c" {
        return Err(err(
            "BUILTIN_FIELD_NOT_DECLARABLE",
            if name == "Name__c" || parent_is_system {
                "The Name field is auto-injected and cannot be declared"
            } else {
                "The Name__c field is auto-injected and cannot be declared"
            },
        ));
    }
    if name.ends_with(CUSTOM_SUFFIX) {
        return Err(if parent_is_system {
            err(
                "VALIDATION_ERROR",
                "Field apiName must not include __c suffix on a built-in object",
            )
        } else {
            err(
                "CUSTOM_REQUIRED_SUFFIX",
                "apiName must not include the __c suffix; the service adds it automatically",
            )
        });
    }
    let stored = if parent_is_system {
        name.to_string()
    } else {
        format!("{name}{CUSTOM_SUFFIX}")
    };
    if !is_identifier(name) {
        return Err(err(
            "VALIDATION_ERROR",
            "apiName must start with a letter and contain only letters, digits, and underscores",
        ));
    }
    if stored.len() > MAX_FIELD_API_NAME_LEN {
        return Err(err(
            "VALIDATION_ERROR",
            format!("apiName must not exceed {MAX_FIELD_API_NAME_LEN} characters once stored"),
        ));
    }
    Ok(stored)
}

/// Is this stored field name one of the two auto-injected, immutable `Name` fields?
pub fn is_builtin_field(stored_api_name: &str) -> bool {
    stored_api_name == "Name" || stored_api_name == "Name__c"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code<T: std::fmt::Debug>(r: Result<T, NameError>) -> &'static str {
        r.expect_err("must fail").code
    }

    #[test]
    fn a_custom_object_gets_the_suffix_and_never_accepts_it_typed() {
        assert_eq!(custom_object_api_name(" Project ").unwrap(), "Project__c");
        assert_eq!(
            code(custom_object_api_name("Project__c")),
            "CUSTOM_REQUIRED_SUFFIX"
        );
        for bad in ["", "1abc", "a-b", "a b", "ñandú", "a\0b", "_x"] {
            assert_eq!(
                code(custom_object_api_name(bad)),
                "VALIDATION_ERROR",
                "{bad:?}"
            );
        }
        assert!(custom_object_api_name(&"a".repeat(77)).is_ok());
        assert_eq!(
            code(custom_object_api_name(&"a".repeat(78))),
            "VALIDATION_ERROR"
        );
    }

    #[test]
    fn the_capability_resource_is_the_lowercase_base_and_never_reserved() {
        assert_eq!(
            custom_permission_resource("My_Project__c").unwrap(),
            "my_project"
        );
        for reserved in ["Tab__c", "APP__c", "tool__c", "Setup__c"] {
            assert_eq!(
                code(custom_permission_resource(reserved)),
                "INVALID_API_NAME"
            );
        }
    }

    #[test]
    fn field_names_follow_the_parent_kind() {
        assert_eq!(field_api_name("Email", false).unwrap(), "Email__c");
        assert_eq!(field_api_name("email", true).unwrap(), "email");
        assert_eq!(
            code(field_api_name("Email__c", false)),
            "CUSTOM_REQUIRED_SUFFIX"
        );
        assert_eq!(code(field_api_name("Email__c", true)), "VALIDATION_ERROR");
        for parent in [true, false] {
            for name in ["Name", "Name__c", " Name "] {
                assert_eq!(
                    code(field_api_name(name, parent)),
                    "BUILTIN_FIELD_NOT_DECLARABLE"
                );
            }
        }
        for bad in ["", "9x", "a b", "a-b", "x\0"] {
            assert_eq!(
                code(field_api_name(bad, false)),
                "VALIDATION_ERROR",
                "{bad:?}"
            );
        }
        // 37 + "__c" = 40 fits, 38 does not; a system parent stores the bare name.
        assert!(field_api_name(&"a".repeat(37), false).is_ok());
        assert!(field_api_name(&"a".repeat(38), false).is_err());
        assert!(field_api_name(&"a".repeat(40), true).is_ok());
        assert!(field_api_name(&"a".repeat(41), true).is_err());
    }
}
