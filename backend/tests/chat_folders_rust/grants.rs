//! The Setup administration of chat folders needs `tool.chat-folders:execute` for every write
//! (folders, rules, visibility) on top of `setup:manage` (arconte-fls-followups T8, S9): a
//! refusal is 403 naming the grant and writes nothing, the reads stay `setup:manage` only.

use super::*;
use crate::setup_user::{drop_sets_of, user_with as setup_user};

const GRANT: &str = "tool.chat-folders:execute";

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn setup_manage_without_the_grant_reads_but_writes_nothing() {
    let admin_token = admin(ACME).await;
    let (folder, key) = create_folder(ACME, &admin_token, "Grant").await;
    let rule = post(ACME, RULES, &admin_token, dormant(folder, &base("grant ")))
        .await
        .assert_status(201)
        .id();
    let without = setup_user(ACME, &admin_token, &["setup:manage"]).await;

    let before = counts(ACME).await;
    let folder_before = folder_row(folder).await;
    let rule_before = rule_row(rule).await;
    let writes = [
        (
            Method::POST,
            FOLDERS.to_string(),
            json!({ "key": base("deny-"), "label": "Denied" }),
        ),
        (
            Method::PATCH,
            format!("/api/chat/folders/{folder}"),
            json!({ "label": "Renamed", "archived": true }),
        ),
        (
            Method::POST,
            RULES.to_string(),
            dormant(folder, "Denied rule"),
        ),
        (
            Method::PATCH,
            format!("{RULES}/{rule}"),
            json!({ "priority": 99 }),
        ),
    ];
    for (method, path, body) in writes {
        let res = call(
            method.clone(),
            ACME,
            &path,
            Some(&without.token),
            Some(body),
        )
        .await;
        res.assert_problem(403, "FORBIDDEN");
        assert_eq!(
            res.body["detail"],
            format!("missing capability {GRANT}"),
            "{method} {path}"
        );
    }
    let res = call(
        Method::DELETE,
        ACME,
        &format!("{RULES}/{rule}"),
        Some(&without.token),
        None,
    )
    .await;
    res.assert_problem(403, "FORBIDDEN");
    assert_eq!(counts(ACME).await, before, "no folder, rule or audit row");
    assert_eq!(folder_row(folder).await, folder_before);
    assert_eq!(rule_row(rule).await, rule_before);

    // Reads are unchanged: `setup:manage` alone.
    let folders = get(ACME, FOLDERS, &without.token).await;
    folders.assert_status(200);
    assert!(
        folders.body["folders"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["key"] == key)
    );
    get(ACME, RULES, &without.token).await.assert_status(200);

    purge_rules(&[rule]).await;
    drop_sets_of(&sql().await, &[&without]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_grant_without_setup_manage_is_refused_and_both_together_write() {
    let admin_token = admin(ACME).await;
    let grant_only = setup_user(ACME, &admin_token, &[GRANT]).await;
    let both = setup_user(ACME, &admin_token, &["setup:manage", GRANT]).await;

    let before = counts(ACME).await;
    let res = post(
        ACME,
        FOLDERS,
        &grant_only.token,
        json!({ "key": base("deny-"), "label": "Denied" }),
    )
    .await;
    res.assert_problem(403, "FORBIDDEN");
    assert_eq!(res.body["detail"], "missing capability setup:manage");
    assert_eq!(counts(ACME).await, before);

    let (folder, _) = create_folder(ACME, &both.token, "Both").await;
    patch(
        ACME,
        &format!("/api/chat/folders/{folder}"),
        &both.token,
        json!({ "label": "Both renamed" }),
    )
    .await
    .assert_status(200);
    let rule = post(ACME, RULES, &both.token, dormant(folder, &base("both ")))
        .await
        .assert_status(201)
        .id();
    patch(
        ACME,
        &format!("{RULES}/{rule}"),
        &both.token,
        json!({ "priority": 7 }),
    )
    .await
    .assert_status(200);
    call(
        Method::DELETE,
        ACME,
        &format!("{RULES}/{rule}"),
        Some(&both.token),
        None,
    )
    .await
    .assert_status(204);
    assert!(rule_row(rule).await.is_none());

    drop_sets_of(&sql().await, &[&grant_only, &both]).await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_console_folder_reads_of_an_agent_do_not_need_the_grant() {
    let agent = setup_user(ACME, &admin(ACME).await, &[READ]).await;
    get(ACME, "/api/chat/folders", &agent.token)
        .await
        .assert_status(200);
    drop_sets_of(&sql().await, &[&agent]).await;
}
