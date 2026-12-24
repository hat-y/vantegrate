//! Permission set and assignment DTOs (`/api/v1/permission-sets`, `/api/v1/users`, T9b2). The wire
//! format is the TS one: `grants` are `resource:action` strings (S21 only changes how they are
//! stored, see [`crate::grants`]) and users are identified by `email` instead of `username` (S12).

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

use crate::groups::present;

/// A permission set as every set route renders it. `createdBy` / `lastModifiedBy` are display
/// names; `description` is `null` when empty.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionSet {
    pub id: String,
    pub key: String,
    pub label: String,
    pub description: Option<String>,
    pub grants: Vec<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    #[serde(rename = "createdBy")]
    pub created_by: Option<String>,
    #[serde(rename = "lastModifiedBy")]
    pub last_modified_by: Option<String>,
    /// People who hold the set directly (active users, non-expired assignment). Only the list
    /// route fills the three counts; the other routes leave them out.
    #[serde(
        default,
        rename = "peopleDirect",
        skip_serializing_if = "Option::is_none"
    )]
    pub people_direct: Option<u32>,
    /// People who get the set through a group they hold (same filters).
    #[serde(
        default,
        rename = "peopleViaGroups",
        skip_serializing_if = "Option::is_none"
    )]
    pub people_via_groups: Option<u32>,
    /// Distinct people holding the set either way.
    #[serde(
        default,
        rename = "peopleTotal",
        skip_serializing_if = "Option::is_none"
    )]
    pub people_total: Option<u32>,
    /// `true` when the tenant file (deploy/tenants/<slug>.toml) declares the set with
    /// `managed = true`: its grants cannot be edited here and it cannot be deleted.
    #[serde(default, rename = "managedByRepo")]
    pub managed_by_repo: bool,
}

/// `POST /api/v1/permission-sets` body (missing text members are caught by validation).
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreatePermissionSetRequest {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub grants: Vec<String>,
}

/// `PUT /api/v1/permission-sets/:key` body: only the members present change. `description: null`
/// clears it; `grants` replaces the whole list.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdatePermissionSetRequest {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default, deserialize_with = "present")]
    pub description: Option<Option<String>>,
    #[serde(default)]
    pub grants: Option<Vec<String>>,
}

/// `POST /api/v1/users/:id/permission-sets/:key` body (optional; no body = no expiration).
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct AssignRequest {
    #[serde(default, rename = "expirationDate")]
    pub expiration_date: Option<String>,
}

/// `PATCH /api/v1/users/:id/permission-sets/:key` body: the member must be present, `null` clears.
#[typeshare]
#[derive(Debug, Clone, Deserialize)]
pub struct ExpirationRequest {
    #[serde(rename = "expirationDate", deserialize_with = "Option::deserialize")]
    pub expiration_date: Option<String>,
}

/// `POST` response.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssignResponse {
    #[serde(rename = "userId")]
    pub user_id: String,
    #[serde(rename = "permissionSetKey")]
    pub permission_set_key: String,
}

/// One row of `GET /api/v1/permission-sets/:key/assignments` (`email` replaces TS `username`).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Assignment {
    #[serde(rename = "userId")]
    pub user_id: String,
    pub email: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    #[serde(rename = "grantedAt")]
    pub granted_at: String,
    #[serde(rename = "expirationDate")]
    pub expiration_date: Option<String>,
}

/// `GET /api/v1/permission-sets/:key/assignments` response.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssignmentsResponse {
    pub assignments: Vec<Assignment>,
}

/// One row of `GET /api/v1/users`; the role is optional (a position in the visibility tree).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssignableUser {
    pub id: String,
    pub email: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    #[serde(rename = "isActive")]
    pub is_active: bool,
    #[serde(rename = "roleKey")]
    pub role_key: Option<String>,
    #[serde(rename = "roleLabel")]
    pub role_label: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    /// Address of the person's photo (`GET`, signed in), `null` without one.
    #[serde(rename = "photoUrl")]
    pub photo_url: Option<String>,
    /// When the person last signed in, `null` when never; a «Ver como» view does not count.
    #[serde(rename = "lastLoginAt")]
    pub last_login_at: Option<String>,
    /// What the person does in the company; `null` when not told.
    #[serde(rename = "jobTitle")]
    pub job_title: Option<String>,
    pub phone: Option<String>,
}

/// `GET /api/v1/users` response.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsersResponse {
    pub users: Vec<AssignableUser>,
}

/// Set keys use the same lowercase slug as role keys (CHECKs of migrations 0005/0006).
pub fn is_valid_set_key(key: &str) -> bool {
    crate::roles::is_valid_role_key(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_tells_an_absent_description_from_a_null_one() {
        let absent: UpdatePermissionSetRequest = serde_json::from_str("{}").unwrap();
        assert_eq!((absent.description, absent.grants), (None, None));
        let null: UpdatePermissionSetRequest =
            serde_json::from_str(r#"{"description":null}"#).unwrap();
        assert_eq!(null.description, Some(None));
        let text: UpdatePermissionSetRequest =
            serde_json::from_str(r#"{"description":"x","grants":[]}"#).unwrap();
        assert_eq!(
            (text.description, text.grants),
            (Some(Some("x".into())), Some(vec![]))
        );
    }

    #[test]
    fn a_patch_needs_the_expiration_member_but_accepts_null() {
        assert!(serde_json::from_str::<ExpirationRequest>("{}").is_err());
        let null: ExpirationRequest = serde_json::from_str(r#"{"expirationDate":null}"#).unwrap();
        assert_eq!(null.expiration_date, None);
        assert!(serde_json::from_str::<ExpirationRequest>(r#"{"expirationDate":5}"#).is_err());
    }
}
