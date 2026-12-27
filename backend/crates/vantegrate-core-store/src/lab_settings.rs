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
    /// The most one test may cost.
    pub max_test_cents: i32,
    /// Points of quality accepted to risk for a cheaper model.
    pub margin_points: i16,
}

impl Default for LabSettings {
    fn default() -> Self {
        Self {
            monthly_cap_cents: 4_000,
            warn_at_percent: 80,
            credential: None,
            max_test_cents: 500,
            margin_points: 10,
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
            "SELECT monthly_cap_cents, warn_at_percent, credential, max_test_cents, margin_points \
             FROM lab_settings WHERE tenant_id = $1",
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
                 updated_by, max_test_cents, margin_points) VALUES ($1, $2, $3, $4, $5, $6, $7) \
             ON CONFLICT (tenant_id) DO UPDATE SET \
                 monthly_cap_cents = EXCLUDED.monthly_cap_cents, \
                 warn_at_percent = EXCLUDED.warn_at_percent, credential = EXCLUDED.credential, \
                 max_test_cents = EXCLUDED.max_test_cents, margin_points = EXCLUDED.margin_points, \
                 updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()",
        )
        .bind(self.tenant_id)
        .bind(settings.monthly_cap_cents)
        .bind(settings.warn_at_percent)
        .bind(&settings.credential)
        .bind(updated_by)
        .bind(settings.max_test_cents)
        .bind(settings.margin_points)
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

    /// The median `(input, output)` tokens of the document readings `model` has done, the tests of
    /// the Laboratory among them.
    pub async fn lab_median_reading_tokens(
        &mut self,
        model: &str,
    ) -> Result<Option<(i64, i64)>, StoreError> {
        self.show_lab_rows("on").await?;
        let found: (Option<i64>, Option<i64>) = sqlx::query_as(
            "SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY tokens_in)::int8, \
                    percentile_cont(0.5) WITHIN GROUP (ORDER BY tokens_out)::int8 \
             FROM ai_usage_ledger \
             WHERE tenant_id = $1 AND model = $2 AND tokens_in > 0 \
               AND source IN ('arconte_read', 'arconte_test', 'lab_test') AND spend_app = 'arconte'",
        )
        .bind(self.tenant_id)
        .bind(model)
        .fetch_one(&mut **self)
        .await?;
        self.show_lab_rows("off").await?;
        Ok(found.0.zip(found.1))
    }

    async fn show_lab_rows(&mut self, on: &str) -> Result<(), StoreError> {
        sqlx::query("SELECT set_config('app.ai_lab', $1, true)")
            .bind(on)
            .execute(&mut **self)
            .await?;
        Ok(())
    }
}
