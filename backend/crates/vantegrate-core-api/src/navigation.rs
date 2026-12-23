//! `GET /api/v1/navigation` (T11b, ADR-0001 D39): the caller's apps and tabs, fail-closed like
//! Salesforce. An app is listed with `app.<slug>:visible` and no `app.<slug>:hidden`; an object tab
//! needs the object active and `read` (or `view_all` / `modify_all`) on it, and is in the menu
//! (`defaultOn`) only with `tab.<app>.<slug>:visible`: without it the screen stays listed, reachable
//! from links and search (S17). Any other tab needs `tab.<app>.<slug>:visible` ("Default On") or
//! `:available` ("Default Off", `defaultOn: false`). Without grants nothing is listed. An app or tab whose `module_key` the tenant is not licensed
//! for is invisible (T35); an app without the licence hides all its tabs. The chat console is one
//! tab in Sellium (`chat-console`) and the same console again in Arconte (`consola`, invoices can
//! arrive in that chat). Both need the read tool (`tool.chat-console-read:execute`) on top of
//! their own tab grant. Arconte has no console of its own.

use axum::Json;
use axum::Router;
use axum::extract::State;
use axum::routing::get;
use vantegrate_core_store::navigation::NavRow;
use vantegrate_core_types::chat::TOOL_READ;
use vantegrate_core_types::grants::{Action, ResourceType};
use vantegrate_core_types::navigation::{NavAppDto, NavTabDto, NavigationDto};

use crate::app::AppState;
use crate::capability::Principal;
use crate::error::ApiError;
use crate::permission_sets::{begin, internal};

pub fn routes() -> Router<AppState> {
    Router::new().route("/", get(navigation))
}

pub(crate) fn app_visible(principal: &Principal, slug: &str) -> bool {
    let caps = &principal.capabilities;
    caps.allows(ResourceType::App, slug, Action::Visible)
        && !caps.allows(ResourceType::App, slug, Action::Hidden)
}

/// The extra tool a tab needs on top of its tab grant. Sellium's console and Arconte's Consola are
/// the same console (S3), so both need the read tool; other tabs need none.
fn tab_required_tool(app: &str, slug: &str) -> Option<&'static str> {
    matches!(
        (app, slug),
        ("sellium", "chat-console") | ("arconte", "consola")
    )
    .then_some(TOOL_READ)
}

/// `Some(default_on)` when the caller may see the tab. An object tab is seen with the object's
/// `read`; its tab grant only decides `default_on` (in the menu or not).
fn tab_access(principal: &Principal, row: &NavRow, app: &str, slug: &str) -> Option<bool> {
    let caps = &principal.capabilities;
    let key = format!("{app}.{slug}");
    if let Some(resource) = &row.object_resource {
        let readable = row.object_active == Some(true)
            && [Action::Read, Action::ViewAll, Action::ModifyAll]
                .into_iter()
                .any(|a| caps.allows(ResourceType::Object, resource, a));
        return readable.then(|| caps.allows(ResourceType::Tab, &key, Action::Visible));
    }
    if let Some(tool) = tab_required_tool(app, slug)
        && !caps.allows(ResourceType::Tool, tool, Action::Execute)
    {
        return None;
    }
    if caps.allows(ResourceType::Tab, &key, Action::Visible) {
        Some(true)
    } else if caps.allows(ResourceType::Tab, &key, Action::Available) {
        Some(false)
    } else {
        None
    }
}

async fn navigation(
    State(state): State<AppState>,
    principal: Principal,
) -> Result<Json<NavigationDto>, ApiError> {
    let mut tx = begin(&state, &principal.tenant).await?;
    let rows = tx.navigation_rows().await.map_err(|e| internal(&e))?;
    Ok(Json(assemble_navigation(&rows, &principal)))
}

/// The apps and tabs this principal may see. VantiOS uses the same list to accept or drop a chip.
pub(crate) fn assemble_navigation(rows: &[NavRow], principal: &Principal) -> NavigationDto {
    let licensed = |key: &Option<String>| {
        key.as_deref()
            .is_none_or(|k| principal.modules.iter().any(|m| m == k))
    };
    let mut apps: Vec<NavAppDto> = Vec::new();
    for row in rows {
        if !licensed(&row.app_module_key) || !app_visible(principal, &row.app_slug) {
            continue;
        }
        if apps.last().is_none_or(|a| a.slug != row.app_slug) {
            apps.push(NavAppDto {
                slug: row.app_slug.clone(),
                label: row.app_label.clone(),
                icon: row.app_icon.clone(),
                sort_order: row.app_sort,
                tabs: Vec::new(),
            });
        }
        let Some(slug) = &row.tab_slug else {
            continue;
        };
        if !licensed(&row.tab_module_key) {
            continue;
        }
        let Some(default_on) = tab_access(principal, row, &row.app_slug, slug) else {
            continue;
        };
        let config = row
            .config
            .as_deref()
            .and_then(|c| serde_json::from_str(c).ok())
            .unwrap_or_else(|| serde_json::json!({}));
        if let Some(app) = apps.last_mut() {
            app.tabs.push(NavTabDto {
                slug: slug.clone(),
                label: row.tab_label.clone().unwrap_or_default(),
                icon: row.tab_icon.clone(),
                component_key: row.component_key.clone(),
                object_api_name: row.object_api_name.clone(),
                config,
                sort_order: row.tab_sort.unwrap_or_default(),
                default_on,
            });
        }
    }
    NavigationDto { apps }
}

#[cfg(test)]
mod tests {
    use super::tab_required_tool;
    use vantegrate_core_types::chat::TOOL_READ;

    #[test]
    fn the_chat_console_needs_the_read_tool_in_sellium_and_arconte() {
        assert_eq!(
            tab_required_tool("sellium", "chat-console"),
            Some(TOOL_READ)
        );
        assert_eq!(tab_required_tool("arconte", "consola"), Some(TOOL_READ));
        assert_eq!(tab_required_tool("arconte", "chat-console"), None);
        assert_eq!(tab_required_tool("arconte", "process"), None);
        assert_eq!(tab_required_tool("sellium", "panel"), None);
    }
}
