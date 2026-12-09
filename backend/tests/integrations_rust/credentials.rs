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
        "SELECT ciphertext, nonce, key_id, fingerprint FROM channel_credentials \
         WHERE tenant_id = $1 AND provider = 'meta_cloud' AND kind = $2",
    )
    .bind(tenant_id(&pool, slug).await)
    .bind(kind)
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
        "SELECT t::text FROM channel_credentials t WHERE tenant_id = $1 AND kind = 'app_secret'",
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
    let n0 = audit("acme").await.len();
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
    let rows = audit("acme").await;
    let mine = &rows[n0..];
    assert_eq!(mine.len(), 2);
    let (ct, ..) = stored_row("acme", "verify_token").await;
    let hex: String = ct.iter().map(|b| format!("{b:02x}")).collect();
    for (action, target, before, after) in mine {
        assert_eq!(target, "channel_credential");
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
        assert!(
            after.contains("verify_token") && after.contains("fingerprint"),
            "{action}: {after}"
        );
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
        audit("acme").await.len(),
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
        audit("acme").await.len(),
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
    let rows_before: i64 =
        sqlx::query_scalar("SELECT count(*) FROM channel_credentials WHERE tenant_id = $1")
            .bind(acme)
            .fetch_one(&pool)
            .await
            .unwrap();
    let audit0 = audit("acme").await.len();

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
    let rows_after: i64 =
        sqlx::query_scalar("SELECT count(*) FROM channel_credentials WHERE tenant_id = $1")
            .bind(acme)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(rows_after, rows_before, "nothing stored without a key");
    assert_eq!(
        audit("acme").await.len(),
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
