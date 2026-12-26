//! One stock number (sellium-records S1-S4): the ledger of `orders` is the source and the Product
//! record's `stock` its mirror. Record writes reach the ledger through `before_record_write` /
//! `after_record_write`, so no path writes one without the other.

use chrono::{DateTime, NaiveDate, Utc};
use serde_json::{Map, Value};
use sqlx::FromRow;
use uuid::Uuid;

use crate::orders::{StockChange, StockError, StockReason};
use crate::records::Visibility;
use crate::{StoreError, TenantTx, new_id};

/// The units a record's `stock` value stands for: truncated and clamped to the ledger's range,
/// NULL when it is not a number.
pub(crate) fn units_sql(data: &str) -> String {
    format!(
        "CASE WHEN jsonb_typeof({data} -> 'stock') = 'number' THEN \
         LEAST(GREATEST(trunc(({data} ->> 'stock')::numeric), 0), 2147483647)::int END"
    )
}

/// What a write of a Product's data does to the ledger.
pub(crate) struct StockWrite {
    /// The number the write sets; `None` when it leaves `stock` as it was or removes it.
    count: Option<i32>,
}

/// One page of a product's movements, newest first: `$1` tenant, `$2` product, `$3` the last
/// movement of the previous page (or NULL), `$4` how many.
pub const MOVEMENTS_PAGE_SQL: &str = "\
    SELECT m.id, m.reason, m.delta, m.quantity_after, m.note, u.display_name AS actor_name, \
           m.order_id, m.created_at \
    FROM stock_movements m \
    LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.actor_id \
    WHERE m.tenant_id = $1 AND m.product_id = $2 \
      AND (m.created_at, m.id) < ( \
          COALESCE((SELECT c.created_at FROM stock_movements c \
              WHERE c.tenant_id = $1 AND c.product_id = $2 AND c.id = $3), 'infinity'), \
          COALESCE($3, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)) \
    ORDER BY m.created_at DESC, m.id DESC LIMIT $4";

/// The columns of the movements of a product a person can order by.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MovementSort {
    /// What happened, in the order the screen names it.
    What,
    #[default]
    When,
    Change,
    Left,
}

impl MovementSort {
    fn key(self, alias: &str) -> String {
        match self {
            // «Ajuste», «Ajuste por conteo», «Entró mercadería», «Pedido cancelado», «Pedido
            // confirmado», «Pedido vuelto a borrador», «Rotura o pérdida», «Stock inicial».
            Self::What => format!(
                "array_position(ARRAY['adjust','count','received','cancel','confirm',\
                 'rollback','lost','seed'], {alias}.reason)"
            ),
            Self::When => format!("{alias}.created_at"),
            Self::Change => format!("{alias}.delta"),
            Self::Left => format!("{alias}.quantity_after"),
        }
    }
}

/// Which movements of a product and in what order; newest first and all of them by default.
#[derive(Debug, Clone, Default)]
pub struct MovementQuery {
    pub sort: MovementSort,
    /// Only meaningful with `sort`; the default list is newest first.
    pub ascending: bool,
    pub reason: Option<String>,
    /// Both days included, as they are lived in `zone`.
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    /// The time zone of the tenant.
    pub zone: String,
}

impl MovementQuery {
    /// `$1`-`$4` as in [`MOVEMENTS_PAGE_SQL`], `$5` reason, `$6` from, `$7` to, `$8` zone.
    fn sql(&self) -> String {
        if self.sort == MovementSort::When
            && !self.ascending
            && self.reason.is_none()
            && self.from.is_none()
            && self.to.is_none()
        {
            return MOVEMENTS_PAGE_SQL.to_string();
        }
        let (key, cursor_key) = (self.sort.key("m"), self.sort.key("c"));
        let (after, dir) = if self.ascending {
            (">", "ASC")
        } else {
            ("<", "DESC")
        };
        let day = "::date::timestamp AT TIME ZONE $8";
        format!(
            "SELECT m.id, m.reason, m.delta, m.quantity_after, m.note, \
                    u.display_name AS actor_name, m.order_id, m.created_at \
             FROM stock_movements m \
             LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.actor_id \
             WHERE m.tenant_id = $1 AND m.product_id = $2 \
               AND ($5::text IS NULL OR m.reason = $5) \
               AND ($6::date IS NULL OR m.created_at >= $6{day}) \
               AND ($7::date IS NULL OR m.created_at < ($7::date + 1){day}) \
               AND (NOT EXISTS (SELECT 1 FROM stock_movements c \
                        WHERE c.tenant_id = $1 AND c.product_id = $2 AND c.id = $3) \
                    OR ({key}, m.created_at, m.id) {after} \
                       (SELECT {cursor_key}, c.created_at, c.id FROM stock_movements c \
                        WHERE c.tenant_id = $1 AND c.product_id = $2 AND c.id = $3)) \
             ORDER BY {key} {dir}, m.created_at {dir}, m.id {dir} LIMIT $4"
        )
    }
}

#[derive(Debug, Clone, FromRow)]
pub struct MovementRow {
    pub id: Uuid,
    pub reason: String,
    pub delta: i32,
    pub quantity_after: i32,
    pub note: Option<String>,
    pub actor_name: Option<String>,
    pub order_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

/// A number a person writes down with «Ajustar stock».
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Adjustment {
    /// The number counted.
    Count(i32),
    /// Units that came in.
    Received(i32),
    /// Units broken or lost.
    Lost(i32),
}

impl TenantTx {
    /// Called with the data about to be stored in record `id`: a Product whose `stock` changes
    /// gets its ledger row from the number it still holds. `None` for any other object.
    pub(crate) async fn before_record_write(
        &mut self,
        id: Uuid,
        data: &Map<String, Value>,
    ) -> Result<Option<StockWrite>, StoreError> {
        let new = "$2::text::jsonb";
        let found: Option<(Option<i32>, bool)> = sqlx::query_as(&format!(
            "SELECT {units}, (r.data -> 'stock') IS DISTINCT FROM ({new} -> 'stock') \
             FROM custom_object_records r \
             JOIN object_definitions o ON o.id = r.object_id AND o.tenant_id = r.tenant_id \
             WHERE r.id = $1 AND o.api_name = 'Product'",
            units = units_sql(new)
        ))
        .bind(id)
        .bind(Value::Object(data.clone()).to_string())
        .fetch_optional(&mut **self)
        .await?;
        let Some((units, changed)) = found else {
            return Ok(None);
        };
        let count = units.filter(|_| changed);
        // Also when the number is removed: the ledger must know it before the record forgets it.
        if changed {
            self.ensure_product_stock(id).await?;
        }
        Ok(Some(StockWrite { count }))
    }

    /// The second half of [`Self::before_record_write`]: the number written is a count, and the
    /// record ends up saying what the ledger says.
    pub(crate) async fn after_record_write(
        &mut self,
        id: Uuid,
        write: StockWrite,
        actor: Uuid,
    ) -> Result<(), StoreError> {
        if let Some(count) = write.count {
            match self
                .adjust_stock(id, Adjustment::Count(count), None, actor)
                .await
            {
                Ok(_) => {}
                Err(StockError::Store(e)) => return Err(e),
                // The row was ensured before the write and a count from 0 up always applies.
                Err(_) => return Err(StoreError::Db(sqlx::Error::RowNotFound)),
            }
        }
        self.mirror_stock(id, Some(actor)).await
    }

    /// A new record: a Product with a number starts its ledger with it, as its creator's.
    pub(crate) async fn start_product_stock(
        &mut self,
        id: Uuid,
        actor: Option<Uuid>,
    ) -> Result<bool, StoreError> {
        let numbered: Option<bool> = sqlx::query_scalar(
            "SELECT jsonb_typeof(r.data -> 'stock') = 'number' FROM custom_object_records r \
             JOIN object_definitions o ON o.id = r.object_id AND o.tenant_id = r.tenant_id \
             WHERE r.id = $1 AND o.api_name = 'Product'",
        )
        .bind(id)
        .fetch_optional(&mut **self)
        .await?
        .flatten();
        if numbered != Some(true) {
            return Ok(false);
        }
        self.ensure_product_stock_by(id, actor).await?;
        Ok(true)
    }

    /// Writes the ledger's number into the record's `stock`. Only called by what moves the ledger
    /// and by record writes, which already hold the record's row lock.
    pub(crate) async fn mirror_stock(
        &mut self,
        product_id: Uuid,
        actor: Option<Uuid>,
    ) -> Result<(), StoreError> {
        let written = sqlx::query(
            "UPDATE custom_object_records r \
             SET data = jsonb_set(r.data, '{stock}', to_jsonb(s.quantity)), updated_at = now(), \
                 last_modified_by = COALESCE($2, r.last_modified_by) \
             FROM product_stock s \
             WHERE r.id = $1 AND s.tenant_id = r.tenant_id AND s.product_id = r.id \
               AND r.data -> 'stock' IS DISTINCT FROM to_jsonb(s.quantity)",
        )
        .bind(product_id)
        .bind(actor)
        .execute(&mut **self)
        .await?
        .rows_affected();
        if written > 0 {
            self.sync_field_index(product_id).await?;
        }
        Ok(())
    }

    // ── Many products at once (a load) ──────────────────────────────────────────────────────

    /// The ledger of the products of `ids` that have a number and none yet, started from it as
    /// `ensure_product_stock_by` does for one: a row, a `seed` movement when above zero.
    pub async fn start_product_stocks(
        &mut self,
        ids: &[Uuid],
        actor: Option<Uuid>,
        only_numbered: bool,
    ) -> Result<(), StoreError> {
        let started: Vec<(Uuid, i32)> = sqlx::query_as(&format!(
            "INSERT INTO product_stock (tenant_id, product_id, product_object_id, quantity) \
             SELECT $1, p.id, p.object_id, COALESCE({units}, 0) \
             FROM custom_object_records p \
             JOIN object_definitions o ON o.id = p.object_id AND o.tenant_id = p.tenant_id \
             WHERE p.id = ANY($2) AND p.tenant_id = $1 AND o.api_name = 'Product' \
               AND (NOT $3 OR jsonb_typeof(p.data -> 'stock') = 'number') \
             ORDER BY p.id ON CONFLICT (tenant_id, product_id) DO NOTHING \
             RETURNING product_id, quantity",
            units = units_sql("p.data")
        ))
        .bind(self.tenant_id)
        .bind(ids)
        .bind(only_numbered)
        .fetch_all(&mut **self)
        .await?;
        let (ids, deltas): (Vec<Uuid>, Vec<i32>) =
            started.iter().copied().filter(|(_, n)| *n > 0).unzip();
        self.insert_movements(&ids, &deltas, "seed", actor).await?;
        let started: Vec<Uuid> = started.into_iter().map(|(id, _)| id).collect();
        self.mirror_stocks(&started, actor).await
    }

    async fn insert_movements(
        &mut self,
        products: &[Uuid],
        deltas: &[i32],
        reason: &str,
        actor: Option<Uuid>,
    ) -> Result<(), StoreError> {
        if products.is_empty() {
            return Ok(());
        }
        let movements: Vec<Uuid> = products.iter().map(|_| new_id()).collect();
        sqlx::query(
            "INSERT INTO stock_movements (id, tenant_id, product_id, delta, reason, actor_id) \
             SELECT m.id, $1, m.product, m.delta, $5, $6 \
             FROM unnest($2::uuid[], $3::uuid[], $4::int4[]) AS m(id, product, delta)",
        )
        .bind(self.tenant_id)
        .bind(movements)
        .bind(products)
        .bind(deltas)
        .bind(reason)
        .bind(actor)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The numbers written in a load are counts, as [`Self::adjust_stock`] takes one: a movement
    /// for each that differs. The rows exist (`start_product_stocks`).
    pub async fn count_product_stocks(
        &mut self,
        ids: &[Uuid],
        counts: &[i32],
        actor: Uuid,
    ) -> Result<(), StoreError> {
        let current = self.lock_product_stock(ids).await?;
        let current: std::collections::HashMap<Uuid, i32> = current
            .into_iter()
            .map(|s| (s.product_id, s.quantity))
            .collect();
        let (moved, deltas): (Vec<Uuid>, Vec<i32>) = ids
            .iter()
            .zip(counts)
            .filter_map(|(id, n)| Some((*id, *n - *current.get(id)?)))
            .filter(|(_, delta)| *delta != 0)
            .unzip();
        sqlx::query(
            "UPDATE product_stock s SET quantity = s.quantity + m.delta, \
             updated_at = clock_timestamp() \
             FROM unnest($1::uuid[], $2::int4[]) AS m(product, delta) \
             WHERE s.product_id = m.product",
        )
        .bind(&moved)
        .bind(&deltas)
        .execute(&mut **self)
        .await?;
        self.insert_movements(&moved, &deltas, "count", Some(actor))
            .await
    }

    /// [`Self::mirror_stock`] of many products.
    pub async fn mirror_stocks(
        &mut self,
        ids: &[Uuid],
        actor: Option<Uuid>,
    ) -> Result<(), StoreError> {
        let written: Vec<Uuid> = sqlx::query_scalar(
            "UPDATE custom_object_records r \
             SET data = jsonb_set(r.data, '{stock}', to_jsonb(s.quantity)), updated_at = now(), \
                 last_modified_by = COALESCE($2, r.last_modified_by) \
             FROM product_stock s \
             WHERE r.id = ANY($1) AND s.tenant_id = r.tenant_id AND s.product_id = r.id \
               AND r.data -> 'stock' IS DISTINCT FROM to_jsonb(s.quantity) \
             RETURNING r.id",
        )
        .bind(ids)
        .bind(actor)
        .fetch_all(&mut **self)
        .await?;
        if !written.is_empty() {
            self.sync_field_indexes(&written).await?;
        }
        Ok(())
    }

    /// Applies an adjustment and returns the stock left; `Ok(None)` when a count matches what
    /// there already is (nothing is written).
    pub async fn adjust_stock(
        &mut self,
        product_id: Uuid,
        adjustment: Adjustment,
        note: Option<&str>,
        actor: Uuid,
    ) -> Result<Option<i32>, StockError> {
        self.ensure_product_stock(product_id).await?;
        let Some(current) = self.lock_product_stock(&[product_id]).await?.pop() else {
            return Err(StockError::NoStockRow(product_id));
        };
        let (delta, reason) = match adjustment {
            Adjustment::Count(n) => (n - current.quantity, StockReason::Count),
            Adjustment::Received(n) => (n, StockReason::Received),
            Adjustment::Lost(n) => (-n, StockReason::Lost),
        };
        if delta == 0 {
            return Ok(None);
        }
        let change = StockChange {
            product_id,
            delta,
            reason,
            order_id: None,
            actor_id: Some(actor),
        };
        Ok(Some(self.apply_stock_change(&change, note).await?.quantity))
    }

    /// [`MOVEMENTS_PAGE_SQL`].
    pub async fn product_movements_page(
        &mut self,
        product_id: Uuid,
        after: Option<Uuid>,
        limit: i64,
        query: &MovementQuery,
    ) -> Result<Vec<MovementRow>, StoreError> {
        let sql = query.sql();
        let mut statement = sqlx::query_as(&sql)
            .bind(self.tenant_id)
            .bind(product_id)
            .bind(after)
            .bind(limit);
        if sql != MOVEMENTS_PAGE_SQL {
            statement = statement
                .bind(&query.reason)
                .bind(query.from)
                .bind(query.to)
                .bind(&query.zone);
        }
        Ok(statement.fetch_all(&mut **self).await?)
    }

    /// Number of each of `order_ids` that `visibility` reaches, in one query.
    pub async fn visible_order_numbers(
        &mut self,
        order_object: Uuid,
        order_ids: &[Uuid],
        visibility: Visibility,
    ) -> Result<Vec<(Uuid, String)>, StoreError> {
        let visible = Visibility::sql(3, 4, 5);
        let (user, write, owd) = visibility.args();
        Ok(sqlx::query_as(&format!(
            "SELECT r.id, COALESCE(r.data ->> 'orderNumber', '') FROM custom_object_records r \
             WHERE r.object_id = $1 AND r.id = ANY($2) AND r.deleted_at IS NULL AND {visible}"
        ))
        .bind(order_object)
        .bind(order_ids)
        .bind(user)
        .bind(write)
        .bind(owd)
        .fetch_all(&mut **self)
        .await?)
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    fn sources(dir: &Path, out: &mut Vec<(String, String)>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                sources(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                let text = std::fs::read_to_string(&path).unwrap();
                out.push((path.display().to_string(), text));
            }
        }
    }

    /// A new writer of the ledger or of record data must go through the files that keep both
    /// equal.
    #[test]
    fn only_the_files_that_keep_both_equal_write_the_ledger_or_record_data() {
        let crates = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let mut files = Vec::new();
        for entry in std::fs::read_dir(crates).unwrap() {
            let src = entry.unwrap().path().join("src");
            if src.is_dir() {
                sources(&src, &mut files);
            }
        }
        let writes = [
            ("INTO product_stock", &["orders.rs", "stock.rs"][..]),
            ("UPDATE product_stock", &["orders.rs", "stock.rs"]),
            ("INTO stock_movements", &["orders.rs", "stock.rs"]),
            (
                "INTO custom_object_records",
                &["records.rs", "catalog.rs", "stock.rs"],
            ),
            ("UPDATE custom_object_records", &["records.rs", "stock.rs"]),
        ];
        for (statement, allowed) in writes {
            for (path, text) in &files {
                let ours = allowed
                    .iter()
                    .any(|f| path.ends_with(&format!("vantegrate-core-store/src/{f}")));
                assert!(ours || !text.contains(statement), "{path}: {statement}");
            }
        }
    }
}
