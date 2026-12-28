//! The web chat of a channel (S32): the public channel key, what the page reads by it, and what a
//! visitor sends and reads with it.

use super::*;

const CHANNELS: &str = "/api/v1/admin/integrations/channels";

pub(crate) struct WebLine {
    pub id: String,
    pub key: String,
}

/// A web chat line with one authorized site, so it is open.
pub(crate) async fn web_line(host: &str, token: &str) -> WebLine {
    let body = json!({ "channel": "Web", "displayName": "FAKE web chat" });
    let lines = format!("{CHANNELS}/lines");
    let res = api(Method::POST, host, &lines, token, Some(body)).await;
    res.assert_status(201);
    let line = WebLine {
        id: res.json()["id"].as_str().unwrap().to_string(),
        key: res.json()["externalLineId"].as_str().unwrap().to_string(),
    };
    sites(host, token, &line, &["shop.example.com"]).await;
    line
}

async fn sites(host: &str, token: &str, line: &WebLine, hosts: &[&str]) {
    let path = format!("{CHANNELS}/lines/{}/sites", line.id);
    api(
        Method::PUT,
        host,
        &path,
        token,
        Some(json!({ "sites": hosts })),
    )
    .await
    .assert_status(200);
}

async fn patch(host: &str, token: &str, line: &WebLine, change: Value) {
    let path = format!("{CHANNELS}/lines/{}", line.id);
    api(Method::PATCH, host, &path, token, Some(change))
        .await
        .assert_status(200);
}

fn keyed(key: &str, session: &str, text: &str, name: Option<&str>) -> Value {
    let mut body = json!({ "sessionId": session, "chatInput": text, "channelKey": key });
    if let Some(name) = name {
        body["displayName"] = json!(name);
    }
    body
}

pub(crate) async fn post(host: &str, body: &Value) -> Res {
    send_to(&env("TENANCY_BASE_URL"), host, body, &[]).await
}

async fn read_keyed(host: &str, key: &str, session: &str) -> Res {
    read(host, session, &format!("&channelKey={key}")).await
}

/// `GET /api/chat/channel`: status, `Cache-Control` and body.
async fn page(host: &str, key: &str) -> (u16, String, Value) {
    let url = format!(
        "{}/api/chat/channel?channelKey={key}",
        env("TENANCY_BASE_URL")
    );
    let res = reqwest::Client::new()
        .get(url)
        .header("host", host)
        .send()
        .await
        .unwrap();
    let status = res.status().as_u16();
    let cache = res
        .headers()
        .get("cache-control")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    (status, cache, res.json().await.unwrap_or(Value::Null))
}

async fn not_available(host: &str, key: &str) {
    let (status, cache, body) = page(host, key).await;
    assert_eq!(status, 404, "{body}");
    assert_eq!(body["code"], "CHAT_NOT_AVAILABLE");
    assert_eq!(body["detail"], "El chat no está disponible");
    assert_eq!(cache, "no-store");
    post(host, &keyed(key, &session(), "SILENT hola", Some("Ana")))
        .await
        .assert_problem(404, "CHAT_NOT_AVAILABLE");
    read_keyed(host, key, &session())
        .await
        .assert_problem(404, "CHAT_NOT_AVAILABLE");
}

async fn chat_line(conversation: Uuid) -> (Option<Uuid>, Option<String>, bool) {
    sqlx::query_as(
        "SELECT channel_line_id, display_name, needs_human_intervention \
         FROM console_conversations WHERE id = $1",
    )
    .bind(conversation)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn the_page_reads_the_company_and_the_sites_by_key_on_the_company_host_only() {
    let token = admin(ACME).await;
    let line = web_line(ACME, &token).await;
    let brand = request(
        &env("TENANCY_BASE_URL"),
        Method::GET,
        ACME,
        "/api/v1/auth/brand",
        &[],
        None,
    )
    .await
    .json();
    let (status, cache, body) = page(ACME, &line.key).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(cache, "public, max-age=60");
    assert_eq!(
        body,
        json!({ "brand": brand, "sites": ["shop.example.com"], "open": true, "accentColor": null }),
        "the public brand and nothing wider, never the line or its key"
    );
    sites(ACME, &token, &line, &[]).await;
    let (status, _, body) = page(ACME, &line.key).await;
    assert_eq!(status, 200);
    assert_eq!(
        body,
        json!({ "brand": brand, "sites": [], "open": false, "accentColor": null })
    );
    patch(ACME, &token, &line, json!({ "accentColor": "#0A7C5A" })).await;
    assert_eq!(page(ACME, &line.key).await.2["accentColor"], "#0a7c5a");
    // A closed chat takes no message; what was already said can still be read.
    post(ACME, &keyed(&line.key, &session(), "SILENT x", Some("Ana")))
        .await
        .assert_problem(404, "CHAT_NOT_AVAILABLE");

    not_available(ACME, "web_nobody-has-this-key").await;
    not_available(ACME, "bad%00key").await;
    not_available(GLOBEX, &line.key).await;
    sites(ACME, &token, &line, &["shop.example.com"]).await;
    patch(ACME, &token, &line, json!({ "isActive": false })).await;
    not_available(ACME, &line.key).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn without_the_licence_the_key_answers_like_an_unknown_one() {
    let token = admin(GLOBEX).await;
    let line = web_line(GLOBEX, &token).await;
    let _licence = licence_guard::LicenceGuard::new("globex", "sellium-chat");
    let pool = sql().await;
    sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'sellium-chat'")
        .bind(tenant_id(&pool, GLOBEX).await)
        .execute(&pool)
        .await
        .unwrap();
    not_available(GLOBEX, &line.key).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn a_visitor_gives_a_name_once_and_the_chat_counts_for_its_channel() {
    stub::ensure();
    let token = admin(ACME).await;
    let line = web_line(ACME, &token).await;
    let s = session();
    let long = "a".repeat(81);
    for name in [
        None,
        Some("  "),
        Some("<b>Ana</b>"),
        Some("Ana\u{202e}"),
        Some(&long),
        Some("a\u{61c}b"),
        Some("a\u{2028}b"),
        Some("a\u{2029}b"),
        Some("\u{200b}"),
        Some("\u{3164}"),
        Some("\u{200d}\u{fe0f}"),
        Some("a\u{e0041}"),
    ] {
        let res = post(ACME, &keyed(&line.key, &s, "SILENT hola", name)).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), ["/displayName"], "{name:?}");
    }
    let weak = ["1", "session-1", "00000000-0000-0000-0000-000000000000"];
    for bad in weak {
        let res = post(ACME, &keyed(&line.key, bad, "SILENT hola", Some("Ana"))).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), ["/sessionId"], "{bad}");
        read_keyed(ACME, &line.key, bad)
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    assert!(
        conversations(ACME, &s).await.is_empty(),
        "nothing was stored"
    );

    post(
        ACME,
        &keyed(
            &line.key,
            &s,
            "SILENT hola",
            Some("  Ana Pérez & O'Brien  "),
        ),
    )
    .await
    .assert_status(202);
    post(ACME, &keyed(&line.key, &s, "SILENT otra", None))
        .await
        .assert_status(202);
    let conv = web_conversation(ACME, &s).await.unwrap();
    let id: Uuid = line.id.parse().unwrap();
    assert_eq!(
        chat_line(conv).await,
        (Some(id), Some("Ana Pérez & O'Brien".into()), false)
    );
    let on_line: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM console_messages WHERE conversation_id = $1 AND channel_line_id = $2",
    )
    .bind(conv)
    .bind(id)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(on_line, 2);
    let thread = read_keyed(ACME, &line.key, &s).await;
    thread.assert_status(200);
    assert_eq!(thread.contents(), ["SILENT hola", "SILENT otra"]);
    assert_eq!(thread.messages()[1]["displayName"], "Ana Pérez & O'Brien");

    let list = api(Method::GET, ACME, CHANNELS, &token, None).await.json();
    let figures = list["figures"].as_array().unwrap();
    let mine = figures
        .iter()
        .find(|f| f["lineId"] == line.id.as_str())
        .unwrap();
    assert_eq!(mine["conversationsThisMonth"], 1);
    assert_eq!(mine["unanswered"], 1);
    assert!(mine["lastCustomerMessageAt"].is_string());
    let latest = api(
        Method::GET,
        ACME,
        &format!("{CHANNELS}/lines/{}/messages", line.id),
        &token,
        None,
    )
    .await
    .json();
    assert_eq!(latest["messages"][0]["sender"], "Ana Pérez & O'Brien");
    assert_eq!(latest["messages"].as_array().unwrap().len(), 2);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn each_web_channel_has_its_own_responder() {
    // Real names stay: accents, apostrophes, emoji joined by ZWJ.
    let real = web_line(ACME, &admin(ACME).await).await;
    for name in ["José Núñez", "D’Angelo O'Brien", "👩\u{200d}💻 Zoë", "李"] {
        post(
            ACME,
            &keyed(&real.key, &session(), "SILENT hola", Some(name)),
        )
        .await
        .assert_status(202);
    }
    stub::ensure();
    let token = admin(ACME).await;
    let (bot, people) = (web_line(ACME, &token).await, web_line(ACME, &token).await);
    patch(ACME, &token, &people, json!({ "responder": "people" })).await;

    let s = session();
    let res = post(ACME, &keyed(&people.key, &s, "hola", Some("Ana"))).await;
    res.assert_status(202);
    assert_eq!(res.json()["humanInTheLoop"], true);
    let conv = web_conversation(ACME, &s).await.unwrap();
    assert!(chat_line(conv).await.2, "it waits for a person");
    assert!(bot_jobs(conv).await.is_empty());

    let s = session();
    let res = post(ACME, &keyed(&bot.key, &s, "hola", Some("Ana"))).await;
    assert_eq!(res.json()["humanInTheLoop"], false);
    let conv = web_conversation(ACME, &s).await.unwrap();
    wait_for_bot_job_done(conv).await;
    assert_eq!(
        read_keyed(ACME, &bot.key, &s).await.authors(),
        ["client", "bot"]
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn a_session_belongs_to_the_channel_it_started_on() {
    stub::ensure();
    let token = admin(ACME).await;
    let (mine, other) = (web_line(ACME, &token).await, web_line(ACME, &token).await);
    let s = session();
    post(ACME, &keyed(&mine.key, &s, "SILENT mio", Some("Ana")))
        .await
        .assert_status(202);
    let conv = web_conversation(ACME, &s).await.unwrap();
    let before = stored(conv).await;

    for body in [
        keyed(&other.key, &s, "SILENT intruso", Some("Eve")),
        body(&s, "SILENT sin clave"),
    ] {
        post(ACME, &body)
            .await
            .assert_problem(409, "CHAT_SESSION_UNAVAILABLE");
    }
    assert_eq!(stored(conv).await, before);
    let empty = json!({ "messages": [], "nextCursor": null, "latestCursor": null });
    assert_eq!(read_keyed(ACME, &other.key, &s).await.json(), empty);
    assert_eq!(read(ACME, &s, "").await.json(), empty);

    // A chat started without a key is not opened by one.
    let legacy = session();
    post(ACME, &body(&legacy, "SILENT vieja"))
        .await
        .assert_status(202);
    post(ACME, &keyed(&mine.key, &legacy, "SILENT x", Some("Ana")))
        .await
        .assert_problem(409, "CHAT_SESSION_UNAVAILABLE");
    assert_eq!(read_keyed(ACME, &mine.key, &legacy).await.json(), empty);
    let old = web_conversation(ACME, &legacy).await.unwrap();
    assert_eq!(stored(old).await.len(), 1);
    assert_eq!(chat_line(old).await.0, None);

    // Disconnected: no new message, and the history comes back with the channel.
    patch(ACME, &token, &mine, json!({ "isActive": false })).await;
    post(ACME, &keyed(&mine.key, &s, "SILENT apagado", None))
        .await
        .assert_problem(404, "CHAT_NOT_AVAILABLE");
    assert_eq!(stored(conv).await, before);
    patch(ACME, &token, &mine, json!({ "isActive": true })).await;
    assert_eq!(
        read_keyed(ACME, &mine.key, &s).await.contents(),
        ["SILENT mio"]
    );
}
