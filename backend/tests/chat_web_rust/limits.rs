//! Abuse limits (D59) on the limits server (`LIMITS_BASE_URL`): per-IP and per-session budgets for
//! sending and reading, 429 with `Retry-After`, nothing stored when refused. `run-rust.sh` starts
//! that server with `WEB_CHAT_SEND_IP_MAX=6 WEB_CHAT_SEND_SESSION_MAX=3 WEB_CHAT_READ_IP_MAX=5
//! WEB_CHAT_READ_SESSION_MAX=3` (60 s window) and this machine as a trusted proxy: each test picks
//! its own client IP through `X-Forwarded-For`, so budgets never overlap.

use super::*;

const SEND_IP_MAX: usize = 6;
const SEND_SESSION_MAX: usize = 3;
const READ_IP_MAX: usize = 5;
const READ_SESSION_MAX: usize = 3;
const WINDOW_SECS: u64 = 60;

fn limits() -> String {
    env("LIMITS_BASE_URL")
}

/// An address nobody else in this run uses.
fn fresh_ip() -> String {
    let b = Uuid::now_v7().into_bytes();
    format!("10.{}.{}.{}", b[13], b[14], b[15])
}

fn from(ip: &str) -> Vec<(&'static str, String)> {
    vec![("x-forwarded-for", ip.to_string())]
}

async fn send_from(ip: &str, session: &str, text: &str) -> Res {
    send_to(&limits(), ACME, &body(session, text), &from(ip)).await
}

async fn read_as(ip: &str, session: &str) -> Res {
    read_from(&limits(), ACME, session, "", &from(ip)).await
}

fn assert_limited(res: &Res) {
    res.assert_problem(429, "RATE_LIMITED");
    let secs: u64 = res
        .retry_after
        .as_deref()
        .expect("Retry-After header")
        .parse()
        .expect("Retry-After is whole seconds");
    assert!(
        (1..=WINDOW_SECS).contains(&secs),
        "Retry-After {secs} not in 1..={WINDOW_SECS}"
    );
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn a_session_over_its_send_budget_gets_429_with_retry_after_and_nothing_is_stored() {
    stub::ensure(); // the bot jobs of the accepted sends need the stand-in n8n
    let s = session();
    // a different client IP each time: only the per-session budget can refuse
    for i in 0..SEND_SESSION_MAX {
        send_from(&fresh_ip(), &s, &format!("SILENT m{i}"))
            .await
            .assert_status(202);
    }
    let conv = web_conversation(ACME, &s).await.unwrap();
    let before = stored(conv).await;
    assert_eq!(before.len(), SEND_SESSION_MAX);

    let res = send_from(&fresh_ip(), &s, "SILENT excedido").await;
    assert_limited(&res);
    assert_eq!(
        stored(conv).await,
        before,
        "the refused message was not stored"
    );
    assert!(!stored(conv).await.iter().any(|m| m.1.contains("excedido")));

    // Another session of the same tenant is unaffected, and so is reading this one.
    send_from(&fresh_ip(), &session(), "SILENT otra sesion")
        .await
        .assert_status(202);
    read_as(&fresh_ip(), &s).await.assert_status(200);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn an_ip_over_its_send_budget_gets_429_whatever_the_session_and_nothing_is_stored() {
    stub::ensure();
    let ip = fresh_ip();
    for _ in 0..SEND_IP_MAX {
        send_from(&ip, &session(), "SILENT uno")
            .await
            .assert_status(202);
    }
    let refused = session();
    let res = send_from(&ip, &refused, "SILENT excedido").await;
    assert_limited(&res);
    assert!(
        conversations(ACME, &refused).await.is_empty(),
        "no conversation was created by the refused send"
    );
    // another address is unaffected
    send_from(&fresh_ip(), &refused, "SILENT ahora si")
        .await
        .assert_status(202);
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn invalid_requests_spend_the_ip_budget_too() {
    stub::ensure();
    let ip = fresh_ip();
    for _ in 0..SEND_IP_MAX {
        send_from(&ip, &session(), "")
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    let s = session();
    assert_limited(&send_from(&ip, &s, "SILENT valido").await);
    assert!(conversations(ACME, &s).await.is_empty());
}

#[tokio::test]
#[ignore = "requires LIMITS_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn reads_are_limited_per_ip_and_per_session_and_never_create_anything() {
    let ip = fresh_ip();
    for _ in 0..READ_IP_MAX {
        read_as(&ip, &session()).await.assert_status(200);
    }
    assert_limited(&read_as(&ip, &session()).await);

    let s = session();
    for _ in 0..READ_SESSION_MAX {
        read_as(&fresh_ip(), &s).await.assert_status(200);
    }
    assert_limited(&read_as(&fresh_ip(), &s).await);
    // polling never creates a conversation, limited or not
    assert!(conversations(ACME, &s).await.is_empty());
    // another session from a fresh address still reads
    read_as(&fresh_ip(), &session()).await.assert_status(200);
}

/// New conversations of one web channel from one address in an hour; how many of them the
/// assistant takes; how many messages of one conversation it takes in an hour.
const NEW_PER_ADDRESS: usize = 10;
const NEW_ASSISTED_PER_CHANNEL: usize = 300;
const ASSISTED_MESSAGES: usize = 60;

fn with_key(key: &str, session: &str) -> Value {
    json!({ "sessionId": session, "chatInput": "SILENT nuevo", "channelKey": key,
            "displayName": "Ana" })
}

/// A web channel nobody else uses, attended by people so no bot job is queued.
async fn quiet_line() -> keyed::WebLine {
    let token = admin(ACME).await;
    let line = keyed::web_line(ACME, &token).await;
    let path = format!("/api/v1/admin/integrations/channels/lines/{}", line.id);
    api(
        Method::PATCH,
        ACME,
        &path,
        &token,
        Some(json!({ "responder": "people" })),
    )
    .await
    .assert_status(200);
    line
}

fn assert_new_limited(res: &Res) {
    res.assert_problem(429, "RATE_LIMITED");
    let secs: u64 = res.retry_after.as_deref().unwrap().parse().unwrap();
    assert!((1..=3600).contains(&secs), "Retry-After {secs}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn one_address_opens_a_bounded_number_of_conversations_on_a_channel() {
    let line = quiet_line().await;
    let first = session();
    for i in 0..NEW_PER_ADDRESS {
        let s = if i == 0 { first.clone() } else { session() };
        keyed::post(ACME, &with_key(&line.key, &s))
            .await
            .assert_status(202);
    }
    let refused = session();
    assert_new_limited(&keyed::post(ACME, &with_key(&line.key, &refused)).await);
    assert!(conversations(ACME, &refused).await.is_empty());
    // A conversation that already exists is not a new one.
    keyed::post(ACME, &with_key(&line.key, &first))
        .await
        .assert_status(202);
    let other = quiet_line().await;
    keyed::post(ACME, &with_key(&other.key, &session()))
        .await
        .assert_status(202);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, LIMITS_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn past_the_channel_threshold_new_chats_are_taken_but_wait_for_a_person() {
    stub::ensure();
    let line = quiet_line().await;
    let open = |s: String| {
        let body = with_key(&line.key, &s);
        async move { send_to(&limits(), ACME, &body, &from(&fresh_ip())).await }
    };
    // Spent while people attend the channel, so no bot job is queued for them.
    for _ in 0..NEW_ASSISTED_PER_CHANNEL {
        open(session()).await.assert_status(202);
    }
    responder(&line, "assistant").await;

    let s = session();
    let res = open(s.clone()).await;
    res.assert_status(202);
    assert_eq!(res.json()["humanInTheLoop"], true);
    let conv = web_conversation(ACME, &s).await.unwrap();
    assert!(waits(conv).await);
    assert!(bot_jobs(conv).await.is_empty(), "no AI spend");
    let res = keyed::post(ACME, &with_key(&line.key, &s)).await;
    assert_eq!(res.json()["humanInTheLoop"], true);
    assert!(bot_jobs(conv).await.is_empty());

    // A person hands it to the assistant.
    hand_back(conv).await;
    let res = keyed::post(ACME, &with_key(&line.key, &s)).await;
    assert_eq!(res.json()["humanInTheLoop"], false, "{}", res.text);
    wait_for_bot_job_done(conv).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn one_conversation_sends_the_assistant_a_bounded_number_of_messages_an_hour() {
    stub::ensure();
    let line = keyed::web_line(ACME, &admin(ACME).await).await;
    let s = session();
    let keyed_message = with_key(&line.key, &s);
    for i in 0..ASSISTED_MESSAGES {
        let res = keyed::post(ACME, &keyed_message).await;
        res.assert_status(202);
        assert_eq!(res.json()["humanInTheLoop"], false, "message {i}");
    }
    let res = keyed::post(ACME, &keyed_message).await;
    res.assert_status(202);
    assert_eq!(res.json()["humanInTheLoop"], true);
    let conv = web_conversation(ACME, &s).await.unwrap();
    assert!(waits(conv).await);
    assert_eq!(stored(conv).await.iter().filter(|m| m.2).count(), 61);
    // Handed back, it has a budget again.
    hand_back(conv).await;
    let res = keyed::post(ACME, &keyed_message).await;
    assert_eq!(res.json()["humanInTheLoop"], false, "{}", res.text);
    wait_for_bot_job_done(conv).await;

    // Without a channel key there is no such bound.
    let legacy = session();
    for _ in 0..=ASSISTED_MESSAGES {
        let res = send(ACME, &legacy, "SILENT vieja", None).await;
        assert_eq!(res.json()["humanInTheLoop"], false, "{}", res.text);
    }
    wait_for_bot_job_done(web_conversation(ACME, &legacy).await.unwrap()).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, LIMITS_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_channel_read_is_limited_per_address() {
    let line = quiet_line().await;
    let path = format!("/api/chat/channel?channelKey={}", line.key);
    let (ip, other) = (fresh_ip(), fresh_ip());
    let get = |ip: String| {
        let path = path.clone();
        async move { request(&limits(), Method::GET, ACME, &path, &from(&ip), None).await }
    };
    for _ in 0..READ_IP_MAX {
        get(ip.clone()).await.assert_status(200);
    }
    assert_limited(&get(ip.clone()).await);
    get(other).await.assert_status(200);
    // Its own budget: reading messages is not spent by it.
    read_as(&ip, &session()).await.assert_status(200);
}

async fn responder(line: &keyed::WebLine, who: &str) {
    let path = format!("/api/v1/admin/integrations/channels/lines/{}", line.id);
    let change = json!({ "responder": who });
    api(Method::PATCH, ACME, &path, &admin(ACME).await, Some(change))
        .await
        .assert_status(200);
}

async fn waits(conversation: Uuid) -> bool {
    sqlx::query_scalar("SELECT needs_human_intervention FROM console_conversations WHERE id = $1")
        .bind(conversation)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// The console's «Descartar»: the chat goes back to the assistant.
async fn hand_back(conversation: Uuid) {
    let path = format!("/api/chat/conversations/{conversation}/discard");
    api(Method::POST, ACME, &path, &admin(ACME).await, None)
        .await
        .assert_status(200);
}
