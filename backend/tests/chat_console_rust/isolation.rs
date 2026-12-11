//! Tenant isolation (RLS + tenant context): globex never sees or changes an acme conversation,
//! and the answer for a foreign id is the answer for an unknown one.

use super::*;

/// Everything about a conversation that a console call could change.
async fn snapshot(id: Uuid) -> (String, bool, Option<Uuid>, Option<Uuid>, i64, i64, i64, i64) {
    let row: (String, bool, Option<Uuid>, Option<Uuid>) = sqlx::query_as(
        "SELECT display_name, is_human_in_the_loop, assigned_user_id, folder_id FROM console_conversations WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    (
        row.0,
        row.1,
        row.2,
        row.3,
        count("console_messages", id).await,
        count("console_events", id).await,
        count("chat_outbound_messages", id).await,
        count("console_conversation_reads", id).await,
    )
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn another_tenant_gets_404_on_every_route_and_changes_nothing() {
    let foreign = admin(GLOBEX).await; // all console tools, licensed
    let id = seed_conversation(
        ACME,
        &Spec {
            hitl: true,
            ..Spec::new(&tag("iso"))
        },
    )
    .await;
    seed_message(ACME, id, "hola", true, 30).await;
    let before = snapshot(id).await;
    let globex_counts = get(GLOBEX, &format!("{API}/views/counts"), &foreign)
        .await
        .body;

    let own_folder = {
        let pool = sql().await;
        let f = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO chat_folders (id, tenant_id, key, label) VALUES ($1, $2, $3, 'G')",
        )
        .bind(f)
        .bind(tenant_id(&pool, GLOBEX).await)
        .bind(base("gk-"))
        .execute(&pool)
        .await
        .unwrap();
        f
    };
    let calls = [
        (Method::GET, path(id, "messages"), None),
        (Method::GET, format!("{API}/conversations/{id}"), None),
        (
            Method::PUT,
            path(id, "human-in-the-loop"),
            Some(json!({ "isHumanInTheLoop": false })),
        ),
        (
            Method::PUT,
            path(id, "human-in-the-loop"),
            Some(json!({ "isHumanInTheLoop": true })),
        ),
        (
            Method::POST,
            path(id, "messages"),
            Some(json!({ "text": "intruso" })),
        ),
        (
            Method::PATCH,
            path(id, "display-name"),
            Some(json!({ "displayName": "Intruso" })),
        ),
        (
            Method::POST,
            path(id, "rating"),
            Some(json!({ "rating": 1 })),
        ),
        (
            Method::PATCH,
            path(id, "folder"),
            Some(json!({ "folderId": own_folder.to_string() })),
        ),
        (
            Method::POST,
            path(id, "assign"),
            Some(json!({ "userId": sub(&foreign).to_string() })),
        ),
        (
            Method::POST,
            path(id, "read"),
            Some(json!({ "upTo": "2030-01-01T00:00:00Z" })),
        ),
        (Method::POST, path(id, "close"), None),
        (Method::POST, path(id, "reopen"), None),
        (Method::POST, path(id, "discard"), None),
        (Method::GET, path(id, "customer"), None),
        (Method::GET, path(id, "block"), None),
        (Method::POST, path(id, "block"), Some(json!({}))),
        (Method::POST, path(id, "unblock"), Some(json!({}))),
    ];
    for (method, p, body) in calls {
        let res = call(method.clone(), GLOBEX, &p, Some(&foreign), body.clone()).await;
        res.assert_problem(404, "CONVERSATION_NOT_FOUND");
        // Exactly the answer for an id that does not exist anywhere (same body: body errors
        // are answered before the id lookup).
        let ghost = p.replace(&id.to_string(), &Uuid::now_v7().to_string());
        let unknown = call(method, GLOBEX, &ghost, Some(&foreign), body).await;
        assert_eq!(unknown.status, res.status);
    }
    assert_eq!(
        snapshot(id).await,
        before,
        "a foreign tenant changed or created something"
    );

    // Not in lists or counts either, and a token of one tenant is no session in the other.
    let found = list_all(GLOBEX, &foreign, &format!("&search=ct-{}", id.simple())).await;
    assert!(found.is_empty());
    let after_counts = get(GLOBEX, &format!("{API}/views/counts"), &foreign)
        .await
        .body;
    assert_eq!(after_counts, globex_counts);
    let acme_token = admin(ACME).await;
    get(GLOBEX, &format!("{API}/views/counts"), &acme_token)
        .await
        .assert_problem(401, "UNAUTHORIZED");
    // The owner still sees it.
    assert_eq!(
        conversation(ACME, id, &acme_token).await["id"],
        id.to_string()
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_new_conversation_of_one_tenant_moves_only_its_own_counts() {
    let (acme_t, globex_t) = (admin(ACME).await, admin(GLOBEX).await);
    let counts = |host: &'static str, t: String| async move {
        get(host, &format!("{API}/views/counts"), &t).await.body
    };
    let (a0, g0) = (
        counts(ACME, acme_t.clone()).await,
        counts(GLOBEX, globex_t.clone()).await,
    );
    seed_conversation(
        ACME,
        &Spec {
            needs_human: true,
            ..Spec::new(&tag("cnt"))
        },
    )
    .await;
    let (a1, g1) = (counts(ACME, acme_t).await, counts(GLOBEX, globex_t).await);
    assert_eq!(g1, g0);
    for name in ["unassigned", "needsHuman", "withAgent", "open"] {
        assert_eq!(
            a1[name].as_i64().unwrap(),
            a0[name].as_i64().unwrap() + 1,
            "{name}"
        );
    }
    assert_eq!(a1["mine"], a0["mine"]);
}
