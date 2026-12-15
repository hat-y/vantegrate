//! VantiOS knowledge base (S1, S2, S3, migration 0056): chunks of documents searched with
//! Postgres full-text search in Spanish.
//!
//! Two levels share one table: GLOBAL rows (`tenant_id IS NULL`, the Markdown of the repository,
//! the same for every client) and CLIENT rows. Reads run on a [`TenantTx`], so RLS shows the
//! tenant the global rows and its own only. The global rows are written by
//! [`Store::sync_global_knowledge`] on the OWNER connection (`MIGRATION_DATABASE_URL`, the one
//! `migrate` uses): the write policies accept a global row only from the table owner, so a tenant
//! session can never create, change or delete one.
//!
//! Search is hybrid (S3, migration 0060): Postgres full-text search plus pgvector cosine search over
//! the `embedding` column, fused with Reciprocal Rank Fusion ([`fuse_rrf`]). The vectors of the
//! global rows are written by [`Store::set_global_embedding`] on the same owner connection; a row
//! without a vector (not embedded yet, no key) is simply found by text only.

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

/// A global row that still needs its vector: new, changed since it was embedded, or embedded by
/// another model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingEmbedding {
    pub id: Uuid,
    /// What to embed: title, section and body, see [`embedding_input`].
    pub text: String,
}

/// The query vector of a hybrid search and the model that made it: only rows embedded by that same
/// model are compared (vectors of different models do not live in one space).
#[derive(Debug, Clone, Copy)]
pub struct QueryVector<'a> {
    pub model: &'a str,
    pub values: &'a [f32],
}

/// Candidates each ranking contributes to the fusion.
pub const CANDIDATES: i64 = 20;
/// `k` of Reciprocal Rank Fusion: `score = Σ 1 / (k + rank)`, rank from 1 (the usual value).
pub const RRF_K: f64 = 60.0;
/// A vector hit needs at least this cosine similarity: nearest-neighbour search always answers,
/// and a question the base knows nothing about must still find nothing.
pub const MIN_SIMILARITY: f64 = 0.3;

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

/// What is embedded for a chunk: the same three fields the full-text `search` column indexes.
pub fn embedding_input(doc_title: &str, section: &str, body: &str) -> String {
    if section.is_empty() {
        format!("{doc_title}\n{body}")
    } else {
        format!("{doc_title}\n{section}\n{body}")
    }
}

/// `[0.1,0.2,...]`, the text form pgvector reads (a vector is passed as text, no extra crate).
pub fn vector_literal(values: &[f32]) -> String {
    let mut out = String::with_capacity(values.len() * 10 + 2);
    out.push('[');
    for (i, v) in values.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(&v.to_string());
    }
    out.push(']');
    out
}

/// Reciprocal Rank Fusion of rankings (best first): a chunk scores `Σ 1 / (RRF_K + rank)` over the
/// rankings that contain it, rank from 1. Highest score first; on equal scores the client's own
/// chunk comes before a global one, then the order of first appearance. At most `limit` hits.
pub fn fuse_rrf(rankings: &[&[KnowledgeHit]], limit: usize) -> Vec<KnowledgeHit> {
    let mut fused: Vec<(f64, KnowledgeHit)> = Vec::new();
    for ranking in rankings {
        for (rank, hit) in ranking.iter().enumerate() {
            let score = 1.0 / (RRF_K + (rank + 1) as f64);
            match fused.iter_mut().find(|(_, seen)| seen.id == hit.id) {
                Some((total, _)) => *total += score,
                None => fused.push((score, hit.clone())),
            }
        }
    }
    // A stable sort keeps the order of first appearance among equal scores.
    fused.sort_by(|(a, x), (b, y)| b.total_cmp(a).then(y.own.cmp(&x.own)));
    fused.into_iter().take(limit).map(|(_, hit)| hit).collect()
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
                   embedding = NULL, embedding_model = NULL, \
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

    /// The global rows with no vector from `model` yet (never embedded, changed since, or embedded
    /// by another model), at most `limit`, in document order. Owner connection, like the sync.
    pub async fn pending_global_embeddings(
        &self,
        model: &str,
        limit: i64,
    ) -> Result<Vec<PendingEmbedding>, StoreError> {
        let rows: Vec<(Uuid, String, String, String)> = sqlx::query_as(
            "SELECT id, doc_title, section, body FROM vantios_knowledge_chunks \
             WHERE tenant_id IS NULL AND (embedding IS NULL OR embedding_model IS DISTINCT FROM $1) \
             ORDER BY doc_slug, position LIMIT $2",
        )
        .bind(model)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(id, title, section, body)| PendingEmbedding {
                id,
                text: embedding_input(&title, &section, &body),
            })
            .collect())
    }

    /// Stores the vector of a GLOBAL row (a client row, or a missing one, changes nothing and
    /// answers `false`). Owner connection: the update policy refuses it to every other role.
    pub async fn set_global_embedding(
        &self,
        id: Uuid,
        model: &str,
        values: &[f32],
    ) -> Result<bool, StoreError> {
        let done = sqlx::query(
            "UPDATE vantios_knowledge_chunks SET embedding = $2::text::vector, embedding_model = $3 \
             WHERE id = $1 AND tenant_id IS NULL",
        )
        .bind(id)
        .bind(vector_literal(values))
        .bind(model)
        .execute(&self.pool)
        .await?;
        Ok(done.rows_affected() == 1)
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

    /// Hybrid search: the full-text ranking of [`Self::search_knowledge`] and, with a `vector`, the
    /// cosine ranking over the rows embedded by the same model, fused with [`fuse_rrf`]. Without a
    /// vector (no key, the call failed) it is the full-text search alone, exactly as before. RLS
    /// shows only the global rows and the caller's tenant to both rankings.
    pub async fn search_knowledge_hybrid(
        &mut self,
        query: &str,
        vector: Option<QueryVector<'_>>,
        limit: i64,
    ) -> Result<Vec<KnowledgeHit>, StoreError> {
        let Some(vector) = vector else {
            return self.search_knowledge(query, limit).await;
        };
        let text = self.search_knowledge(query, CANDIDATES).await?;
        let semantic = self.search_knowledge_vector(vector, CANDIDATES).await?;
        Ok(fuse_rrf(
            &[&text, &semantic],
            usize::try_from(limit).unwrap_or(0),
        ))
    }

    /// The `limit` nearest chunks by cosine distance with at least [`MIN_SIMILARITY`], nearest first.
    async fn search_knowledge_vector(
        &mut self,
        vector: QueryVector<'_>,
        limit: i64,
    ) -> Result<Vec<KnowledgeHit>, StoreError> {
        let rows: Vec<(Uuid, String, String, String, String, bool, f64)> = sqlx::query_as(
            "SELECT c.id, c.doc_title, c.section, c.source, c.body, c.tenant_id IS NOT NULL, \
                    1 - (c.embedding <=> $1::text::vector) \
             FROM vantios_knowledge_chunks c \
             WHERE c.embedding IS NOT NULL AND c.embedding_model = $2 \
             ORDER BY c.embedding <=> $1::text::vector, c.tenant_id IS NULL, c.doc_slug, c.position \
             LIMIT $3",
        )
        .bind(vector_literal(vector.values))
        .bind(vector.model)
        .bind(limit)
        .fetch_all(&mut **self)
        .await?;
        Ok(rows
            .into_iter()
            .filter(|row| row.6 >= MIN_SIMILARITY)
            .map(
                |(id, doc_title, section, source, body, own, _)| KnowledgeHit {
                    id,
                    doc_title,
                    section,
                    source,
                    body,
                    own,
                },
            )
            .collect())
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
    use super::*;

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

    fn hit(n: u128, own: bool) -> KnowledgeHit {
        KnowledgeHit {
            id: Uuid::from_u128(n),
            doc_title: format!("t{n}"),
            section: String::new(),
            source: "s".into(),
            body: "b".into(),
            own,
        }
    }

    fn ids(hits: &[KnowledgeHit]) -> Vec<u128> {
        hits.iter().map(|h| h.id.as_u128()).collect()
    }

    #[test]
    fn a_chunk_in_both_rankings_beats_one_that_tops_only_one() {
        let text = [hit(1, false), hit(2, false), hit(3, false)];
        let semantic = [hit(9, false), hit(2, false), hit(8, false)];
        let fused = fuse_rrf(&[&text, &semantic], 10);
        // 2: 1/62 + 1/62; 1 and 9: 1/61; 3 and 8: 1/63.
        assert_eq!(ids(&fused), [2, 1, 9, 3, 8]);
        // The score is the documented formula: k = 60, rank from 1.
        let single = fuse_rrf(&[&[hit(1, false)][..]], 10);
        assert_eq!(ids(&single), [1]);
    }

    #[test]
    fn a_ranking_alone_keeps_its_order_and_the_limit_cuts_the_tail() {
        let text = [hit(1, false), hit(2, false), hit(3, false)];
        assert_eq!(ids(&fuse_rrf(&[&text, &[]], 10)), [1, 2, 3]);
        assert_eq!(ids(&fuse_rrf(&[&text], 2)), [1, 2]);
        assert!(fuse_rrf(&[&text], 0).is_empty());
        assert!(fuse_rrf(&[&[], &[]], 5).is_empty());
    }

    #[test]
    fn on_equal_scores_the_clients_own_chunk_goes_first_then_first_seen() {
        // Rank 1 of one ranking and rank 1 of the other: the same score.
        let text = [hit(1, false)];
        let semantic = [hit(2, true)];
        assert_eq!(ids(&fuse_rrf(&[&text, &semantic], 5)), [2, 1]);
        // Two global ones with equal scores keep the order they first appeared in.
        let a = [hit(5, false)];
        let b = [hit(4, false)];
        assert_eq!(ids(&fuse_rrf(&[&a, &b], 5)), [5, 4]);
        // Own does not outrank a better score.
        let better = [hit(1, false), hit(2, true)];
        assert_eq!(ids(&fuse_rrf(&[&better], 5)), [1, 2]);
    }

    #[test]
    fn a_vector_is_passed_as_pgvector_text_and_a_chunk_embeds_what_the_text_index_covers() {
        assert_eq!(
            vector_literal(&[0.5, -1.0, 0.0000001]),
            "[0.5,-1,0.0000001]"
        );
        assert_eq!(vector_literal(&[]), "[]");
        assert_eq!(
            embedding_input("Sellium", "Pedidos", "texto"),
            "Sellium\nPedidos\ntexto"
        );
        assert_eq!(embedding_input("Sellium", "", "texto"), "Sellium\ntexto");
    }
}
