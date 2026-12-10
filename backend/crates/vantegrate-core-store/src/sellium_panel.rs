//! Aggregates of the Sellium Panel (ui-espanol-inicio S8, S11). Every record count takes the
//! caller's [`Visibility`] (the same predicate as the record lists), so a caller only counts what
//! they can read; RLS scopes every statement to the tenant.
//!
//! Stock: available = the inventory row (`product_stock`) when the product has one, else the
//! Product record's `stock` (same truncate/clamp as `ensure_product_stock`). Minimum = the
//! record's `minStock` (same clamp); 0 or absent = no minimum.

use uuid::Uuid;

use crate::records::Visibility;
use crate::{StoreError, TenantTx};

/// A product at or under its minimum.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct LowStockRow {
    pub id: Uuid,
    pub name: String,
    pub available: i32,
    pub minimum: i32,
}

/// `p.data -> key` as a non-negative integer clamped to `i32`, 0 when absent or not a number.
fn clamped(key: &str) -> String {
    format!(
        "LEAST(GREATEST(trunc(CASE WHEN jsonb_typeof(r.data -> '{key}') = 'number' \
         THEN (r.data ->> '{key}')::numeric ELSE 0 END), 0), 2147483647)::int"
    )
}

const ACTIVE_PRODUCT: &str =
    "COALESCE(NULLIF(r.data ->> 'status', ''), 'activo') IN ('activo', 'active')";

impl TenantTx {
    async fn count_visible(
        &mut self,
        object_id: Uuid,
        visibility: Visibility,
        extra: &str,
    ) -> Result<i64, StoreError> {
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        let visible = Visibility::sql(2, 3, 4);
        let (user, write, owd) = visibility.args();
        Ok(sqlx::query_scalar(&format!(
            "SELECT count(*) FROM custom_object_records r \
             WHERE r.object_id = $1 AND r.deleted_at IS NULL AND {extra} AND {visible}"
        ))
        .bind(object_id)
        .bind(user)
        .bind(write)
        .bind(owd)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Orders created and not yet confirmed: status `borrador` (a missing status is a draft).
    pub async fn count_orders_to_confirm(
        &mut self,
        order_object: Uuid,
        visibility: Visibility,
    ) -> Result<i64, StoreError> {
        self.count_visible(
            order_object,
            visibility,
            "COALESCE(NULLIF(r.data ->> 'status', ''), 'borrador') = 'borrador'",
        )
        .await
    }

    pub async fn count_live_records(
        &mut self,
        object_id: Uuid,
        visibility: Visibility,
    ) -> Result<i64, StoreError> {
        self.count_visible(object_id, visibility, "true").await
    }

    pub async fn count_active_products(
        &mut self,
        product_object: Uuid,
        visibility: Visibility,
    ) -> Result<i64, StoreError> {
        self.count_visible(product_object, visibility, ACTIVE_PRODUCT)
            .await
    }

    /// `(how many, the `limit` most urgent)` active products with `minimum > 0` and
    /// `available <= minimum`, lowest available first, then name and id.
    pub async fn low_stock_products(
        &mut self,
        product_object: Uuid,
        visibility: Visibility,
        limit: i64,
    ) -> Result<(i64, Vec<LowStockRow>), StoreError> {
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        let visible = Visibility::sql(2, 3, 4);
        let (user, write, owd) = visibility.args();
        let (stock, min) = (clamped("stock"), clamped("minStock"));
        let rows: Vec<(Uuid, String, i32, i32, i64)> = sqlx::query_as(&format!(
            "WITH p AS ( \
                SELECT r.id, COALESCE(r.data ->> 'Name', '') AS name, \
                       COALESCE(s.quantity, {stock}) AS available, {min} AS minimum \
                FROM custom_object_records r \
                LEFT JOIN product_stock s ON s.tenant_id = r.tenant_id AND s.product_id = r.id \
                WHERE r.object_id = $1 AND r.deleted_at IS NULL AND {ACTIVE_PRODUCT} AND {visible} \
             ) \
             SELECT id, name, available, minimum, count(*) OVER () AS total FROM p \
             WHERE minimum > 0 AND available <= minimum \
             ORDER BY available, lower(name), id LIMIT $5"
        ))
        .bind(product_object)
        .bind(user)
        .bind(write)
        .bind(owd)
        .bind(limit)
        .fetch_all(&mut **self)
        .await?;
        let total = rows.first().map_or(0, |r| r.4);
        Ok((
            total,
            rows.into_iter()
                .map(|(id, name, available, minimum, _)| LowStockRow {
                    id,
                    name,
                    available,
                    minimum,
                })
                .collect(),
        ))
    }
}
