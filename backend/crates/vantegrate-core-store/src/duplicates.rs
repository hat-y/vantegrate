//! Duplicates (sellium-records S12, S13, migration 0090): who holds a SKU and which customers
//! share an e-mail, phone or identification. Both read the generated columns the database compares.

use sqlx::FromRow;
use uuid::Uuid;

use crate::records::Visibility;
use crate::{StoreError, TenantTx};

/// Another live record that shares something with the one asked about.
#[derive(Debug, Clone, FromRow)]
pub struct Twin {
    pub id: Uuid,
    pub name: Option<String>,
    /// `email`, `phone`, `identificacion`.
    pub matches: Vec<String>,
    /// What this twin stores for each of `matches`, in the same order.
    pub values: Vec<String>,
}

/// Which values of the record may be compared: the ones its reader can read.
#[derive(Debug, Clone, Copy)]
pub struct TwinFields {
    pub email: bool,
    pub phone: bool,
    pub identification: bool,
}

/// One statement: `$1` tenant, `$2` object, `$3` record, `$4..$6` [`TwinFields`], `$7..$9` the
/// [`Visibility::args`]. A twin the visibility does not reach is not there. Public so a test can
/// EXPLAIN exactly what runs.
pub fn twins_sql() -> String {
    let visible = Visibility::sql(7, 8, 9);
    let branch = |column: &str, kind: &str, on: &str| {
        format!(
            "SELECT o.id, '{kind}' AS kind FROM me JOIN custom_object_records o \
               ON o.tenant_id = $1 AND o.object_id = $2 AND o.{column} = me.{column} \
             WHERE {on} AND o.{column} IS NOT NULL AND o.deleted_at IS NULL AND o.id <> me.id"
        )
    };
    format!(
        "WITH me AS MATERIALIZED ( \
            SELECT id, twin_email, twin_phone, twin_identification \
            FROM custom_object_records WHERE id = $3 \
         ), hit AS ({email} UNION ALL {phone} UNION ALL {identification}) \
         SELECT r.id, NULLIF(btrim(r.data ->> 'Name'), '') AS name, \
                array_agg(h.kind ORDER BY h.kind) AS matches, \
                array_agg(btrim(r.data ->> h.kind) ORDER BY h.kind) AS values \
         FROM hit h JOIN custom_object_records r ON r.id = h.id \
         WHERE {visible} \
         GROUP BY r.id ORDER BY r.created_at, r.id LIMIT 5",
        email = branch("twin_email", "email", "$4"),
        phone = branch("twin_phone", "phone", "$5"),
        identification = branch("twin_identification", "identificacion", "$6"),
    )
}

impl TenantTx {
    /// The twins of record `id` of `object_id` that `visibility` reaches. The caller has checked
    /// that the person reads the record itself.
    pub async fn record_twins(
        &mut self,
        object_id: Uuid,
        id: Uuid,
        fields: TwinFields,
        visibility: Visibility,
    ) -> Result<Vec<Twin>, StoreError> {
        let (user, write, owd) = visibility.args();
        Ok(sqlx::query_as(&twins_sql())
            .bind(self.tenant_id)
            .bind(object_id)
            .bind(id)
            .bind(fields.email)
            .bind(fields.phone)
            .bind(fields.identification)
            .bind(user)
            .bind(write)
            .bind(owd)
            .fetch_all(&mut **self)
            .await?)
    }

    /// The live record of the Product object, other than `except`, that holds `sku`. Writers of
    /// one SKU queue on it until their transaction ends, so two cannot both find it free.
    pub async fn lock_sku_holder(
        &mut self,
        object_id: Uuid,
        sku: &str,
        except: Option<Uuid>,
    ) -> Result<Option<Uuid>, StoreError> {
        sqlx::query("SELECT lock_product_sku($1, $2)")
            .bind(self.tenant_id)
            .bind(sku)
            .execute(&mut **self)
            .await?;
        Ok(sqlx::query_scalar(
            "SELECT id FROM custom_object_records \
             WHERE tenant_id = $1 AND object_id = $2 AND sku_key = left(lower(btrim($3)), 200) \
               AND deleted_at IS NULL AND ($4::uuid IS NULL OR id <> $4) \
             ORDER BY created_at, id LIMIT 1",
        )
        .bind(self.tenant_id)
        .bind(object_id)
        .bind(sku)
        .bind(except)
        .fetch_optional(&mut **self)
        .await?)
    }
}
