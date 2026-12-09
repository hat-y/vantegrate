//! Lines: the `setup:manage` gate, create/list/update/disable, validation, the global uniqueness
//! of a provider line, tenant isolation, the audit rows and `resolve_channel_line`.

use super::*;

fn find<'a>(listing: &'a Value, id: &str) -> Option<&'a Value> {
    listing["lines"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["id"] == id)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn without_setup_manage_every_route_is_refused_and_nothing_changes() {
    let h = host("acme");
    let t = admin(&h).await;
    let user = plain_user(&h, &t).await;
    let (lines_before, audit_before) = (
        list(&h, &t).await["lines"].clone(),
        audit("acme").await.len(),
    );
    let ext = phone_id();
    let known = create_line(&h, &t, &phone_id(), "FAKE gate line").await;
    known.assert_status(201);
    let known_id = known.body["id"].as_str().unwrap().to_string();

    for token in [Some(user.as_str()), None] {
        let (status, code) = if token.is_some() {
            (403, "FORBIDDEN")
        } else {
            (401, "UNAUTHORIZED")
        };
        call(Method::GET, &h, BASE, token, None)
            .await
            .assert_problem(status, code);
        let body = json!({ "channel": "Whatsapp", "externalLineId": ext, "displayName": "FAKE" });
        call(
            Method::POST,
            &h,
            &format!("{BASE}/lines"),
            token,
            Some(body),
        )
        .await
        .assert_problem(status, code);
        let body = json!({ "isActive": false });
        call(
            Method::PATCH,
            &h,
            &format!("{BASE}/lines/{known_id}"),
            token,
            Some(body),
        )
        .await
        .assert_problem(status, code);
        let body = json!({ "value": "FAKE-denied-value-1234" });
        call(
            Method::PUT,
            &h,
            &format!("{BASE}/credentials/access_token"),
            token,
            Some(body),
        )
        .await
        .assert_problem(status, code);
    }
    let after = list(&h, &t).await;
    assert!(
        find(&after, &known_id).unwrap()["isActive"]
            .as_bool()
            .unwrap(),
        "refused PATCH changed nothing"
    );
    assert!(
        after["lines"]
            .as_array()
            .unwrap()
            .iter()
            .all(|l| l["externalLineId"] != ext),
        "refused POST created nothing"
    );
    assert_eq!(
        after["lines"].as_array().unwrap().len(),
        lines_before.as_array().unwrap().len() + 1
    );
    assert_eq!(
        audit("acme").await.len(),
        audit_before + 1,
        "only the setup line's own audit row"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn create_list_update_and_disable_a_line_with_audit_rows() {
    let h = host("acme");
    let t = admin(&h).await;
    let ext = phone_id();
    let audit0 = audit("acme").await.len();

    let created = create_line(&h, &t, &ext, "  FAKE Ventas  ").await;
    created.assert_status(201);
    let id = created.body["id"].as_str().unwrap().to_string();
    assert_eq!(Uuid::parse_str(&id).unwrap().get_version_num(), 7, "UUIDv7");
    assert_eq!(created.body["channel"], "Whatsapp");
    assert_eq!(created.body["provider"], "meta_cloud");
    assert_eq!(created.body["externalLineId"], ext.as_str());
    assert_eq!(created.body["displayName"], "FAKE Ventas", "trimmed");
    assert_eq!(created.body["isActive"], true);

    let listing = list(&h, &t).await;
    assert_eq!(find(&listing, &id).unwrap(), &created.body);
    assert_eq!(audit("acme").await.len(), audit0 + 1);

    let renamed = call(
        Method::PATCH,
        &h,
        &format!("{BASE}/lines/{id}"),
        Some(&t),
        Some(json!({ "displayName": "FAKE Soporte" })),
    )
    .await;
    renamed.assert_status(200);
    assert_eq!(renamed.body["displayName"], "FAKE Soporte");
    assert_eq!(renamed.body["isActive"], true);
    assert_eq!(renamed.body["externalLineId"], ext.as_str());

    let off = call(
        Method::PATCH,
        &h,
        &format!("{BASE}/lines/{id}"),
        Some(&t),
        Some(json!({ "isActive": false })),
    )
    .await;
    off.assert_status(200);
    assert_eq!(off.body["isActive"], false);
    assert_eq!(off.body["displayName"], "FAKE Soporte");
    assert_eq!(
        find(&list(&h, &t).await, &id).unwrap()["isActive"],
        false,
        "disabled lines stay listed"
    );

    // Same values again: 200, nothing written, nothing audited.
    let n = audit("acme").await.len();
    let same = call(
        Method::PATCH,
        &h,
        &format!("{BASE}/lines/{id}"),
        Some(&t),
        Some(json!({ "isActive": false, "displayName": "FAKE Soporte" })),
    )
    .await;
    same.assert_status(200);
    assert_eq!(
        same.body["updatedAt"], off.body["updatedAt"],
        "a no-op does not touch the row"
    );
    assert_eq!(
        audit("acme").await.len(),
        n,
        "no-op PATCH writes no audit row"
    );

    let rows = audit("acme").await;
    let mine: Vec<_> = rows[audit0..].iter().collect();
    assert_eq!(mine.len(), 3, "create + two real changes");
    assert_eq!(
        (mine[0].0.as_str(), mine[0].1.as_str()),
        ("create", "channel_line")
    );
    assert!(mine[0].3.contains(&ext) && mine[0].2.is_empty());
    assert_eq!(mine[2].0, "update");
    assert!(mine[2].2.contains("\"isActive\": true") && mine[2].3.contains("\"isActive\": false"));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn invalid_requests_are_400_or_404_and_store_nothing() {
    let h = host("acme");
    let t = admin(&h).await;
    let before = list(&h, &t).await["lines"].as_array().unwrap().len();
    let audit0 = audit("acme").await.len();
    let ok =
        |c: &str, e: &str, n: &str| json!({ "channel": c, "externalLineId": e, "displayName": n });
    let long_name = "n".repeat(121);
    let long_id = "9".repeat(101);
    for (body, pointer) in [
        (ok("Telegram", "123456", "FAKE"), "/channel"),
        (ok("", "123456", "FAKE"), "/channel"),
        (ok("Whatsapp", "", "FAKE"), "/externalLineId"),
        (ok("Whatsapp", "12 34", "FAKE"), "/externalLineId"),
        (ok("Whatsapp", "12/34", "FAKE"), "/externalLineId"),
        (ok("Whatsapp", &long_id, "FAKE"), "/externalLineId"),
        (ok("Whatsapp", "123456", "   "), "/displayName"),
        (ok("Whatsapp", "123456", &long_name), "/displayName"),
        (
            json!({ "channel": "Whatsapp", "externalLineId": "123456", "displayName": "FAKE", "provider": "x" }),
            "/provider",
        ),
    ] {
        let res = call(
            Method::POST,
            &h,
            &format!("{BASE}/lines"),
            Some(&t),
            Some(body.clone()),
        )
        .await;
        res.assert_problem(400, "VALIDATION_ERROR");
        let pointers: Vec<_> = res.body["errors"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["pointer"].as_str().unwrap().to_string())
            .collect();
        assert!(
            pointers.contains(&pointer.to_string()),
            "{body}: {pointers:?}"
        );
    }
    let line = create_line(&h, &t, &phone_id(), "FAKE patch target").await;
    line.assert_status(201);
    let id = line.body["id"].as_str().unwrap();
    let path = format!("{BASE}/lines/{id}");
    for body in [
        json!({}),
        json!({ "externalLineId": "5555" }),
        json!({ "channel": "Web" }),
        json!({ "tenantId": Uuid::now_v7() }),
        json!({ "isActive": "no" }),
        json!({ "isActive": null }),
        json!({ "displayName": " " }),
    ] {
        let res = call(Method::PATCH, &h, &path, Some(&t), Some(body.clone())).await;
        res.assert_problem(400, "VALIDATION_ERROR");
    }
    let unchanged = list(&h, &t).await;
    assert_eq!(
        find(&unchanged, id).unwrap(),
        &line.body,
        "rejected PATCHes changed nothing"
    );
    assert_eq!(
        unchanged["lines"].as_array().unwrap().len(),
        before + 1,
        "rejected POSTs created nothing"
    );
    assert_eq!(
        audit("acme").await.len(),
        audit0 + 1,
        "only the target's own create row"
    );

    for bad in [Uuid::now_v7().to_string(), "not-a-uuid".to_string()] {
        call(
            Method::PATCH,
            &h,
            &format!("{BASE}/lines/{bad}"),
            Some(&t),
            Some(json!({ "isActive": false })),
        )
        .await
        .assert_problem(404, "CHANNEL_LINE_NOT_FOUND");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_provider_line_is_unique_across_tenants_and_never_leaks_its_owner() {
    let (ha, hg) = (host("acme"), host("globex"));
    let (ta, tg) = (admin(&ha).await, admin(&hg).await);
    let ext = phone_id();
    let first = create_line(&ha, &ta, &ext, "FAKE acme line").await;
    first.assert_status(201);
    let id = first.body["id"].as_str().unwrap().to_string();

    let globex_before = list(&hg, &tg).await["lines"].as_array().unwrap().len();
    let gaudit = audit("globex").await.len();
    let other = create_line(&hg, &tg, &ext, "FAKE globex copy").await;
    other.assert_problem(409, "DUPLICATE_CHANNEL_LINE");
    assert!(
        !other.text.contains("acme"),
        "the owner is not revealed: {}",
        other.text
    );
    let again = create_line(&ha, &ta, &ext, "FAKE acme again").await;
    again.assert_problem(409, "DUPLICATE_CHANNEL_LINE");
    // A different channel for the same provider line is refused too (the key is the provider line).
    let body = json!({ "channel": "Instagram", "externalLineId": ext, "displayName": "FAKE" });
    call(
        Method::POST,
        &ha,
        &format!("{BASE}/lines"),
        Some(&ta),
        Some(body),
    )
    .await
    .assert_problem(409, "DUPLICATE_CHANNEL_LINE");

    let pool = sql().await;
    let owners: Vec<Uuid> = sqlx::query_scalar("SELECT tenant_id FROM channel_lines WHERE provider = 'meta_cloud' AND external_line_id = $1")
        .bind(&ext).fetch_all(&pool).await.unwrap();
    assert_eq!(
        owners,
        [tenant_id(&pool, "acme").await],
        "exactly one row, owned by acme"
    );
    let gl = list(&hg, &tg).await;
    assert_eq!(
        gl["lines"].as_array().unwrap().len(),
        globex_before,
        "globex gained nothing"
    );
    assert!(find(&gl, &id).is_none(), "globex does not see acme's line");
    assert_eq!(
        audit("globex").await.len(),
        gaudit,
        "a refused create writes no audit row"
    );

    // Globex cannot touch acme's line by id.
    call(
        Method::PATCH,
        &hg,
        &format!("{BASE}/lines/{id}"),
        Some(&tg),
        Some(json!({ "isActive": false })),
    )
    .await
    .assert_problem(404, "CHANNEL_LINE_NOT_FOUND");
    assert_eq!(find(&list(&ha, &ta).await, &id).unwrap()["isActive"], true);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn resolve_channel_line_returns_the_owner_ids_only_and_skips_disabled_lines() {
    let h = host("acme");
    let t = admin(&h).await;
    let ext = phone_id();
    let line = create_line(&h, &t, &ext, "FAKE resolve me").await;
    line.assert_status(201);
    let id: Uuid = line.body["id"].as_str().unwrap().parse().unwrap();
    let pool = sql().await;
    let acme = tenant_id(&pool, "acme").await;

    let rows: Vec<(Uuid, Uuid)> =
        sqlx::query_as("SELECT tenant_id, line_id FROM resolve_channel_line('meta_cloud', $1)")
            .bind(&ext)
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(rows, [(acme, id)]);
    let none: Vec<(Uuid, Uuid)> =
        sqlx::query_as("SELECT tenant_id, line_id FROM resolve_channel_line('meta_cloud', $1)")
            .bind(phone_id())
            .fetch_all(&pool)
            .await
            .unwrap();
    assert!(none.is_empty());

    call(
        Method::PATCH,
        &h,
        &format!("{BASE}/lines/{id}"),
        Some(&t),
        Some(json!({ "isActive": false })),
    )
    .await
    .assert_status(200);
    let off: Vec<(Uuid, Uuid)> =
        sqlx::query_as("SELECT tenant_id, line_id FROM resolve_channel_line('meta_cloud', $1)")
            .bind(&ext)
            .fetch_all(&pool)
            .await
            .unwrap();
    assert!(off.is_empty(), "a disabled line resolves to nothing");
}
