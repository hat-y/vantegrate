//! External credentials (S12 of vantios-knowledge): the tenant's own OpenRouter key, set in Setup >
//! Credenciales externas (`/api/v1/admin/external-credentials`, grant
//! `tool.external-credentials:execute`). The secret is validated against OpenRouter (the stand-in's
//! `GET /api/v1/key`) before it is stored, encrypted at rest, never returned, and every OpenRouter
//! call of VantiOS for that tenant (turn, playground, voice, query embeddings) carries it instead of
//! the platform's key; another tenant keeps the platform's. Superuser SQL checks what is stored.

use super::*;

const CREDENTIALS: &str = "/api/v1/admin/external-credentials";
const GRANT: &str = "tool.external-credentials:execute";
/// The key the contract servers use as `CHAT_OPENROUTER_KEY`, spelled out on purpose.
const PLATFORM_KEY: &str = "openrouter-key-for-rust-tests-0123";
const TENANT_KEY: &str = "sk-or-v1-acme-own-credential-AAAA";
const OTHER_KEY: &str = "sk-or-v1-acme-newer-credential-BBBB";

async fn credentials(method: Method, path: &str, token: &str, body: Option<Value>) -> Res {
    call(
        method,
        ACME,
        &format!("{CREDENTIALS}{path}"),
        Some(token),
        body,
    )
    .await
}

async fn forget_credentials() {
    sqlx::query("DELETE FROM external_credentials")
        .execute(&sql().await)
        .await
        .unwrap();
}

async fn stored() -> Vec<(String, String, String, Vec<u8>)> {
    sqlx::query_as(
        "SELECT provider, label, last4, ciphertext FROM external_credentials \
         WHERE tenant_id = $1",
    )
    .bind(tenant_id(&sql().await).await)
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

fn openrouter(res: &Res) -> &Value {
    res.body["credentials"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["provider"] == "openrouter")
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_credential_is_validated_then_stored_encrypted_replaced_removed_and_never_returned() {
    stub::ensure();
    forget_credentials().await;
    let token = admin().await;

    let none = credentials(Method::GET, "", &token, None).await;
    none.assert_status(200);
    assert_eq!(none.body, json!({"credentials": []}));

    // Set: the stand-in saw THIS key once, and the answer carries only the last four characters.
    let checks = stub::key_checks_count();
    let set = credentials(
        Method::PUT,
        "/openrouter",
        &token,
        Some(json!({"secret": TENANT_KEY, "label": "Clave de Acme"})),
    )
    .await;
    set.assert_status(200);
    assert_eq!(set.body["provider"], "openrouter");
    assert_eq!(set.body["label"], "Clave de Acme");
    assert_eq!(set.body["configured"], true);
    assert_eq!(set.body["last4"], "AAAA");
    assert!(set.body["validatedAt"].is_string() && set.body["updatedAt"].is_string());
    assert!(!set.body.to_string().contains(TENANT_KEY));
    let seen = stub::key_checks_since(checks);
    assert_eq!(seen.len(), 1, "one cheap authenticated call");
    assert_eq!(seen[0].bearer(), TENANT_KEY);

    // At rest: ciphertext only, nowhere the key.
    let rows = stored().await;
    assert_eq!(rows.len(), 1);
    assert_eq!(
        (rows[0].0.as_str(), rows[0].1.as_str(), rows[0].2.as_str()),
        ("openrouter", "Clave de Acme", "AAAA")
    );
    assert!(
        !rows[0]
            .3
            .windows(TENANT_KEY.len())
            .any(|w| w == TENANT_KEY.as_bytes()),
        "ciphertext must not contain the key"
    );

    // Read back: state only, in the list and in the settings screens.
    let listed = credentials(Method::GET, "", &token, None).await;
    assert_eq!(openrouter(&listed)["configured"], true);
    assert_eq!(openrouter(&listed)["last4"], "AAAA");
    for path in ["/settings", "/models-settings", "/models"] {
        let res = call(
            Method::GET,
            ACME,
            &format!("/api/v1/admin/vantios{path}"),
            Some(&token),
            None,
        )
        .await;
        res.assert_status(200);
        assert!(!res.body.to_string().contains("sk-or-v1-acme"), "{path}");
    }
    assert!(!listed.body.to_string().contains(TENANT_KEY));

    // Replace: one row, new last four, no label given = the provider's name; audited without secrets.
    credentials(
        Method::PUT,
        "/openrouter",
        &token,
        Some(json!({"secret": OTHER_KEY})),
    )
    .await
    .assert_status(200);
    let rows = stored().await;
    assert_eq!(rows.len(), 1);
    assert_eq!(
        (rows[0].1.as_str(), rows[0].2.as_str()),
        ("OpenRouter", "BBBB")
    );
    let audit: Vec<(String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT action, before::text, after::text FROM setup_audit_trail \
         WHERE tenant_id = $1 AND section = 'external_credentials' ORDER BY created_at, id",
    )
    .bind(tenant_id(&sql().await).await)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    let tail: Vec<&str> = audit.iter().rev().take(2).map(|a| a.0.as_str()).collect();
    assert_eq!(tail, ["update", "create"]);
    assert!(!format!("{audit:?}").contains("sk-or-v1"), "{audit:?}");

    // Remove: back to the platform's key, the ciphertext is gone; removing again is harmless.
    let removed = credentials(Method::DELETE, "/openrouter", &token, None).await;
    removed.assert_status(200);
    assert_eq!(removed.body["configured"], false);
    assert!(stored().await.is_empty());
    credentials(Method::DELETE, "/openrouter", &token, None)
        .await
        .assert_status(200);
    assert_eq!(
        credentials(Method::GET, "", &token, None).await.body,
        json!({"credentials": []})
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_secret_openrouter_refuses_or_cannot_check_is_never_stored_and_a_bad_request_is_a_400() {
    stub::ensure();
    forget_credentials().await;
    let token = admin().await;

    // OpenRouter says no: 422 in Spanish, as a problem document that does not echo the secret.
    let rejected = "sk-or-v1-REJECT-this-credential-0000";
    let res = credentials(
        Method::PUT,
        "/openrouter",
        &token,
        Some(json!({"secret": rejected})),
    )
    .await;
    res.assert_status(422);
    assert_eq!(res.body["code"], "CREDENTIAL_INVALID");
    assert_eq!(
        res.body["detail"],
        "OpenRouter no aceptó esa clave. Revisá que esté completa y activa."
    );
    assert_eq!(res.body["errors"][0]["pointer"], "/secret");
    assert!(!res.body.to_string().contains(rejected));
    assert!(stored().await.is_empty(), "nothing stored");

    // OpenRouter cannot answer: that is not a verdict on the key.
    let down = "sk-or-v1-DOWN-for-the-moment-0000000";
    let res = credentials(
        Method::PUT,
        "/openrouter",
        &token,
        Some(json!({"secret": down})),
    )
    .await;
    res.assert_status(502);
    assert!(!res.body.to_string().contains(down));
    assert!(stored().await.is_empty());

    // Shape errors never reach OpenRouter.
    let checks = stub::key_checks_count();
    for bad in [
        json!({}),
        json!({"secret": "short"}),
        json!({"secret": "has a space in the middle of it"}),
        json!({"secret": TENANT_KEY, "extra": 1}),
        json!({"secret": TENANT_KEY, "label": ""}),
        json!({"secret": 12345678901234567890u64}),
    ] {
        let res = credentials(Method::PUT, "/openrouter", &token, Some(bad.clone())).await;
        assert_eq!(res.status, 400, "{bad}: {}", res.body);
        assert!(!res.body.to_string().contains("12345678901234567890"));
    }
    // Invalid provider identifiers are refused with 400.
    credentials(
        Method::PUT,
        "/Bad_Key",
        &token,
        Some(json!({"secret": TENANT_KEY})),
    )
    .await
    .assert_status(400);
    credentials(Method::DELETE, "/_invalid", &token, None)
        .await
        .assert_status(400);

    // Custom external credentials store cleanly without calling OpenRouter, then remove cleanly.
    let custom = credentials(
        Method::PUT,
        "/erp_bravik",
        &token,
        Some(json!({
            "label": "ERP Bravik",
            "authType": "header",
            "headerName": "X-API-Key",
            "baseUrl": "https://api.erp.bravik.com.ar",
            "secret": "erp_secret_8c2d"
        })),
    )
    .await;
    custom.assert_status(200);
    assert_eq!(custom.body["provider"], "erp_bravik");
    assert_eq!(custom.body["authType"], "header");
    assert_eq!(custom.body["headerName"], "X-API-Key");
    assert_eq!(custom.body["last4"], "8c2d");
    assert!(!custom.body.to_string().contains("erp_secret_8c2d"));
    credentials(Method::DELETE, "/erp_bravik", &token, None)
        .await
        .assert_status(200);
    assert_eq!(stub::key_checks_count(), checks);
    assert!(stored().await.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, LIMITS_BASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_routes_need_the_grant_and_only_the_grant_and_a_server_without_the_master_key_answers_503()
 {
    stub::ensure();
    forget_credentials().await;
    let admin_token = admin().await;
    let checks = stub::key_checks_count();
    let without = user_with(&[]).await;
    for (method, path, body) in [
        (Method::GET, "", None),
        (
            Method::PUT,
            "/openrouter",
            Some(json!({"secret": TENANT_KEY})),
        ),
        (Method::DELETE, "/openrouter", None),
    ] {
        let res = credentials(method, path, &without, body).await;
        res.assert_status(403);
        assert_eq!(res.body["code"], "FORBIDDEN");
        assert_eq!(
            res.body["detail"],
            "missing capability tool.external-credentials:execute"
        );
    }
    call(Method::GET, ACME, CREDENTIALS, None, None)
        .await
        .assert_status(401);
    assert_eq!(
        stub::key_checks_count(),
        checks,
        "nothing reached OpenRouter"
    );
    assert!(stored().await.is_empty());

    // The grant alone is enough: no setup:manage, no VantiOS grant.
    let with = user_with_exact(&[GRANT.to_string()]).await;
    credentials(Method::GET, "", &with, None)
        .await
        .assert_status(200);
    credentials(
        Method::PUT,
        "/openrouter",
        &with,
        Some(json!({"secret": TENANT_KEY})),
    )
    .await
    .assert_status(200);
    forget_credentials().await;

    // The limits server has no CHANNEL_SECRETS_KEY: it cannot seal, and says so.
    let limits = env("LIMITS_BASE_URL");
    let xff = format!("10.{}.{}.{}", rand_octet(), rand_octet(), rand_octet());
    let token = login_at(&limits, ACME, &env("CONTRACT_USERNAME"), Some(&xff)).await;
    let res = call_at(
        &limits,
        Method::PUT,
        ACME,
        &format!("{CREDENTIALS}/openrouter"),
        Some(&token),
        Some(json!({"secret": TENANT_KEY})),
        Some(&xff),
    )
    .await;
    res.assert_status(503);
    assert_eq!(res.body["code"], "CREDENTIALS_NOT_CONFIGURED");
    assert!(stored().await.is_empty());
    let _ = admin_token;
}

fn rand_octet() -> u8 {
    Uuid::now_v7().as_bytes()[15]
}

/// The key of every chat call the stand-in received after the first `n`.
fn chat_keys_since(n: usize) -> Vec<String> {
    stub::since(n)
        .iter()
        .map(|c| c.bearer().to_string())
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn turns_playground_voice_and_query_embeddings_use_the_tenants_key_and_others_keep_the_platforms()
 {
    stub::ensure();
    reset_settings().await;
    forget_spent().await;
    forget_credentials().await;
    let base_url = env("TENANCY_BASE_URL");
    let admin_token = admin().await;
    let chatter = user_with(&[
        "tool.vantios-knowledge:execute".to_string(),
        "tool.vantios-voice:execute".to_string(),
    ])
    .await;
    let globex = login_at(
        &base_url,
        "globex.localhost",
        &env("CONTRACT_USERNAME"),
        None,
    )
    .await;
    let turn = |host: &'static str, token: String, text: &'static str| {
        let base_url = base_url.clone();
        async move {
            let thread = new_thread(&base_url, host, &token, None).await;
            let before = stub::count();
            let mut res = post_run(&base_url, host, &token, &thread, text, None).await;
            assert_eq!(res.status(), 200);
            let events = read_events(&mut res, |_| false).await;
            assert_eq!(events.last().unwrap().event, "RUN_FINISHED");
            chat_keys_since(before)
        }
    };

    // Without a credential of its own: the platform's key, everywhere.
    assert_eq!(
        turn(ACME, chatter.clone(), "[[S:plain]] hola").await,
        [PLATFORM_KEY]
    );

    // Set through the API (the stand-in accepts it): acme's turn carries the tenant's key…
    credentials(
        Method::PUT,
        "/openrouter",
        &admin_token,
        Some(json!({"secret": TENANT_KEY})),
    )
    .await
    .assert_status(200);
    assert_eq!(
        turn(ACME, chatter.clone(), "[[S:plain]] hola").await,
        [TENANT_KEY]
    );
    // …including both rounds of a tool turn…
    assert_eq!(
        turn(ACME, chatter.clone(), "[[S:nav]] menú").await,
        [TENANT_KEY, TENANT_KEY]
    );
    // …while another tenant still uses the platform's.
    assert_eq!(
        turn("globex.localhost", globex.clone(), "[[S:plain]] hola").await,
        [PLATFORM_KEY]
    );

    // The playground of Setup.
    let before = stub::count();
    let narrow = make_set(&admin_token, &["app.arconte:visible"]).await;
    let events = playground_events(
        &admin_token,
        json!({"text": "[[S:plain]] hola", "asPermissionSet": narrow, "app": "arconte"}),
    )
    .await;
    assert_eq!(events.last().unwrap().event, "RUN_FINISHED");
    assert_eq!(chat_keys_since(before), [TENANT_KEY]);

    // Query embeddings of kb.search.
    let embeddings = stub::embeddings_count();
    let thread = new_thread(&base_url, ACME, &chatter, None).await;
    let mut res = post_run(
        &base_url,
        ACME,
        &chatter,
        &thread,
        r#"[[S:tool|kb.search|{"query":"devuelvan"}]]"#,
        None,
    )
    .await;
    read_events(&mut res, |_| false).await;
    let sent = stub::embeddings_since(embeddings);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].bearer(), TENANT_KEY);

    // Voice transcription.
    crate::voice::set_voice(true, 90).await;
    let thread = new_thread(&base_url, ACME, &chatter, None).await;
    let transcriptions = stub::transcription_count();
    crate::voice::send(
        &chatter,
        &thread,
        &crate::voice::webm("SAY:hola;"),
        Some("3"),
    )
    .await
    .assert_status(200);
    let sent = stub::transcriptions_since(transcriptions);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].bearer(), TENANT_KEY);

    // Removed: every call goes back to the platform's key.
    credentials(Method::DELETE, "/openrouter", &admin_token, None)
        .await
        .assert_status(200);
    assert_eq!(
        turn(ACME, chatter.clone(), "[[S:plain]] hola").await,
        [PLATFORM_KEY]
    );
    let embeddings = stub::embeddings_count();
    let thread = new_thread(&base_url, ACME, &chatter, None).await;
    let mut res = post_run(
        &base_url,
        ACME,
        &chatter,
        &thread,
        r#"[[S:tool|kb.search|{"query":"devuelvan"}]]"#,
        None,
    )
    .await;
    read_events(&mut res, |_| false).await;
    assert_eq!(stub::embeddings_since(embeddings)[0].bearer(), PLATFORM_KEY);
    let transcriptions = stub::transcription_count();
    let thread = new_thread(&base_url, ACME, &chatter, None).await;
    crate::voice::send(
        &chatter,
        &thread,
        &crate::voice::webm("SAY:hola;"),
        Some("3"),
    )
    .await
    .assert_status(200);
    assert_eq!(
        stub::transcriptions_since(transcriptions)[0].bearer(),
        PLATFORM_KEY
    );
    reset_settings().await;
}

/// Flips one ciphertext byte of acme's stored credential, as the database owner: the server can no
/// longer open it (AES-GCM authentication fails).
async fn corrupt_stored_credential() {
    let done = sqlx::query(
        "UPDATE external_credentials \
         SET ciphertext = set_byte(ciphertext, 0, get_byte(ciphertext, 0) # 255) \
         WHERE tenant_id = $1 AND provider = 'openrouter'",
    )
    .bind(tenant_id(&sql().await).await)
    .execute(&sql().await)
    .await
    .unwrap();
    assert_eq!(done.rows_affected(), 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_credential_that_cannot_be_opened_is_a_503_and_never_falls_back_to_the_platforms_key() {
    stub::ensure();
    reset_settings().await;
    forget_credentials().await;
    let base_url = env("TENANCY_BASE_URL");
    let admin_token = admin().await;
    let chatter = user_with(&["tool.vantios-voice:execute".to_string()]).await;
    credentials(
        Method::PUT,
        "/openrouter",
        &admin_token,
        Some(json!({"secret": TENANT_KEY})),
    )
    .await
    .assert_status(200);
    crate::voice::set_voice(true, 90).await;
    let narrow = make_set(&admin_token, &["app.arconte:visible"]).await;
    let thread = new_thread(&base_url, ACME, &chatter, None).await;
    corrupt_stored_credential().await;

    let (chats, transcriptions, embeddings, checks) = (
        stub::count(),
        stub::transcription_count(),
        stub::embeddings_count(),
        stub::key_checks_count(),
    );

    // The playground of Setup.
    let res = playground_post(
        &admin_token,
        json!({"text": "[[S:plain]] hola", "asPermissionSet": narrow, "app": "arconte"}),
    )
    .await;
    assert_eq!(res.status(), 503);
    let body: Value = res.json().await.unwrap();
    assert_eq!(body["code"], "CREDENTIAL_UNREADABLE", "{body}");
    assert!(!body.to_string().contains(TENANT_KEY));

    // A chat turn.
    let res = post_run(&base_url, ACME, &chatter, &thread, "[[S:plain]] hola", None).await;
    assert_eq!(res.status(), 503);
    let body: Value = res.json().await.unwrap();
    assert_eq!(body["code"], "CREDENTIAL_UNREADABLE", "{body}");

    // Voice transcription.
    let res = crate::voice::send(
        &chatter,
        &thread,
        &crate::voice::webm("SAY:hola;"),
        Some("3"),
    )
    .await;
    res.assert_status(503);
    assert_eq!(res.body["code"], "CREDENTIAL_UNREADABLE", "{}", res.body);

    // The voice button is off rather than offered and failing.
    let config = call(
        Method::GET,
        ACME,
        "/api/v1/ai/voice/config",
        Some(&chatter),
        None,
    )
    .await;
    if config.status == 200 {
        assert_eq!(config.body["enabled"], false, "{}", config.body);
    }

    // Nothing reached OpenRouter: not with the platform's key, not with any.
    assert_eq!(stub::count(), chats);
    assert_eq!(stub::transcription_count(), transcriptions);
    assert_eq!(stub::embeddings_count(), embeddings);
    assert_eq!(stub::key_checks_count(), checks);

    // The tenant fixes it by loading the key again.
    credentials(
        Method::PUT,
        "/openrouter",
        &admin_token,
        Some(json!({"secret": OTHER_KEY})),
    )
    .await
    .assert_status(200);
    let before = stub::count();
    let mut res = post_run(&base_url, ACME, &chatter, &thread, "[[S:plain]] hola", None).await;
    assert_eq!(res.status(), 200);
    read_events(&mut res, |_| false).await;
    assert_eq!(chat_keys_since(before), [OTHER_KEY]);
    forget_credentials().await;
    reset_settings().await;
}

/// A word no other chunk has (letters only, so the text search keeps it whole).
fn lone_word() -> String {
    let letters: String = Uuid::now_v7()
        .simple()
        .to_string()
        .chars()
        .skip(12)
        .map(|c| match c.to_digit(16) {
            Some(d) => char::from(b'k' + u8::try_from(d).unwrap()),
            None => 'z',
        })
        .collect();
    format!("zorb{letters}")
}

/// INTENDED degradation: `kb.search` reads the tenant's key when the tool runs, and a key that
/// cannot be opened then only means "no query embedding": the search answers from the text alone
/// (200, status ok), exactly like any other embedding failure. It never takes the platform's key to
/// embed the question, and the turn that already started keeps going. (A NEW turn on such a tenant
/// is refused with 503 before any tool runs; see the test above.)
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn kb_search_with_a_key_that_becomes_unreadable_mid_turn_answers_from_text_alone() {
    stub::ensure();
    stub::release_holds();
    reset_settings().await;
    forget_credentials().await;
    let base_url = env("TENANCY_BASE_URL");
    let admin_token = admin().await;
    let chatter = user_with(&["tool.vantios-knowledge:execute".to_string()]).await;
    credentials(
        Method::PUT,
        "/openrouter",
        &admin_token,
        Some(json!({"secret": TENANT_KEY})),
    )
    .await
    .assert_status(200);
    let word = lone_word();
    let chunk = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO vantios_knowledge_chunks \
           (id, tenant_id, doc_slug, doc_title, section, position, source, body) \
         VALUES ($1, NULL, $2, 'Política', 'Plazos', 0, 'https://fuente.test/x', $3)",
    )
    .bind(chunk)
    .bind(format!("cred-{word}"))
    .bind(format!("El plazo de {word} es de diez días."))
    .execute(&sql().await)
    .await
    .unwrap();
    let thread = new_thread(&base_url, ACME, &chatter, None).await;
    let (chats, embeddings) = (stub::count(), stub::embeddings_count());

    // Freeze the first model call: the turn already holds the tenant's key and the tool has not run.
    stub::hold_next_chat();
    let turn = {
        let (base_url, chatter, thread, word) = (
            base_url.clone(),
            chatter.clone(),
            thread.clone(),
            word.clone(),
        );
        tokio::spawn(async move {
            let text = format!(r#"[[S:tool|kb.search|{{"query":"{word}"}}]]"#);
            let mut res = post_run(&base_url, ACME, &chatter, &thread, &text, None).await;
            assert_eq!(res.status(), 200);
            read_events(&mut res, |_| false).await
        })
    };
    for _ in 0..200 {
        if stub::count() > chats {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(stub::count() > chats, "the turn reached the model");
    corrupt_stored_credential().await;
    stub::release_holds();
    let events = turn.await.unwrap();

    assert_eq!(events.last().unwrap().event, "RUN_FINISHED");
    let result = events
        .iter()
        .find(|e| e.event == "TOOL_CALL_RESULT")
        .expect("the tool ran");
    assert_eq!(result.data["status"], "ok", "{:?}", result.data);
    let calls = stub::since(chats);
    assert_eq!(calls.len(), 2, "both rounds of the tool turn");
    let found = calls[1].tool_results().first().cloned().unwrap_or_default();
    assert!(
        found.contains(&word),
        "text search found the chunk: {found}"
    );
    assert_eq!(
        stub::embeddings_count(),
        embeddings,
        "the question was not embedded, with the platform's key or any"
    );
    assert!(calls.iter().all(|c| c.bearer() == TENANT_KEY));

    sqlx::query("DELETE FROM vantios_knowledge_chunks WHERE id = $1")
        .bind(chunk)
        .execute(&sql().await)
        .await
        .unwrap();
    forget_credentials().await;
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_grant_revoked_while_openrouter_validates_the_secret_writes_nothing_and_answers_403() {
    stub::ensure();
    stub::release_holds();
    forget_credentials().await;
    let with = user_with_exact(&[GRANT.to_string()]).await;
    let checks = stub::key_checks_count();

    // The PUT passes the grant check, then waits inside OpenRouter's validation.
    stub::hold_key_checks();
    let put = {
        let with = with.clone();
        tokio::spawn(async move {
            credentials(
                Method::PUT,
                "/openrouter",
                &with,
                Some(json!({"secret": TENANT_KEY})),
            )
            .await
        })
    };
    for _ in 0..200 {
        if stub::key_checks_count() > checks {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(stub::key_checks_count() > checks, "the PUT is validating");

    // Meanwhile the grant leaves the user's permission sets.
    let revoked = sqlx::query(
        "DELETE FROM permission_set_grants \
         WHERE resource_type = 'tool' AND resource_key = 'external-credentials' \
           AND permission_set_id IN \
             (SELECT permission_set_id FROM user_permission_sets WHERE user_id = $1)",
    )
    .bind(sub(&with))
    .execute(&sql().await)
    .await
    .unwrap();
    assert!(revoked.rows_affected() >= 1);
    stub::release_holds();

    let res = put.await.unwrap();
    res.assert_status(403);
    assert_eq!(res.body["code"], "FORBIDDEN");
    assert!(stored().await.is_empty(), "nothing was written");
    let audited: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM setup_audit_trail WHERE tenant_id = $1 \
           AND section = 'external_credentials' AND created_at > now() - interval '1 minute' \
           AND actor_id = $2",
    )
    .bind(tenant_id(&sql().await).await)
    .bind(sub(&with))
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(audited, 0, "nothing audited");
}
