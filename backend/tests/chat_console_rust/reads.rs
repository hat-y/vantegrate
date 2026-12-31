//! Reads: list filters and view filters, counts equal to the list totals, paging, messages and
//! polling, the read marker, folders.

use super::*;

/// Four conversations of one tag with distinct shapes. Returns (needs_human, hitl, closed, plain)
/// ids and the operator `u` the hitl one is assigned to. Ages put them in a known order.
struct Set {
    tag: String,
    needs_human: Uuid,
    hitl: Uuid,
    closed: Uuid,
    plain: Uuid,
    /// The user `hitl` is assigned to; `closed` is assigned to `other`.
    me: String,
    other: Uuid,
}

async fn seed_set() -> Set {
    let tag = tag("flt");
    let me = user_with(ACME, &[READ]).await;
    let other = sub(&user_with(ACME, &[]).await);
    let needs_human = seed_conversation(
        ACME,
        &Spec {
            needs_human: true,
            channel: "Whatsapp",
            age_secs: 400,
            ..Spec::new(&tag)
        },
    )
    .await;
    let hitl = seed_conversation(
        ACME,
        &Spec {
            hitl: true,
            assigned: Some(sub(&me)),
            age_secs: 300,
            ..Spec::new(&tag)
        },
    )
    .await;
    let closed = seed_conversation(
        ACME,
        &Spec {
            closed: true,
            assigned: Some(other),
            age_secs: 200,
            ..Spec::new(&tag)
        },
    )
    .await;
    let plain = seed_conversation(
        ACME,
        &Spec {
            age_secs: 100,
            ..Spec::new(&tag)
        },
    )
    .await;
    // Only the needs-human one has an inbound message: it is the unread one.
    seed_message(ACME, needs_human, "necesito ayuda", true, 400).await;
    seed_message(ACME, hitl, "respuesta del agente", false, 300).await;
    Set {
        tag,
        needs_human,
        hitl,
        closed,
        plain,
        me,
        other,
    }
}

async fn ids_of(t: &str, tag: &str, extra: &str) -> Vec<String> {
    let rows = list_all(ACME, t, &format!("&search={tag}{extra}")).await;
    rows.iter()
        .map(|c| c["id"].as_str().unwrap().to_string())
        .collect()
}

fn sorted(mut v: Vec<Uuid>) -> Vec<String> {
    v.sort();
    v.iter().map(Uuid::to_string).collect()
}

async fn sorted_ids(t: &str, tag: &str, extra: &str) -> Vec<String> {
    let mut ids = ids_of(t, tag, extra).await;
    ids.sort();
    ids
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn list_filters_return_exactly_the_matching_rows() {
    let s = seed_set().await;
    let t = &s.me;
    let (a, b, c, d) = (s.needs_human, s.hitl, s.closed, s.plain);
    let cases: Vec<(&str, Vec<Uuid>)> = vec![
        ("", vec![a, b, c, d]),
        ("&needs_human=true", vec![a]),
        ("&onlyNeedsHuman=true", vec![a]),
        ("&onlyNeedsHuman=false", vec![a, b, c, d]),
        ("&needs_human=false", vec![b, c, d]),
        ("&is_hitl=true", vec![b]),
        ("&is_hitl=false", vec![a, c, d]),
        ("&is_closed=true", vec![c]),
        ("&is_closed=false", vec![a, b, d]),
        ("&assigned_to=me", vec![b]),
        ("&unassigned=true", vec![a, d]),
        ("&unassigned=false", vec![a, b, c, d]),
        ("&assigned=true", vec![b, c]),
        ("&assigned=false", vec![a, b, c, d]),
        ("&assigned=true&is_closed=false", vec![b]),
        ("&assigned=true&is_closed=true", vec![c]),
        ("&assigned=true&assigned_to=me", vec![b]),
        ("&assigned=true&needs_human=true", vec![]),
        ("&unread=true", vec![a]),
        ("&channel=Whatsapp", vec![a]),
        ("&folder=none", vec![a, b, c, d]),
        ("&needs_human=false&is_closed=false", vec![b, d]),
    ];
    for (query, expected) in cases {
        assert_eq!(
            sorted_ids(t, &s.tag, query).await,
            sorted(expected),
            "{query}"
        );
    }
    // Supervision: another operator's id as `assigned_to`.
    let other = format!("&assigned_to={}", s.other);
    assert_eq!(sorted_ids(t, &s.tag, &other).await, sorted(vec![c]));
    // Search matches the session key case-insensitively (and the display name, the tag above).
    let by_key = list_all(ACME, t, &format!("&search=CT-{}", d.simple())).await;
    assert_eq!(by_key.len(), 1);
    assert_eq!(by_key[0]["id"], d.to_string());
    assert_eq!(by_key[0]["sessionKey"], by_key[0]["phoneNumber"]);
    assert!(
        list_all(ACME, t, "&search=zzz-no-such-text-zzz")
            .await
            .is_empty()
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_folder_filter_returns_only_that_folder_and_unfiled_excludes_it() {
    let s = seed_set().await;
    let pool = sql().await;
    let folder = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO chat_folders (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Folder')",
    )
    .bind(folder)
    .bind(tenant_id(&pool, ACME).await)
    .bind(base("fk-"))
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("UPDATE console_conversations SET folder_id = $2 WHERE id = $1")
        .bind(s.hitl)
        .bind(folder)
        .execute(&pool)
        .await
        .unwrap();
    let t = &s.me;
    assert_eq!(
        sorted_ids(t, &s.tag, &format!("&folder={folder}")).await,
        sorted(vec![s.hitl])
    );
    assert_eq!(
        sorted_ids(t, &s.tag, &format!("&folderId={folder}")).await,
        sorted(vec![s.hitl])
    );
    let unfiled = sorted_ids(t, &s.tag, "&folder=none").await;
    assert_eq!(unfiled, sorted(vec![s.needs_human, s.closed, s.plain]));
    let folders = get(ACME, &format!("{API}/folders"), t).await;
    folders.assert_status(200);
    let row = folders.body["folders"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["id"] == folder.to_string())
        .unwrap()
        .clone();
    assert_eq!(row["conversationCount"], 1);
    assert_eq!(row["label"], "Folder");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_list_puts_needs_human_first_then_newest_and_pages_without_gaps() {
    let s = seed_set().await;
    let t = &s.me;
    // needs_human (oldest but flagged) first, then plain (100 s), closed (200 s), hitl (300 s).
    let full = ids_of(t, &s.tag, "").await;
    let expect: Vec<String> = [s.needs_human, s.plain, s.closed, s.hitl]
        .iter()
        .map(Uuid::to_string)
        .collect();
    assert_eq!(full, expect);

    let mut paged = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let q = match &cursor {
            Some(c) => format!("{API}/conversations?limit=1&search={}&cursor={c}", s.tag),
            None => format!("{API}/conversations?limit=1&search={}", s.tag),
        };
        let res = get(ACME, &q, t).await;
        res.assert_status(200);
        assert_eq!(res.ids().len(), 1);
        paged.extend(res.ids());
        match res.body["nextCursor"].as_str() {
            Some(c) => cursor = Some(c.to_string()),
            None => break,
        }
    }
    assert_eq!(paged, expect);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn assigned_true_lists_every_assigned_row_once_across_pages_and_tenants() {
    let s = seed_set().await;
    let t = &s.me;
    // Before/after deltas on the shared tenant: a new assigned row moves `assigned` by one.
    let before = get(ACME, &format!("{API}/views/counts"), t).await.body["assigned"]
        .as_i64()
        .unwrap();
    let extra = seed_conversation(
        ACME,
        &Spec {
            assigned: Some(s.other),
            age_secs: 50,
            ..Spec::new(&s.tag)
        },
    )
    .await;
    let after = get(ACME, &format!("{API}/views/counts"), t).await.body["assigned"]
        .as_i64()
        .unwrap();
    assert_eq!(after - before, 1);

    // Exactly the assigned rows of the tag (hitl, closed, extra); never the unassigned ones.
    let expect = sorted(vec![s.hitl, s.closed, extra]);
    assert_eq!(sorted_ids(t, &s.tag, "&assigned=true").await, expect);
    // The count is the open assigned rows, equal to that list's total.
    let open_total = list_all(ACME, t, "&assigned=true&is_closed=false")
        .await
        .len() as i64;
    assert_eq!(after, open_total);

    // Keyset paging with limit=1 returns each row exactly once.
    let mut paged = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let mut q = format!("{API}/conversations?limit=1&assigned=true&search={}", s.tag);
        if let Some(c) = &cursor {
            q.push_str(&format!("&cursor={c}"));
        }
        let res = get(ACME, &q, t).await;
        res.assert_status(200);
        assert_eq!(res.ids().len(), 1);
        paged.extend(res.ids());
        match res.body["nextCursor"].as_str() {
            Some(c) => cursor = Some(c.to_string()),
            None => break,
        }
    }
    paged.sort();
    assert_eq!(paged, expect);

    // Tenant isolation: the other tenant sees none of them.
    let foreign = admin(GLOBEX).await;
    assert!(
        list_all(
            GLOBEX,
            &foreign,
            &format!("&assigned=true&search={}", s.tag)
        )
        .await
        .is_empty()
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn bad_query_values_are_400_with_a_pointer() {
    let t = user_with(ACME, &[READ]).await;
    for (query, pointer) in [
        ("is_hitl=yes", "/is_hitl"),
        ("is_closed=1", "/is_closed"),
        ("needs_human=", "/needs_human"),
        ("unassigned=maybe", "/unassigned"),
        ("assigned=maybe", "/assigned"),
        ("assigned=true&unassigned=true", "/assigned"),
        ("unread=2", "/unread"),
        ("limit=0", "/limit"),
        ("limit=101", "/limit"),
        ("limit=abc", "/limit"),
        ("cursor=garbage", "/cursor"),
        ("assigned_to=somebody", "/assigned_to"),
        ("folder=abc", "/folder"),
        ("channel=Fax", "/channel"),
        ("search=a%00b", "/search"),
        ("is_hitl=true&is_hitl=false", "/is_hitl"),
    ] {
        let res = get(ACME, &format!("{API}/conversations?{query}"), &t).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer], "{query}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_view_counts_equal_the_list_totals_of_each_view_for_a_fresh_user() {
    let s = seed_set().await;
    let t = &s.me;
    // Compare with the same views listed through the API (open = not closed, like the counts).
    let views = [
        ("mine", "&assigned_to=me&is_closed=false"),
        ("unassigned", "&unassigned=true&is_closed=false"),
        ("assigned", "&assigned=true&is_closed=false"),
        ("needsHuman", "&needs_human=true&is_closed=false"),
        ("withAgent", "&is_hitl=false&is_closed=false"),
        ("unread", "&unread=true&is_closed=false"),
        ("open", "&is_closed=false"),
    ];
    let counts = get(ACME, &format!("{API}/views/counts"), t).await;
    counts.assert_status(200);
    for (name, query) in views {
        let total = list_all(ACME, t, query).await.len() as i64;
        assert_eq!(
            counts.body[name], total,
            "{name} ({query}): {}",
            counts.body
        );
    }
    // The tag's rows contribute exactly: mine 1 (hitl), unassigned 2 (needs_human, plain),
    // needsHuman 1, withAgent 2 (needs_human, plain), unread 1, open 3 (the closed one is out).
    for (name, query, n) in [
        ("mine", "&assigned_to=me&is_closed=false", 1),
        ("unassigned", "&unassigned=true&is_closed=false", 2),
        ("assigned", "&assigned=true&is_closed=false", 1),
        ("needsHuman", "&needs_human=true&is_closed=false", 1),
        ("withAgent", "&is_hitl=false&is_closed=false", 2),
        ("unread", "&unread=true&is_closed=false", 1),
        ("open", "&is_closed=false", 3),
    ] {
        assert_eq!(ids_of(t, &s.tag, query).await.len(), n, "{name}");
    }

    // A new unassigned conversation moves unassigned, withAgent and open by exactly one.
    let before = counts.body.clone();
    seed_conversation(ACME, &Spec::new(&s.tag)).await;
    let after = get(ACME, &format!("{API}/views/counts"), t).await.body;
    for (name, delta) in [
        ("mine", 0),
        ("unassigned", 1),
        ("assigned", 0),
        ("needsHuman", 0),
        ("withAgent", 1),
        ("unread", 0),
        ("open", 1),
    ] {
        assert_eq!(
            after[name].as_i64().unwrap() - before[name].as_i64().unwrap(),
            delta,
            "{name}"
        );
    }
    // A different user sees the same tenant-wide counts except for their own views.
    let someone = user_with(ACME, &[READ]).await;
    let theirs = get(ACME, &format!("{API}/views/counts"), &someone)
        .await
        .body;
    assert_eq!(theirs["mine"], 0);
    assert_eq!(theirs["open"], after["open"]);
    assert_eq!(theirs["needsHuman"], after["needsHuman"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_read_marker_clears_unread_per_user_and_only_moves_forward() {
    let tg = tag("rd");
    let u = user_with(ACME, &[READ]).await;
    let w = user_with(ACME, &[READ]).await;
    let id = seed_conversation(ACME, &Spec::new(&tg)).await;
    let first = seed_message(ACME, id, "uno", true, 120).await;
    let second = seed_message(ACME, id, "dos", true, 60).await;
    let counts = |t: String| async move {
        get(ACME, &format!("{API}/views/counts"), &t).await.body["unread"]
            .as_i64()
            .unwrap()
    };
    let unread_u = counts(u.clone()).await;
    assert_eq!(ids_of(&u, &tg, "&unread=true").await, [id.to_string()]);
    assert_eq!(conversation(ACME, id, &u).await["isUnread"], true);

    // Reading up to the first message leaves the second unread.
    let up_to = message_date(first).await;
    let res = call(
        Method::POST,
        ACME,
        &path(id, "read"),
        Some(&u),
        Some(json!({ "upTo": up_to })),
    )
    .await;
    res.assert_status(200);
    assert_eq!(res.body, json!({ "id": id.to_string(), "isUnread": true }));
    // Reading up to the second clears it, in the list, the flag and the count.
    let up_to = message_date(second).await;
    let res = call(
        Method::POST,
        ACME,
        &path(id, "read"),
        Some(&u),
        Some(json!({ "upTo": up_to })),
    )
    .await;
    assert_eq!(res.body, json!({ "id": id.to_string(), "isUnread": false }));
    assert!(ids_of(&u, &tg, "&unread=true").await.is_empty());
    assert_eq!(conversation(ACME, id, &u).await["isUnread"], false);
    assert_eq!(counts(u.clone()).await, unread_u - 1);
    // An older marker never moves it back.
    let old = message_date(first).await;
    let res = call(
        Method::POST,
        ACME,
        &path(id, "read"),
        Some(&u),
        Some(json!({ "upTo": old })),
    )
    .await;
    assert_eq!(res.body["isUnread"], false);
    // The marker is per user: W still has it unread.
    assert_eq!(ids_of(&w, &tg, "&unread=true").await, [id.to_string()]);
    // A newer inbound message makes it unread again for U; an outgoing one does not.
    seed_message(ACME, id, "tres", true, 10).await;
    assert_eq!(ids_of(&u, &tg, "&unread=true").await, [id.to_string()]);

    // Validation and unknown ids.
    for (body, pointer) in [
        (json!({}), "/upTo"),
        (json!({ "upTo": "ayer" }), "/upTo"),
        (json!({ "upTo": 5 }), "/upTo"),
    ] {
        let res = call(Method::POST, ACME, &path(id, "read"), Some(&u), Some(body)).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer]);
    }
    let ghost = Uuid::now_v7();
    let body = Some(json!({ "upTo": "2030-01-01T00:00:00Z" }));
    call(Method::POST, ACME, &path(ghost, "read"), Some(&u), body)
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn messages_come_oldest_first_page_by_cursor_and_poll_by_cursor_or_since() {
    let t = user_with(ACME, &[READ]).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("msg"))).await;
    let m1 = seed_message(ACME, id, "uno", true, 50).await;
    let m2 = seed_message(ACME, id, "dos", false, 40).await;
    let m3 = seed_message(ACME, id, "tres", true, 30).await;
    let ids = |res: &Res| -> Vec<String> {
        res.body["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["id"].as_str().unwrap().to_string())
            .collect()
    };

    let all = get(ACME, &path(id, "messages"), &t).await;
    all.assert_status(200);
    assert_eq!(ids(&all), [m1, m2, m3].map(|m| m.to_string()));
    assert_eq!(all.body["nextCursor"], Value::Null);
    let second = &all.body["messages"][1];
    assert_eq!(
        (
            second["text"].as_str(),
            second["isInbound"].as_bool(),
            second["source"].as_str()
        ),
        (Some("dos"), Some(false), Some("bot"))
    );

    // Pages of two: the cursor continues exactly after the page.
    let page = get(ACME, &format!("{}?limit=2", path(id, "messages")), &t).await;
    assert_eq!(ids(&page), [m1, m2].map(|m| m.to_string()));
    let next = page.body["nextCursor"].as_str().unwrap().to_string();
    let rest = get(
        ACME,
        &format!("{}?limit=2&cursor={next}", path(id, "messages")),
        &t,
    )
    .await;
    assert_eq!(ids(&rest), [m3.to_string()]);
    assert_eq!(rest.body["nextCursor"], Value::Null);

    // Polling: the cursor of the last message returns nothing, then only what arrives later.
    let latest = all.body["latestCursor"].as_str().unwrap().to_string();
    let none = get(
        ACME,
        &format!("{}?cursor={latest}", path(id, "messages")),
        &t,
    )
    .await;
    assert!(ids(&none).is_empty());
    assert_eq!(none.body["latestCursor"], Value::Null);
    let m4 = seed_message(ACME, id, "cuatro", true, 5).await;
    let polled = get(
        ACME,
        &format!("{}?cursor={latest}", path(id, "messages")),
        &t,
    )
    .await;
    assert_eq!(ids(&polled), [m4.to_string()]);
    // `since` (an RFC 3339 date) is inclusive of that instant (ADR-0001 D65): the message the
    // client already holds comes back with the newer ones, and the client drops it by id.
    let since = all.body["messages"][2]["sentDate"]
        .as_str()
        .unwrap()
        .to_string();
    let polled = get(ACME, &format!("{}?since={since}", path(id, "messages")), &t).await;
    assert_eq!(ids(&polled), [m3, m4].map(|m| m.to_string()));

    let both = format!("cursor={latest}&since={since}");
    for (query, pointer) in [
        ("cursor=zz", "/cursor"),
        ("since=ayer", "/since"),
        ("limit=0", "/limit"),
        ("limit=201", "/limit"),
        (both.as_str(), "/since"),
    ] {
        let res = get(ACME, &format!("{}?{query}", path(id, "messages")), &t).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer], "{query}");
    }
    get(ACME, &path(Uuid::now_v7(), "messages"), &t)
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");
    get(
        ACME,
        &format!("{API}/conversations/not-a-uuid/messages"),
        &t,
    )
    .await
    .assert_problem(404, "CONVERSATION_NOT_FOUND");
}

fn message_ids(res: &Res) -> Vec<String> {
    res.body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn order_desc_opens_on_the_newest_page_and_the_cursor_loads_older_ones_without_gaps() {
    let t = user_with(ACME, &[READ]).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("latest"))).await;
    let mut all = Vec::new();
    for (n, age) in [60, 50, 40, 30, 20].into_iter().enumerate() {
        all.push(
            seed_message(ACME, id, &format!("m{n}"), n % 2 == 0, age)
                .await
                .to_string(),
        );
    }
    let url = |query: &str| format!("{}?{query}", path(id, "messages"));

    // The newest two, still displayed oldest -> newest, with a cursor to the older ones.
    let first = get(ACME, &url("order=desc&limit=2"), &t).await;
    first.assert_status(200);
    assert_eq!(message_ids(&first), all[3..].to_vec());
    assert_eq!(
        first.body["latestCursor"],
        get(ACME, &url("limit=5"), &t).await.body["latestCursor"]
    );
    let older = first.body["nextCursor"]
        .as_str()
        .expect("older messages exist")
        .to_string();

    let second = get(
        ACME,
        &url(&format!("order=desc&limit=2&cursor={older}")),
        &t,
    )
    .await;
    second.assert_status(200);
    assert_eq!(message_ids(&second), all[1..3].to_vec());
    let older = second.body["nextCursor"]
        .as_str()
        .expect("one older message")
        .to_string();

    let third = get(
        ACME,
        &url(&format!("order=desc&limit=2&cursor={older}")),
        &t,
    )
    .await;
    assert_eq!(message_ids(&third), all[..1].to_vec());
    assert_eq!(third.body["nextCursor"], Value::Null);

    // A window that holds the whole thread has nothing older; the default order is unchanged.
    let whole = get(ACME, &url("order=desc&limit=5"), &t).await;
    assert_eq!(message_ids(&whole), all);
    assert_eq!(whole.body["nextCursor"], Value::Null);
    assert_eq!(
        message_ids(&get(ACME, &url("limit=2"), &t).await),
        all[..2].to_vec()
    );
    assert_eq!(
        message_ids(&get(ACME, &url("order=asc&limit=2"), &t).await),
        all[..2].to_vec()
    );

    // The latest cursor of the newest page polls forward exactly as before.
    let latest = first.body["latestCursor"].as_str().unwrap().to_string();
    let m5 = seed_message(ACME, id, "m5", true, 1).await;
    let polled = get(ACME, &url(&format!("cursor={latest}")), &t).await;
    assert_eq!(message_ids(&polled), [m5.to_string()]);

    // Invalid combinations are 400 with the offending member.
    let cursor = first.body["latestCursor"].as_str().unwrap().to_string();
    let since = "2030-01-01T00:00:00Z";
    for (query, pointer) in [
        ("order=sideways".to_string(), "/order"),
        (format!("order=desc&since={since}"), "/since"),
        (
            format!("order=desc&cursor={cursor}&since={since}"),
            "/since",
        ),
        ("order=desc&cursor=zz".to_string(), "/cursor"),
        ("order=desc&limit=0".to_string(), "/limit"),
        ("order=asc&order=desc".to_string(), "/order"),
    ] {
        let res = get(ACME, &url(&query), &t).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer], "{query}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn messages_sharing_an_instant_are_never_missed_by_a_poller() {
    let t = user_with(ACME, &[READ]).await;
    let id = seed_conversation(ACME, &Spec::new(&tag("same"))).await;
    let url = |query: &str| format!("{}?{query}", path(id, "messages"));
    let instant = "2026-03-01T10:00:00.123456Z";
    let a = seed_message_at(ACME, id, "a", instant).await;

    let held = get(ACME, &url(""), &t).await;
    assert_eq!(message_ids(&held), [a.to_string()]);
    let cursor = held.body["latestCursor"].as_str().unwrap().to_string();
    let since = held.body["messages"][0]["sentDate"]
        .as_str()
        .unwrap()
        .to_string();

    // A second message with the SAME instant arrives after the poller read the first.
    let b = seed_message_at(ACME, id, "b", instant).await;
    // The exact keyset cursor sees exactly the new one ...
    let by_cursor = get(ACME, &url(&format!("cursor={cursor}")), &t).await;
    assert_eq!(message_ids(&by_cursor), [b.to_string()]);
    // ... and `since` (inclusive) sees it too, together with the one the client holds (dedupe by id).
    let by_since = get(ACME, &url(&format!("since={since}")), &t).await;
    assert_eq!(message_ids(&by_since), [a, b].map(|m| m.to_string()));

    // Newest page and older pages keep both of them, once.
    let newest = get(ACME, &url("order=desc&limit=1"), &t).await;
    assert_eq!(message_ids(&newest), [b.to_string()]);
    let older = newest.body["nextCursor"].as_str().unwrap().to_string();
    let rest = get(
        ACME,
        &url(&format!("order=desc&limit=1&cursor={older}")),
        &t,
    )
    .await;
    assert_eq!(message_ids(&rest), [a.to_string()]);
    assert_eq!(rest.body["nextCursor"], Value::Null);
}

/// A folder of acme, with `conversation` filed in it when given.
async fn folder_with(conversation: Option<Uuid>) -> Uuid {
    let pool = sql().await;
    let folder = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO chat_folders (id, tenant_id, key, label) VALUES ($1, $2, $3, 'Folder')",
    )
    .bind(folder)
    .bind(tenant_id(&pool, ACME).await)
    .bind(base("fk-"))
    .execute(&pool)
    .await
    .unwrap();
    if let Some(conversation) = conversation {
        sqlx::query("UPDATE console_conversations SET folder_id = $2 WHERE id = $1")
            .bind(conversation)
            .bind(folder)
            .execute(&pool)
            .await
            .unwrap();
    }
    folder
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn several_folders_and_channels_are_listed_together() {
    let s = seed_set().await;
    let t = &s.me;
    let (a, b, c, d) = (s.needs_human, s.hitl, s.closed, s.plain);
    let folder = folder_with(Some(b)).await;
    let other = folder_with(Some(c)).await;
    let cases = [
        (format!("&folder={folder},{other}"), vec![b, c]),
        (format!("&folder={folder},none"), vec![a, b, d]),
        // Repeated values change nothing.
        (format!("&folder={folder},{folder}"), vec![b]),
        ("&folder=any".to_string(), vec![b, c]),
        (format!("&folderId={other},none"), vec![a, c, d]),
        ("&channel=Whatsapp,Web".to_string(), vec![a, b, c, d]),
        ("&channel=Whatsapp,Email,Whatsapp".to_string(), vec![a]),
        ("&channel=Instagram,TikTok".to_string(), vec![]),
        (
            format!("&folder={folder},{other}&channel=Web,Email&is_closed=false"),
            vec![b],
        ),
    ];
    for (extra, expected) in cases {
        assert_eq!(
            sorted_ids(t, &s.tag, &extra).await,
            sorted(expected),
            "{extra}"
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_wrong_or_oversized_list_of_values_is_400() {
    let t = user_with(ACME, &[READ]).await;
    let uuid = Uuid::now_v7();
    let many_folders = vec![uuid.to_string(); 51].join(",");
    let many_channels = vec!["Web"; 21].join(",");
    for (query, pointer) in [
        ("folder=".to_string(), "/folder"),
        ("folder=none,".to_string(), "/folder"),
        (format!("folder={uuid},%20"), "/folder"),
        (format!("folder={uuid},abc"), "/folder"),
        ("folder=any,none".to_string(), "/folder"),
        (format!("folder={uuid},any"), "/folder"),
        (format!("folder={many_folders}"), "/folder"),
        ("folder=none&folder=none".to_string(), "/folder"),
        ("channel=".to_string(), "/channel"),
        ("channel=Web,".to_string(), "/channel"),
        ("channel=Web,Fax".to_string(), "/channel"),
        (format!("channel={many_channels}"), "/channel"),
        ("channel=Web&channel=Email".to_string(), "/channel"),
    ] {
        let res = get(ACME, &format!("{API}/conversations?{query}"), &t).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer], "{query}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn several_values_never_reach_another_tenant() {
    let s = seed_set().await;
    let globex = admin(GLOBEX).await; // licensed, all console tools
    let folder = folder_with(Some(s.plain)).await;
    for extra in [
        format!("folder={folder},none&channel=Web,Whatsapp"),
        "folder=any&channel=Web,Whatsapp".to_string(),
    ] {
        let path = format!("{API}/conversations?limit=100&search={}&{extra}", s.tag);
        let res = get(GLOBEX, &path, &globex).await;
        res.assert_status(200);
        assert_eq!(res.body["conversations"], json!([]), "{extra}");
    }
}
