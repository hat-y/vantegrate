//! Credentials: write-only through the API (never echoed, only `configured` + fingerprint), the
//! ciphertext in the database is not the plaintext, the audit rows carry no value, validation and
//! the 503 of a server without a master key. All values are obviously fake.

use super::*;

fn path(kind: &str) -> String {
    format!("{BASE}/credentials/{kind}")
}

fn status_of<'a>(listing: &'a Value, kind: &str) -> &'a Value {
    listing["credentials"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["kind"] == kind)
        .unwrap_or_else(|| panic!("{kind} missing in {listing}"))
}

async fn stored_row(slug: &str, kind: &str) -> (Vec<u8>, Vec<u8>, String, String) {
    let pool = sql().await;
    sqlx::query_as(
        "SELECT ciphertext, nonce, key_id, last4 FROM external_credentials \
         WHERE tenant_id = $1 AND provider = $2",
    )
    .bind(tenant_id(&pool, slug).await)
    .bind(format!("meta_cloud_{kind}"))
    .fetch_one(&pool)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_credential_is_never_echoed_and_the_list_shows_configured_and_a_fingerprint() {
    let h = host("acme");
    let t = admin(&h).await;
    let value = format!("FAKE-access-token-{}", unique("a"));
    let tail = &value[value.len() - 4..];

    let put = call(
        Method::PUT,
        &h,
        &path("access_token"),
        Some(&t),
        Some(json!({ "value": value })),
    )
    .await;
    put.assert_status(200);
    assert!(
        !put.text.contains(&value),
        "PUT response echoes the value: {}",
        put.text
    );
    assert_eq!(put.body["kind"], "access_token");
    assert_eq!(put.body["configured"], true);
    assert_eq!(put.body["fingerprint"], tail);

    let res = call(Method::GET, &h, BASE, Some(&t), None).await;
    res.assert_status(200);
    assert!(!res.text.contains(&value), "GET leaks the value");
    assert!(
        !res.text.contains(&value[..value.len() - 4]),
        "GET leaks more than the fingerprint"
    );
    assert_eq!(res.body["encryptionEnabled"], true);
    let kinds: Vec<_> = res.body["credentials"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["kind"].as_str().unwrap())
        .collect();
    assert_eq!(
        kinds,
        ["access_token", "app_secret", "verify_token"],
        "always all three, in order"
    );
    let s = status_of(&res.body, "access_token");
    assert_eq!(
        (s["configured"].clone(), s["fingerprint"].clone()),
        (json!(true), json!(tail))
    );
    let mut members: Vec<_> = s.as_object().unwrap().keys().cloned().collect();
    members.sort();
    assert_eq!(
        members,
        ["configured", "fingerprint", "kind", "updatedAt"],
        "no member can carry a value"
    );

    // Replacing the value changes the fingerprint; the old tail is gone from the listing.
    let next = format!("FAKE-access-token-{}", unique("b"));
    call(
        Method::PUT,
        &h,
        &path("access_token"),
        Some(&t),
        Some(json!({ "value": next })),
    )
    .await
    .assert_status(200);
    let listing = list(&h, &t).await;
    assert_eq!(
        status_of(&listing, "access_token")["fingerprint"],
        &next[next.len() - 4..]
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn the_database_holds_ciphertext_with_a_fresh_nonce_never_the_plaintext() {
    let h = host("acme");
    let t = admin(&h).await;
    let value = format!("FAKE-app-secret-{}", unique("c"));
    call(
        Method::PUT,
        &h,
        &path("app_secret"),
        Some(&t),
        Some(json!({ "value": value })),
    )
    .await
    .assert_status(200);

    let (ct1, nonce1, key_id, print) = stored_row("acme", "app_secret").await;
    assert_eq!(key_id, "v1");
    assert_eq!(print, &value[value.len() - 4..]);
    assert_eq!(nonce1.len(), 12);
    assert_eq!(ct1.len(), value.len() + 16, "AES-GCM adds a 16-byte tag");
    assert!(
        !ct1.windows(value.len()).any(|w| w == value.as_bytes()),
        "plaintext found in the ciphertext column"
    );
    let all_text: String = sqlx::query_scalar(
        "SELECT t::text FROM external_credentials t \
         WHERE tenant_id = $1 AND provider = 'meta_cloud_app_secret'",
    )
    .bind(tenant_id(&sql().await, "acme").await)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert!(
        !all_text.contains(&value),
        "the whole row never contains the plaintext"
    );

    // The same value written again is sealed with a new nonce, so the bytes differ.
    call(
        Method::PUT,
        &h,
        &path("app_secret"),
        Some(&t),
        Some(json!({ "value": value })),
    )
    .await
    .assert_status(200);
    let (ct2, nonce2, ..) = stored_row("acme", "app_secret").await;
    assert_ne!(nonce1, nonce2);
    assert_ne!(ct1, ct2);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn audit_rows_carry_the_kind_and_fingerprint_but_never_the_value() {
    let h = host("acme");
    let t = admin(&h).await;
    let n0 = credential_audit("acme").await.len();
    let first = format!("FAKE-verify-token-{}", unique("d"));
    let second = format!("FAKE-verify-token-{}", unique("e"));
    for v in [&first, &second] {
        call(
            Method::PUT,
            &h,
            &path("verify_token"),
            Some(&t),
            Some(json!({ "value": v })),
        )
        .await
        .assert_status(200);
    }
    let rows = credential_audit("acme").await;
    let mine = &rows[n0..];
    assert_eq!(mine.len(), 2);
    let (ct, ..) = stored_row("acme", "verify_token").await;
    let hex: String = ct.iter().map(|b| format!("{b:02x}")).collect();
    for (action, target, before, after) in mine {
        assert_eq!(target, "external_credential");
        for text in [before, after] {
            for secret in [&first, &second] {
                assert!(
                    !text.contains(secret.as_str()),
                    "audit row contains a credential: {text}"
                );
                assert!(
                    !text.contains(&secret[..secret.len() - 4]),
                    "audit row contains more than the fingerprint"
                );
            }
            assert!(!text.contains(&hex), "audit row contains the ciphertext");
        }
        assert!(after.contains("last4"), "{action}: {after}");
    }
    assert!(
        mine[1].2.contains(&first[first.len() - 4..]),
        "update row records the previous fingerprint"
    );
    assert_eq!(mine[1].0, "update");
    assert!(mine[1].3.contains(&second[second.len() - 4..]));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn invalid_credential_requests_are_rejected_without_echo_and_store_nothing() {
    let h = host("acme");
    let t = admin(&h).await;
    let baseline = format!("FAKE-baseline-{}", unique("f"));
    call(
        Method::PUT,
        &h,
        &path("access_token"),
        Some(&t),
        Some(json!({ "value": baseline })),
    )
    .await
    .assert_status(200);
    let before = (
        stored_row("acme", "access_token").await,
        credential_audit("acme").await.len(),
    );

    let leaky = "FAKE-leaky-secret-98765";
    for (body, why) in [
        (json!({ "value": "short" }), "too short"),
        (json!({ "value": "has a space in it" }), "whitespace"),
        (
            json!({ "value": "line\nbreak-inside-it" }),
            "control character",
        ),
        (json!({ "value": "ünicode-value-12345" }), "non-ASCII"),
        (json!({ "value": "x".repeat(4097) }), "too long"),
        (json!({ "value": 9876543210u64 }), "number"),
        (json!({ "value": null }), "null"),
        (json!({}), "missing"),
        (json!({ "value": leaky, "extra": 1 }), "unknown member"),
        (json!([leaky]), "not an object"),
    ] {
        let res = call(Method::PUT, &h, &path("access_token"), Some(&t), Some(body)).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(
            !res.text.contains(leaky) && !res.text.contains("9876543210"),
            "{why}: echoed {}",
            res.text
        );
    }
    call(
        Method::PUT,
        &h,
        &path("password"),
        Some(&t),
        Some(json!({ "value": leaky })),
    )
    .await
    .assert_problem(404, "NOT_FOUND");
    let after = (
        stored_row("acme", "access_token").await,
        credential_audit("acme").await.len(),
    );
    assert_eq!(
        after, before,
        "rejected requests changed neither the row nor the audit trail"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn credentials_are_per_tenant() {
    let (ha, hg) = (host("acme"), host("globex"));
    let (ta, tg) = (admin(&ha).await, admin(&hg).await);
    let a_value = format!("FAKE-acme-token-{}", unique("g"));
    let g_value = format!("FAKE-globex-token-{}", unique("h"));
    call(
        Method::PUT,
        &ha,
        &path("access_token"),
        Some(&ta),
        Some(json!({ "value": a_value })),
    )
    .await
    .assert_status(200);
    call(
        Method::PUT,
        &hg,
        &path("access_token"),
        Some(&tg),
        Some(json!({ "value": g_value })),
    )
    .await
    .assert_status(200);
    assert_eq!(
        status_of(&list(&ha, &ta).await, "access_token")["fingerprint"],
        &a_value[a_value.len() - 4..]
    );
    assert_eq!(
        status_of(&list(&hg, &tg).await, "access_token")["fingerprint"],
        &g_value[g_value.len() - 4..]
    );
    let (a_row, g_row) = (
        stored_row("acme", "access_token").await,
        stored_row("globex", "access_token").await,
    );
    assert_ne!(a_row.0, g_row.0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD, LIMITS_BASE_URL"]
async fn a_server_without_a_master_key_manages_lines_but_answers_503_for_credentials() {
    // The second server (default limits, no CHANNEL_SECRETS_KEY) trusts X-Forwarded-For from
    // this machine, so a private client address keeps this login out of the other suites' budget.
    let base = env("LIMITS_BASE_URL");
    let fwd = Some(("x-forwarded-for", "203.0.113.69"));
    let h = host("acme");
    let t = login_on(&base, fwd, &h).await;
    let pool = sql().await;
    let acme = tenant_id(&pool, "acme").await;
    let rows_before: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM external_credentials \
             WHERE tenant_id = $1 AND provider LIKE 'meta\\_cloud\\_%'",
    )
    .bind(acme)
    .fetch_one(&pool)
    .await
    .unwrap();
    let audit0 = credential_audit("acme").await.len();

    let list = call_on(&base, fwd, Method::GET, &h, BASE, Some(&t), None).await;
    list.assert_status(200);
    assert_eq!(list.body["encryptionEnabled"], false);
    let value = "FAKE-no-key-value-0000";
    let put = call_on(
        &base,
        fwd,
        Method::PUT,
        &h,
        &path("access_token"),
        Some(&t),
        Some(json!({ "value": value })),
    )
    .await;
    put.assert_problem(503, "INTEGRATIONS_NOT_CONFIGURED");
    assert!(!put.text.contains(value));
    let rows_after: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM external_credentials \
             WHERE tenant_id = $1 AND provider LIKE 'meta\\_cloud\\_%'",
    )
    .bind(acme)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(rows_after, rows_before, "nothing stored without a key");
    assert_eq!(
        credential_audit("acme").await.len(),
        audit0,
        "nothing audited without a key"
    );

    // Lines still work without the key.
    let body = json!({ "channel": "Whatsapp", "externalLineId": phone_id(), "displayName": "FAKE keyless" });
    call_on(
        &base,
        fwd,
        Method::POST,
        &h,
        &format!("{BASE}/lines"),
        Some(&t),
        Some(body),
    )
    .await
    .assert_status(201);
}

/// The setup-section audit rows of the Meta credentials (they live in `external_credentials`).
async fn credential_audit(slug: &str) -> Vec<(String, String, String, String)> {
    let pool = sql().await;
    sqlx::query_as(
        "SELECT action, target_type, coalesce(before::text, ''), coalesce(after::text, '') \
         FROM setup_audit_trail WHERE tenant_id = $1 AND section = 'external_credentials' \
           AND target_key LIKE 'meta\\_cloud\\_%' ORDER BY created_at, id",
    )
    .bind(tenant_id(&pool, slug).await)
    .fetch_all(&pool)
    .await
    .unwrap()
}

fn sub_of(token: &str) -> Uuid {
    use base64::Engine;
    let payload = token.split('.').nth(1).unwrap();
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .unwrap();
    let claims: Value = serde_json::from_slice(&bytes).unwrap();
    claims["sub"].as_str().unwrap().parse().unwrap()
}

/// A fresh user holding exactly `grants` (e.g. `setup:manage`), and its token.
pub(super) async fn user_with(host: &str, admin_token: &str, grants: &[&str]) -> String {
    let user = plain_user(host, admin_token).await;
    let key = unique("meta-set-");
    let body = json!({ "key": key, "label": "Meta credentials", "grants": grants });
    call(
        Method::POST,
        host,
        "/api/v1/permission-sets",
        Some(admin_token),
        Some(body),
    )
    .await
    .assert_status(201);
    call(
        Method::POST,
        host,
        &format!("/api/v1/users/{}/permission-sets/{key}", sub_of(&user)),
        Some(admin_token),
        Some(json!({})),
    )
    .await
    .assert_status(201);
    user
}

async fn meta_rows(slug: &str) -> i64 {
    let pool = sql().await;
    sqlx::query_scalar(
        "SELECT count(*) FROM external_credentials \
         WHERE tenant_id = $1 AND provider LIKE 'meta\\_cloud\\_%'",
    )
    .bind(tenant_id(&pool, slug).await)
    .fetch_one(&pool)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn writing_meta_credentials_needs_the_external_credentials_grant_and_stores_nothing_without_it()
 {
    let h = host("acme");
    let t = admin(&h).await;
    // `setup:manage` alone (the old gate) is not enough any more (AGENTS rule 8).
    let manager = user_with(&h, &t, &["setup:manage", "tool.sellium-channels:execute"]).await;
    let value = format!("FAKE-no-grant-{}", unique("n"));
    let (rows, audits) = (
        meta_rows("acme").await,
        credential_audit("acme").await.len(),
    );
    let res = call(
        Method::PUT,
        &h,
        &path("app_secret"),
        Some(&manager),
        Some(json!({ "value": value })),
    )
    .await;
    res.assert_problem(403, "FORBIDDEN");
    assert!(!res.text.contains(&value));
    assert_eq!(meta_rows("acme").await, rows, "nothing stored");
    assert_eq!(
        credential_audit("acme").await.len(),
        audits,
        "nothing audited"
    );

    // With `tool.external-credentials:execute` (and the old capability) it is stored.
    let granted = user_with(
        &h,
        &t,
        &[
            "setup:manage",
            "tool.sellium-channels:execute",
            "tool.external-credentials:execute",
        ],
    )
    .await;
    call(
        Method::PUT,
        &h,
        &path("app_secret"),
        Some(&granted),
        Some(json!({ "value": value })),
    )
    .await
    .assert_status(200);
    assert_eq!(
        stored_row("acme", "app_secret").await.3,
        &value[value.len() - 4..]
    );
    let listing = call(Method::GET, &h, BASE, Some(&granted), None).await;
    assert!(!listing.text.contains(&value));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn meta_credentials_live_in_external_credentials_and_never_come_back_in_clear() {
    let h = host("acme");
    let t = admin(&h).await;
    let value = format!("FAKE-meta-secret-{}", unique("m"));
    let old_rows = |slug: &'static str| async move {
        let pool = sql().await;
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM channel_credentials WHERE tenant_id = $1 AND kind = 'app_secret' \
               AND updated_at > now() - interval '1 minute'",
        )
        .bind(tenant_id(&pool, slug).await)
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    let legacy_before = old_rows("acme").await;
    call(
        Method::PUT,
        &h,
        &path("app_secret"),
        Some(&t),
        Some(json!({ "value": value })),
    )
    .await
    .assert_status(200);
    assert_eq!(
        old_rows("acme").await,
        legacy_before,
        "nothing written to the old table"
    );
    let (ct, _, _, last4) = stored_row("acme", "app_secret").await;
    assert_eq!(last4, &value[value.len() - 4..]);
    assert!(!ct.windows(value.len()).any(|w| w == value.as_bytes()));
    // The Credenciales externas page lists it, write-only like the others.
    let ext = call(
        Method::GET,
        &h,
        "/api/v1/admin/external-credentials",
        Some(&t),
        None,
    )
    .await;
    ext.assert_status(200);
    assert!(ext.text.contains("meta_cloud_app_secret"), "{}", ext.text);
    assert!(!ext.text.contains(&value));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn the_channel_listing_is_per_tenant_after_the_move() {
    let (ha, hg) = (host("acme"), host("globex"));
    let (ta, tg) = (admin(&ha).await, admin(&hg).await);
    let value = format!("FAKE-iso-secret-{}", unique("i"));
    call(
        Method::PUT,
        &ha,
        &path("verify_token"),
        Some(&ta),
        Some(json!({ "value": value })),
    )
    .await
    .assert_status(200);
    let theirs = list(&hg, &tg).await;
    assert_ne!(
        status_of(&theirs, "verify_token")["fingerprint"],
        &value[value.len() - 4..],
        "globex does not see acme's credential"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn the_generic_endpoints_refuse_the_reserved_meta_keys_and_change_nothing() {
    let h = host("acme");
    let t = admin(&h).await;
    let value = format!("FAKE-reserved-{}", unique("z"));
    call(
        Method::PUT,
        &h,
        &path("app_secret"),
        Some(&t),
        Some(json!({ "value": value })),
    )
    .await
    .assert_status(200);
    let before = (
        stored_row("acme", "app_secret").await,
        meta_rows("acme").await,
        credential_audit("acme").await.len(),
    );
    let generic = "/api/v1/admin/external-credentials";
    let hostile = format!("FAKE-hostile-{}", unique("y"));
    for key in [
        "meta_cloud_app_secret",
        "meta_cloud_access_token",
        "meta_cloud_other",
    ] {
        let put = call(
            Method::PUT,
            &h,
            &format!("{generic}/{key}"),
            Some(&t),
            Some(json!({ "secret": hostile })),
        )
        .await;
        put.assert_problem(422, "CREDENTIAL_MANAGED_BY_CHANNEL");
        assert!(!put.text.contains(&hostile) && !put.text.contains(&value));
        let del = call(
            Method::DELETE,
            &h,
            &format!("{generic}/{key}"),
            Some(&t),
            None,
        )
        .await;
        del.assert_problem(422, "CREDENTIAL_MANAGED_BY_CHANNEL");
    }
    let after = (
        stored_row("acme", "app_secret").await,
        meta_rows("acme").await,
        credential_audit("acme").await.len(),
    );
    assert_eq!(
        after, before,
        "nothing written, replaced, deleted or audited"
    );

    let listing = call(Method::GET, &h, generic, Some(&t), None).await;
    listing.assert_status(200);
    assert!(listing.text.contains("meta_cloud_app_secret"));
    assert!(!listing.text.contains(&value) && !listing.text.contains("ciphertext"));
}
