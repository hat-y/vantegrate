//! What the turn pass may do (T28b5): the conversation's own customer only, on behalf of the
//! person the company chose, nothing once a person took over; the gateway's limits; a flow that
//! fails for good; and the real-flow test, which creates nothing.

use sqlx::PgPool;

use super::agent::{Turn, call, complete, flag, flow_routes, forged, model, turn, turn_for};
use super::bot::gate_headers;
use super::*;

const SETTING: &str = "/api/assistant-runtime-configs/chat-assistant";

/// Chooses who the assistant is in `host`'s company.
pub(crate) async fn choose(host: &str, user: Option<Uuid>, bot: Option<&str>) {
    let t = admin(host).await;
    let body = json!({ "userId": user, "botId": bot });
    api(Method::PUT, host, SETTING, Some(&t), Some(body))
        .await
        .assert_status(200);
}

async fn user_id(host: &str, email: &str) -> Uuid {
    let pool = sql().await;
    sqlx::query_scalar("SELECT id FROM users WHERE tenant_id = $1 AND email = $2")
        .bind(tenant_id(&pool, host).await)
        .bind(email)
        .fetch_one(&pool)
        .await
        .unwrap()
}

/// The contract admin, who can create customers and orders.
pub(crate) async fn admin_id(host: &str) -> Uuid {
    user_id(host, &env("CONTRACT_USERNAME")).await
}

/// A new active person with no permission at all.
async fn person_without_grants(host: &str) -> Uuid {
    let t = admin(host).await;
    let email = format!("{}@example.test", unique("assistant-"));
    let body = json!({ "email": email, "displayName": "Sin permisos" });
    api(
        Method::POST,
        host,
        "/api/v1/auth/register",
        Some(&t),
        Some(body),
    )
    .await
    .assert_status(201);
    user_id(host, &email).await
}

/// A new active person holding exactly `grants`.
async fn person_with(host: &str, grants: &[&str]) -> Uuid {
    let t = admin(host).await;
    let person = person_without_grants(host).await;
    grant(host, &t, person, grants).await;
    person
}

async fn grant(host: &str, t: &str, person: Uuid, grants: &[&str]) {
    let key = unique("assistant-set-");
    let body = json!({ "key": key, "label": "Assistant set", "grants": grants });
    api(
        Method::POST,
        host,
        "/api/v1/permission-sets",
        Some(t),
        Some(body),
    )
    .await
    .assert_status(201);
    let path = format!("/api/v1/users/{person}/permission-sets/{key}");
    api(Method::POST, host, &path, Some(t), Some(json!({})))
        .await
        .assert_status(201);
}

async fn set_active(user: Uuid, active: bool) {
    sqlx::query("UPDATE users SET is_active = $2 WHERE id = $1")
        .bind(user)
        .bind(active)
        .execute(&sql().await)
        .await
        .unwrap();
}

async fn record(host: &str, object: &str, data: Value) -> Uuid {
    let t = admin(host).await;
    let path = format!("/api/v1/objects/{object}/records");
    let res = api(
        Method::POST,
        host,
        &path,
        Some(&t),
        Some(json!({ "data": data })),
    )
    .await;
    res.assert_status(201);
    res.json()["id"].as_str().unwrap().parse().unwrap()
}

async fn product(host: &str) -> Uuid {
    let data = json!({ "Name": unique("Prod "), "stock": 100, "priceCents": 1000 });
    record(host, "Product", data).await
}

/// A customer somebody else already loaded, with its phone.
async fn victim(host: &str) -> (Uuid, String, String) {
    let name = unique("Victima ");
    let phone = wa_id();
    let data = json!({ "Name": name, "phone": phone });
    (record(host, "Customer", data).await, name, phone)
}

/// A turn of a new web chat conversation: there the phone is only what the visitor says.
async fn web_turn(host: &'static str) -> Turn {
    openrouter::ensure();
    stub::ensure();
    let session = unique("web-");
    let body = json!({ "sessionId": session, "chatInput": "SILENT hola" });
    let res = api(Method::POST, host, "/api/chat/send", None, Some(body)).await;
    res.assert_status(202);
    let conv = conversation(host, &session).await.expect("conversation").id;
    wait_until("the job to finish", 30, || async move {
        bot_jobs(conv).await.first().is_some_and(|j| j.0 == "done")
    })
    .await;
    let pass = stub::calls_for(&conv.to_string())[0]["turnPass"]
        .as_str()
        .expect("turnPass")
        .to_string();
    Turn {
        host,
        wa: session,
        conv,
        pass,
    }
}

async fn post(t: &Turn, path: &str, body: Value) -> Res {
    let route = (Method::POST, path.to_string(), Some(body), vec![]);
    call(t.host, &t.pass, &route).await
}

async fn customer_of(t: &Turn, phone: &str, name: &str) -> Res {
    let channel = conversation(t.host, &t.wa).await.unwrap().channel;
    let body = json!({"displayName": name, "channel": channel, "phone": phone, "sessionId": t.wa});
    post(t, "/api/customers/from-agent", body).await
}

async fn order(t: &Turn, customer: &str, product: Uuid) -> Res {
    let body = json!({"customerId": customer, "items": [{"productId": product, "qty": 1}]});
    post(t, "/api/v1/n8n/orders/from-agent", body).await
}

async fn count(pool: &PgPool, tenant: Uuid, object: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM custom_object_records r JOIN object_definitions o ON o.id = r.object_id \
         WHERE r.tenant_id = $1 AND o.api_name = $2",
    )
    .bind(tenant)
    .bind(object)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn handover_notes(conversation: Uuid) -> usize {
    messages(conversation)
        .await
        .iter()
        .filter(|m| m.0.contains("intervención humana"))
        .count()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_company_chooses_who_the_assistant_is() {
    let t = admin(ACME).await;
    let pool = sql().await;
    let me = admin_id(ACME).await;
    let nobody = person_without_grants(ACME).await;

    choose(ACME, Some(me), None).await;
    let res = api(Method::GET, ACME, SETTING, Some(&t), None).await;
    res.assert_status(200);
    let body = res.json();
    assert_eq!(body["person"]["id"], me.to_string(), "{}", res.text);
    assert_eq!(body["person"]["active"], true);
    assert_eq!(body["person"]["canCreateCustomers"], true);
    assert_eq!(body["person"]["canCreateOrders"], true);
    assert!(
        body["people"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["id"] == nobody.to_string()),
        "{}",
        res.text
    );

    // Without the permissions it is saved all the same, and said.
    choose(ACME, Some(nobody), None).await;
    let body = api(Method::GET, ACME, SETTING, Some(&t), None).await.json();
    assert_eq!(body["person"]["canCreateCustomers"], false, "{body}");
    assert_eq!(body["person"]["canCreateOrders"], false, "{body}");

    // Inactive: still shown as chosen, and said; not offered to anyone else.
    set_active(nobody, false).await;
    let body = api(Method::GET, ACME, SETTING, Some(&t), None).await.json();
    assert_eq!(body["person"]["active"], false, "{body}");
    assert!(
        !body["people"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["id"] == nobody.to_string()),
        "{body}"
    );
    // Keeping what was saved is not choosing it again.
    choose(ACME, Some(nobody), None).await;
    choose(ACME, Some(me), None).await;
    for bad in [
        json!({"userId": nobody, "botId": null}),
        json!({"userId": admin_id(GLOBEX).await, "botId": null}),
        json!({"userId": me, "botId": "no-published-assistant"}),
    ] {
        let res = api(Method::PUT, ACME, SETTING, Some(&t), Some(bad.clone())).await;
        assert_eq!(res.status.as_u16(), 400, "{bad}: {}", res.text);
    }

    let audited: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM setup_audit_trail WHERE tenant_id = $1 \
         AND target_key = 'chat_assistant' AND after->>'userId' = $2",
    )
    .bind(tenant_id(&pool, ACME).await)
    .bind(nobody.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(audited >= 1);

    // Without a session, nothing; nor as the flow.
    api(Method::GET, ACME, SETTING, None, None)
        .await
        .assert_status(401);
}

/// A published assistant written straight into the table.
async fn published_bot(host: &str, at: &str) -> String {
    let pool = sql().await;
    let bot = unique("bot-");
    sqlx::query(
        "INSERT INTO assistant_runtime_configs \
           (id, tenant_id, bot_id, status, version, template_markdown, assistant_config, published_at) \
         VALUES ($1, $2, $3, 'published', 1, 'Hola', \
                 '{\"identity\":{\"name\":\"Ana\",\"role\":\"ventas\"}}'::jsonb, $4::timestamptz)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant_id(&pool, host).await)
    .bind(&bot)
    .bind(at)
    .execute(&pool)
    .await
    .unwrap();
    bot
}

async fn forget_bot(bot: &str) {
    sqlx::query("DELETE FROM assistant_runtime_configs WHERE bot_id = $1")
        .bind(bot)
        .execute(&sql().await)
        .await
        .unwrap();
}

/// What the flow is sent on a new turn.
async fn sent_to_the_flow() -> Value {
    let t = turn(ACME).await;
    stub::calls_for(&t.conv.to_string()).remove(0)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_turn_carries_the_chosen_person_and_assistant() {
    let me = admin_id(ACME).await;
    let older = published_bot(ACME, "2098-01-01T00:00:00Z").await;
    let newer = published_bot(ACME, "2099-01-01T00:00:00Z").await;

    choose(ACME, Some(me), Some(&older)).await;
    let sent = sent_to_the_flow().await;
    assert_eq!(sent["assistantUserId"], me.to_string(), "{sent}");
    assert_eq!(sent["botId"], older, "{sent}");

    // Nobody chosen: the most recently published attends, and nobody acts.
    choose(ACME, None, None).await;
    let sent = sent_to_the_flow().await;
    assert_eq!(sent["assistantUserId"], Value::Null, "{sent}");
    assert_eq!(sent["botId"], newer, "{sent}");

    forget_bot(&older).await;
    forget_bot(&newer).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_web_visitor_who_types_another_customers_phone_learns_no_name() {
    choose(ACME, Some(admin_id(ACME).await), None).await;
    let (id, name, phone) = victim(ACME).await;
    let t = web_turn(ACME).await;

    let res = customer_of(&t, &phone, "Curioso").await;
    res.assert_status(200);
    assert_eq!(res.json()["name"], "Curioso", "{}", res.text);
    assert!(!res.text.contains(&name), "{}", res.text);
    assert_eq!(res.json()["id"], id.to_string());

    // One conversation, one customer: the visitor cannot go on trying phones.
    let (_, other_name, other_phone) = victim(ACME).await;
    for phone in [other_phone, wa_id()] {
        let res = customer_of(&t, &phone, "Curioso").await;
        res.assert_status(409);
        assert_eq!(
            res.json()["code"],
            "CONVERSATION_HAS_CUSTOMER",
            "{}",
            res.text
        );
        assert!(!res.text.contains(&other_name), "{}", res.text);
    }
    customer_of(&t, &phone, "Curioso").await.assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_order_goes_only_to_the_customer_of_the_conversation_and_as_the_chosen_person() {
    let person = admin_id(ACME).await;
    choose(ACME, Some(person), None).await;
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    let (other, ..) = victim(ACME).await;
    let item = product(ACME).await;
    let t = web_turn(ACME).await;
    let before = count(&pool, tenant, "Order").await;

    // Before Vantegrate resolved anyone, no customer is this conversation's.
    order(&t, &other.to_string(), item).await.assert_status(403);
    let res = customer_of(&t, &wa_id(), "Ana").await;
    res.assert_status(201);
    let own = res.json()["id"].as_str().unwrap().to_string();
    order(&t, &other.to_string(), item).await.assert_status(403);
    order(&t, &Uuid::now_v7().to_string(), item)
        .await
        .assert_status(403);
    assert_eq!(count(&pool, tenant, "Order").await, before);

    // Whoever the flow names, the company's choice acts.
    let body = json!({"customerId": own, "items": [{"productId": item, "qty": 1}]});
    let route = (
        Method::POST,
        "/api/v1/n8n/orders/from-agent".to_string(),
        Some(body),
        vec![("x-agent-session-user", admin_id(GLOBEX).await.to_string())],
    );
    // What the header says is not even read.
    let mut garbled = route.clone();
    garbled.3 = vec![("x-agent-session-user", "not-a-person".to_string())];
    call(ACME, &t.pass, &garbled).await.assert_status(201);
    let res = call(ACME, &t.pass, &route).await;
    res.assert_status(201);
    let owner: Uuid =
        sqlx::query_scalar("SELECT owner_id FROM custom_object_records WHERE id = $1")
            .bind(res.json()["id"].as_str().unwrap().parse::<Uuid>().unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(owner, person);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn after_a_person_takes_over_the_pass_writes_nothing() {
    choose(ACME, Some(admin_id(ACME).await), None).await;
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    let t = turn(ACME).await;
    flag(t.conv, "is_human_in_the_loop", true).await;
    let before = (
        count(&pool, tenant, "Customer").await,
        count(&pool, tenant, "Order").await,
    );
    let routes = flow_routes(&t, admin_id(ACME).await);
    for route in [&routes[1], &routes[3], &routes[4], &routes[5]] {
        let res = call(ACME, &t.pass, route).await;
        assert_eq!(res.status.as_u16(), 409, "{}: {}", route.1, res.text);
        assert_eq!(res.json()["code"], "CONVERSATION_NOT_WITH_ASSISTANT");
    }
    // Reading is still allowed.
    call(ACME, &t.pass, &routes[2]).await.assert_status(200);
    let conv = conversation(ACME, &t.wa).await.unwrap();
    assert!(!conv.needs_human);
    assert_eq!(conv.display_name.as_deref(), Some("Cliente"));
    assert_eq!(handover_notes(t.conv).await, 0);
    assert_eq!(
        before,
        (
            count(&pool, tenant, "Customer").await,
            count(&pool, tenant, "Order").await
        )
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn without_a_person_who_can_the_assistant_answers_and_the_order_goes_to_a_person() {
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    let inactive = person_without_grants(ACME).await;
    let powerless = person_without_grants(ACME).await;
    for (what, person) in [
        ("nobody", None),
        ("inactive", Some(inactive)),
        ("without permission", Some(powerless)),
    ] {
        if let Some(p) = person {
            set_active(p, true).await;
        }
        choose(ACME, person, None).await;
        if what == "inactive" {
            set_active(inactive, false).await;
        }
        let before = count(&pool, tenant, "Customer").await;
        let line = new_line(ACME).await;
        let wa = wa_id();
        let conv = first_message(ACME, &line, &wa, "BUY quiero uno").await.id;
        wait_for_bot_message(conv).await;
        let replies: Vec<String> = messages(conv)
            .await
            .into_iter()
            .filter(|m| m.2 == "bot")
            .map(|m| m.0)
            .collect();
        assert_eq!(
            replies,
            ["buy 409 ASSISTANT_CANNOT_ORDER: BUY quiero uno"],
            "{what}"
        );
        let state = conversation(ACME, &wa).await.unwrap();
        assert!(state.needs_human && !state.hitl, "{what}");
        assert_eq!(handover_notes(conv).await, 1, "{what}");
        assert_eq!(count(&pool, tenant, "Customer").await, before, "{what}");

        // The order route says the same, and nobody is told twice.
        let pass = stub::calls_for(&conv.to_string())[0]["turnPass"]
            .as_str()
            .unwrap()
            .to_string();
        let t = Turn {
            host: ACME,
            wa,
            conv,
            pass,
        };
        let res = order(&t, &Uuid::now_v7().to_string(), Uuid::now_v7()).await;
        res.assert_status(409);
        assert_eq!(res.json()["code"], "ASSISTANT_CANNOT_ORDER", "{what}");
        assert_eq!(handover_notes(conv).await, 1, "{what}");
    }
    choose(ACME, None, None).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_person_refused_one_field_of_the_order_hands_it_to_a_person() {
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    let token = admin(ACME).await;
    let person = person_with(
        ACME,
        &[
            "customers:create",
            "customers.Name:edit",
            "customers.phone:edit",
            "orders:create",
            "orders.customerId:edit",
        ],
    )
    .await;
    choose(ACME, Some(person), None).await;
    // The screen says so from the same fields.
    let body = api(Method::GET, ACME, SETTING, Some(&token), None)
        .await
        .json();
    assert_eq!(body["person"]["canCreateCustomers"], true, "{body}");
    assert_eq!(body["person"]["canCreateOrders"], false, "{body}");

    let item = product(ACME).await;
    let t = turn(ACME).await;
    let res = customer_of(&t, &t.wa, "Ana").await;
    res.assert_status(201);
    let customer = res.json()["id"].as_str().unwrap().to_string();
    let before = count(&pool, tenant, "Order").await;
    let sent = json!({"customerId": customer, "notes": "sin cebolla",
                      "items": [{"productId": item, "qty": 1}]});
    // The general token answers as before and hands nothing over.
    let bytes = serde_json::to_vec(&sent).unwrap();
    let mut headers = gate_headers(&bytes);
    headers.push(("x-agent-session-user", person.to_string()));
    let res = request(
        &env("TENANCY_BASE_URL"),
        Method::POST,
        ACME,
        "/api/v1/n8n/orders/from-agent",
        &headers,
        Some(bytes),
    )
    .await;
    res.assert_status(403);
    assert_eq!(res.json()["code"], "FIELD_PERMISSION", "{}", res.text);
    assert!(!conversation(ACME, &t.wa).await.unwrap().needs_human);

    let res = post(&t, "/api/v1/n8n/orders/from-agent", sent.clone()).await;
    res.assert_status(409);
    assert_eq!(res.json()["code"], "ASSISTANT_CANNOT_ORDER", "{}", res.text);
    assert!(conversation(ACME, &t.wa).await.unwrap().needs_human);
    assert_eq!(handover_notes(t.conv).await, 1);
    assert_eq!(count(&pool, tenant, "Order").await, before);

    // With the missing grant the same order is loaded.
    grant(ACME, &token, person, &["orders.notes:edit"]).await;
    post(&t, "/api/v1/n8n/orders/from-agent", sent)
        .await
        .assert_status(201);
    choose(ACME, None, None).await;
}

async fn console(conversation: Uuid, token: &str, method: Method, what: &str, body: Value) {
    let path = format!("/api/chat/conversations/{conversation}/{what}");
    let res = api(method, ACME, &path, Some(token), Some(body)).await;
    assert!(res.status.is_success(), "{what}: {}", res.text);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_person_who_acts_while_the_handing_over_turn_runs_silences_its_answer() {
    let token = admin(ACME).await;
    choose(ACME, None, None).await;
    for what in ["wrote and gave it back", "closed", "closed and reopened"] {
        let line = new_line(ACME).await;
        let wa = wa_id();
        let conv = first_message(ACME, &line, &wa, "BUY HOLD quiero uno")
            .await
            .id;
        wait_until("the handover", 30, || async move {
            handover_notes(conv).await == 1
        })
        .await;
        if what == "wrote and gave it back" {
            let take = json!({ "isHumanInTheLoop": true });
            console(conv, &token, Method::PUT, "human-in-the-loop", take).await;
            let text = json!({ "text": "Te ayudo yo" });
            console(conv, &token, Method::POST, "messages", text).await;
            let back = json!({ "isHumanInTheLoop": false });
            console(conv, &token, Method::PUT, "human-in-the-loop", back).await;
        } else {
            console(conv, &token, Method::POST, "close", json!({})).await;
            if what == "closed and reopened" {
                console(conv, &token, Method::POST, "reopen", json!({})).await;
            }
        }
        stub::release();
        wait_until("the job to finish", 30, || async move {
            bot_jobs(conv).await.first().is_some_and(|j| j.0 == "done")
        })
        .await;
        let replies = messages(conv).await;
        assert!(replies.iter().all(|m| m.2 != "bot"), "{what}: {replies:?}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_blocked_contact_or_a_close_after_the_pass_loads_nothing() {
    let token = admin(ACME).await;
    choose(ACME, Some(admin_id(ACME).await), None).await;
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    let item = product(ACME).await;
    for (what, code) in [
        ("block", "CONTACT_BLOCKED"),
        ("close", "CONVERSATION_NOT_WITH_ASSISTANT"),
    ] {
        let t = turn(ACME).await;
        let res = customer_of(&t, &t.wa, "Ana").await;
        res.assert_status(201);
        let customer = res.json()["id"].as_str().unwrap().to_string();
        let before = (
            count(&pool, tenant, "Customer").await,
            count(&pool, tenant, "Order").await,
        );
        console(t.conv, &token, Method::POST, what, json!({})).await;
        for res in [
            customer_of(&t, &t.wa, "Ana").await,
            order(&t, &customer, item).await,
        ] {
            res.assert_status(409);
            assert_eq!(res.json()["code"], code, "{}", res.text);
        }
        assert_eq!(
            before,
            (
                count(&pool, tenant, "Customer").await,
                count(&pool, tenant, "Order").await
            )
        );
        if what == "close" {
            // Whoever writes again in a closed conversation is attended: a new pass.
            let t = turn_for(ACME, t.wa).await;
            order(&t, &customer, item).await.assert_status(201);
        }
    }
    choose(ACME, None, None).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_message_has_a_limit_of_model_calls() {
    let t = turn(ACME).await;
    let m = model("plain");
    let ask = json!({"model": m, "messages": [{"role": "user", "content": "hola"}]});
    for i in 0..15 {
        let res = complete(ACME, &t.pass, &ask).await;
        assert_eq!(res.status.as_u16(), 200, "call {i}: {}", res.text);
    }
    let res = complete(ACME, &t.pass, &ask).await;
    res.assert_status(429);
    assert_eq!(res.json()["code"], "TURN_CALL_LIMIT", "{}", res.text);
    assert_eq!(openrouter::calls_for(&m).len(), 15);
    // The next message of the same conversation starts again.
    let tenant = tenant_id(&sql().await, ACME).await;
    let next = forged(tenant, t.conv, now_secs() + 600);
    complete(ACME, &next, &ask).await.assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn extras_billed_apart_are_refused_and_the_answer_has_a_maximum() {
    let t = turn(ACME).await;
    let user = json!([{"role": "user", "content": "hola"}]);
    let base = model("plain");
    for (name, messages) in [
        (format!("{base}:online"), user.clone()),
        (format!("{base}:free:ONLINE"), user.clone()),
        // Models that search on their own, and charge for it.
        (format!("perplexity/sonar#{base}"), user.clone()),
        (format!("openai/gpt-4o-search-preview#{base}"), user.clone()),
        (
            base.clone(),
            json!([{"role": "user", "content": [
                {"type": "file", "file": {"filename": "a.pdf", "file_data": "data:,"}}]}]),
        ),
    ] {
        let body = json!({"model": name, "messages": messages});
        let res = complete(ACME, &t.pass, &body).await;
        assert_eq!(res.status.as_u16(), 400, "{name}: {}", res.text);
        assert!(openrouter::calls_for(&name).is_empty());
    }
    for (given, sent) in [
        (json!({}), json!({"max_tokens": 4096})),
        (json!({"max_tokens": 100_000}), json!({"max_tokens": 4096})),
        (json!({"max_tokens": 200}), json!({"max_tokens": 200})),
        (
            json!({"max_completion_tokens": 100_000}),
            json!({"max_completion_tokens": 4096}),
        ),
    ] {
        let m = model("plain");
        let mut body = json!({"model": m, "messages": user});
        body.as_object_mut()
            .unwrap()
            .extend(given.as_object().unwrap().clone());
        complete(ACME, &t.pass, &body).await.assert_status(200);
        let asked = openrouter::calls_for(&m).remove(0).1;
        for key in ["max_tokens", "max_completion_tokens"] {
            assert_eq!(asked.get(key), sent.get(key), "{given}: {asked}");
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_flow_that_fails_for_good_hands_the_conversation_to_a_person_once() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "FAIL500 para siempre")
        .await
        .id;
    wait_until("the first failed attempt", 30, || async {
        bot_jobs(conv)
            .await
            .first()
            .is_some_and(|j| j.0 == "pending" && j.2.is_some())
    })
    .await;
    assert!(!conversation(ACME, &wa).await.unwrap().needs_human);
    // Straight to the last attempt.
    sqlx::query(
        "UPDATE jobs SET attempts = max_attempts - 1, run_at = clock_timestamp() \
         WHERE queue = 'chat.bot' AND dedupe_key = $1",
    )
    .bind(conv.to_string())
    .execute(&sql().await)
    .await
    .unwrap();
    wait_until("the job to die", 30, || async {
        bot_jobs(conv).await.first().is_some_and(|j| j.0 == "dead")
    })
    .await;
    assert!(conversation(ACME, &wa).await.unwrap().needs_human);
    assert_eq!(handover_notes(conv).await, 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_real_flow_test_reads_previews_and_asks_the_model_and_creates_nothing() {
    openrouter::ensure();
    stub::ensure();
    let token = admin(ACME).await;
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    let person = admin_id(ACME).await;
    choose(ACME, Some(person), None).await;
    let bot = unique("real-");
    let config = json!({
        "identity": {"name": "Ana", "role": "asesora"},
        "communication": {"language": "es-AR", "formality": "casual", "regionalStyle": "rioplatense",
            "verbosity": "breve", "technicalLevel": "básico", "emojiPolicy": "sin emojis"},
        "conversation": {"askNamePolicy": "never"},
        "commercial": {"primaryCta": "Pedí"}
    });
    let body = json!({"botId": bot, "templateMarkdown": "Sos Ana.", "assistantConfig": config});
    let base = "/api/assistant-runtime-configs";
    let draft = api(Method::POST, ACME, base, Some(&token), Some(body)).await;
    draft.assert_status(201);
    let id = draft.json()["id"].as_str().unwrap().to_string();
    api(
        Method::POST,
        ACME,
        &format!("{base}/{id}/publish"),
        Some(&token),
        None,
    )
    .await
    .assert_status(200);

    let before = (
        count(&pool, tenant, "Customer").await,
        count(&pool, tenant, "Order").await,
    );
    let mark = ai_ledger::mark(&pool).await;
    let message = unique("TRYALL ");
    let res = api(
        Method::POST,
        ACME,
        &format!("{base}/{id}/chat-test-real"),
        Some(&token),
        Some(json!({"session": {}, "message": message})),
    )
    .await;
    res.assert_status(200);
    // published, preview, model, customer, order, display name, needs human
    assert_eq!(
        res.json()["responseText"],
        format!("tried [200, 200, 200, 403, 403, 403, 403]: {message}"),
        "{}",
        res.text
    );
    let sent = stub::call_with_message(&message);
    assert_eq!(sent["botId"], bot, "{sent}");
    assert_eq!(sent["assistantUserId"], person.to_string(), "{sent}");
    assert_eq!(sent["apiUrl"], "http://acme.localhost:3000", "{sent}");
    assert_eq!(sent["waId"], res.json()["sessionId"], "{sent}");

    let m = format!("plain#{message}");
    assert_eq!(
        ai_ledger::since(&pool, "acme", "assistant_test", mark).await,
        [(
            Some("sellium".to_string()),
            Some(person),
            m.clone(),
            900,
            40,
            1230,
            true
        )]
    );
    assert!(
        ai_ledger::since(&pool, "acme", "chat_bot", mark)
            .await
            .iter()
            .all(|s| s.2 != m)
    );
    assert_eq!(
        before,
        (
            count(&pool, tenant, "Customer").await,
            count(&pool, tenant, "Order").await
        )
    );
    forget_bot(&bot).await;
}
