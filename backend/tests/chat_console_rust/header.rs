//! Conversation header data (chat-header-sf T1, S2, S4): line, segment, reply window, calls,
//! related record, AI state, escalation reason, rating stats, and the close / reopen / discard
//! actions.

use super::*;

async fn dto(id: Uuid, t: &str) -> Value {
    let res = get(ACME, &format!("{API}/conversations/{id}"), t).await;
    res.assert_status(200);
    res.body
}

async fn post(id: Uuid, tail: &str, t: &str) -> Res {
    call(Method::POST, ACME, &path(id, tail), Some(t), None).await
}

async fn flags(id: Uuid) -> (bool, bool, bool, bool, Option<String>, bool) {
    sqlx::query_as(
        "SELECT is_closed, closed_at IS NOT NULL, is_human_in_the_loop, needs_human_intervention, \
                escalation_reason, had_human_intervention \
         FROM console_conversations WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

fn parse(at: &Value) -> chrono_free::Instant {
    chrono_free::Instant::parse(at.as_str().expect("an instant"))
}

/// Instants compared as microseconds since the epoch, without a date crate in the tests.
mod chrono_free {
    pub struct Instant(pub i64);
    impl Instant {
        pub fn parse(raw: &str) -> Self {
            // `YYYY-MM-DDTHH:MM:SS.ffffffZ` (the API always renders microseconds, UTC).
            let b = raw.as_bytes();
            let num = |a: usize, z: usize| raw[a..z].parse::<i64>().unwrap();
            assert!(b[b.len() - 1] == b'Z' && raw.len() == 27, "{raw}");
            let (y, m, d) = (num(0, 4), num(5, 7), num(8, 10));
            let (h, mi, s, us) = (num(11, 13), num(14, 16), num(17, 19), num(20, 26));
            // Days from civil (Howard Hinnant).
            let y = if m <= 2 { y - 1 } else { y };
            let era = y.div_euclid(400);
            let yoe = y - era * 400;
            let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
            let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
            let days = era * 146_097 + doe - 719_468;
            Instant(((days * 24 + h) * 60 + mi) * 60_000_000 + s * 1_000_000 + us)
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn whatsapp_reply_window_is_24_hours_after_the_last_inbound_message() {
    let t = admin(ACME).await;
    fn spec(tag: &str) -> Spec<'_> {
        Spec {
            channel: "Whatsapp",
            ..Spec::new(tag)
        }
    }

    let open = seed_conversation(ACME, &spec(&tag("rw-open"))).await;
    seed_message(ACME, open, "viejo", true, 5 * 3600).await;
    let last = seed_message(ACME, open, "hola", true, 2 * 3600).await;
    seed_message(ACME, open, "respuesta del bot", false, 60).await; // outbound never extends it
    let body = dto(open, &t).await;
    let sent = parse(&json!(message_date(last).await)).0;
    assert_eq!(body["replyWindow"]["open"], true);
    assert_eq!(
        parse(&body["replyWindow"]["closesAt"]).0,
        sent + 24 * 3_600_000_000
    );
    // The list answers the same.
    assert_eq!(
        conversation(ACME, open, &t).await["replyWindow"],
        body["replyWindow"]
    );

    let closed = seed_conversation(ACME, &spec(&tag("rw-closed"))).await;
    let old = seed_message(ACME, closed, "hace mucho", true, 30 * 3600).await;
    let body = dto(closed, &t).await;
    assert_eq!(body["replyWindow"]["open"], false);
    assert_eq!(
        parse(&body["replyWindow"]["closesAt"]).0,
        parse(&json!(message_date(old).await)).0 + 24 * 3_600_000_000
    );

    let silent = seed_conversation(ACME, &spec(&tag("rw-none"))).await;
    seed_message(ACME, silent, "solo salida", false, 60).await;
    let body = dto(silent, &t).await;
    assert_eq!(
        body["replyWindow"],
        json!({ "closesAt": null, "open": false })
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn web_conversations_have_no_reply_window_and_the_fixed_fields_have_their_defaults() {
    let t = admin(ACME).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("web-hdr"))).await;
    seed_message(ACME, id, "hola", true, 60).await;
    let body = dto(id, &t).await;
    assert_eq!(body["replyWindow"], Value::Null);
    assert_eq!(body["callsEnabled"], false);
    assert_eq!(body["relatedRecord"], Value::Null);
    assert_eq!(body["channelLine"], Value::Null);
    assert_eq!(body["segment"], Value::Null);
    assert_eq!(body["escalationReason"], Value::Null);
    assert_eq!(body["ratingStats"], Value::Null);
    assert_eq!(body["rating"], Value::Null);
    assert_eq!(body["aiState"], "bot");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn line_and_segment_come_from_the_stored_conversation() {
    let t = admin(ACME).await;
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    let line = Uuid::now_v7();
    let label = base("Linea ");
    sqlx::query(
        "INSERT INTO channel_lines (id, tenant_id, channel, provider, external_line_id, display_name) \
         VALUES ($1, $2, 'Whatsapp', 'meta_cloud', $3, $4)",
    )
    .bind(line)
    .bind(tenant)
    .bind(base("hdr-line-"))
    .bind(&label)
    .execute(&pool)
    .await
    .unwrap();
    let id = seed_conversation(
        ACME,
        &Spec {
            channel: "Whatsapp",
            ..Spec::new(&tag("line"))
        },
    )
    .await;
    sqlx::query(
        "UPDATE console_conversations SET channel_line_id = $2, segment = 'VIP' WHERE id = $1",
    )
    .bind(id)
    .bind(line)
    .execute(&pool)
    .await
    .unwrap();
    let body = dto(id, &t).await;
    assert_eq!(
        body["channelLine"],
        json!({ "id": line.to_string(), "label": label })
    );
    assert_eq!(body["segment"], "VIP");
    assert_eq!(
        conversation(ACME, id, &t).await["channelLine"],
        body["channelLine"]
    );

    // A line of another tenant cannot be attached (composite foreign key).
    let foreign: Uuid = Uuid::now_v7();
    let globex = tenant_id(&pool, GLOBEX).await;
    sqlx::query(
        "INSERT INTO channel_lines (id, tenant_id, channel, provider, external_line_id, display_name) \
         VALUES ($1, $2, 'Whatsapp', 'meta_cloud', $3, 'G')",
    )
    .bind(foreign)
    .bind(globex)
    .bind(base("hdr-gline-"))
    .execute(&pool)
    .await
    .unwrap();
    let attached =
        sqlx::query("UPDATE console_conversations SET channel_line_id = $2 WHERE id = $1")
            .bind(id)
            .bind(foreign)
            .execute(&pool)
            .await;
    assert!(attached.is_err());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn ai_state_follows_the_conversation_control() {
    let t = admin(ACME).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("ai"))).await;
    assert_eq!(dto(id, &t).await["aiState"], "bot");

    sqlx::query(
        "UPDATE console_conversations SET needs_human_intervention = true, \
            escalation_reason = 'no encuentro el pedido' WHERE id = $1",
    )
    .bind(id)
    .execute(&sql().await)
    .await
    .unwrap();
    let body = dto(id, &t).await;
    assert_eq!(body["aiState"], "paused");
    assert_eq!(body["escalationReason"], "no encuentro el pedido");

    call(
        Method::PUT,
        ACME,
        &path(id, "human-in-the-loop"),
        Some(&t),
        Some(json!({ "isHumanInTheLoop": true })),
    )
    .await
    .assert_status(200);
    assert_eq!(dto(id, &t).await["aiState"], "human");

    call(
        Method::PUT,
        ACME,
        &path(id, "human-in-the-loop"),
        Some(&t),
        Some(json!({ "isHumanInTheLoop": false })),
    )
    .await
    .assert_status(200);
    // Returned control, but the request for a person is still pending.
    assert_eq!(dto(id, &t).await["aiState"], "paused");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn rating_stats_average_every_rating_and_rating_keeps_the_latest() {
    let t = admin(ACME).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("stars"))).await;
    for rating in [5, 2, 2] {
        call(
            Method::POST,
            ACME,
            &path(id, "rating"),
            Some(&t),
            Some(json!({ "rating": rating })),
        )
        .await
        .assert_status(201);
    }
    let body = dto(id, &t).await;
    assert_eq!(body["rating"], 2);
    assert_eq!(body["ratingStats"], json!({ "average": 3.0, "count": 3 }));
    // 4 + 5 = 4.5 over two ratings.
    let other = seed_conversation(ACME, &Spec::new(&tag("stars2"))).await;
    for rating in [4, 5] {
        call(
            Method::POST,
            ACME,
            &path(other, "rating"),
            Some(&t),
            Some(json!({ "rating": rating })),
        )
        .await
        .assert_status(201);
    }
    assert_eq!(
        conversation(ACME, other, &t).await["ratingStats"],
        json!({ "average": 4.5, "count": 2 })
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_operator_renames_the_contact_and_the_header_shows_it() {
    let t = user_with(ACME, &[READ, SEND]).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("rename"))).await;
    let res = call(
        Method::PATCH,
        ACME,
        &path(id, "display-name"),
        Some(&t),
        Some(json!({ "displayName": "  Ana Pérez  " })),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body["displayName"], "Ana Pérez");
    assert_eq!(dto(id, &t).await["displayName"], "Ana Pérez");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn close_and_reopen_switch_the_state_and_are_audited() {
    let t = user_with(ACME, &[READ, CLOSE]).await;
    let me = sub(&t).to_string();
    let id = seed_conversation(ACME, &Spec::new(&tag("close"))).await;

    let res = post(id, "close", &t).await;
    res.assert_status(200);
    assert_eq!(res.body["id"], id.to_string());
    assert_eq!(res.body["isClosed"], true);
    assert!(res.body["closedAt"].is_string());
    assert!(flags(id).await.0);
    assert_eq!(
        events(id).await,
        [(
            "Closed".to_string(),
            Some("false".to_string()),
            Some("true".to_string()),
            None
        )]
    );
    let actor: Option<Uuid> =
        sqlx::query_scalar("SELECT performed_by FROM console_events WHERE conversation_id = $1")
            .bind(id)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(actor.map(|a| a.to_string()), Some(me));
    // Listed as closed, not as open.
    let closed = list_all(
        ACME,
        &t,
        &format!("&is_closed=true&search=ct-{}", id.simple()),
    )
    .await;
    assert_eq!(closed.len(), 1);

    // Closing again is a 409 and writes nothing.
    post(id, "close", &t)
        .await
        .assert_problem(409, "CONVERSATION_ALREADY_CLOSED");
    assert_eq!(events(id).await.len(), 1);

    let res = post(id, "reopen", &t).await;
    res.assert_status(200);
    assert_eq!(res.body["isClosed"], false);
    assert_eq!(res.body["closedAt"], Value::Null);
    assert!(!flags(id).await.1, "closed_at is cleared");
    assert_eq!(
        events(id).await[1],
        (
            "Reopened".to_string(),
            Some("true".to_string()),
            Some("false".to_string()),
            None
        )
    );
    post(id, "reopen", &t)
        .await
        .assert_problem(409, "CONVERSATION_NOT_CLOSED");
    assert_eq!(events(id).await.len(), 2);

    post(Uuid::now_v7(), "close", &t)
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");
    call(
        Method::POST,
        ACME,
        &format!("{API}/conversations/nope/reopen"),
        Some(&t),
        None,
    )
    .await
    .assert_problem(404, "CONVERSATION_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn discard_clears_the_request_for_a_person_without_taking_control() {
    let t = user_with(ACME, &[READ, DISMISS]).await;
    let id = seed_conversation(
        ACME,
        &Spec {
            needs_human: true,
            ..Spec::new(&tag("discard"))
        },
    )
    .await;
    sqlx::query("UPDATE console_conversations SET escalation_reason = 'sin stock' WHERE id = $1")
        .bind(id)
        .execute(&sql().await)
        .await
        .unwrap();
    let res = post(id, "discard", &t).await;
    res.assert_status(200);
    assert_eq!(res.body["needsHumanIntervention"], false);
    assert_eq!(res.body["escalationReason"], Value::Null);
    assert_eq!(res.body["aiState"], "bot");
    assert_eq!(res.body["isHumanInTheLoop"], false);
    assert_eq!(res.body["hadHumanIntervention"], false);
    assert_eq!(flags(id).await, (false, false, false, false, None, false));
    assert_eq!(
        events(id).await,
        [(
            "InterventionDismissed".to_string(),
            Some("NeedsHumanIntervention".to_string()),
            Some("AgentControl".to_string()),
            None
        )]
    );

    // Nothing pending any more: 409, nothing written.
    post(id, "discard", &t)
        .await
        .assert_problem(409, "NO_INTERVENTION_PENDING");
    assert_eq!(events(id).await.len(), 1);
    post(Uuid::now_v7(), "discard", &t)
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");

    // A person already in control keeps it.
    let held = seed_conversation(
        ACME,
        &Spec {
            needs_human: true,
            hitl: true,
            ..Spec::new(&tag("discard2"))
        },
    )
    .await;
    let res = post(held, "discard", &t).await;
    res.assert_status(200);
    assert_eq!(res.body["isHumanInTheLoop"], true);
    assert_eq!(res.body["aiState"], "human");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn another_tenant_cannot_close_reopen_or_discard() {
    let foreign = admin(GLOBEX).await; // holds every console tool
    let id = seed_conversation(
        ACME,
        &Spec {
            needs_human: true,
            ..Spec::new(&tag("hdr-iso"))
        },
    )
    .await;
    let before = flags(id).await;
    for tail in ["close", "reopen", "discard"] {
        let res = call(Method::POST, GLOBEX, &path(id, tail), Some(&foreign), None).await;
        res.assert_problem(404, "CONVERSATION_NOT_FOUND");
    }
    assert_eq!(flags(id).await, before);
    assert_eq!(count("console_events", id).await, 0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_close_and_discard_tools_are_not_implied_by_the_other_console_tools() {
    let t = user_with(ACME, &[READ, SEND, TAKE, RETURN]).await;
    let id = seed_conversation(
        ACME,
        &Spec {
            needs_human: true,
            ..Spec::new(&tag("hdr-gate"))
        },
    )
    .await;
    for (tail, tool) in [("close", CLOSE), ("reopen", CLOSE), ("discard", DISMISS)] {
        let res = post(id, tail, &t).await;
        res.assert_problem(403, "FORBIDDEN");
        assert_eq!(res.body["detail"], format!("missing capability {tool}"));
    }
    let after = flags(id).await;
    assert_eq!((after.0, after.3), (false, true));
    assert_eq!(count("console_events", id).await, 0);
}
