//! The AI usage ledger as a suite left it: what each answered call stored.

use uuid::Uuid;

/// `(app, person, model, tokens in, tokens out, micro-USD, whether the cost was reported)`.
pub(crate) type Spent = (Option<String>, Option<Uuid>, String, i32, i32, i64, bool);

/// The database's clock: the mark to read the rows written after it.
pub(crate) async fn mark(pool: &sqlx::PgPool) -> chrono::DateTime<chrono::Utc> {
    sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(pool)
        .await
        .unwrap()
}

/// The rows of one source of the tenant `slug` written after `mark`, oldest first.
pub(crate) async fn since(
    pool: &sqlx::PgPool,
    slug: &str,
    source: &str,
    mark: chrono::DateTime<chrono::Utc>,
) -> Vec<Spent> {
    sqlx::query_as(
        "SELECT l.spend_app, l.user_id, l.model, l.tokens_in, l.tokens_out, l.cost_micro_usd, l.cost_known \
         FROM ai_usage_ledger l JOIN tenants t ON t.id = l.tenant_id \
         WHERE t.slug = $1 AND l.source = $2 AND l.created_at > $3 ORDER BY l.created_at, l.id",
    )
    .bind(slug)
    .bind(source)
    .bind(mark)
    .fetch_all(pool)
    .await
    .unwrap()
}
