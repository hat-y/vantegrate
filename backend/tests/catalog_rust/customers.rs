//! `POST /api/customers/from-agent`: the provider gate, the phone match key, create-then-reuse,
//! the optional `X-Agent-Session-User` owner, audit, validation, tenant isolation.

use super::*;

/// Live Customer records of the tenant, and the audit rows of operation `create` on them.
async fn customers(slug: &str) -> (i64, i64) {
    let pool = sql().await;
    let live = "SELECT count(*) FROM custom_object_records r JOIN object_definitions o ON o.id = r.object_id \
        WHERE r.tenant_id = (SELECT id FROM tenants WHERE slug = $1) AND o.api_name = 'Customer'";
    let audits = "SELECT count(*) FROM custom_object_record_audit a JOIN object_definitions o ON o.id = a.object_id \
        WHERE a.tenant_id = (SELECT id FROM tenants WHERE slug = $1) AND o.api_name = 'Customer' \
        AND a.operation = 'create'";
    let n = |q: &'static str| {
        let pool = pool.clone();
        let slug = slug.to_string();
        async move {
            sqlx::query_scalar::<_, i64>(q)
                .bind(slug)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };
    (n(live).await, n(audits).await)
}

/// `(data, owner_id, created_by)` of one record.
async fn stored(id: &str) -> (Value, Option<Uuid>, Option<Uuid>) {
    sqlx::query_as("SELECT data, owner_id, created_by FROM custom_object_records WHERE id = $1")
        .bind(id.parse::<Uuid>().unwrap())
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

fn phone() -> String {
    format!("+54911{}", &Uuid::now_v7().simple().to_string()[20..])
}

fn body(phone: &str) -> Value {
    json!({ "sessionId": base("sess-"), "channel": "Web", "displayName": "  Ana Pérez ", "phone": phone })
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn a_call_without_or_with_a_wrong_credential_is_401_and_stores_nothing() {
    let host = acme();
    let bytes = serde_json::to_vec(&body(&phone())).unwrap();
    let good = gate_headers(&bytes, None);
    let no_token: Vec<_> = good
        .iter()
        .filter(|(k, _)| *k != "authorization")
        .cloned()
        .collect();
    let wrong_token: Vec<_> = good
        .iter()
        .map(|(k, v)| match *k {
            "authorization" => (*k, "Bearer not-the-provider-token-000000000".to_string()),
            _ => (*k, v.clone()),
        })
        .collect();
    let no_signature: Vec<_> = good
        .iter()
        .filter(|(k, _)| !k.starts_with("x-webhook"))
        .cloned()
        .collect();
    let other_body = gate_headers(b"{}", None);
    let before = customers("acme").await;
    for headers in [Vec::new(), no_token, wrong_token, no_signature, other_body] {
        let res = send(
            Method::POST,
            &host,
            FROM_AGENT,
            &headers,
            Some(bytes.clone()),
        )
        .await;
        res.assert_problem(401, "PROVIDER_UNAUTHORIZED");
    }
    // A user session is not a provider credential either.
    let jwt = vec![("authorization", format!("Bearer {}", admin(&host).await))];
    send(Method::POST, &host, FROM_AGENT, &jwt, Some(bytes))
        .await
        .assert_problem(401, "PROVIDER_UNAUTHORIZED");
    assert_eq!(
        customers("acme").await,
        before,
        "a refused call writes nothing"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn creates_then_reuses_the_customer_of_a_phone_owned_by_the_agent_user() {
    let host = acme();
    let agent = new_user(&host, &admin(&host).await).await;
    let ph = phone();
    let before = customers("acme").await;
    let res = from_agent(&host, &body(&ph), Some(&agent)).await;
    res.assert_status(201);
    assert!(res.content_type.starts_with("application/json"));
    assert_eq!(res.body.as_object().unwrap().len(), 3, "{}", res.body);
    assert_eq!(res.body["name"], "Ana Pérez");
    assert_eq!(res.body["created"], true);
    let id = res.body["id"].as_str().unwrap().to_string();
    let (data, owner, created_by) = stored(&id).await;
    assert_eq!(data["Name"], "Ana Pérez");
    assert_eq!(data["status"], "activo");
    assert_eq!(data["channel"], "Web");
    assert_eq!(data["phone"], ph);
    assert!(data["sessionId"].as_str().unwrap().starts_with("sess-"));
    assert_eq!(
        (owner, created_by),
        (Some(agent.parse().unwrap()), Some(agent.parse().unwrap()))
    );
    assert_eq!(
        customers("acme").await,
        (before.0 + 1, before.1 + 1),
        "one record, one audit row"
    );

    // The same phone from another channel and name finds the SAME customer and changes nothing
    // (TS never updated an existing customer).
    let again = from_agent(
        &host,
        &json!({ "channel": "Whatsapp", "displayName": "Otro Nombre", "phone": ph }),
        None,
    )
    .await;
    again.assert_status(200);
    assert_eq!(
        again.body,
        json!({ "id": id, "name": "Ana Pérez", "created": false })
    );
    assert_eq!(stored(&id).await.0, data);
    assert_eq!(customers("acme").await, (before.0 + 1, before.1 + 1));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn the_agent_header_is_optional_and_checked_when_present() {
    let host = acme();
    let no_header = from_agent(&host, &body(&phone()), None).await;
    no_header.assert_status(201);
    let (_, owner, created_by) = stored(no_header.body["id"].as_str().unwrap()).await;
    assert_eq!((owner, created_by), (None, None), "no header: no owner");
    // sessionId is optional, as long as a phone is there.
    let no_session =
        json!({ "channel": "Whatsapp", "displayName": "Sin sesión", "phone": phone() });
    let res = from_agent(&host, &no_session, None).await;
    res.assert_status(201);
    assert!(
        stored(res.body["id"].as_str().unwrap())
            .await
            .0
            .get("sessionId")
            .is_none()
    );

    let before = customers("acme").await;
    for bad in [
        "not-a-uuid",
        "0192a1b2c3d44e5f8a9b0c1d2e3f4a5b",
        "019a0000-0000-7000-8000-000000000000",
    ] {
        let res = from_agent(&host, &body(&phone()), Some(bad)).await;
        res.assert_status(400);
        assert_eq!(res.body["code"], "VALIDATION_ERROR", "{bad}: {}", res.body);
    }
    assert_eq!(
        customers("acme").await,
        before,
        "a bad agent header stores nothing"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn invalid_bodies_are_400_and_store_nothing() {
    let host = acme();
    let ok = body(&phone());
    let without = |k: &str| {
        let mut b = ok.clone();
        b.as_object_mut().unwrap().remove(k);
        b
    };
    let with = |k: &str, v: Value| {
        let mut b = ok.clone();
        b[k] = v;
        b
    };
    let cases = [
        ("no phone", without("phone"), "/phone"),
        ("no displayName", without("displayName"), "/displayName"),
        ("no channel", without("channel"), "/channel"),
        (
            "blank displayName",
            with("displayName", json!("   ")),
            "/displayName",
        ),
        ("blank phone", with("phone", json!(" ")), "/phone"),
        (
            "long channel",
            with("channel", json!("c".repeat(51))),
            "/channel",
        ),
        ("long phone", with("phone", json!("1".repeat(51))), "/phone"),
        (
            "long name",
            with("displayName", json!("n".repeat(201))),
            "/displayName",
        ),
        (
            "blank sessionId",
            with("sessionId", json!("  ")),
            "/sessionId",
        ),
        ("numeric phone", with("phone", json!(5491155)), "/phone"),
        ("bad id", with("id", json!("nope")), "/id"),
        (
            "NUL in the name",
            with("displayName", json!("a\u{0}b")),
            "/displayName",
        ),
    ];
    let before = customers("acme").await;
    for (what, b, pointer) in cases {
        let res = from_agent(&host, &b, None).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        let pointers: Vec<&str> = res.body["errors"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["pointer"].as_str().unwrap())
            .collect();
        assert!(pointers.contains(&pointer), "{what}: {pointers:?}");
    }
    for raw in [&b"[]"[..], b"not json", b"\"text\"", b""] {
        from_agent_raw(&host, raw.to_vec(), None)
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    assert_eq!(
        customers("acme").await,
        before,
        "rejected input stores nothing"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn a_pinned_id_is_used_once() {
    let host = acme();
    let id = Uuid::now_v7().to_string();
    let mut b = body(&phone());
    b["id"] = json!(id);
    let res = from_agent(&host, &b, None).await;
    res.assert_status(201);
    assert_eq!(res.body["id"], id);
    let before = customers("acme").await;
    let mut other = body(&phone());
    other["id"] = json!(id);
    from_agent(&host, &other, None)
        .await
        .assert_problem(409, "CONFLICT");
    assert_eq!(customers("acme").await, before, "a taken id stores nothing");
    // The existing customer wins over a pinned id when the phone matches.
    let mut same_phone = b.clone();
    same_phone["id"] = json!(Uuid::now_v7().to_string());
    let reuse = from_agent(&host, &same_phone, None).await;
    reuse.assert_status(200);
    assert_eq!(reuse.body["id"], id);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn parallel_first_calls_for_one_phone_make_one_customer() {
    let host = acme();
    let ph = phone();
    let before = customers("acme").await;
    let calls = (0..8).map(|_| {
        let (host, b) = (host.clone(), body(&ph));
        async move { from_agent(&host, &b, None).await }
    });
    let results = futures_join(calls).await;
    let created = results.iter().filter(|r| r.status.as_u16() == 201).count();
    assert_eq!(created, 1, "exactly one call creates");
    assert!(
        results
            .iter()
            .all(|r| r.status.as_u16() == 201 || r.status.as_u16() == 200)
    );
    assert!(
        results
            .iter()
            .all(|r| r.body["id"] == results[0].body["id"])
    );
    assert_eq!(customers("acme").await.0, before.0 + 1);
}

async fn futures_join(
    calls: impl Iterator<Item = impl std::future::Future<Output = Res> + Send + 'static>,
) -> Vec<Res> {
    let handles: Vec<_> = calls.map(tokio::spawn).collect();
    let mut out = Vec::new();
    for h in handles {
        out.push(h.await.unwrap());
    }
    out
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn the_match_never_crosses_tenants() {
    let ph = phone();
    let in_acme = from_agent(&acme(), &body(&ph), None).await;
    in_acme.assert_status(201);
    let (g_before, a_before) = (customers("globex").await, customers("acme").await);
    let in_globex = from_agent(&globex(), &body(&ph), None).await;
    in_globex.assert_status(201);
    assert_ne!(
        in_globex.body["id"], in_acme.body["id"],
        "globex gets its own customer"
    );
    assert_eq!(customers("globex").await.0, g_before.0 + 1);
    assert_eq!(customers("acme").await, a_before, "acme is untouched");
    from_agent("nobody.localhost", &body(&ph), None)
        .await
        .assert_problem(404, "TENANT_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, N8N_PROVIDER_TOKEN, N8N_PROVIDER_HMAC_KEY"]
async fn only_the_legacy_path_is_served() {
    // n8n's base URL ends in `/api`: the route lives at `/api/customers/from-agent`, not at `/customers/...`.
    let res = from_agent_to("/customers/from-agent", &body(&phone())).await;
    assert_eq!(res.status.as_u16(), 404);
}

async fn from_agent_to(path: &str, body: &Value) -> Res {
    let bytes = serde_json::to_vec(body).unwrap();
    let headers = gate_headers(&bytes, None);
    send(Method::POST, &acme(), path, &headers, Some(bytes)).await
}
