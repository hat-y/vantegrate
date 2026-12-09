//! Record sharing DTOs (`/api/v1/objects/:apiName/records/:id/shares` and `.../sharing-rules`,
//! T9d, ADR-0001 D30). Requests are parsed strictly by the API; these are the responses.

use serde::Serialize;
use serde_json::Value;
use typeshare::typeshare;

/// The user a share is granted to (`username` is the email, S12).
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ShareUser {
    pub username: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
}

/// One manual share of a record; `accessLevel` is `read` or `edit`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ShareDto {
    pub id: String,
    #[serde(rename = "recordId")]
    pub record_id: String,
    #[serde(rename = "userId")]
    pub user_id: String,
    #[serde(rename = "accessLevel")]
    pub access_level: String,
    #[serde(rename = "sharedBy")]
    pub shared_by: Option<String>,
    #[serde(rename = "sharedAt")]
    pub shared_at: String,
    pub user: ShareUser,
}

/// `{ "share": ... }` (POST).
#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct ShareResponse {
    pub share: ShareDto,
}

/// `{ "shares": [...] }` (GET).
#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct ShareList {
    pub shares: Vec<ShareDto>,
}

/// A sharing rule. `sharedWithType` is `user`, `role` (that role only) or `role_and_subordinates`;
/// `sharedWithId` is a user id for `user` and a role KEY for the role types (roles have no public
/// id, D23). `criteria` is `[{field, op: "eq", value}]`, all must match.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SharingRuleDto {
    pub id: String,
    #[serde(rename = "objectApiName")]
    pub object_api_name: String,
    pub name: String,
    pub criteria: Value,
    #[serde(rename = "sharedWithType")]
    pub shared_with_type: String,
    #[serde(rename = "sharedWithId")]
    pub shared_with_id: String,
    #[serde(rename = "accessLevel")]
    pub access_level: String,
    pub active: bool,
    #[serde(rename = "createdBy")]
    pub created_by: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

/// `{ "rule": ... }` (POST, GET one, PUT).
#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct RuleResponse {
    pub rule: SharingRuleDto,
}

/// `{ "rules": [...] }` (GET), oldest first.
#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct RuleList {
    pub rules: Vec<SharingRuleDto>,
}
