//! Mutations: take and return control (Sellium assignment rules), operator send with its outbox
//! row, display name, rating, folder move, assignment.

use super::*;

async fn hitl(id: Uuid, t: &str, body: Value) -> Res {
    call(
        Method::PUT,
        ACME,
        &path(id, "human-in-the-loop"),
        Some(t),
        Some(body),
    )
    .await
}

fn on() -> Value {
    json!({ "isHumanInTheLoop": true })
}

fn off() -> Value {
    json!({ "isHumanInTheLoop": false })
}

async fn stored_hitl(id: Uuid) -> bool {
    sqlx::query_scalar("SELECT is_human_in_the_loop FROM console_conversations WHERE id = $1")
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

fn ev(
    kind: &str,
    prev: Option<&str>,
    new: Option<&str>,
) -> (String, Option<String>, Option<String>, Option<String>) {
    (
        kind.to_string(),
        prev.map(String::from),
        new.map(String::from),
        None,
    )
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn taking_control_assigns_the_conversation_to_the_actor_and_writes_both_events() {
    let t = user_with(ACME, &[READ, TAKE]).await;
    let me = sub(&t).to_string();
    let id = seed_conversation(ACME, &Spec::new(&tag("take"))).await;
    let res = hitl(id, &t, on()).await;
    res.assert_status(200);
    assert_eq!(res.body["id"], id.to_string());
    assert_eq!(res.body["isHumanInTheLoop"], true);
    assert_eq!(res.body["hadHumanIntervention"], true);
    assert_eq!(res.body["assignedUserId"], me);
    assert_eq!(res.body["assignedUserName"], "Chat Op");
    assert!(res.body["assignedAt"].is_string());
    assert!(stored_hitl(id).await);
    assert_eq!(
        events(id).await,
        [
            ev("HumanEscalation", Some("false"), Some("true")),
            ev("Assignment", None, Some(&me))
        ]
    );
    assert_eq!(conversation(ACME, id, &t).await["assignedUserId"], me);

    // Taking again is an invalid transition: 409, nothing new is written.
    hitl(id, &t, on())
        .await
        .assert_problem(409, "HUMAN_CONTROL_ALREADY_TAKEN");
    assert_eq!(events(id).await.len(), 2);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn taking_over_from_another_operator_reassigns_and_invalid_states_are_409() {
    let t = user_with(ACME, &[READ, TAKE]).await;
    let me = sub(&t).to_string();
    let other = sub(&user_with(ACME, &[]).await);
    let owned = seed_conversation(
        ACME,
        &Spec {
            assigned: Some(other),
            ..Spec::new(&tag("steal"))
        },
    )
    .await;
    hitl(owned, &t, on()).await.assert_status(200);
    assert_eq!(
        events(owned).await[1],
        ev("Assignment", Some(&other.to_string()), Some(&me))
    );

    // More than 24 h since the last activity, and closed: refused, state and events untouched.
    let stale = seed_conversation(
        ACME,
        &Spec {
            age_secs: 25 * 3600,
            ..Spec::new(&tag("stale"))
        },
    )
    .await;
    hitl(stale, &t, on())
        .await
        .assert_problem(409, "CONVERSATION_NOT_LIVE");
    let closed = seed_conversation(
        ACME,
        &Spec {
            closed: true,
            ..Spec::new(&tag("closed"))
        },
    )
    .await;
    hitl(closed, &t, on())
        .await
        .assert_problem(409, "CONVERSATION_CLOSED");
    for id in [stale, closed] {
        assert!(!stored_hitl(id).await);
        assert!(events(id).await.is_empty());
    }

    // Body errors and unknown conversations.
    for (body, pointer) in [
        (json!({}), "/isHumanInTheLoop"),
        (json!({ "isHumanInTheLoop": "yes" }), "/isHumanInTheLoop"),
        (
            json!({ "isHumanInTheLoop": true, "unassign": true }),
            "/unassign",
        ),
        (json!({ "isHumanInTheLoop": true, "x": 1 }), "/x"),
    ] {
        let res = hitl(owned, &t, body).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer]);
    }
    hitl(Uuid::now_v7(), &t, on())
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn returning_control_keeps_the_assignee_unless_the_request_unassigns() {
    let t = user_with(ACME, &[READ, TAKE, RETURN]).await;
    let me = sub(&t).to_string();
    let id = seed_conversation(ACME, &Spec::new(&tag("ret"))).await;
    hitl(id, &t, off())
        .await
        .assert_problem(409, "HUMAN_CONTROL_NOT_TAKEN");
    assert!(events(id).await.is_empty());

    hitl(id, &t, on()).await.assert_status(200);
    let res = hitl(id, &t, off()).await;
    res.assert_status(200);
    assert_eq!(res.body["isHumanInTheLoop"], false);
    assert_eq!(res.body["assignedUserId"], me, "the assignee stays");
    assert_eq!(res.body["hadHumanIntervention"], true, "never goes back");
    // No Assignment event for the return: escalation, assignment, return.
    let kinds: Vec<String> = events(id).await.into_iter().map(|e| e.0).collect();
    assert_eq!(kinds, ["HumanEscalation", "Assignment", "HumanReturn"]);
    hitl(id, &t, off())
        .await
        .assert_problem(409, "HUMAN_CONTROL_NOT_TAKEN");
    assert_eq!(events(id).await.len(), 3);

    // Taking again by the same assignee writes no new Assignment; unassigning on return does.
    hitl(id, &t, on()).await.assert_status(200);
    assert_eq!(
        events(id)
            .await
            .iter()
            .filter(|e| e.0 == "Assignment")
            .count(),
        1
    );
    let res = hitl(
        id,
        &t,
        json!({ "isHumanInTheLoop": false, "unassign": true }),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["assignedUserId"], Value::Null);
    assert_eq!(res.body["assignedAt"], Value::Null);
    assert_eq!(
        events(id).await.last().unwrap(),
        &ev("Assignment", Some(&me), None)
    );
}

fn send_body(text: &str) -> Value {
    json!({ "text": text })
}

async fn send(id: Uuid, t: &str, body: Value) -> Res {
    call(
        Method::POST,
        ACME,
        &path(id, "messages"),
        Some(t),
        Some(body),
    )
    .await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_operator_reply_stores_a_human_message_queues_it_and_assigns_an_unassigned_conversation()
{
    let u = user_with(ACME, &[READ, SEND]).await;
    let v = user_with(ACME, &[READ, SEND]).await;
    let id = seed_conversation(
        ACME,
        &Spec {
            hitl: true,
            ..Spec::new(&tag("send"))
        },
    )
    .await;

    let res = send(id, &u, send_body("Hola, ¿en qué te ayudo?")).await;
    res.assert_status(201);
    assert_eq!(res.body["text"], "Hola, ¿en qué te ayudo?");
    assert_eq!(
        (
            res.body["isInbound"].clone(),
            res.body["isHumanMessage"].clone(),
            res.body["isAgentMessage"].clone()
        ),
        (json!(false), json!(true), json!(false))
    );
    assert_eq!(res.body["source"], "human");
    assert_eq!(res.body["displayName"], "Chat Op");
    assert_eq!(res.body["deliveryStatus"], "pending");
    let message_id: Uuid = res.body["id"].as_str().unwrap().parse().unwrap();

    let pool = sql().await;
    let stored: (String, bool, String) =
        sqlx::query_as("SELECT source, is_human_message, text FROM console_messages WHERE id = $1")
            .bind(message_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        stored,
        ("human".into(), true, "Hola, ¿en qué te ayudo?".into())
    );
    let outbox: (String, String, i32) = sqlx::query_as(
        "SELECT status, channel, attempts FROM chat_outbound_messages WHERE message_id = $1",
    )
    .bind(message_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(outbox, ("pending".into(), "Web".into(), 0));

    // Replying assigned the unassigned conversation to the sender, with its Assignment event.
    let row = conversation(ACME, id, &u).await;
    assert_eq!(row["assignedUserId"], sub(&u).to_string());
    assert_eq!(
        events(id).await,
        [ev("Assignment", None, Some(&sub(&u).to_string()))]
    );

    // Another operator replying does not take the conversation over.
    send(id, &v, send_body("Sigo yo")).await.assert_status(201);
    assert_eq!(
        conversation(ACME, id, &v).await["assignedUserId"],
        sub(&u).to_string()
    );
    assert_eq!(events(id).await.len(), 1);
    assert_eq!(
        (
            count("console_messages", id).await,
            count("chat_outbound_messages", id).await
        ),
        (2, 2)
    );

    // The thread shows both, oldest first, with their delivery state.
    let thread = get(ACME, &path(id, "messages"), &u).await;
    let texts: Vec<&str> = thread.body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["Hola, ¿en qué te ayudo?", "Sigo yo"]);
    assert!(
        thread.body["messages"]
            .as_array()
            .unwrap()
            .iter()
            .all(|m| m["deliveryStatus"] == "pending")
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_reply_is_refused_without_human_control_when_closed_or_stale_and_stores_nothing() {
    let u = user_with(ACME, &[READ, SEND]).await;
    let agent = seed_conversation(ACME, &Spec::new(&tag("noctl"))).await;
    let closed = seed_conversation(
        ACME,
        &Spec {
            hitl: true,
            closed: true,
            ..Spec::new(&tag("cl"))
        },
    )
    .await;
    let stale = seed_conversation(
        ACME,
        &Spec {
            hitl: true,
            age_secs: 25 * 3600,
            ..Spec::new(&tag("st"))
        },
    )
    .await;
    send(agent, &u, send_body("x"))
        .await
        .assert_problem(409, "HUMAN_CONTROL_REQUIRED");
    send(closed, &u, send_body("x"))
        .await
        .assert_problem(409, "CONVERSATION_CLOSED");
    send(stale, &u, send_body("x"))
        .await
        .assert_problem(409, "CONVERSATION_NOT_LIVE");

    let live = seed_conversation(
        ACME,
        &Spec {
            hitl: true,
            ..Spec::new(&tag("val"))
        },
    )
    .await;
    let long = "a".repeat(20_001);
    let past = (chrono::Utc::now() - chrono::Duration::hours(48)).to_rfc3339();
    let future = (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339();
    for (body, pointer) in [
        (json!({}), "/text"),
        (json!({ "text": "" }), "/text"),
        (json!({ "text": "   " }), "/text"),
        (json!({ "text": long }), "/text"),
        (json!({ "text": "x", "sentDate": past }), "/sentDate"),
        (json!({ "text": "x", "sentDate": future }), "/sentDate"),
        (json!({ "text": "x", "sentDate": "ayer" }), "/sentDate"),
        (json!({ "text": "x", "extra": true }), "/extra"),
    ] {
        let res = send(live, &u, body).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer]);
    }
    for id in [agent, closed, stale, live] {
        assert_eq!(
            (
                count("console_messages", id).await,
                count("chat_outbound_messages", id).await,
                count("console_events", id).await
            ),
            (0, 0, 0)
        );
    }
    assert!(conversation(ACME, live, &u).await["assignedUserId"].is_null());
    send(Uuid::now_v7(), &u, send_body("x"))
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn ratings_accept_1_to_5_only_and_the_list_shows_the_latest() {
    let t = user_with(ACME, &[READ, SEND]).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("rate"))).await;
    for body in [
        json!({ "rating": 0 }),
        json!({ "rating": 6 }),
        json!({ "rating": -1 }),
        json!({ "rating": 2.5 }),
        json!({ "rating": "3" }),
        json!({}),
        json!({ "rating": 3, "comment": "c".repeat(2001) }),
        json!({ "rating": 3, "extra": 1 }),
    ] {
        call(
            Method::POST,
            ACME,
            &path(id, "rating"),
            Some(&t),
            Some(body),
        )
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    }
    assert!(events(id).await.is_empty(), "refused ratings store nothing");
    assert!(conversation(ACME, id, &t).await["rating"].is_null());

    let res = call(
        Method::POST,
        ACME,
        &path(id, "rating"),
        Some(&t),
        Some(json!({ "rating": 5, "comment": "excelente" })),
    )
    .await;
    res.assert_status(201);
    assert_eq!(
        res.body,
        json!({ "id": id.to_string(), "conversationId": id.to_string(), "rating": 5, "comment": "excelente" })
    );
    assert_eq!(
        events(id).await,
        [(
            "Rating".to_string(),
            None,
            Some("excelente".to_string()),
            Some("excelente".to_string())
        )]
    );
    assert_eq!(conversation(ACME, id, &t).await["rating"], 5);
    let res = call(
        Method::POST,
        ACME,
        &path(id, "rating"),
        Some(&t),
        Some(json!({ "rating": 1 })),
    )
    .await;
    res.assert_status(201);
    assert_eq!(res.body["comment"], Value::Null);
    assert_eq!(conversation(ACME, id, &t).await["rating"], 1);
    assert_eq!(count("console_events", id).await, 2);
    call(
        Method::POST,
        ACME,
        &path(Uuid::now_v7(), "rating"),
        Some(&t),
        Some(json!({ "rating": 3 })),
    )
    .await
    .assert_problem(404, "CONVERSATION_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_display_name_is_trimmed_validated_and_is_not_activity() {
    let t = user_with(ACME, &[READ, SEND]).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("name"))).await;
    let before = conversation(ACME, id, &t).await["lastMessageDate"].clone();
    for body in [
        json!({}),
        json!({ "displayName": "  " }),
        json!({ "displayName": "n".repeat(201) }),
        json!({ "displayName": 4 }),
        json!({ "displayName": "a", "x": 1 }),
    ] {
        call(
            Method::PATCH,
            ACME,
            &path(id, "display-name"),
            Some(&t),
            Some(body),
        )
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    }
    let res = call(
        Method::PATCH,
        ACME,
        &path(id, "display-name"),
        Some(&t),
        Some(json!({ "displayName": "  Ana Pérez  " })),
    )
    .await;
    res.assert_status(200);
    assert_eq!(
        res.body,
        json!({ "id": id.to_string(), "displayName": "Ana Pérez" })
    );
    let after = conversation(ACME, id, &t).await;
    assert_eq!(after["displayName"], "Ana Pérez");
    assert_eq!(after["lastMessageDate"], before);
    call(
        Method::PATCH,
        ACME,
        &path(Uuid::now_v7(), "display-name"),
        Some(&t),
        Some(json!({ "displayName": "x" })),
    )
    .await
    .assert_problem(404, "CONVERSATION_NOT_FOUND");
}

async fn folder_row(host: &str, archived: bool) -> Uuid {
    let pool = sql().await;
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO chat_folders (id, tenant_id, key, label, archived_at) VALUES ($1, $2, $3, 'F', CASE WHEN $4 THEN now() END)")
        .bind(id)
        .bind(tenant_id(&pool, host).await)
        .bind(base("fk-"))
        .bind(archived)
        .execute(&pool)
        .await
        .unwrap();
    id
}

async fn patch_folder(id: Uuid, t: &str, folder: Value) -> Res {
    let body = json!({ "folderId": folder });
    call(
        Method::PATCH,
        ACME,
        &path(id, "folder"),
        Some(t),
        Some(body),
    )
    .await
}

async fn stored_folder(id: Uuid) -> Option<Uuid> {
    sqlx::query_scalar("SELECT folder_id FROM console_conversations WHERE id = $1")
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_conversation_moves_to_an_active_folder_never_to_an_archived_or_foreign_one() {
    let t = user_with(ACME, &[READ, SEND]).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("fold"))).await;
    let (active, archived, foreign) = (
        folder_row(ACME, false).await,
        folder_row(ACME, true).await,
        folder_row(GLOBEX, false).await,
    );
    let res = patch_folder(id, &t, json!(active.to_string())).await;
    res.assert_status(200);
    assert_eq!(
        res.body,
        json!({ "id": id.to_string(), "folderId": active.to_string() })
    );
    assert_eq!(stored_folder(id).await, Some(active));
    assert_eq!(
        conversation(ACME, id, &t).await["folderId"],
        active.to_string()
    );

    patch_folder(id, &t, json!(archived.to_string()))
        .await
        .assert_problem(409, "FOLDER_ARCHIVED");
    patch_folder(id, &t, json!(foreign.to_string()))
        .await
        .assert_problem(404, "FOLDER_NOT_FOUND");
    patch_folder(id, &t, json!(Uuid::now_v7().to_string()))
        .await
        .assert_problem(404, "FOLDER_NOT_FOUND");
    assert_eq!(
        stored_folder(id).await,
        Some(active),
        "refused moves change nothing"
    );
    for body in [
        json!({}),
        json!({ "folderId": "12" }),
        json!({ "folderId": 3 }),
    ] {
        let res = call(
            Method::PATCH,
            ACME,
            &path(id, "folder"),
            Some(&t),
            Some(body),
        )
        .await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), ["/folderId"]);
    }

    let res = patch_folder(id, &t, Value::Null).await;
    assert_eq!(res.body, json!({ "id": id.to_string(), "folderId": null }));
    assert_eq!(stored_folder(id).await, None);
    call(
        Method::PATCH,
        ACME,
        &path(Uuid::now_v7(), "folder"),
        Some(&t),
        Some(json!({ "folderId": null })),
    )
    .await
    .assert_problem(404, "CONVERSATION_NOT_FOUND");
}

async fn assign(id: Uuid, t: &str, body: Value) -> Res {
    call(Method::POST, ACME, &path(id, "assign"), Some(t), Some(body)).await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn assigning_writes_one_assignment_event_and_a_repeat_writes_nothing() {
    let t = user_with(ACME, &[READ, TRANSFER]).await;
    let target = user_with(ACME, &[]).await;
    let (target_id, actor_id) = (sub(&target).to_string(), sub(&t).to_string());
    let id = seed_conversation(ACME, &Spec::new(&tag("asg"))).await;

    let res = assign(id, &t, json!({ "userId": target_id })).await;
    res.assert_status(200);
    assert_eq!(res.body["assignedUserId"], target_id);
    assert_eq!(res.body["assignedUserName"], "Chat Op");
    let assigned_at = res.body["assignedAt"].clone();
    assert!(assigned_at.is_string());
    assert_eq!(events(id).await, [ev("Assignment", None, Some(&target_id))]);
    let performed_by: Option<Uuid> =
        sqlx::query_scalar("SELECT performed_by FROM console_events WHERE conversation_id = $1")
            .bind(id)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(performed_by.map(|u| u.to_string()), Some(actor_id));

    // The same assignment again: 200, no event, the date does not move.
    let again = assign(id, &t, json!({ "userId": target_id })).await;
    again.assert_status(200);
    assert_eq!(again.body["assignedAt"], assigned_at);
    assert_eq!(events(id).await.len(), 1);

    // A group alongside the user; an absent `group` keeps it on the next assignment.
    let res = assign(id, &t, json!({ "userId": target_id, "group": "ventas" })).await;
    assert_eq!(res.body["assignmentGroupKey"], "ventas");
    assert_eq!(
        events(id).await.last().unwrap().3.as_deref(),
        Some("ventas")
    );
    let res = assign(id, &t, json!({ "userId": null })).await;
    assert_eq!(res.body["assignedUserId"], Value::Null);
    assert_eq!(res.body["assignmentGroupKey"], "ventas");
    assert_eq!(
        events(id).await.last().unwrap(),
        &(
            "Assignment".to_string(),
            Some(target_id.clone()),
            None,
            Some("ventas".to_string())
        )
    );
    // Nobody and no group: the date is cleared.
    let res = assign(id, &t, json!({ "userId": null, "group": null })).await;
    assert_eq!(
        (
            res.body["assignmentGroupKey"].clone(),
            res.body["assignedAt"].clone()
        ),
        (Value::Null, Value::Null)
    );
    let n = events(id).await.len();
    assign(id, &t, json!({ "userId": null }))
        .await
        .assert_status(200);
    assert_eq!(
        events(id).await.len(),
        n,
        "unassigning an unassigned conversation is a no-op"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn assignment_rejects_bad_bodies_unknown_foreign_and_inactive_users() {
    let t = user_with(ACME, &[READ, TRANSFER]).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("asgbad"))).await;
    for (body, pointer) in [
        (json!({}), "/userId"),
        (json!({ "userId": "nope" }), "/userId"),
        (json!({ "userId": 5 }), "/userId"),
        (json!({ "userId": null, "group": "" }), "/group"),
        (
            json!({ "userId": null, "group": "g".repeat(101) }),
            "/group",
        ),
        (json!({ "userId": null, "group": 1 }), "/group"),
        (json!({ "userId": null, "x": 1 }), "/x"),
    ] {
        let res = assign(id, &t, body).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer]);
    }
    assign(id, &t, json!({ "userId": Uuid::now_v7().to_string() }))
        .await
        .assert_problem(404, "USER_NOT_FOUND");
    let globex_user = sub(&admin(GLOBEX).await).to_string();
    assign(id, &t, json!({ "userId": globex_user }))
        .await
        .assert_problem(404, "USER_NOT_FOUND");
    let inactive = user_with(ACME, &[]).await;
    sqlx::query("UPDATE users SET is_active = false WHERE id = $1")
        .bind(sub(&inactive))
        .execute(&sql().await)
        .await
        .unwrap();
    assign(id, &t, json!({ "userId": sub(&inactive).to_string() }))
        .await
        .assert_problem(409, "USER_INACTIVE");
    assert!(events(id).await.is_empty());
    assert!(conversation(ACME, id, &t).await["assignedUserId"].is_null());
    assign(Uuid::now_v7(), &t, json!({ "userId": null }))
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn send_alone_cannot_assign_but_transfer_alone_can() {
    let sender = user_with(ACME, &[READ, SEND]).await;
    let transferer = user_with(ACME, &[READ, TRANSFER]).await;
    let target = user_with(ACME, &[]).await;
    let target_id = sub(&target).to_string();
    let id = seed_conversation(ACME, &Spec::new(&tag("asg-split"))).await;

    let refused = assign(id, &sender, json!({ "userId": target_id })).await;
    refused.assert_problem(403, "FORBIDDEN");
    assert_eq!(
        refused.body["detail"],
        format!("missing capability {TRANSFER}")
    );
    assert!(events(id).await.is_empty(), "a refusal writes no event");
    assert!(conversation(ACME, id, &transferer).await["assignedUserId"].is_null());

    let ok = assign(id, &transferer, json!({ "userId": target_id })).await;
    ok.assert_status(200);
    assert_eq!(ok.body["assignedUserId"], target_id);
    assert_eq!(events(id).await, [ev("Assignment", None, Some(&target_id))]);

    // Unassigning is an assignment too: send alone is refused and the assignee stays.
    assign(id, &sender, json!({ "userId": null }))
        .await
        .assert_problem(403, "FORBIDDEN");
    assert_eq!(
        conversation(ACME, id, &transferer).await["assignedUserId"],
        target_id
    );
    assert_eq!(events(id).await.len(), 1);
}

/// L6: taking control auto-assigns the caller under the take-control tool alone; no transfer needed.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn take_control_alone_still_auto_assigns_the_caller_without_transfer() {
    let t = user_with(ACME, &[READ, TAKE]).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("take-no-transfer"))).await;
    let res = hitl(id, &t, json!({ "isHumanInTheLoop": true })).await;
    res.assert_status(200);
    assert_eq!(res.body["assignedUserId"], sub(&t).to_string());
    assert_eq!(
        conversation(ACME, id, &t).await["assignedUserId"],
        sub(&t).to_string()
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn closing_and_reopening_a_conversation_round_trips_and_a_repeat_writes_nothing() {
    let t = user_with(ACME, &[READ, SEND]).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("close"))).await;
    for body in [
        json!({}),
        json!({ "isClosed": "yes" }),
        json!({ "isClosed": true, "x": 1 }),
    ] {
        call(
            Method::PATCH,
            ACME,
            &path(id, "closed"),
            Some(&t),
            Some(body),
        )
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    }
    let res = call(
        Method::PATCH,
        ACME,
        &path(id, "closed"),
        Some(&t),
        Some(json!({ "isClosed": true })),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body, json!({ "id": id.to_string(), "isClosed": true }));
    assert_eq!(conversation(ACME, id, &t).await["isClosed"], true);
    let stamped: chrono::DateTime<chrono::Utc> =
        sqlx::query_scalar("SELECT updated_at FROM console_conversations WHERE id = $1")
            .bind(id)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    call(
        Method::PATCH,
        ACME,
        &path(id, "closed"),
        Some(&t),
        Some(json!({ "isClosed": true })),
    )
    .await
    .assert_status(200);
    let again: chrono::DateTime<chrono::Utc> =
        sqlx::query_scalar("SELECT updated_at FROM console_conversations WHERE id = $1")
            .bind(id)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(
        again, stamped,
        "closing an already closed conversation writes nothing"
    );
    call(
        Method::PATCH,
        ACME,
        &path(id, "closed"),
        Some(&t),
        Some(json!({ "isClosed": false })),
    )
    .await
    .assert_status(200);
    let open = conversation(ACME, id, &t).await;
    assert_eq!(open["isClosed"], false);
    call(
        Method::PATCH,
        ACME,
        &path(Uuid::now_v7(), "closed"),
        Some(&t),
        Some(json!({ "isClosed": true })),
    )
    .await
    .assert_problem(404, "CONVERSATION_NOT_FOUND");
}
