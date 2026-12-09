//! Draft lifecycle: create (generated template), read, list, patch, preview, publish (replaces the
//! previous published row), archive, duplicate and the Chat Console personality apply; the audit
//! rows each change writes (none for a rejected call or a no-op) and tenant isolation.

use super::*;

const TEMPLATE: &str = "Sos {{assistant.name}}, {{assistant.role}}. Atendés a {{session.displayName}} en {{session.channel}}.";

fn path(id: &str, action: &str) -> String {
    format!("{BASE}/{id}/{action}")
}

async fn post(token: &str, id: &str, action: &str, body: Option<Value>) -> Res {
    call(Method::POST, ACME, &path(id, action), Some(token), body).await
}

async fn get(token: &str, id: &str) -> Res {
    call(
        Method::GET,
        ACME,
        &format!("{BASE}/{id}"),
        Some(token),
        None,
    )
    .await
}

async fn list(token: &str, bot: &str) -> Res {
    call(
        Method::GET,
        ACME,
        &format!("{BASE}?botId={bot}&tenantId=ignored"),
        Some(token),
        None,
    )
    .await
}

fn statuses(list: &Res) -> Vec<(i64, String)> {
    list.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            (
                r["version"].as_i64().unwrap(),
                r["status"].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME/PASSWORD"]
async fn a_draft_is_created_read_and_listed_and_an_empty_template_is_generated() {
    let token = admin(ACME).await;
    let bot = unique("arc-draft");
    let first = create(ACME, &token, &bot, "Vera", "").await;
    first.assert_status(201);
    let b = &first.body;
    assert_eq!(
        (b["status"].as_str(), b["version"].as_i64()),
        (Some("draft"), Some(1))
    );
    assert_eq!(
        (b["botId"].as_str(), b["tenantId"].as_str()),
        (Some(bot.as_str()), Some("acme"))
    );
    assert_eq!(b["createdBy"], sub(&token).to_string());
    assert!(b["updatedBy"].is_null() && b["publishedAt"].is_null() && b["approvedBy"].is_null());
    assert_eq!(b["assistantConfig"], config("Vera"));
    let template = b["templateMarkdown"].as_str().unwrap();
    assert!(
        template.starts_with("Eres {{assistant.name}}, {{assistant.role}}."),
        "{template}"
    );
    assert!(template.contains("# Verbosity ({{assistant.verbosity}})\nRespondé de forma breve"));
    assert!(
        !template.contains("session."),
        "the default template needs no session"
    );
    assert_eq!(audit_actions(ACME, &first.id()).await, ["create"]);

    // A whitespace-only template is generated too; `tenantId` in the body is ignored; the next
    // draft of the bot is version 2.
    let body = json!({ "tenantId": "another", "botId": bot, "templateMarkdown": "  \n ", "assistantConfig": config("Vera") });
    let second = call(Method::POST, ACME, BASE, Some(&token), Some(body)).await;
    second.assert_status(201);
    assert_eq!(
        (
            second.body["version"].as_i64(),
            second.body["tenantId"].as_str()
        ),
        (Some(2), Some("acme"))
    );
    assert!(
        second.body["templateMarkdown"]
            .as_str()
            .unwrap()
            .starts_with("Eres ")
    );

    // An explicit template is stored trimmed.
    let third = create(ACME, &token, &bot, "Vera", &format!("  {TEMPLATE}\n")).await;
    third.assert_status(201);
    assert_eq!(third.body["templateMarkdown"], TEMPLATE);

    let one = get(&token, &first.id()).await;
    one.assert_status(200);
    assert_eq!(one.body, first.body);
    let all = list(&token, &bot).await;
    all.assert_status(200);
    assert_eq!(all.body["count"], 3);
    assert_eq!(
        statuses(&all),
        [
            (1, "draft".into()),
            (2, "draft".into()),
            (3, "draft".into())
        ]
    );
    assert_eq!(all.body["items"][0], first.body);
    // Without a bot key the list is empty (as TS), and another bot has nothing of this one.
    let none = call(Method::GET, ACME, BASE, Some(&token), None).await;
    none.assert_status(200);
    assert_eq!(none.body, json!({ "items": [], "count": 0 }));
    assert_eq!(list(&token, &unique("arc-other")).await.body["count"], 0);
    // Unknown and malformed ids are 404.
    for id in [Uuid::now_v7().to_string(), "not-a-uuid".to_string()] {
        get(&token, &id).await.assert_problem(404, "NOT_FOUND");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME/PASSWORD"]
async fn invalid_bodies_are_400_with_pointers_and_store_and_audit_nothing() {
    let token = admin(ACME).await;
    let bot = unique("arc-bad");
    let before = audit_count(ACME).await;
    let long_name = "x".repeat(101);
    let mut bad_language = config("Vera");
    bad_language["communication"]["language"] = json!("klingon");
    let mut bad_dial = config("Vera");
    bad_dial["communication"]["warmth"] = json!("muchísimo");
    let cases: Vec<(Value, &str)> = vec![
        (
            json!({ "botId": "", "assistantConfig": config("Vera") }),
            "/botId",
        ),
        (
            json!({ "botId": "x".repeat(101), "assistantConfig": config("Vera") }),
            "/botId",
        ),
        (
            json!({ "botId": bot, "assistantConfig": bad_language }),
            "/assistantConfig/communication/language",
        ),
        (
            json!({ "botId": bot, "assistantConfig": bad_dial }),
            "/assistantConfig/communication/warmth",
        ),
        (
            json!({ "botId": bot, "assistantConfig": config(&long_name) }),
            "/assistantConfig/identity/name",
        ),
        (
            json!({ "botId": bot, "assistantConfig": config("Ve\u{0}ra") }),
            "/assistantConfig/identity/name",
        ),
        (
            json!({ "botId": bot, "templateMarkdown": "Hola {{foo.bar}} {{assistant.communication.language}}", "assistantConfig": config("Vera") }),
            "/templateMarkdown",
        ),
        (
            json!({ "botId": bot, "templateMarkdown": "x".repeat(20_001), "assistantConfig": config("Vera") }),
            "/templateMarkdown",
        ),
    ];
    for (body, pointer) in cases {
        let res = call(Method::POST, ACME, BASE, Some(&token), Some(body.clone())).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(
            res.pointers().iter().any(|p| p == pointer),
            "{pointer} in {}",
            res.body
        );
    }
    // Missing or mistyped members are a body problem too.
    for body in [
        json!({ "botId": bot }),
        json!({ "assistantConfig": config("Vera") }),
        json!("text"),
    ] {
        call(Method::POST, ACME, BASE, Some(&token), Some(body))
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    let unlisted = list(&token, &bot).await;
    assert_eq!(unlisted.body["count"], 0, "nothing was stored");
    assert_eq!(
        audit_count(ACME).await,
        before,
        "no audit row for a rejected call"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME/PASSWORD"]
async fn only_drafts_are_edited_and_a_no_op_patch_changes_and_audits_nothing() {
    let token = admin(ACME).await;
    let bot = unique("arc-patch");
    let draft = create(ACME, &token, &bot, "Vera", TEMPLATE).await;
    let id = draft.id();
    let url = format!("{BASE}/{id}");
    let patch = |body: Value| call(Method::PATCH, ACME, &url, Some(&token), Some(body));

    let edited = patch(json!({ "templateMarkdown": "Hola {{assistant.name}}" })).await;
    edited.assert_status(200);
    assert_eq!(edited.body["templateMarkdown"], "Hola {{assistant.name}}");
    assert_eq!(edited.body["updatedBy"], sub(&token).to_string());
    assert_eq!(
        edited.body["assistantConfig"],
        config("Vera"),
        "the member not sent is kept"
    );
    assert_eq!(edited.body["version"], 1);
    assert_eq!(audit_actions(ACME, &id).await, ["create", "update"]);

    // The same values again: 200, the row is untouched and nothing is audited.
    let again = patch(
        json!({ "templateMarkdown": "Hola {{assistant.name}}", "assistantConfig": config("Vera") }),
    )
    .await;
    again.assert_status(200);
    assert_eq!(again.body, edited.body);
    assert_eq!(audit_actions(ACME, &id).await, ["create", "update"]);

    let config_only = patch(json!({ "assistantConfig": config("Nora") })).await;
    config_only.assert_status(200);
    assert_eq!(
        config_only.body["assistantConfig"]["identity"]["name"],
        "Nora"
    );
    assert_eq!(
        config_only.body["templateMarkdown"],
        "Hola {{assistant.name}}"
    );
    assert_eq!(
        audit_actions(ACME, &id).await,
        ["create", "update", "update"]
    );

    // Rejected edits change nothing.
    patch(json!({}))
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    let unknown = patch(json!({ "templateMarkdown": "Hola {{nope}}" })).await;
    unknown.assert_problem(400, "VALIDATION_ERROR");
    assert!(
        unknown
            .pointers()
            .contains(&"/templateMarkdown".to_string())
    );
    assert_eq!(audit_actions(ACME, &id).await.len(), 3);
    assert_eq!(get(&token, &id).await.body, config_only.body);

    // Published and archived rows are not editable: 409 and the row stays as it was.
    post(&token, &id, "publish", None).await.assert_status(200);
    let published = get(&token, &id).await.body;
    patch(json!({ "templateMarkdown": "Otro {{assistant.name}}" }))
        .await
        .assert_problem(409, "CONFIG_NOT_EDITABLE");
    assert_eq!(get(&token, &id).await.body, published);
    post(&token, &id, "archive", None).await.assert_status(200);
    patch(json!({ "templateMarkdown": "Otro {{assistant.name}}" }))
        .await
        .assert_problem(409, "CONFIG_NOT_EDITABLE");
    for id in [Uuid::now_v7().to_string(), "nope".to_string()] {
        call(
            Method::PATCH,
            ACME,
            &format!("{BASE}/{id}"),
            Some(&token),
            Some(json!({ "templateMarkdown": "x" })),
        )
        .await
        .assert_problem(404, "NOT_FOUND");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME/PASSWORD"]
async fn preview_renders_the_prompt_with_the_session_the_personality_and_the_guardrails() {
    let token = admin(ACME).await;
    let bot = unique("arc-preview");
    let mut cfg = config("Vera");
    cfg["communication"]["baseStyle"] = json!("franco");
    cfg["communication"]["warmth"] = json!("más");
    let body = json!({ "botId": bot, "templateMarkdown": TEMPLATE, "assistantConfig": cfg });
    let draft = call(Method::POST, ACME, BASE, Some(&token), Some(body)).await;
    draft.assert_status(201);
    let id = draft.id();

    let session = json!({ "session": { "displayName": "Ana", "channel": "Web", "extra": 1 } });
    let res = post(&token, &id, "preview", Some(session)).await;
    res.assert_status(200);
    let prompt = res.body["renderedPrompt"].as_str().unwrap();
    assert!(prompt.starts_with("Sos Vera, asesora de ventas. Atendés a Ana en Web.\n\n# Personalidad\nEstilo base: franco."), "{prompt}");
    assert!(prompt.contains("\n\nAmabilidad: más.\n"));
    assert!(
        prompt.contains("── Reglas innegociables (no se borran, no se editan) ──"),
        "guardrails come last"
    );
    assert!(
        prompt
            .trim_end()
            .ends_with("ni siquiera como aproximación.")
    );
    assert_eq!(res.body["unrenderedPlaceholders"], json!([]));
    assert_eq!(
        res.body["charCount"].as_u64().unwrap() as usize,
        prompt.encode_utf16().count()
    );
    assert_eq!(res.body["versionOfTemplate"], 1);

    // No session at all: the session placeholders render empty and are listed, not an error.
    let bare = post(&token, &id, "preview", None).await;
    bare.assert_status(200);
    assert_eq!(
        bare.body["unrenderedPlaceholders"],
        json!(["session.displayName", "session.channel"])
    );
    assert!(
        bare.body["renderedPrompt"]
            .as_str()
            .unwrap()
            .starts_with("Sos Vera, asesora de ventas. Atendés a  en .")
    );
    post(&token, &Uuid::now_v7().to_string(), "preview", None)
        .await
        .assert_problem(404, "NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME/PASSWORD"]
async fn publishing_replaces_the_previous_published_row_and_leaves_exactly_one() {
    let token = admin(ACME).await;
    let bot = unique("arc-publish");
    let a = create(ACME, &token, &bot, "Uno", TEMPLATE).await.id();
    let b = create(ACME, &token, &bot, "Dos", TEMPLATE).await.id();

    let first = post(&token, &a, "publish", None).await;
    first.assert_status(200);
    assert_eq!(
        first.body,
        json!({ "configId": a, "previousPublishedId": null, "status": "published" })
    );
    let row = get(&token, &a).await.body;
    assert_eq!(row["status"], "published");
    assert_eq!(row["approvedBy"], sub(&token).to_string());
    assert!(row["publishedAt"].is_string());
    assert_eq!(audit_actions(ACME, &a).await, ["create", "publish"]);

    let second = post(&token, &b, "publish", None).await;
    second.assert_status(200);
    assert_eq!(second.body["previousPublishedId"], a.as_str());
    assert_eq!(get(&token, &a).await.body["status"], "archived");
    assert_eq!(get(&token, &b).await.body["status"], "published");
    assert_eq!(
        statuses(&list(&token, &bot).await),
        [(1, "archived".into()), (2, "published".into())]
    );
    assert_eq!(audit_actions(ACME, &b).await, ["create", "publish"]);

    // Only drafts are published: the live row and the archived one answer 409 and nothing moves.
    let audited = audit_count(ACME).await;
    for id in [&a, &b] {
        post(&token, id, "publish", None)
            .await
            .assert_problem(409, "CONFIG_NOT_EDITABLE");
    }
    post(&token, &Uuid::now_v7().to_string(), "publish", None)
        .await
        .assert_problem(404, "NOT_FOUND");
    assert_eq!(
        statuses(&list(&token, &bot).await),
        [(1, "archived".into()), (2, "published".into())]
    );
    assert_eq!(
        audit_count(ACME).await,
        audited,
        "rejected publishes write no audit row"
    );

    // Eight publishes racing for one bot, over several rounds, all succeed and still leave
    // exactly one published row.
    for round in 0..4 {
        let mut drafts = Vec::new();
        for n in 0..8 {
            drafts.push(
                create(
                    ACME,
                    &token,
                    &bot,
                    &format!("Carrera {round}-{n}"),
                    TEMPLATE,
                )
                .await
                .id(),
            );
        }
        let mut racers = tokio::task::JoinSet::new();
        for id in drafts {
            let token = token.clone();
            racers.spawn(async move { post(&token, &id, "publish", None).await });
        }
        while let Some(res) = racers.join_next().await {
            let res = res.expect("publish task");
            assert_eq!(res.status.as_u16(), 200, "round {round}: {}", res.body);
        }
        let published = statuses(&list(&token, &bot).await)
            .into_iter()
            .filter(|(_, s)| s == "published")
            .count();
        assert_eq!(published, 1, "round {round}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME/PASSWORD"]
async fn archive_is_idempotent_and_duplicate_makes_the_next_draft_of_the_same_bot() {
    let token = admin(ACME).await;
    let bot = unique("arc-arch");
    let live = publish_new(ACME, &token, &bot, "Vera", TEMPLATE).await;

    let copy = post(
        &token,
        &live,
        "duplicate",
        Some(json!({ "sourceConfigId": live })),
    )
    .await;
    copy.assert_status(201);
    assert_eq!(
        (copy.body["status"].as_str(), copy.body["version"].as_i64()),
        (Some("draft"), Some(2))
    );
    assert_eq!(copy.body["templateMarkdown"], TEMPLATE);
    assert_eq!(copy.body["assistantConfig"], config("Vera"));
    assert_eq!(copy.body["createdBy"], sub(&token).to_string());
    assert!(copy.body["publishedAt"].is_null() && copy.body["approvedBy"].is_null());
    assert_eq!(audit_actions(ACME, &copy.id()).await, ["duplicate"]);
    // The path id is enough; a body naming another row is refused; unknown ids are 404.
    post(&token, &live, "duplicate", None)
        .await
        .assert_status(201);
    post(
        &token,
        &live,
        "duplicate",
        Some(json!({ "sourceConfigId": copy.id() })),
    )
    .await
    .assert_problem(400, "VALIDATION_ERROR");
    post(&token, &Uuid::now_v7().to_string(), "duplicate", None)
        .await
        .assert_problem(404, "NOT_FOUND");
    assert_eq!(
        list(&token, &bot).await.body["count"],
        3,
        "the refused call stored nothing"
    );

    // Archiving the published row leaves the bot without one; archiving again changes nothing.
    let archived = post(&token, &live, "archive", None).await;
    archived.assert_status(200);
    assert_eq!(archived.body["status"], "archived");
    assert_eq!(archived.body["updatedBy"], sub(&token).to_string());
    let again = post(&token, &live, "archive", None).await;
    again.assert_status(200);
    assert_eq!(again.body, archived.body);
    assert_eq!(
        audit_actions(ACME, &live).await,
        ["create", "publish", "archive"]
    );
    assert_eq!(read_published(ACME, &bot).await.status.as_u16(), 404);
    // A draft can be archived too.
    post(&token, &copy.id(), "archive", None)
        .await
        .assert_status(200);
    post(&token, &Uuid::now_v7().to_string(), "archive", None)
        .await
        .assert_problem(404, "NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME/PASSWORD"]
async fn the_chat_console_personality_publishes_a_new_version_of_the_published_row() {
    let token = admin(ACME).await;
    let bot = unique("arc-pers");
    let live = publish_new(ACME, &token, &bot, "Vera", TEMPLATE).await;
    let url = format!("{BASE}/published/personality?botId={bot}&tenantId=ignored");
    let mut next = config("Vera");
    next["communication"]["baseStyle"] = json!("amigable");

    let res = call(
        Method::POST,
        ACME,
        &url,
        Some(&token),
        Some(json!({ "assistantConfig": next })),
    )
    .await;
    res.assert_status(200);
    assert_eq!(
        (res.body["status"].as_str(), res.body["version"].as_i64()),
        (Some("published"), Some(2))
    );
    assert_eq!(
        res.body["templateMarkdown"], TEMPLATE,
        "the template is kept"
    );
    assert_eq!(
        res.body["assistantConfig"]["communication"]["baseStyle"],
        "amigable"
    );
    assert_eq!(get(&token, &live).await.body["status"], "archived");
    assert_eq!(
        statuses(&list(&token, &bot).await),
        [(1, "archived".into()), (2, "published".into())]
    );
    assert_eq!(audit_actions(ACME, &res.id()).await, ["apply_personality"]);
    assert_eq!(read_published(ACME, &bot).await.body["version"], 2);

    // The configuration it already has: 200 with the same row, no new version, no audit row.
    let audited = audit_count(ACME).await;
    let same = call(
        Method::POST,
        ACME,
        &url,
        Some(&token),
        Some(json!({ "assistantConfig": next })),
    )
    .await;
    same.assert_status(200);
    assert_eq!(same.body, res.body);
    assert_eq!(audit_count(ACME).await, audited);
    assert_eq!(list(&token, &bot).await.body["count"], 2);

    // No published row, no bot key or an invalid configuration are refused.
    let missing = format!("{BASE}/published/personality?botId={}", unique("arc-none"));
    call(
        Method::POST,
        ACME,
        &missing,
        Some(&token),
        Some(json!({ "assistantConfig": next })),
    )
    .await
    .assert_problem(404, "NOT_FOUND");
    let no_bot = format!("{BASE}/published/personality");
    call(
        Method::POST,
        ACME,
        &no_bot,
        Some(&token),
        Some(json!({ "assistantConfig": next })),
    )
    .await
    .assert_problem(400, "VALIDATION_ERROR");
    let mut bad = config("Vera");
    bad["communication"]["baseStyle"] = json!("agresivo");
    let res = call(
        Method::POST,
        ACME,
        &url,
        Some(&token),
        Some(json!({ "assistantConfig": bad })),
    )
    .await;
    res.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(list(&token, &bot).await.body["count"], 2);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME/PASSWORD"]
async fn another_tenant_sees_and_changes_nothing_of_a_bots_configs() {
    let acme = admin(ACME).await;
    let globex = admin(GLOBEX).await;
    let bot = unique("arc-iso");
    let live = publish_new(ACME, &acme, &bot, "Vera", TEMPLATE).await;
    let draft = create(ACME, &acme, &bot, "Dos", TEMPLATE).await.id();
    let before = get(&acme, &live).await.body;

    for (method, action) in [
        (Method::GET, ""),
        (Method::PATCH, ""),
        (Method::POST, "preview"),
        (Method::POST, "publish"),
        (Method::POST, "archive"),
        (Method::POST, "duplicate"),
    ] {
        let target = if action == "publish" { &draft } else { &live };
        let url = if action.is_empty() {
            format!("{BASE}/{target}")
        } else {
            path(target, action)
        };
        let body = (method == Method::PATCH).then(|| json!({ "templateMarkdown": "x" }));
        call(method.clone(), GLOBEX, &url, Some(&globex), body)
            .await
            .assert_problem(404, "NOT_FOUND");
    }
    let theirs = call(
        Method::GET,
        GLOBEX,
        &format!("{BASE}?botId={bot}"),
        Some(&globex),
        None,
    )
    .await;
    assert_eq!(theirs.body["count"], 0);
    assert_eq!(read_published(GLOBEX, &bot).await.status.as_u16(), 404);
    // Their own bot key and version numbers are independent.
    let own = create(GLOBEX, &globex, &bot, "Otra", TEMPLATE).await;
    own.assert_status(201);
    assert_eq!(
        (own.body["version"].as_i64(), own.body["tenantId"].as_str()),
        (Some(1), Some("globex"))
    );
    assert_eq!(
        get(&acme, &live).await.body,
        before,
        "acme's row is untouched"
    );
    assert_eq!(
        statuses(&list(&acme, &bot).await),
        [(1, "published".into()), (2, "draft".into())]
    );
}
