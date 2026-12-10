//! Access: the `assistant-runtime` licence is checked first (403 `MODULE_NOT_LICENSED`, before
//! the capability, the body and the data), then `setup:manage` (403 `FORBIDDEN`); no token is 401.

use super::*;

/// Every management route as (method, path, body); the id is a random one (a licence or capability
/// refusal must come before the 404).
fn management_routes() -> Vec<(Method, String, Option<Value>)> {
    let id = Uuid::now_v7();
    let chat = Some(json!({ "session": {}, "message": "hola" }));
    vec![
        (Method::GET, format!("{BASE}?botId=x"), None),
        (
            Method::POST,
            BASE.to_string(),
            Some(json!({ "botId": "x", "assistantConfig": config("Vera") })),
        ),
        (
            Method::POST,
            format!("{BASE}/published/personality?botId=x"),
            Some(json!({ "assistantConfig": config("Vera") })),
        ),
        (Method::GET, format!("{BASE}/{id}"), None),
        (
            Method::PATCH,
            format!("{BASE}/{id}"),
            Some(json!({ "templateMarkdown": "x" })),
        ),
        (Method::POST, format!("{BASE}/{id}/preview"), None),
        (Method::POST, format!("{BASE}/{id}/chat-test"), chat.clone()),
        (Method::POST, format!("{BASE}/{id}/chat-test-real"), chat),
        (Method::POST, format!("{BASE}/{id}/publish"), None),
        (Method::POST, format!("{BASE}/{id}/archive"), None),
        (Method::POST, format!("{BASE}/{id}/duplicate"), None),
    ]
}

async fn licence(host: &str, on: bool) {
    let pool = sql().await;
    let tenant = tenant_id(&pool, host).await;
    let sql = if on {
        "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'assistant-runtime') ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'assistant-runtime'"
    };
    sqlx::query(sql).bind(tenant).execute(&pool).await.unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME/PASSWORD"]
async fn without_the_licence_every_route_is_403_module_not_licensed_before_anything_else() {
    // Restores the licence(s) even if an assertion below fails or panics.
    let _licence_0 = licence_guard::LicenceGuard::new("globex", "assistant-runtime");
    licence(GLOBEX, true).await; // heals a run that died with the licence removed
    let token = admin(GLOBEX).await;
    let plain = plain_user(GLOBEX).await;
    let bot = unique("arc-lic");
    let published_before = created_and_published(&token, &bot).await;
    licence(GLOBEX, false).await;

    let mut seen = Vec::new();
    for (method, path, body) in management_routes() {
        for who in [&token, &plain] {
            let res = call(method.clone(), GLOBEX, &path, Some(who), body.clone()).await;
            seen.push((
                format!("{method} {path}"),
                res.status.as_u16(),
                res.body["code"].clone(),
            ));
        }
        let anonymous = call(method.clone(), GLOBEX, &path, None, body.clone()).await;
        seen.push((
            format!("anonymous {method} {path}"),
            anonymous.status.as_u16(),
            anonymous.body["code"].clone(),
        ));
    }
    // n8n: the gate comes first (401 without credentials), then the licence.
    let no_gate = send(
        Method::GET,
        GLOBEX,
        &format!("{BASE}/{bot}/published"),
        &[],
        None,
    )
    .await;
    let gated = read_published(GLOBEX, &bot).await;
    licence(GLOBEX, true).await;

    for (what, status, code) in &seen {
        if what.starts_with("anonymous") {
            assert_eq!((*status, code), (401, &json!("UNAUTHORIZED")), "{what}");
        } else {
            assert_eq!(
                (*status, code),
                (403, &json!("MODULE_NOT_LICENSED")),
                "{what}"
            );
        }
    }
    no_gate.assert_problem(401, "PROVIDER_UNAUTHORIZED");
    gated.assert_problem(403, "MODULE_NOT_LICENSED");
    // With the licence back the same data is served: nothing was changed meanwhile.
    assert_eq!(
        read_published(GLOBEX, &bot).await.body["version"],
        published_before
    );
}

async fn created_and_published(token: &str, bot: &str) -> Value {
    publish_new(GLOBEX, token, bot, "Vera", "Sos {{assistant.name}}.").await;
    read_published(GLOBEX, bot).await.body["version"].clone()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME/PASSWORD"]
async fn without_setup_manage_every_management_route_is_403_forbidden_and_changes_nothing() {
    licence(GLOBEX, true).await;
    let admin_token = admin(ACME).await;
    let plain = plain_user(ACME).await;
    let bot = unique("arc-cap");
    let live = publish_new(ACME, &admin_token, &bot, "Vera", "Sos {{assistant.name}}.").await;
    let draft = create(ACME, &admin_token, &bot, "Dos", "Sos {{assistant.name}}.")
        .await
        .id();
    let before = (
        audit_count(ACME).await,
        call(
            Method::GET,
            ACME,
            &format!("{BASE}?botId={bot}"),
            Some(&admin_token),
            None,
        )
        .await
        .body,
    );

    let mut routes = management_routes();
    // The same routes against rows that exist: a refusal must not depend on the row.
    routes.extend([
        (
            Method::PATCH,
            format!("{BASE}/{draft}"),
            Some(json!({ "templateMarkdown": "x" })),
        ),
        (Method::POST, format!("{BASE}/{draft}/publish"), None),
        (Method::POST, format!("{BASE}/{live}/archive"), None),
        (Method::POST, format!("{BASE}/{live}/duplicate"), None),
        (
            Method::POST,
            format!("{BASE}/{live}/chat-test"),
            Some(json!({ "session": {}, "message": "hola" })),
        ),
    ]);
    let calls_before = (
        stub::count(stub::Which::OpenRouter),
        stub::count(stub::Which::N8n),
    );
    for (method, path, body) in routes {
        let res = call(method.clone(), ACME, &path, Some(&plain), body).await;
        assert_eq!(res.status.as_u16(), 403, "{method} {path}: {}", res.body);
        assert_eq!(res.body["code"], "FORBIDDEN", "{method} {path}");
    }
    let after = (
        audit_count(ACME).await,
        call(
            Method::GET,
            ACME,
            &format!("{BASE}?botId={bot}"),
            Some(&admin_token),
            None,
        )
        .await
        .body,
    );
    assert_eq!(after, before, "no row and no audit row changed");
    assert_eq!(
        (
            stub::count(stub::Which::OpenRouter),
            stub::count(stub::Which::N8n)
        ),
        calls_before,
        "no provider call"
    );
}
