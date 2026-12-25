//! Order storage (T56, migration 0024, ADR-0001 D46): numbering, lines, stock and its ledger. The
//! order itself is a record of the builtin `Order` object; these functions only touch the side
//! tables, all inside the tenant transaction. Rules about WHEN they may be called (draft only,
//! state machine, capabilities) belong to the domain layer (T57).
//!
//! Every change of the ledger is written into the Product record's `stock` in the same
//! transaction (`stock::mirror_stock`).
//!
//! Stock protocol for a caller changing several products: `ensure_product_stock` for each in
//! product-id order (it locks the record), then
//! `lock_product_stock` for the whole set (always in product-id order, so two orders with
//! opposite line order cannot deadlock), then `apply_stock_delta` per product. A refused delta
//! changes nothing and leaves the transaction usable; the caller decides to roll back.

use std::fmt;

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::records::Visibility;
use crate::stock::units_sql;
use crate::{StoreError, TenantTx, new_id};

/// `ORD-<year>-<NNN>`: at least three digits, more when the counter grows past 999.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OrderNumber {
    pub year: i32,
    pub sequence: i64,
}

impl fmt::Display for OrderNumber {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ORD-{}-{:03}", self.year, self.sequence)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct OrderLine {
    pub id: Uuid,
    pub order_id: Uuid,
    pub product_id: Uuid,
    pub position: i32,
    pub qty: i32,
    /// Price of one unit when the line was added, in cents.
    pub unit_price_cents: i64,
    /// What the unit price is in, frozen with it.
    pub currency: String,
    pub created_at: DateTime<Utc>,
}

/// A line with what its product is today.
#[derive(Debug, Clone, FromRow)]
pub struct OrderLineProduct {
    #[sqlx(flatten)]
    pub line: OrderLine,
    /// The product is one `visibility` reaches.
    pub visible: bool,
    pub name: Option<String>,
    pub sku: Option<String>,
    pub deleted: bool,
    pub available: i32,
}

/// What the lines of one order add up to in one currency.
#[derive(Debug, Clone, FromRow)]
pub struct OrderCurrencySum {
    pub order_id: Uuid,
    pub currency: String,
    pub cents: i64,
    pub lines: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct ProductStock {
    pub product_id: Uuid,
    pub quantity: i32,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StockReason {
    Confirm,
    Cancel,
    Rollback,
    Adjust,
    Seed,
    Count,
    Received,
    Lost,
}

impl StockReason {
    pub fn as_str(&self) -> &'static str {
        match self {
            StockReason::Confirm => "confirm",
            StockReason::Cancel => "cancel",
            StockReason::Rollback => "rollback",
            StockReason::Adjust => "adjust",
            StockReason::Seed => "seed",
            StockReason::Count => "count",
            StockReason::Received => "received",
            StockReason::Lost => "lost",
        }
    }
}

/// One stock change to apply and record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StockChange {
    pub product_id: Uuid,
    /// Signed, never 0.
    pub delta: i32,
    pub reason: StockReason,
    pub order_id: Option<Uuid>,
    pub actor_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct StockMovement {
    pub id: Uuid,
    pub product_id: Uuid,
    pub order_id: Option<Uuid>,
    pub delta: i32,
    pub reason: String,
    pub actor_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, thiserror::Error)]
pub enum StockError {
    /// The change would take the stock below zero; nothing was written.
    #[error(
        "insufficient stock for product {product_id}: {available} available, {requested} requested"
    )]
    Insufficient {
        product_id: Uuid,
        available: i32,
        /// Units asked for (the absolute value of the negative delta).
        requested: i32,
    },
    #[error("product {0} has no stock row (call ensure_product_stock first)")]
    NoStockRow(Uuid),
    #[error("a stock delta cannot be 0")]
    ZeroDelta,
    /// The movement names an order record that does not exist in this tenant (T57: typed instead
    /// of the CHECK violation the ledger insert would raise).
    #[error("order {0} does not exist")]
    OrderNotFound(Uuid),
    #[error("the stock of product {0} would exceed the integer range")]
    Overflow(Uuid),
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl From<sqlx::Error> for StockError {
    fn from(e: sqlx::Error) -> Self {
        StockError::Store(StoreError::Db(e))
    }
}

const LINE_COLS: &str =
    "id, order_id, product_id, position, qty, unit_price_cents, currency, created_at";
const MOVE_COLS: &str = "id, product_id, order_id, delta, reason, actor_id, created_at";

impl TenantTx {
    /// The next `ORD-<year>-<NNN>` of this tenant. One upsert on the (tenant, year) counter: the
    /// row lock held until commit serializes allocators, and a rollback releases the number.
    pub async fn next_order_number(&mut self, year: i32) -> Result<OrderNumber, StoreError> {
        let sequence: i64 = sqlx::query_scalar(
            "INSERT INTO order_number_counters (tenant_id, year, last_value) VALUES ($1, $2, 1) \
             ON CONFLICT (tenant_id, year) \
             DO UPDATE SET last_value = order_number_counters.last_value + 1 \
             RETURNING last_value",
        )
        .bind(self.tenant_id)
        .bind(year)
        .fetch_one(&mut **self)
        .await?;
        Ok(OrderNumber { year, sequence })
    }

    /// Appends a line at the next position. The object of both records is read from the records
    /// themselves, so the composite foreign keys reject (23503) a record that is not an Order /
    /// a Product. `None` when either record does not exist in this tenant.
    ///
    /// THE rule of one order, one currency (every path that adds a line comes through here): the
    /// line takes the product's currency (the tenant default without one) and is refused with
    /// [`StoreError::OrderCurrencyMismatch`] unless every line of the order is in it. The order
    /// row is locked first, in its own statement, so two writers of an order queue and the second
    /// reads what the first wrote.
    pub async fn insert_order_line(
        &mut self,
        order_id: Uuid,
        product_id: Uuid,
        qty: i32,
        unit_price_cents: i64,
    ) -> Result<Option<OrderLine>, StoreError> {
        sqlx::query("SELECT 1 FROM custom_object_records WHERE id = $1 FOR NO KEY UPDATE")
            .bind(order_id)
            .execute(&mut **self)
            .await?;
        let own: Option<Option<String>> = sqlx::query_scalar(
            "SELECT substring(upper(btrim(data ->> 'currency')) FROM '^[A-Z]{3}$') \
             FROM custom_object_records WHERE id = $1 AND tenant_id = $2",
        )
        .bind(product_id)
        .bind(self.tenant_id)
        .fetch_optional(&mut **self)
        .await?;
        let Some(own) = own else { return Ok(None) };
        let currency = match own {
            Some(c) => c,
            None => self.default_currency().await?,
        };
        let order: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT currency FROM order_items WHERE order_id = $1 ORDER BY currency",
        )
        .bind(order_id)
        .fetch_all(&mut **self)
        .await?;
        if order.iter().any(|c| *c != currency) {
            return Err(StoreError::OrderCurrencyMismatch {
                order,
                line: currency,
            });
        }
        Ok(sqlx::query_as(&format!(
            "INSERT INTO order_items (id, tenant_id, order_id, order_object_id, product_id, \
               product_object_id, position, qty, unit_price_cents, currency) \
             SELECT $1, $2, o.id, o.object_id, p.id, p.object_id, \
               (SELECT COALESCE(max(position) + 1, 0) FROM order_items WHERE order_id = o.id), \
               $5, $6, $7 \
             FROM custom_object_records o, custom_object_records p \
             WHERE o.id = $3 AND p.id = $4 AND o.tenant_id = $2 AND p.tenant_id = $2 \
             RETURNING {LINE_COLS}"
        ))
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(order_id)
        .bind(product_id)
        .bind(qty)
        .bind(unit_price_cents)
        .bind(&currency)
        .fetch_optional(&mut **self)
        .await?)
    }

    pub async fn list_order_lines(&mut self, order_id: Uuid) -> Result<Vec<OrderLine>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {LINE_COLS} FROM order_items WHERE order_id = $1 ORDER BY position"
        ))
        .bind(order_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The lines of an order with their products, in one statement. `products` is the Product
    /// object and the caller's read visibility of it; `None` when they may not read products.
    pub async fn list_order_lines_with_products(
        &mut self,
        order_id: Uuid,
        products: Option<(Uuid, Visibility)>,
    ) -> Result<Vec<OrderLineProduct>, StoreError> {
        let visible = Visibility::sql(3, 4, 5);
        let (object, (user, write, owd)) = match products {
            Some((object, visibility)) => (Some(object), visibility.args()),
            None => (None, Visibility::All.args()),
        };
        Ok(sqlx::query_as(&format!(
            "SELECT i.id, i.order_id, i.product_id, i.position, i.qty, i.unit_price_cents, \
                    i.currency, i.created_at, r.id IS NOT NULL AS visible, \
                    NULLIF(btrim(r.data ->> 'Name'), '') AS name, \
                    NULLIF(btrim(r.data ->> 'sku'), '') AS sku, \
                    r.deleted_at IS NOT NULL AS deleted, \
                    COALESCE(s.quantity, {units}, 0) AS available \
             FROM order_items i \
             JOIN custom_object_records p ON p.id = i.product_id AND p.tenant_id = i.tenant_id \
             LEFT JOIN product_stock s \
               ON s.tenant_id = i.tenant_id AND s.product_id = i.product_id \
             LEFT JOIN custom_object_records r \
               ON r.id = i.product_id AND r.object_id = $2 AND {visible} \
             WHERE i.order_id = $1 ORDER BY i.position",
            units = units_sql("p.data")
        ))
        .bind(order_id)
        .bind(object)
        .bind(user)
        .bind(write)
        .bind(owd)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The sums of the lines of each of `order_ids`, per currency, in one statement.
    pub async fn order_currency_sums(
        &mut self,
        order_ids: &[Uuid],
    ) -> Result<Vec<OrderCurrencySum>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT order_id, currency, \
                    LEAST(sum(qty::numeric * unit_price_cents), 9223372036854775807)::bigint \
                      AS cents, count(*) AS lines \
             FROM order_items WHERE order_id = ANY($1) \
             GROUP BY order_id, currency ORDER BY order_id, currency",
        )
        .bind(order_ids)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The units of `product` in each of `order_ids`, in one query.
    pub async fn order_product_quantities(
        &mut self,
        order_ids: &[Uuid],
        product: Uuid,
    ) -> Result<Vec<(Uuid, i64)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT order_id, sum(qty)::bigint FROM order_items \
             WHERE order_id = ANY($1) AND product_id = $2 GROUP BY order_id",
        )
        .bind(order_ids)
        .bind(product)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The day each of `record_ids` was created, as it is lived in `zone` (`YYYY-MM-DD`).
    pub async fn record_days(
        &mut self,
        record_ids: &[Uuid],
        zone: &str,
    ) -> Result<Vec<(Uuid, String)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, to_char(created_at AT TIME ZONE $2, 'YYYY-MM-DD') \
             FROM custom_object_records WHERE id = ANY($1)",
        )
        .bind(record_ids)
        .bind(zone)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Writes a line again with another quantity: same id, position, price and currency. The
    /// caller holds the order's row lock.
    pub async fn set_order_line_qty(
        &mut self,
        line: &OrderLine,
        qty: i32,
    ) -> Result<(), StoreError> {
        // The app role may delete and insert lines, not update them.
        sqlx::query("DELETE FROM order_items WHERE id = $1")
            .bind(line.id)
            .execute(&mut **self)
            .await?;
        sqlx::query(
            "INSERT INTO order_items (id, tenant_id, order_id, order_object_id, product_id, \
               product_object_id, position, qty, unit_price_cents, currency, created_at) \
             SELECT $1, $2, o.id, o.object_id, p.id, p.object_id, $5, $6, $7, $8, $9 \
             FROM custom_object_records o, custom_object_records p \
             WHERE o.id = $3 AND p.id = $4 AND o.tenant_id = $2 AND p.tenant_id = $2",
        )
        .bind(line.id)
        .bind(self.tenant_id)
        .bind(line.order_id)
        .bind(line.product_id)
        .bind(line.position)
        .bind(qty)
        .bind(line.unit_price_cents)
        .bind(&line.currency)
        .bind(line.created_at)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Removes one line of the order; `false` when it is not a line of that order.
    pub async fn delete_order_line(
        &mut self,
        order_id: Uuid,
        line_id: Uuid,
    ) -> Result<bool, StoreError> {
        Ok(
            sqlx::query("DELETE FROM order_items WHERE id = $1 AND order_id = $2")
                .bind(line_id)
                .bind(order_id)
                .execute(&mut **self)
                .await?
                .rows_affected()
                == 1,
        )
    }

    /// The stock row of a product, creating it on first use from the Product record's `stock`
    /// value (truncated, clamped to 0..=i32::MAX, 0 when absent) with a 'seed' movement (none
    /// when 0: a ledger delta cannot be 0). The boolean is true when THIS call seeded it. The
    /// product record is locked first (`FOR NO KEY UPDATE`): every writer of its stock takes the
    /// record before the ledger row. The
    /// insert is `ON CONFLICT DO NOTHING`, so concurrent first uses seed exactly once. `None`
    /// when the record does not exist in this tenant; a record that is not a Product is a
    /// foreign key violation.
    pub async fn ensure_product_stock(
        &mut self,
        product_id: Uuid,
    ) -> Result<Option<(ProductStock, bool)>, StoreError> {
        self.ensure_product_stock_by(product_id, None).await
    }

    pub(crate) async fn ensure_product_stock_by(
        &mut self,
        product_id: Uuid,
        actor: Option<Uuid>,
    ) -> Result<Option<(ProductStock, bool)>, StoreError> {
        sqlx::query("SELECT 1 FROM custom_object_records WHERE id = $1 FOR NO KEY UPDATE")
            .bind(product_id)
            .execute(&mut **self)
            .await?;
        // A concurrent first use that rolls back after we waited on its insert leaves us with
        // neither a row of our own nor one to read: re-read the record and retry (the insert
        // then succeeds), so `None` only ever means "no such record" (T57, T56 advisory).
        for _ in 0..3 {
            if let Some(found) = self.ensure_product_stock_once(product_id, actor).await? {
                return Ok(Some(found));
            }
            let exists: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM custom_object_records WHERE id = $1)",
            )
            .bind(product_id)
            .fetch_one(&mut **self)
            .await?;
            if !exists {
                return Ok(None);
            }
        }
        Ok(None)
    }

    async fn ensure_product_stock_once(
        &mut self,
        product_id: Uuid,
        actor: Option<Uuid>,
    ) -> Result<Option<(ProductStock, bool)>, StoreError> {
        let inserted: Option<ProductStock> = sqlx::query_as(&format!(
            "INSERT INTO product_stock (tenant_id, product_id, product_object_id, quantity) \
             SELECT $1, p.id, p.object_id, COALESCE({units}, 0) \
             FROM custom_object_records p WHERE p.id = $2 AND p.tenant_id = $1 \
             ON CONFLICT (tenant_id, product_id) DO NOTHING \
             RETURNING product_id, quantity, updated_at",
            units = units_sql("p.data")
        ))
        .bind(self.tenant_id)
        .bind(product_id)
        .fetch_optional(&mut **self)
        .await?;
        if let Some(stock) = inserted {
            if stock.quantity > 0 {
                self.insert_movement(
                    &StockChange {
                        product_id,
                        delta: stock.quantity,
                        reason: StockReason::Seed,
                        order_id: None,
                        actor_id: actor,
                    },
                    None,
                )
                .await?;
            }
            self.mirror_stock(product_id, actor).await?;
            return Ok(Some((stock, true)));
        }
        let existing: Option<ProductStock> = sqlx::query_as(
            "SELECT product_id, quantity, updated_at FROM product_stock WHERE product_id = $1",
        )
        .bind(product_id)
        .fetch_optional(&mut **self)
        .await?;
        Ok(existing.map(|s| (s, false)))
    }

    /// READ-ONLY availability of products for the n8n preview (T58): the stock row when there is
    /// one, else the value `ensure_product_stock` WOULD seed from the Product record's `stock`
    /// (same truncate/clamp), so a preview agrees with the confirm that follows and writes no
    /// stock row and no ledger row. Ids that are not records of this tenant are absent.
    pub async fn product_availability(
        &mut self,
        product_ids: &[Uuid],
    ) -> Result<Vec<(Uuid, i32)>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT p.id, COALESCE(s.quantity, {units}, 0) \
             FROM custom_object_records p \
             LEFT JOIN product_stock s ON s.tenant_id = p.tenant_id AND s.product_id = p.id \
             WHERE p.tenant_id = $1 AND p.id = ANY($2)",
            units = units_sql("p.data")
        ))
        .bind(self.tenant_id)
        .bind(product_ids)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Locks (`FOR UPDATE`) the stock rows of a set of products and returns them. The ids are
    /// sorted and de-duplicated first and the rows are locked in that order, so two transactions
    /// asking for {A, B} and {B, A} queue instead of deadlocking. Products without a stock row
    /// are simply absent from the result.
    pub async fn lock_product_stock(
        &mut self,
        product_ids: &[Uuid],
    ) -> Result<Vec<ProductStock>, StoreError> {
        let mut ids = product_ids.to_vec();
        ids.sort_unstable();
        ids.dedup();
        Ok(sqlx::query_as(
            "SELECT product_id, quantity, updated_at FROM product_stock \
             WHERE product_id = ANY($1) ORDER BY product_id FOR UPDATE",
        )
        .bind(&ids)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Adds `delta` to the stock and appends the ledger row, as one guarded UPDATE: a result
    /// below zero (or above `i32::MAX`) matches no row, so nothing is written and the
    /// transaction stays usable. The caller should hold the row lock (`lock_product_stock`).
    /// The record's `stock` follows.
    pub async fn apply_stock_delta(
        &mut self,
        change: &StockChange,
    ) -> Result<ProductStock, StockError> {
        self.apply_stock_change(change, None).await
    }

    pub(crate) async fn apply_stock_change(
        &mut self,
        change: &StockChange,
        note: Option<&str>,
    ) -> Result<ProductStock, StockError> {
        if change.delta == 0 {
            return Err(StockError::ZeroDelta);
        }
        if let Some(order_id) = change.order_id {
            let exists: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM custom_object_records WHERE id = $1)",
            )
            .bind(order_id)
            .fetch_one(&mut **self)
            .await?;
            if !exists {
                return Err(StockError::OrderNotFound(order_id));
            }
        }
        let updated: Option<ProductStock> = sqlx::query_as(
            "UPDATE product_stock SET quantity = quantity + $2, updated_at = clock_timestamp() \
             WHERE product_id = $1 \
               AND quantity::bigint + $2::bigint BETWEEN 0 AND 2147483647 \
             RETURNING product_id, quantity, updated_at",
        )
        .bind(change.product_id)
        .bind(change.delta)
        .fetch_optional(&mut **self)
        .await?;
        let Some(stock) = updated else {
            let current: Option<i32> =
                sqlx::query_scalar("SELECT quantity FROM product_stock WHERE product_id = $1")
                    .bind(change.product_id)
                    .fetch_optional(&mut **self)
                    .await?;
            return Err(match current {
                None => StockError::NoStockRow(change.product_id),
                Some(available) if change.delta < 0 => StockError::Insufficient {
                    product_id: change.product_id,
                    available,
                    requested: change.delta.unsigned_abs().min(i32::MAX as u32) as i32,
                },
                Some(_) => StockError::Overflow(change.product_id),
            });
        };
        self.insert_movement(change, note).await?;
        self.mirror_stock(change.product_id, change.actor_id)
            .await?;
        Ok(stock)
    }

    async fn insert_movement(
        &mut self,
        c: &StockChange,
        note: Option<&str>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO stock_movements (id, tenant_id, product_id, order_id, order_object_id, \
               order_api_name, delta, reason, actor_id, note) \
             VALUES ($1, $2, $3, $4, (SELECT object_id FROM custom_object_records WHERE id = $4), \
               CASE WHEN $4::uuid IS NULL THEN NULL ELSE 'Order' END, $5, $6, $7, $8)",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(c.product_id)
        .bind(c.order_id)
        .bind(c.delta)
        .bind(c.reason.as_str())
        .bind(c.actor_id)
        .bind(note)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The ledger of one order, oldest first.
    pub async fn list_order_stock_movements(
        &mut self,
        order_id: Uuid,
    ) -> Result<Vec<StockMovement>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {MOVE_COLS} FROM stock_movements WHERE order_id = $1 ORDER BY created_at, id"
        ))
        .bind(order_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The ledger of one product, oldest first.
    pub async fn list_product_stock_movements(
        &mut self,
        product_id: Uuid,
    ) -> Result<Vec<StockMovement>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {MOVE_COLS} FROM stock_movements WHERE product_id = $1 ORDER BY created_at, id"
        ))
        .bind(product_id)
        .fetch_all(&mut **self)
        .await?)
    }
}
