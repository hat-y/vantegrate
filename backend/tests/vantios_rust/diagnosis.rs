//! Conversations for diagnosis (T29, S27, S28, S30): `/api/v1/admin/vantios/conversations` lists,
//! opens and exports OTHER people's VantiOS conversations (licence + grant
//! `tool.vantios-conversations:execute`, no `setup:manage` needed), every opening and export is
//! audited, and `PUT`/`DELETE /api/v1/ai/messages/:id/feedback` lets only the author mark an
//! answer 👍/👎 (reflected in the admin views). Conversations are made through the real chat turn
//! (the stand-in OpenRouter of `stub.rs`); users and threads are unique to each test.

use super::*;

const ADMIN: &str = "/api/v1/admin/vantios/conversations";
const GRANT: &str = "tool.vantios-conversations:execute";

fn problem_code(res: &Res) -> &str {
    res.body["code"].as_str().unwrap_or_default()
}

/// A person who holds the diagnosis grant and nothing else (no `setup:manage`, no chat use).
async fn viewer() -> String {
    user_with_exact(&[GRANT.to_string()]).await
}

async fn get(token: &str, path: &str) -> Res {
    call(Method::GET, ACME, path, Some(token), None).await
}

/// One chat turn of `token`: returns the thread id and the id of the answer (empty when the run
/// ended in an error before any text).
async fn converse(token: &str, text: &str) -> (String, String) {
    stub::ensure();
    reset_settings().await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, token, None).await;
    let mut res = post_run(&base_url, ACME, token, &thread, text, None).await;
    assert_eq!(res.status(), 200);
    let events = read_events(&mut res, |_| false).await;
    let message = events
        .iter()
        .find(|e| e.event == "RUN_FINISHED")
        .and_then(|e| e.data["message_id"].as_str())
        .unwrap_or_default()
        .to_string();
    (thread, message)
}

/// Rows of `setup_audit_trail` about a thread by this person, by action.
async fn audits(actor: Uuid, thread: &str, action: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM setup_audit_trail WHERE section = 'vantios' \
         AND target_type = 'conversation' AND target_key = $1 AND action = $2 AND actor_id = $3",
    )
    .bind(thread)
    .bind(action)
    .bind(actor)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

async fn all_audits() -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM setup_audit_trail WHERE section = 'vantios' AND target_type = 'conversation'",
    )
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

async fn item_of(token: &str, query: &str, thread: &str) -> Value {
    let list = get(token, &format!("{ADMIN}?{query}")).await;
    list.assert_status(200);
    list.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == thread)
        .unwrap_or_else(|| panic!("{thread} not in {}", list.body))
        .clone()
}

fn ids(res: &Res) -> Vec<String> {
    res.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_str().unwrap().to_string())
        .collect()
}

async fn put_feedback(token: &str, message: &str, body: Value) -> Res {
    call(
        Method::PUT,
        ACME,
        &format!("/api/v1/ai/messages/{message}/feedback"),
        Some(token),
        Some(body),
    )
    .await
}

async fn delete_feedback(token: &str, message: &str) -> StatusCode {
    call(
        Method::DELETE,
        ACME,
        &format!("/api/v1/ai/messages/{message}/feedback"),
        Some(token),
        None,
    )
    .await
    .status
}

async fn marks(message: &str) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM ai_message_feedback WHERE message_id = $1")
        .bind(Uuid::parse_str(message).unwrap())
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_licence_and_the_grant_open_the_conversations_and_nothing_else_does() {
    let tag = base("dx");
    let owner = user_with(&[]).await;
    let (thread, _) = converse(&owner, &format!("[[S:plain]] hola {tag}")).await;
    let one = format!("{ADMIN}/{thread}");

    // A VantiOS user without the grant: 403 naming the capability, before any lookup.
    let plain = user_with_exact(&[USE.to_string()]).await;
    for path in [
        ADMIN.to_string(),
        one.clone(),
        format!("{one}/export"),
        format!("{ADMIN}/{}", Uuid::now_v7()),
    ] {
        let denied = get(&plain, &path).await;
        assert_eq!(denied.status, 403, "{path}: {}", denied.body);
        assert_eq!(
            denied.body["detail"],
            "missing capability tool.vantios-conversations:execute"
        );
    }
    assert_eq!(
        call(Method::GET, ACME, ADMIN, None, None).await.status,
        401,
        "no token, no answer"
    );

    // The grant alone is enough (no setup:manage, no chat use); so is the seeded administrator.
    let reader = viewer().await;
    get(&reader, ADMIN).await.assert_status(200);
    get(&reader, &one).await.assert_status(200);
    get(&admin().await, ADMIN).await.assert_status(200);

    // Taking the grant away closes it on the next request.
    set_grants(&reader, &[]).await;
    assert_eq!(get(&reader, ADMIN).await.status, 403);
    assert_eq!(get(&reader, &one).await.status, 403);

    // No licence, no conversations, even with the grant.
    let pool = sql().await;
    let tenant = tenant_id(&pool).await;
    let holder = viewer().await;
    sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'vantios'")
        .bind(tenant)
        .execute(&pool)
        .await
        .unwrap();
    let unlicensed = get(&holder, ADMIN).await;
    let unlicensed_detail = get(&holder, &one).await;
    sqlx::query(
        "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'vantios') \
         ON CONFLICT DO NOTHING",
    )
    .bind(tenant)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(unlicensed.status, 403, "{}", unlicensed.body);
    assert_eq!(problem_code(&unlicensed), "MODULE_NOT_LICENSED");
    assert_eq!(problem_code(&unlicensed_detail), "MODULE_NOT_LICENSED");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_list_filters_sorts_paginates_and_counts_what_each_conversation_cost() {
    let tag = base("dl");
    let ana = user_with(&[]).await;
    let beto = user_with(&[]).await;
    let (c1, _) = converse(&ana, &format!("[[S:nav]] alfa {tag}")).await;
    let (c2, _) = converse(&beto, &format!("[[S:plain]] beta {tag}")).await;
    let (c3, _) = converse(&ana, &format!("[[S:rl]] gamma {tag}")).await;
    let reader = viewer().await;

    let all = get(&reader, &format!("{ADMIN}?q={tag}")).await;
    all.assert_status(200);
    assert_eq!(
        ids(&all),
        [c3.as_str(), c2.as_str(), c1.as_str()],
        "newest first"
    );
    assert_eq!(all.body["totals"]["conversations"], 3);
    assert_eq!(all.body["totals"]["withErrors"], 1);
    assert_eq!(all.body["totals"]["markedDown"], 0);
    assert_eq!(
        (all.body["page"].as_u64(), all.body["pageSize"].as_u64()),
        (Some(1), Some(25))
    );

    // What the row says: the person, the turns, the tool calls, the tokens and the integer cost.
    let first = item_of(&reader, &format!("q={tag}"), &c1).await;
    assert_eq!(first["personName"], "Ana Vos");
    assert_eq!(first["personId"], sub(&ana).to_string());
    assert!(first["title"].as_str().unwrap().contains("alfa"));
    assert_eq!(
        (first["turns"].as_u64(), first["toolCalls"].as_u64()),
        (Some(1), Some(1))
    );
    assert_eq!(
        (first["tokensIn"].as_i64(), first["tokensOut"].as_i64()),
        (Some(2000), Some(40)),
        "one round of tools and one of text, 1000/20 each"
    );
    assert!(
        first["costMicroUsd"].is_i64(),
        "cost is an integer: {first}"
    );
    assert!(first["avgLatencyMs"].is_u64());
    assert_eq!(
        (
            first["errors"].as_u64(),
            first["feedbackUp"].as_u64(),
            first["feedbackDown"].as_u64()
        ),
        (Some(0), Some(0), Some(0))
    );
    let failed = item_of(&reader, &format!("q={tag}"), &c3).await;
    assert_eq!(failed["errors"], 1);

    // Filters.
    let by_ana = get(&reader, &format!("{ADMIN}?q={tag}&persona={}", sub(&ana))).await;
    assert_eq!(ids(&by_ana), [c3.as_str(), c1.as_str()]);
    assert_eq!(by_ana.body["totals"]["conversations"], 2);
    let by_beto = get(&reader, &format!("{ADMIN}?q={tag}&persona={}", sub(&beto))).await;
    assert_eq!(ids(&by_beto), [c2.as_str()]);
    let errors = get(&reader, &format!("{ADMIN}?q={tag}&con_error=true")).await;
    assert_eq!(ids(&errors), [c3.as_str()]);
    assert_eq!(errors.body["totals"]["withErrors"], 1);
    let by_text = get(&reader, &format!("{ADMIN}?q=beta%20{tag}")).await;
    assert_eq!(ids(&by_text), [c2.as_str()], "text of the question");
    let by_tool = get(
        &reader,
        &format!("{ADMIN}?persona={}&q=nav.get_menu", sub(&ana)),
    )
    .await;
    assert_eq!(
        ids(&by_tool),
        [c1.as_str()],
        "name of a tool that was called"
    );
    let literal = get(&reader, &format!("{ADMIN}?persona={}&q=%25", sub(&ana))).await;
    assert!(
        ids(&literal).is_empty(),
        "% is searched literally, not as a wildcard"
    );

    // App and dates (Buenos Aires days).
    sqlx::query("UPDATE ai_threads SET app_slug = 'arconte' WHERE id = $1")
        .bind(Uuid::parse_str(&c1).unwrap())
        .execute(&sql().await)
        .await
        .unwrap();
    let app = get(&reader, &format!("{ADMIN}?q={tag}&app=arconte")).await;
    assert_eq!(ids(&app), [c1.as_str()]);
    // 02:00 UTC of 2020-01-02 is still 2020-01-01 at 23:00 in Buenos Aires.
    sqlx::query("UPDATE ai_threads SET created_at = '2020-01-02T02:00:00Z' WHERE id = $1")
        .bind(Uuid::parse_str(&c2).unwrap())
        .execute(&sql().await)
        .await
        .unwrap();
    for (query, expected) in [
        ("desde=2020-01-01&hasta=2020-01-01", vec![c2.as_str()]),
        ("desde=2020-01-02&hasta=2020-01-02", vec![]),
        ("hasta=2020-01-01", vec![c2.as_str()]),
        ("desde=2020-01-02", vec![c3.as_str(), c1.as_str()]),
    ] {
        let res = get(&reader, &format!("{ADMIN}?q={tag}&{query}")).await;
        assert_eq!(ids(&res), expected, "{query}");
    }

    // Sorting and pages.
    let asc = get(
        &reader,
        &format!("{ADMIN}?q={tag}&persona={}&dir=asc", sub(&ana)),
    )
    .await;
    assert_eq!(ids(&asc), [c1.as_str(), c3.as_str()]);
    let page_1 = get(
        &reader,
        &format!("{ADMIN}?q={tag}&persona={}&por_pagina=1", sub(&ana)),
    )
    .await;
    assert_eq!(ids(&page_1), [c3.as_str()]);
    assert_eq!(
        page_1.body["totals"]["conversations"], 2,
        "totals count the whole match"
    );
    let page_2 = get(
        &reader,
        &format!(
            "{ADMIN}?q={tag}&persona={}&por_pagina=1&pagina=2",
            sub(&ana)
        ),
    )
    .await;
    assert_eq!(ids(&page_2), [c1.as_str()]);
    let past_the_end = get(
        &reader,
        &format!(
            "{ADMIN}?q={tag}&persona={}&por_pagina=1&pagina=3",
            sub(&ana)
        ),
    )
    .await;
    assert!(ids(&past_the_end).is_empty());
    assert_eq!(past_the_end.body["totals"]["conversations"], 2);
    let by_cost = get(&reader, &format!("{ADMIN}?q={tag}&orden=costo&dir=desc")).await;
    let costs: Vec<i64> = by_cost.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["costMicroUsd"].as_i64().unwrap())
        .collect();
    assert!(costs.windows(2).all(|w| w[0] >= w[1]), "{costs:?}");

    // Bad filters are field errors, not an empty list.
    for (query, pointer) in [
        ("persona=nadie", "/persona"),
        ("desde=ayer", "/desde"),
        ("desde=2020-02-01&hasta=2020-01-01", "/hasta"),
        ("con_error=quizas", "/con_error"),
        ("orden=color", "/orden"),
        ("dir=arriba", "/dir"),
        ("pagina=0", "/pagina"),
        ("por_pagina=101", "/por_pagina"),
    ] {
        let res = get(&reader, &format!("{ADMIN}?{query}")).await;
        assert_eq!(res.status, 400, "{query}: {}", res.body);
        assert!(
            res.body["errors"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["pointer"] == pointer),
            "{query}: {}",
            res.body
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn opening_a_conversation_shows_each_turn_and_writes_one_audit_row_per_opening() {
    let tag = base("dd");
    let owner = user_with(&[]).await;
    let (thread, answer) = converse(&owner, &format!("[[S:nav]] pregunta {tag}")).await;
    let (failed, _) = converse(&owner, &format!("[[S:rl]] falla {tag}")).await;
    let reader = viewer().await;
    let reader_id = sub(&reader);
    let before_all = all_audits().await;

    // The list is not an opening.
    get(&reader, &format!("{ADMIN}?q={tag}"))
        .await
        .assert_status(200);
    assert_eq!(all_audits().await, before_all);

    let open = get(&reader, &format!("{ADMIN}/{thread}")).await;
    open.assert_status(200);
    let d = &open.body;
    assert_eq!(d["id"], thread);
    assert_eq!(d["personName"], "Ana Vos");
    assert!(d["title"].as_str().unwrap().contains(&tag));
    assert!(d["deletesAt"].is_string());
    assert_eq!(d["turns"].as_array().unwrap().len(), 1);
    let t = &d["turns"][0];
    assert_eq!(t["n"], 1);
    assert_eq!(t["question"], format!("[[S:nav]] pregunta {tag}"));
    assert_eq!(t["answerMessageId"], answer);
    assert_eq!(t["answer"], "Tenés Arconte.");
    assert_eq!(t["partial"], false);
    assert!(t["model"].as_str().is_some_and(|m| !m.is_empty()), "{t}");
    assert_eq!(
        (t["tokensIn"].as_i64(), t["tokensOut"].as_i64()),
        (Some(2000), Some(40))
    );
    assert!(t["ttftMs"].is_u64() && t["totalMs"].is_u64(), "{t}");
    assert!(t["costMicroUsd"].is_i64());
    assert!(t["errorCode"].is_null());
    assert!(
        t["coreVersion"].as_str().is_some_and(|v| !v.is_empty()),
        "{t}"
    );
    let call = &t["toolCalls"][0];
    assert_eq!(call["tool"], "nav.get_menu");
    assert_eq!(call["status"], "ok");
    assert_eq!(call["arguments"], json!({}));
    assert!(
        call["result"]
            .as_str()
            .unwrap()
            .contains("<<<DATO_NO_CONFIABLE"),
        "what the model read, wrapped as untrusted data: {call}"
    );
    assert_eq!(call["resultTruncated"], false);
    assert!(call["durationMs"].is_u64());
    assert_eq!(d["totals"]["tokensIn"], 2000);
    assert_eq!(d["totals"]["errors"], 0);
    // It was recorded by the turn itself.
    let thread_uuid = Uuid::parse_str(&thread).unwrap();
    let recorded: (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM ai_run_contexts WHERE thread_id = $1), \
                (SELECT count(*) FROM ai_tool_calls WHERE thread_id = $1)",
    )
    .bind(thread_uuid)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(recorded, (1, 1));

    // One audit row per opening: who and which thread.
    assert_eq!(audits(reader_id, &thread, "read").await, 1);
    get(&reader, &format!("{ADMIN}/{thread}"))
        .await
        .assert_status(200);
    assert_eq!(audits(reader_id, &thread, "read").await, 2);
    assert_eq!(audits(reader_id, &thread, "export").await, 0);
    let row: (Option<Value>, Option<Value>) = sqlx::query_as(
        "SELECT before, after FROM setup_audit_trail WHERE target_key = $1 AND action = 'read' LIMIT 1",
    )
    .bind(&thread)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert!(row.0.is_none());
    assert_eq!(row.1.unwrap()["ownerId"], sub(&owner).to_string());

    // A run that ended in error: the error and no answer, and it counts as an error.
    let broken = get(&reader, &format!("{ADMIN}/{failed}")).await;
    broken.assert_status(200);
    let bt = &broken.body["turns"][0];
    assert_eq!(bt["errorCode"], "rate_limited");
    assert!(bt["errorMessage"].as_str().is_some_and(|m| !m.is_empty()));
    assert!(bt["answer"].is_null() && bt["toolCalls"].as_array().unwrap().is_empty());
    assert_eq!(broken.body["totals"]["errors"], 1);

    // Nothing opens, so nothing is audited, for an unknown id.
    let before = all_audits().await;
    let unknown = get(&reader, &format!("{ADMIN}/{}", Uuid::now_v7())).await;
    assert_eq!(unknown.status, 404, "{}", unknown.body);
    assert_eq!(all_audits().await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_export_is_plain_text_in_the_agreed_format_and_is_audited_as_an_export() {
    let tag = base("dx");
    let owner = user_with(&[]).await;
    let (thread, answer) = converse(&owner, &format!("[[S:nav]] exportame {tag}")).await;
    let (failed, _) = converse(&owner, &format!("[[S:rl]] exporta falla {tag}")).await;
    put_feedback(
        &owner,
        &answer,
        json!({"rating": "down", "reason": "wrong_data", "comment": "Tenía 38 aprobadas"}),
    )
    .await
    .assert_status(200);
    let reader = viewer().await;
    let path = format!("{ADMIN}/{thread}/export");

    let res = reqwest::Client::new()
        .get(format!(
            "{}{path}",
            env("TENANCY_BASE_URL").trim_end_matches('/')
        ))
        .header("host", ACME)
        .bearer_auth(&reader)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    let content_type = res.headers()["content-type"].to_str().unwrap().to_string();
    assert!(content_type.starts_with("text/plain"), "{content_type}");
    let body = res.text().await.unwrap();
    let lines: Vec<&str> = body.lines().collect();
    let tenant_name: String = sqlx::query_scalar("SELECT name FROM tenants WHERE slug = 'acme'")
        .fetch_one(&sql().await)
        .await
        .unwrap();
    assert_eq!(lines[0], "CONVERSACIÓN DE VANTIOS PARA ANALIZAR");
    assert_eq!(lines[1], format!("Conversación: {thread}"));
    assert_eq!(lines[2], format!("Cliente (tenant): {tenant_name}"));
    assert!(lines[3].starts_with("Persona: Ana Vos"), "{}", lines[3]);
    assert!(lines[4].starts_with("Fechas: "), "{}", lines[4]);
    assert!(lines[4].contains(" · se borra el "), "{}", lines[4]);
    assert!(lines[5].starts_with("Núcleo: v"), "{}", lines[5]);
    assert!(lines[5].contains(" · Perfil del cliente: "), "{}", lines[5]);
    assert!(
        lines[6].starts_with("Totales: 1 turnos · 2.000/40 tokens · costo US$ 0,"),
        "{}",
        lines[6]
    );
    assert_eq!(lines[7], "");
    assert!(lines[8].starts_with("Turno 1 · Ana Vos"), "{}", lines[8]);
    assert_eq!(lines[9], format!("Pregunta: \"[[S:nav]] exportame {tag}\""));
    assert!(
        lines[10].starts_with("Herramientas: nav.get_menu {} → "),
        "{}",
        lines[10]
    );
    assert_eq!(lines[11], "Respuesta: \"Tenés Arconte.\"");
    assert!(
        lines[12].starts_with("Modelo: ")
            && lines[12].contains(" · 2000/40 tokens · primer token ")
            && lines[12].contains(" · total ")
            && lines[12].contains(" · costo US$ "),
        "{}",
        lines[12]
    );
    assert_eq!(
        lines[13],
        "Valoración: 👎 \"Tenía 38 aprobadas\" [Datos incorrectos]"
    );
    assert_eq!(lines.len(), 14, "{body}");

    // The audit row says export, not read.
    assert_eq!(audits(sub(&reader), &thread, "export").await, 1);
    assert_eq!(audits(sub(&reader), &thread, "read").await, 0);

    // A failed run exports its error line.
    let export = reqwest::Client::new()
        .get(format!(
            "{}{ADMIN}/{failed}/export",
            env("TENANCY_BASE_URL").trim_end_matches('/')
        ))
        .header("host", ACME)
        .bearer_auth(&reader)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(export.contains("\nError: rate_limited"), "{export}");
    assert!(
        export.contains("\nModelo: sin respuesta del modelo"),
        "{export}"
    );

    let unknown = get(&reader, &format!("{ADMIN}/{}/export", Uuid::now_v7())).await;
    assert_eq!(unknown.status, 404);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_author_marks_an_answer_and_the_admin_views_reflect_it() {
    let tag = base("df");
    let owner = user_with(&[]).await;
    let (thread, answer) = converse(&owner, &format!("[[S:plain]] marcame {tag}")).await;
    let reader = viewer().await;
    let query = format!("q={tag}");

    let marked = put_feedback(
        &owner,
        &answer,
        json!({"rating": "down", "reason": "wrong_data", "comment": "  Tenía 38 aprobadas  "}),
    )
    .await;
    marked.assert_status(200);
    assert_eq!(marked.body["messageId"], answer);
    assert_eq!(marked.body["rating"], "down");
    assert_eq!(marked.body["reason"], "wrong_data");
    assert_eq!(marked.body["comment"], "Tenía 38 aprobadas");

    let item = item_of(&reader, &query, &thread).await;
    assert_eq!(
        (item["feedbackDown"].as_u64(), item["feedbackUp"].as_u64()),
        (Some(1), Some(0))
    );
    let down = get(&reader, &format!("{ADMIN}?{query}&marcadas_negativo=true")).await;
    assert_eq!(ids(&down), [thread.as_str()]);
    assert_eq!(down.body["totals"]["markedDown"], 1);
    let detail = get(&reader, &format!("{ADMIN}/{thread}")).await;
    let fb = &detail.body["turns"][0]["feedback"];
    assert_eq!(
        (fb["rating"].as_str(), fb["reason"].as_str()),
        (Some("down"), Some("wrong_data"))
    );
    assert_eq!(fb["comment"], "Tenía 38 aprobadas");
    assert_eq!(detail.body["totals"]["feedbackDown"], 1);
    let mine = get(&owner, &format!("/api/v1/ai/threads/{thread}")).await;
    let message = mine.body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == answer)
        .unwrap();
    assert_eq!(
        message["feedback"]["rating"], "down",
        "the chat shows its own mark"
    );

    // Another mark replaces the first one (a thumb up carries no reason).
    let up = put_feedback(&owner, &answer, json!({"rating": "up"})).await;
    up.assert_status(200);
    assert!(up.body["reason"].is_null() && up.body["comment"].is_null());
    assert_eq!(marks(&answer).await, 1);
    let item = item_of(&reader, &query, &thread).await;
    assert_eq!(
        (item["feedbackDown"].as_u64(), item["feedbackUp"].as_u64()),
        (Some(0), Some(1))
    );
    let none_down = get(&reader, &format!("{ADMIN}?{query}&marcadas_negativo=true")).await;
    assert!(ids(&none_down).is_empty());

    // Withdrawing it, twice, is fine.
    assert_eq!(delete_feedback(&owner, &answer).await, 204);
    assert_eq!(delete_feedback(&owner, &answer).await, 204);
    assert_eq!(marks(&answer).await, 0);
    let item = item_of(&reader, &query, &thread).await;
    assert_eq!(
        (item["feedbackDown"].as_u64(), item["feedbackUp"].as_u64()),
        (Some(0), Some(0))
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn feedback_is_validated_and_only_the_author_can_write_or_withdraw_it() {
    let tag = base("dv");
    let owner = user_with(&[]).await;
    let (thread, answer) = converse(&owner, &format!("[[S:plain]] valida {tag}")).await;
    let question: Uuid =
        sqlx::query_scalar("SELECT id FROM ai_messages WHERE thread_id = $1 AND role = 'user'")
            .bind(Uuid::parse_str(&thread).unwrap())
            .fetch_one(&sql().await)
            .await
            .unwrap();

    // Validation: nothing is stored for a rejected body.
    let long = "a".repeat(501);
    for (body, pointer) in [
        (json!({"rating": "up", "reason": "other"}), "/reason"),
        (json!({"rating": "up", "comment": "bien"}), "/reason"),
        (json!({"rating": "down", "comment": long}), "/comment"),
    ] {
        let res = put_feedback(&owner, &answer, body.clone()).await;
        assert_eq!(res.status, 400, "{body}: {}", res.body);
        assert!(
            res.body["errors"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["pointer"] == pointer),
            "{body}: {}",
            res.body
        );
    }
    for body in [
        json!({"rating": "meh"}),
        json!({"rating": "down", "reason": "slow"}),
        json!({"reason": "other"}),
    ] {
        let res = put_feedback(&owner, &answer, body.clone()).await;
        assert_eq!(res.status, 400, "{body}: {}", res.body);
    }
    assert_eq!(marks(&answer).await, 0);
    // 500 characters is the limit and each chip of the fixed set is accepted.
    let max = "a".repeat(500);
    put_feedback(&owner, &answer, json!({"rating": "down", "comment": max}))
        .await
        .assert_status(200);
    for reason in ["not_understood", "wrong_data", "too_slow", "other"] {
        let res = put_feedback(&owner, &answer, json!({"rating": "down", "reason": reason})).await;
        res.assert_status(200);
        assert_eq!(res.body["reason"], reason);
    }
    assert_eq!(marks(&answer).await, 1);

    // Only the author: another VantiOS user, and an administrator who can read the conversation,
    // get a 404 (not a 403: it is as if the answer were not theirs to find) and change nothing.
    let stranger = user_with(&[]).await;
    let reader_with_chat = user_with(&[GRANT.to_string()]).await;
    for token in [&stranger, &reader_with_chat] {
        let res = put_feedback(token, &answer, json!({"rating": "up"})).await;
        assert_eq!(res.status, 404, "{}", res.body);
        assert_eq!(delete_feedback(token, &answer).await, 404);
    }
    let mark: String =
        sqlx::query_scalar("SELECT rating FROM ai_message_feedback WHERE message_id = $1")
            .bind(Uuid::parse_str(&answer).unwrap())
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(mark, "down", "the author's mark is untouched");
    // Not an answer: the person's own question, or nothing at all.
    for id in [question, Uuid::now_v7()] {
        let res = put_feedback(&owner, &id.to_string(), json!({"rating": "up"})).await;
        assert_eq!(res.status, 404, "{id}: {}", res.body);
        assert_eq!(delete_feedback(&owner, &id.to_string()).await, 404);
    }
    // Without the VantiOS grant it is a 403, like every route of the chat.
    let no_chat = user_with_exact(&[GRANT.to_string()]).await;
    assert_eq!(
        put_feedback(&no_chat, &answer, json!({"rating": "up"}))
            .await
            .status,
        403
    );
    assert_eq!(delete_feedback(&no_chat, &answer).await, 403);
    // A thread the author deleted takes the answer out of reach.
    call(
        Method::DELETE,
        ACME,
        &format!("/api/v1/ai/threads/{thread}"),
        Some(&owner),
        None,
    )
    .await
    .assert_status(204);
    assert_eq!(
        put_feedback(&owner, &answer, json!({"rating": "up"}))
            .await
            .status,
        404
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_conversation_of_another_tenant_is_never_listed_opened_or_exported() {
    let pool = sql().await;
    let tag = base("dt");
    let globex: (Uuid, Uuid) = sqlx::query_as(
        "SELECT u.id, u.tenant_id FROM users u JOIN tenants t ON t.id = u.tenant_id \
         WHERE t.slug = 'globex' ORDER BY u.created_at LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let foreign = Uuid::now_v7();
    sqlx::query("INSERT INTO ai_threads (id, tenant_id, user_id, title) VALUES ($1, $2, $3, $4)")
        .bind(foreign)
        .bind(globex.1)
        .bind(globex.0)
        .bind(format!("globex secreto {tag}"))
        .execute(&pool)
        .await
        .unwrap();
    let reader = viewer().await;
    let listed = get(&reader, &format!("{ADMIN}?q={tag}")).await;
    let opened = get(&reader, &format!("{ADMIN}/{foreign}")).await;
    let exported = get(&reader, &format!("{ADMIN}/{foreign}/export")).await;
    sqlx::query("DELETE FROM ai_threads WHERE id = $1")
        .bind(foreign)
        .execute(&pool)
        .await
        .unwrap();
    assert!(ids(&listed).is_empty(), "{}", listed.body);
    assert_eq!(opened.status, 404, "{}", opened.body);
    assert_eq!(exported.status, 404, "{}", exported.body);
    let audited: i64 =
        sqlx::query_scalar("SELECT count(*) FROM setup_audit_trail WHERE target_key = $1")
            .bind(foreign.to_string())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(audited, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_thread_the_author_deleted_is_not_listed_or_opened() {
    let tag = base("dr");
    let owner = user_with(&[]).await;
    let (thread, _) = converse(&owner, &format!("[[S:plain]] borrada {tag}")).await;
    let reader = viewer().await;
    assert_eq!(
        ids(&get(&reader, &format!("{ADMIN}?q={tag}")).await),
        [thread.as_str()]
    );
    call(
        Method::DELETE,
        ACME,
        &format!("/api/v1/ai/threads/{thread}"),
        Some(&owner),
        None,
    )
    .await
    .assert_status(204);
    assert!(ids(&get(&reader, &format!("{ADMIN}?q={tag}")).await).is_empty());
    assert_eq!(get(&reader, &format!("{ADMIN}/{thread}")).await.status, 404);
}

/// Audit rows of a text search made by this person (`q` over other people's messages).
async fn search_audits(actor: Uuid) -> Vec<Value> {
    sqlx::query_scalar(
        "SELECT after FROM setup_audit_trail WHERE section = 'vantios' \
         AND target_type = 'conversations' AND action = 'search' AND actor_id = $1 \
         ORDER BY created_at",
    )
    .bind(actor)
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_text_search_is_audited_once_with_the_query_and_the_count_and_never_the_content() {
    let tag = base("ds");
    let owner = user_with(&[]).await;
    let (c1, _) = converse(&owner, &format!("[[S:plain]] secreto alfa {tag}")).await;
    let (c2, _) = converse(&owner, &format!("[[S:rl]] secreto beta {tag}")).await;
    let reader = viewer().await;
    let reader_id = sub(&reader);

    // Plain browsing, with or without filters but without `q`, writes nothing.
    get(&reader, ADMIN).await.assert_status(200);
    get(
        &reader,
        &format!("{ADMIN}?con_error=true&persona={}", sub(&owner)),
    )
    .await
    .assert_status(200);
    assert!(search_audits(reader_id).await.is_empty());
    // A blank `q` is no search.
    get(&reader, &format!("{ADMIN}?q=%20%20"))
        .await
        .assert_status(200);
    assert!(search_audits(reader_id).await.is_empty());

    // One search: one row, in the same request, with what was asked and how many matched.
    let found = get(
        &reader,
        &format!("{ADMIN}?q={tag}&con_error=true&persona={}", sub(&owner)),
    )
    .await;
    found.assert_status(200);
    assert_eq!(ids(&found), [c2.as_str()]);
    let rows = search_audits(reader_id).await;
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0]["q"], tag);
    assert_eq!(rows[0]["resultCount"], 1);
    assert_eq!(rows[0]["filters"]["conError"], true);
    assert_eq!(rows[0]["filters"]["persona"], sub(&owner).to_string());
    let serialized = rows[0].to_string();
    for secret in ["secreto", &c1, &c2] {
        assert!(!serialized.contains(secret), "{serialized}");
    }
    let keys: Vec<&str> = rows[0]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(keys.len(), 3, "q, filters and resultCount only: {keys:?}");

    // A second search is a second row; a search nobody matches records zero.
    let none = get(&reader, &format!("{ADMIN}?q=nada-{tag}")).await;
    none.assert_status(200);
    assert!(ids(&none).is_empty());
    let rows = search_audits(reader_id).await;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[1]["resultCount"], 0);

    // A rejected query (too long) does not audit.
    let long = "x".repeat(201);
    assert_eq!(get(&reader, &format!("{ADMIN}?q={long}")).await.status, 400);
    assert_eq!(search_audits(reader_id).await.len(), 2);

    // Quotes and semicolons are plain text: 200, and recorded verbatim.
    let odd = get(
        &reader,
        &format!("{ADMIN}?q=%27%3B%20DROP%20TABLE%20x%3B--"),
    )
    .await;
    odd.assert_status(200);
    assert!(ids(&odd).is_empty());
    let rows = search_audits(reader_id).await;
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[2]["q"], "'; DROP TABLE x;--");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_search_without_the_grant_is_refused_and_leaves_no_audit_row() {
    let tag = base("dg");
    let owner = user_with(&[]).await;
    converse(&owner, &format!("[[S:plain]] hola {tag}")).await;
    let reader = viewer().await;
    let reader_id = sub(&reader);
    get(&reader, &format!("{ADMIN}?q={tag}"))
        .await
        .assert_status(200);
    assert_eq!(search_audits(reader_id).await.len(), 1);

    set_grants(&reader, &[]).await;
    let denied = get(&reader, &format!("{ADMIN}?q={tag}")).await;
    assert_eq!(denied.status, 403, "{}", denied.body);
    assert_eq!(
        search_audits(reader_id).await.len(),
        1,
        "refused, not audited"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn filtering_by_a_person_of_another_tenant_lists_nothing_and_the_open_audit_has_no_content() {
    let pool = sql().await;
    let tag = base("df");
    let owner = user_with(&[]).await;
    let (thread, _) = converse(&owner, &format!("[[S:nav]] contenido privado {tag}")).await;
    let reader = viewer().await;
    let reader_id = sub(&reader);

    let globex_user: Uuid = sqlx::query_scalar(
        "SELECT u.id FROM users u JOIN tenants t ON t.id = u.tenant_id \
         WHERE t.slug = 'globex' ORDER BY u.created_at LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let other = get(&reader, &format!("{ADMIN}?persona={globex_user}")).await;
    other.assert_status(200);
    assert!(ids(&other).is_empty(), "{}", other.body);
    assert_eq!(other.body["totals"]["conversations"], 0);

    get(&reader, &format!("{ADMIN}/{thread}"))
        .await
        .assert_status(200);
    let after: Value = sqlx::query_scalar(
        "SELECT after FROM setup_audit_trail WHERE target_key = $1 AND action = 'read' \
         AND actor_id = $2",
    )
    .bind(&thread)
    .bind(reader_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(!after.to_string().contains("contenido privado"), "{after}");
    let mut keys: Vec<&str> = after
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(keys, ["ownerId", "threadId", "turns"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_failing_diagnostic_insert_does_not_break_the_persons_turn() {
    stub::ensure();
    reset_settings().await;
    let tag = base("df");
    let owner = user_with(&[]).await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &owner, None).await;
    let pool = sql().await;
    // Only this thread's context insert fails (a trigger owned by the test), so parallel tests
    // are not affected; it is dropped before the assertions.
    let function = format!("fail_ctx_{}", thread.replace('-', ""));
    sqlx::query(&format!(
        "CREATE FUNCTION {function}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN \
         IF NEW.thread_id = '{thread}'::uuid THEN RAISE EXCEPTION 'diagnosis down'; END IF; \
         RETURN NEW; END $$"
    ))
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(&format!(
        "CREATE TRIGGER {function} BEFORE INSERT ON ai_run_contexts \
         FOR EACH ROW EXECUTE FUNCTION {function}()"
    ))
    .execute(&pool)
    .await
    .unwrap();

    let mut res = post_run(
        &base_url,
        ACME,
        &owner,
        &thread,
        &format!("[[S:plain]] hola {tag}"),
        None,
    )
    .await;
    let status = res.status();
    let events = read_events(&mut res, |_| false).await;
    sqlx::query(&format!("DROP TRIGGER {function} ON ai_run_contexts"))
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(&format!("DROP FUNCTION {function}()"))
        .execute(&pool)
        .await
        .unwrap();

    assert_eq!(status, 200);
    assert!(
        events.iter().any(|e| e.event == "RUN_FINISHED"),
        "the turn completes: {:?}",
        events.iter().map(|e| e.event.as_str()).collect::<Vec<_>>()
    );
    assert!(!events.iter().any(|e| e.event == "RUN_ERROR"));
    let detail = call(
        Method::GET,
        ACME,
        &format!("/api/v1/ai/threads/{thread}"),
        Some(&owner),
        None,
    )
    .await;
    detail.assert_status(200);
    let messages = detail.body["messages"].as_array().unwrap();
    assert_eq!(
        messages.len(),
        2,
        "question and answer stored: {}",
        detail.body
    );
    assert_eq!(messages[0]["role"], "user");
    assert_eq!(messages[1]["role"], "assistant");
    assert!(!messages[1]["content"].as_str().unwrap().is_empty());
    let contexts: i64 =
        sqlx::query_scalar("SELECT count(*) FROM ai_run_contexts WHERE thread_id = $1")
            .bind(Uuid::parse_str(&thread).unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(contexts, 0, "the diagnostic row is the only thing lost");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_malformed_latency_in_one_payload_does_not_break_the_list() {
    let tag = base("dm");
    let owner = user_with(&[]).await;
    let (thread, _) = converse(&owner, &format!("[[S:plain]] hola {tag}")).await;
    let pool = sql().await;
    for (seq, latency) in [
        (900, json!("lento")),
        (901, json!("1e999999")),
        (902, json!({})),
    ] {
        sqlx::query(
            "INSERT INTO ai_run_events (id, tenant_id, thread_id, run_id, seq, event, payload) \
             SELECT $1, t.tenant_id, t.id, $2, $3, 'RUN_FINISHED', jsonb_build_object('latency_ms', $4::jsonb) \
             FROM ai_threads t WHERE t.id = $5",
        )
        .bind(Uuid::now_v7())
        .bind(Uuid::now_v7())
        .bind(seq)
        .bind(latency)
        .bind(Uuid::parse_str(&thread).unwrap())
        .execute(&pool)
        .await
        .unwrap();
    }
    let reader = viewer().await;
    let list = get(&reader, &format!("{ADMIN}?q={tag}")).await;
    list.assert_status(200);
    assert_eq!(ids(&list), [thread.as_str()], "{}", list.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn titles_are_ordered_as_spanish_text() {
    let reader = viewer().await;
    let author = user_with(&[]).await;
    let tag = Uuid::now_v7().simple().to_string()[20..].to_string();
    let mut threads = Vec::new();
    for title in ["Zorro", "árbol", "banana"] {
        let (thread, _) = converse(&author, &format!("orden {tag}")).await;
        sqlx::query("UPDATE ai_threads SET title = $2 WHERE id = $1")
            .bind(Uuid::parse_str(&thread).unwrap())
            .bind(title)
            .execute(&sql().await)
            .await
            .unwrap();
        threads.push(thread);
    }
    let [zorro, arbol, banana] = [0, 1, 2].map(|i| threads[i].as_str());
    for (dir, expected) in [
        ("asc", [arbol, banana, zorro]),
        ("desc", [zorro, banana, arbol]),
    ] {
        let res = get(&reader, &format!("{ADMIN}?q={tag}&orden=titulo&dir={dir}")).await;
        assert_eq!(ids(&res), expected, "{dir}");
    }
}
