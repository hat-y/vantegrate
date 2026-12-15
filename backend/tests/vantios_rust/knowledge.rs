//! VantiOS knowledge base (S1, S2, S3): the read tool `kb.search` is offered only with the grant
//! `tool.vantios-knowledge:execute`, finds the global Vantegrate chunks and the tenant's own with
//! Spanish full-text search (stemming), ranks the tenant's own first on a tie, and never returns
//! another tenant's chunk. Asserted through the tool of a real chat turn. Chunks are written with
//! the owner connection under a token unique to each test (and removed at the end).

use super::stats::{Asked, ask, tool_event};
use super::*;

mod vectors;

const GRANT: &str = "tool.vantios-knowledge:execute";

/// A word only this test uses (letters only, so the Spanish stemmer leaves it consistent).
fn unique_word() -> String {
    let letters: String = Uuid::now_v7()
        .simple()
        .to_string()
        .chars()
        .skip(12)
        .map(|c| match c.to_digit(16) {
            Some(d) => char::from(b'k' + u8::try_from(d).unwrap()),
            None => 'z',
        })
        .collect();
    format!("zorb{letters}")
}

async fn chunk(tenant: Option<Uuid>, slug: &str, title: &str, section: &str, body: &str) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO vantios_knowledge_chunks \
           (id, tenant_id, doc_slug, doc_title, section, position, source, body) \
         VALUES ($1, $2, $3, $4, $5, 0, $6, $7)",
    )
    .bind(id)
    .bind(tenant)
    .bind(slug)
    .bind(title)
    .bind(section)
    .bind(format!("https://fuente.test/{slug}"))
    .bind(body)
    .execute(&sql().await)
    .await
    .unwrap();
    id
}

async fn forget(ids: &[Uuid]) {
    sqlx::query("DELETE FROM vantios_knowledge_chunks WHERE id = ANY($1)")
        .bind(ids)
        .execute(&sql().await)
        .await
        .unwrap();
}

async fn tenant(slug: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(slug)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

fn results(asked: &Asked) -> Vec<Value> {
    asked.data()["resultados"].as_array().unwrap().clone()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn kb_search_is_offered_only_to_who_holds_the_knowledge_grant() {
    stub::ensure();
    let tools = |token: String| async move {
        reset_settings().await;
        let base_url = env("TENANCY_BASE_URL");
        let thread = new_thread(&base_url, ACME, &token, None).await;
        let before = stub::count();
        let mut res = post_run(&base_url, ACME, &token, &thread, "[[S:plain]] hola", None).await;
        read_events(&mut res, |_| false).await;
        stub::since(before)[0].tools()
    };
    let without = tools(user_with(&[]).await).await;
    assert!(!without.iter().any(|t| t == "kb.search"), "{without:?}");
    let with = tools(user_with(&[GRANT.to_string()]).await).await;
    assert!(with.iter().any(|t| t == "kb.search"), "{with:?}");
    // A setup manager gets the grant from the seed, like the other VantiOS grants.
    let manager = tools(admin().await).await;
    assert!(manager.iter().any(|t| t == "kb.search"), "{manager:?}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn kb_search_finds_global_chunks_by_stem_ranks_the_tenants_first_and_hides_other_tenants() {
    let word = unique_word();
    let acme = tenant("acme").await;
    let globex = tenant("globex").await;
    let text = format!("La factura de {word} se emite cada mes y se paga por transferencia.");
    let global = chunk(None, &format!("g-{word}"), "Facturación", "Cobro", &text).await;
    let own = chunk(
        Some(acme),
        &format!("a-{word}"),
        "Facturación",
        "Cobro",
        &text,
    )
    .await;
    let other_word = unique_word();
    let foreign = chunk(
        Some(globex),
        &format!("x-{word}"),
        "Secreto de globex",
        "Interno",
        &format!("Plan reservado {word} {other_word} solo para globex."),
    )
    .await;
    let token = user_with(&[GRANT.to_string()]).await;

    // "facturas" (plural) matches "factura": stemming, not substring.
    let asked = ask(
        &token,
        "kb.search",
        json!({"query": format!("facturas {word}")}),
    )
    .await;
    let found = results(&asked);
    assert_eq!(found.len(), 2, "{found:?}");
    // The same text in both: the tenant's own comes first, and the global one still shows.
    assert_eq!(found[0]["propio"], true, "{found:?}");
    assert_eq!(found[1]["propio"], false);
    for hit in &found {
        assert_eq!(hit["titulo"], "Facturación");
        assert_eq!(hit["seccion"], "Cobro");
        assert_eq!(hit["texto"], text.as_str());
    }
    assert!(
        found[0]["fuente"]
            .as_str()
            .unwrap()
            .starts_with("https://fuente.test/a-")
            && found[1]["fuente"]
                .as_str()
                .unwrap()
                .starts_with("https://fuente.test/g-")
    );
    assert!(
        !asked.raw.contains("globex"),
        "never another tenant's chunk: {}",
        asked.raw
    );
    assert_eq!(tool_event(&asked, "TOOL_CALL_RESULT").data["status"], "ok");

    // A word only in the other tenant's chunk finds nothing here, and says so.
    let hidden = ask(&token, "kb.search", json!({"query": other_word})).await;
    assert!(results(&hidden).is_empty(), "{}", hidden.raw);
    assert!(
        hidden.raw.contains("No hay nada sobre eso"),
        "{}",
        hidden.raw
    );
    assert!(!hidden.raw.contains("globex"));

    // When not every word matches, the OR fallback still finds the chunk.
    let partial = ask(
        &token,
        "kb.search",
        json!({"query": format!("{word} palabraquenoexistejamas")}),
    )
    .await;
    assert_eq!(results(&partial).len(), 2, "{}", partial.raw);

    // The query is required and at most 200 characters.
    for bad in [
        json!({}),
        json!({"query": "x".repeat(201)}),
        json!({"query": "  "}),
    ] {
        let refused = ask(&token, "kb.search", bad.clone()).await;
        assert_eq!(
            tool_event(&refused, "TOOL_CALL_RESULT").data["status"],
            "error",
            "{bad}"
        );
    }
    forget(&[global, own, foreign]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn kb_search_reads_the_global_knowledge_the_migrate_sync_loaded() {
    let token = user_with(&[GRANT.to_string()]).await;
    let asked = ask(
        &token,
        "kb.search",
        json!({"query": "¿Qué productos tiene Vantegrate?"}),
    )
    .await;
    let found = results(&asked);
    assert!(!found.is_empty(), "{}", asked.raw);
    assert!(found.iter().all(|h| h["propio"] == false));
    assert!(
        found
            .iter()
            .all(|h| h["fuente"].as_str().is_some_and(|s| !s.is_empty()))
    );
    // A tool call is shown with its label and the citation sources.
    let start = tool_event(&asked, "TOOL_CALL_START");
    let shown = start.data.to_string();
    assert!(shown.contains("kb.search"), "{shown}");
    assert!(
        shown.contains("Buscando en la base de conocimiento..."),
        "{shown}"
    );
}
