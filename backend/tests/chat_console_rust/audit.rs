//! S4: take control, return control and assign/transfer each write ONE `setup_audit_trail` row
//! (section `chat_console`, target `conversation`) in the change's own transaction; no-ops and
//! refused requests write none. Append-only and cross-tenant invisibility of the table are pinned
//! by `rls_isolation::setup_audit`.

use super::*;

type Row = (
    Option<Uuid>,
    String,
    String,
    String,
    Option<Value>,
    Option<Value>,
);

/// Audit rows of one conversation, oldest first: actor, action, section, target_type, before, after.
async fn rows(host: &str, id: Uuid) -> Vec<Row> {
    let pool = sql().await;
    sqlx::query_as(
        "SELECT actor_id, action, section, target_type, before, after FROM setup_audit_trail \
         WHERE tenant_id = $1 AND target_key = $2 AND section = 'chat_console' \
         ORDER BY created_at, id",
    )
    .bind(tenant_id(&pool, host).await)
    .bind(id.to_string())
    .fetch_all(&pool)
    .await
    .unwrap()
}

fn hitl_body(on: bool) -> Value {
    json!({ "isHumanInTheLoop": on })
}

async fn put_hitl(id: Uuid, t: &str, body: Value) -> Res {
    call(
        Method::PUT,
        ACME,
        &path(id, "human-in-the-loop"),
        Some(t),
        Some(body),
    )
    .await
}

async fn post_assign(id: Uuid, t: &str, body: Value) -> Res {
    call(Method::POST, ACME, &path(id, "assign"), Some(t), Some(body)).await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn take_and_return_control_each_write_one_audit_row_with_the_state_change() {
    let t = user_with(ACME, &[READ, TAKE, RETURN]).await;
    let me = sub(&t);
    let id = seed_conversation(ACME, &Spec::new(&tag("aud-hitl"))).await;

    put_hitl(id, &t, hitl_body(true)).await.assert_status(200);
    let r = rows(ACME, id).await;
    assert_eq!(
        r.len(),
        1,
        "take control (which also auto-assigns) is ONE row"
    );
    let (actor, action, section, target, before, after) = r[0].clone();
    assert_eq!(
        (actor, action.as_str(), section.as_str(), target.as_str()),
        (Some(me), "take_control", "chat_console", "conversation")
    );
    assert_eq!(
        before.unwrap(),
        json!({ "isHumanInTheLoop": false, "assignedUserId": null, "assignmentGroupKey": null })
    );
    assert_eq!(
        after.unwrap(),
        json!({ "isHumanInTheLoop": true, "assignedUserId": me.to_string(), "assignmentGroupKey": null })
    );

    put_hitl(id, &t, hitl_body(false)).await.assert_status(200);
    let r = rows(ACME, id).await;
    assert_eq!(r.len(), 2);
    let (actor, action, _, _, before, after) = r[1].clone();
    assert_eq!((actor, action.as_str()), (Some(me), "return_control"));
    assert_eq!(
        before.unwrap(),
        json!({ "isHumanInTheLoop": true, "assignedUserId": me.to_string(), "assignmentGroupKey": null })
    );
    assert_eq!(
        after.unwrap(),
        json!({ "isHumanInTheLoop": false, "assignedUserId": me.to_string(), "assignmentGroupKey": null })
    );

    // Return with unassign is still one row, whose `after` has no assignee.
    put_hitl(id, &t, hitl_body(true)).await.assert_status(200);
    assert_eq!(rows(ACME, id).await.len(), 3);
    put_hitl(
        id,
        &t,
        json!({ "isHumanInTheLoop": false, "unassign": true }),
    )
    .await
    .assert_status(200);
    let r = rows(ACME, id).await;
    assert_eq!(r.len(), 4);
    assert_eq!(r[3].1, "return_control");
    assert_eq!(r[3].5.clone().unwrap()["assignedUserId"], Value::Null);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn failed_take_or_return_writes_no_audit_row() {
    let t = user_with(ACME, &[READ, TAKE, RETURN]).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("aud-hitl-bad"))).await;
    put_hitl(id, &t, hitl_body(false))
        .await
        .assert_problem(409, "HUMAN_CONTROL_NOT_TAKEN");
    let closed = seed_conversation(
        ACME,
        &Spec {
            closed: true,
            ..Spec::new(&tag("aud-hitl-closed"))
        },
    )
    .await;
    put_hitl(closed, &t, hitl_body(true))
        .await
        .assert_problem(409, "CONVERSATION_CLOSED");
    let reader = user_with(ACME, &[READ]).await;
    put_hitl(id, &reader, hitl_body(true))
        .await
        .assert_problem(403, "FORBIDDEN");
    put_hitl(Uuid::now_v7(), &t, hitl_body(true))
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");
    assert!(rows(ACME, id).await.is_empty());
    assert!(rows(ACME, closed).await.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn assigning_writes_one_audit_row_per_real_change_and_none_for_repeats_or_refusals() {
    let t = user_with(ACME, &[READ, TRANSFER]).await;
    let sender = user_with(ACME, &[READ, SEND]).await;
    let target = user_with(ACME, &[]).await;
    let (me, target_id) = (sub(&t), sub(&target));
    let id = seed_conversation(ACME, &Spec::new(&tag("aud-asg"))).await;

    post_assign(id, &t, json!({ "userId": target_id.to_string() }))
        .await
        .assert_status(200);
    let r = rows(ACME, id).await;
    assert_eq!(r.len(), 1);
    let (actor, action, section, target_type, before, after) = r[0].clone();
    assert_eq!(
        (
            actor,
            action.as_str(),
            section.as_str(),
            target_type.as_str()
        ),
        (Some(me), "assign", "chat_console", "conversation")
    );
    assert_eq!(
        before.unwrap(),
        json!({ "assignedUserId": null, "assignmentGroupKey": null })
    );
    assert_eq!(
        after.unwrap(),
        json!({ "assignedUserId": target_id.to_string(), "assignmentGroupKey": null })
    );

    // Unchanged: no row.
    post_assign(id, &t, json!({ "userId": target_id.to_string() }))
        .await
        .assert_status(200);
    assert_eq!(rows(ACME, id).await.len(), 1);

    // Refused (403 send-only, 400 bad body, 404 unknown user/conversation): no row.
    post_assign(id, &sender, json!({ "userId": null }))
        .await
        .assert_problem(403, "FORBIDDEN");
    post_assign(id, &t, json!({ "userId": "nope" }))
        .await
        .assert_status(400);
    post_assign(id, &t, json!({ "userId": Uuid::now_v7().to_string() }))
        .await
        .assert_status(404);
    post_assign(Uuid::now_v7(), &t, json!({ "userId": null }))
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");
    assert_eq!(rows(ACME, id).await.len(), 1);

    // Unassigning is a real change: previous assignee in `before`, none in `after`.
    post_assign(id, &t, json!({ "userId": null }))
        .await
        .assert_status(200);
    let r = rows(ACME, id).await;
    assert_eq!(r.len(), 2);
    assert_eq!(r[1].1, "assign");
    assert_eq!(
        r[1].4.clone().unwrap()["assignedUserId"],
        target_id.to_string()
    );
    assert_eq!(r[1].5.clone().unwrap()["assignedUserId"], Value::Null);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn audit_rows_of_a_conversation_are_not_visible_under_another_tenant() {
    let t = user_with(ACME, &[READ, TAKE]).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("aud-iso"))).await;
    put_hitl(id, &t, hitl_body(true)).await.assert_status(200);
    assert_eq!(rows(ACME, id).await.len(), 1);
    assert!(rows(GLOBEX, id).await.is_empty());
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    let stored: Uuid = sqlx::query_scalar(
        "SELECT tenant_id FROM setup_audit_trail WHERE target_key = $1 AND section = 'chat_console'",
    )
    .bind(id.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored, tenant);
}
