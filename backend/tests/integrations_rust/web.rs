//! Web chat channels (S32): a name only, a public key the server makes, authorized sites, and the
//! channels grant alone, since they hold no credential.

use super::*;

const CHANNELS_GRANT: &str = "tool.sellium-channels:execute";

async fn create(host: &str, token: &str, body: Value) -> Res {
    let path = format!("{BASE}/lines");
    call(Method::POST, host, &path, Some(token), Some(body)).await
}

async fn web(host: &str, token: &str) -> Value {
    let body = json!({ "channel": "Web", "displayName": "FAKE chat de la web" });
    let res = create(host, token, body).await;
    res.assert_status(201);
    res.body
}

async fn put_sites(host: &str, token: &str, id: &str, sites: Value) -> Res {
    let path = format!("{BASE}/lines/{id}/sites");
    let body = Some(json!({ "sites": sites }));
    call(Method::PUT, host, &path, Some(token), body).await
}

async fn get_sites(host: &str, token: &str, id: &str) -> Res {
    let path = format!("{BASE}/lines/{id}/sites");
    call(Method::GET, host, &path, Some(token), None).await
}

async fn patch(host: &str, token: &str, id: &str, body: Value) -> Res {
    let path = format!("{BASE}/lines/{id}");
    call(Method::PATCH, host, &path, Some(token), Some(body)).await
}

fn pointers(res: &Res) -> Vec<String> {
    res.body["errors"]
        .as_array()
        .expect("errors")
        .iter()
        .map(|e| e["pointer"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_web_channel_takes_a_name_only_and_the_server_makes_its_key() {
    let h = host("acme");
    let t = admin(&h).await;
    let (one, two) = (web(&h, &t).await, web(&h, &t).await);
    for line in [&one, &two] {
        assert_eq!(line["channel"], "Web");
        assert_eq!(line["provider"], "web");
        assert_eq!(line["state"], "pending");
        assert_eq!(line["isActive"], true);
        let key = line["externalLineId"].as_str().unwrap();
        assert!(key.starts_with("web_") && key.len() >= 40, "{key}");
        assert!(
            key.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        );
    }
    assert_ne!(one["externalLineId"], two["externalLineId"]);

    let before = list(&h, &t).await["lines"].clone();
    for (member, value) in [
        ("externalLineId", "my-own-key"),
        ("accountId", "123"),
        ("accessTokenCredential", "meta_cloud_access_token"),
        ("appSecretCredential", "meta_cloud_app_secret"),
    ] {
        let mut body = json!({ "channel": "Web", "displayName": "F" });
        body[member] = json!(value);
        let res = create(&h, &t, body).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(pointers(&res), [format!("/{member}")]);
        if member != "externalLineId" {
            let id = one["id"].as_str().unwrap();
            let res = patch(&h, &t, id, json!({ member: value })).await;
            res.assert_problem(400, "VALIDATION_ERROR");
            assert_eq!(pointers(&res), [format!("/{member}")]);
        }
    }
    assert_eq!(list(&h, &t).await["lines"], before, "nothing changed");

    let id = one["id"].as_str().unwrap();
    for operation in ["connect", "test", "disconnect", "manual"] {
        let path = format!("{BASE}/lines/{id}/{operation}");
        call(Method::POST, &h, &path, Some(&t), None)
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    assert_eq!(list(&h, &t).await["lines"], before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn authorized_sites_are_bare_host_names_replaced_as_a_whole() {
    let (h, hg) = (host("acme"), host("globex"));
    let (t, tg) = (admin(&h).await, admin(&hg).await);
    let line = web(&h, &t).await;
    let id = line["id"].as_str().unwrap();
    let res = get_sites(&h, &t, id).await;
    res.assert_status(200);
    assert_eq!(res.body["sites"], json!([]));

    let res = put_sites(
        &h,
        &t,
        id,
        json!([
            " WWW.Tienda.com.AR ",
            "tienda.com.ar",
            "tienda.com.ar",
            "xn--and-6ma2c.com"
        ]),
    )
    .await;
    res.assert_status(200);
    let stored = json!(["tienda.com.ar", "www.tienda.com.ar", "xn--and-6ma2c.com"]);
    assert_eq!(res.body["sites"], stored);
    assert_eq!(res.body["line"]["state"], "working");
    assert_eq!(get_sites(&h, &t, id).await.body["sites"], stored);

    let audited = audit("acme").await.len();
    put_sites(&h, &t, id, stored.clone())
        .await
        .assert_status(200);
    assert_eq!(
        audit("acme").await.len(),
        audited,
        "no change, no audit row"
    );

    for bad in [
        "https://tienda.com",
        "tienda.com/path",
        "tienda.com:443",
        "*.tienda.com",
        "*",
        "localhost",
        "shop.localhost",
        "127.0.0.1",
        "10.0.0.0x1",
        "[::1]",
        "user@tienda.com",
        "tienda.com.",
        "-a.com",
        "a b.com",
        "tienda.com; script-src *",
        "ñandú.com",
        "",
    ] {
        let res = put_sites(&h, &t, id, json!(["ok.com", bad])).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(pointers(&res), ["/sites/1"], "{bad:?}");
    }
    let many: Vec<String> = (0..21).map(|i| format!("s{i}.example.com")).collect();
    let res = put_sites(&h, &t, id, json!(many)).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(pointers(&res), ["/sites"]);
    for body in [json!("a.com"), json!([1]), Value::Null] {
        put_sites(&h, &t, id, body)
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    assert_eq!(get_sites(&h, &t, id).await.body["sites"], stored);

    // Another company's line, a line that is not a web chat, and no line at all.
    get_sites(&hg, &tg, id)
        .await
        .assert_problem(404, "CHANNEL_LINE_NOT_FOUND");
    put_sites(&hg, &tg, id, json!(["evil.com"]))
        .await
        .assert_problem(404, "CHANNEL_LINE_NOT_FOUND");
    get_sites(&h, &t, "nope")
        .await
        .assert_problem(404, "CHANNEL_LINE_NOT_FOUND");
    let whatsapp = create_line(&h, &t, &phone_id(), "FAKE").await;
    let other = whatsapp.body["id"].as_str().unwrap();
    put_sites(&h, &t, other, json!(["a.com"]))
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    get_sites(&h, &t, other)
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(get_sites(&h, &t, id).await.body["sites"], stored);

    let res = put_sites(&h, &t, id, json!([])).await;
    res.assert_status(200);
    assert_eq!(res.body["line"]["state"], "pending");
    let trail = audit("acme").await;
    let last = trail.last().unwrap();
    assert_eq!(last.0, "update");
    assert!(
        last.2.contains("tienda.com.ar") && last.3.contains("\"sites\": []"),
        "{last:?}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn the_channels_grant_is_enough_for_a_web_channel() {
    let h = host("acme");
    let t = admin(&h).await;
    // With a company app secret, a new Meta line would need the credentials grant.
    let path = format!("{BASE}/credentials/app_secret");
    let secret = json!({ "value": format!("FAKE-{}", unique("secret-")) });
    call(Method::PUT, &h, &path, Some(&t), Some(secret))
        .await
        .assert_status(200);
    let manager = credentials::user_with(&h, &t, &["setup:manage", CHANNELS_GRANT]).await;
    let outsider = credentials::user_with(&h, &t, &["setup:manage"]).await;

    let line = web(&h, &manager).await;
    let id = line["id"].as_str().unwrap();
    put_sites(&h, &manager, id, json!(["a.example.com"]))
        .await
        .assert_status(200);
    for (body, field, value) in [
        (json!({ "isActive": false }), "state", json!("pending")),
        (json!({ "isActive": true }), "state", json!("working")),
        (
            json!({ "responder": "people" }),
            "responder",
            json!("people"),
        ),
        (
            json!({ "displayName": "Otro" }),
            "displayName",
            json!("Otro"),
        ),
    ] {
        let res = patch(&h, &manager, id, body).await;
        res.assert_status(200);
        assert_eq!(res.body[field], value);
    }
    let plain = plain_user(&h, &t).await;
    for token in [&outsider, &plain] {
        get_sites(&h, token, id)
            .await
            .assert_problem(403, "FORBIDDEN");
        put_sites(&h, token, id, json!([]))
            .await
            .assert_problem(403, "FORBIDDEN");
        patch(&h, token, id, json!({ "isActive": false }))
            .await
            .assert_problem(403, "FORBIDDEN");
    }
    // A WhatsApp line still needs the credentials grant to be turned off.
    let whatsapp = create_line(&h, &t, &phone_id(), "FAKE").await;
    let other = whatsapp.body["id"].as_str().unwrap();
    patch(&h, &manager, other, json!({ "isActive": false }))
        .await
        .assert_problem(403, "FORBIDDEN");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_web_channel_may_have_its_own_colour() {
    let h = host("acme");
    let t = admin(&h).await;
    let line = web(&h, &t).await;
    let id = line["id"].as_str().unwrap();
    assert_eq!(line["accentColor"], Value::Null);

    let res = patch(&h, &t, id, json!({ "accentColor": "#0A7c5A" })).await;
    res.assert_status(200);
    assert_eq!(res.body["accentColor"], "#0a7c5a");
    let rows = audit("acme").await;
    let (action, _, before, after) = rows.last().unwrap();
    assert_eq!(action, "update");
    let value = |raw: &str| serde_json::from_str::<Value>(raw).unwrap()["accentColor"].clone();
    assert_eq!(
        (value(before), value(after)),
        (Value::Null, json!("#0a7c5a"))
    );

    // The same colour changes nothing, and another member leaves it.
    patch(&h, &t, id, json!({ "accentColor": "#0a7c5a" }))
        .await
        .assert_status(200);
    assert_eq!(audit("acme").await.len(), rows.len());
    let res = patch(&h, &t, id, json!({ "displayName": "Otro" })).await;
    assert_eq!(res.body["accentColor"], "#0a7c5a");

    let before = list(&h, &t).await["lines"].clone();
    for bad in [
        json!("0a7c5a"),
        json!("#abc"),
        json!("#0a7c5a80"),
        json!("red"),
        json!("#0a7c5g"),
        json!(""),
        json!(5),
    ] {
        let res = patch(&h, &t, id, json!({ "accentColor": bad })).await;
        res.assert_status(400);
    }
    let whatsapp = create_line(&h, &t, &phone_id(), "FAKE").await;
    let other = whatsapp.body["id"].as_str().unwrap();
    let res = patch(&h, &t, other, json!({ "accentColor": "#0a7c5a" })).await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(pointers(&res), ["/accentColor"]);
    let after = list(&h, &t).await["lines"].clone();
    assert_eq!(
        after.as_array().unwrap().len(),
        before.as_array().unwrap().len() + 1
    );
    let mine = |lines: &Value| {
        lines
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["id"] == id)
            .cloned()
            .unwrap()
    };
    assert_eq!(mine(&after), mine(&before), "nothing changed");

    let res = patch(&h, &t, id, json!({ "accentColor": null })).await;
    res.assert_status(200);
    assert_eq!(res.body["accentColor"], Value::Null);
}
