//! The set «Administrador del sistema» (`system_administrator`) holds every grant the product
//! defines (setup-vantegrate-look S19c). One implementation, in the database
//! (`grant_system_administrator`, migration 0084), used by the migration and by the seeds.
//! It is the set of that identifier holding `setup:manage`; a set that merely uses the identifier
//! stays as it is. Objects, fields, apps and tabs created through the API reach it in the same
//! transaction that creates them.

use vantegrate_core_types::arconte_documents::FIELD_KEYS;
use vantegrate_core_types::grants::all_tools;

use crate::{StoreError, TenantTx};

impl TenantTx {
    /// Adds to the administrator set whatever it lacks (nothing is removed or narrowed). A set
    /// managed from the repository is left as its file says. Nothing happens without the set.
    pub async fn complete_system_administrator(&mut self) -> Result<(), StoreError> {
        sqlx::query("SELECT grant_system_administrator($1, $2, $3, false)")
            .bind(self.tenant_id)
            .bind(all_tools())
            .bind(FIELD_KEYS.to_vec())
            .execute(&mut **self)
            .await?;
        Ok(())
    }
}
