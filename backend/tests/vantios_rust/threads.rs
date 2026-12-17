//! `console.list_threads` (T16, S11): the read tool that finds the conversation ids the console
//! actions need. Same gates as the console list of the screen (licence + `tool.chat-console-read`),
//! the same conversations, never a message body, never another tenant's conversation.

use super::stats::{ask, tool_event};
use super::writes::{offered, seed_conversation};
use super::*;

const READ: &str = "tool.chat-console-read:execute";
const TOOL: &str = "console.list_threads";

async fn set_preview(id: Uuid, preview: &str) {
    sqlx::query("UPDATE console_conversations SET last_message_preview = $2 WHERE id = $1")
        .bind(id)
        .bind(preview)
        .execute(&sql().await)
        .await
        .unwrap();
}

/// A conversation of globex (another tenant) named `name`.
async fn foreign_conversation(name: &str) -> Uuid {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO console_conversations (id, tenant_id, channel, session_key, display_name, \
            is_human_in_the_loop, needs_human_intervention, is_closed, last_message_date) \
         SELECT $1, t.id, 'Web', $2, $3, false, false, false, now() \
         FROM tenants t WHERE t.slug = 'globex'",
    )
    .bind(id)
    .bind(format!("vt-{}", id.simple()))
    .bind(name)
    .execute(&sql().await)
    .await
    .unwrap();
    id
}

fn ids(found: &Value) -> Vec<String> {
    let mut out: Vec<String> = found["conversaciones"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["id"].as_str().unwrap().to_string())
        .collect();
    out.sort();
    out
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_thread_finder_is_offered_and_runs_only_with_the_console_read_grant() {
    let reader = user_with(&[READ.to_string()]).await;
    assert!(offered(&reader).await.contains(&TOOL.to_string()));
    // `tool.vantios:execute` alone, or another console tool without read: not offered...
    for token in [
        user_with(&[]).await,
        user_with(&["tool.chat-console-send:execute".to_string()]).await,
    ] {
        assert!(!offered(&token).await.contains(&TOOL.to_string()));
        // ...and a model that calls it anyway is refused without reading anything.
        let asked = ask(&token, TOOL, json!({})).await;
        assert_eq!(
            tool_event(&asked, "TOOL_CALL_RESULT").data["status"],
            "error"
        );
        assert!(asked.result.is_none(), "{}", asked.raw);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_thread_finder_lists_what_the_console_lists_without_message_bodies() {
    let reader = user_with(&[READ.to_string()]).await;
    let tag = base("Hilo");
    let open = seed_conversation(&format!("Ana {tag}"), false, false, None).await;
    let closed = seed_conversation(&format!("Beto {tag}"), true, false, None).await;
    let human = seed_conversation(&format!("Carla {tag}"), false, true, None).await;
    let foreign = foreign_conversation(&format!("Dora {tag}")).await;
    for id in [open, closed, human, foreign] {
        set_preview(id, "SECRETO del mensaje").await;
    }

    let all = ask(&reader, TOOL, json!({ "search": tag })).await;
    assert_eq!(
        tool_event(&all, "TOOL_CALL_START").data["label"],
        "Buscando conversaciones..."
    );
    let found = all.data();
    let mut want = vec![open.to_string(), closed.to_string(), human.to_string()];
    want.sort();
    assert_eq!(ids(found), want, "{}", all.raw);
    // Another tenant's conversation never shows, by id or by name; no message text either.
    assert!(!all.raw.contains(&foreign.to_string()), "{}", all.raw);
    assert!(!all.raw.contains("Dora"), "{}", all.raw);
    assert!(!all.raw.contains("SECRETO"), "{}", all.raw);
    let by_id = |id: Uuid| {
        found["conversaciones"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == id.to_string())
            .unwrap()
            .clone()
    };
    assert_eq!(by_id(open)["contacto"], format!("Ana {tag}"));
    assert_eq!(by_id(open)["canal"], "Web");
    assert_eq!(by_id(open)["estado"], "abierta (con el bot)");
    assert_eq!(by_id(closed)["estado"], "cerrada");
    assert_eq!(by_id(human)["estado"], "atendida por una persona");
    assert!(
        by_id(open)["ultimo_mensaje"]
            .as_str()
            .unwrap()
            .contains('T')
    );
    for thread in found["conversaciones"].as_array().unwrap() {
        let mut keys: Vec<&String> = thread.as_object().unwrap().keys().collect();
        keys.sort();
        assert_eq!(
            keys,
            ["canal", "contacto", "estado", "id", "ultimo_mensaje"]
        );
    }
    assert_eq!(found["hay_mas"], json!(false));
    let none = ask(&reader, TOOL, json!({ "search": format!("Dora {tag}") })).await;
    assert_eq!(none.data()["conversaciones"], json!([]), "{}", none.raw);
    assert_eq!(none.data()["hay_mas"], json!(false), "{}", none.raw);

    // The status filters and cursor pagination across all 3 seeded threads.
    for (status, expected) in [
        ("open", vec![open, human]),
        ("closed", vec![closed]),
        ("human", vec![human]),
    ] {
        let asked = ask(&reader, TOOL, json!({ "search": tag, "status": status })).await;
        let mut want: Vec<String> = expected.iter().map(ToString::to_string).collect();
        want.sort();
        assert_eq!(ids(asked.data()), want, "{status}: {}", asked.raw);
    }
    let page1 = ask(&reader, TOOL, json!({ "search": tag, "limit": 2 })).await;
    assert_eq!(page1.data()["conversaciones"].as_array().unwrap().len(), 2);
    assert_eq!(page1.data()["hay_mas"], json!(true), "{}", page1.raw);
    let cursor = page1.data()["next_cursor"].as_str().unwrap().to_string();
    let page2 = ask(
        &reader,
        TOOL,
        json!({ "search": tag, "limit": 2, "cursor": cursor }),
    )
    .await;
    assert_eq!(page2.data()["conversaciones"].as_array().unwrap().len(), 1);
    assert_eq!(page2.data()["hay_mas"], json!(false), "{}", page2.raw);
    assert!(page2.data().get("next_cursor").is_none());
    let mut combined = ids(page1.data());
    combined.extend(ids(page2.data()));
    combined.sort();
    assert_eq!(combined, want, "cursor pages must cover all 3 threads");
    let bad = ask(&reader, TOOL, json!({ "status": "archivada" })).await;
    assert_eq!(tool_event(&bad, "TOOL_CALL_RESULT").data["status"], "error");

    // The screen's own list gives the same conversations for the same person.
    let screen = call(
        Method::GET,
        ACME,
        &format!("/api/chat/conversations?search={tag}&limit=20"),
        Some(&reader),
        None,
    )
    .await;
    screen.assert_status(200);
    let screen_ids: Vec<String> = {
        let mut v: Vec<String> = screen.body["conversations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["id"].as_str().unwrap().to_string())
            .collect();
        v.sort();
        v
    };
    assert_eq!(screen_ids, ids(found));
}
