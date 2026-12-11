//! Races on one conversation: the row lock of the console (`lock_chat_conversation`) and of the
//! assignment (`assign_chat_conversation`) serialises them, so decisions are taken on the state the
//! previous request committed (READ COMMITTED alone would let both read the old state), and the
//! seeded tool grants only reach sets that manage setup.

use super::*;

const ROUNDS: usize = 10;

async fn put(id: Uuid, t: &str, body: Value) -> Res {
    call(
        Method::PUT,
        ACME,
        &path(id, "human-in-the-loop"),
        Some(t),
        Some(body),
    )
    .await
}

async fn post(id: Uuid, tail: &str, t: &str, body: Value) -> Res {
    call(Method::POST, ACME, &path(id, tail), Some(t), Some(body)).await
}

async fn event_types(id: Uuid) -> Vec<String> {
    events(id).await.into_iter().map(|e| e.0).collect()
}

/// Without the lock both takes read "not taken" and both answer 200 with two events.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn two_simultaneous_takes_give_one_200_one_409_and_one_escalation_and_one_assignment() {
    let a = user_with(ACME, &[READ, TAKE]).await;
    let b = user_with(ACME, &[READ, TAKE]).await;
    for round in 0..ROUNDS {
        let id = seed_conversation(ACME, &Spec::new(&tag("race-take"))).await;
        let on = json!({ "isHumanInTheLoop": true });
        let (ra, rb) = tokio::join!(put(id, &a, on.clone()), put(id, &b, on));
        let mut statuses = [ra.status.as_u16(), rb.status.as_u16()];
        statuses.sort();
        assert_eq!(
            statuses,
            [200, 409],
            "round {round}: {} / {}",
            ra.body,
            rb.body
        );
        let (winner, loser, token) = if ra.status == 200 {
            (&ra, &rb, &a)
        } else {
            (&rb, &ra, &b)
        };
        loser.assert_problem(409, "HUMAN_CONTROL_ALREADY_TAKEN");
        assert_eq!(winner.body["assignedUserId"], sub(token).to_string());
        assert_eq!(
            event_types(id).await,
            ["HumanEscalation", "Assignment"],
            "round {round}"
        );
        let row = conversation(ACME, id, token).await;
        assert_eq!(row["isHumanInTheLoop"], true);
        assert_eq!(row["assignedUserId"], sub(token).to_string());
    }
}

/// Without the lock of the console both replies see "unassigned"; the second assignment (which
/// still takes its own lock) then reassigns to the second replier: two events, a stolen
/// conversation.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn two_simultaneous_replies_on_an_unassigned_conversation_assign_it_once() {
    let a = user_with(ACME, &[READ, SEND]).await;
    let b = user_with(ACME, &[READ, SEND]).await;
    for round in 0..ROUNDS {
        let id = seed_conversation(
            ACME,
            &Spec {
                hitl: true,
                ..Spec::new(&tag("race-send"))
            },
        )
        .await;
        let (ra, rb) = tokio::join!(
            post(id, "messages", &a, json!({ "text": "de A" })),
            post(id, "messages", &b, json!({ "text": "de B" }))
        );
        ra.assert_status(201);
        rb.assert_status(201);
        let assignee = conversation(ACME, id, &a).await["assignedUserId"].clone();
        assert!(
            [json!(sub(&a).to_string()), json!(sub(&b).to_string())].contains(&assignee),
            "round {round}: {assignee}"
        );
        let evs = events(id).await;
        assert_eq!(evs.len(), 1, "round {round}: {evs:?}");
        assert_eq!(
            (evs[0].0.as_str(), evs[0].1.clone(), evs[0].2.clone()),
            ("Assignment", None, assignee.as_str().map(String::from)),
            "round {round}"
        );
        assert_eq!(
            (
                count("console_messages", id).await,
                count("chat_outbound_messages", id).await
            ),
            (2, 2),
            "round {round}"
        );
    }
}

/// Without the lock of the assignment both read "unassigned": both events say previous = nobody
/// and the chain does not link.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn two_simultaneous_assignments_chain_their_events_in_commit_order() {
    let t = user_with(ACME, &[READ, TRANSFER]).await;
    let x = sub(&user_with(ACME, &[]).await).to_string();
    let y = sub(&user_with(ACME, &[]).await).to_string();
    for round in 0..ROUNDS {
        let id = seed_conversation(ACME, &Spec::new(&tag("race-assign"))).await;
        let (ra, rb) = tokio::join!(
            post(id, "assign", &t, json!({ "userId": x })),
            post(id, "assign", &t, json!({ "userId": y }))
        );
        ra.assert_status(200);
        rb.assert_status(200);
        let evs = events(id).await;
        assert_eq!(evs.len(), 2, "round {round}: {evs:?}");
        assert!(evs.iter().all(|e| e.0 == "Assignment"), "round {round}");
        let (first, second) = (&evs[0], &evs[1]);
        assert_eq!(first.1, None, "round {round}: {evs:?}");
        assert!(first.2.as_ref().is_some_and(|v| *v == x || *v == y));
        assert_eq!(second.1, first.2, "round {round}: {evs:?}");
        assert!(second.2.as_ref().is_some_and(|v| *v == x || *v == y));
        assert_ne!(second.2, first.2, "round {round}: {evs:?}");
        assert_eq!(
            conversation(ACME, id, &t).await["assignedUserId"].as_str(),
            second.2.as_deref(),
            "round {round}"
        );
    }
}

/// The seed gives the four console tools to sets holding `setup:manage` only. Sets the fixtures
/// define (not the ones other tests create, keyed `chat-set-`) are checked in the database.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_seed_gives_the_console_tools_only_to_sets_that_manage_setup() {
    let pool = sql().await;
    let tool_keys: Vec<String> = [READ, SEND, TAKE, RETURN]
        .iter()
        .map(|t| {
            t.trim_start_matches("tool.")
                .trim_end_matches(":execute")
                .to_string()
        })
        .collect();
    for host in [ACME, GLOBEX] {
        let tenant = tenant_id(&pool, host).await;
        // Only the seeded fixture sets: the grant is written once at seed time (no back-fill, like
        // T29), so sets other suites create later and give setup:manage do not hold the tools.
        // (key, manages setup, number of console tools held)
        let rows: Vec<(String, bool, i64)> = sqlx::query_as(
            "SELECT s.key, \
                    EXISTS (SELECT 1 FROM permission_set_grants g \
                            WHERE g.permission_set_id = s.id AND g.resource_type = 'setup' \
                              AND g.resource_key = 'setup' AND (g.actions_mask & 512) <> 0), \
                    (SELECT count(DISTINCT g.resource_key) FROM permission_set_grants g \
                     WHERE g.permission_set_id = s.id AND g.resource_type = 'tool' \
                       AND g.resource_key = ANY($2) AND g.actions_mask <> 0) \
             FROM permission_sets s WHERE s.tenant_id = $1 \
               AND s.key IN ('system_administrator', 'sales_agent')",
        )
        .bind(tenant)
        .bind(&tool_keys)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert!(rows.iter().any(|r| r.1), "{host}: a set manages setup");
        assert!(
            rows.iter().any(|r| !r.1),
            "{host}: a fixture set does not manage setup (the check would be vacuous)"
        );
        for (key, manages, tools) in rows {
            assert_eq!(
                tools,
                if manages { 4 } else { 0 },
                "{host}: set {key} (manages setup: {manages})"
            );
        }
    }
}
