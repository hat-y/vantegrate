//! Postgres access layer: every query runs inside a transaction with `SET LOCAL app.tenant_id`.
