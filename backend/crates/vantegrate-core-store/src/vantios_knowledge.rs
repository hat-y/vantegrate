//! VantiOS knowledge base (S1, S2, S3, migration 0059): chunks of documents searched with
//! Postgres full-text search in Spanish.
//!
//! Two levels share one table: GLOBAL rows (`tenant_id IS NULL`, the Markdown of the repository,
//! the same for every client) and CLIENT rows. Reads run on a [`TenantTx`], so RLS shows the
//! tenant the global rows and its own only. The global rows are written by
//! [`Store::sync_global_knowledge`] on the OWNER connection (`MIGRATION_DATABASE_URL`, the one
//! `migrate` uses): the write policies accept a global row only from the table owner, so a tenant
//! session can never create, change or delete one.

use uuid::Uuid;

use crate::{Store, StoreError, TenantTx, new_id};

/// One chunk of a global document, as parsed from the repository files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GlobalChunk {
    pub doc_slug: String,
    pub doc_title: String,
    pub section: String,
    /// Order of the chunk inside its document, from 0; with `doc_slug` it identifies the row.
    pub position: i32,
    pub source: String,
    pub body: String,
}

/// What a sync changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SyncReport {
    /// Rows inserted or changed (an unchanged row is not touched).
    pub written: u64,
    /// Global rows no longer in the files, deleted.
    pub deleted: u64,
}

/// A chunk found by [`TenantTx::search_knowledge`], best first.
#[derive(Debug, Clone, PartialEq)]
pub struct KnowledgeHit {
    pub id: Uuid,
    pub doc_title: String,
    pub section: String,
    pub source: String,
    pub body: String,
    /// `true` when it belongs to the client, `false` when it is global Vantegrate knowledge.
    pub own: bool,
}

/// Rows of a tenant weigh this much more than a global one with the same text rank.
const TENANT_BOOST: &str = "1.5";

/// `a | b | c` text for `to_tsquery` from the words of `query` (letters and digits only, so no
/// operator can be injected), at most 12.
pub fn or_query(query: &str) -> Option<String> {
    let mut words: Vec<String> = Vec::new();
    for word in query.split(|c: char| !c.is_alphanumeric()) {
        let word = word.to_lowercase();
        if word.chars().count() >= 2 && !words.contains(&word) {
            words.push(word);
        }
        if words.len() == 12 {
            break;
        }
    }
    (!words.is_empty()).then(|| words.join(" | "))
}

impl Store {
    /// Makes the global rows equal to `chunks`: inserts the new ones, updates the changed ones and
    /// deletes the global rows no longer listed, in one transaction. Idempotent: running it twice
    /// writes nothing the second time. It must run on the owner connection (see the module docs);
    /// on the app role every write is refused by RLS.
    pub async fn sync_global_knowledge(
        &self,
        chunks: &[GlobalChunk],
    ) -> Result<SyncReport, StoreError> {
        let mut tx = self.pool.begin().await?;
        let mut written = 0;
        for c in chunks {
            let done = sqlx::query(
                "INSERT INTO vantios_knowledge_chunks \
                   (id, tenant_id, doc_slug, doc_title, section, position, source, body) \
                 VALUES ($1, NULL, $2, $3, $4, $5, $6, $7) \
                 ON CONFLICT (doc_slug, position) WHERE tenant_id IS NULL DO UPDATE SET \
                   doc_title = EXCLUDED.doc_title, section = EXCLUDED.section, \
                   source = EXCLUDED.source, body = EXCLUDED.body, \
                   updated_at = clock_timestamp() \
                 WHERE (vantios_knowledge_chunks.doc_title, vantios_knowledge_chunks.section, \
                        vantios_knowledge_chunks.source, vantios_knowledge_chunks.body) \
                   IS DISTINCT FROM (EXCLUDED.doc_title, EXCLUDED.section, EXCLUDED.source, \
                                     EXCLUDED.body)",
            )
            .bind(new_id())
            .bind(&c.doc_slug)
            .bind(&c.doc_title)
            .bind(&c.section)
            .bind(c.position)
            .bind(&c.source)
            .bind(&c.body)
            .execute(&mut *tx)
            .await?;
            written += done.rows_affected();
        }
        let slugs: Vec<&str> = chunks.iter().map(|c| c.doc_slug.as_str()).collect();
        let positions: Vec<i32> = chunks.iter().map(|c| c.position).collect();
        let deleted = sqlx::query(
            "DELETE FROM vantios_knowledge_chunks g WHERE g.tenant_id IS NULL AND NOT EXISTS ( \
               SELECT 1 FROM unnest($1::text[], $2::int[]) AS k(slug, pos) \
               WHERE k.slug = g.doc_slug AND k.pos = g.position)",
        )
        .bind(&slugs)
        .bind(&positions)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        tx.commit().await?;
        Ok(SyncReport { written, deleted })
    }
}

impl TenantTx {
    /// The best `limit` chunks for `query`: `websearch_to_tsquery('spanish', ...)` (every word),
    /// and when that finds nothing, any of the words. Ranked with `ts_rank`, the client's own rows
    /// boosted over the global ones. RLS shows only the global rows and the caller's tenant.
    pub async fn search_knowledge(
        &mut self,
        query: &str,
        limit: i64,
    ) -> Result<Vec<KnowledgeHit>, StoreError> {
        let all = self
            .search_with("websearch_to_tsquery('spanish', $1)", query, limit)
            .await?;
        if !all.is_empty() {
            return Ok(all);
        }
        match or_query(query) {
            Some(any) => {
                self.search_with("to_tsquery('spanish', $1)", &any, limit)
                    .await
            }
            None => Ok(Vec::new()),
        }
    }

    async fn search_with(
        &mut self,
        tsquery: &str,
        text: &str,
        limit: i64,
    ) -> Result<Vec<KnowledgeHit>, StoreError> {
        // `tsquery` is one of two constant expressions above, never user text.
        let sql = format!(
            "WITH q AS (SELECT {tsquery} AS q) \
             SELECT c.id, c.doc_title, c.section, c.source, c.body, c.tenant_id IS NOT NULL \
             FROM vantios_knowledge_chunks c, q WHERE c.search @@ q.q \
             ORDER BY ts_rank(c.search, q.q) \
                      * (CASE WHEN c.tenant_id IS NULL THEN 1.0 ELSE {TENANT_BOOST} END) DESC, \
                      c.tenant_id IS NULL, c.doc_slug, c.position \
             LIMIT $2"
        );
        let rows: Vec<(Uuid, String, String, String, String, bool)> = sqlx::query_as(&sql)
            .bind(text)
            .bind(limit)
            .fetch_all(&mut **self)
            .await?;
        Ok(rows
            .into_iter()
            .map(|(id, doc_title, section, source, body, own)| KnowledgeHit {
                id,
                doc_title,
                section,
                source,
                body,
                own,
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::or_query;

    #[test]
    fn the_or_query_keeps_only_words_and_never_an_operator() {
        assert_eq!(
            or_query("¿Qué es Vantegrate?").as_deref(),
            Some("qué | es | vantegrate")
        );
        assert_eq!(or_query("a & b | !c:* (d)'; DROP").as_deref(), Some("drop"));
        assert_eq!(or_query("  ?? ! "), None);
        assert_eq!(or_query("hola hola HOLA").as_deref(), Some("hola"));
        let many = (0..30)
            .map(|n| format!("pal{n}"))
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(or_query(&many).unwrap().split(" | ").count(), 12);
    }
}
