//! The Laboratory's own money (L2, migration 0106): its settings and what its tests cost.

use chrono::Utc;
use uuid::Uuid;

use crate::vantios::month_start;
use crate::{StoreError, TenantTx};

#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct LabSettings {
    pub monthly_cap_cents: i32,
    pub warn_at_percent: i16,
    /// `provider` of the external credential that pays; `None` = the key the company uses.
    pub credential: Option<String>,
}

impl Default for LabSettings {
    fn default() -> Self {
        Self {
            monthly_cap_cents: 4_000,
            warn_at_percent: 80,
            credential: None,
        }
    }
}

/// The tests of this Buenos Aires month.
#[derive(Debug, Clone, Default, PartialEq, Eq, sqlx::FromRow)]
pub struct LabMonth {
    pub cost_micro_usd: i64,
    /// Uses that came without a cost: they add nothing to `cost_micro_usd`.
    pub unknown_cost_uses: i64,
}

impl TenantTx {
    pub async fn lab_settings(&mut self) -> Result<LabSettings, StoreError> {
        let saved = sqlx::query_as(
            "SELECT monthly_cap_cents, warn_at_percent, credential FROM lab_settings \
             WHERE tenant_id = $1",
        )
        .bind(self.tenant_id)
        .fetch_optional(&mut **self)
        .await?;
        Ok(saved.unwrap_or_default())
    }

    pub async fn put_lab_settings(
        &mut self,
        settings: &LabSettings,
        updated_by: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO lab_settings (tenant_id, monthly_cap_cents, warn_at_percent, credential, \
                 updated_by) VALUES ($1, $2, $3, $4, $5) \
             ON CONFLICT (tenant_id) DO UPDATE SET \
                 monthly_cap_cents = EXCLUDED.monthly_cap_cents, \
                 warn_at_percent = EXCLUDED.warn_at_percent, credential = EXCLUDED.credential, \
                 updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()",
        )
        .bind(self.tenant_id)
        .bind(settings.monthly_cap_cents)
        .bind(settings.warn_at_percent)
        .bind(&settings.credential)
        .bind(updated_by)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The only query that sees the rows of the Laboratory (policy `lab_rows_apart`), and it hides
    /// them again: what the transaction reads next is the company's.
    pub async fn lab_month(&mut self) -> Result<LabMonth, StoreError> {
        self.show_lab_rows("on").await?;
        let month = sqlx::query_as(
            "SELECT COALESCE(SUM(cost_micro_usd), 0)::bigint AS cost_micro_usd, \
                    COUNT(*) FILTER (WHERE NOT cost_known)::bigint AS unknown_cost_uses \
             FROM ai_usage_ledger \
             WHERE tenant_id = $1 AND source = 'lab_test' AND created_at >= $2",
        )
        .bind(self.tenant_id)
        .bind(month_start(Utc::now()))
        .fetch_one(&mut **self)
        .await?;
        self.show_lab_rows("off").await?;
        Ok(month)
    }

    async fn show_lab_rows(&mut self, on: &str) -> Result<(), StoreError> {
        sqlx::query("SELECT set_config('app.ai_lab', $1, true)")
            .bind(on)
            .execute(&mut **self)
            .await?;
        Ok(())
    }
}
