//! Aggregates of the Sellium Panel (ui-espanol-inicio S8, S11). Every record count takes the
//! caller's [`Visibility`] (the same predicate as the record lists), so a caller only counts what
//! they can read; RLS scopes every statement to the tenant.
//!
//! Stock: available = the inventory row (`product_stock`) when the product has one, else the
//! Product record's `stock` (same truncate/clamp as `ensure_product_stock`). Minimum = the
//! record's `minStock` (same clamp); 0 or absent = no minimum.

use chrono::{DateTime, NaiveDate, Utc};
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

/// Month boundaries of the sales report: the business timezone (no DST since 2009), never UTC.
pub const SALES_TIMEZONE: &str = "America/Argentina/Buenos_Aires";

/// How the sales report buckets orders.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SalesGroup {
    /// Calendar month of the creation instant in [`SALES_TIMEZONE`] (`YYYY-MM`); cancelled orders
    /// are not sales and are left out.
    Month,
    /// Calendar day of the creation instant in [`SALES_TIMEZONE`] (`YYYY-MM-DD`); cancelled orders
    /// are not sales and are left out.
    Day,
    /// The order status (a missing status is `borrador`); every status is listed.
    Status,
}

/// One bucket of the sales report: orders and the sum of their lines, per currency.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct SalesRow {
    pub bucket: String,
    /// The currency the lines were sold in; an order without lines counts under its own
    /// `data.currency`, or the tenant default. An old mixed order counts once in each.
    pub currency: Option<String>,
    pub orders: i64,
    /// `qty * unit_price_cents` summed and divided by 100, as NUMERIC text with two decimals.
    pub total: String,
}

/// One product bucket of the sales report: distinct orders, total units and total amount.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct SalesProductRow {
    pub bucket: String,
    pub currency: Option<String>,
    pub orders: i64,
    pub quantity: i64,
    pub total: String,
}

const ACTIVE_PRODUCT: &str =
    "COALESCE(NULLIF(r.data ->> 'status', ''), 'activo') IN ('activo', 'active')";

/// The statement of [`TenantTx::sales_report`]. Placeholders: `$1` Order object, `$2..$4` the
/// [`Visibility::args`], `$5` now, `$6` months, `$7` timezone, `$8` tenant, `$9` the tenant's
/// default currency (an order without `data.currency` counts under it). Public so a test can
/// EXPLAIN exactly what runs.
pub fn sales_report_sql(group: SalesGroup) -> String {
    let visible = Visibility::sql(2, 3, 4);
    let (bucket, filter) = match group {
        SalesGroup::Month => (
            "to_char(date_trunc('month', o.created_at AT TIME ZONE $7), 'YYYY-MM')",
            "AND COALESCE(NULLIF(r.data ->> 'status', ''), 'borrador') <> 'cancelado'",
        ),
        SalesGroup::Day => (
            "to_char(date_trunc('day', o.created_at AT TIME ZONE $7), 'YYYY-MM-DD')",
            "AND COALESCE(NULLIF(r.data ->> 'status', ''), 'borrador') <> 'cancelado'",
        ),
        SalesGroup::Status => ("o.status", ""),
    };
    format!(
        "WITH o AS ( \
                SELECT r.id, r.tenant_id, r.created_at, \
                       COALESCE(NULLIF(r.data ->> 'status', ''), 'borrador') AS status, \
                       COALESCE(NULLIF(upper(btrim(r.data ->> 'currency')), ''), $9) AS currency \
                FROM custom_object_records r \
                WHERE r.tenant_id = $8 AND r.object_id = $1 AND r.deleted_at IS NULL \
                  AND r.created_at >= (date_trunc('month', $5 AT TIME ZONE $7) \
                        - make_interval(months => $6 - 1)) AT TIME ZONE $7 \
                  {filter} AND {visible} \
             ) \
             SELECT {bucket} AS bucket, COALESCE(l.currency, o.currency) AS currency, \
                    count(*) AS orders, \
                    round(COALESCE(sum(l.cents), 0)::numeric / 100, 2)::text AS total \
             FROM o \
             LEFT JOIN LATERAL ( \
                SELECT i.currency, sum(i.qty::bigint * i.unit_price_cents) AS cents \
                FROM order_items i \
                WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id \
                GROUP BY i.currency \
             ) l ON true \
             GROUP BY 1, 2 ORDER BY 1, 2"
    )
}

/// An active product `r` at or under its minimum, as the Panel counts it.
pub(crate) fn low_stock_condition() -> String {
    let (stock, min) = (clamped("stock"), clamped("minStock"));
    format!(
        "({ACTIVE_PRODUCT} AND {min} > 0 AND COALESCE((SELECT s.quantity FROM product_stock s \
          WHERE s.tenant_id = r.tenant_id AND s.product_id = r.id), {stock}) <= {min})"
    )
}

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

    /// Orders of the last `months` calendar months (this one included, in [`SALES_TIMEZONE`] as of
    /// `now`) the caller may read: count and sum of order lines per bucket and currency, computed
    /// here and never by the caller. `visibility` is the Order list predicate. Index use: records
    /// by `(tenant_id, object_id, created_at)`, lines by `(tenant_id, order_id)`.
    pub async fn sales_report(
        &mut self,
        order_object: Uuid,
        visibility: Visibility,
        now: DateTime<Utc>,
        months: i32,
        group: SalesGroup,
    ) -> Result<Vec<SalesRow>, StoreError> {
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        let (user, write, owd) = visibility.args();
        // Setup › Moneda: orders that never recorded a currency are sold in it.
        let default_currency = self.default_currency().await?;
        Ok(sqlx::query_as(&sales_report_sql(group))
            .bind(order_object)
            .bind(user)
            .bind(write)
            .bind(owd)
            .bind(now)
            .bind(months)
            .bind(SALES_TIMEZONE)
            .bind(self.tenant_id)
            .bind(default_currency)
            .fetch_all(&mut **self)
            .await?)
    }

    /// How many visible orders a report covers, each once (an old mixed order has a row per
    /// currency): created in the last `months` calendar months as of `now`, or within `from..=to`;
    /// cancelled ones only with `cancelled`.
    #[allow(clippy::too_many_arguments)]
    pub async fn sales_order_count(
        &mut self,
        order_object: Uuid,
        visibility: Visibility,
        now: DateTime<Utc>,
        months: Option<i32>,
        from: Option<NaiveDate>,
        to: Option<NaiveDate>,
        cancelled: bool,
    ) -> Result<i64, StoreError> {
        let visible = Visibility::sql(2, 3, 4);
        let (user, write, owd) = visibility.args();
        Ok(sqlx::query_scalar(&format!(
            "SELECT count(*) FROM custom_object_records r \
             WHERE r.tenant_id = $8 AND r.object_id = $1 AND r.deleted_at IS NULL \
               AND ($6::int IS NULL OR r.created_at >= (date_trunc('month', $5 AT TIME ZONE $7) \
                     - make_interval(months => $6 - 1)) AT TIME ZONE $7) \
               AND ($9::date IS NULL OR r.created_at >= ($9::timestamp AT TIME ZONE $7)) \
               AND ($10::date IS NULL OR r.created_at < (($10::date + 1)::timestamp AT TIME ZONE $7)) \
               AND ($11 OR COALESCE(NULLIF(r.data ->> 'status', ''), 'borrador') <> 'cancelado') \
               AND {visible}"
        ))
        .bind(order_object)
        .bind(user)
        .bind(write)
        .bind(owd)
        .bind(now)
        .bind(months)
        .bind(SALES_TIMEZONE)
        .bind(self.tenant_id)
        .bind(from)
        .bind(to)
        .bind(cancelled)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Non-cancelled orders of the last `months` calendar months grouped by visible Customer.
    #[allow(clippy::too_many_arguments)]
    pub async fn sales_by_customer(
        &mut self,
        order_object: Uuid,
        order_visibility: Visibility,
        customer_object: Uuid,
        customer_visibility: Visibility,
        now: DateTime<Utc>,
        months: i32,
        limit: i64,
    ) -> Result<Vec<SalesRow>, StoreError> {
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        let order_visible = Visibility::sql(2, 3, 4);
        let customer_visible = Visibility::sql(11, 12, 13);
        let (ou, ow, oo) = order_visibility.args();
        let (cu, cw, co) = customer_visibility.args();
        let default_currency = self.default_currency().await?;
        let sql = format!(
            "WITH o AS ( \
                SELECT r.id, r.tenant_id, \
                       NULLIF(btrim(r.data ->> 'customerId'), '') AS customer_id, \
                       COALESCE(NULLIF(upper(btrim(r.data ->> 'currency')), ''), $9) AS currency \
                FROM custom_object_records r \
                WHERE r.tenant_id = $8 AND r.object_id = $1 AND r.deleted_at IS NULL \
                  AND r.created_at >= (date_trunc('month', $5 AT TIME ZONE $7) \
                        - make_interval(months => $6 - 1)) AT TIME ZONE $7 \
                  AND COALESCE(NULLIF(r.data ->> 'status', ''), 'borrador') <> 'cancelado' \
                  AND {order_visible} \
             ), c AS ( \
                SELECT r.id, r.data \
                FROM custom_object_records r \
                WHERE r.tenant_id = $8 AND r.object_id = $10 AND r.deleted_at IS NULL \
                  AND {customer_visible} \
             ) \
             SELECT bucket, currency, orders, total FROM ( \
             SELECT *, row_number() OVER (PARTITION BY currency \
                        ORDER BY cents DESC, bucket) AS position FROM ( \
             SELECT CASE \
                        WHEN o.customer_id IS NULL THEN 'Sin cliente' \
                        WHEN c.id IS NULL THEN 'Cliente sin acceso' \
                        ELSE COALESCE(NULLIF(btrim(c.data ->> 'Name'), ''), 'Sin nombre') \
                    END AS bucket, \
                    COALESCE(l.currency, o.currency) AS currency, \
                    count(*) AS orders, \
                    round(COALESCE(sum(l.cents), 0)::numeric / 100, 2)::text AS total, \
                    COALESCE(sum(l.cents), 0) AS cents \
             FROM o \
             LEFT JOIN c ON c.id::text = o.customer_id \
             LEFT JOIN LATERAL ( \
                SELECT i.currency, sum(i.qty::bigint * i.unit_price_cents) AS cents \
                FROM order_items i \
                WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id \
                GROUP BY i.currency \
             ) l ON true \
             GROUP BY 1, 2 \
             ) grouped \
             ) ranked \
             WHERE position <= $14 \
             ORDER BY currency, position"
        );
        Ok(sqlx::query_as(&sql)
            .bind(order_object)
            .bind(ou)
            .bind(ow)
            .bind(oo)
            .bind(now)
            .bind(months)
            .bind(SALES_TIMEZONE)
            .bind(self.tenant_id)
            .bind(default_currency)
            .bind(customer_object)
            .bind(cu)
            .bind(cw)
            .bind(co)
            .bind(limit)
            .fetch_all(&mut **self)
            .await?)
    }

    /// Non-cancelled order items of the last `months` calendar months grouped by visible Product.
    #[allow(clippy::too_many_arguments)]
    pub async fn sales_by_product(
        &mut self,
        order_object: Uuid,
        order_visibility: Visibility,
        product_object: Uuid,
        product_visibility: Visibility,
        now: DateTime<Utc>,
        months: i32,
        limit: i64,
    ) -> Result<Vec<SalesProductRow>, StoreError> {
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        let order_visible = Visibility::sql(2, 3, 4);
        let product_visible = Visibility::sql(11, 12, 13);
        let (ou, ow, oo) = order_visibility.args();
        let (pu, pw, po) = product_visibility.args();
        let default_currency = self.default_currency().await?;
        let sql = format!(
            "WITH o AS ( \
                SELECT r.id, r.tenant_id, \
                       COALESCE(NULLIF(upper(btrim(r.data ->> 'currency')), ''), $9) AS currency \
                FROM custom_object_records r \
                WHERE r.tenant_id = $8 AND r.object_id = $1 AND r.deleted_at IS NULL \
                  AND r.created_at >= (date_trunc('month', $5 AT TIME ZONE $7) \
                        - make_interval(months => $6 - 1)) AT TIME ZONE $7 \
                  AND COALESCE(NULLIF(r.data ->> 'status', ''), 'borrador') <> 'cancelado' \
                  AND {order_visible} \
             ), p AS ( \
                SELECT r.id, r.data \
                FROM custom_object_records r \
                WHERE r.tenant_id = $8 AND r.object_id = $10 AND r.deleted_at IS NULL \
                  AND {product_visible} \
             ) \
             SELECT bucket, currency, orders, quantity, total FROM ( \
             SELECT *, row_number() OVER (PARTITION BY currency \
                        ORDER BY cents DESC, bucket) AS position FROM ( \
             SELECT CASE \
                        WHEN p.id IS NULL THEN 'Producto sin acceso' \
                        ELSE COALESCE(NULLIF(btrim(p.data ->> 'Name'), ''), 'Sin nombre') \
                    END AS bucket, \
                    i.currency, \
                    count(DISTINCT o.id) AS orders, \
                    COALESCE(sum(i.qty::bigint), 0)::bigint AS quantity, \
                    round(COALESCE(sum(i.qty::bigint * i.unit_price_cents), 0)::numeric / 100, 2)::text AS total, \
                    COALESCE(sum(i.qty::bigint * i.unit_price_cents), 0) AS cents \
             FROM o \
             JOIN order_items i ON i.tenant_id = o.tenant_id AND i.order_id = o.id \
             LEFT JOIN p ON p.id = i.product_id \
             GROUP BY 1, 2 \
             ) grouped \
             ) ranked \
             WHERE position <= $14 \
             ORDER BY currency, position"
        );
        Ok(sqlx::query_as(&sql)
            .bind(order_object)
            .bind(ou)
            .bind(ow)
            .bind(oo)
            .bind(now)
            .bind(months)
            .bind(SALES_TIMEZONE)
            .bind(self.tenant_id)
            .bind(default_currency)
            .bind(product_object)
            .bind(pu)
            .bind(pw)
            .bind(po)
            .bind(limit)
            .fetch_all(&mut **self)
            .await?)
    }

    /// Non-cancelled (or status-grouped) visible orders within optional `from..=to` calendar days
    /// in [`SALES_TIMEZONE`]. Preserves sargable bounds on `r.created_at`.
    pub async fn sales_report_range(
        &mut self,
        order_object: Uuid,
        visibility: Visibility,
        from: Option<NaiveDate>,
        to: Option<NaiveDate>,
        group: SalesGroup,
    ) -> Result<Vec<SalesRow>, StoreError> {
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        let visible = Visibility::sql(2, 3, 4);
        let (user, write, owd) = visibility.args();
        let default_currency = self.default_currency().await?;
        let (bucket, filter) = match group {
            SalesGroup::Month => (
                "to_char(date_trunc('month', o.created_at AT TIME ZONE $7), 'YYYY-MM')",
                "AND COALESCE(NULLIF(r.data ->> 'status', ''), 'borrador') <> 'cancelado'",
            ),
            SalesGroup::Day => (
                "to_char(date_trunc('day', o.created_at AT TIME ZONE $7), 'YYYY-MM-DD')",
                "AND COALESCE(NULLIF(r.data ->> 'status', ''), 'borrador') <> 'cancelado'",
            ),
            SalesGroup::Status => ("o.status", ""),
        };
        let sql = format!(
            "WITH o AS ( \
                SELECT r.id, r.tenant_id, r.created_at, \
                       COALESCE(NULLIF(r.data ->> 'status', ''), 'borrador') AS status, \
                       COALESCE(NULLIF(upper(btrim(r.data ->> 'currency')), ''), $9) AS currency \
                FROM custom_object_records r \
                WHERE r.tenant_id = $8 AND r.object_id = $1 AND r.deleted_at IS NULL \
                  AND ($5::date IS NULL OR r.created_at >= ($5::timestamp AT TIME ZONE $7)) \
                  AND ($6::date IS NULL OR r.created_at < (($6::date + 1)::timestamp AT TIME ZONE $7)) \
                  {filter} AND {visible} \
             ) \
             SELECT {bucket} AS bucket, COALESCE(l.currency, o.currency) AS currency, \
                    count(*) AS orders, \
                    round(COALESCE(sum(l.cents), 0)::numeric / 100, 2)::text AS total \
             FROM o \
             LEFT JOIN LATERAL ( \
                SELECT i.currency, sum(i.qty::bigint * i.unit_price_cents) AS cents \
                FROM order_items i \
                WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id \
                GROUP BY i.currency \
             ) l ON true \
             GROUP BY 1, 2 ORDER BY 1, 2"
        );
        Ok(sqlx::query_as(&sql)
            .bind(order_object)
            .bind(user)
            .bind(write)
            .bind(owd)
            .bind(from)
            .bind(to)
            .bind(SALES_TIMEZONE)
            .bind(self.tenant_id)
            .bind(default_currency)
            .fetch_all(&mut **self)
            .await?)
    }

    /// Non-cancelled visible orders within optional `from..=to` calendar days grouped by visible Customer.
    #[allow(clippy::too_many_arguments)]
    pub async fn sales_by_customer_range(
        &mut self,
        order_object: Uuid,
        order_visibility: Visibility,
        customer_object: Uuid,
        customer_visibility: Visibility,
        from: Option<NaiveDate>,
        to: Option<NaiveDate>,
        limit: i64,
    ) -> Result<Vec<SalesRow>, StoreError> {
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        let order_visible = Visibility::sql(2, 3, 4);
        let customer_visible = Visibility::sql(11, 12, 13);
        let (ou, ow, oo) = order_visibility.args();
        let (cu, cw, co) = customer_visibility.args();
        let default_currency = self.default_currency().await?;
        let sql = format!(
            "WITH o AS ( \
                SELECT r.id, r.tenant_id, \
                       NULLIF(btrim(r.data ->> 'customerId'), '') AS customer_id, \
                       COALESCE(NULLIF(upper(btrim(r.data ->> 'currency')), ''), $9) AS currency \
                FROM custom_object_records r \
                WHERE r.tenant_id = $8 AND r.object_id = $1 AND r.deleted_at IS NULL \
                  AND ($5::date IS NULL OR r.created_at >= ($5::timestamp AT TIME ZONE $7)) \
                  AND ($6::date IS NULL OR r.created_at < (($6::date + 1)::timestamp AT TIME ZONE $7)) \
                  AND COALESCE(NULLIF(r.data ->> 'status', ''), 'borrador') <> 'cancelado' \
                  AND {order_visible} \
             ), c AS ( \
                SELECT r.id, r.data \
                FROM custom_object_records r \
                WHERE r.tenant_id = $8 AND r.object_id = $10 AND r.deleted_at IS NULL \
                  AND {customer_visible} \
             ) \
             SELECT bucket, currency, orders, total FROM ( \
             SELECT *, row_number() OVER (PARTITION BY currency \
                        ORDER BY cents DESC, bucket) AS position FROM ( \
             SELECT CASE \
                        WHEN o.customer_id IS NULL THEN 'Sin cliente' \
                        WHEN c.id IS NULL THEN 'Cliente sin acceso' \
                        ELSE COALESCE(NULLIF(btrim(c.data ->> 'Name'), ''), 'Sin nombre') \
                    END AS bucket, \
                    COALESCE(l.currency, o.currency) AS currency, \
                    count(*) AS orders, \
                    round(COALESCE(sum(l.cents), 0)::numeric / 100, 2)::text AS total, \
                    COALESCE(sum(l.cents), 0) AS cents \
             FROM o \
             LEFT JOIN c ON c.id::text = o.customer_id \
             LEFT JOIN LATERAL ( \
                SELECT i.currency, sum(i.qty::bigint * i.unit_price_cents) AS cents \
                FROM order_items i \
                WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id \
                GROUP BY i.currency \
             ) l ON true \
             GROUP BY 1, 2 \
             ) grouped \
             ) ranked \
             WHERE position <= $14 \
             ORDER BY currency, position"
        );
        Ok(sqlx::query_as(&sql)
            .bind(order_object)
            .bind(ou)
            .bind(ow)
            .bind(oo)
            .bind(from)
            .bind(to)
            .bind(SALES_TIMEZONE)
            .bind(self.tenant_id)
            .bind(default_currency)
            .bind(customer_object)
            .bind(cu)
            .bind(cw)
            .bind(co)
            .bind(limit)
            .fetch_all(&mut **self)
            .await?)
    }

    /// Non-cancelled visible order items within optional `from..=to` calendar days grouped by visible Product.
    #[allow(clippy::too_many_arguments)]
    pub async fn sales_by_product_range(
        &mut self,
        order_object: Uuid,
        order_visibility: Visibility,
        product_object: Uuid,
        product_visibility: Visibility,
        from: Option<NaiveDate>,
        to: Option<NaiveDate>,
        limit: i64,
    ) -> Result<Vec<SalesProductRow>, StoreError> {
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        let order_visible = Visibility::sql(2, 3, 4);
        let product_visible = Visibility::sql(11, 12, 13);
        let (ou, ow, oo) = order_visibility.args();
        let (pu, pw, po) = product_visibility.args();
        let default_currency = self.default_currency().await?;
        let sql = format!(
            "WITH o AS ( \
                SELECT r.id, r.tenant_id, \
                       COALESCE(NULLIF(upper(btrim(r.data ->> 'currency')), ''), $9) AS currency \
                FROM custom_object_records r \
                WHERE r.tenant_id = $8 AND r.object_id = $1 AND r.deleted_at IS NULL \
                  AND ($5::date IS NULL OR r.created_at >= ($5::timestamp AT TIME ZONE $7)) \
                  AND ($6::date IS NULL OR r.created_at < (($6::date + 1)::timestamp AT TIME ZONE $7)) \
                  AND COALESCE(NULLIF(r.data ->> 'status', ''), 'borrador') <> 'cancelado' \
                  AND {order_visible} \
             ), p AS ( \
                SELECT r.id, r.data \
                FROM custom_object_records r \
                WHERE r.tenant_id = $8 AND r.object_id = $10 AND r.deleted_at IS NULL \
                  AND {product_visible} \
             ) \
             SELECT bucket, currency, orders, quantity, total FROM ( \
             SELECT *, row_number() OVER (PARTITION BY currency \
                        ORDER BY cents DESC, bucket) AS position FROM ( \
             SELECT CASE \
                        WHEN p.id IS NULL THEN 'Producto sin acceso' \
                        ELSE COALESCE(NULLIF(btrim(p.data ->> 'Name'), ''), 'Sin nombre') \
                    END AS bucket, \
                    i.currency, \
                    count(DISTINCT o.id) AS orders, \
                    COALESCE(sum(i.qty::bigint), 0)::bigint AS quantity, \
                    round(COALESCE(sum(i.qty::bigint * i.unit_price_cents), 0)::numeric / 100, 2)::text AS total, \
                    COALESCE(sum(i.qty::bigint * i.unit_price_cents), 0) AS cents \
             FROM o \
             JOIN order_items i ON i.tenant_id = o.tenant_id AND i.order_id = o.id \
             LEFT JOIN p ON p.id = i.product_id \
             GROUP BY 1, 2 \
             ) grouped \
             ) ranked \
             WHERE position <= $14 \
             ORDER BY currency, position"
        );
        Ok(sqlx::query_as(&sql)
            .bind(order_object)
            .bind(ou)
            .bind(ow)
            .bind(oo)
            .bind(from)
            .bind(to)
            .bind(SALES_TIMEZONE)
            .bind(self.tenant_id)
            .bind(default_currency)
            .bind(product_object)
            .bind(pu)
            .bind(pw)
            .bind(po)
            .bind(limit)
            .fetch_all(&mut **self)
            .await?)
    }
}
