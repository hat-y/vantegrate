//! Monthly AI caps set the way Setup would leave them, for the suites of the calls they stop.
//! Always end with [`forget`]: the other tests of the tenant expect no cap of their own.

// Shared by several test targets; each uses a subset of the helpers.
#![allow(dead_code)]

use sqlx::PgPool;

/// The cap of one application (`arconte`, `sellium` or `vantios`) of the tenant `slug`.
pub(crate) async fn app_cap(pool: &PgPool, slug: &str, app: &str, cents: i32, on_limit: &str) {
    sqlx::query(
        "INSERT INTO ai_app_caps (tenant_id, app, cap_cents, warn_at_percent, on_limit, updated_by) \
         SELECT t.id, $2, $3, 80, $4, u.id FROM tenants t JOIN users u ON u.tenant_id = t.id \
         WHERE t.slug = $1 ORDER BY u.id LIMIT 1 \
         ON CONFLICT (tenant_id, app) DO UPDATE SET cap_cents = $3, on_limit = $4",
    )
    .bind(slug)
    .bind(app)
    .bind(cents)
    .bind(on_limit)
    .execute(pool)
    .await
    .unwrap();
}

/// The general cap of the tenant `slug`.
pub(crate) async fn general_cap(pool: &PgPool, slug: &str, cents: i64, policy: &str) {
    sqlx::query(
        "INSERT INTO ai_tenant_settings (tenant_id, monthly_budget_cents, cap_policy) \
         SELECT id, $2, $3 FROM tenants WHERE slug = $1 \
         ON CONFLICT (tenant_id) DO UPDATE SET monthly_budget_cents = $2, cap_policy = $3",
    )
    .bind(slug)
    .bind(cents)
    .bind(policy)
    .execute(pool)
    .await
    .unwrap();
}

/// No app cap and no saved general settings.
pub(crate) async fn forget(pool: &PgPool, slug: &str) {
    for table in ["ai_app_caps", "ai_tenant_settings"] {
        sqlx::query(&format!(
            "DELETE FROM {table} WHERE tenant_id = (SELECT id FROM tenants WHERE slug = $1)"
        ))
        .bind(slug)
        .execute(pool)
        .await
        .unwrap();
    }
}
