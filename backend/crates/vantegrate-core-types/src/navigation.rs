//! Navigation DTOs (`GET /api/v1/navigation`, T11b, ADR-0001 D39): the apps and tabs the caller may
//! see, ordered, already filtered by grants (fail-closed).

use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NavTabDto {
    pub slug: String,
    pub label: String,
    pub icon: Option<String>,
    #[serde(rename = "componentKey")]
    pub component_key: Option<String>,
    /// The object an object tab lists (its stored api name).
    #[serde(rename = "objectApiName")]
    pub object_api_name: Option<String>,
    pub config: Value,
    #[serde(rename = "sortOrder")]
    pub sort_order: i32,
    /// Salesforce "Default On": shown in the app's bar. `false` = "Default Off": available to add.
    #[serde(rename = "defaultOn")]
    pub default_on: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NavAppDto {
    pub slug: String,
    pub label: String,
    pub icon: Option<String>,
    #[serde(rename = "sortOrder")]
    pub sort_order: i32,
    pub tabs: Vec<NavTabDto>,
}

/// `{ "apps": [...] }`.
#[derive(Debug, Clone, Serialize)]
pub struct NavigationDto {
    pub apps: Vec<NavAppDto>,
}
