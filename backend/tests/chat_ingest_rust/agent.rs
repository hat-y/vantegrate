//! The assistant's turn pass (the routes the flow uses) and the model gateway.

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use sqlx::PgPool;

use super::bot::gate_headers;
use super::turns::{admin_id, choose};
use super::*;

const GATEWAY: &str = "/api/v1/agent/llm/chat/completions";

/// One gateway call with `bearer` on `host`.
pub(crate) async fn complete(host: &str, bearer: &str, body: &Value) -> Res {
    request(
        &env("TENANCY_BASE_URL"),
        Method::POST,
        host,
        GATEWAY,
        &[("authorization", format!("Bearer {bearer}"))],
        Some(serde_json::to_vec(body).unwrap()),
    )
    .await
}

fn ask(model: &str) -> Value {
    json!({"model": model, "messages": [{"role": "user", "content": "hola"}]})
}

pub(crate) fn model(kind: &str) -> String {
    format!("{kind}#{}", Uuid::now_v7().simple())
}

/// A turn of a new conversation: the conversation and the pass the flow was sent for it.
pub(crate) struct Turn {
    pub host: &'static str,
    pub wa: String,
    pub conv: Uuid,
    pub pass: String,
}

pub(crate) async fn turn_for(host: &'static str, wa: String) -> Turn {
    openrouter::ensure();
    let line = new_line(host).await;
    let conv = first_message(host, &line, &wa, "SILENT hola").await.id;
    wait_until("the job to finish", 30, || async move {
        bot_jobs(conv).await.last().is_some_and(|j| j.0 == "done")
    })
    .await;
    // The latest turn: the conversation may have had earlier ones.
    let calls = stub::calls_for(&conv.to_string());
    let pass = calls.last().expect("a call")["turnPass"]
        .as_str()
        .expect("turnPass")
        .to_string();
    Turn {
        host,
        wa,
        conv,
        pass,
    }
}

pub(crate) async fn turn(host: &'static str) -> Turn {
    turn_for(host, wa_id()).await
}

/// A pass built the way the server does, from the server's secret.
pub(crate) fn forged(tenant: Uuid, conversation: Uuid, expires_at: i64) -> String {
    let mut key = Hmac::<Sha256>::new_from_slice(env("JWT_SECRET").as_bytes()).unwrap();
    key.update(b"vantegrate.agent-turn-pass.v1");
    let key = key.finalize().into_bytes();
    let claims = json!({"t": tenant, "c": conversation, "j": Uuid::now_v7(), "e": expires_at});
    let head = format!("vtp1.{}", B64.encode(claims.to_string()));
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).unwrap();
    mac.update(head.as_bytes());
    format!("{head}.{}", B64.encode(mac.finalize().into_bytes()))
}

fn tampered(pass: &str, conversation: Uuid) -> String {
    let mut parts: Vec<String> = pass.split('.').map(str::to_string).collect();
    let mut claims: Value = serde_json::from_slice(&B64.decode(&parts[1]).unwrap()).unwrap();
    claims["c"] = json!(conversation);
    parts[1] = B64.encode(claims.to_string());
    parts.join(".")
}

/// Waits for the ledger row of `model` in `slug` and returns its rows after a moment more.
pub(crate) async fn spent(
    pool: &PgPool,
    slug: &str,
    mark: chrono::DateTime<chrono::Utc>,
    model: &str,
) -> Vec<ai_ledger::Spent> {
    wait_until("the ledger row", 30, || async move {
        ai_ledger::since(pool, slug, "chat_bot", mark)
            .await
            .iter()
            .any(|s| s.2 == model)
    })
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    ai_ledger::since(pool, slug, "chat_bot", mark)
        .await
        .into_iter()
        .filter(|s| s.2 == model)
        .collect()
}

fn row(model: &str, tokens_in: i32, tokens_out: i32, micro: i64, known: bool) -> ai_ledger::Spent {
    (
        Some("sellium".into()),
        None,
        model.to_string(),
        tokens_in,
        tokens_out,
        micro,
        known,
    )
}

pub(crate) async fn flag(conversation: Uuid, column: &str, value: bool) {
    sqlx::query(&format!(
        "UPDATE console_conversations SET {column} = $2 WHERE id = $1"
    ))
    .bind(conversation)
    .bind(value)
    .execute(&sql().await)
    .await
    .unwrap();
}

/// Back to the platform's key. Only OpenRouter's: the line credentials of the suite stay.
async fn forget_openrouter(pool: &PgPool, tenant: Uuid) {
    sqlx::query(
        "DELETE FROM external_credentials WHERE tenant_id = $1 AND provider = 'openrouter'",
    )
    .bind(tenant)
    .execute(pool)
    .await
    .unwrap();
}

pub(crate) type Route = (Method, String, Option<Value>, Vec<(&'static str, String)>);

/// Every route the flow uses, with a body that changes something or names the conversation.
pub(crate) fn flow_routes(t: &Turn, agent_user: Uuid) -> Vec<Route> {
    let agent = vec![("x-agent-session-user", agent_user.to_string())];
    let product = Uuid::now_v7();
    vec![
        (
            Method::GET,
            "/api/assistant-runtime-configs/no-such-bot/published".into(),
            None,
            vec![],
        ),
        (
            Method::POST,
            "/api/customers/from-agent".into(),
            Some(
                json!({"displayName": "Ana", "channel": "Whatsapp", "phone": t.wa, "sessionId": t.wa}),
            ),
            agent.clone(),
        ),
        (
            Method::POST,
            "/api/v1/n8n/orders/preview".into(),
            Some(json!({"items": [{"productId": product, "qty": 1}]})),
            agent.clone(),
        ),
        (
            Method::POST,
            "/api/v1/n8n/orders/from-agent".into(),
            Some(json!({"customerId": product, "items": [{"productId": product, "qty": 1}]})),
            agent,
        ),
        (
            Method::POST,
            "/api/chat/display-name".into(),
            Some(json!({"manyChatId": t.wa, "channel": "Whatsapp", "displayName": "Del permiso"})),
            vec![],
        ),
        (
            Method::POST,
            "/api/chat/needs-human".into(),
            Some(json!({"manyChatId": t.wa, "channel": "Whatsapp", "errorSummary": "con permiso"})),
            vec![],
        ),
    ]
}

pub(crate) async fn call(host: &str, bearer: &str, route: &Route) -> Res {
    let mut headers = vec![("authorization", format!("Bearer {bearer}"))];
    headers.extend(route.3.clone());
    request(
        &env("TENANCY_BASE_URL"),
        route.0.clone(),
        host,
        &route.1,
        &headers,
        route.2.as_ref().map(|b| serde_json::to_vec(b).unwrap()),
    )
    .await
}

async fn expired_pass(t: &Turn) -> String {
    let tenant = tenant_id(&sql().await, t.host).await;
    forged(tenant, t.conv, now_secs() - 1)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_turn_pass_opens_every_route_of_the_flow_for_its_company_and_conversation() {
    let user = admin_id(ACME).await;
    choose(ACME, Some(user), None).await;
    let t = turn(ACME).await;
    let expected = [
        (404, "NOT_FOUND"),
        (201, ""),
        (200, ""),
        (403, "FORBIDDEN"),
        (200, ""),
        (200, ""),
    ];
    for (route, (status, code)) in flow_routes(&t, user).iter().zip(expected) {
        let res = call(ACME, &t.pass, route).await;
        assert_eq!(res.status.as_u16(), status, "{}: {}", route.1, res.text);
        if !code.is_empty() {
            assert_eq!(res.json()["code"], code, "{}: {}", route.1, res.text);
        }
    }
    let conv = conversation(ACME, &t.wa).await.unwrap();
    assert!(conv.needs_human);
    assert_eq!(conv.display_name.as_deref(), Some("Del permiso"));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_pass_that_is_not_this_companys_current_one_is_401_everywhere_and_changes_nothing() {
    let t = turn(ACME).await;
    let other = turn(GLOBEX).await;
    let session = admin(ACME).await;
    let user = admin_id(ACME).await;
    let refused = [
        ("no credential", String::new()),
        ("another company's pass", other.pass.clone()),
        ("an expired pass", expired_pass(&t).await),
        ("a tampered pass", tampered(&t.pass, other.conv)),
        ("a session token", session.clone()),
        (
            "half a pass",
            t.pass.rsplit_once('.').unwrap().0.to_string(),
        ),
    ];
    for (what, bearer) in &refused {
        for route in flow_routes(&t, user) {
            let res = call(ACME, bearer, &route).await;
            assert_eq!(res.status.as_u16(), 401, "{what} {}: {}", route.1, res.text);
        }
        let res = complete(ACME, bearer, &ask(&model("plain"))).await;
        assert_eq!(res.status.as_u16(), 401, "{what}: {}", res.text);
    }
    // This pass on another company's address.
    let res = complete(GLOBEX, &t.pass, &ask(&model("plain"))).await;
    assert_eq!(res.status.as_u16(), 401, "{}", res.text);
    let res = call(GLOBEX, &t.pass, &flow_routes(&t, user)[5]).await;
    assert_eq!(res.status.as_u16(), 401, "{}", res.text);
    let conv = conversation(ACME, &t.wa).await.unwrap();
    assert!(!conv.needs_human);
    assert_eq!(conv.display_name.as_deref(), Some("Cliente"));

    // A pass is no session.
    let res = api(Method::GET, ACME, "/api/v1/auth/me", Some(&t.pass), None).await;
    assert_eq!(res.status.as_u16(), 401, "{}", res.text);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_pass_that_names_another_conversation_is_403_and_changes_neither() {
    let t = turn(ACME).await;
    let other = turn(ACME).await;
    let user = admin_id(ACME).await;
    let routes = flow_routes(&other, user);
    for route in [&routes[1], &routes[4], &routes[5]] {
        let res = call(ACME, &t.pass, route).await;
        assert_eq!(res.status.as_u16(), 403, "{}: {}", route.1, res.text);
    }
    // Same key on another channel, and a number that was never a conversation.
    for body in [
        json!({"manyChatId": t.wa, "errorSummary": "x"}),
        json!({"manyChatId": wa_id(), "channel": "Whatsapp", "errorSummary": "x"}),
    ] {
        let route = (
            Method::POST,
            "/api/chat/needs-human".to_string(),
            Some(body),
            vec![],
        );
        let res = call(ACME, &t.pass, &route).await;
        assert_eq!(res.status.as_u16(), 403, "{}", res.text);
    }
    for wa in [&t.wa, &other.wa] {
        let conv = conversation(ACME, wa).await.unwrap();
        assert!(!conv.needs_human);
        assert_eq!(conv.display_name.as_deref(), Some("Cliente"));
    }
    // The general token keeps working on any conversation.
    let body = json!({"manyChatId": other.wa, "channel": "Whatsapp", "errorSummary": "general"});
    let bytes = serde_json::to_vec(&body).unwrap();
    request(
        &env("TENANCY_BASE_URL"),
        Method::POST,
        ACME,
        "/api/chat/needs-human",
        &gate_headers(&bytes),
        Some(bytes),
    )
    .await
    .assert_status(200);
    // and it is not a pass
    let res = complete(ACME, &env("N8N_PROVIDER_TOKEN"), &ask(&model("plain"))).await;
    assert_eq!(res.status.as_u16(), 401, "{}", res.text);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn two_companies_with_the_same_phone_at_once_never_cross() {
    openrouter::ensure();
    let pool = sql().await;
    let globex_id = tenant_id(&pool, GLOBEX).await;
    let own = "sk-or-v1-globex-own-key-0123456789";
    external_credential::store_openrouter(&pool, globex_id, own).await;
    let mark = ai_ledger::mark(&pool).await;
    let wa = wa_id();
    let lines = [new_line(ACME).await, new_line(GLOBEX).await];
    let texts = [format!("GATEWAY acme {wa}"), format!("GATEWAY globex {wa}")];
    let (a, g) = tokio::join!(
        first_message(ACME, &lines[0], &wa, &texts[0]),
        first_message(GLOBEX, &lines[1], &wa, &texts[1]),
    );
    wait_for_bot_message(a.id).await;
    wait_for_bot_message(g.id).await;
    for (host, conv, text, key) in [
        (ACME, a.id, &texts[0], external_credential::PLATFORM_KEY),
        (GLOBEX, g.id, &texts[1], own),
    ] {
        let replies: Vec<String> = messages(conv)
            .await
            .into_iter()
            .filter(|m| m.2 == "bot")
            .map(|m| m.0)
            .collect();
        assert_eq!(replies, [format!("gateway [200, 200]: {text}")]);
        let asked = openrouter::calls_for(&format!("plain#{text}"));
        assert_eq!(asked.len(), 2, "{host}");
        assert!(
            asked.iter().all(|c| c.0 == key),
            "{host}: the company's own key"
        );
        // Two gateway calls are two rows; the flow's own report adds none.
        let model = format!("plain#{text}");
        let rows = spent(&pool, slug(host), mark, &model).await;
        assert_eq!(rows, vec![row(&model, 900, 40, 1230, true); 2], "{host}");
        let all = ai_ledger::since(&pool, slug(host), "chat_bot", mark).await;
        assert_eq!(all.len(), 2, "{host}: {all:?}");
    }
    forget_openrouter(&pool, globex_id).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_gateway_answers_byte_for_byte_and_forwards_only_what_is_needed() {
    let t = turn(ACME).await;
    let pool = sql().await;
    let mark = ai_ledger::mark(&pool).await;
    let tools = json!([{"type": "function", "function": {"name": "ver_pedido", "parameters": {"type": "object"}}}]);

    let plain = model("plain");
    let mut body = ask(&plain);
    for (key, value) in [
        ("tools", tools.clone()),
        ("tool_choice", json!("auto")),
        ("temperature", json!(0.2)),
        ("max_tokens", json!(300)),
        ("usage", json!({"include": false})),
        ("models", json!(["x/expensive"])),
        ("provider", json!({"order": ["x"]})),
        ("plugins", json!([{"id": "web"}])),
        ("n", json!(8)),
        ("api_key", json!("caller-key")),
        ("base_url", json!("http://evil.test")),
    ] {
        body[key] = value;
    }
    let res = complete(ACME, &t.pass, &body).await;
    res.assert_status(200);
    assert_eq!(res.text, openrouter::plain_answer(&plain));
    assert!(res.content_type.starts_with("application/json"));
    let sent = openrouter::calls_for(&plain);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].0, external_credential::PLATFORM_KEY);
    assert_eq!(
        sent[0].1,
        json!({"model": plain, "messages": body["messages"], "tools": tools, "tool_choice": "auto",
               "temperature": 0.2, "max_tokens": 300, "usage": {"include": true}})
    );
    assert_eq!(
        spent(&pool, "acme", mark, &plain).await,
        [row(&plain, 900, 40, 1230, true)]
    );

    let streamed = model("stream");
    let mut body = ask(&streamed);
    body["stream"] = json!(true);
    body["stream_options"] = json!({"include_usage": false});
    body["tools"] = tools;
    let res = complete(ACME, &t.pass, &body).await;
    res.assert_status(200);
    assert_eq!(res.text, openrouter::stream_events(&streamed).concat());
    assert!(res.content_type.starts_with("text/event-stream"));
    let sent = openrouter::calls_for(&streamed);
    assert_eq!(sent[0].1["stream"], true);
    assert_eq!(sent[0].1["stream_options"], json!({"include_usage": true}));
    assert_eq!(sent[0].1["usage"], json!({"include": true}));
    assert_eq!(
        spent(&pool, "acme", mark, &streamed).await,
        [row(&streamed, 700, 30, 500, true)]
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_client_that_leaves_still_leaves_the_real_cost() {
    let t = turn(ACME).await;
    let pool = sql().await;
    let mark = ai_ledger::mark(&pool).await;

    let streamed = model("slow-stream");
    let mut body = ask(&streamed);
    body["stream"] = json!(true);
    let mut res = reqwest::Client::new()
        .post(format!("{}{GATEWAY}", env("TENANCY_BASE_URL")))
        .header("host", ACME)
        .bearer_auth(&t.pass)
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 200);
    assert!(res.chunk().await.unwrap().is_some());
    drop(res);
    assert_eq!(
        spent(&pool, "acme", mark, &streamed).await,
        [row(&streamed, 700, 30, 500, true)]
    );

    let plain = model("slow");
    let gone = reqwest::Client::new()
        .post(format!("{}{GATEWAY}", env("TENANCY_BASE_URL")))
        .header("host", ACME)
        .bearer_auth(&t.pass)
        .timeout(Duration::from_millis(500))
        .json(&ask(&plain))
        .send()
        .await;
    assert!(gone.is_err());
    assert_eq!(
        spent(&pool, "acme", mark, &plain).await,
        [row(&plain, 900, 40, 1230, true)]
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn provider_failures_keep_a_status_to_act_on_and_never_its_text() {
    let t = turn(ACME).await;
    let pool = sql().await;
    let mark = ai_ledger::mark(&pool).await;
    for (kind, status) in [
        ("fail-429", 429),
        ("fail-402", 402),
        ("fail-401", 502),
        ("fail-500", 502),
        ("error-200", 429),
        ("junk", 502),
    ] {
        let m = model(kind);
        let res = complete(ACME, &t.pass, &ask(&m)).await;
        assert_eq!(res.status.as_u16(), status, "{kind}: {}", res.text);
        let body = res.json();
        assert_eq!(body["error"]["code"], status, "{kind}: {}", res.text);
        assert!(body["error"]["message"].is_string(), "{kind}: {}", res.text);
        assert!(
            !res.text.contains(openrouter::PROVIDER_TEXT),
            "{kind}: {}",
            res.text
        );
        // A 2xx answer was billed even if useless; a refusal was not.
        if matches!(kind, "error-200" | "junk") {
            assert_eq!(
                spent(&pool, "acme", mark, &m).await,
                [row(&m, 0, 0, 0, false)],
                "{kind}"
            );
        }
    }
    let m = model("error-stream");
    let mut body = ask(&m);
    body["stream"] = json!(true);
    let res = complete(ACME, &t.pass, &body).await;
    res.assert_status(200);
    assert!(
        !res.text.contains(openrouter::PROVIDER_TEXT),
        "{}",
        res.text
    );
    assert!(
        res.text
            .starts_with(&openrouter::stream_events(&m)[..2].concat())
    );
    let last: Value = serde_json::from_str(
        res.text
            .lines()
            .rfind(|l| l.starts_with("data: "))
            .unwrap()
            .trim_start_matches("data: "),
    )
    .unwrap();
    assert_eq!(last["error"]["code"], 429, "{}", res.text);
    assert_eq!(
        spent(&pool, "acme", mark, &m).await,
        [row(&m, 0, 0, 0, false)]
    );
    let refused = ai_ledger::since(&pool, "acme", "chat_bot", mark).await;
    assert!(
        refused.iter().all(|s| !s.2.starts_with("fail-")),
        "{refused:?}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_gateway_refuses_before_asking_the_provider() {
    let t = turn(ACME).await;
    let pool = sql().await;
    let m = model("plain");
    for body in [
        json!({"messages": [{"role": "user", "content": "x"}]}),
        json!({"model": "x".repeat(201), "messages": [{"role": "user", "content": "x"}]}),
        json!({"model": m, "messages": []}),
        json!({"model": m, "messages": [{"role": "user", "content": "x"}], "tools": [{"type": "openrouter:web_search"}]}),
    ] {
        let res = complete(ACME, &t.pass, &body).await;
        assert_eq!(res.status.as_u16(), 400, "{}", res.text);
    }
    let huge =
        json!({"model": m, "messages": [{"role": "user", "content": "x".repeat(1_100_000)}]});
    let res = complete(ACME, &t.pass, &huge).await;
    assert_eq!(res.status.as_u16(), 413, "{}", res.text);

    flag(t.conv, "is_human_in_the_loop", true).await;
    let res = complete(ACME, &t.pass, &ask(&m)).await;
    assert_eq!(res.status.as_u16(), 409, "{}", res.text);
    flag(t.conv, "is_human_in_the_loop", false).await;

    ai_caps::app_cap(&pool, "acme", "sellium", 0, "pause").await;
    let res = complete(ACME, &t.pass, &ask(&m)).await;
    ai_caps::forget(&pool, "acme").await;
    assert_eq!(res.status.as_u16(), 429, "{}", res.text);
    assert_eq!(res.json()["code"], "AI_APP_CAP_REACHED", "{}", res.text);

    let acme = tenant_id(&pool, ACME).await;
    external_credential::store_openrouter(&pool, acme, "sk-or-v1-unreadable-key-0123456789").await;
    external_credential::corrupt(&pool, acme).await;
    let res = complete(ACME, &t.pass, &ask(&m)).await;
    forget_openrouter(&pool, acme).await;
    assert_eq!(res.status.as_u16(), 503, "{}", res.text);
    assert_eq!(res.json()["code"], "CREDENTIAL_UNREADABLE", "{}", res.text);

    assert!(
        openrouter::calls_for(&m).is_empty(),
        "the provider was never asked"
    );
    // Whoever writes again in a closed conversation is answered.
    flag(t.conv, "is_closed", true).await;
    complete(ACME, &t.pass, &ask(&m)).await.assert_status(200);
    // The assistant asked for a person and still has to say so to the customer.
    flag(t.conv, "needs_human_intervention", true).await;
    complete(ACME, &t.pass, &ask(&m)).await.assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_gateway_limits_each_conversation_apart() {
    let t = turn(ACME).await;
    let other = turn(ACME).await;
    let m = model("fail-402");
    let tenant = tenant_id(&sql().await, ACME).await;
    let mut limited = None;
    let expiry = now_secs() + 500;
    for i in 0..61 {
        // A new message each time: one message has a limit of its own.
        let pass = forged(tenant, t.conv, expiry + i);
        let res = complete(ACME, &pass, &ask(&m)).await;
        if res.status.as_u16() == 429 {
            limited = Some(res);
            break;
        }
    }
    let limited = limited.expect("a burst is limited");
    assert_eq!(limited.json()["code"], "RATE_LIMITED", "{}", limited.text);
    complete(ACME, &other.pass, &ask(&model("plain")))
        .await
        .assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and SERVER_LOG"]
async fn neither_the_pass_nor_any_key_is_logged() {
    let t = turn(ACME).await;
    complete(ACME, &t.pass, &ask(&model("plain")))
        .await
        .assert_status(200);
    complete(ACME, &t.pass, &ask(&model("fail-500"))).await;
    complete(GLOBEX, &t.pass, &ask(&model("plain"))).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    let log = std::fs::read_to_string(env("SERVER_LOG")).unwrap();
    assert!(log.contains(GATEWAY), "the log is the server's");
    let signature = t.pass.rsplit('.').next().unwrap();
    for secret in [
        t.pass.as_str(),
        signature,
        external_credential::PLATFORM_KEY,
        &env("N8N_WEBHOOK_TOKEN"),
        openrouter::PROVIDER_TEXT,
    ] {
        assert!(
            !log.contains(secret),
            "a secret or the provider's text was logged"
        );
    }
}
