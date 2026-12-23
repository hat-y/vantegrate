//! Pieces of the compact console (T68, ADR-0001 D63): one conversation by id, the operators list,
//! the unfiled count of the folders read route, and keyset paging that returns every row once.
//! Licence and tool refusals of these routes are in `access.rs` (`routes()`), foreign tenants in
//! `isolation.rs`.

use super::*;

async fn deactivate(token: &str) {
    sqlx::query("UPDATE users SET is_active = false WHERE id = $1")
        .bind(sub(token))
        .execute(&sql().await)
        .await
        .unwrap();
}

fn operator_ids(res: &Res) -> Vec<String> {
    res.body["operators"]
        .as_array()
        .expect("operators")
        .iter()
        .map(|o| o["id"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn one_conversation_is_the_list_dto_and_unknown_or_malformed_ids_are_404() {
    let reader = user_with(ACME, &[READ]).await;
    let op = user_with(ACME, &[SEND]).await;
    let id = seed_conversation(
        ACME,
        &Spec {
            hitl: true,
            assigned: Some(sub(&op)),
            ..Spec::new(&tag("one"))
        },
    )
    .await;
    seed_message(ACME, id, "hola", true, 30).await;

    let single = get(ACME, &format!("{API}/conversations/{id}"), &reader).await;
    single.assert_status(200);
    // Exactly the list row of the same caller, member for member.
    assert_eq!(single.body, conversation(ACME, id, &reader).await);
    assert_eq!(single.body["assignedUserId"], sub(&op).to_string());
    assert_eq!(single.body["assignedUserName"], "Chat Op");
    assert_eq!(single.body["isUnread"], true);

    // Unread is per caller: after the reader marks it read, another reader still has it unread.
    let sent = message_date(seed_message(ACME, id, "otra", true, 20).await).await;
    call(
        Method::POST,
        ACME,
        &path(id, "read"),
        Some(&reader),
        Some(json!({ "upTo": sent })),
    )
    .await
    .assert_status(200);
    let read = get(ACME, &format!("{API}/conversations/{id}"), &reader).await;
    assert_eq!(read.body["isUnread"], false);
    let other = user_with(ACME, &[READ]).await;
    let theirs = get(ACME, &format!("{API}/conversations/{id}"), &other).await;
    assert_eq!(theirs.body["isUnread"], true);
    let no_read = get(ACME, &format!("{API}/conversations/{id}"), &op).await;
    no_read.assert_problem(403, "FORBIDDEN");

    for raw in [
        Uuid::now_v7().to_string(),
        "not-a-uuid".to_string(),
        "123".to_string(),
    ] {
        let res = get(ACME, &format!("{API}/conversations/{raw}"), &reader).await;
        res.assert_problem(404, "CONVERSATION_NOT_FOUND");
    }
    // A soft-deleted conversation is gone too.
    sqlx::query("UPDATE console_conversations SET deleted_at = now() WHERE id = $1")
        .bind(id)
        .execute(&sql().await)
        .await
        .unwrap();
    get(ACME, &format!("{API}/conversations/{id}"), &reader)
        .await
        .assert_problem(404, "CONVERSATION_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_foreign_tenant_gets_404_for_one_conversation_like_for_an_unknown_id() {
    let id = seed_conversation(ACME, &Spec::new(&tag("one-iso"))).await;
    let foreign = admin(GLOBEX).await;
    let own = get(GLOBEX, &format!("{API}/conversations/{id}"), &foreign).await;
    own.assert_problem(404, "CONVERSATION_NOT_FOUND");
    let ghost = get(
        GLOBEX,
        &format!("{API}/conversations/{}", Uuid::now_v7()),
        &foreign,
    )
    .await;
    assert_eq!(own.body["code"], ghost.body["code"]);
    assert_eq!(own.body["detail"], ghost.body["detail"]);
    get(
        ACME,
        &format!("{API}/conversations/{id}"),
        &admin(ACME).await,
    )
    .await
    .assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn operators_are_the_active_holders_of_send_or_take_control_and_nobody_else() {
    let admin_token = admin(ACME).await;
    let sender = user_with(ACME, &[SEND]).await;
    let taker = user_with(ACME, &[TAKE]).await;
    let both = user_with(ACME, &[SEND, TAKE]).await;
    let reader_only = user_with(ACME, &[READ]).await;
    let returner_only = user_with(ACME, &[RETURN]).await;
    let nothing = user_with(ACME, &[]).await;
    let transfer_only = user_with(ACME, &[TRANSFER]).await;
    let inactive = user_with(ACME, &[SEND, TAKE]).await;
    deactivate(&inactive).await;

    let reader = user_with(ACME, &[READ]).await;
    let res = get(ACME, &format!("{API}/operators"), &reader).await;
    res.assert_status(200);
    let ids = operator_ids(&res);
    for (name, t) in [("sender", &sender), ("taker", &taker), ("both", &both)] {
        assert!(ids.contains(&sub(t).to_string()), "{name} is an operator");
    }
    assert!(
        ids.contains(&sub(&admin_token).to_string()),
        "the admin holds the tools"
    );
    for (name, t) in [
        ("reader_only", &reader_only),
        ("returner_only", &returner_only),
        ("nothing", &nothing),
        ("transfer_only", &transfer_only),
        ("inactive", &inactive),
        ("the read-only caller", &reader),
    ] {
        assert!(
            !ids.contains(&sub(t).to_string()),
            "{name} is not an operator"
        );
    }
    // Each id appears once, every row has the three members, and the caller's id comes along.
    let mut unique = ids.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), ids.len());
    assert_eq!(res.body["currentUserId"], sub(&reader).to_string());
    let sender_row = res.body["operators"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["id"] == sub(&sender).to_string())
        .unwrap();
    assert_eq!(sender_row["name"], "Chat Op");
    assert!(
        sender_row["email"]
            .as_str()
            .unwrap()
            .ends_with("@example.test")
    );
    assert_eq!(sender_row.as_object().unwrap().len(), 4);
    assert_eq!(sender_row.get("photoUrl"), Some(&serde_json::Value::Null));

    // Every listed user belongs to this tenant.
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    let foreign: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM users WHERE id = ANY($1::uuid[]) AND tenant_id <> $2",
    )
    .bind(
        ids.iter()
            .map(|i| i.parse::<Uuid>().unwrap())
            .collect::<Vec<_>>(),
    )
    .bind(tenant)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(foreign, 0);

    // The other tenant lists its own people only, with its own caller id.
    let globex_admin = admin(GLOBEX).await;
    let theirs = get(GLOBEX, &format!("{API}/operators"), &globex_admin).await;
    theirs.assert_status(200);
    let their_ids = operator_ids(&theirs);
    assert!(their_ids.contains(&sub(&globex_admin).to_string()));
    for t in [&sender, &taker, &both] {
        assert!(!their_ids.contains(&sub(t).to_string()));
    }
    assert_eq!(theirs.body["currentUserId"], sub(&globex_admin).to_string());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn operators_follow_deactivation_and_new_grants() {
    let reader = user_with(ACME, &[READ]).await;
    let person = user_with(ACME, &[SEND]).await;
    let url = format!("{API}/operators");
    let id = sub(&person).to_string();
    assert!(operator_ids(&get(ACME, &url, &reader).await).contains(&id));
    deactivate(&person).await;
    assert!(!operator_ids(&get(ACME, &url, &reader).await).contains(&id));
    sqlx::query("UPDATE users SET is_active = true WHERE id = $1")
        .bind(sub(&person))
        .execute(&sql().await)
        .await
        .unwrap();
    assert!(operator_ids(&get(ACME, &url, &reader).await).contains(&id));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn folders_report_the_unfiled_count_with_before_after_deltas_per_tenant() {
    let t = admin(ACME).await;
    let globex = admin(GLOBEX).await;
    let unfiled = |host: &'static str, t: String| async move {
        let res = get(host, &format!("{API}/folders"), &t).await;
        res.assert_status(200);
        res.body["unfiledCount"].as_i64().expect("unfiledCount")
    };
    let (a0, g0) = (
        unfiled(ACME, t.clone()).await,
        unfiled(GLOBEX, globex.clone()).await,
    );
    let pool = sql().await;
    let in_db = |host: &'static str| async move {
        let pool = sql().await;
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM console_conversations \
             WHERE tenant_id = $1 AND folder_id IS NULL AND deleted_at IS NULL",
        )
        .bind(tenant_id(&pool, host).await)
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    assert_eq!(a0, in_db(ACME).await);

    let id = seed_conversation(ACME, &Spec::new(&tag("unf"))).await;
    let closed = seed_conversation(
        ACME,
        &Spec {
            closed: true,
            ..Spec::new(&tag("unf"))
        },
    )
    .await;
    // Unfiled counts closed ones too (live = not deleted), like the admin route.
    assert_eq!(unfiled(ACME, t.clone()).await, a0 + 2);
    assert_eq!(unfiled(GLOBEX, globex.clone()).await, g0);

    let folder = Uuid::now_v7();
    sqlx::query("INSERT INTO chat_folders (id, tenant_id, key, label) VALUES ($1, $2, $3, 'U')")
        .bind(folder)
        .bind(tenant_id(&pool, ACME).await)
        .bind(base("uk-"))
        .execute(&pool)
        .await
        .unwrap();
    call(
        Method::PATCH,
        ACME,
        &path(id, "folder"),
        Some(&t),
        Some(json!({ "folderId": folder.to_string() })),
    )
    .await
    .assert_status(200);
    assert_eq!(
        unfiled(ACME, t.clone()).await,
        a0 + 1,
        "filing one removes it"
    );
    let folders = get(ACME, &format!("{API}/folders"), &t).await;
    let row = folders.body["folders"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["id"] == folder.to_string())
        .unwrap();
    assert_eq!(row["conversationCount"], 1);

    sqlx::query("UPDATE console_conversations SET deleted_at = now() WHERE id = $1")
        .bind(closed)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        unfiled(ACME, t.clone()).await,
        a0,
        "a deleted row is not counted"
    );
    assert_eq!(unfiled(ACME, t).await, in_db(ACME).await);
    assert_eq!(unfiled(GLOBEX, globex).await, g0);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn paging_returns_every_row_exactly_once_even_with_equal_timestamps() {
    let t = admin(ACME).await;
    let tag = tag("pg");
    let mut seeded = Vec::new();
    for i in 0..9 {
        seeded.push(
            seed_conversation(
                ACME,
                &Spec {
                    needs_human: i % 4 == 0,
                    ..Spec::new(&tag)
                },
            )
            .await,
        );
    }
    // Rows 3..6 share one instant: the id breaks the tie.
    sqlx::query(
        "UPDATE console_conversations SET last_message_date = '2030-01-01T00:00:00Z' \
         WHERE id = ANY($1)",
    )
    .bind(&seeded[3..7])
    .execute(&sql().await)
    .await
    .unwrap();

    for limit in [1, 2, 4, 9, 10] {
        let mut seen = Vec::new();
        let mut cursor: Option<String> = None;
        let mut pages = 0;
        loop {
            let mut q = format!("{API}/conversations?limit={limit}&search={tag}");
            if let Some(c) = &cursor {
                q.push_str(&format!("&cursor={c}"));
            }
            let res = get(ACME, &q, &t).await;
            res.assert_status(200);
            assert!(res.ids().len() <= limit, "page larger than limit {limit}");
            seen.extend(res.ids());
            pages += 1;
            assert!(pages <= 20, "paging does not end");
            match res.body["nextCursor"].as_str() {
                Some(c) => cursor = Some(c.to_string()),
                None => break,
            }
        }
        let mut sorted = seen.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), seen.len(), "limit {limit}: a row came twice");
        let mut want: Vec<String> = seeded.iter().map(Uuid::to_string).collect();
        want.sort();
        assert_eq!(sorted, want, "limit {limit}: a row is missing");
        // Page order is the list order of one big page.
        let whole = get(
            ACME,
            &format!("{API}/conversations?limit=100&search={tag}"),
            &t,
        )
        .await;
        assert_eq!(seen, whole.ids(), "limit {limit}");
    }
    // A page that exactly fits has no next cursor; a bad cursor is 400.
    let exact = get(
        ACME,
        &format!("{API}/conversations?limit=9&search={tag}"),
        &t,
    )
    .await;
    assert!(exact.body["nextCursor"].is_null());
    get(ACME, &format!("{API}/conversations?cursor=garbage"), &t)
        .await
        .assert_problem(400, "VALIDATION_ERROR");
}

/// Several users with different grant states in ONE listing: nothing bleeds between them (the
/// capabilities of all the users come from one set-based query).
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn operators_of_many_users_each_get_their_own_capabilities() {
    let reader = user_with(ACME, &[READ]).await;
    let sender = user_with(ACME, &[SEND]).await;
    let expired = user_with(ACME, &[SEND]).await;
    let both = user_with(ACME, &[SEND, TAKE]).await;
    let returner = user_with(ACME, &[RETURN]).await;
    let nothing = user_with(ACME, &[]).await;
    sqlx::query("UPDATE user_permission_sets SET expiration_date = now() - interval '1 hour' WHERE user_id = $1")
        .bind(sub(&expired))
        .execute(&sql().await)
        .await
        .unwrap();

    let res = get(ACME, &format!("{API}/operators"), &reader).await;
    res.assert_status(200);
    let ids = operator_ids(&res);
    for (name, t, expected) in [
        ("sender", &sender, true),
        ("expired", &expired, false),
        ("both", &both, true),
        ("returner", &returner, false),
        ("nothing", &nothing, false),
        ("reader", &reader, false),
    ] {
        assert_eq!(ids.contains(&sub(t).to_string()), expected, "{name}");
    }
    // Same result on a second call (no state kept) and in name-then-id order.
    let again = get(ACME, &format!("{API}/operators"), &reader).await;
    assert_eq!(again.body["operators"], res.body["operators"]);
}
