//! Behavior of the summarize route: guards, 404s, the prompt the provider receives, the answer,
//! nothing stored, and the provider failures.

use super::*;

async fn set_licence(tenant: &str, licensed: bool) {
    let pool = sql().await;
    let id = tenant_id(&pool, tenant).await;
    let sql = if licensed {
        "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'sellium-chat') ON CONFLICT DO NOTHING"
    } else {
        // The console (summary included) accepts sellium-chat OR arconte: closing it drops both.
        "DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key IN ('sellium-chat', 'arconte')"
    };
    sqlx::query(sql).bind(id).execute(&pool).await.unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_conversation_is_summarized_from_its_visible_messages_in_order() {
    stub::ensure();
    let admin_token = admin(ACME).await;
    let id = seed_conversation(ACME).await;
    let t = base("T");
    let first = format!("Hola, quiero dos cajas {t}");
    let ask = format!("¿Para qué día {t}?");
    let reply = format!("Te las llevo el martes {t}");
    let note = format!("NOTA-INTERNA {t}");
    let gone = format!("BORRADO {t}");
    let mut deleted = msg(&gone, "channel", Some("Ana"));
    deleted.deleted = true;
    seed_messages(
        ACME,
        id,
        &[
            msg(&first, "channel", Some("Ana")),
            msg(&note, "system", None),
            msg(&first, "channel", Some("Ana")), // adjacent repeat of the same text: collapsed (TS)
            msg(&ask, "bot", None),
            deleted,
            msg(&reply, "human", Some("Operador")),
            msg("Perfecto", "channel", None),
        ],
    )
    .await;
    let before = stored_rows(id).await;
    let calls_before = stub::count();
    let pool = sql().await;
    let mark = ai_ledger::mark(&pool).await;

    let res = summarize(ACME, &id.to_string(), &admin_token).await;
    res.assert_status(200);
    assert_eq!(
        res.body,
        json!({
            "summary": "RESUMEN-STUB",
            "model": "stub/model-echo",
            "usage": { "promptTokens": 11, "completionTokens": 7 },
        })
    );

    let calls = stub::since(calls_before);
    assert_eq!(calls.len(), 1, "one provider call");
    let call = &calls[0];
    assert_eq!(
        call.authorization,
        "Bearer openrouter-key-for-rust-tests-0123"
    );
    assert_eq!(
        call.body["model"], "stub/summary-model",
        "the configured model"
    );
    assert_eq!(call.body["temperature"], 0.2);
    assert_eq!(call.body["max_tokens"], 400);
    assert_eq!(call.body["messages"].as_array().unwrap().len(), 2);
    assert_eq!(call.body["messages"][0]["role"], "system");
    assert_eq!(call.body["messages"][1]["role"], "user");
    assert!(call.system().starts_with(
        "Sos un asistente que resume conversaciones de chat entre un visitante y un agente de ventas.\nEl resumen debe:"
    ));
    assert!(call.system().ends_with("Máximo 600 caracteres."));
    assert_eq!(
        call.user(),
        format!("Ana: {first}\nAgente: {ask}\nAgente: {reply}\nVisitante: Perfecto"),
        "oldest first, inbound by display name, replies as Agente, no system line, no deleted row"
    );

    // Not persisted: the conversation has the same rows afterwards.
    assert_eq!(stored_rows(id).await, before);

    // The spend is: one row of Sellium, by the person who asked.
    let spent = ai_ledger::since(&pool, "acme", "chat_summary", mark).await;
    assert_eq!(spent.len(), 1, "{spent:?}");
    let (app, user, model, tokens_in, tokens_out, cost, known) = spent[0].clone();
    assert_eq!(app.as_deref(), Some("sellium"));
    assert!(user.is_some());
    assert_eq!(model, "stub/model-echo");
    assert_eq!((tokens_in, tokens_out, cost, known), (11, 7, 321, true));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn only_the_first_100_messages_reach_the_prompt() {
    stub::ensure();
    let admin_token = admin(ACME).await;
    let id = seed_conversation(ACME).await;
    let t = base("B");
    let texts: Vec<String> = (0..105).map(|i| format!("m{i:03} {t}")).collect();
    let messages: Vec<Msg> = texts
        .iter()
        .map(|x| msg(x, "channel", Some("Ana")))
        .collect();
    seed_messages(ACME, id, &messages).await;
    let calls_before = stub::count();

    summarize(ACME, &id.to_string(), &admin_token)
        .await
        .assert_status(200);

    let calls = stub::since(calls_before);
    assert_eq!(calls.len(), 1);
    let lines: Vec<&str> = calls[0].user().lines().collect();
    assert_eq!(lines.len(), 100);
    assert_eq!(lines[0], format!("Ana: m000 {t}"));
    assert_eq!(lines[99], format!("Ana: m099 {t}"));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_conversation_without_visible_messages_is_still_summarized_with_the_placeholder_prompt() {
    stub::ensure();
    let admin_token = admin(ACME).await;
    let empty = seed_conversation(ACME).await;
    let only_system = seed_conversation(ACME).await;
    seed_messages(
        ACME,
        only_system,
        &[msg("NOTA-INTERNA solo", "system", None)],
    )
    .await;

    for id in [empty, only_system] {
        let calls_before = stub::count();
        let res = summarize(ACME, &id.to_string(), &admin_token).await;
        res.assert_status(200);
        assert_eq!(res.body["summary"], "RESUMEN-STUB");
        let calls = stub::since(calls_before);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].user(), "(sin mensajes)");
        assert!(calls[0].system().contains("Si NO hay mensajes"));
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn unknown_malformed_and_foreign_ids_are_404_and_never_reach_the_provider() {
    stub::ensure();
    let acme = admin(ACME).await;
    let globex = admin(GLOBEX).await;
    let acme_conversation = seed_conversation(ACME).await;
    let globex_conversation = seed_conversation(GLOBEX).await;
    let calls_before = stub::count();

    let cases = [
        (ACME, Uuid::now_v7().to_string(), &acme),
        (ACME, "not-a-uuid".to_string(), &acme),
        (ACME, "123".to_string(), &acme),
        (ACME, globex_conversation.to_string(), &acme),
        (GLOBEX, acme_conversation.to_string(), &globex),
    ];
    for (host, id, token) in cases {
        let res = summarize(host, &id, token).await;
        res.assert_problem(404, "CONVERSATION_NOT_FOUND");
    }
    assert_eq!(stub::count(), calls_before, "the provider was not called");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn authentication_then_the_read_and_the_summarize_tools_are_required() {
    stub::ensure();
    let id = seed_conversation(ACME).await.to_string();
    let no_tools = user_with(ACME, &[]).await;
    let send_only = user_with(ACME, &[SEND]).await;
    let reader = user_with(ACME, &[READ]).await;
    let summarize_only = user_with(ACME, &[SUMMARIZE]).await;
    let both = user_with(ACME, &[READ, SUMMARIZE]).await;
    let calls_before = stub::count();

    let path = format!("/api/chat/conversations/{id}/summarize");
    call(Method::POST, ACME, &path, None, None)
        .await
        .assert_problem(401, "UNAUTHORIZED");
    call(Method::POST, ACME, &path, Some("not.a.token"), None)
        .await
        .assert_problem(401, "UNAUTHORIZED");
    for token in [&no_tools, &send_only, &summarize_only] {
        summarize(ACME, &id, token)
            .await
            .assert_problem(403, "FORBIDDEN");
    }
    // Reading is not enough: a summary is paid (sellium-records S20).
    let refused = summarize(ACME, &id, &reader).await;
    refused.assert_problem(403, "FORBIDDEN");
    assert_eq!(
        refused.body["detail"],
        format!("missing capability {SUMMARIZE}")
    );
    assert_eq!(
        stub::count(),
        calls_before,
        "a refused call never reaches the provider"
    );

    summarize(ACME, &id, &both).await.assert_status(200);
    assert_eq!(stub::count(), calls_before + 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_unlicensed_tenant_gets_403_module_not_licensed_before_the_capability_check() {
    // Restores the licence(s) even if an assertion below fails or panics.
    let _licence_0 = licence_guard::LicenceGuard::new("globex", "sellium-chat");
    let _licence_1 = licence_guard::LicenceGuard::new("globex", "arconte");
    stub::ensure();
    set_licence("globex", true).await;
    let admin_token = admin(GLOBEX).await; // holds the read tool from the seed
    let no_tools = user_with(GLOBEX, &[]).await;
    let id = seed_conversation(GLOBEX).await.to_string();
    let calls_before = stub::count();

    summarize(GLOBEX, &id, &admin_token)
        .await
        .assert_status(200);
    assert_eq!(
        stub::count(),
        calls_before + 1,
        "licensed: the provider is called"
    );

    set_licence("globex", false).await;
    for token in [&admin_token, &no_tools] {
        let res = summarize(GLOBEX, &id, token).await;
        res.assert_problem(403, "MODULE_NOT_LICENSED");
        assert_eq!(
            res.body["detail"],
            "El módulo 'sellium-chat' no está habilitado para esta empresa"
        );
    }
    set_licence("globex", true).await;
    assert_eq!(
        stub::count(),
        calls_before + 1,
        "unlicensed: no provider call"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn provider_failures_map_to_502_and_504_without_upstream_text() {
    stub::ensure();
    let admin_token = admin(ACME).await;
    let rows_of = |text: &str| {
        let text = text.to_string();
        async move {
            let id = seed_conversation(ACME).await;
            seed_messages(ACME, id, &[msg(&text, "channel", Some("Ana"))]).await;
            id
        }
    };

    let id = rows_of("UPSTREAM500 falla").await;
    let res = summarize(ACME, &id.to_string(), &admin_token).await;
    res.assert_problem(502, "UPSTREAM_ERROR");
    assert!(
        !res.body.to_string().contains(stub::SECRET_UPSTREAM_BODY),
        "{}",
        res.body
    );

    let id = rows_of("MALFORMED respuesta").await;
    summarize(ACME, &id.to_string(), &admin_token)
        .await
        .assert_problem(502, "UPSTREAM_MALFORMED");

    // The server's provider timeout is 2 s (run-rust.sh); the stub answers after 3.5 s.
    let id = rows_of("SLOW respuesta").await;
    summarize(ACME, &id.to_string(), &admin_token)
        .await
        .assert_problem(504, "UPSTREAM_TIMEOUT");
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL (a server without OpenRouter configuration) and TENANCY_ADMIN_DATABASE_URL"]
async fn without_openrouter_configured_the_answer_is_503_after_the_conversation_check() {
    let limits = env("LIMITS_BASE_URL");
    // Its own client address: the limits server rate-limits logins per IP.
    let xff = format!("10.65.{}.{}", rand_octet(), rand_octet());
    let token = login_at(&limits, ACME, &env("CONTRACT_USERNAME"), Some(&xff)).await;
    let id = seed_conversation(ACME).await;
    let at = |id: String| {
        let (limits, token, xff) = (limits.clone(), token.clone(), xff.clone());
        async move {
            let path = format!("/api/chat/conversations/{id}/summarize");
            call_at(
                &limits,
                Method::POST,
                ACME,
                &path,
                Some(&token),
                None,
                Some(&xff),
            )
            .await
        }
    };

    at(id.to_string())
        .await
        .assert_problem(503, "UPSTREAM_NOT_CONFIGURED");
    // The conversation is looked up first: a stranger's id is still a 404.
    at(Uuid::now_v7().to_string())
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");
}

fn rand_octet() -> u8 {
    Uuid::now_v7().as_bytes()[15]
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_summary_uses_the_tenants_own_openrouter_credential_and_falls_back_to_the_platforms() {
    use external_credential::{PLATFORM_KEY, clear, store_openrouter};
    stub::ensure();
    let pool = sql().await;
    let (acme, globex) = (tenant_id(&pool, ACME).await, tenant_id(&pool, GLOBEX).await);
    set_licence("globex", true).await;
    clear(&pool, acme).await;
    clear(&pool, globex).await;
    let acme_token = admin(ACME).await;
    let globex_token = admin(GLOBEX).await;
    let acme_conversation = seed_conversation(ACME).await.to_string();
    let globex_conversation = seed_conversation(GLOBEX).await.to_string();
    let bearer_of = |host: &'static str, id: String, token: String| async move {
        let before = stub::count();
        summarize(host, &id, &token).await.assert_status(200);
        let calls = stub::since(before);
        assert_eq!(calls.len(), 1);
        calls[0].authorization.clone()
    };

    // No credential of its own: the platform's key.
    assert_eq!(
        bearer_of(ACME, acme_conversation.clone(), acme_token.clone()).await,
        format!("Bearer {PLATFORM_KEY}")
    );

    // Acme's own key is used for acme and only for acme.
    let own = "sk-or-v1-acme-own-credential-0001";
    store_openrouter(&pool, acme, own).await;
    assert_eq!(
        bearer_of(ACME, acme_conversation.clone(), acme_token.clone()).await,
        format!("Bearer {own}")
    );
    assert_eq!(
        bearer_of(GLOBEX, globex_conversation.clone(), globex_token.clone()).await,
        format!("Bearer {PLATFORM_KEY}"),
        "another tenant keeps the platform's key"
    );

    // Removing it goes back to the platform's.
    clear(&pool, acme).await;
    assert_eq!(
        bearer_of(ACME, acme_conversation, acme_token).await,
        format!("Bearer {PLATFORM_KEY}")
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_summary_with_an_unreadable_own_credential_is_503_and_never_uses_the_platforms_key() {
    use external_credential::{clear, corrupt, store_openrouter};
    stub::ensure();
    let pool = sql().await;
    let acme = tenant_id(&pool, ACME).await;
    clear(&pool, acme).await;
    let token = admin(ACME).await;
    let conversation = seed_conversation(ACME).await.to_string();
    store_openrouter(&pool, acme, "sk-or-v1-acme-own-credential-0004").await;
    corrupt(&pool, acme).await;
    let before = stub::count();
    summarize(ACME, &conversation, &token)
        .await
        .assert_problem(503, "CREDENTIAL_UNREADABLE");
    assert_eq!(stub::count(), before, "OpenRouter saw no call");
    clear(&pool, acme).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn selliums_own_cap_stops_the_summary_and_the_general_one_does_not() {
    stub::ensure();
    let admin_token = admin(ACME).await;
    let id = seed_conversation(ACME).await;
    seed_messages(ACME, id, &[msg("hola", "channel", Some("Ana"))]).await;
    let pool = sql().await;
    ai_caps::general_cap(&pool, "acme", 0, "pause").await;
    ai_caps::app_cap(&pool, "acme", "sellium", 0, "warn").await;
    summarize(ACME, &id.to_string(), &admin_token)
        .await
        .assert_status(200);

    ai_caps::app_cap(&pool, "acme", "sellium", 0, "pause").await;
    let (calls, mark) = (stub::count(), ai_ledger::mark(&pool).await);
    summarize(ACME, &id.to_string(), &admin_token)
        .await
        .assert_problem(429, "AI_APP_CAP_REACHED");
    assert_eq!(stub::count(), calls, "no provider call");
    assert!(
        ai_ledger::since(&pool, "acme", "chat_summary", mark)
            .await
            .is_empty()
    );
    ai_caps::forget(&pool, "acme").await;
}
