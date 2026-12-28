//! The files a person brings into Sellium (sellium-excel, migration 0104): the draft between the
//! review and the save, the journal that undoes a saved one, and the batched look-up of the
//! records a file may already name. Only on a [`TenantTx`] (RLS).

use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::records::Visibility;
use crate::{StoreError, TenantTx, new_id};

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ImportRow {
    pub id: Uuid,
    pub user_id: Uuid,
    pub object: String,
    pub file_name: String,
    pub status: String,
    pub sheets: String,
    pub setup: String,
    pub result: Option<String>,
    pub undo_result: Option<String>,
    pub expires_at: DateTime<Utc>,
}

/// A finished load as listed: never its sheets.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct FinishedImport {
    pub id: Uuid,
    pub file_name: String,
    pub status: String,
    pub result: String,
    pub expires_at: DateTime<Utc>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ImportRecord {
    pub record_id: Uuid,
    /// `created`, `updated` or `category`.
    pub action: String,
    pub row_number: i32,
    pub before: Option<String>,
    pub after: String,
}

/// How a record a row may name is found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchKey {
    Sku,
    Identification,
    Email,
}

impl MatchKey {
    /// The generated column of migration 0090 and how a value is compared with it.
    fn column(self) -> (&'static str, &'static str) {
        match self {
            Self::Sku => ("sku_key", "NULLIF(left(lower(btrim(k.v)), 200), '')"),
            Self::Email => ("twin_email", "NULLIF(left(lower(btrim(k.v)), 200), '')"),
            Self::Identification => (
                "twin_identification",
                "NULLIF(left(regexp_replace(lower(regexp_replace(k.v, '[^[:alnum:]]', '', 'g')), \
                 '^(0+|sn|na)$', ''), 200), '')",
            ),
        }
    }
}

/// The letters two names may differ in and still be the same one; what `FOLD_FROM` has beyond
/// `FOLD_TO` (combining accents) is dropped. The database and [`name_key`] share them. «ñ» is a
/// letter of its own, not an «n» with an accent: only its capital is folded.
const FOLD_FROM: &str =
    "ÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑáàäâãéèëêíìïîóòöôõúùüû\u{a0}\u{300}\u{301}\u{302}\u{303}\u{308}";
const FOLD_TO: &str = "aaaaaeeeeiiiiooooouuuuñaaaaaeeeeiiiiooooouuuu ";
/// «ñ» written as two characters, made one before anything is folded.
const DECOMPOSED_ENIE: &str = "n\u{303}";

/// A name as two are compared: capitals, accents and extra spaces do not count.
pub fn name_key(raw: &str) -> String {
    let folded: String = raw
        .to_lowercase()
        .replace(DECOMPOSED_ENIE, "ñ")
        .chars()
        .filter_map(|c| match FOLD_FROM.chars().position(|f| f == c) {
            Some(at) => FOLD_TO.chars().nth(at),
            None => Some(c),
        })
        .collect();
    folded.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Two names with the same one of these may be the same, but only [`name_key`] says so.
pub fn similar_name_key(raw: &str) -> String {
    name_key(raw).replace('ñ', "n")
}

/// A record that has the value asked for at position `at`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Matched {
    pub at: i64,
    pub id: Uuid,
    pub data: String,
    pub readable: bool,
    pub writable: bool,
    /// Looked up by name: it is the same one, not only a similar one. See [`similar_name_key`].
    #[sqlx(default)]
    pub exact: bool,
}

const COLS: &str = "id, user_id, object, file_name, status, sheets::text AS sheets, \
     setup::text AS setup, result::text AS result, undo_result::text AS undo_result, expires_at";

impl TenantTx {
    pub async fn insert_import(
        &mut self,
        user: Uuid,
        object: &str,
        file_name: &str,
        sheets: &str,
        setup: &str,
    ) -> Result<ImportRow, StoreError> {
        Ok(sqlx::query_as(
            "INSERT INTO sellium_imports \
             (id, tenant_id, user_id, object, file_name, sheets, setup, expires_at) \
             VALUES ($1, $2, $3, $4, $5, $6::text::jsonb, $7::text::jsonb, \
                     now() + interval '23 hours') \
             RETURNING id, user_id, object, file_name, status, '[]' AS sheets, \
               setup::text AS setup, result::text AS result, \
               undo_result::text AS undo_result, expires_at",
        )
        .bind(new_id())
        .bind(self.tenant_id)
        .bind(user)
        .bind(object)
        .bind(file_name)
        .bind(sheets)
        .bind(setup)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Removes the company's expired loads, but one being saved or undone.
    pub async fn purge_expired_imports(&mut self) -> Result<u64, StoreError> {
        let done = sqlx::query(
            "DELETE FROM sellium_imports WHERE id IN ( \
               SELECT id FROM (SELECT id FROM sellium_imports WHERE expires_at < now() \
                               OFFSET 0) old \
               WHERE pg_try_advisory_xact_lock(hashtextextended($1 || id::text, 0)))",
        )
        .bind(self.claim_prefix())
        .execute(&mut **self)
        .await?;
        Ok(done.rows_affected())
    }

    /// Keeps the person's newest `keep` drafts and removes the older ones, but one being saved.
    pub async fn prune_import_drafts(&mut self, user: Uuid, keep: i64) -> Result<(), StoreError> {
        sqlx::query(
            "DELETE FROM sellium_imports WHERE id IN ( \
               SELECT id FROM (SELECT id FROM sellium_imports \
                               WHERE user_id = $2 AND status = 'draft' \
                               ORDER BY created_at DESC, id DESC OFFSET $3) old \
               WHERE pg_try_advisory_xact_lock(hashtextextended($1 || id::text, 0)))",
        )
        .bind(self.claim_prefix())
        .bind(user)
        .bind(keep)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// A live load of this person; `lock` takes its row until the transaction ends.
    pub async fn find_import(
        &mut self,
        id: Uuid,
        user: Uuid,
        lock: bool,
    ) -> Result<Option<ImportRow>, StoreError> {
        let lock = if lock { " FOR UPDATE" } else { "" };
        Ok(sqlx::query_as(&format!(
            "SELECT {COLS} FROM sellium_imports \
             WHERE id = $1 AND user_id = $2 AND expires_at >= now(){lock}"
        ))
        .bind(id)
        .bind(user)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// The person's saved or undone loads of an object that can still be opened, newest saved
    /// first: `expires_at` is set by the save alone, always the same time after it.
    pub async fn finished_imports(
        &mut self,
        user: Uuid,
        object: &str,
    ) -> Result<Vec<FinishedImport>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, file_name, status, result::text AS result, expires_at \
             FROM sellium_imports \
             WHERE user_id = $1 AND object = $2 AND status IN ('saved', 'undone') \
                   AND expires_at >= now() \
             ORDER BY expires_at DESC, id DESC LIMIT 100",
        )
        .bind(user)
        .bind(object)
        .fetch_all(&mut **self)
        .await?)
    }

    pub async fn set_import_setup(&mut self, id: Uuid, setup: &str) -> Result<(), StoreError> {
        sqlx::query("UPDATE sellium_imports SET setup = $2::text::jsonb WHERE id = $1")
            .bind(id)
            .bind(setup)
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// The person's newest load of one attachment and object made in a conversation:
    /// `(id, status, expired)`.
    pub async fn latest_thread_import(
        &mut self,
        user: Uuid,
        thread: Uuid,
        attachment: Uuid,
        object: &str,
    ) -> Result<Option<(Uuid, String, bool)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, status, expires_at < now() FROM sellium_imports \
             WHERE user_id = $1 AND setup ->> 'thread' = $2 AND setup ->> 'attachment' = $3 \
               AND object = $4 ORDER BY id DESC LIMIT 1",
        )
        .bind(user)
        .bind(thread.to_string())
        .bind(attachment.to_string())
        .bind(object)
        .fetch_optional(&mut **self)
        .await?)
    }

    /// Alone, until the transaction ends, at making and cancelling the cards of the loads of a
    /// conversation.
    pub async fn lock_thread_imports(&mut self, thread: Uuid) -> Result<(), StoreError> {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!("vantios-import-cards:{}:{thread}", self.tenant_id))
            .execute(&mut **self)
            .await?;
        Ok(())
    }

    /// The load is saved: the sheets are dropped and it can be undone for 30 days.
    pub async fn set_import_saved(&mut self, id: Uuid, result: &str) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE sellium_imports SET status = 'saved', result = $2::text::jsonb, \
             sheets = '[]'::jsonb, expires_at = now() + interval '30 days' WHERE id = $1",
        )
        .bind(id)
        .bind(result)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    pub async fn set_import_undone(&mut self, id: Uuid, undo: &str) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE sellium_imports SET status = 'undone', undo_result = $2::text::jsonb \
             WHERE id = $1",
        )
        .bind(id)
        .bind(undo)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The journal of a load, in the order given from position `first`.
    pub async fn insert_import_records(
        &mut self,
        import: Uuid,
        first: i32,
        records: &[ImportRecord],
    ) -> Result<(), StoreError> {
        for (at, chunk) in records.chunks(1_000).enumerate() {
            let start = first + (at * 1_000) as i32;
            let mut query = sqlx::QueryBuilder::new(
                "INSERT INTO sellium_import_records \
                 (tenant_id, import_id, seq, record_id, action, row_number, before, after) ",
            );
            query.push_values(chunk.iter().zip(start..), |mut row, (record, seq)| {
                row.push_bind(self.tenant_id)
                    .push_bind(import)
                    .push_bind(seq)
                    .push_bind(record.record_id)
                    .push_bind(&record.action)
                    .push_bind(record.row_number)
                    .push_bind(&record.before)
                    .push_unseparated("::jsonb")
                    .push_bind(&record.after)
                    .push_unseparated("::jsonb");
            });
            query.build().execute(&mut **self).await?;
        }
        Ok(())
    }

    /// The journal of a load, last first.
    pub async fn import_records(&mut self, import: Uuid) -> Result<Vec<ImportRecord>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT record_id, action, row_number, before::text AS before, after::text AS after \
             FROM sellium_import_records WHERE import_id = $1 ORDER BY seq DESC",
        )
        .bind(import)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Takes the company's turn to save or undo a load, held until the transaction ends; `false`
    /// when another one has it.
    pub async fn try_lock_imports(&mut self) -> Result<bool, StoreError> {
        Ok(
            sqlx::query_scalar("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0))")
                .bind(format!("sellium-import:{}", self.tenant_id))
                .fetch_one(&mut **self)
                .await?,
        )
    }

    /// Is `id` a live load of this person?
    pub async fn owns_import(&mut self, id: Uuid, user: Uuid) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM sellium_imports \
             WHERE id = $1 AND user_id = $2 AND expires_at >= now())",
        )
        .bind(id)
        .bind(user)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Says until the transaction ends that it is saving or undoing the load `id`; `false` when
    /// another one is. The database drops it with a connection that dies.
    pub async fn try_claim_import(&mut self, id: Uuid) -> Result<bool, StoreError> {
        Ok(
            sqlx::query_scalar("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0))")
                .bind(self.claim_name(id))
                .fetch_one(&mut **self)
                .await?,
        )
    }

    /// Is somebody saving or undoing the load `id` right now? Waits for nothing and keeps nothing.
    pub async fn import_claimed(&mut self, id: Uuid) -> Result<bool, StoreError> {
        sqlx::query("SAVEPOINT asked").execute(&mut **self).await?;
        let free: bool =
            sqlx::query_scalar("SELECT pg_try_advisory_xact_lock_shared(hashtextextended($1, 0))")
                .bind(self.claim_name(id))
                .fetch_one(&mut **self)
                .await?;
        sqlx::query("ROLLBACK TO SAVEPOINT asked")
            .execute(&mut **self)
            .await?;
        Ok(!free)
    }

    fn claim_prefix(&self) -> String {
        format!("sellium-import-load:{}:", self.tenant_id)
    }

    fn claim_name(&self, id: Uuid) -> String {
        format!("{}{id}", self.claim_prefix())
    }

    /// `(position in values, holder)` of the live records of the object that hold one of `values`
    /// (each a JSON text) in the field `key`, whoever may see them: a unique value is unique for
    /// everybody.
    pub async fn value_holders(
        &mut self,
        object_id: Uuid,
        key: &str,
        values: &[String],
    ) -> Result<Vec<(i64, Uuid)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT k.at - 1, r.id FROM unnest($3::text[]) WITH ORDINALITY AS k(v, at) \
             JOIN custom_object_records r ON r.object_id = $1 AND r.deleted_at IS NULL \
                  AND r.data @> jsonb_build_object($2::text, k.v::jsonb)",
        )
        .bind(object_id)
        .bind(key)
        .bind(values)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The live records of the object holding each of `values` in `key`, with what the person's
    /// visibility reaches of them; `at` is the position of the value in `values` (from 0).
    pub async fn match_records(
        &mut self,
        object_id: Uuid,
        key: MatchKey,
        values: &[String],
        read: Visibility,
        write: Visibility,
    ) -> Result<Vec<Matched>, StoreError> {
        let (column, expr) = key.column();
        let (readable, writable) = (Visibility::sql(3, 4, 5), Visibility::sql(6, 7, 8));
        let (ru, rw, ro) = read.args();
        let (wu, ww, wo) = write.args();
        let sql = format!(
            "SELECT k.at - 1 AS at, r.id, r.data::text AS data, {readable} AS readable, \
                    {writable} AS writable \
             FROM unnest($2::text[]) WITH ORDINALITY AS k(v, at) \
             JOIN custom_object_records r ON r.object_id = $1 AND r.deleted_at IS NULL \
                  AND r.{column} = {expr} \
             ORDER BY k.at, r.created_at, r.id"
        );
        // As in the lists: the visibility predicate would switch the JIT on for nothing.
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        Ok(sqlx::query_as(&sql)
            .persistent(false)
            .bind(object_id)
            .bind(values)
            .bind(ru)
            .bind(rw)
            .bind(ro)
            .bind(wu)
            .bind(ww)
            .bind(wo)
            .fetch_all(&mut **self)
            .await?)
    }

    /// `(id, Name)` of every live record of the object that `visibility` reaches.
    pub async fn all_record_names(
        &mut self,
        object_id: Uuid,
        visibility: Visibility,
    ) -> Result<Vec<(Uuid, String)>, StoreError> {
        let visible = Visibility::sql(2, 3, 4);
        let (user, write, owd) = visibility.args();
        Ok(sqlx::query_as(&format!(
            "SELECT r.id, COALESCE(r.data ->> 'Name', '') FROM custom_object_records r \
             WHERE r.object_id = $1 AND r.deleted_at IS NULL AND {visible} ORDER BY r.created_at"
        ))
        .bind(object_id)
        .bind(user)
        .bind(write)
        .bind(owd)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The live records of the object named like each of `names`, or similarly (see
    /// [`similar_name_key`]), at most two of each kind: enough to tell one from several. One set
    /// query, whatever the number of names.
    pub async fn match_names(
        &mut self,
        object_id: Uuid,
        names: &[String],
        read: Visibility,
        write: Visibility,
    ) -> Result<Vec<Matched>, StoreError> {
        let key = |text: &str| {
            format!(
                "btrim(regexp_replace(translate(replace(lower({text}), $11, 'ñ'), $9, $10), \
                 '\\s+', ' ', 'g'))"
            )
        };
        let (asked, held) = (key("k.v"), key("r.data ->> 'Name'"));
        let (readable, writable) = (Visibility::sql(3, 4, 5), Visibility::sql(6, 7, 8));
        let (ru, rw, ro) = read.args();
        let (wu, ww, wo) = write.args();
        let sql = format!(
            "WITH asked AS MATERIALIZED (SELECT k.at - 1 AS at, {asked} AS name \
                    FROM unnest($2::text[]) WITH ORDINALITY AS k(v, at)), \
                  held AS MATERIALIZED (SELECT r.*, {held} AS name \
                    FROM custom_object_records r \
                    WHERE r.object_id = $1 AND r.deleted_at IS NULL) \
             SELECT at, id, data, readable, writable, exact FROM ( \
               SELECT a.at, r.id, r.data::text AS data, {readable} AS readable, \
                      {writable} AS writable, a.name = r.name AS exact, \
                      row_number() OVER (PARTITION BY a.at, a.name = r.name \
                                         ORDER BY r.created_at, r.id) AS nth \
               FROM held r JOIN asked a \
                 ON translate(a.name, 'ñ', 'n') = translate(r.name, 'ñ', 'n')) named \
             WHERE nth <= 2 ORDER BY at, nth"
        );
        sqlx::query("SET LOCAL jit = off")
            .execute(&mut **self)
            .await?;
        Ok(sqlx::query_as(&sql)
            .persistent(false)
            .bind(object_id)
            .bind(names)
            .bind(ru)
            .bind(rw)
            .bind(ro)
            .bind(wu)
            .bind(ww)
            .bind(wo)
            .bind(FOLD_FROM)
            .bind(FOLD_TO)
            .bind(DECOMPOSED_ENIE)
            .fetch_all(&mut **self)
            .await?)
    }

    /// Does a live record of the object point at `target` through the field `key`?
    pub async fn is_pointed_at(
        &mut self,
        object_id: Uuid,
        key: &str,
        target: Uuid,
    ) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM custom_object_records WHERE object_id = $1 \
             AND deleted_at IS NULL AND data @> jsonb_build_object($2::text, $3::text))",
        )
        .bind(object_id)
        .bind(key)
        .bind(target.to_string())
        .fetch_one(&mut **self)
        .await?)
    }

    /// Those of `targets` some live record of the object points at through the field `key`, in
    /// one query whatever their number.
    pub async fn pointed_among(
        &mut self,
        object_id: Uuid,
        key: &str,
        targets: &[Uuid],
    ) -> Result<Vec<Uuid>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT k.id FROM unnest($3::uuid[]) AS k(id) WHERE EXISTS ( \
               SELECT 1 FROM custom_object_records r WHERE r.object_id = $1 \
               AND r.deleted_at IS NULL \
               AND r.data @> jsonb_build_object($2::text, k.id::text))",
        )
        .bind(object_id)
        .bind(key)
        .bind(targets)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Refreshes the planner's picture of the records in the middle of a large write (0104).
    pub async fn refresh_record_statistics(&mut self) -> Result<(), StoreError> {
        sqlx::query("SELECT analyze_imported_records()")
            .execute(&mut **self)
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::name_key;

    #[test]
    fn a_name_keeps_its_n_with_tilde_however_it_is_written() {
        assert_ne!(name_key("Cana"), name_key("Caña"));
        assert_eq!(name_key("CAÑA"), name_key("caña"));
        assert_eq!(name_key("Can\u{303}a"), name_key("Caña"));
        assert_eq!(name_key("CAN\u{303}A"), name_key("Caña"));
        assert_eq!(name_key("  Café  Molído "), "cafe molido");
    }
}
