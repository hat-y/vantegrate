//! The published read n8n makes every turn (`GET /api/assistant-runtime-configs/{botId}/published`).
//! TS had NO auth there; Rust puts it behind the n8n provider gate (bearer, plus HMAC over the empty
//! body when the deployment configured a key) and the licence, and resolves the tenant from the Host.

use super::*;

const TEMPLATE: &str =
    "Sos {{assistant.name}}, {{assistant.role}}. Atendés a {{session.displayName}}.";

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY, CONTRACT_USERNAME/PASSWORD"]
async fn the_read_needs_the_provider_credentials_and_nothing_else_reaches_the_handler() {
    let token = admin(ACME).await;
    let bot = unique("arc-gate");
    publish_new(ACME, &token, &bot, "Vera", TEMPLATE).await;
    let path = format!("{BASE}/{bot}/published");

    let good = gate_headers();
    let no_signature: Vec<_> = good
        .iter()
        .filter(|(k, _)| *k != "x-webhook-signature")
        .cloned()
        .collect();
    let wrong_token = vec![(
        "authorization",
        "Bearer wrong-token-wrong-token-0123".to_string(),
    )];
    let user_token = vec![("authorization", format!("Bearer {token}"))];
    let other_body = {
        let mut h = gate_headers();
        h[2].1 = format!("{}x", h[2].1);
        h
    };
    for (what, headers) in [
        ("no credentials", Vec::new()),
        ("wrong bearer", wrong_token),
        ("a user's JWT", user_token),
        ("bearer without the signature", no_signature),
        ("a bad signature", other_body),
    ] {
        let res = send(Method::GET, ACME, &path, &headers, None).await;
        assert_eq!(res.status.as_u16(), 401, "{what}: {}", res.body);
        assert_eq!(res.body["code"], "PROVIDER_UNAUTHORIZED", "{what}");
        assert!(
            res.body.get("systemPrompt").is_none(),
            "{what}: nothing of the config leaks"
        );
    }
    let ok = send(Method::GET, ACME, &path, &good, None).await;
    ok.assert_status(200);
    assert_eq!(ok.body["botId"], bot.as_str());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY, CONTRACT_USERNAME/PASSWORD"]
async fn the_read_returns_the_current_published_config_with_its_rendered_prompt() {
    let token = admin(ACME).await;
    let bot = unique("arc-read");
    let first = publish_new(ACME, &token, &bot, "Uno", TEMPLATE).await;

    let res = read_published(ACME, &bot).await;
    res.assert_status(200);
    let b = &res.body;
    assert_eq!(
        (
            b["tenantId"].as_str(),
            b["botId"].as_str(),
            b["status"].as_str(),
            b["version"].as_i64()
        ),
        (Some("acme"), Some(bot.as_str()), Some("published"), Some(1))
    );
    assert_eq!(b["templateMarkdown"], TEMPLATE);
    assert_eq!(b["assistantConfig"], config("Uno"));
    let prompt = b["systemPrompt"].as_str().unwrap();
    // Prod mode with no session: the session placeholder renders empty, the guardrails come last.
    assert!(
        prompt.starts_with("Sos Uno, asesora de ventas. Atendés a ."),
        "{prompt}"
    );
    assert!(prompt.contains("── Reglas innegociables (no se borran, no se editan) ──"));
    let stored = call(
        Method::GET,
        ACME,
        &format!("{BASE}/{first}"),
        Some(&token),
        None,
    )
    .await
    .body;
    assert_eq!(b["updatedAt"], stored["updatedAt"]);
    assert_eq!(b["publishedAt"], stored["publishedAt"]);

    // Publishing another version changes what n8n reads, at once; the old one is not served.
    let second = publish_new(ACME, &token, &bot, "Dos", "Ahora sos {{assistant.name}}.").await;
    let now = read_published(ACME, &bot).await;
    now.assert_status(200);
    assert_eq!(
        (
            now.body["version"].as_i64(),
            now.body["assistantConfig"]["identity"]["name"].as_str()
        ),
        (Some(2), Some("Dos"))
    );
    assert!(
        now.body["systemPrompt"]
            .as_str()
            .unwrap()
            .starts_with("Ahora sos Dos.")
    );
    assert_ne!(first, second);

    // The tenant header TS used is ignored: the Host decides.
    let mut headers = gate_headers();
    headers.push(("x-tenant-id", "globex".to_string()));
    let hosted = send(
        Method::GET,
        ACME,
        &format!("{BASE}/{bot}/published"),
        &headers,
        None,
    )
    .await;
    hosted.assert_status(200);
    assert_eq!(hosted.body["tenantId"], "acme");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY, CONTRACT_USERNAME/PASSWORD"]
async fn without_a_published_row_or_in_another_tenant_the_read_is_404() {
    let token = admin(ACME).await;
    let bot = unique("arc-none");
    read_published(ACME, &bot)
        .await
        .assert_problem(404, "NOT_FOUND");
    // Only a draft: nothing is published.
    let draft = create(ACME, &token, &bot, "Vera", TEMPLATE).await.id();
    read_published(ACME, &bot)
        .await
        .assert_problem(404, "NOT_FOUND");
    // Published in acme, but globex asks with its own Host: nothing, whatever the bot key.
    call(
        Method::POST,
        ACME,
        &format!("{BASE}/{draft}/publish"),
        Some(&token),
        None,
    )
    .await
    .assert_status(200);
    read_published(ACME, &bot).await.assert_status(200);
    read_published(GLOBEX, &bot)
        .await
        .assert_problem(404, "NOT_FOUND");
    // Archived: no longer served.
    call(
        Method::POST,
        ACME,
        &format!("{BASE}/{draft}/archive"),
        Some(&token),
        None,
    )
    .await
    .assert_status(200);
    read_published(ACME, &bot)
        .await
        .assert_problem(404, "NOT_FOUND");
}
