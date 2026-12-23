//! Public catalog reads and the n8n customer upsert (T44, ADR-0001 D49). The catalog is a
//! projection of the builtin `Product` and `Category` records of one tenant: a product is public
//! when its record is live, the `Product` definition is active, its `status` is `activo`/`active`
//! (missing or blank counts as `activo`, as in TS `co-public-catalog.ts:230-232`) and its
//! `familyId` names a live `Category` record (TS skipped products without a resolvable category
//! AFTER paging, so a page could come back short; the join here keeps `total` and the page
//! consistent). Stock comes from `product_stock` when the product has a row.
//!
//! Text matching is done on the stored JSON; interpretation of the values (price, image keys,
//! slug fallbacks) lives in the API layer, which receives the raw `data` object.

use serde_json::{Map, Value};
use sqlx::FromRow;
use uuid::Uuid;

use crate::records::{RECORD_COLS, RecordRow};
use crate::{StoreError, TenantTx, new_id};

fn object(text: &str) -> Map<String, Value> {
    match serde_json::from_str(text) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

/// A public product with its category record and inventory.
#[derive(Debug, Clone, FromRow)]
pub struct CatalogProductRow {
    pub id: Uuid,
    data: String,
    pub stock: Option<i32>,
    pub category_id: Uuid,
    category_data: String,
}

impl CatalogProductRow {
    pub fn data(&self) -> Map<String, Value> {
        object(&self.data)
    }

    pub fn category_data(&self) -> Map<String, Value> {
        object(&self.category_data)
    }
}

/// A live `Category` record and how many public products point at it.
#[derive(Debug, Clone, FromRow)]
pub struct CatalogCategoryRow {
    pub id: Uuid,
    data: String,
    pub product_count: i64,
}

impl CatalogCategoryRow {
    pub fn data(&self) -> Map<String, Value> {
        object(&self.data)
    }
}

/// What the product list filters on. `search` is a plain substring (wildcards are escaped).
#[derive(Debug, Clone, Copy, Default)]
pub struct CatalogQuery<'a> {
    pub category_slug: Option<&'a str>,
    pub search: Option<&'a str>,
    pub slug: Option<&'a str>,
    pub limit: i64,
    pub offset: i64,
}

const PUBLIC_PRODUCTS: &str = "\
    FROM custom_object_records p \
    JOIN object_definitions po ON po.id = p.object_id AND po.tenant_id = p.tenant_id \
         AND po.api_name = 'Product' AND po.is_active \
    JOIN custom_object_records c ON c.tenant_id = p.tenant_id AND c.id::text = p.data ->> 'familyId' \
         AND c.deleted_at IS NULL \
    JOIN object_definitions co ON co.id = c.object_id AND co.tenant_id = c.tenant_id \
         AND co.api_name = 'Category' AND co.is_active \
    LEFT JOIN product_stock s ON s.tenant_id = p.tenant_id AND s.product_id = p.id \
    WHERE p.tenant_id = $1 AND p.deleted_at IS NULL \
      AND COALESCE(NULLIF(p.data ->> 'status', ''), 'activo') IN ('activo', 'active') \
      AND ($2::text IS NULL OR c.data ->> 'slug' = $2) \
      AND ($3::text IS NULL OR p.data ->> 'Name' ILIKE $3 ESCAPE '\\' \
           OR p.data ->> 'name' ILIKE $3 ESCAPE '\\' \
           OR p.data ->> 'shortDescription' ILIKE $3 ESCAPE '\\') \
      AND ($4::text IS NULL OR p.data ->> 'slug' = $4)";

fn like_pattern(search: &str) -> String {
    let mut out = String::from("%");
    for ch in search.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('%');
    out
}

impl TenantTx {
    /// Public products ordered by name (then id, so paging is stable) and the unpaged total.
    pub async fn catalog_products(
        &mut self,
        q: &CatalogQuery<'_>,
    ) -> Result<(i64, Vec<CatalogProductRow>), StoreError> {
        let pattern = q.search.map(like_pattern);
        let total: i64 = sqlx::query_scalar(&format!("SELECT count(*) {PUBLIC_PRODUCTS}"))
            .bind(self.tenant_id)
            .bind(q.category_slug)
            .bind(&pattern)
            .bind(q.slug)
            .fetch_one(&mut **self)
            .await?;
        let rows = sqlx::query_as(&format!(
            "SELECT p.id, p.data::text AS data, s.quantity AS stock, c.id AS category_id, \
             c.data::text AS category_data {PUBLIC_PRODUCTS} \
             ORDER BY COALESCE(p.data ->> 'Name', p.data ->> 'name'), p.id LIMIT $5 OFFSET $6"
        ))
        .bind(self.tenant_id)
        .bind(q.category_slug)
        .bind(&pattern)
        .bind(q.slug)
        .bind(q.limit)
        .bind(q.offset)
        .fetch_all(&mut **self)
        .await?;
        Ok((total, rows))
    }

    /// Live `Category` records (name order; the caller applies `displayOrder`) with the number of
    /// public products of each.
    pub async fn catalog_categories(&mut self) -> Result<Vec<CatalogCategoryRow>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT c.id, c.data::text AS data, \
               (SELECT count(*) FROM custom_object_records p \
                JOIN object_definitions po ON po.id = p.object_id AND po.tenant_id = p.tenant_id \
                  AND po.api_name = 'Product' AND po.is_active \
                WHERE p.tenant_id = c.tenant_id AND p.deleted_at IS NULL \
                  AND p.data ->> 'familyId' = c.id::text \
                  AND COALESCE(NULLIF(p.data ->> 'status', ''), 'activo') IN ('activo', 'active') \
               ) AS product_count \
             FROM custom_object_records c \
             JOIN object_definitions co ON co.id = c.object_id AND co.tenant_id = c.tenant_id \
               AND co.api_name = 'Category' AND co.is_active \
             WHERE c.tenant_id = $1 AND c.deleted_at IS NULL \
             ORDER BY COALESCE(c.data ->> 'Name', c.data ->> 'name'), c.id \
             LIMIT 1000",
        )
        .bind(self.tenant_id)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The oldest live Customer whose phone, once reduced to digits and spelled the way WhatsApp
    /// session keys are (`54` + 10 digits becomes `549` + 10), equals `session_key`.
    pub async fn find_customer_by_wa_session(
        &mut self,
        session_key: &str,
    ) -> Result<Option<(Uuid, String)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, name FROM ( \
               SELECT r.id, \
                      COALESCE( \
                        NULLIF(btrim(r.data ->> 'Name'), ''), \
                        NULLIF(btrim(r.data ->> 'name'), ''), \
                        'Cliente') AS name, \
                      regexp_replace(COALESCE(r.data ->> 'phone', ''), '[^0-9]', '', 'g') AS digits, \
                      r.created_at \
               FROM custom_object_records r \
               JOIN object_definitions o \
                 ON o.id = r.object_id AND o.tenant_id = r.tenant_id \
                AND o.api_name = 'Customer' AND o.is_active \
               WHERE r.tenant_id = $2 AND r.deleted_at IS NULL \
             ) AS phones \
             WHERE digits <> '' AND ( \
               CASE \
                 WHEN length(digits) = 12 AND left(digits, 2) = '54' AND left(digits, 3) <> '549' \
                 THEN '549' || substring(digits from 3) \
                 ELSE digits \
               END) = $1 \
             ORDER BY created_at, id LIMIT 1",
        )
        .bind(session_key)
        .bind(self.tenant_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// The oldest live record of the object whose `phone` is exactly `phone` (n8n customer match
    /// key, TS `co-customers.ts:196-215`).
    pub async fn find_record_by_phone(
        &mut self,
        object_id: Uuid,
        phone: &str,
    ) -> Result<Option<RecordRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "SELECT {RECORD_COLS} FROM custom_object_records \
             WHERE tenant_id = $1 AND object_id = $2 AND deleted_at IS NULL \
               AND data ->> 'phone' = $3 ORDER BY created_at, id LIMIT 1"
        ))
        .bind(self.tenant_id)
        .bind(object_id)
        .bind(phone)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// A new record for an n8n agent: `id` is the pinned one or a fresh UUIDv7, `owner` (creator
    /// and last editor too) may be absent, as in TS where `X-Agent-Session-User` is optional. A
    /// taken `id` is a unique violation (`StoreError::is_unique_violation`).
    pub async fn insert_agent_record(
        &mut self,
        object_id: Uuid,
        id: Option<Uuid>,
        data: &Map<String, Value>,
        owner: Option<Uuid>,
    ) -> Result<RecordRow, StoreError> {
        let row: RecordRow = sqlx::query_as(&format!(
            "INSERT INTO custom_object_records \
             (id, tenant_id, object_id, data, owner_id, created_by, last_modified_by) \
             VALUES ($1, $2, $3, $4::text::jsonb, $5, $5, $5) RETURNING {RECORD_COLS}"
        ))
        .bind(id.unwrap_or_else(new_id))
        .bind(self.tenant_id)
        .bind(object_id)
        .bind(Value::Object(data.clone()).to_string())
        .bind(owner)
        .fetch_one(&mut **self)
        .await?;
        self.sync_field_index(row.id).await?;
        if self.start_product_stock(row.id, owner).await? {
            return self.stored_record(row.id).await;
        }
        Ok(row)
    }
}
