//! Navigation metadata (T11a, migration 0017, ADR-0001 D39): the core apps every tenant gets and
//! their tabs. Seeding is idempotent and never overwrites an existing app or tab; when it creates
//! an app or a component tab, every permission set holding `setup:manage` gets it `visible` (like
//! the object default of T29); when it creates an object tab, every set that reads the object does
//! (S17). So whoever later removes the access does not get it back on the next seed. Sets managed
//! from the repository are never touched: their tenant file lists the grants.

use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_types::grants::{Action, ActionMask, ResourceType, SYSTEM_ADMINISTRATOR_SET};
use vantegrate_core_types::modules;

use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx, new_id};

/// A core tab: a frontend component, an object (its api name), or both.
struct CoreTab {
    slug: &'static str,
    label: &'static str,
    component_key: Option<&'static str>,
    object: Option<&'static str>,
    /// The module licence the tab needs (T35); `None` = core.
    module: Option<&'static str>,
}

struct CoreApp {
    slug: &'static str,
    label: &'static str,
    icon: &'static str,
    /// The module licence the whole app needs (T35); `None` = core.
    module: Option<&'static str>,
    tabs: &'static [CoreTab],
}

const fn tab(
    slug: &'static str,
    label: &'static str,
    component_key: &'static str,
    object: Option<&'static str>,
) -> CoreTab {
    CoreTab {
        slug,
        label,
        component_key: Some(component_key),
        object,
        module: None,
    }
}

const fn licensed(mut tab: CoreTab, module: &'static str) -> CoreTab {
    tab.module = Some(module);
    tab
}

/// Sellium (S7: core product) and Arconte, as the frontend declared them statically before T11.
const CORE_APPS: &[CoreApp] = &[
    CoreApp {
        slug: "sellium",
        label: "Sellium",
        icon: "chat_bubble",
        module: None,
        tabs: &[
            tab("panel", "Panel", "SelliumPanelPage", None),
            licensed(
                tab("chat-console", "Consola", "SelliumChatConsolePage", None),
                modules::SELLIUM_CHAT,
            ),
            tab("customers", "Clientes", "CustomerPage", Some("Customer")),
            tab("products", "Productos", "ProductPage", Some("Product")),
            tab("categories", "Categorías", "CategoryPage", Some("Category")),
            licensed(
                tab("orders", "Pedidos", "OrderPage", Some("Order")),
                modules::SELLIUM_ORDERS,
            ),
        ],
    },
    CoreApp {
        slug: "arconte",
        label: "Arconte",
        icon: "arconte",
        module: Some(modules::ARCONTE),
        tabs: &[
            tab("estadisticas", "Estadísticas", "ArconteStatsPage", None),
            tab(
                "mesa-de-entrada",
                "Mesa de entrada",
                "ArconteInboxPage",
                None,
            ),
            // The same console as Sellium (invoices can arrive in that chat). Not a second console:
            // ArconteConsolePage mounts Sellium's shell, with no Arconte filters of its own.
            licensed(
                tab("consola", "Consola", "ArconteConsolePage", None),
                modules::SELLIUM_CHAT,
            ),
        ],
    },
];

/// The `app.<slug>:visible` and `tab.<app>.<tab>:visible` grants the seed gives every set holding
/// `setup:manage` for the core apps and component tabs a tenant licensed with `licensed` (module
/// keys) can use. Object tabs depend on what a set reads, see [`core_object_tab_grants`]. A permission set managed from the repository must list them itself (provision
/// does not add anything to it), so `deploy/tenants` tests compare against this.
pub fn core_navigation_grants(licensed: &[&str]) -> Vec<String> {
    let ok = |module: Option<&str>| module.is_none_or(|m| licensed.contains(&m));
    let mut out = Vec::new();
    for app in CORE_APPS.iter().filter(|a| ok(a.module)) {
        out.push(format!("app.{}:visible", app.slug));
        for t in app
            .tabs
            .iter()
            .filter(|t| ok(t.module) && t.object.is_none())
        {
            out.push(format!("tab.{}.{}:visible", app.slug, t.slug));
        }
    }
    out
}

/// The `tab.<app>.<tab>:visible` grants a set with `grants` (`resource:action`) needs to have the
/// core object screens it reads in the menu: one per object tab of an object it holds `read`,
/// `view_all` or `modify_all` on. The seed gives them when it creates a tab; a tenant file lists
/// them so that `provision` keeps them (`deploy/tenants` tests compare against this).
pub fn core_object_tab_grants(grants: &[String]) -> Vec<String> {
    let objects = vantegrate_core_metadata::builtin::builtin_objects();
    let reads = |resource: &str| {
        grants.iter().any(|g| {
            g.split_once(':').is_some_and(|(key, action)| {
                key == resource && matches!(action, "read" | "view_all" | "modify_all")
            })
        })
    };
    let mut out = Vec::new();
    for app in CORE_APPS {
        for t in app.tabs {
            if t.object.is_some_and(|api| {
                objects
                    .iter()
                    .any(|o| o.api_name == api && reads(o.permission_resource))
            }) {
                out.push(format!("tab.{}.{}:visible", app.slug, t.slug));
            }
        }
    }
    out
}

impl TenantTx {
    /// Creates the core apps and tabs this tenant does not have yet (builtin objects must exist:
    /// call after `seed_builtin_objects`).
    pub async fn seed_core_navigation(&mut self) -> Result<(), StoreError> {
        let visible = ActionMask::of(&[Action::Visible]);
        for (i, app) in CORE_APPS.iter().enumerate() {
            let created: Option<Uuid> = sqlx::query_scalar(
                "INSERT INTO meta_apps (id, tenant_id, slug, label, icon, sort_order, is_system, module_key) \
                 VALUES ($1, $2, $3, $4, $5, $6, true, $7) \
                 ON CONFLICT ON CONSTRAINT meta_apps_slug_unique DO NOTHING RETURNING id",
            )
            .bind(new_id())
            .bind(self.tenant_id)
            .bind(app.slug)
            .bind(app.label)
            .bind(app.icon)
            .bind(i as i32 * 10)
            .bind(app.module)
            .fetch_optional(&mut **self)
            .await?;
            if created.is_some() {
                self.grant_setup_managers("app", app.slug, visible).await?;
            }
            let app_id: Uuid = sqlx::query_scalar("SELECT id FROM meta_apps WHERE slug = $1")
                .bind(app.slug)
                .fetch_one(&mut **self)
                .await?;
            for (j, t) in app.tabs.iter().enumerate() {
                // An object tab whose object is missing fails the seed: silently creating it as a
                // component-only tab would change how it is gated (T11b) and never be repaired.
                let object_id: Option<Uuid> = match t.object {
                    Some(api_name) => Some(
                        sqlx::query_scalar("SELECT id FROM object_definitions WHERE api_name = $1")
                            .bind(api_name)
                            .fetch_optional(&mut **self)
                            .await?
                            .ok_or(StoreError::Db(sqlx::Error::RowNotFound))?,
                    ),
                    None => None,
                };
                let created: Option<Uuid> = sqlx::query_scalar(
                    "INSERT INTO meta_tabs \
                       (id, tenant_id, app_id, slug, label, component_key, object_id, sort_order, is_system, module_key) \
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $9) \
                     ON CONFLICT ON CONSTRAINT meta_tabs_slug_unique DO NOTHING RETURNING id",
                )
                .bind(new_id())
                .bind(self.tenant_id)
                .bind(app_id)
                .bind(t.slug)
                .bind(t.label)
                .bind(t.component_key)
                .bind(object_id)
                .bind(j as i32 * 10)
                .bind(t.module)
                .fetch_optional(&mut **self)
                .await?;
                if created.is_some() {
                    let key = format!("{}.{}", app.slug, t.slug);
                    match object_id {
                        Some(id) => self.grant_object_readers(id, &key).await?,
                        None => self.grant_setup_managers("tab", &key, visible).await?,
                    }
                }
            }
        }
        Ok(())
    }

    /// Sets the module of the core apps and tabs that have none yet (tenants seeded before 0019).
    /// Owner role only: the app role cannot update `module_key`. Never overwrites a module key.
    pub async fn link_core_navigation_modules(&mut self) -> Result<(), StoreError> {
        for app in CORE_APPS {
            sqlx::query(
                "UPDATE meta_apps SET module_key = $2 \
                 WHERE slug = $1 AND is_system AND module_key IS NULL AND $2::text IS NOT NULL",
            )
            .bind(app.slug)
            .bind(app.module)
            .execute(&mut **self)
            .await?;
            for t in app.tabs {
                sqlx::query(
                    "UPDATE meta_tabs SET module_key = $3 \
                     WHERE slug = $2 AND is_system AND module_key IS NULL AND $3::text IS NOT NULL \
                       AND app_id = (SELECT id FROM meta_apps WHERE slug = $1)",
                )
                .bind(app.slug)
                .bind(t.slug)
                .bind(t.module)
                .execute(&mut **self)
                .await?;
            }
        }
        Ok(())
    }

    /// Adds `mask` on `(resource_type, resource_key)` to every set holding `setup:manage` that has
    /// no grant on it yet (never widens or narrows an existing one).
    pub(crate) async fn grant_setup_managers(
        &mut self,
        resource_type: &str,
        resource_key: &str,
        mask: ActionMask,
    ) -> Result<(), StoreError> {
        for (set_id, set) in self.setup_manager_sets().await? {
            // The administrator set holds every bit of a tab, the others only what was asked.
            let mask = if set == SYSTEM_ADMINISTRATOR_SET && resource_type == "tab" {
                ResourceType::Tab.allowed()
            } else {
                mask
            };
            self.add_grant_if_absent(set_id, resource_type, resource_key, mask)
                .await?;
        }
        Ok(())
    }

    /// Adds the grant to «Administrador del sistema» (the set of that identifier that manages
    /// setup, unless managed or already granted), for what is created later.
    pub(crate) async fn grant_system_administrator_set(
        &mut self,
        resource_type: &str,
        resource_key: &str,
        mask: ActionMask,
    ) -> Result<(), StoreError> {
        let set = self
            .setup_manager_sets()
            .await?
            .into_iter()
            .find(|(_, set)| set == SYSTEM_ADMINISTRATOR_SET)
            .map(|(id, _)| id);
        if let Some(set_id) = set {
            self.add_grant_if_absent(set_id, resource_type, resource_key, mask)
                .await?;
        }
        Ok(())
    }

    /// Puts the new object tab `tab_key` in the menu of every set that reads its object (`read`,
    /// `view_all` or `modify_all`), so creating a screen keeps the menu it always gave (S17). Like
    /// [`Self::grant_setup_managers`], sets managed from the repository are left out.
    async fn grant_object_readers(
        &mut self,
        object_id: Uuid,
        tab_key: &str,
    ) -> Result<(), StoreError> {
        let reads = ActionMask::of(&[Action::Read, Action::ViewAll, Action::ModifyAll]);
        let sets: Vec<Uuid> = sqlx::query_scalar(
            "SELECT s.id FROM permission_sets s \
             JOIN permission_set_grants g ON g.permission_set_id = s.id \
             JOIN object_definitions o ON o.permission_resource = g.resource_key \
             WHERE NOT s.managed_by_repo AND o.id = $1 AND g.resource_type = 'object' \
               AND (g.actions_mask & $2) <> 0 \
             ORDER BY s.key",
        )
        .bind(object_id)
        .bind(reads.to_db())
        .fetch_all(&mut **self)
        .await?;
        self.grant_system_administrator_set("tab", tab_key, ResourceType::Tab.allowed())
            .await?;
        for set_id in sets {
            self.add_grant_if_absent(set_id, "tab", tab_key, ActionMask::of(&[Action::Visible]))
                .await?;
        }
        Ok(())
    }

    /// Adds the grant unless the set already has one on that resource.
    async fn add_grant_if_absent(
        &mut self,
        set_id: Uuid,
        resource_type: &str,
        resource_key: &str,
        mask: ActionMask,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO permission_set_grants \
                   (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) \
                 VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(set_id)
        .bind(resource_type)
        .bind(resource_key)
        .bind(mask.to_db())
        .execute(&mut **self)
        .await?;
        Ok(())
    }
}

/// One active app with one of its active tabs (`tab_slug` is `None` for an app without tabs).
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct NavRow {
    pub app_slug: String,
    pub app_label: String,
    pub app_icon: Option<String>,
    pub app_sort: i32,
    pub app_module_key: Option<String>,
    pub tab_slug: Option<String>,
    pub tab_label: Option<String>,
    pub tab_icon: Option<String>,
    pub component_key: Option<String>,
    pub config: Option<String>,
    pub tab_sort: Option<i32>,
    pub tab_module_key: Option<String>,
    pub object_api_name: Option<String>,
    pub object_resource: Option<String>,
    pub object_active: Option<bool>,
}

impl TenantTx {
    /// Every active app and its active tabs, in display order (apps, then tabs, by sort order and
    /// slug). Who may see what is decided by the API.
    pub async fn navigation_rows(&mut self) -> Result<Vec<NavRow>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT a.slug AS app_slug, a.label AS app_label, a.icon AS app_icon, \
                    a.sort_order AS app_sort, a.module_key AS app_module_key, t.slug AS tab_slug, t.label AS tab_label, \
                    t.icon AS tab_icon, t.component_key, t.config::text AS config, \
                    t.sort_order AS tab_sort, t.module_key AS tab_module_key, o.api_name AS object_api_name, \
                    o.permission_resource AS object_resource, o.is_active AS object_active \
             FROM meta_apps a \
             LEFT JOIN meta_tabs t ON t.app_id = a.id AND t.is_active \
             LEFT JOIN object_definitions o ON o.id = t.object_id \
             WHERE a.is_active \
             ORDER BY a.sort_order, a.slug, t.sort_order, t.slug",
        )
        .fetch_all(&mut **self)
        .await?)
    }
}

// ---- Admin (T34, T11c, ADR-0001 D40) -------------------------------------------------------

/// Setup Audit Trail section of every change below.
const SECTION: &str = "navigation";
/// Gap between consecutive `sort_order` values (room for manual SQL fixes, like the seed).
const ORDER_STEP: i32 = 10;

/// A tab as the admin sees it (active or not).
#[derive(Debug, Clone, PartialEq)]
pub struct AdminTab {
    pub app_slug: String,
    pub slug: String,
    pub label: String,
    pub icon: Option<String>,
    pub component_key: Option<String>,
    pub object_api_name: Option<String>,
    pub object_active: Option<bool>,
    pub module_key: Option<String>,
    /// The tenant has the tab's module and its app's.
    pub licensed: bool,
    pub config: Value,
    pub sort_order: i32,
    pub is_active: bool,
    pub is_system: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// An app as the admin sees it, with all its tabs (active or not).
#[derive(Debug, Clone, PartialEq)]
pub struct AdminApp {
    pub slug: String,
    pub label: String,
    pub icon: Option<String>,
    pub module_key: Option<String>,
    /// The tenant has the app's module.
    pub licensed: bool,
    pub sort_order: i32,
    pub is_active: bool,
    pub is_system: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub tabs: Vec<AdminTab>,
}

impl AdminApp {
    /// The audit snapshot: what an admin can edit or sees as state (no timestamps, no tabs).
    fn snapshot(&self) -> Value {
        json!({
            "slug": self.slug, "label": self.label, "icon": self.icon,
            "moduleKey": self.module_key,
            "sortOrder": self.sort_order, "isActive": self.is_active, "isSystem": self.is_system,
        })
    }
}

impl AdminTab {
    fn snapshot(&self) -> Value {
        json!({
            "appSlug": self.app_slug, "slug": self.slug, "label": self.label, "icon": self.icon,
            "componentKey": self.component_key, "objectApiName": self.object_api_name,
            "moduleKey": self.module_key, "config": self.config, "sortOrder": self.sort_order, "isActive": self.is_active,
            "isSystem": self.is_system,
        })
    }
}

#[derive(sqlx::FromRow)]
struct AppRecord {
    slug: String,
    label: String,
    icon: Option<String>,
    module_key: Option<String>,
    licensed: bool,
    sort_order: i32,
    is_active: bool,
    is_system: bool,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct TabRecord {
    app_slug: String,
    slug: String,
    label: String,
    icon: Option<String>,
    component_key: Option<String>,
    object_api_name: Option<String>,
    object_active: Option<bool>,
    module_key: Option<String>,
    licensed: bool,
    config: String,
    sort_order: i32,
    is_active: bool,
    is_system: bool,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<TabRecord> for AdminTab {
    fn from(r: TabRecord) -> Self {
        Self {
            app_slug: r.app_slug,
            slug: r.slug,
            label: r.label,
            icon: r.icon,
            component_key: r.component_key,
            object_api_name: r.object_api_name,
            object_active: r.object_active,
            module_key: r.module_key,
            licensed: r.licensed,
            config: serde_json::from_str(&r.config).unwrap_or_else(|_| json!({})),
            sort_order: r.sort_order,
            is_active: r.is_active,
            is_system: r.is_system,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

const APP_COLUMNS: &str = "slug, label, icon, module_key, \
    (module_key IS NULL OR EXISTS (SELECT 1 FROM tenant_modules m WHERE m.module_key = meta_apps.module_key)) \
        AS licensed, \
    sort_order, is_active, is_system, created_at, updated_at";
const TAB_SELECT: &str = "SELECT a.slug AS app_slug, t.slug, t.label, t.icon, t.component_key, \
        o.api_name AS object_api_name, o.is_active AS object_active, t.module_key, \
        ((t.module_key IS NULL OR EXISTS (SELECT 1 FROM tenant_modules m WHERE m.module_key = t.module_key)) \
         AND (a.module_key IS NULL OR EXISTS (SELECT 1 FROM tenant_modules m WHERE m.module_key = a.module_key))) \
            AS licensed, \
        t.config::text AS config, \
        t.sort_order, t.is_active, t.is_system, t.created_at, t.updated_at \
    FROM meta_tabs t JOIN meta_apps a ON a.id = t.app_id \
    LEFT JOIN object_definitions o ON o.id = t.object_id";

pub struct NewApp<'a> {
    pub slug: &'a str,
    pub label: &'a str,
    pub icon: Option<&'a str>,
    /// A module the tenant must be licensed for.
    pub module_key: Option<&'a str>,
}

pub struct NewTab<'a> {
    pub slug: &'a str,
    pub label: &'a str,
    pub icon: Option<&'a str>,
    pub component_key: Option<&'a str>,
    /// Api name of the object an object tab lists; resolved to `object_id`.
    pub object_api_name: Option<&'a str>,
    /// A module the tenant must be licensed for.
    pub module_key: Option<&'a str>,
    pub config: &'a Value,
}

/// The members present change (`icon: Some(None)` clears it).
#[derive(Default)]
pub struct AppChanges<'a> {
    pub label: Option<&'a str>,
    pub icon: Option<Option<&'a str>>,
    pub is_active: Option<bool>,
}

#[derive(Default)]
pub struct TabChanges<'a> {
    pub label: Option<&'a str>,
    pub icon: Option<Option<&'a str>>,
    pub component_key: Option<Option<&'a str>>,
    pub config: Option<&'a Value>,
    pub is_active: Option<bool>,
}

pub enum CreateApp {
    Created(Box<AdminApp>),
    Duplicate,
    /// `module_key` names a module the tenant is not licensed for.
    ModuleNotLicensed,
}

pub enum CreateTab {
    Created(Box<AdminTab>),
    AppNotFound,
    Duplicate,
    /// `module_key` names a module the tenant is not licensed for.
    ModuleNotLicensed,
    /// `objectApiName` names no object of the tenant, or an inactive one.
    InvalidObject,
}

pub enum UpdateTab {
    Updated(Box<AdminTab>),
    AppNotFound,
    TabNotFound,
    /// The edit would leave a tab with neither a component nor an object.
    NoContent,
}

/// Why a reorder list is not exactly the current set of slugs.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct OrderMismatch {
    /// Indexes of entries that repeat an earlier one.
    pub duplicates: Vec<usize>,
    /// Indexes of entries that are not a current slug.
    pub unknown: Vec<usize>,
    /// Current slugs the list does not name.
    pub missing: Vec<String>,
}

pub enum Reorder<T> {
    Done(T),
    Mismatch(OrderMismatch),
    AppNotFound,
}

/// `None` when `given` lists exactly the slugs of `current` once each (any order).
fn order_mismatch(current: &[String], given: &[String]) -> Option<OrderMismatch> {
    let mut seen = std::collections::HashSet::new();
    let mut m = OrderMismatch::default();
    for (i, slug) in given.iter().enumerate() {
        if !current.contains(slug) {
            m.unknown.push(i);
        } else if !seen.insert(slug.as_str()) {
            m.duplicates.push(i);
        }
    }
    m.missing = current
        .iter()
        .filter(|s| !seen.contains(s.as_str()))
        .cloned()
        .collect();
    (!m.duplicates.is_empty() || !m.unknown.is_empty() || !m.missing.is_empty()).then_some(m)
}

impl TenantTx {
    /// Serializes the admin writes of this tenant (a reorder validates against the current set of
    /// slugs, which a concurrent create would change). Held until the transaction ends.
    async fn lock_navigation_admin(&mut self) -> Result<(), StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('navigation-admin:' || $1::text, 0))",
        )
        .bind(self.tenant_id.to_string())
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    async fn audit_nav(
        &mut self,
        actor: Uuid,
        action: &str,
        target_type: &str,
        target_key: &str,
        before: Option<&Value>,
        after: Option<&Value>,
    ) -> Result<(), StoreError> {
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action,
            section: SECTION,
            target_type,
            target_key,
            before,
            after,
        })
        .await
    }

    async fn nav_tabs(&mut self, app_slug: Option<&str>) -> Result<Vec<AdminTab>, StoreError> {
        let rows: Vec<TabRecord> = sqlx::query_as(&format!(
            "{TAB_SELECT} WHERE ($1::text IS NULL OR a.slug = $1) \
             ORDER BY a.slug, t.sort_order, t.slug"
        ))
        .bind(app_slug)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows.into_iter().map(AdminTab::from).collect())
    }

    /// Every app, inactive ones included, with all its tabs, ordered by sort order and slug.
    pub async fn admin_navigation(&mut self) -> Result<Vec<AdminApp>, StoreError> {
        let apps: Vec<AppRecord> = sqlx::query_as(&format!(
            "SELECT {APP_COLUMNS} FROM meta_apps ORDER BY sort_order, slug"
        ))
        .fetch_all(&mut **self)
        .await?;
        let mut tabs = self.nav_tabs(None).await?;
        Ok(apps
            .into_iter()
            .map(|a| {
                let (mine, rest): (Vec<_>, Vec<_>) =
                    tabs.drain(..).partition(|t| t.app_slug == a.slug);
                tabs = rest;
                app_with(a, mine)
            })
            .collect())
    }

    pub async fn admin_app(&mut self, slug: &str) -> Result<Option<AdminApp>, StoreError> {
        let app: Option<AppRecord> = sqlx::query_as(&format!(
            "SELECT {APP_COLUMNS} FROM meta_apps WHERE slug = $1"
        ))
        .bind(slug)
        .fetch_optional(&mut **self)
        .await?;
        let Some(app) = app else { return Ok(None) };
        let tabs = self.nav_tabs(Some(slug)).await?;
        Ok(Some(app_with(app, tabs)))
    }

    pub async fn admin_tab(
        &mut self,
        app_slug: &str,
        tab_slug: &str,
    ) -> Result<Option<AdminTab>, StoreError> {
        Ok(self
            .nav_tabs(Some(app_slug))
            .await?
            .into_iter()
            .find(|t| t.slug == tab_slug))
    }

    /// Creates an app after the existing ones and gives every `setup:manage` set `visible` on it
    /// (once, no back-fill). A `module_key` must be a module the tenant is licensed for (checked
    /// first, nothing is written otherwise). `Duplicate` when the slug is taken. Audited.
    pub async fn create_nav_app(
        &mut self,
        app: &NewApp<'_>,
        actor: Uuid,
    ) -> Result<CreateApp, StoreError> {
        self.lock_navigation_admin().await?;
        if let Some(key) = app.module_key
            && !self.tenant_has_module(key).await?
        {
            return Ok(CreateApp::ModuleNotLicensed);
        }
        let created: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO meta_apps (id, tenant_id, slug, label, icon, sort_order, module_key) \
             VALUES ($1, $2, $3, $4, $5, \
                     (SELECT COALESCE(max(sort_order) + $6, 0) FROM meta_apps), $7) \
             ON CONFLICT ON CONSTRAINT meta_apps_slug_unique DO NOTHING RETURNING id",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(app.slug)
        .bind(app.label)
        .bind(app.icon)
        .bind(ORDER_STEP)
        .bind(app.module_key)
        .fetch_optional(&mut **self)
        .await?;
        if created.is_none() {
            return Ok(CreateApp::Duplicate);
        }
        self.grant_setup_managers("app", app.slug, ActionMask::of(&[Action::Visible]))
            .await?;
        let row = self
            .admin_app(app.slug)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;
        self.audit_nav(
            actor,
            "create",
            "app",
            app.slug,
            None,
            Some(&row.snapshot()),
        )
        .await?;
        Ok(CreateApp::Created(Box::new(row)))
    }

    /// Edits label/icon/active. A change identical to the stored state writes nothing (no row, no
    /// audit). The audit action is `disable`/`enable` when `is_active` flips, else `update`.
    pub async fn update_nav_app(
        &mut self,
        slug: &str,
        changes: &AppChanges<'_>,
        actor: Uuid,
    ) -> Result<Option<AdminApp>, StoreError> {
        self.lock_navigation_admin().await?;
        let Some(before) = self.admin_app(slug).await? else {
            return Ok(None);
        };
        let label = changes.label.unwrap_or(&before.label);
        let icon = changes.icon.unwrap_or(before.icon.as_deref());
        let active = changes.is_active.unwrap_or(before.is_active);
        if label == before.label && icon == before.icon.as_deref() && active == before.is_active {
            return Ok(Some(before));
        }
        sqlx::query(
            "UPDATE meta_apps SET label = $2, icon = $3, is_active = $4, updated_at = now() \
             WHERE slug = $1",
        )
        .bind(slug)
        .bind(label)
        .bind(icon)
        .bind(active)
        .execute(&mut **self)
        .await?;
        let after = self
            .admin_app(slug)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;
        let action = activation_action(before.is_active, after.is_active);
        self.audit_nav(
            actor,
            action,
            "app",
            slug,
            Some(&before.snapshot()),
            Some(&after.snapshot()),
        )
        .await?;
        Ok(Some(after))
    }
}

fn app_with(a: AppRecord, tabs: Vec<AdminTab>) -> AdminApp {
    AdminApp {
        slug: a.slug,
        label: a.label,
        icon: a.icon,
        module_key: a.module_key,
        licensed: a.licensed,
        sort_order: a.sort_order,
        is_active: a.is_active,
        is_system: a.is_system,
        created_at: a.created_at,
        updated_at: a.updated_at,
        tabs,
    }
}

fn activation_action(before: bool, after: bool) -> &'static str {
    match (before, after) {
        (true, false) => "disable",
        (false, true) => "enable",
        _ => "update",
    }
}

impl TenantTx {
    /// Creates a tab at the end of an app. An object tab (`object_api_name`) must name an existing
    /// active object and gives every set that reads it `visible` on `tab.<app>.<tab>` (S17); any
    /// other tab gives it to every `setup:manage` set. Once, no back-fill. Audited.
    pub async fn create_nav_tab(
        &mut self,
        app_slug: &str,
        tab: &NewTab<'_>,
        actor: Uuid,
    ) -> Result<CreateTab, StoreError> {
        self.lock_navigation_admin().await?;
        let app_id: Option<Uuid> = sqlx::query_scalar("SELECT id FROM meta_apps WHERE slug = $1")
            .bind(app_slug)
            .fetch_optional(&mut **self)
            .await?;
        let Some(app_id) = app_id else {
            return Ok(CreateTab::AppNotFound);
        };
        if let Some(key) = tab.module_key
            && !self.tenant_has_module(key).await?
        {
            return Ok(CreateTab::ModuleNotLicensed);
        }
        let object_id: Option<Uuid> = match tab.object_api_name {
            Some(api_name) => {
                let found: Option<(Uuid, bool)> = sqlx::query_as(
                    "SELECT id, is_active FROM object_definitions WHERE api_name = $1",
                )
                .bind(api_name)
                .fetch_optional(&mut **self)
                .await?;
                match found {
                    Some((id, true)) => Some(id),
                    _ => return Ok(CreateTab::InvalidObject),
                }
            }
            None => None,
        };
        let created: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO meta_tabs \
               (id, tenant_id, app_id, slug, label, icon, component_key, object_id, config, sort_order, module_key) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text::jsonb, \
                     (SELECT COALESCE(max(sort_order) + $10, 0) FROM meta_tabs WHERE app_id = $3), $11) \
             ON CONFLICT ON CONSTRAINT meta_tabs_slug_unique DO NOTHING RETURNING id",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(app_id)
        .bind(tab.slug)
        .bind(tab.label)
        .bind(tab.icon)
        .bind(tab.component_key)
        .bind(object_id)
        .bind(tab.config.to_string())
        .bind(ORDER_STEP)
        .bind(tab.module_key)
        .fetch_optional(&mut **self)
        .await?;
        if created.is_none() {
            return Ok(CreateTab::Duplicate);
        }
        let key = format!("{app_slug}.{}", tab.slug);
        match object_id {
            Some(id) => self.grant_object_readers(id, &key).await?,
            None => {
                self.grant_setup_managers("tab", &key, ActionMask::of(&[Action::Visible]))
                    .await?
            }
        }
        let row = self
            .admin_tab(app_slug, tab.slug)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;
        self.audit_nav(actor, "create", "tab", &key, None, Some(&row.snapshot()))
            .await?;
        Ok(CreateTab::Created(Box::new(row)))
    }

    /// Edits a tab like [`Self::update_nav_app`] (plus component key and config).
    pub async fn update_nav_tab(
        &mut self,
        app_slug: &str,
        tab_slug: &str,
        changes: &TabChanges<'_>,
        actor: Uuid,
    ) -> Result<UpdateTab, StoreError> {
        self.lock_navigation_admin().await?;
        let app_exists: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM meta_apps WHERE slug = $1)")
                .bind(app_slug)
                .fetch_one(&mut **self)
                .await?;
        if !app_exists {
            return Ok(UpdateTab::AppNotFound);
        }
        let Some(before) = self.admin_tab(app_slug, tab_slug).await? else {
            return Ok(UpdateTab::TabNotFound);
        };
        let label = changes.label.unwrap_or(&before.label);
        let icon = changes.icon.unwrap_or(before.icon.as_deref());
        let component = changes
            .component_key
            .unwrap_or(before.component_key.as_deref());
        let config = changes.config.unwrap_or(&before.config);
        let active = changes.is_active.unwrap_or(before.is_active);
        if component.is_none() && before.object_api_name.is_none() {
            return Ok(UpdateTab::NoContent);
        }
        if label == before.label
            && icon == before.icon.as_deref()
            && component == before.component_key.as_deref()
            && *config == before.config
            && active == before.is_active
        {
            return Ok(UpdateTab::Updated(Box::new(before)));
        }
        sqlx::query(
            "UPDATE meta_tabs SET label = $3, icon = $4, component_key = $5, \
                    config = $6::text::jsonb, is_active = $7, updated_at = now() \
             WHERE slug = $2 AND app_id = (SELECT id FROM meta_apps WHERE slug = $1)",
        )
        .bind(app_slug)
        .bind(tab_slug)
        .bind(label)
        .bind(icon)
        .bind(component)
        .bind(config.to_string())
        .bind(active)
        .execute(&mut **self)
        .await?;
        let after = self
            .admin_tab(app_slug, tab_slug)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;
        let key = format!("{app_slug}.{tab_slug}");
        let action = activation_action(before.is_active, after.is_active);
        self.audit_nav(
            actor,
            action,
            "tab",
            &key,
            Some(&before.snapshot()),
            Some(&after.snapshot()),
        )
        .await?;
        Ok(UpdateTab::Updated(Box::new(after)))
    }

    /// Reorders every app: `slugs` must be exactly the current slugs (inactive ones too). A list in
    /// the current order writes nothing. Audited with the lists before and after.
    pub async fn reorder_nav_apps(
        &mut self,
        slugs: &[String],
        actor: Uuid,
    ) -> Result<Reorder<Vec<AdminApp>>, StoreError> {
        self.lock_navigation_admin().await?;
        let current: Vec<String> =
            sqlx::query_scalar("SELECT slug FROM meta_apps ORDER BY sort_order, slug")
                .fetch_all(&mut **self)
                .await?;
        if let Some(m) = order_mismatch(&current, slugs) {
            return Ok(Reorder::Mismatch(m));
        }
        if current != slugs {
            sqlx::query(
                "UPDATE meta_apps a SET sort_order = v.ord, updated_at = now() \
                 FROM unnest($1::text[], $2::int[]) AS v(slug, ord) WHERE a.slug = v.slug",
            )
            .bind(slugs)
            .bind(orders(slugs.len()))
            .execute(&mut **self)
            .await?;
            let (before, after) = (json!({ "slugs": current }), json!({ "slugs": slugs }));
            self.audit_nav(
                actor,
                "reorder",
                "app_order",
                "*",
                Some(&before),
                Some(&after),
            )
            .await?;
        }
        Ok(Reorder::Done(self.admin_navigation().await?))
    }

    /// Reorders the tabs of one app like [`Self::reorder_nav_apps`].
    pub async fn reorder_nav_tabs(
        &mut self,
        app_slug: &str,
        slugs: &[String],
        actor: Uuid,
    ) -> Result<Reorder<AdminApp>, StoreError> {
        self.lock_navigation_admin().await?;
        if self.admin_app(app_slug).await?.is_none() {
            return Ok(Reorder::AppNotFound);
        }
        let current: Vec<String> = self
            .nav_tabs(Some(app_slug))
            .await?
            .into_iter()
            .map(|t| t.slug)
            .collect();
        if let Some(m) = order_mismatch(&current, slugs) {
            return Ok(Reorder::Mismatch(m));
        }
        if current != slugs {
            sqlx::query(
                "UPDATE meta_tabs t SET sort_order = v.ord, updated_at = now() \
                 FROM unnest($2::text[], $3::int[]) AS v(slug, ord) \
                 WHERE t.slug = v.slug AND t.app_id = (SELECT id FROM meta_apps WHERE slug = $1)",
            )
            .bind(app_slug)
            .bind(slugs)
            .bind(orders(slugs.len()))
            .execute(&mut **self)
            .await?;
            let (before, after) = (json!({ "slugs": current }), json!({ "slugs": slugs }));
            self.audit_nav(
                actor,
                "reorder",
                "tab_order",
                app_slug,
                Some(&before),
                Some(&after),
            )
            .await?;
        }
        let app = self
            .admin_app(app_slug)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;
        Ok(Reorder::Done(app))
    }
}

/// `0, 10, 20, ...` for a list of `n` slugs.
fn orders(n: usize) -> Vec<i32> {
    (0..n as i32).map(|i| i * ORDER_STEP).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn an_order_list_must_be_exactly_the_current_slugs() {
        let current = v(&["a", "b", "c"]);
        assert_eq!(order_mismatch(&current, &v(&["c", "a", "b"])), None);
        let m = order_mismatch(&current, &v(&["a", "a", "x"])).unwrap();
        assert_eq!(
            (m.duplicates, m.unknown, m.missing),
            (vec![1], vec![2], v(&["b", "c"]))
        );
        let m = order_mismatch(&current, &v(&["a", "b"])).unwrap();
        assert_eq!(m.missing, v(&["c"]));
        assert!(order_mismatch(&current, &[]).is_some());
    }
}
