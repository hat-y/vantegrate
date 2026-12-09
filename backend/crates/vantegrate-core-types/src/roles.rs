//! Role DTOs (`/api/v1/roles`). A role is a node of the per-tenant visibility hierarchy and
//! grants nothing (ADR-0002); `displayName` is the TS name of the label.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// A role as every roles route renders it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Role {
    pub key: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    #[serde(rename = "parentKey")]
    pub parent_key: Option<String>,
}

/// One node of `GET /api/v1/roles/tree`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoleNode {
    pub role: Role,
    pub children: Vec<RoleNode>,
}

/// `GET /api/v1/roles/tree` response: the roots, children sorted by key.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoleTreeResponse {
    pub tree: Vec<RoleNode>,
}

/// `PUT /api/v1/roles/:key/parent` body. `parentKey` must be present; `null` makes a root (like
/// the TS Zod `z.string().nullable()`).
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
pub struct SetParentRequest {
    #[serde(rename = "parentKey", deserialize_with = "Option::deserialize")]
    pub parent_key: Option<String>,
}

/// `PUT /api/v1/roles/:key/parent` response (same shape as TS).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetParentResponse {
    pub key: String,
    #[serde(rename = "parentKey")]
    pub parent_key: Option<String>,
}

/// `POST /api/v1/roles` body.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateRoleRequest {
    #[serde(default)]
    pub key: String,
    #[serde(default, rename = "displayName")]
    pub display_name: String,
    #[serde(default, rename = "parentKey")]
    pub parent_key: Option<String>,
}

/// `PATCH /api/v1/roles/:key` body.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct RenameRoleRequest {
    #[serde(default, rename = "displayName")]
    pub display_name: String,
}

/// Keys are lowercase slugs (mirrors the key CHECK of migration 0005).
pub fn is_valid_role_key(key: &str) -> bool {
    let b = key.as_bytes();
    (1..=63).contains(&b.len())
        && b[0].is_ascii_lowercase()
        && b[1..]
            .iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'_' | b'-'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn role_keys_are_lowercase_slugs_of_one_to_sixty_three_chars() {
        for ok in ["a", "sales_agent", "x-1", &"a".repeat(63)] {
            assert!(is_valid_role_key(ok), "{ok}");
        }
        for bad in ["", "Admin", "1a", "_a", "a b", "a.b", "é", &"a".repeat(64)] {
            assert!(!is_valid_role_key(bad), "{bad}");
        }
    }

    #[test]
    fn set_parent_requires_the_member_but_accepts_null() {
        let null: SetParentRequest = serde_json::from_str(r#"{"parentKey":null}"#).unwrap();
        assert_eq!(null.parent_key, None);
        let some: SetParentRequest = serde_json::from_str(r#"{"parentKey":"x"}"#).unwrap();
        assert_eq!(some.parent_key.as_deref(), Some("x"));
        assert!(serde_json::from_str::<SetParentRequest>("{}").is_err());
        assert!(serde_json::from_str::<SetParentRequest>(r#"{"parentKey":5}"#).is_err());
    }
}
