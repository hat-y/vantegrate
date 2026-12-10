//! Panic-safe restore of a module licence the test flips (shared by the suites that remove a
//! licence from a fixture tenant). Create the guard BEFORE the first removal; when it drops (the
//! test ends, fails an assertion or panics) the licence is granted again, so a failing test cannot
//! leave the shared tenant unlicensed for the tests that follow.
//!
//! The restore runs on its own thread with its own runtime and connection: `Drop` cannot await,
//! and a test's runtime may be single-threaded or already unwinding.

pub(crate) struct LicenceGuard {
    tenant_slug: &'static str,
    module_key: &'static str,
}

impl LicenceGuard {
    pub(crate) fn new(tenant_slug: &'static str, module_key: &'static str) -> Self {
        Self {
            tenant_slug,
            module_key,
        }
    }
}

impl Drop for LicenceGuard {
    fn drop(&mut self) {
        let (slug, module) = (self.tenant_slug, self.module_key);
        let restored = std::thread::spawn(move || {
            let url = std::env::var("TENANCY_ADMIN_DATABASE_URL")
                .map_err(|_| "TENANCY_ADMIN_DATABASE_URL is not set".to_string())?;
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| e.to_string())?;
            runtime.block_on(async {
                let pool = sqlx::postgres::PgPoolOptions::new()
                    .max_connections(1)
                    .connect(&url)
                    .await
                    .map_err(|e| e.to_string())?;
                sqlx::query(
                    "INSERT INTO tenant_modules (tenant_id, module_key) \
                     SELECT id, $2 FROM tenants WHERE slug = $1 ON CONFLICT DO NOTHING",
                )
                .bind(slug)
                .bind(module)
                .execute(&pool)
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
            })
        })
        .join();
        match restored {
            Ok(Ok(())) => {}
            // Never panic inside Drop (it may already be unwinding): report loudly instead.
            other => eprintln!(
                "LicenceGuard: could not restore '{}' for '{}': {other:?}",
                self.module_key, self.tenant_slug
            ),
        }
    }
}
