//! Every write of an assistant runtime config needs `tool.assistant-runtime:execute` on top of
//! `setup:manage` (arconte-fls-followups T8, S9): a refusal is 403 naming the grant and writes
//! nothing; the reads, the tests that call providers and the n8n published read are unchanged.

use super::*;
use crate::setup_user::{drop_sets_of, user_with};

const GRANT: &str = "tool.assistant-runtime:execute";

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME/PASSWORD"]
async fn setup_manage_without_the_grant_reads_but_writes_nothing() {
    let admin_token = admin(ACME).await;
    let without = user_with(ACME, &admin_token, &["setup:manage"]).await;
    let bot = unique("arc-grant");
    let live = publish_new(ACME, &admin_token, &bot, "Vera", "Sos {{assistant.name}}.").await;
    let draft = create(ACME, &admin_token, &bot, "Dos", "Sos {{assistant.name}}.")
        .await
        .id();
    let listing = || async {
        call(
            Method::GET,
            ACME,
            &format!("{BASE}?botId={bot}"),
            Some(&admin_token),
            None,
        )
        .await
        .body
    };
    let before = (audit_count(ACME).await, listing().await);

    let writes = [
        (
            Method::POST,
            BASE.to_string(),
            json!({ "botId": bot, "assistantConfig": config("Tres") }),
        ),
        (
            Method::POST,
            format!("{BASE}/published/personality?botId={bot}"),
            json!({ "assistantConfig": config("Cuatro") }),
        ),
        (
            Method::PATCH,
            format!("{BASE}/{draft}"),
            json!({ "templateMarkdown": "x" }),
        ),
        (Method::POST, format!("{BASE}/{draft}/publish"), json!(null)),
        (Method::POST, format!("{BASE}/{live}/archive"), json!(null)),
        (
            Method::POST,
            format!("{BASE}/{live}/duplicate"),
            json!(null),
        ),
    ];
    for (method, path, body) in writes {
        let body = (!body.is_null()).then_some(body);
        let res = call(method.clone(), ACME, &path, Some(&without.token), body).await;
        res.assert_problem(403, "FORBIDDEN");
        assert_eq!(
            res.body["detail"],
            format!("missing capability {GRANT}"),
            "{method} {path}"
        );
    }
    assert_eq!((audit_count(ACME).await, listing().await), before);

    // Reads, preview and the machine read of n8n do not need it.
    for path in [format!("{BASE}?botId={bot}"), format!("{BASE}/{live}")] {
        call(Method::GET, ACME, &path, Some(&without.token), None)
            .await
            .assert_status(200);
    }
    call(
        Method::POST,
        ACME,
        &format!("{BASE}/{live}/preview"),
        Some(&without.token),
        None,
    )
    .await
    .assert_status(200);
    read_published(ACME, &bot).await.assert_status(200);

    drop_sets_of(&sql().await, &[&without]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME/PASSWORD"]
async fn the_grant_without_setup_manage_is_refused_and_both_together_write() {
    let admin_token = admin(ACME).await;
    let grant_only = user_with(ACME, &admin_token, &[GRANT]).await;
    let both = user_with(ACME, &admin_token, &["setup:manage", GRANT]).await;
    let bot = unique("arc-both");

    let before = audit_count(ACME).await;
    let res = create(
        ACME,
        &grant_only.token,
        &bot,
        "Vera",
        "Sos {{assistant.name}}.",
    )
    .await;
    res.assert_problem(403, "FORBIDDEN");
    assert_eq!(res.body["detail"], "missing capability setup:manage");
    assert_eq!(audit_count(ACME).await, before);

    let live = publish_new(ACME, &both.token, &bot, "Vera", "Sos {{assistant.name}}.").await;
    let copy = call(
        Method::POST,
        ACME,
        &format!("{BASE}/{live}/duplicate"),
        Some(&both.token),
        None,
    )
    .await;
    copy.assert_status(201);
    call(
        Method::PATCH,
        ACME,
        &format!("{BASE}/{}", copy.id()),
        Some(&both.token),
        Some(json!({ "assistantConfig": config("Nueva") })),
    )
    .await
    .assert_status(200);
    call(
        Method::POST,
        ACME,
        &format!("{BASE}/published/personality?botId={bot}"),
        Some(&both.token),
        Some(json!({ "assistantConfig": config("Personalidad") })),
    )
    .await
    .assert_status(200);
    call(
        Method::POST,
        ACME,
        &format!("{BASE}/{live}/archive"),
        Some(&both.token),
        None,
    )
    .await
    .assert_status(200);
    assert!(audit_count(ACME).await > before);

    drop_sets_of(&sql().await, &[&grant_only, &both]).await;
}
