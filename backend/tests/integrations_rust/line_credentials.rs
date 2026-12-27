//! Account id and credential references of a line (S27, migration 0108).

use super::*;

const CREDENTIALS: &str = "/api/v1/admin/external-credentials";
const FIELDS: [&str; 3] = ["accountId", "accessTokenCredential", "appSecretCredential"];

async fn credential(host: &str, token: &str, key: &str, body: Value) {
    let path = format!("{CREDENTIALS}/{key}");
    call(Method::PUT, host, &path, Some(token), Some(body))
        .await
        .assert_status(200);
}

fn line_of(listing: &Value, id: &str) -> Value {
    listing["lines"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["id"] == id)
        .unwrap()
        .clone()
}

fn pointers(res: &Res) -> Vec<String> {
    res.assert_problem(400, "VALIDATION_ERROR");
    res.body["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["pointer"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_line_keeps_its_account_and_credential_references_and_they_can_be_cleared() {
    let h = host("acme");
    let t = admin(&h).await;
    let (token_key, secret_key) = (unique("wa_token_"), unique("wa_secret_"));
    let secret = format!("FAKE-line-secret-{}", unique("v"));
    for key in [&token_key, &secret_key] {
        credential(&h, &t, key, json!({ "secret": secret })).await;
    }
    let audit0 = audit("acme").await.len();

    let body = json!({ "channel": "Whatsapp", "externalLineId": phone_id(), "displayName": "FAKE",
        "accountId": "102938475610", "accessTokenCredential": token_key,
        "appSecretCredential": secret_key });
    let path = format!("{BASE}/lines");
    let created = call(Method::POST, &h, &path, Some(&t), Some(body)).await;
    created.assert_status(201);
    assert_eq!(created.body["accountId"], "102938475610");
    assert_eq!(created.body["accessTokenCredential"], token_key.as_str());
    assert_eq!(created.body["appSecretCredential"], secret_key.as_str());
    assert!(!created.text.contains(&secret), "{}", created.text);
    let id = created.body["id"].as_str().unwrap().to_string();
    assert_eq!(line_of(&list(&h, &t).await, &id), created.body);

    // In use: the credential cannot be removed.
    for key in [&token_key, &secret_key] {
        let res = call(
            Method::DELETE,
            &h,
            &format!("{CREDENTIALS}/{key}"),
            Some(&t),
            None,
        )
        .await;
        res.assert_problem(409, "CREDENTIAL_IN_USE");
        assert!(!res.text.contains(&secret), "{}", res.text);
    }

    // A PATCH without the members leaves them; null clears them.
    let line = format!("{BASE}/lines/{id}");
    let renamed = call(
        Method::PATCH,
        &h,
        &line,
        Some(&t),
        Some(json!({ "displayName": "FAKE 2" })),
    )
    .await;
    renamed.assert_status(200);
    for field in FIELDS {
        assert_eq!(renamed.body[field], created.body[field], "{field}");
    }
    let cleared = call(
        Method::PATCH,
        &h,
        &line,
        Some(&t),
        Some(json!({ "accountId": null, "accessTokenCredential": null, "appSecretCredential": null })),
    )
    .await;
    cleared.assert_status(200);
    for field in FIELDS {
        assert_eq!(cleared.body[field], Value::Null, "{field}");
    }
    assert_eq!(line_of(&list(&h, &t).await, &id), cleared.body);

    let rows = audit("acme").await;
    let mine = &rows[audit0..];
    assert_eq!(mine.len(), 3, "create, rename, clear");
    for part in [&token_key, &secret_key, &"102938475610".to_string()] {
        assert!(mine[0].3.contains(part.as_str()), "{}", mine[0].3);
        assert!(mine[2].2.contains(part.as_str()) && !mine[2].3.contains(part.as_str()));
    }
    assert!(
        mine.iter()
            .all(|r| !r.2.contains(&secret) && !r.3.contains(&secret))
    );

    for key in [&token_key, &secret_key] {
        call(
            Method::DELETE,
            &h,
            &format!("{CREDENTIALS}/{key}"),
            Some(&t),
            None,
        )
        .await
        .assert_status(200);
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn an_unusable_account_or_credential_reference_is_refused_and_stores_nothing() {
    let (h, hg) = (host("acme"), host("globex"));
    let (t, tg) = (admin(&h).await, admin(&hg).await);
    let (foreign, basic) = (unique("wa_foreign_"), unique("wa_basic_"));
    credential(&hg, &tg, &foreign, json!({ "secret": "FAKE-globex-1234" })).await;
    credential(
        &h,
        &t,
        &basic,
        json!({ "secret": "FAKE-basic-1234", "authType": "basic", "username": "fake" }),
    )
    .await;
    let line = create_line(&h, &t, &phone_id(), "FAKE refs").await;
    line.assert_status(201);
    let id = line.body["id"].as_str().unwrap().to_string();
    let (count, audit0) = (
        list(&h, &t).await["lines"].as_array().unwrap().len(),
        audit("acme").await.len(),
    );

    let long = "1".repeat(33);
    let mut bad: Vec<(&str, &str)> = vec![
        ("accountId", ""),
        ("accountId", "12a"),
        ("accountId", " 12"),
        ("accountId", &long),
    ];
    for field in ["accessTokenCredential", "appSecretCredential"] {
        bad.extend([
            (field, "no_such_credential"),
            (field, foreign.as_str()),
            (field, basic.as_str()),
            (field, ""),
        ]);
    }
    for (field, value) in bad {
        let mut body =
            json!({ "channel": "Whatsapp", "externalLineId": phone_id(), "displayName": "FAKE" });
        body[field] = json!(value);
        let path = format!("{BASE}/lines");
        let res = call(Method::POST, &h, &path, Some(&t), Some(body)).await;
        assert_eq!(pointers(&res), [format!("/{field}")], "{value:?}");
        let patch = format!("{BASE}/lines/{id}");
        let res = call(
            Method::PATCH,
            &h,
            &patch,
            Some(&t),
            Some(json!({ field: value })),
        )
        .await;
        assert_eq!(pointers(&res), [format!("/{field}")], "{value:?}");
    }
    let after = list(&h, &t).await;
    assert_eq!(after["lines"].as_array().unwrap().len(), count);
    assert_eq!(line_of(&after, &id), line.body);
    assert_eq!(audit("acme").await.len(), audit0);
}

/// The stored row of an external credential, as text.
async fn credential_row(key: &str) -> String {
    let pool = sql().await;
    sqlx::query_scalar(
        "SELECT t::text FROM external_credentials t WHERE tenant_id = $1 AND provider = $2",
    )
    .bind(tenant_id(&pool, "acme").await)
    .bind(key)
    .fetch_one(&pool)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn naming_or_clearing_a_key_and_turning_a_line_on_or_off_need_the_credentials_tool() {
    let h = host("acme");
    let t = admin(&h).await;
    let setup =
        super::credentials::user_with(&h, &t, &["setup:manage", "tool.sellium-channels:execute"])
            .await;
    let both = [
        "setup:manage",
        "tool.sellium-channels:execute",
        "tool.external-credentials:execute",
    ];
    let allowed = super::credentials::user_with(&h, &t, &both).await;
    let key = unique("wa_perm_");
    credential(&h, &t, &key, json!({ "secret": "FAKE-perm-1234" })).await;
    let path = format!("{BASE}/lines");
    let new = |field: &str| {
        let mut body =
            json!({ "channel": "Whatsapp", "externalLineId": phone_id(), "displayName": "FAKE" });
        body[field] = json!(key);
        body
    };
    let line = create_line(&h, &t, &phone_id(), "FAKE no reference").await;
    line.assert_status(201);
    let id = line.body["id"].as_str().unwrap().to_string();
    let patch = format!("{BASE}/lines/{id}");
    let (count, audit0) = (
        list(&h, &t).await["lines"].as_array().unwrap().len(),
        audit("acme").await.len(),
    );

    for field in ["accessTokenCredential", "appSecretCredential"] {
        call(Method::POST, &h, &path, Some(&setup), Some(new(field)))
            .await
            .assert_problem(403, "FORBIDDEN");
        let body = json!({ field: key, "displayName": "FAKE changed" });
        call(Method::PATCH, &h, &patch, Some(&setup), Some(body))
            .await
            .assert_problem(403, "FORBIDDEN");
    }
    let after = list(&h, &t).await;
    assert_eq!(after["lines"].as_array().unwrap().len(), count);
    assert_eq!(line_of(&after, &id), line.body);
    assert_eq!(audit("acme").await.len(), audit0);

    let body = json!({ "appSecretCredential": key });
    call(Method::PATCH, &h, &patch, Some(&allowed), Some(body))
        .await
        .assert_status(200);
    let (named, audit1) = (line_of(&list(&h, &t).await, &id), audit("acme").await.len());
    // Removing a key, or turning the line off or on, changes what it receives and answers.
    for body in [
        json!({ "appSecretCredential": null, "displayName": "FAKE changed" }),
        json!({ "accessTokenCredential": null }),
        json!({ "isActive": false }),
        json!({ "isActive": true }),
    ] {
        call(Method::PATCH, &h, &patch, Some(&setup), Some(body))
            .await
            .assert_problem(403, "FORBIDDEN");
    }
    assert_eq!(line_of(&list(&h, &t).await, &id), named, "nothing written");
    assert_eq!(audit("acme").await.len(), audit1, "nothing audited");
    // Without the tool: the other members, as before.
    let body = json!({ "displayName": "FAKE renamed", "accountId": "123" });
    call(Method::PATCH, &h, &patch, Some(&setup), Some(body))
        .await
        .assert_status(200);
    for body in [
        json!({ "isActive": false }),
        json!({ "accessTokenCredential": null, "appSecretCredential": null }),
    ] {
        call(Method::PATCH, &h, &patch, Some(&allowed), Some(body))
            .await
            .assert_status(200);
    }
    let cleared = line_of(&list(&h, &t).await, &id);
    assert_eq!(cleared["appSecretCredential"], Value::Null);
    assert_eq!(cleared["isActive"], false);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_credential_a_line_names_cannot_stop_being_bearer() {
    let h = host("acme");
    let t = admin(&h).await;
    let (token_key, secret_key) = (unique("wa_type_t_"), unique("wa_type_s_"));
    for key in [&token_key, &secret_key] {
        credential(&h, &t, key, json!({ "secret": "FAKE-type-1234" })).await;
    }
    let body = json!({ "channel": "Whatsapp", "externalLineId": phone_id(), "displayName": "FAKE",
        "accessTokenCredential": token_key, "appSecretCredential": secret_key });
    let path = format!("{BASE}/lines");
    let line = call(Method::POST, &h, &path, Some(&t), Some(body)).await;
    line.assert_status(201);

    let others = [
        json!({ "secret": "FAKE-other-5678", "authType": "basic", "username": "fake" }),
        json!({ "secret": "FAKE-other-5678", "authType": "header", "headerName": "X-Fake" }),
    ];
    for key in [&token_key, &secret_key] {
        let before = credential_row(key).await;
        for body in &others {
            let url = format!("{CREDENTIALS}/{key}");
            let res = call(Method::PUT, &h, &url, Some(&t), Some(body.clone())).await;
            res.assert_problem(409, "CREDENTIAL_IN_USE");
            assert!(!res.text.contains("FAKE-other-5678"), "{}", res.text);
        }
        assert_eq!(credential_row(key).await, before);
        // Rotating the secret is still allowed.
        credential(&h, &t, key, json!({ "secret": "FAKE-rotated-9999" })).await;
    }
    let patch = format!("{BASE}/lines/{}", line.body["id"].as_str().unwrap());
    let body = json!({ "accessTokenCredential": null, "appSecretCredential": null });
    call(Method::PATCH, &h, &patch, Some(&t), Some(body))
        .await
        .assert_status(200);
    credential(&h, &t, &token_key, others[0].clone()).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_credential_deleted_while_it_is_being_named_is_the_same_field_error_as_a_missing_one() {
    let h = host("acme");
    let t = admin(&h).await;
    let line = create_line(&h, &t, &phone_id(), "FAKE race").await;
    line.assert_status(201);
    let lines = format!("{BASE}/lines");
    let patch = format!("{lines}/{}", line.body["id"].as_str().unwrap());
    let pool = sql().await;

    for (method, path, field, statement) in [
        (
            Method::POST,
            &lines,
            "accessTokenCredential",
            "INSERT INTO channel_lines",
        ),
        (
            Method::PATCH,
            &patch,
            "appSecretCredential",
            "UPDATE channel_lines SET",
        ),
    ] {
        let key = unique("wa_race_");
        credential(&h, &t, &key, json!({ "secret": "FAKE-race-1234" })).await;
        let mut body = json!({ field: key });
        if method == Method::POST {
            body["channel"] = json!("Whatsapp");
            body["externalLineId"] = json!(phone_id());
            body["displayName"] = json!("FAKE race");
        }
        // Deleted but not committed: the check still sees it, the write waits for this.
        let mut delete = pool.begin().await.unwrap();
        sqlx::query("DELETE FROM external_credentials WHERE provider = $1")
            .bind(&key)
            .execute(&mut *delete)
            .await
            .unwrap();
        let (h2, t2, path2) = (h.clone(), t.clone(), path.to_string());
        let request =
            tokio::spawn(async move { call(method, &h2, &path2, Some(&t2), Some(body)).await });
        let waiting = "SELECT count(*) FROM pg_stat_activity \
             WHERE wait_event_type = 'Lock' AND datname = current_database() \
               AND query LIKE $1 || '%'";
        let watch = sql().await;
        for attempt in 0.. {
            let blocked: i64 = sqlx::query_scalar(waiting)
                .bind(statement)
                .fetch_one(&watch)
                .await
                .unwrap();
            if blocked > 0 {
                break;
            }
            assert!(attempt < 200, "the write never waited for the delete");
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        delete.commit().await.unwrap();
        let res = request.await.unwrap();
        assert_eq!(pointers(&res), [format!("/{field}")]);
    }
}
