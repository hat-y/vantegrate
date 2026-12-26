//! The AI spend of each application and its monthly cap (T26, `ai_app_caps`).
//!
//! The month is the Buenos Aires calendar month, like every VantiOS limit. `vantios` is every
//! spend that is neither Arconte's nor Sellium's.

use chrono::Utc;
use uuid::Uuid;

use crate::vantios::month_start;
use crate::{StoreError, TenantTx};

/// The app of a ledger row: the one it was stored with (0096), else its run's (the run context's
/// label, else the thread's slug), lower-cased. The only definition; goes with [`LEDGER`].
pub(crate) const ROW_APP: &str =
    "COALESCE(l.spend_app, lower(btrim(COALESCE(NULLIF(btrim(c.app_label), ''), t.app_slug))))";
pub(crate) const LEDGER: &str = "ai_usage_ledger l \
     LEFT JOIN ai_run_contexts c ON c.run_id = l.run_id AND c.tenant_id = l.tenant_id \
     LEFT JOIN ai_threads t ON t.id = c.thread_id AND t.tenant_id = c.tenant_id";

/// The month's rows (`$1` = its first instant) with the scope each one counts for.
fn month_by_scope() -> String {
    format!(
        "(SELECT CASE WHEN {ROW_APP} IN ('arconte', 'sellium') THEN {ROW_APP} ELSE 'vantios' END \
            AS scope, l.source, l.cost_known, l.cost_micro_usd, l.created_at \
          FROM {LEDGER} WHERE l.created_at >= $1) m"
    )
}

#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct AiAppCap {
    pub cap_cents: i32,
    pub warn_at_percent: i16,
    /// `warn` or `pause`.
    pub on_limit: String,
}

/// This month's uses of one scope, source and Buenos Aires day.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct AiSpendRow {
    pub scope: String,
    pub source: String,
    /// `YYYY-MM-DD`.
    pub day: String,
    pub uses: i64,
    pub unknown_cost_uses: i64,
    pub cost_micro_usd: i64,
}

impl TenantTx {
    /// The whole month in one statement, so the figures of a page add up. Oldest day first.
    pub async fn ai_spend_month(&mut self) -> Result<Vec<AiSpendRow>, StoreError> {
        let sql = format!(
            "SELECT scope, source, \
                    to_char((created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, \
                            'YYYY-MM-DD') AS day, \
                    COUNT(*)::bigint AS uses, \
                    COUNT(*) FILTER (WHERE NOT cost_known)::bigint AS unknown_cost_uses, \
                    SUM(cost_micro_usd)::bigint AS cost_micro_usd \
             FROM {} GROUP BY scope, source, day ORDER BY day, scope, source",
            month_by_scope()
        );
        Ok(sqlx::query_as(&sql)
            .bind(month_start(Utc::now()))
            .fetch_all(&mut **self)
            .await?)
    }

    /// Whether the application's own cap stops its AI: it is set to pause and this month's spend
    /// of the scope reached it. The general cap is not asked here.
    pub async fn ai_app_stopped(&mut self, scope: &str) -> Result<bool, StoreError> {
        let Some(cap) = self.ai_app_cap(scope).await? else {
            return Ok(false);
        };
        if cap.on_limit != "pause" {
            return Ok(false);
        }
        let sql = format!(
            "SELECT COALESCE(SUM(cost_micro_usd), 0)::bigint FROM {} WHERE scope = $2",
            month_by_scope()
        );
        let spent: i64 = sqlx::query_scalar(&sql)
            .bind(month_start(Utc::now()))
            .bind(scope)
            .fetch_one(&mut **self)
            .await?;
        Ok(spent >= i64::from(cap.cap_cents) * 10_000)
    }

    /// Whether a model call of the assistant's turn `turn` is already in the ledger. The time bound
    /// is the index's; a turn never lasts that long.
    pub async fn ai_chat_turn_recorded(&mut self, turn: Uuid) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM ai_usage_ledger WHERE tenant_id = $1 \
                 AND created_at > clock_timestamp() - interval '1 day' \
                 AND run_id = $2 AND source IN ('chat_bot', 'assistant_test'))",
        )
        .bind(self.tenant_id)
        .bind(turn)
        .fetch_one(&mut **self)
        .await?)
    }

    pub async fn ai_app_cap(&mut self, app: &str) -> Result<Option<AiAppCap>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT cap_cents, warn_at_percent, on_limit FROM ai_app_caps WHERE app = $1",
        )
        .bind(app)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Every cap of the tenant, by app.
    pub async fn ai_app_caps(&mut self) -> Result<Vec<(String, AiAppCap)>, StoreError> {
        let rows: Vec<(String, i32, i16, String)> = sqlx::query_as(
            "SELECT app, cap_cents, warn_at_percent, on_limit FROM ai_app_caps ORDER BY app",
        )
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(app, cap_cents, warn_at_percent, on_limit)| {
                let cap = AiAppCap {
                    cap_cents,
                    warn_at_percent,
                    on_limit,
                };
                (app, cap)
            })
            .collect())
    }

    /// Creates or replaces the cap of one application.
    pub async fn put_ai_app_cap(
        &mut self,
        app: &str,
        cap: &AiAppCap,
        updated_by: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO ai_app_caps (tenant_id, app, cap_cents, warn_at_percent, on_limit, \
                 updated_by) VALUES ($1, $2, $3, $4, $5, $6) \
             ON CONFLICT (tenant_id, app) DO UPDATE SET cap_cents = EXCLUDED.cap_cents, \
                 warn_at_percent = EXCLUDED.warn_at_percent, on_limit = EXCLUDED.on_limit, \
                 updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()",
        )
        .bind(self.tenant_id)
        .bind(app)
        .bind(cap.cap_cents)
        .bind(cap.warn_at_percent)
        .bind(&cap.on_limit)
        .bind(updated_by)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn delete_ai_app_cap(&mut self, app: &str) -> Result<bool, StoreError> {
        let done = sqlx::query("DELETE FROM ai_app_caps WHERE tenant_id = $1 AND app = $2")
            .bind(self.tenant_id)
            .bind(app)
            .execute(&mut **self)
            .await?;
        Ok(done.rows_affected() > 0)
    }
}
