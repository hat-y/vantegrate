//! Postgres access layer. Handlers never run SQL: every tenant-scoped query goes through
//! [`Store::begin_tenant`], which opens a transaction and sets `app.tenant_id` (RLS) first.

pub mod seed;

use std::ops::{Deref, DerefMut};

use sqlx::postgres::{PgConnection, PgPoolOptions};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;
use vantegrate_core_types::TenantContext;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("database error: {0}")]
    Db(#[from] sqlx::Error),
    #[error("migration error: {0}")]
    Migrate(#[from] sqlx::migrate::MigrateError),
}

/// New primary key. IDs are UUIDv7 generated in Rust (Postgres 17 has no `uuidv7()`).
pub fn new_id() -> Uuid {
    Uuid::now_v7()
}

#[derive(Clone)]
pub struct Store {
    pool: PgPool,
}

impl Store {
    pub async fn connect(database_url: &str, max_connections: u32) -> Result<Self, StoreError> {
        let pool = PgPoolOptions::new()
            .max_connections(max_connections)
            .acquire_timeout(std::time::Duration::from_secs(5))
            .connect(database_url)
            .await?;
        Ok(Self { pool })
    }

    /// Applies `backend/migrations`. Must run as the owner role, never as the app role.
    pub async fn migrate(&self) -> Result<(), StoreError> {
        sqlx::migrate!("../../migrations").run(&self.pool).await?;
        Ok(())
    }

    /// Readiness probe: a round trip to the database.
    pub async fn ping(&self) -> Result<(), StoreError> {
        sqlx::query("SELECT 1").execute(&self.pool).await?;
        Ok(())
    }

    /// Resolves an *active* tenant by slug. `tenants` is the one table without RLS.
    pub async fn find_active_tenant(
        &self,
        slug: &str,
    ) -> Result<Option<TenantContext>, StoreError> {
        let row: Option<(Uuid, String)> =
            sqlx::query_as("SELECT id, slug FROM tenants WHERE slug = $1 AND is_active")
                .bind(slug)
                .fetch_optional(&self.pool)
                .await?;
        Ok(row.map(|(id, slug)| TenantContext { id, slug }))
    }

    /// The only way to run tenant-scoped SQL: opens a transaction and executes
    /// `set_config('app.tenant_id', <tenant>, true)` (= `SET LOCAL`) before returning it, so the
    /// setting dies with the transaction and cannot leak through the pool. Dropping without
    /// [`TenantTx::commit`] rolls back.
    pub async fn begin_tenant(&self, tenant: &TenantContext) -> Result<TenantTx, StoreError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(tenant.id.to_string())
            .execute(&mut *tx)
            .await?;
        Ok(TenantTx { tx })
    }
}

/// A transaction already bound to one tenant. Use it as a `&mut PgConnection` executor.
pub struct TenantTx {
    tx: Transaction<'static, Postgres>,
}

impl TenantTx {
    pub async fn commit(self) -> Result<(), StoreError> {
        self.tx.commit().await?;
        Ok(())
    }
}

impl Deref for TenantTx {
    type Target = PgConnection;
    fn deref(&self) -> &PgConnection {
        &self.tx
    }
}

impl DerefMut for TenantTx {
    fn deref_mut(&mut self) -> &mut PgConnection {
        &mut self.tx
    }
}
