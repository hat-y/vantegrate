//! Dev/test seed: two tenants with one user each, the SAME email in both (S11/S12 check).
//! Run as the owner role (the app role cannot write `tenants`). Idempotent.

use crate::{Store, StoreError, new_id};
use sqlx::Row;
use uuid::Uuid;

pub const SEED_EMAIL: &str = "admin@example.test";

const TENANTS: [(&str, &str, &str); 2] = [
    ("acme", "Acme Corp", "Acme Admin"),
    ("globex", "Globex Corp", "Globex Admin"),
];

pub async fn dev(store: &Store, password_hash: &str) -> Result<(), StoreError> {
    for (slug, name, display_name) in TENANTS {
        let tenant_id: Uuid = sqlx::query(
            "INSERT INTO tenants (id, slug, name) VALUES ($1, $2, $3) \
             ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id",
        )
        .bind(new_id())
        .bind(slug)
        .bind(name)
        .fetch_one(&store.pool)
        .await?
        .get("id");

        let tenant = vantegrate_core_types::TenantContext {
            id: tenant_id,
            slug: slug.to_string(),
        };
        let mut tx = store.begin_tenant(&tenant).await?;
        sqlx::query(
            "INSERT INTO users (id, tenant_id, email, password_hash, display_name) \
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, lower(email)) DO NOTHING",
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(SEED_EMAIL)
        .bind(password_hash)
        .bind(display_name)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
    }
    Ok(())
}
