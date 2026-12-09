//! Module licences (T35, migration 0019, ADR-0001 D41). Reads work for the app role (the guard,
//! `/me`, the navigation); [`TenantTx::license_modules`] is the provisioning write and needs the
//! owner role (the app role has SELECT only: a tenant cannot licence itself).

use crate::{StoreError, TenantTx};

impl TenantTx {
    /// Keys of the modules this tenant is licensed for, sorted.
    pub async fn tenant_modules(&mut self) -> Result<Vec<String>, StoreError> {
        Ok(
            sqlx::query_scalar("SELECT module_key FROM tenant_modules ORDER BY module_key")
                .fetch_all(&mut **self)
                .await?,
        )
    }

    pub async fn tenant_has_module(&mut self, key: &str) -> Result<bool, StoreError> {
        Ok(
            sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM tenant_modules WHERE module_key = $1)",
            )
            .bind(key)
            .fetch_one(&mut **self)
            .await?,
        )
    }

    /// Licenses `keys` to this tenant (idempotent: a licensed module keeps its `enabled_at`).
    /// Owner role only. An unknown key fails on the table CHECK.
    pub async fn license_modules(&mut self, keys: &[&str]) -> Result<(), StoreError> {
        for key in keys {
            sqlx::query(
                "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, $2) \
                 ON CONFLICT DO NOTHING",
            )
            .bind(self.tenant_id)
            .bind(key)
            .execute(&mut **self)
            .await?;
        }
        Ok(())
    }
}
