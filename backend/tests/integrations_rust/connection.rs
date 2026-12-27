//! Who may connect a line with Meta, and what is refused before Meta is called (S29). The main
//! server's public address is plain HTTP, so no call to Meta is ever made here.

use super::*;

const OPERATIONS: [&str; 4] = ["connect", "test", "disconnect", "manual"];

async fn whatsapp(host: &str, token: &str) -> String {
    created(host, token, "Whatsapp").await
}

async fn created(host: &str, token: &str, channel: &str) -> String {
    let mut body = json!({ "channel": channel, "displayName": "FAKE" });
    // A web chat line takes a name only.
    if channel != "Web" {
        body["externalLineId"] = json!(phone_id());
    }
    let res = call(
        Method::POST,
        host,
        &format!("{BASE}/lines"),
        Some(token),
        Some(body),
    )
    .await;
    res.assert_status(201);
    res.body["id"].as_str().unwrap().to_string()
}

async fn operate(host: &str, token: Option<&str>, id: &str, operation: &str) -> Res {
    let path = format!("{BASE}/lines/{id}/{operation}");
    call(Method::POST, host, &path, token, None).await
}

async fn line(host: &str, token: &str, id: &str) -> Value {
    let lines = list(host, token).await["lines"].as_array().unwrap().clone();
    lines.into_iter().find(|l| l["id"] == id).unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn connecting_needs_both_grants_and_a_line_of_the_company() {
    let (h, hg) = (host("acme"), host("globex"));
    let (t, tg) = (admin(&h).await, admin(&hg).await);
    let id = whatsapp(&h, &t).await;
    let manager =
        credentials::user_with(&h, &t, &["setup:manage", "tool.sellium-channels:execute"]).await;
    let keeper = credentials::user_with(&h, &t, &["tool.external-credentials:execute"]).await;
    let before = line(&h, &t, &id).await;
    for operation in OPERATIONS {
        operate(&h, None, &id, operation).await.assert_status(401);
        for user in [&manager, &keeper] {
            operate(&h, Some(user), &id, operation)
                .await
                .assert_problem(403, "FORBIDDEN");
        }
        operate(&hg, Some(&tg), &id, operation)
            .await
            .assert_problem(404, "CHANNEL_LINE_NOT_FOUND");
        operate(&h, Some(&t), "nope", operation)
            .await
            .assert_problem(404, "CHANNEL_LINE_NOT_FOUND");
    }
    assert_eq!(line(&h, &t, &id).await, before);

    let web = created(&h, &t, "Web").await;
    operate(&h, Some(&t), &web, "connect")
        .await
        .assert_problem(400, "VALIDATION_ERROR");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, LIMITS_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn without_a_secure_address_or_a_master_key_meta_is_not_called() {
    let h = host("acme");
    let t = admin(&h).await;
    let id = whatsapp(&h, &t).await;
    for (operation, expected) in [
        (
            "connect",
            ["pending", "pending", "pending", "failed"].as_slice(),
        ),
        (
            "test",
            &["pending", "pending", "pending", "failed", "pending"],
        ),
    ] {
        let res = operate(&h, Some(&t), &id, operation).await;
        res.assert_status(200);
        let steps = res.body["steps"].as_array().unwrap();
        let results: Vec<&str> = steps
            .iter()
            .map(|s| s["result"].as_str().unwrap())
            .collect();
        assert_eq!(results, expected, "{}", res.text);
        assert_eq!(steps[3]["reason"], "no_public_address");
    }
    operate(&h, Some(&t), &id, "manual")
        .await
        .assert_problem(409, "NO_PUBLIC_ADDRESS");
    assert_eq!(line(&h, &t, &id).await["isActive"], true);

    let limits = env("LIMITS_BASE_URL");
    let token = login_on(&limits, None, &h).await;
    for operation in OPERATIONS {
        let path = format!("{BASE}/lines/{id}/{operation}");
        call_on(&limits, None, Method::POST, &h, &path, Some(&token), None)
            .await
            .assert_problem(503, "INTEGRATIONS_NOT_CONFIGURED");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_line_set_up_by_hand_before_stays_working_until_there_is_evidence() {
    let h = host("acme");
    let t = admin(&h).await;
    let id = whatsapp(&h, &t).await;
    assert_eq!(line(&h, &t, &id).await["state"], "pending", "a new line");
    // As migration 0109 leaves every line that already existed.
    sqlx::query("UPDATE channel_lines SET predates_connect = true WHERE id = $1::uuid")
        .bind(&id)
        .execute(&sql().await)
        .await
        .unwrap();
    assert_eq!(line(&h, &t, &id).await["state"], "working");
    // No token stored for it or not, the line goes off and the answer says what stayed.
    let res = operate(&h, Some(&t), &id, "disconnect").await;
    res.assert_status(200);
    assert_eq!(res.body["steps"][0]["result"], "ok");
    assert_eq!(res.body["steps"][1]["result"], "failed");
    assert_eq!(res.body["line"]["state"], "pending");
    assert_eq!(res.body["line"]["isActive"], false);
}
