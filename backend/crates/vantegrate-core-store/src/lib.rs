//! Postgres access layer. Handlers never run SQL: every tenant-scoped query goes through
//! [`Store::begin_tenant`], which opens a transaction and sets `app.tenant_id` (RLS) first.

pub mod ai_usage;
pub mod arconte;
pub mod arconte_console;
pub mod arconte_documents;
pub mod assistant_runtime;
pub mod auth;
pub mod catalog;
pub mod channel_figures;
pub mod channel_integrations;
pub mod channel_sites;
pub mod chat;
pub mod chat_assign;
pub mod chat_block;
pub mod chat_console;
pub mod chat_folders;
pub mod chat_ingest;
pub mod chat_month;
pub mod chat_outbound;
pub mod chat_summary;
pub mod custom_objects;
pub mod duplicates;
pub mod email_mailboxes;
pub mod external_credentials;
pub mod groups;
pub mod jobs;
pub mod lab_cases;
pub mod lab_instructions;
pub mod lab_publications;
pub mod lab_reviews;
pub mod lab_settings;
pub mod lab_tests;
pub mod list_records;
pub mod login_as;
pub mod modules;
pub mod muting;
pub mod navigation;
pub mod orders;
pub mod password_tokens;
pub mod permission_sets;
pub mod platform_reach;
pub mod product_media;
pub mod profile;
pub mod rbac;
pub mod records;
pub mod secrets;
pub mod seed;
pub mod sellium_imports;
pub mod sellium_panel;
pub mod settings;
pub mod setup_audit;
pub mod sharing;
pub mod stock;
pub mod stored_objects;
mod system_admin;
pub mod tenant;
pub mod user_admin;
pub mod user_photos;
pub mod user_sessions;
pub mod vantios;
pub mod vantios_attachments;
pub mod vantios_conversations;
pub mod vantios_knowledge;
pub mod vantios_saved;
pub mod view_preferences;

use std::ops::{Deref, DerefMut};

use sqlx::postgres::{PgConnection, PgPoolOptions};
use sqlx::{PgPool, Postgres, Transaction};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};
use uuid::Uuid;

use tenant::TenantCache;
pub use tenant::TenantContext;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("database error: {0}")]
    Db(#[from] sqlx::Error),
    #[error("email has no canonical form (printable ASCII required)")]
    InvalidEmail,
    #[error("stored grant is not a valid capability: {0}")]
    InvalidGrant(String),
    #[error("system object {0} cannot be seeded: a custom object already owns its capability key")]
    SeedConflict(&'static str),
    #[error("password hashing failed: {0}")]
    PasswordHash(String),
    #[error(
        "tenant '{0}' would be left without an active user holding setup:manage; nothing was written for it"
    )]
    LastSetupManager(String),
    /// A line of another currency than the lines the order already has; nothing was written.
    #[error("the order has lines in {order:?} and the product is in {line}")]
    OrderCurrencyMismatch { order: Vec<String>, line: String },
    #[error("migration error: {0}")]
    Migrate(#[from] sqlx::migrate::MigrateError),
}

/// [`StoreError::is_busy`] of a driver error.
fn is_busy(e: &sqlx::Error) -> bool {
    matches!(e, sqlx::Error::PoolTimedOut)
        || e.as_database_error()
            .and_then(|d| d.code())
            .is_some_and(|c| c == "55P03" || c == "40P01")
}

impl StoreError {
    /// A foreign key rejected the write (SQLSTATE 23503), e.g. a parent deleted concurrently.
    pub fn is_foreign_key_violation(&self) -> bool {
        matches!(self, StoreError::Db(e) if e.as_database_error().and_then(|d| d.code()).as_deref() == Some("23503"))
    }

    /// A unique constraint or index rejected the write (SQLSTATE 23505).
    pub fn is_unique_violation(&self) -> bool {
        matches!(self, StoreError::Db(e) if e.as_database_error().and_then(|d| d.code()).as_deref() == Some("23505"))
    }

    /// The database is busy with somebody else's write: a lock was not had in time (55P03), a
    /// deadlock was broken (40P01) or no pool connection was free. Trying again later works.
    pub fn is_busy(&self) -> bool {
        matches!(self, StoreError::Db(e) if is_busy(e))
    }

    /// Postgres refused a value (SQLSTATE class 22: bad number/date/pattern...), i.e. the request
    /// carried something the statement cannot take; never a server fault.
    pub fn is_data_exception(&self) -> bool {
        matches!(self, StoreError::Db(e) if e.as_database_error()
            .and_then(|d| d.code())
            .is_some_and(|c| c.starts_with("22")))
    }
}

/// New primary key. IDs are UUIDv7 generated in Rust (Postgres 17 has no `uuidv7()`).
pub fn new_id() -> Uuid {
    Uuid::now_v7()
}

#[derive(Clone)]
pub struct Store {
    pool: PgPool,
    tenants: Arc<TenantCache>,
    /// The companies with a large write under way, and how many.
    writing: Arc<Mutex<HashMap<Uuid, usize>>>,
}

/// The longest a request of a company with a large write under way waits for one lock.
const WAIT_BESIDE_A_LARGE_WRITE: Duration = Duration::from_millis(1_800);

/// Held while a large write of a company is under way; see [`Store::large_write`].
pub struct LargeWrite {
    writing: Arc<Mutex<HashMap<Uuid, usize>>>,
    tenant: Uuid,
}

impl Drop for LargeWrite {
    fn drop(&mut self) {
        let mut writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(count) = writing.get_mut(&self.tenant) {
            *count -= 1;
            if *count == 0 {
                writing.remove(&self.tenant);
            }
        }
    }
}

impl Store {
    /// A store whose pool connects at first use: the router can be built without a database.
    pub fn connect_lazy(database_url: &str) -> Result<Self, StoreError> {
        Ok(Self {
            pool: PgPoolOptions::new().connect_lazy(database_url)?,
            tenants: Arc::new(TenantCache::new(Duration::ZERO, 1)),
            writing: Arc::default(),
        })
    }

    pub async fn connect(database_url: &str, max_connections: u32) -> Result<Self, StoreError> {
        let pool = PgPoolOptions::new()
            .max_connections(max_connections)
            .acquire_timeout(std::time::Duration::from_secs(5))
            .connect(database_url)
            .await?;
        Ok(Self {
            pool,
            // Off by default: callers opt in with `with_tenant_cache`.
            tenants: Arc::new(TenantCache::new(Duration::ZERO, 1)),
            writing: Arc::default(),
        })
    }

    /// Enables the tenant lookup cache (positive and negative entries live `ttl`; at most
    /// `max_entries` of each kind). A tenant deactivated in the database stops resolving through
    /// this store at most `ttl` later. A zero `ttl` disables caching.
    #[must_use]
    pub fn with_tenant_cache(mut self, ttl: Duration, max_entries: usize) -> Self {
        self.tenants = Arc::new(TenantCache::new(ttl, max_entries));
        self
    }

    /// Says that a large write of the company starts, until the answer is dropped. Meanwhile the
    /// company's other transactions wait little for a lock and then fail as busy: a waiter keeps
    /// a pool connection, and waiting for the whole write they would take them all. The rest of
    /// the time a transaction waits as long as it takes. Known to this process only.
    #[must_use]
    pub fn large_write(&self, tenant: &TenantContext) -> LargeWrite {
        let mut writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        *writing.entry(tenant.id()).or_default() += 1;
        LargeWrite {
            writing: self.writing.clone(),
            tenant: tenant.id(),
        }
    }

    /// This store for work nobody waits on (background jobs): it keeps waiting for a lock as long
    /// as it takes, whatever is being written, so a large write costs it no failed attempt.
    #[must_use]
    pub fn patient(&self) -> Self {
        Self {
            writing: Arc::default(),
            ..self.clone()
        }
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

    /// Tenant resolution: the only source of a [`TenantContext`]. Resolves an *active* tenant by
    /// slug (`tenants` is the one table without RLS), through the short-TTL cache.
    pub async fn find_active_tenant(
        &self,
        slug: &str,
    ) -> Result<Option<TenantContext>, StoreError> {
        if let Some(cached) = self.tenants.get(slug, Instant::now()) {
            return Ok(cached);
        }
        let row: Option<(Uuid, String)> =
            sqlx::query_as("SELECT id, slug FROM tenants WHERE slug = $1 AND is_active")
                .bind(slug)
                .fetch_optional(&self.pool)
                .await?;
        let tenant = row.map(|(id, slug)| TenantContext::new(id, slug));
        self.tenants.put(slug, tenant.as_ref(), Instant::now());
        Ok(tenant)
    }

    /// The only way to run tenant-scoped SQL: opens a transaction and executes
    /// `set_config('app.tenant_id', <tenant>, true)` (= `SET LOCAL`) before returning it, so the
    /// setting dies with the transaction and cannot leak through the pool. Dropping without
    /// [`TenantTx::commit`] rolls back.
    pub async fn begin_tenant(&self, tenant: &TenantContext) -> Result<TenantTx, StoreError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(tenant.id().to_string())
            .execute(&mut *tx)
            .await?;
        // "Ver como" (login-as L4): the administrator behind the request, read by the
        // `impersonator_id` column defaults. Transaction-local like the tenant: it dies with the
        // transaction, so it can neither leak through the pool nor outlive the view.
        if let Some(admin) = tenant.impersonator() {
            sqlx::query("SELECT set_config('app.impersonator_id', $1, true)")
                .bind(admin.to_string())
                .execute(&mut *tx)
                .await?;
        }
        let mut tx = TenantTx {
            tx,
            tenant_id: tenant.id(),
        };
        let beside = self
            .writing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .contains_key(&tenant.id());
        if beside {
            tx.set_lock_wait(WAIT_BESIDE_A_LARGE_WRITE).await?;
        }
        Ok(tx)
    }
}

/// A transaction already bound to one tenant. Use it as a `&mut PgConnection` executor.
pub struct TenantTx {
    tx: Transaction<'static, Postgres>,
    tenant_id: Uuid,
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
