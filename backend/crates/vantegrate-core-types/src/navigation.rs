//! Navigation DTOs (`GET /api/v1/navigation`, T11b, ADR-0001 D39): the apps and tabs the caller may
//! see, ordered, already filtered by grants (fail-closed).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use typeshare::typeshare;

#[typeshare]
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

#[typeshare]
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
#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct NavigationDto {
    pub apps: Vec<NavAppDto>,
}

// ---- Admin (T34, T11c, ADR-0001 D40): `/api/v1/admin/navigation` --------------------------------

/// A tab as the admin sees it: active or not, with its state and timestamps.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AdminTabDto {
    pub slug: String,
    pub label: String,
    pub icon: Option<String>,
    #[serde(rename = "componentKey")]
    pub component_key: Option<String>,
    /// The object an object tab lists; `null` for a component-only tab.
    #[serde(rename = "objectApiName")]
    pub object_api_name: Option<String>,
    /// `false` when the tab's object is disabled (the tab then stays out of the navigation);
    /// `null` without an object.
    #[serde(rename = "objectActive")]
    pub object_active: Option<bool>,
    /// The module the tab belongs to (`null` = core).
    #[serde(rename = "moduleKey")]
    pub module_key: Option<String>,
    /// `false` when the tenant lacks the tab's module or its app's: the tab is listed here but
    /// invisible in the navigation (T35).
    pub licensed: bool,
    pub config: Value,
    #[serde(rename = "sortOrder")]
    pub sort_order: i32,
    #[serde(rename = "isActive")]
    pub is_active: bool,
    #[serde(rename = "isSystem")]
    pub is_system: bool,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

/// An app with all its tabs, as the admin sees it.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AdminAppDto {
    pub slug: String,
    pub label: String,
    pub icon: Option<String>,
    /// The module the app belongs to (`null` = core).
    #[serde(rename = "moduleKey")]
    pub module_key: Option<String>,
    /// `false` when the tenant lacks the app's module (invisible in the navigation, T35).
    pub licensed: bool,
    #[serde(rename = "sortOrder")]
    pub sort_order: i32,
    #[serde(rename = "isActive")]
    pub is_active: bool,
    #[serde(rename = "isSystem")]
    pub is_system: bool,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    pub tabs: Vec<AdminTabDto>,
}

/// A product Vantegrate offers that has no app here: shown in «Apps de la empresa», never in the
/// navigation, permission sets or app routes, and not editable.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OfferedProductDto {
    pub slug: String,
    pub label: String,
    pub description: String,
    /// `false` when the company has not contracted it.
    pub licensed: bool,
}

/// `{ "apps": [...], "products": [...] }` (list and app reorder).
#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct AdminNavigationDto {
    pub apps: Vec<AdminAppDto>,
    pub products: Vec<OfferedProductDto>,
}

/// `POST /apps` body. The slug is the permanent identity (immutable, `^[a-z][a-z0-9-]{0,39}$`).
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateAppRequest {
    #[serde(default)]
    pub slug: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub icon: Option<String>,
    /// A module the tenant is licensed for (422 `MODULE_NOT_LICENSED` otherwise).
    #[serde(default, rename = "moduleKey")]
    pub module_key: Option<String>,
}

/// `POST /apps/{slug}/tabs` body: a component tab (`componentKey`), an object tab
/// (`objectApiName`) or both.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateTabRequest {
    #[serde(default)]
    pub slug: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default, rename = "componentKey")]
    pub component_key: Option<String>,
    #[serde(default, rename = "objectApiName")]
    pub object_api_name: Option<String>,
    #[serde(default)]
    pub config: Option<Value>,
    /// A module the tenant is licensed for (422 `MODULE_NOT_LICENSED` otherwise).
    #[serde(default, rename = "moduleKey")]
    pub module_key: Option<String>,
}

/// `PATCH /apps/{slug}` body: only the members present change (`icon: null` clears it).
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateAppRequest {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default, deserialize_with = "crate::groups::present")]
    pub icon: Option<Option<String>>,
    #[serde(default, rename = "isActive")]
    pub is_active: Option<bool>,
}

/// `PATCH /apps/{slug}/tabs/{tabSlug}` body.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateTabRequest {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default, deserialize_with = "crate::groups::present")]
    pub icon: Option<Option<String>>,
    #[serde(
        default,
        rename = "componentKey",
        deserialize_with = "crate::groups::present"
    )]
    pub component_key: Option<Option<String>>,
    #[serde(default)]
    pub config: Option<Value>,
    #[serde(default, rename = "isActive")]
    pub is_active: Option<bool>,
}

/// `PUT /apps/order` and `PUT /apps/{slug}/tabs/order` body: the complete list of slugs in the
/// new order.
#[typeshare]
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ReorderRequest {
    #[serde(default)]
    pub slugs: Option<Vec<String>>,
}
