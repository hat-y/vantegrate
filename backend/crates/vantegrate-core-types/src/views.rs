//! Saved list view DTOs (`/api/v1/objects/:apiName/views`, T10d2, ADR-0001 D33). Requests are
//! parsed strictly by the API; these are the responses. `filters` is always the tree form
//! `{"logic": "and"|"or", "clauses": [...]}` and only names fields the caller may read.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use typeshare::typeshare;

#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ViewDto {
    pub id: String,
    #[serde(rename = "userId")]
    pub user_id: String,
    #[serde(rename = "objectApiName")]
    pub object_api_name: String,
    pub columns: Value,
    pub filters: Value,
    pub sort: Value,
    pub density: String,
    #[serde(rename = "pageSize")]
    pub page_size: i32,
    #[serde(rename = "isDefault")]
    pub is_default: bool,
    /// A person saved it. A view without this was written by the screen on its own: only its
    /// columns count.
    #[serde(rename = "savedByPerson")]
    pub saved_by_person: bool,
    /// Changes on every write; the `ETag` is this number in quotes and `If-Match` takes it.
    pub version: i32,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    /// The fields of the stored conditions that `filters` leaves out (the field is gone, cannot
    /// be read or no longer takes the operator); absent when the view applies whole.
    #[serde(rename = "droppedFilters", skip_serializing_if = "Option::is_none")]
    pub dropped_filters: Option<Vec<String>>,
}

/// `{ "items": [...] }` (GET).
#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct ViewList {
    pub items: Vec<ViewDto>,
}

/// Body of `POST` and `PATCH /api/v1/objects/:apiName/views`. The API parses it by hand and
/// strictly (unknown members are 400); every member is optional on the wire (POST fills defaults,
/// PATCH needs at least one). Member names are snake_case, unlike the response. `columns` is a
/// list of field names, `sort` a list of `{field, direction}`, `filters` the tree form of
/// [`ViewDto`]; `density` is `comfortable` or `compact`; `page_size` 10-100.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ViewWriteRequest {
    pub columns: Option<Value>,
    pub filters: Option<Value>,
    pub sort: Option<Value>,
    pub density: Option<String>,
    pub page_size: Option<i32>,
    pub is_default: Option<bool>,
    /// `true` when a person asked for this write; a view they saved only takes such writes.
    pub saved_by_person: Option<bool>,
}
