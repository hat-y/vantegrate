//! The bot job: HITL routing, debounced bursts, the stored reply and its outbox row, needs-human,
//! retries, and the n8n tool routes (display-name, needs-human) behind the provider gate.

use super::*;

async fn outbox(conversation: Uuid) -> Vec<(String, String, i32, String)> {
    sqlx::query_as(
        "SELECT o.status, o.channel, o.attempts, m.text FROM chat_outbound_messages o \
         JOIN console_messages m ON m.id = o.message_id WHERE o.conversation_id = $1 ORDER BY o.created_at",
    )
    .bind(conversation)
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

async fn set_flags(conversation: Uuid, hitl: bool, needs_human: bool) {
    sqlx::query(
        "UPDATE console_conversations SET is_human_in_the_loop = $2, needs_human_intervention = $3 WHERE id = $1",
    )
    .bind(conversation)
    .bind(hitl)
    .bind(needs_human)
    .execute(&sql().await)
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_burst_of_three_messages_is_one_bot_call_with_the_joined_text() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let ids = [wamid(), wamid(), wamid()];
    let texts = ["hola", "quería saber", "el precio del modelo X"];
    for (id, text) in ids.iter().zip(texts) {
        deliver(ACME, &inbound(&line, &wa, id, text, "Gabi"))
            .await
            .assert_status(200);
    }
    let conv = conversation(ACME, &wa).await.unwrap();
    // the three arrived inside the window: one open batch holding all of them
    assert_eq!(
        bot_jobs(conv.id).await,
        vec![("pending".to_string(), 0, None, 3)]
    );

    wait_for_bot_message(conv.id).await;
    let calls = stub::calls_for(&conv.id.to_string());
    assert_eq!(calls.len(), 1, "one bot call for the burst");
    let mut sent = calls[0].clone();
    let body = sent.as_object_mut().unwrap();
    assert!(
        body.remove("turnPass")
            .and_then(|p| p.as_str().map(|p| p.starts_with("vtp1.")))
            .unwrap_or_default()
    );
    assert_eq!(
        body.remove("apiUrl"),
        Some(json!("http://acme.localhost:3000"))
    );
    // The company's choice of person and assistant (turns.rs says which values).
    assert!(body.remove("assistantUserId").is_some());
    assert!(body.remove("botId").is_some());
    assert_eq!(
        stub::bearers_for(&conv.id.to_string()),
        [Some(format!("Bearer {}", env("N8N_WEBHOOK_TOKEN")))]
    );
    assert_eq!(
        sent,
        json!({
            "waId": wa,
            "displayName": "Gabi",
            "wamids": ids,
            "userMsg": "hola\nquería saber\nel precio del modelo X",
            "adjuntos": [],
            "businessPhoneNumberId": line,
            "channel": "Whatsapp",
            "conversationId": conv.id,
            "tenant": "acme",
            "entorno": "prod",
        })
    );

    // the reply is a stored `bot` message and one pending outbox row for T66
    let stored = messages(conv.id).await;
    assert_eq!(stored.len(), 4);
    assert_eq!(
        stored[3],
        (
            "echo: hola\nquería saber\nel precio del modelo X".to_string(),
            false,
            "bot".to_string(),
            None
        )
    );
    assert_eq!(
        outbox(conv.id).await,
        vec![(
            "pending".to_string(),
            "Whatsapp".to_string(),
            0,
            "echo: hola\nquería saber\nel precio del modelo X".to_string()
        )],
        "only the bot reply is queued for delivery, never the inbound messages"
    );
    wait_until("the job to finish", 10, || async {
        bot_jobs(conv.id).await[0].0 == "done"
    })
    .await;
    assert_eq!(stub::calls_for(&conv.id.to_string()).len(), 1);
}

const BOT_ENV: &str = "/api/v1/admin/settings/bot-environment";

async fn bot_environment(host: &str, token: &str) -> String {
    let res = api(Method::GET, host, BOT_ENV, Some(token), None).await;
    res.assert_status(200);
    res.json()["environment"].as_str().unwrap().to_string()
}

async fn set_bot_environment(host: &str, token: &str, environment: &str) {
    let body = json!({ "environment": environment });
    api(Method::PUT, host, BOT_ENV, Some(token), Some(body))
        .await
        .assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_bot_call_carries_the_tenants_entorno() {
    let line = new_line(ACME).await;
    let token = admin(ACME).await;
    let original = bot_environment(ACME, &token).await;

    set_bot_environment(ACME, &token, "dev").await;
    let (wa_dev, wa_prod) = (wa_id(), wa_id());
    let dev = first_message(ACME, &line, &wa_dev, "SILENT hola dev").await;
    wait_until("the dev bot call", 30, || async {
        !stub::calls_for(&dev.id.to_string()).is_empty()
    })
    .await;
    // changing it between calls changes the next call: it is read per job, not cached
    set_bot_environment(ACME, &token, "prod").await;
    let prod = first_message(ACME, &line, &wa_prod, "SILENT hola prod").await;
    wait_until("the prod bot call", 30, || async {
        !stub::calls_for(&prod.id.to_string()).is_empty()
    })
    .await;
    set_bot_environment(ACME, &token, &original).await; // shared tenant: restore

    assert_eq!(stub::calls_for(&dev.id.to_string())[0]["entorno"], "dev");
    assert_eq!(stub::calls_for(&prod.id.to_string())[0]["entorno"], "prod");
    assert_eq!(bot_environment(ACME, &token).await, original);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_conversation_in_human_control_gets_no_bot_job() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "primera").await;
    wait_for_bot_message(conv.id).await;
    wait_until("the job to finish", 10, || async {
        bot_jobs(conv.id).await[0].0 == "done"
    })
    .await;
    let (jobs, calls, outbox_rows) = (
        bot_jobs(conv.id).await.len(),
        stub::calls_for(&conv.id.to_string()).len(),
        outbox(conv.id).await.len(),
    );

    // a human takes the conversation: the message is stored for them, the bot is not woken
    set_flags(conv.id, true, false).await;
    deliver(
        ACME,
        &inbound(&line, &wa, &wamid(), "segunda con humano", "Cliente"),
    )
    .await
    .assert_status(200);
    // needs-human (the bot asked for a person earlier) is the same
    set_flags(conv.id, false, true).await;
    deliver(
        ACME,
        &inbound(&line, &wa, &wamid(), "tercera con alerta", "Cliente"),
    )
    .await
    .assert_status(200);

    let texts: Vec<String> = messages(conv.id)
        .await
        .into_iter()
        .filter(|m| m.1)
        .map(|m| m.0)
        .collect();
    assert_eq!(
        texts,
        ["primera", "segunda con humano", "tercera con alerta"]
    );
    assert_eq!(bot_jobs(conv.id).await.len(), jobs, "no new job");
    tokio::time::sleep(std::time::Duration::from_secs(4)).await; // the window (2 s) and a poll
    assert_eq!(
        stub::calls_for(&conv.id.to_string()).len(),
        calls,
        "the bot was not called"
    );
    assert_eq!(
        outbox(conv.id).await.len(),
        outbox_rows,
        "nothing queued for delivery"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_human_who_takes_over_while_the_bot_answers_wins() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "SLOW pregunta").await;
    wait_until("the bot call", 15, || async {
        !stub::calls_for(&conv.id.to_string()).is_empty()
    })
    .await;
    set_flags(conv.id, true, false).await; // while the stub sleeps 2.5 s
    wait_until("the job to finish", 15, || async {
        bot_jobs(conv.id)
            .await
            .first()
            .is_some_and(|j| j.0 == "done")
    })
    .await;

    assert!(
        messages(conv.id).await.iter().all(|m| m.2 != "bot"),
        "the reply was dropped"
    );
    assert!(outbox(conv.id).await.is_empty());
    assert!(conversation(ACME, &wa).await.unwrap().hitl);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn needs_human_from_the_bot_sets_the_flag_and_the_event() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "NEEDS_HUMAN quiero un asesor").await;
    wait_until("the needs-human flag", 30, || async {
        conversation(ACME, &wa).await.unwrap().needs_human
    })
    .await;

    let events: Vec<(String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT event_type, event_detail, new_value FROM console_events WHERE conversation_id = $1",
    )
    .bind(conv.id)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    assert_eq!(
        events,
        vec![(
            "InterventionRequest".to_string(),
            Some("el cliente pidió un asesor".to_string()),
            Some("NeedsHumanIntervention".to_string())
        )]
    );
    // the bot's own words still go out; the intervention note stays in the thread only
    assert_eq!(
        outbox(conv.id).await,
        vec![(
            "pending".to_string(),
            "Whatsapp".to_string(),
            0,
            "Te paso con una persona".to_string()
        )]
    );
    let note = messages(conv.id)
        .await
        .into_iter()
        .find(|m| m.2 == "system")
        .expect("thread note");
    assert_eq!(
        note.0,
        "En este momento se requirió intervención humana. Motivo: el cliente pidió un asesor"
    );
    assert_eq!(count("chat_outbound_messages", conv.id).await, 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_silent_bot_stores_nothing() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "SILENT").await;
    wait_until("the job to finish", 30, || async {
        bot_jobs(conv.id)
            .await
            .first()
            .is_some_and(|j| j.0 == "done")
    })
    .await;
    assert_eq!(stub::calls_for(&conv.id.to_string()).len(), 1);
    assert_eq!(messages(conv.id).await.len(), 1);
    assert!(outbox(conv.id).await.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_failing_bot_is_retried_by_the_runner_and_stores_nothing() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "FAIL500 por favor").await;
    wait_until("the first failed attempt", 30, || async {
        bot_jobs(conv.id)
            .await
            .first()
            .is_some_and(|j| j.1 >= 1 && j.2.is_some())
    })
    .await;
    let job = bot_jobs(conv.id).await.remove(0);
    assert_eq!(job.0, "pending", "back to pending for a retry with backoff");
    assert!(
        job.2.unwrap().contains("n8n"),
        "the error names the upstream"
    );
    assert_eq!(messages(conv.id).await.len(), 1);
    assert!(outbox(conv.id).await.is_empty());
}

// ---- n8n tool routes ---------------------------------------------------------------------------

pub(crate) fn gate_headers(body: &[u8]) -> Vec<(&'static str, String)> {
    let ts = now_secs();
    let key = env("N8N_PROVIDER_HMAC_KEY");
    let raw: Vec<u8> = (0..key.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&key[i..i + 2], 16).unwrap())
        .collect();
    let mut mac = Hmac::<Sha256>::new_from_slice(&raw).unwrap();
    mac.update(body);
    let sig: String = mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    vec![
        (
            "authorization",
            format!("Bearer {}", env("N8N_PROVIDER_TOKEN")),
        ),
        ("x-webhook-timestamp", ts.to_string()),
        ("x-webhook-signature", format!("t={ts},v1={sig}")),
    ]
}

async fn tool(method: Method, path: &str, body: Value, signed: bool) -> Res {
    let bytes = serde_json::to_vec(&body).unwrap();
    let headers = if signed {
        gate_headers(&bytes)
    } else {
        Vec::new()
    };
    request(
        &env("TENANCY_BASE_URL"),
        method,
        ACME,
        path,
        &headers,
        Some(bytes),
    )
    .await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_display_name_tool_renames_by_session_key_behind_the_provider_gate() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "SILENT hola").await;
    let body = json!({ "manyChatId": without_nine(&wa), "channel": "Whatsapp", "displayName": "  Nombre Nuevo " });

    let res = tool(Method::POST, "/api/chat/display-name", body.clone(), false).await;
    assert_eq!(res.status.as_u16(), 401, "{}", res.text);
    assert_eq!(
        conversation(ACME, &wa)
            .await
            .unwrap()
            .display_name
            .as_deref(),
        Some("Cliente")
    );

    // the number may come with or without the 9, POST or PATCH
    let res = tool(Method::POST, "/api/chat/display-name", body.clone(), true).await;
    res.assert_status(200);
    assert_eq!(
        res.json(),
        json!({ "id": conv.id, "displayName": "Nombre Nuevo" })
    );
    assert_eq!(
        conversation(ACME, &wa)
            .await
            .unwrap()
            .display_name
            .as_deref(),
        Some("Nombre Nuevo")
    );
    let again = json!({ "manyChatId": wa, "channel": "Whatsapp", "displayName": "Otro" });
    tool(Method::PATCH, "/api/chat/display-name", again, true)
        .await
        .assert_status(200);

    let unknown = json!({ "manyChatId": wa_id(), "channel": "Whatsapp", "displayName": "X" });
    let res = tool(Method::POST, "/api/chat/display-name", unknown, true).await;
    assert_eq!(res.json()["code"], "CONVERSATION_NOT_FOUND", "{}", res.text);
    let extra = json!({ "manyChatId": wa, "displayName": "X", "surprise": 1 });
    tool(Method::POST, "/api/chat/display-name", extra, true)
        .await
        .assert_status(400);
    let blank = json!({ "manyChatId": wa, "channel": "Whatsapp", "displayName": "   " });
    let res = tool(Method::POST, "/api/chat/display-name", blank, true).await;
    assert_eq!(res.status.as_u16(), 400, "{}", res.text);
    assert_eq!(res.json()["errors"][0]["pointer"], "/displayName");
    assert_eq!(
        conversation(ACME, &wa)
            .await
            .unwrap()
            .display_name
            .as_deref(),
        Some("Otro")
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_needs_human_tool_flags_the_conversation_behind_the_provider_gate() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "SILENT hola").await;
    wait_until("the job to finish", 30, || async {
        bot_jobs(conv.id)
            .await
            .first()
            .is_some_and(|j| j.0 == "done")
    })
    .await;
    let body = json!({ "manyChatId": wa, "channel": "Whatsapp", "errorSummary": "no encuentro el pedido" });

    let res = tool(Method::POST, "/api/chat/needs-human", body.clone(), false).await;
    assert_eq!(res.status.as_u16(), 401, "{}", res.text);
    assert!(!conversation(ACME, &wa).await.unwrap().needs_human);
    assert_eq!(count("console_events", conv.id).await, 0);

    let res = tool(Method::POST, "/api/chat/needs-human", body, true).await;
    res.assert_status(200);
    assert_eq!(
        res.json(),
        json!({ "id": conv.id, "needsHumanIntervention": true })
    );
    assert!(conversation(ACME, &wa).await.unwrap().needs_human);
    let detail: String = sqlx::query_scalar(
        "SELECT event_detail FROM console_events WHERE conversation_id = $1 AND event_type = 'InterventionRequest'",
    )
    .bind(conv.id)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(detail, "no encuentro el pedido");
    let stored_reason: Option<String> =
        sqlx::query_scalar("SELECT escalation_reason FROM console_conversations WHERE id = $1")
            .bind(conv.id)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(stored_reason.as_deref(), Some("no encuentro el pedido"));

    let unknown = json!({ "manyChatId": wa_id(), "channel": "Whatsapp", "errorSummary": "x" });
    let res = tool(Method::PATCH, "/api/chat/needs-human", unknown, true).await;
    assert_eq!(res.json()["code"], "CONVERSATION_NOT_FOUND", "{}", res.text);
    let missing = json!({ "manyChatId": wa, "channel": "Whatsapp" });
    tool(Method::POST, "/api/chat/needs-human", missing, true)
        .await
        .assert_status(400);
    let bad_channel = json!({ "manyChatId": wa, "channel": "Fax", "errorSummary": "x" });
    let res = tool(Method::POST, "/api/chat/needs-human", bad_channel, true).await;
    assert_eq!(res.status.as_u16(), 400, "{}", res.text);
}

/// The debounce window the server under test runs with (`run-rust.sh` sets 2000 ms).
fn batch_window() -> std::time::Duration {
    let ms = std::env::var("CHAT_BATCH_WINDOW_MS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(2000);
    std::time::Duration::from_millis(ms)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_debounce_window_batches_what_arrives_inside_it_and_splits_what_arrives_after() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let window = batch_window();
    let ids = [wamid(), wamid(), wamid(), wamid()];
    let texts = ["uno", "dos", "tres", "cuatro"];

    let started = std::time::Instant::now();
    let mut conv_id = None;
    for (id, text) in ids.iter().zip(texts).take(3) {
        deliver(ACME, &inbound(&line, &wa, id, text, "Debo"))
            .await
            .assert_status(200);
        conv_id = Some(conversation(ACME, &wa).await.unwrap().id);
    }
    let conv = conv_id.unwrap();
    let key = conv.to_string();
    assert!(
        started.elapsed() < window,
        "the three deliveries must fit in the window ({:?} of {window:?}) for this test to mean anything",
        started.elapsed()
    );
    // inside the window: nothing was sent to the bot, one open batch holds all three
    assert!(
        stub::calls_for(&key).is_empty(),
        "no call before the window closes"
    );
    assert_eq!(
        bot_jobs(conv).await,
        vec![("pending".to_string(), 0, None, 3)]
    );

    wait_until("the first bot call", 30, || async {
        !stub::calls_for(&key).is_empty()
    })
    .await;
    // the window opened at the first message: the call cannot have happened sooner
    assert!(
        started.elapsed() >= window,
        "the bot was called after {:?}, before the {window:?} window closed",
        started.elapsed()
    );
    let calls = stub::calls_for(&key);
    assert_eq!(calls.len(), 1, "one call for the three: {calls:?}");
    assert_eq!(calls[0]["wamids"], json!(&ids[..3]));
    assert_eq!(calls[0]["userMsg"], "uno\ndos\ntres");

    // the window is closed (its job was claimed): the fourth message opens a new one
    wait_until("the first job to finish", 15, || async {
        bot_jobs(conv).await.first().is_some_and(|j| j.0 == "done")
    })
    .await;
    deliver(ACME, &inbound(&line, &wa, &ids[3], texts[3], "Debo"))
        .await
        .assert_status(200);
    wait_until("the second bot call", 30, || async {
        stub::calls_for(&key).len() >= 2
    })
    .await;
    tokio::time::sleep(window + std::time::Duration::from_secs(1)).await;
    let calls = stub::calls_for(&key);
    assert_eq!(calls.len(), 2, "{calls:?}");
    assert_eq!(calls[1]["wamids"], json!([&ids[3]]));
    assert_eq!(calls[1]["userMsg"], "cuatro");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_needs_human_tool_without_the_provider_credential_is_401_and_changes_nothing() {
    let line = new_line(ACME).await;
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "SILENT hola").await;
    wait_until("the job to finish", 30, || async {
        bot_jobs(conv.id)
            .await
            .first()
            .is_some_and(|j| j.0 == "done")
    })
    .await;
    let body = json!({ "manyChatId": wa, "channel": "Whatsapp", "errorSummary": "sin credencial" });
    let bytes = serde_json::to_vec(&body).unwrap();
    let full = gate_headers(&bytes);

    let attempts: Vec<(&str, Vec<(&str, String)>)> = vec![
        ("no credential at all", Vec::new()),
        (
            "signature without the bearer token",
            full.iter()
                .filter(|h| h.0 != "authorization")
                .cloned()
                .collect(),
        ),
        (
            "bearer token without the signature",
            full.iter()
                .filter(|h| h.0 == "authorization")
                .cloned()
                .collect(),
        ),
        (
            "a wrong bearer token",
            full.iter()
                .map(|h| match h.0 {
                    "authorization" => ("authorization", "Bearer not-the-token".to_string()),
                    _ => h.clone(),
                })
                .collect(),
        ),
    ];
    for (what, headers) in attempts {
        for method in [Method::POST, Method::PATCH] {
            let res = request(
                &env("TENANCY_BASE_URL"),
                method.clone(),
                ACME,
                "/api/chat/needs-human",
                &headers,
                Some(bytes.clone()),
            )
            .await;
            assert_eq!(res.status.as_u16(), 401, "{what} {method}: {}", res.text);
            assert!(
                !conversation(ACME, &wa).await.unwrap().needs_human,
                "{what} {method}: the flag changed"
            );
            assert_eq!(count("console_events", conv.id).await, 0, "{what} {method}");
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_answer_of_the_bot_is_a_spend_of_sellium_with_the_cost_only_if_it_says_it() {
    let line = new_line(ACME).await;
    let pool = sql().await;
    let mark = ai_ledger::mark(&pool).await;
    let model = format!("USAGE-{}", wa_id());
    let told = first_message(ACME, &line, &wa_id(), &model).await;
    wait_for_bot_message(told.id).await;
    let silent = first_message(ACME, &line, &wa_id(), "hola").await;
    wait_for_bot_message(silent.id).await;

    let spent = ai_ledger::since(&pool, "acme", "chat_bot", mark).await;
    let app = || Some("sellium".to_string());
    let reported = (app(), None, model, 900, 40, 1230, true);
    assert_eq!(
        spent.iter().filter(|s| **s == reported).count(),
        1,
        "{spent:?}"
    );
    let untold = (app(), None, "unknown".to_string(), 0, 0, 0, false);
    assert!(spent.contains(&untold), "{spent:?}");
}

const CAP_REASON: &str = "Se llegó al tope mensual de IA de Sellium: el asistente no contesta hasta el mes próximo o hasta que un administrador amplíe el tope.";

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn selliums_own_cap_hands_the_chat_to_a_person_once_without_calling_the_bot() {
    let line = new_line(ACME).await;
    let pool = sql().await;
    ai_caps::app_cap(&pool, "acme", "sellium", 0, "pause").await;
    let mark = ai_ledger::mark(&pool).await;
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "hola").await;
    wait_until("the chat needs a person", 30, || async {
        conversation(ACME, &wa).await.unwrap().needs_human
    })
    .await;
    deliver(ACME, &inbound(&line, &wa, &wamid(), "sigo acá", "Ana"))
        .await
        .assert_status(200);
    wait_until("the second message", 30, || async {
        messages(conv.id).await.iter().any(|m| m.0 == "sigo acá")
    })
    .await;
    let notes: Vec<String> = messages(conv.id)
        .await
        .into_iter()
        .filter(|m| !m.1)
        .map(|m| m.0)
        .collect();
    assert_eq!(
        notes,
        [format!(
            "En este momento se requirió intervención humana. Motivo: {CAP_REASON}"
        )]
    );
    assert!(bot_jobs(conv.id).await.iter().all(|j| j.0 != "pending"));
    assert!(stub::calls_for(&conv.id.to_string()).is_empty());
    assert!(
        ai_ledger::since(&pool, "acme", "chat_bot", mark)
            .await
            .is_empty()
    );
    ai_caps::forget(&pool, "acme").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CHAT_STUB_ADDR"]
async fn neither_the_general_cap_nor_a_warning_cap_silences_the_bot() {
    let line = new_line(ACME).await;
    let pool = sql().await;
    ai_caps::general_cap(&pool, "acme", 0, "pause").await;
    ai_caps::app_cap(&pool, "acme", "sellium", 0, "warn").await;
    ai_caps::app_cap(&pool, "acme", "arconte", 0, "pause").await;
    let wa = wa_id();
    let conv = first_message(ACME, &line, &wa, "hola").await;
    wait_for_bot_message(conv.id).await;
    assert!(!conversation(ACME, &wa).await.unwrap().needs_human);
    assert_eq!(stub::calls_for(&conv.id.to_string()).len(), 1);
    ai_caps::forget(&pool, "acme").await;
}
