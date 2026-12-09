//! Muting permission set DTOs (`/api/v1/muting-permission-sets`, T9c2, ADR-0001 D27). A muting set
//! belongs to exactly one group (S22, S25) and removes `mutes` from what that group contributes
//! to its members. The group is named by key (`permissionSetGroupKey`; TS took the key under the
//! name `permissionSetGroupId`); responses also carry the group's id under that TS name.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// A muting set as every muting route renders it; `description` is `null` when empty.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MutingSet {
    pub id: String,
    pub key: String,
    pub label: String,
    pub description: Option<String>,
    #[serde(rename = "permissionSetGroupId")]
    pub permission_set_group_id: String,
    #[serde(rename = "permissionSetGroupKey")]
    pub permission_set_group_key: String,
    /// `resource:action` strings, sorted, one per action.
    pub mutes: Vec<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

/// `POST /api/v1/muting-permission-sets` body.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateMutingSetRequest {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default, rename = "permissionSetGroupKey")]
    pub permission_set_group_key: String,
    #[serde(default)]
    pub mutes: Vec<String>,
}

/// `PUT /api/v1/muting-permission-sets/:key` body: only the members present change.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateMutingSetRequest {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default, deserialize_with = "crate::groups::present")]
    pub description: Option<Option<String>>,
    #[serde(default)]
    pub mutes: Option<Vec<String>>,
}
