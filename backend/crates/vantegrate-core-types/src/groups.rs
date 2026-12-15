//! Permission set group DTOs (`/api/v1/permission-set-groups`, T9c1). Wire format is the TS one
//! (ADR-0001 D26): users are identified by `email`; a group also names its muting set by key
//! (`mutingSetKey`, read-only here, `null` without one; muting sets are managed in T9c2).

use serde::{Deserialize, Deserializer, Serialize};
use typeshare::typeshare;

/// A set that is a component of a group.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Component {
    pub id: String,
    pub key: String,
    pub label: String,
}

/// A group as every group route renders it; `description` is `null` when empty.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Group {
    pub id: String,
    pub key: String,
    pub label: String,
    pub description: Option<String>,
    #[serde(rename = "componentSets")]
    pub component_sets: Vec<Component>,
    #[serde(rename = "mutingSetKey")]
    pub muting_set_key: Option<String>,
    /// Slug of the app the members of this group land on; `null` = none. A user in several
    /// groups lands on the default app of the first group (by label, case-insensitive, then key)
    /// whose app the user can see; see `MeResponse.defaultAppSlug`.
    #[serde(rename = "defaultAppSlug")]
    pub default_app_slug: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    #[serde(rename = "createdBy")]
    pub created_by: Option<String>,
    #[serde(rename = "lastModifiedBy")]
    pub last_modified_by: Option<String>,
    /// People assigned to the group (active users, non-expired assignment). Only the list route
    /// fills it; the other routes leave it out.
    #[serde(
        default,
        rename = "peopleAssigned",
        skip_serializing_if = "Option::is_none"
    )]
    pub people_assigned: Option<u32>,
}

/// `GET /api/v1/permission-set-groups` response.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupsResponse {
    pub groups: Vec<Group>,
}

/// `POST /api/v1/permission-set-groups` body.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateGroupRequest {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default, rename = "initialSets")]
    pub initial_sets: Vec<String>,
    /// Slug of an app of the tenant, or absent/`null` for none.
    #[serde(default, rename = "defaultAppSlug")]
    pub default_app_slug: Option<String>,
}

/// `PUT /api/v1/permission-set-groups/:key` body: only the members present change.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateGroupRequest {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default, deserialize_with = "present")]
    pub description: Option<Option<String>>,
    /// Absent = unchanged, `null` = clear, a slug = set (must be an app of the tenant).
    #[serde(default, rename = "defaultAppSlug", deserialize_with = "present")]
    pub default_app_slug: Option<Option<String>>,
}

/// Tells "absent" (`None`) from "null" (`Some(None)`).
pub(crate) fn present<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

/// `POST/DELETE /api/v1/permission-set-groups/:key/components` body.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ComponentRequest {
    #[serde(default, rename = "setKey")]
    pub set_key: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_update_tells_an_absent_description_from_a_null_one() {
        let absent: UpdateGroupRequest = serde_json::from_str(r#"{"label":"x"}"#).unwrap();
        assert_eq!(absent.description, None);
        let null: UpdateGroupRequest = serde_json::from_str(r#"{"description":null}"#).unwrap();
        assert_eq!(null.description, Some(None));
    }

    #[test]
    fn an_update_tells_an_absent_default_app_from_a_null_one() {
        let absent: UpdateGroupRequest = serde_json::from_str(r#"{"label":"x"}"#).unwrap();
        assert_eq!(absent.default_app_slug, None);
        let null: UpdateGroupRequest = serde_json::from_str(r#"{"defaultAppSlug":null}"#).unwrap();
        assert_eq!(null.default_app_slug, Some(None));
        let set: UpdateGroupRequest =
            serde_json::from_str(r#"{"defaultAppSlug":"sellium"}"#).unwrap();
        assert_eq!(set.default_app_slug, Some(Some("sellium".to_string())));
    }
}
