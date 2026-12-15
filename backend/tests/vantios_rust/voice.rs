//! VantiOS voice notes (vantios-knowledge S8, T8): the audio of a message.
//!
//! `POST /api/v1/ai/threads/:id/voice` needs the grant `tool.vantios-voice:execute` AND the tenant
//! setting `voice_enabled`, bounds the audio by `max_voice_seconds`, checks the REAL type of the
//! bytes (magic numbers), sends it ONCE to the transcription stand-in (`stub.rs`, the OpenRouter
//! `/api/v1/audio/transcriptions` shape) and DISCARDS it: no object, no row keeps the audio. The
//! transcript comes back as text; a run that carries `voiceSeconds` stores it as the user's message
//! (marked as a voice note) and the model receives text only. The transcription is one row of the
//! usage ledger (`source = 'voice'`). Fixtures are built in memory; rows are checked with the
//! superuser connection. Run with the rest of `vantios_rust` (`--test-threads=1`).

use super::*;

const GRANT: &str = "tool.vantios-voice:execute";
const CHAT: &str = "/api/v1/ai/threads";

// ── Fixtures ───────────────────────────────────────────────────────────────────────────────────

fn padded(mut head: Vec<u8>, tail: &str) -> Vec<u8> {
    head.extend_from_slice(&[0u8; 24]);
    head.extend_from_slice(tail.as_bytes());
    head
}

/// What a browser's MediaRecorder produces (`audio/webm;codecs=opus`): an EBML header.
pub(crate) fn webm(tail: &str) -> Vec<u8> {
    padded(vec![0x1A, 0x45, 0xDF, 0xA3], tail)
}

fn ogg(tail: &str) -> Vec<u8> {
    padded(b"OggS\0\x02".to_vec(), tail)
}

/// Safari's `audio/mp4`: an ISO box `ftyp`.
fn mp4(tail: &str) -> Vec<u8> {
    padded(b"\0\0\0\x18ftypM4A \0\0\0\0".to_vec(), tail)
}

fn wav(tail: &str) -> Vec<u8> {
    padded(b"RIFF\x24\0\0\0WAVEfmt ".to_vec(), tail)
}

fn mp3_tagged(tail: &str) -> Vec<u8> {
    padded(b"ID3\x04\0\0".to_vec(), tail)
}

fn mp3_frame(tail: &str) -> Vec<u8> {
    padded(vec![0xFF, 0xFB, 0x90, 0x00], tail)
}

fn form(audio: &[u8], seconds: Option<&str>) -> (Vec<u8>, String) {
    let boundary = format!("----vos{}", Uuid::now_v7().simple());
    let mut body = Vec::new();
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"nota.webm\"\r\n\
             Content-Type: audio/webm\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(audio);
    body.extend_from_slice(b"\r\n");
    if let Some(s) = seconds {
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"seconds\"\r\n\r\n{s}\r\n"
            )
            .as_bytes(),
        );
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    (body, format!("multipart/form-data; boundary={boundary}"))
}

pub(crate) async fn send(token: &str, thread: &str, audio: &[u8], seconds: Option<&str>) -> Res {
    let (body, content_type) = form(audio, seconds);
    let res = reqwest::Client::new()
        .post(format!(
            "{}{CHAT}/{thread}/voice",
            env("TENANCY_BASE_URL").trim_end_matches('/')
        ))
        .header("host", ACME)
        .header("content-type", content_type)
        .bearer_auth(token)
        .body(body)
        .send()
        .await
        .expect("voice request");
    let status = res.status();
    let retry_after = res.headers().contains_key("retry-after");
    let mut body = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap_or(Value::Null);
    if retry_after {
        body["_retryAfter"] = json!(true);
    }
    Res { status, body }
}

pub(crate) async fn set_voice(enabled: bool, max_seconds: i32) {
    let pool = sql().await;
    sqlx::query(
        "INSERT INTO ai_tenant_settings (tenant_id, voice_enabled, max_voice_seconds) \
         VALUES ($1, $2, $3) ON CONFLICT (tenant_id) DO UPDATE \
         SET voice_enabled = $2, max_voice_seconds = $3, standard_model = DEFAULT, \
             enabled = true, monthly_budget_cents = DEFAULT, cap_policy = DEFAULT",
    )
    .bind(tenant_id(&pool).await)
    .bind(enabled)
    .bind(max_seconds)
    .execute(&pool)
    .await
    .unwrap();
}

async fn config(token: &str) -> Res {
    call(
        Method::GET,
        ACME,
        "/api/v1/ai/voice/config",
        Some(token),
        None,
    )
    .await
}

/// A user with the voice grant, a thread, and voice switched on at 90 s.
pub(crate) async fn ready() -> (String, String) {
    stub::ensure();
    reset_settings().await;
    forget_spent().await;
    set_voice(true, 90).await;
    let token = user_with(&[GRANT.to_string()]).await;
    let thread = new_thread(&env("TENANCY_BASE_URL"), ACME, &token, None).await;
    (token, thread)
}

/// Everything that could keep an audio: objects of the tenant, attachment rows and messages.
async fn footprint(thread: &str) -> (i64, i64, i64) {
    let pool = sql().await;
    let tenant = tenant_id(&pool).await;
    let objects = sqlx::query_scalar("SELECT count(*) FROM stored_objects WHERE tenant_id = $1")
        .bind(tenant)
        .fetch_one(&pool)
        .await
        .unwrap();
    let attachments =
        sqlx::query_scalar("SELECT count(*) FROM ai_attachments WHERE tenant_id = $1")
            .bind(tenant)
            .fetch_one(&pool)
            .await
            .unwrap();
    let messages = sqlx::query_scalar("SELECT count(*) FROM ai_messages WHERE thread_id = $1")
        .bind(Uuid::parse_str(thread).unwrap())
        .fetch_one(&pool)
        .await
        .unwrap();
    (objects, attachments, messages)
}

async fn voice_ledger(user: Uuid) -> Vec<(String, i64, Option<Uuid>)> {
    sqlx::query_as(
        "SELECT model, cost_micro_usd, run_id FROM ai_usage_ledger \
         WHERE user_id = $1 AND source = 'voice' ORDER BY created_at",
    )
    .bind(user)
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

async fn run_voice(
    token: &str,
    thread: &str,
    text: &str,
    seconds: Value,
) -> (reqwest::Response, String) {
    let res = reqwest::Client::new()
        .post(format!(
            "{}{CHAT}/{thread}/runs",
            env("TENANCY_BASE_URL").trim_end_matches('/')
        ))
        .header("host", ACME)
        .bearer_auth(token)
        .json(&json!({ "text": text, "voiceSeconds": seconds }))
        .send()
        .await
        .expect("run request");
    let run = res
        .headers()
        .get("x-run-id")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    (res, run)
}

// ── Grant and setting ──────────────────────────────────────────────────────────────────────────

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn voice_needs_the_grant_and_the_tenant_setting_to_be_offered_or_accepted() {
    stub::ensure();
    reset_settings().await;
    set_voice(true, 45).await;
    let without = user_with(&[]).await;
    let with = user_with(&[GRANT.to_string()]).await;
    let thread_without = new_thread(&env("TENANCY_BASE_URL"), ACME, &without, None).await;
    let thread = new_thread(&env("TENANCY_BASE_URL"), ACME, &with, None).await;

    // The backend decides what the Composer shows.
    let off = config(&without).await;
    off.assert_status(200);
    assert_eq!(off.body["enabled"], false, "setting on, no grant");
    let on = config(&with).await;
    on.assert_status(200);
    assert_eq!(on.body["enabled"], true);
    assert_eq!(on.body["maxSeconds"], 45);
    let accept = on.body["accept"].as_array().unwrap();
    for t in [
        "audio/webm",
        "audio/ogg",
        "audio/mp4",
        "audio/wav",
        "audio/mpeg",
    ] {
        assert!(accept.iter().any(|a| a == t), "{t} in {accept:?}");
    }

    let before = stub::transcription_count();
    let foot = footprint(&thread_without).await;
    let refused = send(&without, &thread_without, &webm("SAY:hola;"), Some("3")).await;
    refused.assert_status(403);
    assert_eq!(refused.body["code"], "FORBIDDEN");
    assert_eq!(footprint(&thread_without).await, foot);

    set_voice(false, 45).await;
    let off = config(&with).await;
    assert_eq!(off.body["enabled"], false, "grant, setting off");
    let disabled = send(&with, &thread, &webm("SAY:hola;"), Some("3")).await;
    disabled.assert_status(403);
    assert_eq!(disabled.body["code"], "VANTIOS_VOICE_DISABLED");
    // A message that claims to be a voice note is refused the same way.
    let (res, _) = run_voice(&with, &thread, "hola", json!(3)).await;
    assert_eq!(res.status(), 403);
    let body: Value = serde_json::from_slice(&res.bytes().await.unwrap()).unwrap();
    assert_eq!(body["code"], "VANTIOS_VOICE_DISABLED");
    let (res, _) = run_voice(&without, &thread_without, "hola", json!(3)).await;
    assert_eq!(res.status(), 403);

    // Another person's conversation is a 404; no session is a 401.
    set_voice(true, 45).await;
    send(&with, &thread_without, &webm("SAY:hola;"), Some("3"))
        .await
        .assert_status(404);
    call(Method::GET, ACME, "/api/v1/ai/voice/config", None, None)
        .await
        .assert_status(401);
    assert_eq!(
        stub::transcription_count(),
        before,
        "nothing reached the provider"
    );
}

// ── Validation ─────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn audio_too_long_or_too_big_is_refused_and_one_at_the_limit_is_kept() {
    let (token, thread) = ready().await;
    set_voice(true, 1).await;
    let before = stub::transcription_count();
    let foot = footprint(&thread).await;
    let ledger = voice_ledger(sub(&token)).await.len();

    // The recording says it lasted longer than the setting.
    let long = send(&token, &thread, &webm("SAY:hola;"), Some("5")).await;
    long.assert_status(413);
    assert_eq!(long.body["code"], "VANTIOS_VOICE_TOO_LONG");
    assert!(long.body["detail"].as_str().unwrap().contains("1 segundo"));
    // Far more bytes than a second of audio can weigh.
    let big = send(&token, &thread, &webm(&"x".repeat(300_000)), Some("1")).await;
    big.assert_status(413);
    assert_eq!(big.body["code"], "VANTIOS_VOICE_TOO_LONG");
    // A duration that is not a whole number of seconds is a malformed form.
    for bad in ["0", "-3", "abc", ""] {
        let res = send(&token, &thread, &webm("SAY:hola;"), Some(bad)).await;
        res.assert_status(400);
        assert_eq!(res.body["code"], "VALIDATION_ERROR", "seconds={bad:?}");
    }
    // No audio field at all.
    let (body, content_type) = {
        let boundary = "----vosnone";
        (
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"seconds\"\r\n\r\n3\r\n--{boundary}--\r\n")
                .into_bytes(),
            format!("multipart/form-data; boundary={boundary}"),
        )
    };
    let res = reqwest::Client::new()
        .post(format!(
            "{}{CHAT}/{thread}/voice",
            env("TENANCY_BASE_URL").trim_end_matches('/')
        ))
        .header("host", ACME)
        .header("content-type", content_type)
        .bearer_auth(&token)
        .body(body)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 400);
    assert_eq!(stub::transcription_count(), before);
    assert_eq!(footprint(&thread).await, foot);
    assert_eq!(voice_ledger(sub(&token)).await.len(), ledger);

    // Exactly as long as allowed, and a body just under what a second may weigh.
    let ok = send(
        &token,
        &thread,
        &webm(&format!("SAY:justo;{}", "x".repeat(30_000))),
        Some("1"),
    )
    .await;
    ok.assert_status(200);
    assert_eq!(ok.body["text"], "justo");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_real_type_of_the_bytes_decides_not_the_name_or_the_media_type() {
    let (token, thread) = ready().await;
    let before = stub::transcription_count();
    let foot = footprint(&thread).await;
    let png = {
        let mut b = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        b.extend_from_slice(&[0u8; 40]);
        b
    };
    let no_ftyp = padded(b"\0\0\0\x18moovM4A ".to_vec(), "SAY:no;");
    let riff_not_wave = padded(b"RIFF\x24\0\0\0AVI LIST".to_vec(), "SAY:no;");
    for (label, bytes) in [
        ("text", b"hola, esto no es audio".to_vec()),
        ("png named webm", png),
        ("mp4 without ftyp", no_ftyp),
        ("riff that is not wave", riff_not_wave),
        ("empty", Vec::new()),
    ] {
        let res = send(&token, &thread, &bytes, Some("3")).await;
        res.assert_status(if label == "empty" { 400 } else { 415 });
        if label != "empty" {
            assert_eq!(res.body["code"], "VANTIOS_VOICE_TYPE", "{label}");
        }
    }
    assert_eq!(
        stub::transcription_count(),
        before,
        "no refused audio reached the provider"
    );
    assert_eq!(footprint(&thread).await, foot);

    // Every accepted container reaches the provider with the format name it expects.
    for (bytes, format) in [
        (webm("SAY:a;"), "webm"),
        (ogg("SAY:a;"), "ogg"),
        (mp4("SAY:a;"), "m4a"),
        (wav("SAY:a;"), "wav"),
        (mp3_tagged("SAY:a;"), "mp3"),
        (mp3_frame("SAY:a;"), "mp3"),
    ] {
        let n = stub::transcription_count();
        let res = send(&token, &thread, &bytes, Some("3")).await;
        res.assert_status(200);
        assert_eq!(res.body["text"], "a");
        let call = &stub::transcriptions_since(n)[0];
        assert_eq!(call.body["input_audio"]["format"], format);
    }
}

// ── Transcription ──────────────────────────────────────────────────────────────────────────────

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn accepted_audio_is_transcribed_once_discarded_and_the_model_gets_the_text() {
    use base64::Engine;
    let (token, thread) = ready().await;
    let user = sub(&token);
    let audio = webm("SAY:cuantos pedidos hay hoy;");
    let foot = footprint(&thread).await;
    let before = stub::transcription_count();

    let res = send(&token, &thread, &audio, Some("12")).await;
    res.assert_status(200);
    assert_eq!(res.body["text"], "cuantos pedidos hay hoy");
    assert_eq!(res.body["seconds"], 12);
    assert_eq!(res.body["truncated"], false);

    // Sent ONCE, with the audio, a default model and the language hint (default pref es-AR).
    let calls = stub::transcriptions_since(before);
    assert_eq!(calls.len(), 1);
    let sent = &calls[0].body;
    assert_eq!(
        sent["input_audio"]["data"].as_str().unwrap(),
        base64::engine::general_purpose::STANDARD.encode(&audio)
    );
    assert_eq!(sent["input_audio"]["format"], "webm");
    assert_eq!(sent["language"], "es");
    assert!(!sent["model"].as_str().unwrap().is_empty());

    // Discarded: nothing keeps the audio (no object, no attachment, no message yet).
    assert_eq!(footprint(&thread).await, foot);

    // The transcription is one row of the ledger, tied to the person, not to a run.
    let ledger = voice_ledger(user).await;
    assert_eq!(ledger.len(), 1, "{ledger:?}");
    assert_eq!(ledger[0].0, sent["model"].as_str().unwrap());
    assert_eq!(ledger[0].1, 123, "0.000123 USD reported by the provider");
    assert_eq!(ledger[0].2, None);

    // The transcript becomes the message of the turn: the model receives text only.
    let model_calls = stub::count();
    let (mut run, _) = run_voice(&token, &thread, "cuantos pedidos hay hoy", json!(12)).await;
    assert_eq!(run.status(), 200);
    let events = read_events(&mut run, |_| false).await;
    assert_eq!(
        events.last().unwrap().event,
        "RUN_FINISHED",
        "{}",
        events.last().unwrap().data
    );
    let call = &stub::since(model_calls)[0];
    assert_eq!(
        call.last_user_content(),
        Value::String("cuantos pedidos hay hoy".into())
    );
    assert!(!call.body.to_string().contains("input_audio"));
    assert_eq!(
        stub::transcription_count(),
        before + 1,
        "the run did not transcribe again"
    );

    // The stored message is marked as a voice note and keeps the transcript as its text.
    let detail = call_at(
        &env("TENANCY_BASE_URL"),
        Method::GET,
        ACME,
        &format!("{CHAT}/{thread}"),
        Some(&token),
        None,
        None,
    )
    .await;
    detail.assert_status(200);
    let first = &detail.body["messages"][0];
    assert_eq!(first["role"], "user");
    assert_eq!(first["content"], "cuantos pedidos hay hoy");
    assert_eq!(first["voiceSeconds"], 12);
    let (objects, attachments, _) = footprint(&thread).await;
    assert_eq!(
        (objects, attachments),
        (foot.0, foot.1),
        "the run kept no audio either"
    );

    // A typed message is not marked.
    let mut typed = post_run(
        &env("TENANCY_BASE_URL"),
        ACME,
        &token,
        &thread,
        "[[S:plain]] escrito",
        None,
    )
    .await;
    read_events(&mut typed, |_| false).await;
    let detail = call_at(
        &env("TENANCY_BASE_URL"),
        Method::GET,
        ACME,
        &format!("{CHAT}/{thread}"),
        Some(&token),
        None,
        None,
    )
    .await;
    let messages = detail.body["messages"].as_array().unwrap();
    let typed_msg = messages.iter().rfind(|m| m["role"] == "user").unwrap();
    assert!(typed_msg.get("voiceSeconds").is_none(), "{typed_msg}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_language_hint_follows_the_voice_language_preference() {
    let (token, thread) = ready().await;
    let put = call(
        Method::PUT,
        ACME,
        "/api/v1/ai/prefs",
        Some(&token),
        Some(json!({
            "showSteps": true, "openWithContext": true, "enterSends": true,
            "voiceLanguage": "en-US"
        })),
    )
    .await;
    put.assert_status(200);
    let before = stub::transcription_count();
    send(&token, &thread, &ogg("SAY:hello;"), Some("2"))
        .await
        .assert_status(200);
    let sent = &stub::transcriptions_since(before)[0].body;
    assert_eq!(sent["language"], "en");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_provider_without_a_cost_still_leaves_a_ledger_row() {
    let (token, thread) = ready().await;
    let res = send(&token, &thread, &webm("SAY:sin costo;NOCOST;"), Some("4")).await;
    res.assert_status(200);
    let ledger = voice_ledger(sub(&token)).await;
    assert_eq!(ledger.len(), 1);
    assert_eq!(
        ledger[0].1, 0,
        "no cost reported: recorded as 0, the row still counts the call"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_spent_budget_pauses_voice_like_any_turn() {
    let (token, thread) = ready().await;
    set_settings(true, 1, "pause").await;
    spend(20_000).await;
    let before = stub::transcription_count();
    let res = send(&token, &thread, &webm("SAY:hola;"), Some("3")).await;
    res.assert_status(429);
    assert_eq!(res.body["code"], "VANTIOS_QUOTA_EXHAUSTED");
    assert_eq!(res.body["_retryAfter"], true);
    assert_eq!(
        stub::transcription_count(),
        before,
        "the audio was not sent"
    );
    assert!(voice_ledger(sub(&token)).await.is_empty());
    forget_spent().await;
}

// ── Failures ───────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_provider_failure_is_a_spanish_problem_and_nothing_is_stored() {
    let (token, thread) = ready().await;
    let user = sub(&token);
    let foot = footprint(&thread).await;
    for (audio, status, code) in [
        (webm("FAIL:500;"), 502, "VANTIOS_TRANSCRIPTION_FAILED"),
        (webm("FAIL:400;"), 502, "VANTIOS_TRANSCRIPTION_FAILED"),
        (webm("FAIL:429;"), 503, "VANTIOS_TRANSCRIPTION_BUSY"),
    ] {
        let before = stub::transcription_count();
        let res = send(&token, &thread, &audio, Some("3")).await;
        assert_eq!(res.status.as_u16(), status, "{}", res.body);
        assert_eq!(res.body["code"], code);
        assert!(
            res.body["detail"].as_str().unwrap().contains("nota de voz"),
            "{}",
            res.body
        );
        assert_eq!(res.body["status"], status);
        assert_eq!(
            stub::transcription_count(),
            before + 1,
            "one attempt, no retry"
        );
    }
    assert_eq!(footprint(&thread).await, foot);
    assert!(
        voice_ledger(user).await.is_empty(),
        "a failed call costs nothing"
    );

    // An audio nobody could understand: 422, no message, the call is still counted.
    let empty = send(&token, &thread, &webm("EMPTY;"), Some("3")).await;
    empty.assert_status(422);
    assert_eq!(empty.body["code"], "VANTIOS_TRANSCRIPTION_EMPTY");
    assert_eq!(footprint(&thread).await, foot);
    assert_eq!(voice_ledger(user).await.len(), 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_message_marked_as_a_voice_note_must_have_a_sensible_duration() {
    let (token, thread) = ready().await;
    set_voice(true, 30).await;
    for bad in [json!(0), json!(31), json!(-1), json!("x")] {
        let (res, _) = run_voice(&token, &thread, "hola", bad.clone()).await;
        assert_eq!(res.status(), 400, "voiceSeconds {bad}");
    }
    assert_eq!(
        footprint(&thread).await.2,
        0,
        "a refused run stores nothing"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_transcript_longer_than_a_message_is_cut_and_says_so() {
    let (token, thread) = ready().await;
    let long = "a".repeat(8_100);
    let res = send(&token, &thread, &webm(&format!("SAY:{long};")), Some("30")).await;
    res.assert_status(200);
    assert_eq!(res.body["text"].as_str().unwrap().chars().count(), 8_000);
    assert_eq!(res.body["truncated"], true);
}
