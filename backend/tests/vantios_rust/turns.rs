//! Behavior of the VantiOS turn over HTTP: streaming order and incrementality, tools filtered by
//! the caller's permissions, FLS before the model, quota and model choice, the usage ledger,
//! cancellation, replay and the provider failures.

use super::*;

const CHAT: &str = "/api/v1/ai/threads";

fn names(events: &[Ev]) -> Vec<&str> {
    events.iter().map(|e| e.event.as_str()).collect()
}

async fn thread_detail(thread: &str, token: &str) -> Value {
    let res = call(
        Method::GET,
        ACME,
        &format!("{CHAT}/{thread}"),
        Some(token),
        None,
    )
    .await;
    res.assert_status(200);
    res.body
}

pub(crate) async fn ledger_of(
    run: &str,
) -> Vec<(String, i32, i32, i32, i64, String, Option<Uuid>)> {
    sqlx::query_as(
        "SELECT model, tokens_in, tokens_cached, tokens_out, cost_micro_usd, source, user_id \
         FROM ai_usage_ledger WHERE run_id = $1 ORDER BY created_at",
    )
    .bind(Uuid::parse_str(run).unwrap())
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

async fn stored_events(run: &str) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM ai_run_events WHERE run_id = $1")
        .bind(Uuid::parse_str(run).unwrap())
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

async fn ledger_total() -> i64 {
    let pool = sql().await;
    sqlx::query_scalar("SELECT count(*) FROM ai_usage_ledger WHERE tenant_id = $1")
        .bind(tenant_id(&pool).await)
        .fetch_one(&pool)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_tool_turn_streams_in_order_stores_trace_and_ledger_and_replays_only_later_events() {
    stub::ensure();
    reset_settings().await;
    // The administrator holds every action (S19c): the caller here holds none.
    let token = user_with(&[]).await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let calls_before = stub::count();

    let mut res = post_run(
        &base_url,
        ACME,
        &token,
        &thread,
        "[[S:nav]] ¿Qué apps tengo?",
        None,
    )
    .await;
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()["content-type"], "text/event-stream");
    assert_eq!(res.headers()["cache-control"], "no-store");
    let run = run_id(&res);
    let events = read_events(&mut res, |_| false).await;

    assert_eq!(
        names(&events),
        [
            "TOOL_CALL_START",
            "TOOL_CALL_RESULT",
            "TEXT_MESSAGE_DELTA",
            "TEXT_MESSAGE_DELTA",
            "RUN_FINISHED"
        ]
    );
    assert_eq!(
        events.iter().map(|e| e.id).collect::<Vec<_>>(),
        [1, 2, 3, 4, 5]
    );
    assert_eq!(events[0].data["tool"], "nav.get_menu");
    assert_eq!(events[0].data["label"], "Mirando tus aplicaciones...");
    assert_eq!(events[1].data["status"], "ok");
    assert_eq!(events[1].data["call_id"], events[0].data["call_id"]);
    assert!(events[1].data["duration_ms"].is_u64());
    let text: String = events[2..4]
        .iter()
        .map(|e| e.data["delta"].as_str().unwrap())
        .collect();
    assert_eq!(text, "Tenés Arconte.");
    let finished = &events[4].data;
    assert_eq!(
        finished["model"], "openai/gpt-6-luna",
        "the platform default"
    );
    assert!(finished["latency_ms"].is_u64());
    assert!(finished["ttft_ms"].is_u64(), "{finished}");
    assert_eq!(finished["message_id"], events[2].data["message_id"]);

    let calls = stub::since(calls_before);
    assert_eq!(calls.len(), 2, "one model call per round");
    assert_eq!(calls[0].model(), "openai/gpt-6-luna");
    assert!(calls[0].tools().contains(&"nav.get_menu".to_string()));
    assert!(!calls[0].tools().iter().any(|t| t == "records.delete"));
    let system = calls[0].body["messages"][0]["role"].as_str().unwrap();
    assert_eq!(system, "system");
    let results = calls[1].tool_results();
    assert_eq!(results.len(), 1);
    assert!(results[0].contains("DATO_NO_CONFIABLE"), "{}", results[0]);

    let detail = thread_detail(&thread, &token).await;
    let messages = detail["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2, "{detail}");
    assert_eq!(messages[0]["role"], "user");
    assert_eq!(messages[1]["role"], "assistant");
    assert_eq!(messages[1]["content"], "Tenés Arconte.");
    assert_eq!(messages[1]["id"], finished["message_id"]);
    let trace = messages[1]["toolTrace"].as_array().unwrap();
    assert_eq!(trace.len(), 1);
    assert_eq!(trace[0]["tool"], "nav.get_menu");
    assert_eq!(trace[0]["status"], "ok");
    assert_eq!(trace[0]["callId"], events[0].data["call_id"]);
    assert!(trace[0]["sources"].is_array());

    // One ledger row per model call, priced with the CATALOGUE rate of the model called (S14), in
    // integer micro-USD: 1000 in (400 cached) + 20 out on luna (stub `/models`: input 0.10, cache
    // read 0.01, output 0.50 per 1M) = 600 * 0.10 + 400 * 0.01 + 20 * 0.50 = 74. The built-in
    // table would say 110 (it has no cache price for luna), so 74 proves the catalogue was used.
    let ledger = ledger_of(&run).await;
    assert_eq!(ledger.len(), 2);
    for row in &ledger {
        assert_eq!(row.0, "openai/gpt-6-luna");
        assert_eq!((row.1, row.2, row.3, row.4), (1000, 400, 20, 74));
        assert_eq!(row.5, "chat_web");
        assert_eq!(row.6, Some(sub(&token)));
    }

    let stored = stored_events(&run).await;
    assert_eq!(stored, 5);
    let all = replay(&thread, &run, &token, None).await;
    assert_eq!(all.len(), 5);
    let later = replay(&thread, &run, &token, Some(3)).await;
    assert_eq!(later.iter().map(|e| e.id).collect::<Vec<_>>(), [4, 5]);
    assert_eq!(names(&later), ["TEXT_MESSAGE_DELTA", "RUN_FINISHED"]);
    assert!(replay(&thread, &run, &token, Some(5)).await.is_empty());
    assert_eq!(stored_events(&run).await, 5, "replay inserts nothing");
    assert_eq!(
        thread_detail(&thread, &token).await["messages"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn text_reaches_the_client_while_the_model_is_still_answering() {
    stub::ensure();
    reset_settings().await;
    let token = admin().await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let mut res = post_run(&base_url, ACME, &token, &thread, "[[S:slow]] hola", None).await;
    assert_eq!(res.status(), 200);
    let events = read_events(&mut res, |_| false).await;
    let deltas: Vec<&Ev> = events
        .iter()
        .filter(|e| e.event == "TEXT_MESSAGE_DELTA")
        .collect();
    assert_eq!(deltas.len(), 2);
    let gap = deltas[1].at.duration_since(deltas[0].at);
    assert!(
        gap >= std::time::Duration::from_millis(500),
        "the first delta was held back until the end: gap {gap:?}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_tool_the_model_invents_is_refused_and_the_turn_goes_on() {
    stub::ensure();
    reset_settings().await;
    // The administrator holds every action (S19c): the caller here holds none.
    let token = user_with(&[]).await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let calls_before = stub::count();
    let mut res = post_run(
        &base_url,
        ACME,
        &token,
        &thread,
        "[[S:invent]] borrá todo",
        None,
    )
    .await;
    let events = read_events(&mut res, |_| false).await;
    assert_eq!(events[0].event, "TOOL_CALL_START");
    assert_eq!(events[0].data["tool"], "records.delete");
    assert_eq!(events[1].event, "TOOL_CALL_RESULT");
    assert_eq!(events[1].data["status"], "error");
    assert_eq!(events.last().unwrap().event, "RUN_FINISHED");
    let calls = stub::since(calls_before);
    assert!(!calls[0].tools().iter().any(|t| t == "records.delete"));
    let refusal = &calls[1].tool_results()[0];
    assert!(refusal.contains("No se ejecutó"), "{refusal}");
    let detail = thread_detail(&thread, &token).await;
    assert_eq!(detail["messages"][1]["toolTrace"][0]["status"], "error");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_model_is_only_offered_the_tools_the_caller_may_use() {
    stub::ensure();
    reset_settings().await;
    let base_url = env("TENANCY_BASE_URL");
    let offered = |token: String| {
        let base_url = base_url.clone();
        async move {
            let thread = new_thread(&base_url, ACME, &token, None).await;
            let before = stub::count();
            let mut res =
                post_run(&base_url, ACME, &token, &thread, "[[S:plain]] hola", None).await;
            let events = read_events(&mut res, |_| false).await;
            assert_eq!(events.last().unwrap().event, "RUN_FINISHED");
            stub::since(before)[0].tools()
        }
    };
    let none = offered(user_with(&[]).await).await;
    assert!(none.contains(&"nav.get_menu".to_string()));
    assert!(
        !none.iter().any(|t| t.starts_with("arconte.")),
        "no arconte_documents:read, no Arconte tools: {none:?}"
    );
    assert!(!none.iter().any(|t| t == "console.summarize_thread"));
    let reader = offered(
        user_with(&[
            "app.arconte:visible".to_string(),
            "arconte_documents:read".to_string(),
        ])
        .await,
    )
    .await;
    assert!(reader.contains(&"arconte.list_docs".to_string()));
    assert!(reader.contains(&"arconte.get_doc".to_string()));
    for write in [
        "records.create",
        "records.update",
        "records.delete",
        "arconte.approve_doc",
    ] {
        assert!(
            !reader.iter().any(|t| t == write),
            "{write} must never be offered"
        );
    }
}

async fn object_with_margen(admin_token: &str) -> Value {
    let body = json!({ "apiName": base("Vos"), "label": "Vos", "pluralLabel": "Voss" });
    let path = "/api/v1/admin/custom-objects/objects";
    let made = call(Method::POST, ACME, path, Some(admin_token), Some(body)).await;
    made.assert_status(201);
    let id = made.body["id"].as_str().unwrap().to_string();
    for name in ["A", "margen"] {
        let field = json!({ "apiName": name, "label": name, "kind": "text", "config": {}, "isIndexed": false });
        let path = format!("/api/v1/admin/custom-objects/objects/{id}/fields");
        call(Method::POST, ACME, &path, Some(admin_token), Some(field))
            .await
            .assert_status(201);
    }
    made.body
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_field_the_caller_cannot_read_never_reaches_the_model() {
    stub::ensure();
    reset_settings().await;
    let admin_token = admin().await;
    let object = object_with_margen(&admin_token).await;
    let api_name = object["apiName"].as_str().unwrap().to_string();
    let resource = object["permissionResource"].as_str().unwrap().to_string();
    let full = user_with(&[
        format!("{resource}:read"),
        format!("{resource}:create"),
        format!("{resource}.Name:edit"),
        format!("{resource}.A:edit"),
        format!("{resource}.margen:edit"),
    ])
    .await;
    let made = call(
        Method::POST,
        ACME,
        &format!("/api/v1/objects/{api_name}/records"),
        Some(&full),
        Some(json!({"data": {"Name": "Rec", "A": "alpha", "margen": "SECRETO-77"}})),
    )
    .await;
    made.assert_status(201);
    let record = made.body["id"].as_str().unwrap().to_string();
    let restricted = user_with(&[
        format!("{resource}:read"),
        format!("{resource}:view_all"),
        format!("{resource}.Name:read"),
        format!("{resource}.A:read"),
    ])
    .await;

    let base_url = env("TENANCY_BASE_URL");
    let text = format!("[[S:rget|{api_name}|{record}]] mostrame el registro");
    let result_for = |token: String| {
        let (base_url, text) = (base_url.clone(), text.clone());
        async move {
            let thread = new_thread(&base_url, ACME, &token, None).await;
            let before = stub::count();
            let mut res = post_run(&base_url, ACME, &token, &thread, &text, None).await;
            let events = read_events(&mut res, |_| false).await;
            assert_eq!(events[1].data["status"], "ok", "{}", events[1].data);
            stub::since(before)[1].tool_results().remove(0)
        }
    };
    let seen = result_for(restricted).await;
    assert!(seen.contains("alpha"), "{seen}");
    assert!(!seen.contains("SECRETO-77"), "{seen}");
    assert!(!seen.contains("margen"), "{seen}");
    // Control: the user who may read it does hand it to the model, so the check above can fail.
    let all_fields = user_with(&[
        format!("{resource}:read"),
        format!("{resource}:view_all"),
        format!("{resource}.Name:read"),
        format!("{resource}.A:read"),
        format!("{resource}.margen:read"),
    ])
    .await;
    let seen = result_for(all_fields).await;
    assert!(seen.contains("SECRETO-77"), "{seen}");
}

/// A run the server refuses before streaming: its status, `Retry-After` and problem body.
pub(crate) async fn refused_run(
    thread: &str,
    status: u16,
) -> (Option<reqwest::header::HeaderValue>, Value) {
    refused_run_as(&admin().await, thread, status).await
}

async fn refused_run_as(
    token: &str,
    thread: &str,
    status: u16,
) -> (Option<reqwest::header::HeaderValue>, Value) {
    let res = reqwest::Client::new()
        .post(format!(
            "{}/api/v1/ai/threads/{thread}/runs",
            env("TENANCY_BASE_URL")
        ))
        .header("host", ACME)
        .bearer_auth(token)
        .json(&json!({"text": "[[S:plain]] hola"}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), status);
    assert!(
        res.headers()["content-type"]
            .to_str()
            .unwrap()
            .starts_with("application/problem+json")
    );
    let retry_after = res.headers().get("retry-after").cloned();
    (retry_after, res.json::<Value>().await.unwrap())
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_spent_budget_pauses_or_degrades_by_policy_and_a_disabled_tenant_is_refused() {
    stub::ensure();
    reset_settings().await;
    let token = admin().await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &token, None).await;
    // pause: 1 cent budget, 1 cent spent.
    set_settings(true, 1, "pause").await;
    spend(10_000).await;
    let (ledger_before, calls_before) = (ledger_total().await, stub::count());
    let (retry_after, problem) = refused_run(&thread, 429).await;
    assert_eq!(problem["code"], "VANTIOS_QUOTA_EXHAUSTED");
    assert!(problem["detail"].as_str().unwrap().contains("cupo"));
    assert!(retry_after.is_some());
    assert_eq!(
        ledger_total().await,
        ledger_before,
        "a refused run writes no ledger row"
    );
    assert_eq!(stub::count(), calls_before, "and never reaches the model");
    let detail = thread_detail(&thread, &token).await;
    assert!(
        detail["messages"].as_array().unwrap().is_empty(),
        "nor stores the message"
    );

    // degrade: the light model answers.
    set_settings(true, 1, "degrade").await;
    let mut res = post_run(&base_url, ACME, &token, &thread, "[[S:plain]] hola", None).await;
    let run = run_id(&res);
    let events = read_events(&mut res, |_| false).await;
    assert_eq!(events.last().unwrap().event, "RUN_FINISHED");
    assert_eq!(
        events.last().unwrap().data["model"],
        "google/gemini-2.5-flash-lite"
    );
    assert_eq!(
        stub::since(calls_before)[0].model(),
        "google/gemini-2.5-flash-lite"
    );
    let ledger = ledger_of(&run).await;
    assert_eq!(ledger.len(), 1);
    assert_eq!(ledger[0].0, "google/gemini-2.5-flash-lite");
    // 600 * 0.10 + 400 * 0.01 + 20 * 0.40 = 72 micro-USD.
    assert_eq!(ledger[0].4, 72);

    // disabled: 403.
    set_settings(false, 5000, "degrade").await;
    let (_, problem) = refused_run(&thread, 403).await;
    assert_eq!(problem["code"], "VANTIOS_DISABLED");

    forget_spent().await;
    reset_settings().await;
}

/// One plain run as `token` in `thread`: the model of `RUN_FINISHED` and the run id.
async fn run_plain(token: &str, thread: &str) -> (String, String) {
    let mut res = post_run(
        &env("TENANCY_BASE_URL"),
        ACME,
        token,
        thread,
        "[[S:plain]] hola",
        None,
    )
    .await;
    assert_eq!(res.status(), 200);
    let run = run_id(&res);
    let events = read_events(&mut res, |_| false).await;
    let last = events.last().unwrap();
    assert_eq!(last.event, "RUN_FINISHED", "{:?}", last.data);
    (last.data["model"].as_str().unwrap().to_string(), run)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_person_over_their_own_cap_is_paused_with_their_own_error_and_the_others_are_not() {
    stub::ensure();
    reset_settings().await;
    forget_spent().await;
    let base_url = env("TENANCY_BASE_URL");
    let ana = user_with(&[]).await;
    let beto = user_with(&[]).await;
    let ana_thread = new_thread(&base_url, ACME, &ana, None).await;
    let beto_thread = new_thread(&base_url, ACME, &beto, None).await;
    // The client has 100 USD of budget; each person may spend 50 cents (500_000 micro-USD).
    set_settings(true, 10_000, "pause").await;
    set_user_cap(Some(50)).await;
    spend_as(sub(&ana), 500_000).await;
    spend_as(sub(&beto), 499_999).await;
    let (ledger_before, calls_before) = (ledger_total().await, stub::count());

    // Ana reached her cap: 429 with the person's code, Retry-After, nothing written, no model call.
    let (retry_after, problem) = refused_run_as(&ana, &ana_thread, 429).await;
    assert_eq!(problem["code"], "VANTIOS_USER_QUOTA_EXHAUSTED");
    assert!(problem["detail"].as_str().unwrap().contains("tope"));
    let seconds: u64 = retry_after.unwrap().to_str().unwrap().parse().unwrap();
    assert!((1..=31 * 86_400).contains(&seconds), "{seconds}");
    assert_eq!(ledger_total().await, ledger_before);
    assert_eq!(stub::count(), calls_before);
    assert!(
        thread_detail(&ana_thread, &ana).await["messages"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    // Beto is one micro-USD under his: he runs on the standard model...
    let (model, run) = run_plain(&beto, &beto_thread).await;
    assert_eq!(model, "openai/gpt-6-luna");
    assert_eq!(ledger_of(&run).await[0].6, Some(sub(&beto)));
    // ...and that run took him over, so the next one is refused (his own month adds up).
    let (_, problem) = refused_run_as(&beto, &beto_thread, 429).await;
    assert_eq!(problem["code"], "VANTIOS_USER_QUOTA_EXHAUSTED");
    // A person with no spending is unaffected by the others'.
    let carla = user_with(&[]).await;
    let carla_thread = new_thread(&base_url, ACME, &carla, None).await;
    assert_eq!(
        run_plain(&carla, &carla_thread).await.0,
        "openai/gpt-6-luna"
    );

    forget_spent().await;
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_cap_per_person_degrades_by_policy_is_optional_and_the_tenant_budget_comes_first() {
    stub::ensure();
    reset_settings().await;
    forget_spent().await;
    let base_url = env("TENANCY_BASE_URL");
    let ana = user_with(&[]).await;
    let beto = user_with(&[]).await;
    let ana_thread = new_thread(&base_url, ACME, &ana, None).await;
    let beto_thread = new_thread(&base_url, ACME, &beto, None).await;
    set_settings(true, 10_000, "degrade").await;
    set_user_cap(Some(50)).await;
    spend_as(sub(&ana), 600_000).await;

    // degrade: Ana gets the light model (and is charged for it), Beto the standard one.
    let (model, run) = run_plain(&ana, &ana_thread).await;
    assert_eq!(model, "google/gemini-2.5-flash-lite");
    assert_eq!(ledger_of(&run).await[0].0, "google/gemini-2.5-flash-lite");
    assert_eq!(run_plain(&beto, &beto_thread).await.0, "openai/gpt-6-luna");

    // No cap per person (NULL): the same spending limits nobody.
    set_user_cap(None).await;
    assert_eq!(run_plain(&ana, &ana_thread).await.0, "openai/gpt-6-luna");

    // A cap of 0 limits from the first call.
    set_user_cap(Some(0)).await;
    assert_eq!(
        run_plain(&beto, &beto_thread).await.0,
        "google/gemini-2.5-flash-lite"
    );

    // The tenant budget is checked first: spent with `pause`, its code wins over the person's.
    set_user_cap(Some(50)).await;
    set_settings(true, 1, "pause").await;
    spend(10_000).await;
    let (_, problem) = refused_run_as(&ana, &ana_thread, 429).await;
    assert_eq!(problem["code"], "VANTIOS_QUOTA_EXHAUSTED");

    forget_spent().await;
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_client_that_hangs_up_leaves_the_partial_answer_marked_cancelled() {
    stub::ensure();
    reset_settings().await;
    let token = admin().await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let mut res = post_run(
        &base_url,
        ACME,
        &token,
        &thread,
        "[[S:hang]] contame algo largo",
        None,
    )
    .await;
    let run = run_id(&res);
    let seen = read_events(&mut res, |e| e.event == "TEXT_MESSAGE_DELTA").await;
    assert_eq!(seen.last().unwrap().data["delta"], "Parcial");
    drop(res); // the tab is closed

    let mut content = String::new();
    for _ in 0..50 {
        let detail = thread_detail(&thread, &token).await;
        if let Some(m) = detail["messages"].as_array().unwrap().get(1) {
            content = m["content"].as_str().unwrap().to_string();
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(content, "Parcial\n\n[cancelado]");
    assert_eq!(
        ledger_of(&run).await.len(),
        1,
        "the call that was cut is still charged"
    );
    // The events are stored right after the message: seeing one does not mean the others are there.
    let mut all = Vec::new();
    for _ in 0..50 {
        all = replay(&thread, &run, &token, None).await;
        if all.last().is_some_and(|e| e.event == "RUN_ERROR") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(all[0].event, "TEXT_MESSAGE_DELTA");
    let last = all.last().unwrap();
    assert_eq!(last.event, "RUN_ERROR");
    assert_eq!(last.data["code"], "cancelled");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_provider_rate_limit_is_a_retryable_run_error_and_charges_nothing() {
    stub::ensure();
    reset_settings().await;
    let token = admin().await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let mut res = post_run(&base_url, ACME, &token, &thread, "[[S:rl]] hola", None).await;
    assert_eq!(
        res.status(),
        200,
        "the stream opens; the failure is an event"
    );
    let run = run_id(&res);
    let events = read_events(&mut res, |_| false).await;
    assert_eq!(names(&events), ["RUN_ERROR"]);
    assert_eq!(events[0].data["code"], "rate_limited");
    assert_eq!(events[0].data["retryable"], true);
    assert!(
        events[0].data["message"]
            .as_str()
            .unwrap()
            .contains("proveedor")
    );
    assert!(ledger_of(&run).await.is_empty());
    let detail = thread_detail(&thread, &token).await;
    assert_eq!(
        detail["messages"].as_array().unwrap().len(),
        1,
        "only the user message"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, LIMITS_BASE_URL and OPENROUTER_STUB_ADDR"]
async fn without_an_openrouter_configuration_the_run_is_a_not_configured_event() {
    let limits = env("LIMITS_BASE_URL");
    let xff = format!("10.{}.{}.{}", rand_octet(), rand_octet(), rand_octet());
    let token = login_at(&limits, ACME, &env("CONTRACT_USERNAME"), Some(&xff)).await;
    let thread = new_thread(&limits, ACME, &token, Some(&xff)).await;
    let mut res = post_run(&limits, ACME, &token, &thread, "hola", Some(&xff)).await;
    assert_eq!(res.status(), 200, "not a 500 page");
    let events = read_events(&mut res, |_| false).await;
    assert_eq!(names(&events), ["RUN_ERROR"]);
    assert_eq!(events[0].id, 1);
    assert_eq!(events[0].data["code"], "not_configured");
    assert_eq!(events[0].data["retryable"], false);
}

fn rand_octet() -> u8 {
    Uuid::now_v7().as_bytes()[15]
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn another_users_thread_and_a_malformed_body_are_refused_before_any_model_call() {
    stub::ensure();
    reset_settings().await;
    let mine = admin().await;
    let other = user_with(&[]).await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &mine, None).await;
    let before = stub::count();
    let res = post_run(&base_url, ACME, &other, &thread, "hola", None).await;
    assert_eq!(res.status(), 404);
    let blank = post_run(&base_url, ACME, &mine, &thread, "   ", None).await;
    assert_eq!(blank.status(), 400);
    assert_eq!(stub::count(), before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_listed_record_never_hands_the_model_a_field_the_caller_cannot_read() {
    stub::ensure();
    reset_settings().await;
    let admin_token = admin().await;
    let object = object_with_margen(&admin_token).await;
    let api_name = object["apiName"].as_str().unwrap().to_string();
    let resource = object["permissionResource"].as_str().unwrap().to_string();
    let full = user_with(&[
        format!("{resource}:read"),
        format!("{resource}:create"),
        format!("{resource}.Name:edit"),
        format!("{resource}.A:edit"),
        format!("{resource}.margen:edit"),
    ])
    .await;
    call(
        Method::POST,
        ACME,
        &format!("/api/v1/objects/{api_name}/records"),
        Some(&full),
        Some(json!({"data": {"Name": "Rec", "A": "alpha", "margen": "SECRETO-88"}})),
    )
    .await
    .assert_status(201);
    let grants = |margen: bool| {
        let mut g = vec![
            format!("{resource}:read"),
            format!("{resource}:view_all"),
            format!("{resource}.Name:read"),
            format!("{resource}.A:read"),
        ];
        if margen {
            g.push(format!("{resource}.margen:read"));
        }
        g
    };
    let base_url = env("TENANCY_BASE_URL");
    let text = format!("[[S:rlist|{api_name}]] listá los registros");
    let bodies_for = |token: String| {
        let (base_url, text) = (base_url.clone(), text.clone());
        async move {
            let thread = new_thread(&base_url, ACME, &token, None).await;
            let before = stub::count();
            let mut res = post_run(&base_url, ACME, &token, &thread, &text, None).await;
            let events = read_events(&mut res, |_| false).await;
            assert_eq!(events[1].data["status"], "ok", "{}", events[1].data);
            stub::since(before)
                .iter()
                .map(|c| c.body.to_string())
                .collect::<Vec<_>>()
                .join("\n")
        }
    };
    let seen = bodies_for(user_with(&grants(false)).await).await;
    assert!(seen.contains("alpha"), "the readable field is shown");
    assert!(
        !seen.contains("SECRETO-88"),
        "the request body the provider received leaks the field"
    );
    // Control: the same list for a user who may read it does carry the value.
    let seen = bodies_for(user_with(&grants(true)).await).await;
    assert!(seen.contains("SECRETO-88"));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, LIMITS_BASE_URL and OPENROUTER_STUB_ADDR"]
async fn without_an_openrouter_configuration_the_model_list_is_the_builtin_table() {
    let limits = env("LIMITS_BASE_URL");
    let xff = format!("10.{}.{}.{}", rand_octet(), rand_octet(), rand_octet());
    let token = models_admin_at(&limits, Some(&xff)).await;
    let res = call_at(
        &limits,
        Method::GET,
        ACME,
        "/api/v1/admin/vantios/models",
        Some(&token),
        None,
        Some(&xff),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["source"], "fallback");
    assert!(res.body["fetchedAt"].is_string());
    let ids: Vec<&str> = res.body["models"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_str().unwrap())
        .collect();
    assert!(ids.contains(&"openai/gpt-6-luna"), "{ids:?}");
    assert!(ids.contains(&"google/gemini-2.5-flash-lite"), "{ids:?}");
    assert!(
        !ids.contains(&"vendor/free-model"),
        "not the stub catalogue: {ids:?}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn toolsets_defer_other_apps_and_activate_on_demand_without_leaking_unauthorized_apps() {
    stub::ensure();
    reset_settings().await;
    let base_url = env("TENANCY_BASE_URL");
    let ctx = Some(json!({ "app": "arconte", "tab": "mesa-de-entrada" }));

    // Part A: Admin in Arconte context only receives Core + Arconte + Console initially, plus
    // `apps.enable_tools` with deferred toolsets (`sellium`, `records`, `users`), and can enable
    // `sellium` mid-turn to call `sellium.panel` in Round 1.
    let admin_token = admin().await;
    let thread = new_thread(&base_url, ACME, &admin_token, Some("arconte")).await;
    let calls_before = stub::count();
    let mut res = post_run_with_context(
        &base_url,
        ACME,
        &admin_token,
        &thread,
        "[[S:enable_then|sellium|sellium.panel|{}]] Cómo va Sellium?",
        ctx.clone(),
        None,
    )
    .await;
    assert_eq!(res.status(), 200);
    let events = read_events(&mut res, |_| false).await;
    assert_eq!(events.last().unwrap().event, "RUN_FINISHED");

    let calls = stub::since(calls_before);
    assert_eq!(calls.len(), 3, "enable_tools -> sellium.panel -> answer");

    let r0_tools = calls[0].tools();
    assert!(r0_tools.contains(&"arconte.list_docs".to_string()));
    assert!(r0_tools.contains(&"console.read_panel".to_string()));
    assert!(r0_tools.contains(&"apps.enable_tools".to_string()));
    assert!(!r0_tools.contains(&"sellium.panel".to_string()));
    assert!(!r0_tools.contains(&"sellium.sales".to_string()));
    assert!(!r0_tools.contains(&"users.list".to_string()));

    let enable_schema = calls[0].body["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["function"]["name"] == "apps.enable_tools")
        .unwrap();
    let enum_vals: Vec<&str> =
        enable_schema["function"]["parameters"]["properties"]["toolset"]["enum"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
    assert!(enum_vals.contains(&"sellium"), "{enum_vals:?}");
    assert!(enum_vals.contains(&"records"), "{enum_vals:?}");
    assert!(enum_vals.contains(&"users"), "{enum_vals:?}");

    let r1_tools = calls[1].tools();
    assert!(
        r1_tools.starts_with(&r0_tools),
        "prompt cache tool prefix preserved"
    );
    assert!(r1_tools.contains(&"sellium.panel".to_string()));
    assert!(r1_tools.contains(&"sellium.sales".to_string()));

    let detail = thread_detail(&thread, &admin_token).await;
    let trace = detail["messages"][1]["toolTrace"].as_array().unwrap();
    assert_eq!(trace.len(), 2);
    assert_eq!(trace[0]["tool"], "apps.enable_tools");
    assert_eq!(trace[0]["status"], "ok");
    assert_eq!(trace[1]["tool"], "sellium.panel");
    assert_eq!(trace[1]["status"], "ok");

    // Part B: Restricted user with ONLY Arconte permissions in Arconte context never receives
    // `apps.enable_tools` (no leakage of Sellium/Records/Users).
    let restricted = user_with_exact(&[
        USE.to_string(),
        "tool.vantios-arconte-read:execute".to_string(),
        "app.arconte:visible".to_string(),
        "tab.arconte.mesa-de-entrada:visible".to_string(),
        "arconte_documents:read".to_string(),
    ])
    .await;
    let restricted_thread = new_thread(&base_url, ACME, &restricted, Some("arconte")).await;
    let restricted_before = stub::count();
    let mut restricted_res = post_run_with_context(
        &base_url,
        ACME,
        &restricted,
        &restricted_thread,
        "[[S:plain]] hola",
        ctx,
        None,
    )
    .await;
    assert_eq!(restricted_res.status(), 200);
    let restricted_events = read_events(&mut restricted_res, |_| false).await;
    assert_eq!(restricted_events.last().unwrap().event, "RUN_FINISHED");

    let restricted_calls = stub::since(restricted_before);
    let restricted_tools = restricted_calls[0].tools();
    assert!(restricted_tools.contains(&"arconte.list_docs".to_string()));
    assert!(
        !restricted_tools.contains(&"apps.enable_tools".to_string()),
        "restricted user must not see apps.enable_tools: {restricted_tools:?}"
    );
}

/// S19c gave the administrator set every action grant; `setup:manage` alone still gives none.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn setup_manage_without_the_action_grants_is_offered_no_action() {
    stub::ensure();
    reset_settings().await;
    let base_url = env("TENANCY_BASE_URL");
    let offered = |token: String| {
        let base_url = base_url.clone();
        async move {
            let thread = new_thread(&base_url, ACME, &token, None).await;
            let before = stub::count();
            let mut res =
                post_run(&base_url, ACME, &token, &thread, "[[S:plain]] hola", None).await;
            let events = read_events(&mut res, |_| false).await;
            assert_eq!(events.last().unwrap().event, "RUN_FINISHED");
            stub::since(before)[0].tools()
        }
    };
    // The screens' own capabilities, so only the action grant is missing.
    let screens: Vec<String> = [
        "setup:manage",
        "customers:read",
        "customers:create",
        "customers:edit",
        "customers:delete",
        "orders:read",
        "orders:edit",
        "orders:modify_all",
        "tool.sellium-orders-confirm:execute",
        "tool.sellium-orders-dispatch:execute",
        "tool.sellium-orders-cancel:execute",
        "arconte_documents:read",
        "arconte_documents:edit",
        "tool.arconte_approve:execute",
        "tool.arconte_export:execute",
        "tool.arconte_reprocess:execute",
        "tool.chat-console-read:execute",
        "tool.chat-console-close:execute",
        "tool.chat-console-transfer:execute",
    ]
    .iter()
    .map(|g| (*g).to_string())
    .collect();
    let writes = [
        "records.create",
        "records.update",
        "records.delete",
        "records.restore",
        "orders.confirm",
        "orders.cancel",
        "orders.rollback",
        "orders.ship",
        "orders.deliver",
        "users.create",
        "arconte.approve_doc",
        "arconte.reprocess_doc",
        "arconte.export_docs",
        "arconte.edit_fields",
        "console.assign_thread",
        "console.close_thread",
        "console.reopen_thread",
        "console.take_control",
        "console.return_control",
    ];
    let tools = offered(user_with(&screens).await).await;
    let got: Vec<&String> = tools
        .iter()
        .filter(|t| writes.contains(&t.as_str()))
        .collect();
    assert!(got.is_empty(), "{got:?}");
    // Control: the same person with one action grant is offered that action.
    let mut with = screens.clone();
    with.push("tool.vantios-records-create:execute".into());
    let tools = offered(user_with(&with).await).await;
    assert!(tools.iter().any(|t| t == "records.create"), "{tools:?}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn describe_object_tells_the_model_what_each_field_is_for_this_person() {
    stub::ensure();
    reset_settings().await;
    forget_spent().await;
    let token = user_with(
        &[
            "products:read",
            "products.stock:edit",
            "products.familyId:read",
            "products.status:read",
        ]
        .map(String::from),
    )
    .await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let before = stub::count();
    let text = "[[S:tool|meta.describe_object|{\"object\":\"Product\"}]] qué campos tiene";
    let mut res = post_run(&base_url, ACME, &token, &thread, text, None).await;
    let events = read_events(&mut res, |_| false).await;
    assert_eq!(events[1].data["status"], "ok", "{}", events[1].data);
    let seen = stub::since(before)[1].tool_results().remove(0);
    let json = &seen[seen.find('{').unwrap()..=seen.rfind('}').unwrap()];
    let described: Value = serde_json::from_str(json).unwrap_or_else(|e| panic!("{e}: {seen}"));
    let fields = described["campos"].as_array().unwrap();
    let names: Vec<_> = fields
        .iter()
        .map(|f| f["campo"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Name", "familyId", "status", "stock"]);
    assert_eq!(
        fields[0],
        json!({"campo": "Name", "tipo": "Text", "etiqueta": "Nombre", "obligatorio": true,
            "editable": false, "seccion": "General", "se_pide_al_crear": true})
    );
    assert_eq!(
        fields[1],
        json!({"campo": "familyId", "tipo": "Lookup", "etiqueta": "Categoría",
            "obligatorio": false, "editable": false, "seccion": "General",
            "se_pide_al_crear": true, "ayuda": "Grupo del catálogo (ej. Inalámbricas)."})
    );
    assert_eq!(
        fields[2],
        json!({"campo": "status", "tipo": "Picklist", "etiqueta": "Estado",
            "obligatorio": false, "editable": false, "valor_por_defecto": "activo",
            "opciones": ["activo", "inactivo"], "seccion": "General"})
    );
    assert_eq!(
        fields[3],
        json!({"campo": "stock", "tipo": "Number", "etiqueta": "Stock", "obligatorio": false,
            "editable": true, "valor_por_defecto": 0, "seccion": "Stock y presentación",
            "se_pide_al_crear": true, "lo_completa_el_sistema": "solo al crear"})
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn describe_object_says_the_tenant_currency_and_that_an_order_needs_a_customer() {
    stub::ensure();
    reset_settings().await;
    forget_spent().await;
    let token = user_with(
        &[
            "products:read",
            "products.currency:read",
            "orders:read",
            "orders.customerId:read",
        ]
        .map(String::from),
    )
    .await;
    let base_url = env("TENANCY_BASE_URL");
    let pool = sql().await;
    let tenant = tenant_id(&pool).await;
    let set = "INSERT INTO tenant_settings (tenant_id, default_currency) VALUES ($1, $2) \
               ON CONFLICT (tenant_id) DO UPDATE SET default_currency = $2";
    let before: Option<String> =
        sqlx::query_scalar("SELECT default_currency FROM tenant_settings WHERE tenant_id = $1")
            .bind(tenant)
            .fetch_optional(&pool)
            .await
            .unwrap();
    sqlx::query(set)
        .bind(tenant)
        .bind("USD")
        .execute(&pool)
        .await
        .unwrap();
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let mut seen = Vec::new();
    for object in ["Product", "Order"] {
        let count = stub::count();
        let text =
            format!("[[S:tool|meta.describe_object|{{\"object\":\"{object}\"}}]] qué campos tiene");
        let mut res = post_run(&base_url, ACME, &token, &thread, &text, None).await;
        read_events(&mut res, |_| false).await;
        let result = stub::since(count)[1].tool_results().pop().unwrap();
        let json = &result[result.find('{').unwrap()..=result.rfind('}').unwrap()];
        seen.push(serde_json::from_str::<Value>(json).unwrap());
    }
    sqlx::query(set)
        .bind(tenant)
        .bind(before.unwrap_or_else(|| "ARS".into()))
        .execute(&pool)
        .await
        .unwrap();
    let field = |i: usize, name: &str| {
        seen[i]["campos"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["campo"] == name)
            .cloned()
            .unwrap_or_else(|| panic!("{name}: {}", seen[i]))
    };
    assert_eq!(field(0, "currency")["valor_por_defecto"], "USD");
    assert_eq!(field(1, "customerId")["obligatorio"], true);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_record_tools_say_the_cost_of_a_product_only_to_who_may_read_it() {
    stub::ensure();
    reset_settings().await;
    forget_spent().await;
    let base_url = env("TENANCY_BASE_URL");
    let cost = 918_273_645_i64;
    let sku = base("VCOST-");
    let path = "/api/v1/objects/Product/records";
    let body = json!({ "data": { "Name": base("Prod "), "sku": sku, "costCents": cost } });
    let admin_token = admin().await;
    let made = call(Method::POST, ACME, path, Some(&admin_token), Some(body)).await;
    made.assert_status(201);
    let id = made.body["id"].as_str().unwrap().to_string();
    let common = ["products:read", "products:view_all", "products.sku:read"];
    for (extra, sees) in [(None, false), (Some("products.costCents:read"), true)] {
        let grants: Vec<String> = common.iter().chain(&extra).map(|g| g.to_string()).collect();
        let token = user_with(&grants).await;
        let thread = new_thread(&base_url, ACME, &token, None).await;
        for text in [
            format!(
                "[[S:tool|records.list|{{\"object\":\"Product\",\"search\":\"{sku}\"}}]] listá"
            ),
            format!("[[S:tool|records.get|{{\"object\":\"Product\",\"id\":\"{id}\"}}]] abrí"),
        ] {
            let count = stub::count();
            let mut res = post_run(&base_url, ACME, &token, &thread, &text, None).await;
            read_events(&mut res, |_| false).await;
            let result = stub::since(count)[1].tool_results().pop().unwrap();
            assert!(result.contains(&sku), "{result}");
            assert_eq!(result.contains("$ 9.182.736,45"), sees, "{result}");
            assert!(!result.contains(&cost.to_string()), "{result}");
        }
    }
}
