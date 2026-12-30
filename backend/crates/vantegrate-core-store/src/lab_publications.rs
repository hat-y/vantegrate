//! What a company published for Arconte to read with (L10a, migration 0119). Append-only: the one
//! in force is the last. Every write runs after [`TenantTx::lock_lab_cases`].

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx};

/// One publication. Without `instructions_id`, `name` and `rules` it is a return to the originals.
#[derive(Debug, Clone, FromRow)]
pub struct LabPublicationRow {
    pub id: Uuid,
    pub instructions_id: Option<Uuid>,
    pub name: Option<String>,
    pub rules: Option<String>,
    pub test_id: Option<Uuid>,
    /// The name of who published it.
    pub published_by: String,
    pub published_at: DateTime<Utc>,
}

pub struct NewLabPublication<'a> {
    pub id: Uuid,
    /// `(version, its name, its rules)`; `None` for the originals.
    pub version: Option<(Uuid, &'a str, &'a str)>,
    pub test_id: Option<Uuid>,
    pub actor: Uuid,
}

const PUBLICATION: &str = "SELECT p.id, p.instructions_id, p.name, p.rules, p.test_id, \
    u.display_name AS published_by, p.published_at \
    FROM lab_publications p JOIN users u ON u.id = p.published_by AND u.tenant_id = p.tenant_id \
    WHERE p.tenant_id = $1";

impl TenantTx {
    /// The one in force; `None` while nothing was ever published.
    pub async fn lab_publication_in_force(
        &mut self,
    ) -> Result<Option<LabPublicationRow>, StoreError> {
        Ok(
            sqlx::query_as(&format!("{PUBLICATION} ORDER BY p.number DESC LIMIT 1"))
                .bind(self.tenant_id)
                .fetch_optional(&mut **self)
                .await?,
        )
    }

    pub async fn lab_publication(
        &mut self,
        id: Uuid,
    ) -> Result<Option<LabPublicationRow>, StoreError> {
        Ok(sqlx::query_as(&format!("{PUBLICATION} AND p.id = $2"))
            .bind(self.tenant_id)
            .bind(id)
            .fetch_optional(&mut **self)
            .await?)
    }

    /// The last publication of every version that was published.
    pub async fn lab_last_publications(&mut self) -> Result<Vec<LabPublicationRow>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT DISTINCT ON (x.instructions_id) x.id, x.instructions_id, x.name, x.rules, \
               x.test_id, u.display_name AS published_by, x.published_at \
             FROM lab_publications x \
             JOIN users u ON u.id = x.published_by AND u.tenant_id = x.tenant_id \
             WHERE x.tenant_id = $1 AND x.instructions_id IS NOT NULL \
             ORDER BY x.instructions_id, x.number DESC",
        )
        .bind(self.tenant_id)
        .fetch_all(&mut **self)
        .await?)
    }

    pub async fn insert_lab_publication(
        &mut self,
        p: &NewLabPublication<'_>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO lab_publications \
               (id, tenant_id, number, instructions_id, name, rules, test_id, published_by) \
             SELECT $1, $2, COALESCE(max(number), 0) + 1, $3, $4, $5, $6, $7 \
             FROM lab_publications WHERE tenant_id = $2",
        )
        .bind(p.id)
        .bind(self.tenant_id)
        .bind(p.version.map(|v| v.0))
        .bind(p.version.map(|v| v.1))
        .bind(p.version.map(|v| v.2))
        .bind(p.test_id)
        .bind(p.actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }
}
