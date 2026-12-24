//! The global knowledge of VantiOS (S1, S2): Markdown files of `backend/knowledge/vantegrate/`
//! embedded at compile time and synced to `vantios_knowledge_chunks` by `migrate`.
//!
//! Format of a file (see `backend/knowledge/README.md`): `# Título`, a `Fuente: <url>` line, an
//! optional introduction and `## Sección` blocks. Each section is a chunk that keeps its document
//! title and section heading; a long section is split by paragraphs.

use std::time::Duration;

use vantegrate_core_outbound::{EmbeddingProvider, EmbeddingRequest};
use vantegrate_core_store::Store;
use vantegrate_core_store::vantios::AiUsageEntry;
use vantegrate_core_store::vantios_knowledge::{GlobalChunk, SyncReport};

use crate::app::AppState;
use crate::capability::Principal;
use crate::permission_sets::begin;

/// Most characters of a chunk body (the column allows 4000).
pub const MAX_CHUNK_CHARS: usize = 1500;

/// Every global document: `(slug, text)`. Add a file here to publish it.
pub const DOCUMENTS: &[(&str, &str)] = &[
    (
        "empresa",
        include_str!("../../../../knowledge/vantegrate/empresa.md"),
    ),
    (
        "sellium",
        include_str!("../../../../knowledge/vantegrate/sellium.md"),
    ),
    (
        "revio",
        include_str!("../../../../knowledge/vantegrate/revio.md"),
    ),
    (
        "commerce",
        include_str!("../../../../knowledge/vantegrate/commerce.md"),
    ),
    (
        "arconte",
        include_str!("../../../../knowledge/vantegrate/arconte.md"),
    ),
    (
        "metrix",
        include_str!("../../../../knowledge/vantegrate/metrix.md"),
    ),
    (
        "trazzo",
        include_str!("../../../../knowledge/vantegrate/trazzo.md"),
    ),
    (
        "seguridad",
        include_str!("../../../../knowledge/vantegrate/seguridad.md"),
    ),
    (
        "vantegrateos",
        include_str!("../../../../knowledge/vantegrate/vantegrateos.md"),
    ),
];

/// Chunks of every embedded document.
pub fn global_chunks() -> Result<Vec<GlobalChunk>, String> {
    let mut all = Vec::new();
    for (slug, text) in DOCUMENTS {
        all.extend(parse_document(slug, text).map_err(|e| format!("knowledge/{slug}.md: {e}"))?);
    }
    Ok(all)
}

/// Makes the global rows equal to the embedded files. It writes global rows, so the store must be
/// connected as the table OWNER (`MIGRATION_DATABASE_URL`, like `migrate`): the RLS policies refuse
/// it to the app role.
pub async fn sync(store: &Store) -> Result<SyncReport, String> {
    let chunks = global_chunks()?;
    store
        .sync_global_knowledge(&chunks)
        .await
        .map_err(|e| e.to_string())
}

/// Size of every vector: the `embedding vector(1536)` column of migration 0063. Sent to the
/// provider so a model that can shorten its vectors (the `text-embedding-3` family) does.
pub const EMBEDDING_DIMENSIONS: u32 = 1536;
/// Rows embedded per round of [`embed_pending`] (the client sends them 8 per call).
const SYNC_ROUND: i64 = 64;
/// Longest a search waits for the embedding of its query before it answers with text alone.
const QUERY_EMBEDDING_BUDGET: Duration = Duration::from_secs(5);

/// What [`embed_pending`] did.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct EmbedReport {
    /// Global rows that got a vector now.
    pub embedded: u64,
    /// Why it stopped early (the rest stay without a vector and are tried again by the next run).
    pub failed: Option<String>,
}

/// Gives a vector to the global rows that lack one (new, changed since, or made by another model),
/// in rounds of [`SYNC_ROUND`]. It never fails the caller: a provider error ends the loop and is
/// reported in [`EmbedReport::failed`], leaving those rows to the full-text search only. Idempotent:
/// when every row has its vector it calls nothing and embeds 0. Like [`sync`], the store must be the
/// OWNER connection.
pub async fn embed_pending(
    store: &Store,
    provider: &impl EmbeddingProvider,
    model: &str,
) -> EmbedReport {
    let mut report = EmbedReport::default();
    loop {
        let pending = match store.pending_global_embeddings(model, SYNC_ROUND).await {
            Ok(pending) => pending,
            Err(e) => {
                report.failed = Some(e.to_string());
                return report;
            }
        };
        if pending.is_empty() {
            return report;
        }
        let embedded = provider
            .embed(EmbeddingRequest {
                model: Some(model.to_string()),
                input: pending.iter().map(|p| p.text.clone()).collect(),
                dimensions: Some(EMBEDDING_DIMENSIONS),
                timeout: None,
            })
            .await;
        let embedded = match embedded {
            Ok(done) if done.vectors.len() == pending.len() => done,
            Ok(_) => {
                report.failed = Some("the provider returned the wrong number of vectors".into());
                return report;
            }
            Err(e) => {
                report.failed = Some(e.to_string());
                return report;
            }
        };
        let mut stored = 0;
        for (row, vector) in pending.iter().zip(&embedded.vectors) {
            match store.set_global_embedding(row.id, model, vector).await {
                Ok(true) => stored += 1,
                Ok(false) => {}
                Err(e) => {
                    report.embedded += stored;
                    report.failed = Some(e.to_string());
                    return report;
                }
            }
        }
        report.embedded += stored;
        if stored == 0 {
            // Nothing changed: asking again would loop forever.
            report.failed = Some("no pending row could be updated".into());
            return report;
        }
    }
}

/// The vector of a search query and the model that made it.
#[derive(Debug, Clone, PartialEq)]
pub struct QueryEmbedding {
    pub model: String,
    pub values: Vec<f32>,
}

/// Embeds the text of a search: ONE provider call, bounded by [`QUERY_EMBEDDING_BUDGET`], and its
/// cost recorded in the usage ledger (`source = 'embedding'`) like every provider call. `None` when
/// there is no provider or the call failed: the search then runs on text alone, never fails.
pub async fn embed_query(
    state: &AppState,
    principal: &Principal,
    query: &str,
) -> Option<QueryEmbedding> {
    // The tenant's own OpenRouter key when it has one, else the platform's (S12). A key that cannot
    // be read means a text-only search, like any other embedding failure.
    let embedder = {
        let mut tx = begin(state, &principal.tenant).await.ok()?;
        // The spend of a search has no app: the cap of `vantios` stops the call, not the search.
        if tx.ai_app_stopped("vantios").await.ok()? {
            return None;
        }
        let openrouter = crate::external_credentials::openrouter_for(state, &mut tx)
            .await
            .map_err(|e| tracing::warn!(error = %e.detail, "kb.search: provider key unreadable"))
            .ok()?;
        openrouter.embedder()?
    };
    let model = embedder.default_model().to_string();
    let request = EmbeddingRequest {
        model: Some(model.clone()),
        input: vec![query.to_string()],
        dimensions: Some(EMBEDDING_DIMENSIONS),
        timeout: Some(QUERY_EMBEDDING_BUDGET),
    };
    let done = match tokio::time::timeout(QUERY_EMBEDDING_BUDGET, embedder.embed(request)).await {
        Ok(Ok(done)) => done,
        Ok(Err(e)) => {
            tracing::warn!(error = %e, "kb.search: query embedding failed, searching by text only");
            return None;
        }
        Err(_) => {
            tracing::warn!("kb.search: query embedding timed out, searching by text only");
            return None;
        }
    };
    let values = done.vectors.into_iter().next()?;
    // The provider answered: the call is billed whatever happens next.
    let entry = AiUsageEntry {
        user_id: Some(principal.user.id),
        run_id: None,
        app: "vantios".into(),
        source: "embedding".into(),
        model: done.model,
        tokens_in: done
            .input_tokens
            .map_or(0, |t| i32::try_from(t).unwrap_or(i32::MAX)),
        tokens_cached: 0,
        tokens_out: 0,
        // No reported cost: 0. The row still counts the call; the price is not invented.
        cost_micro_usd: done.cost_micro_usd.unwrap_or(0),
        cost_known: done.cost_micro_usd.is_some(),
    };
    let recorded = async {
        let mut tx = begin(state, &principal.tenant).await.ok()?;
        tx.insert_ai_usage(&entry).await.ok()?;
        tx.commit().await.ok()
    }
    .await;
    if recorded.is_none() {
        tracing::warn!(user_id = %principal.user.id, "kb.search: embedding ledger row not stored");
    }
    Some(QueryEmbedding { model, values })
}

/// One document into chunks. Errors name what is missing.
pub fn parse_document(slug: &str, text: &str) -> Result<Vec<GlobalChunk>, String> {
    let mut lines = text.lines().peekable();
    while lines.next_if(|l| l.trim().is_empty()).is_some() {}
    let title = lines
        .next()
        .and_then(|l| l.strip_prefix("# "))
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .ok_or("the first line must be `# Título`")?
        .to_string();
    let mut source = None;
    let mut sections: Vec<(String, Vec<&str>)> = vec![(String::new(), Vec::new())];
    for line in lines {
        if let Some(heading) = line.strip_prefix("## ") {
            sections.push((heading.trim().to_string(), Vec::new()));
        } else if sections.len() == 1 && source.is_none() && line.starts_with("Fuente:") {
            source = Some(line["Fuente:".len()..].trim().to_string()).filter(|s| !s.is_empty());
        } else if let Some((_, body)) = sections.last_mut() {
            body.push(line);
        }
    }
    let source = source.ok_or("missing the `Fuente: <url>` line before the first `##`")?;
    let mut chunks = Vec::new();
    for (section, body) in sections {
        for part in split_body(&body.join("\n")) {
            chunks.push(GlobalChunk {
                doc_slug: slug.to_string(),
                doc_title: title.clone(),
                section: section.clone(),
                position: i32::try_from(chunks.len()).map_err(|e| e.to_string())?,
                source: source.clone(),
                body: part,
            });
        }
    }
    if chunks.is_empty() {
        return Err("the document has no text".into());
    }
    Ok(chunks)
}

/// The text cut at paragraph boundaries into parts of at most [`MAX_CHUNK_CHARS`] characters (a
/// single longer paragraph is cut at the limit). Empty text gives no part.
fn split_body(body: &str) -> Vec<String> {
    let mut parts: Vec<String> = Vec::new();
    let mut current = String::new();
    for paragraph in body.split("\n\n").map(str::trim).filter(|p| !p.is_empty()) {
        let mut rest = paragraph;
        while rest.chars().count() > MAX_CHUNK_CHARS {
            if !current.is_empty() {
                parts.push(std::mem::take(&mut current));
            }
            let cut = rest
                .char_indices()
                .nth(MAX_CHUNK_CHARS)
                .map_or(rest.len(), |(i, _)| i);
            parts.push(rest[..cut].trim().to_string());
            rest = rest[cut..].trim_start();
        }
        if rest.is_empty() {
            continue;
        }
        let joined = current.chars().count() + 2 + rest.chars().count();
        if !current.is_empty() && joined > MAX_CHUNK_CHARS {
            parts.push(std::mem::take(&mut current));
        }
        if !current.is_empty() {
            current.push_str("\n\n");
        }
        current.push_str(rest);
    }
    if !current.is_empty() {
        parts.push(current);
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOC: &str = "# Sellium\nFuente: https://vantegrate.com/sellium\n\nIntro de Sellium.\n\n## Pedidos\nSe confirman en pantalla.\n\nY se envían.\n\n## Chat\nConsola de chat.\n";

    #[test]
    fn a_document_becomes_one_chunk_per_section_keeping_title_and_heading() {
        let chunks = parse_document("sellium", DOC).unwrap();
        let shape: Vec<_> = chunks
            .iter()
            .map(|c| (c.section.as_str(), c.position, c.body.as_str()))
            .collect();
        assert_eq!(
            shape,
            [
                ("", 0, "Intro de Sellium."),
                ("Pedidos", 1, "Se confirman en pantalla.\n\nY se envían."),
                ("Chat", 2, "Consola de chat."),
            ]
        );
        assert!(chunks.iter().all(|c| c.doc_title == "Sellium"
            && c.doc_slug == "sellium"
            && c.source == "https://vantegrate.com/sellium"));
    }

    #[test]
    fn a_document_without_title_source_or_text_is_rejected_with_the_reason() {
        let no_title = parse_document("x", "Fuente: https://a\n\n## S\ntexto").unwrap_err();
        assert!(no_title.contains("# Título"), "{no_title}");
        let no_source = parse_document("x", "# T\n\n## S\ntexto").unwrap_err();
        assert!(no_source.contains("Fuente"), "{no_source}");
        // A `Fuente:` line inside a section is text, not the source.
        let late = parse_document("x", "# T\n## S\nFuente: https://a\ntexto").unwrap_err();
        assert!(late.contains("Fuente"), "{late}");
        let empty = parse_document("x", "# T\nFuente: https://a\n## S\n").unwrap_err();
        assert!(empty.contains("no text"), "{empty}");
    }

    #[test]
    fn a_long_section_is_split_by_paragraphs_within_the_limit() {
        let paragraph = "palabra ".repeat(100); // 800 chars
        let text = format!(
            "# T\nFuente: https://a\n## S\n{p}\n\n{p}\n\n{p}\n",
            p = paragraph.trim()
        );
        let chunks = parse_document("t", &text).unwrap();
        assert_eq!(chunks.len(), 3, "{:?}", chunks.len());
        assert!(chunks.iter().all(|c| c.section == "S"));
        assert!(
            chunks
                .iter()
                .all(|c| c.body.chars().count() <= MAX_CHUNK_CHARS)
        );
        let positions: Vec<_> = chunks.iter().map(|c| c.position).collect();
        assert_eq!(positions, [0, 1, 2]);
        let one_huge = format!("# T\nFuente: https://a\n## S\n{}\n", "x".repeat(3200));
        let huge = parse_document("t", &one_huge).unwrap();
        assert_eq!(huge.len(), 3);
        assert!(
            huge.iter()
                .all(|c| c.body.chars().count() <= MAX_CHUNK_CHARS)
        );
    }

    #[test]
    fn the_documents_list_has_company_security_platform_and_every_product() {
        let slugs: Vec<_> = DOCUMENTS.iter().map(|(s, _)| *s).collect();
        for expected in [
            "empresa",
            "sellium",
            "revio",
            "commerce",
            "arconte",
            "metrix",
            "trazzo",
            "seguridad",
            "vantegrateos",
        ] {
            assert!(slugs.contains(&expected), "missing {expected}: {slugs:?}");
        }
    }

    #[test]
    fn every_embedded_document_parses_and_fits_the_table_limits() {
        let chunks = global_chunks().unwrap();
        assert!(!chunks.is_empty());
        let mut seen = std::collections::HashSet::new();
        for c in &chunks {
            assert!(seen.insert((c.doc_slug.clone(), c.position)), "{c:?}");
            assert!((1..=100).contains(&c.doc_slug.chars().count()));
            assert!((1..=200).contains(&c.doc_title.chars().count()));
            assert!(c.section.chars().count() <= 200);
            assert!((1..=500).contains(&c.source.chars().count()));
            assert!((1..=4000).contains(&c.body.chars().count()));
        }
        assert!(chunks.iter().any(|c| c.doc_slug == "empresa"));
    }
}
