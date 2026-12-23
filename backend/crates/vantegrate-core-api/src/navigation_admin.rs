//! `/api/v1/admin/navigation` (T34 = T11c, S23, S30, ADR-0001 D40): administration of apps and
//! tabs. Every route needs `setup:manage` (401 without a session, 403 without the capability).
//!
//! | Route | Success | Errors |
//! |---|---|---|
//! | `GET /` | 200 `{apps}` (inactive included, tabs nested) | |
//! | `POST /apps` | 201 app | 400, 409 `DUPLICATE_APP`, 422 `MODULE_NOT_LICENSED` |
//! | `PATCH /apps/{slug}` | 200 app | 400, 404 `APP_NOT_FOUND` |
//! | `PUT /apps/order` | 200 `{apps}` | 400, 422 `INVALID_ORDER` |
//! | `POST /apps/{slug}/tabs` | 201 tab | 400, 404 `APP_NOT_FOUND`, 409 `DUPLICATE_TAB`, 422 `INVALID_OBJECT`/`MODULE_NOT_LICENSED` |
//! | `PATCH /apps/{slug}/tabs/{tab}` | 200 tab | 400, 404 `APP_NOT_FOUND`/`TAB_NOT_FOUND` |
//! | `PUT /apps/{slug}/tabs/order` | 200 app | 400, 404 `APP_NOT_FOUND`, 422 `INVALID_ORDER` |
//!
//! There is no DELETE: an app or tab is disabled (`isActive: false`) and enabled again; system
//! apps included. Slugs, `appSlug`, `objectApiName`, `moduleKey` and `isSystem` are immutable: a PATCH that
//! carries them (or any unknown member) is a 400 naming the member, never silently ignored.
//! `order` is reserved as a slug (it names the reorder routes). Last write wins: no ETag.

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};
use vantegrate_core_store::navigation::{
    AdminApp, AdminTab, AppChanges, CreateApp, CreateTab, NewApp, NewTab, OrderMismatch, Reorder,
    TabChanges, UpdateTab,
};
use vantegrate_core_types::FieldError;
use vantegrate_core_types::modules::{OFFERED_PRODUCTS, is_module_key};
use vantegrate_core_types::navigation::{
    AdminAppDto, AdminNavigationDto, AdminTabDto, CreateAppRequest, CreateTabRequest,
    OfferedProductDto, ReorderRequest, UpdateAppRequest, UpdateTabRequest,
};

use crate::app::AppState;
use crate::auth::{not_json, parse_json};
use crate::capability::{RequireCapability, SetupManage};
use crate::error::{ApiError, code};
use crate::permission_sets::{begin, internal, iso};
use crate::validation::Fields;

const MAX_LABEL_CHARS: usize = 80;
const MAX_SLUG_CHARS: usize = 40;
const MAX_OBJECT_NAME_CHARS: usize = 200;
/// Most slugs one reorder request may list (bounds the work of one write).
const MAX_ORDER_LIST: usize = 500;
/// Largest serialized tab `config` (bytes).
const MAX_CONFIG_BYTES: usize = 16 * 1024;
/// A slug that would shadow the reorder routes.
const RESERVED_SLUG: &str = "order";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list))
        .route("/apps", post(create_app))
        .route("/apps/order", put(reorder_apps))
        .route("/apps/{slug}", patch(update_app))
        .route("/apps/{slug}/tabs", post(create_tab))
        .route("/apps/{slug}/tabs/order", put(reorder_tabs))
        .route("/apps/{slug}/tabs/{tab}", patch(update_tab))
}

// ---- Rendering --------------------------------------------------------------------------------

fn render_tab(t: AdminTab) -> AdminTabDto {
    AdminTabDto {
        slug: t.slug,
        label: t.label,
        icon: t.icon,
        component_key: t.component_key,
        object_api_name: t.object_api_name,
        object_active: t.object_active,
        module_key: t.module_key,
        licensed: t.licensed,
        config: t.config,
        sort_order: t.sort_order,
        is_active: t.is_active,
        is_system: t.is_system,
        created_at: iso(t.created_at),
        updated_at: iso(t.updated_at),
    }
}

fn render_app(a: AdminApp) -> AdminAppDto {
    AdminAppDto {
        slug: a.slug,
        label: a.label,
        icon: a.icon,
        module_key: a.module_key,
        licensed: a.licensed,
        sort_order: a.sort_order,
        is_active: a.is_active,
        is_system: a.is_system,
        created_at: iso(a.created_at),
        updated_at: iso(a.updated_at),
        tabs: a.tabs.into_iter().map(render_tab).collect(),
    }
}

/// The apps of the company plus the offered products that have no app.
fn admin_dto(apps: Vec<AdminApp>, licensed: &[String]) -> AdminNavigationDto {
    let products = OFFERED_PRODUCTS
        .iter()
        .filter(|p| !apps.iter().any(|a| a.slug == p.slug))
        .map(|p| OfferedProductDto {
            slug: p.slug.into(),
            label: p.label.into(),
            description: p.description.into(),
            licensed: p
                .module_key
                .is_some_and(|key| licensed.iter().any(|m| m == key)),
        })
        .collect();
    AdminNavigationDto {
        apps: apps.into_iter().map(render_app).collect(),
        products,
    }
}

// ---- Validation -------------------------------------------------------------------------------

fn is_valid_slug(s: &str) -> bool {
    let mut chars = s.chars();
    s.len() <= MAX_SLUG_CHARS
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn is_valid_component_key(s: &str) -> bool {
    let mut chars = s.chars();
    s.len() <= 80
        && chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric())
}

/// Escapes a member name for use in a JSON pointer (RFC 6901).
fn pointer_of(member: &str) -> String {
    format!("/{}", member.replace('~', "~0").replace('/', "~1"))
}

/// Parses a JSON object body: members in `immutable` and members outside `allowed` are refused by
/// name (400), so nothing the caller sent is silently ignored.
pub(crate) fn parse_members<T: DeserializeOwned>(
    body: &Bytes,
    allowed: &[&str],
    immutable: &[&str],
) -> Result<(T, Map<String, Value>), ApiError> {
    let Value::Object(map) = parse_json::<Value>(body)? else {
        return Err(ApiError::validation(vec![FieldError {
            pointer: String::new(),
            detail: "request body must be a JSON object".into(),
        }]));
    };
    let mut errors = Vec::new();
    for key in map.keys() {
        if immutable.contains(&key.as_str()) {
            errors.push(FieldError {
                pointer: pointer_of(key),
                detail: format!("{key} cannot be changed"),
            });
        } else if !allowed.contains(&key.as_str()) {
            errors.push(FieldError {
                pointer: pointer_of(key),
                detail: format!("unknown member {key}"),
            });
        }
    }
    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    let typed = serde_json::from_value(Value::Object(map.clone())).map_err(|e| not_json(&e))?;
    Ok((typed, map))
}

fn require_changes(map: &Map<String, Value>) -> Result<(), ApiError> {
    if map.is_empty() {
        return Err(ApiError::validation(vec![FieldError {
            pointer: String::new(),
            detail: "send at least one member to change".into(),
        }]));
    }
    Ok(())
}

fn check_slug(f: &mut Fields, slug: &str) {
    f.check(
        is_valid_slug(slug),
        "/slug",
        "slug must be 1-40 characters: a lowercase letter, then lowercase letters, digits or '-'",
    )
    .check(
        slug != RESERVED_SLUG,
        "/slug",
        "slug 'order' is reserved for the reorder routes",
    );
}

fn check_label(f: &mut Fields, label: &str) {
    f.required_text(label, "/label", "label")
        .max_chars(label, MAX_LABEL_CHARS, "/label", "label");
}

/// The name of an offered product is taken, however it is written (case and spaces ignored).
fn check_not_a_product(f: &mut Fields, label: &str) {
    let plain = |s: &str| {
        s.chars()
            .filter(|c| !c.is_whitespace())
            .flat_map(char::to_lowercase)
            .collect::<String>()
    };
    f.check(
        !OFFERED_PRODUCTS
            .iter()
            .any(|p| plain(p.label) == plain(label)),
        "/label",
        "label is the name of a Vantegrate product",
    );
}

fn check_icon(f: &mut Fields, icon: Option<&str>) {
    if let Some(icon) = icon {
        f.required(icon, "/icon", "icon")
            .max_chars(icon, MAX_LABEL_CHARS, "/icon", "icon");
    }
}

fn check_module_key(f: &mut Fields, key: Option<&str>) {
    if let Some(key) = key {
        f.check(
            is_module_key(key),
            "/moduleKey",
            "moduleKey must be one of: arconte, assistant-runtime, media, sellium-chat, sellium-orders, vantios",
        );
    }
}

/// 422: the tenant lacks the module an admin write names (nothing is stored).
fn module_not_licensed(key: &str) -> ApiError {
    ApiError::unprocessable(
        code::MODULE_NOT_LICENSED,
        format!("El módulo '{key}' no está habilitado para esta empresa"),
        vec![FieldError {
            pointer: "/moduleKey".into(),
            detail: "El módulo no está habilitado para esta empresa".into(),
        }],
    )
}

fn check_component_key(f: &mut Fields, key: &str) {
    f.check(
        is_valid_component_key(key),
        "/componentKey",
        "componentKey must be 1-80 letters or digits, starting with a letter",
    );
}

fn has_nul(v: &Value) -> bool {
    match v {
        Value::String(s) => s.contains('\0'),
        Value::Array(items) => items.iter().any(has_nul),
        Value::Object(map) => map.iter().any(|(k, v)| k.contains('\0') || has_nul(v)),
        _ => false,
    }
}

fn check_config(f: &mut Fields, map: &Map<String, Value>, config: Option<&Value>) {
    if map.get("config").is_some_and(Value::is_null) {
        f.check(false, "/config", "config must be an object");
    } else if let Some(config) = config {
        f.check(config.is_object(), "/config", "config must be an object")
            .check(
                !has_nul(config),
                "/config",
                "config must not contain NUL characters",
            )
            .check(
                config.to_string().len() <= MAX_CONFIG_BYTES,
                "/config",
                "config must be at most 16384 bytes",
            );
    }
}

/// Path slugs that cannot be a stored slug (control bytes included) never reach the database.
fn existing_slug(slug: &str, make: fn(&str) -> ApiError) -> Result<(), ApiError> {
    if is_valid_slug(slug) {
        Ok(())
    } else {
        Err(make(slug))
    }
}

fn order_list(req: ReorderRequest) -> Result<Vec<String>, ApiError> {
    let mut f = Fields::new();
    let slugs = req.slugs;
    f.check(slugs.is_some(), "/slugs", "slugs is required");
    f.check(
        slugs.as_ref().is_none_or(|s| s.len() <= MAX_ORDER_LIST),
        "/slugs",
        "at most 500 slugs per request",
    );
    f.finish()?;
    Ok(slugs.unwrap_or_default())
}

fn mismatch(kind: &str, m: OrderMismatch) -> ApiError {
    let mut errors = Vec::new();
    for i in m.unknown {
        errors.push(FieldError {
            pointer: format!("/slugs/{i}"),
            detail: format!("not a current {kind} slug"),
        });
    }
    for i in m.duplicates {
        errors.push(FieldError {
            pointer: format!("/slugs/{i}"),
            detail: "listed more than once".into(),
        });
    }
    if !m.missing.is_empty() {
        let shown: Vec<_> = m.missing.iter().take(20).cloned().collect();
        errors.push(FieldError {
            pointer: "/slugs".into(),
            detail: format!("missing {kind} slugs: {}", shown.join(", ")),
        });
    }
    ApiError::unprocessable(
        code::INVALID_ORDER,
        format!("slugs must list every current {kind} exactly once"),
        errors,
    )
}

// ---- Handlers ---------------------------------------------------------------------------------

async fn list(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
) -> Result<Json<AdminNavigationDto>, ApiError> {
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let apps = tx.admin_navigation().await.map_err(|e| internal(&e))?;
    Ok(Json(admin_dto(apps, &guard.principal.modules)))
}

async fn create_app(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let (req, _): (CreateAppRequest, _) =
        parse_members(&body, &["slug", "label", "icon", "moduleKey"], &[])?;
    let mut f = Fields::new();
    check_slug(&mut f, &req.slug);
    f.check(
        !OFFERED_PRODUCTS.iter().any(|p| p.slug == req.slug),
        "/slug",
        "slug is the name of a Vantegrate product",
    );
    check_label(&mut f, &req.label);
    check_not_a_product(&mut f, &req.label);
    check_icon(&mut f, req.icon.as_deref());
    check_module_key(&mut f, req.module_key.as_deref());
    f.finish()?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let new = NewApp {
        slug: &req.slug,
        label: &req.label,
        icon: req.icon.as_deref(),
        module_key: req.module_key.as_deref(),
    };
    let app = match tx
        .create_nav_app(&new, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
    {
        CreateApp::Created(app) => *app,
        CreateApp::Duplicate => {
            return Err(ApiError::conflict(
                code::DUPLICATE_APP,
                format!("Ya existe una aplicación '{}'", req.slug),
            ));
        }
        CreateApp::ModuleNotLicensed => {
            return Err(module_not_licensed(
                req.module_key.as_deref().unwrap_or_default(),
            ));
        }
    };
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(render_app(app))).into_response())
}

async fn update_app(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(slug): Path<String>,
    body: Bytes,
) -> Result<Json<AdminAppDto>, ApiError> {
    let (req, map): (UpdateAppRequest, _) = parse_members(
        &body,
        &["label", "icon", "isActive"],
        &["slug", "isSystem", "moduleKey"],
    )?;
    require_changes(&map)?;
    let mut f = Fields::new();
    if let Some(label) = &req.label {
        check_label(&mut f, label);
        check_not_a_product(&mut f, label);
    }
    check_icon(&mut f, req.icon.as_ref().and_then(|i| i.as_deref()));
    f.check(
        !(map.get("label").is_some_and(Value::is_null)
            || map.get("isActive").is_some_and(Value::is_null)),
        "",
        "label and isActive cannot be null",
    );
    f.finish()?;
    existing_slug(&slug, ApiError::app_not_found)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let changes = AppChanges {
        label: req.label.as_deref(),
        icon: req.icon.as_ref().map(|i| i.as_deref()),
        is_active: req.is_active,
    };
    let app = tx
        .update_nav_app(&slug, &changes, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?
        .ok_or_else(|| ApiError::app_not_found(&slug))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok(Json(render_app(app)))
}

async fn reorder_apps(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    body: Bytes,
) -> Result<Json<AdminNavigationDto>, ApiError> {
    let (req, _): (ReorderRequest, _) = parse_members(&body, &["slugs"], &[])?;
    let slugs = order_list(req)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let done = tx
        .reorder_nav_apps(&slugs, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    match done {
        Reorder::Done(apps) => {
            tx.commit().await.map_err(|e| internal(&e))?;
            Ok(Json(admin_dto(apps, &guard.principal.modules)))
        }
        Reorder::Mismatch(m) => Err(mismatch("app", m)),
        Reorder::AppNotFound => Err(ApiError::not_found()),
    }
}

async fn create_tab(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(app): Path<String>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let (req, map): (CreateTabRequest, _) = parse_members(
        &body,
        &[
            "slug",
            "label",
            "icon",
            "componentKey",
            "objectApiName",
            "config",
            "moduleKey",
        ],
        &[],
    )?;
    let mut f = Fields::new();
    check_slug(&mut f, &req.slug);
    check_label(&mut f, &req.label);
    check_icon(&mut f, req.icon.as_deref());
    match (&req.component_key, &req.object_api_name) {
        (None, None) => {
            f.check(
                false,
                "/componentKey",
                "send componentKey, objectApiName or both",
            );
        }
        _ => {
            if let Some(key) = &req.component_key {
                check_component_key(&mut f, key);
            }
            if let Some(object) = &req.object_api_name {
                f.check(
                    !object.contains('\0'),
                    "/objectApiName",
                    "objectApiName must not contain NUL characters",
                )
                .max_chars(
                    object,
                    MAX_OBJECT_NAME_CHARS,
                    "/objectApiName",
                    "objectApiName",
                );
            }
        }
    }
    check_module_key(&mut f, req.module_key.as_deref());
    check_config(&mut f, &map, req.config.as_ref());
    f.finish()?;
    existing_slug(&app, ApiError::app_not_found)?;
    let config = req
        .config
        .clone()
        .unwrap_or_else(|| Value::Object(Map::new()));
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let new = NewTab {
        slug: &req.slug,
        label: &req.label,
        icon: req.icon.as_deref(),
        component_key: req.component_key.as_deref(),
        object_api_name: req.object_api_name.as_deref(),
        module_key: req.module_key.as_deref(),
        config: &config,
    };
    let created = tx
        .create_nav_tab(&app, &new, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    let tab = match created {
        CreateTab::Created(tab) => *tab,
        CreateTab::AppNotFound => return Err(ApiError::app_not_found(&app)),
        CreateTab::ModuleNotLicensed => {
            return Err(module_not_licensed(
                req.module_key.as_deref().unwrap_or_default(),
            ));
        }
        CreateTab::Duplicate => {
            return Err(ApiError::conflict(
                code::DUPLICATE_TAB,
                format!(
                    "Ya existe la pestaña '{}' en la aplicación '{app}'",
                    req.slug
                ),
            ));
        }
        CreateTab::InvalidObject => {
            return Err(ApiError::unprocessable(
                code::INVALID_OBJECT,
                "Elegí un objeto que exista y esté activo",
                vec![FieldError {
                    pointer: "/objectApiName".into(),
                    detail: "no active object with this api name".into(),
                }],
            ));
        }
    };
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::CREATED, Json(render_tab(tab))).into_response())
}

async fn update_tab(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path((app, tab)): Path<(String, String)>,
    body: Bytes,
) -> Result<Json<AdminTabDto>, ApiError> {
    let (req, map): (UpdateTabRequest, _) = parse_members(
        &body,
        &["label", "icon", "componentKey", "config", "isActive"],
        &["slug", "appSlug", "objectApiName", "isSystem", "moduleKey"],
    )?;
    require_changes(&map)?;
    let mut f = Fields::new();
    if let Some(label) = &req.label {
        check_label(&mut f, label);
    }
    check_icon(&mut f, req.icon.as_ref().and_then(|i| i.as_deref()));
    if let Some(Some(key)) = &req.component_key {
        check_component_key(&mut f, key);
    }
    check_config(&mut f, &map, req.config.as_ref());
    f.check(
        !(map.get("label").is_some_and(Value::is_null)
            || map.get("isActive").is_some_and(Value::is_null)),
        "",
        "label and isActive cannot be null",
    );
    f.finish()?;
    existing_slug(&app, ApiError::app_not_found)?;
    existing_slug(&tab, ApiError::tab_not_found)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let changes = TabChanges {
        label: req.label.as_deref(),
        icon: req.icon.as_ref().map(|i| i.as_deref()),
        component_key: req.component_key.as_ref().map(|k| k.as_deref()),
        config: req.config.as_ref(),
        is_active: req.is_active,
    };
    let updated = tx
        .update_nav_tab(&app, &tab, &changes, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    match updated {
        UpdateTab::Updated(row) => {
            tx.commit().await.map_err(|e| internal(&e))?;
            Ok(Json(render_tab(*row)))
        }
        UpdateTab::AppNotFound => Err(ApiError::app_not_found(&app)),
        UpdateTab::TabNotFound => Err(ApiError::tab_not_found(&tab)),
        UpdateTab::NoContent => Err(ApiError::validation(vec![FieldError {
            pointer: "/componentKey".into(),
            detail: "Una pestaña sin objeto necesita una pantalla".into(),
        }])),
    }
}

async fn reorder_tabs(
    State(state): State<AppState>,
    guard: RequireCapability<SetupManage>,
    Path(app): Path<String>,
    body: Bytes,
) -> Result<Json<AdminAppDto>, ApiError> {
    let (req, _): (ReorderRequest, _) = parse_members(&body, &["slugs"], &[])?;
    let slugs = order_list(req)?;
    existing_slug(&app, ApiError::app_not_found)?;
    let mut tx = begin(&state, &guard.principal.tenant).await?;
    let done = tx
        .reorder_nav_tabs(&app, &slugs, guard.principal.user.id)
        .await
        .map_err(|e| internal(&e))?;
    match done {
        Reorder::Done(row) => {
            tx.commit().await.map_err(|e| internal(&e))?;
            Ok(Json(render_app(row)))
        }
        Reorder::Mismatch(m) => Err(mismatch("tab", m)),
        Reorder::AppNotFound => Err(ApiError::app_not_found(&app)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_and_component_keys_follow_the_table_checks() {
        for ok in ["a", "sellium", "chat-console", &"a".repeat(40)] {
            assert!(is_valid_slug(ok), "{ok}");
        }
        for bad in ["", "A", "1a", "-a", "a b", "a_b", "a\0", &"a".repeat(41)] {
            assert!(!is_valid_slug(bad), "{bad:?}");
        }
        assert!(is_valid_component_key("CustomerPage"));
        for bad in ["", "1Page", "My-Page", &"A".repeat(81)] {
            assert!(!is_valid_component_key(bad), "{bad:?}");
        }
        assert_eq!(pointer_of("a/b~c"), "/a~1b~0c");
    }
}
