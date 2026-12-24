//! The two chat tests: `chat-test` sends the row's own rendered prompt and the message to OpenRouter;
//! `chat-test-real` runs the message through the production bot (n8n) for the bot's PUBLISHED
//! config. Upstream failures are 502/503/504 without upstream text; nothing is stored or audited.

use super::stub::{self, Which};
use super::*;

const TEMPLATE: &str = "Sos {{assistant.name}}, {{assistant.role}}. Atendés a {{session.displayName}} en {{session.channel}}.";

async fn run(token: &str, id: &str, action: &str, body: Value) -> Res {
    call(
        Method::POST,
        ACME,
        &format!("{BASE}/{id}/{action}"),
        Some(token),
        Some(body),
    )
    .await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, CONTRACT_USERNAME/PASSWORD"]
async fn chat_test_sends_the_drafts_prompt_and_the_message_to_openrouter() {
    stub::ensure();
    let token = admin(ACME).await;
    let bot = unique("arc-ct");
    publish_new(
        ACME,
        &token,
        &bot,
        "Publicada",
        "PUBLICADA {{assistant.name}}.",
    )
    .await;
    let draft = create(
        ACME,
        &token,
        &bot,
        "Borrador",
        &format!("BORRADOR {TEMPLATE}"),
    )
    .await
    .id();
    let audited = audit_count(ACME).await;

    let n = stub::count(Which::OpenRouter);
    let session = json!({ "displayName": "Ana", "channel": "Web", "extra": true });
    let res = run(
        &token,
        &draft,
        "chat-test",
        json!({ "session": session, "message": "Hola, ¿tienen stock?" }),
    )
    .await;
    res.assert_status(200);
    let calls = stub::since(Which::OpenRouter, n);
    assert_eq!(calls.len(), 1, "one provider call");
    let sent = &calls[0];
    let system = sent["messages"][0]["content"].as_str().unwrap();
    assert_eq!(sent["messages"][0]["role"], "system");
    assert!(
        system.starts_with("BORRADOR Sos Borrador, asesora de ventas. Atendés a Ana en Web."),
        "the DRAFT prompt: {system}"
    );
    assert!(system.contains("Reglas innegociables"));
    assert_eq!(
        (
            sent["messages"][1]["role"].as_str(),
            sent["messages"][1]["content"].as_str()
        ),
        (Some("user"), Some("Hola, ¿tienen stock?"))
    );
    assert_eq!(sent["messages"].as_array().unwrap().len(), 2);
    assert!(
        sent["model"].as_str().is_some_and(|m| !m.is_empty()),
        "the configured model: {sent}"
    );

    assert_eq!(res.body["responseText"], "RESPUESTA-STUB");
    assert_eq!(res.body["model"], "stub/echo");
    assert_eq!(res.body["renderedSystemPrompt"], system);
    let roles: Vec<_> = res.body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| (m["role"].as_str().unwrap(), m["content"].as_str().unwrap()))
        .collect();
    assert_eq!(
        roles,
        [
            ("system", system),
            ("user", "Hola, ¿tienen stock?"),
            ("assistant", "RESPUESTA-STUB")
        ]
    );

    // A model in the body is the one asked for.
    let n = stub::count(Which::OpenRouter);
    run(
        &token,
        &draft,
        "chat-test",
        json!({ "session": {}, "message": "otra", "model": "x/custom" }),
    )
    .await
    .assert_status(200);
    assert_eq!(stub::since(Which::OpenRouter, n)[0]["model"], "x/custom");
    assert_eq!(
        audit_count(ACME).await,
        audited,
        "a test turn is not a setup change"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, CONTRACT_USERNAME/PASSWORD"]
async fn chat_test_uses_the_tenants_own_openrouter_credential_and_falls_back_to_the_platforms() {
    use super::external_credential::{PLATFORM_KEY, clear, store_openrouter};
    stub::ensure();
    let pool = sql().await;
    let acme = tenant_id(&pool, ACME).await;
    clear(&pool, acme).await;
    let token = admin(ACME).await;
    let bot = unique("arc-key");
    let draft = create(ACME, &token, &bot, "Borrador", &format!("B {TEMPLATE}"))
        .await
        .id();
    let key_of = |message: &'static str| {
        let (token, draft) = (token.clone(), draft.clone());
        async move {
            let n = stub::count(Which::OpenRouter);
            run(
                &token,
                &draft,
                "chat-test",
                json!({ "session": {}, "message": message }),
            )
            .await
            .assert_status(200);
            let keys = stub::openrouter_keys_since(n);
            assert_eq!(keys.len(), 1);
            keys[0].clone()
        }
    };
    assert_eq!(key_of("uno").await, PLATFORM_KEY);
    let own = "sk-or-v1-acme-own-credential-0002";
    store_openrouter(&pool, acme, own).await;
    assert_eq!(key_of("dos").await, own);
    clear(&pool, acme).await;
    assert_eq!(key_of("tres").await, PLATFORM_KEY);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, CONTRACT_USERNAME/PASSWORD"]
async fn chat_test_with_an_unreadable_own_credential_is_503_and_never_falls_back_to_the_platforms_key()
 {
    use super::external_credential::{clear, corrupt, store_openrouter};
    stub::ensure();
    let pool = sql().await;
    let acme = tenant_id(&pool, ACME).await;
    clear(&pool, acme).await;
    let token = admin(ACME).await;
    let draft = create(ACME, &token, &unique("arc-unr"), "Borrador", TEMPLATE)
        .await
        .id();
    store_openrouter(&pool, acme, "sk-or-v1-acme-own-credential-0003").await;
    corrupt(&pool, acme).await;
    let n = stub::count(Which::OpenRouter);
    let res = run(
        &token,
        &draft,
        "chat-test",
        json!({ "session": {}, "message": "hola" }),
    )
    .await;
    res.assert_problem(503, "CREDENTIAL_UNREADABLE");
    assert_eq!(
        stub::count(Which::OpenRouter),
        n,
        "OpenRouter saw no call, with the platform's key or any other"
    );
    clear(&pool, acme).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, CONTRACT_USERNAME/PASSWORD"]
async fn chat_test_rejects_bad_bodies_and_unknown_rows_without_calling_openrouter() {
    stub::ensure();
    let token = admin(ACME).await;
    let draft = create(ACME, &token, &unique("arc-ctv"), "Vera", TEMPLATE)
        .await
        .id();
    let n = stub::count(Which::OpenRouter);
    let cases = [
        (json!({ "session": {}, "message": "" }), "/message"),
        (
            json!({ "session": {}, "message": "x".repeat(8001) }),
            "/message",
        ),
        (json!({ "message": "hola" }), ""),
        (json!({ "session": "web", "message": "hola" }), ""),
        (
            json!({ "session": { "displayName": 7 }, "message": "hola" }),
            "/session/displayName",
        ),
    ];
    for (body, pointer) in cases {
        let res = run(&token, &draft, "chat-test", body).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        if !pointer.is_empty() {
            assert!(
                res.pointers().contains(&pointer.to_string()),
                "{pointer}: {}",
                res.body
            );
        }
    }
    let valid = json!({ "session": {}, "message": "hola" });
    run(
        &token,
        &Uuid::now_v7().to_string(),
        "chat-test",
        valid.clone(),
    )
    .await
    .assert_problem(404, "NOT_FOUND");
    run(&token, "nope", "chat-test", valid)
        .await
        .assert_problem(404, "NOT_FOUND");
    assert_eq!(stub::count(Which::OpenRouter), n, "no provider call");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, CONTRACT_USERNAME/PASSWORD"]
async fn an_openrouter_failure_is_502_without_the_upstream_body() {
    stub::ensure();
    let token = admin(ACME).await;
    let draft = create(ACME, &token, &unique("arc-ct5"), "Vera", TEMPLATE)
        .await
        .id();
    let res = run(
        &token,
        &draft,
        "chat-test",
        json!({ "session": {}, "message": "UPSTREAM500" }),
    )
    .await;
    res.assert_problem(502, "UPSTREAM_ERROR");
    assert!(
        !res.body.to_string().contains(stub::SECRET_UPSTREAM_BODY),
        "{}",
        res.body
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CHAT_STUB_ADDR, CONTRACT_USERNAME/PASSWORD"]
async fn chat_test_real_runs_the_message_through_n8n_with_the_published_prompt() {
    stub::ensure();
    let token = admin(ACME).await;
    let bot = unique("arc-real");
    let first = create(ACME, &token, &bot, "Uno", &format!("PUBLICADA {TEMPLATE}"))
        .await
        .id();

    // No published config for the bot: 404 and n8n is not called.
    let n = stub::count(Which::N8n);
    let body =
        json!({ "session": { "displayName": "Ana", "channel": "Web" }, "message": "hola mundo" });
    run(&token, &first, "chat-test-real", body.clone())
        .await
        .assert_problem(404, "CONFIG_NOT_PUBLISHED");
    assert_eq!(stub::count(Which::N8n), n);

    call(
        Method::POST,
        ACME,
        &format!("{BASE}/{first}/publish"),
        Some(&token),
        None,
    )
    .await
    .assert_status(200);
    let draft = create(ACME, &token, &bot, "Dos", &format!("BORRADOR {TEMPLATE}"))
        .await
        .id();

    let res = run(&token, &draft, "chat-test-real", body.clone()).await;
    res.assert_status(200);
    let calls = stub::since(Which::N8n, n);
    assert_eq!(calls.len(), 1, "one bot call");
    let sent = &calls[0];
    let session_id = res.body["sessionId"].as_str().unwrap();
    assert!(
        session_id.starts_with(&format!("arc-test-{draft}-")),
        "{session_id}"
    );
    assert_eq!(sent["sessionId"], session_id);
    assert_eq!(
        (sent["chatInput"].as_str(), sent["userMsg"].as_str()),
        (Some("hola mundo"), Some("hola mundo"))
    );
    assert_eq!(
        (
            sent["channel"].as_str(),
            sent["tenant"].as_str(),
            sent["displayName"].as_str()
        ),
        (Some("Web"), Some("acme"), Some("Ana"))
    );
    assert!(
        sent["entorno"].is_string() && sent["waId"] == session_id,
        "{sent}"
    );

    assert_eq!(res.body["responseText"], "echo: hola mundo");
    assert_eq!(res.body["usedConfig"], "published");
    assert!(res.body["model"].is_null());
    let prompt = res.body["renderedSystemPrompt"].as_str().unwrap();
    assert!(
        prompt.starts_with("PUBLICADA Sos Uno, asesora de ventas. Atendés a Ana en Web."),
        "the PUBLISHED prompt, not the draft's: {prompt}"
    );
    assert!(!prompt.contains("BORRADOR"));
    let roles: Vec<_> = res.body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["role"].as_str().unwrap())
        .collect();
    assert_eq!(roles, ["system", "user", "assistant"]);
    assert_eq!(res.body["messages"][2]["content"], "echo: hola mundo");

    // Every test turn has its own session; a model in the body is echoed back (n8n owns the model).
    let again = run(
        &token,
        &draft,
        "chat-test-real",
        json!({ "session": {}, "message": "otra", "model": "x/custom" }),
    )
    .await;
    again.assert_status(200);
    assert_ne!(again.body["sessionId"], res.body["sessionId"]);
    assert_eq!(again.body["model"], "x/custom");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CHAT_STUB_ADDR, CONTRACT_USERNAME/PASSWORD"]
async fn chat_test_real_n8n_failures_are_502_without_the_upstream_body_and_validation_comes_first()
{
    stub::ensure();
    let token = admin(ACME).await;
    let bot = unique("arc-real5");
    let live = publish_new(ACME, &token, &bot, "Vera", TEMPLATE).await;
    let down = run(
        &token,
        &live,
        "chat-test-real",
        json!({ "session": {}, "message": "FAIL500" }),
    )
    .await;
    down.assert_problem(502, "UPSTREAM_ERROR");
    assert!(!down.body.to_string().contains(stub::SECRET_UPSTREAM_BODY));
    run(
        &token,
        &live,
        "chat-test-real",
        json!({ "session": {}, "message": "SILENT" }),
    )
    .await
    .assert_problem(502, "UPSTREAM_MALFORMED");
    let n = stub::count(Which::N8n);
    run(
        &token,
        &live,
        "chat-test-real",
        json!({ "session": {}, "message": "" }),
    )
    .await
    .assert_problem(400, "VALIDATION_ERROR");
    run(
        &token,
        &Uuid::now_v7().to_string(),
        "chat-test-real",
        json!({ "session": {}, "message": "hola" }),
    )
    .await
    .assert_problem(404, "NOT_FOUND");
    assert_eq!(
        stub::count(Which::N8n),
        n,
        "no bot call for a rejected request"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, CHAT_STUB_ADDR"]
async fn both_tests_count_as_a_spend_of_sellium_and_a_refused_one_does_not() {
    stub::ensure();
    let token = admin(ACME).await;
    let bot = unique("arc-spend");
    let id = publish_new(ACME, &token, &bot, "Publicada", "P {{assistant.name}}.").await;
    let pool = sql().await;
    let mark = ai_ledger::mark(&pool).await;
    let message = json!({ "message": "hola", "session": {} });
    run(&token, &id, "chat-test", json!({}))
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    assert!(
        ai_ledger::since(&pool, "acme", "assistant_test", mark)
            .await
            .is_empty()
    );

    run(&token, &id, "chat-test", message.clone())
        .await
        .assert_status(200);
    run(&token, &id, "chat-test-real", message)
        .await
        .assert_status(200);
    let spent = ai_ledger::since(&pool, "acme", "assistant_test", mark).await;
    assert_eq!(spent.len(), 2, "{spent:?}");
    for (app, user, _, _, _, cost, known) in &spent {
        assert_eq!(app.as_deref(), Some("sellium"));
        assert!(user.is_some());
        // Neither stand-in reports a cost: the use counts and nobody is told it was free.
        assert_eq!((*cost, *known), (0, false));
    }
    assert_eq!(spent[1].2, "unknown", "the flow did not say its model");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR, CHAT_STUB_ADDR"]
async fn selliums_own_cap_stops_both_tests_and_the_general_one_does_not() {
    stub::ensure();
    let token = admin(ACME).await;
    let bot = unique("arc-cap");
    let id = publish_new(ACME, &token, &bot, "Publicada", "P {{assistant.name}}.").await;
    let pool = sql().await;
    let message = json!({ "message": "hola", "session": {} });
    ai_caps::general_cap(&pool, "acme", 0, "pause").await;
    for action in ["chat-test", "chat-test-real"] {
        run(&token, &id, action, message.clone())
            .await
            .assert_status(200);
    }

    ai_caps::app_cap(&pool, "acme", "sellium", 0, "pause").await;
    let mark = ai_ledger::mark(&pool).await;
    let (openrouter, n8n) = (stub::count(Which::OpenRouter), stub::count(Which::N8n));
    for action in ["chat-test", "chat-test-real"] {
        run(&token, &id, action, message.clone())
            .await
            .assert_problem(429, "AI_APP_CAP_REACHED");
    }
    assert_eq!(
        (stub::count(Which::OpenRouter), stub::count(Which::N8n)),
        (openrouter, n8n)
    );
    assert!(
        ai_ledger::since(&pool, "acme", "assistant_test", mark)
            .await
            .is_empty()
    );
    ai_caps::forget(&pool, "acme").await;
}
