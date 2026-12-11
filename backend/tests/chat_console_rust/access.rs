//! Who may call what: authentication (401), licence first (403 MODULE_NOT_LICENSED, T35), then
//! the console tool of each route (403 FORBIDDEN, S29).

use super::*;

async fn set_licence(tenant: &str, licensed: bool) {
    set_module(tenant, "sellium-chat", licensed).await;
}

/// The console accepts sellium-chat OR arconte (D-console licence): both must go for a 403.
async fn set_module(tenant: &str, module: &str, licensed: bool) {
    let pool = sql().await;
    let id: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = $1")
        .bind(tenant)
        .fetch_one(&pool)
        .await
        .unwrap();
    let sql = if licensed {
        "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, $2) ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = $2"
    };
    sqlx::query(sql)
        .bind(id)
        .bind(module)
        .execute(&pool)
        .await
        .unwrap();
}

/// Every route with the tool it needs; bodies are valid enough to pass validation, so a refusal
/// can only come from the guards.
fn routes(id: Uuid) -> Vec<(Method, String, Option<Value>, &'static str)> {
    let now = "2030-01-01T00:00:00Z";
    vec![
        (Method::GET, format!("{API}/conversations"), None, READ),
        (Method::GET, format!("{API}/views/counts"), None, READ),
        (Method::GET, format!("{API}/folders"), None, READ),
        (Method::GET, path(id, "messages"), None, READ),
        (
            Method::POST,
            path(id, "read"),
            Some(json!({ "upTo": now })),
            READ,
        ),
        (
            Method::POST,
            path(id, "messages"),
            Some(json!({ "text": "hola" })),
            SEND,
        ),
        (
            Method::PATCH,
            path(id, "display-name"),
            Some(json!({ "displayName": "Ana" })),
            SEND,
        ),
        (
            Method::POST,
            path(id, "rating"),
            Some(json!({ "rating": 4 })),
            SEND,
        ),
        (
            Method::PATCH,
            path(id, "folder"),
            Some(json!({ "folderId": null })),
            SEND,
        ),
        (
            Method::POST,
            path(id, "assign"),
            Some(json!({ "userId": null })),
            TRANSFER,
        ),
        (
            Method::PUT,
            path(id, "human-in-the-loop"),
            Some(json!({ "isHumanInTheLoop": true })),
            TAKE,
        ),
        (
            Method::PUT,
            path(id, "human-in-the-loop"),
            Some(json!({ "isHumanInTheLoop": false })),
            RETURN,
        ),
        // Appended last: the tests above index into this list.
        (Method::GET, format!("{API}/conversations/{id}"), None, READ),
        (Method::GET, format!("{API}/operators"), None, READ),
        (Method::POST, path(id, "close"), None, CLOSE),
        (Method::POST, path(id, "reopen"), None, CLOSE),
        (Method::POST, path(id, "discard"), None, DISMISS),
        (Method::GET, path(id, "customer"), None, READ),
        (Method::GET, path(id, "block"), None, READ),
        (Method::POST, path(id, "block"), Some(json!({})), SEND),
        (Method::POST, path(id, "unblock"), Some(json!({})), SEND),
        (Method::GET, format!("{API}/blocked"), None, READ),
        (
            Method::POST,
            format!("{API}/blocked/{id}/unblock"),
            Some(json!({})),
            SEND,
        ),
    ]
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_route_needs_a_session() {
    let id = seed_conversation(ACME, &Spec::new(&tag("auth"))).await;
    for (method, p, body, _) in routes(id) {
        call(method.clone(), ACME, &p, None, body.clone())
            .await
            .assert_problem(401, "UNAUTHORIZED");
        let bad = call(method, ACME, &p, Some("not.a.token"), body).await;
        bad.assert_problem(401, "UNAUTHORIZED");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_unlicensed_tenant_gets_403_module_not_licensed_before_any_capability_error() {
    // Restores the licence(s) even if an assertion below fails or panics.
    let _licence_0 = licence_guard::LicenceGuard::new("globex", "sellium-chat");
    let _licence_1 = licence_guard::LicenceGuard::new("globex", "arconte");
    set_licence("globex", true).await;
    let admin_token = admin(GLOBEX).await; // holds every console tool from the seed
    let no_tools = user_with(GLOBEX, &[]).await;
    let id = seed_conversation(GLOBEX, &Spec::new(&tag("lic"))).await;

    // Licensed: the admin gets through every guard (the answer is a success or a transition 409).
    for (method, p, body, _) in routes(id) {
        let res = call(method, GLOBEX, &p, Some(&admin_token), body).await;
        assert_ne!(res.status, 403, "{p}: {}", res.body);
    }

    // Without sellium-chat AND without arconte the console is closed.
    set_licence("globex", false).await;
    set_module("globex", "arconte", false).await;
    for token in [&admin_token, &no_tools] {
        for (method, p, body, _) in routes(id) {
            let res = call(method, GLOBEX, &p, Some(token), body).await;
            res.assert_problem(403, "MODULE_NOT_LICENSED");
            assert_eq!(
                res.body["detail"],
                "El módulo 'sellium-chat' no está habilitado para esta empresa"
            );
        }
    }
    // Authentication still comes first, and acme's licence is untouched.
    let res = call(
        Method::GET,
        GLOBEX,
        &format!("{API}/views/counts"),
        None,
        None,
    )
    .await;
    res.assert_problem(401, "UNAUTHORIZED");
    get(ACME, &format!("{API}/views/counts"), &admin(ACME).await)
        .await
        .assert_status(200);
    set_licence("globex", true).await;
    get(GLOBEX, &format!("{API}/views/counts"), &admin_token)
        .await
        .assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn each_route_needs_its_own_tool_and_a_refusal_writes_nothing() {
    let id = seed_conversation(
        ACME,
        &Spec {
            hitl: true,
            ..Spec::new(&tag("cap"))
        },
    )
    .await;
    seed_message(ACME, id, "hola", true, 30).await;
    let users = [
        (READ, user_with(ACME, &[READ]).await),
        (SEND, user_with(ACME, &[SEND]).await),
        (TAKE, user_with(ACME, &[TAKE]).await),
        (RETURN, user_with(ACME, &[RETURN]).await),
        (TRANSFER, user_with(ACME, &[TRANSFER]).await),
        (CLOSE, user_with(ACME, &[CLOSE]).await),
        (DISMISS, user_with(ACME, &[DISMISS]).await),
    ];
    let none = user_with(ACME, &[]).await;

    for (method, p, body, needs) in routes(id) {
        for (tool, token) in &users {
            let res = call(method.clone(), ACME, &p, Some(token), body.clone()).await;
            if tool == &needs {
                assert_ne!(res.status, 403, "{method} {p} with {tool}: {}", res.body);
            } else {
                res.assert_problem(403, "FORBIDDEN");
                // Without either control tool the HITL route names the take tool, whatever the body.
                let named = if needs == RETURN && ![TAKE, RETURN].contains(tool) {
                    TAKE
                } else {
                    needs
                };
                assert_eq!(
                    res.body["detail"],
                    format!("missing capability {named}"),
                    "{method} {p} with {tool}"
                );
            }
        }
        let res = call(method.clone(), ACME, &p, Some(&none), body.clone()).await;
        res.assert_problem(403, "FORBIDDEN");
    }

    // A refusal stores nothing: checked on a conversation the allowed calls above never touched.
    let untouched = seed_conversation(
        ACME,
        &Spec {
            hitl: true,
            ..Spec::new(&tag("cap2"))
        },
    )
    .await;
    let reader = &users[0].1;
    let (m, p, b, _) = routes(untouched).remove(5); // POST messages
    call(m, ACME, &p, Some(reader), b)
        .await
        .assert_problem(403, "FORBIDDEN");
    assert_eq!(count("console_messages", untouched).await, 0);
    assert_eq!(count("chat_outbound_messages", untouched).await, 0);
    let (m, p, b, _) = routes(untouched).remove(10); // PUT hitl on, a reader may not
    call(m, ACME, &p, Some(reader), b)
        .await
        .assert_problem(403, "FORBIDDEN");
    assert_eq!(count("console_events", untouched).await, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_hitl_route_with_neither_control_tool_reports_the_take_tool_before_reading_the_body() {
    let id = seed_conversation(ACME, &Spec::new(&tag("hitl403"))).await;
    let t = user_with(ACME, &[READ, SEND]).await;
    for body in [
        json!({ "isHumanInTheLoop": true }),
        json!({ "isHumanInTheLoop": false }),
        json!({}),
    ] {
        let res = call(
            Method::PUT,
            ACME,
            &path(id, "human-in-the-loop"),
            Some(&t),
            Some(body),
        )
        .await;
        res.assert_problem(403, "FORBIDDEN");
        assert_eq!(res.body["detail"], format!("missing capability {TAKE}"));
    }
    assert_eq!(count("console_events", id).await, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_seed_gives_the_console_tools_to_the_fixture_administrator_only() {
    for host in [ACME, GLOBEX] {
        let t = admin(host).await;
        let me = call(Method::GET, host, "/api/v1/auth/me", Some(&t), None).await;
        let perms = me.body["user"]["permissions"].as_array().unwrap().clone();
        for tool in [READ, SEND, TAKE, RETURN, TRANSFER, CLOSE, DISMISS] {
            assert!(perms.contains(&json!(tool)), "{host} {tool}: {perms:?}");
        }
    }
    // The sales agent fixture holds none: licensed tenant, so the refusal is the capability.
    let agent = login(ACME, "agent@example.test").await;
    let res = get(ACME, &format!("{API}/conversations"), &agent).await;
    res.assert_problem(403, "FORBIDDEN");
    assert_eq!(res.body["detail"], format!("missing capability {READ}"));
}
