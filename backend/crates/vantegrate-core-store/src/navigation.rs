//! Navigation metadata (T11a, migration 0017, ADR-0001 D39): the core apps every tenant gets and
//! their tabs. Seeding is idempotent and never overwrites an existing app or tab; when it creates
//! one, every permission set holding `setup:manage` gets it `visible` (like the object default of
//! T29), so an administrator who later removes the access does not get it back on the next seed.

use uuid::Uuid;
use vantegrate_core_types::grants::{Action, ActionMask};

use crate::{StoreError, TenantTx, new_id};

/// A core tab: a frontend component, an object (its api name), or both.
struct CoreTab {
    slug: &'static str,
    label: &'static str,
    component_key: Option<&'static str>,
    object: Option<&'static str>,
}

struct CoreApp {
    slug: &'static str,
    label: &'static str,
    icon: &'static str,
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
    }
}

/// Sellium (S7: core product) and Arconte, as the frontend declared them statically before T11.
const CORE_APPS: &[CoreApp] = &[
    CoreApp {
        slug: "sellium",
        label: "Sellium",
        icon: "chat_bubble",
        tabs: &[
            tab(
                "chat-console",
                "Chat Console",
                "SelliumChatConsolePage",
                None,
            ),
            tab("customers", "Clientes", "CustomerPage", Some("Customer")),
            tab("products", "Productos", "ProductPage", Some("Product")),
            tab("categories", "Categorías", "CategoryPage", Some("Category")),
            tab("orders", "Pedidos", "OrderPage", Some("Order")),
        ],
    },
    CoreApp {
        slug: "arconte",
        label: "Arconte",
        icon: "arconte",
        tabs: &[tab("process", "Procesar", "ArconteProcessPage", None)],
    },
];

impl TenantTx {
    /// Creates the core apps and tabs this tenant does not have yet (builtin objects must exist:
    /// call after `seed_builtin_objects`).
    pub async fn seed_core_navigation(&mut self) -> Result<(), StoreError> {
        let visible = ActionMask::of(&[Action::Visible]);
        for (i, app) in CORE_APPS.iter().enumerate() {
            let created: Option<Uuid> = sqlx::query_scalar(
                "INSERT INTO meta_apps (id, tenant_id, slug, label, icon, sort_order, is_system) \
                 VALUES ($1, $2, $3, $4, $5, $6, true) \
                 ON CONFLICT ON CONSTRAINT meta_apps_slug_unique DO NOTHING RETURNING id",
            )
            .bind(new_id())
            .bind(self.tenant_id)
            .bind(app.slug)
            .bind(app.label)
            .bind(app.icon)
            .bind(i as i32 * 10)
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
                       (id, tenant_id, app_id, slug, label, component_key, object_id, sort_order, is_system) \
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true) \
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
                .fetch_optional(&mut **self)
                .await?;
                // Object tabs are gated by the object's `read` (T11b); component tabs by a grant.
                if created.is_some() && t.object.is_none() {
                    let key = format!("{}.{}", app.slug, t.slug);
                    self.grant_setup_managers("tab", &key, visible).await?;
                }
            }
        }
        Ok(())
    }

    /// Adds `mask` on `(resource_type, resource_key)` to every set holding `setup:manage` that has
    /// no grant on it yet (never widens or narrows an existing one).
    async fn grant_setup_managers(
        &mut self,
        resource_type: &str,
        resource_key: &str,
        mask: ActionMask,
    ) -> Result<(), StoreError> {
        for (set_id, _) in self.setup_manager_sets().await? {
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
        }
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
    pub tab_slug: Option<String>,
    pub tab_label: Option<String>,
    pub tab_icon: Option<String>,
    pub component_key: Option<String>,
    pub config: Option<String>,
    pub tab_sort: Option<i32>,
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
                    a.sort_order AS app_sort, t.slug AS tab_slug, t.label AS tab_label, \
                    t.icon AS tab_icon, t.component_key, t.config::text AS config, \
                    t.sort_order AS tab_sort, o.api_name AS object_api_name, \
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
