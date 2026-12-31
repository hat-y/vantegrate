//! Folder counts of the console (`GET /api/chat/folders`): with the filters of the conversation
//! list, each folder and "unfiled" count what that list would show. Every case reads through a
//! fresh user (nothing of the other suites is assigned to it) or a tag of its own, so the
//! numbers are exact even though the tenants are shared.

use super::*;

const CONSOLE: &str = "/api/chat/folders";
const MINE: &str = "assigned_to=me&is_closed=false";

/// Two folders with chats in every shape, all carrying `tag` in the display name.
struct Set {
    tag: String,
    /// A console user of acme; two open chats and a closed one are theirs.
    me: String,
    admin: String,
    full: Uuid,
    empty: Uuid,
    archived: Uuid,
}

async fn chat(tag: &str, folder: Option<Uuid>, mine: Option<Uuid>, closed: bool) -> Uuid {
    let id = seed_conversation(ACME, folder, "Web").await;
    sqlx::query(
        "UPDATE console_conversations SET display_name = $2, assigned_user_id = $3, \
            assigned_at = CASE WHEN $3::uuid IS NULL THEN NULL ELSE now() END, \
            is_closed = $4, closed_at = CASE WHEN $4 THEN now() END WHERE id = $1",
    )
    .bind(id)
    .bind(format!("{tag} {}", id.simple()))
    .bind(mine)
    .bind(closed)
    .execute(&sql().await)
    .await
    .unwrap();
    id
}

async fn seed() -> Set {
    let admin = admin(ACME).await;
    let me = user_with(ACME, &[READ]).await;
    let (full, _) = create_folder(ACME, &admin, "Counted").await;
    let (empty, _) = create_folder(ACME, &admin, "Nothing").await;
    let (archived, _) = create_folder(ACME, &admin, "Gone").await;
    archive(ACME, &admin, archived).await;
    let tag = base("cnt");
    let user = Some(sub(&me));
    // Unfiled: one of mine, two of nobody. In `full`: one of mine, one closed of mine, one free.
    chat(&tag, None, user, false).await;
    chat(&tag, None, None, false).await;
    chat(&tag, None, None, false).await;
    chat(&tag, Some(full), user, false).await;
    chat(&tag, Some(full), user, true).await;
    chat(&tag, Some(full), None, false).await;
    Set {
        tag,
        me,
        admin,
        full,
        empty,
        archived,
    }
}

async fn read(host: &str, t: &str, query: &str) -> Value {
    let res = get(host, &format!("{CONSOLE}?{query}"), t).await;
    res.assert_status(200);
    res.body.clone()
}

fn count_of(body: &Value, folder: Uuid) -> Option<i64> {
    body["folders"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["id"] == folder.to_string())
        .map(|f| f["conversationCount"].as_i64().unwrap())
}

/// `(unfiled, full, empty)` of a folders answer; the archived folder is never listed.
fn counted(body: &Value, s: &Set) -> (i64, Option<i64>, Option<i64>) {
    assert_eq!(count_of(body, s.archived), None);
    (
        body["unfiledCount"].as_i64().unwrap(),
        count_of(body, s.full),
        count_of(body, s.empty),
    )
}

/// Rows of the conversation list for the same query, in one folder (or `none`).
async fn listed(t: &str, query: &str, folder: &str) -> i64 {
    let path = format!("/api/chat/conversations?limit=100&folder={folder}&{query}");
    let res = get(ACME, &path, t).await;
    res.assert_status(200);
    assert!(res.body["nextCursor"].is_null(), "one page");
    res.body["conversations"].as_array().unwrap().len() as i64
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_counts_follow_the_view_and_the_search_of_the_list() {
    let s = seed().await;
    let search = format!("search={}", s.tag);
    let cases = [
        (MINE.to_string(), (1, 1, 0)),
        (search.clone(), (3, 3, 0)),
        (format!("{search}&is_closed=true"), (0, 1, 0)),
        (
            format!("{search}&unassigned=true&is_closed=false"),
            (2, 1, 0),
        ),
        (format!("{search}&unread=true"), (0, 0, 0)),
        (format!("{search}&channel=Whatsapp"), (0, 0, 0)),
    ];
    for (query, (unfiled, full, empty)) in cases {
        let body = read(ACME, &s.me, &query).await;
        assert_eq!(
            counted(&body, &s),
            (unfiled, Some(full), Some(empty)),
            "{query}"
        );
        assert_eq!(listed(&s.me, &query, "none").await, unfiled, "{query}");
        assert_eq!(
            listed(&s.me, &query, &s.full.to_string()).await,
            full,
            "{query}"
        );
    }
    // The folder, the cursor and the page size of the list do not narrow the counts.
    let paged = format!("{MINE}&folder=none&limit=1&cursor=not-a-cursor");
    let body = read(ACME, &s.me, &paged).await;
    assert_eq!(counted(&body, &s), (1, Some(1), Some(0)));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn without_filters_the_counts_are_every_live_conversation_as_before() {
    let s = seed().await;
    let pool = sql().await;
    let tenant = tenant_id(&pool, ACME).await;
    let unfiled: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM console_conversations \
         WHERE tenant_id = $1 AND folder_id IS NULL AND deleted_at IS NULL",
    )
    .bind(tenant)
    .fetch_one(&pool)
    .await
    .unwrap();
    let res = get(ACME, CONSOLE, &s.admin).await;
    res.assert_status(200);
    // Assigned and closed ones count too.
    assert_eq!(counted(&res.body, &s), (unfiled, Some(3), Some(0)));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_invalid_filter_is_refused_like_on_the_list() {
    let t = admin(ACME).await;
    for (query, pointer) in [
        ("assigned_to=someone", "/assigned_to"),
        ("is_closed=maybe", "/is_closed"),
        ("channel=Fax", "/channel"),
        ("assigned=true&unassigned=true", "/assigned"),
        ("view=mine", "/view"),
        ("scope=arconte&view=nope", "/view"),
        ("search=a&search=b", "/search"),
    ] {
        let res = get(ACME, &format!("{CONSOLE}?{query}"), &t).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [pointer], "{query}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_arconte_scope_counts_only_conversations_with_documents() {
    let s = seed().await;
    let with_document = chat(&s.tag, None, Some(sub(&s.me)), false).await;
    let filed = chat(&s.tag, Some(s.full), None, false).await;
    let pool = sql().await;
    for (conversation, status) in [(with_document, "review"), (filed, "approved")] {
        sqlx::query(
            "INSERT INTO arconte_documents (id, tenant_id, status, source, conversation_id, file_name) \
             VALUES ($1, $2, $3, 'whatsapp', $4, 'f.pdf')",
        )
        .bind(Uuid::now_v7())
        .bind(tenant_id(&pool, ACME).await)
        .bind(status)
        .bind(conversation)
        .execute(&pool)
        .await
        .unwrap();
    }
    let search = format!("scope=arconte&search={}", s.tag);
    for (query, expected) in [
        (search.clone(), (1, 1, 0)),
        (format!("{search}&view=mine"), (1, 0, 0)),
        (format!("{search}&view=review"), (1, 0, 0)),
        // A status view and another status: nothing can match, the folders stay listed.
        (format!("{search}&view=review&estado=approved"), (0, 0, 0)),
    ] {
        let body = read(ACME, &s.me, &query).await;
        let (unfiled, full, empty) = expected;
        assert_eq!(
            counted(&body, &s),
            (unfiled, Some(full), Some(empty)),
            "{query}"
        );
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn filtered_counts_never_reach_another_tenant() {
    set_licence("globex", true).await;
    let s = seed().await;
    let globex = admin(GLOBEX).await;
    let body = read(GLOBEX, &globex, &format!("search={}", s.tag)).await;
    assert_eq!(body["unfiledCount"], 0);
    assert_eq!(count_of(&body, s.full), None);
    let folders = body["folders"].as_array().unwrap();
    assert!(folders.iter().all(|f| f["conversationCount"] == 0));
}

/// The folder counts follow the panel filter of the list (S13), and never its folder.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_counts_follow_the_panel_but_not_its_folders() {
    let s = seed().await;
    let search = format!("search={}", s.tag);
    for (query, (unfiled, full)) in [
        (format!("{search}&channel=Web,Email"), (3, 3)),
        (format!("{search}&channel=Whatsapp,Email"), (0, 0)),
        (format!("{search}&is_hitl=false&needs_human=false"), (3, 3)),
        (format!("{search}&name={}&is_closed=false", s.tag), (3, 2)),
    ] {
        let body = read(ACME, &s.me, &query).await;
        assert_eq!(
            counted(&body, &s),
            (unfiled, Some(full), Some(0)),
            "{query}"
        );
        let both = format!("{},none", s.full);
        assert_eq!(
            listed(&s.me, &query, &both).await,
            unfiled + full,
            "{query}"
        );
        let narrowed = format!("{query}&folder={},none", s.empty);
        let body = read(ACME, &s.me, &narrowed).await;
        assert_eq!(
            counted(&body, &s),
            (unfiled, Some(full), Some(0)),
            "{narrowed}"
        );
    }
}
