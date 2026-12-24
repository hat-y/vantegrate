//! The month by day of the conversations and the cost per conversation.

use super::*;

const USAGE_GRANT: &str = "vantios-usage";
const CONVERSATIONS_GRANT: &str = "vantios-conversations";

struct Fx {
    t: Tenant,
    user: Uuid,
    /// Sees spending and conversations.
    both: String,
}

async fn fx() -> Fx {
    let t = Tenant::new(&["vantios"]).await;
    let (user, both) = t.user(&[USAGE_GRANT, CONVERSATIONS_GRANT]).await;
    Fx { t, user, both }
}

impl Fx {
    async fn thread(&self, title: Option<&str>) -> Uuid {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO ai_threads (id, tenant_id, user_id, title, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $5)",
        )
        .bind(id)
        .bind(self.t.id)
        .bind(self.user)
        .bind(title)
        .bind(start() - secs(86_400))
        .execute(&self.t.pool)
        .await
        .unwrap();
        id
    }

    async fn message(&self, thread: Uuid, role: &str, at: DateTime<Utc>) {
        sqlx::query(
            "INSERT INTO ai_messages (id, tenant_id, thread_id, role, content, created_at) \
             VALUES ($1, $2, $3, $4, 'x', $5)",
        )
        .bind(Uuid::now_v7())
        .bind(self.t.id)
        .bind(thread)
        .bind(role)
        .bind(at)
        .execute(&self.t.pool)
        .await
        .unwrap();
    }

    /// A run of `thread` that left its events.
    async fn run(&self, thread: Uuid) -> Uuid {
        let run = Uuid::now_v7();
        for seq in 1..=2 {
            sqlx::query(
                "INSERT INTO ai_run_events (id, tenant_id, thread_id, run_id, seq, event, payload) \
                 VALUES ($1, $2, $3, $4, $5, 'RUN_FINISHED', '{}')",
            )
            .bind(Uuid::now_v7())
            .bind(self.t.id)
            .bind(thread)
            .bind(run)
            .bind(seq)
            .execute(&self.t.pool)
            .await
            .unwrap();
        }
        run
    }

    async fn spend(&self, run: Option<Uuid>, source: &str, cost: i64, at: DateTime<Utc>) {
        sqlx::query(
            "INSERT INTO ai_usage_ledger (id, tenant_id, user_id, run_id, source, model, \
             cost_micro_usd, created_at) VALUES ($1, $2, $3, $4, $5, 'm', $6, $7)",
        )
        .bind(Uuid::now_v7())
        .bind(self.t.id)
        .bind(self.user)
        .bind(run)
        .bind(source)
        .bind(cost)
        .bind(at)
        .execute(&self.t.pool)
        .await
        .unwrap();
    }

    async fn sql(&self, statement: &str, id: Uuid) {
        sqlx::query(statement)
            .bind(id)
            .execute(&self.t.pool)
            .await
            .unwrap();
    }
}

#[tokio::test]
#[ignore]
async fn each_figure_needs_its_own_permission() {
    let f = fx().await;
    let thread = f.thread(Some("A")).await;
    f.message(thread, "user", noon(2)).await;
    let run = f.run(thread).await;
    f.spend(Some(run), "chat_web", 100, noon(2)).await;

    let (_, spending) = f.t.user(&[USAGE_GRANT]).await;
    let body = f.t.get(&spending, USAGE).await.ok().clone();
    assert_eq!(body["monthToDateMicroUsd"], 100, "{body}");
    assert_eq!(body["costPerConversation"], Value::Null, "{body}");
    f.t.get(&spending, CONVERSATIONS)
        .await
        .refused(403, "FORBIDDEN");

    let (_, reader) = f.t.user(&[CONVERSATIONS_GRANT]).await;
    f.t.get(&reader, USAGE).await.refused(403, "FORBIDDEN");
    let body = f.t.get(&reader, CONVERSATIONS).await.ok().clone();
    assert_eq!(body["month"]["conversations"], 1, "{body}");

    let unlicensed = Tenant::new(&[]).await;
    let (_, token) = unlicensed.user(&[USAGE_GRANT, CONVERSATIONS_GRANT]).await;
    for path in [USAGE, CONVERSATIONS] {
        unlicensed
            .get(&token, path)
            .await
            .refused(403, "MODULE_NOT_LICENSED");
    }
}

#[tokio::test]
#[ignore]
async fn a_conversation_counts_on_each_day_someone_wrote_and_once_in_the_month() {
    let f = fx().await;
    let empty = f.t.get(&f.both, CONVERSATIONS).await.ok().clone();
    assert_eq!(empty["month"], Value::Null, "{empty}");

    let back = f.thread(Some("Back")).await;
    // Before the month, and at its two edges.
    f.message(back, "user", start() - secs(1)).await;
    f.message(back, "user", start()).await;
    f.message(back, "user", end() - secs(1)).await;
    f.message(back, "user", end()).await;
    f.message(back, "user", noon(2)).await;
    f.message(back, "user", noon(2) + secs(60)).await;
    // An answer is not someone writing.
    f.message(back, "assistant", noon(3)).await;
    let late = f.thread(Some("Late")).await;
    f.message(late, "user", noon(2) + secs(12 * 3600 - 1)).await;
    f.message(late, "user", noon(2) + secs(12 * 3600)).await;
    // Not counted: deleted, never used, another tenant's.
    let gone = f.thread(Some("Gone")).await;
    f.message(gone, "user", noon(2)).await;
    f.sql(
        "UPDATE ai_threads SET deleted_at = now() WHERE id = $1",
        gone,
    )
    .await;
    let untitled = f.thread(None).await;
    f.message(untitled, "user", noon(2)).await;
    let other = fx().await;
    let theirs = other.thread(Some("Theirs")).await;
    other.message(theirs, "user", noon(2)).await;

    let body = f.t.get(&f.both, CONVERSATIONS).await.ok().clone();
    let last = (end() - secs(1) - secs(3 * 3600))
        .format("%Y-%m-%d")
        .to_string();
    assert_eq!(body["month"]["conversations"], 2, "{body}");
    assert_eq!(body["month"]["monthStart"], date(1), "{body}");
    assert_eq!(
        body["month"]["byDay"],
        json!([
            { "day": date(1), "conversations": 1 },
            { "day": date(2), "conversations": 2 },
            { "day": date(3), "conversations": 1 },
            { "day": last, "conversations": 1 },
        ]),
        "{body}"
    );
    // The list itself brings no month.
    let list =
        f.t.get(&f.both, "/api/v1/admin/vantios/conversations")
            .await
            .ok()
            .clone();
    assert!(list.get("month").is_none(), "{list}");
}

/// A thread's answer marked bad, and a run of it that failed.
async fn mark_bad(f: &Fx, thread: Uuid) {
    let message = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO ai_messages (id, tenant_id, thread_id, role, content, created_at) \
         VALUES ($1, $2, $3, 'assistant', 'x', $4)",
    )
    .bind(message)
    .bind(f.t.id)
    .bind(thread)
    .bind(start() - secs(3600))
    .execute(&f.t.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO ai_message_feedback (id, tenant_id, thread_id, message_id, user_id, rating) \
         VALUES ($1, $2, $3, $4, $5, 'down')",
    )
    .bind(Uuid::now_v7())
    .bind(f.t.id)
    .bind(thread)
    .bind(message)
    .bind(f.user)
    .execute(&f.t.pool)
    .await
    .unwrap();
}

async fn fail(f: &Fx, thread: Uuid, code: &str) {
    sqlx::query(
        "INSERT INTO ai_run_events (id, tenant_id, thread_id, run_id, seq, event, payload) \
         VALUES ($1, $2, $3, $4, 1, 'RUN_ERROR', $5)",
    )
    .bind(Uuid::now_v7())
    .bind(f.t.id)
    .bind(thread)
    .bind(Uuid::now_v7())
    .bind(json!({ "code": code }))
    .execute(&f.t.pool)
    .await
    .unwrap();
}

#[tokio::test]
#[ignore]
async fn old_conversations_written_in_this_month_count_with_their_bad_and_failed_ones() {
    let f = fx().await;
    // Every thread of the fixture was started before the month.
    let mut old = Vec::new();
    for title in ["A", "B", "C"] {
        let thread = f.thread(Some(title)).await;
        f.message(thread, "user", noon(2)).await;
        old.push(thread);
    }
    mark_bad(&f, old[0]).await;
    fail(&f, old[1], "timeout").await;
    fail(&f, old[1], "timeout").await;
    // Cancelled by the person: not an error.
    fail(&f, old[2], "cancelled").await;
    // Bad and failed, but nobody wrote in it this month.
    let quiet = f.thread(Some("Quiet")).await;
    f.message(quiet, "user", start() - secs(60)).await;
    mark_bad(&f, quiet).await;
    fail(&f, quiet, "timeout").await;

    let month = f.t.get(&f.both, CONVERSATIONS).await.ok()["month"].clone();
    assert_eq!(month["conversations"], 3, "only old ones: {month}");
    assert_eq!(month["markedDown"], 1, "{month}");
    assert_eq!(month["withErrors"], 1, "{month}");

    let new = f.thread(Some("New")).await;
    f.sql(
        "UPDATE ai_threads SET created_at = now() WHERE id = $1",
        new,
    )
    .await;
    f.message(new, "user", noon(2)).await;
    mark_bad(&f, new).await;
    let month = f.t.get(&f.both, CONVERSATIONS).await.ok()["month"].clone();
    assert_eq!(month["conversations"], 4, "three old and one new: {month}");
    assert_eq!(month["markedDown"], 2, "{month}");
    assert_eq!(month["withErrors"], 1, "{month}");
    assert_eq!(
        month["byDay"],
        json!([{ "day": date(2), "conversations": 4 }]),
        "{month}"
    );
}

#[tokio::test]
#[ignore]
async fn the_cost_per_conversation_is_only_what_belongs_to_a_stored_conversation() {
    let f = fx().await;
    let body = f.t.get(&f.both, USAGE).await.ok().clone();
    assert_eq!(body["costPerConversation"], Value::Null, "{body}");

    let first = f.thread(Some("First")).await;
    for _ in 0..2 {
        let run = f.run(first).await;
        f.spend(Some(run), "chat_web", 300, noon(2)).await;
    }
    let second = f.thread(Some("Second")).await;
    let run = f.run(second).await;
    f.spend(Some(run), "chat_web", 401, start()).await;
    // Last month's spend of a conversation of this one.
    f.spend(Some(run), "chat_web", 9_000, start() - secs(1))
        .await;
    // The playground, voice and document reading belong to no conversation.
    f.spend(Some(Uuid::now_v7()), "playground", 5_000, noon(2))
        .await;
    f.spend(None, "voice", 5_000, noon(2)).await;
    f.spend(None, "ocr", 5_000, noon(2)).await;
    // Deleted by its owner, and purged by retention: the money stays in the ledger.
    for statement in [
        "UPDATE ai_threads SET deleted_at = now() WHERE id = $1",
        "DELETE FROM ai_threads WHERE id = $1",
    ] {
        let gone = f.thread(Some("Gone")).await;
        let run = f.run(gone).await;
        f.spend(Some(run), "chat_web", 7_000, noon(2)).await;
        f.sql(statement, gone).await;
    }
    let other = fx().await;
    let theirs = other.thread(Some("Theirs")).await;
    let run = other.run(theirs).await;
    other.spend(Some(run), "chat_web", 9_999, noon(2)).await;

    let body = f.t.get(&f.both, USAGE).await.ok().clone();
    // (300 + 300 + 401) / 2, rounded.
    assert_eq!(
        body["costPerConversation"],
        json!({ "conversations": 2, "costMicroUsd": 501 }),
        "{body}"
    );
}
