//! Tenant settings (T59, migration 0025, ADR-0001 D51): the default currency. One row per tenant,
//! created by the first change; a tenant without a row has [`DEFAULT_CURRENCY`].

use serde_json::json;
use uuid::Uuid;
use vantegrate_core_types::settings::{DEFAULT_BOT_ENVIRONMENT, DEFAULT_CURRENCY};

use crate::setup_audit::SetupAuditEntry;
use crate::{StoreError, TenantTx};

const SECTION: &str = "settings";

impl TenantTx {
    /// The tenant default currency (`ARS` when it never chose one).
    pub async fn default_currency(&mut self) -> Result<String, StoreError> {
        let stored: Option<String> =
            sqlx::query_scalar("SELECT default_currency FROM tenant_settings")
                .fetch_optional(&mut **self)
                .await?;
        Ok(stored.unwrap_or_else(|| DEFAULT_CURRENCY.to_string()))
    }

    /// Sets the default currency (already validated by the caller). A change writes the row and
    /// one `setup_audit_trail` row (before/after) in this transaction; setting the value the
    /// tenant already has writes nothing. Returns whether anything changed. Serialized per tenant
    /// so the audited "before" is the value this write replaced.
    pub async fn set_default_currency(
        &mut self,
        currency: &str,
        actor: Uuid,
    ) -> Result<bool, StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('tenant-settings:' || $1::text, 0))",
        )
        .bind(self.tenant_id.to_string())
        .execute(&mut **self)
        .await?;
        let before = self.default_currency().await?;
        if before == currency {
            return Ok(false);
        }
        sqlx::query(
            "INSERT INTO tenant_settings (tenant_id, default_currency) VALUES ($1, $2) \
             ON CONFLICT (tenant_id) DO UPDATE \
             SET default_currency = EXCLUDED.default_currency, updated_at = now()",
        )
        .bind(self.tenant_id)
        .bind(currency)
        .execute(&mut **self)
        .await?;
        let (old, new) = (
            json!({ "currency": before }),
            json!({ "currency": currency }),
        );
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "update",
            section: SECTION,
            target_type: "setting",
            target_key: "default_currency",
            before: Some(&old),
            after: Some(&new),
        })
        .await?;
        Ok(true)
    }

    /// The `entorno` sent to the tenant's bot (`prod` when it never chose one).
    pub async fn bot_environment(&mut self) -> Result<String, StoreError> {
        let stored: Option<String> =
            sqlx::query_scalar("SELECT bot_environment FROM tenant_settings")
                .fetch_optional(&mut **self)
                .await?;
        Ok(stored.unwrap_or_else(|| DEFAULT_BOT_ENVIRONMENT.to_string()))
    }

    /// Sets the bot environment (already validated). Same contract as
    /// [`TenantTx::set_default_currency`]: a change writes the row and one audit row, the current
    /// value writes nothing. Returns whether anything changed.
    pub async fn set_bot_environment(
        &mut self,
        environment: &str,
        actor: Uuid,
    ) -> Result<bool, StoreError> {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('tenant-settings:' || $1::text, 0))",
        )
        .bind(self.tenant_id.to_string())
        .execute(&mut **self)
        .await?;
        let before = self.bot_environment().await?;
        if before == environment {
            return Ok(false);
        }
        sqlx::query(
            "INSERT INTO tenant_settings (tenant_id, bot_environment) VALUES ($1, $2) \
             ON CONFLICT (tenant_id) DO UPDATE \
             SET bot_environment = EXCLUDED.bot_environment, updated_at = now()",
        )
        .bind(self.tenant_id)
        .bind(environment)
        .execute(&mut **self)
        .await?;
        let (old, new) = (
            json!({ "environment": before }),
            json!({ "environment": environment }),
        );
        self.insert_setup_audit(&SetupAuditEntry {
            actor,
            action: "update",
            section: SECTION,
            target_type: "setting",
            target_key: "bot_environment",
            before: Some(&old),
            after: Some(&new),
        })
        .await?;
        Ok(true)
    }
}
