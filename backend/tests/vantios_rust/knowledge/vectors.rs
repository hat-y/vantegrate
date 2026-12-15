//! Vector stage of the knowledge search (S3, T6 of vantios-knowledge): `kb.search` is hybrid,
//! full-text plus pgvector fused with Reciprocal Rank Fusion; the query is embedded with ONE call to
//! the OpenRouter stand-in (`stub.rs`, `/api/v1/embeddings`) and recorded in the usage ledger; when
//! that call fails the search is text only. `migrate` embeds the global chunks once, in batches,
//! and never fails for the embeddings. Chunks are written with the owner connection and the vectors
//! of the stand-in (`stub::embed_text`: words of one concept share an axis, so a question and a
//! chunk can be neighbours without sharing a single word).

use super::*;

async fn embed_chunk(id: Uuid, text: &str) {
    let literal = vantegrate_core_store::vantios_knowledge::vector_literal(&stub::embed_text(text));
    sqlx::query(
        "UPDATE vantios_knowledge_chunks SET embedding = $2::text::vector, embedding_model = $3 \
         WHERE id = $1",
    )
    .bind(id)
    .bind(literal)
    .bind(stub::EMBEDDING_MODEL)
    .execute(&sql().await)
    .await
    .unwrap();
}

/// Ledger rows of the query embeddings of `token`'s user: `(model, tokens_in, cost, run_id)`.
async fn embedding_ledger(token: &str) -> Vec<(String, i32, i64, Option<Uuid>)> {
    sqlx::query_as(
        "SELECT model, tokens_in, cost_micro_usd, run_id FROM ai_usage_ledger \
         WHERE user_id = $1 AND source = 'embedding' ORDER BY created_at",
    )
    .bind(sub(token))
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

fn bodies(asked: &Asked) -> Vec<String> {
    results(asked)
        .iter()
        .map(|h| h["texto"].as_str().unwrap().to_string())
        .collect()
}

/// One word of the same CONCEPT as "reintegro" in the stand-in and in no document of the base.
const MEANING: &str = "devuelvan";

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn kb_search_finds_by_meaning_with_no_shared_word_and_never_another_tenants_chunk() {
    stub::ensure();
    let word = unique_word();
    let acme = tenant("acme").await;
    let globex = tenant("globex").await;
    let global_text = format!("El reintegro llega en diez días hábiles ({word}).");
    let own_text = format!("El reintegro de acme se pide por el portal interno ({word}).");
    let foreign_text = format!("Reintegro reservado solo para globex ({word}).");
    let other_text = format!("La encomienda sale en dos días ({word}).");
    let global = chunk(
        None,
        &format!("g-{word}"),
        "Política",
        "Devoluciones",
        &global_text,
    )
    .await;
    let own = chunk(
        Some(acme),
        &format!("a-{word}"),
        "Política",
        "Devoluciones",
        &own_text,
    )
    .await;
    let foreign = chunk(
        Some(globex),
        &format!("x-{word}"),
        "Secreto",
        "Interno",
        &foreign_text,
    )
    .await;
    let other = chunk(None, &format!("o-{word}"), "Envíos", "Plazos", &other_text).await;
    for (id, text) in [
        (global, &global_text),
        (own, &own_text),
        (foreign, &foreign_text),
        (other, &other_text),
    ] {
        embed_chunk(id, text).await;
    }
    let token = user_with(&[GRANT.to_string()]).await;
    let ledger_before = embedding_ledger(&token).await.len();
    let calls = stub::embeddings_count();

    let asked = ask(&token, "kb.search", json!({"query": MEANING})).await;
    // Not one word in common with the chunks: only the vectors can have found them. The client's
    // own chunk comes first on equal distance, the global one still shows, and nothing else does.
    assert_eq!(
        bodies(&asked),
        [own_text.clone(), global_text.clone()],
        "{}",
        asked.raw
    );
    assert_eq!(results(&asked)[0]["propio"], true);
    assert!(
        !asked.raw.contains("globex"),
        "never another tenant's chunk: {}",
        asked.raw
    );
    assert!(!asked.raw.contains("encomienda"), "{}", asked.raw);
    assert_eq!(tool_event(&asked, "TOOL_CALL_RESULT").data["status"], "ok");

    // One bounded call for the query, with the model and the size the column needs.
    let sent = stub::embeddings_since(calls);
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0].body["input"], json!([MEANING]));
    assert_eq!(sent[0].body["model"], stub::EMBEDDING_MODEL);
    assert_eq!(sent[0].body["dimensions"], 1536);
    // …and it is one row of the usage ledger, like any provider call.
    let ledger = embedding_ledger(&token).await;
    assert_eq!(ledger.len(), ledger_before + 1);
    let (model, tokens, cost, run) = ledger.last().unwrap();
    assert_eq!(model, stub::EMBEDDING_MODEL);
    assert!(*tokens > 0, "tokens reported by the provider");
    assert_eq!(*cost, 2, "0.000002 USD");
    assert_eq!(*run, None);

    // A question the base knows nothing about finds nothing, even though a nearest neighbour exists.
    let nothing = ask(&token, "kb.search", json!({"query": "qqzz vvxx"})).await;
    assert!(results(&nothing).is_empty(), "{}", nothing.raw);
    assert!(
        nothing.raw.contains("No hay nada sobre eso"),
        "{}",
        nothing.raw
    );

    forget(&[global, own, foreign, other]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn kb_search_falls_back_to_text_only_when_the_embedding_call_fails() {
    stub::ensure();
    let word = unique_word();
    let text = format!("El reintegro llega en diez días hábiles ({word}).");
    let global = chunk(
        None,
        &format!("g-{word}"),
        "Política",
        "Devoluciones",
        &text,
    )
    .await;
    embed_chunk(global, &text).await;
    let token = user_with(&[GRANT.to_string()]).await;
    let found = |a: &Asked| bodies(a) == [text.clone()];

    // With the provider up the meaning finds it; the same question while the provider fails finds
    // nothing (no shared word) but the search itself still answers.
    let up = ask(&token, "kb.search", json!({"query": MEANING})).await;
    assert!(found(&up), "{}", up.raw);
    let ledger = embedding_ledger(&token).await.len();
    let calls = stub::embeddings_count();
    let down = ask(
        &token,
        "kb.search",
        json!({"query": format!("{MEANING} EMBFAIL")}),
    )
    .await;
    assert_eq!(
        stub::embeddings_count(),
        calls + 1,
        "the call was attempted once"
    );
    assert_eq!(tool_event(&down, "TOOL_CALL_RESULT").data["status"], "ok");
    assert!(results(&down).is_empty(), "{}", down.raw);
    assert_eq!(
        embedding_ledger(&token).await.len(),
        ledger,
        "a failed call leaves no row"
    );

    // Text search answers exactly as before while the provider fails.
    let text_only = ask(
        &token,
        "kb.search",
        json!({"query": format!("{word} EMBFAIL")}),
    )
    .await;
    assert!(found(&text_only), "{}", text_only.raw);
    assert_eq!(
        tool_event(&text_only, "TOOL_CALL_RESULT").data["status"],
        "ok"
    );
    forget(&[global]).await;
}

#[derive(Debug)]
struct Migrated {
    ok: bool,
    stdout: String,
    stderr: String,
}

/// Runs the real `vantegrate-core-api migrate` binary as the owner; `vars` are its OpenRouter
/// settings (none: no key).
fn migrate(vars: &[(&str, &str)]) -> Migrated {
    let mut command = std::process::Command::new(env("VANTIOS_MIGRATE_BIN"));
    command
        .arg("migrate")
        .env(
            "MIGRATION_DATABASE_URL",
            env("VANTIOS_MIGRATION_DATABASE_URL"),
        )
        .env_remove("CHAT_OPENROUTER_URL")
        .env_remove("CHAT_OPENROUTER_KEY")
        .env_remove("VANTIOS_EMBEDDING_MODEL");
    for (k, v) in vars {
        command.env(k, v);
    }
    let out = command.output().expect("run migrate");
    Migrated {
        ok: out.status.success(),
        stdout: String::from_utf8_lossy(&out.stdout).to_string(),
        stderr: String::from_utf8_lossy(&out.stderr).to_string(),
    }
}

async fn embedded_global_rows() -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM vantios_knowledge_chunks \
         WHERE tenant_id IS NULL AND embedding IS NOT NULL",
    )
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

async fn forget_all_global_vectors() {
    sqlx::query(
        "UPDATE vantios_knowledge_chunks SET embedding = NULL, embedding_model = NULL \
         WHERE tenant_id IS NULL",
    )
    .execute(&sql().await)
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, VANTIOS_MIGRATE_BIN and VANTIOS_MIGRATION_DATABASE_URL"]
async fn migrate_embeds_the_global_chunks_once_and_never_fails_for_the_embeddings() {
    stub::ensure();
    let stub_url = format!("http://{}", env("OPENROUTER_STUB_ADDR"));
    let key = "openrouter-key-for-rust-tests-0123";
    let with_stub = [
        ("CHAT_OPENROUTER_URL", stub_url.as_str()),
        ("CHAT_OPENROUTER_KEY", key),
    ];
    let pool = sql().await;
    // Bring the global rows to what the binary embeds (a failed earlier test may have left probes).
    let synced = migrate(&[]);
    assert!(synced.ok, "{synced:?}");
    forget_all_global_vectors().await;
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT doc_title, section, body FROM vantios_knowledge_chunks \
         WHERE tenant_id IS NULL ORDER BY doc_slug, position",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let total = i64::try_from(rows.len()).unwrap();
    assert!(
        total > 8,
        "the real knowledge has more chunks than one batch"
    );
    let expected: Vec<String> = rows
        .iter()
        .map(|(t, s, b)| vantegrate_core_store::vantios_knowledge::embedding_input(t, s, b))
        .collect();

    // First run: every global chunk is embedded, in batches, with what the text index covers.
    let calls = stub::embeddings_count();
    let first = migrate(&with_stub);
    assert!(first.ok, "{first:?}");
    assert!(
        first.stdout.contains(&format!(
            "knowledge embeddings ({total} embedded, model {})",
            stub::EMBEDDING_MODEL
        )),
        "{first:?}"
    );
    let sent = stub::embeddings_since(calls);
    assert_eq!(sent.len(), rows.len().div_ceil(8), "batches of at most 8");
    let inputs: Vec<String> = sent
        .iter()
        .flat_map(|c| {
            c.body["input"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| t.as_str().unwrap().to_string())
        })
        .collect();
    assert_eq!(inputs, expected);
    assert!(
        sent.iter()
            .all(|c| c.body["dimensions"] == 1536 && c.body["model"] == stub::EMBEDDING_MODEL)
    );
    assert_eq!(embedded_global_rows().await, total);
    let stored: (i32, String, f64) = sqlx::query_as(
        "SELECT vector_dims(embedding), embedding_model, 1 - (embedding <=> $1::text::vector) \
         FROM vantios_knowledge_chunks WHERE tenant_id IS NULL ORDER BY doc_slug, position LIMIT 1",
    )
    .bind(vantegrate_core_store::vantios_knowledge::vector_literal(
        &stub::embed_text(&expected[0]),
    ))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((stored.0, stored.1.as_str()), (1536, stub::EMBEDDING_MODEL));
    assert!(
        stored.2 > 0.999,
        "the stored vector is the provider's: {}",
        stored.2
    );

    // Second run: nothing to embed, nothing is called.
    let calls = stub::embeddings_count();
    let second = migrate(&with_stub);
    assert!(second.ok, "{second:?}");
    assert!(
        second.stdout.contains("knowledge embeddings (0 embedded"),
        "{second:?}"
    );
    assert_eq!(stub::embeddings_count(), calls);

    // A chunk whose content changed is embedded again, and only that one.
    sqlx::query(
        "UPDATE vantios_knowledge_chunks SET body = 'texto alterado' \
         WHERE tenant_id IS NULL AND doc_slug = 'empresa' AND position = 0",
    )
    .execute(&pool)
    .await
    .unwrap();
    let changed = migrate(&with_stub);
    assert!(changed.ok, "{changed:?}");
    assert!(
        changed.stdout.contains("knowledge embeddings (1 embedded"),
        "{changed:?}"
    );
    assert_eq!(stub::embeddings_since(calls).len(), 1);

    // Another model re-embeds everything and the rows say which model made them.
    let other = migrate(&[
        ("CHAT_OPENROUTER_URL", stub_url.as_str()),
        ("CHAT_OPENROUTER_KEY", key),
        ("VANTIOS_EMBEDDING_MODEL", "vendor/other-embed"),
    ]);
    assert!(other.ok, "{other:?}");
    assert!(
        other.stdout.contains(&format!(
            "knowledge embeddings ({total} embedded, model vendor/other-embed)"
        )),
        "{other:?}"
    );
    let models: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT embedding_model FROM vantios_knowledge_chunks WHERE tenant_id IS NULL",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(models, ["vendor/other-embed"]);
    forget_all_global_vectors().await;

    // The provider unreachable, or no key at all: migrate still succeeds, warns, and leaves the
    // rows without a vector (text search answers).
    let down = migrate(&[
        ("CHAT_OPENROUTER_URL", "http://127.0.0.1:1"),
        ("CHAT_OPENROUTER_KEY", key),
    ]);
    assert!(down.ok, "{down:?}");
    assert!(down.stdout.contains("migrations applied"));
    assert!(
        down.stderr
            .contains("warning: knowledge embeddings incomplete"),
        "{down:?}"
    );
    assert!(!down.stderr.contains(key) && !down.stdout.contains(key));
    assert_eq!(embedded_global_rows().await, 0);
    let keyless = migrate(&[]);
    assert!(keyless.ok, "{keyless:?}");
    assert!(keyless.stderr.contains("no OpenRouter key"), "{keyless:?}");
    assert_eq!(embedded_global_rows().await, 0);
}
