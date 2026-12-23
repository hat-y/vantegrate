//! Product images (T45, migration 0031, ADR-0001 D62): `product_media` ties a `stored_objects` row
//! (module `media`; the bytes live in the bucket) to a Product record. Every function runs in the
//! tenant transaction; the app role can SELECT, INSERT, reorder and soft-delete
//! (`UPDATE (position, deleted_at)`).
//!
//! Callers hold the product record row lock (`find_record(.., lock = true)`) around
//! [`TenantTx::insert_product_media`] and [`TenantTx::make_product_media_main`], which is what
//! serializes the `position` allocation of one product.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

pub struct NewProductMedia<'a> {
    pub product_id: Uuid,
    /// The id of the builtin Product object (the FK pins it to the record's own).
    pub product_object_id: Uuid,
    /// A `stored_objects` row of module `media`, recorded in the same transaction.
    pub stored_object_id: Uuid,
    pub content_type: &'a str,
    pub size_bytes: i64,
    pub width: i32,
    pub height: i32,
    pub alt_text: Option<&'a str>,
    pub created_by: Uuid,
}

/// A media row with the key of its object (never the bytes).
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ProductMediaRow {
    pub id: Uuid,
    pub product_id: Uuid,
    pub stored_object_id: Uuid,
    pub object_key: String,
    pub position: i32,
    pub alt_text: Option<String>,
    pub content_type: String,
    pub size_bytes: i64,
    pub width: i32,
    pub height: i32,
    pub created_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

const COLUMNS: &str = "m.id, m.product_id, m.stored_object_id, so.object_key, m.position, \
                       m.alt_text, m.content_type, m.size_bytes, m.width, m.height, \
                       m.created_at, m.deleted_at";
const FROM: &str = "FROM product_media m \
                    JOIN stored_objects so ON so.id = m.stored_object_id AND so.tenant_id = m.tenant_id";

impl TenantTx {
    /// Adds an image at the end of the product's list and returns it.
    pub async fn insert_product_media(
        &mut self,
        m: &NewProductMedia<'_>,
    ) -> Result<ProductMediaRow, StoreError> {
        let id = new_id();
        sqlx::query(
            "INSERT INTO product_media \
               (id, tenant_id, product_id, product_object_id, stored_object_id, position, \
                alt_text, content_type, size_bytes, width, height, created_by) \
             VALUES ($1, $2, $3, $4, $5, \
               (SELECT COALESCE(MAX(position) + 1, 0) FROM product_media \
                 WHERE tenant_id = $2 AND product_id = $3), \
               $6, $7, $8, $9, $10, $11)",
        )
        .bind(id)
        .bind(self.tenant_id)
        .bind(m.product_id)
        .bind(m.product_object_id)
        .bind(m.stored_object_id)
        .bind(m.alt_text)
        .bind(m.content_type)
        .bind(m.size_bytes)
        .bind(m.width)
        .bind(m.height)
        .bind(m.created_by)
        .execute(&mut **self)
        .await?;
        Ok(
            sqlx::query_as(&format!("SELECT {COLUMNS} {FROM} WHERE m.id = $1"))
                .bind(id)
                .fetch_one(&mut **self)
                .await?,
        )
    }

    /// The live images of one product, first image first.
    pub async fn list_product_media(
        &mut self,
        product_id: Uuid,
    ) -> Result<Vec<ProductMediaRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {COLUMNS} {FROM} \
             WHERE m.product_id = $1 AND m.deleted_at IS NULL AND so.deleted_at IS NULL \
             ORDER BY m.position"
        ))
        .bind(product_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// One image by id, also when soft-deleted (`deleted_at` tells); `None` for an unknown id and
    /// for another tenant's (RLS).
    pub async fn find_product_media(
        &mut self,
        id: Uuid,
    ) -> Result<Option<ProductMediaRow>, StoreError> {
        Ok(
            sqlx::query_as(&format!("SELECT {COLUMNS} {FROM} WHERE m.id = $1"))
                .bind(id)
                .fetch_optional(&mut **self)
                .await?,
        )
    }

    /// Makes the image the first of its product: the other live ones move after the last position
    /// ever used, in their order, so no position is used twice. Nothing moves when it is already
    /// the first. The caller holds the product row lock.
    pub async fn make_product_media_main(
        &mut self,
        product_id: Uuid,
        id: Uuid,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "WITH live AS ( \
               SELECT id, position FROM product_media \
               WHERE tenant_id = $1 AND product_id = $2 AND deleted_at IS NULL), \
             others AS ( \
               SELECT id, row_number() OVER (ORDER BY position)::int AS n FROM live WHERE id <> $3) \
             UPDATE product_media m SET position = others.n + \
               (SELECT max(position) FROM product_media WHERE tenant_id = $1 AND product_id = $2) \
             FROM others \
             WHERE m.id = others.id AND $3 <> (SELECT id FROM live ORDER BY position LIMIT 1)",
        )
        .bind(self.tenant_id)
        .bind(product_id)
        .bind(id)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Soft-deletes the image and its stored object together; `false` when it was already
    /// deleted (nothing changes).
    pub async fn soft_delete_product_media(&mut self, id: Uuid) -> Result<bool, StoreError> {
        let stored: Option<Uuid> = sqlx::query_scalar(
            "UPDATE product_media SET deleted_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL RETURNING stored_object_id",
        )
        .bind(id)
        .fetch_optional(&mut **self)
        .await?;
        match stored {
            Some(stored) => {
                self.soft_delete_stored_object(stored).await?;
                Ok(true)
            }
            None => Ok(false),
        }
    }

    /// [`product_media_for`](Self::product_media_for) inside a savepoint, so a database failure of
    /// the projection cannot abort the surrounding transaction: the outer `Err` is a broken
    /// transaction (fatal); the inner `Err` is the projection failure, rolled back to the
    /// savepoint, so the caller may log it and keep using the transaction (the public catalog
    /// degrades to `media: []`).
    pub async fn product_media_for_isolated(
        &mut self,
        product_ids: &[Uuid],
    ) -> Result<Result<Vec<ProductMediaRow>, StoreError>, StoreError> {
        sqlx::query("SAVEPOINT catalog_media")
            .execute(&mut **self)
            .await?;
        match self.product_media_for(product_ids).await {
            Ok(rows) => {
                sqlx::query("RELEASE SAVEPOINT catalog_media")
                    .execute(&mut **self)
                    .await?;
                Ok(Ok(rows))
            }
            Err(failure) => {
                sqlx::query("ROLLBACK TO SAVEPOINT catalog_media")
                    .execute(&mut **self)
                    .await?;
                Ok(Err(failure))
            }
        }
    }

    /// The live images of several products (the public catalog page), first image first.
    pub async fn product_media_for(
        &mut self,
        product_ids: &[Uuid],
    ) -> Result<Vec<ProductMediaRow>, StoreError> {
        if product_ids.is_empty() {
            return Ok(Vec::new());
        }
        Ok(sqlx::query_as(&format!(
            "SELECT {COLUMNS} {FROM} \
             WHERE m.tenant_id = $1 AND m.product_id = ANY($2) \
               AND m.deleted_at IS NULL AND so.deleted_at IS NULL \
             ORDER BY m.product_id, m.position"
        ))
        .bind(self.tenant_id)
        .bind(product_ids)
        .fetch_all(&mut **self)
        .await?)
    }
}
