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
    assert_eq!(
        none.body,
        json!({"credentials": [{
            "provider": "openrouter", "label": "OpenRouter", "configured": false,
            "last4": null, "validatedAt": null, "updatedAt": null,
        }]})
    );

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
        openrouter(&credentials(Method::GET, "", &token, None).await)["configured"],
        false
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
    // A provider nobody supports.
    credentials(
        Method::PUT,
        "/twilio",
        &token,
        Some(json!({"secret": TENANT_KEY})),
    )
    .await
    .assert_status(404);
    credentials(Method::DELETE, "/twilio", &token, None)
        .await
        .assert_status(404);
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
